"""Moteur des tâches planifiées, sur une base SQLite en mémoire.

Le planificateur est un double qui note les jobs posés : aucun fil, aucune
attente, et les échéances se lisent directement sur les déclencheurs.
"""

import pytest
from sqlalchemy.orm import sessionmaker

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
    monkeypatch.setattr(engine.backup_manager, "is_restoring", lambda sid: sid == 1)
    db = base()
    db.query(engine.GameServer).update({"status": "running"})
    db.add(ScheduledTask(id=7, server_id=1, task_type="restart", interval_hours=6))
    db.commit()
    engine._execute_task(7)
    assert actions == []
