"""Routeur du Yield Bot : ce que le site affiche d'un travail."""
import pytest

from backend.bots import yield_router


def _job(bonds=4):
    job = {"bonds_count": bonds}
    yield_router._reset_progress(job)
    return job


def _lire(job, *lignes):
    for ligne in lignes:
        yield_router._parse_progress(job, ligne)


def test_apres_une_reprise_la_progression_compte_celles_deja_faites():
    """Sinon une liste reprise à la moitié finissait « terminée » à 50 %, et un
    second arrêt proposait de reprendre trop tôt."""
    job = _job()
    _lire(job, "01:00:00 | ⏭️  Skip dei primi 2 bond (reprise)",
          "01:00:01 | 📌 [Euro:6] Dell 5,3 - 01.10.29", "01:00:09 | 📌 [Euro:7] Enel")
    assert job["_processed"] == 4


def test_un_prix_non_lu_compte_en_erreur_des_le_direct():
    """Le rendement est alors recalculé avec l'ANCIEN prix : l'afficher « mis à
    jour » cachait la panne du site."""
    job = _job()
    _lire(job, "01:00:00 | 📌 [Euro:4] Dell 5,3 - 01.10.29",
          "01:00:09 |    ⚠️ Scraping fallito: Nessuna fonte",
          "01:00:09 |    📈 Yield calcolato: 0.041000 (4.1000%)",
          "01:00:10 | 📌 [Euro:5] Enel 3,375 - 03.07.33",
          "01:00:18 |    📈 Yield calcolato: 0.031000 (3.1000%)",
          "01:00:19 | 📌 [Euro:6] Echue 3 - 03.07.20",
          "01:00:20 |    ⚠️ Errore calcolo yield: Obbligazione già scaduta: nessun yield")
    assert (job["stats"]["updated"], job["stats"]["errors"]) == (1, 2)
