"""Sauvegarde puis restauration d'un serveur : ce qui a été sauvegardé revient à
sa place, et une archive abîmée, piégée ou d'un autre serveur ne touche à rien.

Le faux conteneur garde ses fichiers dans un vrai dossier et reproduit les deux
appels Docker utilisés : `get_archive("/data")` rend un tar dont la racine est
`data/`, `put_archive(chemin, tar)` l'extrait SOUS ce chemin.
"""

import io
import os
import tarfile
import threading
from datetime import datetime, timedelta

import docker
import pytest

from backend.game_server import backup_manager, backup_router, router as gs
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import INTRUDER_ID, OWNER_ID, build_client


class _NotFound(Exception):
    status_code = 404


class FauxConteneur:
    """Un serveur : ses fichiers (`racine`), et ce que Minecraft garde encore en
    mémoire tant que `save-all flush` ne l'a pas écrit (`en_memoire`)."""

    def __init__(self, racine, status="exited", rcon=True):
        self.racine, self.status, self.rcon = racine, status, rcon
        self.en_memoire, self.journal, self.recu = {}, [], None
        self.autosave = True
        self.avant_copie = self.couper = None

    def ecrire(self, chemin, contenu):
        cible = self.racine / chemin.lstrip("/")
        cible.parent.mkdir(parents=True, exist_ok=True)
        cible.write_bytes(contenu)

    def lire(self, chemin):
        return (self.racine / chemin.lstrip("/")).read_bytes()

    def existe(self, chemin):
        return (self.racine / chemin.lstrip("/")).exists()

    def exec_run(self, cmd, **kw):
        self.journal.append(cmd)
        if not self.rcon:
            return 127, b"executable file not found in $PATH"
        if cmd == ["rcon-cli", "save-all flush"]:
            for chemin, contenu in self.en_memoire.items():
                self.ecrire(chemin, contenu)
        elif cmd in (["rcon-cli", "save-off"], ["rcon-cli", "save-on"]):
            self.autosave = cmd[1] == "save-on"
        return 0, b""

    def get_archive(self, chemin, **kw):
        source = self.racine / chemin.lstrip("/")
        if not source.exists():
            raise _NotFound(chemin)
        if self.avant_copie:
            self.avant_copie()
        self.journal.append("copie")
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as tar:
            tar.add(source, arcname=source.name)
        contenu = buf.getvalue()
        if self.couper:
            contenu = self.couper(contenu)
        return iter([contenu[i:i + 4096] for i in range(0, len(contenu), 4096)]), {}

    def put_archive(self, chemin, data):
        self.recu = data
        contenu = data if isinstance(data, bytes) else data.read()
        with tarfile.open(fileobj=io.BytesIO(contenu)) as tar:
            tar.extractall(self.racine / chemin.lstrip("/"), filter="fully_trusted")
        return True


@pytest.fixture
def serveur(tmp_path, monkeypatch):
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    conteneur = FauxConteneur(tmp_path / "conteneur")
    conteneur.ecrire("/data/world/level.dat", b"monde du lundi")
    conteneur.ecrire("/data/server.properties", b"level-name=world\n")
    client = type("Client", (), {"containers": type("C", (), {
        "get": staticmethod(lambda cid: conteneur)})()})()
    monkeypatch.setattr(docker, "from_env", lambda *a, **k: client)
    return conteneur


def sauver(nom=None, serveur_nom="Survie", type_="manual", server_id=1):
    return backup_manager.create_backup(server_id, serveur_nom, "cid", nom, type_)


def dossier(type_="manual", server_id=1):
    return backup_manager.BACKUPS_DIR / str(server_id) / type_


def poser(nom, type_="auto", contenu=b"archive"):
    """Pose un fichier déjà présent sur le disque (ancienne sauvegarde)."""
    dossier(type_).mkdir(parents=True, exist_ok=True)
    (dossier(type_) / f"{nom}.tar.gz").write_bytes(contenu)


# --- Aller-retour -----------------------------------------------------------

def test_restaurer_remet_le_monde_a_sa_place(serveur):
    ident = sauver()["id"]
    serveur.ecrire("/data/world/level.dat", b"monde abime du mardi")

    backup_manager.restore_backup(1, ident, "cid")

    assert serveur.lire("/data/world/level.dat") == b"monde du lundi"
    assert not serveur.existe("/data/data")


def test_une_archive_d_avant_la_correction_se_restaure_aussi(serveur, tmp_path):
    """Les sauvegardes déjà sur le disque contiennent `<nom>/data/…`."""
    source = tmp_path / "ancienne"
    (source / "data" / "world").mkdir(parents=True)
    (source / "data" / "world" / "level.dat").write_bytes(b"monde de novembre")
    dossier().mkdir(parents=True)
    with tarfile.open(dossier() / "survie_20261101_120000.tar.gz", "w:gz") as tar:
        tar.add(source, arcname="survie_20261101_120000")

    backup_manager.restore_backup(1, "survie_20261101_120000", "cid")

    assert serveur.lire("/data/world/level.dat") == b"monde de novembre"
    assert not serveur.existe("/data/data")


def test_les_donnees_reviennent_dans_le_dossier_d_ou_elles_viennent(serveur):
    """Une image proxy range tout dans /server, pas dans /data."""
    os.rename(serveur.racine / "data", serveur.racine / "server")
    ident = sauver()["id"]
    serveur.ecrire("/server/server.properties", b"casse")

    backup_manager.restore_backup(1, ident, "cid")

    assert serveur.lire("/server/server.properties") == b"level-name=world\n"


def test_liens_droits_et_noms_longs_survivent_a_l_aller_retour(serveur):
    long = "/data/world/" + "dossier-au-nom-tres-long/" * 12 + "région é.mca"
    serveur.ecrire(long, b"region")
    serveur.ecrire("/data/start.sh", b"#!/bin/sh\n")
    os.chmod(serveur.racine / "data" / "start.sh", 0o750)
    os.symlink("world", serveur.racine / "data" / "monde-actuel")
    ident = sauver()["id"]
    (serveur.racine / "data").rename(serveur.racine / "perdu")
    (serveur.racine / "data").mkdir()

    backup_manager.restore_backup(1, ident, "cid")

    assert serveur.lire(long) == b"region"
    assert os.stat(serveur.racine / "data" / "start.sh").st_mode & 0o777 == 0o750
    assert os.readlink(serveur.racine / "data" / "monde-actuel") == "world"


def test_restaurer_ne_charge_pas_le_monde_en_memoire(serveur):
    backup_manager.restore_backup(1, sauver()["id"], "cid")
    assert not isinstance(serveur.recu, bytes)


# --- Rien n'est modifié si la restauration ne peut pas aboutir ---------------

@pytest.mark.parametrize("etat", ["running", "paused", "restarting", "removing"])
def test_restauration_refusee_si_le_serveur_n_est_pas_arrete(serveur, etat):
    ident = sauver()["id"]
    serveur.ecrire("/data/world/level.dat", b"partie en cours")
    serveur.status = etat

    with pytest.raises(RuntimeError, match="Arrête le serveur"):
        backup_manager.restore_backup(1, ident, "cid")

    assert serveur.lire("/data/world/level.dat") == b"partie en cours"


def test_une_archive_abimee_ne_touche_pas_au_monde(serveur):
    serveur.ecrire("/data/world/r.0.0.mca", os.urandom(200_000))
    ident = sauver()["id"]
    archive = dossier() / f"{ident}.tar.gz"
    contenu = archive.read_bytes()
    archive.write_bytes(contenu[:len(contenu) // 2])
    serveur.ecrire("/data/world/level.dat", b"partie en cours")

    with pytest.raises(RuntimeError):
        backup_manager.restore_backup(1, ident, "cid")

    assert serveur.recu is None
    assert serveur.lire("/data/world/level.dat") == b"partie en cours"


def test_une_archive_piegee_n_ecrit_rien_sur_la_machine_hote(serveur, tmp_path):
    """Un lien puis un fichier « à travers » ce lien, et un nom qui remonte."""
    hote = tmp_path / "hote"
    hote.mkdir()
    dossier().mkdir(parents=True)
    with tarfile.open(dossier() / "piege_20260101_120000.tar.gz", "w:gz") as tar:
        racine = tarfile.TarInfo("piege/data")
        racine.type = tarfile.DIRTYPE
        tar.addfile(racine)
        lien = tarfile.TarInfo("piege/data/sortie")
        lien.type, lien.linkname = tarfile.SYMTYPE, str(hote)
        tar.addfile(lien)
        for nom in ("piege/data/sortie/a.txt", "piege/data/../../../../../../hote/b.txt"):
            info = tarfile.TarInfo(nom)
            info.size = 5
            tar.addfile(info, io.BytesIO(b"pwned"))
    serveur.put_archive = lambda chemin, data: True  # Docker confine au conteneur

    try:
        backup_manager.restore_backup(1, "piege_20260101_120000", "cid")
    except RuntimeError:
        pass

    assert list(hote.iterdir()) == []


# --- Une sauvegarde n'existe que complète -----------------------------------

def test_une_sauvegarde_coupee_en_route_n_est_pas_proposee(serveur, monkeypatch):
    """Panel tué pendant la compression : KeyboardInterrupt passe à côté des
    `except Exception`, comme un arrêt brutal."""
    vrai = tarfile.TarFile.addfile

    def tue(self, info, fileobj=None):
        if self.fileobj.__class__.__name__ == "GzipFile" and info.isreg():
            raise KeyboardInterrupt
        return vrai(self, info, fileobj)

    monkeypatch.setattr(tarfile.TarFile, "addfile", tue)
    with pytest.raises(KeyboardInterrupt):
        sauver(type_="auto")
    monkeypatch.undo()
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", serveur.racine.parent / "backups")

    assert backup_manager.list_backups(1, "auto") == []


def test_les_restes_d_une_operation_coupee_sont_purges(serveur):
    for reste in ("_temp_auto_20260101_120000", "_restore_auto_20260101_120000"):
        (dossier("auto") / reste).mkdir(parents=True)
        (dossier("auto") / reste / "container_data.tar").write_bytes(b"x" * 1000)

    sauver(type_="auto")

    assert [p.name for p in dossier("auto").iterdir() if not p.name.endswith(".tar.gz")] == []


def test_une_copie_docker_tronquee_n_est_pas_gardee(serveur):
    """Coupure juste après un fichier : tarfile lit ce tar sans se plaindre."""
    serveur.ecrire("/data/zzz.txt", b"dernier fichier")

    def couper(contenu):
        with tarfile.open(fileobj=io.BytesIO(contenu)) as tar:
            return contenu[:tar.getmember("data/zzz.txt").offset]

    serveur.couper = couper
    with pytest.raises(RuntimeError, match="incomplète"):
        sauver()
    assert backup_manager.list_backups(1) == []


def test_la_vraie_cause_d_un_echec_est_dite(serveur, monkeypatch):
    def refuse(chemin, **kw):
        raise OSError(28, "No space left on device")
    serveur.get_archive = refuse
    with pytest.raises(RuntimeError, match="No space left"):
        sauver()


def test_dossier_de_donnees_absent_du_conteneur(serveur):
    os.rename(serveur.racine / "data", serveur.racine / "ailleurs")
    with pytest.raises(RuntimeError, match="Impossible de trouver les données"):
        sauver()


# --- Serveur allumé ---------------------------------------------------------

def test_serveur_allume_ecrit_son_monde_avant_la_copie(serveur):
    serveur.status = "running"
    serveur.en_memoire = {"/data/world/level.dat": b"construit il y a deux minutes"}
    serveur.avant_copie = lambda: etats.append(serveur.autosave)
    etats = []

    ident = sauver()["id"]
    serveur.status = "exited"
    serveur.ecrire("/data/world/level.dat", b"autre chose")
    backup_manager.restore_backup(1, ident, "cid")

    assert serveur.lire("/data/world/level.dat") == b"construit il y a deux minutes"
    assert etats == [False]          # rien n'est réécrit pendant la copie
    assert serveur.autosave is True  # et l'enregistrement automatique revient


def test_l_enregistrement_automatique_revient_meme_si_la_copie_echoue(serveur):
    serveur.status = "running"

    def echoue():
        raise OSError("disque plein")
    serveur.avant_copie = echoue
    with pytest.raises(RuntimeError):
        sauver()
    assert ["rcon-cli", "save-off"] in serveur.journal
    assert serveur.autosave is True


def test_panel_tue_pendant_la_copie_l_enregistrement_revient_au_demarrage(serveur):
    serveur.status = "running"

    def tue():
        raise SystemExit  # ni `except Exception`, ni réponse de Minecraft ensuite
    serveur.avant_copie = tue
    vrai = serveur.exec_run
    serveur.exec_run = lambda cmd, **kw: (1, b"") if cmd[1] == "save-on" else vrai(cmd, **kw)
    with pytest.raises(SystemExit):
        sauver()
    assert serveur.autosave is False

    serveur.exec_run = vrai
    backup_manager.resume_autosaves({1: "cid"})
    assert serveur.autosave is True
    serveur.journal.clear()
    backup_manager.resume_autosaves({1: "cid"})
    assert serveur.journal == []  # une seule fois


def test_un_jeu_sans_rcon_est_sauvegarde_comme_avant(serveur):
    serveur.status, serveur.rcon = "running", False
    assert sauver()["size_bytes"] > 0
    assert serveur.journal == [["rcon-cli", "save-off"], "copie"]


def test_serveur_arrete_aucune_commande(serveur):
    sauver()
    assert serveur.journal == ["copie"]


# --- Une seule opération à la fois ------------------------------------------

def test_sauvegarde_et_restauration_ne_se_croisent_pas(serveur):
    ident = sauver()["id"]
    pret, suite, erreurs = threading.Event(), threading.Event(), []

    def attendre():
        pret.set()
        assert suite.wait(5)
    serveur.avant_copie = attendre

    fil = threading.Thread(target=lambda: sauver("longue"))
    fil.start()
    assert pret.wait(5)
    serveur.avant_copie = None
    try:
        for operation in (lambda: sauver("autre"),
                          lambda: backup_manager.restore_backup(1, ident, "cid")):
            try:
                operation()
            except RuntimeError as e:
                erreurs.append(str(e))
    finally:
        suite.set()
        fil.join(5)

    assert len(erreurs) == 2 and all("déjà en cours" in e for e in erreurs)
    assert serveur.recu is None
    # Une fois finie, la place est libre — et un autre serveur n'a jamais été bloqué.
    backup_manager.restore_backup(1, ident, "cid")


# --- Noms -------------------------------------------------------------------

@pytest.mark.parametrize("nom,serveur_nom", [
    ("avant mise à jour !", "Survie"),
    (None, "L'Île d'été #1"),
    (None, "../../../ailleurs"),
    ("a..b", "Survie"),
    ("monde.tar", "Survie"),
    ("备份", "Survie"),
    ("x" * 400, "Survie"),
])
def test_toute_sauvegarde_creee_reste_restaurable_renommable_et_supprimable(serveur, nom, serveur_nom):
    ident = sauver(nom, serveur_nom)["id"]
    assert [b["id"] for b in backup_manager.list_backups(1, "manual")] == [ident]

    backup_manager.restore_backup(1, ident, "cid")
    nouveau = backup_manager.rename_backup(1, ident, "été 2026 : fini ?")["id"]
    assert [b["id"] for b in backup_manager.list_backups(1, "manual")] == [nouveau]
    assert backup_manager.delete_backup(1, nouveau)
    assert backup_manager.list_backups(1) == []


def test_une_ancienne_sauvegarde_accentuee_redevient_utilisable(serveur):
    ident = sauver()["id"]
    horodatage = ident.split("_", 1)[1]
    os.rename(dossier() / f"{ident}.tar.gz", dossier() / f"avant-mise-à-jour_{horodatage}.tar.gz")
    serveur.ecrire("/data/world/level.dat", b"casse")

    liste = backup_manager.list_backups(1, "manual")
    assert len(liste) == 1
    backup_manager.restore_backup(1, liste[0]["id"], "cid")
    assert serveur.lire("/data/world/level.dat") == b"monde du lundi"


# --- Rotation ---------------------------------------------------------------

def test_la_rotation_supprime_les_plus_vieilles_quel_que_soit_leur_nom(serveur):
    debut = datetime(2026, 12, 1, 12, 0, 0)
    noms = []
    for jour in range(12):
        prefixe = {0: "zzz-la-plus-vieille", 11: "aaa-la-plus-recente"}.get(jour, "auto")
        noms.append(f"{prefixe}_{(debut + timedelta(days=jour)):%Y%m%d_%H%M%S}")
        poser(noms[-1])

    backup_manager.cleanup_old_backups(1, keep=10, backup_type="auto")

    restantes = [b["id"] for b in backup_manager.list_backups(1, "auto")]
    assert restantes == list(reversed(noms[2:]))


# --- Cloisonnement entre serveurs -------------------------------------------

@pytest.fixture
def client_du_serveur_1(serveur):
    """Le propriétaire du serveur 1 ; le serveur 2 et sa sauvegarde sont à un autre."""
    client, factory = build_client(backup_router.router, lambda: OWNER_ID)
    db = factory()
    db.add(GameServer(id=2, name="Voisin", game_type="minecraft", docker_id="cid2",
                      port=25566, owner_id=INTRUDER_ID, status="stopped"))
    db.commit()
    db.close()
    return client


@pytest.mark.parametrize("type_", ["../2/manual", "..", "autre", ""])
def test_un_type_inconnu_ne_mene_pas_aux_sauvegardes_d_un_autre(client_du_serveur_1, serveur, type_):
    voisin = sauver("voisin", server_id=2)["id"]
    archive = dossier(server_id=2) / f"{voisin}.tar.gz"
    base, params = "/api/servers/1", {"backup_type": type_}

    reponses = [
        client_du_serveur_1.post(f"{base}/restore/{voisin}", params=params),
        client_du_serveur_1.put(f"{base}/backups/{voisin}", params=params, json={"new_name": "x"}),
        client_du_serveur_1.delete(f"{base}/backups/{voisin}", params=params),
    ]

    assert all(r.status_code in (400, 404, 422) for r in reponses), [r.status_code for r in reponses]
    assert archive.exists() and serveur.recu is None
    assert {p.name for p in backup_manager.BACKUPS_DIR.glob("1/*")} <= {"auto", "manual"}


# --- Le serveur ne démarre pas sur un monde à moitié remplacé ---------------

def test_pas_de_demarrage_pendant_une_restauration(serveur, monkeypatch):
    ident = sauver()["id"]
    demarrages = []
    monkeypatch.setattr(gs.docker_manager, "start_container", demarrages.append)
    monkeypatch.setattr(gs.docker_manager, "stop_container", demarrages.append)
    client, _ = build_client(gs.router, lambda: OWNER_ID)
    vrai, codes = serveur.put_archive, []

    def pendant(chemin, data):
        codes.extend(client.post(f"/api/servers/1/{a}").status_code for a in ("start", "restart"))
        return vrai(chemin, data)
    serveur.put_archive = pendant

    backup_manager.restore_backup(1, ident, "cid")

    assert codes == [409, 409] and demarrages == []
    assert client.post("/api/servers/1/start").status_code == 200
