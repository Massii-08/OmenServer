"""Tâches « à heure fixe » : l'heure et les jours choisis sur le site sont
gardés, armés, relus et affichés tels quels.

Les heures sont locales (celles que l'utilisateur tape) ; la base garde de l'UTC.
Le planificateur est un double, mais les déclencheurs posés sont les vrais.
"""

from datetime import datetime, timedelta, timezone

import pytest

from backend.bots.models import Bot
from backend.game_server.tests.conftest import ADMIN_ID, OWNER_ID, build_client
from backend.scheduler import engine
from backend.scheduler import router as sched
from backend.scheduler.models import ScheduledTask
from backend.scheduler.tests.test_engine import FauxPlanificateur


@pytest.fixture
def client(monkeypatch):
    """Propriétaire du serveur 1 et du bot 1, planificateur déjà démarré."""
    client, factory = build_client(sched.router, lambda: OWNER_ID)
    db = factory()
    db.add(Bot(id=1, name="B", script_path="b.py", owner_id=OWNER_ID))
    db.commit()
    db.close()
    monkeypatch.setattr(engine, "_scheduler", FauxPlanificateur())
    monkeypatch.setattr(engine, "SessionLocal", factory)
    client.base = factory
    return client


def creer(client, **corps):
    r = client.post("/api/scheduler/", json=corps)
    assert r.status_code == 201, r.text
    return r.json()["task"]["id"]


def tache(client, task_id):
    return client.base().get(ScheduledTask, task_id)


def prochain(heure, minute=0, jours=range(7)):
    """La prochaine échéance locale attendue, calculée à la main."""
    maintenant = datetime.now().astimezone()
    for i in range(9):
        jour = (datetime.now() + timedelta(days=i)).replace(hour=heure, minute=minute, second=0, microsecond=0)
        if jour.weekday() in jours and jour.astimezone() > maintenant:
            return jour.astimezone()


def en_base(task):
    return task.next_run.replace(tzinfo=timezone.utc)


def armee(task_id):
    trigger = engine._scheduler.jobs[f"task_{task_id}"]["trigger"]
    return trigger.get_next_fire_time(None, datetime.now(trigger.timezone))


ECRANS = [
    ({"server_id": 1, "task_type": "restart", "schedule_time": "08:00", "schedule_days": "daily"},
     "/api/scheduler/server/1", (8, 0, range(7))),
    ({"bot_id": 1, "task_type": "bot_start", "schedule_time": "18:30", "schedule_days": "mon,wed,fri"},
     "/api/scheduler/bot/1", (18, 30, (0, 2, 4))),
    ({"server_id": 1, "task_type": "backup", "schedule_time": "23:59", "schedule_days": "sun"},
     "/api/scheduler/", (23, 59, (6,))),
]


@pytest.mark.parametrize("corps,liste,quand", ECRANS)
def test_l_heure_choisie_sur_le_site_est_celle_qui_est_armee(client, corps, liste, quand):
    task_id = creer(client, **corps)

    vue, = client.get(liste).json()
    assert (vue["schedule_time"], vue["schedule_days"]) == (corps["schedule_time"], corps["schedule_days"])
    assert vue["interval_hours"] is None
    attendu = prochain(*quand)
    assert armee(task_id) == attendu
    assert en_base(tache(client, task_id)) == attendu
    # Le site fait `new Date(next_run)` : sans fuseau, il afficherait l'heure UTC
    assert datetime.fromisoformat(vue["next_run"]) == attendu


@pytest.mark.parametrize("heure", ["25:00", "24:00", "08:60", "8h", "8:00", "08:00:00", "", "midi", "-1:00", "٠٨:٠٠"])
def test_heure_impossible_refusee(client, heure):
    r = client.post("/api/scheduler/", json={"server_id": 1, "task_type": "restart", "schedule_time": heure})
    assert r.status_code == 400 and "HH:MM" in r.json()["detail"]
    assert client.get("/api/scheduler/").json() == []


@pytest.mark.parametrize("jours", ["lundi", "mon,xyz", ",", "mon tue", "daily,mon", "0"])
def test_jour_inconnu_refuse(client, jours):
    """Sans ce refus, un jour inconnu devenait « tous les jours »."""
    r = client.post("/api/scheduler/", json={
        "server_id": 1, "task_type": "restart", "schedule_time": "08:00", "schedule_days": jours})
    assert r.status_code == 400 and "Jours" in r.json()["detail"]
    assert client.get("/api/scheduler/").json() == []


def test_jours_remis_en_ordre_et_tous_les_jours_par_defaut(client):
    a = creer(client, server_id=1, task_type="restart", schedule_time="08:00", schedule_days=" Fri, mon,fri ")
    b = creer(client, server_id=1, task_type="backup", schedule_time="09:15")
    assert tache(client, a).schedule_days == "mon,fri"
    assert tache(client, b).schedule_days == "daily"


def test_intervalle_et_heure_fixe_ensemble_refuses(client):
    corps = {"server_id": 1, "task_type": "backup", "interval_hours": 6, "schedule_time": "08:00"}
    assert client.post("/api/scheduler/", json=corps).status_code == 400
    del corps["interval_hours"], corps["schedule_time"]
    assert client.post("/api/scheduler/", json=dict(corps, schedule_days="mon")).status_code == 400
    # Rien de précisé : l'intervalle par défaut, comme avant
    assert tache(client, creer(client, **corps)).interval_hours == 6


def test_passer_d_un_mode_a_l_autre(client):
    task_id = creer(client, server_id=1, task_type="restart", interval_hours=12)
    url = f"/api/scheduler/{task_id}"

    def modifier(**corps):
        r = client.put(url, json=corps)
        assert r.status_code == 200, r.text
        t = tache(client, task_id)
        assert en_base(t) - armee(task_id) < timedelta(seconds=5)
        return t.interval_hours, t.schedule_time, t.schedule_days

    assert modifier(schedule_time="08:00", schedule_days="mon,tue") == (None, "08:00", "mon,tue")
    assert armee(task_id) == prochain(8, 0, (0, 1))
    assert modifier(schedule_days="sat") == (None, "08:00", "sat")
    assert modifier(schedule_time="21:45") == (None, "21:45", "sat")
    assert armee(task_id) == prochain(21, 45, (5,))
    assert modifier(interval_hours=3) == (3, None, None)
    assert timedelta(hours=2, minutes=59) < armee(task_id) - datetime.now().astimezone() <= timedelta(hours=3)

    for refuse in ({"schedule_days": "mon"}, {"schedule_time": "99:99"},
                   {"schedule_time": "08:00", "schedule_days": "lundi"},
                   {"schedule_time": "08:00", "interval_hours": 3}):
        assert client.put(url, json=refuse).status_code == 400
    assert tache(client, task_id).interval_hours == 3


def test_mettre_en_pause_puis_reprendre_garde_l_heure(client):
    task_id = creer(client, server_id=1, task_type="restart", schedule_time="08:00", schedule_days="daily")
    assert client.post(f"/api/scheduler/{task_id}/toggle").json()["enabled"] is False
    assert engine._scheduler.jobs == {}
    assert client.post(f"/api/scheduler/{task_id}/toggle").json()["enabled"] is True
    assert armee(task_id) == en_base(tache(client, task_id)) == prochain(8)


def test_apres_une_execution_l_echeance_suivante_est_la_bonne(client, monkeypatch):
    monkeypatch.setattr(engine.docker_manager, "stop_container", lambda cid: None)
    monkeypatch.setattr(engine.docker_manager, "start_container", lambda cid: None)
    task_id = creer(client, server_id=1, task_type="restart", schedule_time="08:00", schedule_days="wed")
    db = client.base()
    db.query(ScheduledTask).update({"next_run": datetime(2026, 1, 1)})
    db.commit()
    engine._execute_task(task_id)
    assert en_base(tache(client, task_id)) == prochain(8, 0, (2,))


def test_apres_un_redemarrage_du_panel_l_echeance_reste_juste(client, monkeypatch):
    task_id = creer(client, server_id=1, task_type="restart", schedule_time="08:00", schedule_days="thu")
    db = client.base()
    db.query(ScheduledTask).update({"next_run": datetime(2026, 1, 1)})
    db.commit()

    monkeypatch.setattr(engine, "_scheduler", None)
    monkeypatch.setattr(engine, "BackgroundScheduler", FauxPlanificateur)
    monkeypatch.setattr(engine, "_arm_paper_jobs", lambda s: None)
    monkeypatch.setattr("backend.scheduler.db_backup.arm_jobs", lambda s: None)
    monkeypatch.setattr("backend.scheduler.power_manager.get_power_schedule", lambda: {"enabled": False})
    engine.start_scheduler()

    assert armee(task_id) == en_base(tache(client, task_id)) == prochain(8, 0, (3,))


def test_l_admin_voit_aussi_l_heure_fixe_dans_la_liste_globale(client, monkeypatch):
    creer(client, bot_id=1, task_type="bot_stop", schedule_time="22:00", schedule_days="daily")
    admin, factory = build_client(sched.router, lambda: ADMIN_ID)
    db = factory()
    db.add(ScheduledTask(id=9, server_id=1, task_type="backup", interval_hours=None,
                         schedule_time="05:00", schedule_days="sat,sun"))
    db.commit()
    vue, = admin.get("/api/scheduler/").json()
    assert (vue["schedule_time"], vue["schedule_days"], vue["next_run"]) == ("05:00", "sat,sun", None)
