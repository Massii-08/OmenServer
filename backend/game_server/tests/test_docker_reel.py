"""Fichiers, sauvegardes, suppression et SFTP contre un VRAI Docker.

Les autres tests du module parlent à un faux conteneur (`faux_docker.py`), qui
peut se tromper sur ce que fait Docker. Ceux-ci tournent dans le job
« docker-reel » de la CI ; sans Docker ou sans les trois images, ils sont ignorés.
Avec DOCKER_REEL=1, ils échouent au lieu d'être ignorés : jamais un faux vert.

Pour les lancer à la main (rien n'est téléchargé d'ici) :
    docker pull debian:stable-slim && docker pull busybox && docker pull atmoz/sftp
    DOCKER_REEL=1 python -m pytest backend/game_server/tests/test_docker_reel.py

Chaque test a son conteneur, supprimé à la fin avec son volume et son image.
"""

import io
import itertools
import os
import random
import uuid
from contextlib import suppress

import docker
import pytest
from docker.errors import ImageNotFound, NotFound
from docker.models.containers import Container
from sqlalchemy.orm import Session

from backend.game_server import autostart, backup_manager, container_files, docker_manager, sftp_manager
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import make_engine

IMAGE = "debian:stable-slim"
ATTENDRE = "trap exit TERM; sleep 900 & wait"  # s'arrête dès qu'on le demande


@pytest.fixture(scope="module")
def client():
    try:
        client = docker.from_env()
        client.images.get(IMAGE)
        client.images.get("busybox")  # celle des commandes sur un serveur éteint
        client.images.get(sftp_manager.SFTP_IMAGE)
    except Exception as e:  # noqa: BLE001
        if os.environ.get("DOCKER_REEL") == "1":
            pytest.fail(f"DOCKER_REEL=1, mais Docker n'est pas prêt : {e}")
        pytest.skip(f"Pas de Docker prêt : {e}")
    yield client
    client.close()


class Serveur:
    """Un conteneur rangé comme ceux d'itzg : /data est un volume anonyme."""

    def __init__(self, client, docker_id, allume):
        self.client, self.id, self.allume = client, docker_id, allume

    @property
    def conteneur(self):
        return self.client.containers.get(self.id)

    @property
    def volumes(self):
        return [m["Name"] for m in self.conteneur.attrs["Mounts"]]

    def sh(self, commande):
        """Commande lancée en root dans le conteneur, remis ensuite dans son état."""
        if not self.allume:
            self.conteneur.start()
        code, sortie = self.conteneur.exec_run(["sh", "-ec", commande])
        if not self.allume:
            self.conteneur.kill()
        assert code == 0, sortie.decode()
        return sortie.decode()

    def arbre(self):
        """Tout ce qu'il y a dans /data : genre, propriétaire, droits, nom, cible, contenu."""
        lignes = self.sh("cd /data; find . -mindepth 1 -printf '%y %U:%G %m %P %l\\n'; "
                         "find . -type f -exec sha256sum {} +")
        return sorted(ligne.rstrip() for ligne in lignes.split("\n") if ligne)


@pytest.fixture
def creer(client, monkeypatch, tmp_path):
    """creer(allume=…, volumes=…) → Serveur ; tout est supprimé à la fin."""
    monkeypatch.setattr(docker_manager, "_docker_client", client)
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    jeton = uuid.uuid4().hex
    a_nous = {"label": f"omen-test={jeton}"}
    a_supprimer = []

    def _creer(allume=True, volumes=("/data",), nom=None):
        docker_id = client.api.create_container(
            IMAGE, ["sh", "-c", ATTENDRE], name=nom, labels={"omen-test": jeton},
            volumes=list(volumes) or None)["Id"]
        serveur = Serveur(client, docker_id, allume)
        a_supprimer.extend(serveur.volumes)
        if allume:
            serveur.conteneur.start()
        serveur.sh("mkdir -p /data; chown 1000:1000 /data")
        return serveur

    _creer.depot = f"omen-test-{jeton}"  # nom des images faites par `clone_container`
    yield _creer

    for conteneur in client.containers.list(all=True, filters=a_nous):
        conteneur.remove(force=True, v=True)
    for nom in a_supprimer:
        with suppress(NotFound):
            client.volumes.get(nom).remove()
    with suppress(ImageNotFound):
        client.images.remove(f"{_creer.depot}:rebuild")
    assert client.containers.list(all=True, filters=a_nous) == []


@pytest.fixture(params=["allumé", "éteint"])
def serveur(request, creer):
    return creer(allume=request.param == "allumé")


def noms(docker_id, dossier):
    return sorted(e["name"] for e in container_files.listdir(docker_id, dossier))


# --- Fichiers -----------------------------------------------------------------

def test_lire_et_ecrire(serveur):
    serveur.sh("mkdir /data/config; printf 'a: 1' > /data/config/a.yml; "
               "chown -R 1234:1000 /data/config; chmod 640 /data/config/a.yml")
    assert container_files.read(serveur.id, "/data/config/a.yml") == b"a: 1"
    assert container_files.read(serveur.id, "/data/config/absent.yml") is None

    # Plus gros que les tampons de Docker : un flux mal refermé bloquerait la suite
    gros = os.urandom(5_000_000)
    container_files.write(serveur.id, "/data/gros.bin", io.BytesIO(gros), len(gros))
    assert container_files.read(serveur.id, "/data/gros.bin") == gros
    with pytest.raises(ValueError, match="trop volumineux"):
        container_files.read(serveur.id, "/data/gros.bin", container_files.MAX_EDIT)

    # Un ancien fichier garde son propriétaire et ses droits, un neuf suit son dossier
    container_files.write(serveur.id, "/data/config/a.yml", b"a: 22")
    container_files.write(serveur.id, "/data/config/neuf.yml", b"")
    assert serveur.sh("cd /data; stat -c '%n %u:%g %a %s' gros.bin config/*").splitlines() == [
        "gros.bin 1000:1000 644 5000000",
        "config/a.yml 1234:1000 640 5",
        "config/neuf.yml 1234:1000 644 0",
    ]


def test_aucun_nom_n_est_deforme(serveur):
    bizarres = ["Mondes d'été (1)", "[Fabric] a&b$c;.jar", "-rf", "100%\\n 日本\u2028.txt"]
    for nom in bizarres:
        container_files.write(serveur.id, f"/data/{nom}", nom.encode())
    assert noms(serveur.id, "/data") == sorted(bizarres)
    for nom in bizarres:
        assert container_files.read(serveur.id, f"/data/{nom}") == nom.encode()
        container_files.rename(serveur.id, f"/data/{nom}", f"/data/{nom} 2")
    assert noms(serveur.id, "/data") == sorted(f"{nom} 2" for nom in bizarres)
    for nom in bizarres:
        container_files.remove(serveur.id, f"/data/{nom} 2")
    assert container_files.listdir(serveur.id, "/data") == []


def test_lister(serveur):
    serveur.sh("cd /data; mkdir -p world/region; head -c 3000000 /dev/zero > world/region/r.mca; "
               "printf abc > b.txt; chmod 600 b.txt; ln -s world monde")
    entrees = container_files.listdir(serveur.id, "/data")
    assert {e["name"]: (e["is_dir"], e["size"], e["permissions"]) for e in entrees} == {
        "world": (True, 0, "drwxr-xr-x"), "b.txt": (False, 3, "-rw-------"), "monde": (False, 5, "lrwxrwxrwx")}
    assert container_files.listdir(serveur.id, "/data/absent") is None
    assert container_files.sizes(serveur.id, ["/data/world"])["/data/world"].endswith("M")


def test_renommer_creer_et_supprimer(serveur):
    serveur.sh("cd /data; mkdir -p world/region; printf a > a.txt; printf b > b.txt; chown -R 1000:1000 .")
    for deja_la in ("b.txt", "world"):  # `mv` rangerait a.txt DANS world
        with pytest.raises(container_files.AlreadyExists):
            container_files.rename(serveur.id, "/data/a.txt", f"/data/{deja_la}")
    with pytest.raises(ValueError):
        container_files.write(serveur.id, "/data/world", b"")  # Docker remplacerait le dossier entier
    with pytest.raises(ValueError):
        container_files.mkdir(serveur.id, "/data/a.txt")

    container_files.rename(serveur.id, "/data/world", "/data/monde")
    container_files.mkdir(serveur.id, "/data/plugins/Mon Plugin")
    container_files.remove(serveur.id, "/data/b.txt")
    container_files.remove(serveur.id, "/data/monde/region")
    assert [ligne for ligne in serveur.arbre() if ":" in ligne] == [
        "d 1000:1000 755 monde",
        "d 1000:1000 755 plugins",
        "d 1000:1000 755 plugins/Mon Plugin",
        "f 1000:1000 644 a.txt",
    ]


def test_les_liens_se_suivent_dans_le_conteneur(serveur):
    serveur.sh("mkdir -p /srv/ailleurs /data/world; printf dehors > /srv/ailleurs/a.txt; cd /data; "
               "printf monde > world/level.dat; ln -s world/level.dat dedans; ln -s dedans double; "
               "ln -s /srv/ailleurs/a.txt dehors; ln -s ../srv/ailleurs dossier; ln -s /nulle/part casse")
    lus = {nom: container_files.read(serveur.id, f"/data/{nom}") for nom in ("dedans", "double", "dehors", "casse")}
    assert lus == {"dedans": b"monde", "double": b"monde", "dehors": b"dehors", "casse": None}
    assert noms(serveur.id, "/data/dossier") == ["a.txt"]  # hors du volume, même éteint

    container_files.write(serveur.id, "/data/double", b"neuf")
    assert serveur.sh("cd /data; cat world/level.dat; readlink dedans double") == "neufworld/level.dat\ndedans\n"


@pytest.mark.parametrize("allume", [True, False], ids=["allumé", "éteint"])
def test_sans_volume(creer, allume):
    """Image choisie à la main : /data vit dans le conteneur, un conteneur jetable ne le voit pas."""
    serveur = creer(allume, volumes=())
    serveur.sh("mkdir /data/world; printf monde > /data/world/level.dat; chown -R 1000:1000 /data")
    container_files.write(serveur.id, "/data/neuf.txt", b"x")
    assert noms(serveur.id, "/data") == ["neuf.txt", "world"]
    if allume:
        container_files.rename(serveur.id, "/data/neuf.txt", "/data/a.txt")
        container_files.remove(serveur.id, "/data/a.txt")
        assert noms(serveur.id, "/data") == ["world"]
    else:
        for action in (lambda: container_files.rename(serveur.id, "/data/neuf.txt", "/data/a.txt"),
                       lambda: container_files.remove(serveur.id, "/data/neuf.txt")):
            with pytest.raises(ValueError, match="Allume le serveur"):
                action()
        assert noms(serveur.id, "/data") == ["neuf.txt", "world"]


# --- Sauvegardes --------------------------------------------------------------

MONDE = """
cd /data
mkdir -p world/region world/vide "plugins/Mon Plugin"
head -c 3000000 /dev/urandom > world/region/r.0.0.mca
printf niveau > world/level.dat
ln world/level.dat world/level.dat_old
ln -s level.dat world/courant
ln -s ../../etc/hostname world/dehors
ln -s /srv/partage absolu
printf reglages > "plugins/Mon Plugin/d'été (1).yml"
printf long > %s
printf clef > world/prive
chown -R 1000:1000 .
chown 1234:1000 world/prive
chmod 600 world/prive
""" % ("n" * 150)

DEGATS = """
cd /data
printf abime > world/region/r.0.0.mca
rm world/level.dat world/level.dat_old world/courant
mkdir world/level.dat
rmdir world/vide
printf x > world/vide
rm -r plugins absolu
chmod 644 world/prive
mkdir -p mods .cache/a/b
printf neuf > mods/sodium-0.6.jar
printf autre > world/region/r.1.0.mca
printf x > .cache/a/b/.cache
printf x > '-delete *[é]\nfin'
"""

# Où vit /data : dans un volume, dans le conteneur lui-même, ou dans deux volumes imbriqués
RANGEMENTS = pytest.mark.parametrize(
    "volumes", [("/data",), (), ("/data", "/data/world")], ids=["volume", "sans-volume", "imbriqués"])


@RANGEMENTS
@pytest.mark.parametrize("allume", [True, False], ids=["allumé", "éteint"])
def test_une_sauvegarde_restauree_rend_le_meme_monde(creer, allume, volumes):
    serveur = creer(allume, volumes)
    serveur.sh(MONDE + "chown 1234:1000 /data; chmod 750 /data")
    avant = serveur.arbre()
    assert len(avant) == 20  # 5 dossiers, 3 liens, 6 fichiers et leurs 6 contenus

    ident = backup_manager.create_backup(1, "Essai", serveur.id)["id"]
    serveur.sh(DEGATS)
    abime = serveur.arbre()
    assert abime != avant

    if allume:
        with pytest.raises(RuntimeError, match="Arrête le serveur"):
            backup_manager.restore_backup(1, ident, serveur.id)
        assert serveur.arbre() == abime
        docker_manager.stop_container(serveur.id)
        serveur.allume = False
    backup_manager.restore_backup(1, ident, serveur.id)
    assert serveur.arbre() == avant
    assert serveur.sh("stat -c '%u:%g %a' /data") == "1234:1000 750\n"  # le dossier lui-même reste
    assert [b["id"] for b in backup_manager.list_backups(1)] == [ident]


def casser_au_milieu(monkeypatch, site_tue=False):
    """Coupe au milieu la première archive de plus d'un Mo envoyée à Docker : il a déjà
    écrit ce qui précède. `site_tue` : personne n'est plus là pour voir l'erreur."""
    entier = Container.put_archive

    def coupe(self, path, data):
        taille = data.seek(0, os.SEEK_END)
        data.seek(0)
        if taille < 1_000_000:
            return entier(self, path, data)
        monkeypatch.setattr(Container, "put_archive", entier)
        try:
            return entier(self, path, data.read(taille // 2))
        finally:
            if site_tue:
                raise SystemExit

    monkeypatch.setattr(Container, "put_archive", coupe)


def couper(serveur, monkeypatch, ident):
    """Tue le site au milieu de cette restauration ; rend la copie de l'état d'avant."""
    casser_au_milieu(monkeypatch, site_tue=True)
    with pytest.raises(SystemExit):
        backup_manager.restore_backup(1, ident, serveur.id)
    copie, = {b["id"] for b in backup_manager.list_backups(1)} - {ident}
    assert copie in backup_manager.restore_refusal(1)
    return copie


@RANGEMENTS
def test_une_restauration_ratee_au_milieu_rend_l_etat_d_avant(creer, monkeypatch, volumes):
    serveur = creer(allume=False, volumes=volumes)
    serveur.sh(MONDE)
    ident = backup_manager.create_backup(1, "Essai", serveur.id)["id"]
    serveur.sh(DEGATS)
    abime = serveur.arbre()

    casser_au_milieu(monkeypatch)
    with pytest.raises(RuntimeError) as erreur:
        backup_manager.restore_backup(1, ident, serveur.id)

    assert serveur.arbre() == abime
    assert "revenu à son état d'avant" in str(erreur.value)
    assert backup_manager.restore_refusal(1) is None
    assert [b["id"] for b in backup_manager.list_backups(1)] == [ident]


@RANGEMENTS
def test_un_site_tue_au_milieu_laisse_le_serveur_bloque(creer, monkeypatch, volumes):
    """Bloqué jusqu'à ce que la restauration soit annulée, ou refaite."""
    serveur = creer(allume=False, volumes=volumes)
    serveur.sh(MONDE)
    avant = serveur.arbre()
    ident = backup_manager.create_backup(1, "Essai", serveur.id)["id"]
    serveur.sh(DEGATS)
    abime = serveur.arbre()

    copie = couper(serveur, monkeypatch, ident)
    assert serveur.arbre() not in (avant, abime)
    backup_manager.restore_backup(1, copie, serveur.id)
    assert (serveur.arbre(), backup_manager.restore_refusal(1)) == (abime, None)

    couper(serveur, monkeypatch, ident)
    assert serveur.arbre() not in (avant, abime)
    backup_manager.restore_backup(1, ident, serveur.id)
    assert (serveur.arbre(), backup_manager.restore_refusal(1)) == (avant, None)
    assert [b["id"] for b in backup_manager.list_backups(1)] == [ident]


def test_un_dossier_emporte_par_une_coupure_revient(creer, monkeypatch):
    """Hors volume, Docker supprime le dossier pour le vider : coupé juste là, il n'y est
    plus, ou c'est un fichier vide."""
    serveur = creer(allume=False, volumes=())

    def etat():
        return serveur.arbre(), serveur.sh("stat -c '%u:%g %a' /data")

    serveur.sh(MONDE + "chown 1234:1000 /data; chmod 750 /data")
    avant = etat()
    ident = backup_manager.create_backup(1, "Essai", serveur.id)["id"]
    serveur.sh(DEGATS + "chown 4321:1000 /data; chmod 700 /data")
    abime = etat()
    assert (avant[1], abime[1]) == ("1234:1000 750\n", "4321:1000 700\n")

    copie = couper(serveur, monkeypatch, ident)
    serveur.sh("rm -r /data")
    backup_manager.restore_backup(1, copie, serveur.id)
    assert (etat(), backup_manager.restore_refusal(1)) == (abime, None)

    couper(serveur, monkeypatch, ident)
    serveur.sh("rm -r /data; : > /data")
    backup_manager.restore_backup(1, ident, serveur.id)
    assert (etat(), backup_manager.restore_refusal(1)) == (avant, None)


def test_une_copie_coupee_n_est_jamais_listee(serveur, monkeypatch):
    serveur.sh("head -c 5000000 /dev/urandom > /data/r.0.0.mca")
    entier = Container.get_archive

    def coupe(self, path, **kw):
        morceaux, infos = entier(self, path, **kw)
        return (m for m in itertools.islice(morceaux, 1)), infos

    monkeypatch.setattr(Container, "get_archive", coupe)
    with pytest.raises(RuntimeError, match="copie des données incomplète"):
        backup_manager.create_backup(1, "Essai", serveur.id)
    assert backup_manager.list_backups(1) == []
    assert [f for f in backup_manager.BACKUPS_DIR.rglob("*") if f.is_file()] == []


RCON = """
printf ancien > /data/level.dat
cat > /usr/local/bin/rcon-cli <<'FIN'
#!/bin/sh
echo "$*" >> /tmp/recu
case "$*" in
  "save-all flush") printf complet > /data/level.dat ;;
  save-on) printf "trop tard" > /data/level.dat ;;
esac
FIN
chmod +x /usr/local/bin/rcon-cli
"""


def test_minecraft_allume_est_copie_entre_flush_et_save_on(creer):
    serveur = creer(allume=True)
    serveur.sh(RCON)
    ident = backup_manager.create_backup(1, "Essai", serveur.id)["id"]
    assert serveur.sh("cat /tmp/recu").splitlines() == ["save-off", "save-all flush", "save-on"]

    docker_manager.stop_container(serveur.id)
    backup_manager.restore_backup(1, ident, serveur.id)
    assert container_files.read(serveur.id, "/data/level.dat") == b"complet"


# --- Suppression et remplacement ------------------------------------------------

def test_supprimer_un_conteneur_garde_son_volume(serveur, client):
    volume, = serveur.volumes
    assert docker_manager.delete_container(serveur.id)
    with pytest.raises(NotFound):
        client.containers.get(serveur.id)
    assert client.volumes.get(volume).name == volume
    assert docker_manager.delete_container(serveur.id)  # déjà absent = déjà fait

    # Remise à zéro demandée : là seulement, le volume anonyme part
    assert docker_manager.remove_anonymous_volumes([f"{volume}:/data:rw"]) == []
    with pytest.raises(NotFound):
        client.volumes.get(volume)


def test_la_base_d_un_serveur_supprime_est_mise_de_cote(creer):
    numero = random.randrange(10 ** 9, 10 ** 10)  # jamais le numéro d'un vrai serveur
    base = creer(allume=True, nom=f"omen-mysql-{numero}")
    base.sh("printf table > /data/base")

    nom = docker_manager.set_aside_database(numero)

    assert nom.startswith(f"omen-mysql-supprime-{numero}-")
    assert (base.conteneur.name, base.conteneur.status) == (nom, "exited")
    assert container_files.read(base.id, "/data/base") == b"table"
    assert docker_manager.set_aside_database(numero) is None


def test_changer_de_port_garde_le_monde_et_les_reglages(creer, client):
    serveur = creer(allume=True)
    serveur.sh("printf monde > /data/level.dat; printf regle > /etc/regle")
    volumes = serveur.volumes

    enregistres = []

    def enregistrer(nouveau):
        assert client.containers.get(serveur.id).status == "exited"  # arrêté, pas encore supprimé
        enregistres.append(nouveau["docker_id"])

    neuf = docker_manager.replace_container(
        serveur.id,
        lambda: docker_manager.clone_container(
            serveur.id, "custom", "Essai", {"25565/tcp": [{"HostPort": ""}]}, repository=creer.depot),
        enregistrer, stop_first=True, start_new=True)["docker_id"]

    assert enregistres == [neuf]
    with pytest.raises(NotFound):
        client.containers.get(serveur.id)
    conteneur = client.containers.get(neuf)
    assert conteneur.status == "running"
    assert [m["Name"] for m in conteneur.attrs["Mounts"]] == volumes
    assert list(conteneur.attrs["HostConfig"]["PortBindings"]) == ["25565/tcp"]
    assert container_files.read(neuf, "/data/level.dat") == b"monde"
    assert container_files.read(neuf, "/etc/regle") == b"regle"


def test_un_ancien_impossible_a_supprimer_ne_repart_jamais(serveur, creer, client, monkeypatch):
    """Docker accepte de changer la politique d'un conteneur arrêté, et le nouveau garde la sienne."""
    serveur.conteneur.update(restart_policy={"Name": "unless-stopped"})

    def refuse(docker_id):
        raise RuntimeError("suppression impossible")
    monkeypatch.setattr(docker_manager, "delete_container", refuse)

    neuf = docker_manager.replace_container(
        serveur.id,
        lambda: docker_manager.clone_container(serveur.id, "custom", "Essai", {}, repository=creer.depot),
        lambda nouveau: None, stop_first=True, start_new=True)["docker_id"]

    etats = [(c.status, c.attrs["HostConfig"]["RestartPolicy"]["Name"])
             for c in (serveur.conteneur, client.containers.get(neuf))]
    assert etats == [("exited", "no"), ("running" if serveur.allume else "created", "unless-stopped")]


def test_la_memoire_choisie_arrive_au_jeu_et_le_monde_reste(serveur, creer, client, monkeypatch):
    """Vraies recréations par `start_server` : monter la mémoire, puis retirer les options Java."""
    copier = docker_manager.clone_container
    monkeypatch.setattr(docker_manager, "clone_container",
                        lambda *a, **k: copier(*a[:4], creer.depot, **k))  # image effacée à la fin
    serveur.sh("printf monde > /data/level.dat; printf regle > /etc/regle")
    volumes = serveur.volumes

    def variables(docker_id):
        code, sortie = client.containers.get(docker_id).exec_run(["env"])  # ce que verra Java
        assert code == 0
        return dict(ligne.split("=", 1) for ligne in sortie.decode().splitlines() if "=" in ligne)

    with Session(make_engine()) as db:
        jeu = GameServer(id=1, name="Essai", game_type="minecraft", docker_id=serveur.id,
                         memory_mb=2048, jvm_flags="-XX:+UseG1GC")
        db.add(jeu)
        db.commit()
        for memoire, options, vu in ((2048, "-XX:+UseG1GC", ("2G", "-XX:+UseG1GC")), (3072, "", ("3G", ""))):
            avant, jeu.memory_mb, jeu.jvm_flags = jeu.docker_id, memoire, options
            db.commit()
            assert autostart.start_server(jeu, db, restart=True) is None
            assert jeu.docker_id != avant
            with pytest.raises(NotFound):
                client.containers.get(avant)
            conteneur = client.containers.get(jeu.docker_id)
            assert conteneur.status == "running"
            env = variables(jeu.docker_id)
            assert (env["MEMORY"], env["JVM_XX_OPTS"]) == vu
            assert conteneur.attrs["HostConfig"]["Memory"] == (memoire + 512) * 1024 ** 2
            assert [m["Name"] for m in conteneur.attrs["Mounts"]] == volumes
            assert container_files.read(jeu.docker_id, "/data/level.dat") == b"monde"
            assert container_files.read(jeu.docker_id, "/etc/regle") == b"regle"

        # Rien de changé : le même conteneur redémarre
        avant = jeu.docker_id
        assert autostart.start_server(jeu, db, restart=True) is None
        assert jeu.docker_id == avant
        assert client.containers.get(avant).status == "running"


# --- SFTP ---------------------------------------------------------------------

# `ssh` lit le mot de passe dans la sortie du programme SSH_ASKPASS. BatchMode=no passe
# avant `-b`, qui interdirait les mots de passe ; ConnectionAttempts attend le service.
SESSION_SFTP = """
printf '#!/bin/sh\\nprintenv MOT_DE_PASSE\\n' > /tmp/mot-de-passe
chmod 700 /tmp/mot-de-passe
printf %s "$ENVOI" > /tmp/envoi
printf '%s\\n' "$ORDRES" | sftp -oBatchMode=no -b - -oConnectionAttempts=60 -oLogLevel=ERROR \
    -oPreferredAuthentications=password -oNumberOfPasswordPrompts=1 \
    -oStrictHostKeyChecking=no -oUserKnownHostsFile=/dev/null "$COMPTE@127.0.0.1"
"""


@pytest.fixture
def session_sftp(creer, client, monkeypatch):
    """session_sftp(compte, mot de passe, ordres, envoi) → lignes rendues par le service SFTP.

    Le conteneur a un nom à nous et un port libre : celui du site n'est pas touché."""
    monkeypatch.setattr(sftp_manager, "SFTP_CONTAINER_NAME", f"omen-test-sftp-{uuid.uuid4().hex}")
    monkeypatch.setattr(sftp_manager, "SFTP_PORT", None)

    def _session(compte, mot_de_passe, ordres, envoi=""):
        code, (sortie, erreur) = client.containers.get(sftp_manager.SFTP_CONTAINER_NAME).exec_run(
            ["sh", "-c", SESSION_SFTP], demux=True, environment={
                "COMPTE": compte, "MOT_DE_PASSE": mot_de_passe, "ENVOI": envoi, "ORDRES": "\n".join(ordres),
                "SSH_ASKPASS": "/tmp/mot-de-passe", "SSH_ASKPASS_REQUIRE": "force", "DISPLAY": ":0"})
        assert code == 0, (sortie, erreur)
        # `sftp -b` répète chaque ordre après « sftp> »
        return [ligne.strip() for ligne in (sortie or b"").decode().splitlines() if not ligne.startswith("sftp>")]

    yield _session
    with suppress(NotFound):
        client.containers.get(sftp_manager.SFTP_CONTAINER_NAME).remove(force=True)


def test_sftp_chacun_chez_soi_et_les_envois_restent(creer, client, session_sftp):
    """Vraies connexions SFTP par mot de passe, avec le client `sftp` de l'image, dans son conteneur."""
    serveurs = {1: creer(allume=True), 2: creer(allume=False)}
    for i, serveur in serveurs.items():
        serveur.sh(f"cd /data; printf ancien > monde{i}.txt; chown 1000:1000 monde{i}.txt")

    with Session(make_engine()) as db:
        db.add_all(GameServer(id=i, name=f"Essai {i}", docker_id=serveur.id, sftp_password=f"motdepasse{i}")
                   for i, serveur in serveurs.items())
        db.commit()

        def reconstruire():
            resultat = sftp_manager.rebuild_sftp_container(db)
            assert (resultat["status"], resultat["users"]) == ("running", 2), resultat
            return client.containers.get(sftp_manager.SFTP_CONTAINER_NAME).id

        premier = reconstruire()
        for i, serveur in serveurs.items():
            compte = f"mc_{i}", f"motdepasse{i}"
            assert session_sftp(*compte, ["cd /", "ls -1"]) == ["data"]
            assert session_sftp(*compte, ["cd /data", "ls -1"]) == [f"monde{i}.txt"]
            session_sftp(*compte, ["put /tmp/envoi /data/envoi.txt", f"put /tmp/envoi /data/monde{i}.txt"],
                         envoi=f"envoi {i}")
            # Arrivé dans le conteneur de jeu, au nom du jeu
            for nom in ("envoi.txt", f"monde{i}.txt"):
                assert container_files.read(serveur.id, f"/data/{nom}") == f"envoi {i}".encode()
            assert serveur.sh("stat -c %u:%g /data/envoi.txt") == "1000:1000\n"

        assert reconstruire() != premier
        for i, serveur in serveurs.items():
            assert session_sftp(f"mc_{i}", f"motdepasse{i}", ["cd /data", "ls -1"]) == ["envoi.txt", f"monde{i}.txt"]
            assert container_files.read(serveur.id, "/data/envoi.txt") == f"envoi {i}".encode()
