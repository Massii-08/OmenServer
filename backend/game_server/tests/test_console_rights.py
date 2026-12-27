"""Console ouverte : les droits suivent le compte et le partage, sans attendre que
l'onglet soit fermé (une console peut rester ouverte des jours)."""
import pytest
from docker.utils import split_command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.websockets import WebSocketDisconnect

import backend.database as database
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import create_user_token, revoke_user_tokens
from backend.game_server import websocket as console
from backend.game_server.models import GameServer

INVITE = 2


class _Conteneur:
    """Conteneur factice : note les commandes que Minecraft recevrait."""
    status = "running"

    def __init__(self):
        self.commandes = []

    def logs(self, stream=False, **_):
        return iter([]) if stream else b""

    def reload(self):
        pass

    def exec_run(self, cmd, **_):
        args = split_command(cmd) if isinstance(cmd, str) else cmd     # comme docker
        assert args[0] == "rcon-cli"
        self.commandes.append(" ".join(args[1:]))                      # comme rcon-cli
        return type("R", (), {"output": b"fait"})()


@pytest.fixture
def base(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    database.Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as db:
        db.add_all([
            User(id=1, username="proprio", hashed_password="x", role="developer"),
            User(id=INVITE, username="invite", hashed_password="x", role="player"),
            GameServer(id=1, name="S", docker_id="abc", owner_id=1, status="running"),
            SharedAccess(resource_type="server", resource_id=1, user_id=INVITE,
                         access_level="manage", granted_by=1),
        ])
        db.commit()
    monkeypatch.setattr(database, "SessionLocal", Session)
    monkeypatch.setattr(console, "SessionLocal", Session)
    return Session


@pytest.fixture
def conteneur(monkeypatch):
    c = _Conteneur()
    monkeypatch.setattr(console, "_open_container", lambda _id: c)
    return c


@pytest.fixture
def ouvrir(base):
    """``ouvrir()`` : console de l'invité, avec son vrai jeton de session."""
    app = FastAPI()
    app.include_router(console.router)
    client = TestClient(app)

    def f():
        with base() as db:
            jeton = create_user_token(db.get(User, INVITE))
        ws = client.websocket_connect("/ws/servers/1/console")
        ws.__enter__()
        ws.send_json({"type": "auth", "token": jeton})
        return ws
    return f


def _retire(db):
    db.query(SharedAccess).delete()


def _baisse(db):
    db.query(SharedAccess).update({"access_level": "view_only"})


def _supprime_le_compte(db):
    db.query(User).filter(User.id == INVITE).delete()


def _change_le_mot_de_passe(db):
    revoke_user_tokens(db.get(User, INVITE))


def _applique(base, changement):
    with base() as db:
        changement(db)
        db.commit()


def _commande(ws, texte):
    ws.send_json({"type": "command", "data": texte})
    return ws.receive_json()


@pytest.mark.parametrize("changement", [
    _retire, _baisse, _supprime_le_compte, _change_le_mot_de_passe])
def test_plus_aucune_commande_des_que_le_droit_est_retire(base, conteneur, ouvrir, changement):
    ws = ouvrir()
    assert _commande(ws, "say bonjour") == {"type": "info", "data": "[RCON] fait"}
    _applique(base, changement)
    assert _commande(ws, "op invite")["type"] == "error"
    ws.close()
    assert conteneur.commandes == ["say bonjour"]


@pytest.mark.parametrize("changement", [_retire, _supprime_le_compte, _change_le_mot_de_passe])
def test_la_lecture_s_arrete_aussi(base, conteneur, ouvrir, monkeypatch, changement):
    monkeypatch.setattr(console, "HEARTBEAT_S", 0.05)
    ws = ouvrir()
    assert ws.receive_json() == {"type": "ping"}
    _applique(base, changement)
    with pytest.raises(WebSocketDisconnect) as fin:
        for _ in range(20):
            ws.receive_json()
    assert fin.value.code == 4003


def test_une_console_en_regle_reste_ouverte(base, conteneur, ouvrir, monkeypatch):
    monkeypatch.setattr(console, "HEARTBEAT_S", 0.05)
    ws = ouvrir()
    _applique(base, _baisse)                    # la lecture reste permise
    assert [ws.receive_json() for _ in range(4)] == [{"type": "ping"}] * 4
    ws.close()


def test_dans_le_doute_aucune_commande(base, conteneur, ouvrir, monkeypatch):
    ws = ouvrir()
    assert _commande(ws, "say bonjour")["type"] == "info"

    def en_panne():
        raise RuntimeError("disk I/O error")
    monkeypatch.setattr(console, "SessionLocal", en_panne)
    assert _commande(ws, "op invite")["type"] == "error"
    ws.close()
    assert conteneur.commandes == ["say bonjour"]


@pytest.mark.parametrize("texte", ["say c'est parti", 'tellraw @a {"text":"bonjour"}', 'say "a  b"'])
def test_une_commande_arrive_telle_quelle(base, conteneur, ouvrir, texte):
    ws = ouvrir()
    assert _commande(ws, texte) == {"type": "info", "data": "[RCON] fait"}
    ws.close()
    assert conteneur.commandes == [texte]
