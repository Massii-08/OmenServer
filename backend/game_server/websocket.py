"""
WebSocket Console — Streaming de logs Docker en temps réel.

Permet de voir la console d'un serveur de jeu en direct
et d'envoyer des commandes (ex: /say Hello dans Minecraft).

Endpoint: ws://localhost:8000/ws/servers/{server_id}/console
          puis premier message {"type": "auth", "token": "<jwt>"}
"""

import asyncio
import logging
import threading
from typing import Optional
from queue import Queue, Empty

from fastapi import WebSocket, WebSocketDisconnect, APIRouter
from sqlalchemy.orm import Session

from backend.database import SessionLocal
from backend.auth.models import User
from backend.auth.ws_auth import close_when_revoked, read_user_from_token, ws_authenticate
from backend.game_server.models import GameServer

logger = logging.getLogger(__name__)

router = APIRouter()


def get_user_from_token(token: str) -> Optional[User]:
    """Vérifie le token JWT et retourne l'utilisateur. Lève si la base ne répond pas."""
    return read_user_from_token(token)


def get_server(server_id: int) -> Optional[GameServer]:
    """Récupère un serveur depuis la DB."""
    db = SessionLocal()
    server = db.query(GameServer).filter(GameServer.id == server_id).first()
    db.close()
    return server


def _stream_logs_thread(container, log_queue: Queue, stop_event: threading.Event):
    """Thread bloquant qui lit les logs Docker et les met dans une queue."""
    try:
        log_stream = container.logs(
            stream=True,
            follow=True,
            tail=0,
            timestamps=False,
        )
        for chunk in log_stream:
            if stop_event.is_set():
                break
            line = chunk.decode("utf-8", errors="replace").rstrip()
            if line:
                log_queue.put(line)
    except Exception as e:
        if not stop_event.is_set():
            log_queue.put(f"__ERROR__:Stream interrompu: {e}")


def _open_container(docker_id: str):
    """Bloquant : ouvre le client Docker et récupère le conteneur."""
    import docker
    return docker.from_env().containers.get(docker_id)


def _run_rcon(container, cmd: str):
    """Bloquant : envoie ``cmd`` via rcon-cli. Retourne (état, sortie) ; la sortie
    est None si le conteneur ne tourne pas (restarting/paused…)."""
    container.reload()
    if container.status != "running":
        return container.status, None
    # En liste : une chaîne serait redécoupée comme par un shell (apostrophe refusée,
    # guillemets d'un tellraw mangés).
    result = container.exec_run(["rcon-cli", cmd], detach=False)
    output = result.output.decode("utf-8", errors="replace").strip() if result.output else ""
    return container.status, output


@router.websocket("/ws/servers/{server_id}/console")
async def console_websocket(
    websocket: WebSocket,
    server_id: int,
):
    """
    WebSocket pour la console live d'un serveur.

    - Authentification par PREMIER MESSAGE ``{"type":"auth","token":...}``
      (``backend/auth/ws_auth.py``), jamais dans l'URL
    - Envoie les logs Docker en temps réel au client
    - Reçoit les commandes du client et les envoie au conteneur
    - Se déconnecte proprement si le conteneur s'arrête
    """
    # 1. Authentification (refus → close 1008). Lookup de get_user_from_token
    #    à l'appel : les tests le surchargent.
    user = await ws_authenticate(websocket, lambda t: get_user_from_token(t),
                                 label="console")
    if not user:
        return

    # 2. Vérifier que le serveur existe
    server = get_server(server_id)
    if not server or not server.docker_id:
        await websocket.send_json({"type": "error", "message": "Serveur non trouvé"})
        await websocket.close(code=4004, reason="Serveur non trouvé")
        return

    # 3. RBAC : vérifier que l'utilisateur a accès à ce serveur.
    #    - Connexion (lecture des logs) : view_only suffit.
    #    - Envoi de commandes RCON (op/ban/stop...) : exige `manage` (vérifié
    #      plus bas, à chaque commande). Une console en lecture seule ne doit PAS
    #      permettre d'exécuter des commandes admin de jeu.
    from backend.auth.access_control import can_access_resource

    def _allowed(min_level: str) -> bool:
        """Relu à chaque fois : le compte, sa session ou le partage ont pu changer
        depuis l'ouverture. Lève si la base ne répond pas."""
        who = get_user_from_token(websocket.state.auth_token)
        db_check = SessionLocal()
        try:
            return bool(who) and can_access_resource(who, "server", server_id, db_check,
                                                     min_level=min_level)
        finally:
            db_check.close()

    async def _surely_allowed(min_level: str) -> bool:
        """Pour ouvrir ou envoyer une commande : dans le doute, non."""
        try:
            return await asyncio.to_thread(_allowed, min_level)
        except Exception as e:
            logger.warning(f"Console WS : droits illisibles: {e}")
            return False

    if not await _surely_allowed("view_only"):
        await websocket.send_json({"type": "error", "message": "Accès refusé à ce serveur"})
        await websocket.close(code=4003, reason="Accès refusé")
        return

    logger.info(f"Console WS connectée: {user.username} → serveur {server.name}")

    # 4. Récupérer le conteneur Docker
    try:
        container = await asyncio.to_thread(_open_container, server.docker_id)
    except Exception as e:
        await websocket.send_json({
            "type": "error",
            "message": f"Impossible d'accéder au conteneur: {e}"
        })
        await websocket.close()
        return

    # 5. Envoyer les dernières lignes de logs existantes
    try:
        raw_logs = await asyncio.to_thread(container.logs, tail=50, timestamps=False)
        existing_logs = raw_logs.decode("utf-8", errors="replace")
        if existing_logs.strip():
            for line in existing_logs.strip().split("\n"):
                await websocket.send_json({"type": "log", "data": line})
    except Exception:
        pass

    # 6. Streaming en temps réel via thread + queue
    log_queue = Queue()
    stop_event = threading.Event()

    # Lancer le thread de streaming
    log_thread = threading.Thread(
        target=_stream_logs_thread,
        args=(container, log_queue, stop_event),
        daemon=True,
    )
    log_thread.start()

    async def forward_logs():
        """Lit la queue et envoie les logs au WebSocket."""
        while not stop_event.is_set():
            try:
                line = log_queue.get_nowait()
                if line.startswith("__ERROR__:"):
                    await websocket.send_json({
                        "type": "error",
                        "message": line.replace("__ERROR__:", "")
                    })
                else:
                    await websocket.send_json({"type": "log", "data": line})
            except Empty:
                await asyncio.sleep(0.1)

    async def receive_commands():
        """Reçoit les commandes du client et les envoie au conteneur."""
        try:
            while True:
                data = await websocket.receive_json()
                if data.get("type") == "command":
                    cmd = data.get("data", "").strip()
                    if cmd:
                        # SECURITE : envoyer une commande RCON (op/ban/stop...) exige
                        # le niveau `manage`. Une console en view_only/start ne peut
                        # QUE lire les logs, pas exécuter des commandes admin de jeu.
                        if not await _surely_allowed("manage"):
                            await websocket.send_json({
                                "type": "error",
                                "message": "Accès en lecture seule : envoi de commandes interdit (niveau 'manage' requis)."
                            })
                            continue
                        try:
                            # Docker + RCON sont bloquants : hors de la boucle asyncio,
                            # sinon une commande lente gèle tout le site.
                            state, output = await asyncio.to_thread(_run_rcon, container, cmd)
                            if output is None:
                                await websocket.send_json({
                                    "type": "error",
                                    "message": f"Le conteneur n'est pas prêt (état: {state}). Attends qu'il soit running."
                                })
                                continue
                            if output:
                                await websocket.send_json({
                                    "type": "info",
                                    "data": f"[RCON] {output}"
                                })
                            else:
                                await websocket.send_json({
                                    "type": "info",
                                    "data": f"→ Commande envoyée: {cmd}"
                                })
                        except Exception as e:
                            await websocket.send_json({
                                "type": "error",
                                "message": f"Erreur commande: {e}"
                            })
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            stop_event.set()

    async def heartbeat():
        """Envoie un ping toutes les 30s pour garder le WebSocket ouvert (Cloudflare Tunnel timeout)."""
        while not stop_event.is_set():
            try:
                await asyncio.sleep(30)
                if not stop_event.is_set():
                    await websocket.send_json({"type": "ping"})
            except Exception:
                break

    # 7. Lancer les tâches en parallèle ; la dernière ferme la console si l'accès est retiré
    try:
        log_task = asyncio.create_task(forward_logs())
        ping_task = asyncio.create_task(heartbeat())
        watch_task = close_when_revoked(websocket, lambda: _allowed("view_only"), code=4003)
        await receive_commands()
    except Exception as e:
        logger.warning(f"Console WS fermée: {e}")
    finally:
        stop_event.set()
        log_task.cancel()
        ping_task.cancel()
        watch_task.cancel()
        logger.info(f"Console WS déconnectée: {user.username} → serveur {server.name}")
