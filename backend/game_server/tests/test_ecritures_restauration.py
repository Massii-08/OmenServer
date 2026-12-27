"""Pendant une restauration, aucune route du site n'écrit dans le serveur ; lire reste permis.

Le test parcourt les vraies routes : une nouvelle route qui modifie quelque chose doit
refuser, ou être ajoutée à SANS_RISQUE avec sa raison.
"""

import inspect
import sys

import pytest
from fastapi import APIRouter

from backend.game_server import backup_manager
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import FauxConteneur, brancher
from backend.mods import server_files
from backend.tests.routes_reelles import routes_a_plat

PREFIXES = ("/api/servers", "/api/mods", "/api/plugins")
S = "/api/servers/{server_id}"

SANS_RISQUE = {
    ("POST", "/api/servers/"): "crée un autre serveur",
    ("POST", f"{S}/stop"): "la restauration demande déjà un serveur éteint",
    ("DELETE", S): "attend son tour (backup_manager.exclusive)",
    ("PUT", f"{S}/alias"): "écrit seulement dans la base du site",
    ("PUT", f"{S}/jvm-flags"): "écrit seulement dans la base du site",
    ("PUT", f"{S}/resources"): "limites du conteneur, aucun fichier",
    ("POST", f"{S}/activity"): "écrit seulement dans la base du site",
    ("POST", f"{S}/database"): "un autre conteneur, avec ses propres données",
    ("DELETE", f"{S}/database"): "un autre conteneur, avec ses propres données",
    ("POST", f"{S}/sftp-reset"): "change le mot de passe, aucun fichier",
    ("POST", f"{S}/backup"): "attend son tour (backup_manager.exclusive)",
    ("POST", f"{S}/restore/{{backup_id}}"): "c'est elle qui répare une restauration coupée",
    ("PUT", f"{S}/backups/{{backup_id}}"): "archives du site, l'état d'avant est protégé",
    ("DELETE", f"{S}/backups/{{backup_id}}"): "archives du site, l'état d'avant est protégé",
}

CHEMIN = {"server_id": 1, "filename": "server.properties", "name": "Steve", "world_name": "world",
          "workshop_id": "1", "host_port": 30000}
CORPS = {"server_id": 1, "path": "/a.txt", "content": "x", "old_path": "/a.txt", "new_path": "/b.txt",
         "properties": {"motd": "x"}, "name": "Steve", "mod_name": "m", "plugin_name": "p", "filename": "m.jar",
         "download_url": "https://cdn.modrinth.com/m.jar", "workshop_id": "1",
         "host_port": 30000, "container_port": 30000, "server_type": "PAPER", "version": "LATEST"}


def _routes():
    from backend.main import app
    return [(methode, r.path, r.endpoint) for r in routes_a_plat(app)
            if getattr(r, "path", "").startswith(PREFIXES) and inspect.isfunction(getattr(r, "endpoint", None))
            for methode in getattr(r, "methods", None) or ()]


ECRITURES = sorted((m, p) for m, p, _ in _routes() if m not in ("GET", "HEAD") and (m, p) not in SANS_RISQUE)


@pytest.fixture
def serveur(tmp_path, monkeypatch):
    conteneur = brancher(monkeypatch, FauxConteneur(tmp_path / "conteneur"))
    conteneur.ecrire("/data/server.properties", b"motd=Salut\n")
    conteneur.ecrire("/data/a.txt", b"a")
    conteneur.ecrire("/data/ops.json", b"[]")
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    monkeypatch.setattr(server_files, "_download", lambda url, cible: cible.write(b"mod"))
    return conteneur


@pytest.fixture
def client(serveur):
    tout = APIRouter()
    for module in sorted({f.__module__ for _, _, f in _routes()}):
        tout.include_router(sys.modules[module].router)
    return build_client(tout, lambda: OWNER_ID)[0]


@pytest.fixture(params=["en cours", "coupée"])
def restauration(request, serveur, monkeypatch):
    if request.param == "en cours":
        monkeypatch.setitem(backup_manager._running, 1, "restauration")
    else:
        dossier = backup_manager.BACKUPS_DIR / "1"
        dossier.mkdir(parents=True)
        (dossier / backup_manager._RESTORE_MARKER).touch()


def test_les_routes_sont_bien_trouvees():
    assert len(ECRITURES) > 20
    assert set(SANS_RISQUE) <= {(m, p) for m, p, _ in _routes()}


@pytest.mark.parametrize("methode,chemin", ECRITURES)
def test_aucune_ecriture_pendant_une_restauration(serveur, client, restauration, methode, chemin):
    avant = serveur.arbre()
    envoi = ({"data": {"path": "/"}, "files": {"file": ("a.txt", b"x")}} if chemin.endswith("/upload")
             else {"json": CORPS})
    r = client.request(methode, chemin.format(**CHEMIN), params={"path": "/a.txt"}, **envoi)
    assert r.status_code == 409 and "restauration" in r.json()["detail"].lower()
    assert serveur.arbre() == avant and serveur.journal == []


@pytest.mark.parametrize("adresse", [
    "/api/servers/1/files?path=/", "/api/servers/1/files/content?path=/a.txt", "/api/servers/1/properties",
    "/api/servers/1/config/server.properties", "/api/servers/1/players/ops", "/api/mods/server/1",
    "/api/mods/datapacks/1", "/api/plugins/server/1"])
def test_lire_reste_permis(client, restauration, adresse):
    assert client.get(adresse).status_code == 200


def test_sans_restauration_on_ecrit(serveur, client):
    r = client.put("/api/servers/1/files/content", json={"path": "/a.txt", "content": "b"})
    assert r.status_code == 200 and serveur.lire("/data/a.txt") == b"b"
