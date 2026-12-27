"""
Datapack Manager — Installation de datapacks depuis CurseForge.

Les datapacks sont installés dans /data/world/datapacks/ du conteneur, que le
serveur soit allumé ou éteint (server_files).
"""

from backend.mods import server_files


def install_datapack(docker_id: str, download_url: str, filename: str):
    """Télécharge un datapack et l'installe dans /data/world/datapacks/."""
    server_files.install(docker_id, server_files.DATAPACKS_DIR, download_url, filename)


def list_installed_datapacks(docker_id: str) -> list:
    """Liste les datapacks installés : des .zip ou des dossiers."""
    return server_files.installed(docker_id, server_files.DATAPACKS_DIR, ".zip", folders=True)


def remove_datapack(docker_id: str, filename: str):
    """Supprime un datapack du conteneur."""
    server_files.remove(docker_id, server_files.DATAPACKS_DIR, filename)
