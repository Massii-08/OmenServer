"""
Routes API pour la gestion des mods.

Routes CurseForge:
    GET    /api/mods/search              → Rechercher sur CurseForge
    GET    /api/mods/{mod_id}/files       → Fichiers dispo pour un mod
    POST   /api/mods/install              → Télécharger + installer un mod
    GET    /api/mods/server/{server_id}   → Mods installés sur un serveur
    DELETE /api/mods/server/{server_id}/{filename} → Supprimer un mod

Routes Steam Workshop:
    GET    /api/mods/steam/item/{workshop_id}         → Détails d'un item Workshop
    POST   /api/mods/steam/install                    → Installer un mod via SteamCMD
    GET    /api/mods/steam/server/{server_id}         → Mods Workshop installés
    DELETE /api/mods/steam/server/{server_id}/{wid}  → Supprimer un mod Workshop
"""

import os
import logging

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session
from typing import Optional

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import require_resource_access
from backend.game_server.models import GameServer
from backend.mods import curseforge
from backend.mods import steam_workshop
from backend.game_server.games_config import get_game_config
from backend.config import settings
from backend import net_guard

logger = logging.getLogger("omenserver")

router = APIRouter(prefix="/api/mods", tags=["Mods CurseForge"])

# Hôtes autorisés pour les URLs de téléchargement (anti-SSRF).
# Le client envoie un download_url ; on n'accepte QUE ces CDN légitimes.
# Voir la directive CSP img-src de backend/main.py pour la source de vérité.
ALLOWED_DOWNLOAD_HOSTS = [
    "forgecdn.net",      # CurseForge CDN (edge/media/*.forgecdn.net)
    "cdn.modrinth.com",  # Modrinth CDN
    "modrinth.com",      # Modrinth (api.modrinth.com etc.)
    "spigotmc.org",      # Spigot plugins CDN
]


def _validate_download_url(download_url: str) -> None:
    """Garde anti-SSRF sur une URL de téléchargement fournie par le client.

    Lève HTTPException(400) si l'URL ne vise pas un CDN allowlisté OU si elle
    pointe (par IP littérale) vers une destination interne/privée.
    """
    if not download_url:
        raise HTTPException(status_code=400, detail="URL de téléchargement manquante")
    if not net_guard.host_allowed(download_url, ALLOWED_DOWNLOAD_HOSTS):
        raise HTTPException(status_code=400, detail="Hôte de téléchargement non autorisé")
    # Defense-in-depth : rejette une éventuelle IP privée littérale + schéma non-http(s)
    try:
        net_guard.assert_public_url(download_url)
    except net_guard.UnsafeUrlError:
        raise HTTPException(status_code=400, detail="URL de téléchargement non autorisée")


# --- Schémas ---

class InstallModRequest(BaseModel):
    """Données pour installer un mod."""
    server_id: int
    mod_name: str
    download_url: str
    filename: str


# --- Routes ---

@router.get("/search")
def search_mods(
    q: str = Query(..., min_length=2, description="Terme de recherche"),
    category: str = Query("mods", description="Catégorie: mods, modpacks, textures, worlds, datapacks"),
    game_version: Optional[str] = Query(None, description="Version MC pour filtrer"),
    page: int = Query(0, ge=0),
    current_user: User = Depends(get_current_user),
):
    """Recherche des mods sur CurseForge."""
    try:
        result = curseforge.search_mods(query=q, category=category, page=page, game_version=game_version)
        return result
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.get("/{mod_id}/files")
def get_mod_files(
    mod_id: int,
    game_version: Optional[str] = None,
    current_user: User = Depends(get_current_user),
):
    """Récupère les fichiers disponibles pour un mod."""
    try:
        files = curseforge.get_mod_files(mod_id=mod_id, game_version=game_version)
        return {"files": files}
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.post("/install")
def install_mod(
    request: InstallModRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Télécharge et installe un mod sur un serveur."""
    require_resource_access(current_user, "server", request.server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == request.server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    _validate_download_url(request.download_url)

    # Dossier mods du serveur
    server_data_dir = os.path.join(settings.SERVERS_DATA_DIR, str(server.id))
    mods_dir = os.path.join(server_data_dir, "mods")

    try:
        filepath = curseforge.download_mod(
            download_url=request.download_url,
            dest_dir=mods_dir,
            filename=request.filename,
        )
        return {
            "message": f"Mod '{request.mod_name}' installé !",
            "filename": request.filename,
            "path": filepath,
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/server/{server_id}")
def list_installed_mods(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les mods installés sur un serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="view_only")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    server_data_dir = os.path.join(settings.SERVERS_DATA_DIR, str(server.id))
    mods = curseforge.list_installed_mods(server_data_dir)
    return {"mods": mods, "count": len(mods)}

@router.delete("/server/{server_id}/{filename}")
def remove_mod(
    server_id: int,
    filename: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime un mod d'un serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    server_data_dir = os.path.join(settings.SERVERS_DATA_DIR, str(server.id))
    try:
        curseforge.remove_mod(server_data_dir, filename)
        return {"message": f"Mod '{filename}' supprimé"}
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))


# --- Routes Datapacks ---

class InstallDatapackRequest(BaseModel):
    """Données pour installer un datapack."""
    server_id: int
    mod_name: str
    download_url: str
    filename: str


@router.post("/datapacks/install")
def install_datapack(
    request: InstallDatapackRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Télécharge et installe un datapack sur un serveur."""
    from backend.mods.datapack_manager import install_datapack as _install

    require_resource_access(current_user, "server", request.server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == request.server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    _validate_download_url(request.download_url)

    try:
        _install(server.docker_id, request.download_url, request.filename)
        return {
            "message": f"Datapack '{request.mod_name}' installé !",
            "filename": request.filename,
        }
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/datapacks/{server_id}")
def list_installed_datapacks(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les datapacks installés sur un serveur."""
    from backend.mods.datapack_manager import list_installed_datapacks as _list

    require_resource_access(current_user, "server", server_id, db, min_level="view_only")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        return {"datapacks": [], "count": 0}

    datapacks = _list(server.docker_id)
    return {"datapacks": datapacks, "count": len(datapacks)}


@router.delete("/datapacks/{server_id}/{filename}")
def remove_datapack(
    server_id: int,
    filename: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime un datapack d'un serveur."""
    from backend.mods.datapack_manager import remove_datapack as _remove

    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    try:
        _remove(server.docker_id, filename)
        return {"message": f"Datapack '{filename}' supprimé"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ─────────────────────────────────────────────
# Routes Steam Workshop
# ─────────────────────────────────────────────

class InstallWorkshopRequest(BaseModel):
    """Données pour installer un mod Steam Workshop."""
    server_id: int
    workshop_id: str


@router.get("/steam/item/{workshop_id}")
def get_workshop_item(
    workshop_id: str,
    current_user: User = Depends(get_current_user),
):
    """Récupère les détails d'un item Steam Workshop via l'API publique Steam."""
    # Extraire l'ID depuis une URL éventuelle
    parsed_id = steam_workshop.parse_workshop_id(workshop_id)
    if not parsed_id:
        raise HTTPException(status_code=400, detail="ID ou URL Workshop invalide.")

    try:
        item = steam_workshop.get_workshop_item_details(parsed_id)
        return item
    except RuntimeError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/steam/install")
def install_workshop_mod(
    request: InstallWorkshopRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Installe un mod Steam Workshop via SteamCMD dans le conteneur Docker du serveur."""
    require_resource_access(current_user, "server", request.server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == request.server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé.")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Serveur non démarré (pas de conteneur Docker).")

    # Récupérer le steam_app_id depuis la config du jeu
    game_cfg = get_game_config(server.game_type)
    app_id = game_cfg.get("steam_app_id")
    if not app_id:
        raise HTTPException(
            status_code=400,
            detail=f"Le jeu '{server.game_type}' ne supporte pas le Steam Workshop."
        )

    # Valider l'ID Workshop
    parsed_id = steam_workshop.parse_workshop_id(request.workshop_id)
    if not parsed_id:
        raise HTTPException(status_code=400, detail="ID ou URL Workshop invalide.")

    try:
        result = steam_workshop.install_workshop_mod(
            container_id=server.docker_id,
            app_id=app_id,
            workshop_id=parsed_id,
        )
        return result
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/steam/server/{server_id}")
def list_workshop_mods(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les mods Steam Workshop installés sur un serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="view_only")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé.")
    if not server.docker_id:
        return {"mods": [], "count": 0}

    game_cfg = get_game_config(server.game_type)
    app_id = game_cfg.get("steam_app_id")
    if not app_id:
        return {"mods": [], "count": 0}

    try:
        mods = steam_workshop.list_installed_workshop_mods(
            container_id=server.docker_id,
            app_id=app_id,
        )
        return {"mods": mods, "count": len(mods)}
    except Exception as e:
        logger.warning(f"Erreur liste Workshop mods: {e}")
        return {"mods": [], "count": 0}


@router.delete("/steam/server/{server_id}/{workshop_id}")
def remove_workshop_mod(
    server_id: int,
    workshop_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime un mod Steam Workshop d'un serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé.")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker actif.")

    game_cfg = get_game_config(server.game_type)
    app_id = game_cfg.get("steam_app_id")
    if not app_id:
        raise HTTPException(status_code=400, detail="Ce jeu ne supporte pas le Steam Workshop.")

    try:
        steam_workshop.remove_workshop_mod(
            container_id=server.docker_id,
            app_id=app_id,
            workshop_id=workshop_id,
        )
        return {"message": f"Mod Workshop {workshop_id} supprimé."}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))
