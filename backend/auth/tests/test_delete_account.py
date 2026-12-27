"""Suppression d'un compte : le compte créé ensuite n'hérite de rien.

SQLite redonne le numéro du dernier compte supprimé, et un nom libéré peut être
repris : chaque test vérifie d'abord que le numéro (ou le nom) est bien réutilisé.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.database as database
import backend.sysdoc.models  # noqa: F401 — table à créer avec les autres
from backend.agentchat import store
from backend.auth.access_control import can_access_resource, get_accessible_resource_ids
from backend.auth.models import Invitation, User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import create_user_token
from backend.bots.models import Bot
from backend.game_server.models import GameServer
from backend.webserver.models import Website

MDP = "mot-de-passe-1"
ROUTES = ["/api/auth/admin/users/{}", "/api/auth/users/{}"]


@pytest.fixture
def sf(monkeypatch, tmp_path):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    database.Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    db = factory()
    db.add(User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"))
    db.add(User(id=2, username="bob", hashed_password="x", is_admin=False, role="developer"))
    db.commit()
    db.close()
    monkeypatch.setattr(database, "SessionLocal", factory)
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "agentchat")
    return factory


@pytest.fixture
def client(sf):
    from backend.auth.invite_router import router as invite_router
    from backend.auth.rate_limiter import _attempts
    from backend.auth.router import router as auth_router
    _attempts.clear()
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(invite_router)

    def _db():
        db = sf()
        try:
            yield db
        finally:
            db.close()
    app.dependency_overrides[database.get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def admin(sf):
    db = sf()
    try:
        return {"Authorization": "Bearer " + create_user_token(db.get(User, 1))}
    finally:
        db.close()


def _creer(client, admin, nom):
    r = client.post("/api/auth/admin/create-user", headers=admin,
                    json={"username": nom, "password": MDP})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _rejoindre(client, admin, nom):
    code = client.post("/api/auth/invitations", headers=admin, json={"role": "developer"}).json()["code"]
    r = client.post(f"/api/auth/join/{code}", json={"username": nom, "password": MDP})
    assert r.status_code == 200, r.text
    return r.json()["user"]["id"]


def _supprimer(client, admin, route, numero):
    r = client.delete(route.format(numero), headers=admin)
    assert r.status_code == 200, r.text


def _ressources(sf, proprietaire):
    """Un serveur, un bot et un site à lui, plus un serveur que l'admin lui partage."""
    db = sf()
    a_lui = GameServer(name="monde", game_type="minecraft", port=25565, owner_id=proprietaire)
    a_l_admin = GameServer(name="autre", game_type="minecraft", port=25566, owner_id=1)
    bot = Bot(name="bot", script_path="bot.py", owner_id=proprietaire)
    site = Website(name="site", port=8081, owner_id=proprietaire)
    db.add_all([a_lui, a_l_admin, bot, site])
    db.commit()
    db.add_all([
        SharedAccess(resource_type="server", resource_id=a_l_admin.id, user_id=proprietaire,
                     access_level="manage", granted_by=1),
        SharedAccess(resource_type="server", resource_id=a_lui.id, user_id=2,
                     access_level="start", granted_by=proprietaire),
    ])
    db.commit()
    ids = (a_lui.id, a_l_admin.id, bot.id, site.id)
    db.close()
    return ids


@pytest.mark.parametrize("route", ROUTES)
def test_le_compte_suivant_n_herite_de_rien(client, sf, admin, route):
    ancien = _creer(client, admin, "carol")
    a_lui, a_l_admin, bot, site = _ressources(sf, ancien)
    _supprimer(client, admin, route, ancien)
    assert _creer(client, admin, "dave") == ancien      # même numéro : c'est tout le problème

    db = sf()
    dave = db.query(User).filter(User.username == "dave").one()
    assert get_accessible_resource_ids(dave, "server", db) == []
    assert get_accessible_resource_ids(dave, "bot", db) == []
    for numero in (a_lui, a_l_admin):
        assert not can_access_resource(dave, "server", numero, db)
    assert db.get(Website, site).owner_id != dave.id
    db.close()


@pytest.mark.parametrize("route", ROUTES)
def test_les_ressources_passent_a_l_admin_et_les_partages_tiennent(client, sf, admin, route):
    ancien = _creer(client, admin, "carol")
    a_lui, _, bot, site = _ressources(sf, ancien)
    _supprimer(client, admin, route, ancien)

    db = sf()
    assert db.get(GameServer, a_lui).owner_id == 1
    assert db.get(Bot, bot).owner_id == 1
    assert db.get(Website, site).owner_id == 1
    # Bob garde l'accès que carol lui avait donné sur son serveur.
    assert can_access_resource(db.get(User, 2), "server", a_lui, db, "start")
    assert not db.query(SharedAccess).filter(SharedAccess.user_id == ancien).count()
    assert not db.query(SharedAccess).filter(SharedAccess.granted_by == ancien).count()
    db.close()


@pytest.mark.parametrize("recreer", [_creer, _rejoindre])
@pytest.mark.parametrize("route", ROUTES)
def test_reprendre_le_nom_ne_rend_pas_les_anciennes_sessions(client, sf, admin, route, recreer):
    ancien = _creer(client, admin, "carol")
    db = sf()
    session = {"Authorization": "Bearer " + create_user_token(db.get(User, ancien))}
    db.close()
    assert client.get("/api/auth/me", headers=session).status_code == 200
    _supprimer(client, admin, route, ancien)
    assert client.get("/api/auth/me", headers=session).status_code == 401

    recreer(client, admin, "carol")
    assert client.get("/api/auth/me", headers=session).status_code == 401
    r = client.post("/api/auth/login", data={"username": "carol", "password": MDP})
    neuve = {"Authorization": "Bearer " + r.json()["access_token"]}
    assert client.get("/api/auth/me", headers=neuve).status_code == 200


@pytest.mark.parametrize("route", ROUTES)
def test_les_invitations_du_compte_supprime_ne_marchent_plus(client, sf, admin, route):
    db = sf()
    db.add(Invitation(code="code-de-bob", role="player", created_by=2))
    db.commit()
    db.close()
    assert client.get("/api/auth/invite-info/code-de-bob").status_code == 200
    _supprimer(client, admin, route, 2)
    r = client.post("/api/auth/join/code-de-bob", json={"username": "bob2", "password": MDP})
    assert r.status_code == 404


@pytest.mark.parametrize("route", ROUTES)
def test_le_claude_personnel_s_en_va_avec_le_compte(client, sf, admin, route):
    store.create_room("salon", "Salon", ["bob"])
    _, cle = store.create_or_rotate_personal("bob", "Claude de Bob")
    assert store.find_identity(cle) is not None
    _supprimer(client, admin, route, 2)

    assert store.find_identity(cle) is None
    assert store.get_room("salon")["users"] == []       # un nouveau « bob » n'y entre pas
    assert store.list_personal() == []


def test_les_travaux_yield_et_scanner_ne_suivent_pas_le_numero():
    """Leur fiche est un fichier : personne ne la réécrit quand le compte disparaît."""
    from backend.bots.detached_run import can_access
    fiche = {"owner_id": 3, "user": "carol"}
    assert can_access(fiche, User(id=3, username="carol", is_admin=False))
    assert not can_access(fiche, User(id=3, username="dave", is_admin=False))
    assert not can_access(fiche, User(id=4, username="carol", is_admin=False))
    assert can_access(fiche, User(id=1, username="admin", is_admin=True))
    # Fiche sans nom exploitable : le numéro seul fait foi, comme avant.
    for nom in (None, "?"):
        assert can_access({"owner_id": 3, "user": nom}, User(id=3, username="carol", is_admin=False))


def test_un_salon_illisible_n_empeche_pas_de_supprimer(client, sf, admin):
    store.create_room("salon", "Salon", ["bob"])
    (store.AGENTCHAT_DIR / "rooms.json").write_text("{", encoding="utf-8")
    _supprimer(client, admin, ROUTES[0], 2)
    db = sf()
    assert db.get(User, 2) is None
    db.close()
    assert (store.AGENTCHAT_DIR / "rooms.json").read_text(encoding="utf-8") == "{"
