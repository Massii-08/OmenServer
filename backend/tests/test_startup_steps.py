"""Démarrage réel de backend/main.py, étape par étape.

``startup_event`` tourne pour de vrai sur une base temporaire ; seuls les modules
qu'il lance (Docker, planificateur, bots, moissons, Market Pulse) sont factices.
"""
import asyncio
import sqlite3
import types

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

import backend.auth.accounts as comptes
import backend.database as database
import backend.main as main
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.bots.models import Bot
from backend.game_server import docker_manager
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
                           # attente courte d'une base tenue : le test reste rapide
                           connect_args={"check_same_thread": False, "timeout": 0.2})
    fabrique = sessionmaker(autocommit=False, autoflush=False, bind=moteur)
    monkeypatch.setattr(database, "engine", moteur)
    monkeypatch.setattr(database, "SessionLocal", fabrique)
    monkeypatch.setattr(main.settings, "SERVERS_DATA_DIR", str(tmp_path / "servers"))
    monkeypatch.setattr(main.app.state, "scheduler_ok", True, raising=False)
    database.create_tables()

    appels, pannes = [], set()

    def note(nom, resultat=None):
        def faux(*args, **kwargs):
            appels.append(nom)
            if nom in pannes:
                raise RuntimeError("%s en panne" % nom)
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
    vrai_sftp = sftp_manager.rebuild_sftp_container
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", note("sftp", {}))
    conteneurs = {}
    client = types.SimpleNamespace(
        ping=note("docker"), containers=types.SimpleNamespace(get=lambda i: conteneurs[i]))
    monkeypatch.setattr(docker, "from_env", lambda *a, **k: client)
    # Un client gardé par un test précédent passerait devant celui-ci
    monkeypatch.setattr(docker_manager, "_docker_client", None)

    db = fabrique()
    db.add(User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"))
    db.commit()
    db.close()
    return types.SimpleNamespace(
        base=tmp_path / "omen.db", appels=appels, pannes=pannes, session=fabrique, conteneurs=conteneurs, vrai_sftp=vrai_sftp,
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


ETAPES = ["bots", "planificateur", "mc_agent", "docker", "sftp", "moissons", "market"]


def _un_serveur(demarrage, status="running"):
    db = demarrage.session()
    db.add(GameServer(id=1, name="monde", owner_id=1, docker_id="abc", status=status))
    db.commit()
    db.close()


@pytest.mark.parametrize("etape", ETAPES)
def test_une_etape_en_panne_n_empeche_pas_le_site_de_demarrer(demarrage, etape):
    _un_serveur(demarrage)
    demarrage.conteneurs["abc"] = types.SimpleNamespace(status="running")
    demarrage.pannes.add(etape)

    demarrage.lancer()                                  # ne lève pas

    attendues = set(ETAPES) - ({"sftp"} if etape == "docker" else set())
    assert attendues <= set(demarrage.appels)


def _tenir_la_base(demarrage):
    """Un autre programme en train d'écrire : lecture possible, écriture non."""
    autre = sqlite3.connect(demarrage.base)
    autre.execute("BEGIN IMMEDIATE")
    return autre


def test_base_tenue_le_rattachement_est_remis_au_demarrage_suivant(demarrage):
    db = demarrage.session()
    db.add(GameServer(id=1, name="monde", owner_id=7, docker_id="abc", status="running"))
    db.commit()
    db.close()
    demarrage.conteneurs["abc"] = types.SimpleNamespace(status="running")
    autre = _tenir_la_base(demarrage)

    demarrage.lancer()                                  # ne lève pas

    autre.close()
    assert set(ETAPES) <= set(demarrage.appels)
    demarrage.lancer()
    db = demarrage.session()
    assert db.get(GameServer, 1).owner_id == 1
    db.close()


def test_base_tenue_le_role_admin_est_remis_au_demarrage_suivant(demarrage, monkeypatch):
    # Le bloc d'avant écarté : il écrit aussi, et masquerait celui-ci
    monkeypatch.setattr(comptes, "adopt_orphans", lambda db: None)
    db = demarrage.session()
    db.get(User, 1).role = "player"
    db.commit()
    db.close()
    _un_serveur(demarrage)
    demarrage.conteneurs["abc"] = types.SimpleNamespace(status="running")
    autre = _tenir_la_base(demarrage)

    demarrage.lancer()                                  # ne lève pas

    autre.close()
    assert set(ETAPES) <= set(demarrage.appels)
    demarrage.lancer()
    db = demarrage.session()
    assert db.get(User, 1).role == "admin"
    db.close()


@pytest.mark.parametrize("en_panne, etat", [([], "healthy"), (["planificateur"], "degraded")])
def test_la_sante_dit_si_le_planificateur_tourne(demarrage, en_panne, etat):
    """L'auto-deploy exige « healthy » : une version qui casse le planificateur
    (sauvegardes, extinction de 1 h) est encore retirée toute seule."""
    demarrage.pannes.update(en_panne)
    demarrage.lancer()
    r = TestClient(main.app).get("/api/health")
    assert (r.status_code, r.json()["status"]) == (200, etat)


def test_un_docker_bloque_ne_retarde_pas_le_site(demarrage, monkeypatch):
    """Un démon Docker figé ne répond qu'à l'échéance du client (60 s par défaut) ;
    l'auto-deploy n'accorde que 60 s au site avant de revenir en arrière."""
    import docker

    from backend.game_server import sftp_manager

    attente = []

    def client(timeout=60, **_):
        def ping():
            attente.append(timeout)
            raise TimeoutError("read timed out")
        return types.SimpleNamespace(ping=ping)
    monkeypatch.setattr(docker, "from_env", client)
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", demarrage.vrai_sftp)
    _un_serveur(demarrage)

    demarrage.lancer()

    assert sum(attente) <= 20
    assert "market" in demarrage.appels
    db = demarrage.session()
    assert db.get(GameServer, 1).status == "running"    # état voulu gardé pour la prochaine fois
    db.close()


def test_base_d_avant_l_etat_voulu_part_de_l_etat_connu(demarrage):
    """Première mise à jour : ce qui tournait doit revenir, ce qui était éteint non."""
    _un_serveur(demarrage)
    db = demarrage.session()
    db.add(GameServer(id=2, name="éteint", owner_id=1, docker_id="def", status="stopped"))
    db.commit()
    db.execute(text("ALTER TABLE game_servers DROP COLUMN desired_status"))
    db.commit()
    db.close()
    for i in ("abc", "def"):
        c = demarrage.conteneurs[i] = types.SimpleNamespace(
            status="exited", short_id=i, attrs={"Config": {"Env": ["MEMORY=2G"]}})
        c.start = lambda c=c: setattr(c, "status", "running")

    demarrage.lancer()

    assert [demarrage.conteneurs[i].status for i in ("abc", "def")] == ["running", "exited"]
    db = demarrage.session()
    assert [s.desired_status for s in db.query(GameServer).order_by(GameServer.id)] == ["running", "stopped"]
    db.close()
