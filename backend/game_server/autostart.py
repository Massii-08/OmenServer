"""Remet en route les serveurs que leur propriétaire veut allumés (GameServer.desired_status).

Appelé au démarrage du site, et quand l'extinction de l'Omen échoue après avoir tout arrêté.
"""

import logging

from backend.game_server import backup_manager
from backend.game_server.models import GameServer

logger = logging.getLogger("omenserver")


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

    started = 0
    for srv in servers:
        try:
            container = client.containers.get(srv.docker_id)
            if container.status == "running":
                srv.status = "running"
            elif container.status in ("exited", "created", "paused"):
                srv.status = "stopped"
                refusal = backup_manager.restore_refusal(srv.id)
                if refusal:
                    # Il réécrirait un monde à moitié remplacé
                    logger.warning(f"⚠️ {srv.name} laissé éteint : {refusal}")
                elif srv.wanted_on:
                    container.start()
                    srv.status = "running"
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
                srv.status = "error"
            logger.warning(f"❌ Auto-restart échoué: {srv.name} → {e}")

    db.commit()
    logger.info(f"🎮 {len(servers)} serveur(s) de jeu vérifié(s), {started} rallumé(s)")
    return True
