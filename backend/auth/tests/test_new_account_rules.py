"""Nom et mot de passe d'un nouveau compte : les mêmes règles, qu'il s'inscrive ou qu'un admin le crée."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.auth import invite_router, rate_limiter, router
from backend.auth.models import Invitation, User
from backend.auth.utils import get_current_user
from backend.database import Base, get_db

ROUTES = {"inscription": "/api/auth/join/code", "création par l'admin": "/api/auth/admin/create-user"}
NOM = "Le nom d'utilisateur doit faire au moins 2 caractères"
MOT_DE_PASSE = "Le mot de passe doit contenir au moins 8 caractères."


@pytest.fixture
def base(tmp_path):
    engine = create_engine("sqlite:///%s" % (tmp_path / "base.db"), connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    with Session() as db:
        db.add(User(id=1, username="chef", hashed_password="x", is_admin=True, role="admin"))
        db.add(Invitation(code="code", role="player", created_by=1, max_uses=0))
        db.commit()
    yield Session
    engine.dispose()


@pytest.fixture
def client(base):
    def _db():
        with base() as db:
            yield db

    rate_limiter._attempts.clear()
    app = FastAPI()
    app.include_router(router.router)
    app.include_router(invite_router.router)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: base().get(User, 1)
    yield TestClient(app)
    rate_limiter._attempts.clear()


@pytest.mark.parametrize("route", ROUTES.values(), ids=ROUTES)
@pytest.mark.parametrize("nom, mot_de_passe, refus", [
    ("", "motdepasse", NOM),
    ("a", "motdepasse", NOM),
    ("ada", "", MOT_DE_PASSE),
    ("ada", "7lettre", MOT_DE_PASSE),
    ("ad", "8lettres", None),
], ids=["nom vide", "une lettre", "mot de passe vide", "7 caractères", "juste assez"])
def test_les_memes_regles_partout(base, client, route, nom, mot_de_passe, refus):
    r = client.post(route, json={"username": nom, "password": mot_de_passe})
    # Un texte, pas une liste : la page Utilisateurs l'affiche tel quel
    assert (r.status_code, r.json().get("detail")) == ((400, refus) if refus else (200, None))
    with base() as db:
        assert db.query(User).count() == (1 if refus else 2)
