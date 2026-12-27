"""Authentification des WebSocket du site par PREMIER MESSAGE.

Pourquoi : un JWT passé en ``?token=...`` finit dans les journaux d'accès
(Cloudflare, uvicorn). Le navigateur ne permet pas de poser un en-tête
``Authorization`` sur un WebSocket, donc le jeton voyage dans le premier
message applicatif, une fois la connexion ouverte (même modèle que
``backend/bots/paper_ws.py``).

Contrat :

* le serveur ACCEPTE la connexion, puis attend un premier message JSON
  ``{"type": "auth", "token": "<jwt>"}`` pendant ``WS_AUTH_TIMEOUT_S`` secondes ;
* jeton absent, invalide, expiré, compte inconnu, message illisible ou délai
  dépassé → ``close(1008)`` et ``None`` ;
* un ``?token=`` dans l'URL est ignoré : seul le premier message compte.

Le helper ne décide pas des DROITS (rôle, accès à un serveur, job en attente) :
c'est le travail de ``resolve``, fourni par chaque endpoint.

Une connexion peut rester ouverte des jours : l'endpoint doit revérifier ses droits
en cours de route (``close_when_revoked``).
"""
import asyncio
import json
import logging
from typing import Any, Callable, Optional

from fastapi import WebSocket

logger = logging.getLogger("omenserver")

WS_AUTH_TIMEOUT_S = 10.0     # surchargeable en test
WS_RECHECK_S = 30.0          # idem : rythme de ``close_when_revoked``
WS_RECHECK_FAILURES = 3      # lectures ratées de suite avant de fermer quand même
CLOSE_POLICY = 1008          # « policy violation »


def read_user_from_token(token: Any) -> Optional[Any]:
    """JWT -> ``User`` (même validation que ``get_current_user`` : signature,
    expiration, ``sub`` présent, compte existant, version du jeton), ou ``None``.
    Lève si la base ne répond pas : « pas pu lire » n'est pas « non »."""
    raw = str(token or "").strip()
    if not raw:
        return None
    from backend.auth.utils import decode_token, token_is_current
    from backend.auth.models import User
    from backend.database import SessionLocal
    payload = decode_token(raw)
    if not isinstance(payload, dict):
        return None
    username = payload.get("sub")
    if not username:
        return None
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.username == username).first()
        if user is None or not token_is_current(payload, user.token_version):
            return None
        return user
    finally:
        db.close()


def user_from_token(token: Any) -> Optional[Any]:
    """``read_user_from_token`` qui ne lève jamais : dans le doute, ``None`` (refus)."""
    try:
        return read_user_from_token(token)
    except Exception:            # noqa: BLE001 — refus sûr
        return None


async def _close(websocket: WebSocket, code: int, reason: str) -> None:
    try:
        await websocket.close(code=code, reason=reason)
    except Exception:            # noqa: BLE001 — socket déjà parti
        pass


def close_when_revoked(websocket: WebSocket, still_allowed: Callable[[], Any],
                       code: int = CLOSE_POLICY) -> asyncio.Task:
    """Ferme la connexion dès que ``still_allowed()`` répond non : compte supprimé,
    session révoquée, rôle ou partage retiré.

    Si elle LÈVE (base occupée), on ne sait pas : relue au tour suivant, et la
    connexion n'est fermée qu'après ``WS_RECHECK_FAILURES`` échecs de suite.
    Elle peut être bloquante (SQL). L'endpoint annule la tâche rendue quand la
    connexion se termine."""
    async def _watch() -> None:
        failures = 0
        while True:
            await asyncio.sleep(WS_RECHECK_S)
            try:
                allowed = await asyncio.to_thread(still_allowed)
                failures = 0
            except Exception as e:   # noqa: BLE001 — pas pu lire
                failures += 1
                logger.warning("WebSocket : droits illisibles (%d/%d) : %s",
                               failures, WS_RECHECK_FAILURES, e)
                allowed = failures < WS_RECHECK_FAILURES
            if not allowed:
                await _close(websocket, code, "accès retiré")
                return
    return asyncio.create_task(_watch())


def _token_from_message(message: Any) -> Optional[str]:
    """Extrait le jeton d'une trame ASGI ``websocket.receive``."""
    if not isinstance(message, dict):
        return None
    text = message.get("text")
    if text is None and message.get("bytes") is not None:
        try:
            text = message["bytes"].decode("utf-8")
        except Exception:        # noqa: BLE001
            return None
    if not isinstance(text, str):
        return None
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    if data.get("type", "auth") != "auth":
        return None
    token = data.get("token")
    return token if isinstance(token, str) and token else None


async def ws_authenticate(
    websocket: WebSocket,
    resolve: Optional[Callable[[str], Any]] = None,
    *,
    label: str = "ws",
    timeout: Optional[float] = None,
) -> Optional[Any]:
    """Accepte la connexion et authentifie le client.

    ``resolve(token)`` renvoie l'objet autorisé (utilisateur, nom…) ou un
    falsy pour refuser ; par défaut ``user_from_token``. Retourne cet objet, ou
    ``None`` après avoir fermé la connexion en 1008.
    """
    if resolve is None:
        resolve = user_from_token
    await websocket.accept()

    wait = WS_AUTH_TIMEOUT_S if timeout is None else timeout
    try:
        message = await asyncio.wait_for(websocket.receive(), timeout=wait)
    except asyncio.TimeoutError:
        await _close(websocket, CLOSE_POLICY, "auth timeout")
        return None
    except Exception:            # noqa: BLE001 — socket cassé
        await _close(websocket, CLOSE_POLICY, "auth invalide")
        return None
    if message.get("type") == "websocket.disconnect":
        return None
    token = _token_from_message(message)

    if not token:
        await _close(websocket, CLOSE_POLICY, "auth requise")
        return None
    try:
        who = resolve(token)
    except Exception:            # noqa: BLE001 — refus sûr
        who = None
    if not who:
        # Ne JAMAIS journaliser le jeton lui-même.
        logger.info("[%s] WebSocket refusé : jeton invalide", label)
        await _close(websocket, CLOSE_POLICY, "jeton invalide")
        return None
    # Une connexion peut durer des jours : l'endpoint s'en sert pour revérifier que
    # ce jeton vaut toujours. Ne JAMAIS le journaliser.
    websocket.state.auth_token = token
    return who
