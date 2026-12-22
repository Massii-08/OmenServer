"""L'étape LLM — la SEULE du bot, une fois par place et par jour.

Tout le reste du moteur est déterministe. Ici, on demande une synthèse en
italien simple des faits déjà rassemblés. Le LLM **reformule et relie**, il
n'apporte aucune donnée.

Trois garde-fous, parce qu'un texte fluide est plus dangereux qu'un tableau :

1. **Dégradation gracieuse** — sans LLM disponible, le briefing sort tel quel.
   La synthèse embellit, elle ne conditionne rien. `analyse()` ne lève jamais.
2. **Vocabulaire** — une synthèse contenant un mot prescriptif est JETÉE, pas
   publiée. Le prompt l'interdit déjà ; ce contrôle est la ceinture.
   `check_synthesis` appelle `sentiment.find_prescriptive` — la MÊME source
   de vocabulaire que le garde-fou d'ENTRÉE (`sentiment.is_advice`, appliqué
   aux titres de presse). Les deux avaient divergé (l'entrée durcie après un
   incident réel, la sortie restée à sa version d'origine) : une formulation
   comme « Rating: outperform, upgrade da hold a buy » était rejetée comme
   titre mais publiée comme synthèse. Partager la source rend cette
   divergence structurellement impossible désormais.
3. **Chiffres** — tout nombre de la synthèse doit se retrouver dans le briefing.
   C'est le garde-fou contre l'invention : un chiffre plausible mais faux est le
   pire défaut possible pour un lecteur âgé, qui n'a aucun moyen de le vérifier.
   ⚠️ **Limite assumée** : ce contrôle vérifie qu'un chiffre EXISTE dans les
   données, pas qu'il est attaché au bon marché. Une synthèse qui donnerait la
   variation de Tokyo à Hong Kong passerait. Au premier appel réel l'attribution
   était juste sur les quatre places citées, mais la garantie ne va pas plus
   loin que ça — et un contrôle sémantique demanderait un second appel.

Modèle : palier Sonnet, servi par la passerelle LLM du serveur (coût compté dans
le budget mensuel commun). Une reformulation factuelle n'a pas besoin d'Opus.
"""
import json
import os
import re
import subprocess
import sys
from typing import Any, Callable, Dict, Optional, Tuple

from .sentiment import find_prescriptive

DEFAULT_MODEL = "claude-sonnet-5"       # CLI de repli seulement ; l'API suit le palier

_REAL_RUN = subprocess.run


def gateway():
    """La passerelle LLM du dépôt (`backend/llm_gateway.py`).

    Le moteur tourne avec `market-pulse/` pour racine : `backend` n'est pas sur
    son chemin d'import. La racine est ajoutée EN FIN de liste, pour ne masquer
    aucun module du moteur.
    """
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if root not in sys.path:
        sys.path.append(root)
    from backend import llm_gateway
    return llm_gateway


def claude_bin() -> str:
    """Chemin du CLI Claude, cherché dans cet ordre : `CLAUDE_BIN`, l'emplacement
    de l'Omen, puis le `PATH`.

    ⚠️ Le chemin n'est PAS le même partout : `~/.local/bin/claude` sur l'Omen,
    mais dans le nvm sur le Mac de dev. Codé en dur, la synthèse tombait
    silencieusement en mode dégradé sur l'une des deux machines — et un mode
    dégradé silencieux, c'est une fonctionnalité morte qui a l'air de marcher.
    """
    from shutil import which
    explicit = os.environ.get("CLAUDE_BIN")
    if explicit:
        return explicit
    omen = os.path.expanduser("~/.local/bin/claude")
    if os.path.exists(omen):
        return omen
    return which("claude") or omen      # l'échec dira quel chemin a été tenté


CLAUDE_BIN = claude_bin()

# On ne contrôle que les nombres qui ressemblent à une DONNÉE de marché : au
# moins une décimale, ou quatre chiffres et plus. « il 30 luglio », « 2026 »,
# « tra 2 giorni » ne sont pas des chiffres de marché et exiger leur présence
# dans les données rejetterait toute phrase normale.
_NUM = re.compile(r"\d[\d.,]*")
_MIN_INT_DIGITS = 4


def _canon(num: str) -> str:
    """Réduit un nombre à ses chiffres, quelle que soit la notation.

    Le LLM écrit à l'italienne (1.904,55) ce que les données portent à
    l'anglo-saxonne (1904.55) : sans cette normalisation, tout chiffre correct
    serait déclaré inventé.
    """
    return re.sub(r"\D", "", num).lstrip("0") or "0"


def _is_market_number(raw: str) -> bool:
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return False
    has_decimal = ("," in raw or "." in raw) and not raw.rstrip(".,").isdigit()
    if re.search(r"[.,]\d", raw):
        has_decimal = True
    return has_decimal or len(digits) >= _MIN_INT_DIGITS


def _numbers_of(payload: Any) -> set:
    """Tous les nombres présents dans le briefing, sous forme canonique."""
    blob = json.dumps(payload, ensure_ascii=False, default=str)
    out = set()
    for raw in _NUM.findall(blob):
        out.add(_canon(raw))
        # 0.35 dans les données peut s'écrire « 0,35 » ou « 35 » (pourcentage
        # déjà exprimé) : on accepte aussi la forme sans zéro de tête.
        out.add(_canon(raw).lstrip("0") or "0")
    return out


def check_synthesis(text: Any, briefing: Any) -> Tuple[bool, Optional[str]]:
    """La synthèse est-elle publiable ? Rend (ok, raison_du_refus)."""
    if not isinstance(text, str) or not text.strip():
        return False, "sintesi vuota"

    hit = find_prescriptive(text)
    if hit:
        return False, "vocabolario prescrittivo: %r" % hit

    known = _numbers_of(briefing)
    for raw in _NUM.findall(text):
        if not _is_market_number(raw):
            continue
        if _canon(raw) not in known:
            return False, "cifra assente dai dati: %r" % raw
    return True, None


def compact(briefing: Dict[str, Any], max_news: int = 8) -> Dict[str, Any]:
    """Réduit le briefing à ce dont le LLM a besoin.

    ⚠️ Envoyer le briefing ENTIER faisait TRONQUER la réponse : le JSON revenait
    sans son accolade fermante et la synthèse était perdue (vu au premier
    passage complet). Les URL, les compteurs de collecte et les champs internes
    ne servent pas à rédiger trois phrases.
    """
    news = briefing.get("news") or {}
    items = news.get("items") or []
    facts_only = [i for i in items if (i.get("event") or {}).get("is_event")] or items
    return {
        "borsa": briefing.get("label"),
        "apertura": (briefing.get("session") or {}).get("opens_at"),
        # ⚠️ PAS de `currency` ici : un indice est un NIVEAU, pas un montant.
        # Yahoo étiquette pourtant ^N100 en EUR, et le LLM a écrit « l'indice
        # Euronext 100 a 1907,2 euro » au premier passage réel. Ne pas lui donner
        # une devise, c'est lui retirer l'occasion de se tromper.
        "indice": {k: (briefing.get("index") or {}).get(k)
                   for k in ("label", "price", "change_pct")}
                  if briefing.get("index") else None,
        "altre_piazze": [{"nome": c.get("label"), "var": c.get("change_pct"),
                          "stato": c.get("state")}
                         for c in (briefing.get("comparison") or [])],
        "agenda": [{"quando": str(a.get("when"))[:16], "cosa": a.get("what")}
                   for a in (briefing.get("agenda") or [])],
        "titoli_notizie": [i.get("title") for i in facts_only[:max_news]],
    }


def build_prompt(briefing: Dict[str, Any], lang: Optional[str] = None) -> str:
    """Le prompt : les faits, et l'interdiction, explicitement.

    Si `lang` est donné, le MÊME appel demande aussi la traduction des titres
    étrangers — décision de Massii : « on ne sait pas lire du chinois », et la
    traduction ne doit coûter aucune requête de plus.
    """
    from .translate import build_prompt as translation_block
    from .translate import to_translate

    facts = json.dumps(compact(briefing), ensure_ascii=False, indent=1, default=str)
    pairs = to_translate(((briefing.get("news") or {}).get("items") or []), lang) \
        if lang else []
    shape = ("{\"synthesis\": \"il tuo testo\", \"traduzioni\": "
             "{\"numero del titolo\": \"traduzione\"}}") if pairs \
        else "{\"synthesis\": \"il tuo testo\"}"
    extra = ("\n\n" + translation_block(pairs, lang)) if pairs else ""
    return (
        "Sei un redattore che scrive per un investitore privato anziano, in "
        "ITALIANO semplice, senza gergo inglese.\n\n"
        "Ti do i FATTI di stamattina su una borsa. Scrivi da tre a cinque frasi "
        "che li collegano: come hanno chiuso le piazze già passate, come apre "
        "questa, e quali appuntamenti sono in agenda.\n\n"
        "REGOLE ASSOLUTE:\n"
        "- Usa SOLO I FATTI che ti do. NON AGGIUNGERE nessun dato, nessuna "
        "cifra, nessun nome che non sia qui sotto.\n"
        "- NESSUN CONSIGLIO di acquisto o di vendita, nessun prezzo obiettivo, "
        "nessuna previsione su dove andrà un corso. Descrivi ciò che è "
        "accaduto, mai ciò che accadrà.\n"
        "- Nessuna opinione personale, nessun superlativo.\n\n"
        "Rispondi in JSON: " + shape + "\n\n"
        "FATTI:\n" + facts + extra
    )


def _claude(prompt: str, model: str = DEFAULT_MODEL, timeout: int = 180,
            run: Callable = _REAL_RUN) -> Dict[str, Any]:
    """Demande au modèle, rend le JSON de sa réponse.

    Passe par la passerelle LLM (API, puis CLI en repli) : l'appel est inscrit au
    journal de dépense et s'arrête au plafond mensuel. Un `run` injecté (tests)
    va droit au CLI. `_model` porte le modèle qui a réellement répondu.
    """
    if run is not _REAL_RUN:
        return _extract(_cli_text(prompt, model, timeout, run))
    gw = gateway()
    res = gw.complete(
        prompt, label="market_pulse", tier="sonnet",
        model=model if model != DEFAULT_MODEL else None, timeout=timeout,
        cli=lambda: _cli_text(prompt, model, timeout, subprocess.run,
                              env=gw.cli_env()))
    answer = _extract(res.text)
    answer["_model"] = res.model if res.backend == "api" else model
    return answer


def _cli_text(prompt: str, model: str, timeout: int, run: Callable,
              env: Optional[Dict[str, str]] = None) -> str:
    """Appel du CLI Claude sur l'abonnement, rend le texte de la réponse.

    ⚠️ **Exécuté depuis un dossier VIDE et NEUTRE.** Lancé depuis le dépôt, le
    CLI hérite du `CLAUDE.md` du projet, des hooks et du contexte de session :
    au premier essai réel, il a répondu à propos d'un autre bot du serveur
    (Oracle, Mission Control) au lieu de la synthèse demandée. Un appel de bot
    doit être hermétique — le prompt suffit, le contexte du dépôt le pollue.
    """
    import tempfile
    cmd = [claude_bin(), "-p", "--output-format", "json"]
    if model:
        cmd += ["--model", model]
    extra = {} if env is None else {"env": env}
    with tempfile.TemporaryDirectory(prefix="market-pulse-llm-") as neutral:
        proc = run(cmd, input=prompt, capture_output=True, text=True,
                   timeout=timeout, cwd=neutral, **extra)
    if proc.returncode != 0:
        raise RuntimeError("claude cli rc=%s: %s" % (proc.returncode,
                                                    (proc.stderr or "")[:200]))
    envelope = json.loads(proc.stdout)
    if envelope.get("is_error"):
        raise RuntimeError("claude error: %s" % str(envelope.get("result", ""))[:200])
    return envelope.get("result", "")


def _extract(raw: str) -> Dict[str, Any]:
    start, end = raw.find("{"), raw.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("nessun JSON nella risposta: %s" % raw[:200])
    return json.loads(raw[start:end + 1])


def analyse(briefing: Optional[Dict[str, Any]],
            claude: Optional[Callable[..., Any]] = None,
            model: str = DEFAULT_MODEL,
            lang: Optional[str] = None) -> Dict[str, Any]:
    """Synthèse italienne du briefing, et traduction des titres. Ne lève JAMAIS.

    Rend `{"text", "model", "degraded", "reason", "titles"}`.

    ⚠️ Les deux sorties dégradent **indépendamment** : une synthèse qui dérape
    ne doit pas coûter des titres parfaitement traduits, et l'inverse non plus.
    """
    from .translate import parse_response

    result = {"text": None, "model": model, "degraded": True, "reason": None,
              "titles": {}}
    if not briefing:
        result["reason"] = "nessun briefing da sintetizzare"
        return result

    caller = claude or _claude
    try:
        answer = caller(build_prompt(briefing, lang), model=model)
    except Exception as e:
        # Le LLM est un LUXE : son absence ne doit jamais coûter le briefing.
        result["reason"] = "%s: %s" % (type(e).__name__, e)
        return result

    if isinstance(answer, dict) and answer.get("_model"):
        result["model"] = answer["_model"]

    # La traduction est récupérée AVANT le contrôle de la synthèse : les deux
    # voyagent ensemble mais ne se tiennent pas par la main.
    result["titles"] = parse_response(answer) if lang else {}

    text = answer.get("synthesis") if isinstance(answer, dict) else None
    ok, reason = check_synthesis(text, briefing)
    if not ok:
        result["reason"] = reason
        return result

    result["text"] = text.strip()
    result["degraded"] = False
    return result
