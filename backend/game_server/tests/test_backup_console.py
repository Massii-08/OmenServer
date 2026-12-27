"""La console d'un Minecraft figé ne répond jamais : ni la sauvegarde ni le
démarrage du panel ne doivent l'attendre sans fin.

Chaque opération tourne dans un fil à part : bloquée, le test échoue au bout de
5 secondes au lieu de pendre.
"""

import threading
import time
import types

import pytest

from backend.game_server import backup_manager
from backend.game_server.tests.faux_docker import FauxConteneur, brancher


CID = FauxConteneur.id


@pytest.fixture
def serveur(tmp_path, monkeypatch):
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    for nom in ("TOGGLE_PATIENCE", "FLUSH_PATIENCE", "STARTUP_PATIENCE"):
        monkeypatch.setattr(backup_manager, nom, 0.5, raising=False)
    conteneur = FauxConteneur(tmp_path / "conteneur", status="running")
    conteneur.ecrire("/data/world/level.dat", b"monde du lundi")
    return brancher(monkeypatch, conteneur)


@pytest.fixture
def console(serveur):
    """``console.figer(conteneur, *commandes)`` : ces commandes restent sans réponse.
    ``console.finir(operation)`` : échoue si l'opération ne rend pas la main."""
    liberer, fils = threading.Event(), []

    def figer(conteneur, *commandes):
        vrai = conteneur.exec_run

        def exec_run(cmd, **kw):
            if cmd[1] not in commandes:
                return vrai(cmd, **kw)
            conteneur.journal.append(cmd)
            liberer.wait()
            return 1, b""
        conteneur.exec_run = exec_run

    def finir(operation):
        erreurs = []

        def lancer():
            try:
                operation()
            except BaseException as e:  # à rendre au fil du test
                erreurs.append(e)
        fil = threading.Thread(target=lancer, daemon=True)
        fils.append(fil)
        fil.start()
        fil.join(5)
        assert not fil.is_alive(), "l'opération attend encore la console"
        if erreurs:
            raise erreurs[0]

    yield types.SimpleNamespace(figer=figer, finir=finir, liberer=liberer)
    # Avant que monkeypatch ne rende les vrais dossiers
    liberer.set()
    for fil in fils:
        fil.join(5)


def marque(server_id=1):
    return backup_manager.BACKUPS_DIR / str(server_id) / "_autosave-coupe"


def sauver():
    backup_manager.create_backup(1, "Survie", CID)


def archives():
    return list((backup_manager.BACKUPS_DIR / "1" / "manual").glob("*.tar.gz"))


def commandes(conteneur):
    return [c[1] if isinstance(c, list) else c for c in conteneur.journal]


def test_tout_fige_la_sauvegarde_se_fait_et_la_marque_reste(serveur, console):
    console.figer(serveur, "save-off", "save-all flush", "save-on")

    console.finir(sauver)

    assert len(archives()) == 1
    assert marque().exists()
    # Le flush attendrait pour rien ; save-on annule le save-off en attente
    assert commandes(serveur) == ["save-off", "copie", "save-on"]


def test_save_off_sans_reponse_mais_save_on_accepte(serveur, console):
    console.figer(serveur, "save-off")

    console.finir(sauver)

    assert len(archives()) == 1
    assert commandes(serveur) == ["save-off", "copie", "save-on"]
    assert not marque().exists()


def test_flush_sans_reponse(serveur, console):
    console.figer(serveur, "save-all flush")

    console.finir(sauver)

    assert len(archives()) == 1
    assert commandes(serveur) == ["save-off", "save-all flush", "copie", "save-on"]
    assert serveur.autosave is True
    assert not marque().exists()


def test_au_demarrage_un_serveur_fige_ne_retient_pas_les_autres(
        serveur, console, tmp_path, monkeypatch):
    sain = FauxConteneur(tmp_path / "sain", status="running")
    sain.id, sain.autosave = "autre", False
    tous = {CID: serveur, "autre": sain}
    client = types.SimpleNamespace(containers=types.SimpleNamespace(get=tous.__getitem__))
    monkeypatch.setattr("docker.from_env", lambda *a, **k: client)
    for server_id in (1, 2):
        marque(server_id).parent.mkdir(parents=True)
        marque(server_id).touch()
    console.figer(serveur, "save-on")

    console.finir(lambda: backup_manager.resume_autosaves({1: CID, 2: "autre"}))

    assert sain.autosave is True
    assert not marque(2).exists()
    assert marque(1).exists()  # à refaire au prochain démarrage


@pytest.fixture
def parc(serveur, tmp_path):
    """Cinq serveurs à l'enregistrement coupé, le sain (#5) en dernier."""
    conteneurs = {}
    for server_id in range(1, 6):
        conteneur = FauxConteneur(tmp_path / f"serveur{server_id}", status="running")
        conteneur.id, conteneur.autosave = f"s{server_id}", False
        conteneurs[conteneur.id] = conteneur
        marque(server_id).parent.mkdir(parents=True)
        marque(server_id).touch()
    return conteneurs


def docker_de(monkeypatch, get):
    client = types.SimpleNamespace(containers=types.SimpleNamespace(get=get))
    monkeypatch.setattr("docker.from_env", lambda *a, **k: client)


def reprendre(console):
    """Rend la main en à peine plus que l'attente, commune à tous les serveurs."""
    debut = time.monotonic()
    console.finir(lambda: backup_manager.resume_autosaves({i: f"s{i}" for i in range(1, 6)}))
    assert time.monotonic() - debut < 2 * backup_manager.STARTUP_PATIENCE


def marques():
    return [i for i in range(1, 6) if marque(i).exists()]


def test_l_attente_au_demarrage_est_commune_aux_jeux_figes(parc, console, monkeypatch):
    docker_de(monkeypatch, parc.__getitem__)
    for server_id in range(1, 5):
        console.figer(parc[f"s{server_id}"], "save-on")

    reprendre(console)

    assert parc["s5"].autosave is True
    assert marques() == [1, 2, 3, 4]


def test_l_attente_est_commune_quand_docker_ne_rend_pas_un_conteneur(parc, console, monkeypatch):
    def get(docker_id):
        if docker_id != "s5":
            console.liberer.wait()
            raise TimeoutError("read timed out")
        return parc[docker_id]
    docker_de(monkeypatch, get)

    reprendre(console)

    assert parc["s5"].autosave is True
    assert marques() == [1, 2, 3, 4]


def test_l_attente_est_commune_quand_docker_ne_repond_pas(parc, console, monkeypatch):
    def from_env(*a, **k):
        console.liberer.wait()
        raise TimeoutError("read timed out")
    monkeypatch.setattr("docker.from_env", from_env)

    reprendre(console)

    assert marques() == [1, 2, 3, 4, 5]


def test_une_reponse_tardive_retablit_quand_meme_le_serveur(serveur, console):
    reveil, vrai = threading.Event(), serveur.exec_run

    def lente(cmd, **kw):
        reveil.wait(10)
        return vrai(cmd, **kw)
    serveur.exec_run, serveur.autosave = lente, False
    marque().parent.mkdir(parents=True)
    marque().touch()

    console.finir(lambda: backup_manager.resume_autosaves({1: CID}))
    assert marque().exists()

    reveil.set()
    limite = time.monotonic() + 5
    while marque().exists() and time.monotonic() < limite:
        time.sleep(0.01)
    assert not marque().exists()
    assert serveur.autosave is True
