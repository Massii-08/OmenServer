"""Moteur des tâches planifiées, sur une base SQLite en mémoire.

Le planificateur est un double qui note les jobs posés : aucun fil, aucune
attente, et les échéances se lisent directement sur les déclencheurs.
"""

from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

import backend.bots.router as bots
from backend.activity.models import ServerActivity
from backend.bots.models import Bot
from backend.game_server.tests.conftest import make_engine, seed_db
from backend.scheduler import db_backup, engine, power_manager
from backend.scheduler.models import ScheduledTask


class FauxPlanificateur:
    def __init__(self, *a, **k):
        self.running, self.jobs = False, {}

    def start(self):
        self.running = True

    def add_job(self, func, trigger=None, id=None, **kw):
        self.jobs[id] = dict(kw, func=func, trigger=trigger)

    def remove_job(self, id):
        del self.jobs[id]

    def get_job(self, id):
        return SimpleNamespace(**self.jobs[id]) if id in self.jobs else None


@pytest.fixture
def base(monkeypatch):
    """Base avec le serveur 1 (« OwnerServer », conteneur deadbeefcafe)."""
    factory = sessionmaker(autocommit=False, autoflush=False, bind=make_engine())
    seed_db(factory)
    monkeypatch.setattr(engine, "SessionLocal", factory)
    return factory


@pytest.fixture
def demarrer(base, monkeypatch):
    """demarrer(tâche…) → le planificateur, comme au démarrage du panel."""
    monkeypatch.setattr(engine, "BackgroundScheduler", FauxPlanificateur)
    monkeypatch.setattr(engine, "_scheduler", None)
    monkeypatch.setattr(engine, "_arm_paper_jobs", lambda s: None)
    monkeypatch.setattr(db_backup, "arm_jobs", lambda s: None)
    monkeypatch.setattr(power_manager, "get_power_schedule", lambda: {"enabled": False})
    monkeypatch.setattr(engine.backup_manager, "resume_autosaves", lambda ids: None)

    def _demarrer(*taches):
        db = base()
        db.add_all(ScheduledTask(**t) for t in taches)
        db.commit()
        db.close()
        engine.start_scheduler()
        return engine._scheduler
    return _demarrer


def test_au_demarrage_les_serveurs_retrouvent_leur_enregistrement_automatique(demarrer, monkeypatch):
    vus = []
    monkeypatch.setattr(engine.backup_manager, "resume_autosaves", vus.append)
    demarrer()
    assert vus == [{1: "deadbeefcafe"}]


def test_un_docker_absent_n_empeche_pas_le_planificateur_de_demarrer(demarrer, monkeypatch):
    def boum(ids):
        raise RuntimeError("Docker en panne")
    monkeypatch.setattr(engine.backup_manager, "resume_autosaves", boum)
    assert "task_7" in demarrer(dict(id=7, server_id=1, task_type="backup", interval_hours=6)).jobs


def test_redemarrage_planifie_reporte_pendant_une_restauration(base, monkeypatch):
    actions = []
    monkeypatch.setattr(engine.docker_manager, "stop_container", actions.append)
    monkeypatch.setattr(engine.docker_manager, "start_container", actions.append)
    monkeypatch.setattr(engine.backup_manager, "restore_refusal",
                        lambda sid: "Restauration en cours" if sid == 1 else None)
    db = base()
    db.query(engine.GameServer).update({"status": "running", "desired_status": "running"})
    db.add(ScheduledTask(id=7, server_id=1, task_type="restart", interval_hours=6))
    db.commit()
    engine._execute_task(7)
    assert actions == []


# --- Une tâche ratée se voit -------------------------------------------------

def executer(base, **tache):
    """Lance la tâche et la rend telle que le site la lira."""
    db = base()
    db.query(engine.GameServer).update({"status": "running", "desired_status": "running"})
    db.add(Bot(id=1, name="B", script_path="b.py"))
    db.add(ScheduledTask(id=7, interval_hours=6, **tache))
    db.commit()
    engine._execute_task(7)
    db.expire_all()
    return db.get(ScheduledTask, 7)


def historique(base):
    return base().query(ServerActivity).all()


@pytest.fixture
def actions(monkeypatch):
    """Toutes les actions réussissent, sauf celles que le test fait échouer."""
    monkeypatch.setattr(engine.backup_manager, "create_backup", lambda **kw: {"filename": "auto.tar.gz"})
    monkeypatch.setattr(engine.backup_manager, "cleanup_old_backups", lambda *a, **kw: None)
    monkeypatch.setattr(engine.docker_manager, "pending_settings", lambda *a: {})
    monkeypatch.setattr(engine.docker_manager, "stop_container", lambda docker_id: True)
    monkeypatch.setattr(engine.docker_manager, "start_container", lambda docker_id: True)
    monkeypatch.setattr(bots, "_stop_bot_process", lambda bot, db: None)
    monkeypatch.setattr(bots, "_start_bot_process", lambda bot, db: True)


def en_panne(*a, **kw):
    raise RuntimeError("Docker en panne")


@pytest.mark.parametrize("tache,module,action", [
    (dict(server_id=1, task_type="backup"), engine.backup_manager, "create_backup"),
    (dict(server_id=1, task_type="restart"), engine.docker_manager, "stop_container"),
    (dict(bot_id=1, task_type="bot_restart"), bots, "_stop_bot_process"),
])
def test_la_derniere_execution_affichee_est_une_execution_reussie(base, actions, monkeypatch, tache, module, action):
    monkeypatch.setattr(module, action, en_panne)
    ratee = executer(base, **tache)
    assert ratee.last_run is None and ratee.next_run is not None


@pytest.mark.parametrize("tache", [
    dict(server_id=1, task_type="backup"), dict(server_id=1, task_type="restart"),
    dict(bot_id=1, task_type="bot_restart"),
])
def test_une_execution_reussie_est_datee(base, actions, tache):
    assert executer(base, **tache).last_run is not None
    assert historique(base) == []


def test_une_sauvegarde_planifiee_ratee_est_dans_l_historique_du_serveur(base, actions, monkeypatch):
    monkeypatch.setattr(engine.backup_manager, "create_backup", en_panne)
    executer(base, server_id=1, task_type="backup")
    entree, = historique(base)
    assert entree.server_id == 1
    assert "Erreur" in entree.action and "Docker en panne" in entree.details


def test_une_sauvegarde_sans_conteneur_n_est_pas_une_sauvegarde(base, actions):
    db = base()
    db.query(engine.GameServer).update({"docker_id": None})
    db.commit()
    assert executer(base, server_id=1, task_type="backup").last_run is None
    assert len(historique(base)) == 1
