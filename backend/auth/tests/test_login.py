"""Connexion : un refus ne dit pas si le compte existe, ni par son texte ni par son calcul."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.auth import rate_limiter, router, utils
from backend.auth.models import User
from backend.database import Base, get_db


@pytest.fixture
def client(tmp_path):
    engine = create_engine("sqlite:///%s" % (tmp_path / "base.db"), connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    with Session() as db:
        db.add(User(username="ada", hashed_password=utils.hash_password("motdepasse")))
        db.commit()

    def _db():
        with Session() as db:
            yield db

    rate_limiter._attempts.clear()
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[get_db] = _db
    yield TestClient(app)
    rate_limiter._attempts.clear()
    engine.dispose()


@pytest.fixture
def calculs(monkeypatch):
    """Coût de chaque calcul bcrypt mené à son terme (« $2b$12$ »)."""
    faits, vrai = [], utils._bcrypt.checkpw

    def checkpw(mot_de_passe, empreinte):
        resultat = vrai(mot_de_passe, empreinte)   # une empreinte mal formée lèverait ici, sans calcul
        faits.append(empreinte[:7])
        return resultat
    monkeypatch.setattr(utils._bcrypt, "checkpw", checkpw)
    return faits


def test_un_nom_inconnu_coute_le_meme_calcul_qu_un_mauvais_mot_de_passe(client, calculs):
    refus = [client.post("/api/auth/login", data={"username": nom, "password": "faux"})
             for nom in ("ada", "personne")]
    assert [r.status_code for r in refus] == [401, 401]
    assert refus[0].json() == refus[1].json()
    assert calculs == [utils.hash_password("x").encode()[:7]] * 2


def test_le_bon_mot_de_passe_ouvre_toujours(client, calculs):
    assert client.post("/api/auth/login", data={"username": "ada", "password": "motdepasse"}).status_code == 200
    assert len(calculs) == 1


# Une session volée ne doit pas servir à deviner le mot de passe du compte ----------

@pytest.fixture
def changer(client):
    """``changer(actuel, nouveau)`` → statut HTTP, avec la session d'ada."""
    session = client.post("/api/auth/login", data={"username": "ada", "password": "motdepasse"}).json()

    def f(actuel, nouveau="nouveau-mot"):
        r = client.put("/api/auth/change-password",
                       headers={"Authorization": "Bearer " + session["access_token"]},
                       json={"current_password": actuel, "new_password": nouveau})
        session.update(r.json())
        return r.status_code
    return f


def test_changer_de_mot_de_passe_a_la_limite_de_la_connexion(changer, calculs):
    assert [changer("faux-%d" % i) for i in range(5)] == [400] * 5
    del calculs[:]
    assert changer("motdepasse") == 429         # même le bon : on ne sait pas qui essaie
    assert calculs == []


def test_le_bon_mot_de_passe_remet_le_compteur_a_zero(changer):
    assert [changer("faux") for _ in range(4)] == [400] * 4
    assert changer("motdepasse", "court") == 400        # reconnu, mais le nouveau est refusé
    assert changer("motdepasse") == 200
    assert [changer("faux") for _ in range(6)] == [400] * 5 + [429]
