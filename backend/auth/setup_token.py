"""Jeton d'installation : exigé pour créer le PREMIER compte (admin).

Sans lui, une base vide (disque perdu, fichier effacé) rouvrirait l'inscription
au premier visiteur du site public. Aucune exception pour les requêtes locales :
derrière le tunnel Cloudflare, TOUTES les requêtes arrivent de 127.0.0.1.

Source : variable ``OMEN_SETUP_TOKEN``, sinon ``data/setup_token.txt`` (0600,
généré au besoin). On journalise le CHEMIN du fichier, jamais sa valeur.
"""
import hmac
import logging
import os
import secrets
import threading
from pathlib import Path
from typing import Optional

logger = logging.getLogger("omenserver")

TOKEN_ENV = "OMEN_SETUP_TOKEN"
TOKEN_PATH = Path(__file__).resolve().parent.parent.parent / "data" / "setup_token.txt"

_lock = threading.Lock()


def _read_file() -> str:
    try:
        return Path(TOKEN_PATH).read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return ""


def ensure_token() -> str:
    """Le jeton attendu ; le génère s'il n'existe nulle part. Peut lever OSError."""
    env = os.environ.get(TOKEN_ENV, "").strip()
    if env:
        return env
    with _lock:
        path = Path(TOKEN_PATH)
        token = _read_file()
        if token:
            os.chmod(str(path), 0o600)
            return token
        token = secrets.token_urlsafe(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.parent / (".%s.%s.tmp" % (path.name, secrets.token_hex(4)))
        fd = os.open(str(tmp), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(token + "\n")
        os.replace(str(tmp), str(path))
        logger.warning("🔑 Aucun compte : jeton d'installation écrit dans %s", path)
        return token


def is_valid(candidate: Optional[str]) -> bool:
    """Comparaison à temps constant. Jeton impossible à lire/écrire → refus."""
    try:
        expected = ensure_token()
    except OSError as e:
        logger.error("🔑 Jeton d'installation indisponible (%s) : %s", TOKEN_PATH, e)
        return False
    return hmac.compare_digest((candidate or "").strip().encode("utf-8"),
                               expected.encode("utf-8"))


def discard() -> None:
    """Le premier compte existe : le fichier ne sert plus."""
    try:
        os.remove(str(TOKEN_PATH))
    except OSError:
        pass
