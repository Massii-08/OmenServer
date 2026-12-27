"""Le conteneur SFTP : ce qu'il monte et les comptes qu'il crée, avec un faux client Docker.

La vraie connexion est essayée dans `test_docker_reel.py`.
"""

import logging

import docker
import pytest
from sqlalchemy.orm import Session

from backend.game_server import docker_manager, sftp_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import make_engine


class FauxDocker:
    """`montages` : conteneur → {dossier: volume}, ou l'erreur que rend Docker."""

    def __init__(self, montages):
        self.montages, self.lances = montages, []
        self.containers = self.images = self

    def ping(self):
        return True

    def get(self, nom):
        montages = self.montages.get(nom)
        if montages is None:  # aussi l'ancien conteneur SFTP et l'image
            erreur = Exception(f"No such container: {nom}")
            erreur.status_code = 404
            raise erreur
        if isinstance(montages, Exception):
            raise montages
        return type("Conteneur", (), {"name": nom, "attrs": {"Mounts": [
            {"Type": "volume", "Name": volume, "Destination": dossier, "RW": True}
            for dossier, volume in montages.items()]}})()

    def pull(self, image):
        pass

    def run(self, image, **options):
        self.lances.append(options)
        return type("Conteneur", (), {"short_id": "abc"})()


@pytest.fixture
def reconstruire(monkeypatch):
    """reconstruire({conteneur: montages}) → (résultat, options de `docker run` ou None)."""
    def _reconstruire(montages):
        faux = FauxDocker(montages)
        monkeypatch.setattr(docker, "from_env", lambda *a, **k: faux)
        monkeypatch.setattr(docker_manager, "_get_docker_client", lambda: faux)
        with Session(make_engine()) as db:
            db.add_all(GameServer(id=i, name=nom, docker_id=nom, sftp_password=f"secret{i}")
                       for i, nom in enumerate(montages, 1))
            db.commit()
            resultat = sftp_manager.rebuild_sftp_container(db)
        return resultat, faux.lances[0] if faux.lances else None
    return _reconstruire


def test_chaque_compte_a_les_volumes_de_son_serveur(reconstruire):
    resultat, options = reconstruire({
        "mc": {"/data": "monde1"},
        "mc2": {"/data": "monde2", "/data/world": "monde2b", "/extras": "extras"},
        "terraria": {"/plugins": "plugins", "/tshock/logs": "journaux"},
    })
    assert resultat == {"status": "running", "users": 3, "container_id": "abc"}
    # 1000:1000, le propriétaire des fichiers du jeu : un autre UID ne pourrait pas y écrire
    assert options["command"].split() == [
        "mc_1:secret1:1000:1000:data", "mc_2:secret2:1000:1000:data", "mc_3:secret3:1000:1000:data"]
    assert options["volumes"] == [
        "monde1:/home/mc_1/data:rw",
        # Rien n'est monté DANS le monde : Docker y créerait un dossier
        "monde2:/home/mc_2/data:rw", "monde2b:/home/mc_2/data/world:rw", "extras:/home/mc_2/extras:rw",
        "plugins:/home/mc_3/data/plugins:rw", "journaux:/home/mc_3/data/tshock/logs:rw",
    ]
    assert "volumes_from" not in options


def test_un_serveur_illisible_ne_prive_pas_les_autres(reconstruire, caplog):
    caplog.set_level(logging.DEBUG)
    resultat, options = reconstruire(
        {"panne": RuntimeError("délai dépassé"), "disparu": None, "sans-volume": {}, "mc": {"/data": "monde"}})
    assert (resultat["status"], resultat["users"]) == ("running", 1)
    assert options["command"] == "mc_4:secret4:1000:1000:data"
    assert options["volumes"] == ["monde:/home/mc_4/data:rw"]
    avertis = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert [n for n in (1, 2, 3, 4) if any(f"serveur {n} " in m for m in avertis)] == [1, 2, 3]
    assert "secret" not in caplog.text


def test_aucun_serveur_lisible(reconstruire):
    assert reconstruire({"disparu": None}) == ({"status": "no_containers", "users": 0}, None)
