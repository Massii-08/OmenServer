"""Invitations : une place par usage, même quand deux inscriptions se croisent."""
import time
from datetime import datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.auth import invite_router, rate_limiter
from backend.auth.models import Invitation, User
from backend.auth.utils import get_current_user
from backend.database import Base, get_db


@pytest.fixture
def base(tmp_path):
    """Base dans un fichier : comme en production, une connexion par requête."""
    engine = create_engine("sqlite:///%s" % (tmp_path / "base.db"),
                           connect_args={"check_same_thread": False, "timeout": 2})
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as db:
        db.add(User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"))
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
    app.include_router(invite_router.router)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: base().get(User, 1)
    yield TestClient(app, raise_server_exceptions=False)
    rate_limiter._attempts.clear()


@pytest.fixture
def croiser(client, monkeypatch):
    """``croiser(premier, second)`` : le second s'inscrit pendant que le serveur calcule
    le mot de passe du premier (~0,2 s en vrai). Rend les deux statuts."""
    def inscrire(nom):
        return client.post("/api/auth/join/code", json={"username": nom, "password": "motdepasse"})

    def f(premier, second):
        statuts = {}

        def calcul(_mdp):
            monkeypatch.setattr(invite_router, "hash_password", lambda _mdp: "x")
            statuts["second"] = inscrire(second).status_code
            return "x"

        monkeypatch.setattr(invite_router, "hash_password", calcul)
        statuts["premier"] = inscrire(premier).status_code
        return statuts["premier"], statuts["second"]
    return f


def _inviter(base, places):
    with base() as db:
        db.add(Invitation(id=1, code="code", role="player", created_by=1, max_uses=places))
        db.commit()


def _etat(base):
    with base() as db:
        return [u.username for u in db.query(User).order_by(User.id)], db.get(Invitation, 1).uses


def test_une_seule_place_deux_inscriptions_en_meme_temps(base, client, croiser):
    _inviter(base, places=1)
    assert croiser("bob", "carol") == (400, 200)
    assert _etat(base) == (["admin", "carol"], 1)


def test_deux_places_deux_inscriptions_en_meme_temps(base, client, croiser):
    _inviter(base, places=2)
    assert croiser("bob", "carol") == (200, 200)
    assert _etat(base) == (["admin", "carol", "bob"], 2)


def test_le_meme_nom_deux_fois_en_meme_temps_ne_coute_pas_de_place(base, client, croiser):
    """Double clic sur « Créer mon compte »."""
    _inviter(base, places=2)
    assert croiser("bob", "bob") == (400, 200)
    assert _etat(base) == (["admin", "bob"], 1)


@pytest.mark.parametrize("champs, statuts", [
    ({"uses": None, "max_uses": 1}, [200, 400]),
    ({"uses": None, "max_uses": None}, [200, 200]),         # vide = illimité, comme 0
])
def test_une_vieille_invitation_aux_compteurs_vides_marche(base, client, champs, statuts):
    _inviter(base, places=1)
    with base() as db:
        db.query(Invitation).update(champs)
        db.commit()
    assert [client.post("/api/auth/join/code", json={"username": nom, "password": "motdepasse"}).status_code
            for nom in ("bob", "carol")] == statuts
    assert _etat(base)[1] == statuts.count(200)


def test_l_invitation_dit_qui_l_a_utilisee(base, client):
    _inviter(base, places=1)
    r = client.post("/api/auth/join/code", json={"username": "bob", "password": "motdepasse"})
    assert r.status_code == 200
    with base() as db:
        assert db.get(Invitation, 1).used_by == r.json()["user"]["id"]


@pytest.mark.parametrize("places, statut", [(1, 410), (3, 200), (0, 200), (None, 200)],
                         ids=["épuisée", "encore des places", "illimitée", "vieille invitation"])
def test_une_invitation_epuisee_se_dit_avant_de_remplir_le_formulaire(base, client, places, statut):
    _inviter(base, 1)
    with base() as db:
        # Par une mise à jour : à la création, None deviendrait la valeur par défaut
        db.query(Invitation).update({"uses": 1, "max_uses": places})
        db.commit()
    r = client.get("/api/auth/invite-info/code")
    assert r.status_code == statut
    assert statut == 200 or r.json()["detail"] == "Cette invitation est épuisée"


@pytest.fixture
def heure_de_rome(monkeypatch):
    monkeypatch.setenv("TZ", "Europe/Rome")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def test_l_echeance_affichee_est_a_l_heure_du_serveur(client, heure_de_rome):
    """Le site affiche ce texte tel quel : une invitation d'une heure ne doit pas
    paraître déjà finie."""
    prevue = datetime.now() + timedelta(hours=1)
    r = client.post("/api/auth/invitations", json={"role": "player", "expires_in_minutes": 60}).json()
    affichee = datetime.strptime(r["expires_at"], "%d/%m/%Y %H:%M")
    assert abs(affichee - prevue) < timedelta(minutes=2)
    creee = datetime.strptime(r["created_at"], "%d/%m/%Y %H:%M")
    assert abs(creee - datetime.now()) < timedelta(minutes=2)
