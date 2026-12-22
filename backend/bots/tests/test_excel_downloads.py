"""Téléchargements Excel Yield / Bond Scanner : jeton en en-tête, rôle contrôlé."""
import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth.utils import get_current_user
from backend.bots import scanner_router, yield_router
from backend.tests.routes_reelles import routes_a_plat

ROOT = Path(__file__).resolve().parents[3]
JOB = "job-test"
URLS = ["/api/bots/yield/download/" + JOB, "/api/bots/scanner/download/" + JOB]


class FakeUser(object):
    def __init__(self, role):
        self.role = role
        self.is_admin = role == "admin"
        self.username = "tester"
        self.id = 7


@pytest.fixture
def app(tmp_path, monkeypatch):
    xlsx = tmp_path / "result_AGGIORNATO.xlsx"
    xlsx.write_bytes(b"PK-excel")
    job = {"status": "completed", "output_path": str(xlsx), "owner_id": 7}
    monkeypatch.setitem(yield_router._yield_jobs, JOB, dict(job))
    monkeypatch.setitem(scanner_router._scanner_jobs, JOB, dict(job))
    a = FastAPI()
    a.include_router(yield_router.router)
    a.include_router(scanner_router.router)
    return a


@pytest.mark.parametrize("url", URLS)
@pytest.mark.parametrize("role,code", [("admin", 200), ("money", 200), ("player", 403), ("developer", 403)])
def test_role_exige(app, url, role, code):
    app.dependency_overrides[get_current_user] = lambda: FakeUser(role)
    r = TestClient(app).get(url)
    assert r.status_code == code
    if code == 200:
        assert r.content == b"PK-excel"
        assert "result_AGGIORNATO.xlsx" in r.headers["content-disposition"]


@pytest.mark.parametrize("url", URLS)
def test_jeton_dans_l_url_refuse(app, url, monkeypatch):
    # Même si le jeton est valable, l'URL n'authentifie pas.
    from backend.auth import ws_auth
    monkeypatch.setattr(ws_auth, "user_from_token", lambda t: FakeUser("admin"))
    assert TestClient(app).get(url + "?token=good").status_code == 401


@pytest.mark.parametrize("url", ["/api/bots/yield/download-direct/" + JOB,
                                 "/api/bots/yield/download-file/" + JOB + "/x.xlsx",
                                 "/api/bots/scanner/download-file/" + JOB + "/x.xlsx"])
def test_anciennes_routes_supprimees(app, url, monkeypatch):
    from backend.auth import ws_auth
    monkeypatch.setattr(ws_auth, "user_from_token", lambda t: FakeUser("admin"))
    app.dependency_overrides[get_current_user] = lambda: FakeUser("admin")
    assert TestClient(app).get(url + "?token=good").status_code == 404


def _query_names(dependant):
    names = {p.alias for p in dependant.query_params}
    for sub in dependant.dependencies:
        names |= _query_names(sub)
    return names


def test_aucune_route_n_accepte_un_jeton_en_query():
    from backend.main import app as real
    routes = [r for r in routes_a_plat(real) if getattr(r, "dependant", None)]
    assert len(routes) > 100
    bad = [r.path for r in routes
           if _query_names(r.dependant) & {"token", "access_token", "jwt"}]
    assert bad == []


def test_le_frontend_ne_met_aucun_jeton_dans_une_url():
    files = [p for p in (ROOT / "frontend" / "js").rglob("*.js") if "vendor" not in p.parts]
    assert files
    bad = [p.name for p in files if re.search(r"[?&](access_)?token=", p.read_text(encoding="utf-8"))]
    assert bad == []
