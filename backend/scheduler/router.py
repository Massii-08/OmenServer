"""
Routes API pour les tâches planifiées.

Routes:
    GET    /api/scheduler/                     → Liste de toutes les tâches
    GET    /api/scheduler/server/{server_id}    → Tâches d'un serveur
    POST   /api/scheduler/                     → Créer une tâche
    PUT    /api/scheduler/{task_id}             → Modifier une tâche
    DELETE /api/scheduler/{task_id}             → Supprimer une tâche
    POST   /api/scheduler/{task_id}/toggle      → Activer/désactiver
"""

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session
from typing import Optional

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import get_accessible_resource_ids, require_resource_access
from backend.game_server.models import GameServer
from backend.bots.models import Bot
from backend.scheduler.models import ScheduledTask
from backend.scheduler import engine

router = APIRouter(prefix="/api/scheduler", tags=["Tâches planifiées"])


# --- Schémas ---

class CreateTaskRequest(BaseModel):
    """Données pour créer une tâche planifiée."""
    server_id: Optional[int] = None
    bot_id: Optional[int] = None
    task_type: str = "backup"        # "backup", "restart", "bot_start", "bot_stop", "bot_restart"
    interval_hours: int = 6          # Intervalle en heures


class UpdateTaskRequest(BaseModel):
    """Données pour modifier une tâche."""
    interval_hours: Optional[int] = None
    enabled: Optional[bool] = None


class TaskResponse(BaseModel):
    """Réponse avec les infos d'une tâche."""
    id: int
    server_id: int
    task_type: str
    interval_hours: int
    enabled: bool
    last_run: Optional[datetime]
    next_run: Optional[datetime]
    server_name: Optional[str] = None

    class Config:
        from_attributes = True


# --- Autorisation ---

def _require_task_access(user, task, db, min_level="manage"):
    """Garde d'une tâche existante : le droit se lit sur la ressource qu'elle vise.
    Une tâche sans ressource (globale) est réservée aux admins."""
    if task.server_id:
        require_resource_access(user, "server", task.server_id, db, min_level=min_level)
    elif task.bot_id:
        require_resource_access(user, "bot", task.bot_id, db, min_level=min_level)
    elif not user.is_admin:
        raise HTTPException(status_code=403, detail="Tâche globale : administrateurs uniquement")


# --- Routes ---

@router.get("/")
def list_tasks(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les tâches des serveurs et bots accessibles (admin : toutes)."""
    query = db.query(ScheduledTask)
    if not current_user.is_admin:
        query = query.filter(or_(
            ScheduledTask.server_id.in_(get_accessible_resource_ids(current_user, "server", db)),
            ScheduledTask.bot_id.in_(get_accessible_resource_ids(current_user, "bot", db)),
        ))
    tasks = query.all()
    result = []
    for task in tasks:
        entry = {
            "id": task.id,
            "server_id": task.server_id,
            "bot_id": task.bot_id,
            "task_type": task.task_type,
            "interval_hours": task.interval_hours,
            "enabled": task.enabled,
            "last_run": task.last_run.isoformat() if task.last_run else None,
            "next_run": task.next_run.isoformat() if task.next_run else None,
        }
        if task.server_id:
            server = db.query(GameServer).filter(GameServer.id == task.server_id).first()
            entry["server_name"] = server.name if server else "Serveur supprimé"
            entry["target_name"] = entry["server_name"]
        elif task.bot_id:
            bot = db.query(Bot).filter(Bot.id == task.bot_id).first()
            entry["bot_name"] = bot.name if bot else "Bot supprimé"
            entry["target_name"] = entry["bot_name"]
        else:
            entry["target_name"] = "?"
        result.append(entry)
    return result


@router.get("/server/{server_id}")
def list_server_tasks(
    server_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les tâches d'un serveur spécifique."""
    require_resource_access(current_user, "server", server_id, db, min_level="view_only")
    tasks = db.query(ScheduledTask).filter(ScheduledTask.server_id == server_id).all()
    return [{
        "id": t.id,
        "server_id": t.server_id,
        "bot_id": t.bot_id,
        "task_type": t.task_type,
        "interval_hours": t.interval_hours,
        "enabled": t.enabled,
        "last_run": t.last_run.isoformat() if t.last_run else None,
        "next_run": t.next_run.isoformat() if t.next_run else None,
    } for t in tasks]


@router.get("/bot/{bot_id}")
def list_bot_tasks(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les tâches d'un bot spécifique."""
    require_resource_access(current_user, "bot", bot_id, db, min_level="view_only")
    tasks = db.query(ScheduledTask).filter(ScheduledTask.bot_id == bot_id).all()
    return [{
        "id": t.id,
        "bot_id": t.bot_id,
        "task_type": t.task_type,
        "interval_hours": t.interval_hours,
        "enabled": t.enabled,
        "last_run": t.last_run.isoformat() if t.last_run else None,
        "next_run": t.next_run.isoformat() if t.next_run else None,
    } for t in tasks]


@router.post("/", status_code=status.HTTP_201_CREATED)
def create_task(
    request: CreateTaskRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Crée une nouvelle tâche planifiée."""
    # Validation des types
    valid_server_types = ("backup", "restart")
    valid_bot_types = ("bot_start", "bot_stop", "bot_restart")
    all_valid = valid_server_types + valid_bot_types

    if request.task_type not in all_valid:
        raise HTTPException(status_code=400, detail=f"Type de tâche invalide ({', '.join(all_valid)})")
    if request.interval_hours < 1 or request.interval_hours > 168:
        raise HTTPException(status_code=400, detail="Intervalle: entre 1h et 168h (7 jours)")

    # Selon le type: vérifier serveur ou bot
    if request.task_type in valid_server_types:
        if not request.server_id:
            raise HTTPException(status_code=400, detail="server_id requis pour backup/restart")
        require_resource_access(current_user, "server", request.server_id, db, min_level="manage")
        server = db.query(GameServer).filter(GameServer.id == request.server_id).first()
        if not server:
            raise HTTPException(status_code=404, detail="Serveur non trouvé")
        # Vérifier doublon
        existing = db.query(ScheduledTask).filter(
            ScheduledTask.server_id == request.server_id,
            ScheduledTask.task_type == request.task_type,
        ).first()
        if existing:
            raise HTTPException(status_code=400, detail=f"Une tâche '{request.task_type}' existe déjà pour ce serveur")

    elif request.task_type in valid_bot_types:
        if not request.bot_id:
            raise HTTPException(status_code=400, detail="bot_id requis pour les tâches bot")
        require_resource_access(current_user, "bot", request.bot_id, db, min_level="manage")
        bot = db.query(Bot).filter(Bot.id == request.bot_id).first()
        if not bot:
            raise HTTPException(status_code=404, detail="Bot non trouvé")
        # Vérifier doublon
        existing = db.query(ScheduledTask).filter(
            ScheduledTask.bot_id == request.bot_id,
            ScheduledTask.task_type == request.task_type,
        ).first()
        if existing:
            raise HTTPException(status_code=400, detail=f"Une tâche '{request.task_type}' existe déjà pour ce bot")

    task = ScheduledTask(
        server_id=request.server_id if request.task_type in valid_server_types else None,
        bot_id=request.bot_id if request.task_type in valid_bot_types else None,
        task_type=request.task_type,
        interval_hours=request.interval_hours,
        enabled=True,
        next_run=datetime.utcnow() + timedelta(hours=request.interval_hours),
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    # Ajouter au scheduler
    engine.add_task(task)

    return {
        "message": f"Tâche '{task.task_type}' créée (toutes les {task.interval_hours}h)",
        "task": {
            "id": task.id,
            "server_id": task.server_id,
            "bot_id": task.bot_id,
            "task_type": task.task_type,
            "interval_hours": task.interval_hours,
            "enabled": task.enabled,
        },
    }


@router.put("/{task_id}")
def update_task(
    task_id: int,
    request: UpdateTaskRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Modifie une tâche planifiée."""
    task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Tâche non trouvée")
    _require_task_access(current_user, task, db)

    if request.interval_hours is not None:
        if request.interval_hours < 1 or request.interval_hours > 168:
            raise HTTPException(status_code=400, detail="Intervalle: entre 1h et 168h")
        task.interval_hours = request.interval_hours
        task.next_run = datetime.utcnow() + timedelta(hours=request.interval_hours)

    if request.enabled is not None:
        task.enabled = request.enabled

    db.commit()

    # Mettre à jour dans le scheduler
    engine.update_task(task)

    return {"message": "Tâche mise à jour", "enabled": task.enabled}


@router.delete("/{task_id}")
def delete_task(
    task_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprime une tâche planifiée."""
    task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Tâche non trouvée")
    _require_task_access(current_user, task, db)

    engine.remove_task(task.id)

    db.delete(task)
    db.commit()
    return {"message": "Tâche supprimée"}


@router.post("/{task_id}/toggle")
def toggle_task(
    task_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Active ou désactive une tâche."""
    task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Tâche non trouvée")
    _require_task_access(current_user, task, db)

    task.enabled = not task.enabled
    if task.enabled:
        task.next_run = datetime.utcnow() + timedelta(hours=task.interval_hours)
    db.commit()

    engine.update_task(task)

    status_text = "activée" if task.enabled else "désactivée ⏸️"
    return {"message": f"Tâche {status_text}", "enabled": task.enabled}
