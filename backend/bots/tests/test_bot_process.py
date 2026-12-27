"""Bots génériques : VRAIS process (petits scripts), jamais de double de Popen."""
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime

import psutil
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.auth.shared_access  # noqa: F401
import backend.game_server.models  # noqa: F401
import backend.scheduler.models  # noqa: F401
from backend.auth.models import User
from backend.auth.utils import get_current_user
from backend.bots import bot_process as bp
from backend.bots import router as bots_router
from backend.bots.models import Bot
from backend.database import Base, get_db

LOOP = "import time\nprint('pret')\nwhile True: time.sleep(0.1)\n"


def wait_for(cond, timeout=10):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def dead(pid):
    return wait_for(lambda: not bp._is_alive(pid))


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    monkeypatch.setattr(bp, "BOTS_DIR", tmp_path / "bots dir")   # espace, comme en vrai
    bp.BOTS_DIR.mkdir()
    bp._children.clear()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    db.add(User(id=1, username="admin", hashed_password="x", is_admin=True, role="admin"))
    db.commit()

    def make(code=LOOP, **kw):
        n = db.query(Bot).count() + 1
        bot = Bot(name="b%d" % n, script_path="bot_%d.py" % n, owner_id=1, **kw)
        (bp.BOTS_DIR / bot.script_path).write_text(code)
        db.add(bot)
        db.commit()
        return bot

    app = FastAPI()
    app.include_router(bots_router.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: db.get(User, 1)

    class Ctx:
        pass
    c = Ctx()
    c.db, c.Session, c.make, c.client = db, Session, make, TestClient(app)
    yield c
    me = os.getpid()
    for p in psutil.Process(me).children(recursive=True):
        if any(str(tmp_path) in a for a in _args(p)):
            p.kill()
    db.close()


def _args(p):
    try:
        return p.cmdline()
    except psutil.Error:
        return []


def test_survit_a_la_perte_de_memoire_readopte_puis_arrete(ctx):
    bot = ctx.make()
    assert ctx.client.post("/api/bots/%d/start" % bot.id).status_code == 200
    pid = bot.pid
    assert os.getpgid(pid) == pid                       # session propre
    assert wait_for(lambda: "pret" in bp.tail(bot.id))

    bp._children.clear()                                # le service redémarre
    ctx.db.expire_all()
    assert bp.adopt_all(ctx.Session) == [bot.id]
    assert ctx.client.get("/api/bots").json()[0]["status"] == "running"
    assert ctx.client.post("/api/bots/%d/start" % bot.id).status_code == 400    # pas de doublon

    assert ctx.client.post("/api/bots/%d/stop" % bot.id).status_code == 200
    assert dead(pid)
    ctx.db.refresh(bot)
    assert bot.status == "stopped" and bot.pid is None
    assert "pret" in ctx.client.get("/api/bots/%d/logs" % bot.id).json()["logs"]


def test_survit_vraiment_a_la_mort_du_service(ctx, tmp_path):
    """Un parent qui lance le bot puis MEURT : le bot écrit encore, et ce
    process-ci (jamais son parent) le reconnaît et l'arrête."""
    bot = ctx.make("import time\ni=0\nwhile True:\n  i+=1; print('tick', i); time.sleep(0.1)\n")
    url = "sqlite:///%s" % (tmp_path / "p.db")
    engine = create_engine(url)
    Base.metadata.create_all(engine)
    S = sessionmaker(bind=engine)
    db = S()
    db.add(Bot(id=1, name="x", script_path=bot.script_path))
    db.commit()
    parent = tmp_path / "parent.py"
    parent.write_text(
        "import sys; sys.path.insert(0, %r)\n"
        "from pathlib import Path\n"
        "from sqlalchemy import create_engine; from sqlalchemy.orm import sessionmaker\n"
        "import backend.auth.models, backend.auth.shared_access, backend.game_server.models\n"
        "from backend.bots import bot_process as bp; from backend.bots.models import Bot\n"
        "bp.BOTS_DIR = Path(%r)\n"
        "db = sessionmaker(bind=create_engine(%r))(); bp.start(db.get(Bot, 1), db)\n"
        % (os.getcwd(), str(bp.BOTS_DIR), url))
    subprocess.run([sys.executable, str(parent)], check=True, timeout=60)
    row = db.get(Bot, 1)
    db.refresh(row)
    pid = row.pid
    try:
        n = len(bp.tail(1))
        assert wait_for(lambda: len(bp.tail(1)) > n + 3)
        assert bp.adopt_all(S) == [1]
        bp.stop(row, db)
        assert dead(pid)
    finally:
        if bp._is_alive(pid):
            os.kill(pid, signal.SIGKILL)


def test_arret_tue_aussi_les_enfants_et_les_recalcitrants(ctx):
    bot = ctx.make("import signal, subprocess, sys, time\n"
                   "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
                   "p = subprocess.Popen([sys.executable, '-c', 'import signal,time;"
                   "signal.signal(signal.SIGTERM, signal.SIG_IGN);print(1);time.sleep(60)'])\n"
                   "print('enfant', p.pid)\nwhile True: time.sleep(0.1)\n")
    bp.start(bot, ctx.db)
    pid = bot.pid
    assert wait_for(lambda: "1" in bp.tail(bot.id) and any("enfant" in x for x in bp.tail(bot.id)))
    child = int([x for x in bp.tail(bot.id) if "enfant" in x][0].split()[1])
    saved, bp.STOP_TIMEOUT_S = bp.STOP_TIMEOUT_S, 0.3
    try:
        bp.stop(bot, ctx.db)
    finally:
        bp.STOP_TIMEOUT_S = saved
    assert dead(pid) and dead(child)


def test_pid_recycle_jamais_signale(ctx):
    """Le pid enregistré appartient maintenant à un AUTRE process."""
    bot = ctx.make()
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"],
                             start_new_session=True)
    try:
        bot.status, bot.pid = "running", other.pid
        bot.last_run = datetime.utcnow()
        ctx.db.commit()
        for state in ({"pid": other.pid, "started": "autre-date"}, None):
            if state:
                bp._write_state(bot.id, state)
            assert bp.live_pid(bot) is None
            bp.stop(bot, ctx.db)
            assert other.poll() is None
            bot.status, bot.pid = "running", other.pid
            ctx.db.commit()
        bp.refresh(bot, ctx.db)
        assert bot.status == "stopped" and other.poll() is None
    finally:
        other.kill()
        other.wait()


def test_bot_de_l_ancien_code_reconnu_sans_tuer_le_groupe(ctx):
    """Pas de fichier d'état, même groupe que le service : repris et arrêté seul."""
    bot = ctx.make()
    proc = subprocess.Popen(["python3", str(bp.BOTS_DIR / bot.script_path)],
                            stdout=subprocess.DEVNULL)
    try:
        bot.status, bot.pid, bot.last_run = "running", proc.pid, datetime.utcnow()
        ctx.db.commit()
        assert wait_for(lambda: bp.live_pid(bot) == proc.pid)
        assert os.getpgid(proc.pid) == os.getpgid(0)
        bp.stop(bot, ctx.db)        # un killpg tuerait pytest ici
        assert proc.wait(timeout=5) == -signal.SIGTERM
    finally:
        if proc.poll() is None:
            proc.kill()


def test_environnement_sans_secrets(ctx, monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "tres-secret")
    monkeypatch.setenv("CURSEFORGE_API_KEY", "tres-secret")
    monkeypatch.setenv("LC_ALL", "C.UTF-8")
    bot = ctx.make("import os, json\nprint(json.dumps(sorted(os.environ)))\n"
                   "print('tres-secret' in str(os.environ))\nprint('fin')\n")
    bp.start(bot, ctx.db)
    assert wait_for(lambda: "fin" in bp.tail(bot.id))
    out = bp.tail(bot.id)
    assert "False" in out and "SECRET_KEY" not in " ".join(out)
    assert '"PATH"' in " ".join(out) and '"LC_ALL"' in " ".join(out)


@pytest.mark.parametrize("code,status", [("pass", "stopped"), ("raise SystemExit(3)", "error")])
def test_fin_naturelle(ctx, code, status):
    bot = ctx.make(code)
    bp.start(bot, ctx.db)
    pid = bot.pid
    assert dead(pid)        # le faucheur évite le zombie
    assert ctx.client.get("/api/bots/%d" % bot.id).json()["status"] == status
    assert bot.pid is None


def test_log_borne_pendant_que_le_bot_ecrit(ctx, monkeypatch):
    monkeypatch.setattr(bp, "LOG_MAX_BYTES", 20000)
    monkeypatch.setattr(bp, "LOG_KEEP_BYTES", 5000)
    bot = ctx.make("import time\ni=0\nwhile True:\n  i+=1; print('x'*200, i); time.sleep(0.001)\n")
    bp.start(bot, ctx.db)
    path = bp.log_path(bot.id)
    assert wait_for(lambda: path.stat().st_size > 20000)
    bp.supervise_once(ctx.Session)
    assert path.stat().st_size < 20000
    assert wait_for(lambda: path.stat().st_size > 1000)
    assert b"\0" not in path.read_bytes()       # O_APPEND : pas de trou
    # Le bot écrit pendant la copie : quelques octets de plus sont normaux.
    assert 5000 <= os.path.getsize(str(path) + ".1") < 10000
    assert len(bp.tail(bot.id)) > 5
    bp.stop(bot, ctx.db)


def test_delais_de_relance():
    now = 10000.0
    assert [bp.restart_delay([now - 1] * n, now) for n in range(6)] == [5, 10, 20, 40, 80, None]
    assert bp.restart_delay([now - 601] * 5, now) == 5


def test_relance_automatique_puis_abandon(ctx, monkeypatch):
    monkeypatch.setattr(bp, "RESTART_BASE_DELAY_S", 0)
    bot = ctx.make("print('essai')\nraise SystemExit(1)\n", auto_restart=True)
    bp.start(bot, ctx.db)

    def abandoned():
        bp.supervise_once(ctx.Session)
        ctx.db.refresh(bot)
        return "abandonnée" in (bot.last_error or "")
    assert wait_for(abandoned, 20)
    assert bot.status == "error" and bot.pid is None
    assert bp.tail(bot.id).count("essai") == 1 + bp.RESTART_MAX


def test_relance_attend_son_delai_et_survit_au_redemarrage(ctx):
    bot = ctx.make("raise SystemExit(1)", auto_restart=True)
    bp.start(bot, ctx.db)
    assert dead(bot.pid)
    bp.supervise_once(ctx.Session)
    ctx.db.refresh(bot)
    assert bot.pid is None and bot.status == "error"
    state = bp._read_state(bot.id)      # sur le disque, pas en mémoire
    assert 0 < state["restart_at"] - time.time() <= 5
    (bp.BOTS_DIR / bot.script_path).write_text(LOOP)
    bp._write_state(bot.id, dict(state, restart_at=time.time() - 1))
    bp._children.clear()
    bp.supervise_once(ctx.Session)
    ctx.db.refresh(bot)
    assert bot.status == "running" and bp.live_pid(bot)
    assert len(bp._read_state(bot.id)["restarts"]) == 1
    bp.stop(bot, ctx.db)


@pytest.mark.parametrize("how", ["stop", "clean_exit", "option_off"])
def test_pas_de_relance(ctx, how):
    bot = ctx.make("pass" if how == "clean_exit" else "raise SystemExit(1)", auto_restart=True)
    bp.start(bot, ctx.db)
    assert dead(bot.pid)
    bp.supervise_once(ctx.Session)
    ctx.db.refresh(bot)
    if how == "stop":
        assert bp._read_state(bot.id)["restart_at"]
        bp.stop(bot, ctx.db)
    elif how == "option_off":
        bot.auto_restart = False
        ctx.db.commit()
        bp._restart_if_due(bot, ctx.db, time.time() + 999)
    bp.supervise_once(ctx.Session)
    assert bp._read_state(bot.id) == {}


def test_suppression_arrete_et_efface_les_logs(ctx):
    bot = ctx.make()
    bp.start(bot, ctx.db)
    pid, bid = bot.pid, bot.id
    assert ctx.client.delete("/api/bots/%d" % bid).status_code == 200
    assert dead(pid) and not bp.log_path(bid).exists()


def test_script_absent(ctx):
    bot = ctx.make()
    (bp.BOTS_DIR / bot.script_path).unlink()
    assert ctx.client.post("/api/bots/%d/start" % bot.id).status_code == 404
    assert bots_router._start_bot_process(bot, ctx.db) is False


def test_date_de_demarrage_sous_linux(tmp_path):
    (tmp_path / "42").mkdir()
    rest = " ".join(["S"] + [str(i) for i in range(4, 22)] + ["98765", "0"])
    (tmp_path / "42" / "stat").write_text("42 (un (drole) de nom) " + rest)
    d = tmp_path / "sys" / "kernel" / "random"
    d.mkdir(parents=True)
    (d / "boot_id").write_text("abc\n")
    assert bp._start_token(42, str(tmp_path)) == "abc:98765"


@pytest.mark.parametrize("task_type", ["bot_start", "bot_restart"])
def test_tache_planifiee_regarde_le_vrai_process(ctx, monkeypatch, task_type):
    """status « running » en base mais process mort : bot_start doit lancer."""
    from backend.scheduler import engine
    from backend.scheduler.models import ScheduledTask
    monkeypatch.setattr(engine, "SessionLocal", ctx.Session)
    bot = ctx.make(status="running", pid=None)
    ctx.db.add(ScheduledTask(id=1, bot_id=bot.id, task_type=task_type, enabled=True,
                             interval_hours=6))
    ctx.db.commit()
    engine._execute_task(1)
    ctx.db.refresh(bot)
    first = bp.live_pid(bot)
    assert first
    engine._execute_task(1)
    ctx.db.refresh(bot)
    second = bp.live_pid(bot)
    assert (second == first) is (task_type == "bot_start")
    assert task_type == "bot_start" or not bp._is_alive(first)
    bp.stop(bot, ctx.db)


def test_deux_bots_crees_ensemble_ont_chacun_leur_fichier(ctx):
    """Double-clic sur « Enregistrer » : supprimer le doublon ne doit pas
    emporter le code de l'autre."""
    ids = [ctx.client.post("/api/bots", json={"name": "b", "code": "print(%d)" % i}).json()["id"]
           for i in range(3)]
    codes = [ctx.client.get("/api/bots/%d/code" % i).json()["code"] for i in ids]
    assert codes == ["print(0)", "print(1)", "print(2)"]
    ctx.client.delete("/api/bots/%d" % ids[0])
    assert ctx.client.get("/api/bots/%d/code" % ids[1]).json()["code"] == "print(1)"


def test_un_bot_neuf_n_herite_pas_des_taches_d_un_bot_supprime(ctx, monkeypatch):
    """SQLite redonne l'identifiant libéré : une tâche oubliée viserait le suivant."""
    from backend.scheduler import engine
    from backend.scheduler.models import ScheduledTask
    retirees = []
    monkeypatch.setattr(engine, "remove_task", retirees.append)
    bot = ctx.make()
    ctx.db.add(ScheduledTask(id=7, bot_id=bot.id, task_type="bot_start", interval_hours=6))
    ctx.db.add(ScheduledTask(id=8, server_id=bot.id, task_type="backup", interval_hours=6))
    ctx.db.commit()
    ancien = bot.id
    assert ctx.client.delete("/api/bots/%d" % ancien).status_code == 200
    neuf = ctx.client.post("/api/bots", json={"name": "neuf"}).json()["id"]
    assert neuf == ancien
    assert [t.id for t in ctx.db.query(ScheduledTask).all()] == [8]
    assert retirees == [7]

    # Tâche déjà orpheline en base (bot supprimé avant ce nettoyage).
    ctx.db.add(ScheduledTask(id=9, bot_id=neuf + 1, task_type="bot_stop", interval_hours=6))
    ctx.db.commit()
    assert ctx.client.post("/api/bots", json={"name": "b"}).json()["id"] == neuf + 1
    assert [t.id for t in ctx.db.query(ScheduledTask).all()] == [8]


@pytest.mark.parametrize("corps", [{}, {"code": None}, {"code": 3}, {"code": "x\ud800"}])
def test_un_enregistrement_refuse_garde_le_code(ctx, corps):
    client = TestClient(ctx.client.app, raise_server_exceptions=False)
    bot = ctx.make(code="print('mon code')")
    r = client.put("/api/bots/%d/code" % bot.id, content=json.dumps(corps),
                   headers={"Content-Type": "application/json"})
    assert (bp.BOTS_DIR / bot.script_path).read_text() == "print('mon code')"
    assert r.status_code == 400
