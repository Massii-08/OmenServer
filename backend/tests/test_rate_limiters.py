"""Qui est compté par les limiteurs de débit ? Toute la chaîne de production :
uvicorn (``proxy_headers``), le limiteur général, puis celui de la connexion.

Deux chemins mènent au port 8000 : le tunnel Cloudflare, qui arrive depuis la
machine elle-même, et le réseau local (ou un conteneur), en direct.
"""
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from backend import rate_limiter as general
from backend.auth import rate_limiter as connexion


@pytest.fixture
def visite(monkeypatch):
    """``visite(pair, chemin, **en-têtes)`` → statut HTTP."""
    monkeypatch.setattr(general, "_store", general.RateLimitStore())
    connexion._attempts.clear()
    app = FastAPI()
    app.middleware("http")(general.rate_limit_middleware)

    @app.get("/api/quelconque")
    def quelconque():
        return {}

    @app.post("/api/auth/login")
    def login(request: Request):
        connexion.check_rate_limit(request)
        return {}

    chaine = ProxyHeadersMiddleware(app)            # le réglage par défaut d'uvicorn

    def f(pair, chemin="/api/auth/login", **entetes):
        client = TestClient(chaine, client=(pair, 40000))
        methode = "POST" if chemin.endswith("login") else "GET"
        return client.request(methode, chemin, headers={
            k.replace("_", "-"): v for k, v in entetes.items()}).status_code
    yield f
    connexion._attempts.clear()


def _tunnel(ip):
    """En-têtes posés par Cloudflare pour le visiteur ``ip``."""
    return {"CF_Connecting_IP": ip, "X_Forwarded_For": ip}


def test_par_le_tunnel_chaque_visiteur_a_son_compteur(visite):
    assert [visite("127.0.0.1", **_tunnel("203.0.113.7")) for _ in range(6)] == [200] * 5 + [429]
    assert visite("127.0.0.1", **_tunnel("203.0.113.8")) == 200


def test_le_tunnel_n_est_jamais_exempte_comme_un_programme_local(visite, monkeypatch):
    monkeypatch.setitem(general.RATE_LIMITS, "api", (3, 60))
    # Un visiteur qui ajoute son propre X-Forwarded-For : Cloudflare écrit à la suite.
    entetes = dict(_tunnel("203.0.113.7"), X_Forwarded_For="127.0.0.1, 203.0.113.7")
    assert [visite("127.0.0.1", "/api/quelconque", **entetes) for _ in range(4)] == [200] * 3 + [429]
    # Sans X-Forwarded-For, l'en-tête de Cloudflare suffit.
    entetes = {"CF_Connecting_IP": "203.0.113.9"}
    assert [visite("127.0.0.1", "/api/quelconque", **entetes) for _ in range(4)] == [200] * 3 + [429]
    # Un programme de la machine, sans en-tête, reste exempté.
    assert [visite("127.0.0.1", "/api/quelconque") for _ in range(4)] == [200] * 4


def test_un_en_tete_ne_change_pas_l_adresse_d_un_appareil_du_reseau_local(visite, monkeypatch):
    monkeypatch.setitem(general.RATE_LIMITS, "api", (3, 60))
    assert [visite("192.168.1.50", "/api/quelconque", CF_Connecting_IP="127.0.0.1")
            for _ in range(4)] == [200] * 3 + [429]
    assert [visite("192.168.1.50", CF_Connecting_IP="203.0.113.%d" % i)
            for i in range(6)] == [200] * 5 + [429]


def test_un_appareil_du_reseau_local_ne_bloque_pas_un_visiteur(visite):
    for _ in range(6):
        visite("192.168.1.50", **_tunnel("203.0.113.7"))
    assert visite("127.0.0.1", **_tunnel("203.0.113.7")) == 200


def test_changer_d_adresse_dans_son_reseau_ipv6_ne_remet_pas_a_zero(visite):
    """Une seule connexion Internet dispose de tout un /64."""
    assert [visite("127.0.0.1", **_tunnel("2001:db8:1:2::%x" % i))
            for i in range(1, 7)] == [200] * 5 + [429]
    assert visite("127.0.0.1", **_tunnel("2001:db8:1:3::1")) == 200


def test_les_adresses_ipv4_ecrites_en_ipv6_restent_distinctes(visite):
    assert [visite("::ffff:192.0.2.1") for _ in range(6)] == [200] * 5 + [429]
    assert visite("::ffff:192.0.2.2") == 200
