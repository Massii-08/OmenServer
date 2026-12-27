"""Qui se rallume le matin : l'état voulu d'un serveur, à part de l'état observé.

Vraies routes, vraie extinction de la nuit et vraie remise en route, sur un conteneur
factice : ni Docker, ni sudo.
"""

import subprocess
import threading
import time
import types

import pytest

import backend.database
from backend.game_server import autostart, backup_manager
from backend.game_server import router as routes
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import ADMIN_ID, build_client
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.scheduler import engine, power_manager, power_router
from backend.scheduler.models import ScheduledTask


@pytest.fixture
def omen(tmp_path, monkeypatch):
    client, session = build_client(routes.router, lambda: ADMIN_ID)
    monkeypatch.setattr(backend.database, "SessionLocal", session)
    monkeypatch.setattr(engine, "SessionLocal", session)
    monkeypatch.setattr(engine, "_scheduler", None)
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(power_manager, "_CONFIG_DIR", tmp_path)
    monkeypatch.setattr(power_manager, "_CONFIG_FILE", tmp_path / "power_schedule.json")
    monkeypatch.setattr(routes.docker_manager, "mc_server_ping", lambda port: None)

    conteneur = FauxConteneur(tmp_path / "conteneur", status="exited")
    conteneur.short_id = conteneur.id
    conteneur.stop = lambda timeout=None: setattr(conteneur, "status", "exited")
    conteneur.ecrire("/data/world/level.dat", b"monde")
    brancher(monkeypatch, conteneur)

    refuses = set()     # commandes sudo refusées
    docker_cli = subprocess.run

    def run(cmd, *args, **kwargs):
        if cmd[0] == "sudo":
            rate = refuses & set(cmd)
            return types.SimpleNamespace(returncode=int(bool(rate)), stdout="", stderr="refusé" if rate else "")
        return docker_cli(cmd, *args, **kwargs)
    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setattr(time, "sleep", lambda s: None)

    def appeler(methode, chemin):
        reponse = getattr(client, methode)("/api/servers" + chemin)
        assert reponse.status_code == 200, reponse.text
        return reponse.json()

    def demarrer_le_site():
        db = session()
        assert autostart.start_wanted_servers(db)
        db.close()

    return types.SimpleNamespace(
        conteneur=conteneur, refuses=refuses, session=session, appeler=appeler,
        demarrer_le_site=demarrer_le_site, nuit=power_manager.execute_scheduled_shutdown)


def programmer_la_nuit():
    power_manager.set_power_schedule(enabled=True, shutdown_hour="01:00", wake_hour="06:00")


def test_allume_la_veille_rallume_le_matin(omen):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")

    omen.nuit()
    assert omen.conteneur.status == "exited"

    omen.demarrer_le_site()
    assert omen.conteneur.status == "running"
    assert omen.appeler("get", "/1")["status"] == "running"


def test_eteint_a_la_main_reste_eteint(omen):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    omen.appeler("post", "/1/stop")

    omen.demarrer_le_site()     # mise à jour du site
    omen.nuit()
    omen.demarrer_le_site()     # le matin

    assert omen.conteneur.status == "exited"


def test_rallume_le_matin_puis_arrete_a_la_main_reste_eteint(omen):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    omen.nuit()
    omen.demarrer_le_site()
    omen.appeler("post", "/1/stop")

    omen.demarrer_le_site()

    assert omen.conteneur.status == "exited"


def test_une_page_ouverte_pendant_la_nuit_ne_fait_rien_oublier(omen):
    programmer_la_nuit()
    omen.appeler("post", "/1/restart")
    omen.nuit()

    assert [s["status"] for s in omen.appeler("get", "/")] == ["stopped"]
    assert omen.appeler("get", "/1")["status"] == "stopped"

    omen.demarrer_le_site()
    assert omen.conteneur.status == "running"


def test_une_restauration_coupee_laisse_le_serveur_eteint(omen, monkeypatch):
    omen.appeler("post", "/1/start")
    omen.conteneur.stop()
    monkeypatch.setattr(backup_manager, "restore_refusal", lambda sid: "Restauration coupée")

    omen.demarrer_le_site()

    assert omen.conteneur.status == "exited"


def test_un_arret_que_docker_confirme_trop_tard_reste_un_arret(omen, monkeypatch):
    omen.appeler("post", "/1/start")

    def trop_tard(docker_id):
        omen.conteneur.stop()
        raise RuntimeError("Read timed out")
    monkeypatch.setattr(routes.docker_manager, "stop_container", trop_tard)
    with pytest.raises(AssertionError, match="Read timed out"):
        omen.appeler("post", "/1/stop")

    omen.demarrer_le_site()

    assert omen.conteneur.status == "exited"


# --- L'Omen ne s'éteint pas ---------------------------------------------------

@pytest.mark.parametrize("commande", ["rtcwake", "suspend"])
def test_mise_en_veille_ratee_les_serveurs_reviennent_tout_de_suite(omen, commande):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    omen.refuses.add(commande)

    omen.nuit()

    assert omen.conteneur.status == "running"


@pytest.mark.parametrize("route, commande", [
    (power_router.reboot_server, "reboot"), (power_router.shutdown_server, "shutdown")])
@pytest.mark.parametrize("refusee", [True, False])
def test_redemarrage_et_extinction_depuis_le_site(omen, monkeypatch, route, commande, refusee):
    omen.appeler("post", "/1/start")
    if refusee:
        omen.refuses.add(commande)
    # Le fil d'arrière-plan tourne sur place
    monkeypatch.setattr(threading, "Thread", lambda target, daemon: types.SimpleNamespace(start=target))

    route(current_user=types.SimpleNamespace(is_admin=True))

    assert omen.conteneur.status == ("running" if refusee else "exited")
    omen.demarrer_le_site()
    assert omen.conteneur.status == "running"


# --- Tâche « Redémarrer » -----------------------------------------------------

def redemarrage_planifie(omen):
    db = omen.session()
    db.add(ScheduledTask(id=7, server_id=1, task_type="restart", interval_hours=6))
    db.commit()
    engine._execute_task(7)
    db.expire_all()
    return db.get(ScheduledTask, 7)


def test_la_tache_redemarrer_ne_rallume_pas_un_serveur_eteint_expres(omen):
    omen.appeler("post", "/1/start")
    omen.appeler("post", "/1/stop")

    assert redemarrage_planifie(omen).last_run is None
    assert omen.conteneur.status == "exited"


def test_la_tache_redemarrer_relance_un_serveur_plante(omen):
    omen.appeler("post", "/1/start")
    omen.conteneur.status = "exited"
    assert omen.appeler("get", "/1")["status"] == "stopped"

    assert redemarrage_planifie(omen).last_run is not None
    assert omen.conteneur.status == "running"
    db = omen.session()
    assert db.get(GameServer, 1).status == "running"


def test_le_reveil_est_programme_avant_d_arreter_quoi_que_ce_soit(omen, monkeypatch):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    omen.refuses.add("rtcwake")
    arrets = []
    monkeypatch.setattr(power_manager, "graceful_shutdown", lambda: arrets.append(1))

    omen.nuit()

    assert not arrets


def test_un_arret_qui_plante_rallume_les_serveurs(omen, monkeypatch):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    vrai = power_manager.graceful_shutdown

    def plante():
        vrai()
        raise OSError("disque en panne")
    monkeypatch.setattr(power_manager, "graceful_shutdown", plante)

    omen.nuit()

    assert omen.conteneur.status == "running"


def test_un_reveil_sans_reponse_n_eteint_rien(omen, monkeypatch):
    programmer_la_nuit()
    omen.appeler("post", "/1/start")
    lancees = []

    def muet(cmd, *args, **kwargs):
        lancees.append(cmd)
        raise subprocess.TimeoutExpired(cmd, 10)
    monkeypatch.setattr(subprocess, "run", muet)
    # Aucun « sudo shutdown » ne doit pouvoir partir d'ici
    monkeypatch.setattr(subprocess, "Popen", lambda cmd, *args, **kwargs: lancees.append(cmd))

    omen.nuit()

    assert [cmd[:2] for cmd in lancees] == [["sudo", "rtcwake"]]
    assert omen.conteneur.status == "running"
