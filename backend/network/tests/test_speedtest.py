"""Test de débit : réservé à l'administrateur, un seul à la fois."""
from fastapi import HTTPException

import backend.network.models  # noqa: F401
from backend.auth.models import User
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, build_client
from backend.network import router as net


def test_admin_seul_et_un_a_la_fois(monkeypatch):
    refus = []

    def panne(*a, **k):
        raise OSError("hors ligne")

    def ping_pendant_le_test():
        # Un second appel arrive alors que le premier tourne.
        try:
            net.run_speedtest(db=None, user=User(is_admin=True))
        except HTTPException as e:
            refus.append(e.status_code)

    monkeypatch.setattr(net, "_get_public_ip", lambda: "1.2.3.4")
    monkeypatch.setattr(net.urllib.request, "urlopen", panne)  # aucun réseau
    qui = [INTRUDER_ID]
    client, _ = build_client(net.router, lambda: qui[0])

    monkeypatch.setattr(net, "_ping", panne)
    assert client.post("/api/network/speedtest").status_code == 403

    qui[0] = ADMIN_ID
    # Une erreur en cours de test rend le verrou.
    assert client.post("/api/network/speedtest").status_code == 500

    def ping():
        if not refus:
            monkeypatch.setattr(net, "_ping", lambda: 1.0)  # pas de récursion sans le verrou
            ping_pendant_le_test()
        return 1.0

    monkeypatch.setattr(net, "_ping", ping)
    assert client.post("/api/network/speedtest").status_code == 200
    assert refus == [409]
    assert client.post("/api/network/speedtest").status_code == 200
