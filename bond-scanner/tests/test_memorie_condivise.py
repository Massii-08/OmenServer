"""Le memorie del Scanner (consegnati, rifiutati, rating) sono file unici, letti e
scritti da più scansioni : nessuna deve cancellare il lavoro dell'altra, e un file
illeggibile non deve essere sostituito in silenzio."""
import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import pytest

from filter.criteria import ScanCriteria
from scanner import bond_scanner as module
from scanner.bond_scanner import BondScanner
from scanner.found_store import FoundStore
from scanner.models import ScannedBond
from scanner.rating_providers import _Cache
from scanner.seen_store import SeenStore


def _aggiungi(store, isin):
    if isinstance(store, FoundStore):
        store.add_many([ScannedBond(isin=isin, name="Emittente 1% 30")])
    elif isinstance(store, SeenStore):
        store.add_many([isin])
    else:
        store.set(isin, "A", "Fitch", "Fitch ISIN")


MEMORIE = pytest.mark.parametrize("classe", [FoundStore, SeenStore, _Cache])


@MEMORIE
def test_due_scansioni_simultanee_non_si_cancellano(tmp_path, classe):
    path = tmp_path / "m.json"
    prima, seconda = classe(path), classe(path)     # aperte insieme
    _aggiungi(prima, "XS0000000001")
    _aggiungi(seconda, "XS0000000002")
    assert set(json.loads(path.read_text())) == {"XS0000000001", "XS0000000002"}


def test_scritture_davvero_simultanee(tmp_path):
    path = tmp_path / "m.json"
    isins = ["XS%010d" % i for i in range(48)]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda isin: SeenStore(path).add_many([isin]), isins))
    assert set(json.loads(path.read_text())) == set(isins)


@MEMORIE
def test_un_file_illeggibile_e_messo_da_parte(tmp_path, classe):
    path = tmp_path / "m.json"
    path.write_text('{"XS0000000001": {"date": "2026-1')
    _aggiungi(classe(path), "XS0000000002")
    assert set(json.loads(path.read_text())) == {"XS0000000002"}
    conservati = [p for p in tmp_path.iterdir() if "XS0000000001" in p.read_text()]
    assert len(conservati) == 1


@MEMORIE
def test_una_scrittura_interrotta_lascia_il_vecchio_file(tmp_path, monkeypatch, classe):
    path = tmp_path / "m.json"
    _aggiungi(classe(path), "XS0000000001")
    store = classe(path)

    def disco_pieno(self, data, *args, **kwargs):
        with open(self, "w") as f:
            f.write(data[:10])
        raise OSError("No space left on device")
    monkeypatch.setattr(type(path), "write_text", disco_pieno)
    with pytest.raises(OSError):
        _aggiungi(store, "XS0000000002")
    monkeypatch.undo()
    assert set(json.loads(path.read_text())) == {"XS0000000001"}


def test_svuotata_durante_una_scansione_resta_svuotata(tmp_path):
    """Il pulsante « Oublier les rejetés » cancella il file mentre uno scan gira."""
    path = tmp_path / "m.json"
    _aggiungi(SeenStore(path), "XS0000000001")
    in_corso = SeenStore(path)
    path.unlink()
    _aggiungi(in_corso, "XS0000000002")
    assert set(json.loads(path.read_text())) == {"XS0000000002"}


class Mercato:
    """Listing EUR in cui la pagina di dettaglio rivela un'emissione in USD."""
    quota_exhausted = brave_quota_low = False
    brave_remaining = None

    def __init__(self, headless=True):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def scan_market(self, currency, max_pages):
        return [ScannedBond(isin=isin, name="Emittente", currency="EUR", current_price=95.0,
                            maturity_date=date(date.today().year + 5, 6, 15))
                for isin in ("XS0000000001", "XS0000000002")]

    async def enrich_bond(self, bond):
        bond.coupon_rate = 4.0 if bond.isin.endswith("1") else 0.5
        bond.currency = "USD" if bond.isin.endswith("1") else "EUR"


def test_un_titolo_di_un_altra_valuta_non_sparisce_per_60_giorni(tmp_path, monkeypatch):
    """Scartato dallo scan EUR perché emesso in USD : lo scan USD deve vederlo."""
    monkeypatch.setattr(module, "MarketScraper", Mercato)
    monkeypatch.setattr(module, "check_rate_limit", lambda: (True, 2))
    monkeypatch.setattr(module, "record_scan", lambda: None)
    monkeypatch.setattr(module, "get_usage_info", lambda: "")
    scanner = BondScanner(ScanCriteria(currencies=["EUR"]), delay=0, dedup=False)
    scanner.seen_store = seen = SeenStore(tmp_path / "seen.json")
    asyncio.run(scanner.scan(str(tmp_path / "r.xlsx")))
    assert not seen.contains("XS0000000001")
    assert seen.contains("XS0000000002")            # rendimento troppo basso, lui sì
