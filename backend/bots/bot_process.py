"""Process des bots Python : lancement, suivi, arrêt, reprise, relance.

Le service redémarre à chaque déploiement et les bots, détachés, lui
survivent (KillMode=process). Rien d'indispensable ne vit donc en mémoire :

- la colonne ``Bot.pid`` + ``run/bot_<id>.json`` disent quel process est le bot.
  Le fichier porte aussi sa date de démarrage : un pid seul peut avoir été
  recyclé par le système. Aucun signal ne part sans cette vérification ;
- la sortie du bot va DIRECTEMENT dans ``logs/bot_<id>.log`` : avec un pipe, le
  lecteur mourrait avec le service et le ``print`` suivant tuerait le bot ;
- un fil « faucheur » par lancement attend la fin du process, qui resterait
  zombie (donc « vivant ») sinon ;
- ``start_new_session`` : pgid == pid, l'arrêt vise tout le groupe du bot ;
- un superviseur (un fil, toutes les 15 s) constate les fins, borne les logs et
  applique ``auto_restart``.

``auto_restart`` : relance après une fin en erreur (ou de code inconnu, cas d'un
bot repris), jamais après une fin normale ni un arrêt demandé. Délais 5, 10, 20,
40, 80 s ; au-delà de 5 relances en 10 minutes on abandonne, jusqu'au prochain
démarrage manuel.

Un identifiant de lancement est écrit AVANT chaque ``Popen`` et passé au process
(``RUN_ENV``) : un service tué entre les deux retrouve son enfant
(:func:`find_launched`) au lieu d'en lancer un second.
"""
import json
import logging
import os
import signal
import subprocess
import tempfile
import threading
import time
from collections import defaultdict
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import psutil
from sqlalchemy import or_
from sqlalchemy.orm import Session

from backend.bots.models import Bot

logger = logging.getLogger("omenserver")

BOTS_DIR = Path(os.environ.get("BOTS_DIR", str(Path.home() / "omenserver" / "bots")))

STOP_TIMEOUT_S = 5.0
SUPERVISE_EVERY_S = 15.0

LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_KEEP_BYTES = 1024 * 1024
LOG_TAIL_LINES = 200
_LOG_TAIL_BYTES = 256 * 1024

RESTART_MAX = 5
RESTART_WINDOW_S = 600
RESTART_BASE_DELAY_S = 5

# Liste BLANCHE : le .env du panel (SECRET_KEY, clés API…) est chargé dans
# os.environ, un bot n'a pas à en hériter.
ENV_ALLOWED = ("PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ",
               "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR")

RUN_ENV = "OMEN_RUN_ID"     # identifiant de lancement, hérité par le process
# Drapeau Linux >= 6.9 : le signal vise le GROUPE du process tenu par le pidfd.
_PIDFD_SIGNAL_PROCESS_GROUP = 1 << 2

_children = {}  # type: Dict[int, subprocess.Popen]   # confort : code de sortie
_locks = defaultdict(threading.RLock)  # type: Dict[int, threading.RLock]


class AlreadyRunning(RuntimeError):
    pass


class ScriptMissing(RuntimeError):
    pass


class StopFailed(RuntimeError):
    pass


# --- Fichiers ----------------------------------------------------------------

def log_path(bot_id: int) -> Path:
    return Path(BOTS_DIR) / "logs" / ("bot_%d.log" % bot_id)


def _state_path(bot_id: int) -> Path:
    return Path(BOTS_DIR) / "run" / ("bot_%d.json" % bot_id)


def _read_state(bot_id: int) -> Dict[str, Any]:
    try:
        state = json.loads(_state_path(bot_id).read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def write_atomic(path: Path, text: str) -> None:
    """Remplace ``path`` d'un coup. Temporaire UNIQUE : deux écritures
    simultanées ne se mélangent jamais, la dernière gagne en entier."""
    fd, tmp = tempfile.mkstemp(prefix=".%s." % path.name, suffix=".tmp",
                               dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, str(path))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _write_state(bot_id: int, state: Dict[str, Any]) -> None:
    path = _state_path(bot_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(path, json.dumps(state))


def _clear_state(bot_id: int) -> None:
    try:
        _state_path(bot_id).unlink()
    except OSError:
        pass


def _trim_log(bot_id: int) -> None:
    """Borne le log : ses derniers octets passent dans ``.1``, puis il est vidé.
    Sans danger pendant que le bot écrit (descripteur en O_APPEND)."""
    path = log_path(bot_id)
    try:
        if path.stat().st_size <= LOG_MAX_BYTES:
            return
        with open(str(path), "rb") as f:
            f.seek(-LOG_KEEP_BYTES, os.SEEK_END)
            keep = f.read()
        with open(str(path) + ".1", "wb") as f:
            f.write(keep)
        os.truncate(str(path), 0)
    except OSError:
        pass


def _tail_bytes(path: Path) -> List[str]:
    try:
        with open(str(path), "rb") as f:
            size = f.seek(0, os.SEEK_END)
            start = max(0, size - _LOG_TAIL_BYTES)
            f.seek(start)
            lines = f.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return []
    return lines[1:] if start and len(lines) > 1 else lines


def tail(bot_id: int, limit: int = LOG_TAIL_LINES) -> List[str]:
    """Les dernières lignes du log (y compris juste après une rotation)."""
    lines = _tail_bytes(log_path(bot_id))
    if len(lines) < limit:
        lines = _tail_bytes(Path(str(log_path(bot_id)) + ".1")) + lines
    return [line.rstrip() for line in lines][-limit:]


# --- Identité d'un process -----------------------------------------------------

def _start_token(pid: int, proc_root: str = "/proc") -> Optional[str]:
    """Empreinte de la date de démarrage de ``pid`` ; None s'il n'existe pas.

    Sous Linux : identifiant du boot + ticks depuis ce boot. ``create_time()``
    y est recalculé depuis l'horloge murale, qui saute (NTP, réveil RTC) : un
    bot bien vivant ne serait plus reconnu.
    """
    try:
        with open("%s/%d/stat" % (proc_root, pid), "rb") as f:
            # Le nom, entre parenthèses, peut contenir espaces et parenthèses.
            fields = f.read().rpartition(b")")[2].split()
        with open("%s/sys/kernel/random/boot_id" % proc_root, "r") as f:
            return "%s:%d" % (f.read().strip(), int(fields[19]))
    except (OSError, IndexError, ValueError):
        pass
    try:
        return "ct:%.2f" % psutil.Process(pid).create_time()
    except (psutil.Error, ValueError):
        return None


def _is_alive(pid: int) -> bool:
    try:
        return psutil.Process(pid).status() != psutil.STATUS_ZOMBIE
    except psutil.AccessDenied:
        return True
    except (psutil.Error, ValueError):
        return False


def find_launched(run_id: Optional[str], in_args: str = "") -> Optional[int]:
    """Le process détaché qui porte ``run_id`` dans son environnement ; à défaut
    (environnement illisible, ou lancement sans identifiant), celui dont
    la commande cite ``in_args``. Seul un chef de session compte : ses
    descendants héritent du même environnement. Lève ``psutil.Error`` ou
    ``OSError`` si la liste des process est illisible."""
    for pid in psutil.pids():
        try:
            if os.getsid(pid) != pid:
                continue
            proc = psutil.Process(pid)
            if proc.uids().real != os.getuid() or not _is_alive(pid):
                continue
            environ = {}
            if run_id:
                try:
                    environ = proc.environ()
                except (psutil.Error, OSError):
                    pass
            if environ:
                if environ.get(RUN_ENV) == run_id:
                    return pid
            elif in_args and any(in_args in arg for arg in proc.cmdline()):
                return pid
        except (psutil.Error, OSError):
            continue
    return None


def _runs_script(proc: psutil.Process, script: Path) -> bool:
    try:
        return str(script) in proc.cmdline()[1:3]
    except (psutil.Error, OSError):
        return False


def _is_legacy_process(bot: Bot, pid: int) -> bool:
    """Bot lancé par l'ancien code (pas de fichier d'état) : reconnu à son script
    et à une date de démarrage proche de ``last_run`` (UTC naïf)."""
    if not bot.last_run:
        return False
    try:
        proc = psutil.Process(pid)
        started = proc.create_time()
    except (psutil.Error, ValueError):
        return False
    expected = bot.last_run.replace(tzinfo=timezone.utc).timestamp()
    return (abs(started - expected) < 60
            and _runs_script(proc, Path(BOTS_DIR) / bot.script_path))


def live_pid(bot: Bot) -> Optional[int]:
    """Le pid du bot s'il tourne VRAIMENT et que c'est bien lui, sinon None."""
    state = _read_state(bot.id)
    pid = state.get("pid")
    if pid:
        ok = _is_alive(pid) and state.get("started") == _start_token(pid)
        return pid if ok else None
    if state.get("launch_id"):
        # Service tué entre Popen et l'écriture du pid : l'enfant porte l'id.
        pid = find_launched(state["launch_id"], str(Path(BOTS_DIR) / bot.script_path))
        if pid:
            _write_state(bot.id, {"pid": pid, "started": _start_token(pid),
                                  "restarts": state.get("restarts") or []})
        return pid
    if bot.pid and _is_alive(bot.pid) and _is_legacy_process(bot, bot.pid):
        return bot.pid
    return None


# --- Lancement -----------------------------------------------------------------

def _bot_env() -> Dict[str, str]:
    env = {k: v for k, v in os.environ.items()
           if k in ENV_ALLOWED or k.startswith("LC_")}
    env["PYTHONUNBUFFERED"] = "1"   # sinon print() reste des minutes en tampon
    return env


def _reap(proc: subprocess.Popen) -> None:
    try:
        proc.wait()
    except Exception:  # noqa: BLE001 — un fil de fond ne doit jamais lever
        pass


def _spawn(script: Path, log_file: Path, launch_id: str) -> subprocess.Popen:
    with open(str(log_file), "ab") as log:
        log.write(("--- démarrage %s ---\n"
                   % datetime.now().strftime("%Y-%m-%d %H:%M:%S")).encode("utf-8"))
        log.flush()
        return subprocess.Popen(
            ["python3", str(script)],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            cwd=str(BOTS_DIR),
            env=dict(_bot_env(), **{RUN_ENV: launch_id}),
            start_new_session=True,
        )


def start(bot: Bot, db: Session) -> int:
    """Démarrage demandé (UI ou tâche planifiée) : remet à zéro les relances."""
    with _locks[bot.id]:
        return _launch(bot, db, restarts=[])


def _launch(bot: Bot, db: Session, restarts: List[float]) -> int:
    if live_pid(bot):
        raise AlreadyRunning()
    script = Path(BOTS_DIR) / bot.script_path
    if not script.is_file():
        raise ScriptMissing(str(script))

    log_file = log_path(bot.id)
    log_file.parent.mkdir(parents=True, exist_ok=True)
    _trim_log(bot.id)
    launch_id = uuid.uuid4().hex
    _write_state(bot.id, {"launch_id": launch_id, "restarts": restarts})
    try:
        proc = _spawn(script, log_file, launch_id)
    except Exception:
        _clear_state(bot.id)
        raise
    # Avant le faucheur : tant que personne n'a fait wait(), le pid est à nous.
    token = _start_token(proc.pid)
    _children[bot.id] = proc
    try:
        _write_state(bot.id, {"pid": proc.pid, "started": token, "restarts": restarts})
        bot.status = "running"
        bot.pid = proc.pid
        bot.last_run = datetime.utcnow()
        bot.last_error = None
        db.commit()
    except Exception:
        # Sans trace sur le disque, ce process serait un orphelin de plus.
        db.rollback()
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
        _clear_state(bot.id)
        raise
    finally:
        threading.Thread(target=_reap, args=(proc,), daemon=True,
                         name="bot-reap-%d" % bot.id).start()
    logger.info("🤖 Bot '%s' lancé (pid %d)", bot.name, proc.pid)
    return proc.pid


# --- Arrêt ---------------------------------------------------------------------

def _running(proc: psutil.Process) -> bool:
    """is_running() compare la date de démarrage : un pid recyclé rend False."""
    try:
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except psutil.AccessDenied:
        return True
    except psutil.Error:
        return False


def _wait_gone(procs: List[psutil.Process], timeout: float) -> List[psutil.Process]:
    deadline = time.monotonic() + timeout
    alive = [p for p in procs if _running(p)]
    while alive and time.monotonic() < deadline:
        time.sleep(0.05)
        alive = [p for p in alive if _running(p)]
    return alive


def _open_pidfd(pid: int) -> Optional[int]:
    """Référence stable au process (Linux) ; None là où elle n'existe pas."""
    try:
        return os.pidfd_open(pid)
    except ProcessLookupError:
        raise
    except (AttributeError, OSError):
        return None


def _signal_group(leader: psutil.Process, fd: Optional[int], sig: int) -> None:
    """``sig`` au groupe du process, sans jamais viser un pid recyclé."""
    if fd is not None:
        try:
            signal.pidfd_send_signal(fd, sig, None, _PIDFD_SIGNAL_PROCESS_GROUP)
            return
        except ProcessLookupError:
            raise
        except OSError:
            # Noyau sans signal de groupe : la référence dit au moins si le
            # process est encore là juste avant killpg.
            signal.pidfd_send_signal(fd, 0)
    elif not leader.is_running():       # compare la date de démarrage
        raise ProcessLookupError(leader.pid)
    os.killpg(leader.pid, sig)


def _terminate(pid: int, still_ours: Callable[[int], bool]) -> bool:
    """TERM au groupe, KILL à ce qui reste. False si le process n'est plus là.

    ``still_ours(pid)`` est rappelé APRÈS avoir pris une référence au process :
    celui qu'on a vérifié plus tôt a pu finir et son pid être recyclé.
    """
    fd = None
    try:
        fd = _open_pidfd(pid)
        leader = psutil.Process(pid)
        if not still_ours(pid):
            return False
        return _terminate_checked(leader, fd)
    except (psutil.NoSuchProcess, ProcessLookupError):
        return False
    except (psutil.Error, OSError) as e:
        raise StopFailed("process %d : %s" % (pid, e))
    finally:
        if fd is not None:
            os.close(fd)


def _terminate_checked(leader: psutil.Process, fd: Optional[int]) -> bool:
    procs = [leader] + leader.children(recursive=True)
    # Un bot de l'ancien code partage le groupe du service : jamais killpg.
    own_group = os.getpgid(leader.pid) == leader.pid
    if own_group:
        _signal_group(leader, fd, signal.SIGTERM)
    else:
        for p in procs:
            try:
                p.terminate()   # psutil revérifie la date de démarrage
            except psutil.NoSuchProcess:
                pass
    alive = _wait_gone(procs, STOP_TIMEOUT_S)
    if own_group and leader in alive:
        try:
            _signal_group(leader, fd, signal.SIGKILL)
        except OSError:
            pass
    for p in alive:
        try:
            p.kill()
        except psutil.Error:
            pass
    if _wait_gone(alive, 2.0):
        raise StopFailed("le process %d ne s'arrête pas" % leader.pid)
    return True


def _unconfirmed(bot: Bot) -> bool:
    """Un process au pid enregistré exécute bien le script du bot, sans qu'on
    puisse prouver que c'est le lancement suivi."""
    if not bot.pid or _read_state(bot.id).get("pid") or not _is_alive(bot.pid):
        return False
    try:
        return _runs_script(psutil.Process(bot.pid), Path(BOTS_DIR) / bot.script_path)
    except psutil.Error:
        return False


def stop(bot: Bot, db: Session) -> None:
    """Arrêt demandé : tue le groupe et annule toute relance en attente."""
    with _locks[bot.id]:
        pid = live_pid(bot)
        if not pid and _unconfirmed(bot):
            raise StopFailed("process %d : identité non confirmée" % bot.pid)
        if pid:
            _terminate(pid, lambda p: live_pid(bot) == p)
            logger.info("🤖 Bot '%s' arrêté (pid %d)", bot.name, pid)
        _children.pop(bot.id, None)
        _clear_state(bot.id)
        bot.status = "stopped"
        bot.pid = None
        db.commit()


def forget(bot_id: int) -> None:
    """Bot supprimé : SQLite peut redonner son id, ses logs ne doivent pas
    apparaître dans le bot suivant."""
    _clear_state(bot_id)
    for path in (str(log_path(bot_id)), str(log_path(bot_id)) + ".1"):
        try:
            os.remove(path)
        except OSError:
            pass


# --- Suivi ---------------------------------------------------------------------

def restart_delay(restarts: List[float], now: float) -> Optional[int]:
    """Délai avant la prochaine relance, None si le plafond est atteint (PUR)."""
    recent = [t for t in restarts if 0 <= now - t < RESTART_WINDOW_S]
    if len(recent) >= RESTART_MAX:
        return None
    return RESTART_BASE_DELAY_S * 2 ** len(recent)


def refresh(bot: Bot, db: Session) -> None:
    """Aligne la ligne en base sur le process réel."""
    if bot.status != "running" and not bot.pid:
        return
    with _locks[bot.id]:
        db.refresh(bot)     # un autre fil a pu lancer ou arrêter entre-temps
        if bot.status != "running" and not bot.pid:
            return
        pid = live_pid(bot)
        if pid:
            if bot.status != "running" or bot.pid != pid:
                bot.status, bot.pid = "running", pid
                db.commit()
            return
        _on_exit(bot, db)


def _on_exit(bot: Bot, db: Session) -> None:
    code = None     # inconnu : bot repris après un redémarrage du service
    proc = _children.pop(bot.id, None)
    if proc is not None and proc.pid == bot.pid:
        try:
            code = proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass
    bot.pid = None
    if code == 0:
        bot.status = "stopped"
    elif code is None:
        bot.status = "stopped"
        bot.last_error = "Process terminé (code de sortie inconnu)"
    else:
        bot.status = "error"
        bot.last_error = "Process terminé avec le code %d" % code

    state = _read_state(bot.id)
    _clear_state(bot.id)
    if bot.auto_restart and code != 0:
        now = time.time()
        restarts = [t for t in state.get("restarts") or [] if now - t < RESTART_WINDOW_S]
        delay = restart_delay(restarts, now)
        if delay is None:
            bot.status = "error"
            bot.last_error = ("%s — relance automatique abandonnée (%d en %d min)"
                              % (bot.last_error, RESTART_MAX, RESTART_WINDOW_S // 60))
            logger.error("🤖 Bot '%s' : %s", bot.name, bot.last_error)
        else:
            _write_state(bot.id, {"restarts": restarts, "restart_at": now + delay})
            logger.warning("🤖 Bot '%s' tombé (code %s) → relance dans %d s",
                           bot.name, code, delay)
    db.commit()


def _restart_if_due(bot: Bot, db: Session, now: float) -> None:
    with _locks[bot.id]:
        state = _read_state(bot.id)
        due = state.get("restart_at")
        if not due or state.get("pid"):
            return
        db.refresh(bot)
        if not bot.auto_restart:
            _clear_state(bot.id)    # option décochée pendant l'attente
        elif now >= due:
            try:
                _launch(bot, db, restarts=(state.get("restarts") or []) + [now])
            except Exception as e:  # noqa: BLE001
                _clear_state(bot.id)
                bot.status = "error"
                bot.last_error = "Relance impossible : %s" % e
                db.commit()
                logger.error("🤖 Bot '%s' : relance impossible : %s", bot.name, e)


def supervise_once(session_factory: Callable[[], Session]) -> None:
    db = session_factory()
    try:
        bots = db.query(Bot).filter(or_(Bot.status == "running", Bot.pid.isnot(None),
                                        Bot.auto_restart.is_(True))).all()
        for bot in bots:
            try:
                refresh(bot, db)
                _restart_if_due(bot, db, time.time())
                if bot.pid:
                    _trim_log(bot.id)
            except Exception:  # noqa: BLE001 — un bot cassé n'arrête pas les autres
                db.rollback()
                logger.warning("🤖 Supervision d'un bot échouée", exc_info=True)
    finally:
        db.close()


def adopt_all(session_factory: Callable[[], Session]) -> List[int]:
    """Au démarrage : reprend les bots encore vivants, constate la fin des autres.
    Rend les ids repris."""
    db = session_factory()
    adopted = []
    try:
        bots = db.query(Bot).all()
        for bot in bots:
            state = _read_state(bot.id)
            pid = (live_pid(bot) if state.get("launch_id")
                   or (state.get("pid") and bot.pid != state["pid"]) else None)
            if pid:
                # Service tué entre le lancement et l'écriture en base.
                bot.status, bot.pid = "running", pid
                db.commit()
            elif state.get("launch_id"):
                _clear_state(bot.id)    # lancement annoncé, jamais parti
            refresh(bot, db)
            if bot.pid:
                adopted.append(bot.id)
        if adopted:
            logger.info("🤖 Bots : %d repris après redémarrage : %s", len(adopted), adopted)
        _warn_untracked(bots)
    finally:
        db.close()
    return adopted


def _warn_untracked(bots: List[Bot]) -> None:
    """Signale les orphelins et doublons laissés par l'ancien code. On ne les
    tue pas d'office : à la personne qui administre d'en décider."""
    scripts = {str(Path(BOTS_DIR) / b.script_path): b for b in bots}
    if not scripts:
        return
    for proc in psutil.process_iter():
        try:
            args = proc.cmdline()[1:3]
        except (psutil.Error, OSError):
            continue
        for bot in (scripts[a] for a in args if a in scripts):
            if proc.pid != bot.pid:
                logger.warning("🤖 Bot '%s' : process NON suivi encore vivant (pid %d), "
                               "à arrêter à la main", bot.name, proc.pid)


# --- Superviseur -----------------------------------------------------------------

_supervisor_stop = None  # type: Optional[threading.Event]


def start_supervisor(session_factory: Callable[[], Session],
                     interval: float = SUPERVISE_EVERY_S) -> None:
    global _supervisor_stop
    if _supervisor_stop is not None:
        return
    stop_event = _supervisor_stop = threading.Event()

    def _loop():
        while not stop_event.wait(interval):
            try:
                supervise_once(session_factory)
            except Exception:  # noqa: BLE001
                logger.warning("🤖 Supervision des bots échouée", exc_info=True)

    threading.Thread(target=_loop, daemon=True, name="bots-supervisor").start()


def stop_supervisor() -> None:
    global _supervisor_stop
    if _supervisor_stop is not None:
        _supervisor_stop.set()
        _supervisor_stop = None
