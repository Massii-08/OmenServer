"""Mods, plugins, datapacks : « installé » veut dire dans le conteneur, là où le
jeu les lit, que le serveur soit allumé ou éteint.

Tout passe par les vraies routes ; Docker et le CDN sont des doubles.
"""

import io

import httpx
import pytest
import requests
from fastapi import APIRouter

from backend import net_guard
from backend.config import settings
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import ErreurDocker, FauxConteneur, brancher
from backend.mods import plugin_router, server_files
from backend.mods import router as mods_router

CDN = "https://mediafilez.forgecdn.net/files/1/2/fichier"
EDGE = "https://edge.forgecdn.net/files/1/2/depart"

# route d'installation, champ du nom, route de la liste, clé de la liste, dossier du jeu, extension
SORTES = [
    pytest.param("/api/mods/install", "mod_name", "/api/mods/server/1", "mods",
                 "/data/mods", ".jar", id="mod"),
    pytest.param("/api/plugins/install", "plugin_name", "/api/plugins/server/1", "plugins",
                 "/data/plugins", ".jar", id="plugin"),
    pytest.param("/api/mods/datapacks/install", "mod_name", "/api/mods/datapacks/1", "datapacks",
                 "/data/world/datapacks", ".zip", id="datapack"),
]


@pytest.fixture(params=["running", "exited"])
def serveur(request, tmp_path, monkeypatch):
    conteneur = FauxConteneur(tmp_path / "conteneur", status=request.param)
    conteneur.ecrire("/data/server.properties", b"motd=Bienvenue\n")
    conteneur.ecrire("/data/world/level.dat", b"monde")
    return brancher(monkeypatch, conteneur)


@pytest.fixture
def hote(tmp_path, monkeypatch):
    """Le dossier de la machine où les mods étaient rangés avant."""
    monkeypatch.setattr(settings, "SERVERS_DATA_DIR", str(tmp_path / "hote"))
    return tmp_path / "hote"


@pytest.fixture
def cdn(monkeypatch):
    """Un CDN : {adresse: (code, en-têtes, contenu)}. `vues` = adresses demandées.
    Rend de vraies réponses `requests` / `httpx`, avec leurs règles à elles."""
    class Cdn(dict):
        vues = []

        def par_requests(self, url, **kw):
            code, entetes, contenu = self._reponse(url, kw.get("allow_redirects", True))
            r = requests.Response()
            r.status_code, r.url, r.raw = code, url, io.BytesIO(contenu)
            r.headers.update(entetes)
            return r

        def par_httpx(self, url, **kw):
            code, entetes, contenu = self._reponse(url, kw.get("follow_redirects", False))
            return httpx.Response(code, headers=entetes, content=contenu, request=httpx.Request("GET", url))

        def _reponse(self, url, suivre):
            self.vues.append(url)
            code, entetes, contenu = self[url]
            if suivre and "Location" in entetes:
                return self._reponse(entetes["Location"], True)
            return code, entetes, contenu

    faux = Cdn({CDN: (200, {}, b"PK contenu")})
    faux.vues = []
    monkeypatch.setattr(requests, "get", faux.par_requests)
    monkeypatch.setattr(httpx, "get", faux.par_httpx)
    monkeypatch.setattr(net_guard, "_default_resolver", lambda host: ["93.184.216.34"])
    return faux


@pytest.fixture
def client(hote, cdn):
    tout = APIRouter()
    tout.include_router(mods_router.router)
    tout.include_router(plugin_router.router)
    return build_client(tout, lambda: OWNER_ID)[0]


def installer(client, route, champ, fichier, url=CDN):
    return client.post(route, json={"server_id": 1, champ: "Mon mod", "download_url": url, "filename": fichier})


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
def test_installer_lister_supprimer(serveur, client, hote, route, champ, liste, cle, dossier, ext):
    assert client.get(liste).json() == {cle: [], "count": 0}

    for nom in (f"simple{ext}", f"Mon mod (1.20){ext}"):
        r = installer(client, route, champ, nom)
        assert r.status_code == 200, r.text
        assert serveur.lire(f"{dossier}/{nom}") == b"PK contenu"
        assert serveur.acces(f"{dossier}/{nom}") == ((1000, 1000), 0o644)
    assert serveur.acces(dossier) == ((1000, 1000), 0o755)
    assert not list(hote.rglob("*.*"))

    vus = client.get(liste).json()
    assert [(f["filename"], f["size_bytes"]) for f in vus[cle]] == [
        (f"Mon mod (1.20){ext}", 10), (f"simple{ext}", 10)]

    assert client.delete(f"{liste}/Mon mod (1.20){ext}").status_code == 200
    assert [f["filename"] for f in client.get(liste).json()[cle]] == [f"simple{ext}"]
    assert client.delete(f"{liste}/Mon mod (1.20){ext}").status_code == 404
    assert serveur.existe(f"{dossier}/simple{ext}") and serveur.existe("/data/world/level.dat")


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
def test_une_panne_n_est_pas_une_liste_vide(serveur, client, monkeypatch, route, champ, liste, cle, dossier, ext):
    def panne(docker_id):
        raise ErreurDocker(500, "daemon indisponible")
    from backend.game_server import docker_manager
    monkeypatch.setattr(docker_manager._docker_client.containers, "get", panne)
    assert client.get(liste).status_code == 500
    assert installer(client, route, champ, f"a{ext}").status_code == 500
    assert client.delete(f"{liste}/a{ext}").status_code == 500


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
@pytest.mark.parametrize("nom", ["../../server.properties", "/etc/a.jar", "a/b.jar", "a\\b.jar", "..", ".", "", "a\nb.jar", "a\0.jar"])
def test_un_nom_qui_sort_du_dossier_est_refuse(serveur, client, cdn, nom, route, champ, liste, cle, dossier, ext):
    assert installer(client, route, champ, nom).status_code == 400
    assert cdn.vues == []
    assert serveur.lire("/data/server.properties") == b"motd=Bienvenue\n" and not serveur.existe(dossier)


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
def test_supprimer_ne_sort_pas_du_dossier(serveur, client, route, champ, liste, cle, dossier, ext):
    installer(client, route, champ, f"a{ext}")
    for nom in ("%2e%2e", "%2e", "..%5cserver.properties", "a%0Ab"):
        assert client.delete(f"{liste}/{nom}").status_code >= 400
    assert serveur.existe(f"{dossier}/a{ext}") and serveur.existe("/data/server.properties")


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
def test_un_telechargement_rate_n_installe_rien(serveur, client, cdn, route, champ, liste, cle, dossier, ext):
    for code in (404, 500, 204):
        cdn[CDN] = (code, {}, b"")
        assert installer(client, route, champ, f"a{ext}").status_code == 500
    assert client.get(liste).json()["count"] == 0


@pytest.mark.parametrize("route, champ, liste, cle, dossier, ext", SORTES)
@pytest.mark.parametrize("suite", [CDN, "/files/1/2/fichier"])
def test_curseforge_redirige_vers_le_vrai_fichier(serveur, client, cdn, suite, route, champ, liste, cle, dossier, ext):
    """L'adresse que donne CurseForge (edge.forgecdn.net) répond toujours 302."""
    cdn[EDGE] = (302, {"Location": suite}, b"")
    cdn["https://edge.forgecdn.net/files/1/2/fichier"] = cdn[CDN]
    r = installer(client, route, champ, f"a{ext}", EDGE)
    assert r.status_code == 200, r.text
    assert serveur.lire(f"{dossier}/a{ext}") == b"PK contenu"


@pytest.mark.parametrize("ailleurs", [
    "http://127.0.0.1:8000/x", "http://169.254.169.254/", "https://evil.com/x.jar", "//evil.com/x.jar",
    "file:///etc/passwd"])
def test_une_redirection_ne_mene_que_vers_un_cdn_permis(serveur, client, cdn, ailleurs):
    cdn[EDGE] = (302, {"Location": ailleurs}, b"")
    assert installer(client, "/api/mods/install", "mod_name", "a.jar", EDGE).status_code == 400
    assert cdn.vues == [EDGE]


def test_une_redirection_en_boucle_s_arrete(serveur, client, cdn):
    cdn[EDGE] = (302, {"Location": EDGE}, b"")
    r = installer(client, "/api/mods/install", "mod_name", "a.jar", EDGE)
    assert r.status_code == 500 and "redirections" in r.json()["detail"]
    assert client.get("/api/mods/server/1").json()["count"] == 0


def test_un_fichier_coupe_ou_trop_gros_n_est_pas_installe(serveur, client, cdn, monkeypatch):
    def coupe(self, taille):
        yield b"PK"
        raise requests.exceptions.ChunkedEncodingError("IncompleteRead(2 bytes read, 8 more expected)")
    with monkeypatch.context() as m:
        m.setattr(requests.Response, "iter_content", coupe)
        assert installer(client, "/api/mods/install", "mod_name", "a.jar").status_code == 500
    monkeypatch.setattr(server_files, "MAX_DOWNLOAD_MB", 0)
    assert installer(client, "/api/mods/install", "mod_name", "a.jar").status_code == 400
    assert client.get("/api/mods/server/1").json()["count"] == 0


def test_les_mods_restes_sur_la_machine_sont_comptes_pas_effaces(serveur, client, hote, caplog):
    for nom in ("a.jar", "b.jar"):
        (hote / "1" / "mods").mkdir(parents=True, exist_ok=True)
        (hote / "1" / "mods" / nom).write_bytes(b"ancien")
    assert client.get("/api/mods/server/1").json()["count"] == 0
    assert "2 mod(s)" in caplog.text and str(hote / "1" / "mods") in caplog.text
    assert sorted(p.name for p in hote.rglob("*.jar")) == ["a.jar", "b.jar"]


def test_sans_conteneur(client):
    from backend.database import get_db
    db = next(client.app.dependency_overrides[get_db]())
    db.query(GameServer).update({"docker_id": None})
    db.commit()
    assert installer(client, "/api/mods/install", "mod_name", "a.jar").status_code == 400
    assert client.get("/api/mods/server/1").json() == {"mods": [], "count": 0}
    assert client.delete("/api/mods/server/1/a.jar").status_code == 400
