"""« La fonte non risponde » non è « nessuna opportunità sul mercato ».

Il listing di Deutsche Börse non è mai vuoto : zero bond letti è un guasto, e
deve vedersi (statistiche, codice d'uscita del processo → stato sul sito)."""
import asyncio
import logging
import sys
from datetime import date

import pytest

import main as programma
from filter.criteria import ScanCriteria
from scanner import bond_scanner as module
from scanner.bond_scanner import BondScanner
from scanner.fitch_isin import FitchNoAnswer
from scanner.models import ScannedBond


def _bond(isin, currency="EUR"):
    return ScannedBond(isin=isin, name="Emittente " + isin, currency=currency, current_price=95.0,
                       coupon_rate=4.0, maturity_date=date(date.today().year + 5, 6, 15))


class Mercato:
    """Listing in memoria, per valuta (un'eccezione viene sollevata)."""
    listing = {}
    fitch = None            # eccezione, oppure None = tutti "A"
    avvio = None
    brave_quota_low, brave_remaining = False, None

    def __init__(self, headless=True):
        self.guasti = 0

    async def __aenter__(self):
        if self.avvio:
            raise self.avvio
        return self

    async def __aexit__(self, *args):
        return None

    @property
    def quota_exhausted(self):
        return self.guasti >= 5

    async def scan_market(self, currency, max_pages):
        trovati = self.listing.get(currency, [])
        if isinstance(trovati, Exception):
            raise trovati
        return list(trovati)

    async def enrich_bond(self, bond):
        return bond

    async def fetch_ratings(self, bond):
        if self.fitch:
            self.guasti += 1
            raise self.fitch
        bond.rating = bond.rating_display = "A"


@pytest.fixture
def mercato(monkeypatch):
    contati = []
    monkeypatch.setattr(module, "MarketScraper", Mercato)
    monkeypatch.setattr(module, "check_rate_limit", lambda: (True, 2))
    monkeypatch.setattr(module, "record_scan", lambda: contati.append(1))
    monkeypatch.setattr(module, "get_usage_info", lambda: "")
    for nome, valore in (("listing", {}), ("fitch", None), ("avvio", None)):
        monkeypatch.setattr(Mercato, nome, valore)
    Mercato.contati = contati
    return Mercato


def _scan(tmp_path, currencies=("EUR",)):
    scanner = BondScanner(ScanCriteria(currencies=list(currencies), min_rating="BBB"),
                          delay=0, dedup=False)
    scanner._brave_min_interval = 0
    return asyncio.run(scanner.scan(str(tmp_path / "r.xlsx")))


def test_una_valuta_muta_conta_come_errore(mercato, tmp_path):
    mercato.listing = {"EUR": [_bond("XS0000000001")], "USD": []}
    stats = _scan(tmp_path, ("EUR", "USD"))
    assert (stats["total_filtered"], stats["total_errors"]) == (1, 1)
    assert "error" in stats["by_currency"]["USD"] and "error" not in stats


@pytest.mark.parametrize("guasto", [[], TimeoutError("Page.goto")])
def test_deutsche_boerse_giu_non_e_una_scansione_riuscita(mercato, tmp_path, caplog, guasto):
    mercato.listing = {"EUR": guasto}
    with caplog.at_level(logging.INFO):
        stats = _scan(tmp_path)
    assert "Deutsche Börse" in stats["error"]
    # Il riepilogo prova al sito che il lavoro è arrivato in fondo.
    assert "RIEPILOGO" not in caplog.text


def test_fitch_giu_dall_inizio_non_e_una_scansione_riuscita(mercato, tmp_path):
    mercato.listing = {"EUR": [_bond("XS00000000%02d" % i) for i in range(9)]}
    mercato.fitch = FitchNoAnswer("TLS")
    stats = _scan(tmp_path)
    assert "Fitch" in stats["error"] and stats["total_errors"] == 5


def test_nessuna_opportunita_resta_una_scansione_riuscita(mercato, tmp_path, caplog):
    caro = _bond("XS0000000001")
    caro.current_price = 120.0
    mercato.listing = {"EUR": [caro]}
    with caplog.at_level(logging.INFO):
        stats = _scan(tmp_path)
    assert "error" not in stats and "RIEPILOGO" in caplog.text


def test_il_processo_esce_in_errore(mercato, tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["main.py", "--scan", "--currencies", "EUR", "--no-dedup",
                                      "--output", str(tmp_path / "r.xlsx")])
    with pytest.raises(SystemExit) as fine:
        asyncio.run(programma.main())
    assert fine.value.code == 1


def test_un_browser_che_non_parte_non_costa_una_scansione(mercato, tmp_path):
    mercato.avvio = RuntimeError("chromium assente")
    with pytest.raises(RuntimeError):
        _scan(tmp_path)
    assert mercato.contati == []
