"""
Module Serveur Web — Router API.

Gère le déploiement de sites web via Docker.
Chaque site tourne dans son propre conteneur (Nginx pour sites statiques,
Node.js pour apps JS, etc.)

Endpoints:
    GET    /api/websites           — Liste des sites
    POST   /api/websites           — Créer un site
    GET    /api/websites/{id}      — Détails d'un site
    DELETE /api/websites/{id}      — Supprimer un site (ses fichiers sont mis de côté)
    POST   /api/websites/{id}/start  — Démarrer
    POST   /api/websites/{id}/stop   — Arrêter
    GET    /api/websites/{id}/logs   — Logs du conteneur
"""

import os
import re
import html
import json
import uuid
import shutil
import logging
import docker
import subprocess
import threading
from collections import defaultdict
from datetime import datetime
from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from backend.database import get_db
from backend.auth.utils import get_current_user
from backend.webserver.models import Website

logger = logging.getLogger("omenserver.webserver")

router = APIRouter(prefix="/api/websites", tags=["websites"])

WEBSITES_DIR = os.path.expanduser("~/omenserver/websites")

# Images Docker par type de site
SITE_IMAGES = {
    "static": "nginx:alpine",
    "node": "node:20-alpine",
    "php": "php:8.2-apache",
    "python": "python:3.11-slim",
}

SITE_TYPE_LABELS = {
    "static": "🌐 Site statique (Nginx)",
    "node": "⚡ Node.js",
    "php": "🐘 PHP (Apache)",
    "python": "🐍 Python",
}


# === Modèles Pydantic ===
class CreateWebsite(BaseModel):
    name: str
    site_type: str = "static"   # static, node, php, python
    port: int = 3000
    description: str = ""
    git_url: str = ""           # URL Git à cloner (optionnel)


# === Helpers ===

# Les handlers tournent en parallèle dans des threads : ces verrous gardent la
# sérialisation qu'assurait la boucle asyncio (deux créations ne prennent pas le
# même port ni ne contournent le quota, un double clic sur « Démarrer » ne crée pas deux conteneurs).
_create_lock = threading.Lock()
_start_locks = defaultdict(threading.Lock)


def _require_site_owner(user, site, detail):
    """Un site n'est pas partageable : seuls son propriétaire et les admins y touchent."""
    if not user.is_admin and getattr(site, 'owner_id', None) != user.id:
        raise HTTPException(status_code=403, detail=detail)


def _get_docker_client():
    try:
        client = docker.from_env()
        client.ping()
        return client
    except Exception as e:
        logger.error(f"Docker non disponible: {e}")
        raise HTTPException(status_code=503, detail="Docker n'est pas disponible.")


def _container_name(site_id):
    return f"omenserver-web-{site_id}"


def _get_container(client, site_id):
    try:
        return client.containers.get(_container_name(site_id))
    except docker.errors.NotFound:
        return None


def _set_aside(site_id, name):
    """Range à part les fichiers d'un site supprimé : SQLite redonne son numéro au
    prochain site créé, qui peut être à quelqu'un d'autre. Rend le nom de leur
    nouveau dossier, s'il y en avait."""
    source = os.path.join(WEBSITES_DIR, str(site_id))
    if not os.path.isdir(source):
        return None
    label = re.sub(r"[^A-Za-z0-9_-]+", "-", name).strip("-")[:40] or "site"
    kept = f"{site_id}-{label}-{datetime.now():%Y%m%d_%H%M%S}"
    os.makedirs(os.path.join(WEBSITES_DIR, "_supprimes"), exist_ok=True)
    os.rename(source, os.path.join(WEBSITES_DIR, "_supprimes", kept))
    logger.info(f"Fichiers du site #{site_id} mis de côté : _supprimes/{kept}")
    return kept


def _pick_port(db, user):
    """Le port du prochain site de ce compte, ou une erreur claire (quota, ports épuisés)."""
    from backend.game_server.models import GameServer

    # Quota : developers = max 1 site web
    if not user.is_admin and getattr(user, 'role', 'player') == 'developer':
        owned_count = db.query(Website).filter(Website.owner_id == user.id).count()
        if owned_count >= 1:
            raise HTTPException(status_code=403, detail="Tu as atteint ta limite de 1 site web. Supprime l'existant pour en créer un nouveau.")

    # Auto-assigner un port libre (range 3000-3099)
    port = 3000
    used_web_ports = {w.port for w in db.query(Website.port).all()}
    used_game_ports = {g.port for g in db.query(GameServer.port).all()}
    used_ports = used_web_ports | used_game_ports
    while port in used_ports and port < 3100:
        port += 1
    if port >= 3100:
        raise HTTPException(status_code=409, detail="Plus de ports disponibles (3000-3099). Supprime un site existant.")
    return port


def _clone_repo(git_url, site_dir):
    """Clone le dépôt dans le dossier (vide) du site."""
    try:
        git_bin = "/usr/bin/git"
        # Chercher git dans les emplacements courants
        for p in ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"]:
            if os.path.exists(p):
                git_bin = p
                break
        result = subprocess.run(
            [git_bin, "clone", "--depth", "1", git_url, "."],
            cwd=site_dir, capture_output=True, text=True, timeout=120
        )
        if result.returncode != 0:
            logger.error(f"Git clone échoué: {result.stderr}")
            raise HTTPException(status_code=400, detail=f"Erreur git clone: {result.stderr[:200]}")
        logger.info(f"📦 Repo cloné: {git_url}")
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=408, detail="Timeout: le clone a pris trop de temps (>120s)")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erreur git: {str(e)}")


def _write_welcome_page(site_dir, site_type, name):
    """Page d'accueil d'un site créé sans dépôt Git. Le nom est libre : échappé pour
    le HTML, puis écrit comme un texte valide du langage (JSON pour JS, repr pour Python)."""
    title = html.escape(name)
    if site_type in ("static", "php"):  # l'image PHP sert index.html tant qu'il n'y a pas d'index.php
        with open(os.path.join(site_dir, "index.html"), "w", encoding="utf-8") as f:
            f.write(f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{title}</title>
<style>body{{font-family:sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#0f172a;color:white;}}
h1{{font-size:2em;}}</style></head>
<body><div style="text-align:center"><h1>🌐 {title}</h1><p>Site hébergé par OmenServer</p></div></body></html>""")
    elif site_type == "node":
        page = json.dumps(f"<h1>⚡ {title}</h1><p>App Node.js sur OmenServer</p>")
        with open(os.path.join(site_dir, "index.js"), "w", encoding="utf-8") as f:
            f.write(f"""const http = require('http');
const server = http.createServer((req, res) => {{
    res.writeHead(200, {{'Content-Type': 'text/html; charset=utf-8'}});
    res.end({page});
}});
server.listen(3000, () => console.log('Serveur Node.js sur le port 3000'));
""")
    elif site_type == "python":
        page = f"<h1>🐍 {title}</h1><p>App Python sur OmenServer</p>"
        with open(os.path.join(site_dir, "app.py"), "w", encoding="utf-8") as f:
            f.write(f"""from http.server import HTTPServer, SimpleHTTPRequestHandler
import os

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write({page!r}.encode('utf-8'))

HTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
""")


def _sync_status(db, site, client=None):
    """Synchronise le statut du site avec Docker."""
    if not client:
        try:
            client = docker.from_env()
        except Exception:
            return
    container = _get_container(client, site.id)
    if container:
        site.status = container.status
        site.container_id = container.short_id
    else:
        site.status = "stopped"
        site.container_id = None
    db.commit()


# Les handlers sont des `def` (pas `async def`) : ils font des appels bloquants
# (Docker, git clone) et FastAPI les exécute alors hors de la boucle asyncio.

# === Routes ===

@router.get("")
def list_websites(db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Liste tous les sites web."""
    sites = db.query(Website).order_by(Website.created_at.desc()).all()

    # Sync status avec Docker
    try:
        client = docker.from_env()
        for site in sites:
            _sync_status(db, site, client)
    except Exception:
        pass

    return [
        {
            "id": s.id,
            "name": s.name,
            "site_type": s.site_type,
            "type_label": SITE_TYPE_LABELS.get(s.site_type, s.site_type),
            "port": s.port,
            "domain": s.domain,
            "status": s.status,
            "description": s.description,
            "url": f"http://localhost:{s.port}" if s.status == "running" else None,
            "created_at": s.created_at.isoformat() if s.created_at else None,
        }
        for s in sites
    ]


@router.post("")
def create_website(req: CreateWebsite, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Créer un nouveau site web (réservé aux développeurs et admins)."""
    from backend.auth.permissions import has_permission

    # RBAC : vérifier la permission create_website
    if not has_permission(user, "create_website"):
        raise HTTPException(status_code=403, detail="Tu n'as pas la permission de créer un site web.")

    if req.site_type not in SITE_IMAGES:
        raise HTTPException(status_code=400, detail=f"Type non supporté. Types : {', '.join(SITE_IMAGES.keys())}")

    # Validation de sécurité : seuls les repos HTTPS de domaines connus sont autorisés
    git_url = req.git_url.strip()
    if git_url and not re.match(r'^https://(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)/', git_url):
        raise HTTPException(
            status_code=400,
            detail="Seuls les repos HTTPS de GitHub, GitLab, Bitbucket et Codeberg sont autorisés"
        )

    _pick_port(db, user)  # quota ou ports épuisés : le dire avant deux minutes de clone

    # Les fichiers d'abord, la ligne en base ensuite : une création ratée ne laisse rien
    new_dir = os.path.join(WEBSITES_DIR, f".nouveau-{uuid.uuid4().hex}")
    try:
        os.makedirs(new_dir)
        if git_url:
            _clone_repo(git_url, new_dir)
        else:
            _write_welcome_page(new_dir, req.site_type, req.name)

        with _create_lock:
            site = Website(
                name=req.name,
                site_type=req.site_type,
                port=_pick_port(db, user),
                description=req.description,
                owner_id=user.id,
            )
            db.add(site)
            db.flush()  # donne son numéro au site
            _set_aside(site.id, "ancien-site")  # restes d'avant cette règle
            site.source_path = os.path.join(WEBSITES_DIR, str(site.id))
            os.rename(new_dir, site.source_path)
            db.commit()
    except OSError as e:
        db.rollback()  # sinon la base reste bloquée en écriture jusqu'à la fin de la requête
        logger.error(f"Site '{req.name}' non créé: {e}")
        raise HTTPException(status_code=500, detail="Site non créé : écriture impossible sur le disque du serveur.")
    finally:
        shutil.rmtree(new_dir, ignore_errors=True)  # déjà renommé si tout s'est bien passé

    # Le conteneur d'un ancien site du même numéro répondrait à la place du nouveau
    try:
        container = _get_container(_get_docker_client(), site.id)
        if container:
            container.remove(force=True)
    except Exception as e:
        logger.warning(f"Conteneur d'un ancien site #{site.id} non vérifié: {e}")

    logger.info(f"🌐 Site créé: {site.name} (type={site.site_type}, port={site.port})")

    return {
        "id": site.id,
        "name": site.name,
        "site_type": site.site_type,
        "port": site.port,
        "message": f"Site '{req.name}' créé !",
    }


@router.delete("/{site_id}")
def delete_website(site_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Supprimer un site web et son conteneur ; ses fichiers sont mis de côté."""
    site = db.query(Website).filter(Website.id == site_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site non trouvé.")

    # RBAC : seul le propriétaire ou un admin peut supprimer
    _require_site_owner(user, site, "Tu n'as pas le droit de supprimer ce site.")

    name = site.name
    with _start_locks[site_id]:  # un démarrage en cours recréerait le conteneur juste après
        # Le conteneur d'abord : sans sa ligne en base, il tournerait sans que personne le voie
        try:
            container = _get_container(_get_docker_client(), site_id)
            if container:
                container.remove(force=True)
        except HTTPException as e:
            raise HTTPException(status_code=e.status_code, detail=f"Rien n'a été supprimé. {e.detail}")
        except Exception as e:
            logger.error(f"Conteneur du site #{site_id} non supprimé: {e}")
            raise HTTPException(status_code=500, detail=f"Rien n'a été supprimé. {e}")
        try:
            kept = _set_aside(site_id, name)
        except OSError as e:
            logger.error(f"Suppression du site #{site_id} inachevée: {e}")
            raise HTTPException(status_code=500, detail="Suppression inachevée, relance-la : ses fichiers n'ont pas pu être mis de côté.")

        db.delete(site)
        db.commit()

    logger.info(f"🗑️ Site supprimé: {name}")
    message = f"Site '{name}' supprimé."
    if kept:
        message += f" Ses fichiers sont gardés dans ~/omenserver/websites/_supprimes/{kept}."
    return {"success": True, "message": message}


@router.post("/{site_id}/start")
def start_website(site_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Démarrer le site web dans un conteneur Docker."""
    site = db.query(Website).filter(Website.id == site_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site non trouvé.")

    # RBAC : seul le propriétaire ou un admin peut démarrer
    _require_site_owner(user, site, "Tu n'as pas le droit de gérer ce site.")

    with _start_locks[site_id]:
        # Supprimé pendant l'attente du verrou : ne pas lui recréer un conteneur
        if not db.query(Website.id).filter(Website.id == site_id).first():
            raise HTTPException(status_code=404, detail="Site non trouvé.")
        return _start_site(site, db)


def _start_site(site, db):
    """Démarre le conteneur du site, en le créant au besoin (bloquant)."""
    site_id = site.id
    client = _get_docker_client()
    container = _get_container(client, site_id)

    # Si le conteneur existe, le démarrer
    if container:
        if container.status == "running":
            return {"message": "Le site est déjà en cours d'exécution."}
        try:
            container.start()
        except docker.errors.APIError as e:
            raise HTTPException(status_code=500, detail=f"Erreur: {e}")
        site.status = "running"
        db.commit()
        return {"message": f"Site '{site.name}' démarré !", "url": f"http://localhost:{site.port}"}

    # Sinon, créer le conteneur
    site_dir = os.path.join(WEBSITES_DIR, str(site.id))
    if not os.path.exists(site_dir):
        os.makedirs(site_dir, exist_ok=True)

    image = SITE_IMAGES.get(site.site_type, "nginx:alpine")

    try:
        # Pull l'image si nécessaire
        try:
            client.images.get(image)
        except docker.errors.ImageNotFound:
            logger.info(f"📥 Téléchargement de {image}...")
            client.images.pull(image)

        # Config spécifique par type
        if site.site_type == "static":
            container = client.containers.run(
                image, name=_container_name(site_id), detach=True,
                restart_policy={"Name": "unless-stopped"},
                ports={"80/tcp": site.port},
                volumes={site_dir: {"bind": "/usr/share/nginx/html", "mode": "ro"}},
            )
        elif site.site_type == "node":
            container = client.containers.run(
                image, name=_container_name(site_id), detach=True,
                command="node /app/index.js",
                restart_policy={"Name": "unless-stopped"},
                ports={"3000/tcp": site.port},
                volumes={site_dir: {"bind": "/app", "mode": "ro"}},
            )
        elif site.site_type == "php":
            container = client.containers.run(
                image, name=_container_name(site_id), detach=True,
                restart_policy={"Name": "unless-stopped"},
                ports={"80/tcp": site.port},
                volumes={site_dir: {"bind": "/var/www/html", "mode": "ro"}},
            )
        elif site.site_type == "python":
            container = client.containers.run(
                image, name=_container_name(site_id), detach=True,
                command="python /app/app.py",
                restart_policy={"Name": "unless-stopped"},
                ports={"8080/tcp": site.port},
                volumes={site_dir: {"bind": "/app", "mode": "ro"}},
            )
        else:
            raise HTTPException(status_code=400, detail=f"Type '{site.site_type}' non supporté.")

        site.status = "running"
        site.container_id = container.short_id
        db.commit()

        logger.info(f"▶️ Site démarré: {site.name} → http://localhost:{site.port}")
        return {"message": f"Site '{site.name}' démarré !", "url": f"http://localhost:{site.port}"}

    except Exception as e:
        site.status = "error"
        db.commit()
        logger.error(f"❌ Erreur démarrage site: {e}")
        raise HTTPException(status_code=500, detail=f"Erreur: {str(e)}")


@router.post("/{site_id}/stop")
def stop_website(site_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Arrêter un site web."""
    site = db.query(Website).filter(Website.id == site_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site non trouvé.")

    # RBAC : seul le propriétaire ou un admin peut arrêter
    _require_site_owner(user, site, "Tu n'as pas le droit de gérer ce site.")

    client = _get_docker_client()
    container = _get_container(client, site_id)

    if container:  # « restarting » compris : un site qui plante en boucle doit pouvoir s'arrêter
        container.stop(timeout=5)

    site.status = "stopped"
    db.commit()

    logger.info(f"⏹️ Site arrêté: {site.name}")
    return {"message": f"Site '{site.name}' arrêté."}


@router.get("/{site_id}/logs")
def get_logs(site_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Récupérer les logs du conteneur."""
    site = db.query(Website).filter(Website.id == site_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site non trouvé.")

    _require_site_owner(user, site, "Tu n'as pas accès aux logs de ce site.")

    client = _get_docker_client()
    container = _get_container(client, site_id)

    if not container:
        return {"logs": ["Aucun conteneur trouvé. Démarre le site d'abord."]}

    try:
        logs = container.logs(tail=100, timestamps=True).decode("utf-8", errors="replace")
        return {"logs": logs.strip().split("\n") if logs.strip() else []}
    except Exception as e:
        return {"logs": [f"Erreur: {str(e)}"]}
