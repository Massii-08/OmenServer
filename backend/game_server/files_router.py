"""
Routes Fichiers — Explorateur de fichiers dans le conteneur Docker.

Permet de naviguer, lire, écrire, créer et supprimer des fichiers
directement dans le conteneur Docker du serveur.

Routes:
    GET    /api/servers/{id}/files?path=/         → Lister les fichiers
    GET    /api/servers/{id}/files/content?path=  → Lire un fichier
    PUT    /api/servers/{id}/files/content         → Écrire dans un fichier
    POST   /api/servers/{id}/files/mkdir            → Créer un dossier
    DELETE /api/servers/{id}/files?path=            → Supprimer un fichier/dossier
    POST   /api/servers/{id}/files/rename           → Renommer un fichier
"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import require_resource_access
from backend.game_server.models import GameServer
from backend.game_server import container_files
from backend.game_server.settings_router import _get_server_or_404, _get_writable_server, _http_errors

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/servers", tags=["Fichiers"])

# Base path inside the container
BASE_PATH = "/data"


class FileWriteRequest(BaseModel):
    path: str
    content: str


class MkdirRequest(BaseModel):
    path: str


class RenameRequest(BaseModel):
    old_path: str
    new_path: str


def _safe_path(path: str) -> str:
    """Le chemin dans le conteneur, toujours sous BASE_PATH."""
    import posixpath
    import re
    # Aucun shell derrière (container_files) : les autres signes sont permis, de
    # vrais noms en ont (« Mod (1).jar »). La liste se lit ligne par ligne.
    if re.search(r"[\0\r\n]", path):
        raise HTTPException(status_code=400, detail="Caractères interdits dans le chemin")
    # Normaliser le chemin
    clean = posixpath.normpath(path)
    # Construire le chemin complet sous BASE_PATH
    if clean.startswith("/"):
        full = posixpath.normpath(BASE_PATH + clean)
    else:
        full = posixpath.normpath(BASE_PATH + "/" + clean)
    # Vérification critique : le chemin résolu doit rester sous BASE_PATH
    if not full.startswith(BASE_PATH + "/") and full != BASE_PATH:
        raise HTTPException(status_code=400, detail="Chemin invalide — accès hors zone autorisée")
    return full


@router.get("/{server_id}/files")
def list_files(
    server_id: int,
    path: str = Query("/", description="Chemin relatif au dossier du serveur"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les fichiers et dossiers à un chemin donné."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    full_path = _safe_path(path)

    with _http_errors():
        files = container_files.listdir(server.docker_id, full_path)
    if files is None:
        return {"files": [], "path": path, "error": "Dossier introuvable"}

    # Tri: dossiers d'abord, puis fichiers
    files.sort(key=lambda f: (not f["is_dir"], f["name"].lower()))
    return {"files": files, "path": path}


@router.get("/{server_id}/files/content")
def read_file(
    server_id: int,
    path: str = Query(..., description="Chemin du fichier à lire"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lit le contenu d'un fichier texte."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    full_path = _safe_path(path)

    with _http_errors():
        content = container_files.read(server.docker_id, full_path, container_files.MAX_EDIT)
    if content is None:
        raise HTTPException(status_code=404, detail="Fichier introuvable")
    return {"path": path, "content": container_files.decode(content), "filename": path.split("/")[-1]}


@router.put("/{server_id}/files/content")
def write_file(
    server_id: int,
    request: FileWriteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Écrit du contenu dans un fichier."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    full_path = _safe_path(request.path)

    with _http_errors():
        container_files.write_text(server.docker_id, full_path, request.content)
    return {"message": f"Fichier sauvegardé", "path": request.path}


@router.post("/{server_id}/files/mkdir")
def make_directory(
    server_id: int,
    request: MkdirRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Crée un nouveau dossier."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    full_path = _safe_path(request.path)

    with _http_errors():
        container_files.mkdir(server.docker_id, full_path)
    return {"message": f"Dossier créé", "path": request.path}


@router.delete("/{server_id}/files")
def delete_file(
    server_id: int,
    path: str = Query(..., description="Chemin du fichier/dossier à supprimer"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime un fichier ou dossier."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    full_path = _safe_path(path)

    # Interdire la suppression de la racine
    if full_path == BASE_PATH or full_path == BASE_PATH + "/":
        raise HTTPException(status_code=400, detail="Impossible de supprimer la racine")

    with _http_errors():
        container_files.remove(server.docker_id, full_path)
    return {"message": f"Supprimé", "path": path}


@router.post("/{server_id}/files/rename")
def rename_file(
    server_id: int,
    request: RenameRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Renomme un fichier ou dossier."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    old = _safe_path(request.old_path)
    new = _safe_path(request.new_path)

    with _http_errors():
        container_files.rename(server.docker_id, old, new)
    return {"message": f"Renommé", "old": request.old_path, "new": request.new_path}


@router.post("/{server_id}/files/upload")
def upload_file(
    server_id: int,
    path: str = Form("/", description="Dossier destination"),
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Upload un fichier dans le conteneur Docker (max 100 Mo)."""
    import os as _os_up

    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    # Mesurer sans charger en mémoire (max 100 Mo)
    size = file.file.seek(0, _os_up.SEEK_END)
    file.file.seek(0)
    if size > 100 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Fichier trop volumineux (max 100 Mo)")

    raw_filename = file.filename or "uploaded_file"
    # Sécurité (tar member traversal) : on ne garde QUE le nom de base. Un
    # filename client type "../../etc/passwd" ne doit pas écrire hors de dest_dir
    # à l'intérieur du conteneur (put_archive respecte le name du TarInfo).
    if ".." in raw_filename or "/" in raw_filename or "\\" in raw_filename:
        raise HTTPException(status_code=400, detail="Nom de fichier invalide")
    filename = _os_up.path.basename(raw_filename)
    if not filename or filename in (".", ".."):
        raise HTTPException(status_code=400, detail="Nom de fichier invalide")

    # Vérifier l'extension du fichier (whitelist de sécurité)
    import os as _os
    allowed_extensions = {
        ".jar", ".zip", ".gz", ".tar", ".json", ".yml", ".yaml",
        ".properties", ".txt", ".cfg", ".conf", ".toml", ".ini",
        ".png", ".jpg", ".jpeg", ".gif", ".ico", ".svg",
        ".sk", ".lua", ".js", ".css", ".html", ".mcmeta",
        ".dat", ".dat_old", ".nbt", ".mca", ".log",
    }
    _, ext = _os.path.splitext(filename.lower())
    if ext and ext not in allowed_extensions:
        raise HTTPException(
            status_code=400,
            detail=f"Extension '{ext}' non autorisée. Extensions permises : {', '.join(sorted(allowed_extensions))}"
        )

    dest = _safe_path(f"{path}/{filename}")

    with _http_errors():
        container_files.write(server.docker_id, dest, file.file, size)

    size_mb = round(size / (1024 * 1024), 2)
    logger.info(f"Fichier uploadé ({size_mb} Mo) -> {dest}")
    return {
        "message": f"{filename} uploadé ({size_mb} Mo)",
        "filename": filename,
        "path": path,
    }
