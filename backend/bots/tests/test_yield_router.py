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
