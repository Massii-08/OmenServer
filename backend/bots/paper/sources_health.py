"""Santé des sources externes de la veille (X, Reddit, Bluesky, flux, SEC…).

Une source qui meurt en silence ressemble à une source calme : X a échoué 142
fois par jour pendant des semaines sans que personne ne le sache. Ce module
retient, par source, le dernier succès, les échecs consécutifs et la dernière
cause ; il prévient UNE fois à l'entrée en panne, UNE fois au retour, et dit
aux volets d'espacer leurs essais entre-temps.

Vocabulaire : un ESSAI est un passage de volet, pas une requête. Dix comptes X
lus dans le même cycle font un seul essai, réussi dès qu'un compte répond.
« Réussi » = du contenu ANALYSABLE est arrivé, jamais « HTTP 200 » (x.com rend
200 et une page vide aux visiteurs non connectés). C'est l'appelant qui juge :
un flux RSS bien formé mais sans article est un succès, une page X sans post non.
"""
import json
import logging
import re
import threading
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

logger = logging.getLogger("omenserver")

# ⚠️ Le POINT du radical est structurel : il empêche ce fichier d'être recensé
# comme le portefeuille d'un compte (cf. ``whales.tickers_path``).
STATE_NAME = "sources.health.json"
LOCK_NAME = ".sources.health.lock"

DOWN_AFTER = timedelta(hours=24)     # sans aucun succès malgré des essais
RETRY_EVERY = timedelta(hours=6)     # cadence d'une source en panne
# Un échec, douze heures d'Omen éteint, un second échec : ce n'est pas une
# panne observée. Il faut un minimum d'essais répartis sur les 24 heures.
MIN_FAILS = 3
# Une source que plus personne n'essaie (flux retiré) quitte l'état.
FORGET_AFTER = timedelta(days=7)

X, BSKY, EDGAR = "x", "bsky", "edgar"
RADAR_X, RADAR_REDDIT, RADAR_BSKY = "radar:x", "radar:reddit", "radar:bsky"
_REDDIT = "reddit:"

# Les autres clés sont des noms d'hôte, affichés tels quels.
_LABELS = {
    X: "X", BSKY: "Bluesky", EDGAR: "SEC EDGAR",
    RADAR_X: "X (radar)", RADAR_REDDIT: "Reddit (radar)",
    RADAR_BSKY: "Bluesky (radar)",
}

_TLOCK = threading.Lock()


class SourcePaused(RuntimeError):
    """Source en panne, essayée il y a moins de ``RETRY_EVERY`` : on passe."""


# --------------------------------------------------------------------------- #
# PUR
# --------------------------------------------------------------------------- #

def reddit_key(subs: Any) -> str:
    """Un groupe de forums = une source : l'un peut être refusé sans l'autre."""
    return _REDDIT + str((list(subs or []) or ["?"])[0])


def host_key(url: Any) -> str:
    host = (urlsplit(str(url)).hostname or str(url)).lower()
    return host[4:] if host.startswith("www.") else host


def label_of(key: str) -> str:
    if key.startswith(_REDDIT):
        return "Reddit (r/%s…)" % key[len(_REDDIT):]
    return _LABELS.get(key, key)


def cause_of(exc: BaseException) -> str:
    """Cause courte, sans URL ni message brut (rien de sensible ne doit fuir)."""
    status = getattr(getattr(exc, "response", None), "status_code", None) \
        or getattr(exc, "status", None)
    if not status:
        found = re.search(r"\bHTTP (\d{3})\b", str(exc))
        status = found.group(1) if found else None
    return "HTTP %s" % status if status else type(exc).__name__


def feed_is_valid(raw: Any) -> bool:
    """Un vrai flux RSS/RDF/Atom, même SANS article. Une page HTML servie en
    200 à la place du flux n'en est pas un."""
    try:
        root = ET.fromstring(raw)
    except (ET.ParseError, TypeError, ValueError):
        return False
    return str(root.tag).rsplit("}", 1)[-1].lower() in ("rss", "rdf", "feed")


def bluesky_is_valid(raw: Any) -> bool:
    """Une réponse de recherche bien formée, même sans post trouvé."""
    try:
        payload = json.loads(raw)
    except (TypeError, ValueError):
        return False
    return isinstance(payload, dict) and isinstance(payload.get("posts"), list)


def sources_line(notes: Any) -> str:
    """La consigne commune aux prompts : ces sources n'ont RIEN rendu. ``""`` si
    toutes répondent."""
    rows = [str(n) for n in (notes or []) if n]
    if not rows:
        return ""
    return ("SOURCES SANS DONNÉES (panne de collecte, PAS un calme) : %s. Tu ne "
            "les suis pas en ce moment : ne conclus rien de leur silence et ne "
            "prétends pas les surveiller." % ", ".join(rows))


def _dt(value: Any) -> Optional[datetime]:
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _elapsed(value: Any, now: datetime, delay: timedelta) -> bool:
    """``delay`` est-il écoulé depuis ``value`` ? Date illisible -> oui."""
    then = _dt(value)
    return then is None or now - then >= delay


def _apply(entry: Dict[str, Any], ok: bool, cause: str, now: datetime) -> None:
    """Le résultat d'UN essai, porté sur l'entrée de la source (PUR)."""
    stamp = now.isoformat()
    entry["last_attempt"] = stamp
    if ok:
        # Reprise après 24 h sans donnée (panne, ou Omen éteint) : tout ce qui
        # compare « aujourd'hui » à « hier » doit savoir qu'hier est un TROU.
        before = entry.get("last_success")
        if (_elapsed(before, now, DOWN_AFTER) if before
                else entry.get("fails")):
            entry["ok_since"] = stamp
        entry.update(last_success=stamp, fails=0, first_fail=None,
                     last_error=None, down_since=None)
        return
    entry["fails"] = int(entry.get("fails") or 0) + 1
    entry["last_error"] = cause
    if not entry.get("first_fail"):
        entry["first_fail"] = stamp
    if (not entry.get("down_since") and entry["fails"] >= MIN_FAILS
            and _elapsed(entry["first_fail"], now, DOWN_AFTER)):
        entry["down_since"] = entry["first_fail"]


def _day(value: Any) -> str:
    then = _dt(value)
    return then.astimezone(ZoneInfo("Europe/Zurich")).strftime("%d/%m/%Y") \
        if then else "?"


def _message(down: List[Dict[str, Any]], back: List[str]) -> str:
    """Le message Telegram — sobre, sans emoji, comme ceux de la veille."""
    lines: List[str] = []
    for row in down:
        lines.append("[Simulateur] Source %s en panne depuis le %s (%s)"
                     % (label_of(row["key"]), _day(row["since"]),
                        row["error"] or "cause inconnue"))
    if down:
        lines.append("Son silence n'est pas un calme : le coach ne la voit plus. "
                     "Nouvel essai toutes les 6 h.")
    for key in back:
        lines.append("[Simulateur] Source %s de retour" % label_of(key))
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# I/O
# --------------------------------------------------------------------------- #

def _directory(directory: Any = None) -> Path:
    from backend.bots.paper import store
    return Path(directory) if directory is not None else Path(store.DATA_DIR)


def _load(directory: Any = None) -> Dict[str, Dict[str, Any]]:
    from backend.bots.paper import store
    data = store._load_json(_directory(directory) / STATE_NAME)
    rows = data.get("sources") if isinstance(data, dict) else None
    return {str(k): v for k, v in rows.items() if isinstance(v, dict)} \
        if isinstance(rows, dict) else {}


def _update(change: Callable[[Dict[str, Dict[str, Any]]], Any],
            directory: Any = None) -> Any:
    """Lire-modifier-réécrire sous verrou : la veille, le radar et le guetteur
    de la SEC écrivent ce fichier depuis trois fils. Jamais de réseau ici."""
    from backend.bots.paper import radar, store
    with radar._file_lock(LOCK_NAME, _TLOCK):
        rows = _load(directory)
        result = change(rows)
        store._atomic_write_json(_directory(directory) / STATE_NAME,
                                 {"sources": rows})
    return result


def down(directory: Any = None) -> List[Dict[str, Any]]:
    """Les sources en panne : ``[{key, label, since, last_success, error}]``.
    Best-effort : état illisible -> liste vide."""
    try:
        rows = _load(directory)
    except Exception:                 # noqa: BLE001 — un affichage, jamais fatal
        return []
    return [{"key": key, "label": label_of(key), "since": row["down_since"],
             "last_success": row.get("last_success"),
             "error": row.get("last_error")}
            for key, row in sorted(rows.items()) if row.get("down_since")]


def down_notes(directory: Any = None) -> List[str]:
    """Les pannes en clair, pour un prompt : « X (depuis le 16/10/2026) »."""
    return ["%s (depuis le %s)" % (row["label"], _day(row["since"]))
            for row in down(directory)]


def reddit_gap(now: datetime, window: timedelta) -> bool:
    """La collecte Reddit a-t-elle REPRIS il y a moins de ``window`` ? Alors le
    début de cette fenêtre est un trou, pas un calme."""
    try:
        rows = _load()
    except Exception:                 # noqa: BLE001
        return False
    return any(key.startswith(_REDDIT) and row.get("ok_since")
               and not _elapsed(row["ok_since"], now, window)
               for key, row in rows.items())


class Observer(object):
    """Les essais d'UN passage, versés au fichier en une fois par ``flush``."""

    def __init__(self, now: datetime, directory: Any = None):
        self.now = now.astimezone(timezone.utc)
        self._dir = directory
        self._seen: Dict[str, Any] = {}        # clé -> (réussi, cause)
        try:
            self._rows = _load(directory)
        except Exception:             # noqa: BLE001 — jamais fatal pour la veille
            self._rows = {}

    def is_down(self, key: str) -> bool:
        return bool((self._rows.get(key) or {}).get("down_since"))

    def paused(self, key: str) -> bool:
        """En panne ET essayée il y a moins de six heures -> on passe."""
        return self.is_down(key) and not _elapsed(
            self._rows[key].get("last_attempt"), self.now, RETRY_EVERY)

    def note(self, key: str, ok: bool, cause: str = "") -> None:
        """Un seul succès dans le passage suffit : il ne s'efface pas."""
        if ok or not self._seen.get(key, (False,))[0]:
            self._seen[key] = (bool(ok), cause)

    def failed(self) -> List[str]:
        """Les sources de ce passage qui n'ont rien rendu d'analysable."""
        return [key for key, (ok, _cause) in self._seen.items() if not ok]

    def watch_feed(self, fetch: Callable[[str], Any]) -> Callable[[str], Any]:
        """Enveloppe un lecteur de flux RSS : une source par nom d'hôte."""
        def _fetch(url: str) -> Any:
            key = host_key(url)
            if self.paused(key):
                raise SourcePaused(key)
            try:
                raw = fetch(url)
            except Exception as exc:
                self.note(key, False, cause_of(exc))
                raise
            valid = feed_is_valid(raw)
            self.note(key, valid, "" if valid else "flux illisible")
            return raw
        return _fetch

    def watch_client(self, client: Any) -> Any:
        """Enveloppe un client JSON ``.get(url, headers=...)`` (TradingView)."""
        return _WatchedClient(client, self)

    def flush(self, notifier: Optional[Callable[..., Any]] = None,
              cfg: Optional[Dict[str, Any]] = None) -> None:
        """Persiste le passage, puis annonce les entrées et retours de panne.

        L'annonce part dans les DEUX modes d'alerte : c'est l'état du système,
        pas une nouvelle de marché. Best-effort : aucune exception ne sort.
        """
        try:
            told = _update(self._merge, self._dir)
            self._seen = {}
            if not told["down"] and not told["back"]:
                return
            if notifier is None:
                from backend.bots.paper import alerts
                notifier = alerts.send
            try:
                sent = bool(notifier(_message(told["down"], told["back"]), cfg))
            except Exception:         # noqa: BLE001
                sent = False
            if not sent:              # à retenter au prochain passage
                _update(lambda rows: self._untell(rows, told), self._dir)
        except Exception as exc:      # noqa: BLE001 — jamais fatal pour la veille
            logger.warning("paper sources: santé non enregistrée (%s)",
                           type(exc).__name__)

    def _merge(self, rows: Dict[str, Dict[str, Any]]) -> Dict[str, List[Any]]:
        for key, (ok, cause) in self._seen.items():
            _apply(rows.setdefault(key, {}), ok, cause, self.now)
        for key in [k for k, r in rows.items()
                    if _elapsed(r.get("last_attempt"), self.now, FORGET_AFTER)]:
            del rows[key]
        # « Annoncé » est gravé AVANT l'envoi, sous le verrou : deux guetteurs
        # simultanés ne peuvent pas envoyer deux fois la même panne.
        told: Dict[str, List[Any]] = {"down": [], "back": []}
        for key, row in sorted(rows.items()):
            if row.get("down_since") and not row.get("told"):
                row["told"] = True
                told["down"].append({"key": key, "since": row["down_since"],
                                     "error": row.get("last_error")})
            elif row.get("told") and not row.get("down_since"):
                row["told"] = False
                told["back"].append(key)
        return told

    @staticmethod
    def _untell(rows: Dict[str, Dict[str, Any]],
                told: Dict[str, List[Any]]) -> None:
        for item in told["down"]:
            rows.get(item["key"], {})["told"] = False
        for key in told["back"]:
            rows.get(key, {})["told"] = True


class _WatchedClient(object):
    def __init__(self, client: Any, health: Observer):
        self._client, self._health = client, health

    def get(self, url: str, headers: Any = None) -> Any:
        key = host_key(url)
        if self._health.paused(key):
            raise SourcePaused(key)
        try:
            response = self._client.get(url, headers=headers)
        except Exception as exc:
            self._health.note(key, False, cause_of(exc))
            raise
        status = getattr(response, "status_code", 200)
        if status == 200:
            try:
                if not isinstance(response, (dict, list)):
                    response.json()
                self._health.note(key, True)
            except Exception:         # noqa: BLE001 — corps illisible
                self._health.note(key, False, "réponse illisible")
        elif status != 422:           # 422 = symbole inconnu, pas une panne
            self._health.note(key, False, "HTTP %s" % status)
        return response
