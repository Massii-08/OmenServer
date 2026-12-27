"""Historique d'un serveur : lisible par qui voit le serveur, écrit par qui le gère."""
import pytest

from backend.activity import router as activity
from backend.auth.shared_access import SharedAccess
from backend.game_server.tests.conftest import (
    ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client)

URL = "/api/servers/1/activity"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(activity, "_activity_store", {})
    activity.log_activity(1, "owner", "start", "détail privé")
    qui = {"id": OWNER_ID}
    c, sessions = build_client(activity.router, lambda: qui["id"])
    c.qui, c.sessions = qui, sessions
    return c


def _partage(client, niveau):
    db = client.sessions()
    db.add(SharedAccess(resource_type="server", resource_id=1, user_id=INTRUDER_ID,
                        access_level=niveau, granted_by=OWNER_ID))
    db.commit()
    db.close()


@pytest.mark.parametrize("compte, niveau, lire, ecrire", [
    (OWNER_ID, None, 200, 200),
    (ADMIN_ID, None, 200, 200),
    (INTRUDER_ID, None, 403, 403),
    (INTRUDER_ID, "view_only", 200, 403),
    (INTRUDER_ID, "start", 200, 403),
    (INTRUDER_ID, "manage", 200, 200),
])
def test_l_historique_suit_l_acces_au_serveur(client, compte, niveau, lire, ecrire):
    if niveau:
        _partage(client, niveau)
    client.qui["id"] = compte
    assert client.get(URL).status_code == lire
    assert client.post(URL, json={"action": "stop"}).status_code == ecrire


def test_un_serveur_inconnu_reste_un_404_pour_l_admin(client):
    client.qui["id"] = ADMIN_ID
    assert client.get("/api/servers/99/activity").status_code == 404
