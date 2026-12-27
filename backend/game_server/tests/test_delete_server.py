"""Supprimer un serveur : rien ne passe au suivant, rien n'est perdu en route.

SQLite redonne le numéro libéré au prochain serveur créé, même par un autre
compte : tout ce qui est rangé sous ce numéro doit partir avec l'ancien.
"""

import pytest

from backend.activity import router as activity
from backend.auth.models import User
from backend.auth.shared_access import SharedAccess
from backend.game_server import backup_manager, router as gs, sftp_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client
from backend.game_server.tests.test_container_lifecycle import docker  # noqa: F401
from backend.scheduler import engine
from backend.scheduler.models import ScheduledTask

CID = "deadbeefcafe"


class Panel:
    def __init__(self, dossier, retirees, sftp):
        self.sauvegardes, self.taches_retirees, self.sftp = dossier, retirees, sftp
        self.qui = OWNER_ID
        self.http, self.base = build_client(gs.router, lambda: self.qui)
        db = self.base()
        db.get(User, INTRUDER_ID).role = "moderator"  # peut créer un serveur
        db.commit()

    def ranger_sous(self, numero):
        """Tout ce que le panel range sous le numéro d'un serveur."""
        archive = self.sauvegardes / str(numero) / "manual" / "lundi_20261221_100000.tar.gz"
        archive.parent.mkdir(parents=True)
        archive.write_bytes(b"le monde de lundi")
        (self.sauvegardes / str(numero) / backup_manager._AUTOSAVE_MARKER).touch()
        db = self.base()
        db.add_all([
            ScheduledTask(id=71, server_id=numero, task_type="restart", interval_hours=6),
            ScheduledTask(id=72, server_id=numero, task_type="backup", interval_hours=24),
            ScheduledTask(id=73, bot_id=numero, task_type="bot_start", interval_hours=6),
            SharedAccess(resource_type="server", resource_id=numero, user_id=ADMIN_ID,
                         access_level="manage", granted_by=OWNER_ID),
            SharedAccess(resource_type="bot", resource_id=numero, user_id=ADMIN_ID,
                         access_level="manage", granted_by=OWNER_ID),
        ])
        db.commit()
        activity._activity_store[numero] = [{"action": "ancien"}]

    def sous(self, numero):
        """Ce que verrait le serveur qui porte ce numéro."""
        db = self.base()
        return {
            "sauvegardes": [b["id"] for b in backup_manager.list_backups(numero)],
            "marque": (self.sauvegardes / str(numero) / backup_manager._AUTOSAVE_MARKER).exists(),
            "taches": [t.id for t in db.query(ScheduledTask).filter_by(server_id=numero)],
            "partages": db.query(SharedAccess).filter_by(resource_type="server", resource_id=numero).count(),
            "journal": activity._activity_store.get(numero, []),
        }

    def gardees(self):
        return {str(f.relative_to(self.sauvegardes)): f.read_bytes()
                for f in (self.sauvegardes / "_supprimes").rglob("*") if f.is_file()}

    def serveurs(self):
        return [s.id for s in self.base().query(GameServer)]


RIEN = {"sauvegardes": [], "marque": False, "taches": [], "partages": 0, "journal": []}


@pytest.fixture
def panel(docker, monkeypatch, tmp_path):  # noqa: F811
    docker.seed(CID, "omen-minecraft-ownerserver")
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path)
    monkeypatch.setattr(activity, "_activity_store", {})
    retirees, sftp = [], []
    monkeypatch.setattr(engine, "remove_task", retirees.append)
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container",
                        lambda db: sftp.append([s.id for s in db.query(GameServer)]))
    return Panel(tmp_path, retirees, sftp)


def test_un_serveur_neuf_n_herite_de_rien(panel, docker):  # noqa: F811
    panel.ranger_sous(1)
    mysql = docker.seed("base1", "omen-mysql-1")
    r = panel.http.delete("/api/servers/1")
    assert r.status_code == 200, r.text

    panel.qui = INTRUDER_ID
    neuf = panel.http.post("/api/servers/", json={"name": "Le mien"})
    assert neuf.status_code == 201 and neuf.json()["id"] == 1  # le numéro est bien redonné
    assert panel.sous(1) == RIEN
    assert sorted(panel.taches_retirees) == [71, 72]
    db = panel.base()
    assert [t.id for t in db.query(ScheduledTask)] == [73]           # celle du bot 1 reste
    assert db.query(SharedAccess).filter_by(resource_type="bot").count() == 1

    # Rien n'est perdu pour autant, et le message dit où c'est
    (chemin, contenu), = panel.gardees().items()
    assert contenu == b"le monde de lundi"
    assert chemin.startswith("_supprimes/1-ownerserver-") and chemin.endswith("/manual/lundi_20261221_100000.tar.gz")
    assert "data/backups/" + "/".join(chemin.split("/")[:2]) in r.json()["message"]
    assert mysql.name.startswith("omen-mysql-supprime-1-") and mysql.status == "exited"
    assert mysql.name in r.json()["message"]
    # Le compte SFTP du serveur part tout de suite, pas à la prochaine création
    assert panel.sftp[0] == []


def test_les_restes_d_un_serveur_supprime_autrefois_sont_mis_de_cote(panel, docker):  # noqa: F811
    panel.ranger_sous(2)
    mysql = docker.seed("base2", "omen-mysql-2")
    panel.qui = INTRUDER_ID
    assert panel.http.post("/api/servers/", json={"name": "Le mien"}).json()["id"] == 2
    assert panel.sous(2) == RIEN
    (chemin, contenu), = panel.gardees().items()
    assert contenu == b"le monde de lundi" and chemin.startswith("_supprimes/2-")
    assert mysql.name.startswith("omen-mysql-supprime-2-")
    assert panel.sous(1) == RIEN and panel.serveurs() == [1, 2]


def disque_plein(*a):
    raise OSError("no space left on device")


def test_pas_de_serveur_neuf_si_les_restes_ne_bougent_pas(panel, docker, monkeypatch):  # noqa: F811
    """Le créer quand même lui donnerait les mondes d'un autre."""
    panel.ranger_sous(2)
    monkeypatch.setattr(backup_manager, "set_aside", disque_plein)
    panel.qui = INTRUDER_ID
    r = panel.http.post("/api/servers/", json={"name": "Le mien"})
    assert r.status_code == 500 and "non créé" in r.json()["detail"]
    assert panel.serveurs() == [1] and set(docker.items) == {CID}  # ni ligne, ni conteneur perdu
    assert panel.sous(2)["sauvegardes"] == ["lundi_20261221_100000"]


def panne(docker):  # noqa: F811
    def muet(key):
        raise RuntimeError("daemon muet")
    docker.get = muet


@pytest.mark.parametrize("casser", [lambda d: setattr(d, "fail_remove", CID), panne])
def test_docker_refuse_rien_n_est_supprime(panel, docker, casser):  # noqa: F811
    panel.ranger_sous(1)
    avant = panel.sous(1)
    casser(docker)
    r = panel.http.delete("/api/servers/1")
    assert panel.serveurs() == [1]
    assert r.status_code == 500 and "ien n'a été supprimé" in r.json()["detail"]
    assert panel.sous(1) == avant and panel.gardees() == {}
    assert CID in docker.items and panel.taches_retirees == []


def test_un_conteneur_deja_absent_n_empeche_pas_la_suppression(panel, docker):  # noqa: F811
    del docker.items[CID]
    r = panel.http.delete("/api/servers/1")
    assert r.status_code == 200, r.text
    assert panel.serveurs() == []


def test_pas_de_suppression_pendant_une_sauvegarde(panel, docker, monkeypatch):  # noqa: F811
    """L'archive en cours serait perdue avec le conteneur qu'elle copie."""
    monkeypatch.setattr(backup_manager, "_running", {1: "sauvegarde"})
    r = panel.http.delete("/api/servers/1")
    assert CID in docker.items and panel.serveurs() == [1]
    assert r.status_code == 409 and "sauvegarde" in r.json()["detail"]
    assert backup_manager._running == {1: "sauvegarde"}


def test_sans_sauvegarde_rien_n_est_mis_de_cote(panel):
    backup_manager.list_backups(1)  # crée les dossiers vides
    r = panel.http.delete("/api/servers/1")
    assert r.status_code == 200 and "_supprimes" not in r.json()["message"]
    assert not (panel.sauvegardes / "_supprimes").exists()


def test_une_suppression_inachevee_se_relance(panel, docker, monkeypatch):  # noqa: F811
    """Conteneur parti, sauvegardes pas encore déplacées : le serveur reste dans
    la liste, et une seconde demande va au bout."""
    panel.ranger_sous(1)
    vrai = backup_manager.set_aside
    monkeypatch.setattr(backup_manager, "set_aside", disque_plein)
    assert panel.http.delete("/api/servers/1").status_code == 500
    assert panel.serveurs() == [1] and panel.sous(1)["sauvegardes"] and panel.sous(1)["taches"]
    monkeypatch.setattr(backup_manager, "set_aside", vrai)
    assert panel.http.delete("/api/servers/1").status_code == 200
    assert panel.serveurs() == [] and panel.sous(1) == RIEN and len(panel.gardees()) == 1
