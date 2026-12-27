"""
Routes du Module Jeux — Gestion des serveurs de jeux via Docker.

Supporte n'importe quel jeu : Minecraft, ARK, Valheim, Terraria, CS2,
Palworld, Garry's Mod, ou un jeu personnalisé avec une image Docker.

Routes:
    GET    /api/servers/games          → Liste des jeux supportés
    GET    /api/servers/docker-status  → Vérifier si Docker est dispo
    GET    /api/servers/connection-info → IP locale pour se connecter
    GET    /api/servers               → Liste des serveurs
    POST   /api/servers               → Créer un serveur
    GET    /api/servers/{id}          → Détails d'un serveur
    POST   /api/servers/{id}/start    → Démarrer
    POST   /api/servers/{id}/stop     → Arrêter
    POST   /api/servers/{id}/restart  → Redémarrer
    GET    /api/servers/{id}/logs     → Logs console
    DELETE /api/servers/{id}          → Supprimer
"""

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.activity.router import log_activity
from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.permissions import has_permission
from backend.auth.access_control import (
    can_access_resource, get_accessible_resource_ids, get_user_access_level,
    require_resource_access,
)
from backend.game_server.models import GameServer
from backend.game_server import autostart, backup_manager, docker_manager
from backend.game_server.games_config import get_all_games, get_game_config

logger = logging.getLogger("omenserver")

router = APIRouter(prefix="/api/servers", tags=["Serveurs de jeux"])


def _clean_jvm_flags(game_type: str, raw: Optional[str]) -> str:
    """Flags JVM normalisés (un espace entre chaque), ou HTTPException(400)."""
    try:
        flags = docker_manager.parse_jvm_flags(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if flags and game_type != "minecraft":
        raise HTTPException(status_code=400, detail="Les flags JVM ne concernent que Minecraft Java.")
    return " ".join(flags)


def _refuse_during_restore(server_id: int):
    """Démarré sur un monde à moitié remplacé, le serveur le réécrirait."""
    refusal = backup_manager.restore_refusal(server_id)
    if refusal:
        raise HTTPException(status_code=409, detail=refusal)


def _applies_at(server: GameServer) -> Optional[str]:
    """Quand la mémoire et les options Java enregistrées seront prises : au prochain
    "restart" (allumé) ou "start" (éteint) ; None si le conteneur les a déjà."""
    try:
        if not docker_manager.pending_settings(
                server.docker_id, server.game_type, server.memory_mb, server.jvm_flags):
            return None
    except Exception as e:
        logger.warning(f"Réglages du conteneur de {server.name} illisibles: {e}")
    return "restart" if server.status == "running" else "start"


def _forget_server(server_id: int, name: str, db: Session) -> list:
    """Retire ou met de côté tout ce qui est rangé sous ce numéro : SQLite le
    redonne au prochain serveur créé, qui peut être à quelqu'un d'autre.
    Rend une phrase pour chaque chose gardée."""
    from backend.activity.models import ServerActivity
    from backend.auth.shared_access import SharedAccess
    from backend.scheduler import engine
    from backend.scheduler.models import ScheduledTask

    kept = []
    database = docker_manager.set_aside_database(server_id)
    if database:
        kept.append(f"Sa base de données est gardée, arrêtée, dans le conteneur {database}.")
    backups = backup_manager.set_aside(server_id, name)
    if backups:
        kept.append(f"Ses sauvegardes sont gardées dans data/backups/_supprimes/{backups.name}.")

    for task in db.query(ScheduledTask).filter(ScheduledTask.server_id == server_id).all():
        engine.remove_task(task.id)
        db.delete(task)
    db.query(SharedAccess).filter(
        SharedAccess.resource_type == "server",
        SharedAccess.resource_id == server_id,
    ).delete()
    db.query(ServerActivity).filter(ServerActivity.server_id == server_id).delete()
    return kept


# --- Schémas ---

class CreateServerRequest(BaseModel):
    """Données pour créer un nouveau serveur."""
    name: str
    game_type: str = "minecraft"
    server_type: str = "VANILLA"       # VANILLA, PAPER, SPIGOT, FORGE, FABRIC, NEOFORGE, MOHIST, PURPUR, QUILT
    version: str = "LATEST"
    port: Optional[int] = None
    memory_mb: Optional[int] = None
    custom_image: Optional[str] = None
    jvm_flags: str = ""                 # Options JVM (Minecraft Java uniquement)
    cf_page_url: Optional[str] = None   # URL page CurseForge du modpack
    cf_file_id: Optional[int] = None    # ID fichier spécifique (version précise)


class ServerResponse(BaseModel):
    """Réponse avec les infos d'un serveur."""
    id: int
    name: str
    game_type: str
    server_type: str = "VANILLA"
    version: str
    port: int
    memory_mb: int
    cpu_percent: int = 100
    status: str
    docker_id: Optional[str]
    player_count: int = 0
    player_max: int = 20
    jvm_flags: str = ""
    ready: bool = False  # True seulement quand le jeu répond (pas juste Docker running)
    owner_id: Optional[int] = None
    access_level: Optional[str] = None    # Niveau d'accès de l'utilisateur (view_only, start, manage)
    connect_alias: Optional[str] = None   # Alias de connexion (remplace l'IP réelle)
    steam_app_id: Optional[int] = None    # App ID Steam (jeux Steam uniquement)
    mod_source: Optional[str] = None      # "steam", "curseforge", "modrinth" ou None

    class Config:
        from_attributes = True


class ChangeVersionRequest(BaseModel):
    """Données pour changer la version/type d'un serveur."""
    server_type: str          # VANILLA, PAPER, SPIGOT, FORGE, etc.
    version: str = "LATEST"   # Version du jeu
    reset_data: bool = False  # Si True, supprime /data et réinstalle tout
    cf_page_url: Optional[str] = None   # URL page CurseForge du modpack
    cf_file_id: Optional[int] = None    # ID fichier spécifique (version précise)


class UpdateResourcesRequest(BaseModel):
    """Données pour modifier les ressources d'un serveur."""
    memory_mb: int
    cpu_percent: int


# --- Routes ---

@router.get("/games")
def list_games(current_user: User = Depends(get_current_user)):
    """
    Retourne la liste de tous les jeux supportés.
    Le frontend utilise ça pour remplir le sélecteur de jeu.
    """
    return {"games": get_all_games()}


@router.get("/docker-status")
def docker_status(current_user: User = Depends(get_current_user)):
    """Vérifie si Docker est installé et lancé."""
    return {"available": docker_manager.is_docker_available()}


@router.get("/connection-info")
def connection_info(current_user: User = Depends(get_current_user)):
    """
    Retourne l'IP locale du serveur.
    Les joueurs utilisent cette IP pour se connecter aux serveurs de jeux.
    """
    return {"ip": docker_manager.get_local_ip()}


@router.get("/", response_model=list[ServerResponse])
def list_servers(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne la liste des serveurs accessibles par l'utilisateur."""
    # RBAC : filtrer par ownership + shared access (admins voient tout)
    accessible_ids = get_accessible_resource_ids(current_user, "server", db)
    if accessible_ids is not None:
        servers = db.query(GameServer).filter(GameServer.id.in_(accessible_ids)).all()
    else:
        servers = db.query(GameServer).all()

    result = []

    for server in servers:
        if server.docker_id:
            ds = docker_manager.get_container_status(server.docker_id)
            real_status = ds.get("status", "unknown")
            if real_status == "running":
                server.status = "running"
            elif real_status in ("exited", "created"):
                server.status = "stopped"
            elif real_status == "not_found":
                server.status = "error"
            db.commit()

        # Construire la réponse avec player_count, ready et access_level
        resp = ServerResponse.model_validate(server, from_attributes=True)

        # Enrichir avec les infos Steam depuis games_config
        game_cfg = get_game_config(server.game_type)
        resp.steam_app_id = game_cfg.get("steam_app_id")
        resp.mod_source = game_cfg.get("mod_source")
        resp.owner_id = server.owner_id
        resp.connect_alias = server.connect_alias or f"srv-{server.id:04d}"

        # Calculer le niveau d'accès de l'utilisateur courant
        resp.access_level = get_user_access_level(current_user, "server", server.id, db) or "view_only"
        if server.status == "running" and server.game_type in ("minecraft", "minecraft_bedrock"):
            ping = docker_manager.mc_server_ping(server.port)
            if ping:
                resp.player_count = ping["online"]
                resp.player_max = ping["max"]
                resp.ready = True
            else:
                resp.ready = False
        elif server.status == "running":
            # Pour les autres jeux, on considère ready si Docker est running
            resp.ready = True
        result.append(resp)

    return result


@router.post("/", response_model=ServerResponse, status_code=status.HTTP_201_CREATED)
def create_server(
    request: CreateServerRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Crée un nouveau serveur de jeu (réservé aux moderators, developers et admins)."""
    # RBAC : seuls les rôles avec create_server peuvent créer
    if not has_permission(current_user, "create_server"):
        raise HTTPException(
            status_code=403,
            detail="Seuls les modérateurs, développeurs et administrateurs peuvent créer des serveurs."
        )

    # Quota : moderators et developers = max 1 serveur chacun
    if not current_user.is_admin and current_user.role in ("moderator", "developer"):
        owned_count = db.query(GameServer).filter(GameServer.owner_id == current_user.id).count()
        if owned_count >= 1:
            raise HTTPException(
                status_code=403,
                detail="Tu as atteint ta limite de 1 serveur. Supprime l'existant pour en créer un nouveau."
            )

    jvm_flags = _clean_jvm_flags(request.game_type, request.jvm_flags)

    # Récupérer la config du jeu pour les valeurs par défaut
    game_config = get_game_config(request.game_type)
    actual_memory = request.memory_mb or game_config["default_memory_mb"]

    # Auto-assigner un port libre (ignorer le port envoyé par le client)
    from backend.webserver.models import Website
    base_port = game_config["default_port"]
    used_game_ports = {g.port for g in db.query(GameServer.port).all()}
    used_web_ports = {w.port for w in db.query(Website.port).all()}
    used_ports = used_game_ports | used_web_ports
    actual_port = base_port
    while actual_port in used_ports:
        actual_port += 1
        if actual_port > base_port + 100:
            raise HTTPException(status_code=409, detail=f"Plus de ports disponibles à partir de {base_port}.")

    # Créer le conteneur Docker
    try:
        result = docker_manager.create_game_server(
            name=request.name,
            game_type=request.game_type,
            port=actual_port,
            memory_mb=actual_memory,
            version=request.version,
            custom_image=request.custom_image,
            server_type=request.server_type,
            cf_page_url=request.cf_page_url,
            cf_file_id=request.cf_file_id,
            jvm_flags=jvm_flags,
        )
    except docker_manager.ContainerNameConflict as e:
        raise HTTPException(status_code=409, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))

    # Sauvegarder en base de données avec owner_id
    from backend.game_server.sftp_manager import generate_sftp_password, rebuild_sftp_container
    server = GameServer(
        name=request.name,
        game_type=request.game_type,
        server_type=request.server_type,
        version=request.version,
        port=actual_port,
        memory_mb=actual_memory,
        jvm_flags=jvm_flags,
        docker_id=result["docker_id"],
        status="stopped",
        owner_id=current_user.id,
        sftp_password=generate_sftp_password(),
    )
    db.add(server)
    db.commit()
    try:
        _forget_server(server.id, "ancien-serveur", db)  # restes d'avant ce nettoyage
        db.commit()
    except (RuntimeError, OSError) as e:
        # Le garder donnerait à son propriétaire les mondes d'un autre
        logger.error(f"Serveur #{server.id} non créé, restes de l'ancien toujours là: {e}")
        db.rollback()
        db.delete(server)
        db.commit()
        try:
            docker_manager.delete_container(result["docker_id"])
        except RuntimeError:
            logger.error(f"Conteneur orphelin après échec: {result['container_name']}")
        raise HTTPException(status_code=500, detail=f"Serveur non créé. {e}")
    db.refresh(server)

    # Recréer le conteneur SFTP avec le nouveau serveur
    try:
        rebuild_sftp_container(db)
    except Exception as e:
        logger.warning(f"SFTP rebuild échoué (non-bloquant): {e}")

    return server


@router.get("/{server_id}", response_model=ServerResponse)
def get_server(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne les détails d'un serveur spécifique."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : vérifier l'accès à ce serveur
    if not can_access_resource(current_user, "server", server_id, db, min_level="view_only"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès à ce serveur.")

    # Mettre à jour le statut Docker en temps réel
    if server.docker_id:
        ds = docker_manager.get_container_status(server.docker_id)
        real_status = ds.get("status", "unknown")
        if real_status == "running":
            server.status = "running"
        elif real_status in ("exited", "created"):
            server.status = "stopped"
        elif real_status == "not_found":
            server.status = "error"
        db.commit()

    resp = ServerResponse.model_validate(server, from_attributes=True)

    # Enrichir avec les infos Steam depuis games_config
    game_cfg = get_game_config(server.game_type)
    resp.steam_app_id = game_cfg.get("steam_app_id")
    resp.mod_source = game_cfg.get("mod_source")
    resp.owner_id = server.owner_id
    resp.connect_alias = server.connect_alias or f"srv-{server.id:04d}"

    # Calculer le niveau d'accès de l'utilisateur courant
    resp.access_level = get_user_access_level(current_user, "server", server.id, db) or "view_only"
    if server.status == "running" and server.game_type in ("minecraft", "minecraft_bedrock"):
        ping = docker_manager.mc_server_ping(server.port)
        if ping:
            resp.player_count = ping["online"]
            resp.player_max = ping["max"]
            resp.ready = True
        else:
            resp.ready = False
    elif server.status == "running":
        resp.ready = True
    return resp


@router.post("/{server_id}/start")
def start_server(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Démarre un serveur de jeu (accessible aux joueurs invités avec accès 'start')."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : le joueur doit avoir au minimum le niveau "start"
    if not can_access_resource(current_user, "server", server_id, db, min_level="start"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de démarrer ce serveur.")

    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Conteneur Docker non trouvé")

    _refuse_during_restore(server_id)

    try:
        warning = autostart.start_server(server, db)
        server.status = server.desired_status = "running"
        db.commit()
        log_activity(server_id, current_user.username, "Allumé", db=db)
        return {"message": f"Serveur '{server.name}' démarré", "status": "running", "warning": warning}
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{server_id}/stop")
def stop_server(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Arrête un serveur de jeu (réservé au propriétaire, managers et admins)."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : arrêter = niveau "manage" (les joueurs ne peuvent pas arrêter)
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit d'arrêter ce serveur.")

    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Conteneur Docker non trouvé")

    # Noté avant : si Docker répond trop tard, le serveur s'éteint quand même
    server.desired_status = "stopped"
    db.commit()
    try:
        docker_manager.stop_container(server.docker_id)
        server.status = "stopped"
        db.commit()
        log_activity(server_id, current_user.username, "Arrêté", db=db)
        return {"message": f"Serveur '{server.name}' arrêté", "status": "stopped"}
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{server_id}/restart")
def restart_server(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Redémarre un serveur (réservé au propriétaire, managers et admins)."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : restart = niveau "manage"
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de redémarrer ce serveur.")

    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Conteneur Docker non trouvé")

    _refuse_during_restore(server_id)

    try:
        warning = autostart.start_server(server, db, restart=True)
        server.status = server.desired_status = "running"
        db.commit()
        log_activity(server_id, current_user.username, "Relancé", db=db)
        return {"message": f"Serveur '{server.name}' redémarré", "status": "running", "warning": warning}
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/{server_id}/version")
def change_server_version(
    server_id: int,
    request: ChangeVersionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Change la version et/ou le type de serveur (ex: VANILLA → PAPER).
    Crée le nouveau conteneur sur les volumes de l'ancien (mondes, configs et
    plugins conservés), PUIS arrête et supprime l'ancien ; un échec laisse le
    serveur tel quel. Si reset_data=True, repart sur un volume vide ;
    `kept_volumes` liste les anciens volumes qui n'ont pas été supprimés.
    """
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : changer la version = niveau "manage"
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de modifier ce serveur.")

    _refuse_during_restore(server_id)
    jvm_flags = _clean_jvm_flags(server.game_type, server.jvm_flags)

    def create_new():
        return docker_manager.create_game_server(
            name=server.name,
            game_type=server.game_type,
            port=server.port,
            memory_mb=server.memory_mb,
            version=request.version,
            server_type=request.server_type,
            cf_page_url=request.cf_page_url,
            cf_file_id=request.cf_file_id,
            jvm_flags=jvm_flags,
            volumes=None if request.reset_data else volumes,
        )

    save = autostart.save_container(
        server, db, server_type=request.server_type, version=request.version,
        status="stopped", desired_status="stopped")  # à la personne de le démarrer

    # 1. Remplacer le conteneur et l'enregistrer (volumes None = l'ancien n'existe plus)
    try:
        volumes = docker_manager.get_container_volumes(server.docker_id) if server.docker_id else None
        if volumes == [] and not request.reset_data:
            raise HTTPException(status_code=409, detail=(
                "Les données de ce serveur ne sont pas dans un volume Docker : changer de version les "
                "effacerait. Rien n'a été modifié."))
        if volumes is None:
            new = create_new()
            try:
                save(new)
            except RuntimeError:
                docker_manager.delete_container(new["docker_id"])
                raise
        else:
            docker_manager.replace_container(server.docker_id, create_new, save)
    except docker_manager.ContainerNameConflict as e:
        raise HTTPException(status_code=409, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))

    # 2. Reset réussi : supprimer l'ancien volume, sauf s'il ne vient pas de nous
    kept_volumes = []
    if request.reset_data and volumes:
        # Le conteneur SFTP monte les volumes des serveurs : le recréer les libère.
        from backend.game_server.sftp_manager import rebuild_sftp_container
        try:
            rebuild_sftp_container(db)
        except Exception as e:
            logger.warning(f"SFTP non reconstruit après reset: {e}")
        kept_volumes = docker_manager.remove_anonymous_volumes(volumes)

    return {
        "message": f"Version changée → {request.server_type} {request.version}",
        "kept_volumes": kept_volumes,
        "server": {
            "id": server.id,
            "server_type": server.server_type,
            "version": server.version,
            "status": server.status,
        }
    }


@router.get("/{server_id}/logs")
def get_server_logs(
    server_id: int,
    tail: int = 100,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne les dernières lignes de logs du serveur."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : voir les logs/console = niveau "manage"
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès aux logs de ce serveur.")

    if not server.docker_id:
        return {"logs": "Aucun conteneur Docker associé"}

    # Sécurité : limiter le nombre de lignes pour éviter un DoS mémoire
    safe_tail = min(max(tail, 1), 1000)
    logs = docker_manager.get_container_logs(server.docker_id, tail=safe_tail)
    return {"logs": logs}


@router.put("/{server_id}/alias")
def update_alias(
    server_id: int,
    data: dict,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Met à jour l'alias de connexion d'un serveur (owner/admin uniquement)."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    if not current_user.is_admin and server.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Seul le propriétaire peut modifier l'alias.")

    alias = (data.get("alias") or "").strip()
    if len(alias) > 50:
        raise HTTPException(status_code=400, detail="L'alias ne peut pas dépasser 50 caractères.")

    server.connect_alias = alias if alias else None
    db.commit()
    return {"ok": True, "alias": server.connect_alias or f"srv-{server.id:04d}"}


@router.delete("/{server_id}")
def delete_server(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime un serveur (réservé au propriétaire et admins)."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : seul le propriétaire ou un admin peut supprimer
    if not current_user.is_admin and server.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Seul le propriétaire peut supprimer ce serveur.")

    from backend.game_server.sftp_manager import rebuild_sftp_container

    name = server.name
    try:
        with backup_manager.exclusive(server_id, "suppression"):
            if server.docker_id:
                try:
                    docker_manager.delete_container(server.docker_id)
                except RuntimeError as e:
                    # Sans sa ligne en base, le conteneur tournerait sans que personne le voie
                    raise HTTPException(status_code=500, detail=f"Rien n'a été supprimé. {e}")
            kept = _forget_server(server_id, name, db)
            db.delete(server)
            db.commit()
    except backup_manager.Busy as e:
        raise HTTPException(status_code=409, detail=str(e))
    except (RuntimeError, OSError) as e:
        logger.error(f"Suppression du serveur #{server_id} inachevée: {e}")
        raise HTTPException(status_code=500, detail=f"Suppression inachevée, relance-la. {e}")

    # Son compte SFTP part tout de suite
    try:
        rebuild_sftp_container(db)
    except Exception as e:
        logger.warning(f"SFTP rebuild échoué (non-bloquant): {e}")

    return {"message": " ".join([f"Serveur '{name}' supprimé."] + kept)}


@router.put("/{server_id}/resources")
def update_resources(
    server_id: int,
    request: UpdateResourcesRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Modifie les ressources (RAM + CPU) d'un serveur.
    Le CPU s'applique tout de suite ; la mémoire d'un jeu Java, au prochain (re)démarrage
    (`applies_at`).
    """
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    # RBAC : modifier les ressources = niveau "manage"
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de modifier ce serveur.")

    # Validation des limites
    if request.memory_mb < 256:
        raise HTTPException(status_code=400, detail="La RAM minimum est 256 Mo")
    if request.memory_mb > 16384:
        raise HTTPException(status_code=400, detail="La RAM maximum est 16 Go")
    if request.cpu_percent < 25:
        raise HTTPException(status_code=400, detail="Le CPU minimum est 25%")
    if request.cpu_percent > 400:
        raise HTTPException(status_code=400, detail="Le CPU maximum est 400% (4 cœurs)")

    # Appliquer au conteneur Docker si possible
    if server.docker_id:
        try:
            docker_manager.update_container_resources(
                docker_id=server.docker_id,
                game_type=server.game_type,
                memory_mb=request.memory_mb,
                cpu_percent=request.cpu_percent,
            )
        except RuntimeError as e:
            raise HTTPException(status_code=500, detail=str(e))

    # Mettre à jour en base
    server.memory_mb = request.memory_mb
    server.cpu_percent = request.cpu_percent
    db.commit()

    return {
        "message": f"Ressources de '{server.name}' mises à jour",
        "memory_mb": server.memory_mb,
        "cpu_percent": server.cpu_percent,
        "applies_at": _applies_at(server),
    }


class JvmFlagsRequest(BaseModel):
    """Données pour changer les flags JVM."""
    jvm_flags: str = ""


@router.put("/{server_id}/jvm-flags")
def update_jvm_flags(
    server_id: int,
    request: JvmFlagsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Enregistre les flags JVM d'un serveur, pris au prochain (re)démarrage (`applies_at`)."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    server.jvm_flags = _clean_jvm_flags(server.game_type, request.jvm_flags)
    db.commit()

    return {
        "message": f"Flags JVM de '{server.name}' mis à jour",
        "jvm_flags": server.jvm_flags,
        "applies_at": _applies_at(server),
    }


# --- Gestion des mondes ---

@router.get("/{server_id}/worlds")
def list_worlds(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les mondes du serveur (fonctionne même si le serveur est éteint)."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    from backend.game_server import container_files
    from backend.game_server.settings_router import PROPERTIES_PATH, _http_errors, _parse_properties

    with _http_errors():
        names = sorted(e["name"] for e in container_files.listdir(server.docker_id, "/data") or []
                       if e["is_dir"] and e["name"].startswith("world"))
        sizes = container_files.sizes(server.docker_id, [f"/data/{n}" for n in names])
        raw = container_files.decode(container_files.read(server.docker_id, PROPERTIES_PATH))

    return {
        "worlds": [{"name": n, "size": sizes.get(f"/data/{n}", "?")} for n in names],
        "seed": _parse_properties(raw).get("level-seed", ""),
    }


@router.delete("/{server_id}/worlds/{world_name}")
def reset_world(
    server_id: int,
    world_name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime/réinitialise un monde (le serveur doit être arrêté pour sécurité)."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")
    if not server.docker_id:
        raise HTTPException(status_code=400, detail="Pas de conteneur Docker")

    # Sécurité : validation STRICTE du nom de monde. Seuls "world" + alphanum/_/-
    # sont autorisés : la suppression ne peut viser qu'un dossier de monde.
    import re as _re
    # \Z (et non $) pour qu'un "world\n..." (newline = $ match en Python) soit rejeté.
    if not _re.match(r'^world[A-Za-z0-9_-]*\Z', world_name):
        raise HTTPException(status_code=400, detail="Nom de monde invalide")

    from backend.game_server import container_files
    from backend.game_server.settings_router import _http_errors

    try:
        # Sinon une sauvegarde en cours archiverait le serveur sans ce monde
        with backup_manager.exclusive(server_id, "réinitialisation"):
            _refuse_during_restore(server_id)
            # Allumé, Minecraft réécrirait les morceaux chargés dans le dossier effacé
            state = docker_manager.get_container_status(server.docker_id)["status"]
            if state == "unknown":
                raise HTTPException(status_code=503, detail="Docker ne répond pas, impossible de savoir si le "
                                    "serveur est éteint : réessaie dans un instant")
            if state in ("running", "paused", "restarting"):
                raise HTTPException(status_code=409, detail="Arrête le serveur avant de réinitialiser un monde")
            with _http_errors():
                container_files.remove(server.docker_id, f"/data/{world_name}")
    except backup_manager.Busy as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"message": f"Monde '{world_name}' supprimé. Il sera regénéré au prochain démarrage."}


# --- Base de données MySQL ---

class CreateDatabaseRequest(BaseModel):
    """Données pour créer une base de données."""
    db_name: str = "minecraft"
    db_user: str = "mc_user"
    db_password: str = "mc_pass"
    root_password: str = "root_pass"


@router.post("/{server_id}/database")
def create_database(
    server_id: int,
    request: CreateDatabaseRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Crée un conteneur MySQL/MariaDB associé au serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    import docker
    client = docker.from_env()

    container_name = f"omen-mysql-{server.id}"

    # Vérifier si déjà existant
    try:
        existing = client.containers.get(container_name)
        return {"message": "Base de données déjà existante", "status": existing.status, "host": container_name, "port": 3306}
    except Exception:
        pass

    try:
        # Télécharger MariaDB
        try:
            client.images.get("mariadb:10")
        except Exception:
            client.images.pull("mariadb:10")

        container = client.containers.create(
            image="mariadb:10",
            name=container_name,
            environment={
                "MYSQL_ROOT_PASSWORD": request.root_password,
                "MYSQL_DATABASE": request.db_name,
                "MYSQL_USER": request.db_user,
                "MYSQL_PASSWORD": request.db_password,
            },
            ports={"3306/tcp": None},  # Port aléatoire
            restart_policy={"Name": "unless-stopped"},
            detach=True,
        )
        container.start()

        return {
            "message": f"Base de données '{request.db_name}' créée",
            "host": container_name,
            "port": 3306,
            "db_name": request.db_name,
            "db_user": request.db_user,
            "db_password": request.db_password,
            "status": "running",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{server_id}/database")
def get_database_status(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne le statut de la base de données du serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    import docker
    client = docker.from_env()
    container_name = f"omen-mysql-{server.id}"

    try:
        container = client.containers.get(container_name)
        # Récupérer le port mappé
        ports = container.attrs.get("NetworkSettings", {}).get("Ports", {})
        mapped_port = None
        if "3306/tcp" in ports and ports["3306/tcp"]:
            mapped_port = ports["3306/tcp"][0].get("HostPort")

        return {
            "exists": True,
            "status": container.status,
            "host": "localhost",
            "port": mapped_port or 3306,
            "container_name": container_name,
        }
    except Exception:
        return {"exists": False}


@router.delete("/{server_id}/database")
def delete_database(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime le conteneur MySQL du serveur."""
    require_resource_access(current_user, "server", server_id, db, min_level="manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    import docker
    client = docker.from_env()
    container_name = f"omen-mysql-{server.id}"

    try:
        container = client.containers.get(container_name)
        container.remove(force=True)
        return {"message": "Base de données supprimée"}
    except Exception:
        raise HTTPException(status_code=404, detail="Aucune base de données trouvée")

