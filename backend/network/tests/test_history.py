"""Historique réseau : la période demandée est bornée, d'une heure à un an."""
import pytest

import backend.network.models  # noqa: F401
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.network import router as net


@pytest.mark.parametrize("heures, statut", [
    (1, 200), (8760, 200), (0, 422), (-5, 422), (8761, 422), (10 ** 12, 422),
])
def test_la_periode_est_bornee(heures, statut):
    client, _ = build_client(net.router, lambda: OWNER_ID)
    client = type(client)(client.app, raise_server_exceptions=False)
    assert client.get("/api/network/history", params={"hours": heures}).status_code == statut


def test_sans_periode_les_dernieres_24_heures():
    client, _ = build_client(net.router, lambda: OWNER_ID)
    assert client.get("/api/network/history").json() == {"period_hours": 24, "count": 0, "logs": []}
