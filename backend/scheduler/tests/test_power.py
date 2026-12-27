"""Extinction de la nuit : ce que le panel fait des serveurs avant de couper la machine.

Rien n'est éteint ici : ni Docker, ni sudo, une base SQLite en mémoire.
"""

import pytest
from sqlalchemy.orm import sessionmaker

import backend.database
from backend.activity import router as historique
from backend.game_server import backup_manager, docker_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import make_engine, seed_db
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.scheduler import power_manager


@pytest.fixture
def nuit(tmp_path, monkeypatch):
    """Le serveur 1 tourne, avec un monde dans son conteneur → (conteneur, base)."""
    factory = sessionmaker(autocommit=False, autoflush=False, bind=make_engine())
    seed_db(factory)
    db = factory()
    db.query(GameServer).update({"status": "running"})
    db.commit()
    db.close()
    monkeypatch.setattr(backend.database, "SessionLocal", factory)
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(historique, "_activity_store", {})
    monkeypatch.setattr(docker_manager, "stop_container", lambda docker_id: True)
    conteneur = FauxConteneur(tmp_path / "conteneur", status="running")
    conteneur.ecrire("/data/world/level.dat", b"monde")
    return brancher(monkeypatch, conteneur), factory


def test_les_sauvegardes_de_la_nuit_ne_s_accumulent_pas(nuit):
    """Une par nuit et par serveur : sans limite, le disque de la base se remplit."""
    dossier = backup_manager.BACKUPS_DIR / "1" / "auto"
    dossier.mkdir(parents=True)
    for jour in range(1, 13):
        (dossier / f"auto_202612{jour:02}_010000.tar.gz").write_bytes(b"monde")

    power_manager.graceful_shutdown()

    noms = [b["id"] for b in backup_manager.list_backups(1, "auto")]
    assert len(noms) == 10
    assert "auto_20261212_010000" in noms and "auto_20261203_010000" not in noms


def test_une_sauvegarde_de_la_nuit_ratee_se_voit_le_matin(nuit):
    conteneur, _ = nuit
    conteneur.volumes = ["/absent"]

    power_manager.graceful_shutdown()

    entree, = historique._activity_store[1]
    assert "Erreur" in entree["action"] and "/absent" in entree["details"]
