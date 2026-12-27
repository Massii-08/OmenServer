"""Passerelle LLM : budget réservé avant l'appel, journal illisible = API suspendue.

100 % hors ligne (client factice, dossiers temporaires).
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from backend import llm_gateway as gw
from backend.tests.test_llm_gateway import (  # noqa: F401 — env : fixture
    CREDIT_MSG, KEY, MONTH, T0, APIConnectionError, BadRequestError, Cli, Clock,
    Factory, FakeClient, _call, env, make_resp)

ROOT = Path(__file__).resolve().parents[2]
# Sonnet : 16 000 tokens de sortie réservés = 0,16 $ (+ une poussière d'entrée).
MAXI = 0.16


@pytest.fixture
def ready(env):  # noqa: F811
    env.set(gw.KEY_VAR, KEY)
    env.set("LLM_MONTHLY_BUDGET_USD", "10")
    return env


def _held(env):  # noqa: F811
    path = env.state_dir / "reservations.json"
    return json.loads(path.read_text()) if path.exists() else {}


def _put(env, **rows):  # noqa: F811
    os.makedirs(str(env.state_dir), mode=0o700, exist_ok=True)
    (env.state_dir / "reservations.json").write_text(json.dumps(rows))


def _row(cost, pid=None, expires=T0 + 100, month=MONTH, **over):
    return dict({"cost": cost, "month": month, "pid": pid or os.getpid(),
                 "expires": expires}, **over)


def _dead_pid():
    proc = subprocess.Popen([sys.executable, "-c", ""])
    proc.wait()
    return proc.pid


# --- 9 : réservation ----------------------------------------------------------------- #

def test_un_appel_simultane_ne_depasse_pas_le_solde(ready):
    ready.seed_spend(9.75)                       # reste 0,25 $ : un appel, pas deux
    inner = []

    def pendant(kw):
        inner.append(_call(Factory(FakeClient())))
        return make_resp("ok")
    outer = _call(Factory(FakeClient(pendant)))
    assert outer.backend == "api"
    assert (inner[0].backend, inner[0].fallback_reason) == ("cli", "budget_reached")
    # Régularisée au coût réel (0,003 $) : la place est rendue.
    assert _held(ready) == {}
    assert _call(Factory(FakeClient())).backend == "api"


def test_un_seul_appel_trop_cher_ne_part_pas(ready):
    ready.seed_spend(9.90)
    client, alerts = FakeClient(), []
    for _ in range(2):
        r = _call(Factory(client), notify=alerts.append)
        assert (r.backend, r.fallback_reason) == ("cli", "budget_reached")
    assert client.calls == []
    assert len([a for a in alerts if "fin du budget" in a]) == 1
    # Un appel plus petit tient encore dans le solde.
    assert _call(Factory(client), max_tokens=1000).backend == "api"


def test_le_long_prompt_compte_dans_la_reservation(ready):
    ready.seed_spend(9.75)
    client = FakeClient()
    r = gw.complete("x" * 400000, label="t", cli=Cli(), client_factory=Factory(client),
                    now=Clock())
    assert r.fallback_reason == "budget_reached" and client.calls == []


@pytest.mark.parametrize("answer", (APIConnectionError("x"), BadRequestError(CREDIT_MSG),
                                    make_resp("", stop="refusal")))
def test_la_reservation_est_levee_quoi_qu_il_arrive(ready, answer):
    seen = []

    def act(kw):
        seen.append(_held(ready))
        return answer
    _call(Factory(FakeClient(act)))
    assert len(seen[0]) == 1 and _held(ready) == {}
    assert next(iter(seen[0].values()))["cost"] == pytest.approx(MAXI, rel=0.05)


def test_reservations_abandonnees_recuperees(ready):
    ready.seed_spend(9.0)
    client = FakeClient()
    _put(ready, vivante=_row(0.95))
    assert _call(Factory(client)).fallback_reason == "budget_reached"
    for abandoned in (_row(0.95, pid=_dead_pid()), _row(0.95, expires=T0 - 1),
                      _row(0.95, month="2000-01")):
        _put(ready, x=abandoned)
        assert _call(Factory(client)).backend == "api"


def test_reservations_corrompues_repartent_de_zero(ready):
    _put(ready)
    for junk in ("{ pas du json", "[1, 2]", '{"a": 3}'):
        (ready.state_dir / "reservations.json").write_text(junk)
        assert _call(Factory(FakeClient())).backend == "api"


def test_une_ancienne_version_n_efface_pas_les_reservations(ready):
    """Une version plus ancienne réécrit state.json sans les clés qu'elle ignore."""
    ready.seed_spend(9.0)
    _put(ready, vivante=_row(0.95))
    (ready.state_dir / "state.json").write_text(json.dumps(
        {"api_blocked_until": 0.0, "blocked_reason": "", "blocked_key_fp": "", "alerts": {}}))
    assert _call(Factory(FakeClient())).fallback_reason == "budget_reached"
    st = gw.status(now=Clock())
    assert st["reserved_usd"] == pytest.approx(0.95) and st["spent_usd"] == pytest.approx(9.0)


CHILD = '''
import os, sys, time
from types import SimpleNamespace as N
sys.path.insert(0, sys.argv[1])
from backend import llm_gateway as gw
go, me = sys.argv[2], sys.argv[3]
open(go + ".pret" + me, "w").close()
while not os.path.exists(go):
    time.sleep(0.005)
class Client:
    @property
    def messages(self):
        return self
    def create(self, **kw):
        open(go + ".vol" + me, "w").close()
        while not os.path.exists(go + ".fin"):
            time.sleep(0.005)
        return N(content=[N(type="text", text="ok")], stop_reason="end_turn", _request_id=None,
                 usage=N(input_tokens=0, output_tokens=15000, cache_read_input_tokens=0,
                         cache_creation_input_tokens=0))
res = gw.complete("p", label="bot", cli=lambda: "cli", client_factory=lambda **kw: Client())
open(go + ".rendu" + me, "w").close()
print(res.backend)
'''


def test_cinq_processus_en_meme_temps_respectent_le_budget(ready, tmp_path):
    month = gw._month_of(time.time())
    ready.seed_spend(9.60, month=month)          # reste 0,40 $ : deux appels à 0,16 $
    script = tmp_path / "enfant.py"
    script.write_text(CHILD)
    go = tmp_path / "go"
    procs = [subprocess.Popen([sys.executable, str(script), str(ROOT), str(go), str(i)],
                              stdout=subprocess.PIPE, text=True) for i in range(5)]

    def wait(n, *kinds):
        limit = time.monotonic() + 90
        while sum(len(list(tmp_path.glob("go.%s*" % k))) for k in kinds) < n:
            assert time.monotonic() < limit, kinds
            time.sleep(0.01)
    try:
        wait(5, "pret")
        go.write_text("")
        wait(5, "vol", "rendu")                  # chacun en vol, ou déjà renvoyé au CLI
        (tmp_path / "go.fin").write_text("")
        out = sorted(p.communicate(timeout=60)[0].strip() for p in procs)
    finally:
        for p in procs:
            if p.poll() is None:
                p.kill()
    assert out == ["api", "api", "cli", "cli", "cli"]
    assert sum(r["cost_usd"] for r in ready.ledger(month)) == pytest.approx(9.90)
    assert _held(ready) == {}


# --- 10 : journal illisible -------------------------------------------------------------- #

def _unreadable(env):  # noqa: F811
    """Un dossier à la place du journal : illisible même pour root."""
    os.makedirs(str(env.state_dir / ("usage-%s.jsonl" % MONTH)), mode=0o700)


def test_journal_illisible_suspend_l_api(ready):
    _unreadable(ready)
    client, alerts = FakeClient(), []
    for _ in range(3):
        r = _call(Factory(client), notify=alerts.append)
        assert (r.backend, r.fallback_reason) == ("cli", "ledger_unavailable")
    assert client.calls == [] and len(alerts) == 1
    st = gw.status(now=Clock())
    assert st["ledger_readable"] is False and st["spent_usd"] is None
    assert gw.month_summary(now=Clock())["ledger_readable"] is False
    os.rmdir(str(ready.state_dir / ("usage-%s.jsonl" % MONTH)))
    assert _call(Factory(client)).backend == "api"          # réparé : reprise seule


def test_journal_illisible_en_mode_api_seul(ready):
    _unreadable(ready)
    ready.set("LLM_BACKEND", "api")
    with pytest.raises(gw.GatewayError) as err:
        _call(Factory(FakeClient()))
    assert err.value.api_reason == "ledger_unavailable"


def test_alerte_journal_dans_les_logs_une_seule_fois(ready, caplog):
    _unreadable(ready)
    for _ in range(3):
        _call(Factory(FakeClient()))
    assert caplog.text.count("impossible à vérifier") == 1


def test_reservations_illisibles_suspendent_aussi(ready):
    os.makedirs(str(ready.state_dir / "reservations.json"))
    assert _call(Factory(FakeClient())).fallback_reason == "ledger_unavailable"


def test_journal_absent_n_est_pas_une_panne(ready):
    assert _call(Factory(FakeClient())).backend == "api"
    assert gw.status(now=Clock())["ledger_readable"] is True


@pytest.mark.parametrize("everything", (False, True))
def test_une_depense_non_journalisee_reste_comptee(ready, monkeypatch, everything):
    monkeypatch.setattr(gw, "_append_ledger", lambda *a: False)
    real = gw._write_state

    def act(kw):
        if everything:                           # plus rien ne s'écrit après l'appel
            def full(*a):
                raise OSError(28, "disque plein")
            monkeypatch.setattr(gw, "_write_state", full)
        return make_resp("ok", inp=0, out=16000)
    assert _call(Factory(FakeClient(act))).backend == "api"
    monkeypatch.setattr(gw, "_write_state", real)
    later = Clock(T0 + 86400)
    assert gw.status(now=later)["spent_usd"] == pytest.approx(0.16)
    ready.set("LLM_MONTHLY_BUDGET_USD", "0.30")
    assert _call(Factory(FakeClient()), clock=later).fallback_reason == "budget_reached"


def test_append_ledger_signale_l_echec(ready):
    _unreadable(ready)
    assert gw._append_ledger(str(ready.state_dir), {"a": 1}, T0) is False


def test_une_ligne_coupee_n_avale_pas_la_depense_suivante(ready):
    """Disque plein, coupure de courant : le journal finit au milieu d'une ligne."""
    ready.seed_spend(1.0)
    with open(str(ready.state_dir / ("usage-%s.jsonl" % MONTH)), "a") as f:
        f.write('{"ts": 1, "backend": "api", "cost_')
    paid = _call(Factory(FakeClient())).cost_usd
    assert paid > 0
    assert gw.status(now=Clock())["spent_usd"] == pytest.approx(1.0 + paid)


def test_threads_du_meme_processus(ready):
    ready.seed_spend(9.60)
    gate, flying = threading.Event(), []

    def act(kw):
        flying.append(1)
        gate.wait(30)
        return make_resp("ok")
    out = []
    ts = [threading.Thread(target=lambda: out.append(
        _call(Factory(FakeClient(act))).backend)) for _ in range(5)]
    for t in ts:
        t.start()
    limit = time.monotonic() + 30
    while len(flying) + len(out) < 5 and time.monotonic() < limit:
        time.sleep(0.005)
    gate.set()
    for t in ts:
        t.join(30)
    assert sorted(out) == ["api", "api", "cli", "cli", "cli"]
