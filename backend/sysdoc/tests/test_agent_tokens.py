"""Jetons d'agent sysdoc : un jeton = un utilisateur + une machine, rien d'autre."""
import hashlib
import json
import re

import pytest
from starlette.websockets import WebSocketDisconnect

from backend.auth.models import User
from backend.auth.utils import create_access_token, create_user_token
from backend.config import settings
from backend.sysdoc import ws_router as sd
from backend.sysdoc.models import AgentToken

URL = "/api/sysdoc/agent-tokens"


def _create(client, headers, machine="gaming-pc", **extra):
    r = client.post(URL, json=dict({"machine": machine}, **extra), headers=headers("admin"))
    assert r.status_code == 200, r.text
    return r.json()


def _auth(ws, token):
    ws.send_text(json.dumps({"type": "auth", "token": token}))


def _connected(client, path, token):
    """Vrai si l'agent est ENREGISTRÉ par le hub (pas seulement accepté)."""
    user, machine = path.split("/")
    with client.websocket_connect("/ws/sysdoc/agent/" + path) as ws:
        _auth(ws, token)
        return _wait_registered(client, user, machine)


def _wait_registered(client, user, machine):
    import time
    for _ in range(50):
        if machine in sd.manager.list_machines(user):
            return True
        time.sleep(0.02)
    return False


def _refused(client, url, token=None):
    with client.websocket_connect(url) as ws:
        if token is not None:
            _auth(ws, token)
        with pytest.raises(WebSocketDisconnect) as ei:
            ws.receive_text()
    assert ei.value.code == 1008


# --- Création / stockage ------------------------------------------------------

def test_creation_renvoie_le_jeton_une_fois_et_ne_stocke_que_le_hachage(client, headers, sf):
    body = _create(client, headers)
    token = body["token"]
    assert re.match(r"^oma_[A-Za-z0-9_-]{43}$", token)      # 32 octets = 256 bits
    assert (body["username"], body["machine"]) == ("admin", "gaming-pc")
    row = sf().query(AgentToken).one()
    assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
    assert token not in repr([getattr(row, c.name) for c in AgentToken.__table__.columns])
    listing = client.get(URL, headers=headers("admin"))
    assert token not in listing.text and row.token_hash not in listing.text
    item = listing.json()["tokens"][0]
    assert item["machine"] == "gaming-pc" and item["last_used_at"] is None


def test_reponse_de_creation_non_mise_en_cache(client, headers):
    r = client.post(URL, json={"machine": "pc"}, headers=headers("admin"))
    assert r.headers["cache-control"] == "no-store"


def test_routes_reservees_aux_admins(client, headers):
    tid = _create(client, headers)["id"]
    bob = headers("bob")
    assert client.post(URL, json={"machine": "pc"}, headers=bob).status_code == 403
    assert client.get(URL, headers=bob).status_code == 403
    assert client.delete("%s/%d" % (URL, tid), headers=bob).status_code == 403
    assert client.get(URL).status_code == 401


@pytest.mark.parametrize("machine", ["", "a b", "../x", "a/b", "é", "x" * 129, "pc\n"])
def test_nom_de_machine_invalide(client, headers, machine):
    r = client.post(URL, json={"machine": machine}, headers=headers("admin"))
    assert r.status_code == 400


def test_creation_pour_un_autre_compte(client, headers):
    body = _create(client, headers, username="bob")
    assert body["username"] == "bob"
    assert _connected(client, "bob/gaming-pc", body["token"])
    r = client.post(URL, json={"machine": "pc", "username": "inconnu"}, headers=headers("admin"))
    assert r.status_code == 404


# --- Portée du jeton ----------------------------------------------------------

def test_jeton_valide_connecte_et_date_la_derniere_utilisation(client, headers):
    token = _create(client, headers)["token"]
    assert _connected(client, "admin/gaming-pc", token)
    assert client.get(URL, headers=headers("admin")).json()["tokens"][0]["last_used_at"]


def test_jeton_refuse_pour_une_autre_machine_ou_un_autre_compte(client, headers):
    token = _create(client, headers)["token"]
    _refused(client, "/ws/sysdoc/agent/admin/autre-pc", token)
    _refused(client, "/ws/sysdoc/agent/bob/gaming-pc", token)


def test_jeton_revoque_refuse(client, headers):
    body = _create(client, headers)
    r = client.delete("%s/%d" % (URL, body["id"]), headers=headers("admin"))
    assert r.status_code == 200
    _refused(client, "/ws/sysdoc/agent/admin/gaming-pc", body["token"])
    assert client.get(URL, headers=headers("admin")).json()["tokens"] == []
    assert client.delete(URL + "/999", headers=headers("admin")).status_code == 404


def test_revocation_coupe_la_connexion_en_cours(client, headers):
    body = _create(client, headers)
    with client.websocket_connect("/ws/sysdoc/agent/admin/gaming-pc") as ws:
        _auth(ws, body["token"])
        assert _wait_registered(client, "admin", "gaming-pc")
        assert client.get(URL, headers=headers("admin")).json()["tokens"][0]["online"] is True
        client.delete("%s/%d" % (URL, body["id"]), headers=headers("admin"))
        with pytest.raises(WebSocketDisconnect) as ei:
            ws.receive_text()
    assert ei.value.code == 1008


def test_recreer_un_jeton_remplace_celui_de_la_machine(client, headers):
    first = _create(client, headers)["token"]
    second = _create(client, headers)["token"]
    _refused(client, "/ws/sysdoc/agent/admin/gaming-pc", first)
    assert _connected(client, "admin/gaming-pc", second)
    assert len(client.get(URL, headers=headers("admin")).json()["tokens"]) == 1


def test_jeton_agent_inutilisable_comme_jeton_utilisateur(client, headers):
    token = _create(client, headers)["token"]
    assert client.get("/api/auth/me", headers={"Authorization": "Bearer " + token}).status_code == 401
    assert client.get(URL, headers={"Authorization": "Bearer " + token}).status_code == 401
    _refused(client, "/ws/sysdoc/viewer/admin", token)


def test_jeton_agent_jamais_accepte_dans_l_url(client, headers):
    token = _create(client, headers)["token"]
    _refused(client, "/ws/sysdoc/agent/admin/gaming-pc?token=" + token)


@pytest.mark.parametrize("route", ["/api/auth/admin/users/2", "/api/auth/users/2"])
def test_supprimer_un_compte_supprime_ses_jetons(client, headers, sf, route):
    """SQLite réutilise les identifiants : un nouveau compte hériterait du jeton."""
    _create(client, headers, username="bob")
    assert client.delete(route, headers=headers("admin")).status_code == 200
    assert sf().query(User).filter(User.username == "bob").first() is None
    assert sf().query(AgentToken).count() == 0


# --- Transition : agents qui signent encore avec SECRET_KEY -------------------

def _legacy(username="admin"):
    return create_access_token({"sub": username})


def test_ancien_agent_accepte_par_defaut_avec_avertissement(client, caplog):
    token = _legacy()
    with caplog.at_level("WARNING", logger="omenserver.sysdoc"):
        with client.websocket_connect("/ws/sysdoc/agent/admin/vieux-pc?token=" + token) as ws:
            ws.send_text(json.dumps({"type": "agent_state", "data": {}}))
            assert _wait_registered(client, "admin", "vieux-pc")
    warnings = [r.getMessage() for r in caplog.records if "vieux-pc" in r.getMessage()]
    assert len(warnings) == 1
    assert token not in caplog.text


def test_ancien_secret_accepte_aussi_en_premier_message(client):
    assert _connected(client, "admin/vieux-pc", _legacy())


@pytest.mark.parametrize("value", ["0", "false", "no", "off", " OFF "])
def test_ancien_agent_refuse_quand_la_transition_est_fermee(client, headers, monkeypatch, value):
    monkeypatch.setenv("OMEN_LEGACY_AGENT_JWT", value)
    _refused(client, "/ws/sysdoc/agent/admin/vieux-pc?token=" + _legacy())
    _refused(client, "/ws/sysdoc/agent/admin/vieux-pc", _legacy())
    assert _connected(client, "admin/gaming-pc", _create(client, headers)["token"])


def test_ancien_agent_du_mauvais_compte_ou_compte_inconnu(client):
    _refused(client, "/ws/sysdoc/agent/admin/pc?token=" + _legacy("bob"))
    _refused(client, "/ws/sysdoc/agent/fantome/pc?token=" + _legacy("fantome"))


def test_ancien_agent_survit_au_changement_de_mot_de_passe_pas_un_jeton_de_session(client, sf):
    """L'agent signe lui-même et ne connaît pas token_version : ne pas le couper.
    Un jeton de SESSION périmé (champ « tv »), lui, est refusé partout."""
    db = sf()
    user = db.query(User).filter(User.username == "admin").one()
    session_token = create_user_token(user)
    user.token_version = 1
    db.commit()
    assert _connected(client, "admin/vieux-pc", _legacy())
    _refused(client, "/ws/sysdoc/agent/admin/pc?token=" + session_token)


# --- /me ----------------------------------------------------------------------

def test_me_ne_renvoie_jamais_la_cle(client, headers):
    for who in ("admin", "bob"):
        r = client.get("/api/sysdoc/me", headers=headers(who))
        assert r.status_code == 200
        assert "secret_key" not in r.json()
        assert settings.SECRET_KEY not in r.text
