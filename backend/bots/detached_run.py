"""Travaux détachés (Market Pulse, Harvester, Bond Scanner, Yield Bot).

Le service redémarre à chaque déploiement et les travaux lancés lui survivent
(KillMode=process). Rien d'indispensable ne vit donc en mémoire :

- la sortie va DIRECTEMENT dans ``<dossier>/run.log`` : avec un tube, le lecteur
  mourrait avec le service et le ``print`` suivant tuerait le travail ;
- ``pid`` + ``pid.start`` disent quel process est le travail. ``pid.start`` porte
  sa date de démarrage : un pid seul peut avoir été recyclé par le système.
  Aucun signal ne part sans cette vérification ;
- ``launch.json`` est écrit AVANT le lancement, avec un identifiant que le process
  porte dans son environnement : un service tué juste après ``Popen`` retrouve
  quand même son travail. Si l'identité ne peut pas être écrite, le travail est
  tué aussitôt : mieux vaut un échec visible qu'un process que rien ne retrouve ;
- la progression en direct vient d'un fil qui relit ``run.log`` ligne à ligne.
  Après un redémarrage, le relire depuis le début redonne le même état.
"""
import json
import logging
import os
import re
import signal
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, IO, List, Optional, Tuple

import psutil

from backend.bots import bot_process

logger = logging.getLogger("omenserver")

StopFailed = bot_process.StopFailed


class IdentityUnknown(StopFailed):
    """Impossible de dire si le travail tourne encore : ni « arrêté », ni
    suppression, ni relance tant que le doute existe."""


class StillRunning(RuntimeError):
    """Le dossier appartient à un travail vivant (ou d'état inconnu)."""



LOG_NAME = "run.log"
STATE_NAME = "job.json"
LAUNCH_NAME = "launch.json"
POLL_S = 0.2
_NEWLINES = re.compile(rb"[\r\n]+")
_TAIL_BYTES = 256 * 1024


# --- Fichiers ------------------------------------------------------------------

def open_log(run_dir, truncate: bool = False) -> IO[bytes]:
    """``run.log`` en ajout, NÉ en 0600 (il peut contenir des traces sensibles) ;
    ``fchmod`` couvre un fichier plus ancien aux permissions plus larges."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | (os.O_TRUNC if truncate else 0)
    fd = os.open(os.path.join(str(run_dir), LOG_NAME), flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except (AttributeError, OSError):
        pass
    return os.fdopen(fd, "ab")


def log_tail(run_dir, limit: int) -> List[str]:
    """Les ``limit`` dernières lignes non vides de ``run.log``."""
    try:
        with open(os.path.join(str(run_dir), LOG_NAME), "rb") as f:
            size = f.seek(0, os.SEEK_END)
            f.seek(max(0, size - _TAIL_BYTES))
            data = f.read()
    except OSError:
        return []
    lines = [ln.rstrip() for ln in data.decode("utf-8", "replace").splitlines()]
    if size > _TAIL_BYTES:
        lines = lines[1:]           # la première est coupée
    return [ln for ln in lines if ln][-limit:]


_write_atomic = bot_process.write_atomic


def save_state(run_dir, state: Dict[str, Any], strict: bool = False) -> None:
    """Ce qu'il faut pour retrouver le travail. ``strict`` (avant un lancement) :
    l'échec est levé, un travail introuvable ne doit pas démarrer."""
    try:
        _write_atomic(Path(run_dir) / STATE_NAME, json.dumps(state, ensure_ascii=False))
    except (OSError, TypeError, ValueError) as e:
        if strict:
            raise
        logger.warning("état du travail %s non enregistré : %s", run_dir, e)


def load_state(run_dir) -> Optional[Dict[str, Any]]:
    try:
        state = json.loads((Path(run_dir) / STATE_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return state if isinstance(state, dict) else None


def can_access(state: Dict[str, Any], user) -> bool:
    """L'admin voit tous les travaux, les autres seulement les leurs. Un travail
    sans propriétaire connu (ancien code) est réservé à l'admin."""
    if getattr(user, "is_admin", False):
        return True
    owner_id = state.get("owner_id")
    name = state.get("user")
    same_name = bool(name) and name != "?" and name == getattr(user, "username", None)
    if owner_id is not None:
        # Le numéro ne suffit pas : SQLite redonne celui d'un compte supprimé.
        return owner_id == getattr(user, "id", None) and (same_name or name in (None, "", "?"))
    # Scans d'avant ``owner_id`` : seul le nom (unique) avait été noté.
    return same_name


def recent_states(base, limit: int) -> List[Tuple[Path, Dict[str, Any]]]:
    """Les travaux connus de ``base`` : tous ceux qui se disent en cours, plus les
    ``limit`` derniers. Du plus ancien au plus récent."""
    found = []
    try:
        entries = [d for d in Path(base).iterdir() if d.is_dir()]
    except OSError:
        return []
    for d in entries:
        state = load_state(d)
        if state:
            found.append((d, state))
    found.sort(key=lambda x: str(x[1].get("created_at") or ""))
    recent = found[-limit:]
    return [x for x in found[:-limit] if x[1].get("status") == "running"] + recent


# --- Identité du process -------------------------------------------------------

def read_pid(run_dir) -> Optional[int]:
    try:
        return int((Path(run_dir) / "pid").read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def _identity(run_dir) -> Tuple[Optional[int], Optional[str]]:
    """(pid, empreinte de démarrage). Empreinte None : lancé par l'ancien code."""
    pid = read_pid(run_dir)
    try:
        owner, _, token = (Path(run_dir) / "pid.start").read_text(
            encoding="utf-8").strip().partition(" ")
    except OSError:
        return pid, None
    return pid, (token or None) if owner == str(pid) else None


def _check(run_dir, pid: Optional[int], token: Optional[str]) -> Optional[bool]:
    """Ce pid est-il le travail, vivant ? None : on ne peut pas le savoir."""
    if not pid or not bot_process._is_alive(pid):
        return False
    if token:
        return token == bot_process._start_token(pid)
    # Ancien code, sans empreinte : reconnu au dossier de run dans sa commande.
    try:
        return any(str(run_dir) in arg for arg in psutil.Process(pid).cmdline())
    except (psutil.NoSuchProcess, ProcessLookupError):
        return False
    except (psutil.Error, OSError):
        return None


# Tenu pendant un lancement : la recherche ci-dessous ne doit pas conclure
# « jamais parti » entre l'intention et l'écriture du pid.
_launch_lock = threading.RLock()


def _launch_id(run_dir) -> Tuple[bool, Optional[str]]:
    """(un lancement a été annoncé, son identifiant)."""
    path = Path(run_dir) / LAUNCH_NAME
    try:
        run_id = json.loads(path.read_text(encoding="utf-8")).get("run_id")
        return True, run_id if isinstance(run_id, str) else None
    except FileNotFoundError:
        return False, None
    except (OSError, ValueError, AttributeError):
        return True, None


def _locate(run_dir, search: bool = False) -> Tuple[Optional[bool], Optional[int],
                                                    Optional[str]]:
    """(vivant ?, pid, empreinte). ``search`` : parcourt les process même si rien
    n'annonce un lancement resté sans pid (plus lent, réservé aux arrêts)."""
    pid, token = _identity(run_dir)
    alive = _check(run_dir, pid, token)
    if alive or not (search or (pid is None and _launch_id(run_dir)[0])):
        return alive, pid, token
    with _launch_lock:
        pid, token = _identity(run_dir)
        alive = _check(run_dir, pid, token)
        if alive:
            return alive, pid, token
        announced, run_id = _launch_id(run_dir)
        try:
            found = bot_process.find_launched(run_id, str(run_dir))
        except (psutil.Error, OSError):
            return None, pid, token
        if found:
            token = bot_process._start_token(found)
            try:
                _write_identity(run_dir, found, token)
            except OSError as e:
                logger.warning("pid du travail %s non enregistré : %s", run_dir, e)
            return True, found, token
        if announced and pid is None:
            _unlink(Path(run_dir) / LAUNCH_NAME)    # jamais parti, ou déjà fini
        return alive, pid, token


def live_pid(run_dir) -> Optional[int]:
    """Le pid du travail s'il tourne VRAIMENT et que c'est bien lui, sinon None."""
    alive, pid, _token = _locate(run_dir)
    return pid if alive else None


def is_active(run_dir) -> bool:
    """Le travail tourne, OU on ne peut pas prouver qu'il est fini. C'est la
    question à poser avant de supprimer ou de relancer."""
    return live_pid(run_dir) is not None or _locate(run_dir)[0] is None


def _unlink(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


def _write_identity(run_dir, pid: int, token: Optional[str]) -> None:
    if token:
        _write_atomic(Path(run_dir) / "pid.start", "%d %s" % (pid, token))
    _write_atomic(Path(run_dir) / "pid", str(pid))


# --- Lancement, arrêt ----------------------------------------------------------

def launch(run_dir, cmd: List[str], *, cwd: str, env: Dict[str, str],
           truncate: bool = False,
           state: Optional[Dict[str, Any]] = None) -> subprocess.Popen:
    """Lance ``cmd`` détaché, sortie dans ``run.log``, identité sur le disque.
    ``state`` est écrit dans ``job.json`` juste avant le départ du process.

    Lève ``StillRunning`` si le dossier a déjà un travail vivant, ``OSError`` si
    le lancement ne peut pas être enregistré (rien ne tourne alors)."""
    with _launch_lock:
        if is_active(run_dir):
            raise StillRunning("un travail tourne déjà dans %s" % run_dir)
        run_id = uuid.uuid4().hex
        _write_atomic(Path(run_dir) / LAUNCH_NAME, json.dumps({"run_id": run_id}))
        for name in ("pid", "pid.start"):       # ceux du lancement précédent
            _unlink(Path(run_dir) / name)
        try:
            proc = _spawn(run_dir, cmd, cwd,
                          dict(env, **{bot_process.RUN_ENV: run_id}), truncate, state)
        except Exception:
            _unlink(Path(run_dir) / LAUNCH_NAME)
            raise
    threading.Thread(target=bot_process._reap, args=(proc,), daemon=True).start()
    return proc


def _spawn(run_dir, cmd: List[str], cwd: str, env: Dict[str, str],
           truncate: bool, state: Optional[Dict[str, Any]]) -> subprocess.Popen:
    log = open_log(run_dir, truncate)
    try:
        if state is not None:
            save_state(run_dir, state, strict=True)
        proc = subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            cwd=cwd, env=env,
            # Session propre : ni un arrêt du service ni un reload ne le touche,
            # et « Arrêter » vise tout son groupe (navigateurs compris).
            start_new_session=True)
    finally:
        log.close()
    # Avant le faucheur : tant que personne n'a fait wait(), le pid est à nous.
    try:
        token = bot_process._start_token(proc.pid)
        if token is None and proc.poll() is None:
            raise OSError("empreinte de démarrage illisible")
        _write_identity(run_dir, proc.pid, token)
    except OSError:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        raise
    return proc


def exit_code(proc: Optional[subprocess.Popen]) -> Optional[int]:
    """Code de retour d'un process déjà sorti, None si on n'en est pas le parent."""
    try:
        return proc.wait(timeout=5) if proc is not None else None
    except subprocess.TimeoutExpired:
        return None


def stop(run_dir) -> bool:
    """Arrête le travail (TERM au groupe, KILL après 5 s). True : arrêté ; False :
    il ne tournait déjà plus (ou son pid appartient désormais à quelqu'un d'autre).

    Lève ``StopFailed`` s'il résiste, ``IdentityUnknown`` (une ``StopFailed``) si
    on ne peut pas dire s'il tourne : l'appelant ne doit alors rien annoncer
    d'arrêté ni rien supprimer."""
    alive, pid, token = _locate(run_dir, search=True)
    if alive is None:
        raise IdentityUnknown("impossible de vérifier si le travail tourne encore")
    if not alive:
        return False
    return bot_process._terminate(
        pid, lambda p: bool(_check(run_dir, p, token)))


# --- Suivi en direct -----------------------------------------------------------

def follow(run_dir, proc: Optional[subprocess.Popen],
           on_line: Callable[[str], None],
           on_end: Callable[[Optional[int]], None], offset: int = 0) -> None:
    """Relit ``run.log`` depuis ``offset`` : ``on_line`` par ligne non vide, puis
    ``on_end(code de retour)`` à la fin du process.

    ``proc`` à None = travail retrouvé après un redémarrage : ce qui est déjà
    écrit est relu AVANT de rendre la main, et le code de retour sera None (seul
    le parent peut le connaître).
    """
    reader = _Reader(run_dir, on_line, offset)
    _alive, pid, token = _locate(run_dir) if proc is None else (True, None, None)

    def running() -> bool:
        if proc is not None:
            return proc.poll() is None
        return _check(run_dir, pid, token) is not False

    def loop() -> None:
        while True:
            alive = running()       # AVANT la lecture : rien d'écrit n'est perdu
            reader.read()
            if not alive:
                break
            time.sleep(POLL_S)
        reader.close()
        try:
            on_end(proc.returncode if proc is not None else None)
        except Exception:  # noqa: BLE001 — un fil de fond ne doit jamais lever
            logger.exception("fin du travail %s mal enregistrée", run_dir)

    if proc is None:
        reader.read()
        if not running():
            loop()
            return
    threading.Thread(target=loop, daemon=True, name="detached-follow").start()


def replay(run_dir, on_line: Callable[[str], None]) -> None:
    """Relit tout le log d'un travail terminé."""
    reader = _Reader(run_dir, on_line, 0)
    reader.read()
    reader.close()


class _Reader:
    def __init__(self, run_dir, on_line: Callable[[str], None], offset: int):
        self._on_line = on_line
        self._rest = b""
        try:
            self._file = open(os.path.join(str(run_dir), LOG_NAME), "rb")  # type: Optional[IO[bytes]]
            self._file.seek(offset)
        except OSError:
            self._file = None

    def read(self) -> None:
        if self._file is None:
            return
        parts = _NEWLINES.split(self._rest + self._file.read())
        self._rest = parts.pop()    # ligne en cours d'écriture
        for raw in parts:
            self._emit(raw)

    def close(self) -> None:
        self._emit(self._rest)
        if self._file is not None:
            self._file.close()

    def _emit(self, raw: bytes) -> None:
        line = raw.decode("utf-8", "replace").rstrip()
        if not line:
            return
        try:
            self._on_line(line)
        except Exception:  # noqa: BLE001 — une ligne illisible n'arrête pas le suivi
            logger.exception("ligne de log ignorée")


def log_size(run_dir) -> int:
    try:
        return os.path.getsize(os.path.join(str(run_dir), LOG_NAME))
    except OSError:
        return 0
