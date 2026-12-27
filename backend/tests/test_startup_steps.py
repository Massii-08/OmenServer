"""Démarrage réel de backend/main.py, étape par étape.

``startup_event`` tourne pour de vrai sur une base temporaire ; seuls les modules
qu'il lance (Docker, planificateur, bots, moissons, Market Pulse) sont factices.
"""
import asyncio
import types

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import backend.database as database
import backend.main as main
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.bots.models import Bot
from backend.game_server.models import GameServer
from backend.webserver.models import Website


@pytest.fixture
def demarrage(monkeypatch, tmp_path):
    """``demarrage.lancer()`` démarre l'application ; ``demarrage.appels`` dit quoi."""
    import docker

    from backend.bots import bot_process, harvester_router, market_router, mc_agent_manager
    from backend.game_server import sftp_manager
    from backend.scheduler import engine as planificateur

    moteur = create_engine("sqlite:///%s" % (tmp_path / "omen.db"),
                           connect_args={"check_same_thread": False})
    fabrique = sessionmaker(autocommit=False, autoflush=False, bind=moteur)
    monkeypatch.setattr(database, "engine", moteur)
    monkeypatch.setattr(database, "SessionLocal", fabrique)
    monkeypatch.setattr(main.settings, "SERVERS_DATA_DIR", str(tmp_path / "servers"))
    database.create_tables()

    appels = []

    def note(nom, resultat=None):
        def faux(*args, **kwargs):
            appels.append(nom)
            return resultat
        return faux

    monkeypatch.setattr(bot_process, "adopt_all", note("bots"))
    monkeypatch.setattr(bot_process, "start_supervisor", note("surveillance"))
    monkeypatch.setattr(planificateur, "start_scheduler", note("planificateur"))
    monkeypatch.setattr(mc_agent_manager, "adopt_orphan_sessions", note("mc_agent", []))
    monkeypatch.setattr(harvester_router, "resume_interrupted_runs", note("moissons", []))
    monkeypatch.setattr(harvester_router, "purge_old_runs", note("purge", []))
    monkeypatch.setattr(market_router, "register_startup_job", note("market"))
    monkeypatch.setattr(market_router, "purge_old_runs", note("purge", []))
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", note("sftp", {}))
    conteneurs = {}
    client = types.SimpleNamespace(
        ping=note("docker"), containers=types.SimpleNamespace(get=lambda i: conteneurs[i]))
    monkeypatch.setattr(docker, "from_env", lambda *a, **k: client)

    db = fabrique()
    db.add(User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"))
    db.commit()
    db.close()
    return types.SimpleNamespace(
        appels=appels, session=fabrique, conteneurs=conteneurs,
        lancer=lambda: asyncio.run(main.startup_event()))


def test_ce_que_laisse_un_compte_disparu_passe_a_l_admin(demarrage):
    """Comptes supprimés avant que la suppression ne s'en charge : leur numéro sera
    redonné, le prochain compte ne doit rien trouver à son nom."""
    db = demarrage.session()
    db.add_all([
        GameServer(id=1, name="monde", owner_id=7), GameServer(id=2, name="sans", owner_id=None),
        Bot(id=1, name="bot", script_path="b.py", owner_id=7),
        Website(id=1, name="site", port=8081, owner_id=7),
        SharedAccess(resource_type="server", resource_id=2, user_id=7, granted_by=1),
        SharedAccess(resource_type="server", resource_id=2, user_id=1, granted_by=1),
    ])
    db.commit()
    db.close()

    demarrage.lancer()

    db = demarrage.session()
    assert [s.owner_id for s in db.query(GameServer).order_by(GameServer.id)] == [1, 1]
    assert db.get(Bot, 1).owner_id == 1
    assert db.get(Website, 1).owner_id == 1
    assert [a.user_id for a in db.query(SharedAccess)] == [1]
    db.close()
