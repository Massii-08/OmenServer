"""Réseau : ping/urlopen ne doivent jamais tourner sur la boucle asyncio."""

import asyncio
import inspect

import backend.network.models  # noqa: F401
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.network import router as net


def test_aucun_handler_sur_la_boucle_asyncio():
    assert [r.path for r in net.router.routes if inspect.iscoroutinefunction(r.endpoint)] == []


def test_status_et_ping_repondent_pareil_hors_de_la_boucle(monkeypatch):
    def off_loop(value):
        def f(*a, **k):
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return value
            raise AssertionError("appel bloquant exécuté sur la boucle asyncio")
        return f

    monkeypatch.setattr(net, "_ping", off_loop(12.0))
    monkeypatch.setattr(net, "_get_public_ip", off_loop("1.2.3.4"))
    monkeypatch.setattr(net, "_get_local_ip", off_loop("10.0.0.2"))
    client, _ = build_client(net.router, lambda: OWNER_ID)

    assert client.get("/api/network/status").json() == {
        "online": True, "latency_ms": 12.0, "quality": "excellent",
        "quality_label": "🟢 Excellent", "public_ip": "1.2.3.4", "local_ip": "10.0.0.2",
    }
    assert client.post("/api/network/ping").json() == {
        "latency_ms": 12.0, "public_ip": "1.2.3.4", "online": True,
    }
