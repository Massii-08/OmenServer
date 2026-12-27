"""Il Bond Scanner e il Yield Bot hanno due copie dello stesso calcolo : devono
dare lo stesso numero, altrimenti lo scanner propone un yield che il Yield Bot
poi smentisce."""
import importlib.util
import os
from datetime import date

import pytest

from calculator import yield_calculator as scanner
from calculator.days360 import days360

YIELD_BOT = os.path.join(os.path.dirname(__file__), "..", "..", "yield-bot", "calculator")
OGGI = date(2026, 12, 28)
SCADENZE = [date(2026, 12, 29), date(2027, 2, 28), date(2028, 2, 28), date(2028, 2, 29),
            date(2029, 8, 31), date(2030, 12, 31), date(2033, 7, 3)]


def _copia(nome):
    spec = importlib.util.spec_from_file_location(
        "yb_" + nome, os.path.join(YIELD_BOT, nome + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_fine_febbraio_come_excel():
    assert days360(date(2027, 2, 28), OGGI, method_eu=False) == -62
    assert days360(date(2028, 2, 29), OGGI, method_eu=False) == -422
    assert days360(date(2028, 2, 28), OGGI, method_eu=False) == -420


@pytest.mark.parametrize("scadenza", SCADENZE)
@pytest.mark.parametrize("oggi", [OGGI, date(2026, 1, 31), date(2026, 2, 28)])
def test_le_due_copie_danno_lo_stesso_numero(scadenza, oggi, monkeypatch):
    giorni, yb = _copia("days360"), _copia("yield_calculator")
    monkeypatch.setattr(yb, "days360", giorni.days360)
    assert giorni.days360(scadenza, oggi, method_eu=False) == \
        days360(scadenza, oggi, method_eu=False)
    for cedola, prezzo in ((3.375, 97.2), (1.0, 101.4), (5.0, 100.0)):
        assert yb.calculate_yield_at_current_price(cedola, prezzo, scadenza, oggi) == \
            scanner.calculate_yield_at_current_price(cedola, prezzo, scadenza, oggi)
    assert yb.calculate_yield_zero_coupon(88.0, scadenza, oggi) == \
        scanner.calculate_yield_zero_coupon(88.0, scadenza, oggi)


@pytest.mark.parametrize("scadenza", [OGGI, date(2026, 12, 1)])
def test_un_obbligazione_scaduta_non_ha_piu_yield(scadenza):
    with pytest.raises(ValueError):
        scanner.calculate_yield_at_current_price(3, 99.5, scadenza, OGGI)
    with pytest.raises(ValueError):
        scanner.calculate_yield_zero_coupon(99.5, scadenza, OGGI)
