"""Diagnostic de l'accueil : chacun n'y voit que les serveurs auxquels il a accès."""
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import backend.bots.models  # noqa: F401
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.auth.utils import get_current_user
from backend.database import Base, get_db
from backend.game_server.models import GameServer
from backend.monitoring import diagnostic_router as dr

ADMIN, ADA, BOB, EVE, ZOE = 1, 2, 3, 4, 5


def _conteneur(numero, status, code=0):
    return types.SimpleNamespace(id=numero * 64, status=status, attrs={"State": {"ExitCode": code}})


@pytest.fixture
def diagnostic(tmp_path, monkeypatch):
    """``diagnostic(compte)`` : la réponse reçue. Survie est à ada et partagé à eve, le reste à bob."""
    engine = create_engine("sqlite:///%s" % (tmp_path / "base.db"), connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    with Session() as db:
        for numero, nom in enumerate(("chef", "ada", "bob", "eve", "zoe"), 1):
            db.add(User(id=numero, username=nom, hashed_password="x", is_admin=numero == ADMIN,
                        role="admin" if numero == ADMIN else "player"))
        for numero, nom, proprio, conteneur in ((1, "Survie", ADA, "a"), (2, "Créatif", BOB, "b"), (3, "Libre", BOB, "c")):
            db.add(GameServer(id=numero, name=nom, game_type="minecraft", port=25564 + numero,
                              owner_id=proprio, docker_id=conteneur * 64))
        db.add(SharedAccess(resource_type="server", resource_id=1, user_id=EVE, access_level="view_only", granted_by=ADA))
        db.commit()

    # Deux serveurs plantés, un en ligne, et le conteneur d'un site web
    parc = {c.id: c for c in (_conteneur("a", "exited", 1), _conteneur("b", "exited", 137),
                              _conteneur("c", "running"), _conteneur("d", "running"))}
    docker = types.SimpleNamespace(containers=types.SimpleNamespace(
        list=lambda all: list(parc.values()), get=parc.__getitem__))
    monkeypatch.setattr(dr.docker_manager, "_get_docker_client", lambda: docker)
    monkeypatch.setattr(dr.psutil, "cpu_percent", lambda interval: 5.0)

    def session():
        with Session() as db:
            yield db

    def demander(compte):
        app = FastAPI()
        app.include_router(dr.router)
        app.dependency_overrides[get_db] = session
        app.dependency_overrides[get_current_user] = lambda: Session().get(User, compte)
        return TestClient(app).get("/api/diagnostic")
    yield demander
    engine.dispose()


@pytest.mark.parametrize("compte, conteneurs, serveurs, visibles", [
    (ADMIN, "2 actif(s), 2 arrêté(s)", "2 crash(es)", {"Survie", "Créatif"}),
    (ADA, "0 actif(s), 1 arrêté(s)", "1 crash(es)", {"Survie"}),
    (BOB, "1 actif(s), 1 arrêté(s)", "1 crash(es)", {"Créatif"}),
    (EVE, "0 actif(s), 1 arrêté(s)", "1 crash(es)", {"Survie"}),
    (ZOE, "0 actif(s), 0 arrêté(s)", "0 serveur(s)", set()),
], ids=["admin", "propriétaire", "autre propriétaire", "invité", "sans serveur"])
def test_chacun_ne_voit_que_ses_serveurs(diagnostic, compte, conteneurs, serveurs, visibles):
    r = diagnostic(compte)
    lignes = {c["id"]: c for c in r.json()["checks"]}
    assert (lignes["docker"]["value"], lignes["servers"]["value"]) == (conteneurs, serveurs)
    assert {nom for nom in ("Survie", "Créatif", "Libre") if nom in r.text} == visibles


def test_la_reponse_reduite_garde_la_forme_que_lit_l_accueil(diagnostic):
    """App._loadDiagnostic et App.runDiagnostic lisent ces champs, sans vérifier qu'ils existent."""
    complete, reduite = diagnostic(ADMIN).json(), diagnostic(ZOE).json()
    assert [c["id"] for c in reduite["checks"]] == [c["id"] for c in complete["checks"]]
    for champ in ("overall", "ok", "warnings", "criticals"):
        assert type(reduite[champ]) is type(complete[champ])
    for ligne in reduite["checks"]:
        assert ligne["level"] in ("ok", "warning", "critical")
        assert all(isinstance(ligne[champ], str) for champ in ("name", "icon", "value", "message"))
