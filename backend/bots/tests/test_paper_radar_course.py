"""Radar : ``radar.json`` partagé entre un passage long et les idées du coach.

Le passage dure plusieurs minutes (bougies, modèle) ; une idée enregistrée
pendant ce temps ne doit être ni perdue, ni doublée, ni retardée.
"""
import json
import subprocess
import sys
import threading
from datetime import timedelta

import pytest
from fastapi import HTTPException

from backend.bots import paper_router
from backend.bots.paper import radar, store
from backend.bots.tests.test_paper_radar import (  # noqa: F401 — fixtures
    NOW, _candles, _hyp, _isolate_data_dir, _llm, _no_convergence, _no_social,
    _no_telegram_channel, alice, sources)

EVENT = {"at": NOW.isoformat(), "symbol": "NESN.SW", "title": "Un fait"}


def _payload():
    return json.dumps({"hypotheses": [{"thesis": "idée du radar", "chain": ["a", "b"],
                                       "tickers": ["NESN.SW"], "direction": "up",
                                       "horizon_days": 7}]})


def _hausse(*args):
    """Bougies de la naissance de ``_hyp()`` à aujourd'hui : 100 -> 110."""
    return _candles(NOW - timedelta(days=11), [100 + i for i in range(11)])


def _zeros(**over):
    return dict({"hits": 0, "misses": 0, "unclear": 0, "unmeasurable": 0}, **over)


def _coach(ticker="ROG.SW"):
    """Le coach enregistre une idée depuis SON fil, avec un délai : s'il devait
    attendre le passage du radar, le test échouerait au lieu de se figer."""
    out = []
    worker = threading.Thread(daemon=True, target=lambda: out.extend(
        paper_router._register_radar_ideas(
            [{"ticker": ticker, "thesis": "idée " + ticker}], NOW.isoformat())))
    worker.start()
    worker.join(5)
    assert not worker.is_alive(), "le coach attend la fin du passage"
    return out


def _tickers():
    return sorted(t for h in radar.load_state()["hypotheses"] for t in h["tickers"])


def test_idee_du_coach_pendant_l_appel_au_modele(sources, alice):
    sources.events = [EVENT]
    radar.save_state({"hypotheses": [_hyp(tickers=["AAA"])], "stats": _zeros()})

    def llm(prompt):
        assert _coach()[0]["tracked"] is True
        return _payload()

    counters = radar.run_once(now=NOW, llm=llm, tg_cfg={},
                              fetch_candles=_hausse)
    assert counters["generated"] == 1
    state = radar.load_state()
    assert len(state["hypotheses"]) == 3
    assert _tickers().count("ROG.SW") == 1
    # Le verdict et sa note, acquis avant l'appel, sont toujours là.
    assert sum(state["stats"].values()) == 1
    assert "pending_notes" not in state
    assert store.read_note("alice", radar.NOTE_NAME)


def test_idee_du_coach_pendant_les_telechargements(sources, alice):
    radar.save_state({"hypotheses": [_hyp(tickers=["AAA"])], "stats": _zeros()})
    seen = []

    def fetch(*args):
        if not seen:
            seen.append(_coach())
        return _hausse()

    radar.run_once(now=NOW, llm=_llm("{}"), tg_cfg={}, fetch_candles=fetch)
    assert seen[0][0]["tracked"] is True
    assert _tickers() == ["AAA", "ROG.SW"]


def test_idee_du_coach_pendant_l_ecriture_des_notes(sources, alice, monkeypatch):
    radar.save_state({"hypotheses": [_hyp(tickers=["AAA"])], "stats": _zeros()})
    real, seen = store.append_note, []

    def append(*args, **kwargs):
        seen.append(_coach())
        return real(*args, **kwargs)
    monkeypatch.setattr(store, "append_note", append)
    radar.run_once(now=NOW, llm=_llm("{}"), tg_cfg={},
                   fetch_candles=_hausse)
    assert len(seen) == 1
    assert _tickers() == ["AAA", "ROG.SW"]
    assert "pending_notes" not in radar.load_state()


def test_une_hypothese_sans_identifiant_n_est_pas_doublee(sources, alice):
    vieille = _hyp(tickers=["AAA"])
    vieille.pop("id")
    radar.save_state({"hypotheses": [vieille], "stats": _zeros()})
    radar.run_once(now=NOW, llm=_llm("{}"), tg_cfg={},
                   fetch_candles=_hausse)
    assert _tickers() == ["AAA"]


def test_file_remplie_pendant_le_passage_depassement_borne(sources, alice):
    sources.events = [EVENT]
    frais = NOW.isoformat()
    radar.save_state({"hypotheses": [
        _hyp(id="h%d" % i, created_at=frais, tickers=["T%d" % i])
        for i in range(radar.MAX_OPEN - 1)], "stats": _zeros()})

    def llm(prompt):
        assert _coach("P1")[0]["tracked"] is True
        assert _coach("P2")[0]["tracked"] is False      # file pleine : annoncé
        return _payload()

    radar.run_once(now=NOW, llm=llm, tg_cfg={}, fetch_candles=lambda *a: [])
    ouvertes = [h for h in radar.load_state()["hypotheses"] if h["status"] == "open"]
    assert radar.MAX_OPEN < len(ouvertes) <= radar.MAX_OPEN + radar.MAX_PER_RUN
    assert _coach("P3")[0]["tracked"] is False


def test_un_seul_passage_a_la_fois(sources, alice):
    sources.events = [EVENT]
    seconds = []

    def llm(prompt):
        seconds.append(radar.run_once(
            now=NOW, llm=lambda p: pytest.fail("second appel payant"), tg_cfg={},
            fetch_candles=lambda *a: []))
        with pytest.raises(HTTPException) as refus:
            paper_router.paper_radar_run(current_user=None)
        assert refus.value.status_code == 409
        return _payload()

    premier = radar.run_once(now=NOW, llm=llm, tg_cfg={}, fetch_candles=lambda *a: [])
    assert seconds[0]["busy"] is True and seconds[0]["generated"] == 0
    assert premier["generated"] == 1 and "busy" not in premier
    assert len(radar.load_state()["hypotheses"]) == 1


def test_le_passage_d_un_autre_processus_compte_aussi(tmp_path, sources, alice):
    pytest.importorskip("fcntl")
    code = ("import fcntl, os, sys\n"
            "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)\n"
            "fcntl.flock(fd, fcntl.LOCK_EX)\n"
            "print('ok', flush=True)\n"
            "sys.stdin.read()\n")
    autre = subprocess.Popen(
        [sys.executable, "-c", code, str(tmp_path / radar.RUN_LOCK_NAME)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        assert autre.stdout.readline().strip() == b"ok"
        assert radar.run_once(now=NOW, llm=_llm("{}"), tg_cfg={},
                              fetch_candles=lambda *a: [])["busy"] is True
    finally:
        autre.communicate()
    # Processus terminé (ou tué) : le verrou tombe avec lui.
    assert "busy" not in radar.run_once(now=NOW, llm=_llm("{}"), tg_cfg={},
                                        fetch_candles=lambda *a: [])


def test_la_cotation_se_fait_hors_verrou(monkeypatch):
    libres = []

    def is_quoted(symbol):
        def essai():
            with radar.state_lock():
                libres.append(symbol)
        worker = threading.Thread(target=essai, daemon=True)
        worker.start()
        worker.join(5)
        return False
    monkeypatch.setattr(radar, "_default_is_quoted", is_quoted)
    assert _coach("SAP.TO")[0]["tracked"] is True
    assert libres == ["SAP.TO"]
    assert radar.load_state()["hypotheses"][0]["unquoted"] == ["SAP.TO"]


def test_ancien_fichier_lu_sans_migration():
    radar.state_path().write_text(json.dumps(
        {"hypotheses": [_hyp()], "stats": {"hits": 2, "misses": 1, "unclear": 0}}),
        encoding="utf-8")
    assert _coach()[0]["tracked"] is True
    state = radar.load_state()
    assert len(state["hypotheses"]) == 2 and state["stats"]["hits"] == 2
