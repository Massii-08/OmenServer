"""Historique d'un serveur : gardé en base, il est encore là après un redémarrage.

La base est un vrai fichier, réglée comme en production (WAL, attente des verrous) :
c'est là que se verrait une ligne notée trop tôt, ou perdue.
"""

import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import APIRouter
from sqlalchemy import create_engine

import backend.database
from backend.activity import router as activity
from backend.activity.models import ServerActivity
from backend.game_server import backup_manager, backup_router, docker_manager, router as gs, sftp_manager
from backend.game_server.models import GameServer
from backend.game_server.tests import conftest
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.scheduler import power_manager

RACINE = Path(__file__).resolve().parents[2]
URL = "/api/servers/1/activity"


@pytest.fixture
def fichier(tmp_path):
    return tmp_path / "panel.db"


@pytest.fixture
def panel(fichier, tmp_path, monkeypatch):
    """Le site du propriétaire (« owner »), avec un serveur éteint et son monde."""
    moteur = create_engine(f"sqlite:///{fichier}", connect_args={"check_same_thread": False})
    backend.database.configure_sqlite(moteur)
    backend.database.Base.metadata.create_all(moteur)
    monkeypatch.setattr(conftest, "make_engine", lambda: moteur)
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(sftp_manager, "rebuild_sftp_container", lambda db: {})

    conteneur = brancher(monkeypatch, FauxConteneur(tmp_path / "conteneur"))
    conteneur.ecrire("/data/world/level.dat", b"monde")
    for nom, etat in (("start_container", "running"), ("stop_container", "exited")):
        monkeypatch.setattr(docker_manager, nom, lambda docker_id, etat=etat: setattr(conteneur, "status", etat))

    routes = APIRouter()
    for module in (activity, backup_router, gs):
        routes.include_router(module.router)
    client, client.sessions = conftest.build_client(routes, lambda: conftest.OWNER_ID)
    yield client
    moteur.dispose()


def historique(client, **params):
    r = client.get(URL, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def couleur(action):
    """« ok », « warn » ou « err » : ce que choisit l'onglet Historique du site."""
    script = (RACINE / "frontend/js/sv_history.js").read_text(encoding="utf-8")
    erreur, attention = re.findall(r"/\(([a-z|]+)\)/\.test\(a\)", script)
    return ("err" if re.search(erreur, action.lower())
            else "warn" if re.search(attention, action.lower()) else "ok")


# --- Le journal -------------------------------------------------------------

def test_le_plus_recent_d_abord_et_deux_cents_au_plus_par_serveur(panel):
    db = panel.sessions()
    activity.log_activity(2, "planificateur", "Erreur", db=db)
    for i in range(205):
        assert panel.post(URL, json={"action": f"n°{i}", "details": "d"}).status_code == 200

    tout = historique(panel, limit=200)
    assert tout["total"] == 200
    assert [e["action"] for e in tout["entries"]] == [f"n°{i}" for i in range(204, 4, -1)]
    assert set(tout["entries"][0]) == {"timestamp", "username", "action", "details"}
    assert tout["entries"][0]["username"] == "owner"
    assert [e["action"] for e in historique(panel, limit=2)["entries"]] == ["n°204", "n°203"]
    assert db.query(ServerActivity).filter_by(server_id=2).count() == 1


def test_une_ligne_ne_peut_pas_gonfler_la_base(panel):
    panel.post(URL, json={"action": "a" * 5000, "details": "d" * 5_000_000})
    ligne, = historique(panel)["entries"]
    assert len(ligne["action"]) <= 100 and len(ligne["details"]) <= 500


def test_l_echec_de_la_nuit_est_encore_la_le_matin(panel, fichier, monkeypatch):
    """La machine redémarre à 06:00 : un autre processus relit la même base."""
    monkeypatch.setattr(backend.database, "SessionLocal", panel.sessions)
    monkeypatch.setattr(docker_manager, "stop_container", lambda docker_id: True)
    monkeypatch.setattr(backup_manager, "_data_paths", lambda *a: ["/absent"])
    db = panel.sessions()
    db.query(GameServer).update({"status": "running"})
    db.commit()
    db.close()

    power_manager.graceful_shutdown()

    code = """
import json
from backend.activity.router import get_activity
from backend.auth.models import User
from backend.database import SessionLocal
db = SessionLocal()
print(json.dumps(get_activity(1, 50, db.query(User).filter(User.is_admin).first(), db)))
"""
    matin = subprocess.run(
        [sys.executable, "-W", "ignore", "-c", code], cwd=RACINE, capture_output=True, text=True, timeout=60,
        env={**os.environ, "DATABASE_URL": f"sqlite:///{fichier}", "SECRET_KEY": "x" * 40, "PYTHONPATH": str(RACINE)})
    assert matin.returncode == 0, matin.stderr
    ligne, = json.loads(matin.stdout)["entries"]
    assert couleur(ligne["action"]) == "err" and "/absent" in ligne["details"]


# --- Les actions du site ------------------------------------------------------

def actions(client):
    """Les six gestes notés, faits par les vraies routes, dans l'ordre d'une soirée."""
    def poste(chemin, methode="POST"):
        r = client.request(methode, f"/api/servers/1/{chemin}")
        assert r.status_code == 200, r.text
        return r.json()

    ident = poste("backup")["id"]
    poste("start")
    poste("restart")
    poste("stop")
    poste(f"restore/{ident}")
    poste(f"backups/{ident}", "DELETE")
    return ident


def test_chaque_action_du_site_est_notee_avec_le_nom_du_compte(panel):
    ident = actions(panel)

    lignes = historique(panel)["entries"][::-1]
    assert [(e["action"], couleur(e["action"])) for e in lignes] == [
        ("Sauvegardé", "ok"), ("Allumé", "ok"), ("Relancé", "ok"), ("Arrêté", "warn"),
        ("Restauré", "ok"), ("Supprimé", "warn")]
    assert {e["username"] for e in lignes} == {"owner"}
    assert [ident in e["details"] for e in lignes] == [True, False, False, False, True, True]


def test_une_action_refusee_n_est_pas_notee(panel, monkeypatch):
    def en_panne(docker_id):
        raise RuntimeError("Docker en panne")
    monkeypatch.setattr(docker_manager, "start_container", en_panne)
    assert panel.post("/api/servers/1/start").status_code == 500
    assert panel.post("/api/servers/1/restore/absente").status_code == 400
    assert historique(panel) == {"entries": [], "total": 0}


def test_l_action_est_enregistree_avant_d_etre_notee(panel, fichier, monkeypatch):
    """SQLite n'a qu'un verrou d'écriture : noter une action pas encore validée
    ferait attendre les autres, et perdrait la ligne."""
    vrai, libres = activity.log_activity, []

    def note(*args, **kwargs):
        autre = sqlite3.connect(fichier, timeout=0)
        try:
            autre.execute("BEGIN IMMEDIATE")   # échoue si l'action tient encore le verrou
            libres.append(autre.execute("SELECT status FROM game_servers WHERE id = 1").fetchone()[0])
        finally:
            autre.close()
        return vrai(*args, **kwargs)

    for module in (activity, gs, backup_router):
        monkeypatch.setattr(module, "log_activity", note)
    actions(panel)
    assert libres == ["stopped", "running", "running", "stopped", "stopped", "stopped"]


def test_un_historique_en_panne_ne_fait_rien_echouer(panel, fichier):
    autre = sqlite3.connect(fichier)
    autre.execute("DROP TABLE server_activity")
    autre.commit()
    autre.close()

    actions(panel)

    assert panel.sessions().get(GameServer, 1).status == "stopped"


def test_le_suivant_ne_voit_pas_l_historique_d_un_serveur_supprime(panel, monkeypatch):
    monkeypatch.setattr(docker_manager, "delete_container", lambda docker_id: True)
    monkeypatch.setattr(docker_manager, "set_aside_database", lambda numero: None)
    actions(panel)
    assert panel.delete("/api/servers/1").status_code == 200

    db = panel.sessions()
    db.add(GameServer(id=1, name="Neuf", game_type="minecraft", port=25565, owner_id=conftest.OWNER_ID))
    db.commit()
    db.close()
    assert historique(panel) == {"entries": [], "total": 0}
