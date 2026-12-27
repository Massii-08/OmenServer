"""
Routes de sauvegarde des serveurs de jeux.

Routes:
    POST   /api/servers/{id}/backup         → Créer une sauvegarde manuelle
    GET    /api/servers/{id}/backup-status   → Opération en cours et dernier résultat
    GET    /api/servers/{id}/backups         → Lister les sauvegardes (auto + manual)
    POST   /api/servers/{id}/restore/{bid}   → Restaurer une sauvegarde
    PUT    /api/servers/{id}/backups/{bid}    → Renommer une sauvegarde
    DELETE /api/servers/{id}/backups/{bid}    → Supprimer une sauvegarde
"""

import logging
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from typing import Optional
from sqlalchemy.orm import Session

from backend.activity.router import log_activity
from backend.database import get_db
from backend.auth.models import User
from backend.auth.utils import get_current_user
from backend.auth.access_control import can_access_resource
from backend.game_server.models import GameServer
from backend.game_server import backup_manager

logger = logging.getLogger("omenserver")

# Cloudflare coupe une requête restée 125 s sans réponse
ANSWER_PATIENCE = 60

# Dernier résultat par serveur, avec sa date de création : SQLite redonne le numéro
# d'un serveur supprimé, et le suivant ne doit pas voir ce résultat
_last = {}

# Opérations que l'arrêt du site doit attendre
_threads = set()


def _wait_threads():
    for thread in list(_threads):
        thread.join()


@asynccontextmanager
async def _lifespan(_app):
    """À l'arrêt, uvicorn attend les requêtes, pas les fils : sans cette attente, un
    redémarrage du site couperait une restauration à laquelle il a déjà répondu 202."""
    yield
    await run_in_threadpool(_wait_threads)


router = APIRouter(prefix="/api/servers", tags=["Sauvegardes"], lifespan=_lifespan)


class CreateBackupRequest(BaseModel):
    backup_name: Optional[str] = None


class RenameBackupRequest(BaseModel):
    new_name: str


def _get_server(server_id: int, db: Session) -> GameServer:
    """Récupère un serveur ou lève une 404."""
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Serveur non trouvé"
        )
    return server


def _run(server: GameServer, operation: str, work, action: str, username: str, db: Session):
    """Lance `work` dans un fil à part et rend sa réponse, ou une 202 si elle tarde trop.

    `work` rend (réponse, message pour le site, détail pour l'historique). Ni lui ni le
    fil ne touchent à `server` ou à `db` : cette session appartient à la requête."""
    server_id, created_at, bind = server.id, server.created_at, db.get_bind()
    outcome = {}

    def run():
        ok, message = False, "Erreur interne, le détail est dans le journal du site"
        try:
            outcome["answer"], message, details = work()
            ok = True
            with Session(bind) as own:
                log_activity(server_id, username, action, details, db=own)
        except BaseException as e:  # noqa: BLE001 — rendue à la requête si elle attend encore
            outcome["error"] = e
            known = isinstance(e, RuntimeError)
            if known and not ok:
                message = str(e)
            state = "faite, mais pas notée dans l'historique" if ok else "échouée"
            logger.error(f"Serveur #{server_id} : {operation} {state}: {e}", exc_info=not known)
        finally:
            _last[server_id] = (created_at, {
                "operation": operation, "ok": ok, "message": message,
                "finished_at": datetime.now(timezone.utc).isoformat(),
            })
            lock.__exit__(None, None, None)
            _threads.discard(thread)

    thread = threading.Thread(target=run, name=f"{operation}-{server_id}")
    # Pris ici et rendu par le fil : « déjà en cours » est dit tout de suite
    lock = backup_manager.exclusive(server_id, operation)
    lock.__enter__()
    _threads.add(thread)
    try:
        thread.start()
    except BaseException:
        _threads.discard(thread)
        lock.__exit__(None, None, None)
        raise

    thread.join(ANSWER_PATIENCE)
    if thread.is_alive():
        return JSONResponse({"status": "running", "operation": operation}, status.HTTP_202_ACCEPTED)
    if "answer" not in outcome:  # une activité non notée n'annule pas une opération faite
        raise outcome["error"]
    return outcome["answer"]


@router.post("/{server_id}/backup")
def create_backup(
    server_id: int,
    request: Optional[CreateBackupRequest] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Créer une sauvegarde manuelle du serveur avec un nom optionnel."""
    server = _get_server(server_id, db)

    # RBAC : seul le propriétaire ou un admin peut créer des backups
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de sauvegarder ce serveur.")

    if not server.docker_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ce serveur n'a pas de conteneur Docker associé"
        )

    params = dict(
        server_id=server.id,
        server_name=server.name,
        docker_id=server.docker_id,
        custom_name=request.backup_name if request else None,
        backup_type="manual",
        game_type=server.game_type,
    )

    def work():
        # __wrapped__ : sans son propre verrou, _run l'a déjà pris
        backup = backup_manager.create_backup.__wrapped__(**params)
        return backup, f"Sauvegarde '{backup['id']}' créée", backup["id"]

    try:
        return _run(server, "sauvegarde", work, "Sauvegardé", current_user.username, db)
    except RuntimeError as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(e)
        )


@router.get("/{server_id}/backup-status")
def backup_status(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ce qui tourne sur les données du serveur, et comment a fini la dernière
    sauvegarde ou restauration demandée ici (oublié au redémarrage du site)."""
    server = _get_server(server_id, db)
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès à ce serveur.")

    # Dans cet ordre : « plus rien ne tourne » doit venir avec le résultat qui va avec
    operation = backup_manager.running_operation(server_id)
    created_at, last = _last.get(server_id, (None, None))
    return {"operation": operation, "last": last if created_at == server.created_at else None}


@router.get("/{server_id}/backups")
def list_backups(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lister toutes les sauvegardes d'un serveur (auto + manual séparés)."""
    _get_server(server_id, db)  # Vérifier que le serveur existe
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès à ce serveur.")

    auto_backups = backup_manager.list_backups(server_id, backup_type="auto")
    manual_backups = backup_manager.list_backups(server_id, backup_type="manual")

    return {
        "auto": auto_backups,
        "manual": manual_backups,
        "auto_count": len(auto_backups),
        "manual_count": len(manual_backups),
        "count": len(auto_backups) + len(manual_backups),
    }


@router.post("/{server_id}/restore/{backup_id}")
def restore_backup(
    server_id: int,
    backup_id: str,
    backup_type: str = Query(default="manual"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Restaurer une sauvegarde (le serveur doit être arrêté)."""
    server = _get_server(server_id, db)

    # RBAC : seul le propriétaire ou un admin peut restaurer
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de restaurer sur ce serveur.")

    if not server.docker_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ce serveur n'a pas de conteneur Docker associé"
        )

    docker_id = server.docker_id

    def work():
        backup_manager.restore_backup.__wrapped__(server_id, backup_id, docker_id, backup_type)
        message = f"Sauvegarde '{backup_id}' restaurée avec succès"
        return {"message": message}, message, f"Sauvegarde {backup_id}"

    try:
        return _run(server, "restauration", work, "Restauré", current_user.username, db)
    except RuntimeError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.put("/{server_id}/backups/{backup_id}")
def rename_backup(
    server_id: int,
    backup_id: str,
    request: RenameBackupRequest,
    backup_type: str = Query(default="manual"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Renommer une sauvegarde."""
    _get_server(server_id, db)

    # RBAC : seul le propriétaire ou un admin peut renommer
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de modifier les sauvegardes de ce serveur.")

    try:
        result = backup_manager.rename_backup(server_id, backup_id, request.new_name, backup_type=backup_type)
        return result
    except RuntimeError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.delete("/{server_id}/backups/{backup_id}")
def delete_backup(
    server_id: int,
    backup_id: str,
    backup_type: str = Query(default="manual"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprimer une sauvegarde."""
    _get_server(server_id, db)

    # RBAC : seul le propriétaire ou un admin peut supprimer
    if not can_access_resource(current_user, "server", server_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de supprimer les sauvegardes de ce serveur.")

    try:
        backup_manager.delete_backup(server_id, backup_id, backup_type=backup_type)
        log_activity(server_id, current_user.username, "Supprimé", f"Sauvegarde {backup_id}", db=db)
        return {"message": f"Sauvegarde supprimée"}
    except RuntimeError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )
