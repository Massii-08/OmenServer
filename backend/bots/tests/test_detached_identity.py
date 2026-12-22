"""Travaux détachés : identité écrite, arrêt sûr, dossiers protégés (22/12/2026)."""
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import psutil
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth.utils import get_current_user
from backend.bots import (bot_process, detached_run, harvester_router, market_router,
                          scanner_router, yield_router)

SLEEP = "import time; time.sleep(120)"
ADMIN = SimpleNamespace(id=1, username="chef", is_admin=True, role="admin")
ANNA = SimpleNamespace(id=2, username="anna", is_admin=False, role="money")
BOB = SimpleNamespace(id=3, username="bob", is_admin=False, role="money")


def wait_for(cond, timeout=30):
    end = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > end:
            return False
        time.sleep(0.02)
    return True


@pytest.fixture
def run_dir(tmp_path):
    d = tmp_path / "abcdef12"
    d.mkdir()
    yield d
    for p in psutil.process_iter(["cmdline"]):
        if str(tmp_path) in " ".join(p.info["cmdline"] or []):
            p.kill()


def _launch(run_dir, code=SLEEP):
    return detached_run.launch(run_dir, [sys.executable, "-c", code, str(run_dir)],
                               cwd=str(run_dir), env=dict(os.environ))


# --- écriture ------------------------------------------------------------------

@pytest.mark.parametrize("write,read", [
    (lambda d, s: detached_run.save_state(d, s), lambda d: d / "job.json"),
    (lambda d, s: bot_process._write_state(1, s), lambda d: bot_process._state_path(1)),
])
def test_ecritures_simultanees_jamais_melangees(run_dir, monkeypatch, caplog, write, read):
    monkeypatch.setattr(bot_process, "BOTS_DIR", run_dir)
    errors, barrier = [], threading.Barrier(8)

    def loop(n):
        barrier.wait()
        try:
            for _ in range(60):
                write(run_dir, {"n": n, "x": str(n) * (2000 * n + 1)})
                state = json.loads(read(run_dir).read_text(encoding="utf-8"))
                assert set(state["x"]) == {str(state["n"])}
        except Exception as e:  # noqa: BLE001
            errors.append(e)
    threads = [threading.Thread(target=loop, args=(n,)) for n in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert errors == [] and "non enregistré" not in caplog.text
    assert not [p for p in run_dir.rglob("*") if p.name.endswith(".tmp")]


def test_pid_impossible_a_ecrire_rien_ne_continue_dans_l_ombre(run_dir, monkeypatch):
    seen = []
    real_popen, real_write = subprocess.Popen, detached_run._write_atomic
    monkeypatch.setattr(detached_run.subprocess, "Popen",
                        lambda *a, **k: seen.append(real_popen(*a, **k)) or seen[-1])

    def write(path, text):
        if path.name.startswith("pid"):
            raise OSError(28, "disque plein")
        real_write(path, text)
    monkeypatch.setattr(detached_run, "_write_atomic", write)
    with pytest.raises(OSError):
        _launch(run_dir)
    assert wait_for(lambda: seen[0].poll() is not None)
    assert detached_run.live_pid(run_dir) is None


def test_disque_plein_avant_le_depart_rien_n_est_lance(run_dir, monkeypatch):
    monkeypatch.setattr(detached_run.subprocess, "Popen",
                        lambda *a, **k: pytest.fail("lancé sans trace"))

    def full(path, text):
        raise OSError(28, "disque plein")
    monkeypatch.setattr(detached_run, "_write_atomic", full)
    with pytest.raises(OSError):
        _launch(run_dir)


def test_un_dossier_occupe_ne_se_relance_pas(run_dir):
    proc = _launch(run_dir)
    with pytest.raises(detached_run.StillRunning):
        _launch(run_dir)
    assert detached_run.live_pid(run_dir) == proc.pid
    assert detached_run.stop(run_dir) is True


# --- arrêt ---------------------------------------------------------------------

def test_pid_recycle_entre_la_verification_et_le_signal(run_dir, monkeypatch):
    stranger = subprocess.Popen([sys.executable, "-c", SLEEP], start_new_session=True)
    try:
        (run_dir / "pid").write_text(str(stranger.pid), encoding="utf-8")
        (run_dir / "pid.start").write_text("%d ancien" % stranger.pid, encoding="utf-8")
        real, answers = bot_process._start_token, ["ancien"]
        # Première vérification : encore notre travail ; ensuite, son pid est repris.
        monkeypatch.setattr(bot_process, "_start_token",
                            lambda pid: answers.pop() if answers else real(pid))
        assert detached_run.stop(run_dir) is False
        time.sleep(0.2)
        assert stranger.poll() is None
    finally:
        stranger.kill()
        stranger.wait()


def test_pid_perdu_le_travail_est_quand_meme_arrete(run_dir):
    proc = _launch(run_dir)
    (run_dir / "pid").unlink()
    assert detached_run.stop(run_dir) is True
    assert proc.poll() is not None


def test_deja_fini_et_etat_inconnu_ne_se_confondent_pas(run_dir, monkeypatch):
    proc = _launch(run_dir, "pass")
    assert wait_for(lambda: proc.poll() is not None)
    assert detached_run.stop(run_dir) is False and not detached_run.is_active(run_dir)
    # Pid vivant, sans empreinte, dont la commande est illisible : on ne sait pas.
    (run_dir / "pid").write_text(str(os.getpid()), encoding="utf-8")

    def denied(self):
        raise psutil.AccessDenied(self.pid)
    monkeypatch.setattr(psutil.Process, "cmdline", denied)
    with pytest.raises(detached_run.IdentityUnknown):
        detached_run.stop(run_dir)
    assert detached_run.is_active(run_dir)


def _leader(alive=True):
    return SimpleNamespace(pid=4242, is_running=lambda: alive)


def test_pidfd_signal_de_groupe_sans_passer_par_le_pid(monkeypatch):
    sent = []
    monkeypatch.setattr(signal, "pidfd_send_signal", lambda *a: sent.append(a), raising=False)
    monkeypatch.setattr(os, "killpg", lambda *a: pytest.fail("killpg inutile"))
    bot_process._signal_group(_leader(), 9, signal.SIGTERM)
    assert sent == [(9, signal.SIGTERM, None, 4)]


@pytest.mark.parametrize("gone", (True, False))
def test_pidfd_noyau_sans_signal_de_groupe(monkeypatch, gone):
    killed = []

    def send(fd, sig, *rest):
        if rest:
            raise OSError(22, "EINVAL")
        if gone:
            raise ProcessLookupError()
    monkeypatch.setattr(signal, "pidfd_send_signal", send, raising=False)
    monkeypatch.setattr(os, "killpg", lambda *a: killed.append(a))
    if gone:
        with pytest.raises(ProcessLookupError):
            bot_process._signal_group(_leader(), 9, signal.SIGTERM)
        assert killed == []
    else:
        bot_process._signal_group(_leader(), 9, signal.SIGTERM)
        assert killed == [(4242, signal.SIGTERM)]


def test_sans_pidfd_un_pid_recycle_n_est_pas_signale(monkeypatch):
    monkeypatch.setattr(os, "killpg", lambda *a: pytest.fail("étranger signalé"))
    with pytest.raises(ProcessLookupError):
        bot_process._signal_group(_leader(alive=False), None, signal.SIGTERM)


# --- routeurs ------------------------------------------------------------------

@pytest.fixture
def api(tmp_path, monkeypatch):
    runs = tmp_path / "runs"
    runs.mkdir()
    monkeypatch.setattr(scanner_router, "OUTPUTS_DIR", runs)
    monkeypatch.setattr(yield_router, "UPLOADS_DIR", runs)
    monkeypatch.setattr(market_router, "MARKET_RUNS_DIR", runs)
    monkeypatch.setattr(harvester_router, "HARVESTER_RUNS_DIR", runs)
    monkeypatch.setattr(scanner_router, "_scanner_jobs", {})
    monkeypatch.setattr(yield_router, "_yield_jobs", {})
    monkeypatch.setattr(harvester_router, "_harvester_jobs", {})
    app = FastAPI()
    for r in (scanner_router, yield_router, market_router, harvester_router):
        app.include_router(r.router)
    client = TestClient(app)

    def as_(user):
        app.dependency_overrides[get_current_user] = lambda: user
        return client
    yield SimpleNamespace(as_=as_, runs=runs)
    for p in psutil.process_iter(["cmdline"]):
        if str(tmp_path) in " ".join(p.info["cmdline"] or []):
            p.kill()


def _job(runs, job_id, **state):
    d = runs / job_id
    d.mkdir()
    (d / "in.xlsx").write_bytes(b"PK")
    if state:
        base = {"status": "completed", "input_path": str(d / "in.xlsx"),
                "output_path": str(d / "in.xlsx"), "filename": "in.xlsx",
                "bonds_count": 1, "criteria": {}, "created_at": "2099-01-01T00:00:00"}
        (d / "job.json").write_text(json.dumps(dict(base, **state)), encoding="utf-8")
    return d


@pytest.mark.parametrize("bot", ("scanner", "yield"))
def test_chacun_ne_voit_que_ses_travaux(api, bot):
    _job(api.runs, "aaaa0001", owner_id=ANNA.id, user="anna")
    _job(api.runs, "bbbb0002", owner_id=BOB.id, user="bob")
    _job(api.runs, "cccc0003", status="completed")              # sans propriétaire
    url = "/api/bots/%s/" % bot
    for user, visible in ((ANNA, "aaaa0001"), (BOB, "bbbb0002"),
                          (ADMIN, "aaaa0001 bbbb0002 cccc0003")):
        c = api.as_(user)
        for job_id in ("aaaa0001", "bbbb0002", "cccc0003"):
            expected = 200 if job_id in visible else 404
            assert c.get(url + "status/" + job_id).status_code == expected
            assert c.get(url + "download/" + job_id).status_code == expected
            if expected == 404:
                unknown = c.post(url + "stop/inconnu")
                hidden = c.post(url + "stop/" + job_id)
                assert (hidden.status_code, hidden.json()) == (404, unknown.json())
                if bot == "yield":
                    assert c.delete(url + "job/" + job_id).status_code == 404
                    assert c.post(url + "run/" + job_id, json={}).status_code == 404
        active = c.get(url + "active").json()
        assert active["job_id"] in visible
    stranger = SimpleNamespace(id=9, username="zoe", is_admin=False, role="money")
    assert api.as_(stranger).get(url + "active").json() == {"found": False}
    assert (api.runs / "bbbb0002").is_dir()


def test_un_ancien_scan_sur_disque_n_est_pas_une_porte_derobee(api, monkeypatch):
    monkeypatch.setattr(scanner_router, "_RESTORE_MAX", 1)
    _job(api.runs, "aaaa0001", owner_id=ANNA.id, created_at="2020-01-01")
    _job(api.runs, "bbbb0002", owner_id=BOB.id)
    _job(api.runs, "dddd0004")                                   # sans job.json
    url = "/api/bots/scanner/download/"
    assert api.as_(ANNA).get(url + "aaaa0001").status_code == 200
    for user, job_id in ((BOB, "aaaa0001"), (ANNA, "dddd0004")):
        assert api.as_(user).get(url + job_id).status_code == 404
    assert api.as_(ADMIN).get(url + "dddd0004").status_code == 200
    (api.runs.parent / "hors.xlsx").write_bytes(b"PK")
    assert api.as_(ADMIN).get(url + "%2e%2e").status_code == 404


def test_le_proprietaire_est_note_au_lancement(api, monkeypatch, tmp_path):
    bot = tmp_path / "moteur"
    bot.mkdir()
    (bot / "main.py").write_text("print('RIEPILOGO')", encoding="utf-8")
    monkeypatch.setattr(scanner_router, "SCANNER_BOT_DIR", bot)
    monkeypatch.setattr(yield_router, "YIELD_BOT_DIR", bot)
    c = api.as_(ANNA)
    scan = c.post("/api/bots/scanner/run", json={}).json()["job_id"]
    up = c.post("/api/bots/yield/upload", files={"file": ("a.xlsx", b"PK")}).json()["job_id"]
    assert c.post("/api/bots/yield/run/" + up, json={}).status_code == 200
    for job_id in (scan, up):
        state = json.loads((api.runs / job_id / "job.json").read_text(encoding="utf-8"))
        assert state["owner_id"] == ANNA.id
    assert wait_for(lambda: c.get("/api/bots/scanner/status/" + scan).json()["status"] == "completed")
    assert wait_for(lambda: c.get("/api/bots/yield/status/" + up).json()["status"] == "completed")
    assert api.as_(BOB).get("/api/bots/scanner/status/" + scan).status_code == 404


def _running(api, bot):
    """Un travail vivant dont on a perdu le pid."""
    job_id = "abcdef0123456789abcdef0123456789"
    d = _job(api.runs, job_id, status="running", owner_id=ANNA.id)
    (d / "config.json").write_text(json.dumps(
        {"url": "https://example.com", "feed_key": "k", "recipe": {"item_selector": "div", "fields": {}}, "plan": {}}),
        encoding="utf-8")
    proc = subprocess.Popen([sys.executable, "-c", SLEEP, str(d)], start_new_session=True)
    (d / "pid").write_text(str(proc.pid), encoding="utf-8")
    assert wait_for(lambda: detached_run.live_pid(d) == proc.pid)
    threading.Thread(target=proc.wait, daemon=True).start()
    c = api.as_(ADMIN)
    assert c.get("/api/bots/%s/status/%s" % (bot, job_id)).json()["status"] == "running"
    return c, d, proc, job_id


@pytest.mark.parametrize("bot", ("scanner", "yield", "market", "harvester"))
def test_arret_non_confirme_ne_repond_jamais_arrete(api, bot, monkeypatch):
    c, d, proc, job_id = _running(api, bot)
    url = "/api/bots/%s/" % bot
    with monkeypatch.context() as m:
        def denied(self):
            raise psutil.AccessDenied(self.pid)
        m.setattr(psutil.Process, "cmdline", denied)
        r = c.post(url + "stop/" + job_id)
        assert r.status_code == 500 and "stopped" not in r.text
        assert c.get(url + "status/" + job_id).json()["status"] == "running"
        if bot == "yield":
            assert c.delete(url + "job/" + job_id).status_code == 500
        if bot == "market":
            assert market_router.purge_old_runs(max_age_days=-1) == []
        assert proc.poll() is None and d.is_dir()
    # Le doute levé, l'arrêt aboutit.
    assert c.post(url + "stop/" + job_id).status_code == 200
    assert wait_for(lambda: proc.poll() is not None)
    assert c.get(url + "status/" + job_id).json()["status"] == "stopped"
    if bot == "yield":
        assert c.delete(url + "job/" + job_id).status_code == 200 and not d.exists()


def test_supprimer_un_travail_au_pid_perdu_l_arrete_d_abord(api):
    c, d, proc, job_id = _running(api, "yield")
    (d / "pid").unlink()
    assert c.delete("/api/bots/yield/job/" + job_id).status_code == 200
    assert wait_for(lambda: proc.poll() is not None) and not d.exists()


def test_arreter_un_scan_qui_vient_de_finir_garde_son_resultat(api, monkeypatch):
    _job(api.runs, "aaaa0001", owner_id=ANNA.id)
    (api.runs / "aaaa0001" / "run.log").write_text("RIEPILOGO SCANSIONE\n", encoding="utf-8")
    c = api.as_(ANNA)
    c.get("/api/bots/scanner/active")
    job = scanner_router._scanner_jobs["aaaa0001"]
    job["status"] = "running"            # le suivi n'a pas encore vu la fin
    assert c.post("/api/bots/scanner/stop/aaaa0001").json()["status"] == "completed"
    assert c.get("/api/bots/scanner/download/aaaa0001").status_code == 200


# --- bots génériques -------------------------------------------------------------

def test_bot_dont_le_service_est_mort_au_lancement(run_dir, monkeypatch):
    monkeypatch.setattr(bot_process, "BOTS_DIR", run_dir)
    (run_dir / "b.py").write_text(SLEEP, encoding="utf-8")
    bot = SimpleNamespace(id=1, pid=None, last_run=None, script_path="b.py", status="running",
                          name="b")
    proc = bot_process._spawn(run_dir / "b.py", run_dir / "b.log", "l1")
    bot_process._write_state(1, {"launch_id": "l1", "restarts": []})   # pid jamais noté
    assert bot_process.live_pid(bot) == proc.pid
    assert bot_process._read_state(1)["pid"] == proc.pid
    bot_process.stop(bot, SimpleNamespace(commit=lambda: None, refresh=lambda b: None))
    assert proc.wait(timeout=30) is not None


def test_excel_du_yield_bot_ecrit_d_un_coup(tmp_path):
    """Dans un interpréteur à part : ses paquets portent les mêmes noms que
    ceux du Bond Scanner."""
    code = '''
import sys, pathlib, openpyxl
from excel.processor import BondExcelProcessor
src = pathlib.Path(sys.argv[1]) / "l.xlsx"
openpyxl.Workbook().save(src)
p = BondExcelProcessor(str(src))
real = openpyxl.Workbook.save
def cut(self, path):
    real(self, path)
    with open(path, "r+b") as f: f.truncate(300)
openpyxl.Workbook.save = cut
try: p.save()
except Exception as e: print("REFUS")
openpyxl.Workbook.save = real
print(sorted(x.name for x in src.parent.iterdir()))
openpyxl.load_workbook(p.save())
print("OK")
'''
    root = Path(__file__).resolve().parents[3] / "yield-bot"
    r = subprocess.run([sys.executable, "-c", code, str(tmp_path)], cwd=str(root),
                       capture_output=True, text=True, timeout=120)
    assert r.stdout.splitlines()[-3:] == ["REFUS", "['l.xlsx']", "OK"], r.stdout + r.stderr
