# -*- coding: utf-8 -*-
"""``tools/coach_medic.py`` — le plafond de sessions tient quoi qu'il arrive.

Aucune session réelle : ``popen``, ``git`` et Telegram sont des doubles, et le
seul vrai processus lancé est un ``sleep``.
"""
import importlib.util
import json
import subprocess
import time
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "coach_medic.py"
_spec = importlib.util.spec_from_file_location("coach_medic_plafond", str(SCRIPT))
medic = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(medic)

MIDI = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)


class CronTue(BaseException):
    """Le cron disparaît (redémarrage de nuit, mémoire) : rien ne la rattrape."""


def _git(cmd, **kw):
    return types.SimpleNamespace(returncode=0, stdout="abc\n", stderr="")


def _passe(tmp_path, popen, now, journal="", sent=None):
    ledger = tmp_path / "ledger.json"
    ledger.write_text(json.dumps([
        {"ts": "2026-12-26T1%d:00:00" % i, "accepted": False, "action": "pass",
         "reason": "llm_failed"} for i in range(2)]), encoding="utf-8")
    (tmp_path / "travail" / ".git").mkdir(parents=True, exist_ok=True)
    return medic.run_medic(
        now=now, disabled_path=tmp_path / "non", ledger_path=ledger,
        coach_state_path=tmp_path / "a", newswatch_state_path=tmp_path / "b",
        journal_fetch=lambda: journal, state_path=tmp_path / "etat.json",
        telegram_cfg={}, notifier=lambda texte, cfg: (sent if sent is not None else []).append(texte),
        popen=popen, claude_bin="/bin/false", git_run=_git, runs_dir=tmp_path / "runs",
        weekly_check=lambda n, h: None, work_dir=tmp_path / "travail",
        oauth_env_path=tmp_path / "c", lock_path=tmp_path / "verrou")


def _sessions(tmp_path):
    return medic.load_medic_state(tmp_path / "etat.json")["sessions"]


def _popen(lancees, wait):
    def _make(cmd, **kw):
        lancees.append(cmd)
        return types.SimpleNamespace(wait=wait)
    return _make


def _traceback(nom):
    return ('Traceback (most recent call last):\n'
            '  File "backend/bots/paper/%s.py", line 1, in f\n%s: panne\n' % (nom, nom))


def test_cron_tue_pendant_la_session_le_plafond_tient(tmp_path):
    def tue():
        raise CronTue()
    lancees = []
    for i in range(6):
        try:
            # Une panne de plus à chaque passage : seul le plafond peut arrêter.
            _passe(tmp_path, _popen(lancees, tue), MIDI + timedelta(minutes=30 * i),
                   journal=_traceback("Erreur%d" % i))
        except CronTue:
            pass
    assert len(lancees) == medic.DAILY_CAP
    assert [s["outcome"] for s in _sessions(tmp_path)] == ["started"] * medic.DAILY_CAP


def test_une_session_qui_ne_demarre_pas_compte_quand_meme(tmp_path):
    essais, sent = [], []

    def absent(cmd, **kw):
        essais.append(cmd)
        raise FileNotFoundError(2, "No such file or directory", "bash")
    for i in range(6):
        try:
            _passe(tmp_path, absent, MIDI + timedelta(minutes=30 * i), sent=sent)
        except OSError:
            pass
    assert len(essais) == medic.DAILY_CAP
    assert [s["outcome"] for s in _sessions(tmp_path)] == ["failed"] * medic.DAILY_CAP
    assert "ÉCHEC de session" in sent[-1] and "launch" in sent[-1]


def test_sans_pouvoir_noter_la_session_on_ne_la_lance_pas(tmp_path):
    (tmp_path / "etat.json").mkdir()          # l'état n'est pas inscriptible
    lancees = []
    with pytest.raises(OSError):
        _passe(tmp_path, _popen(lancees, lambda: 0), MIDI)
    assert lancees == []


def test_sans_dossier_la_panne_est_annoncee_puis_reprise(tmp_path):
    """Disque plein : la session restait « started », et la panne ignorée 24 h."""
    (tmp_path / "runs").write_text("un fichier à la place du dossier", encoding="utf-8")
    lancees, sent = [], []
    out = _passe(tmp_path, _popen(lancees, lambda: 0), MIDI, sent=sent)
    assert out["outcome"] == "failed" and lancees == []
    assert [s["outcome"] for s in _sessions(tmp_path)] == ["failed"]
    assert "ÉCHEC de session" in sent[-1] and "dossier" in sent[-1]
    (tmp_path / "runs").unlink()
    _passe(tmp_path, _popen(lancees, lambda: 0), MIDI + timedelta(minutes=30))
    assert len(lancees) == 1


def test_un_etat_impossible_a_ecrire_garde_l_ancien(tmp_path, monkeypatch):
    """Tronqué par un disque plein, il faisait oublier les sessions du jour."""
    etat = tmp_path / "etat.json"
    medic.save_medic_state({"sessions": [{"signature": "s", "outcome": "failed"}]}, etat)

    def plein(*a, **k):
        raise OSError(28, "No space left on device")
    with monkeypatch.context() as m:
        m.setattr(medic.json, "dump", plein)
        with pytest.raises(OSError):
            medic.save_medic_state({"sessions": []}, etat)
    assert len(_sessions(tmp_path)) == 1
    assert etat.stat().st_mode & 0o777 == 0o600


def test_une_session_normale_ne_compte_qu_une_fois(tmp_path):
    out = _passe(tmp_path, _popen([], lambda: 0), MIDI)
    assert out["outcome"] == "reported"
    assert [s["outcome"] for s in _sessions(tmp_path)] == ["reported"]


def test_l_attente_d_une_session_est_bornee(tmp_path, monkeypatch):
    monkeypatch.setattr(medic, "SESSION_MAX_SECONDS", 0.5, raising=False)
    monkeypatch.setattr(medic, "SESSION_STOP_GRACE", 0.5, raising=False)
    temoin = tmp_path / "enfant.pid"
    faux = tmp_path / "faux-claude"
    faux.write_text("#!/bin/bash\nsleep 6 &\necho $! > '%s'\nwait\n" % temoin, encoding="utf-8")
    faux.chmod(0o755)
    dossier = tmp_path / "dossier.md"
    dossier.write_text("rien", encoding="utf-8")
    debut = time.monotonic()
    rc = medic.run_repair_session(dossier, tmp_path / "session.log", claude_bin=str(faux),
                                  cwd=tmp_path, oauth_env_path=tmp_path / "absent")
    assert time.monotonic() - debut < 4
    assert rc != 0
    assert "session arrêtée" in (tmp_path / "session.log").read_text(encoding="utf-8")
    enfant = temoin.read_text(encoding="utf-8").strip()
    assert subprocess.run(["ps", "-p", enfant], capture_output=True).returncode != 0, \
        "ce que la session avait lancé tourne encore"
