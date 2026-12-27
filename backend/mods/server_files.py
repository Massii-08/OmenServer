"""
Mods, plugins et datapacks : leurs fichiers, dans le conteneur d'un serveur.

Le même geste pour les trois, seul le dossier change. Tout passe par
container_files : serveur allumé ou éteint, fichiers lisibles par le jeu.

Échecs : ValueError = demande refusée, FileNotFoundError = absent du serveur,
RuntimeError = le CDN ou Docker n'a pas répondu.
"""

import logging
import re
import tempfile
from urllib.parse import urljoin

import requests

from backend import net_guard
from backend.game_server import container_files

logger = logging.getLogger("omenserver")

MODS_DIR = "/data/mods"
PLUGINS_DIR = "/data/plugins"
DATAPACKS_DIR = "/data/world/datapacks"

USER_AGENT = "OmenServer/1.0 (contact@omenserver.local)"

# Hôtes autorisés pour les téléchargements (anti-SSRF) : le client envoie
# l'adresse, on n'accepte QUE ces CDN légitimes.
ALLOWED_DOWNLOAD_HOSTS = [
    "forgecdn.net",      # CurseForge CDN (edge/media/*.forgecdn.net)
    "cdn.modrinth.com",  # Modrinth CDN
    "modrinth.com",      # Modrinth (api.modrinth.com etc.)
    "spigotmc.org",      # Spigot plugins CDN
]

MAX_DOWNLOAD_MB = 500


def _check_url(url: str):
    """Garde anti-SSRF : un CDN connu, et une adresse publique."""
    if not url:
        raise ValueError("URL de téléchargement manquante")
    if not net_guard.host_allowed(url, ALLOWED_DOWNLOAD_HOSTS):
        raise ValueError("Hôte de téléchargement non autorisé")
    if not net_guard.is_public_url(url):
        raise ValueError("URL de téléchargement non autorisée")


def _check_name(filename: str):
    """Un nom de fichier, jamais un chemin : il désigne une entrée du dossier."""
    if filename in ("", ".", "..") or re.search(r"[/\\\0\r\n]", filename):
        raise ValueError("Nom de fichier invalide")


def _download(url: str, target):
    """Copie le fichier dans `target`, sans le garder en mémoire. CurseForge
    redirige toujours (edge → mediafilez) : chaque étape repasse la garde, une
    redirection ne mène donc que vers un CDN permis."""
    try:
        for _ in range(5):
            _check_url(url)
            with requests.get(url, stream=True, timeout=30, allow_redirects=False,
                              headers={"User-Agent": USER_AGENT}) as r:
                if r.is_redirect:
                    url = urljoin(url, r.headers["Location"])
                    continue
                if r.status_code != 200:
                    raise RuntimeError(f"Téléchargement impossible : le site a répondu {r.status_code}")
                for chunk in r.iter_content(64 * 1024):
                    target.write(chunk)
                    if target.tell() > MAX_DOWNLOAD_MB * 1024 * 1024:
                        raise ValueError(f"Fichier trop volumineux (max {MAX_DOWNLOAD_MB} Mo)")
                return
    except OSError as e:  # réseau (requests) ou disque plein
        raise RuntimeError(f"Téléchargement impossible : {e}")
    raise RuntimeError("Téléchargement impossible : trop de redirections")


def install(docker_id: str, folder: str, download_url: str, filename: str):
    """Télécharge un fichier et le pose dans `folder`, créé au besoin."""
    _check_name(filename)
    with tempfile.TemporaryFile() as archive:
        _download(download_url, archive)
        size = archive.tell()
        archive.seek(0)
        container_files.mkdir(docker_id, folder)
        container_files.write(docker_id, f"{folder}/{filename}", archive, size)
    logger.info(f"Installé : {folder}/{filename} ({size / 1024 / 1024:.1f} Mo)")


def installed(docker_id: str, folder: str, ext: str, folders: bool = False) -> list:
    """Fichiers `ext` du dossier (et sous-dossiers si `folders`), par nom."""
    entries = container_files.listdir(docker_id, folder) or []
    return [{
        "filename": e["name"],
        "is_dir": e["is_dir"],
        "size_bytes": e["size"],
        "size_mb": round(e["size"] / (1024 * 1024), 2),
    } for e in sorted(entries, key=lambda e: e["name"].lower())
        if (folders if e["is_dir"] else e["name"].endswith(ext))]


def remove(docker_id: str, folder: str, filename: str):
    _check_name(filename)
    if filename not in [e["name"] for e in container_files.listdir(docker_id, folder) or []]:
        raise FileNotFoundError(f"Introuvable sur le serveur : {filename}")
    container_files.remove(docker_id, f"{folder}/{filename}")
    logger.info(f"Supprimé : {folder}/{filename}")
