"""Travaux détachés (Market Pulse, Harvester, Bond Scanner, Yield Bot).

Le service redémarre à chaque déploiement et les travaux lancés lui survivent
(KillMode=process). Rien d'indispensable ne vit donc en mémoire :

- la sortie va DIRECTEMENT dans ``<dossier>/run.log`` : avec un tube, le lecteur
  mourrait avec le service et le ``print`` suivant tuerait le travail ;
- ``pid`` + ``pid.start`` disent quel process est le travail. ``pid.start`` porte
  sa date de démarrage : un pid seul peut avoir été recyclé par le système.
  Aucun signal ne part sans cette vérification ;
- la progression en direct vient d'un fil qui relit ``run.log`` ligne à ligne.
  Après un redémarrage, le relire depuis le début redonne le même état.
"""
import json
import logging
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, IO, List, Optional, Tuple

import psutil

from backend.bots import bot_process

logger = logging.getLogger("omenserver")

StopFailed = bot_process.StopFailed

LOG_NAME = "run.log"
STATE_NAME = "job.json"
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


def _write_atomic(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(str(tmp), str(path))


def save_state(run_dir, state: Dict[str, Any]) -> None:
    """Ce qu'il faut pour retrouver le travail. Jamais fatal."""
    try:
        _write_atomic(Path(run_dir) / STATE_NAME, json.dumps(state, ensure_ascii=False))
    except (OSError, TypeError, ValueError) as e:
        logger.warning("état du travail %s non enregistré : %s", run_dir, e)


def load_state(run_dir) -> Optional[Dict[str, Any]]:
    try:
        state = json.loads((Path(run_dir) / STATE_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return state if isinstance(state, dict) else None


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


def _is_ours(run_dir, pid: Optional[int], token: Optional[str]) -> bool:
    if not pid or not bot_process._is_alive(pid):
        return False
    if token:
        return token == bot_process._start_token(pid)
    # Ancien code, sans empreinte : reconnu au dossier de run dans sa commande.
    try:
        return str(run_dir) in psutil.Process(pid).cmdline()
    except (psutil.Error, OSError):
        return False


def live_pid(run_dir) -> Optional[int]:
    """Le pid du travail s'il tourne VRAIMENT et que c'est bien lui, sinon None."""
    pid, token = _identity(run_dir)
    return pid if _is_ours(run_dir, pid, token) else None


# --- Lancement, arrêt ----------------------------------------------------------

def launch(run_dir, cmd: List[str], *, cwd: str, env: Dict[str, str],
           truncate: bool = False) -> subprocess.Popen:
    """Lance ``cmd`` détaché, sortie dans ``run.log``, identité sur le disque."""
    log = open_log(run_dir, truncate)
    try:
        proc = subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            cwd=cwd, env=env,
            # Session propre : ni un arrêt du service ni un reload ne le touche,
            # et « Arrêter » vise tout son groupe (navigateurs compris).
            start_new_session=True)
    finally:
        log.close()
    # Avant le faucheur : tant que personne n'a fait wait(), le pid est à nous.
    token = bot_process._start_token(proc.pid)
    try:
        if token:
            _write_atomic(Path(run_dir) / "pid.start", "%d %s" % (proc.pid, token))
        _write_atomic(Path(run_dir) / "pid", str(proc.pid))
    except OSError as e:
        logger.warning("pid du travail %s non enregistré : %s", run_dir, e)
    threading.Thread(target=bot_process._reap, args=(proc,), daemon=True).start()
    return proc


def stop(run_dir) -> bool:
    """Arrête le travail (TERM au groupe, KILL après 5 s). False s'il ne tournait
    pas — ou si son pid appartient désormais à quelqu'un d'autre.
    Lève ``StopFailed`` s'il résiste."""
    pid = live_pid(run_dir)
    if not pid:
        return False
    bot_process._terminate(pid)
    return True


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
    pid, token = _identity(run_dir)

    def running() -> bool:
        if proc is not None:
            return proc.poll() is None
        return _is_ours(run_dir, pid, token)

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
    threading.Thread(target=loop, daemon=True).start()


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
