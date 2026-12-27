"""Création et suppression d'un compte : rien ne passe d'un ancien compte à un nouveau.

SQLite redonne le numéro du dernier compte supprimé au compte créé ensuite, et un
nom libéré peut être repris. Les deux routes DELETE passent par ``delete_account``.
"""
import logging
import secrets
from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from backend.agentchat import store as agentchat_store
from backend.auth.access_control import managed_server_ids
from backend.auth.models import Invitation, User
from backend.auth.shared_access import SharedAccess
from backend.sysdoc.agent_tokens import delete_for_user

logger = logging.getLogger("omenserver")


def new_token_version() -> int:
    """Version de départ d'un compte créé, tirée au sort : les jetons émis pour un
    ancien compte du même nom ne valent rien pour le nouveau."""
    return secrets.randbelow(2 ** 31 - 1) + 1


def _owned_models():
    # Import tardif : ces modules importent eux-mêmes backend.auth.
    from backend.bots.models import Bot
    from backend.game_server.models import GameServer
    from backend.webserver.models import Website
    return GameServer, Bot, Website


def commit_access_change(db: Session, before: set, user: Optional[User]) -> Optional[str]:
    """Commit d'un changement de droits. ``before`` : ``managed_server_ids`` avant lui ;
    ``user`` : None si le compte disparaît. Les serveurs qu'il ne gère plus changent de
    mot de passe SFTP. Rend un avertissement si l'ancien peut encore servir."""
    # Import tardif : ces modules importent eux-mêmes backend.auth.
    from backend.game_server import sftp_manager
    from backend.game_server.models import GameServer
    db.flush()
    lost = before - (managed_server_ids(user, db) if user else set())
    servers = db.query(GameServer).filter(
        GameServer.id.in_(lost), GameServer.sftp_password.isnot(None)).all()
    for server in servers:
        server.sftp_password = sftp_manager.generate_sftp_password()
    db.commit()
    if not servers:
        return None
    try:
        status = sftp_manager.rebuild_sftp_container(db)["status"]
    except Exception as e:
        status = type(e).__name__
    if status in ("running", "no_servers", "no_containers"):
        return None
    logger.error("SFTP non resynchronisé après un retrait d'accès : %s", status)
    return ("Accès retiré, mais Docker n'a pas répondu : l'ancien mot de passe SFTP peut encore "
            "marcher. Régénère-le dans l'onglet Accès du serveur quand Docker répond.")


def delete_account(db: Session, user: User, admin: User) -> Optional[str]:
    """Supprime ``user`` (commit compris). Ses serveurs, bots et sites passent à
    l'admin qui le supprime ; ses accès, invitations et clés disparaissent.
    Rend l'avertissement de ``commit_access_change``."""
    managed = managed_server_ids(user, db)
    try:
        agentchat_store.forget_user(user.username)
    except (agentchat_store.StoreError, OSError) as e:
        # Ne bloque pas : la clé est refusée tant que son compte n'existe pas.
        logger.error("Agent Chat : accès de '%s' non effacé : %s", user.username, e)
    for model in _owned_models():
        db.query(model).filter(model.owner_id == user.id).update(
            {"owner_id": admin.id}, synchronize_session=False)
    db.query(SharedAccess).filter(SharedAccess.user_id == user.id).delete(synchronize_session=False)
    db.query(SharedAccess).filter(SharedAccess.granted_by == user.id).update(
        {"granted_by": admin.id}, synchronize_session=False)
    # Sans ça, il pourrait revenir avec un code préparé à l'avance.
    db.query(Invitation).filter(Invitation.created_by == user.id).delete(synchronize_session=False)
    delete_for_user(db, user.id)
    db.delete(user)
    return commit_access_change(db, managed, None)


def adopt_orphans(db: Session) -> None:
    """Au démarrage : ce qui n'a pas de propriétaire, ou dont le propriétaire n'existe
    plus, passe à l'admin principal ; les accès de comptes disparus sont effacés."""
    admin = db.query(User).filter(User.is_admin == True).first()  # noqa: E712
    if admin is None:
        return
    comptes = select(User.id)
    for model in _owned_models():
        for row in db.query(model).filter(
                or_(model.owner_id.is_(None), model.owner_id.notin_(comptes))).all():
            row.owner_id = admin.id
            logger.info("🔧 RBAC: %s '%s' → owner=%s", model.__tablename__, row.name, admin.username)
    db.query(SharedAccess).filter(SharedAccess.user_id.notin_(comptes)).delete(synchronize_session=False)
    db.commit()
