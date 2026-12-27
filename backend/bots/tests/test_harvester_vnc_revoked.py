"""Écran VNC de la moisson : le droit est relu pendant qu'il est ouvert, pas seulement à l'ouverture."""
import asyncio
import contextlib
import threading

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

import backend.auth.shared_access  # noqa: F401
import backend.bots.models  # noqa: F401
import backend.database as database
import backend.game_server.models  # noqa: F401
from backend.auth import ws_auth
from backend.auth.models import User
from backend.auth.utils import create_user_token
from backend.bots import harvester_router as hr
from backend.tests.connexions_ouvertes import DELAI_MAX, Controles

JOB = "0" * 32


class _EcranMuet:
    """x11vnc qui n'envoie rien : la connexion dure tant que personne ne la ferme."""

    async def read(self, _n):
        await asyncio.sleep(DELAI_MAX)      # atteint seulement quand un test échoue
        return b""

    def write(self, _octets):
        pass

    async def drain(self):
        pass

    def close(self):
        pass


@pytest.fixture
def base(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///%s" % (tmp_path / "base.db"), connect_args={"check_same_thread": False})
    database.configure_sqlite(engine)
    database.Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    with Session() as db:
        db.add(User(id=1, username="chef", hashed_password="x", is_admin=True, role="admin"))
        db.commit()
    monkeypatch.setattr(database, "SessionLocal", Session)
    monkeypatch.setattr(ws_auth, "WS_RECHECK_S", 0.01)
    yield Session
    engine.dispose()


@pytest.fixture
def ecran(base, tmp_path, monkeypatch):
    """``with ecran() as ws`` : un admin devant l'écran, une fois la liaison établie."""
    monkeypatch.setattr(hr, "HARVESTER_RUNS_DIR", tmp_path)
    monkeypatch.setattr(hr, "_job_awaiting", lambda _job: {"url": "x"})
    monkeypatch.setitem(hr._harvester_jobs, JOB, {"job_id": JOB, "process": None})
    relie = threading.Event()

    async def ouvrir(_socket):
        relie.set()
        return _EcranMuet(), _EcranMuet()
    monkeypatch.setattr(hr.asyncio, "open_unix_connection", ouvrir)
    app = FastAPI()
    app.include_router(hr.router)

    @contextlib.contextmanager
    def f():
        with base() as db:
            jeton = create_user_token(db.get(User, 1))
        with TestClient(app).websocket_connect("/api/bots/harvester/vnc/" + JOB) as ws:
            ws.send_json({"type": "auth", "token": jeton})
            assert relie.wait(DELAI_MAX)
            yield ws
    return f


def test_un_admin_retrograde_perd_l_ecran(base, ecran):
    with ecran() as ws:
        with base() as db:
            db.query(User).update({"is_admin": False, "role": "player"})
            db.commit()
        with pytest.raises(WebSocketDisconnect) as fin:
            ws.receive_bytes()
    assert fin.value.code == 1008


def test_une_base_occupee_un_instant_ne_coupe_pas_l_ecran(ecran, monkeypatch):
    controles = Controles(monkeypatch, hr)
    with ecran():
        connexion = controles.connexion()
        controles.pannes[connexion] = 2
        assert controles.reste_ouverte(connexion)
        assert controles.pannes[connexion] == 0     # les deux lectures ratées ont bien eu lieu
