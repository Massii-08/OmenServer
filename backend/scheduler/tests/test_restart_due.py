"""Au démarrage du panel, l'échéance gardée en base fait foi.

L'Omen dort de 01:00 à 06:00 et le service repart à chaque déploiement : une tâche
« toutes les 24 h » ne doit ni repartir de zéro, ni être oubliée.

Le planificateur est le vrai, en pause : les échéances sont posées, rien ne part.
"""

import threading
from datetime import datetime, timedelta, timezone

import pytest
from apscheduler.schedulers.background import BackgroundScheduler

from backend.bots.models import Bot
from backend.scheduler import db_backup, engine, power_manager
from backend.scheduler.models import ScheduledTask
from backend.scheduler.tests.test_engine import base  # noqa: F401
from backend.scheduler.tests.test_fixed_time import prochain

HEURE, MINUTE = timedelta(hours=1), timedelta(minutes=1)
RATTRAPAGE = 10 * MINUTE


@pytest.fixture
def panel(base, monkeypatch):  # noqa: F811
    """Le panel, qu'on peut redémarrer autant de fois qu'on veut."""
    class EnPause(BackgroundScheduler):
        def start(self):
            super().start(paused=True)

    monkeypatch.setattr(engine, "BackgroundScheduler", EnPause)
    monkeypatch.setattr(engine, "_scheduler", None)
    monkeypatch.setattr(engine, "_arm_paper_jobs", lambda s: None)
    monkeypatch.setattr(db_backup, "arm_jobs", lambda s: None)
    monkeypatch.setattr(power_manager, "get_power_schedule", lambda: {"enabled": False})
    monkeypatch.setattr(engine.backup_manager, "resume_autosaves", lambda ids: None)
    monkeypatch.setattr(engine.backup_manager, "create_backup", lambda **kw: {"filename": "auto.tar.gz"})
    monkeypatch.setattr(engine.backup_manager, "cleanup_old_backups", lambda *a, **kw: None)
    db = base()
    db.add(Bot(id=1, name="B", script_path="b.py"))
    db.commit()

    class Panel:
        def taches(self, *taches):
            db.add_all(ScheduledTask(**t) for t in taches)
            db.commit()

        def demarrer(self):
            engine.stop_scheduler()
            engine.start_scheduler()

        def job(self, task_id):
            return engine._scheduler.get_job(f"task_{task_id}")

        def armee(self, task_id):
            """L'échéance réellement armée, qui doit être celle que lit le site."""
            armee = self.job(task_id).next_run_time.astimezone(timezone.utc).replace(tzinfo=None)
            db.expire_all()
            assert abs(db.get(ScheduledTask, task_id).next_run - armee) < timedelta(seconds=5)
            return armee

    yield Panel()
    engine.stop_scheduler()


def dans(armee, delai):
    """« dans `delai` », à la durée du test près."""
    return abs(armee - datetime.utcnow() - delai) < timedelta(seconds=30)


SAUVEGARDE = dict(server_id=1, task_type="backup")
REDEMARRAGE = dict(server_id=1, task_type="restart")


@pytest.mark.parametrize("tache", [SAUVEGARDE, REDEMARRAGE, dict(bot_id=1, task_type="bot_restart")])
def test_trois_redemarrages_ne_repoussent_pas_une_tache_de_24_h(panel, tache):
    echeance = datetime.utcnow() + 5 * HEURE
    panel.taches(dict(tache, id=7, interval_hours=24, next_run=echeance))
    for _ in range(3):
        panel.demarrer()
        assert panel.armee(7) == echeance


@pytest.mark.parametrize("tache", [SAUVEGARDE, REDEMARRAGE, dict(bot_id=1, task_type="bot_start")])
def test_une_tache_de_24_h_en_retard_part_dix_minutes_apres_le_demarrage(panel, tache):
    panel.taches(dict(tache, id=7, interval_hours=24, next_run=datetime.utcnow() - 3 * HEURE))
    panel.demarrer()
    rattrapage = panel.armee(7)
    assert dans(rattrapage, RATTRAPAGE)
    # Un déploiement pendant ces dix minutes ne l'annule ni ne la repousse
    panel.demarrer()
    assert panel.armee(7) == rattrapage
    # Puis le rythme normal
    job = panel.job(7)
    assert job.trigger.get_next_fire_time(job.next_run_time, job.next_run_time) - job.next_run_time == 24 * HEURE


def heure_fixe(tache, retard):
    """Tâche quotidienne dont l'heure est tombée il y a `retard`, panel arrêté."""
    tombee = (datetime.now().astimezone() - retard).replace(second=0, microsecond=0)
    return tombee, dict(tache, id=7, schedule_time=f"{tombee:%H:%M}", schedule_days="daily",
                        next_run=tombee.astimezone(timezone.utc).replace(tzinfo=None))


def test_une_sauvegarde_a_heure_fixe_tombee_pendant_l_arret_est_rattrapee_une_fois(panel):
    tombee, tache = heure_fixe(SAUVEGARDE, 2 * HEURE)
    panel.taches(tache)
    panel.demarrer()
    rattrapage = panel.armee(7)
    assert dans(rattrapage, RATTRAPAGE)
    panel.demarrer()
    assert panel.armee(7) == rattrapage
    # Ensuite, son heure habituelle
    job = panel.job(7)
    suivante = job.trigger.get_next_fire_time(job.next_run_time, job.next_run_time)
    assert suivante == prochain(tombee.hour, tombee.minute)


@pytest.mark.parametrize("tache", [REDEMARRAGE, dict(bot_id=1, task_type="bot_start"),
                                   dict(bot_id=1, task_type="bot_stop")])
def test_les_autres_taches_a_heure_fixe_attendent_leur_heure(panel, tache):
    tombee, tache = heure_fixe(tache, 2 * HEURE)
    panel.taches(tache)
    panel.demarrer()
    assert panel.armee(7).replace(tzinfo=timezone.utc) == prochain(tombee.hour, tombee.minute)


def test_un_rattrapage_ne_retarde_pas_une_heure_fixe_toute_proche(panel):
    """Panel éteint toute la journée d'hier, rallumé juste avant l'heure."""
    bientot = (datetime.now().astimezone() + 5 * MINUTE).replace(second=0, microsecond=0)
    panel.taches(dict(SAUVEGARDE, id=7, schedule_time=f"{bientot:%H:%M}", schedule_days="daily",
                      next_run=bientot.astimezone(timezone.utc).replace(tzinfo=None) - 24 * HEURE))
    panel.demarrer()
    assert panel.armee(7).replace(tzinfo=timezone.utc) == bientot


def test_les_rattrapages_sont_espaces_dans_l_ordre_de_leur_echeance(panel):
    maintenant = datetime.utcnow()
    panel.taches(
        dict(REDEMARRAGE, id=1, interval_hours=6, next_run=maintenant - 1 * HEURE),
        dict(SAUVEGARDE, id=2, interval_hours=24, next_run=maintenant - 4 * HEURE),
        dict(SAUVEGARDE, id=3, interval_hours=24, next_run=maintenant + 3 * HEURE),
        dict(heure_fixe(SAUVEGARDE, 2 * HEURE)[1], id=4),
        dict(heure_fixe(REDEMARRAGE, 3 * HEURE)[1], id=5),
    )
    panel.demarrer()
    assert [dans(panel.armee(i), RATTRAPAGE + n * 2 * MINUTE) for n, i in enumerate((2, 4, 1))] == [True] * 3


def test_une_tache_sans_echeance_connue_part_a_son_rythme(panel):
    panel.taches(dict(SAUVEGARDE, id=7, interval_hours=24))
    panel.demarrer()
    assert dans(panel.armee(7), 24 * HEURE)


def test_le_prochain_affiche_apres_une_execution_est_l_echeance_armee(panel):
    """Pas « fin de l'exécution + 24 h » : une sauvegarde peut durer longtemps."""
    panel.taches(dict(SAUVEGARDE, id=7, interval_hours=24, next_run=datetime.utcnow() + 20 * HEURE))
    panel.demarrer()
    engine._execute_task(7)
    assert dans(panel.armee(7), 20 * HEURE)


def test_une_echeance_ratee_de_moins_d_une_heure_part_quand_meme(panel, monkeypatch):
    """Machine figée ou en veille à l'heure dite : APScheduler l'aurait sautée."""
    parties = threading.Event()
    monkeypatch.setattr(engine, "_execute_task", lambda task_id: parties.set())
    panel.taches(dict(SAUVEGARDE, id=7, interval_hours=24, next_run=datetime.utcnow() + 5 * HEURE))
    panel.demarrer()
    panel.job(7).modify(next_run_time=datetime.now(timezone.utc) - 50 * MINUTE)
    engine._scheduler.resume()
    assert parties.wait(5)
    assert panel.job(7).coalesce is True
