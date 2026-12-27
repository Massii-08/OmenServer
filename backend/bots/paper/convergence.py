"""Convergence — le radar se tait, et quand plusieurs signaux s'alignent, UN
message (spec §13).

Le problème résolu : le radar notifiait à chaque hypothèse et à chaque verdict,
c'est-à-dire souvent, donc plus personne ne lisait. Il ACCUMULE désormais en
silence dans sa mémoire (``radar.json`` + ``Radar.md``) ; ce module regarde
périodiquement ce qui s'est accumulé et n'ouvre la bouche que lorsque
**plusieurs facteurs indépendants convergent**.

Doctrine, verbatim de l'utilisateur : « n'attends pas le parfait parce que ce
sera déjà trop tard — il faut faire des hypothèses pour prévoir ». Le seuil est
donc VOLONTAIREMENT bas (2 facteurs sur 5), et l'honnêteté est reportée sur
l'affichage : chaque digest rappelle le bilan chiffré du radar (réussies /
ratées / indécises). On risque, on ne se ment pas.

Les cinq facteurs, tous mesurés sur une fenêtre de 48 h :

======================  ====================================================
``fresh_hyps``          au moins 2 hypothèses de radar ouvertes et fraîches
``gov``                 au moins une annonce politique (sentiment ``gov``)
``held_catalyst``       un catalyseur (``watch``) sur un titre DÉTENU ou SUIVI
                        (watchlist) — la clé du facteur reste ``held_catalyst``
                        (contrat public stable) même si son déclencheur s'est
                        élargi à la watchlist (extension utilisateur)
``whale_filing``        un dépôt 13F d'un grand gérant
``cross_source``        un même symbole vu dans ≥ 2 familles de sources
``crowd_buzz``          la foule Reddit s'agite sur un titre détenu ou suivi
======================  ====================================================

Quatre garde-fous contre le bavardage : seuil de 2 facteurs **INDÉPENDANTS**
(cf. ``independent_factors`` — deux étiquettes posées sur la même dépêche ne
valent qu'un facteur), **cooldown de 6 h**, **empreinte des items contributifs**
— si rien de neuf n'est entré depuis le dernier envoi, le message serait une
redite et il ne part pas —, et **provenance CURÉE** exigée des facteurs qui ont
le droit de tirer seuls (cf. ``CURATED_NEWS_SOURCES`` : la foule et les inconnus
ne réveillent jamais seuls).

Panne du LLM -> on envoie QUAND MÊME un résumé déterministe : la valeur est
dans le DÉCLENCHEUR (« regarde maintenant »), pas dans la prose.

Découpage habituel du lot : ``collect_factors`` / ``fingerprint`` /
``independent_factors`` / ``should_fire`` / ``build_digest_prompt`` /
``fallback_digest`` sont PURS (zéro
I/O, zéro réseau) ; ``maybe_fire`` et ``recent`` sont les seules fonctions
d'I/O et toutes leurs dépendances (horloge, LLM, notifieur, config Telegram,
état du radar) sont injectables -> tests 100 % hors-ligne.

Les modules voisins (``radar``, ``newswatch``, ``whales``, ``store``, ``llm``,
``alerts``) sont importés PARESSEUSEMENT et chaque source est best-effort : une
source muette ne fait jamais tomber le calcul, elle rétrécit juste la matière.
"""
import hashlib
import json
import logging
import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.bots.paper import sources_health

logger = logging.getLogger("omenserver")

# --------------------------------------------------------------------------- #
# Sérialisation des déclenchements (extension 2026-08-26 — convergence
# ÉVÉNEMENTIELLE).
#
# Depuis que ``newswatch`` (toutes les 5 min), ``whales`` (30 min) et ``radar``
# (3×/j) consultent tous cette couche à la fin de leur passage, TROIS jobs
# APScheduler du MÊME process uvicorn peuvent entrer ici en même temps. Or la
# protection anti-redite est un cycle « lire l'état -> décider -> envoyer ->
# réécrire l'état » : deux entrées simultanées lisent le même ``last_fired``,
# décident toutes les deux « ok », et l'utilisateur reçoit deux fois le même
# digest à la même seconde. Le verrou rend cette section indivisible.
#
# Il n'est PAS pris autour du calcul de la matière (lectures de fichiers des
# autres modules) : seulement autour de la décision et de ses effets.
# --------------------------------------------------------------------------- #
_FIRE_LOCK = threading.Lock()

STATE_NAME = "convergence.json"
NOTE_NAME = "Signaux.md"

# Fenêtre d'observation. Au-delà de 48 h, un signal a déjà été digéré par le
# marché : le faire compter dans une « convergence » serait se raconter une
# histoire après coup.
WINDOW_H = 48

# Seuil VOLONTAIREMENT bas (doctrine ci-dessus) : 2 facteurs sur 5.
MIN_FACTORS = 2

# Deux digests à moins de 6 h d'intervalle, c'est le bruit qu'on vient de tuer.
COOLDOWN_H = 6

MAX_HISTORY = 30
MAX_ITEMS_IN_PROMPT = 40
MAX_POSITIONS_IN_PROMPT = 20
MAX_FALLBACK_ITEMS = 18
MAX_FALLBACK_LINES = 25

# Combien d'items CONTRIBUTIFS une entrée d'historique emporte avec elle.
#
# Le digest disait « voici ce qui converge » et l'entrée d'historique n'en
# gardait que le TEXTE et les codes de facteurs : le lecteur voyait la
# conclusion, jamais les pièces. Depuis le 27/08 chaque entrée emporte ses
# items — c'est ce qui rend le journal CLIQUABLE (une entrée s'ouvre sur ce qui
# l'a déclenchée, et sur les liens entre ces pièces).
#
# Trente, et pas ``MAX_ITEMS_IN_PROMPT`` (40) : le prompt paie pour convaincre
# un modèle, l'historique paie 30 fois (``MAX_HISTORY``) pour être relu par un
# humain. Les items sont rangés par ordre de FACTEUR (cf. ``collect_factors``),
# donc les trente premiers sont ceux des facteurs les plus structurants.
MAX_HISTORY_ITEMS = 30

# Les champs d'un item d'historique — compact par CHOIX. Un item complet
# porterait la dépêche entière ; ici on garde de quoi RECONNAÎTRE la pièce
# (titre, source, symbole), la ROUVRIR (lien) et la SITUER (tonalité, date).
_HISTORY_ITEM_KEYS = ("id", "src", "title", "symbol", "ts", "sentiment", "link")

FACTOR_CODES = ("fresh_hyps", "gov", "held_catalyst", "held_risk",
                "whale_filing", "whale_sold_watched", "cross_source",
                "crowd_buzz", "event_flop", "event_confirmed",
                "funding_extreme", "oi_buildup")

FACTOR_LABELS = {
    "fresh_hyps": "plusieurs hypothèses fraîches du radar",
    "gov": "annonce politique",
    "held_catalyst": "catalyseur sur un titre détenu ou suivi",
    "held_risk": "mauvaise nouvelle sur un titre que tu DÉTIENS",
    "whale_filing": "dépôt SEC d'un grand gérant",
    "whale_sold_watched": "un grand gérant a VENDU ou allégé un titre que tu "
                          "détiens ou suis",
    "cross_source": "même titre vu dans plusieurs sources",
    "crowd_buzz": "la foule Reddit s'agite sur un titre que tu détiens ou suis",
    "event_flop": "le rendez-vous attendu a FAIT LONG FEU sur un titre que tu "
                  "détiens ou qu'on t'a conseillé à l'achat",
    "event_confirmed": "le rendez-vous attendu s'est CONFIRMÉ sur un titre que "
                       "tu suis",
    # --- volet Bitcoin (spec §9.2, ``paper/btc.py``) ------------------------ #
    # Deux facteurs DÉTERMINISTES, mesurés sur des sources publiques : ils
    # comptent comme un facteur parmi les deux exigés, et ils ne tirent JAMAIS
    # seuls (ils ne sont PAS dans ``THREAT_FACTORS`` — un funding tendu n'est
    # pas une menace sur le compte, c'est un état du marché).
    "funding_extreme": "le funding du perpétuel BTC est EXTRÊME deux "
                       "règlements de suite",
    "oi_buildup": "l'intérêt ouvert BTC gonfle alors que le prix ne bouge pas",
}

# Les items du volet BTC portent ce ``src`` et ce symbole. Le ``src`` est ce que
# lisent l'empreinte (``fingerprint``) et les lignes du prompt (``_item_line``) ;
# un item sans lui tomberait dans l'empreinte sous la clé « ? » et sortirait du
# digest sans titre.
BTC_SRC = "btc"
BTC_ITEM_SYMBOL = "BTC-USD"

# --- le verdict du jour J (27/08) ------------------------------------------ #
#
# La boucle qui manquait. Le simulateur savait dire « il va se passer quelque
# chose le 17 » ; il ne disait jamais ce qui s'était RÉELLEMENT passé le 17. Le
# calendrier (``paper/calendar.py``) juge chaque rendez-vous arrivé à échéance,
# et ces verdicts reviennent ici comme facteurs.
#
# ⚠️ DEUX codes et non un seul ``event_verdict``, et c'est un choix de MÉCANISME,
# pas de goût : ``should_fire`` décide de tirer-seul en testant l'appartenance
# d'un CODE à ``THREAT_FACTORS``. Un code unique qui serait tantôt une menace
# (« le rendez-vous a fait long feu sur ce que tu détiens ») tantôt une
# opportunité (« il s'est confirmé sur ce que tu suis ») obligerait à faire
# entrer une décision dynamique dans un contrat aujourd'hui statique et bien
# testé — exactement le genre de champ lu au mauvais niveau qui rend une
# fonctionnalité muette (piège #61 du dépôt). Deux codes, deux sens, zéro
# changement au garde-fou.
#
# Ils partagent leur source (``_calendar_items``) et leurs items portent tous
# ``src: "calendar"``.
CALENDAR_SRC = "calendar"
VERDICT_FLOP = "flop"
VERDICT_CONFIRMED = "confirme"

# Facteurs de MENACE DIRECTE sur le compte. Ils tirent SEULS (cf. ``should_fire``)
# : « être le dernier à vendre est le seul cas qu'on ne peut pas se permettre ».
# Le coût reste borné par le cooldown et l'empreinte, et ces facteurs sont
# intrinsèquement rares — ils n'existent que si un titre DÉTENU ou SUIVI est
# touché.
#
# ``event_flop`` en fait partie pour la même raison exactement : le rendez-vous
# qu'on attendait a eu lieu et il a déçu, sur un titre qu'on possède ou qu'on
# était sur le point d'acheter. Attendre un second facteur pour le dire, ce
# serait attendre que le marché ait fini de baisser.
#
# ⚠️ Pourquoi ``event_flop`` n'a PAS besoin du garde-fou de provenance qui
# protège ``held_risk`` (``CURATED_NEWS_SOURCES``, « la foule et les inconnus ne
# réveillent jamais seuls ») : un verdict ``flop`` exige un MOUVEMENT DE COURS
# significatif (cf. ``calendar.event_verdict``), pas seulement une tonalité de
# presse. Un anonyme peut faire pencher la tonalité ; il ne peut pas faire
# baisser le titre de trois pour cent. La preuve dure est le prix, et le prix ne
# vient ni de Reddit ni de Bluesky.
THREAT_FACTORS = ("held_risk", "whale_sold_watched", "event_flop")

# --- qui a le droit de RÉVEILLER seul (garde-fou 27/08) -------------------- #
#
# ``held_risk`` est un facteur de MENACE : il tire SEUL, sans le second facteur
# que le reste du monde doit fournir. Il n'avait pourtant aucune exigence de
# PROVENANCE — n'importe quelle dépêche à tonalité négative sur un titre détenu
# l'allumait, y compris un post Bluesky d'un inconnu ramené par une recherche
# ouverte, ou un post d'un compte X encore EN PROBATION. Un anonyme pouvait donc
# faire sonner le téléphone à lui tout seul.
#
# Doctrine : **la foule et les inconnus ne réveillent jamais seuls.** Le canal
# de menace est réservé aux sources CURÉES — celles qu'on a choisies, ou des
# institutions :
#
#   * ``""``/``"news"``   la dépêche par-symbole du guetteur (le flux RSS du
#                         titre lui-même) et l'annonce politique, qui
#                         n'écrivent pas de champ ``src`` ;
#   * ``"gov"``           l'annonce politique, si un état l'étiquette ;
#   * ``"bc"``            les banques centrales (flux institutionnels) ;
#   * ``"pressefi"``      la presse financière retenue à la main ;
#   * ``"sec_own"``       les dépôts d'initiés (``whales``), donc la SEC ;
#   * ``"eco"``/``"climat"``/``"crypto"``  les requêtes Google News du guetteur —
#                         des flux CHOISIS, pas une place publique (et le fait
#                         qu'une mauvaise nouvelle macro nommant un titre détenu
#                         est « de l'argent qui bouge » est une décision déjà
#                         prise et épinglée par un test) ;
#   * ``"x"``             les comptes X de la liste MANUELLE — Massii les a
#                         choisis un par un, exactement comme ``pressefi``. Un
#                         compte encore EN PROBATION porte le même ``src`` mais
#                         il est refusé par son drapeau ``candidate``, pas par
#                         sa source.
#
# Écartés, donc : ``reddit`` (la foule) et ``bsky`` (la recherche OUVERTE, où
# n'importe qui répond), plus tout événement marqué ``candidate``.
#
# Liste PERMISSIVE et non liste d'exclusion : elle échoue FERMÉE. Une source
# ajoutée demain au guetteur n'hérite pas du droit de réveiller seule — il
# faudra l'inscrire ici, c'est-à-dire y penser.
#
# Ce qui en est écarté n'est pas jeté pour autant : ces événements continuent de
# peser comme facteurs ORDINAIRES et de nourrir ``cross_source``. On leur retire
# le droit de tirer SEULS, pas le droit d'exister.
CURATED_NEWS_SOURCES = frozenset({
    "", "news", "gov", "bc", "pressefi", "sec_own",
    "eco", "climat", "crypto", "x",
})

# Pseudo-symboles : « GOV » n'est pas un titre, c'est l'étiquette que
# ``newswatch`` colle à une annonce politique qui ne nomme AUCUNE entreprise.
# MIROIR de ``graph._PSEUDO_SYMBOLS`` — recopié plutôt qu'importé pour la même
# raison que ``_parse_dt`` (une fonction pure ne dépend pas d'un module d'I/O),
# et la synchronisation des deux est PINNÉE par un test.
#
# Sans ce filtre, une watchlist contenant « GOV » (ou une position au symbole
# « GOV ») faisait de CHAQUE annonce politique non symbolisée un « catalyseur
# sur un titre suivi » — un facteur de plus, gratuit, sur toute la politique du
# monde.
PSEUDO_SYMBOLS = frozenset({"GOV"})

# Un mouvement de gérant plus vieux que ça ne dit plus rien de l'instant : un
# 13F a déjà jusqu'à 45 jours de retard, y ajouter un snapshot périmé
# reviendrait à commenter l'avant-dernier trimestre.
WHALE_MOVE_FRESH_D = 7
WHALE_SELL_ACTIONS = ("sortie", "allégé")

# --- la foule (``crowd_buzz``, extension 2026-08-26) ----------------------- #
#
# Deux conditions, et il FAUT les deux. Le seuil absolu écarte le titre dont
# trois personnes ont parlé (ce n'est pas une foule) ; l'accélération écarte le
# titre dont la foule parle TOUS LES JOURS (ce n'est pas une nouvelle). C'est
# la rencontre des deux qui dit « il se passe quelque chose là, maintenant ».
#
# Facteur NORMAL et non facteur de MENACE (cf. ``THREAT_FACTORS``) : la foule
# ne tire jamais seule. Il lui faut un second facteur — un catalyseur, une
# annonce, une hypothèse — parce que le bruit social est un accélérant, pas une
# preuve. Un forum qui s'excite n'est pas une raison d'ouvrir le téléphone.
CROWD_MIN_MENTIONS = 5
CROWD_ACCELERATION = 2.0

# En-tête COMMUN au digest rédigé et au résumé de secours : quel que soit
# l'état du LLM, le message porte la même signature dans le fil Telegram.
HEADER = "[Simulateur] CONVERGENCE — plusieurs signaux s'alignent"

FALLBACK_TAIL = "(LLM indisponible — résumé brut, à toi de composer le mouvement.)"


# --------------------------------------------------------------------------- #
# Horloge & dates — tout en UTC NAÏF
#
# Mêmes règles que ``radar._parse_dt`` (ISO, epoch, date courte), volontairement
# RECOPIÉES ici : les fonctions pures de ce module doivent rester utilisables et
# testables même si le radar n'est pas déployé, et une fonction pure n'a pas à
# dépendre d'un module d'I/O.
# --------------------------------------------------------------------------- #

def _naive(value: datetime) -> datetime:
    """Ramène un datetime en UTC naïf (sans fuseau)."""
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _now() -> datetime:
    """Maintenant, en UTC naïf."""
    return _naive(datetime.now(timezone.utc))


def _parse_dt(value: Any) -> Optional[datetime]:
    """Date depuis un ISO, un epoch ou ``AAAA-MM-JJ``. ``None`` si illisible."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        return _naive(value)
    if isinstance(value, (int, float)):
        try:
            return _naive(datetime.fromtimestamp(float(value), tz=timezone.utc))
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if not text:
        return None
    try:
        # fromisoformat (3.9) ne connaît pas le suffixe « Z ».
        return _naive(datetime.fromisoformat(text.replace("Z", "+00:00")))
    except ValueError:
        pass
    try:
        return _naive(datetime.fromtimestamp(float(text), tz=timezone.utc))
    except (TypeError, ValueError, OverflowError, OSError):
        pass
    try:
        return datetime.strptime(text[:10], "%Y-%m-%d")
    except ValueError:
        return None


def _short_date(value: Any) -> str:
    """Les 10 premiers caractères d'un ISO — pour les titres de notes."""
    if not value:
        return "date inconnue"
    text = str(value)
    return text[:10] if len(text) >= 10 else text


# --------------------------------------------------------------------------- #
# Petits utilitaires PURS
# --------------------------------------------------------------------------- #

def _dicts(values: Any) -> List[Dict[str, Any]]:
    """Ne garde que les dictionnaires d'une séquence hétérogène."""
    if not isinstance(values, (list, tuple)):
        return []
    return [v for v in values if isinstance(v, dict)]


def _text(value: Any) -> str:
    return str(value if value is not None else "").strip()


def _upper(value: Any) -> str:
    return _text(value).upper()


def _hash(*parts: Any) -> str:
    """Identifiant court et STABLE dérivé du contenu (quand la source n'en
    fournit aucun : une dépêche sans lien, une hypothèse sans id)."""
    raw = "|".join(_text(p) for p in parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def _stats_line(stats: Optional[Dict[str, Any]]) -> str:
    """« X réussies / Y ratées / Z indécises / N non mesurables » — la formule du radar, à
    l'identique : le bilan lu dans un digest doit être littéralement celui
    affiché par le radar."""
    stats = stats or {}

    def _n(key: str) -> int:
        try:
            return int(stats.get(key) or 0)
        except (TypeError, ValueError):
            return 0

    return "%d réussies / %d ratées / %d indécises / %d non mesurables" % (
        _n("hits"), _n("misses"), _n("unclear"), _n("unmeasurable"))


def _tickers(hyp: Dict[str, Any]) -> List[str]:
    """Tickers d'une hypothèse, en majuscules, dédoublonnés dans l'ordre."""
    raw = hyp.get("tickers")
    if isinstance(raw, (list, tuple)):
        values = [_upper(t) for t in raw]
    else:
        values = [_upper(raw)]
    return list(dict.fromkeys([v for v in values if v]))


def _sentiment(event: Dict[str, Any]) -> str:
    return _text(event.get("sentiment")).lower()


def _curated(event: Dict[str, Any]) -> bool:
    """Cette dépêche vient-elle d'une source CURÉE ? (PUR.)

    Seules celles-là ont le droit d'allumer un facteur de MENACE, c'est-à-dire
    de faire partir un digest à elles seules — cf. ``CURATED_NEWS_SOURCES``.

    Un candidat en probation est refusé même si son ``src`` est autorisé : il
    n'a, par définition, encore rien prouvé.
    """
    if event.get("candidate"):
        return False
    return _text(event.get("src")).lower() in CURATED_NEWS_SOURCES


def _is_polar(event: Dict[str, Any]) -> bool:
    """Dépêche à tonalité marquée (``pos``/``neg`` de ``newswatch.classify``).

    On teste le PRÉFIXE : ``newswatch`` écrit ``pos``/``neg``, mais des états
    plus anciens (ou un futur classifieur) peuvent porter ``positive`` /
    ``negative`` — un facteur ne doit pas s'éteindre sur un synonyme.
    """
    tone = _sentiment(event)
    return tone.startswith("pos") or tone.startswith("neg")


def _within(value: Any, cutoff: datetime) -> bool:
    """L'horodatage est-il dans la fenêtre ?

    Une date ILLISIBLE rend ``True`` : même posture que ``radar._collect_events``
    — mieux vaut un déclencheur de trop qu'un déclencheur perdu parce qu'une
    source a changé son format de date.
    """
    when = _parse_dt(value)
    return when is None or when >= cutoff


# --------------------------------------------------------------------------- #
# PUR — les facteurs
# --------------------------------------------------------------------------- #

def _item_hyp(hyp: Dict[str, Any]) -> Dict[str, Any]:
    thesis = _text(hyp.get("thesis"))
    tickers = _tickers(hyp)
    return {
        "src": "hyp",
        "id": _text(hyp.get("id")) or _hash("hyp", thesis),
        "title": thesis or "(hypothèse sans thèse)",
        "symbol": ", ".join(tickers),
        "ts": _text(hyp.get("created_at")),
    }


def _item_news(event: Dict[str, Any], src: Optional[str] = None) -> Dict[str, Any]:
    """Un item de presse. ``src`` distingue l'annonce politique (``gov``) du
    reste (``news``) : le prompt ne les pèse pas pareil.

    ``src`` explicite force l'étiquette (``neg_held`` pour une mauvaise
    nouvelle qui touche une position DÉTENUE) — le prompt doit pouvoir
    distinguer d'un coup d'œil ce qui menace le portefeuille de ce qui est une
    simple dépêche.
    """
    title = _text(event.get("title"))
    symbol = _upper(event.get("symbol"))
    if not src:
        src = "gov" if _sentiment(event) == "gov" else "news"
    return {
        "src": src,
        "id": _text(event.get("link")) or _hash("news", symbol, title),
        "title": title or "(dépêche sans titre)",
        "symbol": symbol,
        "ts": _text(event.get("ts")),
        "sentiment": _sentiment(event),
    }


def _item_filing(filing: Dict[str, Any]) -> Dict[str, Any]:
    label = _text(filing.get("label")) or _text(filing.get("manager_id")) or "?"
    form = _text(filing.get("form")) or "13F"
    date = _text(filing.get("filing_date")) or _text(filing.get("ts"))
    return {
        "src": "filing",
        "id": _text(filing.get("accession")) or _hash("filing", label, date),
        "title": "%s — dépôt %s" % (label, form),
        "symbol": "",
        "ts": date,
    }


def _item_whale(move: Dict[str, Any]) -> Dict[str, Any]:
    """Un item « mouvement de gérant ». Le libellé porte l'action ET le gérant :
    « sortie » sans savoir QUI est sorti ne veut rien dire."""
    label = _text(move.get("manager_label")) or "un grand gérant"
    action = _text(move.get("action")) or "mouvement"
    name = _text(move.get("name")) or "?"
    delta = move.get("delta_pct")
    detail = " (%s %%)" % delta if delta is not None else ""
    return {
        "src": "whale_move",
        "id": _hash("whale", label, action, name, _text(move.get("quarter"))),
        "title": "%s — %s sur %s%s" % (label, action, name, detail),
        "symbol": _upper(move.get("symbol")),
        "ts": _text(move.get("fetched_at")),
    }


def _int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _item_crowd(symbol: str, count: int, prev: int) -> Dict[str, Any]:
    """Un item « la foule s'agite ». Le libellé porte le NOMBRE et
    l'ACCÉLÉRATION : « ça monte » sans dire de combien ne se vérifie pas.

    L'identité inclut les deux compteurs — donc elle CHANGE quand la vague
    grossit. C'est voulu : l'empreinte anti-redite doit laisser repartir un
    digest quand la foule est passée de 6 à 40 mentions, mais pas quand rien
    n'a bougé depuis le dernier envoi.
    """
    if prev > 0:
        detail = "%d mentions en 24 h, ×%s" % (
            count, ("%.1f" % (float(count) / prev)).replace(".", ","))
    else:
        detail = "%d mentions en 24 h, aucune la veille" % count
    return {
        "src": "crowd",
        "id": _hash("crowd", symbol, count, prev),
        "title": "la foule Reddit s'agite sur %s (%s)" % (symbol, detail),
        "symbol": symbol,
        "ts": "",
    }


def _crowd_items(reddit_trends: Any, watched: set) -> List[Dict[str, Any]]:
    """Les tickers dont la foule s'agite ET que ce portefeuille regarde (PUR).

    ``reddit_trends`` = ``{SYMBOLE: {count, prev}}``, tel que le rend
    ``newswatch.trends_view``. Le filtre par ``watched`` est ici et pas dans le
    guetteur : la veille compte les mentions du marché entier, c'est la
    convergence qui sait ce que CE portefeuille regarde.

    Tri par nombre de mentions décroissant, le symbole tranchant les ex æquo —
    deux appels rendent exactement la même liste, donc la même empreinte.
    """
    if not isinstance(reddit_trends, dict) or not watched:
        return []
    rows: List[Tuple[int, int, str]] = []
    for symbol, row in reddit_trends.items():
        symbol = _upper(symbol)
        if not symbol or symbol not in watched or not isinstance(row, dict):
            continue
        if row.get("prev", 0) is None:
            continue        # veille non mesurée (panne) : aucune accélération à lire
        count, prev = _int(row.get("count")), _int(row.get("prev"))
        if count < CROWD_MIN_MENTIONS or count < CROWD_ACCELERATION * prev:
            continue
        rows.append((-count, prev, symbol))
    return [_item_crowd(symbol, -neg_count, prev)
            for neg_count, prev, symbol in sorted(rows)]


def _verdict_symbols(entry: Dict[str, Any]) -> List[str]:
    """Les symboles qu'une entrée de calendrier concerne (PUR).

    Une entrée porte ``symbol`` (catalyseur daté) OU ``tickers`` (échéance
    d'hypothèse, qui peut en viser plusieurs). Les deux sont lus : un appelant
    n'a pas à savoir de quelle famille vient l'entrée qu'il transmet.
    """
    out: List[str] = []
    for value in [entry.get("symbol")] + list(entry.get("tickers") or []):
        symbol = _upper(value)
        if symbol and symbol not in PSEUDO_SYMBOLS and symbol not in out:
            out.append(symbol)
    return out


def _item_calendar(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Un item « le rendez-vous a eu lieu » (PUR).

    Le libellé porte le VERDICT, le titre du rendez-vous et le mouvement chiffré :
    « le rendez-vous a déçu » sans dire de combien ne se vérifie pas, et le
    prompt doit pouvoir citer le chiffre sans l'inventer.

    ⚠️ L'identité inclut le VERDICT, pas seulement le rendez-vous. C'est voulu,
    et c'est la même mécanique que ``_item_crowd`` : une entrée jugée
    ``mitige`` un jour puis ``flop`` le lendemain (le re-passage à D+1 du
    calendrier) doit pouvoir faire repartir un digest. Sans le verdict dans la
    clé, l'empreinte anti-redite le bloquerait — et on tairait précisément le
    moment où la nouvelle devient mauvaise.
    """
    verdict = _text(entry.get("verdict"))
    label = _text(entry.get("label")) or "(rendez-vous sans intitulé)"
    move = entry.get("move_pct")
    detail = ""
    if move is not None:
        try:
            detail = " (%+.1f %%)" % float(move)
        except (TypeError, ValueError):
            detail = ""
    word = {VERDICT_FLOP: "a fait long feu",
            VERDICT_CONFIRMED: "s'est confirmé"}.get(verdict, "reste mitigé")
    symbols = _verdict_symbols(entry)
    # ``key`` D'ABORD (``kind|date|source_id`` — l'identité que le calendrier
    # utilise lui-même), ``source_id`` en repli. Se contenter de
    # ``source_id + date`` ferait fusionner en UN SEUL item deux rendez-vous du
    # même jour rendus par ``recent_verdicts``, qui ne publie que ``key`` : deux
    # verdicts distincts n'en pèseraient qu'un, et l'empreinte anti-redite ne
    # verrait pas la différence entre eux.
    identity = _text(entry.get("key")) or _text(entry.get("source_id"))
    return {
        "src": CALENDAR_SRC,
        "id": _hash("calendar", identity, _text(entry.get("date")), verdict),
        "title": "le rendez-vous attendu %s — %s%s" % (word, label, detail),
        "symbol": symbols[0] if symbols else "",
        "ts": _text(entry.get("checked_at")) or _text(entry.get("date")),
        "verdict": verdict,
    }


def _calendar_items(calendar_verdicts: Any, watched: set, held: set
                    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """``(flops, confirmés)`` — les rendez-vous jugés QUI NOUS CONCERNENT (PUR).

    Trois cas, et le troisième est le plus important :

    * **flop** sur un titre DÉTENU, ou sur un titre qu'une hypothèse OUVERTE
      conseille À L'ACHAT (``kind == "hypothesis"``, ``direction == "up"``) ->
      MENACE. Le second cas surprend moins qu'il n'y paraît : une idée poussée
      par le coach est une ligne du pipeline, donc un achat sur le point d'être
      fait. Apprendre vite que le rendez-vous attendu a déçu, c'est exactement
      ce qui évite d'entrer dans une thèse déjà morte ;
    * **confirmé** sur un titre détenu ou suivi (ou porté par une hypothèse) ->
      facteur NORMAL. Une opportunité n'a pas à réveiller le téléphone seule ;
    * **flop ou confirmation sur un titre que ce compte ne regarde pas** ->
      RIEN. Le calendrier juge tout ce qu'il sait, la convergence ne relaie que
      ce qui touche CE portefeuille. Sans ce filtre, chaque publication de
      résultats du marché deviendrait un facteur.

    Les items sont dédoublonnés par identité (une même entrée ne peut pas être
    à la fois flop et confirmée, mais deux tickers d'une même hypothèse
    pourraient la proposer deux fois).
    """
    flops: List[Dict[str, Any]] = []
    confirmed: List[Dict[str, Any]] = []
    seen = set()
    for entry in _dicts(calendar_verdicts):
        verdict = _text(entry.get("verdict"))
        if verdict not in (VERDICT_FLOP, VERDICT_CONFIRMED):
            continue                    # ``mitige`` ne dit rien : il ne pèse pas
        symbols = _verdict_symbols(entry)
        if not symbols:
            continue                    # un rendez-vous sans titre ne se juge pas
        advised_buy = (_text(entry.get("kind")) == "hypothesis"
                       and _text(entry.get("direction")) == "up")
        item = _item_calendar(entry)
        if item["id"] in seen:
            continue
        if verdict == VERDICT_FLOP:
            if not (held.intersection(symbols) or advised_buy):
                continue
            seen.add(item["id"])
            flops.append(item)
        else:
            if not (watched.intersection(symbols) or advised_buy):
                continue
            seen.add(item["id"])
            confirmed.append(item)
    return flops, confirmed


def _btc_items(btc_factors: Any, code: str) -> List[Dict[str, Any]]:
    """Les items d'un facteur BTC, remis à la forme d'item COMMUNE (PUR).

    ``btc.factors`` rend ses items sous SA forme (``{id, kind, text}``) — celle
    que l'extension affiche telle quelle. Ici, un item doit porter ``src`` et
    ``title`` : c'est ce que lisent ``fingerprint`` et ``_item_line``. On
    TRADUIT donc au lieu de recopier ; un item sans identifiant est écarté (sans
    id, il ne pourrait ni entrer dans l'empreinte ni être compté comme un signal
    indépendant).

    Un volet malformé (absent, mal typé, tronqué) rend une liste vide : le
    facteur reste FAUX. Le volet Bitcoin est une source comme une autre, et une
    source cassée n'allume rien.
    """
    if not isinstance(btc_factors, dict):
        return []
    out: List[Dict[str, Any]] = []
    for item in _dicts(btc_factors.get(code)):
        ident = _text(item.get("id"))
        if not ident:
            continue
        out.append({"id": ident, "src": BTC_SRC,
                    "title": _text(item.get("text")),
                    "symbol": BTC_ITEM_SYMBOL, "ts": "",
                    "sentiment": "", "link": ""})
    return out


def collect_factors(now: Any, hypotheses: Any, news_events: Any,
                    filing_events: Any, watched_symbols: Any,
                    held_symbols: Any = None,
                    whale_moves: Any = None,
                    reddit_trends: Any = None,
                    calendar_verdicts: Any = None,
                    btc_factors: Any = None) -> Dict[str, Any]:
    """Les facteurs de ``FACTOR_CODES`` et les items qui les portent (PUR).

    Rend ``{"factors": {code: bool, ...}, "items": [...]}``. Chaque item porte
    un ``src`` (``hyp``/``news``/``gov``/``filing``) et un ``id`` STABLE : c'est
    de ces ids que sort l'empreinte anti-redite.

    ``items`` ne contient QUE des éléments contributifs — ceux qui portent au
    moins un facteur VRAI. Un signal isolé qui n'allume rien n'a pas à peser
    dans l'empreinte : sinon la moindre dépêche ferait repartir un digest
    identique sur le fond.

    ``watched_symbols`` = titres DÉTENUS ∪ titres SUIVIS (watchlist) —
    l'union est faite par l'appelant (``maybe_fire``), cette fonction PURE ne
    sait pas d'où viennent les symboles, elle regarde juste si un catalyseur
    (sentiment ``watch``) en touche un. Le facteur produit reste nommé
    ``held_catalyst`` (clé stable du contrat public) même si son déclencheur
    s'est élargi — et il s'est élargi une seconde fois le 26/08 : une annonce
    POLITIQUE (sentiment ``gov``) qui nomme un titre détenu ou suivi l'allume
    elle aussi. Une entreprise nommée par le pouvoir est un catalyseur sur ce
    titre ; la ranger avec les annonces qui ne concernent personne, c'était
    perdre la seule chose précise qu'elle disait.

    ``held_symbols`` = les titres RÉELLEMENT DÉTENUS, et eux seuls. C'est le
    facteur ``held_risk`` : une mauvaise nouvelle (sentiment ``neg``) sur un
    titre qu'on possède n'est pas de l'information, c'est de l'argent qui
    bouge — d'où un facteur distinct de ``held_catalyst``, qui lui accepte la
    watchlist. Absent -> ensemble VIDE (jamais un repli sur ``watched``, qui
    ferait passer un titre simplement suivi pour une position menacée).

    ``whale_moves`` = les mouvements de gérants DÉJÀ rapprochés d'un symbole
    par l'appelant (chaque entrée porte un champ ``symbol``). Le rapprochement
    nom d'émetteur -> ticker vit dans ``whales.match_issuer`` ; le faire ici
    obligerait cette fonction pure à importer un module d'I/O. Facteur
    ``whale_sold_watched`` : une SORTIE ou un ALLÈGEMENT sur un titre détenu ou
    suivi, vu par un snapshot de moins de ``WHALE_MOVE_FRESH_D`` jours.

    ``reddit_trends`` = ``{SYMBOLE: {count, prev}}`` (``newswatch.trends_view``)
    — le facteur ``crowd_buzz``, cf. ``_crowd_items``. Il ne participe
    VOLONTAIREMENT pas à ``cross_source`` : une quatrième famille faite de bruit
    social permettrait à une seule dépêche de fabriquer un croisement, et on
    aurait converti du bruit en facteur au lieu de le peser pour ce qu'il est.

    ``calendar_verdicts`` = les rendez-vous ARRIVÉS À ÉCHÉANCE et déjà jugés
    (``paper/calendar.py``) — les facteurs ``event_flop`` et
    ``event_confirmed``, cf. ``_calendar_items``. Eux non plus n'entrent pas
    dans ``cross_source``, et pour une raison plus forte encore que la foule :
    un verdict est DÉRIVÉ des hypothèses et des dépêches que ce même calcul
    compte déjà. L'y ajouter ferait croiser une information avec elle-même.

    ``btc_factors`` = le volet Bitcoin DÉJÀ calculé (``btc.factors`` :
    ``{code: [{id, kind, text}]}``) — les facteurs ``funding_extreme`` et
    ``oi_buildup``, cf. ``_btc_items``. Optionnel et fusionné tel quel : le
    seuil de funding et celui de l'intérêt ouvert vivent dans ``btc.py``, avec
    les séries qui les nourrissent, et cette fonction pure n'a pas à les
    connaître. Absent -> les deux facteurs sont FAUX, exactement comme avant
    (les appelants historiques ne changent pas d'une ligne).

    ⚠️ Ces deux codes ne sont PAS dans ``THREAT_FACTORS`` et n'y entreront pas :
    un funding tendu ou un carnet qui gonfle est un ÉTAT DE MARCHÉ, pas une
    mauvaise nouvelle sur un titre qu'on détient. Ils comptent comme un facteur
    parmi les deux exigés, ils ne réveillent personne à eux seuls.
    """
    now_dt = _parse_dt(now) or _now()
    cutoff = now_dt - timedelta(hours=WINDOW_H)
    # Les pseudo-symboles sont retirés des DEUX ensembles, à l'entrée : « GOV »
    # n'est ni détenu, ni suivi, ni vendu par un gérant, ni un sujet de foule.
    # Le filtre est ici et pas dans chaque facteur — un seul point à ne pas
    # oublier vaut mieux que six.
    watched = {s for s in {_upper(x) for x in (watched_symbols or []) if _text(x)}
               if s and s not in PSEUDO_SYMBOLS}
    held = {s for s in {_upper(x) for x in (held_symbols or []) if _text(x)}
            if s and s not in PSEUDO_SYMBOLS}

    fresh_hyps = [h for h in _dicts(hypotheses)
                  if (_text(h.get("status")) or "open") == "open"
                  and _within(h.get("created_at"), cutoff)]
    # Un événement d'un compte X EN PROBATION est écarté d'office : il ne pèse
    # dans aucun facteur, et il ne rentre pas non plus dans l'empreinte
    # anti-redite. Un candidat n'a rien prouvé — le laisser peser reviendrait à
    # promouvoir un inconnu au rang de source avant qu'il l'ait mérité. Il reste
    # VISIBLE dans le fil et la toile (``newswatch`` le journalise avec son
    # drapeau) : on ne le cache pas, on ne le compte pas.
    fresh_news = [e for e in _dicts(news_events)
                  if not e.get("candidate") and _within(e.get("ts"), cutoff)]
    fresh_filings = [f for f in _dicts(filing_events)
                     if _within(f.get("ts") or f.get("filing_date"), cutoff)]

    gov_events = [e for e in fresh_news if _sentiment(e) == "gov"]
    watch_events = [e for e in fresh_news if _sentiment(e) == "watch"]
    # ⚠️ Doctrine « le pouvoir nomme, l'administration investit » (26/08) : une
    # entreprise NOMMÉE par un dirigeant politique est un catalyseur sur ce
    # titre, pas seulement une nouvelle du monde. Un « l'administration veut
    # acheter des cartes à Nvidia » n'allumait jusqu'ici que le facteur ``gov``,
    # au même titre qu'une annonce de droits de douane sur l'acier qui ne
    # concerne aucune position — alors qu'il désigne un titre précis, et suivi.
    #
    # ``watched | held`` et non ``watched`` seul : l'appelant passe déjà l'union
    # dans ``watched``, mais ce facteur ne doit pas dépendre de la discipline
    # d'un appelant pour couvrir les titres DÉTENUS.
    named_by_power = [e for e in gov_events
                      if _upper(e.get("symbol")) in (watched | held)]
    held_catalysts = ([e for e in watch_events
                       if _upper(e.get("symbol")) in watched] + named_by_power)
    # Le préfixe (et pas l'égalité) : ``newswatch`` écrit « neg », un état plus
    # ancien peut porter « negative » — même prudence que ``_is_polar``.
    #
    # ``_curated`` : ce facteur TIRE SEUL (cf. ``THREAT_FACTORS``), il exige donc
    # une source choisie ou institutionnelle. Un inconnu ne réveille pas le
    # téléphone à lui tout seul (cf. ``CURATED_NEWS_SOURCES``).
    held_risks = [e for e in fresh_news
                  if _sentiment(e).startswith("neg")
                  and _upper(e.get("symbol")) in held
                  and _curated(e)]

    whale_cutoff = now_dt - timedelta(days=WHALE_MOVE_FRESH_D)
    whale_sells = [m for m in _dicts(whale_moves)
                   if _text(m.get("action")) in WHALE_SELL_ACTIONS
                   and _upper(m.get("symbol")) in watched
                   and _within(m.get("fetched_at"), whale_cutoff)]

    # --- cross_source : le même symbole vu par des familles DIFFÉRENTES ----- #
    # Trois familles seulement (hypothèses / dépêches à tonalité / catalyseurs) :
    # deux dépêches du même flux sur le même titre, ce n'est pas une
    # convergence, c'est la même information comptée deux fois.
    fam_hyp = {t for h in fresh_hyps for t in _tickers(h)}
    fam_news = {_upper(e.get("symbol")) for e in fresh_news if _is_polar(e)}
    fam_watch = {_upper(e.get("symbol")) for e in watch_events}
    families = [{s for s in fam if s} for fam in (fam_hyp, fam_news, fam_watch)]

    crossing = set()
    for symbol in set().union(*families) if families else set():
        if sum(1 for fam in families if symbol in fam) >= 2:
            crossing.add(symbol)

    cross_items: List[Dict[str, Any]] = []
    for hyp in fresh_hyps:
        if crossing.intersection(_tickers(hyp)):
            cross_items.append(_item_hyp(hyp))
    for event in fresh_news:
        if _upper(event.get("symbol")) in crossing and (_is_polar(event)
                                                        or _sentiment(event) == "watch"):
            cross_items.append(_item_news(event))

    event_flops, event_confirmed = _calendar_items(calendar_verdicts, watched, held)

    by_factor: Dict[str, List[Dict[str, Any]]] = {
        "fresh_hyps": [_item_hyp(h) for h in fresh_hyps] if len(fresh_hyps) >= 2 else [],
        "gov": [_item_news(e) for e in gov_events],
        "held_catalyst": [_item_news(e) for e in held_catalysts],
        "held_risk": [_item_news(e, src="neg_held") for e in held_risks],
        "whale_filing": [_item_filing(f) for f in fresh_filings],
        "whale_sold_watched": [_item_whale(m) for m in whale_sells],
        "cross_source": cross_items,
        "crowd_buzz": _crowd_items(reddit_trends, watched),
        "event_flop": event_flops,
        "event_confirmed": event_confirmed,
        # Volet Bitcoin : DÉJÀ calculé par ``btc.factors`` (déterministe, hors
        # ligne, sur des séries que ce module ne connaît pas). On le fusionne,
        # on ne le recalcule pas — deux formules pour un même seuil divergent au
        # premier ajustement.
        "funding_extreme": _btc_items(btc_factors, "funding_extreme"),
        "oi_buildup": _btc_items(btc_factors, "oi_buildup"),
    }
    factors = {code: bool(by_factor[code]) for code in FACTOR_CODES}

    # Dédoublonnage par IDENTIFIANT SEUL (et non par ``(src, id)``) : depuis
    # ``held_risk``, une même dépêche peut être proposée sous deux étiquettes
    # (``neg_held`` puis ``news`` via ``cross_source``) — la compter deux fois
    # gonflerait artificiellement la matière. L'identifiant est déjà qualifié
    # par famille à la source (lien, accession, ``_hash("hyp"|"news"|…)``), donc
    # cette clé plus courte ne peut pas confondre deux items différents.
    items: List[Dict[str, Any]] = []
    seen = set()
    for code in FACTOR_CODES:
        if not factors[code]:
            continue
        for item in by_factor[code]:
            key = item["id"]
            if key in seen:
                continue
            seen.add(key)
            items.append(item)

    # QUI porte quoi. C'est de cette table que sort le décompte de facteurs
    # INDÉPENDANTS (cf. ``independent_factors``) : sans elle, ``should_fire`` ne
    # peut pas voir qu'un ``gov`` et un ``held_catalyst`` reposent sur la MÊME
    # dépêche, et il compte deux fois la même information.
    factor_ids = {code: [item["id"] for item in by_factor[code]]
                  for code in FACTOR_CODES if factors[code]}

    return {"factors": factors, "items": items, "factor_ids": factor_ids}


def fingerprint(items: Any) -> str:
    """Empreinte STABLE des items contributifs (PUR).

    Indépendante de l'ordre (les sources ne rendent pas toujours leurs listes
    dans le même sens) et qualifiée par la source : deux familles différentes
    peuvent porter le même identifiant sans se confondre.
    """
    keys = sorted("%s:%s" % (_text(i.get("src")) or "?", _text(i.get("id")))
                  for i in _dicts(items))
    return hashlib.sha1("|".join(keys).encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------- #
# PUR — ce qu'une entrée d'historique emporte, et comment on la RELIT
#
# « En bas de la page Connexions, la liste des convergences dites sur Telegram ;
# je clique -> toutes les infos dites et les liens entre. » Deux fonctions pures
# répondent à ça, et rien d'autre ne change dans l'état :
#
#   * ``history_items`` fige les pièces AU MOMENT DU TIR. C'est le point
#     important : les mêmes pièces relues trois jours plus tard auraient
#     disparu de la mémoire du guetteur (fenêtre roulante), et l'entrée
#     n'ouvrirait plus rien. Un journal qui perd ses preuves n'est pas un
#     journal.
#   * ``entry_graph`` redessine les LIENS entre ces pièces — pas une nouvelle
#     lecture des sources, juste ce que l'entrée porte déjà.
# --------------------------------------------------------------------------- #

def _link_of(item: Dict[str, Any]) -> str:
    """Le lien ROUVRABLE d'un item, ou "".

    Une dépêche n'a pas de champ ``link`` : son identité EST son lien
    (``_item_news``), avec repli sur une empreinte quand la source n'en donne
    pas. On ne rend donc que ce qui ressemble vraiment à une URL — sinon on
    servirait un hachage comme s'il était cliquable.
    """
    link = _text(item.get("link"))
    if not link:
        link = _text(item.get("id"))
    return link if link[:7] == "http://" or link[:8] == "https://" else ""


def history_items(items: Any, limit: Optional[int] = None) -> List[Dict[str, Any]]:
    """Les items contributifs, COMPACTS, pour l'entrée d'historique (PUR).

    Ne garde que ``_HISTORY_ITEM_KEYS``, et seulement les clés RENSEIGNÉES : une
    entrée d'historique se relit à l'œil, elle n'a pas à porter une colonne de
    ``null``. Plafonnée à ``limit`` — l'ordre d'entrée est celui de
    ``collect_factors`` (par facteur), donc tronquer garde les plus structurants.

    ⚠️ ``limit=None`` -> ``MAX_HISTORY_ITEMS`` lu À L'APPEL, et non une valeur
    par défaut figée à la définition de la fonction. Un défaut figé rendrait la
    constante impossible à ajuster depuis un test (le ``monkeypatch`` porterait
    sur le module, l'ancienne valeur resterait dans la signature) — c'est la
    même raison qui fait relire ``store.DATA_DIR`` à chaque ``state_path()``.
    """
    if limit is None:
        limit = MAX_HISTORY_ITEMS
    try:
        limit = max(0, int(limit))
    except (TypeError, ValueError):
        limit = MAX_HISTORY_ITEMS

    out: List[Dict[str, Any]] = []
    for item in _dicts(items)[:limit]:
        row: Dict[str, Any] = {}
        for key in _HISTORY_ITEM_KEYS:
            value = _link_of(item) if key == "link" else _text(item.get(key))
            if value:
                row[key] = value
        if row:
            out.append(row)
    return out


# Correspondance item de convergence -> type de nœud de la TOILE
# (``graph.INFO_TYPES``). Le mini-graphe d'une entrée doit se dessiner avec le
# code qui dessine déjà la toile : mêmes types de nœuds, mêmes types d'arêtes.
# Un type inventé ici serait un type que le frontend ne saurait pas peindre.
#
# ``filing`` -> ``whale_move`` : la toile n'a pas de famille « dépôt », et un
# dépôt 13F EST un mouvement de gérant vu à la source. Lui ouvrir une famille
# pour une seule entrée d'historique coûterait plus qu'elle ne dit.
_ITEM_NODE_TYPES = {
    "hyp": "hypothesis",
    "news": "news",
    "gov": "gov",
    "neg_held": "news",
    "filing": "whale_move",
    "whale_move": "whale_move",
    "crowd": "reddit_trend",
}

# Type d'ARÊTE par famille d'item — repris de ``graph`` : une hypothèse rejoint
# son ticker, un gérant rejoint l'émetteur qu'on lui a rapproché, tout le reste
# porte directement le symbole.
_ITEM_EDGE_TYPES = {"hyp": "ticker", "filing": "issuer", "whale_move": "issuer"}
_DEFAULT_EDGE_TYPE = "symbol"

# Le type d'ancre d'un symbole redessiné depuis une entrée d'historique.
# L'entrée ne dit PAS si le titre était détenu ou seulement suivi (elle garde
# des pièces, pas l'état du portefeuille de ce jour-là) : on prend donc la
# lecture la moins engageante, exactement l'arbitrage de
# ``graph.DEFAULT_ANCHOR_TYPE`` — on a vu ce titre quelque part, on ne prétend
# pas qu'il y avait de l'argent dessus.
_ENTRY_ANCHOR_TYPE = "watchlist"


def _entry_node(item: Dict[str, Any]) -> Dict[str, Any]:
    """Un nœud de mini-graphe, à la forme EXACTE d'un nœud de la toile."""
    src = _text(item.get("src"))
    node: Dict[str, Any] = {
        "id": "cv:%s" % _hash(src or "?", _text(item.get("id"))),
        "type": _ITEM_NODE_TYPES.get(src, "news"),
        "label": _text(item.get("title")) or "(sans titre)",
        "symbol": _upper(item.get("symbol")),
        "ts": _text(item.get("ts")),
    }
    sentiment = _text(item.get("sentiment"))
    if sentiment:
        node["sentiment"] = sentiment
    link = _link_of(item)
    if link:
        node["link"] = link
    return node


def entry_graph(entry: Any) -> Dict[str, Any]:
    """Le MINI-GRAPHE d'une entrée d'historique (PUR).

    ``{"nodes", "edges"}`` — les items de CETTE entrée, plus les symboles
    qu'ils touchent, reliés par famille. Rien d'autre : on ne relit aucune
    source, on ne rouvre aucun fichier. C'est le dessin de ce que le digest a
    RÉELLEMENT dit, pas de ce que la mémoire porte aujourd'hui.

    Une entrée d'AVANT le 27/08 n'a pas d'items : elle rend un graphe vide
    marqué ``legacy`` — le frontend peut alors dire « cette convergence est
    antérieure au journal détaillé » plutôt que d'afficher un vide qui se lit
    « il ne s'est rien passé ».

    ⚠️ Un item dont le symbole vaut ``GOV`` (ou un autre pseudo-symbole) n'ouvre
    PAS d'ancre : « GOV » n'est pas un titre, et lui en donner une planterait un
    faux centre au milieu du dessin. L'item reste, isolé — c'est exactement ce
    qu'il est.
    """
    if not isinstance(entry, dict):
        return {"nodes": [], "edges": [], "legacy": True}
    raw = entry.get("items")
    if not isinstance(raw, list):
        return {"nodes": [], "edges": [], "legacy": True}

    nodes: List[Dict[str, Any]] = []
    edges: List[Dict[str, Any]] = []
    anchors: Dict[str, Dict[str, Any]] = {}
    seen_nodes = set()
    seen_edges = set()

    for item in _dicts(raw):
        node = _entry_node(item)
        if node["id"] in seen_nodes:
            continue
        seen_nodes.add(node["id"])
        nodes.append(node)

        symbol = node["symbol"]
        if not symbol or symbol in PSEUDO_SYMBOLS:
            continue
        if symbol not in anchors:
            anchors[symbol] = {"id": symbol, "type": _ENTRY_ANCHOR_TYPE,
                               "label": symbol, "symbol": symbol, "ts": ""}
        edge_type = _ITEM_EDGE_TYPES.get(_text(item.get("src")),
                                         _DEFAULT_EDGE_TYPE)
        key = (node["id"], symbol, edge_type)
        if key in seen_edges:
            continue
        seen_edges.add(key)
        edge = {"source": node["id"], "target": symbol, "type": edge_type}
        if node.get("sentiment"):
            edge["sentiment"] = node["sentiment"]
        edges.append(edge)

    # Les ancres D'ABORD : le frontend dessine dans l'ordre reçu, et un centre
    # posé après ses satellites se retrouve peint par-dessus eux.
    return {"nodes": list(anchors.values()) + nodes, "edges": edges}


def _flags(factors: Any) -> Dict[str, bool]:
    """Normalise l'entrée : on accepte le dict de drapeaux OU le retour complet
    de ``collect_factors`` (une signature tolérante évite le bug idiot du
    mauvais niveau — piège #61 du dépôt)."""
    if isinstance(factors, dict) and isinstance(factors.get("factors"), dict):
        factors = factors["factors"]
    if not isinstance(factors, dict):
        return {code: False for code in FACTOR_CODES}
    return {code: bool(factors.get(code)) for code in FACTOR_CODES}


def active_factors(factors: Any) -> List[str]:
    """Les codes de facteurs VRAIS, dans l'ordre canonique (PUR)."""
    flags = _flags(factors)
    return [code for code in FACTOR_CODES if flags[code]]


def _factor_ids(factors: Any) -> Dict[str, List[str]]:
    """La table ``{code: [ids]}`` du retour de ``collect_factors``, ou ``{}``
    quand l'appelant n'a passé qu'un dict de drapeaux (PUR)."""
    if not (isinstance(factors, dict) and isinstance(factors.get("factor_ids"), dict)):
        return {}
    out: Dict[str, List[str]] = {}
    for code, ids in factors["factor_ids"].items():
        if isinstance(ids, (list, tuple)):
            out[_text(code)] = [_text(i) for i in ids if _text(i)]
    return out


def independent_factors(factors: Any) -> List[str]:
    """Les facteurs qui apportent une information NEUVE (PUR).

    Le seuil de ``MIN_FACTORS`` doit compter des signaux INDÉPENDANTS, et il
    comptait des ÉTIQUETTES. Une seule annonce politique nommant un titre suivi
    allume ``gov`` ET ``held_catalyst`` : deux facteurs, un seul fait. Le
    message partait donc sur un événement unique, ce que le module interdit
    explicitement deux lignes plus haut (« la même information comptée deux fois
    n'est pas une convergence »).

    Règle : on parcourt les facteurs actifs dans l'ordre canonique et on retient
    ceux qui apportent AU MOINS UN item que les facteurs déjà retenus ne
    portaient pas. Un facteur dont tous les ids sont déjà couverts n'ajoute
    rien — c'est la même matière sous un autre nom.

    Un facteur SANS identifiants connus est retenu (on ne peut pas prouver la
    redite) ; c'est aussi ce qui garde la compatibilité avec les appelants qui
    ne passent qu'un dict de drapeaux — ils comptent alors comme avant.
    """
    ids_by_code = _factor_ids(factors)
    covered: set = set()
    retained: List[str] = []
    for code in active_factors(factors):
        ids = set(ids_by_code.get(code) or ())
        if ids and ids <= covered:
            continue
        retained.append(code)
        covered |= ids
    return retained


def should_fire(factors: Any, state: Any, now: Any, fingerprint_: Any,
                force: bool = False) -> Tuple[bool, str]:
    """Faut-il envoyer un digest ? (PUR) -> ``(bool, raison)``.

    Raisons : ``ok`` / ``too_few`` (moins de 2 facteurs) / ``cooldown`` (moins
    de 6 h depuis le dernier envoi) / ``same_items`` (exactement la même
    matière que la dernière fois).

    Le décompte porte sur les facteurs **indépendants** (cf.
    ``independent_factors``) : deux étiquettes posées sur la MÊME dépêche ne
    valent qu'un facteur. Passer le retour COMPLET de ``collect_factors`` (et
    pas seulement son dict de drapeaux) est donc ce qui arme ce garde-fou —
    sans la table des ids, on ne peut pas prouver la redite et tout est compté.

    **Un facteur de MENACE DIRECTE tire SEUL** (``THREAT_FACTORS`` :
    ``held_risk``, ``whale_sold_watched``). Le seuil de deux facteurs sert à
    filtrer le bruit d'opportunité ; il n'a rien à faire devant une mauvaise
    nouvelle sur un titre qu'on POSSÈDE — être le dernier à vendre est le seul
    cas qu'on ne peut pas se permettre. Le cooldown et l'empreinte, eux, restent
    en place : le coût est borné exactement pareil.

    ``force`` saute le cooldown et l'empreinte — PAS le seuil de facteurs : un
    digest sans convergence n'a rien à dire, le forcer produirait justement le
    bruit qu'on vient de supprimer.

    Un ``last_fired`` situé dans le FUTUR (horloge décalée, état recopié depuis
    une autre machine) est IGNORÉ plutôt que respecté : sinon le cooldown se
    verrouillerait pour toujours (leçon du piège #66a).
    """
    state = state if isinstance(state, dict) else {}
    active = active_factors(factors)
    threatened = any(code in THREAT_FACTORS for code in active)
    if len(independent_factors(factors)) < MIN_FACTORS and not threatened:
        return False, "too_few"
    if force:
        return True, "ok"

    now_dt = _parse_dt(now) or _now()
    last = _parse_dt(state.get("last_fired"))
    if last is not None and last <= now_dt and (now_dt - last) < timedelta(hours=COOLDOWN_H):
        return False, "cooldown"

    fp = _text(fingerprint_)
    if fp and fp == _text(state.get("last_fingerprint")):
        return False, "same_items"
    return True, "ok"


# --------------------------------------------------------------------------- #
# PUR — le prompt et son filet de secours
# --------------------------------------------------------------------------- #

def _item_line(item: Dict[str, Any]) -> str:
    """Une ligne d'item, même forme dans le prompt et dans le résumé brut."""
    symbol = _text(item.get("symbol"))
    return "- [%s] %s%s%s" % (
        _text(item.get("src")) or "?",
        _text(item.get("title")) or "(sans titre)",
        (" — %s" % symbol) if symbol else "",
        (" — %s" % _short_date(item.get("ts"))) if item.get("ts") else "",
    )


def _power_named_line() -> str:
    """La doctrine « le pouvoir nomme, l'administration investit », écrite UNE
    seule fois — dans ``llm.py``, avec les deux autres prompts qui la portent.

    Elle est lue par import LOCAL, comme tout ce que ce module emprunte à ses
    voisins : moteur absent -> la ligne manque, le digest part quand même. Une
    consigne de plus n'a jamais valu qu'on perde un message.

    La recopier ici serait le vrai risque : deux formulations d'une même
    doctrine divergent au premier ajustement, et personne ne s'en aperçoit.
    """
    try:
        from backend.bots.paper.llm import POWER_NAMED_LINE
    except Exception:      # noqa: BLE001 — module absent ou cassé
        return ""
    return str(POWER_NAMED_LINE or "")


def _coach_actions_block(book: Any) -> str:
    """Le bloc d'actions du coach trader (LOT 4), lu chez ``llm`` (best-effort).

    Écrit UNE seule fois là-bas, parce que DEUX prompts le réclament (ce digest
    et la passe quotidienne de gestion). Import LOCAL, même posture que
    :func:`_power_named_line` : moteur de prompt absent -> la section manque et
    le digest part quand même. Une section de plus n'a jamais valu qu'on perde
    un message.

    Conséquence assumée et sans danger : sans la section, le modèle ne rend
    aucun bloc, donc le coach ne fait rien ce jour-là — il ne fait JAMAIS
    n'importe quoi.
    """
    if not book:
        return ""
    try:
        from backend.bots.paper.llm import coach_actions_block
    except Exception:      # noqa: BLE001 — module absent ou cassé
        return ""
    try:
        return str(coach_actions_block(book) or "")
    except Exception:      # noqa: BLE001
        return ""


_MOOD_LABELS = {
    "calme": "calme", "normal": "normal",
    "nerveux": "nerveux", "panique": "en PANIQUE",
}


def _market_mood_line(market_mood: Any) -> str:
    """La ligne de contexte VIX (PUR) — chaîne VIDE si non exploitable, jamais
    une ligne qui invente une lecture. Un ``mood`` inconnu (forme future,
    valeur imprévue) s'affiche TEL QUEL plutôt que de disparaître en
    silence."""
    if not isinstance(market_mood, dict):
        return ""
    vix = market_mood.get("vix")
    if vix is None:
        return ""
    try:
        vix_text = "%.1f" % float(vix)
    except (TypeError, ValueError):
        return ""
    mood = str(market_mood.get("mood") or "")
    mood_label = _MOOD_LABELS.get(mood, mood) if mood else "inconnu"
    change = market_mood.get("change_pct")
    change_text = ""
    try:
        if change is not None:
            change_text = " (%+.1f %% sur la séance)" % float(change)
    except (TypeError, ValueError):
        change_text = ""
    return ("CONTEXTE DE MARCHÉ : VIX à %s, marché %s%s — sers-t'en pour "
            "calibrer le TON (prudence si nerveux/panique), jamais comme un "
            "facteur qui déclenche une opportunité à lui seul."
            % (vix_text, mood_label, change_text))


def build_digest_prompt(factors: Any, items: Any, stats: Any, positions: Any,
                        now_iso: str, market_mood: Any = None,
                        coach_book: Any = None, sources_down: Any = None) -> str:
    """Le prompt du digest de convergence (PUR).

    Il demande explicitement des MOUVEMENTS À JOUER — c'est la demande de
    l'utilisateur, qui veut du risque assumé et pas une revue de presse — tout
    en interdisant les deux dérives : le vocabulaire de la certitude et le
    conseil d'investissement réel.

    Depuis le passage en **mode calme** (2026-08-26), ce message est le SEUL
    que l'utilisateur reçoit : les émetteurs unitaires se taisent. Deux
    conséquences écrites dans le prompt :

    * il s'adresse à un DÉBUTANT — il doit expliquer POURQUOI ces facteurs
      ensemble comptent, en phrases simples. Un digest qu'on ne comprend pas
      est un digest qu'on n'ouvre plus, donc le bruit qu'on vient de tuer ;
    * quand ``held_risk`` est allumé, une section DÉDIÉE dit ce qui menace le
      portefeuille. C'est la moitié de la demande (« opportunité d'achat OU
      chute de nos actions ») et elle n'existait nulle part.

    ``market_mood`` (D3, best-effort) : la lecture du VIX du moment
    (``{"vix", "change_pct", "mood"}``, cf. ``mood.get()``) — une ligne de
    CONTEXTE en plus, jamais un facteur qui déclenche quoi que ce soit
    (``should_fire`` ne le regarde pas). ``None``/``{}`` -> AUCUNE ligne
    ajoutée : un VIX absent ne doit jamais se lire comme « marché calme ».

    ``coach_book`` (LOT 4) : le compte de paper trading DU COACH
    (``{"cash_chf", "equity_chf", "positions", "open_orders"}``). Fourni, il
    ajoute EN TOUTE FIN la section qui lui demande de DÉCIDER — dans le MÊME
    appel au modèle que celui où il PARLE. C'est toute la mesure voulue : deux
    appels séparés ne compareraient que deux discours, et le second aurait
    toujours raison après coup.

    ``None`` -> sortie STRICTEMENT identique à celle d'avant ce lot, au
    caractère près (les quatre appelants de prod ne passent pas ce paramètre).
    """
    flags = _flags(factors)
    rows = _dicts(items)[:MAX_ITEMS_IN_PROMPT]
    lines: List[str] = []

    lines.append(
        "Tu es le conseiller d'un SIMULATEUR de trading (argent FICTIF, "
        "utilisateur débutant, résident suisse, cours différés 15 min).")
    lines.append("Date du jour : %s." % (now_iso or "inconnue"))
    lines.append("")
    lines.append(
        "Cet utilisateur VEUT du risque ASSUMÉ : il apprend à parier et à "
        "dimensionner, pas à attendre le signal parfait. Sa doctrine : "
        "« n'attends pas le parfait, ce serait déjà trop tard — il faut faire "
        "des hypothèses pour prévoir ». Tu es donc DIRECT et ASSERTIF, tu le "
        "tutoies, et tu proposes des mouvements — en assumant que ce sont des "
        "PARIS raisonnés, jamais des prédictions.")
    lines.append("")
    lines.append(
        "IMPORTANT — il est DÉBUTANT, et ce message est le SEUL qu'il reçoit : "
        "les alertes unitaires sont éteintes, tout passe par toi. Explique donc "
        "POURQUOI ces facteurs ENSEMBLE comptent, en phrases simples, sans "
        "jargon non défini : si tu emploies un terme de métier (catalyseur, "
        "dépôt 13F, asymétrie, stop…), tu le définis en trois mots au passage. "
        "Il doit pouvoir décider sans aller chercher ailleurs ce que tu as "
        "voulu dire.")
    lines.append("")
    lines.append(
        "PARLE TÔT — c'est la consigne la plus importante. Tu interviens "
        "PENDANT que la situation se forme, pas après confirmation. Quand les "
        "facteurs s'alignent, tu prends POSITION (simulateur) : dis ce que TU "
        "ferais MAINTENANT — le mouvement, une taille PETITE, le stop, "
        "l'invalidation — plutôt que « à surveiller ». L'incertitude se gère "
        "par la TAILLE, jamais par l'attente. Il t'est INTERDIT de conclure "
        "par « attendre la confirmation » sans proposer au moins une action "
        "concrète assortie de son invalidation. Être tôt et parfois faux "
        "(petit) vaut mieux qu'être sûr et dernier — ton bilan public te tient "
        "honnête.")
    lines.append("")

    doctrine = _power_named_line()
    if doctrine:
        lines.append(doctrine)
        lines.append("")

    lines.append("POURQUOI CE MESSAGE PART MAINTENANT — facteurs alignés :")
    for code in FACTOR_CODES:
        if flags[code]:
            lines.append("- %s (%s)" % (FACTOR_LABELS[code], code))
    lines.append("")

    lines.append("MATIÈRE (48 h) — tu n'as le droit d'utiliser QUE ceci :")
    if rows:
        for item in rows:
            lines.append(_item_line(item))
    else:
        lines.append("- (aucun item)")
    lines.append("")

    silent = sources_health.sources_line(sources_down)
    if silent:
        lines.append(silent)
        lines.append("")

    lines.append("POSITIONS ACTUELLEMENT DÉTENUES DANS LE SIMULATEUR :")
    held = _dicts(positions)[:MAX_POSITIONS_IN_PROMPT]
    if held:
        for pos in held:
            lines.append("- %s %s x%s" % (
                _upper(pos.get("symbol")) or "?",
                _text(pos.get("side")) or "long",
                _text(pos.get("qty")) or "?"))
    else:
        lines.append("- (aucune)")
    lines.append("")

    mood_line = _market_mood_line(market_mood)
    if mood_line:
        lines.append(mood_line)
        lines.append("")

    lines.append("BILAN CUMULÉ DU RADAR : %s." % _stats_line(stats))
    lines.append("")

    lines.append("STRUCTURE IMPOSÉE DE TA RÉPONSE, dans cet ordre :")
    blocks = [
        "Un bloc titré exactement « CE QUI S'ALIGNE » : 2 à 4 phrases de "
        "DÉBUTANT expliquant ce qui converge et pourquoi ces éléments, mis "
        "ensemble, comptent MAINTENANT — pas chacun séparément, c'est leur "
        "rencontre qui fait le message.",
        "Un bloc titré exactement « OPPORTUNITÉS (simulateur) » : 2 à "
        "4 mouvements, chacun sur ce moule — direction (achat/vente à "
        "découvert) + ticker(s) Yahoo + thèse en UNE ligne + horizon en jours "
        "+ risque suggéré entre 0,5 % et 1 % du capital + « invalidé si : … ». "
        "Si la matière ne porte AUCUNE opportunité honnête, écris le titre du "
        "bloc et dis-le franchement — zéro est une réponse légitime.",
    ]
    if flags.get("held_risk"):
        blocks.append(
            "Un bloc titré exactement « RISQUES SUR TES POSITIONS » — "
            "OBLIGATOIRE ici, parce que le facteur « mauvaise nouvelle sur un "
            "titre que tu détiens » est allumé. Dis : quelles positions sont "
            "menacées (les lignes marquées [neg_held] ci-dessus), par QUOI "
            "exactement, et ce que TU surveillerais pour trancher. Dans un "
            "simulateur, garder / alléger / sortir sont des choix qui lui "
            "appartiennent : tu éclaires la décision, tu ne la prends pas à sa "
            "place.")
    if flags.get("whale_sold_watched"):
        blocks.append(
            "Un bloc titré exactement « UN GRAND GÉRANT A VENDU » — "
            "OBLIGATOIRE ici. Les lignes marquées [whale_move] ci-dessus sont "
            "des sorties ou des allègements portant sur un titre qu'il détient "
            "ou qu'il suit. Dis ce que ça PEUT vouloir dire (le gérant voit "
            "peut-être quelque chose que le marché n'a pas encore prix), et "
            "dis dans la MÊME section ce que ça ne prouve PAS : un formulaire "
            "13F est publié avec jusqu'à 45 jours de retard — la vente a donc "
            "déjà eu lieu il y a des semaines — et un allègement peut n'être "
            "qu'une rotation interne ou une sortie de fonds, pas un avis sur "
            "le titre. Cette double honnêteté est OBLIGATOIRE : sans elle, "
            "l'information est trompeuse.")
    if flags.get("crowd_buzz"):
        blocks.append(
            "Un bloc titré exactement « LA FOULE S'AGITE » — OBLIGATOIRE ici. "
            "Les lignes marquées [crowd] ci-dessus comptent combien de fois un "
            "ticker a été cité sur les forums boursiers de Reddit en 24 heures, "
            "comparé aux 24 heures d'avant. Reprends le titre et le nombre, "
            "puis dis-le franchement dans la même section : le bruit social est "
            "un ACCÉLÉRANT, pas une preuve — il dit que d'autres regardent le "
            "même titre au même moment (donc que ça peut bouger vite, dans les "
            "DEUX sens), jamais que la thèse est bonne. Une foule peut avoir "
            "tort longtemps. Si aucun autre élément de la matière ne soutient "
            "ce titre, dis-le aussi : l'agitation seule ne se joue pas.")
    if flags.get("event_flop") or flags.get("event_confirmed"):
        # Le « parler tôt » s'applique DOUBLEMENT ici : ce n'est plus une
        # situation qui se forme, c'est un rendez-vous qu'on attendait et qui
        # vient d'avoir lieu. Il n'y a plus rien à attendre — sauf la baisse.
        verdicts = [i for i in rows if _text(i.get("src")) == CALENDAR_SRC]
        symbols = ", ".join(dict.fromkeys(
            _upper(i.get("symbol")) for i in verdicts if _text(i.get("symbol")))) or "?"
        blocks.append(
            "Un bloc titré exactement « LE RENDEZ-VOUS ATTENDU A EU LIEU » — "
            "OBLIGATOIRE ici. Les lignes marquées [%s] ci-dessus sont des "
            "rendez-vous que le simulateur avait NOTÉS À L'AVANCE (échéance "
            "d'une hypothèse, catalyseur daté, réunion de banque centrale) et "
            "qui sont arrivés à leur date : elles portent le verdict et le "
            "mouvement chiffré du titre (%s). Reprends le verdict et le "
            "chiffre, puis — c'est le cœur de ce bloc — dis CLAIREMENT ce que "
            "tu ferais MAINTENANT dans le simulateur : sortir, alléger, garder, "
            "ou entrer. Un seul verbe, pas « à surveiller ». Donne le niveau "
            "qui invaliderait ta lecture. %sIci l'attente ne coûte pas une "
            "occasion manquée, elle coûte la baisse elle-même : le rendez-vous "
            "est PASSÉ, il n'y a plus d'information à attendre." % (
                CALENDAR_SRC, symbols,
                ("Tu DÉTIENS ou tu étais sur le point d'acheter ce ou ces "
                 "titres, et le rendez-vous a DÉÇU : dis-le en première phrase. "
                 if flags.get("event_flop") else "")))
    blocks.append("Une dernière ligne rappelant le bilan du radar : %s."
                  % _stats_line(stats))
    for index, block in enumerate(blocks, start=1):
        lines.append("%d. %s" % (index, block))
    lines.append("")

    lines.append("INTERDITS ABSOLUS :")
    lines.append(
        "- les mots « sûr » et « garanti », et tout vocabulaire de la "
        "certitude : ce sont des paris, tu le dis ;")
    lines.append(
        "- toute recommandation d'acheter ou de vendre avec de l'ARGENT RÉEL : "
        "on est dans un simulateur d'apprentissage ;")
    lines.append(
        "- inventer une donnée, un chiffre ou un événement qui n'est pas dans "
        "la matière ci-dessus.")
    lines.append("")
    lines.append("Réponds en français, sans emojis, sans titres markdown "
                 "pompeux, 150 à 400 mots.")

    # --- LOT 4 : et maintenant, AGIS ------------------------------------- #
    # Ajoutée EN DERNIER, après les interdits et la consigne de longueur : ce
    # qui précède ne bouge pas d'un caractère (invariant épinglé par les
    # tests), et le modèle lit le contrat de sortie en dernier.
    coach_block = _coach_actions_block(coach_book)
    if coach_block:
        lines.append("")
        lines.append(
            "CE QUI SUIT EST À TOI — tu ne te contentes pas de conseiller. Tu "
            "as TON PROPRE compte de paper trading, doté du même capital "
            "fictif que le sien, et il est PUBLIC : il te regarde faire, ligne "
            "par ligne. Ce que tu viens de lui conseiller ci-dessus et ce que "
            "tu vas exécuter ci-dessous doivent être cohérents — c'est "
            "exactement ce qu'on mesure. Lui dire d'acheter sans acheter, ou "
            "acheter ce que tu ne lui as pas dit, se verra.")
        lines.append("")
        lines.append(coach_block)

    return "\n".join(lines)


def fallback_digest(factors: Any, items: Any, stats: Any) -> str:
    """Le résumé de secours quand le LLM ne répond pas (PUR).

    Déterministe, compact, et ENVOYÉ QUAND MÊME : la valeur du digest est le
    déclencheur (« regarde maintenant, voici ce qui s'est aligné »), pas la
    prose. Borné à ``MAX_FALLBACK_LINES`` (25) lignes pour rester lisible sur
    un téléphone.
    """
    flags = _flags(factors)
    rows = _dicts(items)
    labels = [FACTOR_LABELS[c] for c in FACTOR_CODES if flags[c]] or ["(aucun)"]

    lines = [HEADER, "Facteurs alignés : %s." % ", ".join(labels)]
    for item in rows[:MAX_FALLBACK_ITEMS]:
        lines.append(_item_line(item))
    extra = len(rows) - MAX_FALLBACK_ITEMS
    if extra > 0:
        lines.append("- … et %d autre(s) élément(s)." % extra)
    lines.append("Bilan du radar : %s." % _stats_line(stats))
    lines.append(FALLBACK_TAIL)
    return "\n".join(lines[:MAX_FALLBACK_LINES])


def with_header(text: Any) -> str:
    """Préfixe le digest de l'en-tête commun (idempotent : le résumé de secours
    le porte déjà)."""
    body = _text(text)
    if body.startswith(HEADER):
        return body
    return "%s\n%s" % (HEADER, body) if body else HEADER


def format_note(digest: str, now_iso: str, factors: Any, used_llm: bool) -> str:
    """Bloc markdown appendable à ``Signaux.md`` (PUR) — même convention que le
    carnet du coach et ``Radar.md`` : ``## date — titre``, bloc terminé par une
    ligne vide pour que deux appends restent lisibles.

    Le titre ne porte que les trois premiers facteurs : une ligne de titre de
    200 caractères n'est plus un titre, et le détail complet est de toute façon
    dans le digest juste en dessous.
    """
    codes = active_factors(factors)
    labels = [FACTOR_LABELS[c] for c in codes[:3]] or ["(aucun)"]
    if len(codes) > 3:
        labels.append("+%d" % (len(codes) - 3))
    lines = [
        "## %s — convergence (%s)" % (_short_date(now_iso), ", ".join(labels)),
        "",
        _text(digest),
        "",
        "- Rédigé par le modèle." if used_llm
        else "- Résumé de secours (modèle indisponible).",
        "- Ce sont des paris de simulateur, notés par le radar à l'échéance.",
        "",
        "[[Radar]] · [[Journal]]",
        "",
    ]
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------- #
# État persistant — data/paper_trading/convergence.json
#
# Écriture ATOMIQUE 0o600 (patron du projet) : le temporaire NAÎT en 0o600 via
# ``os.open``, ``os.replace`` bascule d'un coup.
# --------------------------------------------------------------------------- #

def _store():
    """Le module de persistance du paper trading (import paresseux)."""
    from backend.bots.paper import store
    return store


def state_path() -> Path:
    """Chemin du fichier d'état, relu à CHAQUE appel depuis ``store.DATA_DIR``
    (un test qui isole ce répertoire isole aussi la convergence)."""
    return Path(_store().DATA_DIR) / STATE_NAME


def blank_state() -> Dict[str, Any]:
    """État vierge (PUR) — la forme canonique, en un seul endroit."""
    return {"last_fired": None, "last_fingerprint": None, "history": []}


def load_state() -> Dict[str, Any]:
    """Charge l'état. Absent, illisible ou déformé -> état vierge."""
    state = blank_state()
    try:
        path = state_path()
        if not path.is_file():
            return state
        with open(str(path), "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except (OSError, ValueError, ImportError):
        return state
    if not isinstance(raw, dict):
        return state
    last_fired = raw.get("last_fired")
    state["last_fired"] = last_fired if isinstance(last_fired, str) else None
    fp = raw.get("last_fingerprint")
    state["last_fingerprint"] = fp if isinstance(fp, str) else None
    history = raw.get("history")
    if isinstance(history, list):
        state["history"] = [h for h in history if isinstance(h, dict)][:MAX_HISTORY]
    return state


def save_state(state: Dict[str, Any]) -> None:
    """Persiste l'état de façon atomique, 0o600."""
    path = state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / (".%s.tmp-%d" % (path.name, os.getpid()))
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except (AttributeError, OSError):
        pass
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(state, handle, ensure_ascii=False, indent=2)
        os.replace(str(tmp_path), str(path))
    except Exception:
        try:
            os.remove(str(tmp_path))
        except OSError:
            pass
        raise


# --------------------------------------------------------------------------- #
# I/O — collecte des entrées, toutes best-effort
# --------------------------------------------------------------------------- #

def _default_llm(prompt: str) -> str:
    """Le CLI Claude via ``paper/llm.py`` (texte brut)."""
    from backend.bots.paper import llm as llm_mod
    return llm_mod._claude_text(prompt, label="convergence")


def _radar_state(fetch_state: Optional[Callable[[], Any]]) -> Dict[str, Any]:
    """L'état du radar : ses hypothèses et son bilan. Injectable pour les tests
    (et pour un futur appelant qui l'aurait déjà en main)."""
    try:
        if fetch_state is not None:
            state = fetch_state()
        else:
            from backend.bots.paper import radar
            state = radar.load_state()
    except Exception:      # noqa: BLE001 — radar absent ou en panne
        return {}
    return state if isinstance(state, dict) else {}


def _users() -> List[str]:
    """Les comptes ayant un portefeuille — la liste du RADAR (source unique :
    deux listes divergentes écriraient les notes chez des gens différents)."""
    try:
        from backend.bots.paper import radar
        return list(radar._users_with_portfolio() or [])
    except Exception:      # noqa: BLE001
        return []


def _collect_news(users: List[str]) -> List[Dict[str, Any]]:
    """Les dépêches récentes de tous les comptes, dédupliquées par lien.

    ``newswatch.recent_events`` fusionne déjà les événements politiques
    GLOBAUX dans le retour de chaque utilisateur : sans déduplication, une
    annonce politique compterait autant de fois qu'il y a de comptes.
    """
    try:
        from backend.bots.paper import newswatch
    except Exception:      # noqa: BLE001
        return []

    out: List[Dict[str, Any]] = []
    seen = set()
    for username in users:
        try:
            events = newswatch.recent_events(username) or []
        except Exception:  # noqa: BLE001 — une source muette ne casse rien
            continue
        for event in _dicts(events):
            key = _text(event.get("link")) or "%s|%s" % (
                _text(event.get("symbol")), _text(event.get("title")))
            if key in seen:
                continue
            seen.add(key)
            out.append(event)
    return out


def _collect_filings() -> List[Dict[str, Any]]:
    """Les dépôts 13F détectés (best-effort)."""
    try:
        from backend.bots.paper import whales
        return _dicts(whales.recent_filing_events() or [])
    except Exception:      # noqa: BLE001
        return []


def _collect_market_mood() -> Dict[str, Any]:
    """La lecture courante du VIX (D3, best-effort) — ``{}`` si le module de
    jauge est absent ou en panne. Import PARESSEUX, même patron que
    ``_collect_calendar_verdicts``/``_collect_reddit_trends`` : un lot
    parallèle qui n'aurait pas encore livré ce module ne doit priver le
    digest que d'une ligne de contexte, jamais de tout le reste."""
    try:
        from backend.bots.paper import mood
        result = mood.get()
    except Exception:      # noqa: BLE001
        return {}
    return result if isinstance(result, dict) else {}


def _collect_calendar_verdicts(now: Any) -> List[Dict[str, Any]]:
    """Les rendez-vous JUGÉS récemment par le calendrier (best-effort).

    Import PARESSEUX comme ``newswatch``/``whales`` : le module peut ne pas être
    déployé (lot parallèle), et la convergence doit vivre sans lui. Elle
    perdrait alors deux facteurs, pas un message.

    ⚠️ On LIT des verdicts déjà rendus, on n'en calcule aucun ici. Le jugement
    coûte des cours et des dépêches : il vit dans le cycle du guetteur, pas dans
    le chemin d'un digest qui peut partir trois fois par jour.
    """
    try:
        from backend.bots.paper import calendar as calendar_mod
        return _dicts(calendar_mod.recent_verdicts(now) or [])
    except Exception:      # noqa: BLE001 — module absent, état illisible
        return []


def _collect_btc_factors(now_dt: Any) -> Optional[Dict[str, List[Dict[str, Any]]]]:
    """Le volet Bitcoin (``funding_extreme``/``oi_buildup``), best-effort.

    Import PARESSEUX comme ``calendar``/``newswatch`` : le module peut ne pas
    être déployé (lot parallèle), et la convergence doit vivre sans lui.

    Rend ``None`` sur TOUTE exception — import compris. Le volet Bitcoin est
    une source comme une autre : cassée, elle n'allume rien, elle ne fait
    tomber aucun autre facteur. C'est ``collect_factors``/``_btc_items`` qui
    lisent ce ``None`` et laissent les deux facteurs BTC à FAUX.
    """
    try:
        from backend.bots.paper import btc
        state = btc.load_state()
        return btc.factors(state, now_dt)
    except Exception:      # noqa: BLE001 — module absent, état illisible
        return None


def _collect_positions(users: List[str]) -> Tuple[List[Dict[str, Any]], List[str]]:
    """``(positions, symboles détenus)`` de tous les comptes (best-effort).

    Le simulateur est mono-utilisateur en pratique ; on additionne quand même
    les comptes pour que le facteur « catalyseur sur une position détenue » ne
    dépende pas de QUI a ouvert la ligne.
    """
    positions: List[Dict[str, Any]] = []
    held: List[str] = []
    try:
        store = _store()
    except Exception:      # noqa: BLE001
        return positions, held

    for username in users:
        try:
            portfolio = store.load_portfolio(username) or {}
        except Exception:  # noqa: BLE001
            continue
        for pos in _dicts(portfolio.get("positions")):
            symbol = _upper(pos.get("symbol"))
            if not symbol:
                continue
            positions.append({"symbol": symbol,
                              "side": _text(pos.get("side")) or "long",
                              "qty": pos.get("qty")})
            if symbol not in held:
                held.append(symbol)
    return positions, held


def _symbol_names(users: List[str]) -> Dict[str, str]:
    """``{symbole: nom}`` des titres détenus ET suivis (best-effort).

    Ce sont ces noms — venus de Yahoo, déjà stockés — qui permettent de
    rapprocher un émetteur 13F (« APPLE INC ») d'un ticker. Sans nom, pas de
    rapprochement : on ne devine jamais.

    ⚠️ Une POSITION ne porte PAS de nom (``models.Position`` n'a que le
    symbole) ; la WATCHLIST, elle, en porte un. Un vrai nom l'emporte donc
    TOUJOURS sur le repli « le symbole lui-même » — sans quoi un titre à la
    fois détenu et suivi serait enregistré sous son ticker (lu en premier),
    et plus aucun émetteur 13F ne le rejoindrait.
    """
    out: Dict[str, str] = {}

    def _remember(symbol: str, name: str) -> None:
        if not symbol:
            return
        if name and name.upper() != symbol:
            out[symbol] = name              # un VRAI nom gagne toujours
        elif symbol not in out:
            out[symbol] = symbol            # repli : au moins la clé existe

    try:
        store = _store()
    except Exception:      # noqa: BLE001
        return out
    for username in users:
        try:
            portfolio = store.load_portfolio(username) or {}
        except Exception:  # noqa: BLE001
            portfolio = {}
        for pos in _dicts(portfolio.get("positions")):
            _remember(_upper(pos.get("symbol")), _text(pos.get("name")))
        try:
            rows = store.load_watchlist(username) or []
        except Exception:  # noqa: BLE001
            rows = []
        for row in _dicts(rows):
            _remember(_upper(row.get("symbol")), _text(row.get("name")))
    return out


def _collect_whale_moves(names: Dict[str, str]) -> List[Dict[str, Any]]:
    """Les mouvements de gérants RAPPROCHÉS d'un ticker (best-effort).

    Lit le CACHE seul (``whales.moves_summary``) — jamais la SEC : c'est le
    guetteur des dépôts qui tient ce cache au chaud. Un mouvement qu'on ne sait
    pas rattacher à un titre suivi est écarté ici : il n'a rien à dire à ce
    portefeuille, et un rapprochement approximatif serait pire que rien.
    """
    if not names:
        return []
    try:
        from backend.bots.paper import whales
        rows = whales.moves_summary() or []
    except Exception:      # noqa: BLE001 — module absent ou cache illisible
        return []
    out: List[Dict[str, Any]] = []
    for move in _dicts(rows):
        try:
            symbol = whales.match_issuer(move.get("name"), names)
        except Exception:  # noqa: BLE001
            symbol = None
        if not symbol:
            continue
        row = dict(move)
        row["symbol"] = symbol
        out.append(row)
    return out


def _collect_reddit_trends(now: Any = None) -> Dict[str, Any]:
    """Les mentions Reddit par ticker, depuis l'état du guetteur (best-effort).

    Lecture de fichier LOCAL seulement : c'est ``newswatch`` qui interroge
    Reddit (un cycle sur trois, plafond de 1 requête/60 s). Cette fonction est
    appelée à chaque évaluation de convergence — donc toutes les 5 minutes —
    et doit rester gratuite.
    """
    try:
        from backend.bots.paper import newswatch
        rows = newswatch.recent_trends(now)
    except Exception:      # noqa: BLE001 — module absent ou état illisible
        return {}
    return rows if isinstance(rows, dict) else {}


def _collect_watchlist(users: List[str]) -> List[str]:
    """Symboles SUIVIS (watchlist) de tous les comptes, dédoublonnés en
    majuscules, ordre stable (best-effort — un compte sans watchlist ou en
    panne ne casse rien, même posture que ``_collect_positions``)."""
    out: List[str] = []
    try:
        store = _store()
    except Exception:      # noqa: BLE001
        return out
    seen = set()
    for username in users:
        try:
            symbols = store.load_watchlist(username) or []
        except Exception:  # noqa: BLE001
            continue
        for row in _dicts(symbols):
            symbol = _upper(row.get("symbol"))
            if not symbol or symbol in seen:
                continue
            seen.add(symbol)
            out.append(symbol)
    return out


def _note_all(users: List[str], text: str) -> None:
    """Appende un bloc à ``Signaux.md`` de CHAQUE compte. Best-effort : une
    note qui échoue ne doit jamais faire perdre l'état."""
    try:
        store = _store()
    except Exception:      # noqa: BLE001
        return
    for username in users:
        try:
            store.append_note(username, NOTE_NAME, text)
        except Exception:  # noqa: BLE001
            pass


def _send(notifier: Optional[Callable[[str, Dict[str, Any]], Any]],
          text: str, cfg: Dict[str, Any]) -> bool:
    """Envoi best-effort. Le notifieur injecté a la même signature que celui du
    radar et du newswatch : ``(texte, cfg) -> bool``."""
    try:
        if notifier is not None:
            return bool(notifier(text, cfg))
        from backend.bots.paper import alerts
        return bool(alerts.send(text, cfg))
    except Exception:      # noqa: BLE001 — ne fuite jamais le jeton
        return False


# --------------------------------------------------------------------------- #
# LOT 4 — séparer ce que le coach DIT de ce qu'il DÉCIDE
# --------------------------------------------------------------------------- #

# La provenance des décisions issues d'ICI, au sens de ``coach_trader.SOURCES``
# (épinglée par un test contre cette table : une valeur inventée falsifierait
# le registre sans jamais lever).
COACH_SOURCE = "digest"

# Le marqueur du bloc structuré. MIROIR de ``coach_trader.ACTIONS_MARKER``,
# recopié ici pour le SEUL cas où ce module-là est justement injoignable (cf.
# :func:`_parse_coach_actions`) — même convention que le miroir assumé de
# ``coach_trader._equity_chf`` : documenté, et épinglé par un test qui compare
# les deux valeurs.
ACTIONS_MARKER_FALLBACK = "COACH_ACTIONS"


def _parse_coach_actions(text: Any) -> Dict[str, Any]:
    """Sépare le digest LISIBLE du bloc d'actions qu'il porte.

    Délègue à ``coach_trader.parse_actions``, importé ICI et **pas** au niveau
    du module — mais **sans** le repli silencieux des autres emprunts
    (:func:`_power_named_line`, :func:`_coach_actions_block`) : ceux-là ne
    coûtent qu'une consigne manquante, celui-ci porte une GARANTIE — le bloc
    structuré ne doit atteindre AUCUNE des trois destinations du message
    (Telegram, historique, carnet). Si la couche du compte du coach manquait,
    laisser passer le texte brut y déverserait du JSON.

    On préfère donc, dans ce cas de figure qui ne devrait jamais arriver
    (module du même paquet, committé avec celui-ci), la seule issue qui tienne
    la garantie : aucune action, et un texte NETTOYÉ du bloc par le même motif
    que le parseur — d'où le repli sur un retrait local, volontairement
    grossier, qui coupe à partir du marqueur.

    ``note`` (LOT 4bis) MIROIR de ``coach_trader.parse_actions`` : la raison
    ARGUMENTÉE que le coach écrit quand il n'agit pas (ou sa lecture de marché
    quand il agit). Le repli grossier ci-dessous ne sait pas la lire — il rend
    ``None``, jamais une exception : une raison manquée dans ce cas déjà
    dégradé n'aggrave rien, elle retombe simplement sur le repli générique du
    registre (cf. ``paper_router.COACH_HOLD_DETAIL``).
    """
    body = _text(text)
    try:
        from backend.bots.paper import coach_trader
        parsed = coach_trader.parse_actions(body)
        note = parsed.get("note")
        return {"text": _text(parsed.get("text")),
                "actions": _dicts(parsed.get("actions")),
                "note": note if isinstance(note, str) else None,
                "error": parsed.get("error")}
    except Exception:      # noqa: BLE001 — couche du compte absente ou cassée
        logger.warning("paper convergence: parseur d'actions indisponible")
        cut = body.find("```" + ACTIONS_MARKER_FALLBACK)
        return {"text": body if cut < 0 else body[:cut].strip(),
                "actions": [], "note": None, "error": "parse_failed"}


def _coach_book() -> Any:
    """Le compte du coach, résolu PARESSEUSEMENT sur ``paper_router``.

    Même geste et même posture que :func:`_execute_coach` juste en dessous —
    import LOCAL, tout avalé, repli silencieux. Le router tire la moitié du
    paquet derrière lui (FastAPI, cours, stockage) : l'importer en tête de ce
    module-ci créerait un cycle et ferait payer un guetteur qui ne demande
    rien.

    C'est LA couture du lot : les quatre appelants de prod ne passent pas de
    ``coach_book``, donc sans cette résolution le prompt ne demanderait jamais
    d'actions et l'exécuteur ne serait jamais engagé — une fonctionnalité morte
    sans une erreur ni un test rouge (piège #61 du dépôt).

    ``None`` en cas de pépin = pas de livre, donc pas de section d'actions dans
    le prompt et pas d'exécuteur engagé : le digest part quand même, le coach
    ne décide simplement rien ce tour-ci. Il ne fait JAMAIS n'importe quoi.
    """
    try:
        from backend.bots.paper_router import coach_book
        return coach_book()
    except Exception:      # noqa: BLE001 — router absent, ou compte illisible
        logger.warning("paper convergence: compte du coach indisponible")
        return None


def _execute_coach(execute_actions: Optional[Callable[..., Any]],
                   actions: List[Dict[str, Any]], now_iso: str,
                   parse_error: Any, note: Any = None) -> int:
    """Confie au moteur d'ordres ce que le coach vient de décider.

    **Best-effort TOTAL** : le digest est DÉJÀ parti quand on arrive ici, et
    une panne d'exécution ne doit pas le faire compter comme non envoyé.

    L'exécuteur est injecté (les tests s'y branchent) ou résolu PARESSEUSEMENT
    sur ``paper_router`` — fonction construite en parallèle de ce lot, donc son
    absence est un cas NORMAL, pas une anomalie.

    ``parse_error`` voyage avec la liste : un bloc absent ou cassé n'est pas un
    silence, il se consigne au registre du coach (« il n'a rien décidé », ou
    « il a rendu du JSON illisible »). ``note`` (LOT 4bis) voyage de même : la
    raison ARGUMENTÉE du coach quand il n'agit pas, sa lecture de marché quand
    il agit.

    ⚠️ **LOT 8** : ce chemin ne calcule plus de ``crypto_only`` (LOT 6) — la
    règle d'univers voyage désormais avec ``now_iso`` lui-même, jusqu'à
    ``coach_trader.gate_decision`` (``coach_trader.tradable_now``, SYMBOLE PAR
    SYMBOLE) : sans elle, un digest qui tire un dimanche pouvait faire acheter
    une action que personne ne peut coter avant lundi. L'appel passe tout en
    mots-clés et avale un ``TypeError`` comme le reste — la signature de
    l'autre côté peut ne pas encore porter ce paramètre.

    Rend le nombre d'entrées de registre produites (0 si rien n'a tourné).
    """
    runner = execute_actions
    if runner is None:
        try:
            from backend.bots.paper_router import execute_coach_actions
        except Exception:  # noqa: BLE001 — pas encore construit, ou router absent
            return 0
        runner = execute_coach_actions
    try:
        rows = runner(list(actions), source=COACH_SOURCE, now_iso=now_iso,
                      parse_error=parse_error, note=note)
    except Exception:      # noqa: BLE001 — y compris TypeError de signature
        logger.warning("paper convergence: actions du coach non exécutées",
                       exc_info=True)
        return 0
    return len(rows) if isinstance(rows, list) else 0


# --------------------------------------------------------------------------- #
# I/O — le déclencheur
# --------------------------------------------------------------------------- #

def maybe_fire(now: Any = None,
               llm: Optional[Callable[[str], str]] = None,
               notifier: Optional[Callable[[str, Dict[str, Any]], Any]] = None,
               tg_cfg: Optional[Dict[str, Any]] = None,
               fetch_state: Optional[Callable[[], Any]] = None,
               force: bool = False,
               coach_book: Any = None,
               execute_actions: Optional[Callable[..., Any]] = None
               ) -> Dict[str, Any]:
    """Regarde ce qui s'est accumulé et envoie UN digest si ça converge.

    Retourne ``{fired, reason, factors, sent, llm, coach_actions,
    coach_parse_error}``. ``fired`` dit si un digest est parti (ou a tenté de
    partir), ``reason`` pourquoi pas
    (``too_few``/``cooldown``/``same_items``/``no_telegram``), ``sent`` si
    Telegram a accusé réception, ``llm`` si la prose vient du modèle.

    **LOT 4 — parler PUIS agir.** ``coach_book`` (le compte du coach) est passé
    au prompt : le modèle rend alors, dans le MÊME appel, sa prose ET un bloc
    d'actions. **LOT 4bis** : ce bloc peut aussi porter un ``note`` de tête —
    la raison ARGUMENTÉE du coach quand il n'agit pas, extraite par
    ``_parse_coach_actions`` et transmise à l'exécuteur (``coach_note``, non
    exposée dans le retour de cette fonction — elle voyage jusqu'au registre,
    pas jusqu'à l'appelant). Le bloc est retiré du texte AVANT toute
    destination — ni Telegram, ni l'historique, ni le carnet ne portent jamais
    de JSON — puis,
    **une fois le message envoyé**, les actions sont confiées à
    ``execute_actions`` (injecté, ou résolu paresseusement sur
    ``paper_router.execute_coach_actions``). Cette dernière étape est
    best-effort TOTAL : une panne d'exécution ne doit pas faire compter comme
    non envoyé un digest qui est déjà parti.

    ``coach_actions`` compte les actions PARSÉES (pas celles qui ont été
    acceptées : c'est le garde-fou qui tranche, chez l'exécuteur) et
    ``coach_parse_error`` vaut ``None``/``"no_block"``/``"parse_failed"``. Les
    deux clés sont présentes sur TOUS les chemins de retour, sorties précoces
    comprises — un appelant ne doit pas tomber sur un ``KeyError`` selon la
    branche prise.

    **Le livre est RÉSOLU TOUT SEUL** (:func:`_coach_book` ->
    ``paper_router.coach_book``) quand ``coach_book`` n'est pas fourni. C'est
    la couture du lot, et elle est indispensable : AUCUN des quatre appelants
    de prod (radar, whales, newswatch, router) ne passe ce paramètre, donc
    sans elle le coach n'agirait jamais — sans une erreur ni un test rouge
    (piège #61 du dépôt). Un ``coach_book`` explicite court-circuite la
    résolution : c'est ce que font les tests, et tout appelant qui sait déjà.

    La résolution se fait APRÈS les deux portes de sortie ci-dessous, jamais
    avant : l'évaluation à chaque cycle de 5 min doit rester GRATUITE.

    **Livre nul ET ``execute_actions`` absent -> l'exécuteur n'est pas
    engagé** : le prompt n'a alors rien demandé, il n'y a rien à exécuter ni
    rien à consigner comme « bloc absent ». C'est ce qui arrive quand le compte
    du coach est injoignable — best-effort, le digest part quand même. Le
    texte, lui, est nettoyé dans TOUS les cas : un bloc qui traînerait dans un
    digest sans livre atterrirait quand même sur le téléphone.

    Appelée à la fin de chaque passage du radar (3×/jour) et par
    ``POST /api/paper/digest/run``. Toutes les dépendances sont injectables ->
    tests 100 % hors-ligne.

    **L'état est armé même si l'envoi Telegram échoue** : le cooldown et
    l'empreinte protègent de la REDITE, et une panne de réseau qui les laisserait
    désarmés ferait repartir le même message à chaque passage du radar. Un
    digest perdu se rattrape au prochain signal ; une boucle de redites, non.
    En revanche, **aucun canal configuré n'arme rien** : le message n'a jamais
    été composé pour personne, il doit pouvoir partir dès qu'un canal existe.
    """
    now_dt = _parse_dt(now) if now is not None else _now()
    if now_dt is None:
        now_dt = _now()
    now_iso = now_dt.isoformat()

    radar_state = _radar_state(fetch_state)
    hypotheses = radar_state.get("hypotheses") if isinstance(radar_state, dict) else []
    stats = radar_state.get("stats") if isinstance(radar_state, dict) else {}

    users = _users()
    news = _collect_news(users)
    filings = _collect_filings()
    positions, held = _collect_positions(users)
    watchlist_symbols = _collect_watchlist(users)
    # Union, ordre stable : un titre juste SUIVI mérite le même facteur qu'un
    # titre DÉTENU (extension utilisateur — la clé reste ``held_catalyst``).
    watched_symbols = list(dict.fromkeys(held + watchlist_symbols))

    whale_moves = _collect_whale_moves(_symbol_names(users))
    # ``now_dt`` et pas l'horloge du système : les fenêtres 24 h / 24-48 h du
    # compteur de mentions doivent parler du même instant que le reste du
    # calcul, sinon un test à horloge figée mesurerait autre chose que la prod.
    reddit_trends = _collect_reddit_trends(now_dt)

    # Les rendez-vous arrivés à échéance et déjà jugés (boucle du jour J).
    calendar_verdicts = _collect_calendar_verdicts(now_dt)

    collected = collect_factors(now_dt, hypotheses, news, filings,
                                watched_symbols, held_symbols=held,
                                whale_moves=whale_moves,
                                reddit_trends=reddit_trends,
                                calendar_verdicts=calendar_verdicts,
                                btc_factors=_collect_btc_factors(now_dt))
    flags = collected["factors"]
    items = collected["items"]
    fp = fingerprint(items)

    # --- section critique : lire l'état -> décider -> envoyer -> réécrire --- #
    # Trois guetteurs peuvent arriver ici en même temps (cf. ``_FIRE_LOCK``).
    with _FIRE_LOCK:
        state = load_state()
        # ``collected`` et NON ``flags`` : c'est la table des ids qui permet à
        # ``should_fire`` de voir que deux étiquettes reposent sur la même
        # dépêche. Avec les seuls drapeaux, le garde-fou serait muet (piège #61
        # du dépôt : le champ lu au mauvais niveau ne plante jamais, il rend
        # juste la fonctionnalité morte).
        ok, reason = should_fire(collected, state, now_dt, fp, force=force)
        if not ok:
            # Sortie AVANT tout appel au LLM et tout envoi : c'est ce qui rend
            # l'évaluation à chaque cycle de 5 min gratuite (pur I/O local).
            return {"fired": False, "reason": reason, "factors": flags,
                    "sent": False, "llm": False,
                    "coach_actions": 0, "coach_parse_error": None}

        cfg = tg_cfg
        if cfg is None:
            try:
                from backend.bots.paper import alerts
                cfg = alerts.load_cfg()
            except Exception:  # noqa: BLE001
                cfg = None
        if not (cfg or {}).get("token") or not (cfg or {}).get("chat_id"):
            logger.debug("paper convergence: convergence détectée mais aucun canal")
            return {"fired": False, "reason": "no_telegram", "factors": flags,
                    "sent": False, "llm": False,
                    "coach_actions": 0, "coach_parse_error": None}

        # Le compte du coach est résolu ICI, et surtout pas plus haut :
        # ``maybe_fire`` passe toutes les 5 minutes, et son invariant est que
        # l'évaluation reste GRATUITE (pur I/O local) tant que les facteurs ne
        # s'alignent pas. Créer le compte du coach et valoriser ses lignes à
        # CHAQUE passage violerait cet invariant — d'où la place, après
        # ``should_fire`` ET après la porte « aucun canal » (sans canal, aucun
        # message n'est composé : il n'y a rien à décider).
        if coach_book is None:
            try:
                coach_book = _coach_book()
            except Exception:  # noqa: BLE001 — résolveur SUBSTITUABLE (tests)
                # ``_coach_book`` avale déjà tout ; ce filet couvre le cas où
                # un test — ou un lot futur — lui substitue autre chose. Un
                # digest ne se perd pas pour une section de prompt.
                coach_book = None

        market_mood = _collect_market_mood()
        used_llm = True
        try:
            text = (llm or _default_llm)(
                build_digest_prompt(flags, items, stats, positions, now_iso,
                                    market_mood=market_mood,
                                    coach_book=coach_book,
                                    sources_down=sources_health.down_notes()))
            text = _text(text)
            if not text:
                raise RuntimeError("digest vide")
        except Exception:  # noqa: BLE001 — LLM muet : on envoie le résumé brut
            used_llm = False
            text = fallback_digest(flags, items, stats)

        # Le coach a PARLÉ ; on sépare maintenant ce qu'il a DÉCIDÉ. Ce retrait
        # vient AVANT la composition du message, donc avant les trois
        # destinations : c'est la garantie qu'aucune d'elles ne porte de JSON.
        parsed = _parse_coach_actions(text)
        coach_actions = parsed["actions"]
        coach_error = parsed["error"]
        coach_note = parsed.get("note")
        message = with_header(parsed["text"])

        sent = _send(notifier, message, cfg)

        # Push WebSocket (LOT C) — le panneau TradingView reçoit le digest en
        # même temps que le téléphone, et une MENACE (``THREAT_FACTORS``, qui
        # tire seule) part sous son propre type pour que le panneau puisse la
        # traiter différemment d'un digest d'opportunité. ``username=None`` :
        # une convergence ne s'adresse à personne en particulier.
        #
        # Best-effort ABSOLU, import PARESSEUX : ``paper_ws.emit`` ne lève
        # jamais et ne fait rien sans boucle enregistrée. Placé APRÈS l'envoi
        # et AVANT l'armement de l'état, comme le veut le plan (§3 Task 8).
        try:
            from backend.bots import paper_ws
            active = active_factors(flags)
            threatened = any(code in THREAT_FACTORS for code in active)
            paper_ws.emit(None, "threat" if threatened else "digest", None,
                          {"factors": active, "n_items": len(items),
                           "digest": message, "llm": used_llm, "ts": now_iso})
        except Exception:      # noqa: BLE001 — un push perdu n'est rien
            logger.debug("paper convergence: push WS impossible")

        state["last_fired"] = now_iso
        state["last_fingerprint"] = fp
        entry = {
            "ts": now_iso,
            "factors": active_factors(flags),
            "n_items": len(items),
            "digest": message,
            "llm": used_llm,
            # Les PIÈCES, figées ici et pas relues plus tard : la fenêtre du
            # guetteur roule, et dans trois jours ces dépêches n'existeront
            # plus nulle part. ``n_items`` reste le compte RÉEL (il peut
            # dépasser ``len(entry["items"])``, qui est plafonné) — c'est lui
            # qui dit au lecteur qu'il n'a pas tout sous les yeux.
            "items": history_items(items),
        }
        state["history"] = ([entry] + list(state.get("history") or []))[:MAX_HISTORY]
        try:
            save_state(state)
        except (OSError, ImportError):
            logger.warning("paper convergence: état non persisté")

    _note_all(users, format_note(message, now_iso, flags, used_llm))

    # ... et SEULEMENT MAINTENANT, il agit. Après l'envoi, après le carnet, et
    # HORS de la section critique : le moteur d'ordres lit des cours et écrit
    # un portefeuille, il n'a rien à faire sous le verrou du déclencheur.
    if coach_book or execute_actions is not None:
        # LOT 8 — MÊME règle d'univers que les passes naturelle et forcée,
        # désormais SYMBOLE PAR SYMBOLE (``now_iso`` porte l'instant jusqu'à
        # ``coach_trader.gate_decision``) : sans elle, un digest tiré un
        # dimanche pouvait faire acheter une action que personne ne peut coter
        # avant lundi.
        #
        # Piège 81c (b) — le moteur d'ordres parle en ISO naïf À L'HEURE DE
        # ROME, cette couche en UTC naïf : on convertit ici, au seul point de
        # passage. ``now_iso`` reste en UTC pour l'état, l'historique, le
        # carnet et le push. Le ``replace`` est indispensable : ``astimezone``
        # lirait sinon ce naïf dans le fuseau de la MACHINE.
        from backend.bots.paper import coach_trader
        _execute_coach(execute_actions, coach_actions,
                       coach_trader._naive_local_iso(
                           now_dt.replace(tzinfo=timezone.utc)),
                       coach_error, coach_note)

    return {"fired": True, "reason": "ok", "factors": flags,
            "sent": sent, "llm": used_llm,
            "coach_actions": len(coach_actions),
            "coach_parse_error": coach_error}


def recent(limit: int = 10) -> Dict[str, Any]:
    """CONTRAT PUBLIC pour le router : les derniers digests, le plus récent en
    tête (l'historique est déjà stocké dans cet ordre)."""
    try:
        limit = max(0, int(limit))
    except (TypeError, ValueError):
        limit = 10
    state = load_state()
    return {"history": list(state.get("history") or [])[:limit]}
