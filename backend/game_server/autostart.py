"""Démarre les serveurs de jeux, avec les réglages enregistrés sur le site.

`start_server` sert à tout ce qui démarre ou redémarre un serveur. `start_wanted_servers`
remet en route ceux que leur propriétaire veut allumés (GameServer.desired_status) : au
démarrage du site, et quand l'extinction de l'Omen échoue après avoir tout arrêté.
"""

import logging
import threading
from collections import defaultdict
from typing import Optional

from backend.activity.router import log_activity
from backend.game_server import backup_manager, docker_manager
from backend.game_server.models import GameServer

logger = logging.getLogger("omenserver")

# Un démarrage à la fois par serveur : deux copies ne doivent pas tourner sur le même monde
_starting = defaultdict(threading.Lock)


def save_container(server: GameServer, db, **fields):
    """Le `save` de docker_manager.replace_container : enregistre le nouveau conteneur, et
    `fields` avec lui. Si la base refuse, le serveur garde partout son ancien numéro."""
    def save(new: dict):
        try:
            for field, value in {"docker_id": new["docker_id"], **fields}.items():
                setattr(server, field, value)
            db.commit()
        except Exception as e:
            db.rollback()
            logger.error(f"Nouveau conteneur {new['docker_id'][:12]} non enregistré : {e}")
            raise RuntimeError("La base de données est occupée, réessaie dans un instant") from e
    return save


def start_server(server: GameServer, db, *, restart: bool = False) -> Optional[str]:
    """Démarre (ou redémarre) un serveur avec la mémoire et les options Java de la base. Si
    elles ont changé, son conteneur est recréé sur les mêmes données et `docker_id` enregistré.

    Si c'est impossible, il démarre avec ses anciens réglages et la raison est rendue.
    Lève RuntimeError s'il ne démarre pas du tout.
    """
    with _starting[server.id]:
        db.refresh(server, ["docker_id", "memory_mb", "jvm_flags"])
        old, failure, replacing = server.docker_id, None, False
        try:
            env = docker_manager.pending_settings(
                old, server.game_type, server.memory_mb, server.jvm_flags, restart)
            if env:
                # Une sauvegarde lit peut-être ce conteneur
                with backup_manager.exclusive(server.id, "mise à jour des réglages"):
                    replacing = True
                    docker_manager.recreate_with_settings(
                        old, server.game_type, server.name, server.memory_mb, env,
                        repository=f"omen-temp-{server.id}", save=save_container(server, db))
                logger.info(f"Réglages appliqués à {server.name} : {', '.join(env)}")
                return None
        except Exception as e:
            if replacing and docker_manager.get_container_status(old)["status"] != "running":
                raise RuntimeError(f"Impossible de démarrer avec les nouveaux réglages : {e}") from e
            failure = e
        if not replacing:
            if restart:
                docker_manager.stop_container(old)
            docker_manager.start_container(old)
        if failure is None:
            return None
        notice = f"Démarré avec ses anciens réglages de mémoire et de Java : {failure}"
        logger.warning(f"{server.name} : {notice}")
        log_activity(server.id, "OmenServer", "Erreur", notice, db=db)
        return notice


def start_wanted_servers(db) -> bool:
    """Démarre les serveurs voulus allumés, laisse les autres éteints, et note l'état
    observé. Faux si Docker ne répond pas."""
    servers = db.query(GameServer).filter(GameServer.docker_id != None).all()  # noqa: E711
    if not servers:
        return True
    import docker
    try:
        # Sonde courte : un démon figé ferait attendre 60 s par appel, tout
        # le délai que l'auto-deploy laisse au site pour répondre.
        docker.from_env(timeout=10).ping()
        client = docker.from_env()
    except Exception as e:
        logger.warning(f"🐳 Docker non disponible, serveurs non rallumés: {e}")
        return False

    # Posé à la fin : un rollback dans start_server effacerait l'état des serveurs déjà vus
    seen = {}
    started = 0
    for srv in servers:
        try:
            container = client.containers.get(srv.docker_id)
            if container.status == "running":
                seen[srv] = "running"
            elif container.status in ("exited", "created", "paused"):
                seen[srv] = "stopped"
                refusal = backup_manager.restore_refusal(srv.id)
                if refusal:
                    # Il réécrirait un monde à moitié remplacé
                    logger.warning(f"⚠️ {srv.name} laissé éteint : {refusal}")
                elif srv.wanted_on:
                    start_server(srv, db)
                    seen[srv] = "running"
                    started += 1
                    logger.info(f"🚀 Auto-restart: {srv.name} ({container.status} → running)")
                else:
                    logger.info(f"💤 {srv.name} laissé éteint (arrêt volontaire respecté)")
            else:
                # État passager (restarting, dead, etc.)
                logger.warning(f"⚠️ {srv.name} en état: {container.status}")
        except Exception as e:
            # Seul un 404 dit « disparu » ; une panne passagère se retente au prochain démarrage
            if getattr(e, "status_code", None) == 404:
                seen[srv] = "error"
            logger.warning(f"❌ Auto-restart échoué: {srv.name} → {e}")

    for srv, status in seen.items():
        srv.status = status
    db.commit()
    logger.info(f"🎮 {len(servers)} serveur(s) de jeu vérifié(s), {started} rallumé(s)")
    return True
