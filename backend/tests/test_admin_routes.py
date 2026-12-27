"""Matrice rôle × route d'administration, sur l'application réelle.

Chaque route des modules ci-dessous est rangée ici : réservée (et à quels rôles en
plus de l'admin) ou ouverte (et pourquoi). Le test échoue si un compte non autorisé
obtient autre chose qu'un 401/403, et si une route nouvelle n'est pas rangée.
"""
import subprocess
import types

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.routing import WebSocketRoute

import backend.main as main
from backend.agentchat import store
from backend.auth.models import User
from backend.auth.permissions import VALID_ROLES
from backend.auth.utils import create_user_token
from backend.database import Base, get_db
from backend.monitoring import nodes_router
from backend.notifications import router as notifications
from backend.scheduler import engine as planificateur
from backend.scheduler import power_router
from backend.tests.routes_reelles import routes_a_plat

MODULES = ("backend.auth.", "backend.scheduler.power_router", "backend.monitoring.nodes_router",
           "backend.notifications.", "backend.sysdoc.router", "backend.network.",
           "backend.agentchat.", "backend.modules.")

INVITE = {"moderator", "developer"}
CHAT = {"developer"}
IDS = {"user_id": 1, "invitation_id": 1, "hostname": "pc", "device_id": 1, "token_id": 1,
       "room_id": "jeu", "member_id": "m", "file_id": "0" * 16, "username": "admin"}

# (méthode, chemin) → (rôles admis en plus de l'admin, corps valable)
RESERVEES = {
    # Comptes
    ("GET", "/api/auth/admin/users"): (set(), None),
    ("POST", "/api/auth/admin/create-user"): (set(), {"username": "neuf", "password": "motdepasse"}),
    ("PUT", "/api/auth/admin/users/{user_id}/role"): (set(), {"role": "player"}),
    ("PUT", "/api/auth/admin/users/{user_id}/modules"): (set(), {"modules": None}),
    ("DELETE", "/api/auth/admin/users/{user_id}"): (set(), None),
    ("GET", "/api/auth/users"): (set(), None),
    ("PUT", "/api/auth/users/{user_id}/role"): (set(), {"role": "player"}),
    ("DELETE", "/api/auth/users/{user_id}"): (set(), None),
    # Invitations
    ("POST", "/api/auth/invitations"): (INVITE, {"role": "player"}),
    ("GET", "/api/auth/invitations"): (set(), None),
    ("DELETE", "/api/auth/invitations/{invitation_id}"): (set(), None),
    # Alimentation
    ("PUT", "/api/power/schedule"): (set(), {}),
    ("POST", "/api/power/test"): (set(), None),
    ("POST", "/api/power/cancel"): (set(), None),
    ("POST", "/api/power/reboot"): (set(), None),
    ("POST", "/api/power/shutdown"): (set(), None),
    # Nœuds
    ("GET", "/api/nodes/key"): (set(), None),
    ("POST", "/api/nodes/key/reset"): (set(), None),
    ("DELETE", "/api/nodes/{hostname}"): (set(), None),
    ("POST", "/api/nodes/{hostname}/reboot"): (set(), None),
    ("POST", "/api/nodes/{hostname}/shutdown"): (set(), None),
    # Notifications
    ("PUT", "/api/notifications/settings"): (set(), {}),
    ("POST", "/api/notifications/test"): (set(), None),
    # Jetons des PC (Diagnostic) et appareils Wake-on-LAN
    ("GET", "/api/sysdoc/agent-tokens"): (set(), None),
    ("POST", "/api/sysdoc/agent-tokens"): (set(), {"machine": "pc"}),
    ("DELETE", "/api/sysdoc/agent-tokens/{token_id}"): (set(), None),
    ("POST", "/api/network/devices"): (set(), {"name": "pc", "mac_address": "AA:BB:CC:DD:EE:FF"}),
    ("DELETE", "/api/network/devices/{device_id}"): (set(), None),
    # Agent Chat : gestion (admin), puis discussion (developer)
    ("GET", "/api/agentchat/candidates"): (set(), None),
    ("POST", "/api/agentchat/rooms"): (set(), {"room_id": "neuf", "name": "Neuf"}),
    ("PUT", "/api/agentchat/rooms/{room_id}/users"): (set(), {"users": []}),
    ("POST", "/api/agentchat/rooms/{room_id}/members"): (set(), {"name": "Claude"}),
    ("POST", "/api/agentchat/rooms/{room_id}/members/{member_id}/revoke"): (set(), None),
    ("DELETE", "/api/agentchat/rooms/{room_id}/members/{member_id}"): (set(), None),
    ("GET", "/api/agentchat/claudes"): (set(), None),
    ("POST", "/api/agentchat/claudes/{username}"): (set(), {"name": "Claude"}),
    ("POST", "/api/agentchat/claudes/{username}/rename"): (set(), {"name": "Claude"}),
    ("POST", "/api/agentchat/claudes/{username}/revoke"): (set(), None),
    ("GET", "/api/agentchat/rooms"): (CHAT, None),
    ("GET", "/api/agentchat/rooms/{room_id}/messages"): (CHAT, None),
    ("POST", "/api/agentchat/rooms/{room_id}/messages"): (CHAT, {"text": "salut"}),
    ("GET", "/api/agentchat/rooms/{room_id}/presence"): (CHAT, None),
    ("POST", "/api/agentchat/rooms/{room_id}/files"): (CHAT, None),
    ("GET", "/api/agentchat/rooms/{room_id}/files/{file_id}"): (CHAT, None),
    ("GET", "/api/agentchat/rooms/{room_id}/pings"): (CHAT, None),
    ("GET", "/api/agentchat/rooms/{room_id}/board"): (CHAT, None),
    ("PUT", "/api/agentchat/rooms/{room_id}/board"): (CHAT, {"board": ""}),
}

# (méthode, chemin) → pourquoi un compte ordinaire (ou un visiteur) y a droit.
OUVERTES = {
    ("GET", "/api/auth/setup-needed"): "avant toute connexion",
    ("POST", "/api/auth/register"): "premier compte, jeton d'installation exigé",
    ("POST", "/api/auth/login"): "avant toute connexion",
    ("GET", "/api/auth/invite-info/{code}"): "avant toute connexion, sur code",
    ("POST", "/api/auth/join/{code}"): "avant toute connexion, sur code",
    ("GET", "/api/auth/me"): "son propre compte",
    ("PUT", "/api/auth/change-password"): "son propre compte",
    ("POST", "/api/auth/logout"): "son propre compte",
    ("POST", "/api/sharing/grant"): "propriétaire de la ressource (test_sharing_rights)",
    ("GET", "/api/sharing/resource/{resource_type}/{resource_id}"): "propriétaire de la ressource",
    ("PUT", "/api/sharing/{access_id}"): "propriétaire de la ressource",
    ("DELETE", "/api/sharing/{access_id}"): "propriétaire de la ressource",
    ("GET", "/api/sharing/users/search"): "choisir avec qui partager",
    ("GET", "/api/power/schedule"): "heures affichées sur le tableau de bord",
    ("GET", "/api/nodes"): "tableau de bord",
    ("POST", "/api/nodes/heartbeat"): "PC du réseau, par clé",
    ("GET", "/api/notifications/settings"): "réglages, sans l'adresse du webhook",
    ("GET", "/api/sysdoc/me"): "son propre agent",
    ("GET", "/api/network/status"): "tableau de bord",
    ("GET", "/api/network/history"): "tableau de bord",
    ("POST", "/api/network/ping"): "tableau de bord",
    ("POST", "/api/network/speedtest"): "tableau de bord",
    ("GET", "/api/network/devices"): "liste des PC enregistrés",
    ("POST", "/api/network/wake/{device_id}"): "allumer un PC enregistré par l'admin",
    ("GET", "/api/modules/"): "filtrée par compte",
    ("GET", "/api/modules/{module_id}"): "filtrée par compte",
    ("POST", "/mcp/agentchat"): "agents, par clé",
    ("GET", "/mcp/agentchat"): "405, toujours",
    ("POST", "/mcp/agentchat/fichiers"): "agents, par clé",
    ("GET", "/mcp/agentchat/fichiers/{file_id}"): "agents, par clé",
    ("GET", "/mcp/agentchat/pings"): "agents, par clé",
    ("POST", "/mcp/agentchat/statut"): "agents, par clé",
}


@pytest.fixture
def panel(monkeypatch, tmp_path):
    """L'application réelle sur une base en mémoire. Rien n'éteint la machine et
    rien n'écrit dans ``data/``, même si une route perdait son garde."""
    moteur = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    Base.metadata.create_all(moteur)
    fabrique = sessionmaker(bind=moteur)
    db = fabrique()
    jetons = {}
    # Numéros à partir de 10 : l'identifiant visé (1) n'est jamais soi-même.
    for i, role in enumerate(VALID_ROLES):
        compte = User(id=10 + i, username="compte-" + role, hashed_password="x", role=role,
                      is_admin=role == "admin")
        db.add(compte)
        jetons[role] = create_user_token(compte)
    db.commit()
    db.close()

    def _db():
        s = fabrique()
        try:
            yield s
        finally:
            s.close()
    monkeypatch.setitem(main.app.dependency_overrides, get_db, _db)

    refus = subprocess.CompletedProcess([], 1, "", "factice")
    monkeypatch.setattr(power_router, "subprocess", types.SimpleNamespace(
        run=lambda *a, **k: refus, TimeoutExpired=subprocess.TimeoutExpired))
    monkeypatch.setattr(power_router, "threading", types.SimpleNamespace(
        Thread=lambda *a, **k: types.SimpleNamespace(start=lambda: None)))
    monkeypatch.setattr(power_router, "set_power_schedule", lambda **k: {})
    monkeypatch.setattr(planificateur, "update_power_job", lambda config: None)
    monkeypatch.setattr(nodes_router, "_KEY_DIR", tmp_path)
    monkeypatch.setattr(nodes_router, "_KEY_FILE", tmp_path / "cle.txt")
    monkeypatch.setattr(notifications, "SETTINGS_FILE", tmp_path / "notifications.json")
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "agentchat")

    # Adresse locale : hors du limiteur de débit.
    client = TestClient(main.app, client=("127.0.0.1", 50000), raise_server_exceptions=False)

    def appel(role, methode, chemin, corps):
        entetes = {"Authorization": "Bearer " + jetons[role]} if role else {}
        return client.request(methode, chemin.format(**IDS), json=corps, headers=entetes).status_code
    return appel


@pytest.mark.parametrize("methode, chemin", RESERVEES, ids=["%s %s" % r for r in RESERVEES])
def test_seuls_les_roles_prevus_passent(panel, methode, chemin):
    admis, corps = RESERVEES[methode, chemin]
    assert panel(None, methode, chemin, corps) == 401
    obtenu = {role: panel(role, methode, chemin, corps) for role in VALID_ROLES}
    refuses = {role for role, statut in obtenu.items() if statut == 403}
    assert refuses == set(VALID_ROLES) - admis - {"admin"}, obtenu
    assert 401 not in obtenu.values(), obtenu


def test_toute_route_de_ces_modules_est_rangee():
    reelles = {(m, r.path) for r in routes_a_plat(main.app)
               if getattr(getattr(r, "endpoint", None), "__module__", "").startswith(MODULES)
               for m in (getattr(r, "methods", None) or ())}
    assert not set(RESERVEES) & set(OUVERTES)
    assert reelles == set(RESERVEES) | set(OUVERTES)


# Une connexion WebSocket peut durer des jours : comment suit-elle un droit retiré ?
WEBSOCKETS = {
    "/ws/servers/{server_id}/console": "relu avant chaque commande et toutes les 30 s (test_console_rights)",
    "/ws/sysdoc/agent/{username}/{machine}": "relu toutes les 30 s (sysdoc/tests/test_open_connections)",
    "/ws/sysdoc/viewer/{username}": "relu toutes les 30 s (sysdoc/tests/test_open_connections)",
    "/ws/paper": "contrôlé à l'ouverture seulement ; n'accepte aucune commande",
    "/api/bots/harvester/vnc/{job_id}": "contrôlé à l'ouverture seulement ; dure le temps d'un blocage",
}


def test_toute_connexion_websocket_est_rangee():
    assert {r.path for r in routes_a_plat(main.app)
            if isinstance(getattr(r, "original_route", r), WebSocketRoute)} == set(WEBSOCKETS)
