"""Tests du garde anti-SSRF des requêtes sortantes (backend/net_guard.py).

Le resolver DNS est INJECTABLE -> tests 100% offline/déterministes (pas de vrai
DNS). On vérifie que loopback/privé/link-local/multicast/réservé sont rejetés,
que seul http(s) passe, et que l'allowlist d'hôtes fonctionne.
"""
import socket

import httpx
import pytest
import requests

from backend import net_guard as ng


# --- resolver factice : mappe un host -> IP(s) sans toucher au réseau ---
def _fake_resolver(mapping):
    def resolve(host):
        if host not in mapping:
            raise OSError("name resolution failed: {0}".format(host))
        return list(mapping[host])
    return resolve


def test_loopback_is_unsafe():
    r = _fake_resolver({"localhost": ["127.0.0.1"]})
    assert ng.is_public_url("http://localhost/x", resolver=r) is False


def test_explicit_loopback_ip_is_unsafe():
    assert ng.is_public_url("http://127.0.0.1:8000/api", resolver=_fake_resolver({})) is False


def test_link_local_metadata_is_unsafe():
    assert ng.is_public_url("http://169.254.169.254/latest/meta-data",
                            resolver=_fake_resolver({})) is False


def test_private_rfc1918_is_unsafe():
    for ip in ("10.0.0.5", "192.168.1.5", "172.16.0.1"):
        assert ng.is_public_url("http://" + ip + "/", resolver=_fake_resolver({})) is False


def test_ipv6_loopback_is_unsafe():
    assert ng.is_public_url("http://[::1]/", resolver=_fake_resolver({})) is False


def test_non_http_scheme_is_unsafe():
    for u in ("file:///etc/passwd", "ftp://host/x", "gopher://h/", "dict://h/"):
        assert ng.is_public_url(u, resolver=_fake_resolver({"host": ["1.2.3.4"]})) is False


def test_hostname_resolving_to_private_is_unsafe():
    # DNS-rebinding style : un nom public qui pointe vers une IP interne -> bloqué
    r = _fake_resolver({"evil.example.com": ["192.168.0.10"]})
    assert ng.is_public_url("http://evil.example.com/", resolver=r) is False


def test_hostname_with_mixed_ips_blocked_if_any_private():
    r = _fake_resolver({"sneaky.com": ["1.2.3.4", "127.0.0.1"]})
    assert ng.is_public_url("http://sneaky.com/", resolver=r) is False


def test_public_url_is_safe():
    r = _fake_resolver({"example.com": ["93.184.216.34"]})
    assert ng.is_public_url("https://example.com/page", resolver=r) is True


def test_unresolvable_host_is_unsafe():
    assert ng.is_public_url("https://does-not-exist.invalid/", resolver=_fake_resolver({})) is False


def test_assert_public_url_raises_on_internal():
    with pytest.raises(ng.UnsafeUrlError):
        ng.assert_public_url("http://127.0.0.1/", resolver=_fake_resolver({}))


def test_assert_public_url_ok_on_public():
    r = _fake_resolver({"example.com": ["93.184.216.34"]})
    ng.assert_public_url("https://example.com/", resolver=r)  # ne lève pas


def test_host_allowed_suffix_match():
    assert ng.host_allowed("https://media.forgecdn.net/files/1/2/mod.jar",
                           ("forgecdn.net", "cdn.modrinth.com")) is True
    assert ng.host_allowed("https://cdn.modrinth.com/data/x.jar",
                           ("forgecdn.net", "cdn.modrinth.com")) is True


def test_host_allowed_rejects_lookalike():
    # un attaquant ne doit pas passer avec forgecdn.net.evil.com
    assert ng.host_allowed("https://forgecdn.net.evil.com/x",
                           ("forgecdn.net",)) is False
    assert ng.host_allowed("http://127.0.0.1/forgecdn.net", ("forgecdn.net",)) is False


# --- L'hôte jugé est celui que la bibliothèque va joindre ---------------------

IP_PUBLIQUE = "93.184.216.34"


class _Lecteurs:
    """La garde, requests et httpx, chacun avec sa façon de lire une adresse.

    Tous passent par getaddrinfo : on note le nom demandé, et rien ne sort de la
    machine (la garde reçoit une IP publique, les bibliothèques une panne DNS).
    """

    def __init__(self, monkeypatch):
        self._demandes = []
        monkeypatch.setattr(socket, "getaddrinfo", self._getaddrinfo)
        session = requests.Session()
        session.trust_env = False
        self._bibliotheques = {"requests": session.get,
                               "httpx": httpx.Client(trust_env=False).get}

    def _getaddrinfo(self, host, port, *_args, **_kwargs):
        self._demandes.append(host)
        if port is None:  # la garde demande un nom seul, les bibliothèques un nom et un port
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (IP_PUBLIQUE, 0))]
        raise socket.gaierror("pas de réseau dans les tests")

    def juge(self, url):
        """Le nom que la garde a trouvé public, ou None si elle refuse l'adresse."""
        self._demandes.clear()
        return self._demandes[0] if ng.is_public_url(url) else None

    def vises(self, url):
        """{bibliothèque: hôte qu'elle irait joindre}, sans celles qui refusent."""
        cibles = {}
        for nom, get in self._bibliotheques.items():
            self._demandes.clear()
            try:
                get(url)
            except Exception:
                pass  # panne DNS ou adresse refusée : seul le nom demandé compte
            if self._demandes:
                cibles[nom] = self._demandes[0]
        return cibles


@pytest.fixture()
def lecteurs(monkeypatch):
    return _Lecteurs(monkeypatch)


CDN = ("forgecdn.net",)

_SIGNES = ["", "/", "\\", "?", "#", "@", ":", ";", ",", "&", "|", "[", "]", " ", "\t", "\r", "\n",
           "\x00", "\x7f", "%", "%00", "%2f", "%5c", "%40", "%23",
           "\u3002", "\uff0e", "\uff0f", "\uff3c", "\uff20", "\uff1f", "\uff03", "\uff1a",
           "\u00a0", "\u00ad", "\u200b", "\u200d", "\u2028", "\ufeff"]
_FORMES = ["http://{a}{s}{b}/x.jar", "http://{a}{s}@{b}/x.jar", "http://{a}@{s}{b}/x.jar",
           "http://{a}/{s}@{b}/x.jar", "http://{a}:80{s}@{b}:8000/x.jar", "http://{s}{a}@{b}/x.jar",
           "http:{s}//{a}@{b}/x.jar", "{s}http://{a}/@{b}/x.jar"]


def _melanges():
    """Deux hôtes dans une même adresse, séparés par tout ce qui peut l'être."""
    for a, b in (("media.forgecdn.net", "127.0.0.1"), ("127.0.0.1", "media.forgecdn.net")):
        for signe in _SIGNES:
            for forme in _FORMES:
                yield forme.format(a=a, b=b, s=signe)


def test_l_hote_juge_est_celui_que_les_bibliotheques_visent(lecteurs):
    ecarts, acceptees = [], 0
    for url in _melanges():
        juge, du_cdn = lecteurs.juge(url), ng.host_allowed(url, CDN)
        if not (juge or du_cdn):
            continue
        acceptees += 1
        for nom, cible in lecteurs.vises(url).items():
            if (juge and cible != juge) or (du_cdn and not cible.endswith(".forgecdn.net")):
                ecarts.append((url, nom, cible))
    assert ecarts == []
    assert acceptees  # la série contient aussi des adresses saines


@pytest.mark.parametrize("url, hote", [
    ("https://example.com", "example.com"),
    ("https://Example.COM/Page?a=b@c#d@e", "example.com"),
    ("https://example.com?q=1", "example.com"),
    ("http://example.com:8080/x", "example.com"),
    ("https://edge.forgecdn.net/files/1/2/Mon Mod [1.21] (v2).jar", "edge.forgecdn.net"),
    ("https://münchen.de/", "xn--mnchen-3ya.de"),
    ("https://xn--mnchen-3ya.de/", "xn--mnchen-3ya.de"),
    ("https://日本語.jp/", "xn--wgv71a119e.jp"),
    ("http://93.184.216.34/x", "93.184.216.34"),
    ("http://[2606:4700::1111]:8080/x", "2606:4700::1111"),
])
def test_une_adresse_normale_passe(lecteurs, url, hote):
    assert ng.is_public_url(url) is True
    assert lecteurs.vises(url) == {"requests": hote, "httpx": hote}


@pytest.mark.parametrize("url", [
    "http://media.forgecdn.net\\x.jar", "http:\\\\media.forgecdn.net/x.jar",
    "http://media.forgecdn.net /x.jar", " http://media.forgecdn.net/x.jar",
    "http://media.forge\tcdn.net/x.jar", "http://media.forgecdn.net/x\n.jar",
    "http://moi@media.forgecdn.net/x.jar", "http://moi:secret@media.forgecdn.net/x.jar",
    "http://media%2eforgecdn.net/x.jar", "http://media\u3002forgecdn.net/x.jar",
    "http://ma\u00dfe.forgecdn.net/x.jar", "http://me\u00addia.forgecdn.net/x.jar",
    "http:///media.forgecdn.net/x.jar", "http:media.forgecdn.net/x.jar", "//media.forgecdn.net/x.jar",
])
def test_une_adresse_a_deux_lectures_est_refusee(lecteurs, url):
    assert ng.is_public_url(url) is False
    assert ng.host_allowed(url, CDN) is False


@pytest.mark.parametrize("url", [
    None, 12, "", "http://", "http://media..forgecdn.net/", "http://" + "a" * 64 + ".forgecdn.net/",
])
def test_une_adresse_illisible_est_refusee_sans_erreur(url):
    assert ng.is_public_url(url) is False
    assert ng.host_allowed(url, CDN) is False


@pytest.mark.parametrize("ip, publique", [
    ("100.63.255.255", True), ("100.64.0.1", False), ("100.127.255.254", False), ("100.128.0.1", True),
    ("fec0::1", False), ("::ffff:10.0.0.1", False), ("224.0.0.1", False), ("240.0.0.1", False),
    ("2606:4700::1111", True),
])
def test_seule_une_ip_joignable_par_tous_est_publique(ip, publique):
    # 100.64.0.0/10 (réseaux partagés, VPN) et fec0::/10 ne sont pas sur Internet
    assert ng._ip_is_public(ip) is publique
