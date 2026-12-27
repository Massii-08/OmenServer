"""Lecture et écriture du classeur : aucune ligne perdue en silence, aucun texte
venu du web pris pour une formule."""
import asyncio

import openpyxl
import pytest
from openpyxl.chart import BarChart, Reference

from excel.processor import BondExcelProcessor, _format_as_k
from scraper.models import BondData
from tests.outils import ISINS, bot, classeur, euro, ligne, preparer


def test_un_isin_mal_tape_se_voit(monkeypatch, tmp_path):
    """Onze caractères : la ligne était sautée sans un mot."""
    chemin = classeur(tmp_path / "lista.xlsx", [
        ligne(ISINS[0]), ligne(ISINS[1][:-1]), ligne(ISINS[2] + "0"), ligne("XS26444230O5")])
    preparer(monkeypatch, tmp_path, {ISINS[0]: 101.0})
    stats = asyncio.run(bot(chemin).run_all())
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].value is None
    for case in ("J5", "J6"):
        assert ws[case].value == "●" and "isin" in ws[case].comment.text.lower()
    assert (stats["total"], stats["updated"], stats["errors"]) == (4, 1, 3)


@pytest.mark.parametrize("texte", [
    "Obbligazioni bancarie", "TOTALE", "-", "ISIN", "Obbligazioni 2026", 2026, "XS / da cercare",
    "TOTALE 2026", "Cedole 2026", "SCADENZA 2027", "BUND 10Y 2036"])
def test_un_titre_de_section_n_est_pas_une_obligation(tmp_path, texte):
    chemin = classeur(tmp_path / "lista.xlsx", [[None, None, None, texte], ligne(ISINS[0])])
    assert [b["isin"] for b in BondExcelProcessor(chemin).get_all_bonds()] == [ISINS[0]]


@pytest.mark.parametrize("saisi", ["xs2644423035", " XS26 4442 3035 ", "XS2644423035\u00a0"])
def test_un_isin_mal_presente_est_compris(tmp_path, saisi):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(saisi)])
    assert [b["isin"] for b in BondExcelProcessor(chemin).get_all_bonds()] == ["XS2644423035"]


@pytest.mark.parametrize("saisi", [
    "ISIN XS2644423035", "ISIN: xs2644423035", "Eni XS2644423035", "XS2644423035 Eni"])
def test_un_isin_a_cote_d_un_mot_est_compris(tmp_path, saisi):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(saisi)])
    assert [b["isin"] for b in BondExcelProcessor(chemin).get_all_bonds()] == ["XS2644423035"]


def test_une_feuille_graphique_n_arrete_pas_tout(tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0])])
    wb = openpyxl.load_workbook(chemin)
    graphique = BarChart()
    graphique.add_data(Reference(wb["Euro"], min_col=5, min_row=4, max_row=4))
    wb.create_chartsheet("Grafico").add_chart(graphique)
    wb.save(chemin)
    stats = asyncio.run(bot(chemin).run_all(update_price=False))
    assert stats["updated"] == 1
    assert "Grafico" in openpyxl.load_workbook(str(tmp_path / "lista_AGGIORNATO.xlsx")).sheetnames


@pytest.mark.parametrize("valeur, attendu", [
    (1500, "1,500"), (12500, "12,500"), (100, "100"), (1000, "1k"), (2000, "2k"),
    (500000000, "500,000k"), ("31000000000.0", "31,000,000k"), ("n/d", "n/d")])
def test_une_coupure_n_est_pas_tronquee(valeur, attendu):
    assert _format_as_k(valeur) == attendu


def test_un_texte_du_web_n_est_jamais_une_formule(tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [[None, None, None, ISINS[0], 90.0]])
    processor = BondExcelProcessor(chemin)
    processor.update_bond_full("Euro", 4, BondData(
        isin=ISINS[0], name='=HYPERLINK("http://x","Enel")', rating="=1+1", volume="=2+2",
        min_piece="=3+3"))
    ws = euro(processor.save())
    assert {c: ws[c].data_type for c in ("B4", "G4", "H4", "I4")} == dict.fromkeys(
        ("B4", "G4", "H4", "I4"), "s")
