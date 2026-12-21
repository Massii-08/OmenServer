"""Modèle sysdoc — jetons d'agent (un par machine)."""
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String

from backend.database import Base


class AgentToken(Base):
    """Jeton d'un PC. Seul son hachage SHA-256 est stocké : une fuite de la base
    ne donne aucun jeton utilisable. Révoquer = supprimer la ligne."""
    __tablename__ = "sysdoc_agent_tokens"
    # Un identifiant n'est jamais réattribué : une connexion ouverte le mémorise.
    __table_args__ = {"sqlite_autoincrement": True}

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True, nullable=False)
    machine = Column(String(128), nullable=False)
    token_hash = Column(String(64), unique=True, index=True, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    last_used_at = Column(DateTime, nullable=True)
