"""Livre jumeau MÉCANIQUE du coach (27/12/2026) — tests 100 % hors ligne.

Ce que ce fichier protège, dans l'ordre d'importance :

1. **le vrai compte est identique à l'octet près** avec le jumeau, sans lui, et
   avec un jumeau qui plante, dans de vrais cycles de veille
   (:func:`test_the_real_account_is_byte_identical`) ;
2. le résultat d'un lot est la formule EXACTE du moteur réel, au centime ;
3. un trade auquel le coach n'a pas touché vaut un écart de 0, exactement ;
4. un arrêt du serveur ne change aucun résultat.

Les livres sont fabriqués par le VRAI moteur d'ordres (:class:`Desk`), et les
cours par un Yahoo de poche (:class:`FakeYahoo`) qui parle le format BRUT du
vrai : le parseur et les fenêtres de ``quotes`` sont donc réellement traversés.
"""
import bisect
import json
import logging
import math
import os
import random
import time
import types
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from backend.bots import paper_router as pr
from backend.bots.paper import (coach, convergence, fees, models, newswatch,
                                price_alerts, quotes, store, twin)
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
    présent. ``delay_s`` imite le différé de 15 minutes des places européennes,
    ``reading_s`` le temps que prend chaque lecture."""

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
        self.reading_s = 0.0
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
        self.now += self.reading_s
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


NO_NEWS = ('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>'
           '<title>rien</title></channel></rss>')


@pytest.fixture
def muted(monkeypatch):
    _mute(monkeypatch)


def _mute(m):
    """Les sources du guetteur qui ne passent pas par ``fetch``, éteintes."""
    m.setattr(newswatch, "load_x_accounts", lambda: [])
    m.setattr(newswatch, "_reddit_url", lambda subs=None: "")
    m.setattr(newswatch, "_bsky_urls", lambda queries: [])
    m.setattr(newswatch, "pressefi_feeds", lambda: [])


def _watch(now, **steps):
    """Un cycle ENTIER du guetteur, sans une dépêche. Chaque volet se remplace."""
    fields = {name: lambda *a, **kw: None for name in (
        "backup_check", "weekly_check", "alert_quote", "judge", "converge",
        "translate")}
    fields.update(fetch=lambda url: NO_NEWS, notifier=lambda *a, **kw: True,
                  tg_cfg={"token": "t", "chat_id": "c"}, sleep=lambda s: None)
    fields.update(steps)
    return newswatch.run_once(now=now, **fields)


# =========================================================================== #
#  LE test clé — le vrai compte, à l'octet près
#
#  Trois semaines de la vie du compte (changement d'heure du 25/10 compris),
#  jouées de bout en bout par ``newswatch.run_once`` : entrée, renfort, stop
#  resserré puis touché, sortie partielle, stop de départ, embuscade, échéance,
#  sortie décidée, objectif, et un ordre passé par la CONVERGENCE, en fin de
#  cycle. Trois fois : jumeau allumé, coupé, et en panne.
#
#  Chaque lecture de Yahoo prend du temps, et les cours ET les taux bougent sans
#  arrêt : un jumeau qui lirait AVANT un ordre réel en changerait le prix, un
#  jumeau qui remplirait le cache de change en changerait le taux.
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
# Le digest décide à la toute fin d'un cycle où le jumeau a deux titres à relire.
DIGEST_AT = "2026-10-21T15:35"
DIGEST = [_entry("buy", "NOVN.SW", 15, 94.0, 125.0, 10)]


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
    yahoo.add("NOVN.SW", "europe", "CHF", [
        ("2026-10-12T09:00", 100.0), ("2026-10-29T17:30", 106.0)], wiggle=0.002)
    yahoo.add("EURCHF=X", "fx", "CHF", [("2026-10-12T00:00", 0.930),
                                        ("2026-10-30T00:00", 0.945)], wiggle=0.004)
    yahoo.add("USDCHF=X", "fx", "CHF", [("2026-10-12T00:00", 0.800),
                                        ("2026-10-30T00:00", 0.812)], wiggle=0.004)
    return yahoo


def _scenario_cycles():
    """Les passages du guetteur : cinq minutes avant un créneau, puis le créneau.
    Le jumeau relit au premier, le vrai compte agit au second — dans la fenêtre
    de 10 minutes où un cache de change pollué se verrait. Trois créneaux par
    jour (deux le week-end), plus ceux du scénario. ``DIGEST_AT`` en est un
    premier : la convergence y agit dans le MÊME cycle que le jumeau."""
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
        _mute(m)
        yahoo, cycle, prompts, after = _scenario_market(), {}, [], []
        yahoo.reading_s = 1.6           # 1,1 s de rythme imposé + 0,5 s de réseau
        for name, real in _REAL_QUOTES.items():
            m.setattr(quotes, name, real)
        m.setattr(quotes, "_client", yahoo)
        for module, name in ((quotes, "_now"), (twin, "_clock"),
                             (newswatch, "_monotonic")):
            m.setattr(module, name, lambda: yahoo.now)
        quotes.clear_fx_cache()
        m.setattr(pr, "_now_iso", lambda: iso_of(yahoo.now))
        m.setattr(pr.uuid, "uuid4", _Ids())
        m.setattr(pr, "_maybe_auto_postmortem", lambda *a, **kw: None)
        m.setattr(pr.mood, "get", lambda *a, **kw: {})

        class _Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls.fromisoformat(iso_of(yahoo.now))
        m.setattr(coach, "datetime", _Frozen)

        def speak(prompt, *args, label="", **kw):
            prompts.append((cycle["at"], label, prompt))
            actions = SCRIPT.get(cycle["at"]) or []
            if label != "coach_trader":
                return _actions_answer([], note="je garde")
            if "COACH_FOCUS" in prompt:
                return _focus_answer([a["symbol"] for a in actions])
            return _actions_answer(actions)
        m.setattr(pr.llm, "_claude_text", speak)

        def digest(now, notifier=None, tg_cfg=None):
            """Le dernier maillon de ``convergence.maybe_fire``, sans modèle."""
            if cycle["at"] == DIGEST_AT:
                convergence._execute_coach(None, DIGEST, iso_of(yahoo.now), None, "")
                cycle["read"] = len(yahoo.calls)
        setup(m)

        try:
            for at in _scenario_cycles():
                cycle.update(at=at.isoformat(timespec="minutes"), read=None)
                yahoo.now = ep(at.isoformat())
                _watch(at.replace(tzinfo=ROME).astimezone(timezone.utc),
                       converge=digest)
                if cycle["read"] is not None:
                    after = yahoo.calls[cycle["read"]:]
            now, root_dir = at.isoformat(), store.DATA_DIR
            yahoo.now, yahoo.reading_s = ep(now), 0.0
            files = {str(p.relative_to(root_dir)): p.read_bytes()
                     for p in sorted(root_dir.rglob("*")) if p.is_file()}
            state = store.load_twin(COACH)
            page = pr.paper_coach_trader(current_user=FakeUser())
            return {
                "files": files, "prompts": prompts, "state": state, "page": page,
                "twin": page.pop("twin"), "read_after_the_digest": after,
                "book": json.dumps(pr.coach_book(), sort_keys=True),
                "context": json.dumps(pr._coach_pass_context(
                    pr._ensure_coach_account(), now),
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
    book = json.loads(on["files"]["coach.json"])
    assert [(t["symbol"], t["exit_reason"]) for t in book["trades"]] == [
        ("SAP.DE", "risk"), ("AAPL", "deadline"), ("NESN.SW", "stop"),
        ("SOL-USD", "threat"), ("SAP.DE", "stop"), ("MSFT", "limit_fill")]
    assert [(p["symbol"], p["qty"], p["opened_at"][:16])
            for p in book["positions"]] == [("NOVN.SW", 15, DIGEST_AT)]
    assert any(label == "coach_guardian" for _at, label, _p in on["prompts"])

    # Et le jumeau aussi, dans la seule variante où il tourne.
    assert "coach.twin.json" in on["files"]
    assert on["state"]["lines"] and on["twin"]["n_lines"] == 6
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
        assert other["read_after_the_digest"] == []
    assert off["twin"] == {"enabled": False}
    assert on["read_after_the_digest"]          # il a lu, mais APRÈS l'ordre réel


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


def test_a_candle_dated_in_the_future_is_ignored():
    rows = [bar("2026-11-02T10:15:00", 100, 101, 99, 100),
            bar("2026-11-02T12:15:00", 90, 91, 80, 90)]
    out = replay(a_lot(), "long", rows, "2026-11-02T12:00:00")
    assert (out["status"], out["mark"]) == ("open", 100)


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
    assert (out["status"], out["mark"], out["mark_at"]) == (
        "open", 99, "2026-11-02T10:40:00")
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
    crash = bar("2026-11-05T09:00:00", 75, 76, 40, 45)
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
        halfway = math.sqrt(entry * left_at)
        out = twin.advance(
            twin._new_lot(qty, entry, 1.0, opened, None, plus_days(opened, 2), False),
            side, symbol, [bar(at, price, price, price, price) for at, price in (
                ("2026-11-03T10:00:00", halfway), ("2026-11-04T10:00:00", left_at))],
            900, closed, lambda _instant: fx, profile)
        assert out["pnl_chf"] == trade["pnl_chf"], (symbol, side, qty, entry, left_at, fx)


# =========================================================================== #
#  Un cours qui saute d'un coup : division d'actions, pas résultat
# =========================================================================== #

@pytest.mark.parametrize("opening, split", [
    (72, False), (140, False),                 # un vrai krach de 28 %, une offre d'achat
    (71, True), (66.7, True), (10, True),      # 3 pour 2, 10 pour 1
    (141, True), (1000, True),                 # regroupement
])
def test_an_impossible_jump_is_not_a_result(opening, split):
    """Ni le stop ni l'échéance ne sont regardés : rien de cette bougie ne compte.
    Yahoo oublie parfois l'ouverture : la clôture la remplace."""
    for at, first in (("2026-11-03T09:00:00", opening), ("2026-11-03T09:00:00", None),
                      ("2026-11-13T09:00:00", opening), ("2026-11-13T09:00:00", None)):
        rows = [bar("2026-11-02T10:15:00", 100, 101, 99, 100),
                bar(at, first, opening, opening, opening)]
        out = replay(a_lot(stop=99.5), "long", [rows[1]], "2026-11-13T12:00:00")
        assert (out["status"] == "unmeasured", out["split"]) == (split, split)
        out = replay(a_lot(stop=5000.0), "short", rows, "2026-11-13T12:00:00")
        assert (out["status"] == "unmeasured", out["split"]) == (split, split)
        if split:
            assert (out["mark"], out["checked_until"], out["checked_price"]) == (
                100, "2026-11-02T10:30:00", 100)


def test_a_price_is_compared_with_the_last_one_known():
    """Le titre double en deux semaines : aucun saut. Revenu d'un coup à son prix
    d'entrée, c'en est un, même lu un autre jour."""
    climb = [bar("2026-11-%02dT10:00:00" % (3 + day), p, p, p, p)
             for day, p in enumerate((120, 150, 180, 200))]
    lot = a_lot(days=30)
    out = replay(lot, "long", climb, "2026-11-06T12:00:00")
    assert (out["status"], out["mark"], out["checked_price"]) == ("open", 200, 200)
    back = bar("2026-11-09T09:00:00", 100, 100, 100, 100)
    for start, rows in ((lot, climb + [back]), (out, [back])):
        fallen = replay(start, "long", rows, "2026-11-09T12:00:00")
        assert (fallen["split"], fallen["mark"], fallen["checked_price"]) == (
            True, 200, 200)
    onward = bar("2026-11-09T09:00:00", 210, 210, 210, 210)
    assert replay(out, "long", [onward], "2026-11-09T12:00:00")["mark"] == 210


def test_a_price_still_moving_is_not_the_one_kept_for_later():
    """La clôture d'une bougie en cours sert à la suivante, dans la même lecture ;
    seule celle d'une bougie FINIE s'écrit."""
    rows = [bar("2026-11-02T10:15:00", 100, 101, 99, 100),
            bar("2026-11-02T10:30:00", 100, 130, 100, 130),
            bar("2026-11-02T10:45:00", 170, 170, 170, 170)]
    for now, until, kept in (("2026-11-02T10:59:00", None, None),
                             ("2026-11-02T11:00:00", "2026-11-02T10:30:00", 100),
                             ("2026-11-02T11:15:00", "2026-11-02T10:45:00", 130)):
        out = replay(a_lot(), "long", rows, now)
        assert (out["status"], out["mark"]) == ("open", 170)
        assert (out["checked_until"], out["checked_price"]) == (until, kept)


FLAT = [("2026-11-02T09:00", 100.0), ("2026-11-30T12:00", 100.0)]


@pytest.mark.parametrize("scale", [0.1, 10.0])
@pytest.mark.parametrize("side, stop", [("long", 95.0), ("short", 105.0)])
@pytest.mark.parametrize("seen", ["between two readings", "inside one reading",
                                  "at the first reading"])
def test_a_share_split_leaves_the_line_unmeasured(desk, side, stop, seen, scale):
    """Dix pour un le jeudi 5, cours économiquement IMMOBILE. Yahoo réécrit tout le
    passé à la nouvelle échelle, ou fait tomber le cours d'un coup : le stop « saute »
    et l'écart vaudrait 1 350 CHF sur 1 500."""
    rewritten = [(at, price * scale) for at, price in FLAT]
    sudden = FLAT[:1] + [("2026-11-05T08:59", 100.0), ("2026-11-05T09:00", 100.0 * scale),
                         ("2026-11-30T12:00", 100.0 * scale)]
    desk.yahoo.add("SPLT.SW", "europe", "CHF", FLAT)
    desk.enter("2026-11-02T10:00:00", "SPLT.SW", side, 15, 100.0, stop, days=10)
    desk.run("2026-11-02T10:05:00")
    desk.leave("2026-11-03T11:00:00", "SPLT.SW", 100.0, "threat")
    if seen == "between two readings":
        desk.run("2026-11-04T12:00:00")
        assert lots()[0]["mark"] == 100.0
    desk.yahoo.add("SPLT.SW", "europe", "CHF",
                   sudden if seen == "inside one reading" else rewritten)
    desk.run("2026-11-05T10:00:00")

    def told(at, prices=None):
        view = desk.view(at, prices=prices)
        (row,) = view["rows"]
        assert (row["twin"]["status"], row["twin"]["why"]) == ("unmeasured", "split")
        assert (row["approx"], row["approx_why"]) == (False, [])
        assert (row["twin"]["pnl_chf"], row["diff_chf"], row["matured"]) == (
            None, None, False)
        assert (view["n_split"], view["n_unmeasured"], view["n_pending_scan"]) == (
            1, 0, 0)
        assert [view[k]["n"] for k in ("total", "matured", "judged")] == [0, 0, 0]
    told("2026-11-05T10:00:00", {"SPLT.SW": 100.0 * scale})
    (first,) = lots()
    assert first["checked_price"] == (None if seen == "at the first reading" else 100.0)

    desk.yahoo.calls.clear()
    desk.run("2026-11-05T15:55:00")
    assert desk.yahoo.calls == []                      # comme tout lot non mesuré
    desk.run("2026-11-05T16:00:00")
    assert desk.yahoo.titles_read() == ["SPLT.SW"]
    assert lots() == [dict(first, tried_at="2026-11-05T16:00:00")]
    for day in range(6, 21):
        desk.run("2026-11-%02dT12:00:00" % day)
    told("2026-11-20T12:00:00")            # sans cours à l'écran : pas « approximatif »


def test_a_wrong_price_of_one_day_heals(desk):
    """Yahoo se trompe parfois sur UNE bougie, et la corrige : la ligne redevient
    mesurée, et son résultat est celui d'un jumeau qui n'a rien vu."""
    def story(wrong):
        store.twin_path(COACH).unlink(missing_ok=True)
        desk.yahoo.add("NESN.SW", "europe", "CHF", FLAT)
        desk.run("2026-11-04T12:00:00")
        if wrong:
            desk.yahoo.add("NESN.SW", "europe", "CHF", [
                ("2026-11-05T08:59", 100.0), ("2026-11-05T09:00", 10.0),
                ("2026-11-05T09:14", 10.0), ("2026-11-05T09:15", 100.0)])
        desk.run("2026-11-05T10:00:00")
        seen = desk.view("2026-11-05T10:00:00")["n_split"]
        desk.yahoo.add("NESN.SW", "europe", "CHF", FLAT)
        desk.run("2026-11-05T16:00:00")
        healed = desk.view("2026-11-05T16:00:00")
        for hour in range(9, 15):
            desk.run("2026-11-12T%02d:05:00" % hour)
        return seen, healed, desk.view("2026-11-17T10:00:00"), lots()
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=10)
    desk.leave("2026-11-03T11:00:00", "NESN.SW", 101.0, "threat")
    quiet, shaken = story(False), story(True)
    assert (quiet[0], shaken[0]) == (0, 1)
    assert shaken[1:] == quiet[1:]
    assert (shaken[1]["n_split"], shaken[1]["rows"][0]["twin"]["why"]) == (0, None)
    assert (shaken[2]["matured"]["n"], lots()[0]["exit_reason"]) == (1, "deadline")


def test_a_wrong_price_erased_leaves_no_trace():
    """La bougie fausse a disparu, et rien ne l'a remplacée : le lot redevient ce
    qu'il était, il n'est pas « sans cours »."""
    before = replay(a_lot(), "long", [bar("2026-11-02T10:15:00", 100, 101, 99, 100)],
                    "2026-11-02T12:00:00")
    wrong = [bar("2026-11-03T09:00:00", 10, 10, 10, 10)]
    shaken = replay(before, "long", wrong, "2026-11-03T12:00:00")
    assert shaken == dict(before, status="unmeasured", split=True)
    assert replay(shaken, "long", [bar("2026-11-02T10:00:00", 100, 101, 99, 100)],
                  "2026-11-03T18:00:00") == before


def test_a_real_crash_of_a_quarter_is_measured(desk):
    desk.yahoo.add("NESN.SW", "europe", "CHF", FLAT[:1] + [
        ("2026-11-05T08:59", 100.0), ("2026-11-05T09:00", 75.0),
        ("2026-11-30T12:00", 75.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=10)
    desk.leave("2026-11-03T11:00:00", "NESN.SW", 100.0, "threat")
    desk.run("2026-11-05T10:00:00")
    assert exit_of(lots()[0]) == ("stop", 75.0, "2026-11-05T09:00:00", -253.0)
    view = desk.view("2026-11-17T10:00:00")
    assert (view["n_split"], view["matured"]["n"]) == (0, 1)
    assert view["rows"][0]["approx"] is False


def test_a_split_line_nobody_touched_is_still_copied(desk):
    """À l'échéance, le jumeau lit une division ; le vrai compte sort cinq minutes
    plus tard, au même cours faux. Le coach n'a rien changé : l'écart vaut 0."""
    desk.yahoo.add("SPLT.SW", "europe", "CHF", FLAT)
    desk.enter("2026-11-02T10:00:00", "SPLT.SW", "long", 15, 100.0, 5.0, days=3)
    desk.run("2026-11-02T10:05:00")
    desk.yahoo.add("SPLT.SW", "europe", "CHF", [(at, p / 10) for at, p in FLAT])
    desk.run("2026-11-05T10:20:00")
    assert desk.view("2026-11-05T10:20:00")["n_split"] == 1
    desk.leave("2026-11-05T10:25:00", "SPLT.SW", 10.0, "deadline")
    desk.run("2026-11-05T10:25:00")
    view = desk.view("2026-11-10T10:25:00")
    (row,) = view["rows"]
    assert (row["twin"]["mirrored"], row["twin"]["why"]) == (True, None)
    assert row["diff_chf"] == 0.0
    assert (view["n_split"], view["matured"]["n"], lots()[0]["split"]) == (0, 1, False)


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
    desk.enter("2026-10-20T10:00:00", "NESN.SW", "long", 10, 100.07, 95.0, days=30)
    desk.leave("2026-10-22T10:00:00", "NESN.SW", 104.0, "risk", qty=3)
    desk.position("NESN.SW").stop_loss = 101.0
    line = only_line(observed(desk, "2026-11-02T10:00:00"))
    assert line["reconstructed"] is True
    assert [(l["qty"], l["price"], l["stop"]) for l in line["lots"]] == [
        (10, 100.07, 95.0)]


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
    assert [(l["qty"], l["price"], l["fx"], l["stop"], l["opened_at"], l["deadline"])
            for l in only_line(state)["lots"]] == [
        (15, 100.0, 1.0, 94.0, "2026-11-02T10:00:00", "2026-11-12T10:00:00"),
        (6, 104.37, 1.0, 96.0, "2026-11-04T11:30:00", "2026-11-12T10:00:00")]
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
    # Le passage d'avant date de cinq minutes : le jumeau n'a rien manqué, mais il
    # ne saura jamais QUAND la ligne a été renforcée.
    state["updated_at"] = "2026-11-05T11:55:00"
    first, second = only_line(observed(desk, "2026-11-05T12:00:00", state))["lots"]
    assert (second["qty"], second["price"], second["stop"]) == (5, 104.0, 96.0)
    assert second["opened_at"] == "2026-11-05T09:30:00"
    assert (second["mirrored"], first["mirrored"]) == (True, False)
    assert (second["guessed"], first["guessed"]) == (True, False)


@pytest.mark.parametrize("last_pass, guessed", [
    ("2026-11-04T11:25:00", False), ("2026-11-04T08:30:00", False),
    ("2026-11-04T08:29:59", True), (None, True),
    ("2026-11-04T11:35:00", False), ("2027-11-04T11:30:00", True),   # horloge en avance
])
def test_a_reinforcement_is_dated_by_the_pass_before_it(desk, last_pass, guessed):
    """Trois heures sans passage : ni la date du renfort, ni le stop qu'il avait
    alors ne sont connus."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 15, 100.0, 94.0)
    state = dict(observed(desk, "2026-11-02T10:00:00"), updated_at=last_pass)
    desk.enter("2026-11-04T11:28:00", "NESN.SW", "long", 5, 104.0, 96.0)
    first, second = only_line(observed(desk, "2026-11-04T11:30:00", state))["lots"]
    assert (first["guessed"], second["guessed"]) == (False, guessed)


@pytest.mark.parametrize("seen_at, reconstructed", [
    ("2026-11-02T13:00:00", False), ("2026-11-02T13:00:01", True)])
def test_a_line_first_seen_hours_later_is_rebuilt(desk, seen_at, reconstructed):
    """Un renfort fait entre-temps s'est fondu dans son prix moyen."""
    state = observed(desk, "2026-11-02T09:00:00")
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    assert only_line(observed(desk, seen_at, state))["reconstructed"] is reconstructed


def test_more_shares_sold_in_one_pass_than_were_held_before_it(desk):
    """Renfort, vente, renfort entre deux passages : le lot neuf porte le prix de
    TOUT ce qui a été acheté, (5 × 100 + 6 × 104,4) / 11."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 15, 100.0, 94.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.enter("2026-11-04T11:31:00", "NESN.SW", "long", 5, 100.0, 94.0)
    desk.leave("2026-11-04T11:32:00", "NESN.SW", 105.0, "risk", qty=18)
    desk.enter("2026-11-04T11:33:00", "NESN.SW", "long", 6, 104.4, 96.0)
    line = only_line(observed(desk, "2026-11-04T11:35:00", state))
    assert [(l["qty"], l["price"]) for l in line["lots"]] == [(15, 100.0), (11, 102.4)]


def test_an_incoherent_book_invents_no_price(desk):
    """Prix moyen réécrit à la main : le « renfort » d'un titre vaudrait 650."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.position("NESN.SW").qty, desk.position("NESN.SW").avg_price = 11, 150.0
    line = only_line(observed(desk, "2026-11-03T10:00:00", state))
    assert [(l["qty"], l["price"]) for l in line["lots"]] == [(10, 100.0), (1, 150.0)]


def test_fewer_shares_than_before_rebuild_the_line(desk):
    """Aucune sortie ne fait baisser le total détenu + vendu : le compte a été
    réécrit, la ligne repart de ce qu'il dit."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.position("NESN.SW").qty, desk.position("NESN.SW").avg_price = 6, 101.0
    line = only_line(observed(desk, "2026-11-03T10:00:00", state))
    assert [(l["qty"], l["price"]) for l in line["lots"]] == [(6, 101.0)]


@pytest.mark.parametrize("stop, diverged", [(95.0, True), (None, False)])
def test_a_real_line_without_a_stop_protects_only_a_lot_without_one(desk, stop,
                                                                    diverged):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, stop)
    state = observed(desk, "2026-11-02T10:00:00")
    desk.position("NESN.SW").stop_loss = None
    (lot,) = only_line(observed(desk, "2026-11-03T10:00:00", state))["lots"]
    assert (lot["stop"], lot["diverged"]) == (stop, diverged)


@pytest.mark.parametrize("side, start, moved, freed", [
    ("long", 95.0, 97.0, False), ("long", 95.0, 90.0, True),
    ("short", 105.0, 103.0, False), ("short", 105.0, 110.0, True)])
def test_only_a_stop_wider_than_its_own_frees_a_lot(desk, side, start, moved, freed):
    """Tant qu'un stop au moins aussi serré tient dans le vrai compte, celui du lot
    n'a pas pu sauter : rien à télécharger."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", side, 10, 100.0, start)
    desk.position("NESN.SW").stop_loss = moved
    (lot,) = only_line(observed(desk, "2026-11-02T10:05:00"))["lots"]
    assert (lot["stop"], lot["diverged"]) == (start, freed)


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


def test_a_file_from_another_version_is_forgotten(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    state = dict(observed(desk, "2026-11-02T10:00:00"), version=twin.STATE_VERSION + 1)
    again = observed(desk, "2026-11-03T10:00:00", state)
    assert again["started_at"] == "2026-11-03T10:00:00"


@pytest.mark.parametrize("bad", ["x", 1e308, True])
@pytest.mark.parametrize("field", ["fails", "fx", "mark", "mark_fx", "stop",
                                   "checked_price", "pnl_chf", "qty", "price"])
def test_a_number_that_is_not_one_rebuilds_the_line(desk, field, bad):
    """Relu tel quel, il arrêterait chaque passage, et tous les titres avec lui.
    Trop grand, il rendrait la carte impossible à écrire."""
    _orphans(desk, 1)
    desk.run("2026-11-03T10:00:00")
    state = store.load_twin(COACH)
    only_line(state)["lots"][0][field] = bad
    again = observed(desk, "2026-11-03T10:05:00", state)
    assert only_line(again) == only_line(observed(desk, "2026-11-03T10:05:00"))


@pytest.mark.parametrize("bad", [None, 1, "x", float("nan")])
@pytest.mark.parametrize("field", ["reconstructed", "repaired", "deadline_assumed",
                                   "guessed", "diverged", "mirrored", "split",
                                   "fx_assumed", "last_price"])
def test_a_flag_that_is_not_one_rebuilds_the_line(desk, field, bad):
    _orphans(desk, 1)
    desk.run("2026-11-03T10:00:00")
    state = store.load_twin(COACH)
    line = only_line(state)
    (line if field in line else line["lots"][0])[field] = bad
    again = observed(desk, "2026-11-03T10:05:00", state)
    assert only_line(again) == only_line(observed(desk, "2026-11-03T10:05:00"))


def _places(node, path=()):
    """Tous les endroits d'un fichier JSON, branches comprises."""
    for key in (node if isinstance(node, dict) else range(len(node))):
        yield path + (key,)
        if isinstance(node[key], (dict, list)):
            yield from _places(node[key], path + (key,))


def test_no_damage_ever_hides_the_card(desk):
    """Chaque valeur du fichier remplacée par n'importe quoi : la carte s'écrit
    toujours en JSON strict, tout de suite, et le passage suivant va au bout."""
    _abroad(desk)                                         # sorti seul, sur son stop
    _orphans(desk, 1)                                     # ouvert, détaché
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-03T10:00:00")
    desk.enter("2026-11-04T10:00:00", "NESN.SW", "long", 5, 103.0, 98.0)
    for at in ("2026-11-04T10:00:00", "2026-11-06T10:00:00"):
        desk.run(at)
    state, book, damages = store.load_twin(COACH), desk.book.to_dict(), 0
    assert sorted(lot["status"] for lot in lots()) == ["closed", "open", "open", "open"]
    for path in list(_places(state)):
        for bad in (None, float("nan"), 1e308, -1, True, "x", [], {}):
            broken = json.loads(json.dumps(state))
            target = broken
            for step in path[:-1]:
                target = target[step]
            target[path[-1]], damages = bad, damages + 1
            view = twin.view(broken, book, {}, {}, "2026-11-06T10:05:00")
            json.dumps(view, allow_nan=False)
            assert view["n_lines"] == 3, (path, bad)
            if damages % 7 == 0:
                store.save_twin(COACH, broken)
                assert twin.run("2026-11-06T10:05:00")["ran"] is True, (path, bad)
    assert damages > 800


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
    assert (lots()[0]["exit_fx"], lots()[0]["fx_assumed"]) == (0.929871, False)
    assert desk.yahoo.calls == []                        # rien à télécharger


def test_the_deadline_is_copied(desk):
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "short", 10, 100.0, 105.0, days=3)
    desk.leave("2026-11-05T10:00:00", "NESN.SW", 97.31, "deadline")
    desk.run("2026-11-05T10:00:00")
    for at, matured in (("2026-11-05T10:05:00", False), ("2026-11-10T10:00:00", True)):
        (row,) = desk.view(at)["rows"]
        assert (row["diff_chf"], row["intervention"], row["matured"]) == (
            0.0, "none", matured)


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


def test_lots_that_leave_together_pay_one_brokerage(desk):
    """Sortis à la même bougie, sans copie du réel cette fois : le vrai moteur
    n'aurait passé qu'UN ordre pour toute la ligne."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                                ("2026-11-13T17:30", 112.0)])
    twice = Desk()
    for at, qty, price in (("2026-11-02T10:00:00", 7, 100.03),
                           ("2026-11-03T10:00:00", 4, 103.11)):
        for account in (desk, twice):
            account.enter(at, "NESN.SW", "long", qty, price, 95.0)
        desk.run(at)
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 104.0, "threat")
    desk.run("2026-11-12T11:00:00")
    out = lots()[0]["exit_price"]
    expected = twice.leave("2026-11-12T10:00:00", "NESN.SW", out, "deadline")
    (row,) = desk.view("2026-11-12T11:00:00")["rows"]
    assert (row["lots"], row["twin"]["mirrored"]) == (2, False)
    assert row["twin"]["pnl_chf"] == expected["pnl_chf"]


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


@pytest.mark.parametrize("days, left_at, assumed", [
    (10, "2026-11-04T10:00:00", False),
    (None, "2026-11-04T10:00:00", True),
    (None, "2026-11-25T10:00:00", True),       # après les 20 jours supposés
])
def test_a_deadline_the_coach_did_not_have_is_a_decision(desk, days, left_at, assumed):
    """Le coach peut écrire « deadline » comme raison AVANT l'échéance : ce n'est
    pas la règle qui l'a sorti. Une échéance supposée ne prouve rien non plus."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=days)
    desk.leave(left_at, "NESN.SW", 104.0, "deadline")
    line = only_line(observed(desk, left_at))
    assert (line["lots"][0]["mirrored"], line["lots"][0]["deadline_assumed"]) == (
        False, assumed)
    row = desk.view(left_at)["rows"][0]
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


def test_a_lot_is_read_then_copied_in_one_pass(desk):
    """Détaché par un stop RECULÉ, il se relit avant de copier l'échéance du
    réel : la lecture dit que son propre stop n'a pas sauté, et le fichier est
    juste dès ce passage."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                                ("2026-11-06T09:00", 108.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=2)
    desk.position("NESN.SW").stop_loss = 90.0
    desk.run("2026-11-02T12:00:00")
    assert (lots()[0]["diverged"], lots()[0]["status"]) == (True, "open")
    desk.leave("2026-11-04T10:05:00", "NESN.SW", 104.123, "deadline")
    desk.run("2026-11-04T10:05:00")
    assert (lots()[0]["mirrored"], exit_of(lots()[0])[:3]) == (
        True, ("deadline", 104.123, "2026-11-04T10:05:00"))


@pytest.mark.parametrize("asleep", [False, True])
def test_a_lot_stopped_on_its_own_never_copies_the_real_exit(desk, asleep):
    """Stop reculé de 95 à 90, creux à 94, puis l'échéance : la règle simple,
    elle, était sortie à 95 — même si le jumeau dormait ce jour-là."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-03T10:00", 100.0), ("2026-11-03T12:00", 94.0),
        ("2026-11-03T14:00", 100.0), ("2026-11-06T09:00", 108.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=2)
    desk.position("NESN.SW").stop_loss = 90.0
    desk.run("2026-11-02T12:00:00")
    if not asleep:
        desk.run("2026-11-03T15:00:00")
    desk.leave("2026-11-04T10:05:00", "NESN.SW", 104.123, "deadline")
    desk.run("2026-11-04T10:05:00")
    assert (lots()[0]["mirrored"], exit_of(lots()[0])[:2]) == (False, ("stop", 95.0))


# =========================================================================== #
#  Le VRAI moteur (``run_tick``) face au jumeau
# =========================================================================== #

def _old_engine_stop(desk, symbol, stop):
    """La ligne telle que le moteur d'avant le correctif 81c l'écrivait : le stop
    demandé, même plus large, et aucune trace de son déplacement."""
    position = desk.position(symbol)
    position.stop_loss = stop
    position.stop_set_at, position.stop_before, position.stop_before_at = "", None, ""


def _tick(desk, at, candles=None):
    """Un vrai tick : les objectifs d'abord, les stops ensuite. Puis le jumeau."""
    desk.yahoo.now = ep(at)
    pr.run_tick(desk.book, at, candles or (
        lambda symbol: quotes.get_candles(symbol, pr.TICK_RANGE, pr.TICK_INTERVAL)),
        lambda currency: 1.0)
    desk.run(at, **({} if candles is None
                    else {"fetch_candles": lambda symbol, _r, _i: candles(symbol)}))


@pytest.mark.parametrize("side, moved, why", [
    ("long", None, ["both"]), ("short", None, ["both"]),
    ("long", 97.0, ["both"]), ("short", 103.0, ["both"]),        # resserré : lui aussi
    ("long", 90.0, []), ("short", 110.0, []),                    # desserré : son choix
])
def test_a_target_and_a_stop_in_the_same_candle_prove_nothing(desk, rome_clock, side,
                                                              moved, why):
    """La bougie de 11:00 touche les deux. Le vrai moteur, avant le correctif 81c (c),
    encaissait l'objectif sans regarder le stop, le jumeau garde la perte : personne ne
    sait lequel fut premier. Le compte porte encore de ces trades : on écrit celui-ci
    comme l'ancien moteur."""
    up = 1 if side == "long" else -1
    tape = [bar("2026-11-02T%s:00" % at, 100, 100.5, 99.5, 100)
            for at in ("10:15", "10:30", "10:45")]
    wide = (111, 94) if side == "long" else (106, 89)
    tape += [bar("2026-11-02T11:00:00", 100, *wide, 100 + 10 * up),
             bar("2026-11-02T11:15:00", 100 + 10 * up, 100 + 10 * up, 100 + 10 * up,
                 100 + 10 * up)]
    desk.enter("2026-11-02T10:05:00", "NESN.SW", side, 15, 100.0, 100.0 - 5 * up, days=5)
    pr._append_target_order(desk.book, models.Order(
        id="e", symbol="NESN.SW", side="buy" if side == "long" else "short",
        kind="market", qty=15, created_at="2026-11-02T10:05:00", currency="CHF"),
        100.0 + 10 * up, 15, "2026-11-02T10:05:00")
    if moved:
        desk.position("NESN.SW").stop_loss = moved
    desk.leave("2026-11-02T11:20:00", "NESN.SW", 100.0 + 10 * up, "limit_fill")
    desk.run("2026-11-02T11:20:00", fetch_candles=lambda symbol, _r, _i: tape)
    view = desk.view("2026-11-12T10:05:00")
    (row,) = view["rows"]
    assert (row["real"]["exit_reason"], row["twin"]["exit_reason"]) == (
        "limit_fill", "stop")
    assert (row["real"]["pnl_chf"], row["twin"]["pnl_chf"]) == (147.0, -78.0)
    assert (row["approx_why"], row["matured"]) == (why, not why)
    assert view["judged"]["n"] == (0 if why else 1)
    desk.book.trades[-1].final_stop = None                       # avant le 11/11/2026
    assert desk.view("2026-11-12T10:05:00")["rows"][0]["approx_why"] == ["both"]


@pytest.mark.parametrize("side", ["long", "short"])
def test_the_fixed_engine_and_the_twin_agree_on_a_target_and_a_stop(desk, rome_clock,
                                                                    side):
    """Même bougie, moteur corrigé : le stop de départ des deux côtés, écart 0."""
    up = 1 if side == "long" else -1
    wide = (111, 94) if side == "long" else (106, 89)
    tape = [bar("2026-11-02T10:45:00", 100, 100.5, 99.5, 100),
            bar("2026-11-02T11:00:00", 100, *wide, 100 + 10 * up)]
    desk.enter("2026-11-02T10:05:00", "NESN.SW", side, 15, 100.0, 100.0 - 5 * up, days=5)
    pr._append_target_order(desk.book, models.Order(
        id="e", symbol="NESN.SW", side="buy" if side == "long" else "short",
        kind="market", qty=15, created_at="2026-11-02T10:05:00", currency="CHF"),
        100.0 + 10 * up, 15, "2026-11-02T10:05:00")
    _tick(desk, "2026-11-02T11:20:00", lambda symbol: tape)
    (trade,) = desk.book.trades
    (lot,) = lots()
    assert (trade.exit_reason, trade.exit_price) == ("stop", 100.0 - 5 * up)
    assert (lot["exit_reason"], lot["exit_price"]) == ("stop", trade.exit_price)
    (row,) = desk.view("2026-11-12T10:05:00")["rows"]
    assert (row["real"]["pnl_chf"], row["twin"]["pnl_chf"]) == (-78.0, -78.0)
    assert (row["diff_chf"], row["intervention"]) == (0.0, "none")


@pytest.mark.parametrize("stop, seen_open, second_exit, why", [
    (101.0, True, ("deadline", 108.0, "2026-11-11T10:00:00", 37.0), []),
    (101.0, False, ("stop", 98.56, "2026-11-03T14:05:00", -57.4), ["late"]),
    (95.0, True, ("stop", 95.0, "2026-11-04T14:05:00", -93.0), []),
])
def test_a_reinforcement_ignores_a_fall_from_before_it(desk, rome_clock, stop, seen_open,
                                                       second_exit, why):
    """Creux à 98,50 le matin, renfort à 14:00 et à 104. Son stop de 101 devient celui
    de TOUTE la ligne, et le vrai moteur d'avant le correctif le compare aux bougies
    du matin (défaut 81c a) : il vend tout à tort. Le lot neuf ne copie pas cette vente, sauf si le
    jumeau ne l'a découvert qu'ensuite : la ligne sort alors du verdict. Au stop du
    premier lot, rien de tel : la copie reste juste."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-03T10:00", 98.5),
        ("2026-11-03T14:00", 104.0), ("2026-11-04T09:00", 106.0),
        ("2026-11-04T10:00", 106.0 if stop > 100 else 94.0),
        ("2026-11-11T10:00", 108.0), ("2026-11-20T09:00", 108.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=9)
    _tick(desk, "2026-11-02T10:05:00")
    _tick(desk, "2026-11-03T13:55:00")
    desk.enter("2026-11-03T14:00:00", "NESN.SW", "long", 10, 104.0, stop)
    _old_engine_stop(desk, "NESN.SW", stop)
    if seen_open:
        desk.run("2026-11-03T14:00:00")        # le même cycle que le renfort
    for day in range(3, 12):
        for clock in ("09:20", "14:05", "17:50"):
            if (day, clock) > (3, "09:20"):
                _tick(desk, "2026-11-%02dT%s:00" % (day, clock))
    (trade,) = desk.book.trades
    assert (trade.exit_reason, trade.final_stop, trade.qty) == ("stop", stop, 20)
    first, second = lots()
    assert exit_of(second) == second_exit
    copied = second_exit[0] == "stop"
    assert (second["mirrored"], first["mirrored"]) == (copied, stop == 95.0)
    (row,) = desk.view("2026-11-17T12:00:00")["rows"]
    assert (row["approx_why"], row["matured"]) == (why, not why)
    assert row["intervention"] == ("none" if stop == 95.0 else "tight_stop")


def test_a_late_reinforcement_keeps_the_copy(desk):
    """Même vente, mais le lot a été vu quatre heures après : sa date est inconnue,
    le rejouer depuis elle n'aurait pas de sens."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=9)
    desk.run("2026-11-03T10:00:00")
    desk.enter("2026-11-03T14:00:00", "NESN.SW", "long", 10, 104.0, 101.0)
    desk.run("2026-11-03T18:00:00")
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 101.0, "stop")
    desk.run("2026-11-04T10:00:00")
    first, second = lots()
    assert (second["guessed"], second["mirrored"]) == (True, True)
    assert first["mirrored"] is False


@pytest.mark.parametrize("left_at, reason, why", [
    ("2026-11-03T12:00:00", "limit_fill", []), ("2026-11-04T08:59:59", "limit_fill", []),
    ("2026-11-04T09:00:00", "limit_fill", ["both"]),
    ("2026-11-04T09:05:00", "threat", []),               # une décision, pas un objectif
])
def test_only_a_target_taken_once_the_stop_is_hit_is_a_doubt(desk, left_at, reason, why):
    """Le stop du jumeau saute le 4 à l'ouverture. Un objectif pris avant est un vrai
    gain du coach."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-03T12:00", 110.0),
        ("2026-11-04T12:00", 90.0), ("2026-11-30T12:00", 90.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=5)
    desk.leave(left_at, "NESN.SW", 110.0, reason)
    desk.run("2026-11-04T12:00:00")
    assert exit_of(lots()[0])[::2] == ("stop", "2026-11-04T09:00:00")
    view = desk.view("2026-11-12T10:00:00")
    (row,) = view["rows"]
    assert row["intervention"] == ("early" if reason == "threat" else "target")
    assert (row["approx_why"], view["judged"]["n"]) == (why, 0 if why else 1)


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
    view = desk.view("2026-11-17T10:00:00")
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
    """Un renfort pouvait (81c e) reculer le stop de toute la ligne : le premier lot n'est
    plus protégé, il se rejoue seul et saute sur SON stop."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-04T09:00", 98.0),
        ("2026-11-04T11:00", 94.0), ("2026-11-05T09:00", 99.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 5, 97.0, 90.0)
    _old_engine_stop(desk, "NESN.SW", 90.0)
    desk.run("2026-11-03T10:00:00")
    desk.run("2026-11-04T12:00:00")
    first, second = lots()
    assert exit_of(first)[:2] == ("stop", 95.0)
    assert (second["status"], second["diverged"]) == ("open", False)
    row = desk.view("2026-11-04T12:00:00", prices={"NESN.SW": 96.0})["rows"][0]
    assert (row["intervention"], row["twin"]["status"], row["twin"]["stop"]) == (
        "open", "open", 95.0)
    # réel : 15 titres au prix moyen de 99 ; jumeau : −50 − 3, et 5 titres à 97
    assert row["real"]["pnl_chf"] == round((96 - 99) * 15 - 3.0, 2)
    assert row["twin"]["pnl_chf"] == round(-53.0 + (96 - 97) * 5 - 3.0, 2)
    # vendue : plus de cours à l'écran, le dernier lu par un lot fait foi
    desk.leave("2026-11-04T12:05:00", "NESN.SW", 96.0, "threat")
    desk.run("2026-11-04T17:00:00")
    first, second = lots()
    assert second["mark_at"] > first["mark_at"] and second["mark"] != first["mark"]
    row = desk.view("2026-11-04T17:00:00")["rows"][0]
    assert row["twin"]["pnl_chf"] == round(-53.0 + (second["mark"] - 97) * 5 - 3.0, 2)


@pytest.mark.parametrize("cut, why", [
    (None, []),
    (("2026-11-04T10:45:00", "2026-11-04T11:15:00"), []),     # un simple redémarrage
    (("2026-11-04T10:15:00", "2026-11-06T13:00:00"), ["late"]),
])
def test_a_reinforcement_made_while_the_twin_slept(desk, monkeypatch, cut, why):
    """Renfort le 4 au stop de 96, stop resserré à 104 le 6. Rallumé après, le jumeau
    donne au lot neuf ce stop-là et la date du jour : la ligne le dit."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-04T11:00", 104.0),
        ("2026-11-06T12:00", 110.0), ("2026-11-09T12:00", 108.0),
        ("2026-11-10T09:00", 102.0), ("2026-11-30T12:00", 115.0)])
    todo = {
        "2026-11-02T10:00:00": lambda at: desk.enter(
            at, "NESN.SW", "long", 15, 100.0, 94.0, days=9),
        "2026-11-04T11:00:00": lambda at: desk.enter(
            at, "NESN.SW", "long", 10, 104.0, 96.0),
        "2026-11-06T12:00:00": lambda at: setattr(
            desk.position("NESN.SW"), "stop_loss", 104.0),
        "2026-11-09T12:00:00": lambda at: desk.leave(at, "NESN.SW", 108.0, "threat")}
    for half_hours in range(0, 48 * 10):
        at = plus_days("2026-11-02T10:00:00", half_hours / 48.0)
        todo.get(at, lambda _at: None)(at)
        monkeypatch.setattr(twin, "TWIN_BOOK", not (cut and cut[0] <= at < cut[1]))
        desk.run(at)
    view = desk.view("2026-11-16T10:00:00")
    (row,) = view["rows"]
    assert (row["lots"], row["twin"]["status"], row["approx_why"]) == (2, "closed", why)
    assert [lot["stop"] for lot in lots()] == ([94.0, 104.0] if why else [94.0, 96.0])
    assert (row["matured"], view["judged"]["n"]) == ((False, 0) if why else (True, 1))


def test_a_late_reinforcement_is_told_even_when_it_is_copied(desk):
    """Le stop de départ a sauté pour toute la ligne : l'écart vaut 0, mais le prix
    et la date du second lot restent une déduction."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=5)
    desk.run("2026-11-02T10:00:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 5, 103.0, 95.0)
    desk.run("2026-11-03T14:00:00")
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 95.0, "stop")
    desk.run("2026-11-04T10:00:00")
    view = desk.view("2026-11-20T10:00:00")
    (row,) = view["rows"]
    assert (row["twin"]["mirrored"], row["diff_chf"]) == (True, 0.0)
    assert (row["approx_why"], view["matured"]["n"]) == (["late"], 0)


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


def _two_lines(desk, stop):
    """Le même titre deux fois : une ligne d'il y a 40 jours, et une de la
    semaine dont le cours passe à 94 vingt-cinq minutes après l'entrée."""
    desk.yahoo.add("SOL-USD", "crypto", "CHF", [
        ("2026-10-01T00:00", 100.0), ("2026-11-10T10:18", 100.0),
        ("2026-11-10T10:32", 94.0), ("2026-11-10T10:45", 100.0),
        ("2026-11-15T10:00", 130.0)])
    for at, first_stop, days in (("2026-10-06T10:00:00", 60.0, 60),
                                 ("2026-11-10T10:05:00", stop, 10)):
        desk.enter(at, "SOL-USD", "long", 10, 100.0, first_stop, days=days)
        desk.leave(at[:14] + "15:00", "SOL-USD", 100.0, "threat")


def test_an_old_line_does_not_impose_its_hourly_candles(desk):
    """En bougies d'une heure, le stop de la ligne récente serait passé
    inaperçu : la bougie de 10:00 s'ouvre avant l'entrée."""
    _two_lines(desk, stop=95.0)
    desk.run("2026-11-14T10:00:00")
    assert desk.yahoo.calls == [("SOL-USD", "3mo", "60m"), ("SOL-USD", "5d", "15m")]
    old, recent = lots()
    assert old["status"] == "open"
    assert exit_of(recent)[:3] == ("stop", 95.0, "2026-11-10T10:15:00")


def test_two_lines_up_to_date_cost_a_single_reading(desk):
    _two_lines(desk, stop=90.0)
    desk.run("2026-11-14T10:00:00")
    assert [lot["status"] for lot in lots()] == ["open", "open"]
    desk.yahoo.calls.clear()
    assert desk.run("2026-11-14T11:00:00")["scanned"] == ["SOL-USD"]
    assert desk.yahoo.calls == [("SOL-USD", "1d", "15m")]
    assert [lot["checked_until"][8:16] for lot in lots()] == ["14T10:30"] * 2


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


@pytest.mark.parametrize("trouble", ["pair down", "slow title"])
def test_a_rate_missing_for_one_pass_is_asked_again(desk, monkeypatch, trouble):
    """Le lot garde le taux de l'entrée EN ATTENDANT, et la ligne le dit. Six
    heures plus tard il a le bon, au centime du passage sain."""
    _abroad(desk)
    desk.run("2026-11-09T11:00:00")
    (healthy,), row = lots(), desk.view("2026-11-12T10:00:00")["rows"][0]
    assert (row["matured"], row["approx"]) == (True, False)
    store.twin_path(COACH).unlink()
    desk.yahoo.calls.clear()

    clock = [0.0]
    monkeypatch.setattr(twin, "_clock", lambda: clock[0])

    def slow(*args):
        clock[0] += 31.0
        return quotes.get_candles(*args)
    if trouble == "pair down":
        desk.yahoo.down.add("EURCHF=X")
        desk.run("2026-11-09T11:00:00")
    else:
        desk.run("2026-11-09T11:00:00", fetch_candles=slow)
        assert desk.yahoo.pairs_read() == []           # les 30 s sont passées
    (lot,), view = lots(), desk.view("2026-11-12T10:00:00")
    assert (lot["exit_fx"], lot["fx_assumed"]) == (0.92, True)
    assert view["rows"][0]["approx_why"] == ["fx"]
    assert view["matured"]["n"] == 0                   # en attendant, hors du verdict

    desk.yahoo.down.clear()
    desk.yahoo.calls.clear()
    desk.run("2026-11-09T16:55:00")
    assert desk.yahoo.calls == []
    desk.run("2026-11-09T17:00:00")
    assert desk.yahoo.calls == [("EURCHF=X", "2y", "1d")]
    assert lots() == [dict(healthy, tried_at="2026-11-09T17:00:00")]
    assert desk.view("2026-11-12T10:00:00")["rows"] == [row]


def test_a_rate_still_missing_is_tried_every_six_hours(desk):
    """Une seule lecture pour tous les lots de la devise, et rien d'autre ne
    bouge que l'heure de l'essai."""
    _abroad(desk)
    _abroad(desk, "MC.PA")
    desk.yahoo.down.add("EURCHF=X")
    for minute in (0, 5):
        desk.run("2026-11-09T11:%02d:00" % minute)
    before = lots()
    assert [lot["fx_assumed"] for lot in before] == [True, True]
    desk.yahoo.calls.clear()
    for at in ("09T17:05", "09T17:10", "09T22:00", "09T23:05", "09T23:10"):
        desk.run("2026-11-%s:00" % at)
    assert desk.yahoo.calls == [("EURCHF=X", "2y", "1d")] * 2
    assert lots() == [dict(lot, tried_at="2026-11-09T23:05:00") for lot in before]


def test_a_title_to_read_goes_before_a_missing_rate(desk):
    _abroad(desk)
    desk.yahoo.down.add("EURCHF=X")
    desk.run("2026-11-09T11:00:00")
    names = _orphans(desk, 6)
    desk.yahoo.down = {names[5]}
    desk.yahoo.calls.clear()
    desk.run("2026-11-09T17:00:00")                    # quatre titres, il en reste
    desk.run("2026-11-09T17:05:00")                    # le dernier échoue : fini
    assert desk.yahoo.titles_read() == names and desk.yahoo.pairs_read() == []
    desk.run("2026-11-09T17:10:00")                    # plus rien à lire
    assert desk.yahoo.calls[6:] == [("EURCHF=X", "2y", "1d")]
    assert lots("SAP.DE")[0]["fx_assumed"] is False


def test_a_copied_exit_never_asks_for_a_rate(desk):
    """Le trade réel n'a pas noté son taux : la copie vaut 0 d'écart quand même,
    il n'y a rien à redemander ni à signaler."""
    desk.enter("2026-11-02T10:00:00", "SAP.DE", "long", 7, 200.0, 190.0, fx=0.93,
               currency="EUR")
    desk.leave("2026-11-03T10:00:00", "SAP.DE", 190.0, "stop", fx=0.93)
    desk.book.trades[0].fx_rate = None
    for day in ("03", "04", "05"):
        desk.run("2026-11-%sT10:00:00" % day)
    (row,) = desk.view("2026-11-05T10:00:00")["rows"]
    assert (row["twin"]["mirrored"], row["approx"], row["diff_chf"]) == (True, False, 0.0)
    assert desk.yahoo.calls == []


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


def test_a_broken_currency_source_ends_the_pass(desk):
    _abroad(desk)
    _orphans(desk, 1)
    assert desk.run("2026-11-09T11:00:00", fetch_fx=_boom)["scanned"] == ["SAP.DE"]
    assert lots("SAP.DE")[0]["fx_assumed"] is True


def test_an_open_line_abroad_is_priced_at_the_rate_of_the_screen(desk):
    desk.enter("2026-11-02T10:00:00", "SAP.DE", "long", 7, 200.0, 190.0, fx=0.93,
               currency="EUR")
    (row,) = desk.view("2026-11-02T10:01:00", prices={"SAP.DE": 210.0},
                       fx_rates={"EUR": 0.95})["rows"]
    assert (row["real"]["pnl_chf"], row["twin"]["pnl_chf"]) == (63.5, 63.5)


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
    # Un long week-end n'est pas un cours périmé : quatre jours pile vont encore.
    for at, stale in (("2026-11-04T12:00:00", False), ("2026-11-08T12:00:00", False),
                      ("2026-11-08T12:00:01", True)):
        row = desk.view(at)["rows"][0]
        assert (row["twin"]["stale"], row["approx"], row["approx_why"]) == (
            stale, stale, ["old_price"] if stale else [])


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
    desk.run("2026-11-03T11:05:00")                    # les quatre sont à relire
    assert desk.yahoo.titles_read() == names[4:] + names[:2]
    assert desk.view("2026-11-03T11:05:00")["n_pending_scan"] == 0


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


def test_a_title_in_trouble_goes_after_the_others(desk):
    """Il est pourtant le plus anciennement lu : passé le premier, sa panne
    aurait arrêté le passage avant les titres sains."""
    names = _orphans(desk, 2)
    desk.yahoo.down.add(names[0])
    desk.run("2026-11-03T10:00:00")
    desk.run("2026-11-03T10:05:00")
    desk.yahoo.calls.clear()
    desk.run("2026-11-03T11:05:00")
    assert desk.yahoo.titles_read() == [names[1], names[0]]


def test_a_clock_a_year_ahead_freezes_nothing(desk):
    """Un seul passage à la mauvaise heure : ni lecture remise à l'an prochain,
    ni sortie « dix jours après l'échéance ». Le stop du 5 est vu, et le taux
    manquant redemandé, comme si de rien n'était."""
    _abroad(desk)
    desk.run("2026-11-04T12:00:00")
    assert twin.run("2027-11-04T12:00:00")["scanned"] == ["SAP.DE"]
    assert (lots()[0]["status"], lots()[0]["tried_at"][:4]) == ("open", "2027")
    desk.yahoo.down.add("EURCHF=X")
    desk.run("2026-11-06T12:00:00")
    assert exit_of(lots()[0])[:2] == ("stop", 190.0)

    twin.run("2027-11-06T12:00:00")
    assert (lots()[0]["fx_assumed"], lots()[0]["tried_at"][:4]) == (True, "2027")
    desk.yahoo.down.clear()
    desk.run("2026-11-06T12:05:00")
    assert lots()[0]["fx_assumed"] is False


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
    assert (twin.MAX_FAILS, twin.GIVE_UP_S) == (8, 10 * 86400)
    assert (twin.LOOK_RISK, twin.WAIT_ALL_S, twin.JUMP) == (0.01, 5 * 86400, 1.4)
    assert (twin.WATCH_GAP_S, twin.HEARTBEAT_S) == (3 * 3600, 3600)
    assert newswatch._TWIN_MAX_CYCLE_S == 150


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


def _needs_two_windows(desk, symbol, days=("02",)):
    """Une crypto dont le stop a sauté le premier soir. Le 8, cinq jours CIVILS ne
    remontent plus jusque-là : il faut une seconde lecture, plus large."""
    desk.yahoo.add(symbol, "crypto", "CHF", [
        ("2026-11-02T12:00", 100.0), ("2026-11-02T18:00", 90.0),
        ("2026-11-03T06:00", 100.0)])
    for day in days:
        desk.enter("2026-11-%sT12:00:00" % day, symbol, "long", 10, 99.0, 95.0, days=20)
        desk.leave("2026-11-%sT12:05:00" % day, symbol, 99.0, "threat")


def test_a_title_cut_between_its_two_windows_waits_its_turn(desk, monkeypatch):
    """Yahoo met 31 s à répondre : le temps manque pour la seconde fenêtre. Noté
    « essayé », le titre laisse passer les autres ; il ne barre plus la route."""
    _needs_two_windows(desk, "SOL-USD")
    _orphans(desk, 1)
    clock = [0.0]
    monkeypatch.setattr(twin, "_clock", lambda: clock[0])

    def slow(*args):
        clock[0] += 31.0
        return quotes.get_candles(*args)
    assert desk.run("2026-11-08T00:30:00", fetch_candles=slow)["scanned"] == []
    (lot,) = lots("SOL-USD")
    assert (lot["status"], lot["mark"], lot["fails"]) == ("open", None, 0)
    assert desk.run("2026-11-08T00:35:00", fetch_candles=slow)["scanned"] == ["T00.PA"]
    assert desk.yahoo.titles_read() == ["SOL-USD", "T00.PA"]
    assert desk.run("2026-11-08T01:30:00")["scanned"] == ["SOL-USD"]   # une heure après
    assert exit_of(lots("SOL-USD")[0])[:2] == ("stop", 95.0)


def test_a_title_once_started_is_finished_beyond_the_quota(desk):
    names = _orphans(desk, 3) + ["ZEC-USD"]
    _needs_two_windows(desk, "ZEC-USD")
    assert desk.run("2026-11-08T00:30:00")["scanned"] == names
    assert desk.yahoo.calls[3:] == [("ZEC-USD", "5d", "15m"), ("ZEC-USD", "1mo", "15m")]
    assert exit_of(lots("ZEC-USD")[0])[:2] == ("stop", 95.0)


@pytest.mark.parametrize("days", [["02"], ["02", "05"]])
def test_a_window_too_short_is_widened(desk, days):
    """Après cinq jours et demi d'arrêt, le stop du premier soir serait resté
    invisible. Une ligne plus récente lue avec elle n'y change rien : on part de
    la plus ancienne."""
    _needs_two_windows(desk, "SOL-USD", days)
    desk.run("2026-11-08T00:30:00")
    assert [c[1:] for c in desk.yahoo.calls] == [("5d", "15m"), ("1mo", "15m")]
    first, others = lots()[0], lots()[1:]
    assert exit_of(first)[:2] == ("stop", 95.0)
    assert first["exit_at"][:10] == "2026-11-02"
    assert all(lot["status"] == "open" for lot in others)


# =========================================================================== #
#  Pas de données n'est pas un résultat
# =========================================================================== #

@pytest.mark.parametrize("trouble", ["empty", "unknown"])
def test_a_line_without_any_candle_is_unmeasured_and_heals(desk, trouble):
    """Le cours de l'écran n'y change rien : il ne dit pas si le stop a sauté."""
    (name,) = _orphans(desk, 1)
    getattr(desk.yahoo, trouble).add(name)
    desk.run("2026-11-03T10:00:00")
    view = desk.view("2026-11-03T10:00:00", prices={name: 101.0})
    twin_side = view["rows"][0]["twin"]
    assert (twin_side["status"], twin_side["why"]) == ("unmeasured", "no_data")
    # Rien de mesuré, donc rien d'approché : même sans cours à l'écran.
    assert desk.view("2026-11-03T10:00:00")["rows"][0]["approx_why"] == []
    assert view["rows"][0]["diff_chf"] is None
    assert (view["n_unmeasured"], view["n_pending_scan"], view["total"]["n"]) == (1, 0, 0)
    assert view["n_split"] == 0

    getattr(desk.yahoo, trouble).clear()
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


@pytest.mark.parametrize("trouble", ["down", "empty", "unknown"])
def test_a_lot_already_read_never_becomes_unmeasured(desk, trouble):
    (name,) = _orphans(desk, 1)
    desk.run("2026-11-03T10:00:00")
    getattr(desk.yahoo, trouble).add(name)
    for day in range(4, 16):
        desk.run("2026-11-%02dT10:00:00" % day)
    assert (lots()[0]["status"], lots()[0]["fails"]) == ("open", 12)
    assert desk.view("2026-11-15T10:00:00")["n_unmeasured"] == 0


def test_a_delisted_title_leaves_at_its_last_price(desk):
    """Lu une fois, puis radié : Yahoo répond 404 à jamais. Dix jours après
    l'échéance le lot sort au dernier cours lu, et la ligne le dit."""
    (name,) = _orphans(desk, 1)                        # échéance : le 22 à 10:00
    desk.run("2026-11-03T10:00:00")
    (seen,) = lots()
    del desk.yahoo.titles[name]
    for hours in range(6, 29 * 24 + 1, 6):
        desk.run(plus_days("2026-11-03T10:00:00", hours / 24.0))
    assert (lots()[0]["tried_at"], lots()[0]["status"]) == ("2026-12-02T10:00:00", "open")
    desk.run("2026-12-02T16:00:00")
    (lot,) = lots()
    assert exit_of(lot) == ("deadline", seen["mark"], seen["mark_at"],
                            round((seen["mark"] - 100.0) * 10 - 3.0, 2))
    assert (lot["last_price"], lot["fx_assumed"]) == (True, False)
    view = desk.view("2026-12-02T16:00:00")
    assert (view["rows"][0]["approx_why"], view["total"]["n"], view["matured"]["n"]) == (
        ["old_price"], 1, 0)
    desk.yahoo.calls.clear()
    desk.run("2026-12-20T10:00:00")
    assert desk.yahoo.calls == []                      # plus une lecture en vain


def test_a_suspended_title_leaves_at_its_last_price(desk):
    """Yahoo répond, mais sans rien de nouveau : huit fois de suite passé les
    dix jours, comme pour un titre qui ne répond plus."""
    _orphans(desk, 1)
    tape = [bar("2026-11-03T09:00:00", 100, 101, 99, 100),
            bar("2026-11-04T09:00:00", 100, 104, 99, 103)]
    desk.run("2026-11-04T12:00:00", fetch_candles=lambda *a: tape)
    for quarter in range(0, 9):
        assert (lots()[0]["status"], lots()[0]["fails"]) == ("open", max(0, quarter - 1))
        desk.run(plus_days("2026-12-02T10:00:00", quarter / 4.0),
                 fetch_candles=lambda *a: tape)
    assert exit_of(lots()[0])[:3] == ("deadline", 103, "2026-11-04T10:00:00")
    assert lots()[0]["last_price"] is True


def test_one_outage_after_a_long_stop_closes_nothing(desk):
    """Serveur éteint deux semaines au-delà de l'échéance, et Yahoo en panne au
    premier passage : le lot attend, puis sort normalement. Les huit échecs de
    novembre, guéris depuis, ne comptent plus."""
    (name,) = _orphans(desk, 1)
    for day in range(3, 13):
        desk.yahoo.down = set() if day in (3, 12) else {name}
        desk.run("2026-11-%02dT10:00:00" % day)
    desk.yahoo.down.add(name)
    desk.run("2026-12-07T10:00:00")
    assert (lots()[0]["status"], lots()[0]["fails"]) == ("open", 1)
    desk.yahoo.down.clear()
    desk.run("2026-12-07T11:00:00")
    assert exit_of(lots()[0])[0::2] == ("deadline", "2026-11-23T09:00:00")   # un lundi
    assert lots()[0]["last_price"] is False
    assert desk.view("2026-12-07T11:00:00")["rows"][0]["approx"] is False


def test_a_title_never_priced_stays_unmeasured(desk):
    (name,) = _orphans(desk, 1)
    del desk.yahoo.titles[name]
    for day in range(0, 60):
        desk.run(plus_days("2026-11-03T10:00:00", day))
    (lot,) = lots()
    assert (lot["status"], lot["last_price"], lot["exit_at"]) == (
        "unmeasured", False, None)


def test_a_late_reinforcement_without_a_quote_waits(desk):
    """Renforcée bien après une échéance supposée, sur un titre suspendu : pas de
    cours, donc pas de dernier cours, et le passage va au bout."""
    tape = [bar("2026-10-26T09:00:00", 100, 101, 99, 100)]
    desk.enter("2026-10-05T10:00:00", "NESN.SW", "long", 10, 100.0, 90.0, days=None)
    desk.run("2026-11-09T09:00:00", fetch_candles=lambda *a: tape)
    desk.enter("2026-11-09T10:00:00", "NESN.SW", "long", 5, 101.0, 90.0)
    for hour in range(10, 18):
        out = desk.run("2026-11-09T%02d:00:00" % hour, fetch_candles=lambda *a: tape)
    assert (out["scanned"], lots()[1]["status"], lots()[1]["fails"]) == (
        ["NESN.SW"], "open", 8)


def test_the_last_price_gives_way_to_the_real_exit(desk):
    """Suspendu, le vrai compte ne peut pas vendre non plus. À la reprise il
    sort, l'échéance passée : la copie remplace le dernier cours."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=3)
    tape = [bar("2026-11-03T09:00:00", 100, 101, 99, 100)]
    for day in range(6, 25):
        desk.run("2026-11-%02dT12:00:00" % day, fetch_candles=lambda *a: tape)
    assert (lots()[0]["last_price"], lots()[0]["exit_price"]) == (True, 100)
    desk.leave("2026-11-25T09:05:00", "NESN.SW", 80.0, "deadline")
    desk.run("2026-11-25T09:05:00")
    (row,) = desk.view("2026-11-25T09:05:00")["rows"]
    assert (lots()[0]["last_price"], row["approx"], row["diff_chf"]) == (
        False, False, 0.0)


def test_a_title_silent_since_the_entry_is_unmeasured_after_five_days(desk):
    (name,) = _orphans(desk, 1)
    old = [bar("2026-10-30T09:00:00", 100, 101, 99, 100)]
    desk.run("2026-11-06T10:00:00", fetch_candles=lambda *a: old)
    assert desk.view("2026-11-06T10:00:00")["n_pending_scan"] == 1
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


def test_nothing_new_is_written_once_an_hour(desk):
    """La date du dernier passage dit si un renfort est vu à temps, et si le jumeau
    tourne encore : elle reste fraîche. Entre-temps, rien n'est écrit."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    assert desk.run("2026-11-02T10:00:00")["saved"] is True
    before, state = store.twin_path(COACH).read_bytes(), store.load_twin(COACH)
    for at in ("2026-11-02T10:00:00", "2026-11-02T10:05:00", "2026-11-02T10:59:59"):
        assert desk.run(at)["saved"] is False
        assert store.twin_path(COACH).read_bytes() == before
    assert state["updated_at"] == "2026-11-02T10:00:00"
    assert desk.run("2026-11-02T11:00:00")["saved"] is True
    assert store.load_twin(COACH) == dict(state, updated_at="2026-11-02T11:00:00")


def test_a_date_of_the_future_is_written_again(desk):
    """Un passage joué à la mauvaise heure : la date attendrait un an."""
    desk.run("2026-11-02T10:00:00")
    twin.run("2027-11-02T10:00:00")
    assert desk.view("2026-11-02T10:05:00")["behind"] is True
    assert desk.run("2026-11-02T10:05:00")["saved"] is True
    assert store.load_twin(COACH)["updated_at"] == "2026-11-02T10:05:00"


def test_the_page_knows_when_the_twin_no_longer_runs(desk):
    """Un cycle de veille toujours trop long l'arrête sans un bruit."""
    assert desk.view("2026-11-02T09:00:00")["behind"] is True          # jamais passé
    desk.run("2026-11-02T10:00:00")
    assert [desk.view(at)["behind"] for at in (
        "2026-11-02T10:00:00", "2026-11-02T13:00:00", "2026-11-02T13:00:01")] == [
        False, False, True]


def test_the_first_pass_dates_the_start_even_on_an_empty_book(desk):
    desk.run("2026-11-02T09:05:00")
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    view = desk.view("2026-11-02T10:00:00")
    assert (view["started_at"], view["since"], view["n_reconstructed"]) == (
        "2026-11-02T09:05:00", "2026-11-02T10:00:00", 0)


@pytest.mark.parametrize("content", ["{pas du json", "[]", '{"positions": 3}',
                                     '{"positions": []}', None])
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


def test_what_was_read_is_kept_whatever_breaks_next(desk, monkeypatch):
    _orphans(desk, 1)
    monkeypatch.setattr(twin, "_ask_rates_again", _boom)
    assert desk.run("2026-11-03T10:00:00")["saved"] is True
    assert lots()[0]["mark"] is not None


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
#  Le tout dernier volet du cycle de veille — ``newswatch.run_once``
# =========================================================================== #

WATCH = datetime(2026, 11, 2, 8, 5, 7, 654321, tzinfo=timezone.utc)   # 09:05 à Rome


def _step(order, name):
    return lambda *a, **kw: order.append(name)


def test_the_twin_is_the_very_last_step(muted):
    """La convergence peut passer un VRAI ordre, les alertes de prix se lisent à
    la seconde : une lecture du jumeau avant elles en changerait le cours."""
    store.save_alerts("massii", [price_alerts.new_alert(
        "a1", "NESN.SW", "above", 500.0, "2026-11-02T09:00:00")])
    order = []
    _watch(WATCH, **{name: _step(order, name) for name in (
        "twin_check", "translate", "converge", "alert_quote", "coach_check",
        "weekly_check", "backup_check")})
    assert order == ["backup_check", "weekly_check", "coach_check", "alert_quote",
                     "converge", "translate", "twin_check"]


def test_the_twin_passes_even_when_everything_else_is_down(muted):
    order = []
    _watch(WATCH, twin_check=_step(order, "jumeau"), **{name: _boom for name in (
        "backup_check", "weekly_check", "coach_check", "judge", "converge",
        "translate")})
    assert order == ["jumeau"]


def test_a_broken_twin_changes_nothing_in_the_report(muted, tmp_path, monkeypatch):
    healthy = _watch(WATCH, twin_check=lambda now_iso: None)
    monkeypatch.setattr(store, "DATA_DIR", tmp_path / "neuf")
    assert _watch(WATCH, twin_check=_boom) == healthy
    assert not [key for key in healthy if "twin" in key]


@pytest.mark.parametrize("utc, rome", [
    ("2026-11-02T08:05:07", "2026-11-02T09:05:07"),       # heure d'hiver
    ("2026-10-12T22:30:00", "2026-10-13T00:30:00"),       # d'été, le lendemain
])
def test_the_twin_is_told_the_local_time(muted, utc, rome):
    """Le cycle parle UTC, le simulateur écrit ses heures à Rome et sans fuseau
    (``Position.opened_at``) : c'est ce format-là que le jumeau reçoit."""
    seen = []
    now = datetime.fromisoformat(utc).replace(microsecond=654321, tzinfo=timezone.utc)
    _watch(now, twin_check=seen.append)
    assert seen == [rome]


@pytest.mark.parametrize("lasted, order", [(150.0, ["jumeau"]), (150.5, [])])
def test_a_cycle_already_too_long_skips_the_twin(muted, monkeypatch, caplog, lasted,
                                                 order):
    """Un cycle part toutes les 300 s, en un seul exemplaire : un jumeau lancé
    trop tard ferait sauter le tick suivant du vrai compte."""
    clock, seen = [1000.0], []
    monkeypatch.setattr(newswatch, "_monotonic", lambda: clock[0])

    def slow(**kw):
        clock[0] += lasted
    with caplog.at_level(logging.DEBUG, logger="omenserver"):
        _watch(WATCH, converge=slow, twin_check=_step(seen, "jumeau"))
    assert seen == order
    assert {r.levelname for r in caplog.records if "jumeau" in r.getMessage()} == (
        set() if order else {"INFO"})


def test_the_default_step_is_the_real_twin(desk, muted):
    desk.enter("2026-11-02T09:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    store.save_portfolio(COACH, desk.book.to_dict())
    _watch(WATCH)
    assert store.load_twin(COACH)["updated_at"] == "2026-11-02T09:05:07"


def test_without_telegram_or_without_an_account_nothing_happens(desk, muted):
    seen = []
    _watch(WATCH, tg_cfg={}, twin_check=seen.append)
    _watch(WATCH)
    assert seen == [] and desk.yahoo.calls == []
    assert not store.twin_path(COACH).exists()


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


def test_a_block_json_cannot_write_only_hides_its_card(tmp_path, monkeypatch, caplog):
    """JSON strict ne sait pas écrire un NaN : sans contrôle, la réponse ENTIÈRE
    échoue, et plus une donnée du vrai compte n'arrive à l'écran."""
    client, _market = make_client(tmp_path, monkeypatch)
    account = Desk()
    account.enter("2026-08-03T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    store.save_portfolio(COACH, account.book.to_dict())
    monkeypatch.setattr(twin, "view",
                        lambda *a: {"enabled": True, "n_lines": float("nan")})
    answer = client.get("/api/paper/coach-trader")
    assert (answer.status_code, answer.json()["twin"]) == (200, None)
    assert "livre jumeau" in caplog.text
    monkeypatch.undo()
    monkeypatch.setattr(store, "DATA_DIR", tmp_path / "autre")
    client, _market = make_client(tmp_path / "bis", monkeypatch)
    store.save_portfolio(COACH, account.book.to_dict())
    monkeypatch.setattr(twin, "TWIN_BOOK", False)
    off = client.get("/api/paper/coach-trader").json()
    assert dict(answer.json(), twin=None) == dict(off, twin=None)


@pytest.mark.parametrize("field", ["updated_at", "repaired", "deadline_assumed",
                                   "exit_reason"])
def test_a_damaged_twin_file_gives_its_card_back(tmp_path, monkeypatch, field):
    """Un NaN écrit dans le fichier masquait la carte, et pour toujours."""
    client, _market = make_client(tmp_path, monkeypatch)
    account = Desk()
    account.enter("2026-08-03T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    account.leave("2026-08-04T10:00:00", "NESN.SW", 95.0, "stop")
    book = account.book.to_dict()
    store.save_portfolio(COACH, book)
    state = twin.observe(None, book, "2026-08-04T10:00:00")
    store.save_twin(COACH, state)
    healthy = client.get("/api/paper/coach-trader").json()["twin"]

    (line,) = state["lines"].values()
    next(d for d in (state, line, line["lots"][0]) if field in d)[field] = float("nan")
    store.save_twin(COACH, state)
    answer = client.get("/api/paper/coach-trader")
    assert (answer.status_code, answer.json()["twin"]) == (200, healthy)
    assert healthy["n_lines"] == 1


# =========================================================================== #
#  Compter — ``view``
# =========================================================================== #

CONTRACT = {
    "": ["enabled", "min_sample", "started_at", "updated_at", "behind", "since",
         "n_lines", "n_reconstructed", "n_unmeasured", "n_split", "n_pending_scan",
         "total", "matured", "verdict", "judged", "by_intervention", "rows"],
    "total": ["n", "real_chf", "twin_chf", "diff_chf"],
    "matured": ["n", "real_chf", "twin_chf", "diff_chf", "real_wins", "twin_wins",
                "real_days", "twin_days"],
    "judged": ["n", "next", "look"],
    "look": ["n", "at", "mean_diff_chf", "low_chf", "high_chf", "confidence_pct"],
    "row": ["id", "symbol", "side", "currency", "qty", "opened_at", "reconstructed",
            "repaired", "lots", "matured", "approx", "approx_why", "intervention",
            "real", "twin", "diff_chf"],
    "real": ["status", "pnl_chf", "exit_at", "exit_price", "exit_reason", "days"],
    "twin": ["status", "why", "pnl_chf", "exit_at", "exit_price", "exit_reason",
             "days", "stop", "deadline", "deadline_assumed", "mirrored", "stale"],
}


def test_the_view_keeps_the_contract_with_the_screen(desk):
    _tightened_and_stopped(desk)
    desk.run("2026-11-12T11:00:00")
    desk.enter("2026-11-12T11:00:00", "SAP.DE", "short", 3, 200.0, 210.0, days=5)
    view = desk.view("2026-11-17T12:00:00", prices={"SAP.DE": 199.0})
    assert list(view) == CONTRACT[""]
    for name in ("total", "matured", "judged"):
        assert list(view[name]) == CONTRACT[name]
    look = _judged([1.0] * 30)["judged"]["look"]
    assert list(look) == CONTRACT["look"] and look["at"] == "2026-10-14T10:00:00"
    for row in view["rows"]:
        assert list(row) == CONTRACT["row"]
        assert list(row["real"]) == CONTRACT["real"]
        assert list(row["twin"]) == CONTRACT["twin"]
    assert [r["symbol"] for r in view["rows"]] == ["SAP.DE", "NESN.SW"]   # récent d'abord
    assert view["since"] == "2026-11-02T10:00:00"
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
    assert view["judged"] == {"n": 0, "next": 30, "look": None}
    assert (view["matured"]["n"], view["matured"]["real_days"]) == (0, None)
    assert view["started_at"] == "2026-11-02T10:00:00" and view["updated_at"] is None
    assert (view["behind"], view["n_split"]) == (True, 0)


def test_the_screen_never_lags_behind_the_real_book(desk):
    """Entre deux passages, une ligne neuve est déjà là et une ligne vendue
    attend sa lecture — sans rien écrire."""
    desk.run("2026-11-02T09:00:00")
    before = store.twin_path(COACH).read_bytes()
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    view = desk.view("2026-11-02T10:01:00", prices={"NESN.SW": 101.0})
    assert view["rows"][0]["diff_chf"] == 0.0
    desk.leave("2026-11-02T10:02:00", "NESN.SW", 101.0, "manual")
    view = desk.view("2026-11-02T10:03:00", prices={"NESN.SW": 101.0})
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
    assert [desk.view(at)["matured"]["n"] for at in (
        "2026-11-12T10:00:00", "2026-11-17T09:59:59", "2026-11-17T10:00:00")] == [0, 0, 1]


def test_an_assumed_deadline_never_counts_in_the_verdict(desk):
    """Les 20 jours par défaut sont NOTRE choix, pas une règle du coach : la
    ligne reste à l'écran et dans le total, jamais dans le verdict."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-10-05T09:00", 100.0),
                                                ("2026-10-23T17:30", 120.0)])
    desk.enter("2026-10-05T10:00:00", "NESN.SW", "long", 10, 100.0, 90.0, days=None)
    desk.leave("2026-10-06T10:00:00", "NESN.SW", 100.0, "threat")
    desk.run("2026-11-02T10:00:00")
    view = desk.view("2026-11-02T10:00:00")
    (row,) = view["rows"]
    assert (row["twin"]["status"], row["twin"]["deadline_assumed"]) == ("closed", True)
    assert (row["matured"], row["approx"], row["approx_why"]) == (
        False, True, ["deadline"])
    assert (view["total"]["n"], view["total"]["diff_chf"]) == (1, row["diff_chf"])
    assert (view["matured"]["n"], view["by_intervention"]) == (0, {})

    # Sortie par le stop de départ, copiée du réel : rien n'y est supposé.
    desk.enter("2026-10-07T10:00:00", "NESN.SW", "long", 10, 100.0, 90.0, days=None)
    desk.leave("2026-10-08T10:00:00", "NESN.SW", 90.0, "stop")
    desk.run("2026-11-02T10:00:00")
    copied = desk.view("2026-11-02T10:00:00")["rows"][0]
    assert (copied["matured"], copied["approx"], copied["diff_chf"]) == (
        False, False, 0.0)


def test_an_approximate_line_says_why_and_never_counts(desk):
    """Trois suppositions à la fois, toujours dans le même ordre : échéance de notre
    choix, titre radié sorti à son dernier cours, taux du jour introuvable."""
    _abroad(desk)
    desk.book.trades[0].thesis_deadline = desk.book.trades[0].horizon_days = None
    desk.yahoo.add("SAP.DE", "europe", "EUR", [("2026-11-02T00:00", 200.0),
                                                ("2026-11-05T09:00", 204.0)])
    desk.yahoo.down.add("EURCHF=X")
    desk.run("2026-11-04T12:00:00")
    desk.yahoo.unknown.add("SAP.DE")
    for quarter in range(0, 10):
        desk.run(plus_days("2026-12-03T10:00:00", quarter / 4.0))
    view = desk.view("2026-12-10T10:00:00")
    (row,) = view["rows"]
    assert (row["approx"], row["approx_why"]) == (True, ["deadline", "old_price", "fx"])
    assert (view["total"]["n"], view["matured"]["n"]) == (1, 0)
    assert view["by_intervention"] == {}


def test_a_real_line_still_open_after_its_deadline_does_not_count(desk):
    """Le coach garde le titre : le jumeau est sorti, mais son écart bouge encore."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [("2026-11-02T09:00", 100.0),
                                                ("2026-11-20T09:00", 110.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=3)
    desk.run("2026-11-05T11:00:00")
    view = desk.view("2026-11-19T10:00:00", prices={"NESN.SW": 109.0})
    (row,) = view["rows"]
    assert (row["real"]["status"], row["twin"]["status"]) == ("open", "closed")
    assert row["diff_chf"] is not None and row["approx"] is False
    assert (row["matured"], view["matured"]["n"], view["total"]["n"]) == (False, 0, 1)


def test_a_twin_not_read_since_its_deadline_does_not_count(desk):
    """Le jumeau ne tourne plus : son lot attend toujours, au cours de l'écran. Ce
    latent n'est pas un résultat."""
    _tightened_and_stopped(desk)
    desk.run("2026-11-10T12:00:00")
    view = desk.view("2026-11-20T10:00:00", prices={"NESN.SW": 104.0})
    (row,) = view["rows"]
    assert (row["real"]["status"], row["twin"]["status"]) == ("closed", "open")
    assert (row["approx"], view["behind"]) == (False, True)
    assert (row["matured"], view["total"]["n"], view["matured"]["n"]) == (False, 1, 0)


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


@pytest.mark.parametrize("scale", ["inconnu", 3])
def test_an_unknown_fee_scale_is_the_default_one(desk, scale):
    """Même repli que ``paper_router`` : le vrai compte vit avec, la carte aussi."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    first, second = (
        twin.view(None, dict(desk.book.to_dict(), fee_profile=profile),
                  {"NESN.SW": 101.0}, {}, "2026-11-02T10:05:00")["rows"]
        for profile in (scale, models.DEFAULT_FEE_PROFILE))
    assert first == second


def test_a_reinforced_line_is_judged_on_its_first_stop(desk):
    """Renforcée avec un stop relevé à 98, sortie à 98 : c'est un stop resserré."""
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0)
    desk.run("2026-11-02T10:00:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 5, 103.0, 98.0)
    desk.run("2026-11-03T10:00:00")
    desk.leave("2026-11-04T10:00:00", "NESN.SW", 98.0, "stop")
    (row,) = desk.view("2026-11-04T10:00:00")["rows"]
    assert (row["lots"], row["intervention"]) == (2, "tight_stop")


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


@pytest.mark.parametrize("dip, kind, judged", [(93.0, "mixed", 1), (97.0, "none", 0)])
def test_a_stop_moved_away_by_a_reinforcement_is_an_intervention(desk, dip, kind, judged):
    """Le renfort éloigne le stop de toute la ligne, de 95 à 90. Le creux emporte le
    premier lot du jumeau ; le vrai compte tient, et sort à l'échéance. Sa sortie est
    conforme, l'écart est pourtant l'œuvre du coach : étiquetée « rien changé », la
    ligne ne compterait que les fois où ce pari échoue."""
    desk.yahoo.add("NESN.SW", "europe", "CHF", [
        ("2026-11-02T09:00", 100.0), ("2026-11-03T10:00", 98.0),
        ("2026-11-04T12:00", dip), ("2026-11-06T12:00", 104.0),
        ("2026-11-12T09:00", 108.0), ("2026-11-30T12:00", 108.0)])
    desk.enter("2026-11-02T10:00:00", "NESN.SW", "long", 10, 100.0, 95.0, days=10)
    desk.run("2026-11-02T10:00:00")
    desk.run("2026-11-03T09:55:00")
    desk.enter("2026-11-03T10:00:00", "NESN.SW", "long", 5, 98.0, 90.0)
    _old_engine_stop(desk, "NESN.SW", 90.0)
    for day in range(3, 12):
        desk.run("2026-11-%02dT10:00:00" % day)
    desk.leave("2026-11-12T10:00:00", "NESN.SW", 108.0, "deadline")
    desk.run("2026-11-12T10:05:00")
    view = desk.view("2026-11-17T10:00:00")
    (row,) = view["rows"]
    assert (row["lots"], row["matured"], row["approx_why"]) == (2, True, [])
    assert (row["intervention"], view["judged"]["n"]) == (kind, judged)
    assert (row["diff_chf"] == 0.0) is (kind == "none")


# =========================================================================== #
#  Le verdict — à des paliers fixés d'avance
# =========================================================================== #

def _portfolio_of(diffs, days=None):
    """Un compte sans frais dont la ligne ``i`` vaut ``diffs[i]`` d'écart : le réel
    sort le lendemain à 100 + écart, le jumeau à 100, à l'échéance (``days[i]``
    jours, sinon 4). ``None`` : le coach n'y touche pas, le stop de départ saute."""
    store.twin_path(COACH).unlink(missing_ok=True)
    desk = Desk("tv_paper")
    days = days or [4] * len(diffs)
    tape = [bar(plus_days("2026-10-05T10:00:00", day), 100, 101, 99, 100)
            for day in range(0, max(days) + 1)]
    for i, diff in enumerate(diffs):
        name = "T%02d.PA" % i
        desk.enter("2026-10-05T10:00:00", name, "long", 1, 100.0, 50.0, days=days[i])
        desk.leave("2026-10-06T10:00:00", name, 50.0 if diff is None else 100.0 + diff,
                   "stop" if diff is None else "threat")
    end = plus_days("2026-10-05T10:00:00", max(days) + 1)
    for minutes in range(0, 5 * (len(diffs) // 4 + 1), 5):
        desk.run(plus_days(end, minutes / 1440.0), fetch_candles=lambda *a: tape)
    return desk


def _judged(diffs, days=None):
    """Ce que dit la carte, une fois tout le monde arrivé."""
    return _portfolio_of(diffs, days).view("2027-03-01T10:00:00")


# Les écarts d'un coach SANS aucun avantage : moyenne EXACTEMENT nulle, et
# dissymétrique comme les vrais (beaucoup de petits gains, quelques grosses
# occasions manquées).
NO_EDGE = [-529, -330, -255, -207, -173, -146, -123, -104, -88, -74, -61, -49, -38,
           -29, -20, -11, -3, 4, 11, 16, 22, 28, 34, 40, 46, 52, 59, 66, 74, 82, 91,
           101, 112, 124, 138, 155, 177, 206, 251, 351]


def test_without_any_edge_the_card_hardly_ever_names_a_winner():
    """3 000 comptes de 240 trades. Un intervalle à 95 % relu à chaque trade finit
    par désigner un gagnant imaginaire dans plus d'un compte sur sept : c'est la
    raison des paliers. Avec eux, moins d'un sur vingt, sur toute la vie."""
    assert sum(NO_EDGE) == 0
    rng, worlds, fooled, fooled_before = random.Random(20261227), 3000, 0, 0
    t95 = {n: twin._student(n - 1, 0.05) for n in range(30, 121)}
    for _ in range(worlds):
        diffs = rng.choices(NO_EDGE, k=240)
        fooled += any(twin._verdict(diffs[:n])[0] in ("active_better", "twin_better")
                      for n in (30, 60, 120, 240))
        total = squares = 0
        for n, diff in enumerate(diffs[:120], start=1):
            total, squares = total + diff, squares + diff * diff
            if n >= 30 and abs(total / n) > t95[n] * math.sqrt(
                    (squares - total * total / n) / (n - 1) / n):
                fooled_before += 1
                break
    assert fooled / worlds <= 0.05
    assert fooled_before / worlds > 0.15


@pytest.mark.parametrize("count, shift, verdict", [
    (29, 9.0, "too_few"), (30, 0.5, "unclear"), (30, 9.0, "active_better"),
    (30, -9.0, "twin_better"), (60, 9.0, "active_better"),
])
def test_the_verdict_and_its_interval(count, shift, verdict):
    diffs = [shift + (10.0 if i % 2 else -10.0) for i in range(count)]
    view, mean = _judged(diffs), sum(diffs) / count
    matured, judged = view["matured"], view["judged"]
    assert (matured["n"], judged["n"], view["verdict"]) == (count, count, verdict)
    assert matured["real_wins"] == sum(1 for d in diffs if d > 0)
    assert (matured["twin_wins"], matured["real_days"], matured["twin_days"]) == (
        0, 1.0, 4.0)
    assert view["by_intervention"]["early"]["n"] == count
    if count < 30:
        assert (judged["look"], judged["next"]) == (None, 30)
        return
    spread = math.sqrt(sum((d - mean) ** 2 for d in diffs) / (count - 1))
    t, confidence = {30: (2.75639, 99.0), 60: (2.91644, 99.5)}[count]     # tables
    assert judged == {"n": count, "next": 2 * count, "look": {
        "n": count, "at": "2026-10-14T10:00:00", "mean_diff_chf": round(mean, 2),
        "low_chf": round(mean - t * spread / math.sqrt(count), 2),
        "high_chf": round(mean + t * spread / math.sqrt(count), 2),
        "confidence_pct": confidence}}


def test_nothing_moves_between_two_looks():
    """Du 31e au 59e trade, même énormes, le verdict et son intervalle restent ceux
    du 30e. Au 60e, tout est rejugé, sur les 60 et un risque deux fois plus petit."""
    diffs = [9.0 + (10.0 if i % 2 else -10.0) for i in range(30)] + [-5000.0] * 30
    first = twin._verdict(diffs[:30])
    assert (first[0], first[1]["n"], first[2]) == ("active_better", 30, 60)
    for count in range(31, 60):
        assert twin._verdict(diffs[:count]) == first
    verdict, look, following = twin._verdict(diffs)
    assert (verdict, look["n"], look["confidence_pct"], following) == (
        "twin_better", 60, 99.5, 120)
    assert [twin._verdict([1.0, -1.0] * 480)[1][k] for k in ("n", "confidence_pct")] == [
        960, 99.96875]


def test_a_look_is_dated_from_the_trade_that_completes_it():
    """La ligne ``i`` arrive à échéance le jour 4 + i : à chaque date, on sait
    combien de trades comptent. Le palier s'ouvre cinq jours après le 30e."""
    desk = _portfolio_of([9.0 + (10.0 if i % 2 else -10.0) for i in range(60)],
                         [4 + i for i in range(60)])

    def on(count, late_s=0):
        """La carte à la seconde où le trade ``count`` compte (``late_s`` plus tard)."""
        view = desk.view(iso_of(ep(plus_days("2026-10-05T10:00:00", 3 + count + 5))
                                + late_s))
        look = view["judged"]["look"]
        return (view["judged"]["n"], view["judged"]["next"], view["verdict"],
                look and (look["n"], look["at"]))
    assert on(30, late_s=-1) == (29, 30, "too_few", None)
    first = "2026-11-12T10:00:00"
    assert on(30) == (30, 60, "active_better", (30, first))
    assert on(45) == (45, 60, "active_better", (30, first))
    assert on(60, late_s=-1) == (59, 60, "active_better", (30, first))
    assert on(60) == (60, 120, "active_better", (60, "2026-12-12T10:00:00"))


def test_an_untouched_trade_proves_nothing_about_the_coach():
    """26 trades que le coach n'a pas touchés valent 0 par construction : comptés,
    ils serreraient l'intervalle autour de quatre petits gains égaux."""
    view = _judged([None] * 26 + [4.0] * 4)
    assert (view["matured"]["n"], view["judged"]["n"]) == (30, 4)
    assert (view["verdict"], view["judged"]["look"]) == ("too_few", None)
    assert {kind: group["n"] for kind, group in view["by_intervention"].items()} == {
        "early": 4, "none": 26}


def test_thirty_changes_without_effect_prove_nothing():
    """Trente décisions du coach qui n'ont rien changé : elles comptent, elles.
    L'intervalle se réduit à 0, qui CONTIENT 0."""
    view = _judged([0.0] * 30)
    assert (view["judged"]["n"], view["verdict"]) == (30, "unclear")
    assert view["judged"]["look"]["low_chf"] == view["judged"]["look"]["high_chf"] == 0.0


@pytest.mark.parametrize("nu, risk, t", [
    (29, 0.01, 2.75639), (59, 0.005, 2.91644), (119, 0.0025, 3.08903),
    (239, 0.00125, 3.26617), (479, 0.000625, 3.44334), (29, 0.05, 2.04523)])
def test_the_student_quantile_matches_the_tables(nu, risk, t):
    assert twin._student(nu, risk) == pytest.approx(t, abs=1e-5)


@pytest.mark.parametrize("shuffled", [False, True])
def test_the_trades_are_judged_in_the_order_they_ended(shuffled):
    """Une énorme perte arrivée APRÈS les trente premiers ne les touche pas, où
    qu'elle soit dans le livre. Arrivée avant eux, elle en fait partie. En même
    temps qu'eux, l'identifiant tranche : elle est T00 ou T30."""
    diffs = [9.0 + (10.0 if i % 2 else -10.0) for i in range(30)]
    for days, verdict in ((9, "active_better"), (3, "unclear"),
                          (4, "unclear" if shuffled else "active_better")):
        book = [(diff, 4) for diff in diffs]
        book.insert(0 if shuffled else 30, (-5000.0, days))
        view = _judged([d for d, _day in book], [day for _d, day in book])
        assert (view["judged"]["n"], view["verdict"]) == (31, verdict)


def test_the_last_real_exit_also_delays_a_trade():
    """Le coach garde une ligne au-delà de son échéance : elle est finie le jour où
    il en sort, pas avant."""
    desk = _portfolio_of([5.0, 5.0])
    desk.book.trades[0].exit_at = "2026-10-20T10:00:00"
    counted = [desk.view(at)["matured"]["n"] for at in (
        "2026-10-14T09:59:59", "2026-10-14T10:00:00",
        "2026-10-25T08:59:59", "2026-10-25T09:00:00")]      # l'heure d'hiver, le 25
    assert counted == [0, 1, 1, 2]


def test_a_stopped_twin_and_a_waiting_one_count_on_the_same_day(desk):
    """Échéance un samedi. Compter le jumeau stoppé dès le samedi, et le gagnant
    seulement à la réouverture, laisserait tout un week-end aux seuls perdants."""
    for name, low in (("PERD.SW", 94.0), ("GAGN.SW", 98.0)):
        desk.yahoo.add(name, "europe", "CHF", [
            ("2026-11-02T09:00", 100.0), ("2026-11-04T12:00", low),
            ("2026-11-06T09:00", 100.0), ("2026-11-20T09:00", 105.0)])
        desk.enter("2026-11-02T10:00:00", name, "long", 10, 100.0, 95.0, days=12)
        desk.leave("2026-11-03T10:00:00", name, 100.0, "risk")
    counted = {}
    for at in ("03T10:05:00", "05T12:00:00", "13T12:00:00", "14T10:05:00",
               "15T20:00:00", "16T09:20:00", "16T10:25:00", "19T09:59:59",
               "19T10:00:00"):
        desk.run("2026-11-" + at)
        view = desk.view("2026-11-" + at)
        counted[at] = ([r["twin"]["status"] for r in view["rows"]], view["matured"]["n"])
    assert counted["15T20:00:00"] == (["closed", "open"], 0)
    assert counted["16T10:25:00"] == counted["19T09:59:59"] == (["closed"] * 2, 0)
    assert counted["19T10:00:00"] == (["closed"] * 2, 2)
