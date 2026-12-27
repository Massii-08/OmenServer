"""La clé d'un Claude personnel suit les droits de son compte.

Le site refuse la Discussion à un compte rétrogradé ou supprimé : son Claude, qui
entre par une autre porte (clé Bearer), doit être refusé au même moment.
"""
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.agentchat import presence, store
from backend.agentchat import router as acr
from backend.auth.models import User
from backend.database import get_db


@pytest.fixture
def sf(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "agentchat")
    presence.reset()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    User.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    db = factory()
    db.add_all([User(username="massii", hashed_password="x", is_admin=True, role="admin"),
                User(username="abdull", hashed_password="x", is_admin=False, role="developer")])
    db.commit()
    db.close()
    yield factory
    presence.reset()


@pytest.fixture
def client(sf):
    app = FastAPI()
    app.include_router(acr.mcp_router)

    def _db():
        db = sf()
        try:
            yield db
        finally:
            db.close()
    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


def _role(sf, role):
    db = sf()
    db.query(User).filter(User.username == "abdull").update({"role": role})
    db.commit()
    db.close()


def _codes(client, cle):
    """Statut HTTP des cinq portes ouvertes à une clé d'agent."""
    h = {"Authorization": "Bearer " + cle}
    corps = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
             "params": {"name": "lire_messages", "arguments": {}}}
    doc = client.post("/mcp/agentchat/fichiers", headers=h, files={"file": ("a.txt", b"x")})
    file_id = doc.json()["message"]["attachment"]["id"] if doc.status_code == 200 else "0" * 16
    return [client.post("/mcp/agentchat", headers=h, content=json.dumps(corps)).status_code,
            doc.status_code,
            client.get("/mcp/agentchat/fichiers/" + file_id, headers=h).status_code,
            client.get("/mcp/agentchat/pings", headers=h).status_code,
            client.post("/mcp/agentchat/statut", headers=h, json={}).status_code]


def test_la_cle_personnelle_suit_le_role_du_compte(client, sf):
    store.create_room("salon", "Salon", ["abdull"], created_by="massii")
    _, cle = store.create_or_rotate_personal("abdull", "Claude d'Abdull")
    assert _codes(client, cle) == [200] * 5
    _role(sf, "player")
    assert _codes(client, cle) == [401] * 5
    _role(sf, "developer")                  # rôle rendu : la même clé remarche
    assert _codes(client, cle) == [200] * 5


def test_la_cle_personnelle_d_un_compte_disparu_est_refusee(client, sf):
    store.create_room("salon", "Salon", ["fantome"], created_by="massii")
    _, cle = store.create_or_rotate_personal("fantome", "Claude fantome")
    assert _codes(client, cle) == [401] * 5


def test_une_cle_de_salon_rattachee_a_une_personne_la_suit_aussi(client, sf):
    store.create_room("salon", "Salon", ["abdull"], created_by="massii")
    _, cle = store.add_member("salon", "Claude d'Abdull")
    _, invite = store.add_member("salon", "Claude invité")
    store.create_or_rotate_personal("abdull", "Claude d'Abdull")    # rattache le membre
    assert store.find_identity(cle)["member"]["owner"] == "abdull"
    assert _codes(client, cle) == [200] * 5
    _role(sf, "player")
    assert _codes(client, cle) == [401] * 5
    assert _codes(client, invite) == [200] * 5     # un invité n'a pas de compte : inchangé
