"""Seconda revisione del 22/12/2026 : data straniera, 18 mesi veri, Excel intero."""
from datetime import date

import openpyxl
import pytest

from excel.report_generator import ReportGenerator
from scanner import bond_scanner as module
from scanner.bond_scanner import BondScanner
from scanner.market_scraper import MarketScraper
from scanner.models import ScannedBond

A, B = "DE0001102507", "DE0001102999"
URL = "https://x/master_data?isin=" + A


def _listed(name="Deutschland, Bundesrepublik 2% 20/30"):
    return MarketScraper()._parse_bond_item(
        {"isin": A, "name": {"originalValue": name}}, "EUR")


@pytest.mark.parametrize("body", [
    {"isin": A, "similar": [{"isin": B, "maturityDate": "2030-03-01"}]},
    {"isin": A, "promo": {"endDate": "2030-03-01"}},
    {"maturity": "2030-03-01"},
])
def test_la_data_di_un_altro_oggetto_non_e_mai_creduta(body):
    bond = _listed()
    MarketScraper()._enrich_from_api(bond, {URL: body})
    assert bond.maturity_date == date(2030, 12, 31) and bond.maturity_approx is True


def test_senza_anno_nel_nome_una_data_straniera_non_diventa_esatta():
    bond = _listed("Deutschland, Bundesrepublik 2%")
    assert bond.maturity_date is None
    MarketScraper()._enrich_from_api(
        bond, {URL: {"similar": [{"isin": B, "maturityDate": "2030-03-01"}]}})
    assert bond.maturity_date is None
    MarketScraper()._enrich_from_api(bond, {URL: {"isin": A, "maturity": "2030-08-15"}})
    assert bond.maturity_date == date(2030, 8, 15) and bond.maturity_approx is False


def test_la_data_del_titolo_vince_accanto_ai_titoli_simili():
    bond = _listed()
    MarketScraper()._enrich_from_api(bond, {URL: {"data": [
        {"isin": B, "maturity": "2030-03-01"}, {"ISIN": A.lower(), "maturity": "2030-08-15"}]}})
    assert bond.maturity_date == date(2030, 8, 15) and bond.maturity_approx is False


def test_due_date_dello_stesso_titolo_restano_approssimative():
    bond = _listed()
    MarketScraper()._enrich_from_api(bond, {URL: [
        {"isin": A, "maturity": "2030-08-15"}, {"isin": A, "maturity": "2030-02-15"}]})
    assert bond.maturity_approx is True


@pytest.mark.parametrize("today,year,short", [
    (date(2026, 7, 2), 2028, True),       # 548 giorni, ma i 18 mesi finiscono il 2/1
    (date(2026, 7, 1), 2028, False),
    (date(2026, 6, 30), 2028, False),
])
def test_diciotto_mesi_di_calendario(monkeypatch, today, year, short):
    class Fixed(date):
        @classmethod
        def today(cls):
            return today
    monkeypatch.setattr(module, "date", Fixed)
    bond = ScannedBond(isin=A, name="x", maturity_date=date(year, 12, 31), maturity_approx=True)
    assert BondScanner._too_short_to_guess(bond) is short


def test_fine_mese():
    from scanner.models import add_months
    assert add_months(date(2026, 8, 31), 18) == date(2028, 2, 29)
    assert add_months(date(2026, 12, 31), 18) == date(2028, 6, 30)


def _bonds():
    return [ScannedBond(isin=A, name="x", currency="EUR", current_price=99.0,
                        coupon_rate=2.0, maturity_date=date(2032, 1, 1))]


def test_un_salvataggio_interrotto_non_lascia_nessun_excel(tmp_path, monkeypatch):
    out = tmp_path / "r.xlsx"
    real = openpyxl.Workbook.save

    def broken(self, path):
        real(self, path)
        with open(path, "r+b") as handle:
            handle.truncate(500)
        raise KeyboardInterrupt
    monkeypatch.setattr(openpyxl.Workbook, "save", broken)
    with pytest.raises(KeyboardInterrupt):
        ReportGenerator().generate(_bonds(), str(out))
    assert list(tmp_path.iterdir()) == []


def test_un_excel_troncato_in_silenzio_non_sostituisce_il_precedente(tmp_path, monkeypatch):
    out = tmp_path / "r.xlsx"
    ReportGenerator().generate(_bonds(), str(out))
    before = out.read_bytes()
    real = openpyxl.Workbook.save

    def truncated(self, path):
        real(self, path)
        with open(path, "r+b") as handle:
            handle.truncate(500)
    monkeypatch.setattr(openpyxl.Workbook, "save", truncated)
    with pytest.raises(Exception):
        ReportGenerator().generate(_bonds(), str(out))
    assert out.read_bytes() == before and len(list(tmp_path.iterdir())) == 1
