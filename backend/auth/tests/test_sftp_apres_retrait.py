"""Le mot de passe SFTP d'un serveur change dès qu'un compte qui le voyait n'y a plus droit."""
import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.sysdoc.models  # noqa: F401 — tables à créer avec les autres
import backend.webserver.models  # noqa: F401
from backend.agentchat import store
from backend.auth import invite_router, router as auth_router, sharing_router
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import get_current_user
from backend.bots.models import Bot
from backend.database import Base, get_db
from backend.game_server import sftp_manager
from backend.game_server.models import GameServer

ADMIN, PROPRIO, INVITE, ADJOINT = 1, 2, 3, 4
ANCIENS = {1: "ancien-1", 2: "ancien-2", 3: None}     # 3 : personne n'a encore vu de mot de passe


@pytest.fixture
def base(monkeypatch, tmp_path):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as db:
        for uid, nom in ((ADMIN, "admin"), (PROPRIO, "proprio"), (INVITE, "invite"), (ADJOINT, "adjoint")):
            chef = uid in (ADMIN, ADJOINT)
            db.add(User(id=uid, username=nom, hashed_password="x", is_admin=chef,
                        role="admin" if chef else "developer"))
        for sid, mdp in ANCIENS.items():
            db.add(GameServer(id=sid, name=f"S{sid}", owner_id=PROPRIO if sid == 1 else ADMIN, sftp_password=mdp))
        db.add(Bot(id=1, name="Bot", script_path="bot.py", owner_id=PROPRIO))
        db.commit()
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "agentchat")
    return Session


@pytest.fixture
def sftp(monkeypatch):
    """Les mots de passe donnés à chaque resynchronisation ; ``.etat`` : sa réponse."""
    class Sftp(list):
        etat = {"status": "running", "users": 2}

    appels = Sftp()

    def rebuild(db):
        db.rollback()                 # seul ce qui est enregistré compte
        appels.append(_mdp(db))
        if isinstance(appels.etat, Exception):
            raise appels.etat
        return appels.etat
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", rebuild)
    return appels


def _mdp(db):
    return {s.id: s.sftp_password for s in db.query(GameServer)}


@pytest.fixture
def change(base, sftp):
    """``change(méthode, chemin, corps)`` → (réponse, serveurs au mot de passe changé)."""
    def _db():
        with base() as db:
            yield db

    app = FastAPI()
    for module in (sharing_router, auth_router, invite_router):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: base().get(User, ADMIN)
    client = TestClient(app)

    def f(methode, chemin, corps=None):
        r = client.request(methode, chemin, json=corps)
        assert r.status_code == 200, r.text
        with base() as db:
            apres = _mdp(db)
        assert len(sftp) <= 1 and all(a == apres for a in sftp)
        assert not any(m and m in r.text for m in [*apres.values(), *ANCIENS.values()])
        return r.json(), {s for s in ANCIENS if apres[s] != ANCIENS[s]}
    return f


def _partager(base, compte=INVITE, serveur=1, niveau="manage", type_="server"):
    with base() as db:
        partage = SharedAccess(resource_type=type_, resource_id=serveur, user_id=compte,
                               access_level=niveau, granted_by=PROPRIO)
        db.add(partage)
        db.commit()
        return partage.id


def _donner(niveau):
    return "POST", "/api/sharing/grant", {"resource_type": "server", "resource_id": 1,
                                         "username": "invite", "access_level": niveau}


RETRAITS = [("DELETE", "/api/sharing/{}", None),
            ("PUT", "/api/sharing/{}", {"access_level": "start"}),
            ("PUT", "/api/sharing/{}", {"access_level": "view_only"})]


@pytest.mark.parametrize("methode,chemin,corps", RETRAITS + [_donner("start")])
def test_retirer_ou_baisser_un_partage_change_le_mot_de_passe(base, sftp, change, caplog, methode, chemin, corps):
    caplog.set_level(logging.DEBUG)
    reponse, changes = change(methode, chemin.format(_partager(base)), corps)
    assert changes == {1} and len(sftp) == 1
    assert reponse["sftp_warning"] is None
    assert sftp[0][1] not in caplog.text and "ancien-1" not in caplog.text


@pytest.mark.parametrize("partage,methode,chemin,corps", [
    ({"niveau": "start"}, *RETRAITS[0]),                 # ne voyait pas le mot de passe
    ({"niveau": "start"}, *RETRAITS[2]),
    ({"niveau": "start"}, "PUT", "/api/sharing/{}", {"access_level": "manage"}),
    ({}, "PUT", "/api/sharing/{}", {"access_level": "manage"}),
    ({"type_": "bot"}, *RETRAITS[0]),                    # le bot 1 n'est pas le serveur 1
    ({"compte": PROPRIO}, *RETRAITS[0]),                 # le voit toujours, sans ce partage
    ({"compte": ADJOINT}, *RETRAITS[0]),
    ({"serveur": 3}, *RETRAITS[0]),
])
def test_rien_ne_change_quand_personne_ne_perd_le_mot_de_passe(base, sftp, change, partage, methode, chemin, corps):
    _, changes = change(methode, chemin.format(_partager(base, **partage)), corps)
    assert changes == set() and sftp == []


@pytest.mark.parametrize("etat", [{"status": "docker_unavailable", "users": 0},
                                  {"status": "error", "error": "ancien-1", "users": 0}, RuntimeError("ancien-1")])
def test_docker_en_panne_le_mot_de_passe_est_garde_et_la_reponse_le_dit(base, sftp, change, caplog, etat):
    sftp.etat = etat
    reponse, changes = change("DELETE", f"/api/sharing/{_partager(base)}")
    assert changes == {1}
    assert "ancien mot de passe" in reponse["sftp_warning"]
    assert "ancien-1" not in caplog.text


@pytest.mark.parametrize("route", ["/api/auth/admin/users/{}", "/api/auth/users/{}"])
@pytest.mark.parametrize("compte,attendus", [
    (PROPRIO, {1}), (INVITE, {2}), (ADJOINT, {1, 2})])
def test_supprimer_un_compte_change_ce_qu_il_voyait(base, sftp, change, route, compte, attendus):
    _partager(base, serveur=2)
    _partager(base, serveur=1, niveau="start")
    reponse, changes = change("DELETE", route.format(compte))
    assert changes == attendus and len(sftp) == 1 and reponse["sftp_warning"] is None


@pytest.mark.parametrize("route", ["/api/auth/admin/users/{}/role", "/api/auth/users/{}/role"])
def test_un_administrateur_retrograde_garde_seulement_ses_serveurs(base, sftp, change, route):
    _partager(base, compte=ADJOINT, serveur=2)
    _, changes = change("PUT", route.format(ADJOINT), {"role": "player"})
    assert changes == {1} and len(sftp) == 1


@pytest.mark.parametrize("role", ["player", "admin"])
def test_un_autre_changement_de_role_ne_touche_a_rien(base, sftp, change, role):
    _, changes = change("PUT", f"/api/auth/users/{PROPRIO}/role", {"role": role})
    assert changes == set() and sftp == []
