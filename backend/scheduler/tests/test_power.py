"""Extinction de la nuit : ce que le panel fait des serveurs avant de couper la machine.

Rien n'est éteint ici : ni Docker, ni sudo, une base SQLite en mémoire.
"""

import types

import pytest
from sqlalchemy.orm import sessionmaker

import backend.database
from backend.activity.models import ServerActivity
from backend.game_server import backup_manager, docker_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import ADMIN_ID, build_client, make_engine, seed_db
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.scheduler import engine, power_manager, power_router
from backend.scheduler.tests.test_engine import FauxPlanificateur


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
    conteneur, base = nuit
    conteneur.volumes = ["/absent"]

    power_manager.graceful_shutdown()

    entree, = base().query(ServerActivity).filter_by(server_id=1)
    assert "Erreur" in entree.action and "/absent" in entree.details


# --- Réglage de l'heure sur le site --------------------------------------------

@pytest.mark.parametrize("champ", ["shutdown_hour", "wake_hour"])
@pytest.mark.parametrize("heure", ["", "24:00", "midi"])
def test_une_heure_refusee_n_est_pas_enregistree(tmp_path, monkeypatch, champ, heure):
    monkeypatch.setattr(power_manager, "_CONFIG_DIR", tmp_path)
    monkeypatch.setattr(power_manager, "_CONFIG_FILE", tmp_path / "power_schedule.json")
    monkeypatch.setattr(engine, "_scheduler", FauxPlanificateur())
    client, _ = build_client(power_router.router, lambda: ADMIN_ID)
    bon = {"enabled": True, "shutdown_hour": "01:00", "wake_hour": "06:00"}
    assert client.put("/api/power/schedule", json=bon).status_code == 200

    assert client.put("/api/power/schedule", json={champ: heure}).status_code == 400

    garde = power_manager.get_power_schedule()
    assert {k: garde[k] for k in bon} == bon
    assert "auto_power_shutdown" in engine._scheduler.jobs  # l'extinction reste armée


@pytest.mark.parametrize("route", [power_router.reboot_server, power_router.shutdown_server])
def test_la_duree_annoncee_compte_les_sauvegardes(monkeypatch, route):
    """L'Omen attend la fin d'une sauvegarde (10 min au plus), puis sauvegarde chaque serveur."""
    monkeypatch.setattr(power_router.subprocess, "run", lambda *a, **k: types.SimpleNamespace(returncode=0))
    monkeypatch.setattr(power_router.threading, "Thread", lambda **k: types.SimpleNamespace(start=lambda: None))

    message = route(current_user=types.SimpleNamespace(is_admin=True))["message"]

    assert "plus de 10 minutes" in message and "15 secondes" not in message
