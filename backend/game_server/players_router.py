"""
Routes Joueurs — Gestion ops, whitelist et bans.

Serveur allumé, c'est le jeu qui change ses listes, par une commande ; éteint, le
panel écrit dans ops.json, whitelist.json et banned-players.json.

Routes:
    GET    /api/servers/{id}/players/ops        → Liste des opérateurs
    POST   /api/servers/{id}/players/ops        → Ajouter un opérateur
    DELETE /api/servers/{id}/players/ops/{name}  → Retirer un opérateur
    GET    /api/servers/{id}/players/whitelist
    POST   /api/servers/{id}/players/whitelist
    DELETE /api/servers/{id}/players/whitelist/{name}
    GET    /api/servers/{id}/players/banned
    POST   /api/servers/{id}/players/banned
    DELETE /api/servers/{id}/players/banned/{name}
"""

import json
import logging
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import require_resource_access
from backend.game_server.models import GameServer
from backend.game_server import backup_manager, container_files
from backend.game_server.settings_router import _get_server_or_404, _get_writable_server, _http_errors

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/servers", tags=["Joueurs"])


class PlayerRequest(BaseModel):
    """Ajout d'un joueur par nom."""
    name: str


class BanRequest(BaseModel):
    """Bannir un joueur avec une raison."""
    name: str
    reason: str = "Banned by OmenServer"


# --- Helpers ---

# Chemins des fichiers dans le conteneur
FILES = {
    "ops": "/data/ops.json",
    "whitelist": "/data/whitelist.json",
    "banned": "/data/banned-players.json",
}

# (ajouter, retirer) : allumé, le jeu garde ses listes en mémoire et réécrirait le fichier
COMMANDS = {
    "ops": ("op", "deop"),
    "whitelist": ("whitelist add", "whitelist remove"),
    "banned": ("ban", "pardon"),
}

# Pseudo Java, ou Bedrock avec son préfixe : rien d'autre n'entre dans une commande
_NAME = re.compile(r"[.*]?[A-Za-z0-9_]{1,16}")

# Lignes écrites par les anciennes versions du panel : le jeu reconnaît un joueur à
# son UUID, elles n'ont aucun effet
_NO_UUID = "00000000-0000-0000-0000-000000000000"


def _read_player_file(docker_id: str, file_type: str) -> list:
    """Lit un fichier JSON de joueurs depuis le conteneur (absent = aucun joueur)."""
    path = FILES[file_type]
    with _http_errors():
        raw = container_files.read(docker_id, path)
    if not raw or not raw.strip():
        return []
    try:
        players = json.loads(raw)
    except ValueError:
        players = None
    if not isinstance(players, list):
        # Rendre une liste vide la ferait réécrire : tous les autres joueurs perdus
        raise HTTPException(status_code=409, detail=f"{path.split('/')[-1]} est abîmé : "
                            "corrige-le ou supprime-le dans l'onglet Fichiers")
    return players


def _write_player_file(docker_id: str, file_type: str, data: list):
    """Écrit un fichier JSON de joueurs dans le conteneur."""
    with _http_errors():
        container_files.write(docker_id, FILES[file_type], json.dumps(data, indent=2).encode())


def _named(players: list, name: str) -> list:
    return [p for p in players if (p.get("name") or "").lower() == name.lower()]


def _in_game(players: list, name: str) -> bool:
    """Le jeu reconnaît-il ce joueur dans cette liste ?"""
    return any(p.get("uuid") != _NO_UUID for p in _named(players, name))


def _check_name(name: str):
    if not _NAME.fullmatch(name):
        raise ValueError("Pseudo invalide : des lettres, des chiffres et _ seulement")


def _ask_game(docker_id: str, command: str, name: str, reason: str = "") -> Optional[str]:
    """Réponse du jeu à une commande sur ce joueur, ou None si le serveur est éteint."""
    code, output = answered = 1, b""
    with _http_errors(), container_files._container(docker_id) as container:
        if container.status not in ("running", "paused", "restarting"):
            return None
        _check_name(name)
        if container.status == "running":
            answered = backup_manager.ask_game(container, f"{command} {name} {reason}".strip())
            if answered is not None:
                code, output = answered
    if answered is None:
        raise HTTPException(status_code=409, detail=backup_manager.NO_ANSWER)
    # Sans les couleurs
    answer = re.sub(r"\x1b\[[0-9;]*m|§.", "", (output or b"").decode("utf-8", "replace")).strip()
    if code != 0:
        logger.warning(f"Commande '{command}' non passée au jeu: {answer or container.status}")
        raise HTTPException(status_code=409, detail="Le jeu ne répond pas aux commandes, rien n'a changé : "
                            "réessaie quand le serveur est prêt")
    return answer


def _add_player(docker_id: str, file_type: str, name: str, already: str, **fields):
    """Ajoute un joueur à une liste, de façon que le jeu le reconnaisse."""
    with _http_errors():
        _check_name(name)
    players = _read_player_file(docker_id, file_type)
    if _in_game(players, name):
        raise HTTPException(status_code=400, detail=already)

    answer = _ask_game(docker_id, COMMANDS[file_type][0], name, fields.get("reason", ""))
    if answer is not None:
        # La liste fait foi : la réponse change avec la version, les plugins et la langue
        if not _in_game(_read_player_file(docker_id, file_type), name):
            raise HTTPException(status_code=409, detail=f"Refusé par le jeu : {answer}")
        return

    with _http_errors():
        raw = container_files.read(docker_id, "/data/usercache.json")
    try:
        cache = json.loads(raw or b"[]")
    except ValueError:
        cache = []
    known = next(iter(_named(cache, name) if isinstance(cache, list) else []), None)
    if not known:
        raise HTTPException(status_code=409, detail="Allume le serveur pour ajouter un joueur "
                            "qui ne s'y est jamais connecté")
    old = _named(players, name)
    _write_player_file(docker_id, file_type, [p for p in players if p not in old] + [
        {"uuid": known["uuid"], "name": known["name"], **fields}])


def _remove_player(docker_id: str, file_type: str, name: str):
    """Retire un joueur d'une liste."""
    players = _read_player_file(docker_id, file_type)
    if _in_game(players, name):
        answer = _ask_game(docker_id, COMMANDS[file_type][1], name)
        if answer is not None:
            players = _read_player_file(docker_id, file_type)
            if _in_game(players, name):
                raise HTTPException(status_code=409, detail=f"Refusé par le jeu : {answer}")
    # Reste à écrire : serveur éteint, ou ligne que le jeu ne reconnaît pas
    old = _named(players, name)
    if old:
        _write_player_file(docker_id, file_type, [p for p in players if p not in old])


# --- Routes Opérateurs ---

@router.get("/{server_id}/players/ops")
def get_ops(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste des opérateurs du serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    players = _read_player_file(server.docker_id, "ops")
    return {"players": players}


@router.post("/{server_id}/players/ops")
def add_op(
    server_id: int,
    request: PlayerRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ajouter un opérateur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    _add_player(server.docker_id, "ops", request.name, "Ce joueur est déjà opérateur",
                level=4, bypassesPlayerLimit=False)
    return {"message": f"{request.name} ajouté comme opérateur"}


@router.delete("/{server_id}/players/ops/{name}")
def remove_op(
    server_id: int,
    name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retirer un opérateur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    _remove_player(server.docker_id, "ops", name)
    return {"message": f"{name} retiré des opérateurs"}


# --- Routes Whitelist ---

@router.get("/{server_id}/players/whitelist")
def get_whitelist(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste blanche du serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    players = _read_player_file(server.docker_id, "whitelist")
    return {"players": players}


@router.post("/{server_id}/players/whitelist")
def add_whitelist(
    server_id: int,
    request: PlayerRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ajouter un joueur à la whitelist."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    _add_player(server.docker_id, "whitelist", request.name, "Ce joueur est déjà dans la whitelist")
    return {"message": f"{request.name} ajouté à la whitelist"}


@router.delete("/{server_id}/players/whitelist/{name}")
def remove_whitelist(
    server_id: int,
    name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retirer un joueur de la whitelist."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    _remove_player(server.docker_id, "whitelist", name)
    return {"message": f"{name} retiré de la whitelist"}


# --- Routes Bannis ---

@router.get("/{server_id}/players/banned")
def get_banned(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste des joueurs bannis."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_server_or_404(server_id, db)
    players = _read_player_file(server.docker_id, "banned")
    return {"players": players}


@router.post("/{server_id}/players/banned")
def ban_player(
    server_id: int,
    request: BanRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Bannir un joueur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    reason = " ".join(request.reason.split())[:200]  # le jeu coupe une commande trop longue
    _add_player(server.docker_id, "banned", request.name, "Ce joueur est déjà banni",
                reason=reason, source="OmenServer")
    return {"message": f"{request.name} banni du serveur"}


@router.delete("/{server_id}/players/banned/{name}")
def unban_player(
    server_id: int,
    name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Débannir un joueur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = _get_writable_server(server_id, db)
    _remove_player(server.docker_id, "banned", name)
    return {"message": f"{name} débanni"}
