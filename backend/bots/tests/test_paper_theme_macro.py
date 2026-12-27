"""Le menu « Thème macro » du ticket d'ordre : mêmes codes que le serveur, et
des textes dans les trois langues. Les essais sur lang.js demandent Node."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from backend.bots.paper import models

JS_DIR = Path(__file__).resolve().parents[3] / "frontend" / "js"

KEYS = (["paper.form_macro_theme", "paper.macro_none"]
        + ["paper.macro_" + code for code in models.MACRO_THEMES])

NODE_SCRIPT = r"""
const fs = require('fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const win = globalThis;
win.window = win;
win.document = { documentElement: {}, getElementById: () => null,
                 querySelector: () => null, querySelectorAll: () => [],
                 addEventListener: () => {} };
win.localStorage = { getItem: (k) => (k === 'omen-lang' ? 'en' : null),
                     setItem: () => {} };
const load = (file, name) => new Function(
    fs.readFileSync(input.dir + '/' + file, 'utf8') + ';return ' + name + ';')();
win.Lang = load('lang.js', 'Lang');
const M = load('paper_module.js', 'PaperModule');
M._pick = { symbol: 'NESN.SW' };
const missing = [];
for (const lang of ['fr', 'en', 'it'])
    for (const key of input.keys)
        if (!(win.Lang.translations[lang] || {})[key]) missing.push(lang + ':' + key);
process.stdout.write(JSON.stringify({ missing: missing, form: M._orderCard() }));
"""


def _run_node():
    node = shutil.which("node")
    if not node:
        pytest.skip("node absent")
    run = subprocess.run([node, "-e", NODE_SCRIPT],
                         input=json.dumps({"dir": str(JS_DIR), "keys": KEYS}),
                         capture_output=True, text=True, timeout=60)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_les_themes_du_formulaire_sont_ceux_du_serveur():
    js = (JS_DIR / "paper_module.js").read_text(encoding="utf-8")
    liste = re.search(r"_MACRO_THEMES:\s*\[(.*?)\]", js, flags=re.S).group(1)
    assert tuple(re.findall(r"'([^']+)'", liste)) == models.MACRO_THEMES


def test_chaque_texte_du_theme_macro_existe_dans_les_trois_langues():
    assert _run_node()["missing"] == []


def test_le_formulaire_d_ordre_en_anglais_montre_le_theme_traduit():
    form = _run_node()["form"]
    assert "Macro theme (required)" in form
    assert "Tariffs" in form
    assert "Thème macro" not in form
