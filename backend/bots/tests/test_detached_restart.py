"""Un travail lancé survit au redémarrage du service — VRAIS process.

Chaque « service » est un process distinct : le premier lance un faux travail puis
meurt net (``os._exit``), le second doit le retrouver, le suivre jusqu'au bout ou
l'arrêter. C'est ce qui se passe à chaque déploiement (KillMode=process : le
service meurt, le travail reste).

Aucune durée supposée : le faux travail s'arrête à mi-chemin et attend le feu vert
du service (fichier ``go``), si lente que soit la machine. Les services sont des
forks d'un process qui a déjà importé les routeurs, sans y avoir touché : même
état vierge qu'un interpréteur neuf, sans repayer l'import à chaque fois.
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

# Le faux travail : 5 lignes, le feu vert, 15 lignes, puis son résultat. Il reçoit
# les mêmes arguments que le vrai moteur.
JOB = '''
import json, os, sys, time
a = sys.argv
def arg(name):
    return a[a.index(name) + 1] if name in a else None
if os.environ.get("FAUX_ECHEC"):
    sys.exit(3)
for i in range(1, 21):
    print("[%d/20] [Foglio:%d] ligne %d" % (i, i, i))
    end = time.time() + 120             # jamais d'orphelin éternel
    while i == 5 and not os.path.exists("go"):
        if time.time() > end:
            sys.exit(4)
        time.sleep(0.02)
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
import asyncio, inspect, json, os, sys, threading, time
from pathlib import Path
from types import SimpleNamespace
base = Path(base)
user = SimpleNamespace(username="test", is_admin=True, role="admin")
fake = base / "bot"
go = fake / "go"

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
    recipe = {"item_selector": {"tag": "div"}, "fields": {"nom": {"extract": "text"}}}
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

def until(test, timeout=60):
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
elif action == "start-crash":
    from backend.bots import detached_run
    real = detached_run.subprocess.Popen
    def crash(cmd, **kw):
        proc = real(cmd, **kw)
        print("RESULT " + json.dumps({"pid": proc.pid}), flush=True)
        os._exit(0)                    # tué avant d'avoir noté le pid
    detached_run.subprocess.Popen = crash
    start()
elif action == "finish":
    out["active"] = call(active)
    out["first"] = call(status, job_id)
    go.touch()
    out["last"] = until(lambda s: s["status"] != "running")
elif action == "stop":
    out["stop"] = call(stop, job_id)
    out["last"] = call(status, job_id)
elif action == "start-stop":
    job_id = start()
    until(lambda s: len(s["logs"]) >= 3)
    call(stop, job_id)
    end = time.time() + 60             # le suivi voit la fin du process
    while time.time() < end and any(t.name == "detached-follow"
                                    for t in threading.enumerate()):
        time.sleep(0.02)
    out = {"job_id": job_id, "last": call(status, job_id)}
elif action == "start-wait":
    go.touch()
    job_id = start()
    out = {"job_id": job_id, "last": until(lambda s: s["status"] != "running")}
elif action == "status":
    out["last"] = call(status, job_id)
print("RESULT " + json.dumps(out, default=str))
sys.stdout.flush()
'''

# Attend des demandes sur stdin ; un fork par service, qui écrit dans ``out``.
NURSERY = '''
import json, os, sys, threading, traceback
from backend.bots import harvester_router, market_router, scanner_router, yield_router
assert threading.active_count() == 1, "un fork perdrait ces fils"
print("PRET", flush=True)
for line in sys.stdin:
    req = json.loads(line)
    pid = os.fork()
    if pid == 0:
        fd = os.open(req["out"], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        os.dup2(fd, 1), os.dup2(fd, 2)
        os.environ.update(req["env"])
        try:
            exec(compile(req["code"], "service", "exec"), dict(req["args"], __name__="service"))
        except BaseException:
            traceback.print_exc()
            sys.stderr.flush()
        os._exit(0)      # mort nette du service : aucun nettoyage
    os.waitpid(pid, 0)
    print("FINI", flush=True)
'''


@pytest.fixture(scope="module", autouse=True)
def nursery():
    global _nursery
    env = dict(os.environ, PYTHONPATH=str(ROOT), PYTHONDONTWRITEBYTECODE="1",
               LLM_BACKEND="cli")
    _nursery = subprocess.Popen([sys.executable, "-c", NURSERY], cwd=str(ROOT), env=env,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert _nursery.stdout.readline() == "PRET\n"
        yield
    finally:
        _nursery.stdin.close()
        try:
            _nursery.wait(timeout=60)
        except subprocess.TimeoutExpired:
            _nursery.kill()
            _nursery.wait()
        _nursery.stdout.close()


def _service(bot, action, base, job_id="-"):
    out = base / "service.out"
    extra = {k: os.environ[k] for k in ("FAUX_ECHEC",) if k in os.environ}
    _nursery.stdin.write(json.dumps({
        "code": SERVICE, "env": extra, "out": str(out),
        "args": {"bot": bot, "action": action, "base": str(base), "job_id": job_id}}) + "\n")
    _nursery.stdin.flush()
    assert _nursery.stdout.readline() == "FINI\n"
    text = out.read_text(encoding="utf-8")
    lines = [ln for ln in text.splitlines() if ln.startswith("RESULT ")]
    assert lines, text[-4000:]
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
    for p in psutil.process_iter(["cmdline"]):
        if str(tmp_path) in " ".join(p.info["cmdline"] or []):
            p.kill()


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
@pytest.mark.parametrize("action", ("finish", "stop"))
def test_service_tue_juste_apres_le_lancement(bot, action, base):
    """Le process tourne, mais son pid n'a jamais été écrit : il est retrouvé."""
    pid = _service(bot, "start-crash", base)["pid"]
    (job_id,) = [d.name for d in (base / "runs").iterdir()]
    seen = _service(bot, action, base, job_id)
    if action == "finish":
        assert seen["first"]["status"] == "running"
        assert seen["last"]["status"] == "completed"
        assert seen["last"]["logs"][-1] == "FINI"
    else:
        assert seen["last"]["status"] == "stopped" and not _alive(pid)


@pytest.mark.parametrize("bot", ("scanner", "yield"))
def test_un_excel_present_sans_resume_final_n_est_pas_un_succes(bot, base):
    """Tué en pleine sauvegarde : le fichier existe, le travail n'a pas abouti."""
    job_id = _service(bot, "start", base)["job_id"]
    pid, run_dir = _pid(base, job_id), base / "runs" / job_id
    state = json.loads((run_dir / "job.json").read_text(encoding="utf-8"))
    out = state["output_path"] or str(run_dir / "lista_AGGIORNATO.xlsx")
    Path(out).write_bytes(b"PK incomplet")
    psutil.Process(pid).kill()
    assert _service(bot, "status", base, job_id)["last"]["status"] == "error"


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
    end = time.time() + 60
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
    (base / "bot" / "go").unlink()
    # Un arrêt demandé reste « arrêté », il ne devient pas une erreur.
    assert _service(bot, "start-stop", base)["last"]["status"] == "stopped"


@pytest.mark.parametrize("bot", ("scanner", "yield"))
def test_un_echec_reste_un_echec_apres_un_redemarrage(bot, base, monkeypatch):
    monkeypatch.setenv("FAUX_ECHEC", "1")
    seen = _service(bot, "start-wait", base)
    assert seen["last"]["status"] == "error"
    assert seen["last"]["logs"][-1].endswith("3")
    assert _service(bot, "status", base, seen["job_id"])["last"] == seen["last"]
