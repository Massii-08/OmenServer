"""/api/health teste la base ; cycle de vie par lifespan ; réglages SQLite."""
import os
import subprocess

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

import backend.database as database
import backend.main as main


@pytest.fixture
def session_local(monkeypatch):
    def _set(url):
        monkeypatch.setattr(database, "SessionLocal", sessionmaker(bind=create_engine(url)))
    return _set


def test_health_ok(tmp_path, session_local):
    session_local("sqlite:///%s" % (tmp_path / "x.db"))
    r = TestClient(main.app).get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "healthy" and body["version"] == "1.0.0" and "server_name" in body
    sha = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"],
                                  cwd=os.path.dirname(main.__file__)).decode().strip()
    assert body["commit"] == sha
    assert "ok" in r.text       # tools/setup_omen.sh cherche « ok »


@pytest.mark.parametrize("content", [None, b"ceci n'est pas une base sqlite" * 200])
def test_health_503(tmp_path, session_local, content):
    path = tmp_path / "absent" / "x.db"
    if content:
        path = tmp_path / "x.db"
        path.write_bytes(content)
    session_local("sqlite:///%s" % path)
    r = TestClient(main.app).get("/api/health")
    assert r.status_code == 503 and r.json()["status"] == "unhealthy"
    assert "ok" not in r.text


def test_sha_hors_git_ne_plante_pas(monkeypatch):
    def boom(*a, **k):
        raise FileNotFoundError("git")
    monkeypatch.setattr(main.subprocess, "run", boom)
    assert main._read_git_sha() == "unknown"


def test_lifespan_appelle_demarrage_puis_arret(monkeypatch, tmp_path, session_local):
    session_local("sqlite:///%s" % (tmp_path / "x.db"))  # jamais la base de la machine
    calls = []

    async def up():
        calls.append("startup")

    async def down():
        calls.append("shutdown")
    monkeypatch.setattr(main, "startup_event", up)
    monkeypatch.setattr(main, "shutdown_event", down)
    with TestClient(main.app) as client:
        assert calls == ["startup"]
        assert client.get("/api/health").status_code in (200, 503)
    assert calls == ["startup", "shutdown"]
    # Sous un lifespan, un gestionnaire on_event serait ignoré en silence.
    assert main.app.router.on_startup == [] and main.app.router.on_shutdown == []


def test_reglages_sqlite(tmp_path):
    engine = create_engine("sqlite:///%s" % (tmp_path / "x.db"))
    database.configure_sqlite(engine)
    with engine.connect() as c:
        assert c.execute(text("PRAGMA journal_mode")).scalar() == "wal"
        assert c.execute(text("PRAGMA busy_timeout")).scalar() == 5000
        assert c.execute(text("PRAGMA synchronous")).scalar() == 1
