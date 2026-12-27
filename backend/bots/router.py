"""
Routes Bots — CRUD et exécution de bots Python.

Routes:
    GET    /api/bots              → Lister tous les bots
    POST   /api/bots              → Créer un bot
    GET    /api/bots/{id}         → Détails d'un bot
    PUT    /api/bots/{id}         → Modifier un bot
    DELETE /api/bots/{id}         → Supprimer un bot
    POST   /api/bots/{id}/start   → Démarrer un bot
    POST   /api/bots/{id}/stop    → Arrêter un bot
    GET    /api/bots/{id}/logs    → Logs du bot
    GET    /api/bots/{id}/code    → Lire le code source
    PUT    /api/bots/{id}/code    → Sauvegarder le code source
"""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional

from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.auth.permissions import has_permission
from backend.auth.access_control import (
    can_access_resource, get_accessible_resource_ids, check_bot_quota, get_bot_count
)
from backend.bots import bot_process
from backend.bots.models import Bot

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/bots", tags=["Bots"])

class BotCreate(BaseModel):
    name: str
    description: str = ""
    bot_type: str = "custom"
    code: str = "# Mon bot Python\nimport time\n\nwhile True:\n    print('Bot en cours...')\n    time.sleep(10)\n"


class BotUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    bot_type: Optional[str] = None
    auto_restart: Optional[bool] = None


def _write_script(bot: Bot, code) -> None:
    """Remplace le script d'un coup : un enregistrement refusé ou interrompu
    laisse l'ancien code en place."""
    try:
        code.encode("utf-8")
    except (AttributeError, UnicodeEncodeError):
        raise HTTPException(400, "Code du bot manquant ou illisible")
    bot_process.BOTS_DIR.mkdir(parents=True, exist_ok=True)
    bot_process.write_atomic(bot_process.BOTS_DIR / bot.script_path, code)


def _drop_tasks(bot_id: int, db: Session) -> None:
    """Retire les tâches planifiées de cet identifiant. SQLite le redonnera au
    prochain bot créé : elles le lanceraient ou l'arrêteraient à sa place."""
    from backend.scheduler import engine
    from backend.scheduler.models import ScheduledTask
    for task in db.query(ScheduledTask).filter(ScheduledTask.bot_id == bot_id).all():
        engine.remove_task(task.id)
        db.delete(task)


@router.get("")
def list_bots(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liste les bots accessibles par l'utilisateur."""
    # RBAC : filtrer par ownership + shared access (admins voient tout)
    accessible_ids = get_accessible_resource_ids(current_user, "bot", db)
    if accessible_ids is not None:
        bots = db.query(Bot).filter(Bot.id.in_(accessible_ids)).order_by(Bot.created_at.desc()).all()
    else:
        bots = db.query(Bot).order_by(Bot.created_at.desc()).all()

    # Mettre à jour les statuts des bots
    result = []
    for b in bots:
        bot_process.refresh(b, db)
        result.append({
            "id": b.id,
            "name": b.name,
            "description": b.description,
            "bot_type": b.bot_type,
            "status": b.status,
            "auto_restart": b.auto_restart,
            "created_at": b.created_at.isoformat() if b.created_at else None,
            "last_run": b.last_run.isoformat() if b.last_run else None,
            "last_error": b.last_error,
            "owner_id": b.owner_id,
        })
    return result


@router.post("")
def create_bot(
    data: BotCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Créer un nouveau bot (réservé aux developers et admins)."""
    # RBAC : vérifier la permission de créer un bot
    if not has_permission(current_user, "create_bot"):
        raise HTTPException(
            status_code=403,
            detail="Seuls les développeurs et administrateurs peuvent créer des bots."
        )

    # RBAC : vérifier le quota pour les développeurs (max 3)
    if not check_bot_quota(current_user, db):
        count = get_bot_count(current_user, db)
        raise HTTPException(
            status_code=403,
            detail=f"Quota atteint ({count}/3 bots). Les développeurs peuvent créer max 3 bots."
        )

    # Créer le bot en DB avec owner_id. Un fichier par bot, même créés à la
    # même seconde (double-clic).
    bot = Bot(
        name=data.name,
        description=data.description,
        bot_type=data.bot_type,
        script_path=f"bot_{int(datetime.utcnow().timestamp())}_{uuid.uuid4().hex[:8]}.py",
        owner_id=current_user.id,
    )
    _write_script(bot, data.code)
    db.add(bot)
    db.flush()
    _drop_tasks(bot.id, db)     # restes d'un bot supprimé avant ce nettoyage
    db.commit()
    db.refresh(bot)

    return {"id": bot.id, "name": bot.name, "message": "Bot créé"}


@router.get("/{bot_id}")
def get_bot(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Détails d'un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : vérifier l'accès à ce bot
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="view_only"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès à ce bot.")

    bot_process.refresh(bot, db)
    return {
        "id": bot.id, "name": bot.name, "description": bot.description,
        "bot_type": bot.bot_type, "status": bot.status,
        "auto_restart": bot.auto_restart, "script_path": bot.script_path,
        "created_at": bot.created_at.isoformat() if bot.created_at else None,
        "last_run": bot.last_run.isoformat() if bot.last_run else None,
        "last_error": bot.last_error, "owner_id": bot.owner_id,
    }


@router.put("/{bot_id}")
def update_bot(
    bot_id: int,
    data: BotUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Modifier un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : seul le propriétaire ou un admin peut modifier
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de modifier ce bot.")

    if data.name is not None:
        bot.name = data.name
    if data.description is not None:
        bot.description = data.description
    if data.bot_type is not None:
        bot.bot_type = data.bot_type
    if data.auto_restart is not None:
        bot.auto_restart = data.auto_restart

    db.commit()
    return {"message": "Bot mis à jour"}


@router.delete("/{bot_id}")
def delete_bot(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprimer un bot (réservé au propriétaire et admins)."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : seul le propriétaire ou un admin peut supprimer
    if not current_user.is_admin and bot.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Seul le propriétaire peut supprimer ce bot.")

    # Arrêter si en cours. Un échec interrompt la suppression : sinon le bot
    # continuerait de tourner sans plus rien pour l'arrêter.
    try:
        bot_process.stop(bot, db)
    except bot_process.StopFailed as e:
        raise HTTPException(500, f"Erreur à l'arrêt: {e}")
    bot_process.forget(bot_id)

    # Supprimer le fichier
    script_file = bot_process.BOTS_DIR / bot.script_path
    if script_file.exists():
        script_file.unlink()

    # Supprimer les accès partagés
    from backend.auth.shared_access import SharedAccess
    db.query(SharedAccess).filter(
        SharedAccess.resource_type == "bot",
        SharedAccess.resource_id == bot_id,
    ).delete()
    _drop_tasks(bot_id, db)

    db.delete(bot)
    db.commit()
    return {"message": "Bot supprimé"}


# --- Fonctions helper (appelables par le scheduler) ---

def _start_bot_process(bot: Bot, db: Session) -> bool:
    """Démarrer un bot (sans passer par l'API auth). Utilisé par le scheduler.

    True si le bot vient d'être lancé, False s'il tournait déjà (état réel du
    process, pas la colonne status) ou si son script est introuvable.
    """
    try:
        bot_process.start(bot, db)
        return True
    except bot_process.AlreadyRunning:
        return False
    except bot_process.ScriptMissing as e:
        logger.error(f"Script bot introuvable: {e}")
        return False


def _stop_bot_process(bot: Bot, db: Session):
    """Arrêter un bot (sans passer par l'API auth). Utilisé par le scheduler."""
    bot_process.stop(bot, db)


@router.post("/{bot_id}/start")
def start_bot(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Démarrer un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : vérifier l'accès au bot (niveau start minimum)
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="start"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de démarrer ce bot.")

    try:
        pid = bot_process.start(bot, db)
    except bot_process.AlreadyRunning:
        raise HTTPException(400, "Bot déjà en cours d'exécution")
    except bot_process.ScriptMissing:
        raise HTTPException(404, "Script introuvable")
    except Exception as e:
        bot.status = "error"
        bot.last_error = str(e)
        db.commit()
        raise HTTPException(500, f"Erreur au démarrage: {e}")
    return {"message": f"Bot '{bot.name}' démarré (PID {pid})"}


@router.post("/{bot_id}/stop")
def stop_bot(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Arrêter un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : seul le propriétaire ou un admin peut arrêter
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit d'arrêter ce bot.")

    try:
        bot_process.stop(bot, db)
    except bot_process.StopFailed as e:
        raise HTTPException(500, f"Erreur à l'arrêt: {e}")
    return {"message": f"Bot '{bot.name}' arrêté"}


@router.get("/{bot_id}/logs")
def get_bot_logs(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Récupérer les logs d'un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : vérifier l'accès en lecture
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="view_only"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès aux logs de ce bot.")

    logs = bot_process.tail(bot_id)
    return {"logs": logs, "count": len(logs)}


@router.get("/{bot_id}/code")
def get_bot_code(
    bot_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lire le code source d'un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : vérifier l'accès en lecture
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="view_only"):
        raise HTTPException(status_code=403, detail="Tu n'as pas accès au code de ce bot.")

    script_file = bot_process.BOTS_DIR / bot.script_path
    if not script_file.exists():
        return {"code": "# Fichier introuvable\n"}

    return {"code": script_file.read_text(encoding="utf-8")}


@router.put("/{bot_id}/code")
def save_bot_code(
    bot_id: int,
    data: dict,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Sauvegarder le code source d'un bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id).first()
    if not bot:
        raise HTTPException(404, "Bot non trouvé")

    # RBAC : seul le propriétaire ou un admin peut modifier le code
    if not can_access_resource(current_user, "bot", bot_id, db, min_level="manage"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de modifier le code de ce bot.")

    _write_script(bot, data.get("code"))

    return {"message": "Code sauvegardé"}
