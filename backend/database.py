"""
Base de données SQLite avec SQLAlchemy.

SQLAlchemy est un ORM (Object-Relational Mapper).
Au lieu d'écrire du SQL brut, on manipule des objets Python
et SQLAlchemy les traduit en requêtes SQL automatiquement.

Exemple:
    Au lieu de: "INSERT INTO users (username) VALUES ('admin')"
    On écrit:   user = User(username="admin")
                db.add(user)
"""

import logging

from sqlalchemy import create_engine, event
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker

from backend.config import settings

logger = logging.getLogger("omenserver")

# Crée le "moteur" de connexion à la base de données
# check_same_thread=False est nécessaire pour SQLite avec FastAPI (multi-thread)
engine = create_engine(
    settings.DATABASE_URL,
    connect_args={"check_same_thread": False}
)


def configure_sqlite(target_engine):
    """
    Règle chaque nouvelle connexion SQLite (sans effet sur un autre moteur) :
    - busy_timeout : attendre 5 s un verrou au lieu d'échouer « database is locked »
    - WAL : les lectures ne bloquent plus les écritures, et inversement
    - synchronous=NORMAL : sûr en WAL (une coupure peut perdre les toutes
      dernières transactions, jamais corrompre la base)
    """
    if target_engine.dialect.name != "sqlite":
        return

    @event.listens_for(target_engine, "connect")
    def _set_pragmas(dbapi_connection, _record):
        cursor = dbapi_connection.cursor()
        try:
            for pragma in ("busy_timeout=5000", "journal_mode=WAL", "synchronous=NORMAL"):
                try:
                    cursor.execute("PRAGMA " + pragma)
                    cursor.fetchall()
                except Exception as e:  # noqa: BLE001 — un réglage, pas une condition
                    logger.warning("SQLite : PRAGMA %s refusé : %s", pragma, e)
        finally:
            cursor.close()


configure_sqlite(engine)

# SessionLocal = la "fabrique" de sessions de base de données
# Chaque requête API utilisera sa propre session
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Base = la classe parente de tous nos modèles (User, GameServer, etc.)
Base = declarative_base()


def get_db():
    """
    Dépendance FastAPI qui fournit une session de base de données.

    Utilisation dans un router:
        @router.get("/exemple")
        def mon_endpoint(db: Session = Depends(get_db)):
            # utiliser db ici...

    La session est automatiquement fermée après chaque requête.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def create_tables():
    """
    Crée toutes les tables dans la base de données.
    Appelé au démarrage du serveur.
    Si les tables existent déjà, ne fait rien.
    """
    # Importer tous les modèles pour que SQLAlchemy les découvre
    import backend.auth.models        # noqa: User, Invitation
    import backend.auth.shared_access  # noqa: SharedAccess
    import backend.game_server.models  # noqa: GameServer
    import backend.scheduler.models    # noqa: ScheduledTask
    import backend.bots.models         # noqa: Bot
    import backend.webserver.models    # noqa: Website
    import backend.network.models      # noqa: WolDevice, NetworkLog
    import backend.sysdoc.models       # noqa: AgentToken
    import backend.activity.models     # noqa: ServerActivity
    Base.metadata.create_all(bind=engine)
