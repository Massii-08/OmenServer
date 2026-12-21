"""Tâches planifiées : chaque route exige le bon niveau sur la ressource visée.

DB SQLite in-memory isolée ; le moteur APScheduler est remplacé par un espion.
"""

import pytest

from backend.auth.shared_access import SharedAccess
from backend.bots.models import Bot
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client
from backend.scheduler import router as sched
from backend.scheduler.models import ScheduledTask

SRV_TASK, BOT_TASK, GLOBAL_TASK, OTHER_TASK = 1, 2, 3, 4


@pytest.fixture
def engine_calls(monkeypatch):
    calls = []
    for name in ("add_task", "update_task", "remove_task"):
        monkeypatch.setattr(sched.engine, name, lambda arg, _n=name: calls.append(_n))
    return calls


@pytest.fixture
def make(engine_calls):
    """make(user_id, server_level=…, bot_level=…) → (client, SessionFactory).
    Les niveaux donnent à l'intrus un accès partagé au serveur 1 / bot 1."""
    def _make(user_id, server_level=None, bot_level=None):
        client, factory = build_client(sched.router, lambda: user_id)
        db = factory()
        db.add(Bot(id=1, name="B", script_path="b.py", owner_id=OWNER_ID))
        db.add(GameServer(id=2, name="AdminServer", owner_id=ADMIN_ID))
        db.add_all([
            ScheduledTask(id=SRV_TASK, server_id=1, task_type="backup", interval_hours=6),
            ScheduledTask(id=BOT_TASK, bot_id=1, task_type="bot_start", interval_hours=6),
            ScheduledTask(id=GLOBAL_TASK, task_type="backup", interval_hours=6),
            ScheduledTask(id=OTHER_TASK, server_id=2, task_type="backup", interval_hours=6),
        ])
        for kind, level in (("server", server_level), ("bot", bot_level)):
            if level:
                db.add(SharedAccess(resource_type=kind, resource_id=1, user_id=INTRUDER_ID,
                                    access_level=level, granted_by=OWNER_ID))
        db.commit()
        db.close()
        return client, factory
    return _make


def _ids(resp):
    assert resp.status_code == 200
    return {t["id"] for t in resp.json()}


def test_liste_filtree_aux_ressources_accessibles(make):
    assert _ids(make(ADMIN_ID)[0].get("/api/scheduler/")) == {1, 2, 3, 4}
    assert _ids(make(OWNER_ID)[0].get("/api/scheduler/")) == {SRV_TASK, BOT_TASK}
    assert _ids(make(INTRUDER_ID)[0].get("/api/scheduler/")) == set()
    assert _ids(make(INTRUDER_ID, bot_level="view_only")[0].get("/api/scheduler/")) == {BOT_TASK}


@pytest.mark.parametrize("url,kw", [
    ("/api/scheduler/server/1", {"server_level": "view_only"}),
    ("/api/scheduler/bot/1", {"bot_level": "view_only"}),
])
def test_liste_par_ressource_exige_view_only(make, url, kw):
    assert make(INTRUDER_ID)[0].get(url).status_code == 403
    assert make(INTRUDER_ID, **kw)[0].get(url).status_code == 200
    assert make(OWNER_ID)[0].get(url).status_code == 200
    assert make(ADMIN_ID)[0].get(url).status_code == 200


CREATE = [
    ({"server_id": 1, "task_type": "restart"}, "server_level"),
    ({"bot_id": 1, "task_type": "bot_stop"}, "bot_level"),
]


@pytest.mark.parametrize("body,level", CREATE)
def test_creer_exige_manage(make, engine_calls, body, level):
    for denied in ({}, {level: "view_only"}, {level: "start"}):
        client, factory = make(INTRUDER_ID, **denied)
        assert client.post("/api/scheduler/", json=body).status_code == 403
        assert factory().query(ScheduledTask).count() == 4
    assert engine_calls == []
    assert make(INTRUDER_ID, **{level: "manage"})[0].post("/api/scheduler/", json=body).status_code == 201
    assert make(OWNER_ID)[0].post("/api/scheduler/", json=body).status_code == 201


def test_creer_controle_la_ressource_reellement_visee(make):
    """Joindre un bot à soi ne donne pas le droit de planifier le serveur d'un autre."""
    client, _ = make(INTRUDER_ID, bot_level="manage")
    r = client.post("/api/scheduler/", json={"server_id": 1, "bot_id": 1, "task_type": "restart"})
    assert r.status_code == 403


WRITE = [
    ("put", "/api/scheduler/{}", {"interval_hours": 12}),
    ("post", "/api/scheduler/{}/toggle", None),
    ("delete", "/api/scheduler/{}", None),
]


def _call(client, method, url, body):
    return client.request(method.upper(), url, json=body)


@pytest.mark.parametrize("method,url,body", WRITE)
@pytest.mark.parametrize("task_id,level", [(SRV_TASK, "server_level"), (BOT_TASK, "bot_level")])
def test_modifier_basculer_supprimer_exigent_manage(make, engine_calls, method, url, body, task_id, level):
    url = url.format(task_id)
    for denied in ({}, {level: "start"}):
        assert _call(make(INTRUDER_ID, **denied)[0], method, url, body).status_code == 403
    assert engine_calls == []
    assert _call(make(INTRUDER_ID, **{level: "manage"})[0], method, url, body).status_code == 200
    assert _call(make(OWNER_ID)[0], method, url, body).status_code == 200


@pytest.mark.parametrize("method,url,body", WRITE)
def test_tache_globale_reservee_aux_admins(make, method, url, body):
    url = url.format(GLOBAL_TASK)
    assert _call(make(OWNER_ID)[0], method, url, body).status_code == 403
    assert _call(make(ADMIN_ID)[0], method, url, body).status_code == 200


def test_modifier_ne_peut_pas_changer_de_cible(make):
    """PUT n'accepte pas de nouvelle cible : un server_id envoyé est sans effet."""
    client, factory = make(OWNER_ID)
    r = client.put(f"/api/scheduler/{SRV_TASK}", json={"interval_hours": 12, "server_id": 2, "bot_id": 1})
    assert r.status_code == 200
    task = factory().query(ScheduledTask).filter(ScheduledTask.id == SRV_TASK).first()
    assert (task.server_id, task.bot_id, task.interval_hours) == (1, None, 12)
