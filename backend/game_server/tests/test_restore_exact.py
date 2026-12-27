"""Une restauration remet EXACTEMENT l'état sauvegardé, ou rend celui d'avant. Coupée au
milieu (site tué), elle bloque le serveur jusqu'à ce qu'on l'annule ou qu'on la refasse.

Les tests comparent des arbres entiers : un seul fichier en trop suffit à casser un
serveur (deux versions d'un mod, deux graines dans un monde, le journal d'une base SQLite
rejoué sur une autre).
"""

import itertools
import os
import shutil
import subprocess
import threading
from datetime import datetime
from pathlib import Path

import pytest

import backend.database as database
from backend.game_server import access_router, backup_manager, backup_router, docker_manager, router as gs
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import ErreurDocker, FauxConteneur, brancher
from backend.scheduler import engine, power_manager
from backend.scheduler.models import ScheduledTask
from backend.scheduler.tests.test_migration import demarrer, remplir  # noqa: F401

CID = FauxConteneur.id
DISQUE_PLEIN = ErreurDocker(500, "no space left on device")

# Où sont les données : jeu, volumes de l'image, dossier sauvegardé, et un dossier rangé
# dedans que le code pourrait traiter à part (point de montage, dossier d'un jeu connu)
RANGEMENTS = {
    "volume": ("minecraft", ["/data"], "/data", "/data/world"),
    "dossier-d-un-volume": ("ark", ["/app"], "/app/server/ShooterGame/Saved", "/app/server/ShooterGame/Saved/a"),
    "hors-volume": ("valheim", [], "/config", "/config/a"),
    "volumes-imbriqués": ("custom", ["/monde", "/monde/a/regions"], "/monde", "/monde/a/regions"),
    "dossier-connu-imbriqué": ("custom", ["/app"], "/app", "/app/server/ShooterGame/Saved"),
}
partout = pytest.mark.parametrize("panel", RANGEMENTS, indirect=True)


class Panel:
    """Le site devant un serveur éteint, avec ses fichiers du lundi."""

    def __init__(self, dossier, conteneur, client, base):
        self.dossier, self.conteneur, self.client, self.base = dossier, conteneur, client, base
        self.actions = []  # ce que le site a demandé à Docker

    def mardi(self):
        """Mod mis à jour, zone explorée, base restée ouverte, fichiers devenus dossiers…"""
        d, c = self.dossier, self.conteneur
        for nom in ("mods/sodium-0.5.jar", "world/level.dat"):
            c.hote(f"{d}/{nom}").unlink()
        c.hote(f"{d}/vide").rmdir()
        for nom in ("mods/sodium-0.6.jar", "world/region/r.0.0.mca", "world/region/r.9.9.mca", "vide",
                    "world/level.dat/dossier", "plugins/base.db-wal", ".cache/x/.y/.z", "-rf *[é]\nfin", "a/b/c"):
            c.ecrire(f"{d}/{nom}", b"mardi")
        c.ecrire(f"{d.rpartition('/')[0]}/voisin.txt", b"mardi")  # juste à côté, donc pas couvert
        c.ecrire("/usr/bin/jeu", b"mardi")

    def appeler(self, methode, chemin, corps=None):
        r = self.client.request(methode, f"/api/servers/1{chemin}", json=corps)
        return r.status_code, r.json().get("detail", "")

    def sauver(self):
        r = self.client.post("/api/servers/1/backup")
        assert r.status_code == 200, r.text
        return r.json()["id"]

    def restaurer(self, ident):
        return self.appeler("post", f"/restore/{ident}")

    def panne(self, erreur, fois=1):
        """Docker s'arrête au milieu du monde, après avoir déjà posé d'autres fichiers."""
        pannes = [erreur] * fois

        def a_chaque_fichier(nom):
            if nom.endswith("r.0.0.mca") and pannes:
                raise pannes.pop()
        self.conteneur.a_chaque_fichier = a_chaque_fichier

    def couper(self, ident):
        """Le site est tué au milieu de la restauration, puis redémarre. Rend la copie d'avant."""
        self.panne(KeyboardInterrupt())  # passe à côté des `except Exception`, comme un arrêt brutal
        with pytest.raises(KeyboardInterrupt):
            backup_manager.restore_backup(1, ident, CID)
        assert backup_manager._running == {}
        copies = [i for i in self.sauvegardes() if i.startswith("avant-restauration_") and i != ident]
        return copies[0] if copies else None

    def photo(self, ou):
        """Copie tout ce qui est sur le disque à cet instant."""
        shutil.copytree(self.conteneur.racine, ou / "conteneur")
        shutil.copytree(backup_manager.BACKUPS_DIR, ou / "sauvegardes")
        return ou, self.conteneur.proprietaires.copy()

    def reprendre(self, photo):
        """Continue à partir de cette copie."""
        ou, self.conteneur.proprietaires = photo
        self.conteneur.racine, backup_manager.BACKUPS_DIR = ou / "conteneur", ou / "sauvegardes"

    def sauvegardes(self):
        return [b["id"] for b in backup_manager.list_backups(1)]

    def sur_le_disque(self):
        racine = backup_manager.BACKUPS_DIR / "1"
        return sorted(str(p.relative_to(racine)) for p in racine.rglob("*"))


def rien_que(*idents):
    """Ce qui reste sur le disque quand tout est fini : ces sauvegardes, aucune trace."""
    return ["auto", "manual", *sorted(f"manual/{i}.tar.gz" for i in idents)]


@pytest.fixture
def panel(request, tmp_path, monkeypatch):
    jeu, volumes, dossier, dedans = RANGEMENTS[getattr(request, "param", "volume")]
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(os, "sync", lambda: None)  # il attendrait tout le disque, à chaque restauration
    conteneur = brancher(monkeypatch, FauxConteneur(tmp_path / "conteneur", volumes=volumes))
    for nom in ("world/level.dat", "world/region/r.0.0.mca", "mods/sodium-0.5.jar", "plugins/base.db", "a/regions/r"):
        conteneur.ecrire(f"{dossier}/{nom}", f"lundi {nom}".encode())
    conteneur.ecrire(f"{dedans}/f", b"lundi")
    conteneur.ecrire("/usr/bin/jeu", b"lundi")
    conteneur.hote(f"{dossier}/vide").mkdir()
    for chemin in (dossier, dedans):  # le jeu ne tourne pas en root
        conteneur.proprietaires[chemin] = (1234, 1000)
        conteneur.hote(chemin).chmod(0o750)

    client, base = build_client(gs.router, lambda: OWNER_ID)
    client.app.include_router(backup_router.router)
    client.app.include_router(access_router.router)
    db = base()
    db.query(GameServer).update({"game_type": jeu})
    db.commit()
    db.close()

    panel = Panel(dossier, conteneur, client, base)
    for nom in ("start_container", "stop_container", "replace_container"):
        monkeypatch.setattr(docker_manager, nom, lambda *a, _nom=nom, **k: panel.actions.append(_nom) or {
            "docker_id": CID, "container_name": "neuf"})
    return panel


def test_le_faux_conteneur_couvre_bien_les_cas(panel):
    """Garde-fou du test lui-même : lundi et mardi diffèrent dans et hors du dossier."""
    lundi = panel.conteneur.arbre()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    changes = {c for c in lundi.keys() | mardi.keys() if lundi.get(c) != mardi.get(c)}
    assert "/usr/bin/jeu" in changes and "/data/mods/sodium-0.6.jar" in changes and len(changes) > 12


# --- L'état sauvegardé, rien de plus --------------------------------------------

@partout
def test_restaurer_rend_exactement_l_etat_sauvegarde(panel):
    lundi = panel.conteneur.arbre()
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()

    assert panel.restaurer(ident)[0] == 200

    def couvert(chemin):
        return f"{chemin}/".startswith(f"{panel.dossier}/")
    attendu = {c: v for c, v in mardi.items() if not couvert(c)}  # le jeu et les voisins n'ont pas bougé
    attendu.update({c: v for c, v in lundi.items() if couvert(c)})
    assert panel.conteneur.arbre() == attendu
    assert panel.sur_le_disque() == rien_que(ident)
    assert panel.appeler("post", "/start")[0] == 200


def test_un_volume_dans_le_dossier_garde_son_point_de_montage(panel):
    """Linux refuse de le supprimer, lui et les dossiers au-dessus : ne pas essayer."""
    panel.conteneur.volumes = ["/data", "/data/a/regions"]
    ident = panel.sauver()
    panel.conteneur.journal.clear()
    assert panel.restaurer(ident)[0] == 200
    assert ["find", "/data", "-mindepth", "1", "!", "-path", "/data/a", "!", "-path", "/data/a/regions",
            "-delete"] in panel.conteneur.journal


def test_un_programme_nomme_server_n_est_pas_un_dossier_a_vider(panel):
    """Une image choisie à la main peut en avoir un, là où d'autres rangent leurs données."""
    panel.conteneur.ecrire("/server", b"programme", mode=0o755)
    ident = backup_manager.create_backup(1, "Survie", CID)["id"]
    avant = panel.conteneur.arbre()
    panel.conteneur.ecrire("/data/mods/sodium-0.6.jar", b"mardi")
    assert panel.restaurer(ident)[0] == 200
    assert panel.conteneur.arbre() == avant


def test_une_sauvegarde_baptisee_avant_restauration_est_a_l_utilisateur(panel, monkeypatch):
    """Même nom que notre copie, à la même seconde : la sienne n'est ni écrasée ni effacée."""
    class Fige(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 27, 1, 0, 0)
    monkeypatch.setattr(backup_manager, "datetime", Fige)
    lundi = panel.conteneur.arbre()
    ident = backup_manager.create_backup(1, "Survie", CID, "avant restauration")["id"]
    panel.conteneur.ecrire("/data/mods/sodium-0.6.jar", b"mardi")
    assert panel.restaurer(ident)[0] == 200
    assert panel.conteneur.arbre() == lundi
    assert panel.sur_le_disque() == rien_que(ident)


def test_dix_sauvegardes_manuelles_n_empechent_pas_de_restaurer(panel):
    ident = panel.sauver()
    archive = backup_manager.BACKUPS_DIR / "1" / "manual" / f"{ident}.tar.gz"
    for i in range(9):
        archive.with_name(f"autre-{i}_20261201_120000.tar.gz").write_bytes(archive.read_bytes())
    assert panel.appeler("post", "/backup")[0] == 500  # la limite est atteinte
    assert panel.restaurer(ident)[0] == 200


# --- Échec au milieu : l'état d'avant revient -------------------------------------

@partout
def test_une_panne_au_milieu_rend_l_etat_d_avant(panel):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()

    panel.panne(DISQUE_PLEIN)
    code, detail = panel.restaurer(ident)

    assert panel.conteneur.arbre() == mardi
    assert code == 400 and "no space left" in detail and "revenu à son état d'avant" in detail
    assert panel.sur_le_disque() == rien_que(ident)
    assert panel.appeler("post", "/start")[0] == 200


@partout
def test_une_panne_qui_dure_bloque_le_serveur_et_garde_la_copie(panel):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()

    panel.panne(DISQUE_PLEIN, fois=99)
    code, detail = panel.restaurer(ident)

    copie, = set(panel.sauvegardes()) - {ident}
    assert code == 400 and copie in detail
    assert panel.appeler("post", "/start")[0] == 409
    panel.conteneur.a_chaque_fichier = lambda nom: None  # de la place a été faite
    assert panel.restaurer(copie)[0] == 200
    assert panel.conteneur.arbre() == mardi
    assert panel.sur_le_disque() == rien_que(ident)


def test_un_fichier_qui_resiste_au_vidage_est_vu(panel):
    """busybox annonce une réussite même quand une suppression a échoué."""
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    panel.conteneur.indestructibles = ("/data/mods/sodium-0.6.jar",)
    code, detail = panel.restaurer(ident)
    assert code == 400 and "/data/mods" in detail
    assert panel.appeler("post", "/start")[0] == 409
    panel.conteneur.indestructibles = ()
    copie, = set(panel.sauvegardes()) - {ident}
    assert panel.restaurer(copie)[0] == 200 and panel.conteneur.arbre() == mardi


# --- Ce qui peut échouer sans rien toucher échoue avant ------------------------------

def rallume(conteneur):
    conteneur.vrai_statut = "running"


def plus_de_place(conteneur):
    raise OSError(28, "No space left on device")


@pytest.mark.parametrize("souci,dit", [
    ({"docker_run": "Unable to find image 'busybox:latest' locally"}, "busybox"),
    ({"docker_run": "Conflict. The container name is already in use"}, "already in use"),  # vidage précédent
    ({"docker_run": FileNotFoundError(2, "No such file or directory: 'docker'")}, "docker"),
    ({"avant_copie": rallume}, "Arrête le serveur"),
    ({"avant_copie": plus_de_place}, "No space left"),
], ids=["sans-busybox", "vidage-en-cours", "sans-programme-docker", "rallumé-pendant-la-copie", "copie-impossible"])
def test_ce_qui_empeche_de_restaurer_ne_touche_a_rien(panel, souci, dit):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    if "avant_copie" in souci:
        souci = {"avant_copie": lambda agir=souci["avant_copie"]: agir(panel.conteneur)}
    vars(panel.conteneur).update(souci)

    code, detail = panel.restaurer(ident)

    assert code == 400 and dit in detail
    assert panel.conteneur.arbre() == mardi and panel.conteneur.recu is None
    assert panel.sur_le_disque() == rien_que(ident)
    vars(panel.conteneur).update(docker_run=None, avant_copie=None, status="exited")
    assert panel.appeler("post", "/start")[0] == 200


def test_un_volume_dans_un_dossier_qui_n_en_est_pas_un_est_refuse_avant(panel):
    """Docker viderait le dossier à moitié avant de buter sur le point de montage."""
    panel.conteneur.volumes = ["/data/world"]
    ident = backup_manager.create_backup(1, "Survie", CID)["id"]  # une image choisie à la main
    panel.mardi()
    mardi = panel.conteneur.arbre()

    code, detail = panel.restaurer(ident)

    assert code == 400 and "/data/world" in detail
    assert panel.conteneur.arbre() == mardi and panel.conteneur.recu is None
    assert panel.sur_le_disque() == rien_que(ident)


@pytest.mark.parametrize("panel", ["hors-volume"], indirect=True)
@pytest.mark.parametrize("fichier", [False, True], ids=["absent", "devenu-fichier"])
def test_un_dossier_que_le_serveur_n_a_plus_est_refuse_sauf_apres_une_coupure(panel, fichier):
    """Seule une restauration coupée a pu le faire disparaître, même si sa marque ne dit plus rien."""
    lundi = panel.conteneur.arbre()
    ident = panel.sauver()
    shutil.rmtree(panel.conteneur.hote("/config"))
    if fichier:
        panel.conteneur.ecrire("/config", b"")
    avant = panel.conteneur.arbre()

    code, detail = panel.restaurer(ident)
    assert code == 400 and "/config, un dossier que ce serveur n'a pas" in detail
    assert (panel.conteneur.arbre(), panel.conteneur.recu, panel.sur_le_disque()) == (avant, None, rien_que(ident))

    (backup_manager.BACKUPS_DIR / "1" / "_restauration-inachevee").write_bytes(b"")
    assert panel.restaurer(ident)[0] == 200
    assert (panel.conteneur.arbre(), panel.sur_le_disque()) == (lundi, rien_que(ident))


# --- Site tué au milieu ------------------------------------------------------------

@partout
def test_annuler_rend_l_etat_d_avant(panel):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()

    copie = panel.couper(ident)
    assert panel.conteneur.arbre() != mardi
    code, detail = panel.appeler("post", "/start")
    assert code == 409 and copie in detail and ident in detail

    assert panel.restaurer(copie)[0] == 200
    assert panel.conteneur.arbre() == mardi
    assert panel.sur_le_disque() == rien_que(ident)
    assert panel.appeler("post", "/start")[0] == 200


@partout
def test_refaire_rend_l_etat_sauvegarde(panel):
    lundi = {c: v for c, v in panel.conteneur.arbre().items() if c.startswith(panel.dossier)}
    ident = panel.sauver()
    panel.mardi()
    panel.couper(ident)

    assert panel.restaurer(ident)[0] == 200

    assert {c: v for c, v in panel.conteneur.arbre().items() if c.startswith(panel.dossier)} == lundi
    assert panel.sur_le_disque() == rien_que(ident)
    assert panel.appeler("post", "/start")[0] == 200


def test_refaire_garde_l_etat_d_avant_la_premiere_tentative(panel):
    """Une seconde copie ne contiendrait qu'un monde à moitié remplacé."""
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    copie = panel.couper(ident)
    assert panel.couper(ident) == copie
    assert sorted(panel.sauvegardes()) == sorted([ident, copie])

    panel.panne(DISQUE_PLEIN)  # cette fois Docker répond : retour à l'état d'avant
    assert "revenu à son état d'avant" in panel.restaurer(ident)[1]
    assert panel.conteneur.arbre() == mardi
    assert panel.sur_le_disque() == rien_que(ident)


def test_une_annulation_ratee_n_est_pas_retentee(panel):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    copie = panel.couper(ident)

    panel.panne(DISQUE_PLEIN)
    code, detail = panel.restaurer(copie)

    assert code == 400 and copie in detail and "revenu" not in detail
    assert panel.appeler("post", "/start")[0] == 409
    assert panel.restaurer(copie)[0] == 200 and panel.conteneur.arbre() == mardi


# --- Site tué, ou Docker en panne, à n'importe quel instant -------------------------------

a_chaque_instant = pytest.mark.parametrize("panel", ["volume", "hors-volume"], indirect=True)


def suivre(monkeypatch, agir, conteneur, *appels):
    """`agir` est appelé avant chacun de ces appels, et à chaque fichier que Docker pose."""
    monkeypatch.setattr(conteneur, "a_chaque_fichier", agir)
    for objet, nom in appels:
        def suivi(*args, _vrai=getattr(objet, nom), _nom=nom, **kwargs):
            agir(_nom)
            return _vrai(*args, **kwargs)
        monkeypatch.setattr(objet, nom, suivi)


@a_chaque_instant
def test_tue_n_importe_quand_le_serveur_est_intact_ou_bloque_avec_une_issue(panel, monkeypatch, tmp_path):
    """À chaque étape, une photo du disque : ce que laisserait un arrêt brutal à cet instant."""
    ident = panel.sauver()
    panel.mardi()
    mardi, photos = panel.conteneur.arbre(), []
    with monkeypatch.context() as m:
        suivre(m, lambda _: photos.append([panel.photo(tmp_path / f"{len(photos)}-{i}") for i in "ab"]),
               panel.conteneur, (os, "replace"), (Path, "unlink"))
        backup_manager.restore_backup(1, ident, CID)
    lundi = panel.conteneur.arbre()

    vus = set()
    for annuler, refaire in photos:
        panel.reprendre(annuler)
        refus, dossier = backup_manager.restore_refusal(1), panel.conteneur.hote(panel.dossier)
        if refus:
            vus.add("dossier" if dossier.is_dir() else "fichier" if dossier.exists() else "disparu")
            copie, = set(panel.sauvegardes()) - {ident}
            assert copie in refus
            backup_manager.restore_backup(1, copie, CID)
            assert (panel.conteneur.arbre(), panel.sur_le_disque()) == (mardi, rien_que(ident))
        else:
            assert panel.conteneur.arbre() in (mardi, lundi)
        panel.reprendre(refaire)
        backup_manager.restore_backup(1, ident, CID)
        assert panel.conteneur.arbre() == lundi
    # Hors volume, Docker ne sait vider un dossier qu'en le supprimant
    assert vus == ({"dossier"} if panel.conteneur.volumes else {"dossier", "fichier", "disparu"})


@a_chaque_instant
def test_une_panne_passagere_n_importe_quand_rend_l_etat_d_avant(panel, monkeypatch):
    ident = panel.sauver()
    panel.mardi()
    mardi = panel.conteneur.arbre()
    docker = [(panel.conteneur, "get_archive"), (panel.conteneur, "put_archive"), (subprocess, "run")]
    for n in itertools.count(1):
        etapes = []

        def agir(nom):
            etapes.append(nom)
            if len(etapes) == n:
                raise ErreurDocker(500, "panne passagère")
        with monkeypatch.context() as m:
            suivre(m, agir, panel.conteneur, *docker)
            try:
                backup_manager.restore_backup(1, ident, CID)
                break  # plus d'étape où tomber en panne
            except RuntimeError as e:
                dit = f"étape {n} ({etapes[n - 1]}) : {e}"
        assert (panel.conteneur.arbre(), panel.sur_le_disque()) == (mardi, rien_que(ident)), dit
    assert n > 20


@pytest.mark.parametrize("panne", [False, True], ids=["restauration-réussie", "retour-à-l-état-d-avant"])
def test_la_marque_et_la_copie_restent_tant_que_les_donnees_ne_sont_pas_sur_le_disque(panel, monkeypatch, panne):
    """Sinon une coupure de courant laisserait des fichiers incomplets, sans rien pour le dire."""
    ident = panel.sauver()
    panel.mardi()
    mardi, ecritures = panel.conteneur.arbre(), []
    monkeypatch.setattr(os, "sync", lambda: ecritures.append((panel.conteneur.arbre(), panel.sur_le_disque())))
    if panne:
        panel.panne(DISQUE_PLEIN)

    assert panel.restaurer(ident)[0] == (400 if panne else 200)

    assert len(ecritures) == 1
    donnees, disque = ecritures[0]
    assert donnees == panel.conteneur.arbre() and (donnees == mardi) is panne
    assert "_restauration-inachevee" in disque
    assert [nom for nom in disque if nom.startswith("manual/avant-restauration_")]
    assert panel.sur_le_disque() == rien_que(ident)


BLOQUES = {
    "démarrer": ("post", "/start", None),
    "redémarrer": ("post", "/restart", None),
    "changer de version": ("put", "/version", {"server_type": "PAPER", "version": "1.21.4"}),
    "repartir de zéro": ("put", "/version", {"server_type": "PAPER", "version": "1.21.4", "reset_data": True}),
    "ajouter un port": ("post", "/ports", {"host_port": 30000, "container_port": 8080}),
    "retirer un port": ("delete", "/ports/30001", None),
    "réinitialiser le monde": ("delete", "/worlds/world", None),
}


@pytest.mark.parametrize("demande", BLOQUES)
def test_rien_ne_demarre_ni_ne_touche_aux_donnees_apres_une_coupure(panel, monkeypatch, demande):
    monkeypatch.setattr(access_router, "_get_port_bindings", lambda c: {
        "25565/tcp": [{"HostIp": "", "HostPort": "25565"}], "8123/tcp": [{"HostIp": "", "HostPort": "30001"}]})
    ident = panel.sauver()
    panel.mardi()
    copie = panel.couper(ident)
    a_moitie = panel.conteneur.arbre()

    code, detail = panel.appeler(*BLOQUES[demande])

    assert (code, panel.actions) == (409, []) and copie in detail
    assert panel.conteneur.arbre() == a_moitie


@pytest.mark.parametrize("type_", ["restart", "backup"])
def test_les_taches_planifiees_attendent_apres_une_coupure(panel, monkeypatch, type_):
    """Une sauvegarde archiverait un monde à moitié remplacé, et chasserait les bonnes."""
    monkeypatch.setattr(engine, "SessionLocal", panel.base)
    ident = panel.sauver()
    copie = panel.couper(ident)
    db = panel.base()
    db.add(ScheduledTask(id=7, server_id=1, task_type=type_, interval_hours=6))
    db.commit()

    engine._execute_task(7)

    db.expire_all()
    assert db.get(ScheduledTask, 7).last_run is None and panel.actions == []
    assert sorted(panel.sauvegardes()) == sorted([ident, copie])


def test_pas_de_sauvegarde_manuelle_apres_une_coupure(panel):
    ident = panel.sauver()
    copie = panel.couper(ident)
    code, detail = panel.appeler("post", "/backup")
    assert code == 500 and copie in detail
    assert sorted(panel.sauvegardes()) == sorted([ident, copie])


def test_le_site_ne_rallume_pas_un_serveur_a_moitie_restaure(panel, demarrer, caplog):  # noqa: F811
    copie = panel.couper(panel.sauver())
    remplir(demarrer.moteur)
    with database.SessionLocal() as db:
        db.query(GameServer).update({"docker_id": CID, "status": "running"})
        db.commit()

    demarrer()

    with database.SessionLocal() as db:
        assert (db.get(GameServer, 1).status, panel.conteneur.status) == ("stopped", "exited")
    assert copie in caplog.text


# --- La copie d'avant, tant qu'elle peut servir ----------------------------------------

def test_la_copie_d_avant_ne_se_supprime_ni_ne_se_renomme(panel):
    ident = panel.sauver()
    pendant = []

    def essayer(nom=None):
        copie = next(i for i in panel.sauvegardes() if i.startswith("avant-restauration_"))
        for demande in (("delete", f"/backups/{copie}"), ("put", f"/backups/{copie}", {"new_name": "x"})):
            code, detail = panel.appeler(*demande)
            pendant.append((code >= 400, "restauration" in detail))
        panel.conteneur.a_chaque_fichier = lambda nom: None

    panel.conteneur.a_chaque_fichier = essayer
    assert panel.restaurer(ident)[0] == 200
    panel.couper(ident)
    essayer()

    assert pendant == [(True, True)] * 4
    assert panel.appeler("put", f"/backups/{ident}", {"new_name": "lundi"})[0] == 200  # les autres, si


def test_refaire_avec_d_autres_dossiers_est_refuse(panel):
    """Ceux qu'elle ne couvre pas resteraient à moitié remplacés, sans plus rien pour le dire."""
    panel.conteneur.volumes = ["/data"]
    petite = backup_manager.create_backup(1, "Petite", CID)["id"]
    panel.conteneur.ecrire("/reglages/a.ini", b"lundi")
    panel.conteneur.volumes = ["/data", "/reglages"]
    grande = backup_manager.create_backup(1, "Grande", CID)["id"]
    copie = panel.couper(grande)
    a_moitie = panel.conteneur.arbre()

    code, detail = panel.restaurer(petite)

    assert code == 400 and copie in detail and "/reglages" in detail
    assert panel.conteneur.arbre() == a_moitie
    assert panel.appeler("post", "/start")[0] == 409
    assert panel.restaurer(grande)[0] == 200


# --- Marque ou copie abîmée : bloqué, jamais planté ---------------------------------------

@pytest.mark.parametrize("contenu", [
    b"", b"{", b"[]", b"{}", b"null", b"\xff\xfe\x00",
    b'{"backup": "x", "copy": "../../ailleurs", "folders": ["/data"], "date": "2026-12-27T01:00:00"}',
    b'{"backup": "x", "copy": "y", "folders": ["/data"], "date": "hier"}',
])
def test_une_marque_illisible_bloque_mais_on_peut_refaire(panel, contenu):
    ident = panel.sauver()
    (backup_manager.BACKUPS_DIR / "1" / "_restauration-inachevee").write_bytes(contenu)

    code, detail = panel.appeler("post", "/start")
    assert code == 409 and "relance une restauration" in detail
    assert panel.restaurer(ident)[0] == 200
    assert panel.sur_le_disque() == rien_que(ident)
    assert panel.appeler("post", "/start")[0] == 200


def test_la_copie_disparue_du_disque_laisse_refaire(panel):
    lundi = panel.conteneur.arbre()
    ident = panel.sauver()
    copie = panel.couper(ident)
    (backup_manager.BACKUPS_DIR / "1" / "manual" / f"{copie}.tar.gz").unlink()

    code, detail = panel.appeler("post", "/start")
    assert code == 409 and copie not in detail and "relance une restauration" in detail
    panel.panne(DISQUE_PLEIN)  # sans copie, rien à remettre : toujours bloqué
    code, detail = panel.restaurer(ident)
    assert code == 400 and "no space left" in detail and "revenu" not in detail
    assert panel.appeler("post", "/start")[0] == 409
    assert panel.restaurer(ident)[0] == 200
    assert panel.conteneur.arbre() == lundi
    assert panel.sur_le_disque() == rien_que(ident)


def test_un_serveur_neuf_n_herite_pas_de_la_marque(panel):
    copie = panel.couper(panel.sauver())
    garde = backup_manager.set_aside(1, "Survie")
    assert (garde / "manual" / f"{copie}.tar.gz").exists()
    assert panel.appeler("post", "/start")[0] == 200


# --- Réinitialiser un monde pendant sa sauvegarde --------------------------------------------

def test_reinitialiser_un_monde_attend_la_fin_de_sa_sauvegarde(panel):
    """L'archive serait sans le monde, et annoncée bonne."""
    lundi, reponses = panel.conteneur.arbre(), []

    def pendant():
        panel.conteneur.avant_copie = None
        reponses.append(panel.appeler("delete", "/worlds/world"))
    panel.conteneur.avant_copie = pendant
    ident = backup_manager.create_backup(1, "Survie", CID)["id"]

    assert reponses[0][0] == 409 and "sauvegarde" in reponses[0][1]
    assert panel.appeler("delete", "/worlds/world")[0] == 200
    assert not panel.conteneur.existe("/data/world")
    assert panel.restaurer(ident)[0] == 200 and panel.conteneur.arbre() == lundi


# --- Extinction de la nuit ----------------------------------------------------------------------

@pytest.fixture
def en_cours(panel, monkeypatch):
    """Une restauration qui dure jusqu'à `en_cours.set()`."""
    monkeypatch.setattr(database, "SessionLocal", panel.base)
    commencee, finir = threading.Event(), threading.Event()

    def restaurer():
        with backup_manager.exclusive(1, "restauration"):
            commencee.set()
            finir.wait(10)
    fil = threading.Thread(target=restaurer)
    fil.start()
    assert commencee.wait(5)
    yield finir
    finir.set()
    fil.join(5)


def test_la_nuit_attend_la_fin_d_une_restauration(en_cours):
    bilans = []
    nuit = threading.Thread(target=lambda: bilans.append(power_manager.graceful_shutdown()), daemon=True)
    nuit.start()
    nuit.join(0.3)
    assert bilans == []
    en_cours.set()
    nuit.join(5)
    assert [b["errors"] for b in bilans] == [[]]


def test_la_nuit_n_attend_pas_pour_toujours(en_cours, monkeypatch, caplog):
    monkeypatch.setattr(power_manager, "_OPERATIONS_TIMEOUT", 0.05)
    erreur, = power_manager.graceful_shutdown()["errors"]
    assert "restauration" in erreur and erreur in caplog.text
