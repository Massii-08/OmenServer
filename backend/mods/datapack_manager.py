"""
Datapack Manager — Installation de datapacks depuis CurseForge.

Les datapacks sont installés dans /data/world/datapacks/ du conteneur, que le
serveur soit allumé ou éteint (container_files).
"""

import logging
import os

import httpx

from backend.game_server import container_files

logger = logging.getLogger(__name__)

DATAPACKS_DIR = "/data/world/datapacks"


def install_datapack(docker_id: str, download_url: str, filename: str) -> str:
    """
    Télécharge un datapack et l'installe dans /data/world/datapacks/.
    Fonctionne que le conteneur soit allumé ou éteint.
    """
    # Sécurité: empêcher le tar member traversal (le filename vient du client).
    safe_name = os.path.basename(filename)
    if not safe_name or "/" in filename or ".." in filename:
        raise ValueError("Nom de fichier invalide")

    try:
        # 1. Télécharger le fichier
        # follow_redirects=False (anti-SSRF) : un CDN allowlisté ne doit pas
        # pouvoir rediriger vers localhost/LAN et contourner l'allowlist d'hôtes.
        r = httpx.get(download_url, timeout=60, follow_redirects=False)
        r.raise_for_status()
        file_data = r.content

        # 2. Copier dans le conteneur
        container_files.mkdir(docker_id, DATAPACKS_DIR)
        container_files.write(docker_id, f"{DATAPACKS_DIR}/{safe_name}", file_data)

        size_mb = round(len(file_data) / (1024 * 1024), 2)
        logger.info(f"Datapack installé: {filename} ({size_mb} Mo)")
        return filename

    except Exception as e:
        logger.error(f"Erreur installation datapack: {e}")
        raise RuntimeError(f"Erreur installation: {e}")


def list_installed_datapacks(docker_id: str) -> list:
    """Liste les datapacks installés (serveur allumé ou éteint)."""
    try:
        entries = container_files.listdir(docker_id, DATAPACKS_DIR) or []
    except Exception as e:
        logger.error(f"Erreur listing datapacks: {e}")
        return []
    # Datapacks sont des .zip ou des dossiers
    return [{
        "filename": e["name"],
        "is_dir": e["is_dir"],
        "size_bytes": e["size"],
        "size_mb": round(e["size"] / (1024 * 1024), 2),
    } for e in entries if e["is_dir"] or e["name"].endswith(".zip")]


def remove_datapack(docker_id: str, filename: str) -> bool:
    """Supprime un datapack du conteneur."""
    if not filename or "/" in filename or ".." in filename or filename == ".":
        raise ValueError("Nom de fichier invalide")

    try:
        container_files.remove(docker_id, f"{DATAPACKS_DIR}/{filename}")
        logger.info(f"Datapack supprimé: {filename}")
        return True
    except Exception as e:
        logger.error(f"Erreur suppression datapack: {e}")
        raise RuntimeError(f"Erreur: {e}")
