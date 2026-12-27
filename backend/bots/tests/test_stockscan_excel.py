"""Scanner d'actions — le classeur Excel (écrit puis relu avec openpyxl)."""
from datetime import date

import pytest
from openpyxl import load_workbook

from backend.bots.stockscan import excel_out as xo


def _results(lang="fr"):
    return {
        "version": 1,
        "generated_at": "2026-10-17T07:45:12+00:00",
        "config": {"markets": ["italy", "switzerland"], "min_cap_meur": 1000, "min_value_meur": 5,
                   "window_h": 48, "top_n": 25, "shortlist": 40, "exclude_red": False, "lang": lang},
        "source": "screener",
        "markets": [{"id": "italy", "ok": True, "rows": 200, "error": None},
                    {"id": "switzerland", "ok": False, "rows": 0, "error": "HTTP 403"}],
        "counts": {"universe": 180, "shortlist": 40, "kept": 2, "excluded_no_catalyst": 30,
                   "excluded_red": 1},
        "warnings": [{"code": "market_failed", "market": "switzerland", "error": "HTTP 403"},
                     {"code": "degraded_columns", "columns": ["gap"]}],
        "rows": [
            {"rank": 1, "tv_symbol": "MIL:ENI", "symbol": "ENI.MI", "ticker": "ENI",
             "name": "Eni S.p.A.", "market": "italy", "currency": "EUR", "price": 15.48,
             "change_pct": 2.31, "rel_volume": 2.4, "score": 72, "market_cap_meur": 50200,
             "avg_value_meur": 201.24, "earnings_next": "2026-10-24",
             "flags": ["earnings_soon", "new"],
             "session": {"source": "tradingview", "state": "closed", "date": "2026-10-16",
                         "stale": True, "elapsed": None, "local_time": "09:45",
                         "last_close": "2026-10-16T15:30:00+00:00"},
             "reasons": [{"code": "volume", "value": 2.4}, {"code": "news", "value": 3, "hours": 48},
                         {"code": "earnings", "value": "2026-10-24"}],
             "news": [{"title": "Eni beats estimates", "url": "https://www.tradingview.com/news/1",
                       "sentiment": "pos"}],
             "links": {"chart": "https://www.tradingview.com/chart/?symbol=MIL%3AENI"}},
            {"rank": 2, "tv_symbol": "MIL:STLAM", "symbol": "STLAM.MI", "ticker": "STLAM",
             "name": "=HYPERLINK(\"http://evil\")", "market": "italy", "currency": "EUR",
             "price": 9.12, "change_pct": -6.5, "rel_volume": None, "score": 15,
             "flags": ["red", "late"], "reasons": [],
             "news": [{"title": "+cmd|' /C calc'!A0", "url": "javascript:alert(1)", "sentiment": "neg"}],
             "links": {"chart": None}},
        ],
    }


def _open(tmp_path, lang="fr"):
    path = xo.write_workbook(_results(lang), tmp_path)
    return path, load_workbook(str(path))


def test_file_name_and_sheets_follow_the_bond_scanner(tmp_path):
    # Demande Massii du 19/10 : « des Excel comme le Bond Scanner » — une feuille
    # par marché (lui : une par devise), fichier « Opportunita_… », puis les infos.
    path, wb = _open(tmp_path)
    assert path.name == "Opportunites_Actions_2026-10-17.xlsx"
    assert wb.sheetnames == ["Italie", "Suisse", "Infos"]
    assert not list(tmp_path.glob(".*.tmp"))           # écriture atomique propre


@pytest.mark.parametrize("lang,sheets,name_header,price_header,file_prefix", [
    ("en", ["Italy", "Switzerland", "Info"], "17.10.26 Stocks (Stock scanner)", "Price - EUR",
     "Stock_Opportunities_"),
    ("it", ["Italia", "Svizzera", "Info"], "17.10.26 Azioni (Scanner azioni)", "Prezzo - EUR",
     "Opportunita_Azioni_"),
])
def test_languages(tmp_path, lang, sheets, name_header, price_header, file_prefix):
    path, wb = _open(tmp_path, lang)
    assert path.name.startswith(file_prefix)
    assert wb.sheetnames == sheets
    ws = wb[sheets[0]]
    assert ws.cell(row=xo.HEADER_ROW, column=1).value == "PAPY"
    assert ws.cell(row=xo.HEADER_ROW, column=2).value == name_header
    assert ws.cell(row=xo.HEADER_ROW, column=4).value == price_header


def test_market_sheet_layout_and_rows(tmp_path):
    _, wb = _open(tmp_path)
    ws = wb["Italie"]
    assert ws.cell(row=2, column=3).value == "Italie (Borsa Italiana)"     # titre, comme « USD »
    assert ws.cell(row=xo.HEADER_ROW, column=4).value == "Cours - EUR"
    assert ws.cell(row=xo.HEADER_ROW, column=1).fill.start_color.rgb.endswith("2F5496")
    r = xo.DATA_START_ROW
    assert ws.cell(row=r, column=1).value is None                         # PAPY : à cocher
    assert ws.cell(row=r, column=2).value == "Eni S.p.A."
    assert ws.cell(row=r, column=3).value == "ENI"
    assert ws.cell(row=r, column=4).value == 15.48
    assert ws.cell(row=r, column=5).value == 2.31
    assert ws.cell(row=r, column=5).number_format == xo.FMT_PCT
    assert ws.cell(row=r, column=7).value == 72
    assert ws.cell(row=r, column=8).value == "résultats proches, nouveau"
    assert ws.cell(row=r, column=9).value == \
        "volume ×2,4 vs son marché · 3 news en 48 h · résultats le 24/10/2026"
    assert ws.cell(row=r, column=10).hyperlink.target == "https://www.tradingview.com/news/1"
    assert ws.cell(row=r, column=11).value.date() == date(2026, 10, 24)
    # samedi : variation, gap et volume sont ceux de la séance du vendredi
    assert ws.cell(row=r, column=12).value == "fermée — chiffres du 16/10/2026"
    assert ws.cell(row=r, column=13).hyperlink.target.endswith("MIL%3AENI")
    assert ws.freeze_panes == "A%d" % xo.DATA_START_ROW
    assert ws.auto_filter.ref.startswith("A%d:" % xo.HEADER_ROW)
    # une mauvaise nouvelle : toute la ligne en rouge, comme un bond trop cher
    assert ws.cell(row=r + 1, column=2).font.color.rgb.endswith("FF0000")
    assert ws.cell(row=r, column=2).font.color.rgb.endswith("000000")


def test_failed_market_still_gets_its_empty_sheet(tmp_path):
    _, wb = _open(tmp_path)
    ws = wb["Suisse"]
    assert ws.cell(row=xo.HEADER_ROW, column=1).value == "PAPY"
    assert ws.cell(row=xo.HEADER_ROW, column=4).value == "Cours - CHF"
    assert ws.cell(row=xo.DATA_START_ROW, column=2).value is None


def test_formula_injection_and_bad_links_are_neutralised(tmp_path):
    _, wb = _open(tmp_path)
    ws = wb["Italie"]
    r = xo.DATA_START_ROW + 1
    assert ws.cell(row=r, column=2).value.startswith("'=")
    assert ws.cell(row=r, column=10).value.startswith("'+")
    assert ws.cell(row=r, column=10).hyperlink is None    # javascript: refusé
    assert ws.cell(row=r, column=13).value is None         # pas de lien, pas de texte
    assert ws.cell(row=r, column=6).value is None          # valeur absente = cellule vide


def test_a_control_character_in_a_headline_does_not_lose_the_workbook(tmp_path):
    # Excel n'admet pas les caractères de contrôle : un seul, égaré dans le
    # titre d'une dépêche, faisait échouer l'écriture du classeur entier.
    results = _results()
    results["rows"][0]["news"][0]["title"] = "Eni \x02beats\x1b estimates"
    results["rows"][1]["name"] = "\x00=1+1"
    wb = load_workbook(str(xo.write_workbook(results, tmp_path)))
    values = [c.value for ws in wb for line in ws.iter_rows() for c in line
              if isinstance(c.value, str)]
    assert "Eni beats estimates" in values
    # retiré AVANT le contrôle de formule : il ne peut pas la cacher
    assert "'=1+1" in values and "=1+1" not in values


def test_info_sheet_lists_warnings_and_markets(tmp_path):
    _, wb = _open(tmp_path)
    texts = [c.value for row in wb["Infos"].iter_rows() for c in row if isinstance(c.value, str)]
    # le marché par son NOM, pas par son identifiant technique « switzerland »
    assert "Marché en échec : Suisse (HTTP 403)" in texts
    assert "Colonnes du screener vides : gap" in texts
    assert "échec : HTTP 403" in texts
    assert "Sans catalyseur" in texts and "excluded_no_catalyst" not in texts
    assert "Italie (Borsa Italiana), Suisse (SIX)" in texts
    assert "17/10/2026 07:45 UTC" in texts               # plus d'ISO brut
    assert any(t.startswith("Univers : 180 titres") for t in texts)


def test_reason_and_flag_texts():
    assert xo.reason_text({"code": "aligned", "value": 1.5}, "fr") == "le cours confirme (1,5 %)"
    assert xo.reason_text({"code": "aligned", "value": 1.5}, "en") == "price confirms (1.5 %)"
    assert xo.reason_text({"code": "earnings", "value": "2026-10-24"}, "en") == "earnings on 2026-10-24"
    assert xo.reason_text({"code": "mystery"}, "fr") == "mystery"
    assert xo.flag_text("late", "it") == "già partito"
    # chaque code de raison/drapeau/avertissement existe dans les trois langues
    for lang in ("fr", "en", "it"):
        assert set(xo.LABELS[lang]["reasons"]) == set(xo.LABELS["fr"]["reasons"])
        assert set(xo.LABELS[lang]["flags"]) == set(xo.LABELS["fr"]["flags"])
        assert set(xo.LABELS[lang]["warnings"]) == set(xo.LABELS["fr"]["warnings"])
        assert len(xo.LABELS[lang]["headers"]) == len(xo.WIDTHS)


def test_empty_results_still_write(tmp_path):
    path = xo.write_workbook({"generated_at": "2026-10-17T07:00:00+00:00", "rows": []}, tmp_path, "fr")
    wb = load_workbook(str(path))
    assert wb.sheetnames == ["Candidats", "Infos"]
    assert wb["Candidats"].cell(row=xo.HEADER_ROW, column=1).value == "PAPY"
    assert wb["Candidats"].cell(row=xo.DATA_START_ROW, column=2).value is None


def test_session_column_and_session_labels():
    assert xo.session_text({"state": "open", "elapsed": 0.735}, "fr") == "en séance (74 %)"
    assert xo.session_text({"state": "closed", "elapsed": None}, "en") == "closed"
    assert xo.session_text({"state": "???"}, "it") == "sconosciuta"
    assert xo.session_text(None, "fr") is None
    for lang in ("fr", "en", "it"):
        lab = xo.labels(lang)
        assert len(lab["headers"]) == len(xo.WIDTHS) == 13
        assert "awaiting_open" in lab["flags"] and "awaiting_open" in lab["reasons"]
        assert set(lab["session"]) == set(xo.LABELS["fr"]["session"])
        # plus émis depuis que le volume « à l'heure » est rapporté à son
        # marché : un libellé sans émetteur finirait par mentir
        assert not {"volume_adjusted", "session_uncertain"} & set(lab["warnings"])


@pytest.mark.parametrize("lang,expected", [
    ("fr", "pré-ouverture — chiffres du 16/10/2026"),
    ("en", "pre-market — figures from 16/10/2026"),
    ("it", "pre-apertura — dati del 16/10/2026"),
], ids=["fr", "en", "it"])
def test_session_text_says_when_the_figures_are_from_an_earlier_session(lang, expected):
    # Lundi avant l'ouverture de New York : variation, gap et volume sont ceux
    # du vendredi — la cellule le dit, avec la date.
    assert xo.session_text({"state": "pre_open", "date": "2026-10-16", "stale": True},
                           lang) == expected


def test_session_text_open_without_elapsed_and_dates_only_when_stale():
    # séance ouverte d'après TradingView, part écoulée inconnue : pas de « ? % »
    assert xo.session_text({"state": "open", "elapsed": None}, "fr") == "en séance"
    assert xo.session_text({"state": "open", "elapsed": None}, "it") == "in seduta"
    assert xo.session_text({"state": "open", "elapsed": 0.42, "date": "2026-10-16",
                            "stale": True}, "it") == "in seduta (42 %) — dati del 16/10/2026"
    # chiffres du jour, ou date inconnue : aucun suffixe
    assert xo.session_text({"state": "closed", "date": "2026-10-19", "stale": False},
                           "it") == "chiusa"
    assert xo.session_text({"state": "closed", "date": None, "stale": True}, "it") == "chiusa"


def test_volume_reason_says_what_it_is_compared_to():
    assert xo.reason_text({"code": "volume", "value": 2.4}, "fr") == "volume ×2,4 vs son marché"
    assert xo.reason_text({"code": "volume", "value": 2.4}, "en") == "volume ×2.4 vs its market"
    assert xo.reason_text({"code": "volume", "value": 2.4}, "it") == \
        "volume ×2,4 rispetto al suo mercato"


def test_without_a_language_the_workbook_is_italian(tmp_path):
    # Ni langue passée ni langue dans la config : italien, comme le Bond Scanner.
    path = xo.write_workbook({"generated_at": "2026-10-17T07:00:00+00:00", "rows": [],
                              "config": {"markets": ["italy"]}}, tmp_path)
    assert path.name == "Opportunita_Azioni_2026-10-17.xlsx"
    assert load_workbook(str(path)).sheetnames == ["Italia", "Info"]
    assert xo.labels("de") is xo.LABELS["it"]


def test_italian_info_sheet_has_no_technical_names(tmp_path):
    # Feuille lue par papy : ni clé de compteur brute, ni ponctuation française.
    res = _results("it")
    res["counts"]["brand_new_counter"] = 7
    path = xo.write_workbook(res, tmp_path)
    texts = [c.value for row in load_workbook(str(path))["Info"].iter_rows()
             for c in row if isinstance(c.value, str)]
    assert "Universo" in texts and "Esclusi (notizia negativa)" in texts
    assert not {"universe", "kept", "excluded_red"} & set(texts)
    assert "errore: HTTP 403" in texts and "Mercato in errore: Svizzera (HTTP 403)" in texts
    assert "brand_new_counter" in texts                 # compteur inconnu : jamais perdu
    info = load_workbook(str(path))["Info"]
    assert info.sheet_properties.pageSetUpPr.fitToPage and info.page_setup.fitToWidth == 1


def test_every_language_names_the_same_counters():
    for lang in ("fr", "en", "it"):
        assert set(xo.LABELS[lang]["info"]["count_names"]) == set(xo.LABELS["fr"]["info"]["count_names"])
        assert "{error}" in xo.LABELS[lang]["info"]["failed"]
