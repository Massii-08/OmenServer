"""Livre jumeau MÉCANIQUE du coach (27/12/2026) — il lit le vrai compte, rien de plus.

La question : **la gestion active du coach ajoute-t-elle de la valeur, ou en
retire-t-elle ?** À chaque entrée réelle correspond un double virtuel : même
entrée, même taille, mêmes frais, mais un stop de départ qui ne bouge JAMAIS, et
une seule autre sortie, l'échéance. ``réel − jumeau`` est ce que la gestion a
apporté.

**Il n'a pas le droit d'influencer le vrai compte.** Quatre choix le tiennent :

* il LIT ``coach.json`` sur le disque (il ne reçoit jamais le portefeuille du
  tick) et n'écrit qu'un fichier à lui, ``coach.twin.json`` ;
* il passe en TOUT DERNIER dans ``newswatch.run_once``, après la convergence :
  celle-ci peut passer un vrai ordre, dont ses lectures décaleraient l'heure,
  donc le prix ;
* il n'appelle jamais ``quotes.fx_to_chf`` : ce cache de change est partagé avec
  le vrai compte, le remplir d'ici pourrait changer le taux d'un ordre réel ;
* la durée d'un passage est bornée (:class:`_Passage`), pour ne jamais retarder
  le tick suivant.

**Vocabulaire.** Une LIGNE est une position réelle de son ouverture à zéro titre,
``SYMBOLE|sens|opened_at``. Un LOT est une entrée : un à l'ouverture, un de plus
par renfort. Une sortie PARTIELLE du réel ne touche pas le jumeau.

:func:`observe` accorde le jumeau avec le vrai livre, :func:`advance` rejoue un
lot sur les bougies, :func:`view` compte : les trois sont PURES. Seule
:func:`run` touche au disque et au réseau, et elle NE LÈVE JAMAIS.

Spécification : ``docs/superpowers/specs/2026-12-27-paper-livre-jumeau-design.md``.
"""
import copy
import json
import logging
import math
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.bots.paper import coach_trader, fees, fills, models, quotes, store

logger = logging.getLogger("omenserver")

TWIN_BOOK = True              # l'interrupteur : coupé, ni fichier ni réseau
STATE_VERSION = 1
MIN_SAMPLE = 30               # trades arrivés à échéance avant tout verdict
DEFAULT_HORIZON_D = 20        # échéance supposée des entrées d'avant les thèses

MAX_FETCH_PER_RUN = 4         # téléchargements de titres par passage
MAX_RUN_S = 30                # au-delà, plus aucun téléchargement ne part
SCAN_EVERY_S = 3600           # un titre se relit au plus toutes les heures…
SCAN_CLOSED_S = 21600         # … et toutes les 6 heures marché fermé

SETTLE_S = 1800               # différé de Yahoo : une bougie n'est FINIE qu'ensuite
FIRST_CANDLE_WAIT_S = 5 * 86400   # sans bougie après l'entrée : non mesurable
MAX_FAILS = 8                 # échecs de suite avant de renoncer à un titre
STALE_S = 4 * 86400           # un dernier cours plus vieux que ça est signalé
GIVE_UP_S = 10 * 86400        # échéance passée depuis plus longtemps qu'une Bourse
                              # ne ferme : un titre encore muet ne cotera plus

_EPS = 1e-9
_SIDES = ("long", "short")
_BAR_S = {"15m": 900, "60m": 3600}
# (jours à remonter au plus, fenêtre, bougie), de la plus courte à la plus
# large. La première ne sert que le jour même (cf. :func:`fetch_plan`).
_PLANS = ((0, "1d", "15m"), (6, "5d", "15m"), (29, "1mo", "15m"),
          (85, "3mo", "60m"), (170, "6mo", "60m"), (None, "2y", "60m"))

_LOCK = threading.Lock()


def _clock() -> float:
    """L'horloge qui borne un passage — remplaçable dans les tests."""
    return time.monotonic()


# --------------------------------------------------------------------------- #
#  Nombres, heures, frais
# --------------------------------------------------------------------------- #

def _num(value: Any) -> Optional[float]:
    """Nombre fini, ou ``None`` (ni un booléen ni une chaîne n'en sont un)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def _moment(value: Any) -> Optional[datetime]:
    """Un instant en heure de Rome, depuis un epoch ou un ISO ; ``None`` si
    illisible. Un ISO naïf EST déjà à l'heure de Rome : jamais de
    ``timestamp()`` sur un naïf, il lirait le fuseau de la machine."""
    epoch = _num(value)
    if epoch is None:
        return coach_trader._moment_local(value)
    try:
        return coach_trader._moment_local(datetime.fromtimestamp(epoch, timezone.utc))
    except (OverflowError, OSError, ValueError):
        return None


def _epoch(value: Any) -> Optional[float]:
    moment = _moment(value)
    return None if moment is None else moment.timestamp()


def _iso(value: Any) -> str:
    """ISO naïf, heure de Rome, à la seconde — la convention du simulateur."""
    return coach_trader._naive_local_iso(_moment(value))


def _fees(profile: str, notional: float, symbol: str) -> Dict[str, float]:
    """Mêmes frais, même repli que ``paper_router._fees_for``."""
    try:
        return fees.compute_fees(profile, notional, symbol)
    except ValueError:
        return fees.compute_fees(models.DEFAULT_FEE_PROFILE, notional, symbol)


def _costs(symbol: str, qty: int, entry: float, exit_price: float, fx: float,
           profile: str) -> Tuple[float, float]:
    """``(courtage, timbre)`` de l'aller-retour, arrondis comme le vrai moteur."""
    out = _fees(profile, abs(qty * exit_price * fx), symbol)
    back = _fees(profile, abs(qty * entry * fx), symbol)
    return (round(out["brokerage_chf"] + back["brokerage_chf"], 2),
            round(out["stamp_duty_chf"] + back["stamp_duty_chf"], 2))


def _net(side: str, symbol: str, qty: int, entry: float, exit_price: float,
         fx: float, profile: str) -> float:
    """Résultat net en CHF : la formule EXACTE de ``paper_router._close_leg``
    (taux de la sortie sur les deux jambes). Un test compare les deux moteurs."""
    brokerage, stamp = _costs(symbol, qty, entry, exit_price, fx, profile)
    move = exit_price - entry if side == "long" else entry - exit_price
    return round(move * qty * fx - brokerage - stamp, 2)


def _average(parts: List[Tuple[int, float]]) -> float:
    """Prix moyen de ``[(quantité, prix)]`` — sans arrondi parasite quand tous
    les prix sont égaux."""
    prices = {price for _qty, price in parts}
    if len(prices) == 1:
        return prices.pop()
    return sum(qty * price for qty, price in parts) / sum(qty for qty, _p in parts)


# --------------------------------------------------------------------------- #
#  Le vrai livre, ligne par ligne
# --------------------------------------------------------------------------- #

def _line_id(symbol: str, side: str, opened_at: str) -> str:
    return "%s|%s|%s" % (symbol, side, opened_at)


def _real_lines(book: Any) -> Dict[str, Dict[str, Any]]:
    """``{id: {"symbol", "side", "opened_at", "position", "trades"}}``.

    ``Trade.entry_at`` vaut ``Position.opened_at`` : c'est ce qui rattache une
    sortie à sa ligne. Une entrée du livre sans quantité, prix ou date lisible
    est ignorée."""
    lines: Dict[str, Dict[str, Any]] = {}
    book = book if isinstance(book, dict) else {}
    for rows, opened, price in ((book.get("positions"), "opened_at", "avg_price"),
                                (book.get("trades"), "entry_at", "entry_price")):
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            symbol, side = coach_trader._symbol(row.get("symbol")), row.get("side")
            at = row.get(opened)
            if (not symbol or side not in _SIDES or _epoch(at) is None
                    or (_num(row.get("qty")) or 0) < 1
                    or (_num(row.get(price)) or 0) <= 0):
                continue
            closed = opened == "entry_at"
            if closed and (_num(row.get("exit_price")) is None
                           or _epoch(row.get("exit_at")) is None):
                continue
            line = lines.setdefault(_line_id(symbol, side, at), {
                "symbol": symbol, "side": side, "opened_at": at,
                "position": None, "trades": []})
            if closed:
                line["trades"].append(row)
            else:
                line["position"] = row
    return lines


def _rows_of(real: Dict[str, Any]) -> List[Dict[str, Any]]:
    """La position (si elle existe) puis les trades : là où chercher un champ."""
    return ([real["position"]] if real["position"] else []) + real["trades"]


def _first(rows: List[Dict[str, Any]], key: str) -> Optional[float]:
    """Le premier nombre rencontré sous ``key``."""
    return next((n for n in (_num(row.get(key)) for row in rows)
                 if n is not None), None)


def _photo(real: Dict[str, Any]) -> Dict[str, Any]:
    """Ce qu'on retient du réel pour reconnaître un renfort au passage suivant."""
    position, trades = real["position"], real["trades"]
    return {"held": int(position["qty"]) if position else 0,
            "closed": sum(int(t["qty"]) for t in trades),
            "avg": (position["avg_price"] if position
                    else trades[-1]["entry_price"]),
            "n": len(trades)}


def _profile_of(book: Any, real: Dict[str, Any]) -> str:
    """Le barème réellement facturé à cette ligne — « mêmes frais ».

    Le compte a changé de courtier en cours de route : juger une vieille ligne
    au barème d'aujourd'hui offrirait au jumeau des frais que le réel a payés.
    Les frais écrits dans le trade disent lequel s'appliquait."""
    current = book.get("fee_profile") if isinstance(book, dict) else None
    if not isinstance(current, str) or not current.strip():
        current = models.DEFAULT_FEE_PROFILE
    if not real["trades"]:
        return current
    last = real["trades"][-1]
    paid = (_num(last.get("fees_chf")), _num(last.get("stamp_duty_chf")))
    fx = _num(last.get("fx_rate"))
    if None in paid or not fx:
        return current
    for profile in [current] + sorted(fees.FEE_PROFILES):
        costs = _costs(real["symbol"], int(last["qty"]), last["entry_price"],
                       last["exit_price"], fx, profile)
        if all(abs(a - b) < 0.005 for a, b in zip(costs, paid)):
            return profile
    return current


# --------------------------------------------------------------------------- #
#  Observer — accorder le jumeau avec le vrai livre
# --------------------------------------------------------------------------- #

def _new_lot(qty: int, price: float, fx: Optional[float], opened_at: str,
             stop: Optional[float], deadline: str, assumed: bool) -> Dict[str, Any]:
    return {"qty": qty, "price": price, "fx": fx, "opened_at": opened_at,
            "stop": stop, "deadline": deadline, "deadline_assumed": assumed,
            # ``diverged`` : le réel ne protège plus ce lot, il se rejoue seul.
            "status": "open", "diverged": False, "mirrored": False,
            "checked_until": None, "mark": None, "mark_at": None, "mark_fx": None,
            "exit_price": None, "exit_at": None, "exit_reason": None,
            "exit_fx": None, "fx_assumed": False, "last_price": False,
            "pnl_chf": None, "tried_at": None, "fails": 0}


_LOT_KEYS = frozenset(_new_lot(1, 1.0, None, "", None, "", False))


def _sound(line_id: str, line: Any) -> bool:
    """Une ligne relue du disque est-elle utilisable ? Sinon on l'oublie :
    :func:`observe` la recrée depuis le vrai livre."""
    if (not isinstance(line, dict) or line.get("side") not in _SIDES
            or not isinstance(line.get("currency"), str)
            or not {"reconstructed", "repaired"} <= set(line)
            or line_id != _line_id(line.get("symbol"), line["side"],
                                   line.get("opened_at"))):
        return False
    seen, lots = line.get("seen"), line.get("lots")
    if (not isinstance(seen, dict) or not isinstance(lots, list) or not lots
            or any(_num(seen.get(k)) is None for k in ("held", "closed", "avg", "n"))):
        return False
    for lot in lots:
        if not isinstance(lot, dict) or not _LOT_KEYS <= set(lot):
            return False
        needed = [lot["qty"], lot["price"]]
        if lot["status"] == "closed":
            needed += [lot["exit_price"], lot["exit_fx"]]
        if (lot["status"] not in ("open", "closed", "unmeasured")
                or any((_num(n) or 0) <= 0 for n in needed)
                or _epoch(lot["opened_at"]) is None
                or _epoch(lot["deadline"]) is None or _num(lot["fails"]) is None
                or any(n is not None and _num(n) is None for n in (
                    lot["stop"], lot["fx"], lot["mark"], lot["mark_fx"]))
                or (lot["status"] == "closed" and _epoch(lot["exit_at"]) is None)):
            return False
    return True


def _checked_state(state: Any, now_iso: str) -> Dict[str, Any]:
    """Une copie de l'état, ou un état neuf s'il est absent ou illisible."""
    if (not isinstance(state, dict) or state.get("version") != STATE_VERSION
            or _epoch(state.get("started_at")) is None
            or not isinstance(state.get("lines"), dict)):
        return {"version": STATE_VERSION, "started_at": now_iso,
                "updated_at": None, "lines": {}}
    state = copy.deepcopy(state)
    state.setdefault("updated_at", None)
    state["lines"] = {line_id: line for line_id, line in state["lines"].items()
                      if _sound(line_id, line)}
    return state


def _deadline(real: Dict[str, Any]) -> Tuple[str, bool]:
    """``(échéance, supposée ?)``. Les entrées d'avant les thèses datées n'en ont
    pas : l'horizon déclaré, à défaut :data:`DEFAULT_HORIZON_D` jours."""
    rows = _rows_of(real)
    for row in rows:
        if _epoch(row.get("thesis_deadline")) is not None:
            return row["thesis_deadline"], False
    days = _first(rows, "horizon_days")
    known = days is not None and days > 0
    return (coach_trader._naive_local_iso(
        _moment(real["opened_at"])
        + timedelta(days=days if known else DEFAULT_HORIZON_D)), not known)


def _new_line(real: Dict[str, Any], started_at: str) -> Dict[str, Any]:
    """Une ligne jamais vue : UN lot pour tout ce qui y est entré jusqu'ici.
    Le même code sert au direct et à la reconstitution du passé."""
    position, trades, rows = real["position"], real["trades"], _rows_of(real)
    photo = _photo(real)
    parts = [(int(t["qty"]), t["entry_price"]) for t in trades]
    if position:
        parts.append((photo["held"], photo["avg"]))
    # Le stop de DÉPART : celui de la position, à défaut celui que le premier
    # trade a gardé, à défaut le stop du moment.
    stop = next((s for s in (
        _first(rows[:1], "initial_stop"), _first(trades, "planned_stop"),
        _first(rows[:1], "stop_loss")) if s is not None), None)
    deadline, assumed = _deadline(real)
    return {
        "symbol": real["symbol"], "side": real["side"],
        "currency": next((str(r["currency"]).strip().upper() for r in rows
                          if r.get("currency")), "CHF"),
        "opened_at": real["opened_at"],
        "reconstructed": _epoch(real["opened_at"]) < _epoch(started_at),
        "repaired": any(str(r.get("repair") or "").strip() for r in rows),
        "seen": photo,
        "lots": [_new_lot(photo["held"] + photo["closed"], _average(parts),
                          _first(rows, "fx_rate"), real["opened_at"], stop,
                          deadline, assumed)]}


def _reinforce(line: Dict[str, Any], real: Dict[str, Any], added: int,
               now_iso: str) -> None:
    """Un renfort : un lot de plus. Son prix se déduit du prix moyen, que le
    moteur recalcule sur ce qui RESTAIT de l'ancienne ligne à cet instant."""
    seen, photo, position = line["seen"], _photo(real), real["position"]
    new_trades = real["trades"][int(seen["n"]):]
    left = seen["held"] - sum(
        int(t["qty"]) for t in new_trades
        if abs(t["entry_price"] - seen["avg"]) <= _EPS * max(1.0, seen["avg"]))
    price = round((photo["avg"] * (left + added) - seen["avg"] * left) / added, 8)
    if not photo["avg"] / 3.0 < price < photo["avg"] * 3.0:
        price = photo["avg"]                 # livre incohérent : pas de prix inventé
    if position:
        stop, opened_at = _num(position.get("stop_loss")), now_iso
    else:                                    # renforcée ET close entre deux passages
        last = real["trades"][-1]
        stop = _first([last], "final_stop")
        opened_at = min(now_iso, last["exit_at"], key=_epoch)
    first = line["lots"][0]
    line["lots"].append(_new_lot(added, price, _first(_rows_of(real), "fx_rate"),
                                 opened_at, stop, first["deadline"],
                                 first["deadline_assumed"]))


def _still_protected(side: str, real_stop: Optional[float],
                     lot_stop: Optional[float]) -> bool:
    """Tant qu'un stop réel au moins aussi serré tient, celui du lot n'a pas pu
    sauter : rien à télécharger."""
    if lot_stop is None:
        return True
    if real_stop is None:
        return False
    return (real_stop >= lot_stop - _EPS if side == "long"
            else real_stop <= lot_stop + _EPS)


def _mechanical(lot: Dict[str, Any], trade: Dict[str, Any]) -> bool:
    """La sortie réelle est-elle celle que la règle aurait faite ? Le stop de
    départ jamais déplacé, ou l'échéance VRAIMENT passée (une « deadline »
    décidée en avance par le coach est une sortie décidée comme une autre)."""
    if trade.get("exit_reason") == "stop":
        final = _num(trade.get("final_stop"))
        return (final is not None and lot["stop"] is not None
                and abs(final - lot["stop"]) <= _EPS)
    return (trade.get("exit_reason") == "deadline" and not lot["deadline_assumed"]
            and _epoch(trade["exit_at"]) >= _epoch(lot["deadline"]))


def _leave(lot: Dict[str, Any], side: str, symbol: str, price: float, at: str,
           reason: str, fx: Optional[float], profile: str,
           last_price: bool = False) -> None:
    """Le lot sort. Sans taux connu : celui de l'entrée, et on le dit."""
    rate = fx or lot["fx"] or 1.0
    lot.update(status="closed", exit_price=price, exit_at=at, exit_reason=reason,
               exit_fx=rate, fx_assumed=not fx, last_price=last_price,
               pnl_chf=_net(side, symbol, lot["qty"], lot["price"], price, rate,
                            profile))


def _settle(lot: Dict[str, Any], real: Dict[str, Any], profile: str) -> None:
    """Le lot suit le réel, s'en détache, ou copie sa sortie."""
    side, position = real["side"], real["position"]
    if position:
        if lot["status"] != "closed" and not _still_protected(
                side, _num(position.get("stop_loss")), lot["stop"]):
            lot["diverged"] = True
        return
    last = real["trades"][-1]
    if not _mechanical(lot, last):
        if lot["status"] != "closed":
            lot["diverged"] = True
        return
    # Le coach n'a rien changé : même prix, même heure, même taux — l'écart vaut
    # 0 par définition, sans bruit de mesure. Un lot détaché, lui, a pu sauter
    # AVANT sur son propre stop : il se relit d'abord, et ce stop-là reste.
    if not lot["diverged"] or (lot["status"] == "closed"
                               and lot["exit_reason"] == "deadline"):
        _leave(lot, side, real["symbol"], last["exit_price"], last["exit_at"],
               last["exit_reason"], _num(last.get("fx_rate")), profile)
        lot["mirrored"] = True


def observe(state: Any, book: Any, now_iso: str) -> Dict[str, Any]:
    """Le jumeau accordé avec le vrai livre (PUR : rend un nouvel état).

    Ligne inconnue -> créée ; quantité totale en hausse -> un lot de renfort ;
    ligne disparue du livre (compte remis à zéro) -> retirée. Tout se déduit de
    ``positions`` et ``trades`` : un redémarrage ne perd donc rien."""
    state = _checked_state(state, now_iso)
    lines = {}
    for line_id, real in _real_lines(book).items():
        line, photo = state["lines"].get(line_id), _photo(real)
        added = (photo["held"] + photo["closed"]
                 - int(line["seen"]["held"] + line["seen"]["closed"])
                 if line else 0)
        if line is None or added < 0:
            line = _new_line(real, state["started_at"])
        elif added > 0:
            _reinforce(line, real, added, now_iso)
        line["seen"] = photo
        profile = _profile_of(book, real)
        for lot in line["lots"]:
            _settle(lot, real, profile)
        lines[line_id] = line
    state["lines"] = lines
    return state


# --------------------------------------------------------------------------- #
#  Avancer — rejouer un lot sur les bougies
# --------------------------------------------------------------------------- #

def _rate(fx_at: Callable[[float], Any], instant: float) -> Optional[float]:
    try:
        rate = _num(fx_at(instant))
    except Exception:              # noqa: BLE001 — pas de taux : on le dira
        return None
    return rate if rate is not None and rate > 0 else None


def advance(lot: Dict[str, Any], side: str, symbol: str,
            candles: List[Dict[str, Any]], bar_s: int, now: Any,
            fx_at: Callable[[float], Any], fee_profile: str) -> Dict[str, Any]:
    """Un lot rejoué sur ``candles`` (PUR : rend un nouveau lot).

    1. seulement les bougies STRICTEMENT postérieures à l'entrée ;
    2. la première ouverte à l'échéance ou après -> sortie à son ouverture ;
    3. sinon le stop : à son prix, ou à l'ouverture si la bougie a sauté par-dessus ;
    4. sinon le lot reste ouvert et garde le dernier cours.

    ``checked_until`` n'avance que sur une bougie FINIE. Celle en cours peut
    faire sortir le lot, jamais l'innocenter : son plus bas n'est pas écrit."""
    lot = dict(lot)
    entry, deadline = _epoch(lot["opened_at"]), _epoch(lot["deadline"])
    done, end = _epoch(lot["checked_until"]), _epoch(now)
    rows = [c for c in candles
            if isinstance(c, dict) and _num(c.get("ts")) is not None]
    for candle in sorted(rows, key=lambda c: c["ts"]):
        ts, over = candle["ts"], candle["ts"] + bar_s
        if ts <= entry or ts > end or (done is not None and over <= done):
            continue
        opening, close = _num(candle.get("open")), _num(candle.get("close"))
        if ts >= deadline:
            price, reason = (opening if opening is not None else close), "deadline"
        else:
            price, reason = fills.check_protective_stops(
                {"side": side}, lot["stop"], candle), "stop"
        if price is not None:
            _leave(lot, side, symbol, price, _iso(ts), reason,
                   _rate(fx_at, ts), fee_profile)
            return lot
        last = close if close is not None else opening
        if last is None:
            continue
        lot.update(status="open", mark=last, mark_at=_iso(min(over, end)))
        if over + SETTLE_S <= end:
            lot["checked_until"] = _iso(over)
    if lot["mark_at"] is not None:
        lot["mark_fx"] = _rate(fx_at, _epoch(lot["mark_at"]))
    return lot


# --------------------------------------------------------------------------- #
#  Le réseau, borné
# --------------------------------------------------------------------------- #

def fetch_plan(since: Any, now: Any) -> Tuple[str, str]:
    """``(fenêtre, bougie)`` à demander pour couvrir ``since`` -> ``now`` (PUR)."""
    start, end = _moment(since), _moment(now)
    if start.date() == end.date():
        return _PLANS[0][1:]
    days = (end - start).total_seconds() / 86400.0
    return next(plan[1:] for plan in _PLANS[1:]
                if plan[0] is None or days <= plan[0])


class _Passage(object):
    """Les téléchargements d'UN passage, et leurs limites.

    ``newswatch.run_once`` ne tourne qu'en un exemplaire : un passage de plus de
    cinq minutes ferait sauter le tick suivant du VRAI compte, et un seul titre
    en panne coûte déjà trois essais de vingt secondes. Donc : au premier échec
    plus rien n'est téléchargé, et rien ne part non plus après ``MAX_RUN_S``."""

    def __init__(self, fetch_candles: Callable[..., Any],
                 fetch_fx: Optional[Callable[[str, float], Any]]):
        self._fetch, self._fetch_fx = fetch_candles, fetch_fx
        self._start, self._left = _clock(), MAX_FETCH_PER_RUN
        self._pairs: Dict[str, List[Dict[str, Any]]] = {}
        self.failed = False

    def can_read(self, title: bool = True) -> bool:
        return (not self.failed and _clock() - self._start <= MAX_RUN_S
                and (self._left > 0 or not title))

    def _get(self, symbol: str, range_: str, interval: str) -> List[Dict[str, Any]]:
        try:
            candles = self._fetch(symbol, range_, interval)
        except Exception:
            self.failed = True
            raise
        candles = sorted((c for c in candles or [] if isinstance(c, dict)
                          and _num(c.get("ts")) is not None),
                         key=lambda c: c["ts"])
        self.failed = not candles
        return candles

    def title(self, symbol: str, since: float,
              now: float) -> Optional[Tuple[List[Dict[str, Any]], int]]:
        """``(bougies, durée d'une bougie)`` depuis ``since`` ; ``None`` s'il
        faut s'arrêter là : ce titre passera en premier la prochaine fois.

        Une fenêtre qui ne remonte pas jusqu'à ``since`` (les 5 jours d'une
        crypto sont des jours civils) cacherait un stop : on élargit d'un cran."""
        plan = fetch_plan(since, now)
        rank = [p[1:] for p in _PLANS].index(plan)
        candles, bar_s = [], _BAR_S[plan[1]]
        for _limit, range_, interval in _PLANS[rank:rank + 2]:
            if not self.can_read():
                return None
            self._left -= 1
            candles, bar_s = self._get(symbol, range_, interval), _BAR_S[interval]
            if not candles or candles[0]["ts"] <= since + bar_s:
                break
        return candles, bar_s

    def rates(self, currency: str) -> Callable[[float], Optional[float]]:
        """Le taux de ``currency`` en CHF à un instant : la clôture de ce jour-là,
        à défaut la dernière d'avant. ``None`` si on ne sait pas."""
        def at(instant: float) -> Optional[float]:
            if currency == "CHF":
                return 1.0
            if self._fetch_fx is not None:
                if not self.can_read(title=False):
                    return None
                try:
                    return self._fetch_fx(currency, instant)
                except Exception:        # noqa: BLE001
                    self.failed = True
                    return None
            day = _moment(instant).date()
            closes = [c.get("close") for c in self._pair(currency)
                      if _moment(c["ts"]).date() <= day]
            return next((c for c in reversed(closes) if _num(c) is not None), None)
        return at

    def _pair(self, currency: str) -> List[Dict[str, Any]]:
        """Les bougies journalières de la paire : UNE lecture par devise."""
        if currency not in self._pairs:
            self._pairs[currency] = []
            if self.can_read(title=False):
                try:
                    self._pairs[currency] = self._get(currency + "CHF=X", "2y", "1d")
                except Exception as e:   # noqa: BLE001
                    logger.warning("paper twin: taux %s illisible (%s)", currency,
                                   type(e).__name__)
        return self._pairs[currency]


def _awaits(lot: Dict[str, Any], now: float) -> bool:
    """Ce lot a-t-il besoin de bougies ? Détaché du réel, ou échéance passée."""
    return lot["status"] != "closed" and (
        lot["diverged"] or now >= _epoch(lot["deadline"]))


def _tried(lot: Dict[str, Any], now: float) -> Optional[float]:
    """Le dernier essai de ce lot. Daté du futur (un passage joué avec une
    horloge en avance), il figerait le lot : il ne compte pas."""
    at = _epoch(lot["tried_at"])
    return at if at is not None and at <= now else None


def _since(lot: Dict[str, Any]) -> float:
    """D'où relire ce lot : sa dernière bougie finie, à défaut son entrée."""
    return _epoch(lot["checked_until"]) or _epoch(lot["opened_at"])


def _queue(state: Dict[str, Any], now: float) -> List[Tuple[str, List[Any]]]:
    """``[(titre, [(ligne, lot)])]`` à relire maintenant : les jamais lus, puis
    les plus anciens. Un titre en échec passe APRÈS les autres.

    Deux lots d'un titre ne partagent une lecture que si elle leur va à tous les
    deux : une ligne de 40 jours imposerait sinon ses bougies d'une heure à celle
    de la semaine, et un stop touché dans l'heure de l'entrée disparaîtrait."""
    waiting: Dict[Any, List[Any]] = {}
    for line in state["lines"].values():
        for lot in line["lots"]:
            if _awaits(lot, now):
                key = line["symbol"], fetch_plan(_since(lot), now)
                waiting.setdefault(key, []).append((line, lot))
    due = []
    for (symbol, _plan), pairs in waiting.items():
        tried = [_tried(lot, now) for _line, lot in pairs]
        fails = max(lot["fails"] for _line, lot in pairs)
        if None in tried:
            due.append((fails, 0.0, symbol, pairs))
            continue
        alive = any(lot["status"] == "open" for _line, lot in pairs)
        pace = (SCAN_EVERY_S if alive and coach_trader.tradable_now(symbol, _iso(now))
                else SCAN_CLOSED_S)
        if now - max(tried) >= pace:
            due.append((fails, max(tried), symbol, pairs))
    due.sort(key=lambda item: item[:3])
    return [(symbol, pairs) for _fails, _last, symbol, pairs in due]


def _overdue(lot: Dict[str, Any], now: float) -> bool:
    """Toujours ouvert, longtemps après son échéance."""
    return lot["status"] == "open" and now - _epoch(lot["deadline"]) > GIVE_UP_S


def _give_up(lot: Dict[str, Any], line: Dict[str, Any], now: float,
             profile: str) -> None:
    """Titre radié ou suspendu : après :data:`MAX_FAILS` lectures de suite sans
    rien de neuf, le lot sort au dernier cours qu'il a lu, et on le dit."""
    if _overdue(lot, now) and lot["fails"] >= MAX_FAILS and lot["mark"] is not None:
        _leave(lot, line["side"], line["symbol"], lot["mark"], lot["mark_at"],
               "deadline", lot["mark_fx"], profile, last_price=True)


def _ask_rates_again(state: Dict[str, Any], now: float, passage: _Passage,
                     profile: Callable[[Dict[str, Any]], str]) -> None:
    """Un lot sorti au taux de l'entrée, faute de mieux, redemande celui de son
    jour de sortie. En dernier : un titre à lire passe toujours avant."""
    waiting: Dict[str, List[Any]] = {}
    for line in state["lines"].values():
        for lot in line["lots"]:
            if (lot["status"] == "closed" and lot["fx_assumed"] and not lot["mirrored"]
                    and now - (_tried(lot, now) or 0.0) >= SCAN_CLOSED_S):
                waiting.setdefault(line["currency"], []).append((line, lot))
    for currency, pairs in waiting.items():
        if not passage.can_read(title=False):
            return
        rate_at = passage.rates(currency)
        for line, lot in pairs:
            lot["tried_at"] = _iso(now)
            rate = _rate(rate_at, _epoch(lot["exit_at"]))
            if rate is not None:
                lot.update(exit_fx=rate, fx_assumed=False, pnl_chf=_net(
                    line["side"], line["symbol"], lot["qty"], lot["price"],
                    lot["exit_price"], rate, profile(line)))


def _missed(pairs: List[Any], now_iso: str, no_data: bool) -> None:
    """Lecture ratée : le titre attendra son tour normal. Sans aucune bougie,
    ses lots jamais lus ne sont pas mesurables — ce n'est pas un résultat nul."""
    for _line, lot in pairs:
        lot["tried_at"], lot["fails"] = now_iso, int(lot["fails"]) + 1
        if lot["mark"] is None and (no_data or lot["fails"] >= MAX_FAILS):
            lot["status"] = "unmeasured"


def _catch_up(state: Dict[str, Any], book: Dict[str, Any], now: float,
              passage: _Passage) -> List[str]:
    """Fait avancer (en place) les lots qui attendent des bougies, titre par
    titre, dans les limites du passage. Rend les titres traités."""
    now_iso, real_lines, handled = _iso(now), _real_lines(book), []

    def profile(line: Dict[str, Any]) -> str:
        return _profile_of(book, real_lines[
            _line_id(line["symbol"], line["side"], line["opened_at"])])

    for symbol, pairs in _queue(state, now):
        try:
            read = passage.title(symbol, min(_since(lot) for _line, lot in pairs), now)
            if read is None:
                return handled
            candles, bar_s = read
            if not candles:
                _missed(pairs, now_iso, no_data=True)
            for line, lot in pairs if candles else []:
                lot.update(advance(lot, line["side"], symbol, candles, bar_s, now,
                                   passage.rates(line["currency"]), profile(line)))
                # Un titre suspendu répond encore : si tard, une lecture qui
                # n'apprend rien compte comme un échec.
                lot["fails"] = int(lot["fails"]) + 1 if _overdue(lot, now) else 0
                lot["tried_at"] = now_iso
                if (lot["status"] == "open" and lot["mark"] is None
                        and now - _epoch(lot["opened_at"]) > FIRST_CANDLE_WAIT_S):
                    lot["status"] = "unmeasured"
        except Exception as e:           # noqa: BLE001 — un titre n'en casse pas un autre
            logger.warning("paper twin: %s illisible (%s)", symbol, type(e).__name__)
            _missed(pairs, now_iso, no_data=isinstance(e, quotes.UnknownSymbol))
        for line, lot in pairs:
            _give_up(lot, line, now, profile(line))
        handled.append(symbol)
    _ask_rates_again(state, now, passage, profile)
    return handled


# --------------------------------------------------------------------------- #
#  Le passage — seul endroit qui touche au disque
# --------------------------------------------------------------------------- #

def _read_book() -> Optional[Dict[str, Any]]:
    """Le vrai livre, en LECTURE SEULE. Jamais ``store.load_portfolio`` : il
    renomme un fichier illisible, et ce fichier n'est pas à nous."""
    try:
        with open(str(store.portfolio_path(coach_trader.COACH_USERNAME)), "r",
                  encoding="utf-8") as f:
            book = json.load(f)
    except (OSError, ValueError):
        return None
    if (not isinstance(book, dict) or not isinstance(book.get("positions"), list)
            or not isinstance(book.get("trades"), list)):
        return None
    return book


def _content(state: Any) -> Any:
    """L'état sans son horodatage d'écriture : ce qui compte comme un changement."""
    if not isinstance(state, dict):
        return None
    return {k: v for k, v in state.items() if k != "updated_at"}


def _run(now_iso: Any, passage: _Passage) -> Dict[str, Any]:
    now = _epoch(now_iso)
    if now is None:
        return {"ran": False, "reason": "clock"}
    book = _read_book()
    if book is None:
        return {"ran": False, "reason": "no_book"}
    now_iso = _iso(now)
    before = store.load_twin(coach_trader.COACH_USERNAME)
    state = observe(before, book, now_iso)
    handled: List[str] = []
    try:
        handled = _catch_up(state, book, now, passage)
        # Une lecture peut avoir tranché un lot que le réel a fermé entre-temps.
        state = observe(state, book, now_iso)
    except Exception as e:               # noqa: BLE001 — ce qui est calculé se garde
        logger.warning("paper twin: relecture interrompue (%s)", type(e).__name__)
    saved = _content(state) != _content(before)
    if saved:
        state["updated_at"] = now_iso
        store.save_twin(coach_trader.COACH_USERNAME, state)
    return {"ran": True, "saved": saved, "scanned": handled}


def run(now_iso: Any, fetch_candles: Optional[Callable[..., Any]] = None,
        fetch_fx: Optional[Callable[[str, float], Any]] = None) -> Dict[str, Any]:
    """Un passage du jumeau. NE LÈVE JAMAIS, n'attend jamais un autre passage.

    ``fetch_candles(titre, fenêtre, bougie)`` vaut ``quotes.get_candles`` (sans
    cache) ; ``fetch_fx(devise, epoch) -> taux ou None`` vaut la clôture
    journalière de la paire. Le fichier n'est réécrit que si le contenu change."""
    if not TWIN_BOOK:
        return {"ran": False, "reason": "off"}
    if not _LOCK.acquire(blocking=False):
        return {"ran": False, "reason": "busy"}
    try:
        return _run(now_iso, _Passage(fetch_candles or quotes.get_candles, fetch_fx))
    except Exception as e:               # noqa: BLE001
        logger.warning("paper twin: passage en panne (%s)", type(e).__name__)
        return {"ran": False, "reason": "error"}
    finally:
        _LOCK.release()


# --------------------------------------------------------------------------- #
#  Compter — le bloc ``twin`` de la page du coach
# --------------------------------------------------------------------------- #

def _pending(lot: Dict[str, Any]) -> bool:
    """Détaché du réel et jamais lu : son résultat n'est pas encore connu."""
    return lot["status"] == "open" and lot["diverged"] and lot["mark"] is None


def _quote(line: Dict[str, Any], prices: Any, fx_rates: Any,
           now: float) -> Tuple[Optional[float], float, bool]:
    """``(cours, taux, périmé ?)`` d'une ligne — LE MÊME pour les deux côtés.
    Le cours de l'écran, à défaut le dernier lu par un lot ; sinon ``None``."""
    price = _num((prices or {}).get(line["symbol"]))
    marks = [lot for lot in line["lots"] if _epoch(lot["mark_at"]) is not None]
    last = max(marks, key=lambda lot: _epoch(lot["mark_at"]), default={})
    rate = (1.0 if line["currency"] == "CHF" else
            _num((fx_rates or {}).get(line["currency"]))
            or _num(last.get("mark_fx")) or _num(line["lots"][0]["fx"]) or 1.0)
    if price is not None:
        return price, rate, False
    price = _num(last.get("mark"))
    return price, rate, price is None or now - _epoch(last["mark_at"]) > STALE_S


def _kind(trade: Dict[str, Any], lot: Dict[str, Any], side: str) -> str:
    """Ce que le coach a changé dans CETTE sortie."""
    if _mechanical(lot, trade):
        return "none"
    reason = trade.get("exit_reason")
    if reason == "limit_fill":
        return "target"
    if reason != "stop":
        return "early"
    # Avant le 11/11/2026, le stop final n'était pas noté : le prix de sortie
    # dit si le stop avait été resserré.
    final, start = _num(trade.get("final_stop")), lot["stop"]
    noted = final is not None
    final = final if noted else trade["exit_price"]
    if start is None or (final > start if side == "long" else final < start):
        return "tight_stop"
    return "mixed" if noted else "none"


def _twin_pnl(line: Dict[str, Any], real: Dict[str, Any], price: Optional[float],
              rate: float, profile: str) -> Optional[float]:
    """Le résultat du jumeau, latent compris. Les lots qui sortent ensemble
    paient UN courtage, comme le vrai compte."""
    lots, trades = line["lots"], real["trades"]
    if any(_pending(lot) or lot["status"] == "unmeasured" for lot in lots):
        return None
    if (all(lot["mirrored"] for lot in lots) and not real["position"]
            and len(trades) == 1
            and int(trades[0]["qty"]) == sum(lot["qty"] for lot in lots)):
        return _num(trades[0].get("pnl_chf"))
    exits: Dict[Any, List[Tuple[int, float]]] = {}
    for lot in lots:
        key = ((lot["exit_at"], lot["exit_price"], lot["exit_fx"])
               if lot["status"] == "closed" else (None, price, rate))
        exits.setdefault(key, []).append((lot["qty"], lot["price"]))
    if any(at_price is None for _at, at_price, _fx in exits):
        return None
    return round(sum(_net(line["side"], line["symbol"], sum(q for q, _p in parts),
                          _average(parts), at_price, fx, profile)
                     for (_at, at_price, fx), parts in exits.items()), 2)


def _row(line_id: str, line: Dict[str, Any], real: Dict[str, Any], book: Any,
         prices: Any, fx_rates: Any, now: float) -> Dict[str, Any]:
    side, lots = line["side"], line["lots"]
    position, trades = real["position"], real["trades"]
    profile = _profile_of(book, real)
    price, rate, stale = _quote(line, prices, fx_rates, now)
    opened = _epoch(line["opened_at"])

    real_pnl: Optional[float] = sum(_num(t.get("pnl_chf")) or 0.0 for t in trades)
    if position:
        real_pnl = None if price is None else real_pnl + _net(
            side, line["symbol"], int(position["qty"]), position["avg_price"],
            price, rate, profile)
    real_pnl = None if real_pnl is None else round(real_pnl, 2)
    twin_pnl = _twin_pnl(line, real, price, rate, profile)
    diff = (None if real_pnl is None or twin_pnl is None
            else round(real_pnl - twin_pnl, 2))

    out = [lot for lot in lots if lot["status"] == "closed"]
    twin_closed = len(out) == len(lots)
    stale = stale and not twin_closed
    assumed = any(lot["deadline_assumed"] for lot in lots)
    twin_last = max(out, key=lambda lot: _epoch(lot["exit_at"]), default=None)
    kinds = {_kind(t, lots[0], side) for t in trades}

    def days(until: float) -> float:
        return round((until - opened) / 86400.0, 1)

    def price_of(parts: List[Tuple[int, float]]) -> float:
        return round(_average(parts), 6)

    return {
        "id": line_id, "symbol": line["symbol"], "side": side,
        "currency": line["currency"], "qty": sum(lot["qty"] for lot in lots),
        "opened_at": line["opened_at"], "reconstructed": line["reconstructed"],
        "repaired": line["repaired"], "lots": len(lots),
        "matured": (not position and twin_closed and diff is not None and not assumed
                    and all(_epoch(lot["deadline"]) <= now for lot in lots)),
        "approx": stale or any(
            not lot["mirrored"] and (lot["deadline_assumed"] or lot["last_price"]
                                     or lot["fx_assumed"]) for lot in lots),
        "intervention": ("open" if position
                         else kinds.pop() if len(kinds) == 1 else "mixed"),
        "real": {
            "status": "open" if position else "closed", "pnl_chf": real_pnl,
            "exit_at": None if position else trades[-1]["exit_at"],
            "exit_price": None if position else price_of(
                [(int(t["qty"]), t["exit_price"]) for t in trades]),
            "exit_reason": None if position else trades[-1].get("exit_reason"),
            "days": days(now if position else _epoch(trades[-1]["exit_at"]))},
        "twin": {
            "status": ("unmeasured" if any(lot["status"] == "unmeasured"
                                           for lot in lots)
                       else "closed" if twin_closed else "open"),
            "pnl_chf": twin_pnl,
            "exit_at": twin_last["exit_at"] if twin_closed else None,
            "exit_price": price_of([(lot["qty"], lot["exit_price"])
                                    for lot in lots]) if twin_closed else None,
            "exit_reason": twin_last["exit_reason"] if twin_closed else None,
            "days": days(_epoch(twin_last["exit_at"]) if twin_closed else now),
            "stop": lots[0]["stop"], "deadline": lots[0]["deadline"],
            "deadline_assumed": lots[0]["deadline_assumed"],
            "mirrored": all(lot["mirrored"] for lot in lots),
            "stale": stale},
        "diff_chf": diff}


def _sums(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    real = round(sum(r["real"]["pnl_chf"] for r in rows), 2)
    twin = round(sum(r["twin"]["pnl_chf"] for r in rows), 2)
    return {"n": len(rows), "real_chf": real, "twin_chf": twin,
            "diff_chf": round(real - twin, 2)}


def _t95(nu: int) -> float:
    """Quantile à 97,5 % de Student pour ``nu`` degrés de liberté : exact à 1 et
    2, puis développement de Cornish-Fisher (à mieux que 0,2 % près)."""
    if nu <= 2:
        return (12.7062, 4.3027)[nu - 1]
    z = 1.959964
    terms = (
        (z ** 3 + z) / 4.0,
        (5 * z ** 5 + 16 * z ** 3 + 3 * z) / 96.0,
        (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / 384.0,
        (79 * z ** 9 + 776 * z ** 7 + 1482 * z ** 5 - 1920 * z ** 3 - 945 * z)
        / 92160.0)
    return z + sum(term / nu ** (k + 1) for k, term in enumerate(terms))


def _interval(diffs: List[float]) -> Optional[Tuple[float, float]]:
    """L'intervalle à 95 % de l'écart moyen ; ``None`` sous deux trades."""
    n = len(diffs)
    if n < 2:
        return None
    mean = sum(diffs) / n
    spread = math.sqrt(sum((d - mean) ** 2 for d in diffs) / (n - 1))
    half = _t95(n - 1) * spread / math.sqrt(n)
    return mean - half, mean + half


def view(state: Any, book: Any, prices: Any, fx_rates: Any,
         now_iso: str) -> Dict[str, Any]:
    """Le bloc ``twin`` de ``GET /coach-trader`` (PUR — n'écrit rien).

    ``matured`` ne retient que les lignes closes des DEUX côtés et dont
    l'échéance est passée : c'est le seul groupe qui sert au verdict. Sinon les
    jumeaux stoppés tôt (des pertes) entreraient dans le compte avant les
    gagnants, qui attendent leur échéance, et le verdict pencherait contre lui.
    Une échéance SUPPOSÉE n'y entre jamais : le résultat dépendrait d'un nombre
    de jours que nous avons choisi, pas d'une règle du coach."""
    if not TWIN_BOOK:
        return {"enabled": False}
    now = _epoch(now_iso)
    # Une ligne ouverte ou close depuis le dernier passage s'accorde ici, en
    # mémoire : l'écran ne montre jamais un jumeau en retard sur le vrai livre.
    state, reals = observe(state, book, now_iso), _real_lines(book)
    rows = [_row(line_id, line, reals[line_id], book, prices, fx_rates, now)
            for line_id, line in state["lines"].items()]
    rows.sort(key=lambda r: (_epoch(r["opened_at"]), r["symbol"]), reverse=True)

    matured = [r for r in rows if r["matured"]]
    diffs = [r["diff_chf"] for r in matured]
    bounds = _interval(diffs)
    if len(matured) < MIN_SAMPLE or bounds is None:
        verdict = "too_few"
    elif bounds[0] <= 0 <= bounds[1]:
        verdict = "unclear"
    else:
        verdict = "active_better" if bounds[0] > 0 else "twin_better"

    def mean(values: List[float], digits: int) -> Optional[float]:
        return round(sum(values) / len(values), digits) if values else None

    return {
        "enabled": True, "min_sample": MIN_SAMPLE,
        "started_at": state["started_at"], "updated_at": state["updated_at"],
        "since": rows[-1]["opened_at"] if rows else None,
        "n_lines": len(rows),
        "n_reconstructed": sum(1 for r in rows if r["reconstructed"]),
        "n_unmeasured": sum(1 for r in rows if r["twin"]["status"] == "unmeasured"),
        "n_pending_scan": sum(1 for line in state["lines"].values()
                              if any(_pending(lot) for lot in line["lots"])),
        "total": _sums([r for r in rows if r["diff_chf"] is not None]),
        "matured": dict(
            _sums(matured),
            real_wins=sum(1 for r in matured if r["real"]["pnl_chf"] > 0),
            twin_wins=sum(1 for r in matured if r["twin"]["pnl_chf"] > 0),
            mean_diff_chf=mean(diffs, 2),
            ci_low_chf=round(bounds[0], 2) if bounds else None,
            ci_high_chf=round(bounds[1], 2) if bounds else None,
            real_days=mean([r["real"]["days"] for r in matured], 1),
            twin_days=mean([r["twin"]["days"] for r in matured], 1)),
        "verdict": verdict,
        "by_intervention": {
            kind: _sums([r for r in matured if r["intervention"] == kind])
            for kind in sorted({r["intervention"] for r in matured})},
        "rows": rows}
