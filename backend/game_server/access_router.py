"""
Routes Accès — Gestion des ports dédiés et accès SFTP.

Permet de voir et gérer les ports réseau exposés par le conteneur Docker.

Routes:
    GET    /api/servers/{id}/ports      → Liste des ports exposés
    POST   /api/servers/{id}/ports      → Ajouter un port (recréation du conteneur)
    DELETE /api/servers/{id}/ports/{hp}  → Retirer un port additionnel
    GET    /api/servers/{id}/sftp-info   → Infos SFTP
"""

import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import require_resource_access
from backend.game_server.models import GameServer
from backend.game_server import autostart, docker_manager
from backend.game_server.router import _refuse_during_restore

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/servers", tags=["Accès"])


class AddPortRequest(BaseModel):
    """Requête pour ajouter un port."""
    host_port: int
    container_port: int
    protocol: str = "tcp"
    description: str = ""


# --- Helpers ---

def _get_port_bindings(container) -> dict:
    """Récupère les PortBindings actuels d'un conteneur."""
    return container.attrs.get("HostConfig", {}).get("PortBindings", {}) or {}


def _rebuild_container_with_ports(server, new_bindings: dict, db: Session):
    """Recrée le conteneur à l'identique (mêmes volumes) avec d'autres ports.

    L'ancien n'est supprimé qu'une fois le nouveau prêt et enregistré ; avant, au moindre échec il
    est relancé s'il tournait (cf. docker_manager.replace_container).
    """
    result = docker_manager.replace_container(
        server.docker_id,
        lambda: docker_manager.clone_container(
            server.docker_id, server.game_type, server.name,
            new_bindings, repository=f"omen-temp-{server.id}",
        ),
        autostart.save_container(server, db),
        stop_first=True,
        start_new=True,
    )
    logger.info(f"Conteneur recréé avec nouveaux ports: {result['container_name']}")


# --- Routes ---

@router.get("/{server_id}/ports")
def get_ports(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste tous les ports exposés par le conteneur Docker."""
    require_resource_access(current_user, "server", server_id, db, min_level="view_only")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        return {"ports": [], "main_port": server.port}

    client = docker_manager._get_docker_client()
    if not client:
        return {"ports": [{"host_port": server.port, "container_port": str(server.port), "protocol": "tcp", "description": "Port principal du serveur"}]}

    try:
        container = client.containers.get(server.docker_id)
        port_bindings = _get_port_bindings(container)

        ports = []
        for container_port, bindings in port_bindings.items():
            if bindings:
                for binding in bindings:
                    host_port = int(binding.get("HostPort", 0))
                    proto = "udp" if "/udp" in container_port else "tcp"
                    is_main = host_port == server.port
                    ports.append({
                        "container_port": container_port.replace("/tcp", "").replace("/udp", ""),
                        "host_port": host_port,
                        "protocol": proto,
                        "description": "Port principal du serveur" if is_main else "",
                        "is_main": is_main,
                    })

        return {
            "ports": sorted(ports, key=lambda p: p["host_port"]),
            "main_port": server.port,
            "server_ip": docker_manager.get_local_ip(),
        }
    except Exception as e:
        logger.error(f"Erreur lecture ports: {e}")
        return {"ports": [{"host_port": server.port, "container_port": str(server.port), "protocol": "tcp", "description": "Port principal du serveur", "is_main": True}]}


@router.post("/{server_id}/ports")
def add_port(
    server_id: int,
    request: AddPortRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Ajouter un port au conteneur.
    Le conteneur est arrêté, recréé avec le nouveau port, puis redémarré.
    """
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    # Validation
    if request.host_port < 1024 or request.host_port > 65535:
        raise HTTPException(status_code=400, detail="Le port doit être entre 1024 et 65535")
    _refuse_during_restore(server_id)

    client = docker_manager._get_docker_client()
    if not client:
        raise HTTPException(status_code=500, detail="Docker non disponible")

    try:
        container = client.containers.get(server.docker_id)
        current_bindings = _get_port_bindings(container)

        # Construire les nouveaux bindings (format Docker API)
        proto = request.protocol.lower()
        key = f"{request.container_port}/{proto}"

        # Vérifier si le port host est déjà utilisé
        for cp, binds in current_bindings.items():
            if binds:
                for b in binds:
                    if int(b.get("HostPort", 0)) == request.host_port:
                        raise HTTPException(status_code=400, detail=f"Le port {request.host_port} est déjà utilisé")

        # Format de l'API Docker : garder tous les bindings, y compris l'IP d'écoute
        new_bindings = {cp: list(binds) for cp, binds in current_bindings.items() if binds}
        new_bindings.setdefault(key, []).append({"HostIp": "", "HostPort": str(request.host_port)})

        # Recréer le conteneur
        _rebuild_container_with_ports(server, new_bindings, db)

        return {
            "message": f"Port {request.host_port} ajouté",
            "host_port": request.host_port,
            "container_port": request.container_port,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Erreur ajout port: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/{server_id}/ports/{host_port}")
def remove_port(
    server_id: int,
    host_port: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retirer un port additionnel (pas le port principal)."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")
    if host_port == server.port:
        raise HTTPException(status_code=400, detail="Impossible de supprimer le port principal")
    _refuse_during_restore(server_id)

    client = docker_manager._get_docker_client()
    if not client:
        raise HTTPException(status_code=500, detail="Docker non disponible")

    try:
        container = client.containers.get(server.docker_id)
        current_bindings = _get_port_bindings(container)

        # Reconstruire sans le port à supprimer
        new_bindings = {}
        found = False
        for cp, binds in current_bindings.items():
            kept = [b for b in binds or [] if int(b.get("HostPort") or 0) != host_port]
            found = found or len(kept) != len(binds or [])
            if kept:
                new_bindings[cp] = kept

        if not found:
            raise HTTPException(status_code=404, detail="Port non trouvé")

        _rebuild_container_with_ports(server, new_bindings, db)
        return {"message": f"Port {host_port} supprimé"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Erreur suppression port: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{server_id}/sftp-info")
def get_sftp_info(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne les informations de connexion SFTP avec les vrais credentials."""
    # SECURITE : cet endpoint expose server.sftp_password en clair → manage requis.
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    ip = docker_manager.get_local_ip()
    username = f"mc_{server.id}"

    # Générer un mot de passe SFTP si pas encore fait
    if not server.sftp_password:
        from backend.game_server.sftp_manager import generate_sftp_password
        server.sftp_password = generate_sftp_password()
        db.commit()

    return {
        "host": ip,
        "port": 2222,
        "username": username,
        "password": server.sftp_password,
        "directory": "/data",
        "winscp_url": f"sftp://{username}@{ip}:2222/",
    }


@router.post("/{server_id}/sftp-reset")
def reset_sftp_password(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Régénère le mot de passe SFTP d'un serveur et recrée le conteneur SFTP."""
    # SECURITE : reset SFTP = action sensible → manage requis (owner/admin/shared manage).
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    from backend.game_server.sftp_manager import generate_sftp_password, rebuild_sftp_container
    server.sftp_password = generate_sftp_password()
    db.commit()

    # Recréer le conteneur SFTP avec le nouveau mot de passe
    result = rebuild_sftp_container(db)
    logger.info(f"SFTP password reset pour serveur {server_id}: {result}")

    return {
        "message": "Mot de passe SFTP régénéré",
        "new_password": server.sftp_password,
        "sftp_status": result,
    }


@router.get("/sftp-status")
def get_sftp_global_status(
    current_user: User = Depends(get_current_user),
):
    """Retourne le statut global du conteneur SFTP."""
    from backend.game_server.sftp_manager import get_sftp_status
    return get_sftp_status()

