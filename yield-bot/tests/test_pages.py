"""Lecture des pages : le prix écrit est celui de CETTE obligation, ou aucun.

Une seule page de navigateur sert à toutes les obligations. Un chargement raté, une
page d'erreur ou la réponse d'un autre titre ne doivent jamais donner un prix."""
import asyncio
import json
from datetime import date
from pathlib import Path

import pytest

from excel.processor import BondExcelProcessor
from scraper.boerse_scraper import BoerseScraper
from tests.outils import ISINS, classeur, ligne

NOUS, AUTRE = ISINS[0], ISINS[1]
API = "https://api.live.deutsche-boerse.com/v1/data/"


def cotation(isin):
    return f"{API}quote_box/single?isin={isin}&mic=XFRA"


class Reponse:
    def __init__(self, url, corps, status=200):
        self.url, self.corps, self.status = url, corps, status
        self.headers = {"content-type": "application/json"}

    async def json(self):
        return self.corps


class Page:
    """La page Playwright : garde l'ancien document si la navigation échoue."""
    h1 = None

    def __init__(self, sites):
        self.sites, self.url, self.texte, self.ecouteurs = sites, "about:blank", "", []

    def on(self, evenement, f):
        self.ecouteurs.append(f)

    def remove_listener(self, evenement, f):
        self.ecouteurs.remove(f)

    async def goto(self, url, **kwargs):
        site = self.sites[url.rsplit("/", 1)[1].upper()]
        if isinstance(site, Exception):
            raise site
        self.url, self.texte, self.h1 = url, site.get("texte", ""), site.get("h1")
        for adresse, corps in site.get("api", ()):
            for f in list(self.ecouteurs):
                await f(Reponse(adresse, corps))
        return Reponse(url, None, site.get("status", 200))

    async def wait_for_load_state(self, *args, **kwargs):
        pass

    wait_for_timeout = wait_for_load_state

    async def inner_text(self, selecteur, **kwargs):
        return self.texte

    def locator(self, selecteur):
        page = self

        class H1:
            async def inner_text(self, **kwargs):
                if page.h1 is None:
                    raise TimeoutError("pas de titre")
                return page.h1
        return type("Selection", (), {"first": H1()})


def lire(sites, *isins):
    scraper = BoerseScraper()
    scraper._page = Page(sites)

    async def tout():
        return [await scraper.get_bond_data(isin) for isin in isins]
    return asyncio.run(tout())


def test_une_page_qui_ne_charge_pas_ne_rend_pas_le_prix_de_la_precedente():
    lus = lire({AUTRE: {"texte": "Last price\n99.50"}, NOUS: TimeoutError("Page.goto")}, AUTRE, NOUS)
    assert lus[0].current_price == 99.5
    assert lus[1].current_price is None and lus[1].error


@pytest.mark.parametrize("status", [404, 503])
def test_une_page_d_erreur_n_est_pas_lue(status):
    bond, = lire({NOUS: {"status": status, "texte": "Page not found\nPopular bonds, last price\n101.25"}}, NOUS)
    assert bond.current_price is None and str(status) in bond.error


def test_un_titre_absent_du_site_ne_laisse_rien_dans_le_classeur():
    """Vraie page du site pour un ISIN inconnu : 404 et ce titre-là."""
    bond, = lire({NOUS: {"status": 404, "h1": "Content not available",
                         "texte": "Content not available"}}, NOUS)
    assert (bond.name, bond.currency, bond.current_price) == ("", None, None)
    assert "404" in bond.error


BUND_ZERO = "DE0001102580"
VRAIES = json.loads((Path(__file__).parent / "fixtures" / f"deutsche_boerse_{BUND_ZERO}.json")
                    .read_text(encoding="utf-8"))


def test_vraies_reponses_du_site():
    """Aucune des quatre ne donne le prix : il vient toujours du texte de la page."""
    bond, = lire({BUND_ZERO: {"api": VRAIES.items(), "texte": "Last price\n81.25"}}, BUND_ZERO)
    assert (bond.name, bond.currency) == ("Deutschland, Bundesrepublik", "EUR")
    assert (bond.issue_date, bond.maturity_date) == (date(2022, 1, 7), date(2032, 2, 15))
    assert (bond.current_price, bond.volume) == (81.25, "31000000000.0")
    assert bond.coupon_rate is None         # le site dit null : inconnu, pas 0 %
    assert bond.min_piece is None           # « 0 » n'est pas une coupure


@pytest.mark.parametrize("api", [
    # réponse en retard de la page précédente, encore ouverte quand on change de titre
    [(cotation(AUTRE), {"lastPrice": 88.0, "coupon": 9.0}), (cotation(NOUS), {"lastPrice": 101.0, "coupon": 3.0})],
    # titres semblables listés avec le nôtre
    [(API + "similar", {"data": [{"isin": AUTRE, "lastPrice": 88.0, "coupon": 9.0},
                                 {"isin": NOUS, "lastPrice": 101.0, "coupon": 3.0}]})],
    # bandeau du site (indices, contrats à terme), arrivé le premier
    [(API + "header", {"name": "Euro-Bund-Future", "last": 130.5}), (cotation(NOUS), {"lastPrice": 101.0, "coupon": 3.0})],
], ids=["en retard", "semblables", "bandeau"])
def test_les_chiffres_d_un_autre_titre_sont_ignores(api):
    bond, = lire({NOUS: {"api": api}}, NOUS)
    assert (bond.current_price, bond.coupon_rate) == (101.0, 3.0)


def test_une_obligation_non_cotee_ne_prend_pas_le_prix_du_bandeau():
    bond, = lire({NOUS: {"texte": "Last price\n-", "api": [
        (API + "header", {"name": "Euro-Bund-Future", "last": 130.5}),
        (cotation(NOUS), {"lastPrice": None, "coupon": 3.0})]}}, NOUS)
    assert bond.current_price is None and bond.error


def test_une_reponse_anonyme_sert_encore_a_defaut():
    bond, = lire({NOUS: {"api": [(API + "price", {"lastPrice": 99.0})]}}, NOUS)
    assert bond.current_price == 99.0


@pytest.mark.parametrize("texte, prix", [
    ("Last price\n99.50", 99.5),
    ("Last price 99,03 %", 99.03),
    ("Nominal volume\n100,000\nLast price\n99.50", 99.5),       # le volume n'est pas un prix
    ("Nominal volume\n100,000\nLast price\n-\nChange\n-", None),  # pas coté : pas de prix
    ("Last price\n27.12.2026 17:30\n99.50", 99.5),              # une date non plus
    ("Last price 27.12.2026 99.50", 99.5),
    ("Price of 1,000,000 units\n1.234,56", None),
    ("Close price\nDAX 24,123.45", None),
    ("Previous close\n98.20\nLast price\n99.03", 99.03),
])
def test_prix_lu_dans_le_texte_de_la_page(texte, prix):
    bond, = lire({NOUS: {"texte": texte}}, NOUS)
    assert bond.current_price == prix


@pytest.mark.parametrize("champs, attendu", [
    ({"minimumTradableUnit": 0, "minimumDenomination": 1000}, "1k"),
    ({"lotSize": 1}, None), ({"smallestUnit": 0.01}, None), ({"denomination": 100}, "100")])
def test_coupure_minimale(tmp_path, champs, attendu):
    """Un nombre de lots ou un zéro n'est pas une coupure : la case reste vide."""
    bond, = lire({NOUS: {"api": [(cotation(NOUS), {"lastPrice": 99.0, **champs})]}}, NOUS)
    processor = BondExcelProcessor(classeur(tmp_path / "lista.xlsx", [ligne(NOUS)]))
    processor.wb["Euro"]["I4"].value = None
    processor.fill_empty_fields("Euro", 4, bond)
    assert processor.wb["Euro"]["I4"].value == attendu


@pytest.mark.parametrize("champs, attendu", [
    ({"issueCurrency": "USD", "tradingCurrency": "EUR", "currency": "EUR"}, "USD"),
    ({"tradingCurrency": "EUR"}, None)])
def test_devise_d_emission_pas_de_cotation(champs, attendu):
    bond, = lire({NOUS: {"api": [(cotation(NOUS), {"lastPrice": 99.0, **champs})]}}, NOUS)
    assert bond.currency == attendu


@pytest.mark.parametrize("texte, coupon", [
    ("Coupon\n-\nAccrued interest\n1.23 %", None),      # l'intérêt couru n'est pas le coupon
    ("Coupon\nAccrued interest 1.23 %", None),
    ("Kupon\n-\nStückzinsen 1,23 %", None),
    ("Accrued interest\n1.23 %\nCoupon\n3.5 %", 3.5),
    ("Interest rate 3,5 %", 3.5), ("Kupon\n3,5 %", 3.5)])
def test_coupon_lu_dans_le_texte_de_la_page(texte, coupon):
    bond, = lire({NOUS: {"texte": f"Last price\n99.50\n{texte}"}}, NOUS)
    assert (bond.current_price, bond.coupon_rate) == (99.5, coupon)
