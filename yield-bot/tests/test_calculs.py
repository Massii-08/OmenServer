"""Calculs du Yield Bot, comparés à des valeurs connues.

La référence est « Scheda esempio.xlsx » : les cellules calculées par Excel y sont
enregistrées, le bot doit retomber dessus au milliardième près.
"""
import os
from datetime import date

import openpyxl
import pytest

from calculator.days360 import days360
from calculator.yield_calculator import (
    calculate_yield_at_current_price, calculate_yield_at_purchase,
    calculate_yield_perpetual, calculate_yield_zero_coupon,
    extract_coupon_from_name, extract_maturity_from_name)

SCHEDA = os.path.join(os.path.dirname(os.path.dirname(__file__)), "Scheda esempio.xlsx")
OGGI = date(2026, 12, 28)


@pytest.fixture(scope="module")
def scheda():
    ws = openpyxl.load_workbook(SCHEDA, data_only=True).active
    return lambda cell: ws[cell].value


# --- la fiche d'exemple ---------------------------------------------------------

def test_rendement_a_l_achat_de_la_fiche(scheda):
    calcule = calculate_yield_at_purchase(
        scheda("C6"), scheda("F11"), scheda("D7").date(), scheda("D8").date())
    assert calcule == pytest.approx(scheda("J28"), abs=1e-12)


def test_rendement_au_cours_actuel_de_la_fiche(scheda):
    calcule = calculate_yield_at_current_price(
        scheda("C6"), scheda("F23"), scheda("D8").date(), scheda("C23").date())
    assert calcule == pytest.approx(scheda("E28"), abs=1e-12)


# --- valeurs connues ------------------------------------------------------------

def test_au_pair_le_rendement_est_le_coupon():
    assert calculate_yield_at_current_price(3.375, 100, date(2033, 7, 3), OGGI) == \
        pytest.approx(0.03375)


def test_sous_le_pair_il_monte_au_dessus_du_pair_il_baisse():
    echeance = date(2030, 12, 28)
    # 4 ans pile : 4/96 + 1 % par an ; 4/104 - 1 % par an.
    assert calculate_yield_at_current_price(4, 96, echeance, OGGI) == \
        pytest.approx(4 / 96 + 0.01)
    assert calculate_yield_at_current_price(4, 104, echeance, OGGI) == \
        pytest.approx(4 / 104 - 0.01)


def test_zero_coupon_et_perpetuelle():
    assert calculate_yield_zero_coupon(81, date(2028, 12, 28), OGGI) == \
        pytest.approx((100 / 81) ** 0.5 - 1)
    assert calculate_yield_perpetual(6.125, 98) == pytest.approx(0.0625)


# --- DAYS360 d'Excel ------------------------------------------------------------

@pytest.mark.parametrize("debut,fin,jours", [
    (date(2026, 1, 1), date(2027, 1, 1), 360),
    (date(2028, 9, 21), date(2026, 5, 10), -851),      # E26 de la fiche x 360
    (date(2026, 1, 31), date(2026, 3, 31), 60),
    (date(2026, 1, 30), date(2026, 1, 31), 0),
    (date(2026, 1, 15), date(2026, 1, 31), 16),
    # Fin février = « dernier jour du mois », donc 30, comme tout 31 : règle NASD
    # d'Excel, appliquée à la date de DÉPART (ici l'échéance).
    (date(2027, 2, 28), date(2026, 12, 28), -62),
    (date(2028, 2, 29), date(2026, 12, 28), -422),
    (date(2028, 2, 28), date(2026, 12, 28), -420),     # 2028 bissextile : pas la fin
    (date(2026, 2, 28), date(2026, 3, 31), 30),
])
def test_days360_us_comme_excel(debut, fin, jours):
    assert days360(debut, fin, method_eu=False) == jours


# --- échéance passée ou le jour même --------------------------------------------

@pytest.mark.parametrize("echeance", [date(2026, 12, 1), date(2026, 12, 28), date(2020, 1, 1)])
def test_une_obligation_echue_n_a_plus_de_rendement(echeance):
    with pytest.raises(ValueError):
        calculate_yield_at_current_price(3, 99.5, echeance, OGGI)
    with pytest.raises(ValueError):
        calculate_yield_zero_coupon(99.5, echeance, OGGI)
    with pytest.raises(ValueError):
        calculate_yield_at_purchase(3, 99.5, OGGI, echeance)


# --- le nom saisi dans le classeur ----------------------------------------------

@pytest.mark.parametrize("nom,coupon", [
    ("Deutsche Post AG 3,375% - 03.07.33", 3.375),
    ("Dell 5,3 - 01.10.29", 5.3),
    ("POWER FIN  1,841 - 21.09.28", 1.841),
    ("COMMERZBANK AG 4 - 05.12.30", 4.0),
    ("COMMERZBANK 4 05/12/30", None),
    ("Stryker 3 3/8 - 01.11.35", 3.375),
    ("Stryker 3 3/8% - 01.11.35", 3.375),
    ("Stryker 1 1/8% 01.11.35", 1.125),
    ("BUND 0% - 15.08.30", 0.0),
    ("BUND 0 - 15.08.30", 0.0),
    ("Dominion", None),
])
def test_coupon_lu_dans_le_nom(nom, coupon):
    assert extract_coupon_from_name(nom) == coupon


@pytest.mark.parametrize("nom,echeance", [
    ("Deutsche Post AG 3,375% - 03.07.33", date(2033, 7, 3)),
    ("Realty Income Corp. 3,375% - 20.06.2031", date(2031, 6, 20)),
    ("COMMERZBANK 4 05/12/30", date(2030, 12, 5)),
    ("Enel 3,375% - 2033-07-03", date(2033, 7, 3)),
    ("Allianz 6,125%", None),
])
def test_echeance_lue_dans_le_nom(nom, echeance):
    assert extract_maturity_from_name(nom) == echeance
