"""
Routes Historique — Journalisation des actions utilisateur.

Enregistre et consulte l'historique d'activité du serveur.

Routes:
    GET  /api/servers/{id}/activity    → Liste paginée des actions
    POST /api/servers/{id}/activity    → Ajouter une entrée (usage interne)
"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.access_control import require_resource_access
from backend.auth.utils import get_current_user
from backend.auth.models import User
from backend.game_server.models import GameServer
from backend.activity.models import ServerActivity

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/servers", tags=["Historique"])

# Entrées gardées par serveur
MAX_ENTRIES = 200


class ActivityEntry(BaseModel):
    action: str
    details: str = ""


def log_activity(server_id: int, username: str, action: str, details: str = "", *, db: Session):
    """
    Note une action dans l'historique (appelable depuis d'autres routers), dans la
    base de `db`. Ne lève jamais : l'action est faite, une ligne perdue ne l'annule pas.

    À appeler APRÈS le commit() de l'action : la ligne s'écrit à part, et SQLite n'a
    qu'un verrou d'écriture. Si `db` le tient encore, elle attend 5 s puis se perd.
    """
    try:
        with Session(db.get_bind()) as journal:
            journal.add(ServerActivity(
                server_id=server_id, username=username, action=action[:100], details=details[:500]))
            journal.flush()
            lignes = journal.query(ServerActivity).filter(ServerActivity.server_id == server_id)
            recentes = lignes.order_by(ServerActivity.id.desc()).limit(MAX_ENTRIES)
            lignes.filter(ServerActivity.id.not_in(recentes.with_entities(ServerActivity.id))) \
                .delete(synchronize_session=False)
            journal.commit()
    except Exception:  # noqa: BLE001
        logger.warning("Historique du serveur %s : « %s » non noté", server_id, action, exc_info=True)


@router.get("/{server_id}/activity")
def get_activity(
    server_id: int,
    limit: int = Query(50, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retourne l'historique d'activité du serveur."""
    require_resource_access(current_user, "server", server_id, db)
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    lignes = db.query(ServerActivity).filter(ServerActivity.server_id == server_id)
    return {
        "entries": [{
            "timestamp": e.timestamp.isoformat(),
            "username": e.username,
            "action": e.action,
            "details": e.details,
        } for e in lignes.order_by(ServerActivity.id.desc()).limit(limit)],
        "total": lignes.count(),
    }


@router.post("/{server_id}/activity")
def add_activity(
    server_id: int,
    entry: ActivityEntry,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ajouter une entrée manuellement."""
    require_resource_access(current_user, "server", server_id, db, "manage")
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    if not server:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    log_activity(server_id, current_user.username, entry.action, entry.details, db=db)
    return {"message": "Entrée ajoutée"}
