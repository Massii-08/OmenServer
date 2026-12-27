"""Une panne passagère (réseau, DNS, 5xx) ne termine pas une moisson.

En pagination, la frontière ne contient qu'UNE adresse : la consommer sur une
coupure, c'est perdre toute la suite en se disant « terminé ». Tout est hors
ligne : transport httpx factice, DNS factice, horloge avancée par ``sleep``.
"""
import os
import socket

import httpx
import pytest

from backend.bots import harvester_router as hr
from backend.bots.harvester.engine import Engine
from backend.bots.harvester.fetch import FetchError, HttpxFetcher, RateLimiter
from backend.bots.harvester.fetch_stealth import StealthFetcher
from backend.bots.harvester.policy import FieldPolicy
from backend.bots.harvester.recipe import Recipe
from backend.bots.harvester.store import Store

RECIPE = {"item_selector": {"tag": "article"},
          "fields": {"titre": {"selector": {"tag": "b"}, "extract": "text"}}}
PLAN = {"mode": "pagination", "next_selector": {"tag": "nav"}}
UN, DEUX = "http://site.test/1", "http://site.test/2"
PAGES = {"/1": "<article><b>A</b></article><nav><a href='/2'>suite</a></nav>",
         "/2": "<article><b>B</b></article>"}


class Monde(object):
    """Un site de deux pages, en panne pendant ``duree`` s après la première."""

    def __init__(self, tmp_path, monkeypatch, panne, duree):
        self.t, self.depuis, self.panne, self.duree = 0.0, None, panne, duree
        self.store = Store(str(tmp_path / "store.json"))
        self.store.add_todo(UN)
        self.store.save()
        monkeypatch.setattr(socket, "getaddrinfo", self.dns)

    def sleep(self, s):
        self.t += s

    def en_panne(self, genre):
        return (genre == self.panne and self.depuis is not None
                and self.t - self.depuis < self.duree)

    def dns(self, host, port, *a, **kw):
        if self.en_panne("dns"):
            raise socket.gaierror(-3, "Temporary failure in name resolution")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))]

    def repond(self, request):
        if self.en_panne("reseau"):
            raise httpx.ConnectError("coupure")
        if self.en_panne("503"):
            return httpx.Response(503)
        if self.en_panne("404"):
            return httpx.Response(404)
        if request.url.path == "/1":
            self.depuis = self.t
        return httpx.Response(200, text=PAGES[request.url.path])

    def moissonne(self):
        client = httpx.Client(transport=httpx.MockTransport(self.repond))
        Engine(self.store, Recipe.from_dict(RECIPE),
               HttpxFetcher(RateLimiter(0.0), client=client, sleep=self.sleep),
               FieldPolicy(allowed=["titre"]), PLAN, sleep=self.sleep).run()

    def titres(self):
        return [r["titre"] for r in self.store.records()]


@pytest.mark.parametrize("panne", ("dns", "reseau", "503"))
def test_cinq_minutes_de_panne_la_moisson_continue(tmp_path, monkeypatch, panne):
    monde = Monde(tmp_path, monkeypatch, panne, duree=300)
    monde.moissonne()
    assert monde.titres() == ["A", "B"]
    assert monde.store.counts()["todo"] == 0


@pytest.mark.parametrize("panne", ("dns", "reseau", "503"))
def test_panne_sans_fin_la_moisson_reste_a_reprendre(tmp_path, monkeypatch, panne):
    monde = Monde(tmp_path, monkeypatch, panne, duree=10 ** 9)
    avant = 1_000_000_000
    vrai_save = monde.store.save

    def save():
        vrai_save()
        os.utime(monde.store.path, (avant, avant))
    monde.store.save = save
    with pytest.raises(FetchError):
        monde.moissonne()
    assert monde.t < 3600                       # elle ne reste pas à tourner pour rien
    relu = Store.load(monde.store.path)
    assert (relu.next_todo(), relu.counts()["records"]) == (DEUX, 1)
    assert hr._status_from_disk(str(tmp_path), is_alive=lambda p: False) == "interrupted"
    # La date du fichier reste celle du dernier progrès : la reprise au démarrage
    # (24 h au plus) ne se prolonge pas d'elle-même.
    assert os.path.getmtime(monde.store.path) == avant


def test_page_absente_est_consommee_sans_attendre(tmp_path, monkeypatch):
    monde = Monde(tmp_path, monkeypatch, "404", duree=10 ** 9)
    monde.moissonne()
    assert monde.titres() == ["A"] and monde.t < 60
    assert monde.store.counts() == {"todo": 0, "done": 2, "records": 1, "errors": 1}


def test_premiere_page_injoignable_se_voit_tout_de_suite(tmp_path, monkeypatch):
    monde = Monde(tmp_path, monkeypatch, "dns", duree=10 ** 9)
    monde.depuis = 0.0
    with pytest.raises(FetchError):
        monde.moissonne()
    assert monde.t < 60 and monde.store.next_todo() == UN


class _Navigateur(object):
    """Erreurs du vrai navigateur : délai dépassé, « net::ERR_… »."""

    def __init__(self, erreurs):
        self.erreurs, self.url = list(erreurs), None

    def goto(self, url):
        self.url = url
        if url == DEUX and self.erreurs:
            raise self.erreurs.pop(0)

    def title(self):
        return "Page"

    def content(self):
        return PAGES["/" + self.url.rsplit("/", 1)[1]]


def test_navigateur_en_delai_depasse_ne_tue_pas_la_moisson(tmp_path, monkeypatch):
    monde = Monde(tmp_path, monkeypatch, None, 0)
    nav = _Navigateur([TimeoutError("Page.goto: Timeout 60000ms exceeded."),
                       RuntimeError("Page.goto: net::ERR_NAME_NOT_RESOLVED at " + DEUX)])
    Engine(monde.store, Recipe.from_dict(RECIPE),
           StealthFetcher(RateLimiter(0.0), session=nav, sleep=monde.sleep,
                          jitter=lambda: 0.0),
           FieldPolicy(allowed=["titre"]), PLAN, sleep=monde.sleep).run()
    assert monde.titres() == ["A", "B"]
