"""RAM affichée pour un serveur de jeu : celle du jeu, sans le cache disque."""
import types

import pytest

from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.monitoring import container_router

GO = 1024 ** 3


@pytest.mark.parametrize("details", [
    {"inactive_file": 3 * GO},                                           # cgroup v2 (Ubuntu récent)
    {"cache": 4 * GO, "inactive_file": GO, "total_inactive_file": 3 * GO},  # cgroup v1
], ids=["cgroup v2", "cgroup v1"])
def test_la_ram_d_un_serveur_ne_compte_pas_le_cache_disque(monkeypatch, details):
    conteneur = types.SimpleNamespace(status="running", stats=lambda stream: {
        "memory_stats": {"usage": 6 * GO, "limit": 8 * GO, "stats": details}})
    docker = types.SimpleNamespace(containers=types.SimpleNamespace(get=lambda _id: conteneur))
    monkeypatch.setattr(container_router.docker_manager, "_get_docker_client", lambda: docker)
    client, _ = build_client(container_router.router, lambda: OWNER_ID)

    mesures = client.get("/api/servers/1/stats").json()

    assert (mesures["ram_used_mb"], mesures["ram_percent"]) == (3 * 1024, 37.5)
