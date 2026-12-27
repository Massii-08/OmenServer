"""Les deux cartes d'alertes du Paper Trading, et l'armement d'une alerte de
prix sur un titre inexistant. 100 % hors ligne ; l'essai d'écran demande Node."""
import collections
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from backend.bots.tests.test_paper_router import buy, make_client, portfolio_of

JS_DIR = Path(__file__).resolve().parents[3] / "frontend" / "js"

# Charge les VRAIS fichiers avec le minimum de faux navigateur, puis rend les
# deux cartes. Le portefeuille arrive par stdin, avec le dossier des scripts.
NODE_SCRIPT = r"""
const fs = require('fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const win = globalThis;
win.window = win;
win.document = { documentElement: {}, getElementById: () => null,
                 querySelector: () => null, querySelectorAll: () => [],
                 addEventListener: () => {} };
win.localStorage = { getItem: () => null, setItem: () => {} };
win.Auth = { apiCall: async () => null, getUser: () => ({ username: 'tester' }) };
win.Toast = { success: () => {}, warn: () => {}, error: () => {} };
const load = (file, name) => new Function(
    fs.readFileSync(input.dir + '/' + file, 'utf8') + ';return ' + name + ';')();
win.Lang = load('lang.js', 'Lang');
const M = load('paper_module.js', 'PaperModule');
M._p = M._normalize(input.portfolio);
M._alertsMode = 'calme';
const portfolio = M._viewPortfolio();
M._pick = { symbol: 'NESN.SW' };
process.stdout.write(JSON.stringify(
    { portfolio: portfolio, price: M._alertsCard('NESN.SW') }));
"""


def test_l_onglet_portefeuille_montre_le_reglage_et_le_ticket_l_alerte_de_prix(
        tmp_path, monkeypatch):
    node = shutil.which("node")
    if not node:
        pytest.skip("node absent")
    client, _ = make_client(tmp_path, monkeypatch)
    buy(client, stop_loss=95.0)
    payload = {"dir": str(JS_DIR), "portfolio": portfolio_of(client)}
    run = subprocess.run([node, "-e", NODE_SCRIPT], input=json.dumps(payload),
                         capture_output=True, text=True, timeout=60)
    assert run.returncode == 0, run.stderr
    html = json.loads(run.stdout)

    assert "NESN.SW" in html["portfolio"]
    assert html["portfolio"].count('data-paper-act="alerts-mode"') == 2
    for mode in ("calme", "tout"):
        assert 'data-mode="%s"' % mode in html["portfolio"]
    assert "alert-create" not in html["portfolio"]
    assert "undefined" not in html["portfolio"]

    assert 'data-paper-act="alert-create"' in html["price"]
    assert "NESN.SW" in html["price"]
    assert "undefined" not in html["price"]


def test_aucune_methode_de_paper_module_n_est_definie_deux_fois():
    """Dans un objet littéral, la seconde définition écrase la première sans
    rien dire."""
    js = (JS_DIR / "paper_module.js").read_text(encoding="utf-8")
    corps = re.search(r"^const PaperModule = \{$(.*?)^\};", js,
                      flags=re.M | re.S).group(1)
    noms = re.findall(r"^ {4}(?:async )?([A-Za-z_$][\w$]*)\(.*\{", corps,
                      flags=re.M)
    noms = [n for n in noms
            if n not in ("if", "for", "while", "switch", "catch", "function")]
    assert len(noms) > 100
    assert [n for n, c in collections.Counter(noms).items() if c > 1] == []


def _armer(client, symbol):
    return client.post("/api/paper/alerts",
                       json={"symbol": symbol, "op": "above", "price": 150.0})


def test_une_alerte_sur_un_titre_inexistant_est_refusee(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    response = _armer(client, "ZZZINCONNU")
    assert response.status_code == 404
    assert "symbole inconnu" in response.json()["detail"]
    assert client.get("/api/paper/alerts").json() == {"alerts": []}


def test_une_panne_de_cours_arme_quand_meme_l_alerte(tmp_path, monkeypatch):
    client, market = make_client(tmp_path, monkeypatch)
    market.broken.add("NESN.SW")
    assert _armer(client, "NESN.SW").status_code == 200
    rows = client.get("/api/paper/alerts").json()["alerts"]
    assert [row["symbol"] for row in rows] == ["NESN.SW"]
