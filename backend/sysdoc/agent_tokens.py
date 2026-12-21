"""Jetons d'agent sysdoc : création, vérification, révocation.

Un jeton n'autorise QUE la connexion ``/ws/sysdoc/agent/{compte}/{machine}`` pour
laquelle il a été créé. Ce n'est pas un JWT : ``decode_token`` le refuse, il ne
peut donc ouvrir aucune route utilisateur.
"""
import hashlib
import logging
import os
import re
import secrets
from datetime import datetime, timezone
from typing import List, Optional, Tuple

from sqlalchemy.orm import Session

from backend import database
from backend.auth.models import User
from backend.sysdoc.models import AgentToken

logger = logging.getLogger("omenserver.sysdoc")

TOKEN_PREFIX = "oma_"
LEGACY_ENV = "OMEN_LEGACY_AGENT_JWT"
_MACHINE_RE = re.compile(r"[A-Za-z0-9_-]{1,128}")


def legacy_jwt_allowed() -> bool:
    """Transition : les agents déjà installés signent un JWT avec SECRET_KEY.
    Accepté par défaut ; ``OMEN_LEGACY_AGENT_JWT=0`` ferme la porte."""
    return os.environ.get(LEGACY_ENV, "1").strip().lower() not in ("0", "false", "no", "off")


def valid_machine(machine: str) -> bool:
    """Même alphabet que le nom envoyé par l'agent (tools/diagnostic_agent)."""
    return bool(_MACHINE_RE.fullmatch(machine or ""))


def hash_token(token: str) -> str:
    # SHA-256 simple : le jeton a 256 bits d'aléa, rien à ralentir.
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create(db: Session, user: User, machine: str) -> Tuple[AgentToken, str, List[int]]:
    """Crée le jeton de la machine en remplaçant l'éventuel précédent.
    Retourne (ligne, jeton en clair, identifiants remplacés)."""
    old = db.query(AgentToken).filter(AgentToken.user_id == user.id,
                                      AgentToken.machine == machine).all()
    replaced = [row.id for row in old]
    for row in old:
        db.delete(row)
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = AgentToken(user_id=user.id, machine=machine, token_hash=hash_token(token))
    db.add(row)
    db.commit()
    db.refresh(row)
    return row, token, replaced


def delete_for_user(db: Session, user_id: int) -> None:
    """À appeler quand un compte est supprimé (sans commit) : SQLite réutilise les
    identifiants, un nouveau compte hériterait sinon des jetons de l'ancien."""
    db.query(AgentToken).filter(AgentToken.user_id == user_id).delete(synchronize_session=False)


def authenticate(username: str, machine: str, token: str) -> Optional[int]:
    """Identifiant du jeton s'il vaut pour CE compte et CETTE machine, sinon None."""
    if not token.startswith(TOKEN_PREFIX):
        return None
    db = database.SessionLocal()
    try:
        row = (db.query(AgentToken).join(User, User.id == AgentToken.user_id)
               .filter(AgentToken.token_hash == hash_token(token),
                       AgentToken.machine == machine,
                       User.username == username).first())
        return row.id if row else None
    finally:
        db.close()


def touch(token_id: int) -> None:
    """Date la dernière utilisation. Un échec d'écriture ne coupe pas l'agent."""
    db = database.SessionLocal()
    try:
        db.query(AgentToken).filter(AgentToken.id == token_id).update(
            {"last_used_at": datetime.now(timezone.utc)}, synchronize_session=False)
        db.commit()
    except Exception as exc:     # noqa: BLE001
        db.rollback()
        logger.warning("[sysdoc] last_used_at non enregistré : %s", exc)
    finally:
        db.close()
