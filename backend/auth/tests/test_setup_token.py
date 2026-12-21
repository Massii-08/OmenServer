"""Le premier compte (admin) exige le jeton d'installation."""
import logging
import os
import stat

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.auth.shared_access  # noqa: F401
import backend.bots.models  # noqa: F401
import backend.game_server.models  # noqa: F401
from backend.auth import rate_limiter
from backend.auth import router as auth_router
from backend.auth.models import User
from backend.database import Base, get_db

BODY = {"username": "massii", "password": "motdepasse-de-test"}


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    monkeypatch.delenv("OMEN_SETUP_TOKEN", raising=False)
    rate_limiter._attempts.clear()
    try:
        from backend.auth import setup_token
        monkeypatch.setattr(setup_token, "TOKEN_PATH", tmp_path / "data" / "setup_token.txt")
    except ImportError:
        pass
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)

    def _db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app = FastAPI()
    app.include_router(auth_router.router)
    app.dependency_overrides[get_db] = _db
    # client = 127.0.0.1 : ce que voit le panel derrière son tunnel
    client = TestClient(app, client=("127.0.0.1", 5000))
    yield client, tmp_path / "data" / "setup_token.txt", Session
    rate_limiter._attempts.clear()


def test_sans_jeton_refuse_meme_en_local(ctx):
    client, _path, Session = ctx
    r = client.post("/api/auth/register", json=BODY)
    assert r.status_code == 403 and "OMEN_SETUP_TOKEN" in r.json()["detail"]
    assert Session().query(User).count() == 0


@pytest.mark.parametrize("bad", ["", "faux", "é"])
def test_mauvais_jeton_refuse(ctx, bad):
    assert ctx[0].post("/api/auth/register", json=dict(BODY, setup_token=bad)).status_code == 403


def test_jeton_du_fichier(ctx, caplog):
    client, path, Session = ctx
    from backend.auth import setup_token
    with caplog.at_level(logging.INFO, logger="omenserver"):
        token = setup_token.ensure_token()
    assert stat.S_IMODE(os.stat(str(path)).st_mode) == 0o600
    assert str(path) in caplog.text and token not in caplog.text
    assert setup_token.ensure_token() == token      # stable
    r = client.post("/api/auth/register", json=dict(BODY, setup_token=token))
    assert r.status_code == 200 and r.json()["user"]["is_admin"] is True
    assert not path.exists()
    # Une fois le premier compte créé : fermé, avec ou sans jeton.
    r = client.post("/api/auth/register", json=dict(BODY, username="x", setup_token=token))
    assert r.status_code == 403 and Session().query(User).count() == 1


def test_jeton_de_la_variable_par_en_tete(ctx, monkeypatch):
    client, path, _ = ctx
    monkeypatch.setenv("OMEN_SETUP_TOKEN", "jeton-env")
    r = client.post("/api/auth/register", json=BODY, headers={"X-Setup-Token": "jeton-env"})
    assert r.status_code == 200 and not path.exists()


def test_mot_de_passe_court_reste_un_400(ctx):
    assert ctx[0].post("/api/auth/register",
                       json={"username": "a", "password": "court"}).status_code == 400


def test_essais_limites(ctx):
    codes = [ctx[0].post("/api/auth/register", json=BODY).status_code for _ in range(6)]
    assert codes[-1] == 429 and codes[0] == 403
