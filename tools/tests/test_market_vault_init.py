# -*- coding: utf-8 -*-
"""``tools/market_vault_init.py`` — lancé pour de vrai, dans un HOME temporaire."""
import os
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "market_vault_init.py"


def _lance(home):
    env = {"HOME": str(home), "PATH": os.environ.get("PATH", ""), "PYTHONIOENCODING": "utf-8"}
    return subprocess.run([sys.executable, str(SCRIPT)], env=env, cwd=str(home),
                          capture_output=True, text=True, timeout=60)


def test_relancer_le_script_garde_ce_qui_a_ete_ecrit(tmp_path):
    premier = _lance(tmp_path)
    assert premier.returncode == 0, premier.stderr
    vault = tmp_path / "market-vault"
    ecrites = [vault / "10 - Borse" / "NYSE.md", vault / "30 - Temi" / "inflazione.md",
               vault / "00 - Indice.md", vault / "90 - Meta" / "Pieges de sources.md"]
    for note in ecrites:
        note.write_text(note.read_text(encoding="utf-8") + "\nAppris le 12 octobre.\n",
                        encoding="utf-8")
    perdue = vault / "10 - Borse" / "LSE.md"
    perdue.unlink()

    second = _lance(tmp_path)
    assert second.returncode == 0, second.stderr
    for note in ecrites:
        assert "Appris le 12 octobre." in note.read_text(encoding="utf-8"), \
            "%s a été réécrite" % note.name
    assert perdue.exists(), "une note qui manque est toujours recréée"


def test_premier_lancement_cree_tout_le_coffre(tmp_path):
    assert _lance(tmp_path).returncode == 0
    vault = tmp_path / "market-vault"
    assert len(list((vault / "10 - Borse").glob("*.md"))) == 10
    assert len(list((vault / "30 - Temi").glob("*.md"))) == 8
    assert (vault / "00 - Indice.md").read_text(encoding="utf-8").startswith("# Market Pulse")
