"""
SFTP Manager — Gère le conteneur SFTP dédié pour les serveurs de jeux.

Utilise l'image Docker `atmoz/sftp` pour créer un service SFTP isolé
avec un utilisateur par serveur de jeux. L'image l'enferme dans /home/mc_<id> :
les volumes de son serveur y sont montés, il ne voit rien d'autre.

Le conteneur est recréé à chaque ajout/suppression de serveur.
"""

import logging
import secrets
import string

from backend.game_server import docker_manager

logger = logging.getLogger(__name__)

SFTP_CONTAINER_NAME = "omen-sftp"
SFTP_IMAGE = "atmoz/sftp"
SFTP_PORT = 2222


def generate_sftp_password(length: int = 12) -> str:
    """Génère un mot de passe SFTP aléatoire sécurisé."""
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(length))


def _mounts(server) -> list:
    """Volumes du serveur, à monter dans le dossier de son utilisateur SFTP.

    /data devient /home/mc_<id>/data. Sans /data (Terraria, ARK…), chaque volume garde
    son chemin sous ce dossier : /config devient /home/mc_<id>/data/config.
    """
    volumes = [v.rsplit(":", 2) for v in docker_manager.get_container_volumes(server.docker_id) or []]
    home = f"/home/mc_{server.id}"
    # Un volume rangé à côté de /data reste à côté : dedans, Docker créerait un dossier dans le monde
    if not any(path == "/data" for _, path, _ in volumes):
        home += "/data"
    return [f"{source}:{home}{path}:{mode}" for source, path, mode in volumes]


def rebuild_sftp_container(db_session) -> dict:
    """
    Arrête, supprime et recrée le conteneur SFTP avec tous les users actuels.
    
    Chaque serveur de jeux actif (avec un docker_id) obtient un utilisateur
    SFTP dédié, qui ne voit que les volumes de son serveur. Un serveur illisible
    ou sans volume est sauté, sans priver les autres.

    Returns:
        dict avec status et nombre d'utilisateurs configurés
    """
    try:
        import docker
        client = docker.from_env()
        client.ping()
    except Exception as e:
        logger.warning(f"Docker non disponible pour SFTP: {e}")
        return {"status": "docker_unavailable", "users": 0}

    from backend.game_server.models import GameServer

    # Récupérer tous les serveurs avec un conteneur Docker actif et un mdp SFTP
    servers = db_session.query(GameServer).filter(
        GameServer.docker_id.isnot(None),
        GameServer.sftp_password.isnot(None),
    ).all()

    if not servers:
        logger.info("Aucun serveur avec SFTP, pas de conteneur SFTP à créer")
        _stop_sftp_container(client)
        return {"status": "no_servers", "users": 0}

    # Construire la liste des utilisateurs SFTP
    # Format atmoz/sftp: "user:password:uid:gid:dir"
    users_args = []
    volumes = []

    for s in servers:
        try:
            mounts = _mounts(s)
        except RuntimeError as e:
            logger.warning(f"SFTP : serveur {s.id} sauté, {e}")
            continue
        if not mounts:
            logger.warning(f"SFTP : serveur {s.id} sauté, conteneur introuvable ou sans volume")
            continue
        volumes += mounts
        # 1000:1000 pour tous, comme les fichiers des images itzg : un autre UID ne
        # pourrait pas y écrire. C'est l'enfermement qui sépare les utilisateurs.
        users_args.append(f"mc_{s.id}:{s.sftp_password}:1000:1000:data")

    # Arrêter l'ancien conteneur SFTP
    _stop_sftp_container(client)

    if not users_args:
        logger.warning("Aucun serveur lisible, SFTP non créé")
        return {"status": "no_containers", "users": 0}

    try:
        # Télécharger l'image si nécessaire
        try:
            client.images.get(SFTP_IMAGE)
        except Exception:
            logger.info(f"Téléchargement de {SFTP_IMAGE}...")
            client.images.pull(SFTP_IMAGE)

        # Créer le conteneur SFTP
        container = client.containers.run(
            SFTP_IMAGE,
            command=" ".join(users_args),
            name=SFTP_CONTAINER_NAME,
            ports={"22/tcp": SFTP_PORT},
            volumes=volumes,
            detach=True,
            restart_policy={"Name": "unless-stopped"},
        )

        logger.info(f"Conteneur SFTP créé: {container.short_id} avec {len(users_args)} utilisateurs")
        return {"status": "running", "users": len(users_args), "container_id": container.short_id}

    except Exception as e:
        logger.error(f"Erreur création conteneur SFTP: {e}")
        return {"status": "error", "error": str(e), "users": 0}


def _stop_sftp_container(client):
    """Arrête et supprime le conteneur SFTP existant."""
    try:
        old = client.containers.get(SFTP_CONTAINER_NAME)
        old.remove(force=True)
        logger.info("Ancien conteneur SFTP supprimé")
    except Exception:
        pass  # Pas de conteneur existant


def get_sftp_status() -> dict:
    """Vérifie si le conteneur SFTP tourne."""
    try:
        import docker
        client = docker.from_env()
        container = client.containers.get(SFTP_CONTAINER_NAME)
        return {
            "running": container.status == "running",
            "status": container.status,
            "port": SFTP_PORT,
        }
    except Exception:
        return {"running": False, "status": "not_found", "port": SFTP_PORT}
