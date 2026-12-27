"""Routeur du Yield Bot : ce que le site affiche d'un travail."""
import asyncio
from datetime import datetime, timedelta
from types import SimpleNamespace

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


# --- retrouver son travail en revenant sur la page ----------------------------

@pytest.fixture
def travail(tmp_path, monkeypatch):
    """Un travail en cours, déposé il y a deux heures."""
    monkeypatch.setattr(yield_router, "UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(yield_router, "_restored_from", tmp_path)
    (tmp_path / "abcd1234").mkdir()
    job = dict(_job(), status="running", filename="lista.xlsx", process=None, mode="all",
               input_path=str(tmp_path / "abcd1234" / "lista.xlsx"), output_path=None,
               created_at=(datetime.utcnow() - timedelta(hours=2)).isoformat(),
               user="money", owner_id=2)
    monkeypatch.setattr(yield_router, "_yield_jobs", {"abcd1234": job})
    return job


def _actif():
    user = SimpleNamespace(id=2, username="money", is_admin=False)
    return asyncio.run(yield_router.get_active_yield_job(current_user=user))


def test_le_resultat_d_un_long_travail_reste_retrouvable(travail, monkeypatch):
    """La demi-heure pour récupérer le résultat court depuis la FIN : comptée
    depuis le dépôt du fichier, elle était déjà passée quand le bot finissait."""
    yield_router._finish("abcd1234", travail, 0)
    assert _actif().get("status") == "completed"
    monkeypatch.setattr(yield_router, "_yield_jobs", {})        # service redémarré
    monkeypatch.setattr(yield_router, "_restored_from", None)
    assert _actif().get("job_id") == "abcd1234"


def test_un_vieux_resultat_ne_revient_pas_sur_la_page(travail):
    yield_router._finish("abcd1234", travail, 0)
    travail["finished_at"] = (datetime.utcnow() - timedelta(minutes=31)).isoformat()
    assert _actif() == {"found": False}
