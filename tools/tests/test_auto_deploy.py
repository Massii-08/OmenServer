"""Tests de tools/auto-deploy.sh : vrais dépôts git temporaires ; curl, sudo,
systemctl et pip factices. Aucun réseau, rien hors du dossier temporaire.

    python -m pytest tools/tests -q
"""

import os
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "auto-deploy.sh"

# GitHub : lit ci-<sha> (absent = panne). Santé : dépend du commit démarré.
CURL = r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
F = Path(os.environ["FAUX"]); a = sys.argv[1:]
sortie = Path(a[a.index("-o") + 1]); url = [x for x in a if x.startswith("http")][0]
with open(F / "appels", "a") as f: f.write("curl " + url + "\n")
if "api.github.com" in url:
    sha = url.split("head_sha=")[1].split("&")[0]
    r = F / ("ci-" + sha)
    if not r.exists():
        print("000", end=""); sys.exit(7)
    statut, conclusion = r.read_text().split()
    runs = [] if statut == "aucun" else [{"id": 1, "head_sha": sha, "event": "push",
        "head_branch": "main", "status": statut,
        "conclusion": None if conclusion == "-" else conclusion}]
    sortie.write_text(json.dumps({"workflow_runs": runs})); print("200", end="")
else:
    sha = (F / "tourne").read_text().strip()
    ko = sha in (F / "malades").read_text().split()
    sortie.write_text(json.dumps({"status": "unhealthy" if ko else "healthy",
                                  "database": "ok", "commit": sha[:7]}))
    print("503" if ko else "200", end="")
'''
SYSTEMCTL = '''#!/bin/sh
echo "systemctl $*" >> "$FAUX/appels"
git -C "$OMEN_DEPOT" rev-parse HEAD > "$FAUX/tourne"
sleep "${LENTEUR:-0}"
'''
SUDO = '#!/bin/sh\n[ "$1" = -n ] && shift\nexec "$@"\n'
# flock(1) n'existe pas sur macOS : même appel système, sur le même descripteur.
FLOCK = '''#!/usr/bin/env python3
import fcntl, sys
try: fcntl.flock(int(sys.argv[2]), fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError: sys.exit(1)
'''
# Le « venv » : pip freeze rend le fichier `installe`, pip install le remplace.
PIP = r'''#!/usr/bin/env python3
import os, sys
from pathlib import Path
F = Path(os.environ["FAUX"]); a = sys.argv[1:]
if "freeze" in a:
    print((F / "installe").read_text(), end=""); sys.exit()
texte = Path(a[a.index("-r") + 1]).read_text()
with open(F / "appels", "a") as f: f.write("pip install " + texte.strip() + "\n")
if "introuvable" in texte: sys.exit(1)
(F / "installe").write_text(texte)
'''


def _executable(chemin, texte):
    chemin.parent.mkdir(parents=True, exist_ok=True)
    chemin.write_text(texte)
    chemin.chmod(0o755)


class Banc:
    def __init__(self, tmp):
        self.faux, self.etat = tmp / "faux", tmp / "etat"
        self.origine, self.atelier = tmp / "origine.git", tmp / "atelier"
        self.prod = tmp / "Projet serveur"
        self.script = tmp / "maison" / "auto-deploy.sh"
        self.journal = tmp / "deploy.log"
        self.faux.mkdir()
        for nom, corps in (("curl", CURL), ("systemctl", SYSTEMCTL), ("sudo", SUDO)):
            _executable(tmp / "bin" / nom, corps)
        if not shutil.which("flock"):
            _executable(tmp / "bin" / "flock", FLOCK)
        self.env = dict(
            os.environ, FAUX=str(self.faux), OMEN_DEPOT=str(self.prod),
            OMEN_ETAT=str(self.etat), OMEN_JOURNAL=str(self.journal), OMEN_SANTE_MAX="0",
            HOME=str(tmp), GIT_CONFIG_NOSYSTEM="1",
            GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
            GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com",
            PATH=f"{tmp / 'bin'}:{Path(sys.executable).parent}:{os.environ['PATH']}")
        self.git(tmp, "init", "-q", "--bare", "-b", "main", str(self.origine))
        self.git(tmp, "clone", "-q", str(self.origine), str(self.atelier))
        self.git(self.atelier, "checkout", "-q", "-B", "main")
        (self.atelier / "tools").mkdir()
        shutil.copy(SCRIPT, self.atelier / "tools" / "auto-deploy.sh")
        self.premier = self.pousser({".gitignore": "data/\n.env\nvenv/\n", "app": "v1",
                                     "requirements-prod.txt": "a==1\n"}, ci=None)
        self.git(tmp, "clone", "-q", "-b", "main", str(self.origine), str(self.prod))
        _executable(self.prod / "venv/bin/python", PIP)
        (self.prod / "data").mkdir()
        (self.prod / "data/base.db").write_text("precieux")
        (self.prod / ".env").write_text("SECRET=1")
        (self.prod / "notes.txt").write_text("non suivi")
        self.script.parent.mkdir()
        shutil.copy(SCRIPT, self.script)
        (self.faux / "installe").write_text("a==1\n")
        (self.faux / "tourne").write_text(self.premier)
        (self.faux / "malades").write_text("")
        (self.faux / "appels").write_text("")

    def git(self, ou, *args):
        return subprocess.run(["git", "-C", str(ou), *args], check=True, env=self.env,
                              stdout=subprocess.PIPE, universal_newlines=True).stdout.strip()

    def pousser(self, fichiers, ci="completed success"):
        for nom, texte in fichiers.items():
            (self.atelier / nom).write_text(texte)
        self.git(self.atelier, "add", "-A")
        self.git(self.atelier, "commit", "-q", "-m", "x")
        self.git(self.atelier, "push", "-q", "origin", "main")
        sha = self.git(self.atelier, "rev-parse", "HEAD")
        if ci:
            self.ci(sha, ci)
        return sha

    def ci(self, sha, etat):
        (self.faux / f"ci-{sha}").write_text(etat)

    def malade(self, *shas):
        (self.faux / "malades").write_text("\n".join(shas))

    def lancer(self):
        return subprocess.run(["bash", str(self.script)], env=self.env, timeout=60)

    def oublier_delais(self):
        """Comme si le temps d'attente avant de reposer la question était passé."""
        f = self.etat / "ci"
        sha, _, verdict = f.read_text().split()
        f.write_text(f"{sha} 0 {verdict}\n")

    def couper_apres_bascule(self, sha):
        """Coupure de courant : fichiers déjà basculés, service pas redémarré."""
        self.git(self.prod, "fetch", "-q")
        self.git(self.prod, "reset", "-q", "--hard", sha)
        self.etat.mkdir()
        (self.etat / "en-cours").write_text(f"{self.premier} {sha}\n")
        (self.etat / "deps-avant.txt").write_text("a==1\n")
        (self.faux / "installe").write_text("a==2\n")

    @property
    def installe(self):
        return (self.faux / "installe").read_text()

    @property
    def tete(self):
        return self.git(self.prod, "rev-parse", "HEAD")

    @property
    def log(self):
        return self.journal.read_text() if self.journal.exists() else ""

    def appels(self, prefixe):
        return [x for x in (self.faux / "appels").read_text().splitlines()
                if x.startswith(prefixe)]


@pytest.fixture
def banc(tmp_path):
    b = Banc(tmp_path)
    yield b
    # Vrai dans TOUS les scénarios : rien de non suivi ne disparaît.
    assert (b.prod / "data/base.db").read_text() == "precieux"
    assert (b.prod / ".env").read_text() == "SECRET=1"
    assert (b.prod / "notes.txt").read_text() == "non suivi"


def test_rien_de_nouveau_n_interroge_pas_github(banc):
    banc.lancer()
    assert banc.appels("") == [] and banc.log == ""


def test_ci_verte_deploie(banc):
    sha = banc.pousser({"app": "v2"})
    banc.lancer()
    assert banc.tete == sha
    assert (banc.prod / "app").read_text() == "v2"
    assert (banc.etat / "deploye").read_text().strip() == sha
    assert len(banc.appels("systemctl restart omenserver")) == 1
    assert banc.appels("pip") == []
    assert f"OK : {sha[:8]} en service" in banc.log
    assert not (banc.etat / "en-cours").exists()
    banc.lancer()
    assert len(banc.appels("systemctl")) == 1
    # Les fichiers écrits restent lisibles comme avant (pas d'umask restrictif).
    assert (banc.prod / "app").stat().st_mode & stat.S_IRGRP


def test_ci_rouge_puis_relancee_verte(banc):
    sha = banc.pousser({"app": "v2"}, ci="completed failure")
    banc.lancer()
    banc.lancer()
    assert banc.tete == banc.premier and banc.appels("systemctl") == []
    assert len(banc.appels("curl https://api.github.com")) == 1
    assert banc.log.count("CI rouge") == 1
    banc.ci(sha, "completed success")
    banc.oublier_delais()
    banc.lancer()
    assert banc.tete == sha


@pytest.mark.parametrize("etat, texte", [
    ("in_progress -", "CI en cours"), ("aucun -", "Pas encore de CI")])
def test_ci_en_attente_menage_le_quota(banc, etat, texte):
    sha = banc.pousser({"app": "v2"}, ci=etat)
    for _ in range(3):
        banc.lancer()
    assert banc.tete == banc.premier
    assert len(banc.appels("curl https://api.github.com")) == 1
    assert banc.log.count(texte) == 1
    banc.ci(sha, "completed success")
    banc.oublier_delais()
    banc.lancer()
    assert banc.tete == sha


def test_github_injoignable_puis_force(banc):
    sha = banc.pousser({"app": "v2"}, ci=None)
    banc.lancer()
    assert banc.tete == banc.premier and "injoignable" in banc.log
    (banc.etat / "forcer").write_text(sha[:10] + "\n")
    banc.lancer()
    assert banc.tete == sha and "FORCÉ" in banc.log
    assert not (banc.etat / "forcer").exists()


def test_forcer_un_commit_inconnu_est_refuse(banc):
    banc.etat.mkdir()
    (banc.etat / "forcer").write_text("--hard origin/main")
    banc.lancer()
    assert banc.tete == banc.premier and "refusée" in banc.log
    assert banc.appels("systemctl") == []


def test_forcer_un_ancien_commit_y_reste(banc):
    banc.pousser({"app": "v2"})
    banc.lancer()
    (banc.etat / "forcer").write_text(banc.premier)
    banc.lancer()
    banc.lancer()
    assert banc.tete == banc.premier
    suivant = banc.pousser({"app": "v3"})
    banc.lancer()
    assert banc.tete == suivant


def test_sante_ko_revient_en_arriere_sans_boucler(banc):
    mauvais = banc.pousser({"app": "casse", "requirements-prod.txt": "a==2\n"})
    banc.malade(mauvais)
    banc.lancer()
    assert banc.tete == banc.premier
    assert (banc.faux / "tourne").read_text().strip() == banc.premier
    assert banc.installe == "a==1\n"
    assert "RETOUR ARRIÈRE réussi" in banc.log
    assert len(banc.appels("systemctl")) == 2
    banc.lancer()
    banc.lancer()
    assert len(banc.appels("systemctl")) == 2
    assert banc.log.count("déjà refusé") == 1
    bon = banc.pousser({"app": "v3"})
    banc.lancer()
    assert banc.tete == bon
    assert banc.installe == "a==2\n"


def test_sante_ko_meme_apres_retour_arriere(banc):
    mauvais = banc.pousser({"app": "casse"})
    banc.malade(mauvais, banc.premier)
    banc.lancer()
    assert banc.tete == banc.premier and "CRITIQUE" in banc.log


def test_dependances_changees(banc):
    banc.pousser({"requirements-prod.txt": "a==2\nb==1\n"})
    banc.lancer()
    assert banc.installe == "a==2\nb==1\n"
    appels = (banc.faux / "appels").read_text()
    assert appels.index("pip install") < appels.index("systemctl")
    assert not (banc.etat / "deps-avant.txt").exists()


def test_pip_en_echec_ne_touche_pas_au_code(banc):
    banc.pousser({"app": "v2", "requirements-prod.txt": "introuvable==9\n"})
    for _ in range(5):
        banc.lancer()
    assert banc.tete == banc.premier
    assert (banc.prod / "app").read_text() == "v1"
    assert banc.appels("systemctl") == []
    assert banc.installe == "a==1\n"
    assert banc.log.count("ÉCHEC pip") == 3


def test_double_lancement(banc):
    sha = banc.pousser({"app": "v2"})
    premier = subprocess.Popen(["bash", str(banc.script)], env=dict(banc.env, LENTEUR="4"))
    limite = time.time() + 20
    while not banc.appels("systemctl") and time.time() < limite:
        time.sleep(0.05)
    banc.lancer()
    assert premier.poll() is None, "le second devait rendre la main sans attendre"
    assert premier.wait(timeout=30) == 0
    assert banc.tete == sha
    assert len(banc.appels("systemctl")) == 1
    assert banc.log.count("Déploiement") == 1


def test_reprise_apres_coupure(banc):
    sha = banc.pousser({"app": "v2", "requirements-prod.txt": "a==2\n"})
    banc.couper_apres_bascule(sha)
    banc.lancer()
    assert "interrompu" in banc.log and "OK :" in banc.log
    assert (banc.faux / "tourne").read_text().strip() == sha
    assert not (banc.etat / "en-cours").exists()


def test_reprise_d_un_commit_malade_rend_les_dependances_d_origine(banc):
    sha = banc.pousser({"requirements-prod.txt": "a==2\n"})
    banc.malade(sha)
    banc.couper_apres_bascule(sha)
    banc.lancer()
    assert banc.tete == banc.premier
    assert banc.installe == "a==1\n"


def test_travail_local_sauve_avant_ecrasement(banc):
    (banc.prod / "app").write_text("commit local")
    banc.git(banc.prod, "commit", "-qam", "local")
    local = banc.tete
    (banc.prod / "app").write_text("modif locale")
    sha = banc.pousser({"app": "v2"})
    banc.lancer()
    assert banc.tete == sha
    refs = banc.git(banc.prod, "for-each-ref", "--format=%(refname) %(objectname)",
                    "refs/sauvegarde-deploy").splitlines()
    assert any(r.endswith(f"-commits {local}") for r in refs)
    modifs = [r.split()[0] for r in refs if "-modifs" in r]
    assert banc.git(banc.prod, "show", f"{modifs[0]}:app") == "modif locale"


def test_serveur_en_avance_ne_redemarre_pas(banc):
    (banc.prod / "app").write_text("local")
    banc.git(banc.prod, "commit", "-qam", "local")
    local = banc.tete
    banc.lancer()
    assert banc.tete == local and banc.appels("systemctl") == []
    assert "en avance" in banc.log


def test_pause(banc):
    banc.pousser({"app": "v2"})
    banc.etat.mkdir()
    (banc.etat / "pause").touch()
    banc.lancer()
    assert banc.tete == banc.premier
    (banc.etat / "pause").unlink()
    banc.lancer()
    assert banc.tete != banc.premier


def test_le_script_se_met_a_jour_seulement_si_valide(banc):
    neuf = SCRIPT.read_text() + "\n# version suivante\n"
    banc.pousser({"tools/auto-deploy.sh": neuf})
    banc.lancer()
    assert banc.script.read_text() == neuf
    assert os.access(banc.script, os.X_OK)
    banc.pousser({"tools/auto-deploy.sh": "if then casse"})
    banc.lancer()
    assert banc.script.read_text() == neuf and "NON mis à jour" in banc.log
