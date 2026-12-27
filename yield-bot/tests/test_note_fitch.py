"""Note Fitch : « Fitch ne répond pas » n'est pas « Fitch ne note pas ».

Le « ? » posé dans le classeur est définitif (plus jamais recherché) et le cache
négatif dure 30 jours : une panne ne doit produire ni l'un ni l'autre."""
import asyncio
import json

import pytest

from scraper import rating_fetcher
from scraper.rating_fetcher import RatingFetcher
from tests.outils import ISINS, bot, classeur, euro, ligne, preparer

ISIN = ISINS[0]
SANS_NOTE = {"data": {"search": {"totalHits": 0, "entity": [], "issue": []}}}
NOTE = {"data": {"search": {"totalHits": 1, "entity": [{"name": "X", "ratings": [
    {"ratingTypeDescription": "Long Term Issuer Default Rating", "ratingCode": "BBB+"}]}],
    "issue": []}}}


class Reponse:
    def __init__(self, corps, status=200):
        self.corps, self.status_code = corps, status

    def json(self):
        if self.corps is None:
            raise ValueError("page HTML")
        return self.corps


class Session:
    """Rejoue ``reponses`` (la dernière en boucle) ; une exception est levée."""
    def __init__(self, *reponses):
        self.reponses, self.appels = list(reponses), 0

    def post(self, *args, **kwargs):
        rep = self.reponses[min(self.appels, len(self.reponses) - 1)]
        self.appels += 1
        if isinstance(rep, Exception):
            raise rep
        return rep


PANNES = {
    "connexion": ConnectionError("TLS"),
    "refus": Reponse(None, 403),
    "erreur 500": Reponse(None, 500),
    "page HTML": Reponse(None),
    "GraphQL en erreur": Reponse({"data": None, "errors": [{"message": "x"}]}),
    "recherche en erreur": Reponse({"data": {"search": None}, "errors": [{"message": "x"}]}),
    "résultats en erreur": Reponse({"data": {"search": {
        "totalHits": 3, "entity": None, "issue": None}}, "errors": [{"message": "x"}]}),
    "notes en erreur": Reponse({"data": {"search": {
        "totalHits": 1, "entity": [{"name": "X", "ratings": None}], "issue": []}},
        "errors": [{"message": "x"}]}),
}


@pytest.fixture
def lancer(monkeypatch, tmp_path):
    """Une mise à jour complète d'une obligation dont la note est vide."""
    monkeypatch.setattr(rating_fetcher._Cache.__init__, "__defaults__", (tmp_path / "notes.json",))
    monkeypatch.setattr("time.sleep", lambda s: None)
    preparer(monkeypatch, tmp_path, {ISIN: 99.0})

    def go(*reponses):
        chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISIN, rating=None)])
        yb = bot(chemin)
        yb._rating_fetcher = RatingFetcher(fitch_only=True)
        yb._rating_fetcher._fitch_session = Session(*reponses)
        asyncio.run(yb.run_all())
        cache = tmp_path / "notes.json"
        return (euro(tmp_path / "lista_AGGIORNATO.xlsx")["G4"].value,
                json.loads(cache.read_text()) if cache.exists() else {})
    return go


@pytest.mark.parametrize("panne", list(PANNES))
def test_une_panne_de_fitch_ne_laisse_aucune_trace(lancer, panne):
    note, cache = lancer(PANNES[panne])
    assert note is None                 # la case reste vide : elle sera recherchée
    assert cache == {}


def test_fitch_ne_note_pas_ce_titre(lancer):
    note, cache = lancer(Reponse(SANS_NOTE))
    assert note == "?" and list(cache) == [ISIN]


def test_un_hoquet_puis_la_note(lancer):
    assert lancer(Reponse(None), Reponse(None, 503), Reponse(NOTE))[0] == "BBB+"


def test_cinq_pannes_de_suite_arretent_les_essais(lancer):
    fetcher = RatingFetcher()
    fetcher._fitch_session = session = Session(ConnectionError("TLS"))
    for _ in range(8):
        with pytest.raises(rating_fetcher.FitchNoAnswer):
            fetcher.fetch_rating(ISIN)
    assert session.appels == 5
