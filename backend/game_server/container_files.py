"""
Fichiers d'un serveur — lire, écrire, lister et déplacer dans son conteneur.

Les contenus passent par les archives de l'API Docker, qui répond que le serveur
soit allumé ou éteint : aucun fichier du serveur n'est posé sur la machine hôte.
Les commandes partent en liste d'arguments, jamais par un shell.

Deux sortes d'échec, à ne pas confondre avec « le fichier n'existe pas » (None) :
- ValueError   : demande refusée, le message est pour l'utilisateur ;
- RuntimeError : Docker ou le conteneur n'a pas pu répondre.
"""

import io
import logging
import posixpath
import stat
import subprocess
import tarfile
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime
from typing import List, Optional

from backend.game_server import docker_manager

logger = logging.getLogger(__name__)

# Au-delà, l'éditeur du site n'ouvre pas le fichier
MAX_EDIT = 1024 * 1024

# Bit « dossier » du champ `mode` rendu par Docker (os.ModeDir de Go)
_IS_DIR = 1 << 31

_TURN_ON = "Allume le serveur d'abord : éteint, on ne peut modifier que les fichiers de ses volumes"


@contextmanager
def _container(docker_id: str):
    """Le conteneur ; toute panne Docker en sort en RuntimeError."""
    client = docker_manager._get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        yield client.containers.get(docker_id)
    except (ValueError, RuntimeError):
        raise
    except Exception as e:
        logger.error(f"Fichiers du serveur inaccessibles: {e}")
        raise RuntimeError(f"Fichiers du serveur inaccessibles: {e}")


class AlreadyExists(ValueError):
    """Le nom voulu est pris ; rien n'a été modifié."""


class _Stream:
    """Le flux de morceaux rendu par Docker, lu comme un fichier."""

    def __init__(self, chunks):
        self._chunks, self._rest = chunks, b""

    def read(self, size):
        while len(self._rest) < size:
            chunk = next(self._chunks, None)
            if chunk is None:
                break
            self._rest += chunk
        data, self._rest = self._rest[:size], self._rest[size:]
        return data


def _stat(container, path: str):
    """(chemin réel, infos Docker), ou None si rien ne porte ce chemin.

    Docker décrit un lien symbolique tel quel, avec sa cible résolue DANS le
    conteneur : c'est elle qu'on suit, jamais le lien."""
    for _ in range(2):
        try:
            chunks, info = container.get_archive(path)
        except Exception as e:
            if getattr(e, "status_code", None) == 404:
                return None
            raise
        chunks.close()
        if not info.get("linkTarget"):
            return path, info
        path = info["linkTarget"]
    raise RuntimeError(f"Lien symbolique illisible: {path}")


def _member(container, path: str, content: bool = False):
    """En-tête (propriétaire, droits) de `path` et, au besoin, son contenu."""
    chunks, _ = container.get_archive(path)
    try:
        with tarfile.open(fileobj=_Stream(chunks), mode="r|") as tar:
            member = tar.next()
            return member, tar.extractfile(member).read() if content and member.isreg() else b""
    finally:
        chunks.close()


def _is_dir(info: dict) -> bool:
    return bool(info["mode"] & _IS_DIR)


def is_folder(container, path: str) -> bool:
    """Ce chemin porte-t-il un vrai dossier, ni un fichier ni un lien ?"""
    found = _stat(container, path)
    return found is not None and found[0] == path and _is_dir(found[1])


def volumes(container) -> List[str]:
    """Les dossiers du conteneur où un volume est monté."""
    return [mount["Destination"] for mount in container.attrs.get("Mounts") or []]


def inside(path: str, folder: str) -> bool:
    return f"{path}/".startswith(f"{folder}/")


def _reachable(container, *paths) -> bool:
    """`_run` peut-il agir sur ces chemins ? Éteint, seulement dans les volumes :
    ailleurs, `rm` réussirait dans le conteneur jetable sans rien supprimer ici."""
    return container.status == "running" or all(
        any(inside(path, volume) for volume in volumes(container)) for path in paths)


def _run(container, args: List[str]):
    """(code retour, sortie, erreur) d'une commande sur les fichiers du serveur.
    Serveur éteint : dans un conteneur jetable qui monte les mêmes volumes."""
    if container.status == "running":
        code, (out, err) = container.exec_run(args, demux=True)
    else:
        r = subprocess.run(["docker", "run", "--rm", "--volumes-from", container.id, "busybox"] + args,
                           capture_output=True, timeout=60)
        code, out, err = r.returncode, r.stdout, r.stderr
    return code, (out or b"").decode("utf-8", "replace"), (err or b"").decode("utf-8", "replace").strip()


def _put(container, path: str, *members: tarfile.TarInfo, source=None):
    """Pose un fichier ou un dossier. Docker remplace ce qui porte déjà ce nom,
    y compris un dossier entier : l'appelant a vérifié avant."""
    with tempfile.TemporaryFile() as archive:
        with tarfile.open(fileobj=archive, mode="w") as tar:
            for member in members:
                member.name, member.mtime = posixpath.basename(path), int(time.time())
                tar.addfile(member, source)
        archive.seek(0)
        container.put_archive(posixpath.dirname(path), archive)


def _owned_like(member: tarfile.TarInfo, mode: int) -> tarfile.TarInfo:
    """Le serveur de jeu ne tourne pas en root : il doit garder la main sur ses
    fichiers, anciens comme nouveaux."""
    new = tarfile.TarInfo()
    new.uid, new.gid, new.mode = member.uid, member.gid, mode
    return new


def read(docker_id: str, path: str, max_bytes: int = None) -> Optional[bytes]:
    """Contenu d'un fichier, ou None s'il n'existe pas."""
    with _container(docker_id) as container:
        found = _stat(container, path)
        if found is None:
            return None
        path, info = found
        if _is_dir(info):
            raise ValueError("C'est un dossier, pas un fichier")
        if max_bytes and info["size"] > max_bytes:
            raise ValueError(f"Fichier trop volumineux (max {max_bytes // MAX_EDIT} Mo)")
        return _member(container, path, content=True)[1]


def write(docker_id: str, path: str, source, size: int = None):
    """Écrit un fichier entier (octets, ou fichier ouvert + taille). Un fichier
    déjà là garde son propriétaire et ses droits, un nouveau prend ceux du dossier."""
    if isinstance(source, bytes):
        source, size = io.BytesIO(source), len(source)
    with _container(docker_id) as container:
        found = _stat(container, path)
        if found and _is_dir(found[1]):
            raise ValueError("Un dossier porte déjà ce nom")
        if found:
            path = found[0]
            current, _ = _member(container, path)
            member = _owned_like(current, current.mode)
        else:
            parent = _stat(container, posixpath.dirname(path))
            if parent is None:
                raise ValueError("Dossier introuvable")
            member = _owned_like(_member(container, parent[0])[0], 0o644)
        member.size = size
        _put(container, path, member, source=source)


def decode(data: Optional[bytes]) -> str:
    """Texte d'un fichier : UTF-8, sinon Latin-1 (vieux fichiers Windows), qui
    redonne exactement les mêmes octets à l'enregistrement."""
    try:
        return (data or b"").decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def write_text(docker_id: str, path: str, text: str):
    """Enregistre un texte dans l'encodage du fichier déjà en place."""
    current = read(docker_id, path, 10 * MAX_EDIT) or b""
    try:
        current.decode("utf-8")
        encoding = "utf-8"
    except UnicodeDecodeError:
        encoding = "latin-1"
    try:
        data = text.encode(encoding)
    except UnicodeEncodeError as e:
        raise ValueError(f"Ce fichier n'est pas en UTF-8 : il ne peut pas contenir « {text[e.start]} »")
    write(docker_id, path, data)


def _entry(perms: str, size: int, mtime: float, name: str) -> dict:
    is_dir = perms.startswith("d")
    return {
        "name": posixpath.basename(name),
        "is_dir": is_dir,
        "size": 0 if is_dir else size,
        "modified": datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M"),
        "permissions": perms,
    }


def _list_archive(container, path: str) -> List[dict]:
    """Entrées d'un dossier d'après son archive : elle est lue en entier, mais Docker
    ne donne rien d'autre d'un serveur éteint, hors de ses volumes."""
    chunks, _ = container.get_archive(path)
    entries = []
    with tarfile.open(fileobj=_Stream(chunks), mode="r|") as tar:
        for member in tar:
            if member.name.count("/") == 1:
                kind = "d" if member.isdir() else "l" if member.issym() else "-"
                entries.append(_entry(kind + stat.filemode(member.mode)[1:],
                                      member.size, member.mtime, member.name))
    return entries


def listdir(docker_id: str, path: str) -> Optional[List[dict]]:
    """Entrées d'un dossier, ou None s'il n'existe pas."""
    with _container(docker_id) as container:
        if container.status != "running":
            found = _stat(container, path)
            if found is None:
                return None
            path = found[0]  # un lien peut mener hors des volumes
            if not _reachable(container, path):
                return _list_archive(container, path)
        code, out, err = _run(container, ["find", "-H", path, "-mindepth", "1", "-maxdepth", "1",
                                          "-exec", "stat", "-c", "%A|%s|%Y|%n", "{}", "+"])
        entries = []
        for line in out.split("\n"):  # pas splitlines() : un nom peut contenir U+2028
            parts = line.split("|", 3)
            if len(parts) < 4:
                continue
            perms, size, mtime, name = parts
            entries.append(_entry(perms, int(size), int(mtime), name))
        # Un fichier disparu pendant la liste donne aussi un code d'erreur
        if code != 0 and not entries:
            if _stat(container, path) is None:
                return None
            raise RuntimeError(f"Dossier illisible: {err}")
        return entries


def sizes(docker_id: str, paths: List[str]) -> dict:
    """Taille lisible (« 1.2G ») de chaque chemin."""
    if not paths:
        return {}
    with _container(docker_id) as container:
        _, out, _ = _run(container, ["du", "-sh"] + paths)
    return {path: size for size, _, path in (line.partition("\t") for line in out.split("\n"))}


def mkdir(docker_id: str, path: str):
    """Crée un dossier, et ceux qui manquent au-dessus."""
    with _container(docker_id) as container:
        missing = []
        while (found := _stat(container, path)) is None:
            missing.append(path)
            path = posixpath.dirname(path)
        if not _is_dir(found[1]):
            raise ValueError("Un fichier porte déjà ce nom")
        parent, _ = _member(container, found[0])
        for folder in reversed(missing):
            member = _owned_like(parent, 0o755)
            member.type = tarfile.DIRTYPE
            _put(container, folder, member)


def remove(docker_id: str, path: str):
    """Supprime un fichier ou un dossier entier."""
    with _container(docker_id) as container:
        if not _reachable(container, path):
            raise ValueError(_TURN_ON)
        code, _, err = _run(container, ["rm", "-rf", path])
        if code != 0 or _stat(container, path):
            raise RuntimeError(f"Suppression impossible: {err or 'le fichier est toujours là'}")


def empty(container, path: str, dry_run: bool = False):
    """Vide un dossier d'un serveur ÉTEINT ; le dossier reste, avec son propriétaire et ses
    droits. `dry_run` : s'assurer qu'on saura le faire, sans rien toucher."""
    if not is_folder(container, path):
        return  # coupé hors volume, un vidage laisse le dossier supprimé, ou devenu un fichier
    inner = [volume for volume in volumes(container) if volume != path and inside(volume, path)]
    kept = {path}  # Linux refuse de supprimer un point de montage et les dossiers au-dessus
    for folder in inner:
        while folder != path:
            kept.add(folder)
            folder = posixpath.dirname(folder)

    if _reachable(container, path):
        spared = [arg for folder in sorted(kept - {path}) for arg in ("!", "-path", folder)]
        # Sans délai : couper `docker` laisserait la suppression continuer toute seule, et
        # emporter ce qu'on repose ensuite. Le nom refuse un second vidage pendant le premier.
        r = subprocess.run(
            ["docker", "run", "--rm", "--name", f"omen-vidage-{container.id[:12]}",
             "--volumes-from", container.id, "busybox", "find", path,
             *(["-maxdepth", "0"] if dry_run else ["-mindepth", "1", *spared, "-delete"])],
            capture_output=True)
        if r.returncode != 0:
            raise RuntimeError(f"impossible de vider {path} : {r.stderr.decode('utf-8', 'replace').strip()}")
    elif inner:
        raise RuntimeError(f"impossible de vider {path} : un volume est monté dedans ({inner[0]})")
    elif not dry_run:
        # Docker met un fichier à la place du dossier entier, puis un dossier neuf
        folder, _ = _member(container, path)
        new = _owned_like(folder, folder.mode)
        new.type = tarfile.DIRTYPE
        _put(container, path, tarfile.TarInfo(), new)
    if dry_run:
        return

    # `find` annonce une réussite même quand un fichier a résisté
    chunks, _ = container.get_archive(path)
    try:
        with tarfile.open(fileobj=_Stream(chunks), mode="r|") as tar:
            for member in tar:
                left = posixpath.join(posixpath.dirname(path), member.name)
                if left not in kept:
                    raise RuntimeError(f"impossible de vider {path} : {left} est toujours là")
    finally:
        chunks.close()


def rename(docker_id: str, old: str, new: str):
    """Renomme ou déplace, sans jamais écraser."""
    with _container(docker_id) as container:
        if not _reachable(container, old, new):
            raise ValueError(_TURN_ON)
        if _stat(container, new):
            raise AlreadyExists("Un fichier ou un dossier de ce nom existe déjà")
        code, _, err = _run(container, ["mv", old, new])
        if code != 0:
            raise RuntimeError(f"Renommage impossible: {err}")
