"""Livre jumeau MÉCANIQUE du coach (27/12/2026) — tests 100 % hors ligne.

Ce que ce fichier protège, dans l'ordre d'importance :

1. **le vrai compte est identique à l'octet près** avec le jumeau, sans lui, et
   avec un jumeau qui plante (:func:`test_the_real_account_is_byte_identical`) ;
2. le résultat d'un lot est la formule EXACTE du moteur réel, au centime ;
3. un trade auquel le coach n'a pas touché vaut un écart de 0, exactement ;
4. un arrêt du serveur ne change aucun résultat.

Les livres sont fabriqués par le VRAI moteur d'ordres (:class:`Desk`), et les
cours par un Yahoo de poche (:class:`FakeYahoo`) qui parle le format BRUT du
vrai : le parseur et les fenêtres de ``quotes`` sont donc réellement traversés.
"""
import bisect
import json
import math
import os
import random
import time
import types
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from backend.bots import paper_router as pr
from backend.bots.paper import (coach, coach_trader, fees, models, quotes, store,
                                twin)
from backend.bots.tests.test_paper_router import (COACH, COACH_INVALIDATION,
                                                  COACH_THESIS, FakeUser,
                                                  _actions_answer, _focus_answer,
                                                  make_client)

ROME = ZoneInfo("Europe/Rome")
LONDON = ZoneInfo("Europe/London")

# Les VRAIES fonctions de cours, capturées avant que ``make_client`` ne les
# remplace par son marché : le test clé doit traverser le vrai cache de change.
_REAL_QUOTES = {name: getattr(quotes, name) for name in
                ("get_quote", "fx_to_chf", "get_candles", "get_meta")}


# =========================================================================== #
#  Outils
# =========================================================================== #

def ep(iso):
    """Epoch d'une heure de Rome écrite en clair — jamais le fuseau du poste."""
    return datetime.fromisoformat(iso).replace(tzinfo=ROME).timestamp()


def iso_of(epoch):
    return datetime.fromtimestamp(epoch, ROME).replace(tzinfo=None).isoformat(
        timespec="seconds")


def plus_days(iso, days):
    return (datetime.fromisoformat(iso) + timedelta(days=days)).isoformat()


def bar(iso, o, h, l, c):
    return {"ts": int(ep(iso)), "open": o, "high": h, "low": l, "close": c,
            "volume": 1000}


class FakeYahoo(object):
    """Un Yahoo de poche, au format BRUT du vrai.

    Un cours est une ligne brisée entre des points ``(heure de Rome, prix)`` ;
    les séances sont celles de la place. ``now`` est l'horloge du test : rien
    de postérieur n'est servi, et la bougie en cours est coupée à l'instant
    présent. ``delay_s`` imite le différé de 15 minutes des places européennes."""

    HOURS = {"europe": ((9, 0), (17, 30)), "us": ((15, 30), (22, 0))}
    SESSIONS = {"1d": 1, "5d": 5, "10d": 10}                       # en séances
    SPAN_DAYS = {"1mo": 30, "3mo": 91, "6mo": 182, "1y": 365, "2y": 730}
    STEP = {"15m": 900, "60m": 3600, "1h": 3600}

    def __init__(self, now="2026-11-02T08:00:00"):
        self.now = ep(now)
        self.titles = {}
        self.holidays = set()
        self.down = set()             # panne réseau ("*" : tout)
        self.unknown = set()          # Yahoo répond « symbole inconnu »
        self.empty = set()            # Yahoo répond, sans aucune bougie
        self.delay_s = 0
        self.calls = []
        self._bars = {}

    def add(self, symbol, market, currency, points, wiggle=0.0):
        self.titles[symbol] = (market, currency, [ep(at) for at, _p in points],
                               [float(p) for _at, p in points], wiggle)
        self._bars = {k: v for k, v in self._bars.items() if k[0] != symbol}
        return self

    def price(self, symbol, t):
        _m, _c, times, values, wiggle = self.titles[symbol]
        i = bisect.bisect_right(times, t)
        if i == 0:
            p = values[0]
        elif i == len(times):
            p = values[-1]
        else:
            share = (t - times[i - 1]) / (times[i] - times[i - 1])
            p = values[i - 1] + (values[i] - values[i - 1]) * share
        return round(p * (1.0 + wiggle * math.sin(t / 2700.0)), 6)

    def titles_read(self):
        """Les titres téléchargés (hors paires de change), dans l'ordre."""
        return [s for s, _r, _i in self.calls if not s.endswith("=X")]

    def pairs_read(self):
        return [s for s, _r, _i in self.calls if s.endswith("=X")]

    def _session(self, market, day):
        if market == "crypto":
            start = datetime(day.year, day.month, day.day,
                             tzinfo=timezone.utc).timestamp()
            return start, start + 86400
        if day.weekday() > 4:
            return None
        if market == "fx":
            start = datetime(day.year, day.month, day.day, tzinfo=LONDON).timestamp()
            return start, start + 86400
        if day.isoformat() in self.holidays:
            return None
        (h0, m0), (h1, m1) = self.HOURS[market]
        base = datetime(day.year, day.month, day.day, tzinfo=ROME)
        return (base.replace(hour=h0, minute=m0).timestamp(),
                base.replace(hour=h1, minute=m1).timestamp())

    def _sessions(self, market, range_, visible):
        day = datetime.fromtimestamp(visible, ROME).date()
        wanted = self.SESSIONS.get(range_)
        span = 60 if wanted else self.SPAN_DAYS[range_]
        out = []
        for _ in range(span + 1):
            session = self._session(market, day)
            if session is not None and session[0] <= visible:
                out.append(session)
                if wanted and len(out) == wanted:
                    break
            day -= timedelta(days=1)
        return out[::-1]

    def _bar(self, symbol, start, end, visible, grain):
        key = (symbol, start, end)
        if key in self._bars:
            return self._bars[key]
        stop = min(end, visible)
        n = int(math.ceil((stop - start) / grain))
        prices = [self.price(symbol, start + k * grain) for k in range(n)]
        prices.append(self.price(symbol, stop))
        row = (start, prices[0], max(prices), min(prices), prices[-1])
        if end <= visible:
            self._bars[key] = row
        return row

    def get_chart(self, symbol, range_="10d", interval="1d"):
        self.calls.append((symbol, range_, interval))
        if self.down & {symbol, "*"}:
            raise RuntimeError("réseau coupé")
        if symbol in self.unknown:
            return {"chart": {"error": {"code": "Not Found"}, "result": None}}
        if symbol not in self.titles:
            raise RuntimeError("HTTP 404")
        market, currency = self.titles[symbol][:2]
        visible = self.now - (self.delay_s if market == "europe" else 0)
        rows = []
        for start, end in self._sessions(market, range_, visible):
            if interval == "1d":
                rows.append(self._bar(symbol, start, end, visible, 1800))
                continue
            t, step = start, self.STEP[interval]
            while t < end and t <= visible:
                rows.append(self._bar(symbol, t, min(t + step, end), visible, 300))
                t += step
        if symbol in self.empty:
            rows = []
        return {"chart": {"error": None, "result": [{
            "meta": {"symbol": symbol, "currency": currency, "longName": symbol,
                     "regularMarketPrice": rows[-1][4] if rows else None},
            "timestamp": [int(r[0]) for r in rows],
            "indicators": {"quote": [{
                "open": [r[1] for r in rows], "high": [r[2] for r in rows],
                "low": [r[3] for r in rows], "close": [r[4] for r in rows],
                "volume": [1000] * len(rows)}]}}]}}


@pytest.fixture
def rome_clock(monkeypatch):
    """Le poste à l'heure de Rome (le moteur RÉEL lit le fuseau du système)."""
    before = os.environ.get("TZ")
    os.environ["TZ"] = "Europe/Rome"
    time.tzset()
    yield
    if before is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = before
    time.tzset()


# =========================================================================== #
#  LE test clé — le vrai compte, à l'octet près
#
#  Trois semaines de la vie du compte (changement d'heure du 25/10 compris),
#  jouées de bout en bout par ``coach_trader.maybe_run`` : entrée, renfort, stop
#  resserré puis touché, sortie partielle, stop de départ, embuscade, échéance,
#  sortie décidée, objectif. Trois fois : jumeau allumé, coupé, et en panne.
#
#  Les cours ET les taux bougent à chaque minute, et l'horloge du cache de
#  change est celle du scénario : un jumeau qui toucherait à ce cache ferait
#  exécuter un ordre réel sur un taux périmé, donc changerait des octets.
# =========================================================================== #

def _entry(action, symbol, qty, stop, target, days, **over):
    row = {"action": action, "symbol": symbol, "qty": qty, "stop": stop,
           "target": target, "thesis": COACH_THESIS, "setup": "breakout",
           "horizon_days": days, "invalidation": COACH_INVALIDATION}
    row.update(over)
    return row


SCRIPT = {
    "2026-10-12T09:10": [_entry("buy", "NESN.SW", 15, 94.0, 125.0, 10)],
    "2026-10-12T11:30": [_entry("buy", "SAP.DE", 8, 188.0, 250.0, 12)],
    "2026-10-13T17:00": [_entry("short", "AAPL", 8, 202.0, 150.0, 3,
                                kind="stop", trigger=190.0)],
    "2026-10-14T11:30": [_entry("buy", "NESN.SW", 6, 96.0, 125.0, 10)],
    "2026-10-15T14:00": [{"action": "reduce", "symbol": "SAP.DE", "qty": 3,
                          "exit_reason": "risk"}],
    "2026-10-16T15:40": [{"action": "adjust_stop", "symbol": "NESN.SW",
                          "stop": 104.5}],
    "2026-10-17T11:00": [_entry("buy", "SOL-USD", 10, 138.0, 200.0, 9)],
    "2026-10-20T18:30": [{"action": "sell", "symbol": "SOL-USD",
                          "exit_reason": "threat"}],
    "2026-10-21T17:00": [_entry("buy", "MSFT", 3, 388.0, 440.0, 8)],
}


def _scenario_market():
    yahoo = FakeYahoo("2026-10-12T09:05:00")
    yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-10-12T09:00", 100.0), ("2026-10-14T09:00", 104.0),
        ("2026-10-16T17:30", 108.0), ("2026-10-19T17:30", 108.0),
        ("2026-10-20T12:00", 102.5), ("2026-10-22T17:30", 112.0)], wiggle=0.002)
    yahoo.add("SAP.DE", "europe", "EUR", [
        ("2026-10-12T09:00", 200.0), ("2026-10-16T17:30", 206.0),
        ("2026-10-20T17:30", 196.0), ("2026-10-21T13:00", 184.0),
        ("2026-10-23T17:30", 192.0)], wiggle=0.002)
    yahoo.add("AAPL", "us", "USD", [
        ("2026-10-13T15:30", 200.0), ("2026-10-13T22:00", 197.0),
        ("2026-10-14T18:00", 186.0), ("2026-10-16T22:00", 180.0)], wiggle=0.002)
    yahoo.add("SOL-USD", "crypto", "USD", [
        ("2026-10-17T10:00", 150.0), ("2026-10-20T18:00", 156.0),
        ("2026-10-23T12:00", 150.0), ("2026-10-24T15:00", 130.0),
        ("2026-10-27T12:00", 160.0)], wiggle=0.002)
    yahoo.add("MSFT", "us", "USD", [
        ("2026-10-21T15:30", 400.0), ("2026-10-23T22:00", 425.0),
        ("2026-10-26T18:00", 443.0), ("2026-10-29T22:00", 410.0)], wiggle=0.002)
    yahoo.add("EURCHF=X", "fx", "CHF", [("2026-10-12T00:00", 0.930),
                                        ("2026-10-30T00:00", 0.945)], wiggle=0.004)
    yahoo.add("USDCHF=X", "fx", "CHF", [("2026-10-12T00:00", 0.800),
                                        ("2026-10-30T00:00", 0.812)], wiggle=0.004)
    return yahoo


def _scenario_cycles():
    """Les passages du guetteur : cinq minutes avant un créneau, puis le créneau.
    Le jumeau relit au premier, le vrai compte agit au second — dans la fenêtre
    de 10 minutes où un cache de change pollué se verrait. Trois créneaux par
    jour (deux le week-end), plus ceux du scénario."""
    out, day = [], datetime(2026, 10, 12)
    while day <= datetime(2026, 10, 29):
        slots = {"09:10", "15:40", "20:00"} if day.weekday() < 5 else {"11:00", "18:00"}
        slots |= {at[11:] for at in SCRIPT if at[:10] == day.date().isoformat()}
        for slot in sorted(slots):
            at = day + timedelta(hours=int(slot[:2]), minutes=int(slot[3:]))
            out += [at - timedelta(minutes=5), at]
        day += timedelta(days=1)
    return out


class _Ids(object):
    """Des identifiants comptés : un tirage de plus décalerait tous les suivants."""

    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return types.SimpleNamespace(hex="%032x" % self.n)


def _play(root, setup):
    """Le scénario entier dans un disque neuf. ``setup(m)`` règle le jumeau."""
    with pytest.MonkeyPatch.context() as m:
        make_client(root, m)
        yahoo, clock, prompts = _scenario_market(), {}, []
        for name, real in _REAL_QUOTES.items():
            m.setattr(quotes, name, real)
        m.setattr(quotes, "_client", yahoo)
        m.setattr(quotes, "_now", lambda: yahoo.now)
        quotes.clear_fx_cache()
        m.setattr(pr, "_now_iso", lambda: clock["iso"])
        m.setattr(pr.uuid, "uuid4", _Ids())
        m.setattr(pr, "_maybe_auto_postmortem", lambda *a, **kw: None)
        m.setattr(pr.mood, "get", lambda *a, **kw: {})

        class _Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls.fromisoformat(clock["iso"])
        m.setattr(coach, "datetime", _Frozen)

        def speak(prompt, *args, label="", **kw):
            prompts.append((clock["iso"], label, prompt))
            actions = SCRIPT.get(clock["iso"][:16]) or []
            if label != "coach_trader":
                return _actions_answer([], note="je garde")
            if "COACH_FOCUS" in prompt:
                return _focus_answer([a["symbol"] for a in actions])
            return _actions_answer(actions)
        m.setattr(pr.llm, "_claude_text", speak)
        setup(m)

        try:
            for at in _scenario_cycles():
                clock["iso"] = at.isoformat(timespec="seconds")
                yahoo.now = ep(clock["iso"])
                coach_trader.maybe_run(now=at.replace(tzinfo=ROME))
            root_dir = store.DATA_DIR
            files = {str(p.relative_to(root_dir)): p.read_bytes()
                     for p in sorted(root_dir.rglob("*")) if p.is_file()}
            state = store.load_twin(COACH)
            page = pr.paper_coach_trader(current_user=FakeUser())
            return {
                "files": files, "prompts": prompts, "state": state,
                "now": clock["iso"], "page": page,
                "twin": page.pop("twin"),
                "book": json.dumps(pr.coach_book(), sort_keys=True),
                "context": json.dumps(pr._coach_pass_context(
                    pr._ensure_coach_account(), clock["iso"]),
                    sort_keys=True, default=str)}
        finally:
            quotes.clear_fx_cache()


def _boom(*args, **kwargs):
    raise RuntimeError("jumeau en panne")


@pytest.mark.real_coach_trader
def test_the_real_account_is_byte_identical(tmp_path, rome_clock):
    """Allumé, coupé ou en panne, le jumeau ne change pas UN octet du vrai
    compte, ni une lettre de ce que lit le modèle."""
    on = _play(tmp_path / "on", lambda m: m.setattr(twin, "TWIN_BOOK", True))
    off = _play(tmp_path / "off", lambda m: m.setattr(twin, "TWIN_BOOK", False))
    broken = _play(tmp_path / "broken", lambda m: m.setattr(twin, "run", _boom))

    # Le scénario a vraiment tout traversé, sinon l'égalité ne prouve rien.
    trades = json.loads(on["files"]["coach.json"])["trades"]
    assert [(t["symbol"], t["exit_reason"]) for t in trades] == [
        ("SAP.DE", "risk"), ("AAPL", "deadline"), ("NESN.SW", "stop"),
        ("SOL-USD", "threat"), ("SAP.DE", "stop"), ("MSFT", "limit_fill")]
    assert any(label == "coach_guardian" for _at, label, _p in on["prompts"])

    # Et le jumeau aussi, dans la seule variante où il tourne.
    assert "coach.twin.json" in on["files"]
    assert on["state"]["lines"] and on["twin"]["n_lines"] == 5
    for other in (off, broken):
        assert "coach.twin.json" not in other["files"]
        ours = {k: v for k, v in on["files"].items() if k != "coach.twin.json"}
        assert sorted(ours) == sorted(other["files"])
        for name in ours:
            assert ours[name] == other["files"][name], name
        assert on["prompts"] == other["prompts"]
        assert on["book"] == other["book"]
        assert on["context"] == other["context"]
        assert on["page"] == other["page"]
    assert off["twin"] == {"enabled": False}


# =========================================================================== #
#  Un compte tenu par le VRAI moteur d'ordres, et son jumeau
# =========================================================================== #

@pytest.fixture(autouse=True)
def _throwaway_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA_DIR", tmp_path / "paper_trading")


class Desk(object):
    """Les livres des tests ne sont pas écrits à la main : ils sortent de
    ``paper_router.execute_order``, donc du code qui tourne en production."""

    def __init__(self, fee_profile="ibkr"):
        self.yahoo = FakeYahoo()
        self.book = pr.new_portfolio(1000000.0, fee_profile, "2026-10-01T09:00:00")

    def enter(self, at, symbol, side, qty, price, stop, days=10, fx=1.0,
              currency="CHF", **over):
        fields = dict(
            id="ordre", symbol=symbol, side="buy" if side == "long" else "short",
            kind="market", qty=qty, created_at=at, currency=currency,
            stop_loss=stop, horizon_days=days,
            thesis_deadline=plus_days(at, days) if days else None)
        fields.update(over)
        pr.execute_order(self.book, models.Order(**fields), price, fx, at)

    def position(self, symbol):
        return pr._find_position(self.book, symbol)

    def leave(self, at, symbol, price, reason, qty=None, fx=1.0):
        position = self.position(symbol)
        return pr.close_position(self.book, position, qty or position.qty, price,
                                 fx, at, reason)["trade"]

    def run(self, at, **injected):
        """Le vrai livre est sur le disque, le jumeau passe."""
        self.yahoo.now = ep(at)
        store.save_portfolio(COACH, self.book.to_dict())
        return twin.run(at, **injected)

    def view(self, at, prices=None, fx_rates=None):
        return twin.view(store.load_twin(COACH), self.book.to_dict(),
                         prices or {}, fx_rates or {}, at)


@pytest.fixture
def desk(monkeypatch):
    d = Desk()
    monkeypatch.setattr(quotes, "_client", d.yahoo)
    return d


def lots(symbol=None):
    """Les lots écrits sur le disque (d'un titre, ou de tous)."""
    return [lot for line in store.load_twin(COACH)["lines"].values()
            if symbol in (None, line["symbol"]) for lot in line["lots"]]


def exit_of(lot):
    return (lot["exit_reason"], lot["exit_price"], lot["exit_at"], lot["pnl_chf"])


def a_lot(price=100.0, stop=95.0, at="2026-11-02T10:00:00", days=10, qty=10, fx=1.0):
    return twin._new_lot(qty, price, fx, at, stop, plus_days(at, days), False)


def replay(lot, side, candles, now, fx=1.0, bar_s=900, profile="ibkr"):
    return twin.advance(lot, side, "NESN.SW", candles, bar_s, now,
                        lambda _instant: fx, profile)


# =========================================================================== #
#  La règle de sortie — ``advance``
# =========================================================================== #

@pytest.mark.parametrize("side, stop, candle, price", [
    # le stop est touché dans la bougie : sortie à son prix
    ("long", 95.0, (97, 98, 94, 96), 95.0),
    ("short", 105.0, (103, 106, 102, 104), 105.0),
    # la séance ouvre AU-DELÀ du stop : personne n'est servi à son prix
    ("long", 95.0, (91, 93, 90, 92), 91.0),
    ("short", 105.0, (109, 110, 108, 109), 109.0),
])
def test_a_stop_is_paid_at_its_price_or_at_the_gap(side, stop, candle, price):
    quiet = bar("2026-11-02T10:15:00", 100, 101, 99, 100)
    out = replay(a_lot(stop=stop), side,
                 [quiet, bar("2026-11-03T09:00:00", *candle)], "2026-11-03T12:00:00")
    gain = (price - 100.0) * 10 if side == "long" else (100.0 - price) * 10
    assert exit_of(out) == ("stop", price, "2026-11-03T09:00:00",
                            round(gain - 3.0, 2))          # 2 × 1,50 CHF minimum


def test_only_candles_after_the_entry_count():
    """Même règle que ``run_tick`` : le creux d'avant l'achat n'est pas à nous."""
    before = [bar("2026-11-02T09:45:00", 90, 91, 80, 90),
              bar("2026-11-02T10:00:00", 90, 91, 80, 90)]
    out = replay(a_lot(), "long", before, "2026-11-02T12:00:00")
    assert (out["status"], out["mark"]) == ("open", None)


def test_a_deadline_on_a_closed_day_waits_for_the_next_session():
    """Échéance un samedi, lundi férié : sortie mardi, à l'OUVERTURE — même si
    cette ouverture est au-delà du stop (le prix est le même)."""
    lot = a_lot(at="2026-10-28T12:00:00", days=10)              # -> samedi 7/11
    week = [bar("2026-11-06T%02d:00:00" % h, 100, 101, 99, 100) for h in range(9, 17)]
    waiting = replay(lot, "long", week, "2026-11-09T23:00:00", bar_s=3600)
    assert waiting["status"] == "open"
    out = replay(waiting, "long",
                 week + [bar("2026-11-10T09:00:00", 93, 104, 90, 103)],
                 "2026-11-10T09:05:00", bar_s=3600)
    assert exit_of(out)[:3] == ("deadline", 93, "2026-11-10T09:00:00")


def test_the_candle_in_progress_can_condemn_but_never_clear():
    """Son plus bas n'est pas encore écrit : la valider perdrait le stop touché
    dix minutes plus tard. Le différé de Yahoo compte aussi comme « en cours »."""
    seen = [bar("2026-11-02T10:15:00", 100, 101, 99, 100),
            bar("2026-11-02T10:30:00", 100, 101, 98, 99)]
    out = replay(a_lot(), "long", seen, "2026-11-02T10:40:00")
    assert (out["status"], out["mark"]) == ("open", 99)
    assert out["checked_until"] is None
    later = [seen[0], bar("2026-11-02T10:30:00", 100, 101, 94, 97),
             bar("2026-11-02T10:45:00", 97, 98, 96, 97)]
    assert exit_of(replay(out, "long", later, "2026-11-02T11:20:00"))[:3] == (
        "stop", 95.0, "2026-11-02T10:30:00")


def test_a_checked_candle_is_never_judged_twice():
    calm = [bar("2026-11-02T10:15:00", 100, 101, 99, 100)]
    out = replay(a_lot(), "long", calm, "2026-11-02T12:00:00")
    assert out["checked_until"] == "2026-11-02T10:30:00"
    revised = [bar("2026-11-02T10:15:00", 100, 101, 50, 100)]
    assert replay(out, "long", revised, "2026-11-02T13:00:00")["status"] == "open"


def test_a_half_written_candle_is_not_a_crash():
    holes = [bar("2026-11-02T10:15:00", 100, None, None, None),
             bar("2026-11-02T10:30:00", None, None, None, None)]
    out = replay(a_lot(), "long", holes, "2026-11-02T12:00:00")
    assert (out["status"], out["mark"]) == ("open", 100)


def test_a_lot_without_a_stop_only_leaves_at_its_deadline():
    crash = bar("2026-11-05T09:00:00", 50, 51, 40, 45)
    out = replay(a_lot(stop=None), "long", [crash], "2026-11-05T12:00:00")
    assert (out["status"], out["mark"]) == ("open", 45)


def test_advance_does_not_touch_its_input():
    lot = a_lot()
    before = json.dumps(lot)
    replay(lot, "long", [bar("2026-11-03T09:00:00", 91, 93, 90, 92)],
           "2026-11-03T12:00:00")
    assert json.dumps(lot) == before


def test_a_lot_earns_to_the_centime_what_the_real_engine_pays():
    """400 allers-retours tirés au sort : le jumeau et ``paper_router`` doivent
    rendre LE MÊME résultat net, sinon l'écart mesurerait nos arrondis."""
    rng = random.Random(20261227)
    opened, closed = "2026-11-02T10:00:00", "2026-11-04T11:00:00"
    for _ in range(400):
        symbol = rng.choice(["NESN.SW", "SAP.DE", "AAPL", "BTC-USD"])
        side, qty = rng.choice(["long", "short"]), rng.randint(1, 900)
        profile = rng.choice(sorted(fees.FEE_PROFILES))
        entry = round(rng.uniform(0.5, 900.0), rng.choice([2, 4, 6]))
        left_at = round(entry * rng.uniform(0.6, 1.5), rng.choice([2, 4, 6]))
        fx = rng.choice([1.0, round(rng.uniform(0.005, 1.4), 6)])
        real = Desk(profile)
        real.book.cash_chf = 1e9
        real.enter(opened, symbol, side, qty, entry, None, days=2, fx=fx)
        trade = real.leave(closed, symbol, left_at, "manual", fx=fx)
        out = twin.advance(
            twin._new_lot(qty, entry, 1.0, opened, None, plus_days(opened, 2), False),
            side, symbol, [bar("2026-11-04T10:00:00", left_at, left_at, left_at, left_at)],
            900, closed, lambda _instant: fx, profile)
        assert out["pnl_chf"] == trade["pnl_chf"], (symbol, side, qty, entry, left_at, fx)


# =========================================================================== #
#  Le vrai livre observé — ``observe``
# =========================================================================== #

def observed(desk, at, state=None):
    return twin.observe(state, desk.book.to_dict(), at)


def only_line(state):
    (line,) = state["lines"].values()
    return line


def test_an_entry_gives_birth_to_a_mirror_lot(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=12,
               repair="stop 97 -> 95")
    state = observed(desk, "2026-11-02T10:00:00")
    (line_id,) = state["lines"]
    line = only_line(state)
    assert line_id == "NESN.SW|long|2026-11-02T10:00:00"
    assert (line["reconstructed"], line["repaired"]) == (False, True)
    (lot,) = line["lots"]
    assert (lot["qty"], lot["price"], lot["stop"], lot["deadline"]) == (
        10, 100.0, 95.0, "2026-11-14T10:00:00")
    assert lot["deadline_assumed"] is False


def test_what_was_there_before_the_twin_is_rebuilt(desk):
    """Même code pour le passé : la ligne entière, sorties partielles comprises,
    avec le stop de DÉPART et non celui du moment."""
    desk.enter("2026-10-20T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=30)
    desk.leave("2026-10-22T10:00:00", "NESN.SW", 104.0, "risk", qty=4)
    desk.position("NESN.SW").stop_loss = 101.0
    line = only_line(observed(desk, "2026-11-02T10:00:00"))
    assert line["reconstructed"] is True
    assert [(l["qty"], l["price"], l["stop"]) for l in line["lots"]] == [(10, 100.0, 95.0)]


@pytest.mark.parametrize("horizon, deadline, assumed", [
    (12, "2026-11-14T10:00:00", False),
    (None, "2026-11-22T10:00:00", True),
])
def test_old_entries_without_a_dated_thesis(desk, horizon, deadline, assumed):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    row = desk.book.to_dict()
    for field in ("initial_stop", "thesis_deadline", "horizon_days"):
        row["positions"][0].pop(field)
    row["positions"][0]["horizon_days"] = horizon
    (lot,) = only_line(twin.observe(None, row, "2026-12-01T10:00:00"))["lots"]
    assert (lot["stop"], lot["deadline"], lot["deadline_assumed"]) == (
        95.0, deadline, assumed)


def test_an_old_closed_trade_keeps_the_stop_it_was_planned_with(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "short", 10, 100.0, 105.0)
    desk.leave("2026-11-03T10:00:00", "NESN.SW", 97.0, "threat")
    (lot,) = only_line(observed(desk, "2026-11-03T10:00:00"))["lots"]
    assert (lot["stop"], lot["status"], lot["diverged"]) == (105.0, "open", True)


def test_a_reinforcement_becomes_a_lot_of_its_own(desk):
    """Son prix se déduit du prix moyen ; son stop est celui du moment ; son
    échéance reste celle de l'idée de départ."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 15, 100.0, 94.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.enter("2026-11-04T11:30:00", "NESN.SW", "long", 6, 104.37, 96.0, days=40)
    state = observed(desk, "2026-11-04T11:30:00", state)
    assert [(l["qty"], l["price"], l["stop"], l["opened_at"], l["deadline"])
            for l in only_line(state)["lots"]] == [
        (15, 100.0, 94.0, "2026-11-02T10:00:00", "2026-11-12T10:00:00"),
        (6, 104.37, 96.0, "2026-11-04T11:30:00", "2026-11-12T10:00:00")]
    assert observed(desk, "2026-11-04T11:35:00", state)["lines"] == state["lines"]


@pytest.mark.parametrize("sold_first", [True, False])
def test_a_reinforcement_mixed_with_a_partial_exit(desk, sold_first):
    """Le prix moyen n'est recalculé que sur ce qui RESTAIT : l'ordre des deux
    opérations entre deux passages change la formule, pas le prix retrouvé."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 15, 100.0, 94.0)
    state = observed(desk, "2026-11-02T10:00:00")
    if sold_first:
        desk.leave("2026-11-04T11:30:00", "NESN.SW", 105.0, "risk", qty=5)
    desk.enter("2026-11-04T11:31:00", "NESN.SW", "long", 6, 104.37, 96.0)
    if not sold_first:
        desk.leave("2026-11-04T11:32:00", "NESN.SW", 105.0, "risk", qty=5)
    line = only_line(observed(desk, "2026-11-04T11:35:00", state))
    assert [(l["qty"], l["price"]) for l in line["lots"]] == [(15, 100.0), (6, 104.37)]


def test_a_line_reinforced_then_closed_between_two_passes(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 15, 100.0, 94.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.enter("2026-11-04T11:30:00", "NESN.SW", "long", 5, 104.0, 96.0)
    desk.leave("2026-11-05T09:30:00", "NESN.SW", 96.0, "stop")
    first, second = only_line(observed(desk, "2026-11-05T12:00:00", state))["lots"]
    assert (second["qty"], second["price"], second["stop"]) == (5, 104.0, 96.0)
    assert (second["mirrored"], first["mirrored"]) == (True, False)


def test_a_partial_exit_leaves_the_twin_whole(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.leave("2026-11-03T10:00:00", "NESN.SW", 103.0, "risk", qty=4)
    (lot,) = only_line(observed(desk, "2026-11-03T10:00:00", state))["lots"]
    assert (lot["qty"], lot["status"], lot["diverged"]) == (10, "open", False)


def test_a_reset_account_empties_the_twin(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = observed(desk, "2026-11-02T10:00:00")
    empty = pr.new_portfolio(10000.0, "ibkr", "2026-11-03T10:00:00").to_dict()
    after = twin.observe(state, empty, "2026-11-03T10:00:00")
    assert after["lines"] == {}
    assert after["started_at"] == state["started_at"]


def test_observe_is_pure(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.leave("2026-11-03T10:00:00", "NESN.SW", 95.0, "stop")
    book = desk.book.to_dict()
    before = json.dumps([state, book])
    twin.observe(state, book, "2026-11-03T10:00:00")
    assert json.dumps([state, book]) == before


@pytest.mark.parametrize("state", [
    None, [], "x", {}, {"version": 0}, {"version": 1, "started_at": "?", "lines": {}},
    {"version": 1, "started_at": "2026-11-01T10:00:00", "lines": []},
    {"version": 1, "started_at": "2026-11-01T10:00:00",
     "lines": {"NESN.SW|long|2026-11-02T10:00:00": {"lots": [{"qty": "dix"}]}}},
])
def test_an_unreadable_state_starts_again_from_the_book(desk, state):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    line = only_line(observed(desk, "2026-11-03T10:00:00", state))
    assert (line["lots"][0]["qty"], line["lots"][0]["stop"]) == (10, 95.0)


def test_a_damaged_line_is_rebuilt_whatever_is_missing(desk):
    """Chaque champ retiré ou abîmé, un par un : jamais d'exception, et la ligne
    renaît du vrai livre."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.leave("2026-11-03T10:00:00", "NESN.SW", 95.0, "stop")
    desk.run("2026-11-03T10:00:00")
    (line_id,) = store.load_twin(COACH)["lines"]
    whole = store.load_twin(COACH)["lines"][line_id]
    for broken in ({}, None, "x"):
        for path in ([[k] for k in whole] + [["seen", k] for k in whole["seen"]]
                     + [["lots", 0, k] for k in whole["lots"][0]]):
            state = store.load_twin(COACH)
            target = state["lines"][line_id]
            for step in path[:-1]:
                target = target[step]
            if broken is None:
                del target[path[-1]]
            else:
                target[path[-1]] = broken
            again = twin.observe(state, desk.book.to_dict(), "2026-11-03T10:05:00")
            lot = again["lines"][line_id]["lots"][0]
            assert (lot["qty"], lot["price"], lot["mirrored"]) == (10, 100.0, True), path
            view = twin.view(state, desk.book.to_dict(), {}, {}, "2026-11-03T10:05:00")
            assert view["rows"][0]["diff_chf"] == 0.0, path


@pytest.mark.parametrize("book", [
    None, [], {}, {"positions": None, "trades": 3},
    {"positions": [None, {}, {"symbol": 8001, "side": "long"}],
     "trades": [{"symbol": "A", "side": "long", "qty": 3, "entry_price": 1.0,
                 "entry_at": "2026-11-02T10:00:00", "exit_price": None}]},
])
def test_an_unreadable_line_of_the_book_is_skipped(book):
    assert twin.observe(None, book, "2026-11-02T10:00:00")["lines"] == {}


# =========================================================================== #
#  Un trade que le coach n'a pas touché vaut 0, exactement
# =========================================================================== #

def test_the_untouched_stop_is_copied(desk):
    desk.enter("2026-11-02T10:00:00", "SAP.DE", "long", 7, 200.13, 190.0, fx=0.931277,
               currency="EUR")
    desk.run("2026-11-02T10:00:00")
    # Écart d'ouverture : le vrai moteur sort à 188,41, au taux de l'instant.
    trade = desk.leave("2026-11-03T09:05:00", "SAP.DE", 188.41, "stop", fx=0.929871)
    desk.run("2026-11-03T09:05:00")
    (row,) = desk.view("2026-11-03T09:05:00")["rows"]
    assert row["twin"]["mirrored"] is True
    assert row["twin"]["pnl_chf"] == row["real"]["pnl_chf"] == trade["pnl_chf"]
    assert row["diff_chf"] == 0.0 and row["intervention"] == "none"
    assert desk.yahoo.calls == []                        # rien à télécharger


def test_the_deadline_is_copied(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "short", 10, 100.0, 105.0, days=3)
    desk.leave("2026-11-05T10:00:00", "NESN.SW", 97.31, "deadline")
    desk.run("2026-11-05T10:00:00")
    (row,) = desk.view("2026-11-05T10:05:00")["rows"]
    assert (row["diff_chf"], row["intervention"], row["matured"]) == (0.0, "none", True)


def test_a_reinforced_line_nobody_touched_is_worth_zero(desk):
    """Deux lots, un seul courtage : le minimum de 1,50 CHF n'est pas compté
    deux fois parce que le jumeau tient la ligne en deux morceaux."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 7, 100.03, 95.0)
    desk.run("2026-11-02T10:00:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 4, 103.11, 95.0)
    desk.run("2026-11-03T10:00:00")
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 95.0, "stop")
    desk.run("2026-11-04T10:00:00")
    (row,) = desk.view("2026-11-04T10:00:00")["rows"]
    assert (row["lots"], row["twin"]["mirrored"], row["diff_chf"]) == (2, True, 0.0)


def test_a_partial_exit_is_the_only_difference_left(desk):
    """Vendu 4 titres sur 10 en chemin, puis le stop de départ : l'écart est
    exactement ce que cette vente a changé."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    desk.leave("2026-11-03T10:00:00", "NESN.SW", 104.0, "risk", qty=4)
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 95.0, "stop")
    desk.run("2026-11-04T10:00:00")
    (row,) = desk.view("2026-11-04T10:00:00")["rows"]
    # réel : (+16 − 3) + (−30 − 3) = −20 ; jumeau : −50 − 3 = −53
    assert (row["real"]["pnl_chf"], row["twin"]["pnl_chf"]) == (-20.0, -53.0)
    assert (row["diff_chf"], row["intervention"]) == (33.0, "mixed")
    assert (row["real"]["exit_price"], row["real"]["exit_reason"]) == (98.6, "stop")


@pytest.mark.parametrize("days, assumed", [(10, False), (None, True)])
def test_a_deadline_announced_too_early_is_a_decision(desk, days, assumed):
    """Le coach peut écrire « deadline » comme raison AVANT l'échéance : ce n'est
    pas la règle qui l'a sorti. Une échéance supposée ne prouve rien non plus."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=days)
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 104.0, "deadline")
    line = only_line(observed(desk, "2026-11-04T10:00:00"))
    assert (line["lots"][0]["mirrored"], line["lots"][0]["deadline_assumed"]) == (
        False, assumed)
    row = desk.view("2026-11-04T10:00:00")["rows"][0]
    assert row["intervention"] == "early"


def test_the_twin_that_left_first_at_its_deadline_joins_the_real_exit(desk):
    """Le jumeau sort à l'échéance pendant une panne du vrai tick ; le vrai compte
    applique ensuite la MÊME règle : l'écart redevient 0, pas un bruit d'horaire."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                                ("2026-11-06T09:00", 108.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=2)
    desk.run("2026-11-04T10:20:00")
    assert exit_of(lots()[0])[0::2] == ("deadline", "2026-11-04T10:00:00")
    desk.leave("2026-11-04T10:25:00", "NESN.SW", 104.123, "deadline")
    desk.run("2026-11-04T10:25:00")
    assert exit_of(lots()[0])[1:3] == (104.123, "2026-11-04T10:25:00")
    assert desk.view("2026-11-04T10:25:00")["rows"][0]["diff_chf"] == 0.0


# =========================================================================== #
#  Le lot détaché vit sa vie — ``run``
# =========================================================================== #

def _tightened_and_stopped(desk):
    """Stop remonté de 95 à 106, touché le 4 ; le titre repart ensuite."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-04T09:00", 110.0),
        ("2026-11-04T17:30", 104.0), ("2026-11-12T17:30", 121.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=10)
    desk.run("2026-11-02T10:00:00")
    desk.position("NESN.SW").stop_loss = 106.0
    desk.run("2026-11-03T12:00:00")
    assert desk.yahoo.calls == []      # un stop plus serré tient : rien à relire
    desk.leave("2026-11-04T15:00:00", "NESN.SW", 106.0, "stop")


def test_a_tightened_stop_leaves_the_twin_alone_until_its_deadline(desk):
    _tightened_and_stopped(desk)
    desk.run("2026-11-04T15:00:00")
    row = desk.view("2026-11-04T15:00:00")["rows"][0]
    assert (row["twin"]["status"], row["real"]["pnl_chf"]) == ("open", 57.0)
    desk.run("2026-11-12T11:00:00")
    left_at = desk.yahoo.price("NESN.SW", ep("2026-11-12T10:00:00"))
    assert exit_of(lots()[0]) == ("deadline", left_at, "2026-11-12T10:00:00",
                                  round((left_at - 100.0) * 10 - 3.0, 2))
    view = desk.view("2026-11-12T11:00:00")
    row = view["rows"][0]
    assert (row["matured"], row["intervention"]) == (True, "tight_stop")
    assert row["diff_chf"] == round(57.0 - row["twin"]["pnl_chf"], 2) < 0
    assert view["by_intervention"] == {"tight_stop": {
        "n": 1, "real_chf": 57.0, "twin_chf": row["twin"]["pnl_chf"],
        "diff_chf": row["diff_chf"]}}


def test_a_restart_changes_nothing_even_after_three_days(desk):
    """L'état relu du disque puis trois jours d'arrêt : même sortie que le
    jumeau qui n'a jamais dormi."""
    _tightened_and_stopped(desk)
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-04T17:30", 104.0),
        ("2026-11-06T12:00", 93.0), ("2026-11-06T16:00", 104.0),
        ("2026-11-12T17:30", 121.0)])
    desk.run("2026-11-04T15:00:00")
    asleep = (store.twin_path(COACH)).read_bytes()
    for day in ("05", "06"):
        for hour in range(9, 18):
            desk.run("2026-11-%sT%02d:05:00" % (day, hour))
    awake = lots()[0]
    assert awake["exit_reason"] == "stop" and awake["exit_at"][:10] == "2026-11-06"

    (store.twin_path(COACH)).write_bytes(asleep)
    desk.run("2026-11-09T15:00:00")
    assert exit_of(lots()[0]) == exit_of(awake)


def test_a_loosened_stop_frees_the_lot_while_the_real_line_lives(desk):
    """Un renfort peut reculer le stop de toute la ligne : le premier lot n'est
    plus protégé, il se rejoue seul et saute sur SON stop."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-04T09:00", 98.0),
        ("2026-11-04T11:00", 94.0), ("2026-11-05T09:00", 99.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 5, 97.0, 90.0)
    desk.run("2026-11-03T10:00:00")
    desk.run("2026-11-04T12:00:00")
    first, second = lots()
    assert exit_of(first)[:2] == ("stop", 95.0)
    assert (second["status"], second["diverged"]) == ("open", False)
    row = desk.view("2026-11-04T12:00:00", prices={"NESN.SW": 96.0})["rows"][0]
    assert (row["intervention"], row["twin"]["status"]) == ("open", "open")
    # réel : 15 titres au prix moyen de 99 ; jumeau : −50 − 3, et 5 titres à 97
    assert row["real"]["pnl_chf"] == round((96 - 99) * 15 - 3.0, 2)
    assert row["twin"]["pnl_chf"] == round(-53.0 + (96 - 97) * 5 - 3.0, 2)


def test_a_line_from_last_summer_is_replayed_on_hourly_candles(desk):
    desk.yahoo.add("MC.PA", "europe", "CHF", [
        ("2026-08-03T09:00", 100.0), ("2026-08-20T10:00", 97.0),
        ("2026-08-20T15:00", 93.0), ("2026-09-10T09:00", 130.0)])
    desk.enter("2026-08-04T10:00:00", "MC.PA", "long", 10, 100.0, 95.0, days=30)
    desk.leave("2026-08-05T10:00:00", "MC.PA", 99.0, "threat")
    desk.run("2026-11-02T10:00:00")
    assert desk.yahoo.calls == [("MC.PA", "6mo", "60m")]
    assert exit_of(lots()[0])[:2] == ("stop", 95.0)
    row = desk.view("2026-11-02T10:00:00")["rows"][0]
    assert (row["reconstructed"], row["matured"]) == (True, True)


@pytest.mark.parametrize("zone", ["UTC", "America/New_York", "Asia/Tokyo"])
def test_the_machine_timezone_does_not_exist(desk, zone, rome_clock):
    """La CI est en UTC, le serveur à Rome : mêmes heures, mêmes prix."""
    def story():
        store.twin_path(COACH).unlink(missing_ok=True)
        desk.book = pr.new_portfolio(1000000.0, "ibkr", "2026-10-01T09:00:00")
        _tightened_and_stopped(desk)
        for at in ("2026-11-04T15:00:00", "2026-11-12T11:00:00"):
            desk.run(at)
        desk.yahoo.calls.clear()
        return store.load_twin(COACH), desk.view("2026-11-12T11:00:00")
    at_home = story()
    os.environ["TZ"] = zone
    time.tzset()
    assert story() == at_home


# =========================================================================== #
#  Le change — jamais par le cache du vrai compte
# =========================================================================== #

def _abroad(desk, symbol="SAP.DE", market="europe", currency="EUR"):
    """Sortie décidée mardi 3 ; le jumeau saute sur son stop jeudi 5."""
    desk.yahoo.add(symbol, market, currency, [
        ("2026-11-02T00:00", 200.0), ("2026-11-05T09:00", 191.0),
        ("2026-11-05T15:00", 185.0), ("2026-11-09T09:00", 210.0)])
    desk.yahoo.add(currency + "CHF=X", "fx", "CHF", [("2026-11-01T00:00", 0.90),
                                                     ("2026-11-11T00:00", 1.00)])
    desk.enter("2026-11-02T10:00:00", symbol, "long", 7, 200.0, 190.0, days=5,
               fx=0.91, currency=currency)
    desk.leave("2026-11-03T10:00:00", symbol, 201.0, "threat", fx=0.92)


def test_the_exit_is_converted_at_the_rate_of_that_day(desk):
    _abroad(desk)
    desk.run("2026-11-09T11:00:00")
    # la bougie du 5 se ferme à minuit, heure de Londres
    close = desk.yahoo.price("EURCHF=X", ep("2026-11-06T01:00:00"))
    (lot,) = lots()
    assert (lot["exit_at"][:10], lot["exit_fx"], lot["fx_assumed"]) == (
        "2026-11-05", close, False)
    assert lot["pnl_chf"] == round((190.0 - 200.0) * 7 * close - 3.0, 2)


def test_a_weekend_exit_takes_the_last_known_rate(desk):
    """La crypto cote le samedi, pas le change : dernière clôture d'avant."""
    _abroad(desk, "SOL-USD", "crypto", "USD")
    desk.yahoo.add("SOL-USD", "crypto", "USD", [
        ("2026-11-02T00:00", 200.0), ("2026-11-07T10:00", 195.0),
        ("2026-11-07T18:00", 180.0)])
    desk.book.trades[0].thesis_deadline = "2026-11-20T10:00:00"
    desk.run("2026-11-09T11:00:00")
    (lot,) = lots()
    assert lot["exit_at"][:10] == "2026-11-07"                       # un samedi
    assert lot["exit_fx"] == desk.yahoo.price("USDCHF=X", ep("2026-11-07T01:00:00"))


def test_the_shared_currency_cache_is_never_touched(desk, monkeypatch):
    """``quotes._FX_CACHE`` sert au VRAI compte pendant 10 minutes : le jumeau
    pourrait faire exécuter un ordre réel sur un taux un peu plus vieux."""
    monkeypatch.setattr(quotes, "_FX_CACHE", {"EUR": (0.5, 0.0)})
    monkeypatch.setattr(quotes, "fx_to_chf",
                        lambda *a, **kw: pytest.fail("cache du vrai compte"))
    _abroad(desk)
    desk.run("2026-11-09T11:00:00")
    desk.view("2026-11-09T11:00:00")
    assert lots()[0]["status"] == "closed"
    assert quotes._FX_CACHE == {"EUR": (0.5, 0.0)}


@pytest.mark.parametrize("trouble", ["down", "empty", "unknown"])
def test_without_a_rate_the_entry_rate_is_used_and_flagged(desk, trouble):
    _abroad(desk)
    getattr(desk.yahoo, trouble).add("EURCHF=X")
    desk.run("2026-11-09T11:00:00")
    (lot,) = lots()
    assert (lot["status"], lot["exit_fx"], lot["fx_assumed"]) == ("closed", 0.92, True)


def test_the_currency_source_is_injectable(desk):
    asked = []

    def rate(currency, instant):
        asked.append((currency, iso_of(instant)))
        return 0.8 if len(asked) == 1 else None
    _abroad(desk)
    desk.run("2026-11-09T11:00:00", fetch_fx=rate)
    (lot,) = lots()
    assert asked == [("EUR", lot["exit_at"])] and lot["exit_fx"] == 0.8
    assert desk.yahoo.pairs_read() == []


def test_a_title_the_real_account_sold_is_still_priced(desk):
    """L'écran n'a de cours que pour les lignes OUVERTES du vrai compte : le
    latent du jumeau se chiffre sur son dernier cours lu, au taux de ce jour."""
    _abroad(desk)
    desk.run("2026-11-04T12:00:00")
    (lot,) = lots()
    assert lot["mark"] == desk.yahoo.price("SAP.DE", ep("2026-11-04T12:00:00"))
    assert lot["mark_fx"] == desk.yahoo.price("EURCHF=X", ep("2026-11-04T12:00:00"))
    row = desk.view("2026-11-04T12:00:00")["rows"][0]
    assert row["twin"]["pnl_chf"] == round(
        (lot["mark"] - 200.0) * 7 * lot["mark_fx"] - 3.0, 2)
    assert row["twin"]["stale"] is False
    assert desk.view("2026-11-20T12:00:00")["rows"][0]["twin"]["stale"] is True


# =========================================================================== #
#  Le réseau, borné — un passage ne doit jamais retarder le vrai tick
# =========================================================================== #

@pytest.mark.parametrize("since, now, plan", [
    ("2026-11-04T09:15:00", "2026-11-04T17:00:00", ("1d", "15m")),
    ("2026-11-03T17:30:00", "2026-11-04T09:20:00", ("5d", "15m")),
    ("2026-11-04T10:00:00", "2026-11-10T10:00:00", ("5d", "15m")),
    ("2026-11-04T10:00:00", "2026-11-10T10:01:00", ("1mo", "15m")),
    ("2026-11-04T10:00:00", "2026-12-03T10:00:00", ("1mo", "15m")),
    ("2026-11-04T10:00:00", "2026-12-04T10:00:00", ("3mo", "60m")),
    ("2026-08-10T10:00:00", "2026-11-03T09:00:00", ("3mo", "60m")),
    ("2026-08-10T10:00:00", "2026-11-05T10:00:00", ("6mo", "60m")),
    ("2026-05-20T10:00:00", "2026-11-05T10:00:00", ("6mo", "60m")),
    ("2026-05-10T10:00:00", "2026-11-05T10:00:00", ("2y", "60m")),
])
def test_the_window_goes_back_to_the_last_candle_read(since, now, plan):
    assert twin.fetch_plan(since, now) == plan
    assert twin.fetch_plan(ep(since), ep(now)) == plan


def _orphans(desk, count, at="2026-11-03T10:00:00"):
    """``count`` titres vendus par décision : autant de lots à relire."""
    names = ["T%02d.PA" % i for i in range(count)]
    for name in names:
        desk.yahoo.add(name, "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                               ("2026-12-02T09:00", 110.0)])
        desk.enter("2026-11-02T10:00:00", name, "long", 10, 100.0, 95.0, days=20)
        desk.leave(at, name, 101.0, "threat")
    return names


def test_at_most_four_titles_per_pass_and_the_unread_first(desk):
    names = _orphans(desk, 6)
    desk.run("2026-11-03T10:00:00")
    assert desk.yahoo.titles_read() == names[:4]
    assert desk.view("2026-11-03T10:00:00")["n_pending_scan"] == 2
    desk.yahoo.calls.clear()
    desk.run("2026-11-03T10:05:00")
    assert desk.yahoo.titles_read() == names[4:]
    assert desk.view("2026-11-03T10:05:00")["n_pending_scan"] == 0


def test_a_title_is_read_once_an_hour_and_every_six_hours_at_night(desk):
    _orphans(desk, 1)
    read = []
    for hour in range(10, 34):
        at = plus_days("2026-11-03T00:00:00", hour / 24.0)
        desk.yahoo.calls.clear()
        desk.run(at)
        desk.run(plus_days(at, 25 / 1440.0))
        read += [at[8:16]] * len(desk.yahoo.calls)
    assert read == ["03T10:00", "03T11:00", "03T12:00", "03T13:00", "03T14:00",
                    "03T15:00", "03T16:00", "03T17:00", "03T23:00", "04T05:00",
                    "04T09:00"]                          # la place a rouvert


@pytest.mark.parametrize("trouble", ["down", "empty", "unknown"])
def test_one_failure_ends_the_pass_and_does_not_block_the_others(desk, trouble):
    """Une panne Yahoo coûte trois essais de vingt secondes PAR titre : on n'en
    paie qu'un. Le titre fautif attend son tour, il ne barre pas la route."""
    names = _orphans(desk, 3)
    getattr(desk.yahoo, trouble).add(names[0])
    desk.run("2026-11-03T10:00:00")
    assert desk.yahoo.titles_read() == names[:1]
    desk.run("2026-11-03T10:05:00")
    assert desk.yahoo.titles_read() == names                 # pas de second essai
    assert [lot["mark"] is None for lot in lots()] == [True, False, False]


def test_a_dead_currency_also_ends_the_pass(desk):
    _abroad(desk)
    names = _orphans(desk, 2)
    desk.yahoo.down.add("EURCHF=X")
    desk.run("2026-11-09T11:00:00")
    assert desk.yahoo.calls[-1][0] == "EURCHF=X"
    assert len(desk.yahoo.calls) == 2 and desk.yahoo.titles_read() == ["SAP.DE"]
    desk.run("2026-11-09T11:05:00")
    assert desk.yahoo.titles_read()[1:] == names


def test_a_slow_pass_stops_and_keeps_what_it_has(desk, monkeypatch):
    """Chaque téléchargement prend 20 s : après le deuxième, les 30 s sont
    dépassées. Ce qui est lu est sauvé, le reste passe au passage suivant."""
    names = _orphans(desk, 4)
    clock = [1000.0]
    monkeypatch.setattr(twin, "_clock", lambda: clock[0])

    def slow(symbol, range_, interval):
        clock[0] += 20.0
        return quotes.get_candles(symbol, range_, interval)
    out = desk.run("2026-11-03T10:00:00", fetch_candles=slow)
    assert (out["saved"], out["scanned"]) == (True, names[:2])
    assert [lot["mark"] is None for lot in lots()] == [False, False, True, True]
    assert desk.run("2026-11-03T10:05:00", fetch_candles=slow)["scanned"] == names[2:]


def test_the_limits_are_the_agreed_ones():
    assert (twin.MAX_FETCH_PER_RUN, twin.MAX_RUN_S) == (4, 30)
    assert (twin.SCAN_EVERY_S, twin.SCAN_CLOSED_S) == (3600, 21600)
    assert (twin.MIN_SAMPLE, twin.DEFAULT_HORIZON_D) == (30, 20)


def test_one_reading_per_currency_and_per_pass(desk):
    names = _orphans(desk, 3)
    for name in names:
        market, _currency, times, values, wiggle = desk.yahoo.titles[name]
        desk.yahoo.titles[name] = (market, "EUR", times, values, wiggle)
    for trade in desk.book.trades:
        trade.currency = "EUR"
    desk.yahoo.add("EURCHF=X", "fx", "CHF", [("2026-11-01T00:00", 0.93)])
    desk.run("2026-11-03T10:00:00")
    assert desk.yahoo.calls[1] == ("EURCHF=X", "2y", "1d")
    assert (len(desk.yahoo.titles_read()), len(desk.yahoo.pairs_read())) == (3, 1)


def test_a_window_too_short_is_widened(desk):
    """Cinq jours de crypto sont cinq jours CIVILS : après cinq jours et demi
    d'arrêt, le stop touché le premier soir serait resté invisible."""
    desk.yahoo.add("SOL-USD", "crypto", "CHF", [
        ("2026-11-02T12:00", 100.0), ("2026-11-02T18:00", 90.0),
        ("2026-11-03T06:00", 100.0)])
    desk.enter("2026-11-02T12:00:00", "SOL-USD", "long", 10, 99.0, 95.0, days=20)
    desk.leave("2026-11-02T12:05:00", "SOL-USD", 99.0, "threat")
    desk.run("2026-11-08T00:30:00")
    assert [c[1:] for c in desk.yahoo.calls] == [("5d", "15m"), ("1mo", "15m")]
    assert exit_of(lots()[0])[:2] == ("stop", 95.0)
    assert exit_of(lots()[0])[2][:10] == "2026-11-02"


# =========================================================================== #
#  Pas de données n'est pas un résultat
# =========================================================================== #

def test_a_line_without_any_candle_is_unmeasured_and_heals(desk):
    (name,) = _orphans(desk, 1)
    desk.yahoo.empty.add(name)
    desk.run("2026-11-03T10:00:00")
    view = desk.view("2026-11-03T10:00:00")
    assert view["rows"][0]["twin"]["status"] == "unmeasured"
    assert view["rows"][0]["diff_chf"] is None
    assert (view["n_unmeasured"], view["n_pending_scan"], view["total"]["n"]) == (1, 0, 0)

    desk.yahoo.empty.clear()
    desk.run("2026-11-03T15:00:00")                 # pas avant 6 heures
    assert desk.view("2026-11-03T15:00:00")["n_unmeasured"] == 1
    desk.run("2026-11-03T16:00:00")
    view = desk.view("2026-11-03T16:00:00")
    assert (view["n_unmeasured"], view["total"]["n"]) == (0, 1)


def test_an_outage_is_not_a_verdict_until_it_lasts(desk):
    """Un titre radié ne rend jamais « inconnu » : le client lève une panne. Au
    bout de huit échecs on cesse d'annoncer une reconstitution en cours."""
    (name,) = _orphans(desk, 1)
    desk.yahoo.down.add(name)
    for hours in range(0, 12):
        desk.run(plus_days("2026-11-03T10:00:00", hours * 0.25))
        view = desk.view("2026-11-10T10:00:00")
        expected = (0, 1) if hours >= 7 else (1, 0)
        assert (view["n_pending_scan"], view["n_unmeasured"]) == expected


def test_a_title_silent_since_the_entry_is_unmeasured_after_five_days(desk):
    (name,) = _orphans(desk, 1)
    old = [bar("2026-10-30T09:00:00", 100, 101, 99, 100)]
    desk.run("2026-11-03T10:00:00", fetch_candles=lambda *a: old)
    assert desk.view("2026-11-03T10:00:00")["n_pending_scan"] == 1
    desk.run("2026-11-08T10:00:00", fetch_candles=lambda *a: old)
    assert desk.view("2026-11-08T10:00:00")["n_unmeasured"] == 1


# =========================================================================== #
#  Le fichier, l'interrupteur, les pannes
# =========================================================================== #

def test_switched_off_there_is_no_file_and_no_network(desk, monkeypatch):
    monkeypatch.setattr(twin, "TWIN_BOOK", False)
    _orphans(desk, 2)
    assert desk.run("2026-11-03T10:00:00") == {"ran": False, "reason": "off"}
    assert not store.twin_path(COACH).exists() and desk.yahoo.calls == []
    assert desk.view("2026-11-03T10:00:00") == {"enabled": False}


def test_nothing_new_nothing_written(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    assert desk.run("2026-11-02T10:00:00")["saved"] is True
    before = store.twin_path(COACH).read_bytes()
    assert desk.run("2026-11-02T10:05:00")["saved"] is False
    assert store.twin_path(COACH).read_bytes() == before
    assert store.load_twin(COACH)["updated_at"] == "2026-11-02T10:00:00"


def test_the_first_pass_dates_the_start_even_on_an_empty_book(desk):
    desk.run("2026-11-02T09:05:00")
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    view = desk.view("2026-11-02T10:00:00")
    assert (view["started_at"], view["since"], view["n_reconstructed"]) == (
        "2026-11-02T09:05:00", "2026-11-02T10:00:00", 0)


@pytest.mark.parametrize("content", ["{pas du json", "[]", '{"positions": 3}', None])
def test_an_unreadable_real_book_is_left_exactly_as_it_is(desk, content):
    """``store.load_portfolio`` renommerait le fichier : ce n'est pas au jumeau
    de toucher au vrai livre, ni d'oublier ses lignes pour autant."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    before = store.twin_path(COACH).read_bytes()
    path = store.portfolio_path(COACH)
    if content is None:
        path.unlink()
    else:
        path.write_text(content, encoding="utf-8")
    assert twin.run("2026-11-02T10:05:00") == {"ran": False, "reason": "no_book"}
    assert store.twin_path(COACH).read_bytes() == before
    assert sorted(p.name for p in store.DATA_DIR.iterdir()) == sorted(
        ["coach.twin.json"] + ([] if content is None else ["coach.json"]))
    assert content is None or path.read_text(encoding="utf-8") == content


def test_a_corrupt_twin_file_starts_again(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    store.twin_path(COACH).write_text("{cassé", encoding="utf-8")
    assert desk.run("2026-11-02T10:05:00")["ran"] is True
    assert (lots()[0]["qty"], lots()[0]["stop"]) == (10, 95.0)


def test_two_passes_never_overlap(desk):
    _orphans(desk, 1)
    with twin._LOCK:
        assert desk.run("2026-11-03T10:00:00") == {"ran": False, "reason": "busy"}
    assert desk.yahoo.calls == []
    assert desk.run("2026-11-03T10:00:00")["ran"] is True


@pytest.mark.parametrize("now", [None, "", "hier", 1e300])
def test_run_never_raises_on_a_broken_clock(desk, now):
    store.save_portfolio(COACH, desk.book.to_dict())
    assert twin.run(now) == {"ran": False, "reason": "clock"}


def test_run_never_raises_when_the_disk_refuses(desk, monkeypatch):
    monkeypatch.setattr(store, "save_twin", _boom)
    assert desk.run("2026-11-02T10:00:00") == {"ran": False, "reason": "error"}
    monkeypatch.undo()


def test_a_bug_on_one_title_saves_the_others(desk, monkeypatch):
    names = _orphans(desk, 3)
    real_advance = twin.advance

    def touchy(lot, side, symbol, *rest):
        if symbol == names[1]:
            raise ZeroDivisionError("bogue")
        return real_advance(lot, side, symbol, *rest)
    monkeypatch.setattr(twin, "advance", touchy)
    out = desk.run("2026-11-03T10:00:00")
    assert (out["saved"], out["scanned"]) == (True, names)
    assert [lot["mark"] is None for lot in lots()] == [False, True, False]


def test_the_twin_file_is_never_an_account(desk):
    from backend.bots.paper import newswatch, radar, weekly
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    assert store.twin_path(COACH).is_file()
    assert [name for name, _ in newswatch._discover_portfolios()] == [COACH]
    assert [name for name, _ in weekly._discover_accounts()] == [COACH]
    assert radar._users_with_portfolio() == [COACH]
    assert store.list_vault_users() == []
    assert ".twin.json" in weekly._AUX_SUFFIXES
    with pytest.raises(ValueError):
        store.portfolio_path("coach.twin")
    with pytest.raises(ValueError):
        store.twin_path("../coach")


# =========================================================================== #
#  Le cinquième volet de ``maybe_run``
# =========================================================================== #

def _hook(order, now, twin_fn=None, **over):
    def step(name):
        return lambda now_iso: order.append((name, now_iso))
    fns = {"tick_fn": step("tick"), "snapshot_fn": step("photo"),
           "pass_fn": step("passe"), "guardian_fn": step("gardien")}
    fns.update(over)
    return coach_trader.maybe_run(now=now.replace(tzinfo=ROME),
                                  twin_fn=twin_fn or step("jumeau"), **fns)


@pytest.mark.real_coach_trader
def test_the_twin_comes_last_on_both_paths():
    order = []
    _hook(order, datetime(2026, 11, 2, 9, 5))
    _hook(order, datetime(2026, 11, 2, 9, 10))
    before, slot = "2026-11-02T09:05:00", "2026-11-02T09:10:00"
    assert order == [("tick", before), ("photo", before), ("gardien", before),
                     ("jumeau", before), ("tick", slot), ("photo", slot),
                     ("passe", slot), ("jumeau", slot)]


@pytest.mark.real_coach_trader
@pytest.mark.parametrize("minute", [5, 10])
def test_the_twin_passes_even_when_everything_else_is_down(minute):
    order = []
    _hook(order, datetime(2026, 11, 2, 9, minute), tick_fn=_boom, snapshot_fn=_boom,
          pass_fn=_boom, guardian_fn=_boom)
    assert [name for name, _iso in order] == ["jumeau"]


@pytest.mark.real_coach_trader
@pytest.mark.parametrize("minute", [5, 10])
def test_a_broken_twin_changes_nothing_in_the_report(minute, tmp_path, monkeypatch):
    now = datetime(2026, 11, 2, 9, minute)
    healthy = _hook([], now)
    monkeypatch.setattr(store, "DATA_DIR", tmp_path / "neuf")
    assert _hook([], now, twin_fn=_boom) == healthy
    assert "twin" not in healthy


@pytest.mark.real_coach_trader
def test_the_default_volet_is_the_real_twin(desk):
    desk.enter("2026-11-02T09:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    store.save_portfolio(COACH, desk.book.to_dict())
    _hook([], datetime(2026, 11, 2, 9, 5), twin_fn=coach_trader._default_twin)
    assert store.load_twin(COACH)["updated_at"] == "2026-11-02T09:05:00"


# =========================================================================== #
#  La page du coach — ``GET /coach-trader``
# =========================================================================== #

def test_the_page_carries_the_twin(tmp_path, monkeypatch):
    client, _market = make_client(tmp_path, monkeypatch)
    page = client.get("/api/paper/coach-trader").json()
    assert (page["twin"]["enabled"], page["twin"]["n_lines"]) == (True, 0)
    monkeypatch.setattr(twin, "TWIN_BOOK", False)
    assert client.get("/api/paper/coach-trader").json()["twin"] == {"enabled": False}


def test_a_broken_twin_never_breaks_the_page(tmp_path, monkeypatch):
    client, _market = make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(twin, "view", _boom)
    answer = client.get("/api/paper/coach-trader")
    assert answer.status_code == 200
    assert answer.json()["twin"] is None and answer.json()["capital"]


# =========================================================================== #
#  Compter — ``view``
# =========================================================================== #

CONTRACT = {
    "": ["enabled", "min_sample", "started_at", "updated_at", "since", "n_lines",
         "n_reconstructed", "n_unmeasured", "n_pending_scan", "total", "matured",
         "verdict", "by_intervention", "rows"],
    "total": ["n", "real_chf", "twin_chf", "diff_chf"],
    "matured": ["n", "real_chf", "twin_chf", "diff_chf", "real_wins", "twin_wins",
                "mean_diff_chf", "ci_low_chf", "ci_high_chf", "real_days",
                "twin_days"],
    "row": ["id", "symbol", "side", "currency", "qty", "opened_at", "reconstructed",
            "repaired", "lots", "matured", "intervention", "real", "twin",
            "diff_chf"],
    "real": ["status", "pnl_chf", "exit_at", "exit_price", "exit_reason", "days"],
    "twin": ["status", "pnl_chf", "exit_at", "exit_price", "exit_reason", "days",
             "stop", "deadline", "deadline_assumed", "mirrored", "stale"],
}


def test_the_view_keeps_the_contract_with_the_screen(desk):
    _tightened_and_stopped(desk)
    desk.run("2026-11-12T11:00:00")
    desk.enter("2026-11-12T11:00:00", "SAP.DE", "short", 3, 200.0, 210.0, days=5)
    view = desk.view("2026-11-12T12:00:00", prices={"SAP.DE": 199.0})
    assert list(view) == CONTRACT[""]
    assert list(view["total"]) == CONTRACT["total"]
    assert list(view["matured"]) == CONTRACT["matured"]
    for row in view["rows"]:
        assert list(row) == CONTRACT["row"]
        assert list(row["real"]) == CONTRACT["real"]
        assert list(row["twin"]) == CONTRACT["twin"]
    assert [r["symbol"] for r in view["rows"]] == ["SAP.DE", "NESN.SW"]   # récent d'abord
    assert json.loads(json.dumps(view)) == view

    closed = view["rows"][1]
    assert (closed["real"]["days"], closed["twin"]["days"]) == (2.2, 10.0)
    still = view["rows"][0]
    assert (still["real"]["exit_at"], still["twin"]["exit_reason"]) == (None, None)
    # même cours, même quantité, mêmes frais des deux côtés : écart nul
    assert still["real"]["pnl_chf"] == still["twin"]["pnl_chf"] == 0.0
    assert (view["total"]["n"], view["matured"]["n"]) == (2, 1)


def test_an_empty_book_has_an_empty_view():
    empty = pr.new_portfolio(10000.0, "ibkr", "2026-11-02T10:00:00").to_dict()
    view = twin.view(None, empty, {}, {}, "2026-11-02T10:00:00")
    assert (view["n_lines"], view["rows"], view["since"]) == (0, [], None)
    assert (view["verdict"], view["by_intervention"]) == ("too_few", {})
    assert (view["matured"]["mean_diff_chf"], view["matured"]["ci_low_chf"]) == (None, None)
    assert view["started_at"] == "2026-11-02T10:00:00" and view["updated_at"] is None


def test_the_screen_never_lags_behind_the_real_book(desk):
    """Entre deux passages, une ligne neuve est déjà là et une ligne vendue
    attend sa lecture — sans rien écrire."""
    desk.run("2026-11-02T09:00:00")
    before = store.twin_path(COACH).read_bytes()
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    view = desk.view("2026-11-02T10:01:00", prices={"NESN.SW": 101.0})
    assert view["rows"][0]["diff_chf"] == 0.0
    desk.leave("2026-11-02T10:02:00", "NESN.SW", 101.0, "manual")
    view = desk.view("2026-11-02T10:03:00")
    assert (view["n_pending_scan"], view["total"]["n"]) == (1, 0)
    assert view["rows"][0]["real"]["pnl_chf"] == 7.0
    assert store.twin_path(COACH).read_bytes() == before


def test_an_open_line_without_a_quote_is_not_worth_zero(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    view = desk.view("2026-11-02T10:01:00")
    row = view["rows"][0]
    assert (row["real"]["pnl_chf"], row["twin"]["pnl_chf"], row["diff_chf"]) == (
        None, None, None)
    assert row["twin"]["stale"] is True and view["total"]["n"] == 0


def test_an_early_loss_of_the_twin_waits_for_its_deadline(desk):
    """Compter tout de suite les jumeaux stoppés, et plus tard seulement les
    gagnants, ferait pencher le verdict contre le jumeau."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                                ("2026-11-04T09:00", 90.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=10)
    desk.leave("2026-11-02T11:00:00", "NESN.SW", 100.0, "threat")
    desk.run("2026-11-04T12:00:00")
    view = desk.view("2026-11-04T12:00:00")
    assert view["rows"][0]["twin"]["status"] == "closed"
    assert (view["total"]["n"], view["matured"]["n"]) == (1, 0)
    assert view["by_intervention"] == {}
    assert desk.view("2026-11-12T10:00:00")["matured"]["n"] == 1


def test_an_old_line_is_judged_with_the_fees_it_really_paid(desk):
    """Le compte a changé de courtier : le jumeau d'une ligne d'avant paie le
    même barème qu'elle, sinon l'écart mesurerait le changement de courtier."""
    desk.book.fee_profile = "yuh"
    _tightened_and_stopped(desk)
    desk.book.fee_profile = "ibkr"
    desk.run("2026-11-12T11:00:00")
    left_at = lots()[0]["exit_price"]
    same = Desk("yuh")
    same.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    expected = same.leave("2026-11-12T10:00:00", "NESN.SW", left_at, "deadline")
    row = desk.view("2026-11-12T11:00:00")["rows"][0]
    assert row["twin"]["pnl_chf"] == expected["pnl_chf"] == lots()[0]["pnl_chf"]


@pytest.mark.parametrize("side, exits, kind", [
    ("long", [("stop", 95.0, 95.0)], "none"),
    ("long", [("stop", 101.0, 101.0)], "tight_stop"),
    ("short", [("stop", 99.0, 99.0)], "tight_stop"),
    ("long", [("stop", 92.0, 92.0)], "mixed"),               # stop RECULÉ
    ("long", [("stop", 95.0, None)], "none"),                # avant le 11/11/2026
    ("long", [("stop", 101.0, None)], "tight_stop"),
    ("long", [("limit_fill", 120.0, 95.0)], "target"),
    ("long", [("target", 120.0, 95.0)], "early"),
    ("long", [("manual", 101.0, 95.0)], "early"),
    ("long", [("", 101.0, 95.0)], "early"),
    ("long", [("risk", 101.0, 95.0), ("threat", 99.0, 95.0)], "early"),
    ("long", [("risk", 101.0, 95.0), ("stop", 95.0, 95.0)], "mixed"),
])
def test_what_the_coach_changed_is_named(desk, side, exits, kind):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", side, 10, 100.0,
               95.0 if side == "long" else 105.0)
    for hour, (reason, price, final) in enumerate(exits, start=11):
        desk.leave("2026-11-02T%02d:00:00" % hour, "NESN.SW", price, reason,
                   qty=10 // len(exits))
        desk.book.trades[-1].final_stop = final
    assert desk.view("2026-11-03T10:00:00")["rows"][0]["intervention"] == kind


def _portfolio_of(diffs):
    """Un compte sans frais dont chaque ligne ``i`` vaut ``diffs[i]`` d'écart :
    le réel sort à 100 + écart, le jumeau à 100, à l'échéance."""
    desk = Desk("tv_paper")
    tape = {}
    for i, diff in enumerate(diffs):
        name = "T%02d.PA" % i
        desk.enter("2026-10-05T10:00:00", name, "long", 1, 100.0, 50.0, days=4)
        desk.leave("2026-10-06T10:00:00", name, 100.0 + diff, "threat")
        tape[name] = [bar("2026-10-05T09:00:00", 100, 101, 99, 100),
                      bar("2026-10-09T10:00:00", 100, 101, 99, 100)]
    for minutes in range(0, 5 * (len(diffs) // 4 + 1), 5):
        desk.run(plus_days("2026-11-02T10:00:00", minutes / 1440.0),
                 fetch_candles=lambda symbol, _range, _interval: tape[symbol])
    return desk.view("2026-11-02T12:00:00")


@pytest.mark.parametrize("count, shift, verdict", [
    (29, 9.0, "too_few"), (30, 0.5, "unclear"),
    (30, 9.0, "active_better"), (30, -9.0, "twin_better"),
])
def test_the_verdict_and_its_interval(count, shift, verdict):
    diffs = [shift + (10.0 if i % 2 else -10.0) for i in range(count)]
    view = _portfolio_of(diffs)
    matured, mean = view["matured"], sum(diffs) / count
    spread = math.sqrt(sum((d - mean) ** 2 for d in diffs) / (count - 1))
    t = {29: 2.04841, 30: 2.04523}[count]                    # tables de Student
    assert (matured["n"], view["verdict"]) == (count, verdict)
    assert matured["mean_diff_chf"] == round(mean, 2)
    assert matured["ci_low_chf"] == round(mean - t * spread / math.sqrt(count), 2)
    assert matured["ci_high_chf"] == round(mean + t * spread / math.sqrt(count), 2)
    assert matured["real_wins"] == sum(1 for d in diffs if d > 0)
    assert (matured["twin_wins"], matured["real_days"], matured["twin_days"]) == (0, 1.0, 4.0)
    assert view["by_intervention"]["early"]["n"] == count


def test_thirty_untouched_trades_prove_nothing():
    """Trente écarts nuls : intervalle réduit à 0, qui CONTIENT 0."""
    view = _portfolio_of([0.0] * 30)
    assert (view["verdict"], view["matured"]["ci_low_chf"]) == ("unclear", 0.0)


@pytest.mark.parametrize("nu, t", [
    (1, 12.7062), (2, 4.3027), (3, 3.1824), (5, 2.5706), (10, 2.2281), (20, 2.0860),
    (29, 2.0452), (60, 2.0003), (120, 1.9799)])
def test_the_student_quantile_matches_the_tables(nu, t):
    assert twin._t95(nu) == pytest.approx(t, rel=0.002)
