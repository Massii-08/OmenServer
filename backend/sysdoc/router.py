"""
HTTP router pour le module sysdoc.

  - GET    /api/sysdoc/me                 → infos de connexion de l'agent (sans secret)
  - GET    /api/sysdoc/agent-tokens       → machines ayant un jeton       (admin)
  - POST   /api/sysdoc/agent-tokens       → créer le jeton d'une machine  (admin)
  - DELETE /api/sysdoc/agent-tokens/{id}  → révoquer                      (admin)

Le reste passe par WebSocket — voir backend/sysdoc/ws_router.py.
"""
import logging
from typing import Optional

import anyio.from_thread
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.auth.models import User
from backend.auth.utils import get_current_user
from backend.database import get_db
from backend.sysdoc import agent_tokens, ws_router
from backend.sysdoc.models import AgentToken

logger = logging.getLogger("omenserver.sysdoc")

router = APIRouter(prefix="/api/sysdoc", tags=["sysdoc"])


def _require_admin(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Accès réservé aux administrateurs")
    return current_user


@router.get("/me")
def get_my_agent_config(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Infos de connexion pour l'agent Windows/macOS/Linux :
      - username  : à utiliser comme `OMEN_AGENT_USERNAME`
      - hub_url   : à utiliser comme `OMEN_HUB_URL` (sans le segment /agent/<user>/<machine>)
      - is_admin  : si vrai, l'UI propose de créer/révoquer des jetons de machine

    Ne renvoie JAMAIS la SECRET_KEY : qui la possède fabrique un jeton admin.
    """
    scheme = "wss" if request.url.scheme == "https" else "ws"
    return {
        "username": current_user.username,
        "hub_url": f"{scheme}://{request.url.netloc}/ws/sysdoc",
        "is_admin": bool(current_user.is_admin),
    }


def _iso(moment) -> Optional[str]:
    return moment.isoformat() + "Z" if moment else None      # stocké en UTC naïf


@router.get("/agent-tokens")
def list_agent_tokens(
    _admin: User = Depends(_require_admin),
    db: Session = Depends(get_db),
):
    rows = (db.query(AgentToken, User.username).join(User, User.id == AgentToken.user_id)
            .order_by(User.username, AgentToken.machine).all())
    return {"tokens": [
        {
            "id": row.id,
            "username": username,
            "machine": row.machine,
            "created_at": _iso(row.created_at),
            "last_used_at": _iso(row.last_used_at),
            "online": row.machine in ws_router.manager.list_machines(username),
        }
        for row, username in rows
    ]}


class CreateAgentTokenRequest(BaseModel):
    machine: str
    username: Optional[str] = None      # défaut : l'admin lui-même


@router.post("/agent-tokens")
def create_agent_token(
    request: CreateAgentTokenRequest,
    response: Response,
    admin: User = Depends(_require_admin),
    db: Session = Depends(get_db),
):
    """Crée le jeton d'une machine. Il n'est montré qu'ici ; l'éventuel jeton
    précédent de la même machine cesse aussitôt de fonctionner."""
    if not agent_tokens.valid_machine(request.machine):
        raise HTTPException(status_code=400, detail="Nom de machine invalide : lettres sans "
                                                    "accent, chiffres, - et _ (128 maximum)")
    owner = admin
    if request.username:
        owner = db.query(User).filter(User.username == request.username).first()
        if owner is None:
            raise HTTPException(status_code=404, detail="Utilisateur non trouvé")
    row, token, replaced = agent_tokens.create(db, owner, request.machine)
    if replaced:
        anyio.from_thread.run(ws_router.manager.close_agents, replaced)
    logger.info("[sysdoc] jeton d'agent %s créé pour %s/%s par %s",
                row.id, owner.username, row.machine, admin.username)
    response.headers["Cache-Control"] = "no-store"
    return {"id": row.id, "username": owner.username, "machine": row.machine, "token": token}


@router.delete("/agent-tokens/{token_id}")
def revoke_agent_token(
    token_id: int,
    admin: User = Depends(_require_admin),
    db: Session = Depends(get_db),
):
    """Révoque un jeton et coupe la machine si elle est connectée avec."""
    row = db.query(AgentToken).filter(AgentToken.id == token_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Jeton non trouvé")
    machine = row.machine
    db.delete(row)
    db.commit()
    anyio.from_thread.run(ws_router.manager.close_agents, [token_id])
    logger.info("[sysdoc] jeton d'agent %s (%s) révoqué par %s", token_id, machine, admin.username)
    return {"message": f"Jeton de '{machine}' révoqué"}
