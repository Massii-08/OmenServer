"""Une pastille dit POURQUOI, en commentaire ; les notes de l'utilisateur restent."""
import asyncio

import openpyxl
import pytest
from openpyxl.comments import Comment

from bot import yield_bot as module
from scraper.boerse_scraper import BoerseScraper
from tests.outils import ISINS, bot, classeur, euro, ligne, preparer
from tests.test_pages import BUND_ZERO, VRAIES, Page

ROUGE, ORANGE = "00FF0000", "00FF8C00"


def _motif(ws, case="J4"):
    return ws[case].comment.text.lower() if ws[case].comment else None


def _vrai_lecteur(monkeypatch, tmp_path, sites):
    """Le vrai lecteur de pages, sur une fausse page."""
    preparer(monkeypatch, tmp_path, {})

    class Lecteur(BoerseScraper):
        async def __aenter__(self):
            self._page = Page(sites)
            return self

        async def __aexit__(self, *args):
            return None
    monkeypatch.setattr(module, "BoerseScraper", Lecteur)


def test_un_zero_coupon_dit_qu_il_manque_le_coupon(monkeypatch, tmp_path):
    """Le site rend coupon = null pour un 0 % (et pour un taux variable) : on ne
    devine pas, on dit quoi écrire ; une fois écrit, le rendement est calculé."""
    chemin = classeur(tmp_path / "lista.xlsx", [
        [None, "Bund", None, BUND_ZERO, None, None, "AAA", None, None]])
    _vrai_lecteur(monkeypatch, tmp_path, {
        BUND_ZERO: {"api": VRAIES.items(), "texte": "Last price\n81.25"}})
    asyncio.run(bot(chemin).run_all())
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert (ws["E4"].value, ws["F4"].value) == (81.25, None)
    assert ws["J4"].fill.start_color.rgb == ORANGE
    assert "cedola" in _motif(ws) and "0%" in _motif(ws)

    ws["B4"].value = "Deutschland 0% - 15.02.32"
    ws.parent.save(chemin)
    asyncio.run(bot(chemin).run_all(update_price=False))
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert 0.03 < ws["F4"].value < 0.05
    assert (ws["J4"].value, ws["J4"].fill.fill_type, _motif(ws)) == (None, None, None)


def test_un_titre_absent_du_site_le_dit(monkeypatch, tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(BUND_ZERO)])
    _vrai_lecteur(monkeypatch, tmp_path, {
        BUND_ZERO: {"status": 404, "h1": "Content not available"}})
    asyncio.run(bot(chemin).run_all())
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].fill.start_color.rgb == ROUGE and "404" in _motif(ws)

    # Le recalcul ne relit pas le site : le prix reste signalé comme ancien.
    ws.parent.save(chemin)
    asyncio.run(bot(chemin).run_all(update_price=False))
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].fill.start_color.rgb == ROUGE and "404" in _motif(ws)


@pytest.mark.parametrize("nom, prix, couleur, mot", [
    ("Emittente AG 3% - 15.06.20", 90.0, ROUGE, "scaduta"),
    ("Emittente AG 3% - 31.02.33", 90.0, ORANGE, "scadenza"),
    ("Emittente AG", 90.0, ORANGE, "cedola"),
    ("Emittente AG 3% - 15.06.35", "99,03", ORANGE, "99,03"),
    ("Emittente AG 3% - 15.06.35", None, ORANGE, "prezzo"),
])
def test_chaque_pastille_du_recalcul_a_son_motif(tmp_path, nom, prix, couleur, mot):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], nom=nom, prix=prix)])
    asyncio.run(bot(chemin).run_all(update_price=False))
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].fill.start_color.rgb == couleur
    assert _motif(ws) and mot in _motif(ws)


def test_les_notes_de_l_utilisateur_restent(monkeypatch, tmp_path):
    """La colonne des pastilles peut déjà servir : son texte n'est pas à nous."""
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(i) + ["da vendere"] for i in ISINS[:3]])
    wb = openpyxl.load_workbook(chemin)
    wb["Euro"]["J6"].comment = Comment("chiesto a Luca", "io")
    wb.save(chemin)
    preparer(monkeypatch, tmp_path, {ISINS[0]: 101.0, ISINS[1]: None, ISINS[2]: None})
    asyncio.run(bot(chemin).run_all())
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert [ws[f"J{r}"].value for r in (4, 5, 6)] == ["da vendere"] * 3
    assert [ws[f"J{r}"].fill.start_color.rgb for r in (5, 6)] == [ROUGE] * 2
    assert _motif(ws, "J5") and _motif(ws, "J6") == "chiesto a luca"
