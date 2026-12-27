"""Market Pulse — CLI du moteur.

Usage (depuis market-pulse/, avec le venv du projet) :
    python main.py                    # snapshot marché → out/snapshot.json + résumé
    python main.py --stats            # + stats historiques 1 an → out/history.json
    python main.py --news             # + presse & Reddit      → out/news.json
    python main.py --report           # + rapport italien      → out/report.txt
    python main.py --excel            # + classeur Excel       → out/market_pulse_<date>.xlsx
    python main.py --out /chemin/dir  # répertoire de sortie

Le router backend lance ce module en subprocess DÉTACHÉ (comme le Bond Scanner)
et lit les fichiers produits ; il ne dépend d'aucune sortie console.

Codes de sortie :
    0 → snapshot produit. Des instruments peuvent être en erreur : c'est dans
        snapshot["errors"], ce n'est PAS un échec de run — un marché en panne
        ne doit pas priver le lecteur des dix-neuf autres.
    2 → échec total : aucun marché récupéré (réseau coupé, Yahoo qui bloque).
    3 → temps maximal dépassé : ce qui était déjà écrit reste lisible.

`unfinished.flag` reste dans le dossier d'un run qui n'est pas allé au bout.
"""
import argparse
import datetime
import json
import os
import sys
import threading
import time

from pulse.config import DEFAULT_WATCHLIST, MAX_RUN_S
from pulse.fetcher import YahooChartClient
from pulse.snapshot import build_history_stats, build_snapshot

STATUS_IT = {"open": "APERTO", "closed": "chiuso", "unknown": "?"}

# Posée au départ, retirée à la fin : elle reste quelle que soit la coupure (temps
# maximal, plantage, courant). Le panneau y voit un rapport à refaire.
UNFINISHED_FLAG = "unfinished.flag"


def _fmt_market(m: dict) -> str:
    clock = m["clock"]
    chg = m["change_pct"]
    chg_s = ("%+.2f%%" % chg) if chg is not None else "  n/d "
    gap_s = ""
    if m["gap"] and m["gap_is_today"]:
        gap_s = "  gap oggi %+.2f%%" % m["gap"]["gap_pct"]
    elif m["gap"]:
        gap_s = "  ultimo gap %+.2f%% (%s)" % (m["gap"]["gap_pct"], m["gap"]["date"])
    return "  %-22s %-8s %10s  %s  ore %s%s" % (
        m["label"], STATUS_IT.get(clock["status"], "?"),
        ("%.2f" % m["price"]) if m["price"] is not None else "n/d",
        chg_s, clock["local_time"], gap_s,
    )


def _write_json(path: str, payload) -> None:
    with open(path, "w") as f:
        json.dump(payload, f, indent=1, ensure_ascii=False)


def _step(label, fn):
    """Exécute une étape optionnelle sans faire tomber le run.

    Le snapshot est la valeur principale : si le rapport ou l'Excel échoue, on
    le DIT sur la sortie standard (le router la journalise) et on continue —
    perdre le classeur ne doit pas coûter la photographie du marché. Le
    silence, lui, serait un piège : une étape muette qui ne produit rien
    ressemble à une étape qui a réussi.
    """
    try:
        return fn()
    except Exception as e:
        print("!! %s non produit: %s: %s" % (label, type(e).__name__, e))
        return None


def _memo_fetch():
    """Un flux n'est récupéré qu'UNE fois par run, même s'il sert deux places.

    CNBC figure dans `nyse` ET dans `nasdaq` : sans ce mémo, la même URL partait
    deux fois par run. Les échecs sont mémorisés aussi — réessayer une source
    déjà tombée, c'est marteler quelqu'un qui vient de dire non.
    """
    from pulse.news import _default_fetch
    cache = {}

    def fetch(url):
        if url not in cache:
            try:
                cache[url] = ("ok", _default_fetch(url))
            except Exception as e:      # noqa: BLE001 — rejouée telle quelle
                cache[url] = ("err", e)
        kind, payload = cache[url]
        if kind == "err":
            raise payload
        return payload
    return fetch


# Le cap historique par source pour les TITRES. Le baromètre, lui, veut toute
# la récolte : la requête Reddit ramène déjà 100 posts, en jeter 88 avant de
# les compter reviendrait à mesurer l'opinion sur un échantillon de 12.
SOCIAL_SOURCE_CAP = 6
BUZZ_PER_SOURCE = 100
BUZZ_MAX_ITEMS = 400


def _social_for(venue, opz, now):
    """Les sources sociales de cette place, selon les options cochées.

    ⚠️ Rien de coché ⇒ **aucune requête**. C'est le point qui manquait : les
    quatre options `reddit`/`bluesky`/`x`/`x_account` de prefs.json existaient
    depuis le début mais personne ne les lisait — elles ne faisaient rien.

    On récupère TOUT ce que les requêtes ont déjà ramené (aucun appel réseau
    supplémentaire) : les titres seront tamisés par `_headline_posts`, le
    baromètre a besoin du volume brut.
    """
    from pulse.social import collect_social
    subs = list(venue.reddit_subs) if opz.get("reddit") else []
    queries = list(venue.bluesky_queries) if opz.get("bluesky") else []
    handles = list(opz.get("x_account") or []) if opz.get("x") else []
    if not (subs or queries or handles):
        return None
    return collect_social(subs=subs, queries=queries, handles=handles,
                          now_ts=now, per_source=BUZZ_PER_SOURCE,
                          max_items=BUZZ_MAX_ITEMS)


def _headline_posts(items, limit, per_source=SOCIAL_SOURCE_CAP):
    """Les posts sociaux qui rejoignent les TITRES du briefing.

    ⚠️ **Reddit n'en fait plus partie.** Ce n'est pas un fil d'actualité, c'est
    un capteur d'opinion : ce qui compte n'est pas ce qu'UN post raconte, mais
    le fait qu'un sujet se mette soudainement à être beaucoup plus discuté. Le
    publier comme une dépêche a mis « Fanculo Vanguard, io mi butto su ALLW! »
    sous le nom de la Bourse de Milan. Il alimente désormais `pulse.buzz`.

    Bluesky et X gardent leur place ici : ce sont des comptes qui PUBLIENT de
    l'information, pas des fils de discussion.
    """
    kept, taken = [], {}
    for item in (items or []):
        source = str((item or {}).get("source") or "")
        if source.startswith("Reddit"):
            continue
        if taken.get(source, 0) >= per_source:
            continue
        taken[source] = taken.get(source, 0) + 1
        kept.append(item)
    kept.sort(key=lambda i: i.get("published") or 0, reverse=True)
    return kept[:limit]


def _merge_social(news, social):
    """Presse + social dans un seul lot, sans doublon de titre.

    Le social est un APPOINT : il a son propre budget, plus petit, pour qu'un
    sub bavard ne pousse pas la presse locale hors de la page.
    """
    merged = dict(news)
    seen = {" ".join((i.get("title") or "").lower().split())
            for i in (news.get("items") or [])}
    extra = [i for i in (social.get("items") or [])
             if " ".join((i.get("title") or "").lower().split()) not in seen]
    merged["items"] = list(news.get("items") or []) + extra
    merged["sources_ok"] = list(news.get("sources_ok") or []) + list(social.get("sources_ok") or [])
    merged["sources_failed"] = (list(news.get("sources_failed") or [])
                                + list(social.get("sources_failed") or []))
    merged["filtered_advice"] = (news.get("filtered_advice") or 0) + (social.get("filtered_advice") or 0)
    merged["filtered_offtopic"] = (news.get("filtered_offtopic") or 0) + (social.get("filtered_offtopic") or 0)
    merged["alarms"] = list(news.get("alarms") or []) + list(social.get("alarms") or [])
    return merged


def _briefings(args, snap, now):
    """Un briefing par borsa choisie — le cœur de la phase D.

    Piloté par prefs.json : quelles bourses, quels titres suivis, quelles
    sources sociales, synthèse ou pas, quaderno ou pas.
    """
    from pulse import buzz as _buzz
    from pulse import prefs as _prefs
    from pulse.agenda import collect_agenda, for_venue
    from pulse.analyst import analyse
    from pulse.briefing import build_briefing
    from pulse.discover import discover
    from pulse.resolve import make_resolver
    from pulse.exchanges import opening_groups, run_plan
    from pulse.news import collect_news
    from pulse.translate import apply as translate_apply
    from pulse.vault import write_note

    conf, warnings = _prefs.load(args.prefs)
    # ⚠️ discover() rend une liste VIDE sans résolveur : l'oublier ici rendait
    # l'option « scoperte » silencieusement inopérante (bug vécu).
    resolver = make_resolver()
    for w in warnings:
        print("   ! prefs : %s" % w)
    opz = conf["opzioni"]
    # Toutes les places sont COLLECTÉES ; seules les cochées sont ANALYSÉES.
    # La collecte coûte du réseau, l'analyse coûte des jetons — deux robinets
    # différents, un seul est cher.
    only = None
    if args.borse:
        # Le planificateur ne demande QUE la place qui ouvre : sans ce filtre,
        # chaque ouverture repasserait sur les neuf autres.
        only = [x.strip() for x in str(args.borse).split(",") if x.strip()]
    plan = run_plan(conf["borse"], only=only)
    if not plan:
        print("   ! --borse %r ne correspond à aucune borsa connue" % args.borse)
    venues = [v for v, _a in plan]
    analysed = [v for v, a in plan if a]
    groups = opening_groups(analysed)
    print("   %d borse raccolte, %d analizzate -> %d aperture distinte"
          % (len(venues), len(analysed), len(groups)))

    # Un seul fetch mémorisé pour tout le run, et l'agenda des banques centrales
    # une seule fois : les sources sont les mêmes pour toutes les places.
    fetch = _memo_fetch()
    agenda = collect_agenda(now, fetch=fetch)
    for bad in agenda["sources_failed"]:
        print("   ! agenda %s : %s" % (bad["source"], bad["error"]))
    print("   agenda : %d appuntamenti entro %d giorni (%s)"
          % (len(agenda["events"]), int(agenda["horizon_h"] / 24),
             ", ".join(agenda["sources_ok"]) or "nessuna fonte"))

    social_budget = max(2, int(opz["max_notizie"]) // 3)

    # ⚠️ DEUX temps, et c'est structurel : le baromètre d'opinion se calcule sur
    # TOUT ce que le run a récolté, il doit donc être prêt AVANT qu'on assemble
    # le premier briefing. Le calculer place par place ferait trois mesures
    # partielles au lieu d'une.
    buzz_pool = {}          # titre normalisé -> post, dédoublonné sur le run
    gathered = []
    for venue, do_analyse in plan:
        # La presse LOCALE de la place, plus les sources sociales si activées.
        feeds = list(venue.feeds)
        news = collect_news(fetch=fetch, feeds=feeds, max_items=opz["max_notizie"])
        social = _social_for(venue, opz, now)
        social_n = 0
        if social:
            for item in (social["items"] or []):
                key = " ".join(str(item.get("title") or "").lower().split())
                if key:
                    buzz_pool.setdefault(key, item)
            headlines = _headline_posts(social["items"], social_budget)
            social_n = len(headlines)
            news = _merge_social(news, dict(social, items=headlines))
            for alarm in social["alarms"]:
                # Surfacée fort : une source qui a changé de format rendrait un
                # briefing vide qui a l'air normal.
                print("!! ALLARME source : %s" % alarm)

        followed = _followed_quotes(conf["titoli"].get(venue.id) or [], now)
        # ⚠️ La découverte tourne sur la PRESSE seulement. Mesuré au premier run
        # réel : les posts sociaux ont fait « découvrir » NEXT (extrait de
        # « NIKKEI NEWS NEXT ») et 9TO.F. Une dépêche est de la prose éditée, un
        # post est une soupe de hashtags — et la règle anti-homonyme s'appuie
        # justement sur la langue de la dépêche.
        press = [i for i in (news.get("items") or [])
                 if not str(i.get("source") or "").startswith(("Reddit", "Bluesky", "X @"))]
        # La découverte de nouveaux titres est un travail DÉRIVÉ, et le plus
        # coûteux en requêtes (une résolution Yahoo par nom trouvé). Proposer
        # des titres à suivre sur une place qu'il ne suit pas n'aurait de toute
        # façon aucun sens : elle suit la même règle que l'analyse.
        found = discover(press,
                         followed=tuple(f["symbol"] for f in followed),
                         resolve=resolver) if (opz["scoperte"] and do_analyse) else []
        gathered.append((venue, do_analyse, news, followed, found, social_n))

    # UNE agrégation, UNE écriture du journal pour tout le run : trois briefings
    # ne doivent pas tripler les compteurs de la journée.
    today = _buzz.day_key(now)
    opinions = _buzz.aggregate(list(buzz_pool.values()))
    history = _buzz.record_day(args.buzz_history, today, opinions)
    surges = _buzz.detect_surge(opinions, history, today)
    print("   opinione : %d post, %d argomenti, %d insoliti oggi"
          % (len(buzz_pool), len(opinions),
             len([s for s in surges if s.get("topic")])))

    out = {}
    for venue, do_analyse, news, followed, found, social_n in gathered:
        brief = build_briefing(exchange=venue, snapshot=snap, news=news,
                               agenda=for_venue(agenda["events"], venue.id),
                               followed=followed, discovered=found,
                               buzz=surges, now_ts=now)

        # ⚠️ La traduction se demande APRÈS l'assemblage : c'est `build_briefing`
        # qui reclasse les news (les faits d'abord), donc c'est seulement ici que
        # les INDEX correspondent à ce que le lecteur verra. Traduire la liste de
        # collecte donnerait les bonnes phrases sur les mauvais titres.
        lingua = opz.get("lingua") or "it"
        if not do_analyse:
            # ⚠️ Le LLM n'est PAS appelé du tout : c'est là qu'est l'économie.
            # Les faits sortent quand même, et l'écran dit pourquoi il n'y a ni
            # synthèse ni traduction — une section muette se lirait « rien à
            # dire », ce qui serait faux.
            analysis = {"text": None, "model": None, "degraded": True,
                        "titles": {}, "reason": "borsa non selezionata: "
                        "solo i fatti, nessuna analisi"}
        elif not opz["sintesi"]:
            analysis = {"text": None, "model": None, "degraded": True,
                        "titles": {},
                        "reason": "sintesi disattivata nelle preferenze"}
        else:
            analysis = analyse(brief, lang=lingua)
        items, tstats = translate_apply(brief["news"]["items"],
                                        analysis.get("titles") or {}, lingua)
        brief["news"]["items"] = items
        brief["news"]["lingua"] = lingua
        brief["news"]["translated"] = tstats["translated"]
        brief["news"]["untranslated"] = tstats["untranslated"]
        # Un conseil d'achat qui ne se révélait qu'une fois traduit compte dans
        # le même compteur de transparence que les autres.
        brief["news"]["filtered_advice"] += tstats["dropped_advice"]
        brief["analysis"] = analysis
        # L'écran doit pouvoir distinguer « pas analysée » de « analyse ratée ».
        brief["selected"] = bool(do_analyse)

        if opz["quaderno"]:
            note = write_note(args.vault, brief, analysis, now)
            if note:
                print("   -> quaderno : %s" % os.path.basename(note))

        out[venue.id] = brief
        idx = brief.get("index") or {}
        print("   %-16s %-22s %s | notizie %d (social %d, tradotte %d/%d) | "
              "agenda %d | sintesi %s"
              % (venue.id, idx.get("label") or "n/d",
                 ("%+.2f%%" % idx["change_pct"]) if idx.get("change_pct") is not None else "n/d",
                 len(brief["news"]["items"]), social_n,
                 tstats["translated"], tstats["translated"] + tstats["untranslated"],
                 len(brief["agenda"]),
                 ("si" if not analysis["degraded"] else
                  ("no" if do_analyse else "-- non selezionata"))))

    _write_json(os.path.join(args.out, "briefings.json"), out)
    print("-> %s (%d briefing)" % (os.path.join(args.out, "briefings.json"), len(out)))
    return out


def _followed_quotes(symbols, now):
    """Les titres suivis, avec leur cours du moment."""
    from pulse.quotes import parse_chart
    client = YahooChartClient()
    out = []
    for sym in symbols:
        try:
            md = parse_chart(client.get_chart(sym, "10d"))
            prev = next((k.close for k in reversed(md.candles[:-1]) if k.close), None)
            chg = round((md.price - prev) / prev * 100.0, 2) if (md.price and prev) else None
            out.append({"symbol": sym, "label": md.name or sym, "price": md.price,
                        "change_pct": chg, "currency": md.currency})
        except Exception as e:
            out.append({"symbol": sym, "label": sym, "price": None,
                        "change_pct": None, "error": "%s" % type(e).__name__})
    return out


def _parser():
    """La ligne de commande, dans une fonction à part pour qu'un test puisse
    construire EXACTEMENT les mêmes options que le planificateur — un argument
    qui n'existe que dans le test ne prouve rien du câblage réel."""
    ap = argparse.ArgumentParser(description="Market Pulse - snapshot dei mercati")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "out"))
    ap.add_argument("--stats", action="store_true",
                    help="calcola anche le statistiche storiche (1 anno)")
    ap.add_argument("--news", action="store_true",
                    help="raccoglie i titoli di stampa e Reddit")
    ap.add_argument("--report", action="store_true",
                    help="scrive il rapporto in italiano (report.txt)")
    ap.add_argument("--excel", action="store_true", help="scrive il file Excel")
    ap.add_argument("--briefings", action="store_true",
                    help="un briefing per ogni borsa scelta in prefs.json")
    ap.add_argument("--prefs", default=None, help="percorso di prefs.json")
    ap.add_argument("--borse", default=None,
                    help="limita i briefing a queste borse (id separati da virgola) — "
                         "usato dal pianificatore: all'apertura di una piazza si "
                         "rigenera solo il suo briefing")
    ap.add_argument("--vault", default=None,
                    help="radice del quaderno Obsidian (default ~/market-vault)")
    ap.add_argument("--buzz-history", dest="buzz_history", default=None,
                    help="giornale del barometro d'opinione "
                         "(default data/market_pulse/buzz_history.json)")
    ap.add_argument("--range", dest="range_", default="10d")
    return ap


def main(argv=None) -> int:
    args = _parser().parse_args(argv)

    os.makedirs(args.out, exist_ok=True)
    flag = os.path.join(args.out, UNFINISHED_FLAG)
    open(flag, "w").close()
    code = _run(args)
    os.remove(flag)
    return code


def _run(args) -> int:
    client = YahooChartClient()
    now = int(time.time())

    snap = build_snapshot(lambda s: client.get_chart(s, args.range_), DEFAULT_WATCHLIST, now)
    snap_path = os.path.join(args.out, "snapshot.json")

    print("=== MARKET PULSE — %s mercati, %s errori ===" % (len(snap["markets"]), len(snap["errors"])))
    for region in ("europe", "usa", "asia", "global"):
        rows = [m for m in snap["markets"] if m["region"] == region]
        if not rows:
            continue
        print("[%s]" % region.upper())
        for m in rows:
            print(_fmt_market(m))
    for err in snap["errors"]:
        print("  ERRORE %s: %s" % (err["symbol"], err["error"]))

    if not snap["markets"]:
        # Rien n'est écrit : le panel prendrait un relevé vide pour une réussite
        # et l'afficherait à la place du dernier bon.
        print("!! nessun mercato recuperato — run fallito")
        return 2
    _write_json(snap_path, snap)
    print("-> %s" % snap_path)

    hist = None
    if args.stats or args.report or args.excel:
        # Les stats alimentent aussi le rapport et l'Excel : on les calcule dès
        # qu'un consommateur les veut. C'est un SECOND passage réseau complet
        # (le plus fragile des trois) → jamais bloquant.
        def _hist():
            path = os.path.join(args.out, "history.json")
            h = build_history_stats(lambda s, r="1y": client.get_chart(s, r), DEFAULT_WATCHLIST)
            _write_json(path, h)
            print("-> %s (statistiche storiche)" % path)
            return h
        hist = _step("statistiche storiche", _hist)

    news = None
    if args.news:
        def _news():
            from pulse.news import collect_news
            path = os.path.join(args.out, "news.json")
            n = collect_news()
            _write_json(path, n)
            print("-> %s (%s titoli, %s fonti ok)" % (
                path, len(n.get("items") or []), len(n.get("sources_ok") or [])))
            return n
        news = _step("notizie", _news)

    if args.report:
        def _report():
            from pulse.report import build_report
            path = os.path.join(args.out, "report.txt")
            with open(path, "w") as f:
                f.write(build_report(snap, history=hist, news=news, now_ts=now))
            print("-> %s (rapporto)" % path)
            return path
        _step("rapporto", _report)

    if args.briefings:
        _step("briefing per borsa", lambda: _briefings(args, snap, now))

    if args.excel:
        def _excel():
            from pulse.excel_out import write_workbook
            day = datetime.datetime.fromtimestamp(now).strftime("%Y-%m-%d")
            path = os.path.join(args.out, "market_pulse_%s.xlsx" % day)
            write_workbook(path, snap, history=hist, news=news)
            print("-> %s (Excel)" % path)
            return path
        _step("Excel", _excel)

    return 0


def _limit_run(seconds):
    """Termine le process au bout de `seconds`, où qu'il soit bloqué."""
    def stop():
        print("!! tempo massimo superato (%d min) — run interrotto" % (seconds // 60),
              flush=True)
        os._exit(3)
    timer = threading.Timer(seconds, stop)
    timer.daemon = True         # ne retient pas un run qui finit à l'heure
    timer.start()


if __name__ == "__main__":
    _limit_run(MAX_RUN_S)
    sys.exit(main())
