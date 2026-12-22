"""Tests hors-ligne du coach Muscu (clé, quotas, contrat HTTP). Aucun vrai LLM."""
import os
import stat
from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import llm_gateway as gw
from backend.muscu import router as mr
from backend.muscu import store


class Clock:
    def __init__(self):
        self.t = datetime(2026, 10, 21, 12, 0, 0, tzinfo=store.TZ).timestamp()

    def __call__(self):
        return self.t


@pytest.fixture
def env(tmp_path, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(store, "DATA_DIR", tmp_path)
    monkeypatch.setattr(store, "_clock", clock)
    store.reset_state()
    calls = []

    def fake_complete(prompt, **kw):
        calls.append((prompt, kw))
        return gw.Result(text="Bien joué.", backend="api", model="m", usage={},
                         cost_usd=0.0, fallback_reason=None)

    monkeypatch.setattr(gw, "complete", fake_complete)
    app = FastAPI()
    app.include_router(mr.router)
    client = TestClient(app)
    key = store.load_key()
    return client, key, clock, calls, tmp_path


def body(n=1, last="user"):
    msgs = [{"role": "user" if i % 2 == 0 else "assistant", "content": "m%d" % i}
            for i in range(n)]
    msgs[-1]["role"] = last
    return {"system": "Tu es un coach.", "messages": msgs}


def H(key):
    return {"X-Muscu-Key": key}


def test_key_created_0600(env):
    _, key, _, _, tmp = env
    st = os.stat(str(tmp / store.KEY_FILE))
    assert stat.S_IMODE(st.st_mode) == 0o600
    assert len(key) >= 32


def test_auth_401(env):
    c, key, _, _, _ = env
    assert c.get("/api/muscu/ping").status_code == 401
    assert c.get("/api/muscu/ping", headers=H("faux")).status_code == 401
    assert c.post("/api/muscu/coach", json=body()).status_code == 401
    assert c.post("/api/muscu/coach", json=body(), headers=H("faux")).status_code == 401


def test_503_when_key_unavailable(env, monkeypatch):
    c, _, _, _, tmp = env
    monkeypatch.setattr(store, "DATA_DIR", tmp / "fichier" / "x")
    (tmp / "fichier").write_text("je suis un fichier")
    assert c.get("/api/muscu/ping", headers=H("x")).status_code == 503


def test_ping(env):
    c, key, _, _, _ = env
    r = c.get("/api/muscu/ping", headers=H(key))
    assert r.status_code == 200
    assert r.json() == {"ok": True, "remaining_today": 40}


@pytest.mark.parametrize("payload", [
    body(2, last="assistant"),
    body(31),
    {"system": "", "messages": []},
    {"system": "", "messages": [{"role": "user", "content": ""}]},
    {"system": "", "messages": [{"role": "user", "content": "x" * 4001}]},
    {"system": "x" * 20001, "messages": [{"role": "user", "content": "a"}]},
    {"system": "", "messages": [{"role": "system", "content": "a"}]},
])
def test_422(env, payload):
    c, key, _, calls, _ = env
    assert c.post("/api/muscu/coach", json=payload, headers=H(key)).status_code == 422
    assert not calls


def test_ok_and_prompt(env):
    c, key, _, calls, _ = env
    payload = {"system": "SYS", "messages": [
        {"role": "user", "content": "un"},
        {"role": "assistant", "content": "deux"},
        {"role": "user", "content": "trois"}]}
    r = c.post("/api/muscu/coach", json=payload, headers=H(key))
    assert r.status_code == 200
    j = r.json()
    assert j == {"text": "Bien joué.", "via": "api", "remaining_today": 39}
    prompt, kw = calls[0]
    assert prompt.index("un") < prompt.index("deux") < prompt.index("trois")
    assert prompt.rstrip().endswith("Utilisateur : trois")
    assert kw["system"] == "SYS" and kw["label"] == "muscu_coach"
    assert callable(kw["cli"])
    assert key not in r.text


def test_rate_limit_3s(env):
    c, key, clock, _, _ = env
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 200
    clock.t += 1
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 429
    clock.t += 3
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 200
    # le refus de débit n'a pas consommé de quota
    assert c.get("/api/muscu/ping", headers=H(key)).json()["remaining_today"] == 38


def test_daily_quota_and_reset(env):
    c, key, clock, _, _ = env
    for _ in range(40):
        clock.t += 4
        assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 200
    clock.t += 4
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 429 and "quota" in r.json()["detail"].lower()
    clock.t += 86400
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 200 and r.json()["remaining_today"] == 39


def test_usage_file_0600(env):
    c, key, _, _, tmp = env
    c.post("/api/muscu/coach", json=body(), headers=H(key))
    st = os.stat(str(tmp / store.USAGE_FILE))
    assert stat.S_IMODE(st.st_mode) == 0o600


def test_502_on_gateway_error(env, monkeypatch):
    c, key, _, _, _ = env

    def boom(*a, **k):
        raise gw.GatewayError("API: x; CLI: y")

    monkeypatch.setattr(gw, "complete", boom)
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 502
    assert key not in r.text


def test_cli_closure_uses_system_and_env(env, monkeypatch):
    from backend.bots.paper import llm as pl
    seen = {}

    def fake_cli_text(prompt, model, timeout, run, env=None):
        seen.update(prompt=prompt, env=env)
        return "ok"

    monkeypatch.setattr(pl, "_cli_text", fake_cli_text)
    monkeypatch.setattr(gw, "cli_env", lambda: {"SENTINEL": "1"})
    assert mr._cli_closure("SYS", "Utilisateur : hi")() == "ok"
    assert seen["prompt"].startswith("SYS") and seen["env"] == {"SENTINEL": "1"}


# --- Budget de temps (l'app coupe à 130 s, Cloudflare vers 100 s) -----------

@pytest.fixture
def mono(monkeypatch):
    """Horloge monotone pilotée, et CLI factice qui note le délai reçu."""
    from backend.bots.paper import llm as pl
    state = {"t": 1000.0, "timeouts": []}
    monkeypatch.setattr(mr, "_monotonic", lambda: state["t"])

    def fake_cli_text(prompt, model, timeout, run, env=None):
        state["timeouts"].append(timeout)
        return "par le CLI"

    monkeypatch.setattr(pl, "_cli_text", fake_cli_text)
    monkeypatch.setattr(gw, "cli_env", lambda: {})
    return state


def _complete_via_cli(mono, api_seconds):
    """Faux gw.complete : l'API « dure » api_seconds puis le repli est tenté."""
    def fake(prompt, **kw):
        mono["t"] += api_seconds
        try:
            text = kw["cli"]()
        except Exception:
            raise gw.GatewayError("API: timeout; CLI: x")
        return gw.Result(text=text, backend="cli", model="cli", usage={},
                         cost_usd=0.0, fallback_reason="timeout")
    return fake


@pytest.mark.parametrize("api_seconds,expected", [(0, 90), (60, 30), (80, 10)])
def test_cli_gets_only_remaining_time(env, mono, monkeypatch, api_seconds, expected):
    c, key, _, _, _ = env
    monkeypatch.setattr(gw, "complete", _complete_via_cli(mono, api_seconds))
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 200
    assert mono["timeouts"] == [expected]


@pytest.mark.parametrize("api_seconds", [80.5, 95])
def test_cli_not_started_under_10s(env, mono, monkeypatch, api_seconds):
    c, key, _, _, _ = env
    monkeypatch.setattr(gw, "complete", _complete_via_cli(mono, api_seconds))
    r = c.post("/api/muscu/coach", json=body(), headers=H(key))
    assert r.status_code == 502
    assert r.json() == {"detail": "Le coach n'a pas répondu."}
    assert mono["timeouts"] == []


def test_api_single_attempt_within_budget(env, monkeypatch):
    c, key, _, calls, _ = env
    c.post("/api/muscu/coach", json=body(), headers=H(key))
    kw = calls[0][1]
    assert kw["timeout"] <= mr.BUDGET_S - mr.MIN_CLI_S
    seen = {}
    monkeypatch.setattr(gw, "_default_client_factory", lambda **k: seen.update(k))
    kw["client_factory"](api_key="k", timeout=kw["timeout"], max_retries=1)
    assert seen == {"api_key": "k", "timeout": kw["timeout"], "max_retries": 0}


def test_real_gateway_api_timeout_then_cli_within_budget(tmp_path, mono, monkeypatch):
    """Vraie passerelle, faux client API : un seul essai, puis le temps restant."""
    monkeypatch.setattr(store, "DATA_DIR", tmp_path)
    store.reset_state()
    monkeypatch.setenv("LLM_GATEWAY_ENV_FILE", str(tmp_path / "absent.env"))
    monkeypatch.setenv("LLM_GATEWAY_STATE_DIR", str(tmp_path / "gw"))
    monkeypatch.setenv("LLM_GATEWAY_API_KEY", "cle-factice")
    monkeypatch.setenv("LLM_BACKEND", "auto")
    attempts = []

    def factory(*, api_key, timeout, max_retries):
        attempts.append((timeout, max_retries))

        class Messages:
            def create(self, **kw):
                mono["t"] += timeout
                raise TimeoutError("trop long")

        class Client:
            messages = Messages()

        return Client()

    monkeypatch.setattr(gw, "_default_client_factory", factory)
    app = FastAPI()
    app.include_router(mr.router)
    r = TestClient(app).post("/api/muscu/coach", json=body(), headers=H(store.load_key()))
    assert r.status_code == 200 and r.json()["via"] == "cli"
    assert attempts == [(mr.API_TIMEOUT_S, 0)]
    assert mono["timeouts"] == [int(mr.BUDGET_S - mr.API_TIMEOUT_S)]


# --- Quota rendu quand l'échec vient de nous --------------------------------

def _remaining(c, key):
    return c.get("/api/muscu/ping", headers=H(key)).json()["remaining_today"]


def _fail_with(monkeypatch, exc):
    def boom(*a, **k):
        raise exc
    monkeypatch.setattr(gw, "complete", boom)


@pytest.mark.parametrize("exc,status", [(gw.GatewayError("x"), 502),
                                        (ValueError("inattendu"), 500)])
def test_failure_refunds_quota_but_keeps_interval(env, monkeypatch, exc, status):
    c, key, clock, _, _ = env
    c = TestClient(c.app, raise_server_exceptions=False)
    _fail_with(monkeypatch, exc)
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == status
    assert _remaining(c, key) == 40
    clock.t += 1
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 429


def test_refunds_capped_per_day_and_persisted(env, monkeypatch):
    c, key, clock, _, _ = env
    _fail_with(monkeypatch, gw.GatewayError("panne"))
    codes = []
    for _ in range(70):
        clock.t += 4
        codes.append(c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code)
        store.reset_state()   # un redémarrage ne remet pas le plafond à zéro
    assert codes.count(502) == store.DAILY_LIMIT + store.MAX_REFUNDS == 60
    assert codes[60:] == [429] * 10
    clock.t += 86400
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 502
    assert _remaining(c, key) == 40


def test_refund_edge_cases(env):
    _, _, clock, _, _ = env
    day = store.today()
    store.refund(day)
    assert store.remaining_today() == 40          # jamais sous 0 consommé
    assert store.reserve()[0]
    clock.t += 86400
    assert store.reserve()[0]
    store.refund(day)                             # jour changé : sans effet
    assert store.remaining_today() == 39


def test_refund_write_error_keeps_502(env, monkeypatch):
    c, key, _, _, _ = env

    def boom(*a, **k):
        def fail(*a, **k):
            raise OSError("disque plein")
        monkeypatch.setattr(store, "_write_used", fail)
        raise gw.GatewayError("x")

    monkeypatch.setattr(gw, "complete", boom)
    assert c.post("/api/muscu/coach", json=body(), headers=H(key)).status_code == 502
