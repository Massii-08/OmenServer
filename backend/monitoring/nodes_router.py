"""
Nodes Router — Monitoring multi-machines.

Les PC du réseau font tourner un agent léger (omen_agent.py) qui envoie
un heartbeat toutes les 10 secondes avec CPU, RAM, Disque, Température, etc.

Les données sont stockées en mémoire (pas en DB) — elles sont éphémères.
Un PC est marqué "offline" si aucun heartbeat reçu depuis 30 secondes.

Sécurité : les agents s'authentifient via une clé API (header X-Agent-Key).
La clé est auto-générée au premier lancement et visible dans les Settings.

Routes:
    POST /api/nodes/heartbeat        → Heartbeat d'un agent (avec X-Agent-Key)
    GET  /api/nodes                  → Liste des PC connectés (auth utilisateur)
    POST /api/nodes/{hostname}/reboot   → Redémarrer un PC à distance (admin)
    POST /api/nodes/{hostname}/shutdown → Éteindre un PC à distance (admin)
    GET  /api/nodes/key              → Voir la clé API agent (admin)
    POST /api/nodes/key/reset        → Régénérer la clé API (admin)
    DELETE /api/nodes/{hostname}      → Retirer un PC de la liste (admin)
"""

import logging
import math
import os
import secrets
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Header, Request
from pydantic import BaseModel

from backend.auth.utils import get_current_user
from backend.auth.models import User

logger = logging.getLogger("omenserver")

router = APIRouter(prefix="/api/nodes", tags=["Nodes Monitoring"])

# --- Stockage en mémoire ---
# { "hostname": { ...stats, "last_seen": timestamp } }
_nodes: dict = {}

# File de commandes en attente
# { "hostname": [{"command": "reboot", "timestamp": ...}, ...] }
_pending_commands: dict = {}

# Durée avant de considérer un PC offline (en secondes)
_OFFLINE_THRESHOLD = 30

# --- Clé API ---
_KEY_DIR = Path(__file__).resolve().parent.parent.parent / "data"
_KEY_FILE = _KEY_DIR / "nodes_api_key.txt"


def _write_key_secure(key: str) -> None:
    """Écrit la clé en 0o600 (pas world-readable).

    Sécurité : la clé agent est un secret → le fichier NAÎT en 0o600 (création
    atomique via os.open, pas de fenêtre world-readable) ; os.fchmod couvre le cas
    d'un fichier pré-existant aux mauvaises permissions. Best-effort sur les FS qui
    ne supportent pas chmod (le panel ne doit pas crasher au boot pour autant).

    Remplacement atomique : une écriture ratée (disque plein) garde l'ancienne clé."""
    os.makedirs(_KEY_DIR, exist_ok=True)
    tmp = f"{_KEY_FILE}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        try:
            os.fchmod(fd, 0o600)  # fichier pré-existant → force 0o600 sans race
        except (AttributeError, OSError):
            pass
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(key)
    except Exception:
        # Si fdopen a échoué avant de prendre le fd, on le ferme nous-mêmes.
        try:
            os.close(fd)
        except OSError:
            pass
        raise
    os.replace(tmp, _KEY_FILE)


def _get_or_create_api_key() -> str:
    """Retourne la clé API. La crée si elle n'existe pas encore, ou si le fichier est
    vide : une clé vide accepterait tout le monde."""
    key = _KEY_FILE.read_text().strip() if _KEY_FILE.exists() else ""
    if key:
        return key

    key = secrets.token_urlsafe(32)
    _write_key_secure(key)
    logger.info(f"🔑 Clé API agents générée : {key[:8]}...")
    return key


def _verify_agent_key(x_agent_key: Optional[str] = Header(None)):
    """Vérifie que la clé API de l'agent est valide.

    Comparaison constant-time (secrets.compare_digest) pour ne pas fuiter la clé via
    un timing attack, cohérent avec le reste du projet (bcrypt, Fitch, etc.)."""
    expected = _get_or_create_api_key()
    # En octets : compare_digest lève une erreur sur un texte accentué.
    if not secrets.compare_digest((x_agent_key or "").encode(), expected.encode()):
        raise HTTPException(status_code=403, detail="Clé agent invalide")


# --- Schémas ---

class HeartbeatData(BaseModel):
    """Données envoyées par un agent à chaque heartbeat."""
    hostname: str
    os: str = "Linux"
    cpu_percent: float = 0
    cpu_count: int = 1
    ram_total_gb: float = 0
    ram_used_gb: float = 0
    ram_percent: float = 0
    disk_total_gb: float = 0
    disk_used_gb: float = 0
    disk_percent: float = 0
    temperature: Optional[float] = None
    uptime_hours: float = 0


def _rounded(value: float) -> float:
    """Arrondie ; 0 si le capteur ne rend pas un vrai nombre, que le JSON refuse."""
    return round(value, 1) if math.isfinite(value) else 0


# --- Routes ---

@router.post("/heartbeat")
def heartbeat(data: HeartbeatData, _key=Depends(_verify_agent_key)):
    """
    Reçoit le heartbeat d'un agent PC.
    Appelé toutes les ~10 secondes par chaque PC du réseau.
    """
    now = time.time()

    _nodes[data.hostname] = {
        "hostname": data.hostname,
        "os": data.os,
        "cpu_percent": _rounded(data.cpu_percent),
        "cpu_count": data.cpu_count,
        "ram_total_gb": _rounded(data.ram_total_gb),
        "ram_used_gb": _rounded(data.ram_used_gb),
        "ram_percent": _rounded(data.ram_percent),
        "disk_total_gb": _rounded(data.disk_total_gb),
        "disk_used_gb": _rounded(data.disk_used_gb),
        "disk_percent": _rounded(data.disk_percent),
        "temperature": (_rounded(data.temperature) or None) if data.temperature else None,
        "uptime_hours": _rounded(data.uptime_hours),
        "last_seen": now,
        "last_seen_iso": datetime.now().isoformat(),
    }

    # Commandes en attente pour ce PC. Elles valent pour le PC allumé au moment du
    # clic : jamais livrée, une extinction ne doit pas l'éteindre à son retour.
    commands = [
        {"command": c["command"], "timestamp": c["timestamp"]}
        for c in _pending_commands.pop(data.hostname, [])
        if now - c["queued_at"] < _OFFLINE_THRESHOLD
    ]

    return {"status": "ok", "commands": commands}


@router.get("")
def list_nodes(current_user: User = Depends(get_current_user)):
    """
    Retourne la liste de tous les PC connus avec leur statut.
    """
    now = time.time()
    result = []

    for hostname, info in _nodes.items():
        age = now - info["last_seen"]
        online = age < _OFFLINE_THRESHOLD

        node = {
            **info,
            "online": online,
            "last_seen_seconds_ago": round(age, 0),
        }

        # Enlever les stats si offline depuis longtemps (>5 min)
        if age > 300:
            node["cpu_percent"] = 0
            node["ram_percent"] = 0
            node["disk_percent"] = 0
            node["temperature"] = None

        result.append(node)

    # Trier: online d'abord, puis par nom
    result.sort(key=lambda n: (not n["online"], n["hostname"].lower()))

    return result


@router.get("/key")
def get_api_key(current_user: User = Depends(get_current_user)):
    """Retourne la clé API pour les agents. Admin uniquement."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin uniquement")

    return {"key": _get_or_create_api_key()}


@router.post("/key/reset")
def reset_api_key(current_user: User = Depends(get_current_user)):
    """Régénère la clé API. Les agents devront être mis à jour."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin uniquement")

    key = secrets.token_urlsafe(32)
    _write_key_secure(key)
    logger.info(f"🔑 Clé API agents régénérée : {key[:8]}...")

    return {"key": key, "message": "⚠️ Mettez à jour la clé sur tous les agents !"}


@router.delete("/{hostname}")
def remove_node(hostname: str, current_user: User = Depends(get_current_user)):
    """Retirer un PC de la liste."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin uniquement")

    if hostname in _nodes:
        del _nodes[hostname]
        _pending_commands.pop(hostname, None)
        return {"message": f"'{hostname}' retiré"}
    else:
        raise HTTPException(status_code=404, detail="PC non trouvé")


# --- Commandes à distance ---

@router.post("/{hostname}/reboot")
def reboot_node(hostname: str, current_user: User = Depends(get_current_user)):
    """
    Envoie une commande de redémarrage à un PC distant.
    La commande sera exécutée par l'agent au prochain heartbeat.
    """
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin uniquement")

    if hostname not in _nodes:
        raise HTTPException(status_code=404, detail="PC non trouvé")

    # Vérifier que le PC est en ligne
    age = time.time() - _nodes[hostname]["last_seen"]
    if age > _OFFLINE_THRESHOLD:
        raise HTTPException(status_code=400, detail="PC hors ligne — impossible d'envoyer la commande")

    if hostname not in _pending_commands:
        _pending_commands[hostname] = []

    _pending_commands[hostname].append({
        "command": "reboot",
        "timestamp": datetime.now().isoformat(),
        "queued_at": time.time(),
    })

    logger.info(f"🔄 Commande REBOOT envoyée à '{hostname}'")
    return {"message": f"🔄 Redémarrage de '{hostname}' demandé — exécution au prochain heartbeat"}


@router.post("/{hostname}/shutdown")
def shutdown_node(hostname: str, current_user: User = Depends(get_current_user)):
    """
    Envoie une commande d'extinction à un PC distant.
    La commande sera exécutée par l'agent au prochain heartbeat.
    """
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin uniquement")

    if hostname not in _nodes:
        raise HTTPException(status_code=404, detail="PC non trouvé")

    age = time.time() - _nodes[hostname]["last_seen"]
    if age > _OFFLINE_THRESHOLD:
        raise HTTPException(status_code=400, detail="PC hors ligne — impossible d'envoyer la commande")

    if hostname not in _pending_commands:
        _pending_commands[hostname] = []

    _pending_commands[hostname].append({
        "command": "shutdown",
        "timestamp": datetime.now().isoformat(),
        "queued_at": time.time(),
    })

    logger.info(f"⏻ Commande SHUTDOWN envoyée à '{hostname}'")
    return {"message": f"⏻ Extinction de '{hostname}' demandée — exécution au prochain heartbeat"}
