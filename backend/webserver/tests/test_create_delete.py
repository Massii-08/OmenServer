"""Créer et supprimer un site : une création ratée ne laisse rien, un site supprimé
garde ses fichiers à part, et le suivant, qui reprend son numéro, repart de zéro."""

import http.server
import io
import json
import os
import re
import subprocess
import threading
from pathlib import Path

import docker
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import backend.auth.shared_access  # noqa: F401
import backend.bots.models  # noqa: F401
import backend.game_server.models  # noqa: F401
from backend.auth.models import User
from backend.auth.utils import get_current_user
from backend.database import Base, configure_sqlite, get_db
from backend.webserver import router as web
from backend.webserver.models import Website

DEPOT = "https://github.com/ada/site.git"


class _Conteneur:
    def __init__(self, parc, nom, status):
        self.parc, self.nom, self.status, self.short_id = parc, nom, status, "abc123"

    def start(self):
        self.status = "running"

    def stop(self, timeout=None):
        self.status = "exited"

    def remove(self, force=False):
        if self.status not in ("exited", "created") and not force:
            raise docker.errors.APIError("You cannot remove a running or restarting container")
        del self.parc.conteneurs[self.nom]


class _Docker:
    """Faux Docker : des conteneurs rangés par nom, avec ses refus habituels."""

    def __init__(self):
        self.conteneurs = {}
        self.en_panne = False
        self.avant_run = lambda: None
        self.containers = self
        self.images = type("Images", (), {"get": lambda _self, image: image})()

    def client(self):
        if self.en_panne:
            raise HTTPException(status_code=503, detail="Docker n'est pas disponible.")
        return self

    def get(self, nom):
        if nom not in self.conteneurs:
            raise docker.errors.NotFound(nom)
        return self.conteneurs[nom]

    def run(self, image, name, **_kw):
        self.avant_run()
        return self.poser(name)

    def poser(self, nom, status="running"):
        self.conteneurs[nom] = _Conteneur(self, nom, status)
        return self.conteneurs[nom]


class _Banc:
    """Le vrai routeur, une base fichier (certains tests ont deux fils) et un dossier jetable."""

    def __init__(self, tmp_path, monkeypatch):
        self.dossier = Path(web.WEBSITES_DIR)  # jetable, voir conftest.py
        self.docker = _Docker()
        self.git = _clone_reussi
        self.qui = 1
        monkeypatch.setattr(web, "_get_docker_client", self.docker.client)
        monkeypatch.setattr(web.docker, "from_env", self.docker.client)
        monkeypatch.setattr(web.subprocess, "run", lambda *a, **kw: self.git(*a, **kw))

        engine = create_engine(f"sqlite:///{tmp_path / 'sites.db'}", connect_args={"check_same_thread": False})
        configure_sqlite(engine)
        Base.metadata.create_all(engine)
        fabrique = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        with fabrique() as db:
            db.add_all([User(id=1, username="ada", hashed_password="x", role="developer"),
                        User(id=2, username="bob", hashed_password="x", role="developer"),
                        User(id=3, username="chef", hashed_password="x", role="admin", is_admin=True)])
            db.commit()

        def session():
            with fabrique() as db:
                yield db

        def compte():
            with fabrique() as db:
                user = db.get(User, self.qui)
                db.expunge(user)
                return user

        app = FastAPI()
        app.include_router(web.router)
        app.dependency_overrides[get_db] = session
        app.dependency_overrides[get_current_user] = compte
        self.http = TestClient(app, raise_server_exceptions=False)

    def creer(self, **champs):
        return self.http.post("/api/websites", json={"name": "Mon site", **champs})

    def site_neuf(self, **champs):
        r = self.creer(**champs)
        assert r.status_code == 200, r.text
        return r.json()["id"]

    def sites(self):
        return [s["name"] for s in self.http.get("/api/websites").json()]

    def supprimer(self, numero):
        return self.http.delete(f"/api/websites/{numero}")

    def fichiers(self):
        return sorted(str(p.relative_to(self.dossier)) for p in self.dossier.rglob("*") if p.is_file())


def _clone_reussi(cmd, cwd, **_kw):
    """Comme le vrai git : refuse un dossier qui n'est pas vide."""
    if os.listdir(cwd):
        return subprocess.CompletedProcess(
            cmd, 128, "", "fatal: destination path '.' already exists and is not an empty directory.")
    with open(os.path.join(cwd, "index.html"), "w", encoding="utf-8") as f:
        f.write("cloné")
    return subprocess.CompletedProcess(cmd, 0, "", "")


def _clone_refuse(cmd, cwd, **_kw):
    open(os.path.join(cwd, "a-moitie"), "w").close()
    return subprocess.CompletedProcess(cmd, 128, "", "fatal: repository not found")


def _clone_trop_long(cmd, cwd, timeout, **_kw):
    open(os.path.join(cwd, "a-moitie"), "w").close()
    raise subprocess.TimeoutExpired(cmd, timeout)


def _en_parallele(appel):
    """Lance ``appel`` dans un fil ; rend (fil, liste où sa réponse arrivera)."""
    reponses = []
    fil = threading.Thread(target=lambda: reponses.append(appel()), daemon=True)
    fil.start()
    return fil, reponses


@pytest.fixture()
def banc(tmp_path, monkeypatch):
    return _Banc(tmp_path, monkeypatch)


# --- Création -----------------------------------------------------------------

@pytest.mark.parametrize("adresse, git, code", [
    ("https://example.com/ada/site.git", _clone_reussi, 400),
    (DEPOT, _clone_refuse, 400),
    (DEPOT, _clone_trop_long, 408),
], ids=["adresse refusee", "clone refuse", "clone trop long"])
def test_une_creation_ratee_ne_laisse_rien(banc, adresse, git, code):
    banc.git = git
    assert banc.creer(git_url=adresse).status_code == code
    assert banc.sites() == []
    assert banc.dossier.exists() is False or banc.fichiers() == []
    # le quota (1 site par développeur) n'est pas entamé
    banc.git = _clone_reussi
    assert banc.creer(git_url=DEPOT).status_code == 200


def test_un_disque_plein_ne_laisse_rien_et_le_dit(banc, monkeypatch):
    def disque_plein(*_a):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(web.os, "rename", disque_plein)
        r = banc.creer()
    assert r.status_code == 500
    assert "écriture impossible" in r.json()["detail"]
    assert banc.sites() == []
    assert os.listdir(banc.dossier) == []
    assert banc.creer().status_code == 200


def test_le_quota_se_dit_avant_le_clone(banc):
    banc.site_neuf()
    clones = []
    banc.git = lambda *a, **kw: clones.append(a)
    r = banc.creer(git_url=DEPOT)
    assert (r.status_code, clones) == (403, [])


@pytest.mark.parametrize("compte, codes, ports", [
    (1, [200, 403], [3000]),       # développeur : un seul site
    (3, [200, 200], [3000, 3001]),  # admin : deux sites, jamais le même port
], ids=["developpeur", "admin"])
def test_deux_creations_en_meme_temps(banc, compte, codes, ports):
    banc.qui = compte
    ensemble = threading.Barrier(2, timeout=30)

    def clone(cmd, cwd, **kw):
        ensemble.wait()  # les deux ont passé le premier contrôle avant que l'une n'aboutisse
        return _clone_reussi(cmd, cwd, **kw)

    banc.git = clone
    fils = [_en_parallele(lambda: banc.creer(git_url=DEPOT)) for _ in range(2)]
    for fil, _ in fils:
        fil.join(30)

    assert sorted(r.status_code for _, [r] in fils) == codes
    assert sorted(s["port"] for s in banc.http.get("/api/websites").json()) == ports
    # un dossier par site, rien de la création refusée
    assert sorted(os.listdir(banc.dossier)) == [str(n + 1) for n in range(len(ports))]


# --- Suppression, puis réutilisation du numéro --------------------------------

def test_les_fichiers_d_un_site_supprime_sont_gardes_et_c_est_dit(banc):
    numero = banc.site_neuf(name="L'atelier")
    (banc.dossier / str(numero) / "photo.html").write_text("souvenir", encoding="utf-8")

    r = banc.supprimer(numero)

    assert r.status_code == 200
    assert banc.sites() == []
    [garde] = (banc.dossier / "_supprimes").iterdir()
    assert garde.name in r.json()["message"]
    assert (garde / "photo.html").read_text(encoding="utf-8") == "souvenir"


@pytest.mark.parametrize("git_url", ["", DEPOT], ids=["page d'accueil", "depot git"])
def test_le_site_suivant_repart_de_zero(banc, git_url):
    numero = banc.site_neuf()
    (banc.dossier / str(numero) / "prive.html").write_text("à ada", encoding="utf-8")
    assert banc.supprimer(numero).status_code == 200

    banc.qui = 2
    assert banc.site_neuf(git_url=git_url) == numero  # SQLite redonne le numéro
    assert os.listdir(banc.dossier / str(numero)) == ["index.html"]


def test_les_restes_d_une_ancienne_suppression_ne_passent_pas_au_site_neuf(banc):
    (banc.dossier / "1").mkdir(parents=True)
    (banc.dossier / "1" / "prive.html").write_text("ancien", encoding="utf-8")
    banc.docker.poser("omenserver-web-1", "restarting")

    assert banc.site_neuf() == 1

    assert os.listdir(banc.dossier / "1") == ["index.html"]
    assert banc.docker.conteneurs == {}
    [garde] = (banc.dossier / "_supprimes").iterdir()
    assert (garde / "prive.html").read_text(encoding="utf-8") == "ancien"


def test_rien_n_est_supprime_si_docker_ne_repond_pas(banc):
    numero = banc.site_neuf()
    banc.docker.poser(f"omenserver-web-{numero}")
    banc.docker.en_panne = True

    r = banc.supprimer(numero)

    assert r.status_code == 503
    assert "Rien n'a été supprimé" in r.json()["detail"]
    assert banc.sites() == ["Mon site"]
    assert banc.fichiers() == [f"{numero}/index.html"]


def test_rien_n_est_supprime_si_docker_refuse(banc, monkeypatch):
    numero = banc.site_neuf()
    conteneur = banc.docker.poser(f"omenserver-web-{numero}")

    def refus(**_kw):
        raise docker.errors.APIError("device or resource busy")

    monkeypatch.setattr(conteneur, "remove", refus)
    r = banc.supprimer(numero)

    assert r.status_code == 500
    assert "Rien n'a été supprimé" in r.json()["detail"]
    assert banc.sites() == ["Mon site"]


def test_un_site_qui_redemarre_en_boucle_s_arrete_et_se_supprime(banc):
    numero = banc.site_neuf()
    conteneur = banc.docker.poser(f"omenserver-web-{numero}", "restarting")

    assert banc.http.post(f"/api/websites/{numero}/stop").status_code == 200
    assert conteneur.status == "exited"

    conteneur.status = "restarting"
    assert banc.supprimer(numero).status_code == 200
    assert banc.docker.conteneurs == {}


# --- Démarrage et suppression en même temps -----------------------------------

def test_un_site_qui_ne_redemarre_pas_dit_pourquoi(banc, monkeypatch):
    numero = banc.site_neuf()
    conteneur = banc.docker.poser(f"omenserver-web-{numero}", "exited")

    def port_pris():
        raise docker.errors.APIError("Bind for 0.0.0.0:8081 failed: port is already allocated")
    monkeypatch.setattr(conteneur, "start", port_pris)

    r = banc.http.post(f"/api/websites/{numero}/start")
    assert r.status_code == 500
    assert "port is already allocated" in r.json()["detail"]


def test_supprimer_pendant_un_demarrage_ne_laisse_pas_de_conteneur(banc):
    numero = banc.site_neuf()
    en_cours, suite = threading.Event(), threading.Event()
    banc.docker.avant_run = lambda: (en_cours.set(), suite.wait(30))

    demarrage, _ = _en_parallele(lambda: banc.http.post(f"/api/websites/{numero}/start"))
    assert en_cours.wait(30)
    suppression, _ = _en_parallele(lambda: banc.supprimer(numero))
    suppression.join(0.5)  # le temps, pour une suppression qui n'attendrait pas, de finir
    suite.set()
    demarrage.join(30)
    suppression.join(30)

    assert banc.sites() == []
    assert banc.docker.conteneurs == {}


def test_un_site_supprime_pendant_l_attente_ne_redemarre_pas(banc, monkeypatch):
    numero = banc.site_neuf()
    conteneur = banc.docker.poser(f"omenserver-web-{numero}")
    en_cours, suite = threading.Event(), threading.Event()
    retirer = conteneur.remove

    def retrait_lent(**kw):
        en_cours.set()
        suite.wait(30)
        retirer(**kw)

    monkeypatch.setattr(conteneur, "remove", retrait_lent)
    suppression, _ = _en_parallele(lambda: banc.supprimer(numero))
    assert en_cours.wait(30)
    demarrage, reponses = _en_parallele(lambda: banc.http.post(f"/api/websites/{numero}/start"))
    demarrage.join(0.5)
    suite.set()
    suppression.join(30)
    demarrage.join(30)

    assert banc.docker.conteneurs == {}
    assert reponses[0].status_code == 404


# --- Page d'accueil d'un site neuf --------------------------------------------

NOM = "L'atelier \"Zoé\" \\ <b>1</b>"
NOM_HTML = "L&#x27;atelier &quot;Zoé&quot; \\ &lt;b&gt;1&lt;/b&gt;"


def test_la_page_python_d_un_site_neuf_repond(banc, monkeypatch):
    numero = banc.site_neuf(name=NOM, site_type="python")
    source = (banc.dossier / str(numero) / "app.py").read_text(encoding="utf-8")
    poignees = []

    class FauxServeur:
        def __init__(self, _adresse, poignee):
            poignees.append(poignee)

        def serve_forever(self):
            pass

    monkeypatch.setattr(http.server, "HTTPServer", FauxServeur)
    exec(compile(source, "app.py", "exec"), {})
    requete = object.__new__(poignees[0])
    requete.wfile = io.BytesIO()
    requete.send_response = requete.send_header = lambda *_a: None
    requete.end_headers = lambda: None
    requete.do_GET()

    assert f"<h1>🐍 {NOM_HTML}</h1>" in requete.wfile.getvalue().decode("utf-8")


def test_la_page_node_d_un_site_neuf_est_un_texte_valide(banc):
    numero = banc.site_neuf(name=NOM, site_type="node")
    source = (banc.dossier / str(numero) / "index.js").read_text(encoding="utf-8")
    texte = re.search(r"res\.end\((.*)\);$", source, re.MULTILINE)[1]
    assert f"<h1>⚡ {NOM_HTML}</h1>" in json.loads(texte)


@pytest.mark.parametrize("genre", ["static", "php"])
def test_la_page_statique_d_un_site_neuf_affiche_le_nom(banc, genre):
    """L'image PHP sert aussi index.html ; un dossier vide y donnerait « Forbidden »."""
    numero = banc.site_neuf(name=NOM, site_type=genre)
    page = (banc.dossier / str(numero) / "index.html").read_text(encoding="utf-8")
    assert f"<title>{NOM_HTML}</title>" in page
    assert '<meta charset="utf-8">' in page
