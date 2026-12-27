"""
Docker Manager — Contrôle les conteneurs Docker pour les serveurs de jeux.

Supporte tous les jeux définis dans games_config.py.
Chaque jeu a sa propre image Docker, ses ports et ses variables d'environnement.
"""

import copy
import logging
import os
import re
import secrets
import socket
from datetime import datetime
from typing import Optional

from backend.config import settings
from backend.game_server.games_config import get_game_config

logger = logging.getLogger(__name__)

_docker_client = None

# Secondes laissées au jeu pour enregistrer avant que Docker le tue : l'image itzg en
# demande jusqu'à 60 pour un gros monde. Rester sous les 100 s de Cloudflare.
_STOP_TIMEOUT = 90


def _get_docker_client():
    """Retourne le client Docker, en le créant si nécessaire."""
    global _docker_client
    if _docker_client is None:
        try:
            import docker
            _docker_client = docker.from_env()
            _docker_client.ping()
            logger.info("Connexion Docker établie")
        except Exception as e:
            logger.warning(f"Docker non disponible: {e}")
            _docker_client = None
    return _docker_client


def is_docker_available() -> bool:
    """Vérifie si Docker est installé et lancé."""
    client = _get_docker_client()
    if client is None:
        return False
    try:
        client.ping()
        return True
    except Exception:
        return False


def get_local_ip() -> str:
    """
    Détecte l'IP locale de la machine sur le réseau.
    C'est cette IP que les joueurs utiliseront pour se connecter.
    """
    try:
        # Astuce : on ouvre une connexion UDP vers une IP externe
        # pour trouver quelle interface réseau est utilisée
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def mc_server_ping(port: int) -> dict:
    """
    Ping un serveur Minecraft pour obtenir le nombre de joueurs.
    Utilise le protocole Server List Ping (SLP) de Minecraft.
    Retourne {"online": int, "max": int, "players": [str]} ou None si échec.
    """
    import struct
    import json

    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(3)
        s.connect(("localhost", port))

        # Handshake packet
        host = "localhost"
        data = b""
        data += b"\x00"  # packet id
        data += b"\x00"  # protocol version (doesn't matter for status)
        data += struct.pack(">b", len(host)) + host.encode("utf-8")
        data += struct.pack(">H", port)
        data += b"\x01"  # next state: status
        # Add length prefix
        s.send(struct.pack(">b", len(data)) + data)

        # Status request
        s.send(b"\x01\x00")

        # Read response
        def read_varint(sock):
            result = 0
            for i in range(5):
                byte = sock.recv(1)
                if not byte:
                    return 0
                val = byte[0]
                result |= (val & 0x7F) << (7 * i)
                if not (val & 0x80):
                    break
            return result

        _total_len = read_varint(s)
        _packet_id = read_varint(s)
        json_len = read_varint(s)

        json_data = b""
        while len(json_data) < json_len:
            chunk = s.recv(json_len - len(json_data))
            if not chunk:
                break
            json_data += chunk

        s.close()

        resp = json.loads(json_data.decode("utf-8"))
        players_info = resp.get("players", {})
        return {
            "online": players_info.get("online", 0),
            "max": players_info.get("max", 20),
            "players": [p.get("name", "") for p in players_info.get("sample", [])],
        }
    except Exception:
        return None


class ContainerNameConflict(RuntimeError):
    """Docker refuse le nom : un autre conteneur le porte déjà."""


# Une option = -XX:…, -X… ou -D…, sans espace, guillemet ni caractère de shell.
_JVM_FLAG = re.compile(r"-(?:XX:|X|D)[A-Za-z0-9_.:+=,/%-]+")
_JVM_FLAGS_MAX = 2000


def parse_jvm_flags(raw) -> list:
    """Découpe et valide une liste de flags JVM séparés par des espaces.

    Lève ValueError au premier élément qui n'est pas une option -X… / -D….
    """
    text = (raw or "").strip()
    if len(text) > _JVM_FLAGS_MAX:
        raise ValueError(f"Flags JVM trop longs (maximum {_JVM_FLAGS_MAX} caractères).")
    flags = text.split()
    for flag in flags:
        if not _JVM_FLAG.fullmatch(flag):
            raise ValueError(
                f"Flag JVM invalide : {flag[:60]!r}. Seules les options commençant par "
                "-X ou -D sont acceptées, sans guillemet ni caractère spécial."
            )
    return flags


def _memory_limit(memory_mb: int) -> int:
    """Limite du conteneur, en octets : la RAM choisie va au jeu (à Java), qui a besoin
    de 512 Mo de plus autour. Sans cette marge, Linux tue le serveur."""
    return (memory_mb + 512) * 1024 * 1024


def _settings_env(game_type: str, memory_mb: int, jvm_flags: str) -> dict:
    """Variables du conteneur qui portent la mémoire et les options Java choisies sur le
    site ; "" = aucune option. Docker les fige à la création du conteneur."""
    env = {}
    memory_env = get_game_config(game_type).get("memory_env")
    if memory_env and memory_mb:
        env[memory_env] = f"{memory_mb}M" if memory_mb % 1024 else f"{memory_mb // 1024}G"
    # La JVM veut les -XX avant les autres : l'image itzg a donc deux variables.
    if game_type == "minecraft":
        flags = parse_jvm_flags(jvm_flags)
        env["JVM_XX_OPTS"] = " ".join(f for f in flags if f.startswith("-XX:"))
        env["JVM_OPTS"] = " ".join(f for f in flags if not f.startswith("-XX:"))
    return env


def _container_env(container) -> dict:
    """Environnement d'un conteneur ; illisible lève une erreur, ce n'est pas « vide »."""
    config = container.attrs.get("Config")
    if not config:
        raise RuntimeError("réglages du conteneur illisibles")
    return dict(line.partition("=")[::2] for line in config.get("Env") or [])


def pending_settings(docker_id: str, game_type: str, memory_mb: int, jvm_flags: str,
                     restart: bool = True) -> dict:
    """Variables que ce démarrage doit changer, donc en recréant le conteneur ; {} si rien
    ne diffère. Sans ``restart``, {} aussi pour un serveur allumé : on ne le coupe pas."""
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    container = client.containers.get(docker_id)
    if not restart and container.status in ("running", "paused"):
        return {}
    current = _container_env(container)
    return {k: v for k, v in _settings_env(game_type, memory_mb, jvm_flags).items() if current.get(k, "") != v}


def _unique_container_name(game_type: str, name: str) -> str:
    """Nom lisible + suffixe aléatoire : deux serveurs homonymes ne se heurtent
    jamais. Le nom n'est qu'une étiquette, tout le reste du code passe par docker_id."""
    slug = re.sub(r"[^a-z0-9]+", "-", f"{game_type}-{name}".lower()).strip("-")
    return f"omen-{slug[:80]}-{secrets.token_hex(3)}"


def get_container_volumes(docker_id: str):
    """Montages d'un conteneur, au format ``volumes`` de docker-py.

    Permet de recréer un conteneur sur les MÊMES données : l'image déclare
    /data en volume anonyme, un conteneur neuf en recevrait un vide.
    Retourne None si le conteneur n'existe plus ; toute autre panne lève une
    RuntimeError (ne pas confondre « pas de données » et « illisible »).
    """
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        mounts = client.containers.get(docker_id).attrs.get("Mounts") or []
    except Exception as e:
        if getattr(e, "status_code", None) == 404:
            return None
        raise RuntimeError(f"Impossible de lire les volumes du serveur: {e}")
    volumes = []
    for mount in mounts:
        source = mount.get("Name") if mount.get("Type") == "volume" else mount.get("Source")
        if not source and mount.get("Type") != "tmpfs":
            # Volume sans nom : l'ignorer recréerait le serveur sur un monde vide.
            raise RuntimeError(f"Volume non identifiable sur {mount.get('Destination')} : rien n'a été modifié.")
        if source and mount.get("Destination"):
            volumes.append(f"{source}:{mount['Destination']}:{'rw' if mount.get('RW', True) else 'ro'}")
    return volumes


def replace_container(docker_id: str, create_new, save, *, stop_first: bool = False,
                      start_new: bool = False, want_running: bool = False) -> dict:
    """Remplace un conteneur sans jamais laisser le serveur sans conteneur.

    ``create_new()`` crée le remplaçant et retourne {"docker_id", "container_name", …}.
    ``save(nouveau)`` enregistre son numéro en base, ou lève une erreur.
    L'ancien n'est supprimé (volumes gardés) qu'une fois le nouveau créé, démarré
    si ``start_new`` et que l'ancien tournait, et enregistré. Au moindre échec avant :
    le nouveau est supprimé, l'ancien relancé s'il tournait, et l'erreur remonte.
    Après, plus de retour arrière : un ancien impossible à supprimer reste, arrêté.
    ``stop_first`` arrête l'ancien avant la création (état figé à copier).
    ``want_running`` : à la fin l'un des deux doit tourner, même si l'ancien était éteint.
    """
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        was_running = want_running or client.containers.get(docker_id).status in ("running", "restarting")
    except Exception as e:
        raise RuntimeError(f"Conteneur illisible: {e}")
    new = None
    try:
        if stop_first and was_running:
            stop_container(docker_id)
        new = create_new()
        if not stop_first and was_running:
            stop_container(docker_id)
        if start_new and was_running:
            start_container(new["docker_id"])
        save(new)
    except Exception:
        _rollback_replacement(client, docker_id, new, was_running)
        raise
    try:
        delete_container(docker_id)
    except RuntimeError:
        _keep_stopped(client, docker_id)
    return new


def _keep_stopped(client, docker_id: str):
    """Ancien conteneur impossible à supprimer : il reste, mais ne doit jamais repartir sur
    les données du nouveau. Ne lève pas."""
    try:
        old = client.containers.get(docker_id)
        old.stop(timeout=_STOP_TIMEOUT)
        # `unless-stopped` ne suffit pas s'il s'était éteint sans qu'on le demande
        old.update(restart_policy={"Name": "no"})
        logger.error(f"Ancien conteneur {docker_id[:12]} non supprimé : il reste, arrêté")
    except Exception as e:
        # 404 : réponse perdue mais suppression faite
        if getattr(e, "status_code", None) != 404:
            logger.error(f"Ancien conteneur {docker_id[:12]} non supprimé, à vérifier à la main : {e}")


def _rollback_replacement(client, docker_id: str, new, was_running: bool):
    """Retire le remplaçant et relance l'ancien. Ne lève pas : l'erreur d'origine prime."""
    if new:
        try:
            delete_container(new["docker_id"])
        except RuntimeError:
            logger.error(f"Conteneur orphelin après échec: {new['container_name']}")
            try:
                stop_container(new["docker_id"])
            except RuntimeError:
                # Peut-être encore actif : deux serveurs sur les mêmes données = corruption.
                logger.error(f"Ancien conteneur {docker_id[:12]} laissé arrêté par sécurité")
                return
    if was_running:
        try:
            if client.containers.get(docker_id).status != "running":
                start_container(docker_id)
        except Exception as e:
            logger.error(f"Impossible de relancer l'ancien conteneur {docker_id[:12]}: {e}")


def recreate_with_settings(docker_id: str, game_type: str, name: str, memory_mb: int, env: dict,
                           repository: str, save) -> dict:
    """Remplace un conteneur par sa copie, avec ces variables (cf. pending_settings) et la
    limite mémoire qui va avec, puis la démarre et l'enregistre (``save``, cf.
    replace_container). En cas d'échec, l'ancien est démarré."""
    def create_new():
        host = _get_docker_client().containers.get(docker_id).attrs.get("HostConfig") or {}
        return clone_container(docker_id, game_type, name, host.get("PortBindings") or {}, repository,
                               env=env, memory_mb=memory_mb)
    return replace_container(docker_id, create_new, save, stop_first=True, start_new=True, want_running=True)


def clone_container(docker_id: str, game_type: str, name: str, port_bindings: dict, repository: str,
                    env: dict = None, memory_mb: int = None) -> dict:
    """Crée (sans le démarrer) une copie d'un conteneur, sur d'autres ports, et au besoin
    avec d'autres variables (``env``) et une autre limite mémoire.

    Reprend la configuration telle que Docker la rend (env, commande, limites,
    redémarrage, labels, réseaux) et les MÊMES volumes ; l'état du système de
    fichiers hors volumes passe par une image ``commit``.
    """
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    old = client.containers.get(docker_id)
    volumes = get_container_volumes(docker_id)
    if volumes is None:
        raise RuntimeError("Conteneur introuvable")
    attrs = copy.deepcopy(old.attrs)
    config, host = attrs.get("Config") or {}, attrs.get("HostConfig") or {}

    # Docker donne l'id court comme hostname et alias par défaut : ne pas le figer.
    if config.get("Hostname") == docker_id[:12]:
        del config["Hostname"]
    config["ExposedPorts"] = {**(config.get("ExposedPorts") or {}), **{p: {} for p in port_bindings}}
    host["PortBindings"] = port_bindings
    if env:
        # Une option retirée reste, vide : absente, Docker la reprendrait de l'image `commit`
        config["Env"] = [line for line in config.get("Env") or [] if line.partition("=")[0] not in env]
        config["Env"] += [f"{k}={v}" for k, v in env.items()]
    if memory_mb:
        host["Memory"] = _memory_limit(memory_mb)
        host["MemorySwap"] = host["Memory"] * 2
    # Tous les montages passent par Binds ; seuls les tmpfs restent dans Mounts.
    host["Binds"] = volumes
    host["VolumesFrom"] = None
    host["Mounts"] = [m for m in host.get("Mounts") or [] if m.get("Type") == "tmpfs"]

    mode = host.get("NetworkMode") or "default"
    primary, others = {}, {}
    for net, settings_ in ((attrs.get("NetworkSettings") or {}).get("Networks") or {}).items():
        endpoint = {}
        aliases = [a for a in settings_.get("Aliases") or [] if a != docker_id[:12]]
        if aliases:
            endpoint["Aliases"] = aliases
        if settings_.get("IPAMConfig"):
            endpoint["IPAMConfig"] = settings_["IPAMConfig"]
        is_primary = mode in (net, settings_.get("NetworkID")) or (mode == "default" and net == "bridge")
        (primary if is_primary else others)[net] = endpoint
    config["HostConfig"] = host
    config["NetworkingConfig"] = {"EndpointsConfig": primary}

    container_name = _unique_container_name(game_type, name)
    image = new_id = None
    try:
        image = old.commit(repository=repository, tag="rebuild")
        config["Image"] = image.id
        new_id = client.api.create_container_from_config(config, container_name)["Id"]
        for net, endpoint in others.items():
            ipam = endpoint.get("IPAMConfig") or {}
            client.api.connect_container_to_network(
                new_id, net, aliases=endpoint.get("Aliases"),
                ipv4_address=ipam.get("IPv4Address"), ipv6_address=ipam.get("IPv6Address"),
            )
    except Exception as e:
        if new_id:
            try:
                delete_container(new_id)
            except RuntimeError:
                logger.error(f"Conteneur orphelin après échec: {container_name}")
        if image:
            try:
                client.images.remove(image.id)
            except Exception:
                logger.warning(f"Image temporaire non supprimée: {image.id}")
        raise RuntimeError(f"Impossible de recréer le conteneur: {e}")
    return {"docker_id": new_id, "container_name": container_name, "status": "created"}


def remove_anonymous_volumes(volumes: list) -> list:
    """Supprime les volumes anonymes de la liste ; retourne ceux qui restent.

    OmenServer ne crée que des volumes anonymes (ceux déclarés par l'image) :
    un volume nommé ou un dossier de l'hôte vient d'ailleurs, on n'y touche pas.
    Docker refuse de lui-même un volume encore monté par un autre conteneur.
    """
    client = _get_docker_client()
    kept = []
    for source in dict.fromkeys(v.split(":", 1)[0] for v in volumes):
        if source.startswith("/"):
            kept.append(source)
            continue
        try:
            volume = client.volumes.get(source)
            labels = volume.attrs.get("Labels") or {}
            if not re.fullmatch(r"[0-9a-f]{64}", source) and "com.docker.volume.anonymous" not in labels:
                kept.append(source)
                continue
            volume.remove()
            logger.info(f"Volume supprimé: {source}")
        except Exception as e:
            if getattr(e, "status_code", None) != 404:
                logger.warning(f"Volume {source} conservé: {e}")
                kept.append(source)
    return kept


def create_game_server(
    name: str,
    game_type: str = "minecraft",
    port: int = None,
    memory_mb: int = None,
    version: str = "LATEST",
    custom_image: str = None,
    server_type: str = "VANILLA",
    cf_page_url: str = None,
    cf_file_id: int = None,
    jvm_flags: str = "",
    volumes: list = None,
) -> dict:
    """
    Crée un conteneur Docker pour n'importe quel jeu supporté.

    Args:
        name:         Nom du serveur
        game_type:    Type de jeu (minecraft, ark, valheim, etc.)
        port:         Port du serveur (utilise le port par défaut du jeu si None)
        memory_mb:    RAM en Mo (utilise la valeur par défaut du jeu si None)
        version:      Version du jeu (si supporté par le jeu)
        custom_image: Image Docker personnalisée (pour game_type="custom")
        server_type:  Variante du serveur (VANILLA, PAPER, FORGE, FABRIC, etc.)
        cf_page_url:  URL CurseForge du modpack
        cf_file_id:   ID fichier CurseForge (version précise)
        jvm_flags:    Options JVM (Minecraft Java uniquement)
        volumes:      Volumes à réutiliser (cf. get_container_volumes)

    Ne supprime JAMAIS un conteneur existant ; un nom déjà pris lève
    ContainerNameConflict.
    """
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker n'est pas disponible. Lance Docker Desktop.")

    # Récupérer la config du jeu
    game_config = get_game_config(game_type)

    # Utiliser les valeurs par défaut du jeu si non spécifié
    if port is None:
        port = game_config["default_port"]
    if memory_mb is None:
        memory_mb = game_config["default_memory_mb"]

    # Image Docker à utiliser
    image_name = custom_image if (game_type == "custom" and custom_image) else game_config["image"]
    if not image_name:
        raise RuntimeError("Aucune image Docker spécifiée pour ce jeu")

    container_name = _unique_container_name(game_type, name)

    # Variables d'environnement du jeu
    env = dict(game_config.get("env", {}))

    # Support modpack CurseForge via AUTO_CURSEFORGE (priorité sur server_type)
    if cf_page_url and game_type == "minecraft":
        env["TYPE"] = "AUTO_CURSEFORGE"
        env["CF_API_KEY"] = os.environ.get("CURSEFORGE_API_KEY", "")
        env["CF_PAGE_URL"] = cf_page_url
        if cf_file_id:
            env["CF_FILE_ID"] = str(cf_file_id)
        logger.info(f"Modpack CurseForge: {cf_page_url} (file: {cf_file_id})")
    elif game_type == "minecraft" and server_type:
        # Mode normal : VANILLA, PAPER, FORGE, FABRIC, etc.
        env["TYPE"] = server_type.upper()

    # Ajouter la version si le jeu le supporte
    if game_config.get("version_env") and version:
        env[game_config["version_env"]] = version

    # Ajouter la mémoire et les options Java si le jeu les supporte
    env.update({k: v for k, v in _settings_env(game_type, memory_mb, jvm_flags).items() if v})

    # Configuration des ports
    protocol = game_config.get("port_protocol", "tcp")
    ports_config = {f"{game_config['default_port']}/{protocol}": port}

    # Ajouter les ports supplémentaires (ARK, Valheim en ont besoin)
    extra_ports = game_config.get("extra_ports", {})
    ports_config.update(extra_ports)

    try:
        # Télécharger l'image Docker si elle n'existe pas
        try:
            client.images.get(image_name)
            logger.info(f"Image {image_name} déjà présente")
        except Exception:
            logger.info(f"Téléchargement de {image_name}... (peut prendre quelques minutes)")
            client.images.pull(image_name)
            logger.info(f"Image {image_name} téléchargée")

        container = client.containers.create(
            image=image_name,
            name=container_name,
            ports=ports_config,
            environment=env,
            volumes=volumes or [],
            mem_limit=_memory_limit(memory_mb),
            detach=True,
            restart_policy={"Name": "unless-stopped"},
        )

        logger.info(f"Conteneur créé: {container_name} (ID: {container.short_id})")
        return {
            "docker_id": container.id,
            "container_name": container_name,
            "status": "created",
        }

    except Exception as e:
        logger.error(f"Erreur création conteneur: {e}")
        if getattr(e, "status_code", None) == 409:
            raise ContainerNameConflict(
                f"Un conteneur nommé '{container_name}' existe déjà. Rien n'a été supprimé : réessaie."
            )
        raise RuntimeError(f"Impossible de créer le serveur: {e}")


def start_container(docker_id: str) -> bool:
    """Démarre un conteneur Docker existant."""
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        container = client.containers.get(docker_id)
        container.start()
        logger.info(f"Conteneur démarré: {container.short_id}")
        return True
    except Exception as e:
        logger.error(f"Erreur démarrage: {e}")
        raise RuntimeError(f"Impossible de démarrer: {e}")


def stop_container(docker_id: str) -> bool:
    """Arrête un conteneur Docker proprement."""
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        container = client.containers.get(docker_id)
        container.stop(timeout=_STOP_TIMEOUT)
        logger.info(f"Conteneur arrêté: {container.short_id}")
        return True
    except Exception as e:
        logger.error(f"Erreur arrêt: {e}")
        raise RuntimeError(f"Impossible d'arrêter: {e}")


def get_container_status(docker_id: str) -> dict:
    """Retourne le statut détaillé d'un conteneur : "not_found" seulement si Docker
    affirme qu'il n'existe pas, "unknown" si Docker n'a pas pu répondre."""
    client = _get_docker_client()
    if not client:
        return {"status": "unknown", "docker_available": False}
    try:
        container = client.containers.get(docker_id)
        status_info = {
            "status": container.status,
            "docker_available": True,
        }
        if container.status == "running":
            try:
                stats = container.stats(stream=False)
                mem_usage = stats.get("memory_stats", {}).get("usage", 0)
                mem_limit = stats.get("memory_stats", {}).get("limit", 0)
                status_info["memory_usage_mb"] = round(mem_usage / (1024 ** 2), 1)
                status_info["memory_limit_mb"] = round(mem_limit / (1024 ** 2), 1)
            except Exception:
                pass
        return status_info
    except Exception as e:
        if getattr(e, "status_code", None) != 404:
            logger.warning(f"État du conteneur illisible: {e}")
            return {"status": "unknown", "docker_available": False}
        logger.warning(f"Conteneur introuvable: {e}")
        return {"status": "not_found", "docker_available": True}


def get_container_logs(docker_id: str, tail: int = 100) -> str:
    """Retourne les dernières lignes de logs du conteneur."""
    client = _get_docker_client()
    if not client:
        return "Docker non disponible"
    try:
        container = client.containers.get(docker_id)
        logs = container.logs(tail=tail, timestamps=False).decode("utf-8", errors="replace")
        return logs
    except Exception as e:
        return f"Erreur lecture logs: {e}"


def delete_container(docker_id: str) -> bool:
    """Supprime un conteneur Docker (l'arrête d'abord si nécessaire). Déjà absent =
    déjà fait. Ses volumes restent : le journal garde leur nom, seul moyen de les
    retrouver ensuite."""
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        container = client.containers.get(docker_id)
        volumes = [m.get("Name") or m.get("Source") or "?" for m in container.attrs.get("Mounts") or []]
        container.remove(force=True)
        logger.info(f"Conteneur supprimé: {container.short_id} (volumes gardés: {', '.join(volumes) or 'aucun'})")
        return True
    except Exception as e:
        if getattr(e, "status_code", None) == 404:
            return True
        logger.error(f"Erreur suppression: {e}")
        raise RuntimeError(f"Impossible de supprimer: {e}")


def set_aside_database(server_id: int) -> Optional[str]:
    """Met de côté la base MySQL d'un serveur supprimé : arrêtée, données gardées,
    sous un nom que le prochain serveur de même numéro ne trouvera pas."""
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        database = client.containers.get(f"omen-mysql-{server_id}")
        name = f"omen-mysql-supprime-{server_id}-{datetime.now():%Y%m%d-%H%M%S}"
        database.rename(name)
        database.stop(timeout=30)
        logger.info(f"Base MySQL du serveur #{server_id} mise de côté: {name}")
        return name
    except Exception as e:
        if getattr(e, "status_code", None) == 404:
            return None
        raise RuntimeError(f"Impossible de mettre de côté la base de données: {e}")


def update_container_resources(docker_id: str, game_type: str, memory_mb: int, cpu_percent: int) -> dict:
    """
    Met à jour les limites (RAM + CPU) d'un conteneur Docker. La mémoire que Java
    demande ne change qu'à la recréation du conteneur : d'ici là, la limite ne descend pas.

    Args:
        docker_id:    ID du conteneur Docker
        game_type:    Type de jeu
        memory_mb:    RAM en Mo (ex: 2048 = 2 Go)
        cpu_percent:  % CPU (100 = 1 cœur, 200 = 2 cœurs)

    Docker utilise:
        - mem_limit: limite RAM en bytes
        - nano_cpus: CPU en nano-CPUs (1 cœur = 1_000_000_000)
    """
    client = _get_docker_client()
    if not client:
        raise RuntimeError("Docker non disponible")
    try:
        container = client.containers.get(docker_id)

        # Convertir en unités Docker
        mem_bytes = _memory_limit(memory_mb)
        if get_game_config(game_type).get("memory_env") in pending_settings(docker_id, game_type, memory_mb, ""):
            current = container.attrs["HostConfig"]["Memory"]
            mem_bytes = max(mem_bytes, current) if current else None  # 0 = sans limite
        # cpu_period = 100000 µs (par défaut), cpu_quota = période * (percent / 100)
        cpu_period = 100000
        cpu_quota = int(cpu_period * cpu_percent / 100)

        limits = {"cpu_period": cpu_period, "cpu_quota": cpu_quota}
        if mem_bytes:
            limits.update(mem_limit=mem_bytes, memswap_limit=mem_bytes * 2)  # Swap = 2x la RAM
        container.update(**limits)

        logger.info(f"Ressources mises à jour: {container.short_id} → {memory_mb}Mo RAM, {cpu_percent}% CPU")
        return {
            "memory_mb": memory_mb,
            "cpu_percent": cpu_percent,
        }
    except Exception as e:
        logger.error(f"Erreur mise à jour ressources: {e}")
        raise RuntimeError(f"Impossible de modifier les ressources: {e}")
