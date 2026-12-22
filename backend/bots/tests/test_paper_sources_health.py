"""Santé des sources de la veille — 100 % hors ligne, aucun envoi réel."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from backend.bots.paper import (convergence, graph, newswatch, radar,
                                sources_health as sh, store, whales)
from backend.bots.tests.test_paper_newswatch import (  # noqa: F401 — fixtures
    CFG, _FetchQueue, _isolate_data_dir, _no_side_channels, _XPacer, _run)

NOW = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
RSS = '<rss version="2.0"><channel>%s</channel></rss>'


class _Spy(object):
    def __init__(self, ok=True):
        self.ok, self.texts = ok, []

    def __call__(self, text, cfg=None):
        self.texts.append(text)
        return self.ok


def _pass(hours, ok, spy, key="x", cause="page sans post"):
    watch = sh.Observer(NOW + timedelta(hours=hours))
    watch.note(key, ok, cause)
    watch.flush(spy, CFG)
    return watch


def _kill(key="x", spy=None):
    """Une source tombée depuis 24 h au moment ``NOW + 24 h``."""
    spy = spy or _Spy()
    for hours in (0, 8, 16, 24):
        _pass(hours, False, spy, key)
    return spy


# --- le registre ------------------------------------------------------------ #

def test_une_panne_s_annonce_une_fois_et_son_retour_une_fois():
    spy = _Spy()
    for hours in (0, 8, 16, 23.9):
        _pass(hours, False, spy)
    assert spy.texts == [] and sh.down() == []
    for hours in (24, 30, 36, 90):
        _pass(hours, False, spy)
    assert len(spy.texts) == 1
    assert "Source X en panne depuis le 22/12/2026" in spy.texts[0]
    assert "page sans post" in spy.texts[0]
    for hours in (96, 97):
        _pass(hours, True, spy)
    assert len(spy.texts) == 2 and "Source X de retour" in spy.texts[1]
    assert sh.down() == []


def test_deux_echecs_espaces_par_une_machine_eteinte_ne_sont_pas_une_panne():
    spy = _Spy()
    _pass(0, True, spy)
    _pass(1, False, spy)
    _pass(60, False, spy)
    assert spy.texts == [] and sh.down() == []


def test_un_telegram_refuse_est_retente_au_passage_suivant():
    _kill(spy=_Spy(ok=False))
    spy = _Spy()
    _pass(30, False, spy)
    _pass(36, False, spy)
    assert len(spy.texts) == 1


def test_un_succes_dans_le_passage_suffit():
    watch = sh.Observer(NOW)
    for ok in (False, True, False):
        watch.note("x", ok, "HTTP 403")
    assert watch.failed() == []


def test_un_etat_corrompu_ne_casse_rien():
    (store.DATA_DIR / sh.STATE_NAME).write_text("{pas du json")
    _pass(0, False, _Spy())
    row = json.loads((store.DATA_DIR / sh.STATE_NAME).read_text())["sources"]["x"]
    assert row["fails"] == 1 and row.get("last_success") is None
    assert row["last_error"] == "page sans post"


def test_le_fichier_n_est_pas_un_compte():
    _pass(0, True, _Spy())
    assert newswatch._discover_portfolios() == []
    assert radar._users_with_portfolio() == []


@pytest.mark.parametrize("raw, valid", [
    (RSS % "", True), ('<feed xmlns="http://www.w3.org/2005/Atom"/>', True),
    ("<html><body>connecte-toi</body></html>", False), ("", False), (None, False)])
def test_un_flux_vide_mais_bien_forme_est_un_succes(raw, valid):
    assert sh.feed_is_valid(raw) is valid


def test_une_recherche_bluesky_sans_resultat_est_un_succes():
    assert sh.bluesky_is_valid(b'{"posts": []}')
    assert not sh.bluesky_is_valid(b'{"error": "x"}')
    assert not sh.bluesky_is_valid("<html/>")


# --- le guetteur ------------------------------------------------------------ #

def _cycle(hours, spy, **kw):
    fetch = kw.pop("fetch", None) or _FetchQueue()
    state = newswatch._load_global_seen()
    state.update(x_cycle=0, reddit_cycle=0, bsky_cycle=0)
    newswatch._save_global_seen(state)
    return _run(fetch, spy, now=NOW + timedelta(hours=hours), mode="calme",
                x_pacer=_XPacer(), **kw)


def test_x_en_panne_est_espace_et_ne_reveille_plus_le_navigateur(monkeypatch):
    monkeypatch.setattr(newswatch, "load_x_accounts", lambda: ["a", "b"])
    light, heavy, spy = [], [], _Spy()
    posts = []
    kw = dict(x_fetch=lambda h: light.append(h) or "<html/>",
              x_stealth=lambda h: heavy.append(h) or "<html/>",
              x_parse=lambda page, handle: list(posts))
    for hours in (0, 8, 16, 24):
        _cycle(hours, spy, **kw)
    assert len(spy.texts) == 1 and heavy
    del light[:], heavy[:]

    _cycle(25, spy, **kw)
    _cycle(29.9, spy, **kw)
    assert light == []                            # espacé
    _cycle(30, spy, **kw)
    assert light == ["a", "b"] and heavy == []    # essai léger seulement

    posts.append({"title": "Tariffs on cars", "url": "https://x.com/a",
                  "published": None})
    _cycle(36, spy, **kw)
    _cycle(36.2, spy, **kw)
    assert len(light) == 6                        # cadence normale retrouvée
    assert len(spy.texts) == 2 and "de retour" in spy.texts[1]


def test_reddit_une_page_sans_post_est_un_echec_et_chaque_groupe_est_suivi(
        monkeypatch):
    monkeypatch.setattr(newswatch, "_reddit_url", lambda subs=None: "+".join(subs))
    asked, spy = [], _Spy()

    def fetch(url):
        asked.append(url)
        if url.startswith("wallstreetbets"):
            raise RuntimeError("Reddit HTTP 403")
        return b"ok"

    def parse(raw):
        return [{"title": "rien de special", "url": "https://r/1"}]

    for step in range(8):                         # groupes en alternance
        _cycle(step * 4, spy, reddit_fetch=fetch, reddit_parse=parse)
    assert [r["label"] for r in sh.down()] == ["Reddit (r/wallstreetbets…)"]
    assert sh.down()[0]["error"] == "HTTP 403"
    del asked[:]
    _cycle(33, spy, reddit_fetch=fetch, reddit_parse=parse)   # dernier essai il y a 9 h
    _cycle(34, spy, reddit_fetch=fetch, reddit_parse=parse)
    _cycle(35, spy, reddit_fetch=fetch, reddit_parse=parse)   # pause
    _cycle(36, spy, reddit_fetch=fetch, reddit_parse=parse)
    assert sum(u.startswith("wallstreetbets") for u in asked) == 1
    assert sum(not u.startswith("wallstreetbets") for u in asked) == 2


def test_reddit_vide_est_un_echec(monkeypatch):
    monkeypatch.setattr(newswatch, "_reddit_url", lambda subs=None: "u")
    _cycle(0, _Spy(), reddit_fetch=lambda u: b"<feed/>", reddit_parse=lambda r: [])
    row = sh._load()[sh.reddit_key(newswatch.REDDIT_CORE)]
    assert row["fails"] == 1


def test_un_flux_rss_mort_est_suivi_puis_espace():
    calls, spy = [], _Spy()

    def fetch(url):
        calls.append(url)
        if "decrypt.co" in url:
            raise RuntimeError("RSS HTTP 503 pour https://decrypt.co/feed")
        return RSS % ""                           # calme, donc sain

    for hours in (0, 8, 16, 24, 25):
        newswatch.run_once(now=NOW + timedelta(hours=hours), fetch=fetch,
                           notifier=spy, tg_cfg=CFG, sleep=lambda s: None)
    assert [(r["key"], r["error"]) for r in sh.down()] == [("decrypt.co", "HTTP 503")]
    assert sum("decrypt.co" in u for u in calls) == 4
    assert len(spy.texts) == 1


# --- absence de données ≠ absence de signal ---------------------------------- #

def _mentions(symbol, hours, count):
    state = newswatch._load_global_seen()
    state["reddit_trends"].setdefault(symbol, []).extend(
        [(NOW + timedelta(hours=hours)).isoformat()] * count)
    newswatch._save_global_seen(state)


def test_apres_une_reprise_la_veille_est_un_trou_pas_un_calme():
    key = sh.reddit_key(newswatch.REDDIT_CORE)
    _kill(key)
    _pass(30, True, _Spy(), key)
    _mentions("NVDA", 31, 40)
    trends = newswatch.recent_trends(NOW + timedelta(hours=32))
    assert trends == {"NVDA": {"count": 40, "prev": None}}
    assert convergence._crowd_items(trends, {"NVDA"}) == []
    assert graph._trend_node(*graph._trend_rows(trends)[0])["meta"]["prev"] is None
    for hours in range(31, 80, 8):
        _pass(hours, True, _Spy(), key)
    _mentions("AMD", 78, 40)
    later = newswatch.recent_trends(NOW + timedelta(hours=79))
    assert later["AMD"]["prev"] == 0             # vraie veille calme
    assert convergence._crowd_items(later, {"AMD"})


def test_sans_historique_de_sante_les_tendances_restent_comparables():
    _mentions("NVDA", 0, 9)
    assert newswatch.recent_trends(NOW)["NVDA"] == {"count": 9, "prev": 0}


def test_les_prompts_disent_la_panne():
    _kill()
    notes = sh.down_notes()
    assert notes == ["X (depuis le 22/12/2026)"]
    for prompt in (
            radar.build_prompt([], [], [], [], {}, "2026-12-22", missing=notes),
            convergence.build_digest_prompt({}, [], {}, [], "2026-12-22",
                                            sources_down=notes)):
        assert "SOURCES SANS DONNÉES" in prompt and notes[0] in prompt
    assert "SOURCES SANS DONNÉES" not in radar.build_prompt(
        [], [], [], [], {}, "2026-12-22")


# --- radar, SEC, TradingView -------------------------------------------------- #

def test_le_radar_note_ses_sources_et_saute_celles_en_panne():
    _kill(sh.RADAR_X)
    urls = []

    def fetch(url):
        urls.append(url)
        if "reddit" in url:
            raise RuntimeError("HTTP 429")
        return '{"posts": []}'

    watch = sh.Observer(NOW + timedelta(hours=25))
    radar._collect_social(fetch, lambda s: None, health=watch)
    assert not any("x.com" in u for u in urls)
    assert watch.failed() == [sh.RADAR_REDDIT]    # Bluesky vide mais valide


def test_edgar_en_panne_est_espace(monkeypatch):
    monkeypatch.setattr(whales, "DATA_DIR", store.DATA_DIR)
    monkeypatch.setattr(whales, "own_anchors", lambda: [])
    calls, spy = [], _Spy()

    def dead(cik, client=None, pacer=None):
        calls.append(cik)
        raise RuntimeError("HTTP 503")

    monkeypatch.setattr(whales, "fetch_submissions", dead)
    for hours in (0, 8, 16, 24, 25):
        whales.check_new_filings(now=NOW + timedelta(hours=hours), notifier=spy,
                                 tg_cfg=CFG, warm=False, agenda=lambda **kw: [],
                                 converge=lambda **kw: {}, sleep=lambda s: None)
    assert len(calls) == 4 * len(whales.MANAGERS)
    assert [r["label"] for r in sh.down()] == ["SEC EDGAR"]
    assert len(spy.texts) == 1


def test_un_symbole_inconnu_de_tradingview_n_est_pas_une_panne():
    class _Resp(object):
        def __init__(self, status):
            self.status_code = status

        def json(self):
            return {"items": []}

    class _Client(object):
        def get(self, url, headers=None):
            return _Resp(status)

    watch = sh.Observer(NOW)
    status = 422
    watch.watch_client(_Client()).get("https://news.tradingview.com/a")
    assert watch._seen == {}
    status = 200
    watch.watch_client(_Client()).get("https://news.tradingview.com/a")
    assert watch.failed() == [] and watch._seen


# --- API ---------------------------------------------------------------------- #

def test_l_api_et_les_contextes_du_coach_disent_la_panne(tmp_path, monkeypatch):
    from backend.bots import paper_router as pr
    from backend.bots.tests.test_paper_router import make_client
    client = make_client(tmp_path, monkeypatch)[0]
    assert client.get("/api/paper/sources").json() == {"down": []}
    assert "sources_en_panne" not in pr._with_sources_down({})
    _kill()
    row = client.get("/api/paper/sources").json()["down"][0]
    assert (row["label"], row["since"][:10]) == ("X", "2026-12-22")
    context = pr._coach_pass_context(pr._ensure_coach_account(), pr._now_iso())
    assert "sources_en_panne" in context
    assert "X (depuis le 22/12/2026)" in pr._with_sources_down({})["sources_en_panne"]
