"""Changer un rôle, sur les deux routes (« /admin/users » est celle du site)."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.auth import invite_router, router as auth_router
from backend.auth.models import User
from backend.auth.permissions import VALID_ROLES
from backend.auth.utils import get_current_user
from backend.database import Base, get_db

ADMIN, AUTRE_ADMIN, BOB = 1, 2, 3
ROUTES = ["/api/auth/admin/users", "/api/auth/users"]


@pytest.fixture
def base():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as db:
        db.add_all([
            User(id=ADMIN, username="admin", hashed_password="x", is_admin=True, role="admin"),
            User(id=AUTRE_ADMIN, username="autre", hashed_password="x", is_admin=True, role="admin"),
            User(id=BOB, username="bob", hashed_password="x", role="player"),
        ])
        db.commit()
    return Session


@pytest.fixture
def client(base):
    def _db():
        with base() as db:
            yield db

    app = FastAPI()
    app.include_router(auth_router.router)
    app.include_router(invite_router.router)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: base().get(User, ADMIN)
    return TestClient(app)


def _compte(base, uid):
    with base() as db:
        u = db.get(User, uid)
        return u.role, u.is_admin


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize("role", VALID_ROLES)
def test_chaque_role_se_donne_depuis_la_page_utilisateurs(client, base, route, role):
    r = client.put("%s/%d/role" % (route, BOB), json={"role": role})
    assert r.status_code == 200, r.text
    assert _compte(base, BOB) == (role, role == "admin")


@pytest.mark.parametrize("route", ROUTES)
def test_un_admin_retrograde_perd_les_deux_marques(client, base, route):
    assert client.put("%s/%d/role" % (route, AUTRE_ADMIN), json={"role": "player"}).status_code == 200
    assert _compte(base, AUTRE_ADMIN) == ("player", False)


@pytest.mark.parametrize("route", ROUTES)
def test_il_reste_toujours_un_admin(client, base, route):
    """Celui qui agit est admin et ne peut ni se rétrograder ni se supprimer."""
    assert client.put("%s/%d/role" % (route, ADMIN), json={"role": "player"}).status_code == 400
    assert client.delete("%s/%d" % (route, ADMIN)).status_code == 400
    assert _compte(base, ADMIN) == ("admin", True)


@pytest.mark.parametrize("route", ROUTES)
def test_role_ou_compte_inconnu(client, base, route):
    assert client.put("%s/%d/role" % (route, BOB), json={"role": "roi"}).status_code == 400
    assert client.put("%s/99/role" % route, json={"role": "player"}).status_code == 404
    assert _compte(base, BOB) == ("player", False)
