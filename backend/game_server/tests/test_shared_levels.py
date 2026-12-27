"""
Ce que chaque niveau de partage ouvre, tel que ``auth/shared_access.py`` le décrit :
``view_only`` voit le statut, ``start`` allume aussi, ``manage`` a tout le panneau.

Les fichiers d'un serveur contiennent des secrets (mot de passe RCON, jetons des
plugins) et son journal ce que les joueurs écrivent : ils ne sont pas du « statut ».
"""

import pytest

from backend.activity import router as activity
from backend.auth.shared_access import SharedAccess
from backend.game_server import (
    access_router, backup_router, files_router, players_router, router as serveurs,
    settings_router,
)
from backend.game_server.tests.conftest import INTRUDER_ID, OWNER_ID, build_client
from backend.monitoring import container_router
from backend.scheduler import router as taches

CONTENU = [
    (files_router, "/api/servers/1/files"),
    (files_router, "/api/servers/1/files/content?path=/server.properties"),
    (settings_router, "/api/servers/1/properties"),
    (settings_router, "/api/servers/1/config/server.properties"),
    (serveurs, "/api/servers/1/logs"),
    (backup_router, "/api/servers/1/backups"),
    (players_router, "/api/servers/1/players/ops"),
    (players_router, "/api/servers/1/players/whitelist"),
    (players_router, "/api/servers/1/players/banned"),
]
STATUT = [
    (serveurs, "/api/servers/1"),
    (container_router, "/api/servers/1/stats"),
    (access_router, "/api/servers/1/ports"),
    (activity, "/api/servers/1/activity"),
    (taches, "/api/scheduler/server/1"),
]


def _client(module, niveau):
    client, sessions = build_client(module.router, lambda: INTRUDER_ID)
    if niveau:
        db = sessions()
        db.add(SharedAccess(resource_type="server", resource_id=1, user_id=INTRUDER_ID,
                            access_level=niveau, granted_by=OWNER_ID))
        db.commit()
        db.close()
    return client


@pytest.mark.parametrize("module, url", CONTENU)
def test_le_contenu_du_serveur_demande_manage(module, url):
    codes = {n: _client(module, n).get(url).status_code
             for n in (None, "view_only", "start", "manage")}
    assert codes.pop("manage") != 403
    assert codes == {None: 403, "view_only": 403, "start": 403}


@pytest.mark.parametrize("module, url", STATUT)
def test_le_statut_se_voit_des_le_premier_niveau(module, url):
    assert _client(module, None).get(url).status_code == 403
    for niveau in ("view_only", "start", "manage"):
        assert _client(module, niveau).get(url).status_code != 403


def test_ecrire_demande_manage():
    codes = {n: _client(players_router, n).post(
        "/api/servers/1/players/ops", json={"name": "Bob"}).status_code
        for n in ("view_only", "start", "manage")}
    assert codes.pop("manage") != 403
    assert codes == {"view_only": 403, "start": 403}
