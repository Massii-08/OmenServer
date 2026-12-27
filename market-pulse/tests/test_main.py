"""Le run entier tel que le panel le voit : il ne lit que les fichiers produits."""
import json
import os
import subprocess
import sys

import main as engine
from pulse.fetcher import FetchError

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def _yahoo(monkeypatch, reponses):
    """Yahoo ne connaît que `reponses` ; tout le reste est en panne."""
    def get_chart(self, symbol, range_="10d", interval="1d"):
        if symbol not in reponses:
            raise FetchError("%s: HTTP 429" % symbol)
        return reponses[symbol]
    monkeypatch.setattr(engine.YahooChartClient, "get_chart", get_chart)


def test_sans_aucun_marche_le_run_ne_laisse_pas_de_releve(tmp_path, monkeypatch, capsys):
    """Le panel juge un run réussi à la présence de snapshot.json : un relevé vide
    s'afficherait à la place du dernier bon."""
    _yahoo(monkeypatch, {})
    assert engine.main(["--out", str(tmp_path)]) == 2
    assert not (tmp_path / "snapshot.json").exists()
    assert "HTTP 429" in capsys.readouterr().out        # la raison reste dans le journal


def test_un_seul_marche_suffit(tmp_path, monkeypatch):
    with open(os.path.join(FIXTURES, "chart_gspc.json"), encoding="utf-8") as f:
        _yahoo(monkeypatch, {"^GSPC": json.load(f)})
    assert engine.main(["--out", str(tmp_path)]) == 0
    snap = json.loads((tmp_path / "snapshot.json").read_text(encoding="utf-8"))
    assert [m["symbol"] for m in snap["markets"]] == ["^GSPC"] and snap["errors"]
    assert not (tmp_path / engine.UNFINISHED_FLAG).exists()     # allé au bout


def test_une_source_qui_ne_finit_jamais_ne_retient_pas_le_releve(tmp_path):
    """Le panel ne lance pas d'autre relevé tant que celui-ci vit : une seule source
    muette coûterait toutes les ouvertures suivantes. Dans un vrai process, comme
    en production : c'est lui qui doit s'arrêter."""
    script = "\n".join([
        "import json, runpy, sys, time",
        "import pulse.config, pulse.fetcher, pulse.news",
        "chart = json.load(open(sys.argv[1], encoding='utf-8'))",
        "pulse.fetcher.YahooChartClient.get_chart = lambda self, *a: chart",
        "pulse.news.collect_news = lambda: time.sleep(60)",
        "pulse.config.MAX_RUN_S = 2",
        "sys.argv = ['main.py', '--out', sys.argv[2], '--news']",
        "runpy.run_path('main.py', run_name='__main__')",
    ])
    r = subprocess.run(
        [sys.executable, "-c", script, os.path.join(FIXTURES, "chart_gspc.json"), str(tmp_path)],
        cwd=os.path.dirname(engine.__file__), capture_output=True, text=True, timeout=20)
    assert r.returncode == 3 and "tempo massimo" in r.stdout, r.stderr
    assert (tmp_path / "snapshot.json").is_file()       # ce qui était prêt reste
    assert (tmp_path / engine.UNFINISHED_FLAG).is_file()        # mais le rapport est coupé
