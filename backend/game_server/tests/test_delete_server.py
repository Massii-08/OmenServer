"""Supprimer un serveur : rien n'est perdu ni oublié en route."""

import pytest

from backend.auth.shared_access import SharedAccess
from backend.game_server import router as gs
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import INTRUDER_ID, OWNER_ID, build_client
from backend.game_server.tests.test_container_lifecycle import docker  # noqa: F401

CID = "deadbeefcafe"


class Panel:
    def __init__(self):
        self.http, self.base = build_client(gs.router, lambda: OWNER_ID)

    def serveurs(self):
        return [s.id for s in self.base().query(GameServer)]


@pytest.fixture
def panel(docker):  # noqa: F811
    docker.seed(CID, "omen-minecraft-ownerserver")
    return Panel()


def panne(docker):  # noqa: F811
    def muet(key):
        raise RuntimeError("daemon muet")
    docker.get = muet


@pytest.mark.parametrize("casser", [lambda d: setattr(d, "fail_remove", CID), panne])
def test_docker_refuse_rien_n_est_supprime(panel, docker, casser):  # noqa: F811
    db = panel.base()
    db.add(SharedAccess(resource_type="server", resource_id=1, user_id=INTRUDER_ID,
                        access_level="manage", granted_by=OWNER_ID))
    db.commit()
    casser(docker)
    r = panel.http.delete("/api/servers/1")
    assert panel.serveurs() == [1]
    assert r.status_code == 500 and "ien n'a été supprimé" in r.json()["detail"]
    assert db.query(SharedAccess).count() == 1
    assert CID in docker.items


def test_un_conteneur_deja_absent_n_empeche_pas_la_suppression(panel, docker):  # noqa: F811
    del docker.items[CID]
    r = panel.http.delete("/api/servers/1")
    assert r.status_code == 200, r.text
    assert panel.serveurs() == []
