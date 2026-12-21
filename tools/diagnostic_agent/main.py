"""
Diagnostic Agent — version intégrée au hub OmenServer.

Différences vs la version standalone (`bot problème/agent/`) :
  - Le `client_id` n'est plus arbitraire ; c'est le USERNAME OmenServer
  - L'URL WS pointe sur `/ws/sysdoc/agent/{username}/{machine}`
  - L'agent s'authentifie dans son PREMIER MESSAGE, jamais dans l'URL

Config via variables d'environnement (ou `.env`, écrit par configure.py) :
  OMEN_AGENT_USERNAME  → username OmenServer (ex: "massii_08")
  OMEN_HUB_URL         → ws://localhost:8000/ws/sysdoc  ou  wss://omenserver.org/ws/sysdoc
  OMEN_AGENT_MACHINE   → nom de ce PC, celui pour lequel le jeton a été créé
  OMEN_AGENT_TOKEN     → jeton de ce PC (OmenServer > Diagnostic > Ajouter un PC)
  OMEN_JWT_SECRET      → DÉPRÉCIÉ (clé du hub) : utilisé seulement sans jeton
"""

import asyncio
import websockets
import json
import os
import re
import socket
import sys
import time
from urllib.parse import quote

from modules.ram_detective import analyze_ram
from modules.process_manager import get_suspensible_processes, suspend_process, resume_process, bulk_suspend
from modules.actions import list_actions, run_action

def _load_local_dotenv():
    """
    Charge un fichier .env situé à côté de main.py s'il existe.
    Pratique sur Windows : pas besoin de set des env vars système permanents,
    juste un fichier `.env` à côté de l'exécutable.
    """
    from pathlib import Path
    env_file = Path(__file__).resolve().parent / ".env"
    if not env_file.exists():
        return
    try:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            # Ne pas écraser une env var déjà définie explicitement (priorité shell)
            if key and key not in os.environ:
                os.environ[key] = value
        print(f"[Agent] Config chargée depuis {env_file}")
    except Exception as e:
        print(f"[Agent] Lecture {env_file} échouée : {e}")


# Charge .env LOCAL avant de lire les env vars (cf. setup_windows.bat)
_load_local_dotenv()

# Configuration
USERNAME = os.environ.get("OMEN_AGENT_USERNAME") or os.environ.get("OMEN_AGENT_ID", "pc-test-1")
# Base de l'URL WS (sans le segment "agent/viewer" ni l'username).
# L'agent connecte sur /ws/sysdoc/agent/{username}.
SERVER_URL = os.environ.get("OMEN_HUB_URL", "ws://localhost:8000/ws/sysdoc")
AGENT_TOKEN = "".join(os.environ.get("OMEN_AGENT_TOKEN", "").split())
JWT_SECRET = os.environ.get("OMEN_JWT_SECRET", "")   # déprécié


def _load_secret_from_hub_env() -> str:
    """
    DÉPRÉCIÉ, comme OMEN_JWT_SECRET. En dev local, l'agent tourne dans tools/diagnostic_agent/ — donc le `.env`
    du hub est à `../../.env`. Si OMEN_JWT_SECRET n'est pas défini explicitement,
    on tente de le charger depuis ce fichier. En prod (agent installé sur un autre
    PC), OMEN_JWT_SECRET DOIT être passé en env var et ce fallback ne match pas.
    """
    from pathlib import Path
    candidates = [
        Path(__file__).resolve().parent.parent.parent / ".env",  # tools/diagnostic_agent/../../.env
        Path.home() / "omenserver" / ".env",                     # install prod possible
    ]
    for p in candidates:
        if not p.exists():
            continue
        try:
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line.startswith("SECRET_KEY="):
                    val = line.split("=", 1)[1].strip().strip('"').strip("'")
                    print(f"[Agent] SECRET_KEY chargé depuis {p}")
                    return val
        except Exception as e:
            print(f"[Agent] Lecture {p} échouée : {e}")
    return ""


if not AGENT_TOKEN and not JWT_SECRET:
    JWT_SECRET = _load_secret_from_hub_env()

# Renommée pour cohérence interne, l'ancien nom existe encore pour rétrocompat
CLIENT_ID = USERNAME

# Machine ID — distingue les multiples PCs du même user (Mac + Windows + ...).
# Default = hostname système (ex: MacBook-Air-de-Stefano). Override via env var
# OMEN_AGENT_MACHINE (utile si tu veux des noms plus lisibles, ex: "gaming-pc").
_raw_machine = os.environ.get("OMEN_AGENT_MACHINE") or socket.gethostname()
# Sanitize pour URL : remplace tout ce qui n'est pas alphanumérique/tiret/underscore par "-"
MACHINE = re.sub(r"[^a-zA-Z0-9_-]", "-", _raw_machine).strip("-") or "unknown"


# Dernier code de fermeture WS vu par `listen_commands_loop` (lu par `main` pour temporiser).
# 1008 = jeton refusé par le hub → inutile de marteler à 1 tentative/seconde.
_last_close = {"code": None}


def generate_agent_token():
    """
    DÉPRÉCIÉ (agents sans OMEN_AGENT_TOKEN) : génère un JWT compatible avec OmenServer (sub=username, exp=+24h, HS256).
    Le hub décode via `python-jose` mais PyJWT et python-jose sont interoperables.

    ⚠️ À RE-FRAPPER À CHAQUE RECONNEXION (cf. `main`). Frappé une seule fois au
    démarrage, le jeton expirait au bout de 24h et l'agent rejouait indéfiniment le
    même jeton mort : le hub fermait en 1008 et l'agent retentait toutes les secondes
    (60 connexions/minute mesurées sur l'Omen le 2026-07-26, boucle infinie visible
    comme une pastille machine qui clignote dans le module Diagnostic).
    """
    import jwt
    payload = {
        "sub": USERNAME,
        "exp": int(time.time()) + 24 * 3600,  # 24h d'expiration
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def agent_url():
    return f"{SERVER_URL}/agent/{quote(USERNAME, safe='')}/{MACHINE}"


def auth_message():
    """Premier message envoyé au hub, ou None si aucun jeton n'est configuré."""
    token = AGENT_TOKEN or (generate_agent_token() if JWT_SECRET else "")
    return json.dumps({"type": "auth", "token": token}) if token else None


async def send_metrics_loop(websocket):
    """
    Boucle infinie qui envoie les métriques de RAM et la liste des processus réguliérement.
    """
    while True:
        try:
            ram_stats = analyze_ram()
            
            # Calcul de l'"Indice de Souffrance Système"
            # Formule arbitraire pour simplifier l'UX: basé sur l'usage global RAM et RAM fantôme
            suffering_index = min(100, int((ram_stats["percent_used"] * 0.7) + ((ram_stats["phantom_ram_mb"] / (ram_stats["total_ram_mb"] + 1)) * 100 * 0.3)))
            
            payload = {
                "type": "metrics",
                "data": {
                    "ram": ram_stats,
                    "suffering_index": suffering_index,
                    # On n'envoie pas les process à chaque fois pour économiser la BP,
                    # à moins de le faire sur demande. Ici on l'envoie pour simplifier la V1.
                    "processes": get_suspensible_processes()
                }
            }
            await websocket.send(json.dumps(payload))
            await asyncio.sleep(5) # Envoi toutes les 5 secondes
        except websockets.exceptions.ConnectionClosed:
            break
        except Exception as e:
            print(f"[Agent] Erreur metrics_loop: {e}")
            await asyncio.sleep(5)

# ---------------------------------------------------------------------------
# État du monitoring (idle ↔ active)
# ---------------------------------------------------------------------------
# Par défaut l'agent démarre en IDLE : il garde juste la connexion WS au hub
# et écoute les commandes. La boucle metrics (qui itère sur tous les processus
# toutes les 5s) ne tourne QUE quand le frontend envoie START_MONITORING.
# Quand le dernier viewer ferme la page Diagnostic, il envoie STOP_MONITORING
# et l'agent retourne en idle → consommation CPU/réseau quasi-nulle.

_monitoring_state = {
    "active": False,
    "task": None,  # asyncio.Task de send_metrics_loop quand actif
}


async def _send_state(websocket):
    """Envoie l'état courant au hub (pour les viewers connectés)."""
    try:
        await websocket.send(json.dumps({
            "type": "agent_state",
            "data": {"monitoring": _monitoring_state["active"]},
        }))
    except Exception as e:
        print(f"[Agent] _send_state failed: {e}")


async def _start_monitoring(websocket):
    if _monitoring_state["active"]:
        await _send_state(websocket)  # idempotent — renvoie juste l'état
        return
    _monitoring_state["active"] = True
    _monitoring_state["task"] = asyncio.create_task(send_metrics_loop(websocket))
    print("[Agent] Monitoring START (metrics 5s active)")
    await _send_state(websocket)


async def _stop_monitoring(websocket):
    task = _monitoring_state["task"]
    _monitoring_state["active"] = False
    _monitoring_state["task"] = None
    if task is not None and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass
    print("[Agent] Monitoring STOP (back to idle)")
    await _send_state(websocket)


async def listen_commands_loop(websocket):
    """
    Écoute les commandes du Hub (Dashboard).

    Commandes supportées :
      - START_MONITORING / STOP_MONITORING → toggle la boucle metrics 5s
      - QUERY_STATE                        → renvoie agent_state courant
      - SUSPEND_PROCESS / RESUME_PROCESS   → gel/reprise d'un PID
      - BULK_SUSPEND { pids }              → gel d'une liste de PIDs
      - LIST_ACTIONS                       → catalogue d'actions 3 tiers
      - RUN_ACTION { action_id, payload }  → exécute une action safe/moderate
    """
    try:
        async for message in websocket:
            try:
                data = json.loads(message)
                command = data.get("command")
                payload = data.get("payload", {}) or {}

                if command == "START_MONITORING":
                    await _start_monitoring(websocket)
                    continue


                if command == "STOP_MONITORING":
                    await _stop_monitoring(websocket)
                    continue

                if command == "QUERY_STATE":
                    await _send_state(websocket)
                    continue

                if command == "SUSPEND_PROCESS":
                    pid = payload.get("pid")
                    if pid:
                        result = suspend_process(pid)
                        await websocket.send(json.dumps({"type": "command_result", "result": result}))

                elif command == "RESUME_PROCESS":
                    pid = payload.get("pid")
                    if pid:
                        result = resume_process(pid)
                        await websocket.send(json.dumps({"type": "command_result", "result": result}))

                elif command == "BULK_SUSPEND":
                    pids = payload.get("pids") or []
                    result = bulk_suspend(pids)
                    await websocket.send(json.dumps({"type": "command_result", "result": result}))

                elif command == "LIST_ACTIONS":
                    catalog = list_actions()
                    await websocket.send(json.dumps({
                        "type": "actions_catalog",
                        "data": {"actions": catalog},
                    }))

                elif command == "RUN_ACTION":
                    action_id = payload.get("action_id")
                    action_payload = payload.get("payload") or {}
                    if not action_id:
                        await websocket.send(json.dumps({
                            "type": "action_result",
                            "result": {"status": "error", "message": "action_id manquant"},
                        }))
                    else:
                        result = run_action(action_id, action_payload)
                        await websocket.send(json.dumps({
                            "type": "action_result",
                            "data": {"action_id": action_id},
                            "result": result,
                        }))

                else:
                    print(f"[Agent] Commande inconnue : {command}")

            except json.JSONDecodeError:
                print("[Agent] Reçu un message non-JSON")
    except websockets.exceptions.ConnectionClosed as exc:
        # Log le code + reason pour diagnostic (1008=auth, 1000=replaced, 1001=going away, etc.)
        code = getattr(exc, "code", "?")
        reason = getattr(exc, "reason", "")
        _last_close["code"] = code
        print(f"[Agent] Connexion WebSocket fermée par le serveur — code={code} reason='{reason}'")

async def main():
    if auth_message() is None:
        # Sortie normale (code 0) : le LaunchAgent ne relance pas en boucle.
        print("[Agent] Aucun jeton configuré (OMEN_AGENT_TOKEN) — relance le script "
              "d'installation. Arrêt.")
        return
    if not AGENT_TOKEN:
        print("[Agent] WARN — OMEN_JWT_SECRET est déprécié : crée un jeton pour ce PC dans "
              "OmenServer > Diagnostic, puis relance le script d'installation.")
    print(f"[Agent] Connexion à {agent_url()} (machine: {MACHINE})...")

    # Floor de 1s entre 2 tentatives de connexion — empêche les reconnect storms quand
    # `listen_commands_loop` exit normalement (le `async with` referme la WS proprement
    # SANS lever d'exception → on tomberait dans une reconnexion immédiate sans ça).
    MIN_BACKOFF = 1.0
    # Un refus d'authentification n'est jamais résolu par un retry immédiat : on espace.
    AUTH_BACKOFF = 30.0
    while True:
        cycle_start = asyncio.get_event_loop().time()
        _last_close["code"] = None
        try:
            async with websockets.connect(agent_url()) as websocket:
                # Recalculé À CHAQUE tentative (cf. docstring de generate_agent_token).
                await websocket.send(auth_message())
                print("[Agent] Connecté au Hub avec succès (mode IDLE — attente START_MONITORING).")
                # On démarre uniquement la boucle de commandes. send_metrics_loop
                # est lancé/arrêté à la demande via START_MONITORING/STOP_MONITORING.
                # Reset l'état au cas où la connexion précédente avait laissé
                # _monitoring_state["active"]=True sans pouvoir cancel la task.
                _monitoring_state["active"] = False
                _monitoring_state["task"] = None
                # Annoncer l'état idle aux viewers déjà connectés
                await _send_state(websocket)
                # Bloque jusqu'à ce que la connexion ferme (WebSocketDisconnect)
                # ou que listen_commands_loop sorte sur exception
                await listen_commands_loop(websocket)
                # Si on arrive ici, la WS s'est fermée — clean la task metrics si encore là
                if _monitoring_state["task"] is not None:
                    _monitoring_state["task"].cancel()
                    try:
                        await _monitoring_state["task"]
                    except (asyncio.CancelledError, Exception):
                        pass
                    _monitoring_state["task"] = None
                    _monitoring_state["active"] = False

        except ConnectionRefusedError:
            print("[Agent] Le serveur est inaccessible. Nouvelle tentative dans 5 secondes...")
            await asyncio.sleep(5)
            continue
        except websockets.exceptions.ConnectionClosedOK:
            print("[Agent] Connexion fermée proprement par le serveur.")
        except websockets.exceptions.ConnectionClosedError as e:
            print(f"[Agent] Connexion perdue (erreur: {e}).")
        except Exception as e:
            print(f"[Agent] Erreur inattendue: {e.__class__.__name__}: {e}")

        # Jeton refusé : le retry serré ne sert à rien
        # et sature le journal de l'Omen → on espace franchement.
        if _last_close["code"] == 1008:
            print(f"[Agent] Jeton refusé par le hub (1008) — nouvelle tentative dans {AUTH_BACKOFF:.0f}s. "
                  f"Il est révoqué, ou créé pour un autre compte que '{USERNAME}' ou une autre "
                  f"machine que '{MACHINE}'.")
            await asyncio.sleep(AUTH_BACKOFF)
            continue

        # Backoff garanti : si le cycle a duré moins que MIN_BACKOFF, on attend la
        # différence. Sinon (cycle long), on reconnecte tout de suite.
        elapsed = asyncio.get_event_loop().time() - cycle_start
        if elapsed < MIN_BACKOFF:
            await asyncio.sleep(MIN_BACKOFF - elapsed)

if __name__ == "__main__":
    try:
        # Configuration "headless" pour Windows (si on le lance via pythonw.exe)
        # Rediriger stdout/stderr vers un fichier de log si besoin.
        asyncio.run(main())
    except KeyboardInterrupt:
        print("[Agent] Arrêt demandé par l'utilisateur.")
        sys.exit(0)
