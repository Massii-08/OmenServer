"""« Arrêter » puis « Reprendre » : aucune obligation déjà lue n'est perdue."""
import asyncio

import pytest

from tests.outils import ISINS, bot, classeur, euro, ligne, preparer


@pytest.fixture
def liste(tmp_path):
    return classeur(tmp_path / "lista.xlsx", [ligne(isin) for isin in ISINS])


def _prix(tmp_path):
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    return [ws[f"E{r}"].value for r in range(4, 8)]


def test_reprendre_apres_un_arret_garde_les_premieres(monkeypatch, tmp_path, liste):
    """« Arrêter » à la 3e, puis « Reprendre » : les deux premières, déjà lues,
    doivent être dans le fichier final (elles n'étaient sauvées nulle part)."""
    preparer(monkeypatch, tmp_path, {ISINS[0]: 101.0, ISINS[1]: 102.0, ISINS[2]: KeyboardInterrupt()})
    with pytest.raises(KeyboardInterrupt):
        asyncio.run(bot(liste).run_all())

    preparer(monkeypatch, tmp_path, {isin: 103.0 for isin in ISINS})
    # Le site envoie le nombre de lignes COMMENCÉES (3), celle en cours comprise.
    stats = asyncio.run(bot(liste).run_all(skip_count=3))
    assert _prix(tmp_path) == [101.0, 102.0, 103.0, 103.0]
    assert (stats["total"], stats["updated"]) == (4, 4)


def test_reprendre_sans_travail_garde_repart_du_debut(monkeypatch, tmp_path, liste):
    preparer(monkeypatch, tmp_path, {isin: 103.0 for isin in ISINS})
    asyncio.run(bot(liste).run_all(skip_count=2))
    assert _prix(tmp_path) == [103.0] * 4


def test_un_nouveau_lancement_ne_reprend_pas_l_ancien(monkeypatch, tmp_path, liste):
    preparer(monkeypatch, tmp_path, {ISINS[0]: 101.0, ISINS[1]: KeyboardInterrupt()})
    with pytest.raises(KeyboardInterrupt):
        asyncio.run(bot(liste).run_all())
    preparer(monkeypatch, tmp_path, {isin: 103.0 for isin in ISINS})
    asyncio.run(bot(liste).run_all())
    assert _prix(tmp_path) == [103.0] * 4
    assert sorted(p.name for p in tmp_path.iterdir()) == [
        "limite.json", "lista.xlsx", "lista_AGGIORNATO.xlsx"]
