"""Audit du 22/12/2026 — le radar et le coach se MESURENT honnêtement.

Trois blocs, 100 % hors ligne :
  A. radar : la plage de bougies couvre l'horizon (120 j), « non mesurable »
     n'est pas « indécis », rejugement unique des indécises faute de données ;
  B. radar : une réponse illisible du modèle est une ERREUR, pas « aucune idée » ;
  C. coach : le seuil d'entrée se règle sur la bonne source, la borne basse de
     Wilson et l'écart au marché.
"""
import json
from datetime import timedelta

import pytest

from backend.bots.paper import coach_trader, convergence, radar
from backend.bots.tests.test_paper_radar import (  # noqa: F401 — fixtures
    EVENT, NOW, _candles, _hyp, _isolate_data_dir, _llm, _no_convergence,
    _no_social, _no_telegram_channel, alice, sources)

RANGE_DAYS = {"3mo": 91, "6mo": 182, "1y": 365, "2y": 730, "5y": 1826}
VIDE = '{"hypotheses": []}'


def _zeros(**over):
    base = {"hits": 0, "misses": 0, "unclear": 0, "unmeasurable": 0}
    base.update(over)
    return base


def _yahoo(rate_by_symbol, asked=None):
    """Un Yahoo honnête : ne rend QUE la plage demandée. ``rate`` = points par
    jour, linéaire depuis il y a 5 ans."""
    def fetch(symbol, range_, interval):
        if asked is not None:
            asked.append((symbol, range_))
        rate = rate_by_symbol.get(symbol)
        if rate is None:
            return []
        days = RANGE_DAYS[range_]
        first = 1826 - days
        return _candles(NOW - timedelta(days=days),
                        [100.0 + rate * (first + i) for i in range(days + 1)])
    return fetch


def _longue(**over):
    base = dict(source="coach", horizon_days=120, risk_level="speculatif",
                created_at=(NOW - timedelta(days=121)).isoformat())
    base.update(over)
    return _hyp(**base)


# =========================================================================== #
# A — la plage de bougies, le non-mesurable, le rejugement
# =========================================================================== #

@pytest.mark.parametrize("age,horizon,expected", [
    (10, 5, "3mo"), (80, 75, "3mo"), (97, 90, "6mo"), (121, 120, "6mo"),
    (200, 120, "1y"), (400, 120, "2y"), (5000, 120, "5y"),
])
def test_la_plage_couvre_toujours_la_naissance(age, horizon, expected):
    hyp = _hyp(source="coach", horizon_days=horizon,
               created_at=(NOW - timedelta(days=age)).isoformat())
    assert radar.score_range_for(hyp, NOW) == expected


def test_une_idee_a_120_jours_recoit_un_vrai_verdict(sources, alice):
    radar.save_state({"hypotheses": [_longue()], "stats": _zeros()})
    radar.run_once(now=NOW, llm=_llm(VIDE), tg_cfg={},
                   fetch_candles=_yahoo({"NESN.SW": 0.5}))
    state = radar.load_state()
    assert state["hypotheses"][0]["outcome"] == "hit"
    assert state["stats"] == _zeros(hits=1)


def test_non_mesurable_n_est_pas_indecis():
    vide = radar.score_hypothesis(_hyp(), {"NESN.SW": []}, NOW)
    assert vide["outcome"] == "unmeasurable" and vide["move_pct"] is None
    plat = radar.score_hypothesis(_hyp(), {"NESN.SW": _candles(
        NOW - timedelta(days=10), [100.0, 101.0])}, NOW)
    assert plat["outcome"] == "unclear"


def test_sans_date_de_naissance_on_n_invente_pas_un_mouvement():
    out = radar.score_hypothesis(_hyp(created_at="???"), {"NESN.SW": _candles(
        NOW - timedelta(days=10), [100.0, 150.0])}, NOW)
    assert out["outcome"] == "unmeasurable"


def test_le_non_mesurable_a_son_compteur_partout():
    hyps = [_hyp(status="scored", outcome="unmeasurable"),
            _hyp(status="scored", outcome="unclear")]
    assert radar.stats_by_level(hyps)["radar"] == _zeros(unclear=1,
                                                         unmeasurable=1)
    stats = _zeros(hits=1, unmeasurable=4)
    assert "4 non mesurables" in radar._stats_line(stats)
    assert radar._stats_line(stats) == convergence._stats_line(stats)
    assert "non mesurable" in radar.format_outcome_note(hyps[0]).splitlines()[0]


def _passees():
    """Une longue indécise à tort d'avant le correctif, puis une vraie indécise,
    un juste et un faux déjà jugés par la règle en cours (intouchables)."""
    vieux = dict(status="scored",
                 scored_at=(NOW - timedelta(days=1)).isoformat(),
                 verdict_version=radar.VERDICT_VERSION)
    return {"hypotheses": [
        _longue(id="tort", outcome="unclear", **dict(vieux, verdict_version=1)),
        _longue(id="plate", outcome="unclear", move_pct=0.4, **vieux),
        _longue(id="juste", outcome="hit", direction="down", **vieux),
        _longue(id="faux", outcome="miss", **vieux),
    ], "stats": _zeros(hits=1, misses=1, unclear=2)}


def test_rejugement_corrige_l_indecise_a_tort_et_rien_d_autre():
    state = _passees()
    avant = json.loads(json.dumps(state["hypotheses"][1:]))
    out = radar.rejudge_unmeasured(state, _yahoo({"NESN.SW": 0.5}), NOW)
    tort = state["hypotheses"][0]
    assert tort["outcome"] == "hit" and tort["rejudged_from"] == "unclear"
    assert tort["rejudged_at"] == NOW.isoformat()
    assert state["hypotheses"][1:] == avant
    assert state["stats"] == _zeros(hits=2, misses=1, unclear=1)
    assert out["rejudged"] == 1


def test_rejugement_unique_et_idempotent():
    state = _passees()
    radar.rejudge_unmeasured(state, _yahoo({"NESN.SW": 0.5}), NOW)
    fige = json.dumps(state, sort_keys=True)
    asked = []
    radar.rejudge_unmeasured(state, _yahoo({"NESN.SW": -0.5}, asked),
                             NOW + timedelta(days=2))
    assert json.dumps(state, sort_keys=True) == fige and asked == []


def test_rejugement_sans_donnees_devient_non_mesurable_puis_s_arrete():
    state = _passees()
    asked = []
    passages = 3 * radar.MEASURE_RETRY_D             # trois par jour
    for i in range(passages + 9):
        radar.rejudge_unmeasured(state, _yahoo({}, asked),
                                 NOW + timedelta(hours=8 * i))
        if i < passages:
            assert state["hypotheses"][0]["outcome"] == "unclear"
    assert state["hypotheses"][0]["outcome"] == "unmeasurable"
    assert state["stats"] == _zeros(hits=1, misses=1, unclear=1, unmeasurable=1)
    assert len(asked) == passages + 1


def test_le_rejugement_passe_par_le_cycle_normal(sources, alice):
    radar.save_state(_passees())
    radar.run_once(now=NOW, llm=_llm(VIDE), tg_cfg={},
                   fetch_candles=_yahoo({"NESN.SW": 0.5}))
    assert radar.load_state()["stats"] == _zeros(hits=2, misses=1, unclear=1)


# --- l'écart au marché ---------------------------------------------------- #

@pytest.mark.parametrize("ticker,expected", [
    ("AAPL", "^GSPC"), ("BRK-B", "^GSPC"), ("NESN.SW", "^SSMI"),
    ("GLE.PA", "^FCHI"), ("ENI.MI", "FTSEMIB.MI"), ("VOLV-B.ST", "^STOXX"),
    ("BTC-USD", None), ("EURUSD=X", None), ("GC=F", None), ("^GSPC", None),
    ("X.INCONNU", None), ("", None),
])
def test_indice_de_reference(ticker, expected):
    assert radar.benchmark_for(ticker) == expected


def test_le_verdict_porte_son_ecart_a_l_indice(sources, alice):
    radar.save_state({"hypotheses": [_longue()], "stats": _zeros()})
    radar.run_once(now=NOW, llm=_llm(VIDE), tg_cfg={},
                   fetch_candles=_yahoo({"NESN.SW": 0.5, "^SSMI": 0.5}))
    hyp = radar.load_state()["hypotheses"][0]
    assert hyp["outcome"] == "hit"                  # la hausse est réelle...
    assert hyp["benchmark"] == "^SSMI"
    assert hyp["excess_pct"] == pytest.approx(0.0)  # ... mais c'est le marché


def test_l_ecart_des_verdicts_passes_est_complete_sans_toucher_au_verdict(
        sources, alice):
    hyp = _hyp(status="scored", outcome="miss", move_pct=-4.0,
               moves={"NESN.SW": -4.0}, verdict_version=radar.VERDICT_VERSION)
    radar.save_state({"hypotheses": [hyp], "stats": _zeros(misses=1)})
    asked = []
    for _ in range(2):
        radar.run_once(now=NOW, llm=_llm(VIDE), tg_cfg={},
                       fetch_candles=_yahoo({"^SSMI": 0.0}, asked))
    after = radar.load_state()["hypotheses"][0]
    assert (after["outcome"], after["move_pct"]) == ("miss", -4.0)
    assert after["excess_pct"] == pytest.approx(-4.0)
    assert asked == [("^SSMI", "3mo")]              # une seule lecture


def test_indice_muet_abandonne_apres_quelques_essais(sources, alice):
    radar.save_state({"hypotheses": [_hyp(status="scored", outcome="hit",
                                          move_pct=5.0, moves={"NESN.SW": 5.0},
                                          verdict_version=radar.VERDICT_VERSION)],
                      "stats": _zeros(hits=1)})
    asked = []
    for _ in range(6):
        radar.run_once(now=NOW, llm=_llm(VIDE), tg_cfg={},
                       fetch_candles=_yahoo({}, asked))
    hyp = radar.load_state()["hypotheses"][0]
    assert hyp["outcome"] == "hit" and hyp["excess_pct"] is None
    assert len(asked) == radar.MEASURE_MAX_TRIES


# =========================================================================== #
# B — une réponse illisible n'est pas « aucune idée »
# =========================================================================== #

@pytest.mark.parametrize("raw", [
    None, "", "désolé, je ne peux pas", '{"hypotheses": [', "[1, 2]",
    '{"autre": 1}', '{"hypotheses": "rien"}', '{"hypotheses": [{"thesis": ""}]}',
])
def test_reponse_illisible_comptee_en_erreur(sources, alice, caplog, raw):
    sources.events = [EVENT]
    calls = []
    with caplog.at_level("WARNING", logger="omenserver"):
        out = radar.run_once(now=NOW, tg_cfg={}, fetch_candles=lambda *a: [],
                             llm=lambda p: calls.append(p) or raw)
    assert out["errors"] == 1 and out["unreadable"] == 1
    assert out["generated"] == 0
    last = radar.recent()["last_generation"]
    assert last["status"] == "unreadable" and last["unreadable_total"] == 1
    assert "illisible" in caplog.text
    assert len(calls) == 1                          # aucune relance payante


def test_reponse_vide_legitime_n_est_pas_une_erreur(sources, alice):
    sources.events = [EVENT]
    out = radar.run_once(now=NOW, tg_cfg={}, llm=_llm(VIDE),
                         fetch_candles=lambda *a: [])
    assert out["errors"] == 0 and out["unreadable"] == 0
    assert radar.recent()["last_generation"]["status"] == "empty"


def test_modele_en_panne_se_lit_aussi_dans_l_etat(sources, alice):
    sources.events = [EVENT]

    def boom(prompt):
        raise RuntimeError("muet")
    radar.run_once(now=NOW, tg_cfg={}, llm=boom, fetch_candles=lambda *a: [])
    assert radar.recent()["last_generation"]["status"] == "llm_error"


# =========================================================================== #
# C — le seuil d'entrée du coach
# =========================================================================== #

def _notees(direction, hits, misses, excess=None, source=None, start=0):
    """``hits`` justes et ``misses`` fausses, entrelacées dans le temps.
    ``excess`` : l'écart au marché DANS LE SENS du pari pour les justes ; les
    fausses sont toujours battues par le marché."""
    total = hits + misses
    sign = -1.0 if direction == "down" else 1.0
    out = []
    for i in range(total):
        hit = (i + 1) * hits // total > i * hits // total
        row = {"id": "%s%d" % (direction, i), "direction": direction,
               "outcome": "hit" if hit else "miss", "status": "scored",
               "created_at": (NOW - timedelta(hours=start + i)).isoformat()}
        if excess is not None:
            row["excess_pct"] = sign * (excess if hit else -abs(excess))
        if source:
            row["source"] = source
        out.append(row)
    return out


def _seuil(hyps, direction, source=None):
    hyp = {"direction": direction, "source": source}
    action = "short" if direction == "down" else "buy"
    return coach_trader.required_net_rr(
        coach_trader.radar_record_for(hyp, hyps, action))


def test_wilson():
    assert coach_trader.wilson_low(0, 0) == 0.0
    assert coach_trader.wilson_low(10, 15) == pytest.approx(0.417, abs=1e-3)
    assert coach_trader.wilson_low(24, 29) == pytest.approx(0.654, abs=1e-2)


@pytest.mark.parametrize("direction", ["up", "down"])
def test_dix_sur_quinze_ne_prouve_plus_rien(direction):
    assert _seuil(_notees(direction, 10, 5, 2.0), direction) == 1.5
    assert _seuil(_notees(direction, 13, 2, 2.0), direction) == 1.0


def test_un_radar_qui_ne_fait_que_suivre_le_marche_ne_prouve_rien():
    assert _seuil(_notees("down", 25, 5, -1.0), "down") == 1.5
    assert _seuil(_notees("down", 25, 5, 2.0), "down") == 1.0


def test_sans_comparaison_au_marche_le_seuil_ne_se_desserre_pas():
    assert _seuil(_notees("down", 25, 5), "down") == 1.5


def test_les_verdicts_d_une_autre_source_ne_comptent_pas():
    hyps = (_notees("down", 25, 5, 2.0, source="coach")
            + _notees("down", 3, 4, 2.0, start=100))
    assert _seuil(hyps, "down") == 1.5               # 7 tranchées du radar
    assert _seuil(hyps, "down", source="coach") == 1.0
    edge = coach_trader.edge_view(hyps)
    assert edge["down"]["hits"] == 3 and edge["down"]["required"] == 1.5
    assert edge["ideas"]["down"]["hits"] == 25
    assert edge["ideas"]["down"]["required"] == 1.0


@pytest.mark.parametrize("direction", ["up", "down"])
def test_source_trop_mince_le_melange_peut_durcir(direction):
    """7 tranchées du radar + 12 du coach : le bilan mélangé (7/12) donnait
    2,0 ; séparer les sources ne doit pas le ramener à 1,5."""
    hyps = (_notees(direction, 4, 3, 2.0)
            + _notees(direction, 3, 9, 2.0, source="coach", start=100))
    assert _seuil(hyps, direction) == 2.0
    assert _seuil(hyps, direction, source="coach") == 2.0
    edge = coach_trader.edge_view(hyps)
    assert edge[direction]["required"] == 2.0
    assert edge["ideas"][direction]["required"] == 2.0
    assert edge[direction]["mixed"] == {"hits": 7, "misses": 12, "n": 19}
    autre = "down" if direction == "up" else "up"
    assert _seuil(hyps, autre) == 1.5               # jamais l'autre sens


def test_le_melange_n_assouplit_jamais():
    # mélange 28/7, source mince : 1,5, jamais 1,0
    hyps = (_notees("up", 25, 5, 2.0, source="coach")
            + _notees("up", 3, 2, 2.0, start=100))
    assert _seuil(hyps, "up") == 1.5
    # source assez fournie : elle seule décide
    hyps = (_notees("up", 9, 7, 2.0)
            + _notees("up", 0, 14, 2.0, source="coach", start=100))
    assert _seuil(hyps, "up") == 1.5
    assert "mixed" not in coach_trader.edge_view(hyps)["up"]


def test_le_refus_cite_le_bilan_qui_a_durci():
    hyps = (_notees("up", 4, 3) + _notees("up", 3, 9, source="coach", start=100))
    rec = coach_trader.radar_record_for({"direction": "up"}, hyps, "buy")
    text = coach_trader.reject_detail(
        "edge_thin", {"action": "buy", "symbol": "AAPL", "qty": 10,
                      "stop": 95.0, "target": 106.0},
        {"fee_profile": "swissquote", "positions": []},
        {"price": 100.0, "currency": "USD", "fx_rate": 1.0}, radar_record=rec)
    assert "7 justes pour 12 fausses" in text
    assert "toutes sources" in text


def test_le_durcissement_ne_depend_ni_de_wilson_ni_du_marche():
    assert _seuil(_notees("up", 7, 9), "up") == 2.0


def test_jamais_plus_souple_que_l_ancienne_regle():
    """Sur tout (justes, fausses) : 1,0 exige toujours ce qu'il exigeait."""
    for hits in range(0, 31):
        for misses in range(0, 31 - hits):
            ancien = 1.5
            if hits + misses >= 15:
                ancien = (1.0 if hits >= 2 * misses
                          else 2.0 if misses > hits else 1.5)
            nouveau = coach_trader.required_net_rr(
                {"hits": hits, "misses": misses, "beats": 30, "bench_n": 30})
            assert nouveau >= ancien


def test_non_mesurable_ne_prend_pas_de_place_dans_la_fenetre():
    muettes = [{"direction": "up", "outcome": "unmeasurable",
                "created_at": NOW.isoformat()}] * 40
    hyps = muettes + _notees("up", 12, 8)
    assert coach_trader.radar_record(hyps, "up")["n"] == 20


def test_un_trade_ne_d_une_idee_non_mesurable_a_sa_case():
    trades = [{"hypothesis_id": "h", "pnl_chf": 5.0}]
    _, verdicts = coach_trader._thesis_measure(trades, {"h": "unmeasurable"})
    assert list(verdicts) == ["unmeasurable"]
