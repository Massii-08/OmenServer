"""token_version : changer de mot de passe invalide TOUS les anciens jetons,
sur chaque chemin qui décode un JWT (HTTP, WebSocket, téléchargements)."""
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.websockets import WebSocketDisconnect

import backend.database as database
from backend.auth.models import User
from backend.auth.utils import (create_access_token, create_user_token, decode_token,
                                hash_password, revoke_user_tokens)

OLD, NEW = "ancien-mdp", "nouveau-mdp"


@pytest.fixture
def sf(monkeypatch):
    from backend.bots import harvester_router
    from backend.game_server import websocket as console
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    database.Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    db = factory()
    db.add(User(id=1, username="alice", hashed_password=hash_password(OLD),
                is_admin=True, role="admin"))
    db.commit()
    db.close()
    for mod in (database, harvester_router, console):
        monkeypatch.setattr(mod, "SessionLocal", factory, raising=False)
    return factory


@pytest.fixture
def client(sf):
    from backend.auth.router import router as auth_router
    from backend.bots.paper_ws import router as paper_router
    from backend.bots.scanner_router import router as scanner_router
    from backend.bots.yield_router import router as yield_router
    app = FastAPI()
    for r in (auth_router, paper_router, scanner_router, yield_router):
        app.include_router(r)

    def _db():
        db = sf()
        try:
            yield db
        finally:
            db.close()
    app.dependency_overrides[database.get_db] = _db
    return TestClient(app)


def _h(token):
    return {"Authorization": "Bearer " + token}


def _login(client, password):
    r = client.post("/api/auth/login", data={"username": "alice", "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _bump(sf):
    db = sf()
    revoke_user_tokens(db.query(User).one())
    db.commit()
    db.close()


def test_login_inclut_la_version(client):
    assert decode_token(_login(client, OLD))["tv"] == 0


def test_changer_le_mot_de_passe_invalide_les_anciens_jetons(client):
    old = _login(client, OLD)
    no_field = create_access_token({"sub": "alice"})
    assert client.get("/api/auth/me", headers=_h(old)).status_code == 200
    # Sans le champ : accepté tant que la version vaut 0 (déploiement sans coupure).
    assert client.get("/api/auth/me", headers=_h(no_field)).status_code == 200

    r = client.put("/api/auth/change-password", headers=_h(old),
                   json={"current_password": OLD, "new_password": NEW})
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=_h(old)).status_code == 401
    assert client.get("/api/auth/me", headers=_h(no_field)).status_code == 401
    # La session qui vient de changer le mot de passe reçoit un jeton frais.
    assert client.get("/api/auth/me", headers=_h(r.json()["access_token"])).status_code == 200
    assert client.get("/api/auth/me", headers=_h(_login(client, NEW))).status_code == 200


def test_un_echec_de_changement_ne_deconnecte_personne(client):
    old = _login(client, OLD)
    r = client.put("/api/auth/change-password", headers=_h(old),
                   json={"current_password": "faux", "new_password": NEW})
    assert r.status_code == 400
    assert client.get("/api/auth/me", headers=_h(old)).status_code == 200


@pytest.mark.parametrize("claim", ["0", None, 1, -1, 0.5, [0]])
def test_version_fantaisiste_refusee(client, claim):
    token = create_access_token({"sub": "alice", "tv": claim})
    assert client.get("/api/auth/me", headers=_h(token)).status_code == 401


def test_tous_les_decodeurs_refusent_un_jeton_perime(sf):
    from backend.auth.ws_auth import user_from_token
    from backend.bots.harvester_router import _ws_admin_from_token
    from backend.bots.paper_ws import _resolve_user
    from backend.game_server.websocket import get_user_from_token
    from backend.sysdoc.ws_router import _resolve_username
    decoders = [user_from_token, _ws_admin_from_token, _resolve_user,
                get_user_from_token, _resolve_username]
    db = sf()
    old = create_user_token(db.query(User).one())
    for d in decoders:
        assert d(old), d.__name__
    _bump(sf)
    fresh = create_user_token(sf().query(User).one())
    for d in decoders:
        assert not d(old), d.__name__
        assert not d(create_access_token({"sub": "alice"})), d.__name__
        assert d(fresh), d.__name__


def test_websocket_extension(client, sf):
    old = _login(client, OLD)
    with client.websocket_connect("/ws/paper") as ws:
        ws.send_text(json.dumps({"token": old}))
        assert ws.receive_json()["type"] == "brief_changed"
    _bump(sf)
    with client.websocket_connect("/ws/paper") as ws:
        ws.send_text(json.dumps({"token": old}))
        with pytest.raises(WebSocketDisconnect) as ei:
            ws.receive_json()
    assert ei.value.code == 1008


def test_migration_d_une_base_existante():
    """La ligne ajoutée à main.py : les comptes existants partent de la version 0."""
    engine = create_engine("sqlite://", poolclass=StaticPool)
    with engine.begin() as c:
        c.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, username VARCHAR(50), "
                       "hashed_password VARCHAR(255), is_admin BOOLEAN, role VARCHAR(20), "
                       "created_at DATETIME, invited_by INTEGER, allowed_modules VARCHAR(500))"))
        c.execute(text("INSERT INTO users (id, username, hashed_password) VALUES (1, 'a', 'x')"))
        c.execute(text("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"))
    user = sessionmaker(bind=engine)().query(User).one()
    assert user.token_version == 0
