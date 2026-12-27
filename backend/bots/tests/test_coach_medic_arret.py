"""``tools/coach_medic.py`` — une session arrêtée l'est vraiment, et ce que le médic
annonce est ce qui s'est passé.

Git et Telegram sont des doubles. Les seuls vrais processus sont des scripts qui
dorment, lancés comme le CLI lance ses commandes : chacun dans sa propre session.
"""
import importlib.util
import json
import sys
import time
import types
from datetime import datetime, timezone
from pathlib import Path

import psutil
import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "tools" / "coach_medic.py"
_spec = importlib.util.spec_from_file_location("coach_medic_arret", str(SCRIPT))
medic = importlib.util.module_from_spec(_spec)
sys.modules["coach_medic_arret"] = medic
_spec.loader.exec_module(medic)

MIDI = datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc)


# --------------------------------------------------------------------------- #
# arrêt : plus rien ne tourne quand le verrou est rendu
# --------------------------------------------------------------------------- #

COMMANDE = """import os, sys, time
os.setsid()
with open(sys.argv[1], "w") as f:
    f.write(str(os.getpid()))
time.sleep(60)
"""


def _vivant(pid):
    try:
        return psutil.Process(pid).status() != psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return False


def test_l_arret_atteint_les_commandes_detachees(tmp_path, monkeypatch):
    """``fille`` a sa propre session, ``orpheline`` n'a en plus aucun parent vivant."""
    monkeypatch.setattr(medic, "SESSION_MAX_SECONDS", 2.5)
    monkeypatch.setattr(medic, "SESSION_STOP_GRACE", 0.5)
    (tmp_path / "commande.py").write_text(COMMANDE, encoding="utf-8")
    faux = tmp_path / "faux-claude"
    faux.write_text("#!/bin/bash\ncat > /dev/null\n"
                    "'{0}' -I commande.py fille &\n"
                    "('{0}' -I commande.py orpheline &)\n"
                    "sleep 60\n".format(sys.executable), encoding="utf-8")
    faux.chmod(0o755)
    dossier = tmp_path / "dossier.md"
    dossier.write_text("rien", encoding="utf-8")
    medic.run_repair_session(dossier, tmp_path / "session.log", claude_bin=str(faux),
                             cwd=tmp_path, oauth_env_path=tmp_path / "absent")
    pids = {nom: int((tmp_path / nom).read_text(encoding="utf-8"))
            for nom in ("fille", "orpheline")}
    fin = time.monotonic() + 2
    while any(map(_vivant, pids.values())) and time.monotonic() < fin:
        time.sleep(0.05)
    assert [nom for nom, pid in pids.items() if _vivant(pid)] == []


# --------------------------------------------------------------------------- #
# annonce : ``main`` est relu auprès du serveur avant de conclure
# --------------------------------------------------------------------------- #

class Depot:
    """Le clone de travail. La session y fait un commit ; ``serveur`` est ``main`` tel
    que le serveur l'a (None : il ne répond plus), connu du clone après un ``fetch``."""

    def __init__(self, serveur):
        self.serveur, self.connu, self.head = serveur, "base", "base"

    def __call__(self, cmd, **kw):
        sortie, code = "", 0
        if cmd[1] == "fetch" and self.head != "base":
            code = 128 if self.serveur is None else 0
            self.connu = self.serveur or self.connu
        elif cmd[1] == "rev-parse":
            sortie = self.head if cmd[2] == "HEAD" else self.connu
        return types.SimpleNamespace(returncode=code, stdout=sortie + "\n", stderr="")


def _passe(tmp_path, popen, depot, sent):
    ledger = tmp_path / "ledger.json"
    ledger.write_text(json.dumps([
        {"ts": "2026-12-28T1%d:00:00" % i, "accepted": False, "action": "pass",
         "reason": "llm_failed"} for i in range(2)]), encoding="utf-8")
    (tmp_path / "travail" / ".git").mkdir(parents=True, exist_ok=True)
    return medic.run_medic(
        now=MIDI, disabled_path=tmp_path / "non", ledger_path=ledger,
        coach_state_path=tmp_path / "a", newswatch_state_path=tmp_path / "b",
        journal_fetch=lambda: "", state_path=tmp_path / "etat.json", telegram_cfg={},
        notifier=lambda texte, cfg: sent.append(texte), popen=popen,
        claude_bin="/bin/false", git_run=depot, runs_dir=tmp_path / "runs",
        weekly_check=lambda n, h: None, work_dir=tmp_path / "travail",
        oauth_env_path=tmp_path / "c", lock_path=tmp_path / "verrou")


def _session(rc, depot):
    """Un ``popen`` dont la session fait un commit, puis rend ``rc``."""
    def lance(cmd, **kw):
        def wait():
            depot.head = "correctif"
            kw["stdout"].write("session arrêtée\n")
            return rc
        return types.SimpleNamespace(wait=wait)
    return lance


@pytest.mark.parametrize("rc", (-15, 0))
def test_un_envoi_accepte_sans_reponse_est_annonce_pousse(tmp_path, rc):
    depot, sent = Depot("correctif"), []
    out = _passe(tmp_path, _session(rc, depot), depot, sent)
    assert out["pushed"] is True
    assert sent[-1].startswith("fix poussé")


@pytest.mark.parametrize("serveur, dit", (
    ("autre", "main a changé pendant la session"),
    (None, "main n'a pas pu être relu"),
))
def test_un_echec_dit_ce_qu_on_sait_de_main(tmp_path, serveur, dit):
    depot, sent = Depot(serveur), []
    out = _passe(tmp_path, _session(-15, depot), depot, sent)
    assert out["outcome"] == "failed"
    assert "ÉCHEC" in sent[-1] and dit in sent[-1]


def test_un_echec_sans_rien_de_neuf_sur_main_ne_dit_rien_de_plus(tmp_path):
    depot, sent = Depot("base"), []
    _passe(tmp_path, _session(-15, depot), depot, sent)
    assert sent[-1].endswith("— session arrêtée")
