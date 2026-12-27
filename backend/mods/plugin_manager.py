"""
Plugin Manager — Recherche et installation de plugins Spigot/Paper/Bukkit.

Utilise l'API Modrinth (gratuite, pas de clé API requise) pour :
- Rechercher des plugins
- Télécharger et installer des plugins dans le conteneur Docker
- Lister et supprimer les plugins installés

Les plugins sont installés dans /data/plugins/ du conteneur.
"""

import logging
import httpx

from backend.mods import server_files
from backend.mods.server_files import USER_AGENT

logger = logging.getLogger(__name__)

MODRINTH_API = "https://api.modrinth.com/v2"


def search_plugins(query: str, limit: int = 20, game_version: str = None) -> dict:
    """
    Recherche des plugins sur Modrinth.
    Filtre par type 'plugin' et loaders Bukkit/Spigot/Paper.
    """
    try:
        facets = '[["project_type:plugin"],["categories:paper","categories:spigot","categories:bukkit","categories:purpur","categories:folia"]]'
        if game_version and game_version not in ('LATEST', ''):
            facets = f'[["project_type:plugin"],["categories:paper","categories:spigot","categories:bukkit","categories:purpur","categories:folia"],["versions:{game_version}"]]'
        r = httpx.get(
            f"{MODRINTH_API}/search",
            params={
                "query": query,
                "limit": limit,
                "facets": facets,
            },
            headers={"User-Agent": USER_AGENT},
            timeout=10,
        )
        r.raise_for_status()
        data = r.json()

        plugins = []
        for hit in data.get("hits", []):
            plugins.append({
                "id": hit.get("project_id", ""),
                "slug": hit.get("slug", ""),
                "name": hit.get("title", ""),
                "description": hit.get("description", ""),
                "icon_url": hit.get("icon_url", ""),
                "downloads": hit.get("downloads", 0),
                "categories": hit.get("categories", []),
                "versions": hit.get("versions", []),
            })

        return {"plugins": plugins, "total": data.get("total_hits", 0)}

    except Exception as e:
        logger.error(f"Erreur recherche Modrinth: {e}")
        raise RuntimeError(f"Erreur API Modrinth: {e}")


def get_plugin_versions(project_id: str) -> list:
    """
    Récupère les versions disponibles d'un plugin (fichiers .jar téléchargeables).
    """
    try:
        r = httpx.get(
            f"{MODRINTH_API}/project/{project_id}/version",
            headers={"User-Agent": USER_AGENT},
            timeout=10,
        )
        r.raise_for_status()
        versions = r.json()

        result = []
        for v in versions[:10]:  # Limiter à 10 versions
            files = v.get("files", [])
            primary = next((f for f in files if f.get("primary")), files[0] if files else None)
            if primary:
                result.append({
                    "version_id": v.get("id", ""),
                    "name": v.get("name", ""),
                    "version_number": v.get("version_number", ""),
                    "game_versions": v.get("game_versions", []),
                    "loaders": v.get("loaders", []),
                    "filename": primary.get("filename", ""),
                    "download_url": primary.get("url", ""),
                    "size_bytes": primary.get("size", 0),
                    "size_mb": round(primary.get("size", 0) / (1024 * 1024), 2),
                })

        return result

    except Exception as e:
        logger.error(f"Erreur versions Modrinth: {e}")
        raise RuntimeError(f"Erreur API Modrinth: {e}")


def install_plugin(docker_id: str, download_url: str, filename: str):
    """Télécharge un plugin dans /data/plugins/ du conteneur."""
    server_files.install(docker_id, server_files.PLUGINS_DIR, download_url, filename)


def list_installed_plugins(docker_id: str) -> list:
    """Liste les .jar de /data/plugins/."""
    return server_files.installed(docker_id, server_files.PLUGINS_DIR, ".jar")


def remove_plugin(docker_id: str, filename: str):
    """Supprime un plugin du conteneur."""
    server_files.remove(docker_id, server_files.PLUGINS_DIR, filename)
