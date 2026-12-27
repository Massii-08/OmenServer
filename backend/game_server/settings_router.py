"""
Routes Paramètres serveur — Lecture/écriture des fichiers de configuration.

Permet de lire et modifier server.properties et d'autres fichiers
de configuration directement dans le conteneur Docker.

Routes:
    GET  /api/servers/{id}/properties       → Lire les propriétés du serveur
    PUT  /api/servers/{id}/properties       → Modifier les propriétés
    GET  /api/servers/{id}/config/{file}    → Lire un fichier config quelconque
    PUT  /api/servers/{id}/config/{file}    → Écrire dans un fichier config
"""

import logging
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import require_resource_access
from backend.game_server.models import GameServer
from backend.game_server import container_files
from backend.game_server.router import _refuse_during_restore

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/servers", tags=["Paramètres serveur"])

# Emplacement dans l'image itzg/minecraft-server
PROPERTIES_PATH = "/data/server.properties"


# --- Schémas ---

class PropertiesUpdateRequest(BaseModel):
    """Données pour mettre à jour des propriétés du serveur."""
    properties: dict  # {"motd": "Mon serveur", "max-players": "20", ...}


class ConfigFileUpdateRequest(BaseModel):
    """Écrire du contenu brut dans un fichier config."""
    content: str


# --- Helpers ---

@contextmanager
def _http_errors():
    """Échecs de container_files → réponse de l'API : refusé (400, 404, 409) ou en panne (500)."""
    try:
        yield
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except container_files.AlreadyExists as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


def _get_server_or_404(server_id: int, db: Session) -> GameServer:
    """Récupère un serveur ou lève une 404."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Conteneur Docker non trouvé")
    return server


def _get_writable_server(server_id: int, db: Session) -> GameServer:
    """Comme _get_server_or_404, pour une route qui écrit : refusée pendant une restauration."""
    server = _get_server_or_404(server_id, db)
    _refuse_during_restore(server_id)
    return server


# --- Parsing server.properties ---

def _parse_properties(raw: str) -> dict:
    """Parse un fichier server.properties en dictionnaire."""
    props = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            key, _, value = line.partition("=")
            props[key.strip()] = value.strip()
    return props


def _build_properties(props: dict, original_raw: str) -> str:
    """
    Reconstruit le fichier server.properties en préservant l'ordre
    et les commentaires de l'original.
    """
    def line_for(key):
        # Un vrai retour à la ligne couperait le réglage en deux : `\\n` est son écriture
        return f"{key}={props[key]}".replace("\r", "").replace("\n", "\\n")

    lines = []
    seen_keys = set()
    for line in original_raw.splitlines():
        stripped = line.strip()
        if stripped.startswith("#") or not stripped:
            lines.append(line)
            continue
        if "=" in stripped:
            key, _, _ = stripped.partition("=")
            key = key.strip()
            seen_keys.add(key)
            if key in props:
                lines.append(line_for(key))
            else:
                lines.append(line)
        else:
            lines.append(line)
    # Ajouter les nouvelles clés
    for key in props:
        if key not in seen_keys:
            lines.append(line_for(key))
    return "\n".join(lines) + "\n"


# --- Routes ---

@router.get("/{server_id}/properties")
def get_properties(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lire toutes les propriétés du server.properties."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    with _http_errors():
        raw = container_files.decode(container_files.read(server.docker_id, PROPERTIES_PATH))
    return {"properties": _parse_properties(raw), "raw": raw}


@router.put("/{server_id}/properties")
def update_properties(
    server_id: int,
    request: PropertiesUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Modifier des propriétés dans server.properties.
    Seules les clés envoyées sont modifiées, les autres restent intactes.
    """
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    with _http_errors():
        # Lire l'original (illisible = on s'arrête : réécrire perdrait tout le reste)
        raw = container_files.decode(container_files.read(server.docker_id, PROPERTIES_PATH))
        current = _parse_properties(raw)

        # Fusionner les modifications
        current.update(request.properties)

        # Reconstruire et écrire
        container_files.write_text(server.docker_id, PROPERTIES_PATH, _build_properties(current, raw))

    return {"message": "Propriétés mises à jour", "properties": current}


@router.get("/{server_id}/config/{filename}")
def get_config_file(
    server_id: int,
    filename: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Lire un fichier de configuration du serveur.
    Fichiers autorisés : server.properties, spigot.yml, bukkit.yml,
    paper-global.yml, paper-world-defaults.yml
    """
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    allowed = [
        "server.properties", "spigot.yml", "bukkit.yml",
        "paper-global.yml", "paper-world-defaults.yml",
        "config/paper-global.yml", "config/paper-world-defaults.yml",
    ]
    if filename not in allowed:
        raise HTTPException(status_code=400, detail="Fichier non autorisé")

    server = _get_server_or_404(server_id, db)
    with _http_errors():
        content = container_files.decode(container_files.read(server.docker_id, f"/data/{filename}"))
    return {"filename": filename, "content": content}


@router.put("/{server_id}/config/{filename}")
def update_config_file(
    server_id: int,
    filename: str,
    request: ConfigFileUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Écrire dans un fichier de configuration autorisé."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    allowed = [
        "server.properties", "spigot.yml", "bukkit.yml",
        "paper-global.yml", "paper-world-defaults.yml",
    ]
    if filename not in allowed:
        raise HTTPException(status_code=400, detail="Fichier non autorisé")

    server = _get_writable_server(server_id, db)
    with _http_errors():
        container_files.write_text(server.docker_id, f"/data/{filename}", request.content)
    return {"message": f"{filename} mis à jour"}
