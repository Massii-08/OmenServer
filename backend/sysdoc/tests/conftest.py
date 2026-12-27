"""Base SQLite temporaire + application minimale (auth + sysdoc). Hors ligne."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import backend.database as database
from backend.auth import ws_auth
from backend.auth.models import User
from backend.auth.utils import create_user_token


@pytest.fixture
def sf(monkeypatch, tmp_path):
    # Supprimer un compte touche toutes ces tables (backend/auth/accounts.py).
    import backend.auth.shared_access  # noqa: F401
    import backend.bots.models  # noqa: F401
    import backend.game_server.models  # noqa: F401
    import backend.sysdoc.models  # noqa: F401
    import backend.webserver.models  # noqa: F401
    # Un fichier, comme en production : chaque session a sa connexion. En mémoire, les
    # fils se partagent UNE connexion et lisent parfois la ligne d'un autre, ou rien.
    engine = create_engine("sqlite:///%s" % (tmp_path / "omen.db"),
                           connect_args={"check_same_thread": False})
    database.configure_sqlite(engine)
    database.Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    db = factory()
    db.add_all([
        User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"),
        User(id=2, username="bob", hashed_password="x", is_admin=False, role="player"),
    ])
    db.commit()
    db.close()
    monkeypatch.setattr(database, "SessionLocal", factory)
    yield factory
    engine.dispose()


@pytest.fixture
def client(sf, monkeypatch, tmp_path):
    from backend.agentchat import store as agentchat_store
    from backend.auth.invite_router import router as invite_router
    from backend.auth.router import router as auth_router
    from backend.sysdoc import ws_router as sd
    from backend.sysdoc.router import router as sysdoc_router

    monkeypatch.setattr(ws_auth, "WS_AUTH_TIMEOUT_S", 30)       # machine chargée
    monkeypatch.setattr(sd, "_KNOWN_MACHINES_FILE", tmp_path / "known.json")
    monkeypatch.setattr(agentchat_store, "AGENTCHAT_DIR", tmp_path / "agentchat")
    monkeypatch.setattr(sd, "manager", sd.ConnectionManager())
    monkeypatch.delenv("OMEN_LEGACY_AGENT_JWT", raising=False)

    app = FastAPI()
    for r in (auth_router, invite_router, sysdoc_router, sd.router):
        app.include_router(r)

    def _db():
        db = sf()
        try:
            yield db
        finally:
            db.close()
    app.dependency_overrides[database.get_db] = _db
    # « with » : HTTP et WebSocket partagent la même boucle (révocation à chaud).
    with TestClient(app) as c:
        yield c


@pytest.fixture
def headers(sf):
    def _make(username):
        db = sf()
        try:
            user = db.query(User).filter(User.username == username).first()
            return {"Authorization": "Bearer " + create_user_token(user)}
        finally:
            db.close()
    return _make
