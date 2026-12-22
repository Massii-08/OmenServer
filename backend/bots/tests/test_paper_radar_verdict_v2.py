"""Radar, règle de mesure n° 2 (relecture du 22/12/2026).

Séances clôturées à l'échéance, bornes couvertes, panier assez complet, anciens
verdicts rejugés une seule fois, carnet jamais doublé. 100 % hors ligne.
"""
import calendar
import json
from datetime import datetime, timedelta

import pytest

from backend.bots.paper import radar, store
from backend.bots.tests.test_paper_radar import (  # noqa: F401 — fixtures
    _hyp, _isolate_data_dir, _llm, _no_convergence, _no_social,
    _no_telegram_channel, alice, sources)

VIDE = '{"hypotheses": []}'
# Un lundi 13:00 UTC ; l'échéance de _h() tombe le vendredi 21 août à 15:00 UTC.
NOW = datetime(2026, 8, 24, 13, 0)
BORN = datetime(2026, 8, 11, 15, 0)


def _bars(first, closes, hour=13, minute=30, every_day=False):
    """Bougies de séance à partir du jour ``first``, week-ends sautés."""
    out, day = [], first
    for close in closes:
        while not every_day and day.weekday() >= 5:
            day += timedelta(days=1)
        ts = datetime(day.year, day.month, day.day, hour, minute)
        out.append({"ts": calendar.timegm(ts.timetuple()), "close": close})
        day += timedelta(days=1)
    return out


def _h(**over):
    base = dict(created_at=BORN.isoformat(), horizon_days=10, tickers=["AAPL"])
    base.update(over)
    return _hyp(**base)


def _zeros(**over):
    return dict({"hits": 0, "misses": 0, "unclear": 0, "unmeasurable": 0}, **over)


def _run(fetch, now=NOW, llm=None):
    return radar.run_once(now=now, llm=llm or _llm(VIDE), tg_cfg={}, fetch_candles=fetch)


# --- 4 : rien d'après l'échéance --------------------------------------------- #

def test_la_seance_en_cours_a_l_echeance_ne_compte_pas():
    # 12→20 août : de 100 à 99 ; vendredi 21, ouverte avant 15:00 UTC, clôt à 106.
    bars = _bars(datetime(2026, 8, 12), [100, 100, 100, 100, 100, 100, 99, 106, 106])
    out = radar.score_hypothesis(_h(), {"AAPL": bars}, NOW)
    assert out["outcome"] == "unclear" and out["move_pct"] == pytest.approx(-1.0)


@pytest.mark.parametrize("symbol,opened,closed", [
    ("AAPL", datetime(2026, 7, 1, 13, 30), datetime(2026, 7, 1, 20, 0)),     # heure d'été
    ("AAPL", datetime(2026, 12, 1, 14, 30), datetime(2026, 12, 1, 21, 0)),   # heure d'hiver
    ("^GSPC", datetime(2026, 7, 1, 13, 30), datetime(2026, 7, 1, 20, 0)),
    ("NESN.SW", datetime(2026, 7, 1, 7, 0), datetime(2026, 7, 1, 15, 30)),
    ("^SSMI", datetime(2026, 7, 1, 7, 0), datetime(2026, 7, 1, 15, 30)),
    ("7203.T", datetime(2026, 7, 1, 0, 0), datetime(2026, 7, 1, 6, 30)),
    ("BHP.AX", datetime(2026, 6, 30, 23, 0), datetime(2026, 7, 1, 6, 12)),   # veille en UTC
    ("BTC-USD", datetime(2026, 7, 1, 0, 0), datetime(2026, 7, 2, 0, 0)),
    ("BTC-USD", datetime(2026, 7, 1, 14, 7), datetime(2026, 7, 2, 0, 0)),    # bougie en direct
    ("EURUSD=X", datetime(2026, 6, 30, 23, 0), datetime(2026, 7, 1, 23, 0)),
    ("GC=F", datetime(2026, 7, 1, 4, 0), datetime(2026, 7, 1, 21, 0)),
    ("X.INCONNU", datetime(2026, 7, 1, 8, 0), datetime(2026, 7, 2, 8, 0)),
])
def test_heure_de_cloture_par_place(symbol, opened, closed):
    assert radar._session(symbol, opened)[1] == closed


def test_chaque_place_a_indice_connait_son_heure():
    for suffix, index in radar._BENCHMARK_BY_SUFFIX.items():
        assert suffix in radar._SESSION_BY_SUFFIX
        assert radar._suffix_of(index) in radar._SESSION_BY_SUFFIX


def test_une_seance_close_juste_avant_l_echeance_compte():
    hyp = _h(created_at=datetime(2026, 8, 11, 20, 0).isoformat())     # échéance 20:00 UTC
    bars = _bars(datetime(2026, 8, 12), [100, 100, 100, 100, 100, 100, 99, 106])
    assert radar.score_hypothesis(hyp, {"AAPL": bars}, NOW)["outcome"] == "hit"


# --- 5 : deux observations, deux bornes ---------------------------------------- #

def test_une_serie_tronquee_n_est_pas_un_verdict():
    hyp = _h(created_at=(NOW - timedelta(days=95)).isoformat(), horizon_days=90,
             source="coach")
    start = NOW - timedelta(days=95)
    assert radar.score_hypothesis(hyp, {"AAPL": _bars(
        start, [100 + i for i in range(9)])}, NOW)["outcome"] == "unmeasurable"
    assert radar.score_hypothesis(hyp, {"AAPL": _bars(
        start, [100 + i for i in range(70)])}, NOW)["outcome"] == "hit"


@pytest.mark.parametrize("closes", ([100], []))
def test_une_seule_seance_n_est_pas_un_match_nul(closes):
    bars = _bars(datetime(2026, 8, 19), closes)
    assert radar.score_hypothesis(_h(), {"AAPL": bars + bars}, NOW)["outcome"] == "unmeasurable"


def test_le_debut_manquant_n_est_pas_un_prix_d_entree():
    late = _bars(datetime(2026, 8, 17), [100, 104, 108, 110])     # 12, 13 et 14 absents
    assert radar.score_hypothesis(_h(), {"AAPL": late}, NOW)["outcome"] == "unmeasurable"
    ok = _bars(datetime(2026, 8, 14), [100, 104, 106, 108, 110])  # deux absents : toléré
    assert radar.score_hypothesis(_h(), {"AAPL": ok}, NOW)["outcome"] == "hit"


def test_un_pont_de_paques_reste_mesurable():
    # Vendredi saint 3 avril et lundi 6 fermés ; échéance mardi 7 à 12:00 UTC.
    hyp = _h(created_at=datetime(2026, 3, 28, 12, 0).isoformat(), tickers=["NESN.SW"])
    bars = _bars(datetime(2026, 3, 30), [100, 101, 102, 104], hour=7, minute=0)
    out = radar.score_hypothesis(hyp, {"NESN.SW": bars}, NOW)
    assert out["outcome"] == "hit" and out["move_pct"] == pytest.approx(4.0)


def test_noel_reste_mesurable():
    # Milan fermée les 24, 25 et 26 décembre 2025 ; échéance dimanche 28.
    hyp = _h(created_at=datetime(2025, 12, 18, 12, 0).isoformat(), tickers=["ENI.MI"])
    bars = _bars(datetime(2025, 12, 19), [100, 101, 105], hour=8, minute=0)
    assert radar.score_hypothesis(hyp, {"ENI.MI": bars}, NOW)["outcome"] == "hit"


def test_la_crypto_n_a_pas_de_week_end():
    # Échéance dimanche 23 à 15:00 : une action s'arrête au vendredi, pas le bitcoin.
    born = BORN + timedelta(days=2)
    full = _bars(datetime(2026, 8, 14), [100, 101, 102, 103, 104, 105, 106, 107, 108],
                 hour=0, minute=0, every_day=True)                 # 14 → 22
    for symbol, bars, expected in (("BTC-USD", full, "hit"),
                                   ("BTC-USD", full[:-2], "unmeasurable"),
                                   ("AAPL", _bars(datetime(2026, 8, 14), [100, 101, 102, 103, 104, 105]),
                                    "hit")):
        hyp = _h(created_at=born.isoformat(), tickers=[symbol])
        assert radar.score_hypothesis(hyp, {symbol: bars}, NOW)["outcome"] == expected


def test_non_mesurable_retente_puis_definitif(sources, alice):
    radar.save_state({"hypotheses": [_h()], "stats": _zeros()})
    asked = []

    def mute(*a):
        asked.append(a)
        return []
    for i in range(3 * radar.MEASURE_RETRY_D + 6):
        _run(mute, NOW + timedelta(hours=8 * i))
    assert radar.load_state()["stats"] == _zeros(unmeasurable=1)
    assert len(asked) == 3 * radar.MEASURE_RETRY_D + 1              # borné dans le temps


def test_yahoo_revenu_a_temps_rend_le_verdict(sources, alice):
    radar.save_state({"hypotheses": [_h()], "stats": _zeros()})
    _run(lambda *a: [])
    assert radar.load_state()["stats"] == _zeros(unmeasurable=1)
    _run(lambda *a: _bars(datetime(2026, 8, 12), [100] * 6 + [110]), NOW + timedelta(days=2))
    state = radar.load_state()
    assert state["stats"] == _zeros(hits=1)
    assert state["hypotheses"][0]["rejudged_from"] == "unmeasurable"


# --- 6 : le panier ---------------------------------------------------------------- #

def test_le_seul_survivant_ne_juge_pas_le_panier():
    hyp = _h(tickers=["AAA", "BBB", "CCC"])
    up = _bars(datetime(2026, 8, 12), [100] * 6 + [109])
    down = _bars(datetime(2026, 8, 12), [100] * 6 + [92])
    assert radar.score_hypothesis(hyp, {"AAA": up, "BBB": [], "CCC": []},
                                  NOW)["outcome"] == "unmeasurable"
    out = radar.score_hypothesis(hyp, {"AAA": up, "BBB": down, "CCC": []}, NOW)
    assert out["move_pct"] == pytest.approx(0.5)
    # Un ticker que le marché ne connaît pas ne compte pas dans le panier.
    hyp["unquoted"] = ["BBB", "CCC"]
    assert radar.score_hypothesis(hyp, {"AAA": up}, NOW)["outcome"] == "hit"


def test_l_ecart_compare_chaque_titre_a_son_indice(sources, alice):
    rate = {"AAPL": 109, "NESN.SW": 106, "ENI.MI": None, "^GSPC": 108, "^SSMI": 101,
            "FTSEMIB.MI": 50}
    radar.save_state({"hypotheses": [_h(tickers=["AAPL", "NESN.SW", "ENI.MI"])],
                      "stats": _zeros()})
    asked = []

    def fetch(symbol, *a):
        asked.append(symbol)
        return ([] if rate[symbol] is None
                else _bars(datetime(2026, 8, 12), [100] * 6 + [rate[symbol]]))
    _run(fetch)
    hyp = radar.load_state()["hypotheses"][0]
    assert hyp["moves"] == {"AAPL": pytest.approx(9.0), "NESN.SW": pytest.approx(6.0)}
    assert hyp["excess_pct"] == pytest.approx(3.0)          # médiane de +1 et +5
    assert "FTSEMIB.MI" not in asked                        # l'absent n'est pas comparé


# --- anciens verdicts ---------------------------------------------------------------- #

def _old(i=0, **over):
    base = dict(id="v%02d" % i, status="scored", outcome="hit", move_pct=6.0,
                excess_pct=2.0, benchmark="^GSPC", benchmark_move_pct=4.0,
                scored_at=(NOW - timedelta(hours=1)).isoformat())
    base.update(over)
    return _h(**base)


REEL = _bars(datetime(2026, 8, 12), [100, 100, 100, 100, 100, 100, 99, 106, 106])


def test_un_ancien_verdict_est_rejuge_une_fois_et_conserve(sources, alice):
    radar.save_state({"hypotheses": [_old()], "stats": _zeros(hits=1)})
    _run(lambda *a: REEL)
    state = radar.load_state()
    hyp = state["hypotheses"][0]
    assert (hyp["outcome"], hyp["verdict_version"]) == ("unclear", 2)
    assert hyp["excess_pct"] == pytest.approx(0.0)
    assert hyp["previous_verdict"]["outcome"] == "hit"
    assert hyp["previous_verdict"]["move_pct"] == 6.0
    assert hyp["previous_verdict"]["excess_pct"] == 2.0
    assert state["stats"] == _zeros(unclear=1)
    note = store.read_note("alice", radar.NOTE_NAME)
    assert note.count("Rejugée") == 1 and "moins stricte" in note
    frozen = json.dumps(state["hypotheses"], sort_keys=True)
    asked = []
    _run(lambda *a: asked.append(a) or [], NOW + timedelta(days=1))
    after = radar.load_state()
    assert json.dumps(after["hypotheses"], sort_keys=True) == frozen and asked == []
    assert after["stats"] == state["stats"] and _count() == 1


def test_verdict_confirme_sans_note_au_carnet(sources, alice):
    radar.save_state({"hypotheses": [_old(outcome="unclear", move_pct=0.0)],
                      "stats": _zeros(unclear=1)})
    _run(lambda *a: REEL)
    assert radar.load_state()["hypotheses"][0]["verdict_version"] == 2
    assert not store.read_note("alice", radar.NOTE_NAME)


def test_ancien_verdict_garde_tant_que_yahoo_est_muet(sources, alice):
    radar.save_state({"hypotheses": [_old()], "stats": _zeros(hits=1)})

    def down(*a):
        raise OSError("panne")
    _run(down)
    assert radar.load_state()["stats"] == _zeros(hits=1)
    _run(down, NOW + timedelta(days=radar.MEASURE_RETRY_D))
    state = radar.load_state()
    assert state["stats"] == _zeros(unmeasurable=1)
    assert state["hypotheses"][0]["previous_verdict"]["outcome"] == "hit"


def test_le_rattrapage_est_etale_et_aboutit(sources, alice):
    n = 80
    radar.save_state({"hypotheses": [_old(i, tickers=["T%d" % i]) for i in range(n)],
                      "stats": _zeros(hits=n)})
    for i in range(12):
        asked = []

        def fetch(symbol, *a):
            asked.append(symbol)
            # Les premiers titres sont morts : ils ne bloquent pas les autres.
            return [] if symbol in {"T%d" % k for k in range(35)} else REEL
        _run(fetch, NOW + timedelta(hours=8 * i))
        assert len(asked) <= radar.REJUDGE_FETCHES_PER_RUN + 1      # + l'indice
        assert len(set(asked)) == len(asked)
        state = radar.load_state()
        assert sum(state["stats"].values()) == n
        by = radar.stats_by_level(state["hypotheses"])["radar"]
        assert by == state["stats"]
    assert state["stats"] == _zeros(hits=35, unclear=45)


# --- 12 : le carnet -------------------------------------------------------------------- #

class Arret(BaseException):
    """Le service est tué ici."""


def _count(user="alice"):
    return (store.read_note(user, radar.NOTE_NAME) or "").count("Rejugée")


@pytest.mark.parametrize("nth", (1, 2))
def test_arret_pendant_une_sauvegarde_une_seule_note(sources, alice, monkeypatch, nth):
    radar.save_state({"hypotheses": [_old()], "stats": _zeros(hits=1)})
    real, calls = radar.save_state, []

    def save(state):
        calls.append(1)
        if len(calls) == nth:
            raise Arret()
        real(state)
    with monkeypatch.context() as m:
        m.setattr(radar, "save_state", save)
        with pytest.raises(Arret):
            _run(lambda *a: REEL)
    _run(lambda *a: REEL, NOW + timedelta(hours=1))
    _run(lambda *a: REEL, NOW + timedelta(hours=2))
    state = radar.load_state()
    assert _count() == 1 and state["stats"] == _zeros(unclear=1)
    assert not state.get("pending_notes")


def test_note_impossible_a_ecrire_retentee(sources, alice, monkeypatch):
    radar.save_state({"hypotheses": [_old()], "stats": _zeros(hits=1)})

    def full(*a):
        raise OSError(28, "disque plein")
    with monkeypatch.context() as m:
        m.setattr(store, "append_note", full)
        _run(lambda *a: REEL)
    assert _count() == 0 and radar.load_state()["stats"] == _zeros(unclear=1)
    _run(lambda *a: REEL, NOW + timedelta(hours=1))
    assert _count() == 1 and not radar.load_state().get("pending_notes")


def test_les_verdicts_sont_sauves_avant_l_appel_au_modele(sources, alice):
    from backend.bots.tests.test_paper_radar import EVENT
    sources.events = [dict(EVENT)]
    radar.save_state({"hypotheses": [_h()], "stats": _zeros()})
    seen = []

    def llm(prompt):
        seen.append(radar.load_state()["stats"])
        return VIDE
    now = datetime(2026, 8, 24, 9, 0)
    _run(lambda *a: _bars(datetime(2026, 8, 12), [100] * 6 + [110]), now, llm)
    assert seen == [_zeros(hits=1)]
