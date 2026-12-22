"""Un travail lancé survit au redémarrage du service — VRAIS process.

Chaque « service » est un interpréteur Python distinct : le premier lance un faux
travail puis meurt net (``os._exit``), le second doit le retrouver, le suivre
jusqu'au bout ou l'arrêter. C'est ce qui se passe à chaque déploiement
(KillMode=process : le service meurt, le travail reste).
"""
import json
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import psutil
import pytest

ROOT = Path(__file__).resolve().parents[3]
BOTS = ("market", "harvester", "scanner", "yield")

# Le faux travail : 20 lignes en ~2 s, puis son résultat. Il reçoit les mêmes
# arguments que le vrai moteur.
JOB = '''
import json, os, sys, time
a = sys.argv
def arg(name):
    return a[a.index(name) + 1] if name in a else None
if os.environ.get("FAUX_ECHEC"):
    sys.exit(3)
for i in range(1, 21):
    print("[%d/20] [Foglio:%d] ligne %d" % (i, i, i))
    time.sleep(0.1)
if arg("--out"):
    open(os.path.join(arg("--out"), "snapshot.json"), "w").write("{}")
elif arg("--output"):
    open(arg("--output"), "w").write("x")
    print("RIEPILOGO SCANSIONE")
    print("Bond accettati: 7")
elif arg("--file"):
    open(os.path.splitext(arg("--file"))[0] + "_AGGIORNATO.xlsx", "w").write("x")
    print("RIEPILOGO")
    print("Aggiornate: 7")
else:
    print(json.dumps({"type": "done", "counts": {"todo": 0, "done": 1, "records": 7, "errors": 0}}))
    p = os.path.join(a[1], "store.json")
    from backend_real_store import finish
    finish(p)
print("FINI")
'''

SERVICE = '''
import asyncio, inspect, json, os, sys, time
from pathlib import Path
from types import SimpleNamespace
bot, action, base, job_id = sys.argv[1], sys.argv[2], Path(sys.argv[3]), sys.argv[4]
user = SimpleNamespace(username="test", is_admin=True, role="admin")
fake = base / "bot"

def call(fn, *args):
    out = fn(*args, current_user=user)
    return asyncio.run(out) if inspect.iscoroutine(out) else out

if bot == "market":
    from backend.bots import market_router as r
    r.MARKET_RUNS_DIR, r.MARKET_PULSE_DIR = base / "runs", fake
    start = lambda: call(r.market_run, r.RunRequest())["job_id"]
    status, active, stop = r.market_status, r.market_active, r.market_stop
elif bot == "harvester":
    from backend.bots import harvester_router as r
    r.HARVESTER_RUNS_DIR, r._project_root = base / "runs", fake
    r.rehydrate_jobs()
    recipe = {"item_selector": "div", "fields": {}}
    start = lambda: call(r.run_harvester, r.RunRequest(url="https://example.com", recipe=recipe))["job_id"]
    status, active, stop = r.harvester_status, r.harvester_active, r.harvester_stop
elif bot == "scanner":
    from backend.bots import scanner_router as r
    r.OUTPUTS_DIR, r.SCANNER_BOT_DIR = base / "runs", fake
    start = lambda: call(r.run_scanner, r.ScanRequest())["job_id"]
    status, active, stop = r.get_scanner_status, r.get_active_scanner_job, r.stop_scanner
else:
    from backend.bots import yield_router as r
    from io import BytesIO
    from fastapi import UploadFile
    r.UPLOADS_DIR, r.YIELD_BOT_DIR = base / "runs", fake
    def start():
        up = UploadFile(filename="lista.xlsx", file=BytesIO(b"x"))
        jid = call(r.upload_yield_file, up)["job_id"]
        call(r.run_yield_bot, jid, r.YieldRunRequest())
        return jid
    status, active, stop = r.get_yield_status, r.get_active_yield_job, r.stop_yield_bot

def until(test, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        s = call(status, job_id)
        if test(s):
            return s
        time.sleep(0.05)
    return s

out = {}
if action == "start":
    job_id = start()
    s = until(lambda s: len(s["logs"]) >= 3)
    out = {"job_id": job_id, "status": s["status"], "n": len(s["logs"])}
elif action == "finish":
    out["active"] = call(active)
    out["first"] = call(status, job_id)
    out["last"] = until(lambda s: s["status"] != "running")
elif action == "stop":
    out["stop"] = call(stop, job_id)
    out["last"] = call(status, job_id)
elif action == "start-stop":
    job_id = start()
    until(lambda s: len(s["logs"]) >= 3)
    call(stop, job_id)
    time.sleep(1)                      # le suivi voit la fin du process
    out = {"job_id": job_id, "last": call(status, job_id)}
elif action == "start-wait":
    job_id = start()
    out = {"job_id": job_id, "last": until(lambda s: s["status"] != "running")}
elif action == "status":
    out["last"] = call(status, job_id)
print("RESULT " + json.dumps(out, default=str))
sys.stdout.flush()
os._exit(0)          # mort nette du service : aucun nettoyage
'''


def _service(bot, action, base, job_id="-"):
    env = dict(os.environ, PYTHONPATH=str(ROOT), PYTHONDONTWRITEBYTECODE="1",
               LLM_BACKEND="cli")
    proc = subprocess.run([sys.executable, "-c", SERVICE, bot, action, str(base), job_id],
                          cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=60)
    lines = [ln for ln in proc.stdout.splitlines() if ln.startswith("RESULT ")]
    assert lines, proc.stdout[-1500:] + proc.stderr[-3000:]
    return json.loads(lines[-1][len("RESULT "):])


@pytest.fixture
def base(tmp_path):
    bot = tmp_path / "bot"
    pkg = bot / "backend" / "bots" / "harvester"
    pkg.mkdir(parents=True)
    (tmp_path / "runs").mkdir()
    (bot / "main.py").write_text(JOB, encoding="utf-8")
    # Le harvester se lance par « -m backend.bots.harvester » depuis la racine.
    for d in (bot / "backend", bot / "backend" / "bots", pkg):
        (d / "__init__.py").write_text("", encoding="utf-8")
    (pkg / "__main__.py").write_text(JOB, encoding="utf-8")
    (bot / "backend_real_store.py").write_text(textwrap.dedent('''
        import json
        def finish(path):
            data = json.load(open(path))
            data["todo"] = []
            json.dump(data, open(path, "w"))
    '''), encoding="utf-8")
    yield tmp_path
    for pid_file in (tmp_path / "runs").glob("*/pid"):
        try:
            p = psutil.Process(int(pid_file.read_text()))
            if str(tmp_path) in " ".join(p.cmdline()):
                p.kill()
        except (psutil.Error, ValueError):
            pass


def _pid(base, job_id):
    return int((base / "runs" / job_id / "pid").read_text(encoding="utf-8"))


def _alive(pid):
    try:
        return psutil.Process(pid).status() != psutil.STATUS_ZOMBIE
    except psutil.Error:
        return False


@pytest.mark.parametrize("bot", BOTS)
def test_le_travail_va_au_bout_et_est_retrouve(bot, base):
    begun = _service(bot, "start", base)
    assert begun["status"] == "running"
    assert begun["n"] < 20, "le travail doit être encore en cours"

    seen = _service(bot, "finish", base, begun["job_id"])
    assert seen["active"]["job_id"] == begun["job_id"]
    assert seen["active"]["status"] == "running"
    assert seen["first"]["status"] == "running"
    assert seen["last"]["status"] == "completed"
    logs = seen["last"]["logs"]
    assert logs[-1] == "FINI"
    # Rien de perdu ni de doublé autour du redémarrage.
    assert [ln for ln in logs if "ligne" in ln] == \
        ["[%d/20] [Foglio:%d] ligne %d" % (i, i, i) for i in range(1, 21)]
    if bot == "scanner":
        assert seen["last"]["stats"]["total_filtered"] == 7
        assert seen["last"]["result_file"].endswith(".xlsx")
    if bot == "yield":
        assert seen["last"]["processed"] == 20
        assert seen["last"]["stats"]["updated"] == 7
        assert seen["last"]["result_file"] == "lista_AGGIORNATO.xlsx"

    # Et un service de plus voit toujours un travail terminé.
    assert _service(bot, "status", base, begun["job_id"])["last"]["status"] == "completed"


@pytest.mark.parametrize("bot", BOTS)
def test_arreter_marche_encore_apres_un_redemarrage(bot, base):
    job_id = _service(bot, "start", base)["job_id"]
    pid = _pid(base, job_id)
    assert _alive(pid)
    seen = _service(bot, "stop", base, job_id)
    assert not _alive(pid)
    assert seen["last"]["status"] == "stopped"
    assert _service(bot, "status", base, job_id)["last"]["status"] == "stopped"


@pytest.mark.parametrize("bot", BOTS)
def test_arreter_ne_tue_jamais_un_pid_recycle(bot, base):
    """Le travail est mort sans trace et son numéro sert à un autre programme."""
    job_id = _service(bot, "start", base)["job_id"]
    pid = _pid(base, job_id)
    psutil.Process(pid).kill()
    end = time.time() + 5
    while _alive(pid) and time.time() < end:
        time.sleep(0.05)
    stranger = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"],
                                start_new_session=True)
    try:
        run_dir = base / "runs" / job_id
        (run_dir / "pid").write_text(str(stranger.pid), encoding="utf-8")
        start = run_dir / "pid.start"
        if start.exists():
            token = start.read_text(encoding="utf-8").partition(" ")[2]
            start.write_text("%d %s" % (stranger.pid, token), encoding="utf-8")
        assert _service(bot, "status", base, job_id)["last"]["status"] != "running"
        if bot in ("market", "harvester"):      # les deux autres refusent (400)
            _service(bot, "stop", base, job_id)
        assert stranger.poll() is None
    finally:
        stranger.kill()
        stranger.wait()


@pytest.mark.parametrize("bot", BOTS)
def test_sans_redemarrage_le_suivi_reste_le_meme(bot, base):
    done = _service(bot, "start-wait", base)["last"]
    assert done["status"] == "completed"
    assert len([ln for ln in done["logs"] if "ligne" in ln]) == 20
    # Un arrêt demandé reste « arrêté », il ne devient pas une erreur.
    assert _service(bot, "start-stop", base)["last"]["status"] == "stopped"


@pytest.mark.parametrize("bot", ("scanner", "yield"))
def test_un_echec_reste_un_echec_apres_un_redemarrage(bot, base, monkeypatch):
    monkeypatch.setenv("FAUX_ECHEC", "1")
    seen = _service(bot, "start-wait", base)
    assert seen["last"]["status"] == "error"
    assert seen["last"]["logs"][-1].endswith("3")
    assert _service(bot, "status", base, seen["job_id"])["last"] == seen["last"]
