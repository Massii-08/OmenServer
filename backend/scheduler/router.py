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

import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session
from typing import Optional

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.access_control import get_accessible_resource_ids, require_resource_access
from backend.game_server import backup_manager
from backend.game_server.models import GameServer
from backend.bots.models import Bot
from backend.scheduler.models import ScheduledTask
from backend.scheduler import engine

router = APIRouter(prefix="/api/scheduler", tags=["Tâches planifiées"])


# --- Schémas ---

class CreateTaskRequest(BaseModel):
    """Données pour créer une tâche planifiée : toutes les X heures OU à heure fixe."""
    server_id: Optional[int] = None
    bot_id: Optional[int] = None
    task_type: str = "backup"        # "backup", "restart", "bot_start", "bot_stop", "bot_restart"
    interval_hours: Optional[int] = None   # Intervalle en heures (6 si rien n'est précisé)
    schedule_time: Optional[str] = None    # Heure fixe "HH:MM", à l'horloge du serveur
    schedule_days: Optional[str] = None    # "daily" (par défaut) ou "mon,wed,fri"


class UpdateTaskRequest(BaseModel):
    """Données pour modifier une tâche (envoyer un mode fait quitter l'autre)."""
    interval_hours: Optional[int] = None
    schedule_time: Optional[str] = None
    schedule_days: Optional[str] = None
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


# --- Horaires ---

_TIME_RE = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")


def _schedule_columns(request, task: Optional[ScheduledTask] = None) -> dict:
    """Colonnes d'horaire voulues par la requête ({} si elle n'en parle pas).
    Un seul mode est rempli ; `task` complète une heure fixe modifiée à moitié."""
    hours, time, days = request.interval_hours, request.schedule_time, request.schedule_days
    if hours is None and time is None and days is None:
        return {}
    if hours is not None:
        if time is not None or days is not None:
            raise HTTPException(status_code=400, detail="Choisis un intervalle OU une heure fixe, pas les deux")
        if hours < 1 or hours > 168:
            raise HTTPException(status_code=400, detail="Intervalle: entre 1h et 168h (7 jours)")
        return {"interval_hours": hours, "schedule_time": None, "schedule_days": None}

    if time is None and task:
        time = task.schedule_time
    if not _TIME_RE.fullmatch(time or ""):
        raise HTTPException(status_code=400, detail="Heure fixe attendue au format HH:MM (00:00 à 23:59)")
    if days is None:
        days = (task.schedule_days if task else None) or "daily"
    names = {d.strip().lower() for d in days.split(",")}
    if names != {"daily"} and not names <= set(engine._DAY_MAP):
        raise HTTPException(status_code=400,
                            detail=f"Jours attendus : daily, ou une liste parmi {','.join(engine._DAY_MAP)}")
    ordered = "daily" if "daily" in names else ",".join(d for d in engine._DAY_MAP if d in names)
    return {"interval_hours": None, "schedule_time": time, "schedule_days": ordered}


def _describe(task: ScheduledTask) -> str:
    if task.schedule_time:
        return f"à {task.schedule_time}, {task.schedule_days}"
    return f"toutes les {task.interval_hours}h"


def _task_dict(task: ScheduledTask) -> dict:
    """Champs communs aux trois listes. Les dates portent leur fuseau : sans lui,
    le navigateur lirait cette heure UTC comme une heure locale."""
    def iso(date):
        return date.replace(tzinfo=timezone.utc).isoformat() if date else None

    return {
        "id": task.id,
        "server_id": task.server_id,
        "bot_id": task.bot_id,
        "task_type": task.task_type,
        "interval_hours": task.interval_hours,
        "schedule_time": task.schedule_time,
        "schedule_days": task.schedule_days,
        "enabled": task.enabled,
        "last_run": iso(task.last_run),
        "next_run": iso(task.next_run),
    }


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
        entry = _task_dict(task)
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
    return [_task_dict(t) for t in tasks]


@router.get("/bot/{bot_id}")
def list_bot_tasks(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les tâches d'un bot spécifique."""
    require_resource_access(current_user, "bot", bot_id, db, min_level="view_only")
    tasks = db.query(ScheduledTask).filter(ScheduledTask.bot_id == bot_id).all()
    return [_task_dict(t) for t in tasks]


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
    schedule = _schedule_columns(request) or {"interval_hours": 6}

    # Selon le type: vérifier serveur ou bot
    if request.task_type in valid_server_types:
        if not request.server_id:
            raise HTTPException(status_code=400, detail="server_id requis pour backup/restart")
        require_resource_access(current_user, "server", request.server_id, db, min_level="manage")
        server = db.query(GameServer).filter(GameServer.id == request.server_id).first()
        if not server:
            raise HTTPException(status_code=404, detail="Serveur non trouvé")
        if request.task_type == "backup":
            try:
                backup_manager.check_supported(server.game_type)
            except backup_manager.Unsupported as e:
                raise HTTPException(status_code=400, detail=str(e))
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
        enabled=True,
        **schedule,
    )
    task.next_run = engine.compute_next_run(task)
    db.add(task)
    db.commit()
    db.refresh(task)

    # Ajouter au scheduler
    engine.add_task(task)

    return {
        "message": f"Tâche '{task.task_type}' créée ({_describe(task)})",
        "task": {
            "id": task.id,
            "server_id": task.server_id,
            "bot_id": task.bot_id,
            "task_type": task.task_type,
            "interval_hours": task.interval_hours,
            "schedule_time": task.schedule_time,
            "schedule_days": task.schedule_days,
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

    for column, value in _schedule_columns(request, task).items():
        setattr(task, column, value)

    if request.enabled is not None:
        task.enabled = request.enabled

    task.next_run = engine.compute_next_run(task)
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
        task.next_run = engine.compute_next_run(task)
    db.commit()

    engine.update_task(task)

    status_text = "activée" if task.enabled else "désactivée ⏸️"
    return {"message": f"Tâche {status_text}", "enabled": task.enabled}
