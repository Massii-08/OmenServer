"""Un jeu figé ne répond jamais à une commande : la personne reçoit une réponse claire,
et cent clics ne bloquent pas le site."""

import threading

import pytest
from docker.models.containers import ExecResult

from backend.game_server import backup_manager, players_router
from backend.game_server.tests import test_websocket_rcon
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import FauxConteneur, brancher


class Fige:
    """Un `exec_run` sans réponse. Il finit par rendre la main : sans délai côté site,
    le test échoue au lieu de pendre."""

    def __init__(self):
        self.reveil, self.appels, self.fils = threading.Event(), [], []

    def __call__(self, cmd, **_):
        self.appels.append(cmd)
        self.fils.append(threading.current_thread())
        self.reveil.wait(3)
        return ExecResult(0, b"trop tard")


@pytest.fixture
def fige(monkeypatch):
    monkeypatch.setattr(backup_manager, "CLICK_PATIENCE", 0.05, raising=False)
    jeu = Fige()
    yield jeu
    jeu.reveil.set()
    for fil in jeu.fils:
        if fil is not threading.current_thread():
            fil.join(5)


def test_la_console_dit_que_le_jeu_ne_repond_pas(monkeypatch, fige):
    monkeypatch.setattr(test_websocket_rcon._FakeContainer, "exec_run", lambda self, *a, **k: fige(*a, **k))
    client = test_websocket_rcon._build_ws_app(monkeypatch, "manage")
    with client.websocket_connect("/ws/servers/1/console") as ws:
        ws.send_json({"type": "auth", "token": "valid"})
        ws.send_json({"type": "command", "data": "say hi"})
        recu = ws.receive_json()
    assert recu["type"] == "error" and recu["message"].startswith("Le jeu ne répond pas")


@pytest.fixture
def joueurs(tmp_path, monkeypatch, fige):
    conteneur = brancher(monkeypatch, FauxConteneur(tmp_path / "c", status="running"))
    conteneur.ecrire("/data/ops.json", b"[]")
    monkeypatch.setattr(conteneur, "exec_run", fige, raising=False)
    client = build_client(players_router.router, lambda: OWNER_ID)[0]
    return lambda: client.post("/api/servers/1/players/ops", json={"name": "Steve"})


def test_un_clic_sur_les_joueurs_dit_que_le_jeu_ne_repond_pas(joueurs):
    r = joueurs()
    assert r.status_code == 409
    assert r.json()["detail"].startswith("Le jeu ne répond pas")


def test_cent_clics_ne_laissent_que_quelques_fils(joueurs, fige):
    for _ in range(100):
        assert joueurs().json()["detail"].startswith("Le jeu ne répond pas")
    assert len(fige.appels) == backup_manager.MAX_WAITING

    # Le jeu se réveille : les commandes repassent
    fige.reveil.set()
    for fil in fige.fils:
        fil.join(5)
    joueurs()
    assert len(fige.appels) == backup_manager.MAX_WAITING + 1
