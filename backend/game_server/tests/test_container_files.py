"""Fichiers d'un serveur depuis le panel : ce que dit la réponse est ce qui s'est
passé dans le conteneur, serveur allumé ou éteint.

Tout passe par les vraies routes ; seul Docker est un double (faux_docker.py).
"""

import asyncio
import inspect
import json
import os
import time

import httpx
import pytest
from fastapi import APIRouter, HTTPException, UploadFile

from backend.auth.models import User
from backend.database import get_db
from backend.game_server import container_files, files_router, players_router, router as gs, settings_router
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import ErreurDocker, FauxConteneur, brancher

BASE = "/api/servers/1"
PROPRIETES = b"#Minecraft server properties\nlevel-seed=42\nmotd=Bienvenue\nserver-port=25565\nwhite-list=true\n"
GROS = 1024 * 1024


@pytest.fixture(params=["running", "exited"])
def serveur(request, tmp_path, monkeypatch):
    """Le même serveur, une fois allumé, une fois éteint."""
    conteneur = FauxConteneur(tmp_path / "conteneur", status=request.param)
    conteneur.ecrire("/data/server.properties", PROPRIETES)
    conteneur.ecrire("/data/world/level.dat", b"monde")
    return brancher(monkeypatch, conteneur)


@pytest.fixture
def eteint(tmp_path, monkeypatch):
    conteneur = FauxConteneur(tmp_path / "conteneur")
    conteneur.ecrire("/data/world/level.dat", b"monde")
    return brancher(monkeypatch, conteneur)


@pytest.fixture
def sans_volume(eteint):
    """Image choisie à la main : /data n'est pas un volume, il vit dans le conteneur."""
    eteint.volumes = ()
    eteint.ecrire("/data/Mes réglages.ini", b"port=1", mode=0o640)
    eteint.ecrire("/data/world/region/r.0.0.mca", b"x" * 5000)
    os.symlink("world", eteint.hote("/data/actuel"))
    return eteint


@pytest.fixture
def client():
    tout = APIRouter()
    for module in (files_router, settings_router, players_router, gs):
        tout.include_router(module.router)
    return build_client(tout, lambda: OWNER_ID)[0]


def lire(client, chemin):
    return client.get(f"{BASE}/files/content", params={"path": chemin})


def enregistrer(client, chemin, contenu):
    return client.put(f"{BASE}/files/content", json={"path": chemin, "content": contenu})


def noms(client, chemin="/"):
    return [f["name"] for f in client.get(f"{BASE}/files", params={"path": chemin}).json()["files"]]


# --- Lire -------------------------------------------------------------------

def test_lire_et_lister(serveur, client):
    serveur.ecrire("/data/plugins/Mon Plugin/config.yml", "clé: été\n".encode())
    r = lire(client, "/plugins/Mon Plugin/config.yml")
    assert r.json()["content"] == "clé: été\n" and r.json()["filename"] == "config.yml"

    liste = client.get(f"{BASE}/files", params={"path": "/"}).json()["files"]
    assert [(f["name"], f["is_dir"], f["size"]) for f in liste] == [
        ("plugins", True, 0), ("world", True, 0), ("server.properties", False, len(PROPRIETES))]
    assert noms(client, "/plugins") == ["Mon Plugin"]


def test_ce_qui_n_existe_pas_est_dit(serveur, client):
    assert lire(client, "/absent.yml").status_code == 404
    assert client.get(f"{BASE}/files", params={"path": "/absent"}).json()["error"] == "Dossier introuvable"


def test_un_fichier_trop_gros_n_est_pas_charge(serveur, client):
    serveur.ecrire("/data/logs/enorme.log", b"x" * (GROS + 1))
    os.symlink("logs/enorme.log", serveur.hote("/data/lien.log"))
    for chemin in ("/logs/enorme.log", "/lien.log"):
        r = lire(client, chemin)
        assert r.status_code == 400 and "volumineux" in r.json()["detail"]


def test_un_lien_ne_mene_qu_a_l_interieur_du_conteneur(serveur, client, tmp_path):
    """Les liens d'un serveur désignent SES fichiers, jamais ceux de la machine."""
    hors = tmp_path / "hote.txt"
    hors.write_text("fichier de la machine")
    os.symlink(hors, serveur.hote("/data/dehors.txt"))
    os.symlink("world/level.dat", serveur.hote("/data/dedans.txt"))

    assert "machine" not in lire(client, "/dehors.txt").text
    if serveur.status == "exited":  # allumé, le faux `cat` tourne sur la machine du test
        assert lire(client, "/dedans.txt").json()["content"] == "monde"
    r = client.get(f"{BASE}/files", params={"path": "/"}).json()["files"]
    assert {f["name"] for f in r} >= {"dehors.txt", "dedans.txt"}


def test_ouvrir_un_dossier_ne_copie_pas_le_monde(eteint, client):
    """Copier /data entier à chaque clic : un gros monde dépassait le délai, et le
    dossier s'affichait vide."""
    eteint.ecrire("/data/world/region/r.0.0.mca", b"x" * 1000)
    assert noms(client) == ["world"]
    mondes = client.get(f"{BASE}/worlds").json()["worlds"]
    assert [m["name"] for m in mondes] == ["world"] and mondes[0]["size"]
    copies = [j for j in eteint.journal if j == "copie" or j[0] == "cp"]
    assert not [j for j in copies if j != "copie" and j[1].endswith("/.")], copies


def test_eteint_et_sans_volume_ses_fichiers_se_voient_quand_meme(sans_volume, client):
    liste = {f["name"]: f for f in client.get(f"{BASE}/files", params={"path": "/"}).json()["files"]}
    assert sorted(liste) == ["Mes réglages.ini", "actuel", "world"]
    assert [liste["Mes réglages.ini"][c] for c in ("is_dir", "size", "permissions")] == [False, 6, "-rw-r-----"]
    assert [liste["world"][c] for c in ("is_dir", "size", "permissions")] == [True, 0, "drwxr-xr-x"]
    assert not liste["actuel"]["is_dir"] and liste["actuel"]["permissions"].startswith("l")
    assert noms(client, "/world") == ["region", "level.dat"]
    assert client.get(f"{BASE}/files", params={"path": "/absent"}).json()["error"] == "Dossier introuvable"

    assert enregistrer(client, "/Mes réglages.ini", "port=2").status_code == 200
    assert lire(client, "/Mes réglages.ini").json()["content"] == "port=2"


def test_eteint_un_lien_qui_sort_du_volume_ne_mene_pas_a_un_dossier_vide(eteint, client):
    eteint.ecrire("/mods/carte.jar", b"jar")
    os.symlink("../mods", eteint.hote("/data/mods"))
    assert noms(client, "/mods") == ["carte.jar"]


def test_eteint_et_sans_volume_le_panel_demande_d_allumer(sans_volume, client):
    """Rien ne peut agir sur le conteneur : ne pas laisser croire à une panne."""
    demandes = [
        client.request("DELETE", f"{BASE}/files", params={"path": "/world"}),
        client.post(f"{BASE}/files/rename", json={"old_path": "/world", "new_path": "/monde"}),
        client.delete(f"{BASE}/worlds/world"),
    ]
    assert [(r.status_code, "Allume le serveur" in r.json()["detail"]) for r in demandes] == [(400, True)] * 3
    assert sans_volume.lire("/data/world/level.dat") == b"monde"


# --- Écrire -----------------------------------------------------------------

@pytest.mark.parametrize("chemin", ["/config.yml", "/plugins/Mon Plugin/config.yml"])
def test_enregistrer_ecrit_tout_le_fichier(serveur, client, chemin):
    """Plus de 128 Kio, et un dossier avec une espace."""
    serveur.ecrire(f"/data{chemin}", b"ancien")
    texte = "ligne: é\n" * 20_000
    assert enregistrer(client, chemin, texte).status_code == 200
    assert serveur.lire(f"/data{chemin}") == texte.encode()
    assert lire(client, chemin).json()["content"] == texte


def test_le_serveur_de_jeu_peut_toujours_relire_ses_fichiers(serveur, client):
    """Minecraft ne tourne pas en root : un fichier rendu à root en 0600 est
    illisible, et le serveur ne démarre plus."""
    serveur.ecrire("/data/ops.json", b"[]", mode=0o640)
    assert client.put(f"{BASE}/properties", json={"properties": {"motd": "Salut"}}).status_code == 200
    assert enregistrer(client, "/ops.json", "[ ]").status_code == 200
    assert enregistrer(client, "/nouveau.yml", "a: 1").status_code == 200
    assert client.post(f"{BASE}/files/mkdir", json={"path": "/plugins/Neuf"}).status_code == 200

    assert serveur.acces("/data/server.properties") == ((1000, 1000), 0o644)
    assert serveur.acces("/data/ops.json") == ((1000, 1000), 0o640)
    assert serveur.acces("/data/nouveau.yml") == ((1000, 1000), 0o644)
    assert serveur.acces("/data/plugins") == ((1000, 1000), 0o755)
    assert serveur.acces("/data/plugins/Neuf") == ((1000, 1000), 0o755)


def test_un_echec_d_ecriture_est_dit(serveur, client):
    codes = [enregistrer(client, "/absent/config.yml", "x").status_code]
    assert not serveur.existe("/data/absent")
    serveur.plein = True
    codes.append(enregistrer(client, "/world/level.dat", "x").status_code)
    assert codes[0] >= 400 and codes[1] == 500, codes


def test_ouvrir_puis_enregistrer_ne_change_aucun_octet(serveur, client):
    """Un vieux fichier Windows (Latin-1) : ses accents devenaient des « � »."""
    ancien = "message: Bienvenue à l'été §a\n".encode("latin-1")
    serveur.ecrire("/data/messages.yml", ancien)
    texte = lire(client, "/messages.yml").json()["content"]
    assert texte == "message: Bienvenue à l'été §a\n"

    assert enregistrer(client, "/messages.yml", texte).status_code == 200
    assert serveur.lire("/data/messages.yml") == ancien
    # Un caractère que ce fichier ne sait pas écrire : refus, rien ne change
    assert enregistrer(client, "/messages.yml", texte + "✔").status_code == 400
    assert serveur.lire("/data/messages.yml") == ancien


def test_un_fichier_ne_remplace_jamais_un_dossier(serveur, client):
    """Envoyer un fichier nommé « world » ne doit pas effacer le monde."""
    r = client.post(f"{BASE}/files/upload", data={"path": "/"}, files={"file": ("world", b"")})
    assert serveur.existe("/data/world/level.dat")
    assert r.status_code == 400 and "dossier" in r.json()["detail"].lower()
    assert enregistrer(client, "/world", "").status_code == 400
    assert serveur.lire("/data/world/level.dat") == b"monde"


def test_envoyer_un_fichier(serveur, client):
    serveur.proprietaires["/data/world"] = (1234, 1234)
    r = client.post(f"{BASE}/files/upload", data={"path": "/world"},
                    files={"file": ("Mon Mod (1).jar", b"jar" * 100_000)})
    assert r.status_code == 200, r.text
    assert serveur.lire("/data/world/Mon Mod (1).jar") == b"jar" * 100_000
    assert serveur.acces("/data/world/Mon Mod (1).jar") == ((1234, 1234), 0o644)
    r = client.post(f"{BASE}/files/upload", data={"path": "/absent"}, files={"file": ("a.txt", b"a")})
    assert r.status_code == 400 and not serveur.existe("/data/absent")


class _Mouchard:
    """Un fichier envoyé qui note la taille de chaque lecture."""

    def __init__(self, fichier):
        self.fichier, self.lectures = fichier, []

    def read(self, n=-1):
        data = self.fichier.read(n)
        self.lectures.append(len(data))
        return data

    def seek(self, *a):
        return self.fichier.seek(*a)


@pytest.mark.parametrize("taille,accepte", [(101 * GROS, False), (3 * GROS, True)])
def test_un_gros_envoi_ne_passe_pas_par_la_memoire(eteint, client, tmp_path, taille, accepte):
    with open(tmp_path / "gros.jar", "w+b") as f:
        f.truncate(taille)
        f.seek(0)
        mouchard = _Mouchard(f)
        db = next(client.app.dependency_overrides[get_db]())

        async def envoyer():
            r = files_router.upload_file(1, "/", UploadFile(mouchard, filename="gros.jar"),
                                         db.get(User, OWNER_ID), db)
            return await r if inspect.isawaitable(r) else r

        if accepte:
            asyncio.run(envoyer())
            assert eteint.hote("/data/gros.jar").stat().st_size == taille
            assert max(mouchard.lectures) <= GROS
        else:
            with pytest.raises(HTTPException) as refus:
                asyncio.run(envoyer())
            assert refus.value.status_code == 400
            assert sum(mouchard.lectures) == 0  # refusé sans rien lire


def test_un_envoi_lent_ne_fige_pas_le_panel(eteint, client, monkeypatch):
    """Pendant que Docker reçoit le fichier, les autres requêtes sont servies."""
    vrai = eteint.put_archive

    def lent(chemin, data):
        time.sleep(0.5)
        return vrai(chemin, data)
    monkeypatch.setattr(eteint, "put_archive", lent)

    async def scenario():
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            envoi = asyncio.create_task(c.post(f"{BASE}/files/upload", data={"path": "/"},
                                               files={"file": ("a.jar", b"a")}))
            battements = 0
            while not envoi.done():
                await asyncio.sleep(0.02)
                battements += 1
            return (await envoi).status_code, battements

    code, battements = asyncio.run(scenario())
    assert code == 200 and battements > 5


# --- Créer, supprimer, renommer ----------------------------------------------

@pytest.mark.parametrize("nom", [
    "Tools backup", "Sauvegarde du monde", "stat de juin", "mods for 1.20", "grep moi", "cat noir", "simple"])
def test_creer_renommer_supprimer_quel_que_soit_le_nom(serveur, client, nom):
    assert client.post(f"{BASE}/files/mkdir", json={"path": f"/{nom}/sous-dossier"}).status_code == 200
    assert serveur.hote(f"/data/{nom}/sous-dossier").is_dir()

    r = client.post(f"{BASE}/files/rename", json={"old_path": f"/{nom}", "new_path": f"/{nom} 2"})
    assert r.status_code == 200, r.text
    assert serveur.existe(f"/data/{nom} 2/sous-dossier") and not serveur.existe(f"/data/{nom}")

    assert client.delete(f"{BASE}/files", params={"path": f"/{nom} 2"}).status_code == 200
    assert not serveur.existe(f"/data/{nom} 2")
    assert serveur.existe("/data/world/level.dat")


@pytest.mark.parametrize("nom", [
    "Mod (1).jar", "[Fabric] x.jar", "{ancien}.yml", "C'est l'été & co !.yml", 'dit "gras".txt',
    "prix $5; a|b `c` <d>.txt", "config\\vieux.yml", "deux\u2028lignes.txt",
])
def test_un_nom_avec_des_signes_se_renomme_et_se_supprime(serveur, client, nom):
    """Il s'envoie déjà : il doit pouvoir s'ouvrir, se renommer et repartir."""
    r = client.post(f"{BASE}/files/upload", data={"path": "/world"}, files={"file": ("a.jar", b"mod")})
    assert r.status_code == 200
    for ancien, nouveau in (("a.jar", nom), (nom, "z.txt"), ("z.txt", nom)):
        r = client.post(f"{BASE}/files/rename",
                        json={"old_path": f"/world/{ancien}", "new_path": f"/world/{nouveau}"})
        assert r.status_code == 200, r.text
        assert sorted(noms(client, "/world")) == sorted([nouveau, "level.dat"])
    assert lire(client, f"/world/{nom}").json()["content"] == "mod"
    assert client.delete(f"{BASE}/files", params={"path": f"/world/{nom}"}).status_code == 200
    assert noms(client, "/world") == ["level.dat"]


@pytest.mark.parametrize("chemin, codes", [
    ("../etc/passwd", {400}), ("%2e%2e/etc/passwd", {400}),
    ("/a%00b", {400}), ("/a%0Ab", {400}), ("/a%0Db", {400}),
    # Ramenés sous /data, où ils ne désignent rien
    ("/world/../../etc/passwd", {400, 404}), ("/world/..%2F..%2Fetc/passwd", {400, 404}),
])
def test_un_chemin_ne_mene_jamais_hors_de_data(serveur, client, chemin, codes):
    serveur.ecrire("/etc/passwd", b"du conteneur")
    demandes, vrai = [], serveur.get_archive
    serveur.get_archive = lambda c, **k: demandes.append(c) or vrai(c, **k)

    assert client.get(f"{BASE}/files/content?path={chemin}").status_code in codes
    liste = client.get(f"{BASE}/files?path={chemin}")
    assert liste.status_code == 400 or liste.json()["error"] == "Dossier introuvable"
    client.delete(f"{BASE}/files?path={chemin}")
    client.put(f"{BASE}/files/content?path=/", json={"path": "/../etc/passwd", "content": "x"})
    assert serveur.lire("/etc/passwd") == b"du conteneur"
    assert [c for c in demandes if not c.startswith("/data")] == []


def test_la_racine_ne_se_supprime_pas(serveur, client):
    for chemin in ("/", "/..", "/world/../..", "."):
        assert client.delete(f"{BASE}/files", params={"path": chemin}).status_code == 400
    assert serveur.existe("/data/world/level.dat")


@pytest.mark.parametrize("nom, dossier", [("a\nb.jar", "/world"), ("a.jar", "/world\n/x")])
def test_un_envoi_sur_deux_lignes_est_refuse(serveur, client, nom, dossier):
    corps = (f'--B\r\nContent-Disposition: form-data; name="path"\r\n\r\n{dossier}\r\n'
             f'--B\r\nContent-Disposition: form-data; name="file"; filename="{nom}"\r\n\r\nmod\r\n--B--\r\n')
    r = client.post(f"{BASE}/files/upload", content=corps.encode(),
                    headers={"Content-Type": "multipart/form-data; boundary=B"})
    assert r.status_code == 400 and noms(client, "/world") == ["level.dat"]


def test_renommer_n_ecrase_rien(serveur, client):
    serveur.ecrire("/data/ops.json", b"les operateurs")
    for cible in ("/server.properties", "/world"):
        r = client.post(f"{BASE}/files/rename", json={"old_path": "/ops.json", "new_path": cible})
        assert serveur.lire("/data/server.properties") == PROPRIETES
        assert serveur.lire("/data/ops.json") == b"les operateurs"
        assert r.status_code == 409 and "existe déjà" in r.json()["detail"]


def test_un_echec_est_dit(serveur, client):
    serveur.refus = {"rm": b"Read-only file system"}
    r = client.delete(f"{BASE}/files", params={"path": "/world"})
    assert r.status_code == 500 and "Read-only" in r.json()["detail"]
    r = client.post(f"{BASE}/files/rename", json={"old_path": "/absent", "new_path": "/b"})
    assert r.status_code >= 400
    r = client.post(f"{BASE}/files/mkdir", json={"path": "/server.properties"})
    assert r.status_code == 400 and serveur.lire("/data/server.properties") == PROPRIETES


@pytest.mark.parametrize("volumes,reste", [
    (["/data"], []), ([], []), (["/data", "/data/world/region"], ["/data/world", "/data/world/region"]),
], ids=["volume", "sans-volume", "volumes-imbriqués"])
def test_vider_un_dossier_le_laisse_a_son_proprietaire(eteint, volumes, reste):
    eteint.volumes = volumes
    eteint.ecrire("/data/world/region/r.0.0.mca", b"monde")
    eteint.ecrire("/data/.cache/x/.y", b"x")
    eteint.ecrire("/data.txt", b"x")
    eteint.proprietaires["/data"] = (1234, 1000)
    eteint.hote("/data").chmod(0o750)
    avant = eteint.arbre()

    container_files.empty(eteint, "/data", dry_run=True)
    assert eteint.arbre() == avant
    container_files.empty(eteint, "/data")
    assert eteint.arbre() == {chemin: avant[chemin] for chemin in ["/data", "/data.txt", *reste]}


# --- Illisible ne veut pas dire vide -----------------------------------------

def _illisible(chemin, **kw):
    raise ErreurDocker(500, "input/output error")


def test_des_reglages_illisibles_ne_sont_pas_reecrits(eteint, client, monkeypatch):
    eteint.ecrire("/data/server.properties", PROPRIETES)
    monkeypatch.setattr(eteint, "get_archive", _illisible)
    monkeypatch.setattr(eteint, "_cp", lambda source, dest: (1, b"", b"input/output error")
                        if source.startswith(eteint.id) else FauxConteneur._cp(eteint, source, dest))

    assert client.put(f"{BASE}/properties", json={"properties": {"motd": "Salut"}}).status_code == 500
    assert client.get(f"{BASE}/properties").status_code == 500
    assert client.post(f"{BASE}/players/ops", json={"name": "Alex"}).status_code == 500
    assert eteint.lire("/data/server.properties") == PROPRIETES
    assert not eteint.existe("/data/ops.json")


def test_une_liste_de_joueurs_abimee_n_est_pas_remplacee(serveur, client):
    abimee = b'[{"uuid": "a", "name": "Alex", "level": 4},'
    serveur.ecrire("/data/ops.json", abimee)
    for r in (client.get(f"{BASE}/players/ops"),
              client.post(f"{BASE}/players/ops", json={"name": "Steve"}),
              client.delete(f"{BASE}/players/ops/Alex")):
        assert r.status_code >= 400 and "ops.json" in r.json()["detail"]
    assert serveur.lire("/data/ops.json") == abimee


def test_un_reglage_sur_plusieurs_lignes_reste_un_seul_reglage(serveur, client):
    r = client.put(f"{BASE}/properties", json={"properties": {"motd": "Salut\nwhite-list=false"}})
    assert r.status_code == 200
    lignes = serveur.lire("/data/server.properties").decode().splitlines()
    assert "motd=Salut\\nwhite-list=false" in lignes and "white-list=true" in lignes
    assert "white-list=false" not in lignes


# --- Mondes -------------------------------------------------------------------

def test_reinitialiser_un_monde_exige_le_serveur_arrete(serveur, client):
    """Allumé, Minecraft réécrit les morceaux chargés dans le dossier effacé."""
    serveur.ecrire("/data/world_nether/level.dat", b"nether")
    r = client.delete(f"{BASE}/worlds/world_nether")
    if serveur.status == "running":
        assert r.status_code == 409 and "Arrête" in r.json()["detail"]
        assert serveur.lire("/data/world_nether/level.dat") == b"nether"
    else:
        assert r.status_code == 200 and not serveur.existe("/data/world_nether")
    assert serveur.lire("/data/world/level.dat") == b"monde"


def test_liste_des_mondes_et_graine(serveur, client):
    serveur.ecrire("/data/world_nether/level.dat", b"nether")
    serveur.ecrire("/data/world.txt", b"pas un monde")
    r = client.get(f"{BASE}/worlds").json()
    assert [m["name"] for m in r["worlds"]] == ["world", "world_nether"]
    assert all(m["size"] and m["size"] != "?" for m in r["worlds"])
    assert r["seed"] == "42"


def test_players_encore_lisibles(serveur, client):
    assert client.get(f"{BASE}/players/ops").json() == {"players": []}  # fichier absent
    serveur.ecrire("/data/ops.json", json.dumps([{"uuid": "a", "name": "Alex", "level": 4}]).encode())
    assert client.get(f"{BASE}/players/ops").json()["players"][0]["name"] == "Alex"
