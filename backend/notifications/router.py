"""
Notifications Discord — Webhooks pour les événements serveur.

Routes:
    GET    /api/notifications/settings        → Récupérer les réglages
    PUT    /api/notifications/settings        → Sauvegarder les réglages
    POST   /api/notifications/test            → Tester le webhook
"""

import logging
import json
import re
from pathlib import Path
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend.auth.utils import get_current_user
from backend.auth.models import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])

SETTINGS_FILE = Path("data/notification_settings.json")

# Anti-SSRF : un webhook Discord est TOUJOURS sur discord.com / discordapp.com
# sous /api/webhooks/. Toute autre URL (http://127.0.0.1, métadonnées cloud, LAN)
# est refusée -> on ne peut pas détourner le POST /test vers une cible interne.
_DISCORD_WEBHOOK_RE = re.compile(
    r"\Ahttps://(?:ptb\.|canary\.)?(?:discord|discordapp)\.com/api/(?:v\d+/)?webhooks/\d+/[\w-]+\Z"
)


def _is_valid_discord_webhook(url: str) -> bool:
    return bool(_DISCORD_WEBHOOK_RE.match((url or "").strip()))


class NotificationSettings(BaseModel):
    discord_webhook_url: Optional[str] = ""
    notify_server_start: bool = True
    notify_server_stop: bool = True
    notify_server_crash: bool = True
    notify_backup_created: bool = True
    notify_player_join: bool = False
    notify_player_leave: bool = False


def _load_settings() -> dict:
    """Charge les réglages depuis le fichier JSON."""
    if SETTINGS_FILE.exists():
        return json.loads(SETTINGS_FILE.read_text())
    return NotificationSettings().dict()


def _save_settings(settings: dict):
    """Sauvegarde les réglages dans le fichier JSON."""
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(settings, indent=2))


async def send_discord_notification(title: str, description: str, color: int = 0x3b82f6, server_name: str = "") -> bool:
    """
    Envoie une notification Discord via webhook. Vrai si Discord l'a acceptée.
    Appelé par les autres modules (game_server, backup, etc.)
    """
    settings = _load_settings()
    webhook_url = settings.get("discord_webhook_url", "")
    if not webhook_url:
        return False

    embed = {
        "title": f"🖥️ OmenServer — {title}",
        "description": description,
        "color": color,
        "footer": {"text": f"Serveur: {server_name}" if server_name else "OmenServer"},
    }

    try:
        async with httpx.AsyncClient() as client:
            r = await client.post(webhook_url, json={
                "username": "OmenServer",
                "avatar_url": "https://cdn-icons-png.flaticon.com/512/2950/2950657.png",
                "embeds": [embed],
            })
            if r.status_code in (200, 204):
                return True
            logger.warning(f"Discord webhook error: {r.status_code}")
    except Exception as e:
        logger.error(f"Discord notification error: {e}")
    return False


# --- Colors for Discord embeds ---
COLOR_GREEN = 0x22c55e   # Start, backup OK
COLOR_RED = 0xef4444     # Stop, crash
COLOR_BLUE = 0x3b82f6    # Info
COLOR_YELLOW = 0xf59e0b  # Warning


@router.get("/settings")
def get_settings(current_user: User = Depends(get_current_user)):
    """Récupère les réglages de notification. L'adresse du webhook est un secret
    (elle suffit pour écrire dans le salon) : vide pour un non-administrateur."""
    settings = _load_settings()
    if not current_user.is_admin:
        settings["discord_webhook_url"] = ""
    return settings


@router.put("/settings")
def update_settings(
    settings: NotificationSettings,
    current_user: User = Depends(get_current_user),
):
    """Sauvegarde les réglages de notification (admin uniquement).

    Le webhook Discord est validé contre une allowlist d'URL stricte
    (discord.com / discordapp.com /api/webhooks/…) -> impossible de pointer le
    POST vers une cible interne (anti-SSRF)."""
    if not getattr(current_user, "is_admin", False):
        raise HTTPException(status_code=403, detail="Seuls les administrateurs peuvent modifier les notifications")

    data = settings.dict()
    url = (data.get("discord_webhook_url") or "").strip()
    if url and not _is_valid_discord_webhook(url):
        raise HTTPException(
            status_code=400,
            detail="URL de webhook Discord invalide. Format attendu : "
                   "https://discord.com/api/webhooks/…",
        )
    data["discord_webhook_url"] = url
    _save_settings(data)
    return {"message": "Réglages sauvegardés", **data}


@router.post("/test")
async def test_webhook(current_user: User = Depends(get_current_user)):
    """Envoie un message test au webhook Discord (admin uniquement)."""
    if not getattr(current_user, "is_admin", False):
        raise HTTPException(status_code=403, detail="Seuls les administrateurs peuvent tester les notifications")

    settings = _load_settings()
    webhook_url = settings.get("discord_webhook_url", "")

    if not webhook_url:
        raise HTTPException(status_code=400, detail="Aucun webhook Discord configuré")

    # défense en profondeur : ne POST que vers un vrai webhook Discord (un fichier
    # settings antérieur au fix pourrait contenir une URL arbitraire).
    if not _is_valid_discord_webhook(webhook_url):
        raise HTTPException(status_code=400, detail="URL de webhook Discord invalide")

    sent = await send_discord_notification(
        title="🧪 Test de notification",
        description="Si tu vois ce message, les notifications OmenServer fonctionnent ! 🎉",
        color=COLOR_GREEN,
        server_name="Test",
    )
    if not sent:
        raise HTTPException(status_code=400, detail="Discord n'a pas accepté le message. "
                                                    "Vérifie l'adresse du webhook.")

    return {"message": "Notification test envoyée !"}
