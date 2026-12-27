"""« Fitch non risponde » non è « Fitch non dà un rating ».

Un bond scartato finisce nel seen_store : invisibile per 60 giorni. Un blip di
rete non deve costare 60 giorni a un buon titolo."""
import asyncio
from datetime import date

import openpyxl
import pytest

from excel.report_generator import ReportGenerator
from filter.criteria import ScanCriteria
from scanner import bond_scanner as module
from scanner.bond_scanner import BondScanner
from scanner.fitch_isin import FitchIsinClient
from scanner.market_scraper import MarketScraper
from scanner.models import ScannedBond
from scanner.rating_providers import _Cache

A, B, C = "XS0000000001", "XS0000000002", "XS0000000003"
VUOTO = {"data": {"search": {"totalHits": 0, "entity": [], "issue": []}}}


def _rating(code):
    return {"data": {"search": {"totalHits": 1, "issue": [], "entity": [{"name": "X", "ratings": [
        {"ratingTypeDescription": "Long Term Issuer Default Rating", "ratingCode": code}]}]}}}


class Risposta:
    def __init__(self, corpo, status=200):
        self.corpo, self.status_code = corpo, status

    def json(self):
        if self.corpo is None:
            raise ValueError("pagina HTML")
        return self.corpo


class Sessione:
    def __init__(self, per_isin):
        self.per_isin = per_isin

    def post(self, url, json=None, **kwargs):
        risposta = self.per_isin[json["variables"]["t"]]
        if isinstance(risposta, Exception):
            raise risposta
        return risposta


def _client(tmp_path, per_isin):
    client = FitchIsinClient(cache=_Cache(tmp_path / "rating.json"))
    client._session = Sessione(per_isin)
    return client


@pytest.fixture(autouse=True)
def senza_attese(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)


@pytest.mark.parametrize("guasto", [
    ConnectionError("TLS"), Risposta(None, 403), Risposta(None, 500), Risposta(None),
    Risposta({"data": None, "errors": [{"message": "x"}]}),
    Risposta({"data": {"search": None}, "errors": [{"message": "x"}]}),
    Risposta({"data": {"search": {"totalHits": 3, "entity": None, "issue": None}},
              "errors": [{"message": "x"}]}),
    Risposta({"data": {"search": {"totalHits": 1, "issue": [], "entity": [
        {"name": "X", "ratings": None}]}}, "errors": [{"message": "x"}]})])
def test_senza_risposta_non_si_sa_niente(tmp_path, guasto):
    client = _client(tmp_path, {A: guasto})
    with pytest.raises(Exception) as errore:        # None vorrebbe dire « non coperto »
        client.fetch(A)
    assert type(errore.value).__name__ == "FitchNoAnswer"
    assert client.cache.get(A) is None
    assert client._consecutive_fail == 1


class Mercato(MarketScraper):
    """Il vero scraper, con un listing in memoria e un Fitch finto."""
    client = None
    listing = []

    def __init__(self, headless=True):
        self._fitch_client = self.client

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def scan_market(self, currency, max_pages):
        return list(self.listing)

    async def enrich_bond(self, bond):
        return bond


def _bond(isin):
    return ScannedBond(isin=isin, name="Emittente " + isin, currency="EUR", current_price=95.0,
                       coupon_rate=4.0, maturity_date=date(date.today().year + 5, 6, 15))


def _scan(monkeypatch, tmp_path, per_isin):
    from scanner.seen_store import SeenStore
    monkeypatch.setattr(module, "MarketScraper", Mercato)
    monkeypatch.setattr(module, "check_rate_limit", lambda: (True, 2))
    monkeypatch.setattr(module, "record_scan", lambda: None)
    monkeypatch.setattr(module, "get_usage_info", lambda: "")
    Mercato.client = _client(tmp_path, per_isin)
    Mercato.listing = [_bond(isin) for isin in per_isin]
    seen = SeenStore(tmp_path / "seen.json")
    scanner = BondScanner(ScanCriteria(currencies=["EUR"], min_rating="BBB"), delay=0,
                          dedup=False)
    scanner.seen_store = seen
    scanner._brave_min_interval = 0
    stats = asyncio.run(scanner.scan(str(tmp_path / "r.xlsx")))
    return stats, SeenStore(tmp_path / "seen.json")


def test_un_blip_di_fitch_non_scarta_il_bond_per_60_giorni(monkeypatch, tmp_path):
    stats, seen = _scan(monkeypatch, tmp_path, {
        A: ConnectionError("TLS"), B: Risposta(_rating("A")), C: Risposta(VUOTO)})
    # Solo quello che Fitch dice di non coprire viene messo da parte.
    assert [seen.contains(isin) for isin in (A, B, C)] == [False, False, True]
    assert (stats["total_filtered"], stats["total_discarded"], stats["total_errors"]) == (1, 1, 1)


def test_fitch_giu_ferma_lo_scan_e_lo_dice(monkeypatch, tmp_path):
    """Cinque richieste fallite di fila : ci si ferma, niente va nel seen_store e
    il file dice la causa vera."""
    isins = ["XS00000001%02d" % i for i in range(12)]
    risposte = dict.fromkeys(isins, ConnectionError("TLS"))
    risposte[isins[0]] = Risposta(_rating("A"))
    stats, seen = _scan(monkeypatch, tmp_path, risposte)
    assert seen.count() == 0
    assert (stats["total_filtered"], stats["total_errors"]) == (1, 5)
    avviso = openpyxl.load_workbook(tmp_path / "r.xlsx")["Euro"]["A1"].value
    assert "FITCH NON RISPONDE" in avviso and "RISULTATI PARZIALI" in avviso


def test_i_risultati_parziali_sono_dichiarati_nel_file(tmp_path):
    out = str(tmp_path / "x.xlsx")
    ReportGenerator().generate([_bond(A)], out, timed_out=True)
    wb = openpyxl.load_workbook(out)
    assert all("RISULTATI PARZIALI" in wb[f]["A1"].value for f in ("Euro", "USD", "GBP"))
    assert wb["Euro"]["D4"].value == A              # la tabella non si sposta
    ReportGenerator().generate([_bond(A)], out)
    assert openpyxl.load_workbook(out)["Euro"]["A1"].value is None
