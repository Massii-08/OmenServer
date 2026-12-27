"""La pagina di dettaglio parla anche di altri titoli (simili, risposta in ritardo
della pagina precedente) : cedola e valuta devono essere quelle del bond chiesto."""
from datetime import date

import pytest

from scanner.market_scraper import MarketScraper
from scanner.models import ScannedBond

NOSTRO, ALTRO = "XS0000000001", "XS0000000002"
API = "https://api.live.deutsche-boerse.com/v1/data/"


def _chiesto(isin):
    return f"{API}master_data_bond?isin={isin}"


@pytest.mark.parametrize("risposte", [
    {_chiesto(ALTRO): {"coupon": 9.0, "issueCurrency": "USD"},
     _chiesto(NOSTRO): {"coupon": 3.0, "issueCurrency": "EUR"}},
    {_chiesto(NOSTRO): {"coupon": 3.0, "issueCurrency": "EUR"},
     _chiesto(ALTRO): {"coupon": 9.0, "issueCurrency": "USD"}},
    {API + "similar": {"data": [{"isin": ALTRO, "coupon": 9.0, "issueCurrency": "USD"},
                                {"isin": NOSTRO, "coupon": 3.0, "issueCurrency": "EUR"}]}},
    {API + "header": {"name": "Euro-Bund-Future", "coupon": 6.0},
     _chiesto(NOSTRO): {"coupon": 3.0, "issueCurrency": "EUR"}},
], ids=["in ritardo", "dopo", "simili", "testata"])
def test_i_dati_di_un_altro_titolo_sono_ignorati(risposte):
    bond = ScannedBond(isin=NOSTRO, name="Emittente", currency="EUR", current_price=95.0,
                       maturity_date=date(2033, 6, 15))
    MarketScraper()._enrich_from_api(bond, risposte)
    assert (bond.coupon_rate, bond.currency) == (3.0, "EUR")


def test_una_cedola_sconosciuta_non_viene_dalla_testata():
    bond = ScannedBond(isin=NOSTRO, current_price=95.0)
    MarketScraper()._enrich_from_api(bond, {
        API + "header": {"name": "Euro-Bund-Future", "coupon": 6.0},
        _chiesto(NOSTRO): {"coupon": None, "issueCurrency": "EUR"}})
    assert bond.coupon_rate is None


def test_una_risposta_anonima_serve_ancora_in_mancanza_d_altro():
    bond = ScannedBond(isin=NOSTRO, current_price=95.0)
    MarketScraper()._enrich_from_api(bond, {API + "master": {"coupon": 3.0}})
    assert bond.coupon_rate == 3.0
