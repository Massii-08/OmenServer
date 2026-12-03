"""LOT 20 — la limite PAR SENS : au plus ``MAX_SAME_SIDE`` fronts du même sens
et un risque cumulé de sens <= ``MAX_SIDE_RISK_PCT`` de l'équité. Hors ligne."""
import pytest

from backend.bots.paper import coach_trader as ct

THESIS = "rupture du support sur la faiblesse du secteur"
INVALIDATION = "retour au-dessus de la résistance en clôture"
NOW = "2026-08-25T17:00:00"            # mardi, séance ouverte


def _pos(symbol, side="short", risk=None, qty=10, avg=100.0, stop=None):
    pos = {"symbol": symbol, "side": side, "qty": qty, "avg_price": avg,
           "fx_rate": 1.0,
           "stop_loss": stop if stop is not None else
           (avg * 1.03 if side == "short" else avg * 0.97)}
    if risk is not None:
        pos["risk_chf"] = risk
    return pos


def _book(positions=(), orders=(), cash=10000.0):
    return {"cash_chf": cash, "positions": list(positions),
            "open_orders": list(orders), "trades": [], "fee_profile": "ibkr",
            "initial_capital": 10000.0}


def _equity(book):
    return ct._equity_chf(book["cash_chf"], book["positions"])


def _short(symbol="NEW", qty=20, price=100.0, risk_chf=60.0, **over):
    base = {"action": "short", "symbol": symbol, "qty": qty,
            "stop": price + risk_chf / qty, "target": price * 0.7,
            "thesis": THESIS, "horizon_days": 10,
            "invalidation": INVALIDATION, "setup": "breakout"}
    base.update(over)
    return base


def _buy(symbol="NEW", qty=20, price=100.0, risk_chf=60.0, **over):
    base = {"action": "buy", "symbol": symbol, "qty": qty,
            "stop": price - risk_chf / qty, "target": price * 1.4,
            "thesis": THESIS, "horizon_days": 5,
            "invalidation": INVALIDATION, "setup": "breakout"}
    base.update(over)
    return base


QUOTE = {"price": 100.0, "currency": "CHF", "fx_rate": 1.0}


def _gate(decision, book):
    return ct.gate_decision(decision, book, QUOTE, now=NOW)


def _three_shorts(risk=50.0):
    return [_pos(s, risk=risk) for s in ("AAA", "BBB", "CCC")]


def test_base_acceptee_sans_positions():
    out = _gate(_short(), _book())
    assert out["accepted"], out


def test_quatrieme_short_est_side_crowded():
    out = _gate(_short(), _book(_three_shorts()))
    assert not out["accepted"] and out["reason"] == "side_crowded"


def test_nouveau_long_passe_avec_trois_shorts():
    out = _gate(_buy(), _book(_three_shorts()))
    assert out["accepted"], out


def test_renforcer_un_short_deja_detenu_n_est_pas_side_crowded():
    out = _gate(_short(symbol="AAA"), _book(_three_shorts()))
    assert out.get("reason") != "side_crowded"


def test_embuscade_short_armee_compte_comme_front():
    ambush = {"id": "o1", "symbol": "DDD", "side": "short", "kind": "stop",
              "status": "open", "risk_chf": 10.0, "qty": 5}
    book = _book([_pos("AAA", risk=10), _pos("BBB", risk=10)], [ambush])
    out = _gate(_short(), book)
    assert out["reason"] == "side_crowded"


def test_embuscade_du_sens_oppose_ne_compte_pas():
    ambush = {"id": "o1", "symbol": "DDD", "side": "buy", "kind": "stop",
              "status": "open", "risk_chf": 10.0, "qty": 5}
    book = _book([_pos("AAA", risk=10), _pos("BBB", risk=10)], [ambush])
    out = _gate(_short(), book)
    assert out["accepted"], out


def test_file_a_l_ouverture_compte_comme_front():
    queued = {"id": "q1", "symbol": "DDD", "side": "short",
              "kind": ct.AT_OPEN_KIND, "status": "open", "risk_chf": 10.0}
    book = _book([_pos("AAA", risk=10), _pos("BBB", risk=10)], [queued])
    assert _gate(_short(), book)["reason"] == "side_crowded"


def test_risque_cumule_depasse():
    eq = _equity(_book([_pos("AAA"), _pos("BBB")]))
    book = _book([_pos("AAA", risk=eq * 0.025), _pos("BBB", risk=eq * 0.025)])
    # 2 x 2,5 % + 1,5 % > 6 %
    over = _short(risk_chf=eq * 0.015, qty=20)
    out = _gate(over, book)
    assert out["reason"] == "side_risk_high", out
    ok = _gate(_short(risk_chf=eq * 0.009, qty=20), book)
    assert ok["accepted"], ok


def test_risque_cumule_ignore_le_sens_oppose():
    book = _book([_pos("AAA", side="long", risk=500.0)])
    out = _gate(_short(risk_chf=200.0), book)
    assert out["accepted"], out


def test_repli_risk_chf_absent_calcule_depuis_le_stop():
    # |100 - 125| x 10 = 250 CHF chacun (sans risk_chf), ~2,5 % chacun
    book = _book([_pos("AAA", stop=125.0), _pos("BBB", stop=125.0)])
    eq = _equity(book)
    out = _gate(_short(risk_chf=eq * 0.015, qty=20), book)
    assert out["reason"] == "side_risk_high", out


def test_risk_chf_invalide_retombe_sur_le_calcul():
    p = _pos("AAA", stop=125.0)
    p["risk_chf"] = "abc"
    assert ct._position_risk_chf(p) == pytest.approx(250.0)
    p["risk_chf"] = -5
    assert ct._position_risk_chf(p) == pytest.approx(250.0)
    assert ct._position_risk_chf({"symbol": "X"}) == 0.0


def test_entree_en_file_meme_titre_meme_sens_remplacee_non_comptee_deux_fois():
    queued = {"id": "q1", "symbol": "NEW", "side": "short",
              "kind": ct.AT_OPEN_KIND, "status": "open", "risk_chf": 500.0}
    book = _book([_pos("AAA", risk=10)], [queued])
    # marché fermé (dimanche) -> at_open
    out = ct.gate_decision(_short(risk_chf=100.0), book, QUOTE,
                           now="2026-08-23T11:00:00")
    assert out.get("reason") != "side_risk_high", out


def test_interrupteur_eteint(monkeypatch):
    monkeypatch.setattr(ct, "SIDE_LIMITS", False)
    out = _gate(_short(), _book(_three_shorts()))
    assert out["accepted"], out
    book = _book([_pos("AAA", risk=300.0), _pos("BBB", risk=300.0)])
    assert _gate(_short(risk_chf=_equity(book) * 0.02), book)["accepted"]


def test_une_sortie_n_est_jamais_refusee_par_les_regles_de_sens():
    positions = _three_shorts() + [_pos("DDD", risk=900.0)]
    out = _gate({"action": "cover", "symbol": "AAA", "qty": 10,
                 "exit_reason": "thesis_invalidated"}, _book(positions))
    assert out["accepted"], out


def test_codes_et_phrases():
    assert "side_crowded" in ct.REJECT_CODES
    assert "side_risk_high" in ct.REJECT_CODES
    book = _book(_three_shorts())
    for code in ("side_crowded", "side_risk_high"):
        text = ct.reject_detail(code, _short(), book, QUOTE, now=NOW)
        assert isinstance(text, str) and text.strip()
    assert "3" in ct.reject_detail("side_crowded", _short(), book, QUOTE)


def test_side_view():
    book = _book([_pos("AAA", risk=200.0), _pos("BBB", side="long", risk=100.0)])
    view = ct.side_view(book)
    assert view["short"]["fronts"] == 1 and view["long"]["fronts"] == 1
    assert view["short"]["risk_pct"] > view["long"]["risk_pct"] > 0
    assert ct.side_view(None)["short"]["fronts"] == 0
    assert ct.side_view("n'importe quoi")["long"]["risk_pct"] == 0.0


def test_gate_entry_garde_le_refus_side_crowded():
    # stop trop serré (corrigé par le lot 19) PUIS refusé par la limite de sens
    book = _book(_three_shorts())
    dec = _short(risk_chf=10.0, qty=20)
    out = ct.gate_entry(dec, book, QUOTE, now=NOW, technical={"atr14_pct": 4.0})
    assert not out["accepted"] and out["reason"] == "side_crowded"
