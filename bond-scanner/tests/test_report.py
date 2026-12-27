"""Il classeur livrato : nessuna casella vuota senza motivo, nessun testo del web
preso per una formula, nessun taglio troncato."""
from datetime import date

import openpyxl
import pytest

from excel.report_generator import ReportGenerator, _format_as_k
from scanner.models import ScannedBond


def _foglio(tmp_path, bond):
    percorso = str(tmp_path / "out.xlsx")
    ReportGenerator().generate([bond], percorso)
    return openpyxl.load_workbook(percorso)["Euro"]


@pytest.mark.parametrize("dati, motivo", [
    ({"coupon_rate": 3.5}, "scadenza"),                       # perpetua, o data mancante
    ({"maturity_date": date(2033, 6, 15)}, "cedola"),
])
def test_un_yield_mancante_dice_perche(tmp_path, dati, motivo):
    ws = _foglio(tmp_path, ScannedBond(isin="XS0000000001", name="Emittente AG", rating="AAA",
                                       current_price=95.0, **dati))
    assert ws["F4"].value == "n/d" and motivo in ws["F4"].comment.text.lower()
    assert ws["J4"].value == ("15.06.2033" if "maturity_date" in dati else "non indicata")


def test_un_yield_calcolato_resta_un_numero(tmp_path):
    ws = _foglio(tmp_path, ScannedBond(
        isin="XS0000000001", name="Emittente AG", rating="AAA", current_price=95.0,
        coupon_rate=3.0, maturity_date=date(2033, 6, 15), calculated_yield=0.0412))
    assert (ws["F4"].value, ws["F4"].comment) == (0.0412, None)


@pytest.mark.parametrize("valore, atteso", [
    (1500, "1,500"), ("12,500", "12,500"), (1000, "1k"), (100, "100"),
    ("500000000", "500,000k"), (0, "0")])
def test_un_taglio_non_e_troncato(valore, atteso):
    assert _format_as_k(valore) == atteso


def test_un_testo_del_web_non_e_mai_una_formula(tmp_path):
    ws = _foglio(tmp_path, ScannedBond(
        isin="=1+1", name='=HYPERLINK("http://x","Enel")', rating="=2+2", current_price=95.0,
        volume="=3+3", min_piece="=4+4", calculated_yield=0.04, maturity_date=date(2033, 6, 15)))
    assert {ws[f"{c}4"].data_type for c in "BDGHI"} == {"s"}
