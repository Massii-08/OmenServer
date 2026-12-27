"""Partage d'un serveur ou d'un bot : seuls le propriétaire et l'admin décident."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.auth import sharing_router
from backend.auth.access_control import can_access_resource, get_accessible_resource_ids
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import get_current_user
from backend.bots.models import Bot
from backend.database import Base, get_db
from backend.game_server.models import GameServer

COMPTES = {"admin": 1, "proprietaire": 2, "gestion": 3, "demarrage": 4, "lecture": 5, "etranger": 6}
NIVEAUX = {"gestion": "manage", "demarrage": "start", "lecture": "view_only"}
RESSOURCE = 7                       # numéro du serveur ET du bot


@pytest.fixture
def base():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as db:
        for nom, uid in COMPTES.items():
            db.add(User(id=uid, username=nom, hashed_password="x", is_admin=nom == "admin",
                        role="admin" if nom == "admin" else "developer"))
        db.add(GameServer(id=RESSOURCE, name="Survie", owner_id=COMPTES["proprietaire"]))
        db.add(Bot(id=RESSOURCE, name="Bot", script_path="bot.py", owner_id=COMPTES["proprietaire"]))
        for type_ in ("server", "bot"):
            for nom, niveau in NIVEAUX.items():
                db.add(SharedAccess(resource_type=type_, resource_id=RESSOURCE, user_id=COMPTES[nom],
                                    access_level=niveau, granted_by=COMPTES["proprietaire"]))
        db.commit()
    return Session


@pytest.fixture
def appel(base):
    """``appel(compte, méthode, chemin, corps)`` → réponse."""
    qui = {}

    def _db():
        with base() as db:
            yield db

    app = FastAPI()
    app.include_router(sharing_router.router)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: base().get(User, COMPTES[qui["nom"]])
    client = TestClient(app)

    def f(compte, methode, chemin, corps=None):
        qui["nom"] = compte
        return client.request(methode, "/api/sharing" + chemin, json=corps)
    return f


def _partages(base):
    with base() as db:
        return sorted((a.id, a.resource_type, a.resource_id, a.user_id, a.access_level)
                      for a in db.query(SharedAccess))


def _numero(base, compte, type_):
    with base() as db:
        return db.query(SharedAccess).filter_by(resource_type=type_, user_id=COMPTES[compte]).one().id


def _donner(type_, a, niveau="manage", ressource=RESSOURCE):
    return {"resource_type": type_, "resource_id": ressource, "username": a, "access_level": niveau}


@pytest.mark.parametrize("type_", ["server", "bot"])
@pytest.mark.parametrize("compte", ["gestion", "demarrage", "lecture", "etranger"])
def test_un_invite_ne_change_aucun_acces(base, appel, compte, type_):
    """Même au niveau « gestion » : ni repartager, ni s'élever, ni retirer quelqu'un."""
    avant = _partages(base)
    essais = [
        ("POST", "/grant", _donner(type_, "etranger")),
        ("POST", "/grant", _donner(type_, compte)),
        ("GET", "/resource/%s/%d" % (type_, RESSOURCE), None),
        ("PUT", "/%d" % _numero(base, "lecture", type_), {"access_level": "manage"}),
        ("DELETE", "/%d" % _numero(base, "gestion", type_), None),
    ]
    assert [appel(compte, *e).status_code for e in essais] == [403] * len(essais)
    assert _partages(base) == avant


@pytest.mark.parametrize("type_", ["server", "bot"])
@pytest.mark.parametrize("compte", ["proprietaire", "admin"])
def test_le_proprietaire_et_l_admin_donnent_changent_et_retirent(base, appel, compte, type_):
    def peut(niveau):
        with base() as db:
            return can_access_resource(db.get(User, COMPTES["etranger"]), type_, RESSOURCE, db, niveau)

    assert not peut("view_only")
    numero = appel(compte, "POST", "/grant", _donner(type_, "etranger", "start")).json()["access_id"]
    assert peut("start") and not peut("manage")
    assert appel(compte, "PUT", "/%d" % numero, {"access_level": "view_only"}).status_code == 200
    assert peut("view_only") and not peut("start")
    liste = appel(compte, "GET", "/resource/%s/%d" % (type_, RESSOURCE)).json()
    assert {a["username"]: a["access_level"] for a in liste}["etranger"] == "view_only"
    assert appel(compte, "DELETE", "/%d" % numero).status_code == 200
    assert not peut("view_only")


def test_partager_deux_fois_change_le_niveau_sans_doublon(base, appel):
    for niveau in ("start", "manage"):
        assert appel("proprietaire", "POST", "/grant", _donner("server", "etranger", niveau)).status_code == 200
    miens = [p for p in _partages(base) if p[3] == COMPTES["etranger"]]
    assert [p[4] for p in miens] == ["manage"]


@pytest.mark.parametrize("corps, statut", [
    (_donner("server", "proprietaire"), 400),           # à soi-même
    (_donner("server", "inconnu"), 404),
    (_donner("site", "etranger"), 400),
    (_donner("server", "etranger", "owner"), 400),
    (_donner("server", "etranger", ressource=99), 403),  # ne dit pas si elle existe
])
def test_demandes_refusees(base, appel, corps, statut):
    avant = _partages(base)
    assert appel("proprietaire", "POST", "/grant", corps).status_code == statut
    assert _partages(base) == avant


@pytest.mark.parametrize("type_", ["server", "bot"])
def test_pas_de_partage_d_une_ressource_disparue(base, appel, type_):
    """Sinon l'invité entrerait dans le PROCHAIN serveur créé avec ce numéro."""
    assert appel("admin", "POST", "/grant", _donner(type_, "etranger", ressource=99)).status_code == 404
    with base() as db:
        assert get_accessible_resource_ids(db.get(User, COMPTES["etranger"]), type_, db) == []


@pytest.mark.parametrize("cherche, attendus", [
    ("massii_08", ["Massii_08"]),
    ("_", ["Massii_08"]),
    ("%", ["100%bob"]),
    ("a\\b", ["a\\b"]),
    ("MASSII", ["Massii_08", "massiix08"]),
])
def test_la_recherche_prend_chaque_caractere_au_pied_de_la_lettre(base, appel, cherche, attendus):
    with base() as db:
        for nom in ("Massii_08", "massiix08", "100%bob", "a\\b"):
            db.add(User(username=nom, hashed_password="x", role="player"))
        db.commit()
    from urllib.parse import quote
    r = appel("proprietaire", "GET", "/users/search?q=" + quote(cherche))
    assert sorted(u["username"] for u in r.json()) == attendus
