"""Data di scadenza ESATTA dei finalisti (audit del 22/12/2026).

Il listing Deutsche Börse dà solo l'ANNO ("2% 24/26") : la scadenza era fissata
al 31/12, e il rendimento di un bond corto ne usciva falsato. Nessuna rete qui :
la pagina di dettaglio è una registrazione reale (tests/fixtures/).
"""
import asyncio
import json
import os
from datetime import date, timedelta

import openpyxl
import pytest

from excel.report_generator import ReportGenerator
from filter.criteria import ScanCriteria
from scanner import bond_scanner as module
from scanner.bond_scanner import BondScanner
from scanner.market_scraper import MarketScraper
from scanner.models import ScannedBond

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures",
                       "detail_page_DE0001102507.json")
ISIN = "DE0001102507"
YEAR = date.today().year


def _page():
    with open(FIXTURE, encoding="utf-8") as handle:
        return json.load(handle)


def _listed(isin=ISIN, name="Deutschland, Bundesrepublik 2% 20/30"):
    return MarketScraper()._parse_bond_item(
        {"isin": isin, "name": {"originalValue": name}}, "EUR")


# --- lettura della pagina registrata --------------------------------------- #

def test_il_listing_da_una_scadenza_dichiarata_approssimativa():
    bond = _listed()
    assert bond.maturity_date == date(2030, 12, 31)
    assert bond.maturity_approx is True


def test_la_pagina_di_dettaglio_registrata_da_la_data_esatta():
    bond = _listed()
    MarketScraper()._enrich_from_api(bond, _page())
    assert bond.maturity_date == date(2030, 8, 15)
    assert bond.maturity_approx is False


def test_un_altro_anno_o_un_altro_titolo_non_viene_creduto():
    altro_anno = _listed(name="Deutschland, Bundesrepublik 2% 20/31")
    MarketScraper()._enrich_from_api(altro_anno, _page())
    assert altro_anno.maturity_date == date(2031, 12, 31)
    assert altro_anno.maturity_approx is True

    altro_isin = _listed(isin="DE0001102999")
    MarketScraper()._enrich_from_api(altro_isin, _page())
    assert altro_isin.maturity_approx is True


def test_due_date_contraddittorie_restano_approssimative():
    page = {"https://x/a?isin=" + ISIN: {"maturity": "2030-08-15"},
            "https://x/b?isin=" + ISIN: {"maturity": "2030-02-15"}}
    bond = _listed()
    MarketScraper()._enrich_from_api(bond, page)
    assert bond.maturity_approx is True


# --- la scansione, con uno scraper finto ------------------------------------ #

class FakeScraper:
    """Listing + pagine di dettaglio in memoria : conta le visite."""
    listing = []
    exact = {}
    visits = []
    quota_exhausted = brave_quota_low = False
    brave_remaining = None

    def __init__(self, headless=True):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def scan_market(self, currency, max_pages):
        return list(self.listing)

    async def fetch_ratings(self, bond):
        bond.rating = bond.rating_display = "AA"

    async def enrich_bond(self, bond):
        self.visits.append(bond.isin)
        found = self.exact.get(bond.isin)
        if isinstance(found, Exception):
            raise found
        if found:
            bond.maturity_date, bond.maturity_approx = found, False


def _bond(isin, coupon, year, approx=True, price=100.0):
    return ScannedBond(isin=isin, name="Emittente " + isin, currency="EUR",
                       current_price=price, coupon_rate=coupon,
                       maturity_date=date(year, 12, 31), maturity_approx=approx)


@pytest.fixture
def scan(monkeypatch, tmp_path):
    monkeypatch.setattr(module, "MarketScraper", FakeScraper)
    monkeypatch.setattr(module, "check_rate_limit", lambda: (True, 2))
    monkeypatch.setattr(module, "record_scan", lambda: None)
    monkeypatch.setattr(module, "get_usage_info", lambda: "")

    def run(listing, exact=None, target=2, **attrs):
        FakeScraper.listing, FakeScraper.exact = listing, exact or {}
        FakeScraper.visits = []
        scanner = BondScanner(
            criteria=ScanCriteria(currencies=["EUR"], max_price=101,
                                  min_yield=0.0, max_maturity_years=20,
                                  min_rating="BBB-"),
            delay=0, target_count=target, dedup=False)
        scanner._brave_min_interval = 0
        for key, value in attrs.items():
            setattr(scanner, key, value)
        out = str(tmp_path / "out.xlsx")
        stats = asyncio.run(scanner.scan(out))
        rows = {}
        if stats.get("output_file"):
            ws = openpyxl.load_workbook(out)["Euro"]
            for row in range(4, ws.max_row + 1):
                rows[ws["D%d" % row].value] = ws[row]
        return rows, FakeScraper.visits, stats
    return run


def test_solo_i_finalisti_sono_visitati_e_il_rendimento_e_ricalcolato(scan):
    listing = [_bond("ALTO1", 9.0, YEAR + 5, price=90.0),
               _bond("ALTO2", 8.0, YEAR + 5, price=90.0)] + [
        _bond("BASSO%d" % i, 1.0, YEAR + 5) for i in range(20)]
    exact = {"ALTO1": date(YEAR + 5, 2, 1), "ALTO2": date(YEAR + 5, 3, 1)}
    rows, visits, _ = scan(listing, exact)
    assert sorted(visits) == ["ALTO1", "ALTO2"]
    assert set(rows) == {"ALTO1", "ALTO2"}
    # 9 % a 90 : più corto del 31/12 -> rimborso prima -> rendimento più alto.
    reference = _bond("X", 9.0, YEAR + 5, price=90.0)
    BondScanner(dedup=False)._calculate_yield(reference)
    assert rows["ALTO1"][5].value > round(reference.calculated_yield, 4)
    assert rows["ALTO1"][9].value == "01.02.%d" % (YEAR + 5)


def test_un_corto_senza_data_esatta_non_e_classificato(scan):
    listing = [_bond("CORTO", 9.0, YEAR + 1), _bond("LUNGO1", 5.0, YEAR + 6),
               _bond("LUNGO2", 4.0, YEAR + 6)]
    exact = {"CORTO": RuntimeError("pagina muta"),
             "LUNGO1": date(YEAR + 6, 5, 1)}
    rows, visits, stats = scan(listing, exact)
    assert set(rows) == {"LUNGO1", "LUNGO2"}
    assert stats["approx_excluded"] == 1
    assert visits.count("CORTO") == 1               # nessun accanimento
    # LUNGO2 : data non trovata, ma oltre 18 mesi -> consegnato e DICHIARATO.
    assert rows["LUNGO2"][9].value == "≈ %d (appross.)" % (YEAR + 6)
    assert "≈" in rows["LUNGO2"][5].number_format
    assert "≈" not in rows["LUNGO1"][5].number_format


def test_un_corto_con_data_esatta_e_classificato(scan):
    rows, _, _ = scan([_bond("CORTO", 5.0, YEAR + 1)],
                      {"CORTO": date(YEAR + 1, 11, 30)})
    assert set(rows) == {"CORTO"}


def test_la_data_esatta_puo_far_uscire_dai_criteri(scan):
    scaduto = date.today() - timedelta(days=1)
    listing = [_bond("SCADUTO", 9.0, YEAR + 1), _bond("BUONO", 5.0, YEAR + 6)]
    rows, _, _ = scan(listing, {"SCADUTO": scaduto,
                                "BUONO": date(YEAR + 6, 5, 1)}, target=1)
    assert set(rows) == {"BUONO"}


def test_il_numero_di_visite_ha_un_tetto(scan):
    listing = [_bond("B%03d" % i, 5.0 + i / 100.0, YEAR + 1) for i in range(80)]
    rows, visits, _ = scan(listing, {}, target=2, detail_budget=7)
    assert len(visits) == 7 and rows == {}


def test_una_data_gia_esatta_non_costa_una_visita(scan):
    rows, visits, _ = scan([_bond("E", 5.0, YEAR + 1, approx=False)])
    assert set(rows) == {"E"} and visits == []


def test_excel_le_colonne_storiche_non_si_spostano(tmp_path):
    out = str(tmp_path / "x.xlsx")
    ReportGenerator().generate([_bond("E", 5.0, YEAR + 6)], out)
    ws = openpyxl.load_workbook(out)["Euro"]
    assert [ws.cell(3, c).value for c in (4, 6, 7, 8, 9, 10)] == [
        "ISIN", "Yield", "Rating (fonte)", "Volume", "Min. pie", "Scadenza"]
    assert ws["B4"].value.endswith("31.12.%02d" % ((YEAR + 6) % 100))
