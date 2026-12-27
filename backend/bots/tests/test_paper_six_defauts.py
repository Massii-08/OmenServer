"""Six défauts anciens du moteur d'ordres (piège 81c), corrigés ensemble :

  (a) un stop déplacé était comparé aux cours d'AVANT son déplacement ;
  (b) la convergence donnait au moteur une heure UTC au lieu de Rome ;
  (c) l'objectif passait avant le stop, même touché après lui ;
  (d) une échéance passée Bourse fermée se vendait au cours de la veille ;
  (e) un renfort pouvait ÉLOIGNER le stop de toute la ligne ;
  (f) le risque noté devenait celui du seul renfort.

100 % hors ligne, aucun disque réel."""
import inspect
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from backend.bots import paper_router as pr
from backend.bots.paper import coach_trader as ct, convergence, llm, models, quotes
from backend.bots.paper import risk
from backend.bots.tests import test_paper_convergence as conv
from backend.bots.tests.test_paper_convergence import (  # noqa: F401 — fixtures
    _isolate_data_dir, _no_market_mood_network, _no_telegram_channel, alice,
    sources)
from backend.bots.tests.test_paper_router import buy, make_client, portfolio_of

THESIS = "rupture de la résistance portée par le secteur"
INVALIDATION = "retour sous le support en clôture"


def _fuseau(name):
    """Met le processus à l'heure de ``name`` (``None`` : celle de la machine)."""
    if name is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = name
    time.tzset()


@pytest.fixture(autouse=True)
def rome():
    """L'Omen tourne à l'heure de Rome ; la CI, pas forcément."""
    before = os.environ.get("TZ")
    _fuseau("Europe/Rome")
    yield
    _fuseau(before)


@pytest.fixture(autouse=True)
def _pas_de_reseau(monkeypatch):
    """Une clôture va chercher les bougies du trade pour ses excursions."""
    monkeypatch.setattr(quotes, "get_candles", lambda *a, **k: [])


def _c(when, o, h, l, c):
    """Une bougie de 15 min ouverte à ``when`` (heure de Rome)."""
    return {"ts": int(datetime.fromisoformat(when).timestamp()),
            "open": o, "high": h, "low": l, "close": c}


def _order(side="buy", qty=10, stop=None, price=100.0, at="2026-11-02T10:05:00",
           symbol="NESN.SW", **over):
    base = dict(id="o-%s-%s" % (side, at), symbol=symbol, side=side,
                kind="market", qty=qty, created_at=at, currency="CHF",
                stop_loss=stop, thesis=THESIS,
                risk_chf=pr.planned_risk_chf(price, stop, qty, 1.0))
    base.update(over)
    return models.Order(**base)


def _open(side="buy", qty=10, price=100.0, stop=95.0,
          at="2026-11-02T10:05:00", **over):
    """Un compte avec une ligne ouverte par le vrai moteur."""
    pf = pr.new_portfolio(10000.0, "ibkr", "2026-11-01T09:00:00")
    pr.execute_order(pf, _order(side, qty, stop, price, at, **over),
                     price, 1.0, at)
    return pf


def _add(pf, qty=10, price=104.0, stop=None, side="buy",
         at="2026-11-03T10:00:00", fx=1.0, **over):
    pr.execute_order(pf, _order(side, qty, stop, price, at, **over),
                     price, fx, at)
    return pf.positions[0]


def _tick(pf, now, candles, fx=None):
    return pr.run_tick(pf, now, lambda s: list(candles), fx or (lambda c: 1.0))


def _target(pf, level, qty=10, side="sell", at="2026-11-02T10:05:00", ident="t"):
    pf.open_orders.append(models.Order(
        id=ident, symbol="NESN.SW", side=side, kind="limit", qty=qty,
        limit_price=level, created_at=at, currency="CHF"))


def _sorties(pf):
    return [(t.exit_reason, t.qty, t.exit_price) for t in pf.trades]


# =========================================================================== #
# (a) — un stop déplacé ne regarde que la suite
# =========================================================================== #
JOUR = "2026-11-03T"
VENDREDI = "2026-11-06"
SAMEDI = "2026-11-07T11:01:00"

CAS_A = [
    # sens, stop d'origine, stop resserré, bougies de vendredi (l'ancien stop
    # tient, le nouveau aurait sauté), bougie de lundi qui le touche, prix
    ("buy", 90.0, 97.0,
     [(101, 101, 95, 96), (96, 101, 96, 100)],
     (98, 99, 96, 98), 97.0),
    ("short", 110.0, 103.0,
     [(99, 105, 99, 104), (104, 104, 99, 100)],
     (102, 104, 101, 102), 103.0),
]


@pytest.mark.parametrize("side,large,serre,vendredi,lundi,prix", CAS_A)
def test_a_stop_resserre_ignore_les_bougies_d_avant(side, large, serre,
                                                    vendredi, lundi, prix):
    pf = _open(side, stop=large)
    bougies = [_c(VENDREDI + "T1%d:00:00" % (i + 4), *row)
               for i, row in enumerate(vendredi)]
    ligne = pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": serre}, "daily",
                                SAMEDI)
    assert ligne["accepted"] and pf.positions[0].stop_loss == serre
    out = _tick(pf, "2026-11-07T11:06:00", bougies)
    assert out["stopped"] == [] and len(pf.positions) == 1

    _tick(pf, "2026-11-09T09:20:00",
          bougies + [_c("2026-11-09T09:00:00", *lundi)])
    assert _sorties(pf) == [("stop", 10, prix)]


@pytest.mark.parametrize("side,large,serre,vendredi,lundi,prix", CAS_A)
def test_a_renfort_qui_resserre_ignore_les_bougies_d_avant(
        side, large, serre, vendredi, lundi, prix):
    pf = _open(side, stop=large)
    bougies = [_c(VENDREDI + "T1%d:00:00" % (i + 4), *row)
               for i, row in enumerate(vendredi)]
    line = _add(pf, side=side, price=100.0, stop=serre, at="2026-11-06T16:00:00")
    assert line.stop_loss == serre
    assert line.stop_set_at == "2026-11-06T16:00:00"
    assert line.opened_at == "2026-11-02T10:05:00"
    assert _tick(pf, "2026-11-06T16:05:00", bougies)["stopped"] == []


def test_a_ligne_ancienne_sans_le_champ_garde_son_comportement():
    pf = _open(stop=97.0)
    ancien = pf.to_dict()
    ancien["positions"][0].pop("stop_set_at")
    pf = models.Portfolio.from_dict(ancien)
    assert pf.positions[0].stop_set_at == ""
    _tick(pf, "2026-11-06T16:05:00",
          [_c(VENDREDI + "T14:00:00", 101, 101, 95, 96)])
    assert _sorties(pf) == [("stop", 10, 97.0)]


def test_a_le_champ_ne_nait_pas_a_l_ouverture_et_survit_au_disque():
    pf = _open(stop=90.0)
    assert pf.positions[0].stop_set_at == ""
    pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": 97.0}, "daily", SAMEDI)
    relu = models.Portfolio.from_dict(pf.to_dict())
    assert relu.positions[0].stop_set_at == SAMEDI


@pytest.mark.parametrize("stop", [90.0, 85.0, None])
def test_a_renfort_qui_ne_change_pas_le_stop_ne_l_horodate_pas(stop):
    line = _add(_open(stop=90.0), stop=stop)
    assert (line.stop_loss, line.stop_set_at) == (90.0, "")


# --- l'ANCIEN stop reste vrai jusqu'à son déplacement ----------------------- #
# Yahoo rend les bougies avec un quart d'heure de retard : celle qui touche
# l'ancien stop juste avant un resserrement n'est lue qu'après lui.
SENS = [("buy", lambda v: v), ("short", lambda v: 200.0 - v)]


def _resserre(pf, side, m, stop, at, comment):
    if comment == "adjust_stop":
        pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": m(stop)}, "daily", at)
    else:
        _add(pf, side=side, price=100.0, stop=m(stop), at=at)


def _creux(m, when, bas):
    return _c(when, 100, max(m(bas), 100), min(m(bas), 100), 100)


@pytest.mark.parametrize("side,m", SENS)
@pytest.mark.parametrize("comment,qty", [("adjust_stop", 10), ("renfort", 20)])
@pytest.mark.parametrize("bas,vendu", [(89.0, True), (95.0, False)])
def test_a_l_ancien_stop_vaut_pour_les_bougies_lues_apres_coup(
        side, m, comment, qty, bas, vendu):
    pf = _open(side, stop=m(90.0))
    _resserre(pf, side, m, 97.0, "2026-11-03T14:05:00", comment)
    _tick(pf, "2026-11-03T14:10:00", [_creux(m, "2026-11-03T13:45:00", bas)])
    assert _sorties(pf) == ([("stop", qty, m(90.0))] if vendu else [])
    if vendu:              # le stop qui a VRAIMENT vendu, pas celui d'après
        assert pf.trades[0].final_stop == m(90.0)


@pytest.mark.parametrize("side,m", SENS)
def test_a_deux_resserrements_le_meme_jour(side, m):
    def compte():
        pf = _open(side, stop=m(90.0))
        _resserre(pf, side, m, 94.0, JOUR + "11:05:00", "adjust_stop")
        _resserre(pf, side, m, 97.0, JOUR + "14:05:00", "adjust_stop")
        return pf
    # Le matin, seul 90 valait : un creux à 93 (entre 90 et 94) n'a rien touché.
    pf = compte()
    _tick(pf, JOUR + "14:10:00", [_creux(m, JOUR + "10:00:00", 93.0)])
    assert pf.trades == []
    # Entre les deux, c'est 94 qui valait ; après, 97.
    for quand, bas, prix in ((JOUR + "13:45:00", 93.0, 94.0),
                             (JOUR + "14:15:00", 96.0, 97.0)):
        pf = compte()
        _tick(pf, JOUR + "14:30:00", [_creux(m, quand, bas)])
        assert _sorties(pf) == [("stop", 10, m(prix))]


@pytest.mark.parametrize("comment", ["adjust_stop", "renfort"])
def test_a_une_ligne_sans_stop_avant_n_en_avait_pas(comment):
    pf = _open(stop=None)
    _resserre(pf, "buy", lambda v: v, 97.0, "2026-11-03T14:05:00", comment)
    _tick(pf, "2026-11-03T14:10:00",
          [_creux(lambda v: v, "2026-11-03T13:45:00", 50.0)])
    assert pf.trades == []


def test_a_deux_deplacements_au_meme_instant_n_effacent_pas_l_ancien():
    """Renfort puis ``adjust_stop`` dans la même passe : le stop intermédiaire
    n'a jamais vécu."""
    pf = _open(stop=90.0)
    for stop in (94.0, 97.0):
        pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": stop}, "daily", SAMEDI)
    line = pf.positions[0]
    assert (line.stop_loss, line.stop_set_at, line.stop_before,
            line.stop_before_at) == (97.0, SAMEDI, 90.0, "")


def test_a_un_stop_recopie_ne_touche_a_rien():
    pf = _open(stop=90.0)
    pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": 90.0}, "daily", SAMEDI)
    line = pf.positions[0]
    assert (line.stop_set_at, line.stop_before, line.stop_before_at) == (
        "", None, "")


def test_a_l_ancien_stop_survit_au_disque_et_manque_sans_mal():
    pf = _open(stop=90.0)
    for stop, at in ((94.0, JOUR + "11:05:00"), (97.0, JOUR + "14:05:00")):
        pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": stop}, "daily", at)
    row = pf.to_dict()["positions"][0]
    line = models.Position.from_dict(row)
    assert (line.stop_before, line.stop_before_at) == (94.0, JOUR + "11:05:00")
    assert line == pf.positions[0]
    for key in ("stop_before", "stop_before_at", "stop_set_at"):
        row.pop(key)
    old = models.Position.from_dict(row)
    assert (old.stop_before, old.stop_before_at, old.stop_set_at) == (None, "", "")


def test_c_l_ancien_stop_passe_aussi_avant_l_objectif():
    pf = _open(stop=90.0)
    _target(pf, 110.0)
    pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": 97.0}, "daily",
                        JOUR + "10:20:00")
    _tick(pf, JOUR + "11:00:00", _jour(
        lambda v: v, (100, 101, 89, 100), CALME, (100, 111, 99, 110)))
    assert _sorties(pf) == [("stop", 10, 90.0)]


# =========================================================================== #
# (b) — la convergence parle au moteur à l'heure de Rome
# =========================================================================== #
@pytest.mark.parametrize("machine", ["Europe/Rome", "UTC", "America/New_York"])
@pytest.mark.parametrize("utc,attendu", [
    (datetime(2026, 12, 21, 14, 35), "2026-12-21T15:35:00"),
    (datetime(2026, 8, 3, 13, 35), "2026-08-03T15:35:00"),
])
def test_b_le_moteur_recoit_l_heure_de_rome_et_l_etat_garde_l_utc(
        sources, alice, machine, utc, attendu):
    _fuseau(machine)
    # Deux facteurs indépendants, datés autour de l'instant joué.
    sources.events = [conv._news(symbol="GOV", sentiment="gov",
                                 link="http://x.test/gov",
                                 ts=(utc - timedelta(hours=3)).isoformat())]
    sources.filings = [conv._filing(ts=(utc - timedelta(hours=2)).isoformat())]
    runner = conv._Exec()
    out = convergence.maybe_fire(
        now=utc.replace(tzinfo=timezone.utc), llm=conv._with_block(),
        notifier=conv._notifier([]), tg_cfg=conv.TG,
        fetch_state=conv._radar_state(), coach_book=conv.COACH_BOOK,
        execute_actions=runner, force=True)
    assert out["fired"] is True
    assert [c["now_iso"] for c in runner.calls] == [attendu]
    state = convergence.load_state()
    assert state["last_fired"] == utc.isoformat()
    assert state["history"][0]["ts"] == utc.isoformat()
    assert ct.tradable_now("NVDA", runner.calls[0]["now_iso"])


# =========================================================================== #
# (c) — le premier niveau touché l'emporte ; à égalité, le stop
# =========================================================================== #
MIROIR = [("buy", "sell", lambda v: v), ("short", "cover", lambda v: 200.0 - v)]


def _jour(m, *rows):
    """Bougies de 15 min dès 10:00 ; ``m`` les retourne pour un short."""
    out = []
    for i, (o, h, l, c) in enumerate(rows):
        o, h, l, c = m(o), m(h), m(l), m(c)
        out.append(_c(JOUR + "10:%02d:00" % (15 * i), o, max(h, l), min(h, l), c))
    return out


CALME = (100, 101, 99, 100)
CAS_C = {
    "meme_bougie": ([CALME, (100, 111, 94, 110)], [("stop", 10, 95.0)]),
    "stop_plus_tot": ([(100, 101, 94, 96), (96, 111, 96, 110)],
                      [("stop", 10, 95.0)]),
    "stop_plus_tot_puis_ouverture_au_dela": (
        [(100, 101, 94, 96), (112, 113, 111, 112)], [("stop", 10, 95.0)]),
    "objectif_plus_tot": ([(100, 111, 99, 110), (110, 110, 94, 95)],
                          [("limit_fill", 10, 110.0)]),
    "ouverture_au_dela": ([CALME, (112, 113, 94, 95)],
                          [("limit_fill", 10, 112.0)]),
    "objectif_seul": ([CALME, (100, 111, 99, 110)], [("limit_fill", 10, 110.0)]),
}


@pytest.mark.parametrize("side,exit_side,m", MIROIR)
@pytest.mark.parametrize("cas", sorted(CAS_C))
def test_c_l_ordre_des_evenements_decide(cas, side, exit_side, m):
    rows, attendu = CAS_C[cas]
    pf = _open(side, stop=m(95.0))
    _target(pf, m(110.0), side=exit_side)
    out = _tick(pf, JOUR + "11:00:00", _jour(m, *rows))
    assert _sorties(pf) == [(r, q, m(p)) for r, q, p in attendu]
    assert pf.positions == [] and pf.open_orders == [] and out["errors"] == []
    # L'objectif battu par le stop est annulé, et c'est visible.
    assert len(out["cancelled"]) == (1 if attendu[0][0] == "stop" else 0)


@pytest.mark.parametrize("side,exit_side,m", MIROIR)
def test_c_objectif_partiel_puis_stop_les_deux(side, exit_side, m):
    pf = _open(side, stop=m(95.0))
    _target(pf, m(110.0), qty=4, side=exit_side)
    _tick(pf, JOUR + "11:00:00",
          _jour(m, (100, 111, 99, 110), (110, 110, 94, 95)))
    assert _sorties(pf) == [("limit_fill", 4, m(110.0)), ("stop", 6, m(95.0))]


def test_c_sans_taux_de_change_l_objectif_ne_prend_pas_la_place_du_stop():
    pf = _open(stop=95.0)
    _target(pf, 110.0)
    bougies = _jour(lambda v: v, (100, 101, 94, 96), (96, 111, 96, 110))
    appels = []

    def panne_une_fois(currency):
        appels.append(currency)
        if len(appels) == 1:
            raise RuntimeError("taux indisponible")
        return 1.0

    out = _tick(pf, JOUR + "11:00:00", bougies, panne_une_fois)
    assert pf.trades == [] and len(pf.open_orders) == 1
    assert len(out["errors"]) == 1
    _tick(pf, JOUR + "11:05:00", bougies, panne_une_fois)
    assert _sorties(pf) == [("stop", 10, 95.0)]


def test_c_un_stop_deplace_apres_coup_ne_bloque_pas_l_objectif():
    """Même fenêtre que (a) : le creux d'avant le déplacement ne compte pas."""
    pf = _open(stop=90.0)
    _target(pf, 110.0)
    pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": 97.0}, "daily",
                        JOUR + "10:20:00")
    _tick(pf, JOUR + "11:00:00", _jour(
        lambda v: v, (100, 101, 95, 100), CALME, (100, 111, 99, 110)))
    assert _sorties(pf) == [("limit_fill", 10, 110.0)]


# =========================================================================== #
# (d) — l'échéance se vend au cours du JOUR
# =========================================================================== #
def _echue(symbol="NESN.SW", deadline="2026-11-07T10:05:00"):
    return _open(stop=None, symbol=symbol, thesis_deadline=deadline,
                 horizon_days=5)


@pytest.mark.parametrize("symbol,ouverture,tot,tard", [
    ("NESN.SW", "T09:00:00", "T09:05:00", "T09:20:00"),
    ("VOD.L", "T09:00:00", "T09:05:00", "T09:20:00"),
    ("NVDA", "T15:30:00", "T15:36:00", "T15:50:00"),
])
def test_d_l_echeance_du_week_end_attend_une_bougie_du_jour(
        symbol, ouverture, tot, tard):
    pf = _echue(symbol)
    vendredi = [_c("2026-11-06T17:00:00", 98.2, 98.4, 97.9, 98.0)]
    for now in ("2026-11-07T11:00:00", "2026-11-09" + tot):
        assert _tick(pf, now, vendredi)["deadlines"] == []
    # Une bougie du jour encore sans clôture ne dit rien du cours.
    vide = dict(_c("2026-11-09" + ouverture, 104, 104, 104, 104), close=None)
    assert _tick(pf, "2026-11-09" + tot, vendredi + [vide])["deadlines"] == []
    _tick(pf, "2026-11-09" + tard, vendredi + [
        _c("2026-11-09" + ouverture, 104.0, 104.5, 103.8, 104.2)])
    assert _sorties(pf) == [("deadline", 10, 104.2)]


def test_d_us_la_veille_au_soir_n_est_pas_le_jour_meme():
    """Le jour civil est celui de New York : 21:45 à Rome la veille."""
    pf = _echue("NVDA", "2026-11-09T20:00:00")
    veille = [_c("2026-11-09T21:45:00", 98, 98, 98, 98)]
    assert _tick(pf, "2026-11-10T15:40:00", veille)["deadlines"] == []
    _tick(pf, "2026-11-10T16:00:00",
          veille + [_c("2026-11-10T15:45:00", 103, 103, 103, 103)])
    assert _sorties(pf) == [("deadline", 10, 103.0)]


def test_d_crypto_une_bougie_de_moins_de_vingt_quatre_heures():
    pf = _echue("BTC-USD")
    assert _tick(pf, "2026-11-08T12:00:00",
                 [_c("2026-11-07T11:45:00", 98, 98, 98, 98)])["deadlines"] == []
    # Samedi 23:45, lue dimanche 00:10 : un autre jour, mais fraîche.
    _tick(pf, "2026-11-08T00:10:00",
          [_c("2026-11-07T23:45:00", 99, 99, 99, 99)])
    assert _sorties(pf) == [("deadline", 10, 99.0)]


def test_d_filet_de_dix_jours_pour_un_titre_radie():
    pf = _echue(deadline="2026-11-06T10:05:00")
    dernier = [_c("2026-11-05T17:00:00", 98, 98, 98, 98)]
    assert _tick(pf, "2026-11-16T10:00:00", dernier)["deadlines"] == []
    _tick(pf, "2026-11-16T10:10:00", dernier)
    assert _sorties(pf) == [("deadline", 10, 98.0)]


def test_d_une_bougie_sans_date_lisible_attend_sans_lever():
    pf = _echue()
    for ts in (None, "abc", float("inf")):
        out = _tick(pf, "2026-11-09T10:00:00",
                    [{"ts": ts, "open": 1, "high": 1, "low": 1, "close": 98}])
        assert out["deadlines"] == [] and len(pf.positions) == 1


@pytest.mark.parametrize("symbol", ["TITRE.XX", "GC=F", "EURUSD=X", "^GSPC", ""])
def test_d_une_place_inconnue_ne_fait_jamais_lever_le_tick(monkeypatch, symbol):
    pf = _echue(symbol)
    bougies = [_c("2026-11-09T09:00:00", 104, 104, 104, 104)]
    _tick(pf, "2026-11-09T09:20:00", bougies)
    # Même si une place devenait échangeable sans que le radar la connaisse.
    monkeypatch.setattr(ct, "tradable_now", lambda *a: True)
    _tick(pf, "2026-11-09T09:25:00", bougies)
    assert _sorties(pf) == [("deadline", 10, 104.0)]


def test_d_un_radar_en_panne_fait_attendre(monkeypatch):
    from backend.bots.paper import radar

    def panne(*a):
        raise KeyError("fuseau introuvable")
    monkeypatch.setattr(radar, "_session", panne)
    pf = _echue()
    out = _tick(pf, "2026-11-09T09:20:00",
                [_c("2026-11-09T09:00:00", 104, 104, 104, 104)])
    assert out["deadlines"] == [] and len(pf.positions) == 1


# =========================================================================== #
# (e) — un renfort ne desserre pas le stop de la ligne
# =========================================================================== #
NOW = "2026-08-25T17:00:00"            # mardi, séance ouverte


def _book(side="long", stop=95.0, avg=100.0, **over):
    pos = {"symbol": "AAA", "side": side, "qty": 5, "avg_price": avg,
           "fx_rate": 1.0, "currency": "CHF", "stop_loss": stop}
    book = {"cash_chf": 10000.0, "positions": [pos], "open_orders": [],
            "trades": [], "fee_profile": "ibkr", "initial_capital": 10000.0}
    book.update(over)
    return book


def _decision(action="buy", stop=95.0, **over):
    base = {"action": action, "symbol": "AAA", "qty": 10, "stop": stop,
            "target": 140.0 if action == "buy" else 60.0, "thesis": THESIS,
            "horizon_days": 5, "invalidation": INVALIDATION,
            "setup": "breakout"}
    base.update(over)
    return base


def _q(price=100.0):
    return {"price": price, "currency": "CHF", "fx_rate": 1.0}


def _gate(decision, book, price=100.0, **kw):
    return ct.gate_entry(decision, book, _q(price), now=NOW, **kw)


@pytest.mark.parametrize("action,side,stop,attendu", [
    ("buy", "long", 90.0, "stop_widen"),
    ("buy", "long", 95.0, None),
    ("buy", "long", 96.0, None),
    ("short", "short", 110.0, "stop_widen"),
    ("short", "short", 105.0, None),
    ("short", "short", 104.0, None),
])
def test_e_la_porte_refuse_un_renfort_au_stop_plus_large(action, side, stop,
                                                         attendu):
    book = _book(side, stop=95.0 if side == "long" else 105.0)
    out = _gate(_decision(action, stop), book)
    assert out["reason"] == attendu, out
    assert out["accepted"] is (attendu is None)


def test_e_une_ouverture_et_une_ligne_sans_stop_ne_sont_pas_concernees():
    assert _gate(_decision(stop=90.0), _book(positions=[]))["accepted"]
    assert _gate(_decision(stop=90.0), _book(stop=None))["accepted"]


def test_e_un_stop_recopie_a_l_arrondi_binaire_pres_est_egal():
    en_place = 0.1 + 0.2 + 94.7                     # 95.00000000000001 ou voisin
    assert _gate(_decision(stop=95.0), _book(stop=en_place * (1 + 1e-12)))[
        "accepted"]


@pytest.mark.parametrize("en_place,attendu", [(90.0, None), (99.0, "stop_widen")])
def test_e_la_correction_du_lot_19_est_rejugee(en_place, attendu):
    """Stop demandé dans le bruit : corrigé, puis accepté s'il reste derrière
    la protection en place, refusé s'il la desserre."""
    tech = {"atr14_pct": 2.0}
    ask = _decision(stop=99.5)
    assert ct.gate_decision(ask, _book(stop=en_place), _q(), now=NOW,
                            technical=tech)["reason"] == "stop_in_noise"
    out = _gate(ask, _book(stop=en_place), technical=tech)
    assert out["repair"]["stop"] < 99.0
    assert out["reason"] == attendu, out
    if attendu is None:
        assert out["order"]["repair"] == "stop_in_noise"


def test_e_l_embuscade_et_la_file_sont_jugees_pareil():
    piege = _decision(stop=90.0, kind="stop", trigger=102.0)
    assert _gate(piege, _book())["reason"] == "stop_widen"
    assert _gate(dict(piege, stop=95.0), _book())["accepted"]
    file = {"id": "q", "symbol": "AAA", "side": "buy", "kind": ct.AT_OPEN_KIND,
            "qty": 10, "stop_loss": 90.0, "target": 140.0, "thesis": THESIS,
            "horizon_days": 5, "invalidation": INVALIDATION, "ref_price": 100.0}
    assert ct.gate_queued(file, _book(), _q(), NOW)["reason"] == "stop_widen"


def test_e_la_phrase_du_refus_parle_du_renfort():
    pf = _open(stop=95.0)
    texte = pr._coach_reject_detail(
        "stop_widen", _decision(stop=90.0, symbol="NESN.SW"), pf, _q())
    assert "90.00" in texte and "95.00" in texte and "renfort" in texte
    texte = pr._coach_reject_detail(
        "stop_widen", {"action": "adjust_stop", "symbol": "NESN.SW",
                       "stop": 90.0}, pf, _q())
    assert "renfort" not in texte


@pytest.mark.parametrize("side,en_place,renfort,garde", [
    ("buy", 95.0, 90.0, 95.0), ("buy", 95.0, 95.0, 95.0),
    ("buy", 95.0, 98.0, 98.0), ("buy", None, 90.0, 90.0),
    ("buy", 95.0, None, 95.0),
    ("short", 105.0, 110.0, 105.0), ("short", 105.0, 102.0, 102.0),
    ("short", None, 110.0, 110.0),
])
def test_e_le_moteur_garde_le_plus_protecteur(side, en_place, renfort, garde):
    line = _add(_open(side, stop=en_place), side=side, price=100.0, stop=renfort)
    assert line.stop_loss == garde
    assert line.initial_stop == (en_place if en_place is not None else garde)


def test_e_une_embuscade_partie_apres_un_resserrement_ne_desserre_pas():
    pf = _open(stop=90.0)
    pf.open_orders.append(_order(qty=10, stop=92.0, price=104.0,
                                 at="2026-11-02T11:00:00", kind="stop",
                                 stop_price=104.0))
    pr._coach_move_stop(pf, "NESN.SW", {"stop_loss": 97.0}, "daily",
                        "2026-11-03T09:30:00")
    _tick(pf, JOUR + "10:20:00", [_c(JOUR + "10:00:00", 103, 105, 102, 105)])
    line = pf.positions[0]
    assert (line.qty, line.stop_loss) == (20, 97.0)
    assert line.stop_set_at == "2026-11-03T09:30:00"


def test_e_les_deux_prompts_annoncent_la_regle_avant_le_refus():
    for prompt in (llm.build_coach_trader_prompt({"book": conv.COACH_BOOK}),
                   convergence.build_digest_prompt({}, [], None, None, "",
                                                   coach_book=conv.COACH_BOOK)):
        assert prompt.count("Le stop d'un RENFORT vaut pour TOUTE la ligne") == 1
        assert "stop_widen" in prompt


# =========================================================================== #
# (f) — le risque noté est celui de TOUTE la ligne
# =========================================================================== #
@pytest.mark.parametrize("side,stop,ajout,prix,attendu", [
    ("buy", 95.0, 95.0, 104.0, 140.0),        # (102 - 95) x 20
    ("buy", 95.0, None, 104.0, 140.0),        # renfort sans stop : même ligne
    ("buy", 95.0, 90.0, 104.0, 140.0),        # stop plus large : ignoré
    ("buy", 95.0, 103.0, 104.0, 0.0),         # gain verrouillé
    ("short", 105.0, 105.0, 96.0, 140.0),
    ("short", 105.0, 97.0, 96.0, 0.0),
])
def test_f_le_risque_couvre_toute_la_ligne(side, stop, ajout, prix, attendu):
    line = _add(_open(side, stop=stop), side=side, price=prix, stop=ajout)
    assert line.risk_chf == pytest.approx(attendu)
    assert ct._position_risk_chf(line.to_dict()) == pytest.approx(attendu)


def test_f_le_taux_de_change_compte():
    line = _add(_open(stop=95.0), stop=95.0, fx=0.8)
    assert line.risk_chf == pytest.approx(112.0)


def test_f_sans_aucun_stop_rien_ne_change():
    assert _add(_open(stop=None), stop=None).risk_chf is None


def test_f_cloture_partielle_apres_renfort():
    pf = _open(stop=95.0)
    line = _add(pf, stop=95.0)
    pr.close_position(pf, line, 5, 106.0, 1.0, "2026-11-04T10:00:00")
    assert pf.trades[0].risk_chf == pytest.approx(35.0)
    assert pf.positions[0].risk_chf == pytest.approx(105.0)
    pr.close_position(pf, line, 15, 106.0, 1.0, "2026-11-04T11:00:00")
    assert pf.trades[1].risk_chf == pytest.approx(105.0)


# =========================================================================== #
# (e, suite) — l'humain dont le stop plus large est écarté doit le savoir
# =========================================================================== #
def _renfort(tmp_path, monkeypatch, side="buy", premier=95.0, second=90.0,
             **ordre):
    client, _ = make_client(tmp_path, monkeypatch)
    buy(client, side=side, stop_loss=premier)
    out = buy(client, side=side, stop_loss=second, **ordre)
    return client, out


def _gardes(out):
    return [w for w in out["warnings"]
            if isinstance(w, dict) and w.get("code") == "stop_kept"]


@pytest.mark.parametrize("side,premier,second", [("buy", 95.0, 90.0),
                                                 ("short", 105.0, 110.0)])
def test_e_un_stop_plus_large_ecarte_est_signale(tmp_path, monkeypatch, side,
                                                 premier, second):
    client, out = _renfort(tmp_path, monkeypatch, side, premier, second)
    assert _gardes(out) == [{"code": "stop_kept", "stop": premier,
                             "asked": second, "currency": "CHF"}]
    line = portfolio_of(client)["portfolio"]["positions"][0]
    assert (line["qty"], line["stop_loss"]) == (20, premier)


@pytest.mark.parametrize("side,premier,second", [
    ("buy", 95.0, 95.0), ("buy", 95.0, 97.0), ("buy", None, 90.0),
    ("buy", 95.0, None), ("short", 105.0, 105.0), ("short", 105.0, 103.0),
    ("short", None, 110.0), ("short", 105.0, None),
])
def test_e_rien_a_signaler_quand_rien_n_est_ecarte(tmp_path, monkeypatch, side,
                                                  premier, second):
    assert _gardes(_renfort(tmp_path, monkeypatch, side, premier, second)[1]) == []


def test_e_premiere_entree_et_sortie_sans_signalement(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    assert _gardes(buy(client, stop_loss=90.0)) == []
    assert _gardes(buy(client, side="sell", qty=5, stop_loss=80.0)) == []


@pytest.mark.parametrize("kind,prix", [("limit", {"limit_price": 98.0}),
                                       ("stop", {"stop_price": 103.0})])
def test_e_un_ordre_en_attente_est_signale_quand_il_est_passe(
        tmp_path, monkeypatch, kind, prix):
    client, out = _renfort(tmp_path, monkeypatch, kind=kind, **prix)
    assert out["fill"] is None
    assert [w["asked"] for w in _gardes(out)] == [90.0]


def test_e_la_porte_de_confirmation_n_en_parle_pas(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    buy(client, stop_loss=95.0)
    out = buy(client, stop_loss=90.0, confirmed=False)
    assert out["needs_confirm"] is True
    assert "stop_kept" not in json.dumps(out["warnings"])


def test_e_chaque_code_d_avertissement_a_son_libelle_en_trois_langues():
    codes = {"stop_kept"}
    for fonction in (pr.compute_warnings, risk.preorder_warnings):
        codes.update(re.findall(r'out\.append\("(\w+)"\)',
                                inspect.getsource(fonction)))
    assert {"no_thesis", "no_stop", "oversized", "concentration", "risk_high",
            "oversize", "reward_risk_below_1"} <= codes
    js = (Path(__file__).resolve().parents[3]
          / "frontend" / "js" / "lang.js").read_text(encoding="utf-8")
    blocs = re.split(r"^ {8}(?:fr|en|it): \{", js, flags=re.M)[1:]
    assert len(blocs) == 3
    for bloc in blocs:
        for code in codes:
            assert "'paper.confirm_%s':" % code in bloc, code
        ligne = re.search(r"'paper\.confirm_stop_kept':.*", bloc).group(0)
        assert "{stop}" in ligne and "{asked}" in ligne
