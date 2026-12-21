"""Sites web : logs et actions réservés au propriétaire et aux admins ; aucun
handler ne tourne sur la boucle asyncio (git clone / docker pull bloquants)."""

import inspect

import pytest

import backend.webserver.models  # noqa: F401
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client
from backend.webserver import router as web
from backend.webserver.models import Website


class _Container:
    status = "running"

    def logs(self, **kw):
        return b"GET /secret 200"

    def stop(self, **kw):
        pass

    def remove(self, **kw):
        pass


def make(user_id, monkeypatch):
    client, factory = build_client(web.router, lambda: user_id)
    db = factory()
    db.add(Website(id=1, name="W", port=3000, owner_id=OWNER_ID))
    db.commit()
    db.close()
    monkeypatch.setattr(web, "_get_docker_client", lambda: object())
    monkeypatch.setattr(web, "_get_container", lambda c, i: _Container())
    return client


@pytest.mark.parametrize("method,url", [
    ("GET", "/api/websites/1/logs"),
    ("POST", "/api/websites/1/start"),
    ("POST", "/api/websites/1/stop"),
    ("DELETE", "/api/websites/1"),
])
def test_reserve_au_proprietaire_et_aux_admins(method, url, monkeypatch):
    refused = make(INTRUDER_ID, monkeypatch).request(method, url)
    assert refused.status_code == 403
    assert "secret" not in refused.text
    assert make(OWNER_ID, monkeypatch).request(method, url).status_code == 200
    assert make(ADMIN_ID, monkeypatch).request(method, url).status_code == 200


def test_aucun_handler_sur_la_boucle_asyncio():
    assert [r.path for r in web.router.routes if inspect.iscoroutinefunction(r.endpoint)] == []
