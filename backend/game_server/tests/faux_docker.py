"""Un faux conteneur Docker adossé à un vrai dossier, pour les tests du module.

Il reprend les règles de Docker et de Linux dont dépendent les données :
- `get_archive(chemin)` rend un tar dont la racine porte le nom demandé ; un lien
  symbolique est rendu tel quel, avec sa cible résolue DANS le conteneur ;
- `put_archive(chemin, tar)` extrait SOUS ce chemin, applique le propriétaire et
  les droits du tar, et REMPLACE ce qui porte déjà le nom (même un dossier) ; un
  lien qui sort de ce chemin arrête tout, sans défaire ce qui est déjà écrit ;
- une commande lancée dans le conteneur y tourne en root, le jeu non ;
- Linux refuse un argument de commande de 128 Kio ou plus ;
- un conteneur arrêté n'exécute rien : il faut un conteneur jetable à côté, qui
  ne voit que les volumes de l'autre ;
- un volume monté dans un dossier ne se supprime pas (« occupé »), ni les dossiers
  au-dessus ; le reste part quand même, et le `find` de busybox rend 0 malgré tout ;
- le SDK garde l'état lu au premier appel : seul un `reload` voit le serveur rallumé.
"""

import fnmatch
import io
import os
import posixpath
import re
import shutil
import stat
import subprocess
import tarfile
from pathlib import Path

import docker
from docker.models.containers import ExecResult

from backend.game_server import docker_manager

_vrai_run = subprocess.run


class ErreurDocker(Exception):
    def __init__(self, status_code, message):
        super().__init__(message)
        self.status_code = status_code


class FauxConteneur:
    """Un serveur : ses fichiers (`racine`), et ce que Minecraft garde encore en
    mémoire tant que `save-all flush` ne l'a pas écrit (`en_memoire`)."""

    id = "deadbeefcafe"

    def __init__(self, racine, status="exited", rcon=True, volumes=("/data",)):
        self.racine, self.status, self.rcon, self.volumes = racine, status, rcon, volumes
        self.en_memoire, self.journal, self.recu = {}, [], None
        self.autosave = True
        self.avant_copie = self.couper = None
        self.proprietaires = {}   # chemin -> (uid, gid) ; 1000 = le serveur de jeu
        self.refus = {}           # commande -> message d'erreur
        self.plein = False        # disque plein : plus rien ne s'écrit
        # Appelé avant de poser un fichier, entre l'ancien et le nouveau, et une fois tout posé
        self.a_chaque_fichier = lambda nom: None
        self.indestructibles = ()     # chemins que rien n'arrive à supprimer
        self.docker_run = None    # ce qui empêche `docker run` : un message, ou une exception
        self.vrai_statut = None   # changé dans Docker, pas encore relu

    def start(self):
        self.status = "running"

    def reload(self):
        self.status, self.vrai_statut = self.vrai_statut or self.status, None

    @property
    def attrs(self):
        return {"Config": {"Env": ["MEMORY=2G"]},  # comme le serveur de conftest
                "Mounts": [{"Type": "volume", "Name": f"volume-{i}", "Destination": chemin, "RW": True}
                           for i, chemin in enumerate(self.volumes)]}

    # --- Ce que voit le test ---

    def hote(self, chemin) -> Path:
        return self.racine / chemin.lstrip("/")

    def ecrire(self, chemin, contenu, mode=0o644):
        cible = self.hote(chemin)
        cible.parent.mkdir(parents=True, exist_ok=True)
        cible.write_bytes(contenu)
        cible.chmod(mode)

    def lire(self, chemin):
        return self.hote(chemin).read_bytes()

    def existe(self, chemin):
        return self.hote(chemin).exists()

    def acces(self, chemin):
        """(propriétaire, droits) d'un fichier du conteneur."""
        return self.proprietaires.get(chemin, (1000, 1000)), stat.S_IMODE(self.hote(chemin).stat().st_mode)

    def _chemin(self, entree):
        return f"/{entree.relative_to(self.racine)}"

    def arbre(self):
        """Tout le conteneur : chemin → cible d'un lien, ou (contenu, propriétaire, droits)."""
        return {self._chemin(e): os.readlink(e) if e.is_symlink() else
                (None if e.is_dir() else e.read_bytes(), *self.acces(self._chemin(e)))
                for e in self.racine.rglob("*")}

    # --- Archives ---

    def _cible(self, chemin):
        """Cible d'un lien, résolue sans jamais sortir du conteneur."""
        for _ in range(10):
            if not self.hote(chemin).is_symlink():
                return chemin
            chemin = posixpath.normpath(posixpath.join(
                posixpath.dirname(chemin), os.readlink(self.hote(chemin))))
        raise ErreurDocker(500, "too many links")

    def get_archive(self, chemin, **kw):
        source = self.hote(chemin)
        if not source.exists() and not source.is_symlink():
            raise ErreurDocker(404, f"Could not find the file {chemin} in container")
        infos = source.lstat()
        mode = stat.S_IMODE(infos.st_mode) | (1 << 31 if stat.S_ISDIR(infos.st_mode) else 0)
        return self._flux(chemin, source), {
            "name": source.name, "size": infos.st_size, "mode": mode,
            "linkTarget": self._cible(chemin) if source.is_symlink() else "",
        }

    def _flux(self, chemin, source):
        """Les fichiers sont lus à mesure que l'archive est reçue."""
        if self.avant_copie:
            self.avant_copie()
        self.journal.append("copie")
        dossier = posixpath.dirname(chemin)

        def attributs(info):
            info.uid, info.gid = self.proprietaires.get(posixpath.join(dossier, info.name), (1000, 1000))
            return info

        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as tar:
            tar.add(source, arcname=source.name, filter=attributs)
        contenu = buf.getvalue()
        if self.couper:
            contenu = self.couper(contenu)
        for i in range(0, len(contenu), 4096):
            yield contenu[i:i + 4096]

    def put_archive(self, chemin, data):
        self.recu = data
        if self.plein:
            raise ErreurDocker(500, "no space left on device")
        if not self.hote(chemin).is_dir():
            raise ErreurDocker(404, f"Could not find the file {chemin} in container")
        contenu = data if isinstance(data, bytes) else data.read()
        with tarfile.open(fileobj=io.BytesIO(contenu)) as tar:
            for membre in tar:
                self.a_chaque_fichier(membre.name)
                if membre.issym():  # comme `createTarFile` de Docker
                    ici = posixpath.dirname(posixpath.join(chemin, membre.name))
                    if not posixpath.normpath(f"{ici}/{membre.linkname}").startswith(chemin):
                        raise ErreurDocker(500, f"invalid symlink {membre.name} -> {membre.linkname}")
                cible = self.hote(chemin) / membre.name
                if cible.is_symlink() or cible.is_file() or (cible.is_dir() and not membre.isdir()):
                    self._effacer(cible)
                    self.a_chaque_fichier(membre.name)
                for absent in [d for d in cible.parents if not d.exists()]:
                    self.proprietaires[self._chemin(absent)] = (0, 0)  # créé par Docker, en root
                tar.extract(membre, self.hote(chemin), filter="fully_trusted")
                self.proprietaires[posixpath.join(chemin, membre.name)] = (membre.uid, membre.gid)
        self.a_chaque_fichier("")
        return True

    @staticmethod
    def _contenu(cible):
        """Tout ce que contient un dossier, chaque dossier après ce qu'il contient."""
        return sorted(cible.rglob("*"), reverse=True) if cible.is_dir() and not cible.is_symlink() else []

    def _retirer(self, entree) -> bool:
        """Supprime un fichier ou un dossier vide ; faux s'il résiste."""
        chemin = self._chemin(entree)
        dossier = entree.is_dir() and not entree.is_symlink()
        if chemin in self.volumes or chemin in self.indestructibles or (dossier and any(entree.iterdir())):
            return False
        (os.rmdir if dossier else os.unlink)(entree)
        self.proprietaires.pop(chemin, None)
        return True

    def _effacer(self, cible):
        """Comme `rm -rf` : tout ce qui peut partir part, même après un refus."""
        if [e for e in [*self._contenu(cible), cible] if not self._retirer(e)]:
            raise ErreurDocker(500, f"unlinkat {self._chemin(cible)}: device or resource busy")

    # --- Commandes ---

    def exec_run(self, cmd, demux=False, **kw):
        if self.status != "running":
            raise ErreurDocker(409, f"container {self.id} is not running")
        self.journal.append(cmd)
        code, sortie, erreur = self._commande(cmd)
        return ExecResult(code, (sortie or None, erreur or None) if demux else sortie + erreur)

    def _commande(self, cmd):
        if isinstance(cmd, str):
            cmd = cmd.split()
        if cmd[0] == "rcon-cli":
            return self._rcon(cmd)
        if any(len(a.encode()) >= 128 * 1024 for a in cmd):
            return 126, b"", b"exec failed: argument list too long"
        if cmd[0] in self.refus:
            return 1, b"", self.refus[cmd[0]]
        if cmd[0] == "find":
            return self._find(cmd) if cmd[1] == "-H" else self._vider(*cmd[1:])
        if cmd[:2] == ["sh", "-c"] and cmd[2].startswith("ls -la --time-style=long-iso"):
            return self._find(["find", "-H", cmd[2].split('"')[1]], ls=True)
        if self.plein and ">" in cmd[-1]:
            return 1, b"", b"No space left on device"
        avant = set(self.racine.rglob("*"))
        # `/data` seul, pas le début de `/datapacks`
        vrais = [re.sub(r"(?<!\w)/data(?!\w)", lambda m: str(self.hote("/data")), a) for a in cmd]
        r = _vrai_run(vrais, capture_output=True)
        if "mv" not in cmd[0]:
            for nouveau in set(self.racine.rglob("*")) - avant:
                self.proprietaires[f"/{nouveau.relative_to(self.racine)}"] = (0, 0)
        return r.returncode, r.stdout.replace(str(self.racine).encode(), b""), r.stderr

    def _rcon(self, cmd):
        if not self.rcon:
            return 127, b"executable file not found in $PATH", b""
        if cmd == ["rcon-cli", "save-all flush"]:
            for chemin, contenu in self.en_memoire.items():
                self.ecrire(chemin, contenu)
        elif cmd in (["rcon-cli", "save-off"], ["rcon-cli", "save-on"]):
            self.autosave = cmd[1] == "save-on"
        return 0, b"", b""

    def _find(self, cmd, ls=False):
        """`find -H <dossier> … -exec stat -c '%A|%s|%Y|%n' {} +` (ou `ls -la`)."""
        dossier = self.hote(self._cible(cmd[2]) if self.hote(cmd[2]).is_symlink() else cmd[2])
        if not dossier.exists():
            return 1, b"ERROR" if ls else b"", b"No such file or directory"
        lignes = []
        for entree in sorted(dossier.iterdir()):
            i = entree.lstat()
            droits = stat.filemode(i.st_mode)
            lignes.append(f"{droits} 1 1000 1000 {i.st_size} 2026-12-27 01:00 {entree.name}" if ls
                          else f"{droits}|{i.st_size}|{int(i.st_mtime)}|{posixpath.join(cmd[2], entree.name)}")
        return 0, "\n".join(lignes).encode(), b""

    def _vider(self, dossier, *options):
        """`find <dossier> -maxdepth 0` regarde seulement ; `-mindepth 1 [! -path <motif>]… -delete` vide."""
        if not self.hote(dossier).is_dir():
            return 1, b"", b"No such file or directory"
        if options == ("-maxdepth", "0"):
            return 0, dossier.encode(), b""
        motifs = options[4:-1:3]
        assert options == ("-mindepth", "1", *(o for m in motifs for o in ("!", "-path", m)), "-delete"), options
        restes = [self._chemin(e) for e in self._contenu(self.hote(dossier))
                  if not any(fnmatch.fnmatchcase(self._chemin(e), m) for m in motifs) and not self._retirer(e)]
        return 0, b"", "".join(f"find: {r}: Resource busy\n" for r in restes).encode()

    # --- Le programme `docker` ---

    def cli(self, args, **kw):
        """`docker cp` et `docker run --rm [--name <nom>] --volumes-from <id> busybox …`."""
        if args[0] != "docker":
            return _vrai_run(args, **kw)
        if args[:2] == ["docker", "cp"]:
            self.journal.append(args[1:])
            r = subprocess.CompletedProcess(args, *self._cp(args[2], args[3]))
            if kw.get("check"):
                r.check_returncode()
            return r
        options, cmd = args[:args.index("busybox")], args[args.index("busybox") + 1:]
        assert options in (["docker", "run", "--rm", *nom, "--volumes-from", self.id]
                           for nom in ([], ["--name", f"omen-vidage-{self.id}"])), args
        # Couper `docker` au bout d'un délai laisserait la suppression continuer toute seule
        assert "-delete" not in cmd or ("--name" in options and not kw.get("timeout")), (args, kw)
        self.journal.append(cmd)
        vus = [self._cible(a) if cmd[0] == "find" else a for a in cmd if a.startswith("/")]
        hors_volume = [a for a in vus if not any(f"{a}/".startswith(f"{v}/") for v in self.volumes)]
        if isinstance(self.docker_run, Exception):
            raise self.docker_run
        if self.docker_run:
            code, sortie, erreur = 125, b"", self.docker_run.encode()
        elif hors_volume:
            code, sortie, erreur = int(cmd[0] != "rm"), b"", f"{hors_volume[0]}: No such file or directory".encode()
        else:
            code, sortie, erreur = self._commande(cmd)
        if kw.get("text"):
            sortie, erreur = sortie.decode(), erreur.decode()
        r = subprocess.CompletedProcess(args, code, sortie, erreur)
        if kw.get("check"):
            r.check_returncode()
        return r

    def _cp(self, source, dest):
        if source.startswith(f"{self.id}:"):
            chemin = source.split(":", 1)[1]
            origine = self.hote(chemin.removesuffix("/."))
            if not origine.exists() and not origine.is_symlink():
                return 1, b"", b"Could not find the file"
            if chemin.endswith("/."):
                shutil.copytree(origine, dest, symlinks=True)
            else:
                shutil.copy2(origine, dest, follow_symlinks=False)
            return 0, b"", b""
        chemin = dest.split(":", 1)[1]
        if self.plein:
            return 1, b"", b"no space left on device"
        if self.existe(chemin) and self.hote(chemin).is_dir():
            chemin = posixpath.join(chemin, Path(source).name)
        if not self.hote(chemin).parent.is_dir():
            return 1, b"", b"Could not find the file"
        shutil.copy(source, self.hote(chemin))
        self.proprietaires[chemin] = (0, 0)
        return 0, b"", b""


def brancher(monkeypatch, conteneur):
    """Tout le code du panel (SDK et programme `docker`) parle à ce conteneur."""
    def get(docker_id):
        if docker_id != conteneur.id:
            raise ErreurDocker(404, f"No such container: {docker_id}")
        conteneur.reload()
        return conteneur

    client = type("Client", (), {"containers": type("C", (), {"get": staticmethod(get)})(),
                                 "ping": lambda self: True})()
    monkeypatch.setattr(docker, "from_env", lambda *a, **k: client)
    monkeypatch.setattr(docker_manager, "_docker_client", client)
    monkeypatch.setattr(subprocess, "run", conteneur.cli)
    return conteneur
