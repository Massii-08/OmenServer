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
"""

import os
import posixpath
import re
import shutil
import tarfile
import logging
import threading
import unicodedata
from contextlib import contextmanager
from datetime import datetime
from functools import wraps
from pathlib import Path
from typing import Dict, Optional

from backend.config import settings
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

# backup_id : alphanum + . _ - uniquement (pas de `/`, `..`, NUL → anti path-traversal)
_BACKUP_ID_RE = re.compile(r'^[A-Za-z0-9._-]+\Z')

# Opération en cours par serveur : restaurer pendant une sauvegarde archiverait
# un monde à moitié remplacé.
_running: Dict[int, str] = {}
_running_lock = threading.Lock()


class Busy(RuntimeError):
    """Une autre opération est en cours sur les données de ce serveur."""


class Unsupported(RuntimeError):
    """On ne sait pas où sont les données de ce jeu : mieux vaut le dire que copier à côté."""


@contextmanager
def exclusive(server_id: int, operation: str):
    """Une seule sauvegarde, restauration ou suppression à la fois par serveur."""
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


def _exclusive(operation: str):
    def decorate(func):
        @wraps(func)
        def wrapper(server_id: int, *args, **kwargs):
            with exclusive(server_id, operation):
                return func(server_id, *args, **kwargs)
        return wrapper
    return decorate


def is_restoring(server_id: int) -> bool:
    """Vrai tant qu'une restauration écrit dans le conteneur de ce serveur."""
    return _running.get(server_id) == "restauration"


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


def _inside(path: str, folder: str) -> bool:
    return f"{path}/".startswith(f"{folder}/")


def _volumes(container) -> list:
    return [mount["Destination"] for mount in container.attrs.get("Mounts") or []]


def _data_paths(container, game_type: str) -> list:
    """Dossiers à sauvegarder : ceux du jeu s'ils sont connus, sinon les volumes de
    l'image et les dossiers de données habituels qui n'en font pas partie."""
    paths = get_game_config(game_type).get("data_paths")
    if paths is None:
        paths = _volumes(container)
        for path in DATA_PATHS:
            found = _locate(container, path)
            if found and not any(_inside(found, folder) for folder in paths):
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
    # Un dossier rangé dans un autre est déjà copié avec lui
    return [p for p in paths if not any(p != folder and _inside(p, folder) for folder in paths)]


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


def _unwrap_archive(archive: Path, dest: Path, folders) -> list:
    """Réécrit `<nom>/data/world/…` en `data/world/…` et rend ceux de `folders` (`/data`)
    que l'archive contient. Rien n'est extrait sur la machine hôte."""
    folders = sorted(folders, key=len, reverse=True)  # le plus précis d'abord
    found = []

    def folder_of(path):
        if path.startswith("/") or ".." in path.split("/"):
            raise RuntimeError(f"Membre d'archive non sûr : {path}")
        target = "/" + path.partition("/")[2]
        folder = next((f for f in folders if _inside(target, f)), None)
        if folder is None:
            raise RuntimeError(f"cette sauvegarde contient {target}, qui n'a pas sa place dans ce serveur")
        return folder, target == folder

    with tarfile.open(archive, "r:gz") as source, tarfile.open(dest, "w") as out:
        for member in source:
            if "/" not in member.name:
                continue  # dossier qui emballe toute la sauvegarde
            folder, is_folder = folder_of(member.name)
            if member.islnk():
                folder_of(member.linkname)
            if folder not in found:
                found.append(folder)
            if not is_folder:
                _copy_member(source, member, out, lambda path: path.partition("/")[2])
        # Aller au bout du fichier contrôle aussi sa somme de contrôle
        while source.fileobj.read(1 << 20):
            pass
    if not found:
        raise RuntimeError("Archive vide")
    return found


def _rcon(container, command: str) -> bool:
    try:
        return container.exec_run(["rcon-cli", command])[0] == 0
    except Exception:
        return False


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
    if not _rcon(container, "save-off"):
        marker.unlink(missing_ok=True)
        yield
        return
    try:
        if not _rcon(container, "save-all flush"):
            logger.warning(f"Sauvegarde serveur #{server_id} : écriture complète du monde refusée")
        yield
    finally:
        if _rcon(container, "save-on"):
            marker.unlink(missing_ok=True)
        else:
            logger.error(f"Serveur #{server_id} : enregistrement automatique NON rétabli")


def resume_autosaves(docker_ids: Dict[int, str]) -> None:
    """Au démarrage du panel : rend l'enregistrement automatique aux serveurs
    dont la sauvegarde a été coupée en pleine copie ({server_id: docker_id})."""
    for server_id, docker_id in docker_ids.items():
        marker = BACKUPS_DIR / str(server_id) / _AUTOSAVE_MARKER
        if not marker.exists():
            continue
        try:
            import docker
            # Délai court : le site attend cette ligne pour démarrer
            container = docker.from_env(timeout=10).containers.get(docker_id)
        except Exception as e:
            logger.warning(f"Serveur #{server_id} : enregistrement automatique à vérifier ({e})")
            continue
        # Arrêté : Minecraft le réactive de lui-même au prochain démarrage
        if container.status != "running" or _rcon(container, "save-on"):
            marker.unlink(missing_ok=True)
        else:
            logger.error(f"Serveur #{server_id} : enregistrement automatique NON rétabli")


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

    1. Copie les données du conteneur Docker dans un dossier temporaire
    2. Les compresse en .tar.gz, toujours dans ce dossier temporaire
    3. Publie l'archive : une sauvegarde listée est une sauvegarde complète

    Args:
        server_id:   ID du serveur en base
        server_name: Nom du serveur (pour le nom du fichier)
        docker_id:   ID du conteneur Docker
        custom_name: Nom personnalisé pour la sauvegarde (optionnel)
        backup_type: "auto" ou "manual"
        game_type:   Jeu du serveur, qui dit où sont ses données (cf. games_config)
    """
    check_supported(game_type)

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
    temp_dir = backup_dir / f"_temp_{backup_name}"

    try:
        # 1. Copier les données du conteneur (seule étape où Minecraft n'enregistre plus)
        temp_dir.mkdir(parents=True, exist_ok=True)
        copies = {path: temp_dir / f"container_data_{i}.tar"
                  for i, path in enumerate(_data_paths(container, game_type))}
        with _world_on_disk(container, server_id):
            for path, raw in copies.items():
                _copy_data(container, path, raw)

        # 2. Compresser en .tar.gz, chaque fichier sous son chemin complet
        partial = temp_dir / "archive.tar.gz"
        with tarfile.open(partial, "w:gz") as out:
            for path, raw in copies.items():
                parent = backup_name + posixpath.dirname(path).rstrip("/")
                with tarfile.open(raw, "r:") as source:
                    for member in source:
                        _copy_member(source, member, out, lambda name: f"{parent}/{name}")
        with open(partial, "rb") as f:
            os.fsync(f.fileno())
        os.replace(partial, backup_path)

        # 3. Nettoyer le dossier temporaire
        shutil.rmtree(temp_dir, ignore_errors=True)

        # 4. Calculer la taille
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
        # Nettoyer en cas d'erreur
        shutil.rmtree(temp_dir, ignore_errors=True)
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


def rename_backup(server_id: int, backup_id: str, new_name: str, backup_type: str = "manual") -> dict:
    """Renomme une sauvegarde."""
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte du backup_id source (anti renommage d'un fichier arbitraire).
    old_path = _resolve_backup_path(backup_dir, backup_id)

    if not old_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")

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


@_exclusive("restauration")
def restore_backup(server_id: int, backup_id: str, docker_id: str, backup_type: str = "manual") -> bool:
    """
    Restaure une sauvegarde dans le conteneur Docker.

    ⚠️ Le serveur DOIT être arrêté avant de restaurer.

    1. Relit l'archive en entier : abîmée, elle ne touche à rien
    2. Copie les fichiers dans le conteneur
    """
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte du backup_id + confinement sous backup_dir (anti
    # sélection d'archive arbitraire via `..`/`/`).
    backup_path = _resolve_backup_path(backup_dir, backup_id)

    if not backup_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")

    try:
        import docker
        client = docker.from_env()
        container = client.containers.get(docker_id)

        # Vérifier que le serveur est arrêté (en pause ou en redémarrage, il
        # réécrirait son monde par-dessus la restauration)
        if container.status not in ("exited", "created", "dead"):
            raise RuntimeError("Arrête le serveur avant de restaurer une sauvegarde")

    except RuntimeError:
        raise
    except Exception as e:
        raise RuntimeError(f"Conteneur Docker non trouvé: {e}")

    temp_dir = backup_dir / f"_restore_{backup_id}"

    try:
        # 1. Relire l'archive en entier
        _purge_leftovers(server_id)
        temp_dir.mkdir(parents=True, exist_ok=True)
        restore_tar = temp_dir / "restore.tar"
        for path in _unwrap_archive(backup_path, restore_tar, [*_volumes(container), *_KNOWN_PATHS]):
            if _locate(container, path) != path:
                raise RuntimeError(f"cette sauvegarde contient {path}, un dossier que ce serveur n'a pas")

        # 2. Envoyer au conteneur, à partir de sa racine : un lien qui sort du
        # dossier d'extraction arrêterait Docker au milieu du monde
        with open(restore_tar, "rb") as f:
            if not container.put_archive("/", f):
                raise RuntimeError("Docker a refusé les données")

        # 3. Nettoyer
        shutil.rmtree(temp_dir, ignore_errors=True)

        logger.info(f"Sauvegarde restaurée: {backup_id}")
        return True

    except Exception as e:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise RuntimeError(f"Erreur lors de la restauration: {e}")


def delete_backup(server_id: int, backup_id: str, backup_type: str = "manual") -> bool:
    """Supprime une sauvegarde."""
    backup_dir = _get_backup_dir(server_id, backup_type)
    # Validation stricte (anti suppression d'un fichier arbitraire via `..`/`/`).
    backup_path = _resolve_backup_path(backup_dir, backup_id)

    if not backup_path.exists():
        raise RuntimeError(f"Sauvegarde '{backup_id}' non trouvée")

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
