"""
Backup Manager — Sauvegarde et restauration des données de serveurs de jeux.

Chaque serveur de jeu stocke ses données dans un volume Docker.
Ce module permet de :
- Créer des archives .tar.gz de ces données (auto ou manuelles)
- Lister les sauvegardes existantes (séparées auto / manuel)
- Restaurer une sauvegarde
- Supprimer les anciennes sauvegardes auto (rotation : max 10)
- Limiter les sauvegardes manuelles à 10 (suppression par l'utilisateur)

Structure de stockage :
    data/backups/{server_id}/auto/    → Backups automatiques (scheduler)
    data/backups/{server_id}/manual/  → Backups manuels (bouton)
    data/backups/_supprimes/          → Ceux des serveurs supprimés, gardés à part

Le temps d'une restauration s'y ajoutent, et y restent si elle est coupée :
    manual/avant-restauration_<date>.tar.gz → L'état d'avant, pour pouvoir l'annuler
    _restauration-inachevee                 → La marque qui empêche de démarrer le serveur
"""

import json
import os
import posixpath
import re
import shutil
import tarfile
import logging
import threading
import time
import unicodedata
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta
from functools import wraps
from pathlib import Path
from typing import Dict, Optional

from backend.config import settings
from backend.game_server import container_files
from backend.game_server.games_config import GAMES, get_game_config

logger = logging.getLogger(__name__)

# Dossier racine des sauvegardes
BACKUPS_DIR = Path(settings.BASE_DIR) / "data" / "backups"

BACKUP_TYPES = ("auto", "manual")

# Dossiers de données habituels : une image choisie à la main peut y ranger son
# monde sans en faire un volume
DATA_PATHS = ("/data", "/server", "/ark", "/valheim", "/terraria")

# Tout ce qu'une sauvegarde du panel a pu contenir, volumes à part
_KNOWN_PATHS = DATA_PATHS + tuple(p for game in GAMES.values() for p in game.get("data_paths", ()))

# Posé tant que l'enregistrement automatique de Minecraft est coupé
_AUTOSAVE_MARKER = "_autosave-coupe"

# Posée tant qu'une restauration n'est pas allée au bout
_RESTORE_MARKER = "_restauration-inachevee"

# Nom de la copie de l'état d'avant une restauration
_PREVIOUS_STATE = "avant-restauration"

# Attente d'une réponse de la console, en secondes
TOGGLE_PATIENCE = 30    # save-off et save-on
FLUSH_PATIENCE = 300    # un gros monde s'écrit lentement
STARTUP_PATIENCE = 10   # le site attend pour démarrer : pour tous les serveurs ensemble
CLICK_PATIENCE = 10     # quelqu'un attend devant sa page

# Commandes demandées par un clic qui peuvent attendre en même temps, par serveur
MAX_WAITING = 4
_waiting = Counter()
_waiting_lock = threading.Lock()

NO_ANSWER = ("Le jeu ne répond pas : rien ne dit que la commande est passée. "
             "Réessaie dans un instant, ou redémarre le serveur")

# backup_id : alphanum + . _ - uniquement (pas de `/`, `..`, NUL → anti path-traversal)
_BACKUP_ID_RE = re.compile(r'^[A-Za-z0-9._-]+\Z')

# Opération en cours par serveur : restaurer pendant une sauvegarde archiverait
# un monde à moitié remplacé.
_running: Dict[int, str] = {}
_running_lock = threading.Condition()


class Busy(RuntimeError):
    """Une autre opération est en cours sur les données de ce serveur."""


class Unsupported(RuntimeError):
    """On ne sait pas où sont les données de ce jeu : mieux vaut le dire que copier à côté."""


@contextmanager
def exclusive(server_id: int, operation: str):
    """Une seule opération à la fois sur les données d'un serveur."""
    with _running_lock:
        if server_id in _running:
            raise Busy(f"Une {_running[server_id]} est déjà en cours sur ce serveur, "
                       "réessaie quand elle sera finie")
        _running[server_id] = operation
    try:
        yield
    finally:
        with _running_lock:
            _running.pop(server_id, None)
            _running_lock.notify_all()


def wait_idle(timeout: float) -> Dict[int, str]:
    """Attend la fin des opérations en cours, `timeout` secondes au plus. Rend celles
    qui durent encore ({server_id: opération})."""
    with _running_lock:
        _running_lock.wait_for(lambda: not _running, timeout)
        return dict(_running)


def running_operation(server_id: int) -> Optional[str]:
    """Ce qui tourne en ce moment sur les données de ce serveur, ou None."""
    return _running.get(server_id)


def _exclusive(operation: str):
    def decorate(func):
        @wraps(func)
        def wrapper(server_id: int, *args, **kwargs):
            with exclusive(server_id, operation):
                return func(server_id, *args, **kwargs)
        return wrapper
    return decorate


def restore_refusal(server_id: int) -> Optional[str]:
    """Pourquoi ce serveur ne doit ni démarrer ni changer de données, ou None : une
    restauration est en cours, ou a été coupée (même avant un redémarrage du site)."""
    if _running.get(server_id) == "restauration":
        return "Restauration en cours : attends qu'elle soit finie."
    return _cut_message(server_id)


def _validate_backup_id(backup_id: str) -> str:
    """Valide qu'un backup_id ne permet PAS de sélectionner une archive arbitraire.

    Rejette `/`, `..`, NUL et tout caractère hors `[A-Za-z0-9._-]`. Lève RuntimeError
    si invalide (anti arbitrary-archive-selection sur restore/delete/rename)."""
    if not isinstance(backup_id, str) or not backup_id or backup_id in (".", ".."):
        raise RuntimeError("Identifiant de sauvegarde invalide")
    if ".." in backup_id or "/" in backup_id or "\\" in backup_id or "\x00" in backup_id:
        raise RuntimeError("Identifiant de sauvegarde invalide")
    if not _BACKUP_ID_RE.match(backup_id):
        raise RuntimeError("Identifiant de sauvegarde invalide")
    return backup_id


def _resolve_backup_path(backup_dir: Path, backup_id: str) -> Path:
    """Construit + vérifie le chemin d'une archive : doit rester SOUS backup_dir
    (double garde-fou en plus de _validate_backup_id)."""
    _validate_backup_id(backup_id)
    backup_path = backup_dir / f"{backup_id}.tar.gz"
    resolved = backup_path.resolve()
    base = backup_dir.resolve()
    if base != resolved and base not in resolved.parents:
        raise RuntimeError("Chemin de sauvegarde hors zone autorisée")
    return backup_path


def _safe_label(text: str) -> str:
    """Ramène un nom libre à l'alphabet de _BACKUP_ID_RE : une sauvegarde créée
    doit toujours pouvoir être restaurée, renommée et supprimée ensuite."""
    label = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    label = re.sub(r"[^A-Za-z0-9._-]+|\.{2,}", "-", label).strip("-._")
    return label[:80] or "sauvegarde"


def _backup_id(archive: Path) -> str:
    return archive.name[:-len(".tar.gz")]


def _created(archive: Path) -> datetime:
    """Date portée par le nom (elle survit au renommage), sinon celle du fichier."""
    try:
        return datetime.strptime("_".join(_backup_id(archive).rsplit("_", 2)[1:]), "%Y%m%d_%H%M%S")
    except ValueError:
        return datetime.fromtimestamp(archive.stat().st_mtime)


def _moved(member: tarfile.TarInfo, rename) -> tarfile.TarInfo:
    """Le même membre sous un autre chemin."""
    changes = {"name": rename(member.name)}
    if member.islnk():
        changes["linkname"] = rename(member.linkname)
    moved = member.replace(**changes)
    # Un chemin long est aussi dans les en-têtes PAX, qui passeraient avant le nouveau
    for key in ("path", "linkpath"):
        moved.pax_headers.pop(key, None)
    return moved


def _copy_member(source: tarfile.TarFile, member: tarfile.TarInfo, dest: tarfile.TarFile, rename):
    dest.addfile(_moved(member, rename), source.extractfile(member) if member.isreg() else None)


def check_supported(game_type: str) -> None:
    """Refuse un jeu dont les données ne sont pas dans un dossier à part."""
    game = get_game_config(game_type)
    if game.get("data_paths") == []:
        raise Unsupported(f"Sauvegarde impossible pour ce jeu : {game['name']} mêle les données "
                          "du serveur aux fichiers du jeu")


def _locate(container, path: str) -> Optional[str]:
    """Le vrai chemin d'un dossier du conteneur : ailleurs si c'est un lien, None s'il
    n'existe pas."""
    try:
        chunks, info = container.get_archive(path)
    except Exception as e:
        # Seul un dossier absent est normal : une autre erreur (disque plein,
        # Docker en panne) doit être dite telle quelle.
        if getattr(e, "status_code", None) != 404:
            raise
        return None
    chunks.close()
    return info.get("linkTarget") or path


def _outermost(paths: list) -> list:
    """Sans les dossiers rangés dans un autre : ils vont avec lui."""
    return [p for p in paths if not any(p != folder and container_files.inside(p, folder) for folder in paths)]


def _data_paths(container, game_type: str) -> list:
    """Dossiers à sauvegarder : ceux du jeu s'ils sont connus, sinon les volumes de
    l'image et les dossiers de données habituels qui n'en font pas partie."""
    paths = get_game_config(game_type).get("data_paths")
    if paths is None:
        paths = container_files.volumes(container)
        for path in DATA_PATHS:
            found = _locate(container, path)
            if found and not any(container_files.inside(found, folder) for folder in paths):
                paths.append(path)
    if not paths:
        raise RuntimeError("Impossible de trouver les données du serveur dans le conteneur")
    for path in paths:
        found = _locate(container, path)
        if found is None:
            raise RuntimeError("Impossible de trouver les données du serveur dans le conteneur "
                               f"({path} n'existe pas : a-t-il déjà démarré ?)")
        if found != path:  # Docker ne rendrait que le lien
            raise RuntimeError(f"{path} est un lien vers {found}, il ne contient pas les données")
    return _outermost(paths)


def _copy_data(container, path: str, dest: Path) -> None:
    """Copie un dossier du conteneur dans un tar, entier ou pas du tout."""
    chunks, _ = container.get_archive(path)
    with open(dest, "wb") as f:
        for chunk in chunks:
            f.write(chunk)
    # Un tar se termine par deux blocs vides. tarfile ne dit rien s'ils
    # manquent : une copie coupée entre deux fichiers passerait pour bonne.
    with open(dest, "rb") as f:
        f.seek(max(0, dest.stat().st_size - 1024))
        if f.read() != bytes(1024):
            raise RuntimeError("copie des données incomplète")
    logger.info(f"Données copiées depuis {path}")


def _unwrap_archive(archive: Path, dest: Path, folders, missing=()) -> list:
    """Réécrit `<nom>/data/world/…` en `data/world/…` et rend ceux de `folders` (`/data`)
    que l'archive contient. Rien n'est extrait sur la machine hôte. Seuls ceux de `missing`
    sont écrits eux-mêmes : en place, un dossier garde son propriétaire et ses droits."""
    folders = sorted(folders, key=len, reverse=True)  # le plus précis d'abord
    found = []

    def folder_of(path):
        if path.startswith("/") or ".." in path.split("/"):
            raise RuntimeError(f"Membre d'archive non sûr : {path}")
        target = "/" + path.partition("/")[2]
        folder = next((f for f in folders if container_files.inside(target, f)), None)
        if folder is None:
            raise RuntimeError(f"cette sauvegarde contient {target}, qui n'a pas sa place dans ce serveur")
        return folder, target == folder

    with tarfile.open(archive, "r:gz") as source, tarfile.open(dest, "w") as out:
        for member in source:
            if "/" not in member.name:
                continue  # dossier qui emballe toute la sauvegarde
            folder, is_folder = folder_of(member.name)
            if is_folder and not member.isdir():
                continue  # une image choisie à la main peut avoir un programme nommé /server
            if member.islnk():
                folder_of(member.linkname)
            if folder not in found:
                found.append(folder)
            if not is_folder or folder in missing:
                _copy_member(source, member, out, lambda path: path.partition("/")[2])
        # Aller au bout du fichier contrôle aussi sa somme de contrôle
        while source.fileobj.read(1 << 20):
            pass
    if not found:
        raise RuntimeError("Archive vide")
    return found


def _ask(container, command: str, patience: Optional[float], finished=lambda: None):
    """Le résultat d'exec_run, ou None : pas de réponse à temps. `finished` est appelé
    quand le fil s'arrête, même bien après."""
    answer = []

    def ask():
        try:
            answer.append(container.exec_run(["rcon-cli", command]))
        except Exception as e:
            answer.append(e)
        finally:
            finished()

    # La réponse d'exec_run est lue sans aucun délai, quel que soit celui du
    # client : seul un fil à part borne l'attente d'un jeu figé
    thread = threading.Thread(target=ask, daemon=True)
    thread.start()
    thread.join(patience)
    if answer and isinstance(answer[0], Exception):
        raise answer[0]
    return answer[0] if answer else None


def _rcon(container, command: str, patience: Optional[float]) -> Optional[bool]:
    """True : acceptée ; False : refusée, ou pas de RCON ; None : pas de réponse à temps."""
    try:
        answer = _ask(container, command, patience)
    except Exception:
        return False
    return None if answer is None else answer[0] == 0


def ask_game(container, command: str):
    """Une commande demandée par un clic : le résultat d'exec_run, ou None si le jeu ne
    répond pas. Les fils encore bloqués sont comptés : au-delà de MAX_WAITING, rien
    n'est envoyé."""
    with _waiting_lock:
        if _waiting[container.id] >= MAX_WAITING:
            return None
        _waiting[container.id] += 1

    def finished():
        with _waiting_lock:
            _waiting[container.id] -= 1
            if not _waiting[container.id]:
                del _waiting[container.id]

    return _ask(container, command, CLICK_PATIENCE, finished)


@contextmanager
def _world_on_disk(container, server_id: int):
    """Minecraft allumé : le monde est écrit en entier, puis plus rien n'est
    enregistré le temps de la copie. Un jeu sans RCON est copié tel quel."""
    if container.status != "running":
        yield
        return
    # Marque posée AVANT la commande : un panel tué ici la retrouve au démarrage
    marker = BACKUPS_DIR / str(server_id) / _AUTOSAVE_MARKER
    marker.touch()
    cut = _rcon(container, "save-off", TOGGLE_PATIENCE)
    if cut is False:
        marker.unlink(missing_ok=True)
        yield
        return
    try:
        if cut is None:
            # Le jeu peut encore l'appliquer à son réveil : la marque reste, et
            # le save-on d'après, exécuté à sa suite, l'annulera
            logger.warning(f"Sauvegarde serveur #{server_id} : console sans réponse, "
                           "monde copié tel qu'il est sur le disque")
        elif not _rcon(container, "save-all flush", FLUSH_PATIENCE):
            logger.warning(f"Sauvegarde serveur #{server_id} : écriture complète du monde non confirmée")
        yield
    finally:
        if _rcon(container, "save-on", TOGGLE_PATIENCE):
            marker.unlink(missing_ok=True)
        else:
            logger.error(f"Serveur #{server_id} : enregistrement automatique NON rétabli")


def _resume_autosave(server_id: int, docker_id: str, marker: Path) -> None:
    """Rend l'enregistrement automatique à un serveur, aussi tard qu'il réponde."""
    try:
        import docker
        # Délai court : il ne vaut que pour l'API, pas pour la réponse du jeu
        container = docker.from_env(timeout=STARTUP_PATIENCE).containers.get(docker_id)
        # Arrêté : Minecraft le réactive de lui-même au prochain démarrage.
        # Sans limite ici : c'est resume_autosaves qui cesse d'attendre
        if container.status != "running" or _rcon(container, "save-on", None):
            marker.unlink(missing_ok=True)
        else:
            logger.error(f"Serveur #{server_id} : enregistrement automatique NON rétabli")
    except Exception as e:
        logger.warning(f"Serveur #{server_id} : enregistrement automatique à vérifier ({e})")


def resume_autosaves(docker_ids: Dict[int, str]) -> None:
    """Au démarrage du panel : rend l'enregistrement automatique aux serveurs
    dont la sauvegarde a été coupée en pleine copie ({server_id: docker_id})."""
    pending = {}
    for server_id, docker_id in docker_ids.items():
        marker = BACKUPS_DIR / str(server_id) / _AUTOSAVE_MARKER
        if marker.exists():
            # Tous en même temps : un serveur figé ne retarde pas les autres
            pending[server_id] = threading.Thread(
                target=_resume_autosave, args=(server_id, docker_id, marker), daemon=True)
            pending[server_id].start()
    # Une seule échéance : le site attend cette fonction pour démarrer
    deadline = time.monotonic() + STARTUP_PATIENCE
    for server_id, thread in pending.items():
        thread.join(max(0, deadline - time.monotonic()))
        if thread.is_alive():
            logger.error(f"Serveur #{server_id} : pas de réponse à temps, "
                         "enregistrement automatique NON confirmé")


def _get_backup_dir(server_id: int, backup_type: str = "manual") -> Path:
    """Retourne le dossier de sauvegardes d'un serveur (auto ou manual)."""
    if backup_type not in BACKUP_TYPES:
        raise RuntimeError("Type de sauvegarde inconnu")
    backup_dir = BACKUPS_DIR / str(server_id) / backup_type
    backup_dir.mkdir(parents=True, exist_ok=True)
    return backup_dir


def _migrate_legacy_backups(server_id: int):
    """
    Migration : déplace les anciens backups (racine) vers manual/, et renomme
    ceux dont le nom (accents…) empêcherait la restauration et la suppression.
    Appelée automatiquement quand on list ou crée un backup.
    """
    legacy_dir = BACKUPS_DIR / str(server_id)
    manual_dir = legacy_dir / "manual"
    manual_dir.mkdir(parents=True, exist_ok=True)

    for f in legacy_dir.glob("*.tar.gz"):
        try:
            dest = manual_dir / f.name
            if not dest.exists():
                f.rename(dest)
                logger.info(f"🔧 Migration backup: {f.name} → manual/")
        except Exception:
            pass

    for backup_type in BACKUP_TYPES:
        for f in _get_backup_dir(server_id, backup_type).glob("*.tar.gz"):
            try:
                _validate_backup_id(_backup_id(f))
            except RuntimeError:
                label = _safe_label(_backup_id(f).rsplit("_", 2)[0])
                dest = f.with_name(f"{label}_{_created(f):%Y%m%d_%H%M%S}.tar.gz")
                if not dest.exists():
                    f.rename(dest)


def _purge_leftovers(server_id: int):
    """Dossiers de travail d'une opération coupée (panel redémarré). À n'appeler
    que sous _exclusive : aucun n'appartient alors à une opération en cours."""
    for backup_type in BACKUP_TYPES:
        for path in _get_backup_dir(server_id, backup_type).iterdir():
            if path.is_dir() and path.name.startswith(("_temp_", "_restore_")):
                shutil.rmtree(path, ignore_errors=True)


def _publish(partial: Path, dest: Path):
    """Met un fichier terminé à sa place : entier ou absent, même après une coupure de courant."""
    with open(partial, "rb") as f:
        os.fsync(f.fileno())
    os.replace(partial, dest)
    folder = os.open(dest.parent, os.O_RDONLY)
    try:
        os.fsync(folder)
    finally:
        os.close(folder)


def _archive_folders(container, server_id: int, folders: list, archive: Path, compresslevel: int = 9):
    """
    Copie des dossiers du conteneur dans une archive .tar.gz.

    1. Copie les données du conteneur Docker dans un dossier temporaire
    2. Les compresse, toujours dans ce dossier temporaire
    3. Publie l'archive : une sauvegarde listée est une sauvegarde complète
    """
    name = _backup_id(archive)
    temp_dir = archive.with_name(f"_temp_{name}")
    try:
        # 1. Copier les données du conteneur (seule étape où Minecraft n'enregistre plus)
        temp_dir.mkdir(parents=True, exist_ok=True)
        copies = {path: temp_dir / f"container_data_{i}.tar" for i, path in enumerate(folders)}
        with _world_on_disk(container, server_id):
            for path, raw in copies.items():
                _copy_data(container, path, raw)

        # 2. Compresser en .tar.gz, chaque fichier sous son chemin complet
        partial = temp_dir / "archive.tar.gz"
        with tarfile.open(partial, "w:gz", compresslevel=compresslevel) as out:
            for path, raw in copies.items():
                parent = name + posixpath.dirname(path).rstrip("/")
                with tarfile.open(raw, "r:") as source:
                    for member in source:
                        _copy_member(source, member, out, lambda path: f"{parent}/{path}")

        # 3. Publier
        _publish(partial, archive)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


@_exclusive("sauvegarde")
def create_backup(
    server_id: int,
    server_name: str,
    docker_id: str,
    custom_name: str = None,
    backup_type: str = "manual",
    game_type: str = "custom",
) -> dict:
    """
    Crée une sauvegarde des données d'un serveur.

    Args:
        server_id:   ID du serveur en base
        server_name: Nom du serveur (pour le nom du fichier)
        docker_id:   ID du conteneur Docker
        custom_name: Nom personnalisé pour la sauvegarde (optionnel)
        backup_type: "auto" ou "manual"
        game_type:   Jeu du serveur, qui dit où sont ses données (cf. games_config)
    """
    check_supported(game_type)
    refusal = restore_refusal(server_id)
    if refusal:  # elle archiverait un monde à moitié remplacé
        raise RuntimeError(refusal)

    # Migration des anciens backups
    _migrate_legacy_backups(server_id)
    _purge_leftovers(server_id)

    # Vérifier la limite pour les backups manuels
    if backup_type == "manual":
        existing = list_backups(server_id, backup_type="manual")
        if len(existing) >= 10:
            raise RuntimeError("Limite de 10 sauvegardes manuelles atteinte. Supprime une sauvegarde avant d'en créer une nouvelle.")

    try:
        import docker
        client = docker.from_env()
        container = client.containers.get(docker_id)
    except Exception as e:
        raise RuntimeError(f"Conteneur Docker non trouvé: {e}")

    backup_dir = _get_backup_dir(server_id, backup_type)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    
    if custom_name and custom_name.strip():
        backup_name = f"{_safe_label(custom_name)}_{timestamp}"
    else:
        safe_name = _safe_label(server_name.lower().replace('_', '-'))
        prefix = "auto" if backup_type == "auto" else safe_name
        backup_name = f"{prefix}_{timestamp}"
    
    backup_path = backup_dir / f"{backup_name}.tar.gz"

    try:
        _archive_folders(container, server_id, _data_paths(container, game_type), backup_path)

        size_bytes = backup_path.stat().st_size
        size_mb = round(size_bytes / (1024 * 1024), 1)

        logger.info(f"Sauvegarde créée [{backup_type}]: {backup_path.name} ({size_mb} Mo)")

        return {
            "id": backup_name,
            "filename": backup_path.name,
            "backup_type": backup_type,
            "created_at": datetime.now().isoformat(),
            "size_mb": size_mb,
            "size_bytes": size_bytes,
        }

    except Exception as e:
        raise RuntimeError(f"Erreur lors de la sauvegarde: {e}")


def list_backups(server_id: int, backup_type: str = None) -> list:
    """
    Retourne la liste des sauvegardes d'un serveur, la plus récente en premier.
    
    Args:
        backup_type: "auto", "manual", ou None pour toutes
    """
    # Migration des anciens backups
    _migrate_legacy_backups(server_id)

    results = []
    types_to_scan = [backup_type] if backup_type else ["auto", "manual"]

    for btype in types_to_scan:
        backup_dir = _get_backup_dir(server_id, btype)
        for f in sorted(backup_dir.glob("*.tar.gz"), key=lambda f: (_created(f), f.name), reverse=True):
            stat = f.stat()
            results.append({
                "id": _backup_id(f),
                "filename": f.name,
                "backup_type": btype,
                "created_at": _created(f).strftime("%d/%m/%Y %H:%M"),
                "size_mb": round(stat.st_size / (1024 * 1024), 1),
                "size_bytes": stat.st_size,
            })

    return results


def _refuse_previous_state(server_id: int, backup_id: str):
    """La copie de l'état d'avant reste en place tant qu'une restauration peut en avoir besoin."""
    refusal = restore_refusal(server_id)
    if refusal and backup_id.startswith(f"{_PREVIOUS_STATE}_"):
        raise RuntimeError(f"Cette sauvegarde garde l'état d'avant la restauration. {refusal}")


def rename_backup(server_id: int, backup_id: str, new_name: str, backup_type: str = "manual") -> dict:
    """Renomme une sauvegarde."""
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte du backup_id source (anti renommage d'un fichier arbitraire).
    old_path = _resolve_backup_path(backup_dir, backup_id)

    if not old_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")
    _refuse_previous_state(server_id, backup_id)

    # Le nouveau nom garde la date de la sauvegarde
    new_id = f"{_safe_label(new_name)}_{_created(old_path):%Y%m%d_%H%M%S}"
    new_path = _resolve_backup_path(backup_dir, new_id)

    if new_path.exists():
        raise RuntimeError(f"Une sauvegarde avec ce nom existe déjà")

    old_path.rename(new_path)
    logger.info(f"Sauvegarde renommée: {backup_id} -> {new_id}")

    stat = new_path.stat()
    return {
        "id": new_id,
        "filename": new_path.name,
        "size_mb": round(stat.st_size / (1024 * 1024), 1),
        "message": "Sauvegarde renommée",
    }


def _cut_restore(server_id: int) -> Optional[dict]:
    """Ce que dit la marque d'une restauration coupée, ou None sans marque. Illisible, elle
    bloque toujours, mais ne dit plus rien (valeurs à None)."""
    marker = BACKUPS_DIR / str(server_id) / _RESTORE_MARKER
    try:
        cut = json.loads(marker.read_text("utf-8"))
        copy = _resolve_backup_path(marker.parent / "manual", cut["copy"])
        return {"backup": cut["backup"], "date": datetime.fromisoformat(cut["date"]),
                "folders": cut["folders"], "copy": copy if copy.exists() else None}
    except FileNotFoundError:
        return None
    except Exception:
        return dict.fromkeys(("backup", "date", "folders", "copy"))


def _cut_message(server_id: int) -> Optional[str]:
    """Que faire de la restauration coupée de ce serveur, ou None s'il n'y en a pas."""
    cut = _cut_restore(server_id)
    if cut is None:
        return None
    which, undo = "Une restauration", ""
    if cut["backup"]:
        which = f"La restauration de « {cut['backup']} », lancée le {cut['date']:%d/%m/%Y} à {cut['date']:%H:%M},"
    if cut["copy"]:
        undo = f"restaure « {_backup_id(cut['copy'])} » pour revenir à l'état d'avant, ou "
    return (f"{which} a été coupée : les données du serveur sont à moitié remplacées. "
            f"Dans Sauvegardes, {undo}relance une restauration.")


def _require_stopped(container):
    # En pause ou en redémarrage, il réécrirait son monde par-dessus la restauration
    if container.status not in ("exited", "created", "dead"):
        raise RuntimeError("Arrête le serveur avant de restaurer une sauvegarde")


def _keep_previous_state(container, server_id: int, backup_id: str, folders: list, temp_dir: Path) -> Path:
    """Copie ces dossiers dans une sauvegarde listée, puis pose la marque qui bloque le
    serveur. Rend la copie ; un échec ne laisse ni l'une ni l'autre."""
    date = datetime.now()
    while (copy := _get_backup_dir(server_id) / f"{_PREVIOUS_STATE}_{date:%Y%m%d_%H%M%S}.tar.gz").exists():
        date += timedelta(seconds=1)  # une sauvegarde de l'utilisateur a pris ce nom
    marker = BACKUPS_DIR / str(server_id) / _RESTORE_MARKER
    try:
        # Sans compresser : elle ne sert que le temps de la restauration
        _archive_folders(container, server_id, folders, copy, compresslevel=0)
        container.reload()  # la copie a pu durer des minutes
        _require_stopped(container)
        partial = temp_dir / _RESTORE_MARKER
        partial.write_text(json.dumps({"backup": backup_id, "copy": _backup_id(copy), "folders": folders,
                                       "date": date.isoformat(timespec="seconds")}), "utf-8")
        _publish(partial, marker)
    except Exception:
        marker.unlink(missing_ok=True)
        copy.unlink(missing_ok=True)
        raise
    return copy


def _replace_data(container, archive: Path, folders: list, tar: Path):
    """Vide ces dossiers, puis y pose le contenu de l'archive (déjà dans `tar`, ou à y mettre)."""
    for path in folders:
        container_files.empty(container, path)
    # Un vidage coupé a pu emporter le dossier lui-même : le reprendre dans l'archive, sinon
    # Docker le recréerait en root et le jeu n'y écrirait plus
    missing = [path for path in folders if not container_files.is_folder(container, path)]
    if missing or not tar.exists():
        _unwrap_archive(archive, tar, folders, missing)
    # À partir de la racine : un lien qui sort du dossier d'extraction arrêterait
    # Docker au milieu du monde
    with open(tar, "rb") as f:
        if not container.put_archive("/", f):
            raise RuntimeError("Docker a refusé les données")


@_exclusive("restauration")
def restore_backup(server_id: int, backup_id: str, docker_id: str, backup_type: str = "manual") -> bool:
    """
    Remet les dossiers de données d'un serveur exactement dans l'état d'une sauvegarde.

    ⚠️ Le serveur DOIT être arrêté avant de restaurer.

    1. Vérifie sans rien toucher tout ce qui peut l'être, dont l'archive en entier
    2. Copie l'état actuel, puis pose une marque : tant qu'elle est là, rien ne démarre
    3. Vide les dossiers et y pose l'archive ; si ça échoue, remet l'état d'avant
    4. Retire la marque, puis la copie

    Coupée en route (site tué), elle se refait, ou s'annule en restaurant la copie.
    """
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte du backup_id + confinement sous backup_dir (anti
    # sélection d'archive arbitraire via `..`/`/`).
    backup_path = _resolve_backup_path(backup_dir, backup_id)

    if not backup_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")

    try:
        import docker
        # Délai long : hors volume, Docker ne répond qu'une fois le dossier vidé
        client = docker.from_env(timeout=600)
        container = client.containers.get(docker_id)
    except Exception as e:
        raise RuntimeError(f"Conteneur Docker non trouvé: {e}")
    _require_stopped(container)

    temp_dir = backup_dir / f"_restore_{backup_id}"
    restore_tar = temp_dir / "restore.tar"

    try:
        # 1. Vérifier
        _purge_leftovers(server_id)
        temp_dir.mkdir(parents=True, exist_ok=True)
        found = _unwrap_archive(backup_path, restore_tar, [*container_files.volumes(container), *_KNOWN_PATHS])
        folders = sorted(_outermost(found))
        if len(folders) < len(found):
            # Un dossier rangé dans un autre sera supprimé avec lui : relire l'archive sans le
            # mettre à part, sinon Docker le recréerait en root et le jeu n'y écrirait plus
            _unwrap_archive(backup_path, restore_tar, folders)
        cut = _cut_restore(server_id)
        if cut and cut["folders"] not in (None, folders):
            first = f"« {_backup_id(cut['copy'])} »" if cut["copy"] else "une sauvegarde qui les couvre"
            raise RuntimeError("cette sauvegarde ne couvre pas les mêmes dossiers que la restauration "
                               f"coupée ({', '.join(cut['folders'])}) : restaure d'abord {first}")
        for path in folders:
            # Absent après une coupure, c'est elle qui l'a emporté : l'archive va le rendre
            if not cut and not container_files.is_folder(container, path):
                raise RuntimeError(f"cette sauvegarde contient {path}, un dossier que ce serveur n'a pas")
            container_files.empty(container, path, dry_run=True)

        # 2. Garder l'état d'avant : celui de la première tentative si elle a été coupée
        if cut:
            copy = cut["copy"]
        else:
            copy = _keep_previous_state(container, server_id, backup_id, folders, temp_dir)

        # 3. Remplacer les données ; en cas d'échec, une seconde fois avec la copie
        failure = None
        for archive in (backup_path, copy):
            try:
                _replace_data(container, archive, folders, restore_tar)
                break
            except Exception as e:
                logger.error(f"Serveur #{server_id} : échec en restaurant {_backup_id(archive)}: {e}")
                failure = failure or e
                if copy in (None, archive):
                    raise RuntimeError(f"{failure}. {_cut_message(server_id)}")
                restore_tar.unlink()  # la place qu'il faut pour relire la copie

        # 4. Terminé, une fois tout écrit sur le disque : sinon une coupure de courant
        # laisserait des fichiers incomplets, sans marque et sans copie
        os.sync()
        (BACKUPS_DIR / str(server_id) / _RESTORE_MARKER).unlink()
        if copy:
            copy.unlink(missing_ok=True)
        if failure:
            raise RuntimeError(f"{failure}. Le serveur est revenu à son état d'avant.")

        logger.info(f"Sauvegarde restaurée: {backup_id}")
        return True

    except Exception as e:
        raise RuntimeError(f"Erreur lors de la restauration: {e}")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def delete_backup(server_id: int, backup_id: str, backup_type: str = "manual") -> bool:
    """Supprime une sauvegarde."""
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte (anti suppression d'un fichier arbitraire via `..`/`/`).
    backup_path = _resolve_backup_path(backup_dir, backup_id)

    if not backup_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")
    _refuse_previous_state(server_id, backup_id)

    backup_path.unlink()
    logger.info(f"Sauvegarde supprimée [{backup_type}]: {backup_id}")
    return True


def set_aside(server_id: int, server_name: str) -> Optional[Path]:
    """Range à part, d'un bloc, les sauvegardes d'un serveur supprimé : le prochain
    serveur créé reprendra son numéro. Rend leur nouveau dossier, s'il y en avait."""
    source = BACKUPS_DIR / str(server_id)
    (source / _AUTOSAVE_MARKER).unlink(missing_ok=True)
    if not any(path.is_file() for path in source.rglob("*")):
        return None
    dest = BACKUPS_DIR / "_supprimes" / (
        f"{server_id}-{_safe_label(server_name.lower())}-{datetime.now():%Y%m%d_%H%M%S}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    source.rename(dest)
    logger.info(f"Sauvegardes du serveur #{server_id} mises de côté : {dest}")
    return dest


def cleanup_old_backups(server_id: int, keep: int = 10, backup_type: str = "auto"):
    """
    Supprime les anciennes sauvegardes, ne garde que les X plus récentes.
    Ne s'applique qu'aux backups du type spécifié (par défaut: auto).
    Appelée automatiquement après chaque nouveau backup auto.
    """
    backups = list_backups(server_id, backup_type=backup_type)
    if len(backups) > keep:
        for old_backup in backups[keep:]:
            try:
                delete_backup(server_id, old_backup["id"], backup_type=backup_type)
            except Exception:
                pass
