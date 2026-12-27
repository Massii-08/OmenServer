"""Base d'avant les tâches de bots : `server_id` y est obligatoire.

Le vrai démarrage de `backend/main.py` tourne sur un fichier temporaire ; ce qu'il
lance après les migrations (bots, planificateur, moissons…) est factice.
"""

import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import sessionmaker

import backend.database as database
import backend.main as main
from backend.auth.models import User
from backend.auth.utils import get_current_user
from backend.bots.models import Bot
from backend.game_server.models import GameServer
from backend.scheduler import engine as planificateur
from backend.scheduler import router as sched

# La première version de la table (commit 99764493), telle que SQLite l'a gardée
ANCIENNE = """CREATE TABLE scheduled_tasks (
    id INTEGER NOT NULL,
    server_id INTEGER NOT NULL,
    task_type VARCHAR(30),
    interval_hours INTEGER,
    enabled BOOLEAN,
    last_run DATETIME,
    next_run DATETIME,
    created_at DATETIME,
    PRIMARY KEY (id),
    FOREIGN KEY(server_id) REFERENCES game_servers (id) ON DELETE CASCADE
)"""
DEUX_TACHES = """INSERT INTO scheduled_tasks VALUES
    (3, 1, 'backup', 6, 1, '2026-12-26 20:00:00.000000', '2026-12-27 02:00:00.000000', '2026-05-02 10:00:00.000000'),
    (7, 1, 'restart', 24, 0, NULL, NULL, NULL)"""


@pytest.fixture
def demarrer(monkeypatch, tmp_path):
    """demarrer() lance `startup_event` ; demarrer.moteur est la base temporaire."""
    from backend.bots import bot_process, harvester_router, market_router, mc_agent_manager
    from backend.game_server import sftp_manager

    moteur = create_engine("sqlite:///%s" % (tmp_path / "omen.db"), connect_args={"check_same_thread": False})
    database.configure_sqlite(moteur)
    monkeypatch.setattr(database, "engine", moteur)
    monkeypatch.setattr(database, "SessionLocal", sessionmaker(autoflush=False, bind=moteur))
    monkeypatch.setattr(main.settings, "SERVERS_DATA_DIR", str(tmp_path / "servers"))
    for module, nom in (
        (bot_process, "adopt_all"), (bot_process, "start_supervisor"), (planificateur, "start_scheduler"),
        (planificateur, "add_task"), (mc_agent_manager, "adopt_orphan_sessions"),
        (sftp_manager, "rebuild_sftp_container"), (harvester_router, "resume_interrupted_runs"),
        (harvester_router, "purge_old_runs"), (market_router, "register_startup_job"),
        (market_router, "purge_old_runs"),
    ):
        monkeypatch.setattr(module, nom, lambda *a, **k: {})

    def _demarrer():
        asyncio.run(main.startup_event())
    _demarrer.moteur = moteur
    return _demarrer


def remplir(moteur):
    database.create_tables()
    with database.SessionLocal() as db:
        db.add_all([User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"),
                    GameServer(id=1, name="monde", owner_id=1), Bot(id=1, name="b", script_path="b.py", owner_id=1)])
        db.commit()


@pytest.fixture
def ancienne(demarrer):
    with demarrer.moteur.begin() as c:
        c.execute(text(ANCIENNE))
        c.execute(text("CREATE INDEX ix_scheduled_tasks_id ON scheduled_tasks (id)"))
        c.execute(text(DEUX_TACHES))
    remplir(demarrer.moteur)
    return demarrer.moteur


def lignes(moteur):
    with moteur.connect() as c:
        return c.execute(text("SELECT id, server_id, task_type, interval_hours, enabled, last_run, next_run, "
                              "created_at FROM scheduled_tasks ORDER BY id")).all()


def forme(moteur):
    """Colonnes, clés et index, tels que SQLite les applique."""
    vue = inspect(moteur)
    return [str(sorted(map(str, lu("scheduled_tasks")))) for lu in
            (vue.get_columns, vue.get_foreign_keys, vue.get_indexes, vue.get_pk_constraint)]


def version(moteur):
    """Compteur que SQLite avance à chaque changement de table ou d'index."""
    with moteur.connect() as c:
        return c.execute(text("PRAGMA schema_version")).scalar()


def creer_tache_de_bot():
    app = FastAPI()
    app.include_router(sched.router)
    app.dependency_overrides[get_current_user] = lambda: User(id=1, username="admin", is_admin=True)
    return TestClient(app).post("/api/scheduler/", json={"bot_id": 1, "task_type": "bot_start"})


def test_une_tache_de_bot_se_cree_sur_une_base_ancienne(demarrer, ancienne):
    avant = lignes(ancienne)
    assert [ligne[0] for ligne in avant] == [3, 7]

    demarrer()

    assert lignes(ancienne) == avant
    r = creer_tache_de_bot()
    assert (r.status_code, r.json()["task"]["bot_id"]) == (201, 1)


def test_la_table_refaite_est_celle_d_une_base_neuve(demarrer, ancienne, tmp_path):
    demarrer()
    neuve = create_engine("sqlite:///%s" % (tmp_path / "neuve.db"))
    database.Base.metadata.create_all(neuve)
    assert forme(ancienne) == forme(neuve)


@pytest.mark.parametrize("base", ["migrée", "neuve"])
def test_rien_ne_change_quand_la_table_est_deja_bonne(demarrer, request, base):
    if base == "neuve":
        remplir(demarrer.moteur)
    else:
        request.getfixturevalue("ancienne")
        demarrer()
    assert creer_tache_de_bot().status_code == 201
    avant = lignes(demarrer.moteur), version(demarrer.moteur)

    demarrer()

    assert (lignes(demarrer.moteur), version(demarrer.moteur)) == avant


@pytest.mark.parametrize("etape", ["CREATE TABLE", "INSERT", "DROP", "RENAME", "CREATE INDEX"])
def test_une_panne_au_milieu_laisse_l_ancienne_table_et_le_site_demarre(demarrer, ancienne, etape, caplog):
    demarrer.panne = True

    @event.listens_for(ancienne, "before_cursor_execute")
    def couper(_conn, _cursor, ordre, *_):
        if demarrer.panne and etape in ordre:
            raise OSError("disque plein")

    avant = lignes(ancienne)
    demarrer()                                              # ne lève pas

    assert "disque plein" in caplog.text
    assert lignes(ancienne) == avant
    assert inspect(ancienne).get_indexes("scheduled_tasks")[0]["name"] == "ix_scheduled_tasks_id"
    assert [t for t in inspect(ancienne).get_table_names() if t.startswith("scheduled")] == ["scheduled_tasks"]

    demarrer.panne = False
    demarrer()                                              # le démarrage suivant recommence
    assert lignes(ancienne) == avant
    assert creer_tache_de_bot().status_code == 201
