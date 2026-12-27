"""Suit les relectures de droits d'une WebSocket ouverte (``ws_auth.close_when_revoked``).

Un test qui dort « le temps de quelques contrôles » échoue sur une machine chargée :
ici, on attend que les contrôles soient FAITS.
"""
import collections
import threading
import time

import pytest
from starlette.websockets import WebSocketDisconnect, WebSocketState

import backend.database as database
from backend.auth import ws_auth

DELAI_MAX = 30          # secondes ; atteint seulement quand un test échoue


def attendre(condition):
    fin = time.monotonic() + DELAI_MAX
    while not condition():
        if time.monotonic() > fin:
            return False
        time.sleep(0.005)
    return True


class Controles:
    """``module`` est celui de l'endpoint. À créer une fois la base de test en place."""

    def __init__(self, monkeypatch, module):
        self.connexions = []                    # côté serveur, dans l'ordre d'ouverture
        self.faits = collections.Counter()      # connexion -> contrôles terminés
        self.pannes = collections.Counter()     # connexion -> prochaines lectures à faire échouer
        fil, surveiller, ouvrir_session = (
            threading.local(), module.close_when_revoked, database.SessionLocal)

        def surveiller_en_comptant(websocket, still_allowed, **options):
            def relire():
                fil.connexion = websocket
                try:
                    return still_allowed()
                finally:
                    fil.connexion = None
                    self.faits[websocket] += 1
            self.connexions.append(websocket)
            return surveiller(websocket, relire, **options)

        def session():
            connexion = getattr(fil, "connexion", None)
            if connexion is not None and self.pannes[connexion] > 0:
                self.pannes[connexion] -= 1
                raise RuntimeError("database is locked")
            return ouvrir_session()

        monkeypatch.setattr(ws_auth, "WS_RECHECK_S", 0.01)
        monkeypatch.setattr(ws_auth, "WS_AUTH_TIMEOUT_S", DELAI_MAX)
        monkeypatch.setattr(module, "close_when_revoked", surveiller_en_comptant)
        monkeypatch.setattr(database, "SessionLocal", session)

    def connexion(self, numero=0):
        """La n-ième connexion ouverte, une fois sa surveillance en route."""
        assert attendre(lambda: len(self.connexions) > numero)
        return self.connexions[numero]

    def reste_ouverte(self, connexion):
        """Vrai si trois contrôles COMMENCÉS après l'appel la laissent ouverte."""
        but = self.faits[connexion] + 4         # le premier était peut-être déjà en cours
        return (attendre(lambda: self.faits[connexion] >= but or not _ouverte(connexion))
                and _ouverte(connexion))

    def code_de_fermeture(self, connexion, client):
        """Code reçu par le client quand le SERVEUR ferme ; None s'il ne ferme pas."""
        if not attendre(lambda: not _ouverte(connexion)):
            return None
        with pytest.raises(WebSocketDisconnect) as fin:
            while True:
                client.receive_json()
        return fin.value.code


def _ouverte(connexion):
    return connexion.application_state is WebSocketState.CONNECTED
