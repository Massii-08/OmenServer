"""Chaque route de backend/bots/router.py prenant un bot_id est gardée."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.game_server.models  # noqa: F401
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import get_current_user
from backend.bots import bot_process as bp
from backend.bots.models import Bot
from backend.bots.router import router
from backend.database import Base, get_db
from backend.tests.test_route_guards import _is_guarded, _resource_ids

# Niveau de partage minimal ; "owner" = propriétaire ou admin seulement.
LEVELS = {
    ("GET", "/api/bots/{bot_id}"): "view_only",
    ("GET", "/api/bots/{bot_id}/logs"): "view_only",
    ("GET", "/api/bots/{bot_id}/code"): "view_only",
    ("POST", "/api/bots/{bot_id}/start"): "start",
    ("POST", "/api/bots/{bot_id}/stop"): "manage",
    ("PUT", "/api/bots/{bot_id}"): "manage",
    ("PUT", "/api/bots/{bot_id}/code"): "manage",
    ("DELETE", "/api/bots/{bot_id}"): "owner",
}
ORDER = ["aucun", "view_only", "start", "manage", "owner"]
ROUTES = {(m, r.path): r.endpoint for r in router.routes if _resource_ids(r)
          for m in r.methods}


def test_toute_route_a_un_garde_et_un_niveau_declare():
    assert set(ROUTES) == set(LEVELS)
    assert [k for k, f in ROUTES.items() if not _is_guarded(f)] == []


@pytest.mark.parametrize("access", ORDER)
@pytest.mark.parametrize("method,path", sorted(LEVELS))
def test_niveau_exige(tmp_path, monkeypatch, method, path, access):
    monkeypatch.setattr(bp, "BOTS_DIR", tmp_path)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    db.add_all([User(id=i, username="u%d" % i, hashed_password="x", is_admin=False,
                     role="developer") for i in (1, 2)])
    # Script absent : /start autorisé répond 404 sans rien lancer.
    db.add(Bot(id=1, name="b", script_path="absent.py", owner_id=1))
    if access in ("view_only", "start", "manage"):
        db.add(SharedAccess(user_id=2, resource_type="bot", resource_id=1,
                            access_level=access, granted_by=1))
    db.commit()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = \
        lambda: db.get(User, 1 if access == "owner" else 2)
    r = TestClient(app).request(method, path.format(bot_id=1),
                                json={"code": "x"} if method == "PUT" else None)
    allowed = ORDER.index(access) >= ORDER.index(LEVELS[(method, path)])
    assert (r.status_code != 403) is allowed, r.text
    assert r.status_code in (200, 403, 404)
