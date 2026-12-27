"""Connexions Diagnostic déjà ouvertes : elles suivent le compte, sa session et son rôle.

Sans surveillance, un compte supprimé garderait la main sur les PC (« Éteindre »,
« Tuer un processus »…) tant que son onglet reste ouvert.
"""
import contextlib
import logging
import time

import jwt
import pytest

from backend.auth.models import User
from backend.auth.utils import revoke_user_tokens
from backend.config import settings
from backend.sysdoc import ws_router as sd
from backend.tests.connexions_ouvertes import Controles, attendre

BOB = 2


@pytest.fixture
def controles(client, monkeypatch):
    return Controles(monkeypatch, sd)


@contextlib.contextmanager
def _ouverte(client, chemin, jeton):
    with client.websocket_connect("/ws/sysdoc" + chemin) as ws:
        ws.send_json({"type": "auth", "token": jeton})
        yield ws


def _ecran(client, headers, compte, machines_de):
    jeton = headers(compte)["Authorization"].split()[1]
    return _ouverte(client, "/viewer/" + machines_de, jeton)


def _agent(client, headers, compte, machine):
    jeton = client.post("/api/sysdoc/agent-tokens", headers=headers("admin"),
                        json={"machine": machine, "username": compte}).json()["token"]
    return _ouverte(client, "/agent/%s/%s" % (compte, machine), jeton)


def _dans_la_base(sf, uid, changement):
    db = sf()
    changement(db.get(User, uid))
    db.commit()
    db.close()


def _retrograde(user):
    user.is_admin, user.role = False, "player"


def _supprimer(client, headers, uid):
    assert client.delete("/api/auth/admin/users/%d" % uid, headers=headers("admin")).status_code == 200


def test_l_ecran_se_ferme_quand_le_mot_de_passe_change(client, headers, sf, controles):
    with _ecran(client, headers, "bob", "bob") as ws:
        ecran = controles.connexion()
        _dans_la_base(sf, BOB, revoke_user_tokens)
        assert controles.code_de_fermeture(ecran, ws) == 1008


def test_l_ecran_se_ferme_quand_le_compte_est_supprime(client, headers, controles):
    with _ecran(client, headers, "bob", "bob") as ws:
        ecran = controles.connexion()
        _supprimer(client, headers, BOB)
        assert controles.code_de_fermeture(ecran, ws) == 1008


def test_un_admin_retrograde_ne_voit_plus_les_pc_des_autres(client, headers, sf, controles):
    with _ecran(client, headers, "admin", "bob") as ws:
        chez_bob = controles.connexion(0)
        with _ecran(client, headers, "admin", "admin"):
            chez_lui = controles.connexion(1)
            _dans_la_base(sf, 1, _retrograde)
            assert controles.code_de_fermeture(chez_bob, ws) == 1008
            assert controles.reste_ouverte(chez_lui)


def test_l_agent_d_un_compte_supprime_est_coupe(client, headers, controles):
    with _agent(client, headers, "bob", "pc") as ws:
        agent = controles.connexion()
        _supprimer(client, headers, BOB)
        assert controles.code_de_fermeture(agent, ws) == 1008


def test_ecran_et_agent_en_regle_restent_ouverts(client, headers, controles):
    with _agent(client, headers, "bob", "pc") as agent:
        pc = controles.connexion(0)
        with _ecran(client, headers, "bob", "bob") as ws:
            ecran = controles.connexion(1)
            assert controles.reste_ouverte(ecran) and controles.reste_ouverte(pc)
            ws.send_json({"command": "QUERY_STATE", "target_machine": "pc"})
            assert agent.receive_json() == {"command": "QUERY_STATE"}


def test_une_base_occupee_un_instant_ne_coupe_ni_l_ecran_ni_les_agents(client, headers, controles):
    with _agent(client, headers, "bob", "pc"):
        pc = controles.connexion(0)
        with _ecran(client, headers, "bob", "bob"):
            ecran = controles.connexion(1)
            controles.pannes.update({pc: 2, ecran: 2})
            assert attendre(lambda: not +controles.pannes)
            assert controles.reste_ouverte(ecran) and controles.reste_ouverte(pc)


@pytest.mark.parametrize("ouvrir, chemin", [(_ecran, "bob"), (_agent, "pc")])
def test_trois_lectures_ratees_de_suite_ferment(client, headers, controles, ouvrir, chemin):
    with ouvrir(client, headers, "bob", chemin) as ws:
        connexion = controles.connexion()
        controles.pannes[connexion] = 100
        assert controles.code_de_fermeture(connexion, ws) == 1008
        assert controles.pannes[connexion] == 97


def test_un_ancien_agent_reste_connecte_sans_remplir_le_journal(client, headers, sf, controles, caplog):
    """Il signe lui-même un JWT à chaque connexion : seul son compte est relu."""
    ancien = jwt.encode({"sub": "bob", "exp": int(time.time()) + 3600}, settings.SECRET_KEY,
                        algorithm="HS256")
    with caplog.at_level(logging.WARNING, logger="omenserver.sysdoc"):
        with _ouverte(client, "/agent/bob/vieux", ancien) as ws:
            agent = controles.connexion()
            _dans_la_base(sf, BOB, revoke_user_tokens)
            assert controles.reste_ouverte(agent)
            assert len([r for r in caplog.records if "ancien JWT" in r.message]) == 1
            _supprimer(client, headers, BOB)
            assert controles.code_de_fermeture(agent, ws) == 1008
