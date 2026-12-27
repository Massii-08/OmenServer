"""Connexions Diagnostic déjà ouvertes : elles suivent le compte, sa session et son rôle.

Sans surveillance, un compte supprimé garderait la main sur les PC (« Éteindre »,
« Tuer un processus »…) tant que son onglet reste ouvert.
"""
import contextlib
import logging
import time

import jwt
import pytest
from starlette.websockets import WebSocketDisconnect, WebSocketState

from backend.auth import ws_auth
from backend.auth.models import User
from backend.auth.utils import revoke_user_tokens
from backend.config import settings
from backend.sysdoc import ws_router as sd

BOB = 2


@pytest.fixture(autouse=True)
def cadence(monkeypatch):
    monkeypatch.setattr(ws_auth, "WS_RECHECK_S", 0.05, raising=False)


@contextlib.contextmanager
def _ouverte(client, chemin, jeton):
    with client.websocket_connect("/ws/sysdoc" + chemin) as ws:
        ws.send_json({"type": "auth", "token": jeton})
        yield ws


def _ecran(client, headers, compte, machines_de):
    jeton = headers(compte)["Authorization"].split()[1]
    return _ouverte(client, "/viewer/" + machines_de, jeton)


def _attendre(condition, delai=2.0):
    """Attente BORNÉE : sans correction, rien n'arrive jamais."""
    fin = time.monotonic() + delai
    while time.monotonic() < fin:
        if condition():
            return True
        time.sleep(0.01)
    return False


def _cote_serveur(connexions):
    assert _attendre(lambda: connexions())
    return connexions()[0]


def _ecran_de(compte):
    return _cote_serveur(lambda: list(sd.manager.viewers.get(compte, ())))


def _agent_de(compte):
    return _cote_serveur(lambda: list(sd.manager.agents.get(compte, {}).values()))


def _fermee_par_le_serveur(ws_serveur, ws_client):
    if not _attendre(lambda: ws_serveur.application_state is WebSocketState.DISCONNECTED):
        return None
    with pytest.raises(WebSocketDisconnect) as fin:
        while True:
            ws_client.receive_json()
    return fin.value.code


def _dans_la_base(sf, uid, changement):
    db = sf()
    changement(db.get(User, uid))
    db.commit()
    db.close()


def _retrograde(user):
    user.is_admin, user.role = False, "player"


def test_l_ecran_se_ferme_quand_le_mot_de_passe_change(client, headers, sf):
    with _ecran(client, headers, "bob", "bob") as ws:
        serveur = _ecran_de("bob")
        _dans_la_base(sf, BOB, revoke_user_tokens)
        assert _fermee_par_le_serveur(serveur, ws) == 1008


def test_l_ecran_se_ferme_quand_le_compte_est_supprime(client, headers):
    with _ecran(client, headers, "bob", "bob") as ws:
        serveur = _ecran_de("bob")
        assert client.delete("/api/auth/admin/users/%d" % BOB, headers=headers("admin")).status_code == 200
        assert _fermee_par_le_serveur(serveur, ws) == 1008


def test_un_admin_retrograde_ne_voit_plus_les_pc_des_autres(client, headers, sf):
    with _ecran(client, headers, "admin", "bob") as ws, _ecran(client, headers, "admin", "admin") as sien:
        chez_bob, chez_lui = _ecran_de("bob"), _ecran_de("admin")
        _dans_la_base(sf, 1, _retrograde)
        assert _fermee_par_le_serveur(chez_bob, ws) == 1008
        time.sleep(0.2)
        assert chez_lui.application_state is WebSocketState.CONNECTED
        sien.close()


def test_l_agent_d_un_compte_supprime_est_coupe(client, headers):
    admin = headers("admin")
    jeton = client.post("/api/sysdoc/agent-tokens", headers=admin,
                        json={"machine": "pc", "username": "bob"}).json()["token"]
    with _ouverte(client, "/agent/bob/pc", jeton) as ws:
        serveur = _agent_de("bob")
        assert client.delete("/api/auth/admin/users/%d" % BOB, headers=admin).status_code == 200
        assert _fermee_par_le_serveur(serveur, ws) == 1008


def test_ecran_et_agent_en_regle_restent_ouverts(client, headers):
    jeton = client.post("/api/sysdoc/agent-tokens", headers=headers("admin"),
                        json={"machine": "pc", "username": "bob"}).json()["token"]
    with _ouverte(client, "/agent/bob/pc", jeton) as agent:
        _agent_de("bob")
        with _ecran(client, headers, "bob", "bob") as ecran:
            _ecran_de("bob")
            time.sleep(0.4)                     # plusieurs contrôles
            ecran.send_json({"command": "QUERY_STATE", "target_machine": "pc"})
            assert agent.receive_json() == {"command": "QUERY_STATE"}


def test_un_ancien_agent_reste_connecte_sans_remplir_le_journal(client, headers, sf, caplog):
    """Il signe lui-même un JWT à chaque connexion : seul son compte est relu."""
    ancien = jwt.encode({"sub": "bob", "exp": int(time.time()) + 3600}, settings.SECRET_KEY,
                        algorithm="HS256")
    with caplog.at_level(logging.WARNING, logger="omenserver.sysdoc"):
        with _ouverte(client, "/agent/bob/vieux", ancien) as ws:
            serveur = _agent_de("bob")
            _dans_la_base(sf, BOB, revoke_user_tokens)
            time.sleep(0.4)
            assert serveur.application_state is WebSocketState.CONNECTED
            assert len([r for r in caplog.records if "ancien JWT" in r.message]) == 1
            client.delete("/api/auth/admin/users/%d" % BOB, headers=headers("admin"))
            assert _fermee_par_le_serveur(serveur, ws) == 1008
