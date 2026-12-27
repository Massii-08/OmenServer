"""Chaque image range ses données ailleurs : une sauvegarde les prend là où elles
sont vraiment, ou refuse en le disant. Jamais une archive vide ou à côté.

Emplacements relus le 27/12/2026 dans le Dockerfile et la documentation des images.
"""

import os
import tarfile

import pytest

import backend.database
from backend.game_server import backup_manager, backup_router, docker_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.scheduler import engine, power_manager
from backend.scheduler import router as sched
from backend.scheduler.models import ScheduledTask

ARK = "/app/server/ShooterGame"
MONDES = "/root/.local/share/Terraria/Worlds"
PALWORLD = "/palworld/Pal"

# jeu : (volumes que l'image déclare, fichiers du joueur, un fichier du jeu lui-même)
IMAGES = {
    "minecraft": (["/data"], ["/data/world/level.dat", "/data/plugins/a.jar"], "/usr/bin/rcon-cli"),
    "minecraft_bedrock": (["/data"], ["/data/worlds/Bedrock level/level.dat"], "/usr/bin/entry"),
    "velocity": (["/server"], ["/server/velocity.toml"], "/usr/bin/run"),
    "terraria": ([MONDES, "/tshock/logs", "/tshock/ServerPlugins", "/config"],
                 [f"{MONDES}/OmenWorld.wld", f"{MONDES}/tshock.sqlite", "/tshock/ServerPlugins/Bans.dll"],
                 "/tshock/TShock.Server"),
    "ark": (["/app"], [f"{ARK}/Saved/SavedArks/TheIsland.ark", f"{ARK}/Saved/Config/LinuxServer/Game.ini"],
            f"{ARK}/Binaries/Linux/ShooterGameServer"),
    "valheim": ([], ["/config/worlds_local/OmenWorld.db", "/config/adminlist.txt"], "/opt/valheim/server/server"),
    "palworld": ([], [f"{PALWORLD}/Saved/SaveGames/0/A1B2/Level.sav"], f"{PALWORLD}/Binaries/Linux/PalServer"),
}


@pytest.fixture
def lancer(tmp_path, monkeypatch):
    """lancer(jeu, volumes, fichiers) → (conteneur, client du site, base)."""
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")

    def _lancer(jeu, volumes, fichiers):
        conteneur = FauxConteneur(tmp_path / "conteneur", volumes=volumes)
        for chemin in volumes:
            conteneur.hote(chemin).mkdir(parents=True, exist_ok=True)
        for chemin in fichiers:
            conteneur.ecrire(chemin, f"lundi {chemin}".encode())
        client, base = build_client(backup_router.router, lambda: OWNER_ID)
        client.app.include_router(sched.router)
        db = base()
        db.query(GameServer).filter(GameServer.id == 1).update({"game_type": jeu})
        db.commit()
        db.close()
        return brancher(monkeypatch, conteneur), client, base
    return _lancer


def sauver(client):
    r = client.post("/api/servers/1/backup")
    assert r.status_code == 200, r.text
    return r.json()["id"]


def restaurer(client, ident):
    r = client.post(f"/api/servers/1/restore/{ident}")
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("jeu", IMAGES)
def test_le_monde_de_chaque_jeu_revient_a_sa_place(lancer, jeu):
    volumes, joueur, binaire = IMAGES[jeu]
    conteneur, client, _ = lancer(jeu, volumes, joueur + [binaire])
    ident = sauver(client)
    for chemin in joueur + [binaire]:
        conteneur.ecrire(chemin, b"mardi")

    restaurer(client, ident)

    assert [conteneur.lire(c) for c in joueur] == [f"lundi {c}".encode() for c in joueur]
    assert conteneur.lire(binaire) == b"mardi"   # le jeu se retélécharge, on ne le copie pas


@pytest.mark.parametrize("jeu", ["csgo2", "gmod"])
def test_un_jeu_sans_dossier_de_donnees_sur_est_refuse_en_clair(lancer, jeu):
    conteneur, client, _ = lancer(jeu, ["/data"], ["/data/sans-rapport.txt"])

    r = client.post("/api/servers/1/backup")

    assert "Sauvegarde impossible pour ce jeu" in r.json().get("detail", r.text)
    assert backup_manager.list_backups(1) == []


def test_une_image_choisie_a_la_main_garde_tous_ses_volumes(lancer):
    """`/data` existe aussi : ne prendre que lui laisserait le monde de côté."""
    joueur = ["/monde/regions/r.0.0.dat", "/reglages/serveur.ini", "/data/journal.txt"]
    conteneur, client, _ = lancer("custom", ["/monde", "/monde/regions", "/reglages"], joueur)
    ident = sauver(client)
    for chemin in joueur:
        conteneur.ecrire(chemin, b"mardi")

    restaurer(client, ident)

    assert [conteneur.lire(c) for c in joueur] == [f"lundi {c}".encode() for c in joueur]
    with tarfile.open(backup_manager.BACKUPS_DIR / "1" / "manual" / f"{ident}.tar.gz") as tar:
        noms = tar.getnames()
    assert len(noms) == len(set(noms))   # /monde/regions n'est pas copié deux fois


def test_une_image_sans_volume_ni_dossier_connu_est_refusee(lancer):
    _, client, _ = lancer("custom", [], ["/opt/jeu/monde.dat"])
    assert "Impossible de trouver les données" in client.post("/api/servers/1/backup").json()["detail"]


def test_un_serveur_jamais_demarre_le_dit(lancer):
    _, client, _ = lancer("valheim", [], ["/opt/valheim/server/server"])
    detail = client.post("/api/servers/1/backup").json()["detail"]
    assert "/config" in detail and "Impossible de trouver les données" in detail


@pytest.mark.parametrize("jeu,dossier", [("valheim", "/config"), ("custom", "/data")])
def test_un_dossier_de_donnees_qui_est_un_lien_n_est_pas_une_sauvegarde(lancer, jeu, dossier):
    """Docker rend le lien seul, sans rien de ce qu'il montre."""
    conteneur, client, _ = lancer(jeu, [], ["/ailleurs/monde.dat"])
    os.symlink("/ailleurs", conteneur.hote(dossier))

    assert "lien" in client.post("/api/servers/1/backup").json().get("detail", "accepté")
    assert backup_manager.list_backups(1) == []


def test_un_lien_vers_un_volume_deja_copie_ne_gene_pas(lancer):
    conteneur, client, _ = lancer("custom", ["/monde"], ["/monde/r.0.0.dat"])
    os.symlink("/monde", conteneur.hote("/data"))
    ident = sauver(client)
    conteneur.ecrire("/monde/r.0.0.dat", b"mardi")

    restaurer(client, ident)

    assert conteneur.lire("/monde/r.0.0.dat") == b"lundi /monde/r.0.0.dat"


def test_restaurer_ailleurs_que_dans_les_donnees_est_refuse(lancer):
    """Une archive d'un autre jeu : son dossier n'existe pas dans ce conteneur."""
    conteneur, client, base = lancer("palworld", *IMAGES["palworld"][:2])
    ident = sauver(client)
    os.rename(conteneur.racine / "palworld", conteneur.racine / "autre")
    conteneur.ecrire("/data/world/level.dat", b"minecraft")

    r = client.post(f"/api/servers/1/restore/{ident}")

    assert r.status_code == 400 and "/palworld/Pal/Saved" in r.json()["detail"]
    assert sorted(p.name for p in conteneur.racine.iterdir()) == ["autre", "data"]
    assert sorted(p.name for p in conteneur.hote("/data").iterdir()) == ["world"]


# --- Les sauvegardes que personne ne regarde se faire -----------------------

def test_la_sauvegarde_planifiee_prend_le_bon_dossier(lancer, monkeypatch):
    _, _, base = lancer("ark", *IMAGES["ark"][:2])
    monkeypatch.setattr(engine, "SessionLocal", base)
    db = base()
    db.add(ScheduledTask(id=7, server_id=1, task_type="backup", interval_hours=6))
    db.commit()

    engine._execute_task(7)

    assert len(backup_manager.list_backups(1, "auto")) == 1


def test_la_sauvegarde_de_la_nuit_prend_le_bon_dossier(lancer, monkeypatch):
    _, _, base = lancer("palworld", *IMAGES["palworld"][:2])
    monkeypatch.setattr(backend.database, "SessionLocal", base)
    monkeypatch.setattr(docker_manager, "stop_container", lambda docker_id: True)
    db = base()
    db.query(GameServer).update({"status": "running"})
    db.commit()

    assert power_manager.graceful_shutdown()["backups_created"] == 1


def test_pas_de_sauvegarde_planifiee_pour_un_jeu_qu_on_ne_sait_pas_sauver(lancer):
    """Acceptée, elle échouerait toutes les six heures sans que personne le voie."""
    _, client, base = lancer("csgo2", [], [])

    r = client.post("/api/scheduler/", json={"server_id": 1, "task_type": "backup", "interval_hours": 6})

    assert r.status_code == 400 and "Sauvegarde impossible pour ce jeu" in r.json()["detail"]
    assert base().query(ScheduledTask).count() == 0
    r = client.post("/api/scheduler/", json={"server_id": 1, "task_type": "restart", "interval_hours": 6})
    assert r.status_code == 201
