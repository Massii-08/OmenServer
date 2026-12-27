"""Réglages de notification : l'adresse du webhook suffit pour écrire dans le salon
Discord, elle ne sort donc que pour un administrateur."""
import json
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth.utils import get_current_user
from backend.notifications import router as notifications

WEBHOOK = "https://discord.com/api/webhooks/123/jeton-factice"


@pytest.fixture
def client(monkeypatch, tmp_path):
    fichier = tmp_path / "notifications.json"
    fichier.write_text(json.dumps({"discord_webhook_url": WEBHOOK, "notify_server_stop": False}))
    monkeypatch.setattr(notifications, "SETTINGS_FILE", fichier)
    app = FastAPI()
    app.include_router(notifications.router)
    compte = types.SimpleNamespace(is_admin=False, role="player", username="bob")
    app.dependency_overrides[get_current_user] = lambda: compte
    c = TestClient(app)
    c.compte = compte
    return c


@pytest.mark.parametrize("role", ["spectator", "player", "moderator", "developer"])
def test_l_adresse_du_webhook_ne_sort_que_pour_l_admin(client, role):
    client.compte.role = role
    r = client.get("/api/notifications/settings")
    assert r.status_code == 200
    assert "jeton-factice" not in r.text
    assert r.json()["notify_server_stop"] is False      # le reste s'affiche toujours


def test_l_admin_la_voit_et_un_enregistrement_la_garde(client):
    client.compte.is_admin = True
    reglages = client.get("/api/notifications/settings").json()
    assert reglages["discord_webhook_url"] == WEBHOOK
    assert client.put("/api/notifications/settings", json=reglages).status_code == 200
    assert json.loads(notifications.SETTINGS_FILE.read_text())["discord_webhook_url"] == WEBHOOK


@pytest.mark.parametrize("statut, attendu", [(204, 200), (200, 200), (404, 400), (401, 400), (None, 400)])
def test_le_bouton_tester_dit_si_discord_a_refuse(client, monkeypatch, statut, attendu):
    """``None`` : Discord injoignable. Un essai raté ne s'annonce jamais « envoyé »."""
    class Discord:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def post(self, url, json):
            assert url == WEBHOOK
            if statut is None:
                raise notifications.httpx.ConnectError("injoignable")
            return types.SimpleNamespace(status_code=statut)

    monkeypatch.setattr(notifications.httpx, "AsyncClient", Discord)
    client.compte.is_admin = True
    r = client.post("/api/notifications/test")
    assert r.status_code == attendu, r.text
    assert "jeton-factice" not in r.text
