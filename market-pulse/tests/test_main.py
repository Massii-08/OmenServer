"""Le run entier tel que le panel le voit : il ne lit que les fichiers produits."""
import json
import os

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
