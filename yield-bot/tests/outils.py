"""Classeur d'essai et faux navigateur : aucun test ne touche au réseau."""
from datetime import date

import openpyxl

from bot import yield_bot as module
from bot.yield_bot import YieldBot
from scraper.models import BondData

ISINS = ["DE0001102507", "XS2644423035", "US25746UCY38", "FR0013508470"]


def classeur(chemin, lignes):
    """Feuille « Euro » (données dès la ligne 4). ``lignes`` : colonnes A, B, C…"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Euro"
    ws.append(["Lista acquisti"])
    ws.append([])
    ws.append(["PAPY", "Nome", "Emissione", "ISIN", "Prezzo", "Yield", "Rating",
               "Volume", "Pezzo"])
    for ligne in lignes:
        ws.append(ligne)
    wb.save(str(chemin))
    return str(chemin)


def ligne(isin, prix=90.0, nom="Emittente AG 3% - 15.06.35", rating="A"):
    return [None, nom, "mag.15", isin, prix, 0.01, rating, "500k", "1k"]


def euro(chemin):
    return openpyxl.load_workbook(str(chemin))["Euro"]


class FauxScraper:
    """``cours`` : {isin: prix, None (rien trouvé) ou exception à lever}."""
    cours = {}
    demarrage = None

    def __init__(self, headless=True):
        pass

    async def __aenter__(self):
        if self.demarrage:
            raise self.demarrage
        return self

    async def __aexit__(self, *args):
        return None

    async def get_bond_data(self, isin):
        prix = self.cours.get(isin)
        if isinstance(prix, BaseException):
            raise prix
        if prix is None:
            return BondData(isin=isin, error="Nessuna fonte")
        return BondData(isin=isin, name="Emittente AG", current_price=prix, coupon_rate=3.0,
                        maturity_date=date(2035, 6, 15), fetch_date=date.today())


def preparer(monkeypatch, tmp_path, cours, demarrage=None):
    monkeypatch.setattr(module, "BoerseScraper", FauxScraper)
    monkeypatch.setattr("bot.rate_limiter.RATE_FILE", str(tmp_path / "limite.json"))
    FauxScraper.cours, FauxScraper.demarrage = cours, demarrage


def bot(chemin):
    return YieldBot(chemin, delay=0)
