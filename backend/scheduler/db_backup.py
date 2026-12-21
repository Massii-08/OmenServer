"""Sauvegarde quotidienne de la base du panel (``data/omenserver.db``) et des
petits fichiers JSON de configuration de ``data/``.

Une sauvegarde = deux fichiers portant le même horodatage (heure locale) :

- ``omenserver-AAAAMMJJ-HHMMSS.db``   : copie faite par ``Connection.backup()``
  (cohérente même si le panel écrit pendant la copie, y compris en WAL),
  contrôlée par ``PRAGMA integrity_check``, repassée en ``journal_mode=DELETE``
  pour tenir en UN fichier (pas de ``-wal`` à côté) ;
- ``config-AAAAMMJJ-HHMMSS.tar.gz``   : les JSON de configuration.

Chaque fichier naît en 0600 sous un nom temporaire et n'est renommé qu'une fois
complet et contrôlé : un ``.db`` visible est toujours une sauvegarde utilisable.
La rotation ne tourne qu'après une réussite et ne touche que ces deux noms.

``OMEN_BACKUP_MIRROR`` (facultatif) : dossier d'une seconde copie, à mettre sur
un autre disque. Son dossier PARENT doit exister : si le disque n'est pas
monté, on échoue au lieu d'écrire à côté du point de montage.

    python -m backend.scheduler.db_backup                    # sauvegarder
    python -m backend.scheduler.db_backup --verify FICHIER   # contrôler
"""
import argparse
import logging
import os
import re
import shutil
import sqlite3
import sys
import tarfile
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set

logger = logging.getLogger("omenserver")

PROJECT_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = PROJECT_DIR / "data"

RUN_HOUR, RUN_MINUTE = 4, 15
KEEP_DAILY = 14
KEEP_WEEKLY = 8
MAX_CONFIG_BYTES = 5 * 1024 * 1024
MIRROR_ENV = "OMEN_BACKUP_MIRROR"

_STAMP = "%Y%m%d-%H%M%S"
_NAME_RE = re.compile(r"\A(?:omenserver-(\d{8}-\d{6})\.db|config-(\d{8}-\d{6})\.tar\.gz)\Z")
_TMP_RE = re.compile(r"\A\.(?:omenserver|config)-.*\.tmp(?:-journal|-wal|-shm)?\Z")
# Dossiers de données produites (pas de la configuration), à tout niveau.
_SKIP_DIR_RE = re.compile(
    r"(?:\A|[-_])logs?\Z|capture|backup|cache|world_memory|heapsnap|\A(?:.*[-_])?runs\Z|\Aservers\Z|\Afiles\Z",
    re.IGNORECASE)

_lock = threading.Lock()


class BackupError(RuntimeError):
    """La sauvegarde (ou la vérification) n'a pas abouti."""


# --- Chemins ---------------------------------------------------------------

def default_dest() -> Path:
    return Path(DATA_DIR) / "db-backups"


def database_path() -> Path:
    from sqlalchemy.engine import make_url
    from backend.config import settings
    url = make_url(settings.DATABASE_URL)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        raise BackupError("la base configurée n'est pas un fichier SQLite")
    return Path(url.database).resolve()


def mirror_dir() -> Optional[Path]:
    raw = os.environ.get(MIRROR_ENV, "").strip()
    return Path(raw).expanduser() if raw else None


# --- Écriture --------------------------------------------------------------

def _new_private_file(path: Path) -> None:
    os.close(os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))


def _publish(tmp: Path, final: Path) -> None:
    """fsync puis renommage : après une coupure, jamais un fichier tronqué."""
    fd = os.open(str(tmp), os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(str(tmp), str(final))
    try:
        fd = os.open(str(final.parent), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def _discard(tmp: Path) -> None:
    for suffix in ("", "-journal", "-wal", "-shm"):
        try:
            os.remove(str(tmp) + suffix)
        except OSError:
            pass


def _check_connection(conn: sqlite3.Connection, label: str) -> None:
    try:
        rows = [r[0] for r in conn.execute("PRAGMA integrity_check").fetchall()]
        tables = conn.execute(
            "SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()[0]
    except sqlite3.DatabaseError as e:
        raise BackupError("%s illisible : %s" % (label, e))
    if rows != ["ok"]:
        raise BackupError("%s corrompue : %s" % (label, "; ".join(map(str, rows[:3]))))
    if not tables:
        # Un fichier vide passe integrity_check : ce n'est pas une sauvegarde.
        raise BackupError("%s ne contient aucune table" % label)


def _backup_database(source: Path, final: Path) -> None:
    tmp = final.parent / (".%s.tmp" % final.name)
    try:
        _new_private_file(tmp)
        # mode=rw : une source absente est une erreur, jamais une base vide créée.
        src = sqlite3.connect(source.as_uri() + "?mode=rw", uri=True, timeout=30)
        try:
            dst = sqlite3.connect(str(tmp))
            try:
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE").fetchone()
                _check_connection(dst, "la copie de la base")
            finally:
                dst.close()
        finally:
            src.close()
        _publish(tmp, final)
    except sqlite3.Error as e:
        raise BackupError("copie de %s impossible : %s" % (source, e))
    finally:
        _discard(tmp)


def config_files(data_dir: Path) -> List[Path]:
    """Les JSON de configuration de ``data_dir`` (chemins absolus, triés)."""
    found = []  # type: List[Path]
    for root, dirs, files in os.walk(str(data_dir)):
        dirs[:] = [d for d in dirs
                   if not _SKIP_DIR_RE.search(d) and not d.startswith(".")]
        for name in files:
            path = Path(root) / name
            if not name.endswith(".json") or name.endswith(".cache.json") or path.is_symlink():
                continue
            try:
                if path.stat().st_size <= MAX_CONFIG_BYTES:
                    found.append(path)
            except OSError:
                continue
    return sorted(found)


def _backup_config(data_dir: Path, final: Path) -> int:
    tmp = final.parent / (".%s.tmp" % final.name)
    count = 0
    try:
        _new_private_file(tmp)
        with tarfile.open(str(tmp), "w:gz") as tar:
            for path in config_files(data_dir):
                try:
                    tar.add(str(path), arcname=str(path.relative_to(data_dir)), recursive=False)
                    count += 1
                except FileNotFoundError:
                    continue    # supprimé entre la liste et la lecture
        _publish(tmp, final)
    finally:
        _discard(tmp)
    return count


def _copy_private(source: Path, final: Path) -> None:
    tmp = final.parent / (".%s.tmp" % final.name)
    try:
        _new_private_file(tmp)
        shutil.copyfile(str(source), str(tmp))
        verify(tmp, kind=source.name)
        _publish(tmp, final)
    finally:
        _discard(tmp)


# --- Vérification ----------------------------------------------------------

def verify(path, kind: Optional[str] = None) -> None:
    """Lève ``BackupError`` si ``path`` n'est pas une sauvegarde utilisable."""
    path = Path(path).resolve()
    if not path.is_file():
        raise BackupError("fichier introuvable : %s" % path)
    if (kind or path.name).endswith(".tar.gz"):
        try:
            with tarfile.open(str(path), "r:gz") as tar:
                for member in tar:
                    handle = tar.extractfile(member)
                    while handle is not None and handle.read(1 << 20):
                        pass
        except (tarfile.TarError, OSError, EOFError) as e:
            raise BackupError("archive illisible : %s" % e)
        return
    try:
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    except sqlite3.Error as e:
        raise BackupError("base illisible : %s" % e)
    try:
        _check_connection(conn, "la base")
    finally:
        conn.close()


# --- Rotation et calendrier (purs) -----------------------------------------

def stamps_to_keep(stamps: Iterable[datetime]) -> Set[datetime]:
    """La plus récente de chacun des 14 derniers jours sauvegardés, puis, parmi
    les plus anciennes, la plus récente de chacune des 8 dernières semaines."""
    by_day = {}   # type: Dict[Any, datetime]
    ordered = sorted(set(stamps), reverse=True)
    for s in ordered:
        by_day.setdefault(s.date(), s)
    days = sorted(by_day, reverse=True)
    keep = {by_day[d] for d in days[:KEEP_DAILY]}
    by_week = {}  # type: Dict[Any, datetime]
    for d in days[KEEP_DAILY:]:
        by_week.setdefault(tuple(d.isocalendar())[:2], by_day[d])
    for week in sorted(by_week, reverse=True)[:KEEP_WEEKLY]:
        keep.add(by_week[week])
    return keep


def _stamp_of(name: str) -> Optional[datetime]:
    m = _NAME_RE.match(name)
    if not m:
        return None
    try:
        return datetime.strptime(m.group(1) or m.group(2), _STAMP)
    except ValueError:
        return None


def rotate(dest: Path) -> List[str]:
    """Supprime les sauvegardes hors rotation et les temporaires abandonnés."""
    names = os.listdir(str(dest))
    # Seules les bases comptent : une archive de config seule ne prend pas de place
    # dans le calendrier.
    keep = stamps_to_keep(s for s in (_stamp_of(n) for n in names if n.endswith(".db")) if s)
    removed = []
    for name in names:
        stamp = _stamp_of(name)
        path = dest / name
        try:
            stale_tmp = _TMP_RE.match(name) and time.time() - path.stat().st_mtime > 86400
            if (stamp is not None and stamp not in keep) or stale_tmp:
                path.unlink()
                removed.append(name)
        except OSError as e:
            logger.warning("💾 Rotation : %s non supprimé (%s)", name, e)
    return removed


def last_backup(dest: Path, now: datetime) -> Optional[datetime]:
    """Horodatage de la dernière sauvegarde de la base (une date future, due à
    une horloge fausse, est ignorée)."""
    try:
        names = os.listdir(str(dest))
    except OSError:
        return None
    stamps = [s for s in (_stamp_of(n) for n in names if n.endswith(".db"))
              if s and s <= now + timedelta(hours=1)]
    return max(stamps) if stamps else None


def should_catch_up(last: Optional[datetime], now: datetime) -> bool:
    """Le dernier créneau de 04:15 a-t-il été manqué ?

    Couvre « plus de 26 h » et aussi le cas d'une machine qui dort chaque nuit
    à 04:15 : avec le seul seuil de 26 h, une sauvegarde faite au réveil de la
    veille (24 h) serait jugée fraîche, et on n'en ferait qu'une sur deux jours.
    """
    slot = now.replace(hour=RUN_HOUR, minute=RUN_MINUTE, second=0, microsecond=0)
    if slot > now:
        slot -= timedelta(days=1)
    return last is None or last < slot


# --- Orchestration ---------------------------------------------------------

def run_backup(source: Optional[Path] = None, data_dir: Optional[Path] = None,
               dest: Optional[Path] = None, mirror: Optional[Path] = None,
               now: Optional[datetime] = None) -> Dict[str, Any]:
    """Fait une sauvegarde complète. Lève ``BackupError``/``OSError`` si la
    copie principale échoue ; un miroir en échec est rendu dans ``mirror_error``
    (la copie principale, elle, est bonne)."""
    with _lock:
        source = Path(source) if source else database_path()
        data_dir = Path(data_dir) if data_dir else Path(DATA_DIR)
        dest = Path(dest) if dest else default_dest()
        mirror = Path(mirror) if mirror else mirror_dir()
        stamp = (now or datetime.now()).strftime(_STAMP)

        dest.mkdir(parents=True, exist_ok=True, mode=0o700)
        db_file = dest / ("omenserver-%s.db" % stamp)
        cfg_file = dest / ("config-%s.tar.gz" % stamp)
        # La base d'abord : c'est elle qui compte si la suite échoue.
        _backup_database(source, db_file)
        count = _backup_config(data_dir, cfg_file)
        rotate(dest)

        result = {"db": db_file, "config": cfg_file, "config_files": count,
                  "mirror": None, "mirror_error": None}  # type: Dict[str, Any]
        if mirror:
            try:
                mirror.mkdir(exist_ok=True, mode=0o700)   # pas parents=True : cf. docstring
                if mirror.stat().st_dev == dest.stat().st_dev:
                    logger.warning("💾 %s est sur le même disque que la sauvegarde principale",
                                   mirror)
                for f in (db_file, cfg_file):
                    _copy_private(f, mirror / f.name)
                rotate(mirror)
                result["mirror"] = mirror
            except (OSError, BackupError) as e:
                result["mirror_error"] = "%s : %s" % (mirror, e)
        return result


def run_scheduled() -> None:
    """Point d'entrée du scheduler : journalise, ne lève jamais."""
    try:
        res = run_backup()
        if res["mirror_error"]:
            logger.error("💾 Sauvegarde faite, mais seconde copie échouée — %s",
                         res["mirror_error"])
        logger.info("💾 Base sauvegardée : %s (%d fichiers de configuration)",
                    res["db"], res["config_files"])
    except Exception:  # noqa: BLE001
        logger.error("💾 Sauvegarde de la base ÉCHOUÉE", exc_info=True)


def arm_jobs(scheduler, now: Optional[datetime] = None) -> None:
    """Installe la tâche de 04:15 et, si besoin, le rattrapage (dans 30 s, dans
    un fil du scheduler : le démarrage du panel n'attend pas)."""
    from apscheduler.triggers.cron import CronTrigger
    from apscheduler.triggers.date import DateTrigger
    scheduler.add_job(
        run_scheduled, trigger=CronTrigger(hour=RUN_HOUR, minute=RUN_MINUTE),
        id="db_backup", name="Sauvegarde de la base (04:15)", replace_existing=True,
        # Machine en veille à 04:15 mais process vivant : on sauvegarde au réveil.
        misfire_grace_time=12 * 3600, coalesce=True)
    now = now or datetime.now()
    if should_catch_up(last_backup(default_dest(), now), now):
        scheduler.add_job(
            run_scheduled, trigger=DateTrigger(run_date=datetime.now() + timedelta(seconds=30)),
            id="db_backup_catchup", name="Sauvegarde de la base (rattrapage)",
            replace_existing=True, misfire_grace_time=3600)
        logger.info("💾 Dernière sauvegarde manquée ou absente → rattrapage dans 30 s")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m backend.scheduler.db_backup",
                                     description="Sauvegarde de la base du panel")
    parser.add_argument("--verify", metavar="FICHIER", help="contrôler une sauvegarde")
    args = parser.parse_args(argv)
    try:
        if args.verify:
            verify(args.verify)
            print("OK : %s" % args.verify)
            return 0
        res = run_backup()
    except (BackupError, OSError) as e:
        print("ÉCHEC : %s" % e, file=sys.stderr)
        return 1
    print("Base    : %s" % res["db"])
    print("Config  : %s (%d fichiers)" % (res["config"], res["config_files"]))
    if res["mirror_error"]:
        print("ÉCHEC de la seconde copie : %s" % res["mirror_error"], file=sys.stderr)
        return 1
    print("Miroir  : %s" % (res["mirror"] or "non configuré (%s)" % MIRROR_ENV))
    return 0


if __name__ == "__main__":
    sys.exit(main())
