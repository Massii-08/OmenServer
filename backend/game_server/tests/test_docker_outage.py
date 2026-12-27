"""Docker ne répond pas ≠ le conteneur n'existe plus.

L'état en base dit si le serveur doit être rallumé au démarrage du panel : une panne
passagère de Docker ne doit pas l'effacer.
"""

from types import SimpleNamespace

import docker
import pytest
import requests

import backend.database as database
from backend.game_server import container_files, docker_manager, router as gs
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import ErreurDocker
from backend.scheduler.tests.test_migration import demarrer, remplir  # noqa: F401

PANNES = [ErreurDocker(500, "context deadline exceeded"), requests.exceptions.ReadTimeout("Read timed out")]
DISPARU = ErreurDocker(404, "No such container: deadbeefcafe")


@pytest.fixture
def conteneur(monkeypatch):
    """Le conteneur du serveur 1 ; `panne` : ce que Docker répond à sa place."""
    c = SimpleNamespace(status="exited", panne=None, refus=None, demarrages=0, stats=lambda **k: {},
                        short_id="deadbeefcafe", attrs={"Config": {"Env": ["MEMORY=2G"]}})

    def start():
        if c.refus:
            raise c.refus
        c.demarrages += 1

    def get(docker_id):
        if c.panne:
            raise c.panne
        return c

    c.start = start
    client = SimpleNamespace(ping=lambda: True, containers=SimpleNamespace(get=get))
    monkeypatch.setattr(docker, "from_env", lambda *a, **k: client)
    monkeypatch.setattr(docker_manager, "_docker_client", client)
    monkeypatch.setattr(docker_manager, "mc_server_ping", lambda port: None)
    return c


@pytest.fixture
def site():
    client, base = build_client(gs.router, lambda: OWNER_ID)
    db = base()
    db.query(GameServer).update({"status": "running"})
    db.commit()

    def en_base():
        db.expire_all()
        return db.get(GameServer, 1).status
    client.en_base = en_base
    return client


@pytest.mark.parametrize("url", ["/api/servers/", "/api/servers/1"])
@pytest.mark.parametrize("panne", PANNES)
def test_regarder_le_site_pendant_une_panne_ne_change_pas_l_etat(conteneur, site, url, panne):
    conteneur.panne = panne
    vu = site.get(url).json()
    assert (vu[0] if isinstance(vu, list) else vu)["status"] == "running"
    assert site.en_base() == "running"


@pytest.mark.parametrize("url", ["/api/servers/", "/api/servers/1"])
def test_un_conteneur_disparu_est_toujours_signale(conteneur, site, url):
    conteneur.panne = DISPARU
    site.get(url)
    assert site.en_base() == "error"


def test_un_monde_n_est_pas_efface_sans_savoir_si_le_serveur_est_eteint(conteneur, site, monkeypatch):
    effaces = []
    monkeypatch.setattr(container_files, "remove", lambda docker_id, chemin: effaces.append(chemin))
    conteneur.panne = PANNES[0]
    r = site.delete("/api/servers/1/worlds/world")
    assert r.status_code == 503 and "Docker" in r.json()["detail"]
    assert effaces == []


@pytest.fixture
def panel(conteneur, demarrer):  # noqa: F811
    """Le vrai démarrage du panel, avec un serveur qui doit être allumé."""
    remplir(demarrer.moteur)
    with database.SessionLocal() as db:
        db.query(GameServer).update({"docker_id": "deadbeefcafe", "status": "running", "desired_status": "running"})
        db.commit()

    def _panel():
        demarrer()
        with database.SessionLocal() as db:
            return db.get(GameServer, 1).status
    return _panel


@pytest.mark.parametrize("souci", [{"panne": PANNES[0]}, {"panne": PANNES[1]}, {"status": "restarting"},
                                   {"refus": ErreurDocker(500, "port is already allocated")}])
def test_un_serveur_allume_est_rallume_au_demarrage_suivant(conteneur, panel, souci):
    vars(conteneur).update(souci)
    panel()
    vars(conteneur).update(panne=None, refus=None, status="exited")
    assert panel() == "running"
    assert conteneur.demarrages == 1


def test_un_conteneur_disparu_est_signale_au_demarrage(conteneur, panel):
    conteneur.panne = DISPARU
    assert panel() == "error"
