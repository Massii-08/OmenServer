"""Une sauvegarde ou une restauration plus longue que ce que Cloudflare laisse attendre :
le site répond à temps, et le résultat se lit ensuite dans `backup-status`.

L'opération est bloquée au milieu par le faux Docker. La base est un vrai fichier : deux
fils ne doivent pas partager une connexion.
"""

import threading
from datetime import datetime, timezone

import pytest
from fastapi import APIRouter
from sqlalchemy import create_engine

import backend.database
from backend.activity.models import ServerActivity
from backend.game_server import backup_manager, backup_router, docker_manager, router as gs, sftp_manager
from backend.game_server.models import GameServer
from backend.game_server.tests import conftest
from backend.game_server.tests.faux_docker import FauxConteneur, brancher

S = "/api/servers/1"
RIEN = {"operation": None, "last": None}
PATIENCE = 10  # pour qu'un test cassé échoue au lieu de rester bloqué


class Site:
    def __init__(self, conteneur):
        self.conteneur, self.qui = conteneur, conftest.OWNER_ID
        self.au_milieu, self.suite = threading.Event(), threading.Event()
        self.erreur = None

    def bloquer(self, *_):
        """Docker s'arrête là, jusqu'à `finir`."""
        self.au_milieu.set()
        assert self.suite.wait(PATIENCE)
        if self.erreur:
            raise self.erreur

    def finir(self):
        self.suite.set()
        assert backup_manager.wait_idle(PATIENCE) == {}

    def etat(self):
        r = self.client.get(f"{S}/backup-status")
        assert r.status_code == 200, r.text
        return r.json()

    def historique(self):
        with self.base() as db:
            return [(e.username, e.action, e.details) for e in db.query(ServerActivity)]


@pytest.fixture
def site(tmp_path, monkeypatch):
    moteur = create_engine(f"sqlite:///{tmp_path / 'panel.db'}", connect_args={"check_same_thread": False})
    backend.database.configure_sqlite(moteur)
    backend.database.Base.metadata.create_all(moteur)
    monkeypatch.setattr(conftest, "make_engine", lambda: moteur)
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(backup_router, "_last", {}, raising=False)
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", lambda db: {})
    monkeypatch.setattr(docker_manager, "delete_container", lambda docker_id: None)
    monkeypatch.setattr(docker_manager, "set_aside_database", lambda server_id: None)
    site = Site(brancher(monkeypatch, FauxConteneur(tmp_path / "conteneur")))
    site.conteneur.ecrire("/data/world/level.dat", b"lundi")
    routes = APIRouter()
    routes.include_router(backup_router.router)
    routes.include_router(gs.router)
    site.client, site.base = conftest.build_client(routes, lambda: site.qui)
    yield site
    site.finir()
    moteur.dispose()


@pytest.fixture(params=["sauvegarde", "restauration"])
def longue(request, site, monkeypatch):
    """(opération, ce qui la lance) : bloquée au milieu, plus longue que la patience du site."""
    monkeypatch.setattr(backup_router, "ANSWER_PATIENCE", 0.05, raising=False)
    if request.param == "sauvegarde":
        site.conteneur.avant_copie = site.bloquer
        return request.param, lambda: site.client.post(f"{S}/backup", json={"backup_name": "Avant"})
    ident = backup_manager.create_backup(1, "Survie", FauxConteneur.id)["id"]
    site.conteneur.ecrire("/data/world/level.dat", b"mardi")
    site.conteneur.a_chaque_fichier = site.bloquer
    return request.param, lambda: site.client.post(f"{S}/restore/{ident}")


# --- Finie à temps : rien ne change -----------------------------------------

def test_finie_a_temps_la_reponse_est_celle_d_avant(site):
    r = site.client.post(f"{S}/backup", json={"backup_name": "Avant"})
    assert r.status_code == 200
    assert set(r.json()) == {"id", "filename", "backup_type", "created_at", "size_mb", "size_bytes"}
    ident = r.json()["id"]
    etat = site.etat()
    assert etat["operation"] is None and etat["last"]["operation"] == "sauvegarde"
    assert etat["last"]["ok"] is True and ident in etat["last"]["message"]
    fini = datetime.fromisoformat(etat["last"]["finished_at"])
    assert abs((datetime.now(timezone.utc) - fini).total_seconds()) < 60

    r = site.client.post(f"{S}/restore/{ident}")
    assert r.status_code == 200
    assert r.json() == {"message": f"Sauvegarde '{ident}' restaurée avec succès"}
    assert site.etat()["last"]["message"] == r.json()["message"]
    assert site.historique() == [("owner", "Sauvegardé", ident), ("owner", "Restauré", f"Sauvegarde {ident}")]


@pytest.mark.parametrize("chemin,code,debut", [
    ("/backup", 500, "Erreur lors de la sauvegarde: "),
    ("/restore/absente", 400, "Sauvegarde 'absente' non trouvée"),
])
def test_ratee_a_temps_la_reponse_est_celle_d_avant(site, chemin, code, debut):
    site.conteneur.avant_copie, site.erreur = site.bloquer, OSError("disque plein")
    site.suite.set()
    r = site.client.post(S + chemin)
    assert r.status_code == code and r.json()["detail"].startswith(debut)
    last = site.etat()["last"]
    assert last["ok"] is False and last["message"] == r.json()["detail"]
    assert site.historique() == []


def test_une_erreur_imprevue_est_dans_le_journal_mais_pas_montree(site, monkeypatch, caplog):
    def casse(*args):
        raise KeyError("chemin/secret")
    monkeypatch.setattr(backup_manager, "check_supported", casse)
    r = site.client.post(f"{S}/backup")
    assert r.status_code == 500 and r.text == "Internal Server Error"
    etat = site.etat()
    assert etat["operation"] is None and etat["last"]["ok"] is False
    assert "secret" not in etat["last"]["message"]
    assert "chemin/secret" in caplog.text


def test_reussie_meme_si_l_historique_refuse_la_ligne(site, monkeypatch, caplog):
    """La base occupée ne transforme pas une sauvegarde faite en erreur."""
    def occupee(*args, **kwargs):
        raise OSError("database is locked")
    monkeypatch.setattr(backup_router, "log_activity", occupee)
    r = site.client.post(f"{S}/backup")
    assert r.status_code == 200 and site.etat()["last"]["ok"] is True
    assert "database is locked" in caplog.text


# --- Trop longue ------------------------------------------------------------

def test_trop_longue_le_site_repond_puis_dit_que_c_est_fini(site, longue):
    operation, lancer = longue
    r = lancer()
    assert (r.status_code, r.json()) == (202, {"status": "running", "operation": operation})
    assert site.au_milieu.wait(PATIENCE)
    assert site.etat() == {"operation": operation, "last": None}
    assert site.historique() == []

    site.finir()
    etat = site.etat()
    assert etat["operation"] is None
    assert etat["last"]["operation"] == operation and etat["last"]["ok"] is True
    action = {"sauvegarde": "Sauvegardé", "restauration": "Restauré"}[operation]
    assert [ligne[:2] for ligne in site.historique()] == [("owner", action)]
    if operation == "restauration":
        assert site.conteneur.lire("/data/world/level.dat") == b"lundi"


def test_trop_longue_puis_ratee(site, longue, caplog):
    operation, lancer = longue
    site.erreur = OSError("disque plein")
    assert lancer().status_code == 202
    site.finir()
    etat = site.etat()
    assert etat["operation"] is None and etat["last"]["ok"] is False
    assert etat["last"]["message"].startswith(f"Erreur lors de la {operation}: ")
    assert "disque plein" in caplog.text
    assert site.historique() == []


def test_un_arret_brutal_rend_quand_meme_le_serveur(site, longue):
    """Une erreur qui n'est pas une `Exception` passe à côté de presque tout."""
    site.erreur = KeyboardInterrupt()
    assert longue[1]().status_code == 202
    site.finir()
    assert site.etat()["operation"] is None and site.etat()["last"]["ok"] is False


def test_deja_en_cours_est_refuse_tout_de_suite(site, longue):
    operation, lancer = longue
    assert lancer().status_code == 202
    for chemin, code in (("/backup", 500), ("/restore/absente", 400)):
        r = site.client.post(S + chemin)
        assert r.status_code == code
        assert f"Une {operation} est déjà en cours" in r.json()["detail"]
    assert site.etat() == {"operation": operation, "last": None}  # un refus n'est pas un résultat
    site.finir()
    assert site.etat()["last"]["ok"] is True


def test_un_fil_qui_ne_part_pas_rend_le_serveur(site, monkeypatch):
    def refuse(self):
        raise RuntimeError("can't start new thread")
    with monkeypatch.context() as m:
        m.setattr(backup_router.threading.Thread, "start", refuse)
        with pytest.raises(RuntimeError):
            with site.base() as db:
                backup_router._run(db.get(GameServer, 1), "sauvegarde", lambda: None, "Sauvegardé", "owner", db)
    assert backup_manager._running == {} and backup_router._threads == set()


# --- Arrêt du site ----------------------------------------------------------

def test_l_arret_du_site_attend_la_fin(site, longue):
    """Répondre plus tôt ne doit pas laisser un redémarrage couper une restauration."""
    with site.client:
        assert longue[1]().status_code == 202
        assert site.au_milieu.wait(PATIENCE)
        threading.Timer(0.3, site.suite.set).start()
    assert backup_manager._running == {}
    assert len(site.historique()) == 1


# --- Droits, serveur supprimé -----------------------------------------------

def test_droits_de_backup_status(site):
    assert site.etat() == RIEN
    site.qui = conftest.ADMIN_ID
    assert site.etat() == RIEN
    assert site.client.get("/api/servers/99/backup-status").status_code == 404
    site.qui = conftest.INTRUDER_ID
    assert site.client.get(f"{S}/backup-status").status_code == 403


def test_le_prochain_serveur_du_meme_numero_ne_voit_pas_le_resultat(site, longue):
    assert longue[1]().status_code == 202
    assert site.client.delete(S).status_code == 409  # pas pendant l'opération
    site.finir()
    assert site.etat()["last"]["ok"] is True
    assert site.client.delete(S).status_code == 200
    assert site.client.get(f"{S}/backup-status").status_code == 404
    with site.base() as db:
        db.add(GameServer(id=1, name="Autre", game_type="minecraft", docker_id="autre", owner_id=1))
        db.commit()
    assert site.etat() == RIEN
    assert site.historique() == []
