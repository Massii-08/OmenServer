"""Console ouverte : les droits suivent le compte et le partage, sans attendre que
l'onglet soit fermé (une console peut rester ouverte des jours)."""
import pytest
from docker.utils import split_command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import backend.database as database
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import create_user_token, revoke_user_tokens
from backend.game_server import websocket as console
from backend.game_server.models import GameServer
from backend.tests.connexions_ouvertes import Controles, attendre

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
def base(monkeypatch, tmp_path):
    # Un fichier : en mémoire, les fils se partageraient une seule connexion.
    engine = create_engine("sqlite:///%s" % (tmp_path / "omen.db"),
                           connect_args={"check_same_thread": False})
    database.configure_sqlite(engine)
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
    yield Session
    engine.dispose()


@pytest.fixture
def controles(base, monkeypatch):
    return Controles(monkeypatch, console)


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
    ouvertes = []

    def f():
        with base() as db:
            jeton = create_user_token(db.get(User, INVITE))
        ws = client.websocket_connect("/ws/servers/1/console")
        ouvertes.append(ws.__enter__())
        ws.send_json({"type": "auth", "token": jeton})
        return ws
    yield f
    for ws in ouvertes:
        ws.__exit__(None, None, None)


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
    assert conteneur.commandes == ["say bonjour"]


@pytest.mark.parametrize("changement", [_retire, _supprime_le_compte, _change_le_mot_de_passe])
def test_la_lecture_s_arrete_aussi(base, conteneur, controles, ouvrir, changement):
    ws = ouvrir()
    connexion = controles.connexion()
    _applique(base, changement)
    assert controles.code_de_fermeture(connexion, ws) == 4003


def test_une_console_en_regle_reste_ouverte(base, conteneur, controles, ouvrir):
    ws = ouvrir()
    _applique(base, _baisse)                    # la lecture reste permise
    assert controles.reste_ouverte(controles.connexion())
    assert "lecture seule" in _commande(ws, "op invite")["message"]


def test_une_base_occupee_un_instant_ne_coupe_pas_la_console(base, conteneur, controles, ouvrir):
    ws = ouvrir()
    connexion = controles.connexion()
    controles.pannes[connexion] = 2
    assert attendre(lambda: controles.pannes[connexion] == 0)
    assert controles.reste_ouverte(connexion)
    assert _commande(ws, "say bonjour")["type"] == "info"


def test_trois_lectures_ratees_de_suite_ferment_la_console(base, conteneur, controles, ouvrir):
    ws = ouvrir()
    connexion = controles.connexion()
    controles.pannes[connexion] = 100
    assert controles.code_de_fermeture(connexion, ws) == 4003
    assert controles.pannes[connexion] == 97


def test_dans_le_doute_aucune_commande(base, conteneur, ouvrir, monkeypatch):
    ws = ouvrir()
    assert _commande(ws, "say bonjour")["type"] == "info"

    def en_panne():
        raise RuntimeError("disk I/O error")
    monkeypatch.setattr(console, "SessionLocal", en_panne)
    assert _commande(ws, "op invite")["type"] == "error"
    assert conteneur.commandes == ["say bonjour"]


@pytest.mark.parametrize("texte", ["say c'est parti", 'tellraw @a {"text":"bonjour"}', 'say "a  b"'])
def test_une_commande_arrive_telle_quelle(base, conteneur, ouvrir, texte):
    ws = ouvrir()
    assert _commande(ws, texte) == {"type": "info", "data": "[RCON] fait"}
    assert conteneur.commandes == [texte]
