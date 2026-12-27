"""Un conteneur est remplacé, et la base refuse d'enregistrer le nouveau numéro.

L'ancien ne doit partir qu'une fois le nouveau enregistré : sinon le site garde le numéro
d'un conteneur disparu, et le serveur est perdu pour lui. Le refus arrive à l'écriture,
comme « database is locked » : la session est alors inutilisable jusqu'au rollback.
"""

import re
import sqlite3

import pytest
from sqlalchemy import event
from sqlalchemy.exc import OperationalError

from backend.game_server.models import GameServer
from backend.game_server.tests import test_container_lifecycle as version
from backend.game_server.tests import test_rebuild_ports as ports
from backend.game_server.tests.test_container_lifecycle import docker  # noqa: F401
from backend.game_server.tests.test_settings_applied import OLD, demarrage, omen  # noqa: F401

NUMERO = r"UPDATE game_servers SET .*docker_id"
ANON = "a" * 64


def occuper(session, *requetes, fois=1):
    """La base refuse `fois` fois chaque écriture qui ressemble à l'une de ces requêtes."""
    reste = dict.fromkeys(requetes, fois)

    def refuser(conn, cursor, statement, *_):
        for requete in requetes:
            if reste[requete] and re.match(requete, statement):
                reste[requete] -= 1
                raise OperationalError(statement, {}, sqlite3.OperationalError("database is locked"))
    event.listen(session.kw["bind"], "before_cursor_execute", refuser)
    return reste


def changer_version(client, **corps):
    return client.put("/api/servers/1/version", json=dict(version.VERSION, **corps))


def lu(session):
    with session() as db:
        return db.get(GameServer, 1)


# --- La base refuse : tout revient à l'ancien -----------------------------------

@pytest.mark.parametrize("historique", ["noté", "refusé aussi"])
def test_demarrage_sur_l_ancien_conteneur(omen, demarrage, historique):  # noqa: F811
    status, demarrer = demarrage
    o = omen(status)
    o.memoire(8)
    reste = occuper(o.session, NUMERO, *(["INSERT INTO server_activity"] if historique != "noté" else []))
    reponse = demarrer(o)
    assert reste[NUMERO] == 0
    assert (list(o.docker.items), o.ancien.status) == ([OLD], "running")
    assert (o.serveur.docker_id, o.serveur.status) == (OLD, "running")
    assert [e for e in o.docker.log if e[0] == "start"][1:] == [("start", OLD)]  # une fois, après le nouveau
    if isinstance(reponse, dict):
        assert "anciens réglages" in reponse["warning"]
        assert "base de données" in reponse["warning"] and "SQL" not in reponse["warning"]
    elif status == "running":
        assert reponse, "la tâche a bien redémarré le serveur"

    # Le changement n'est pas perdu : le redémarrage suivant le prend
    o.appeler("post", "restart")
    assert o.env()["MEMORY"] == "8G"


def test_le_matin_garde_l_etat_des_autres_serveurs(omen):  # noqa: F811
    """Le retour arrière d'un serveur n'efface pas ce qui a été vu des précédents."""
    o = omen("exited")
    o.docker.seed("voisin", "omen-voisin")
    with o.session() as db:
        db.add(GameServer(id=0, name="Voisin", game_type="minecraft", docker_id="voisin", status="stopped"))
        db.commit()
    o.memoire(8)
    occuper(o.session, NUMERO)
    o.matin()
    with o.session() as db:
        assert {s.id: s.status for s in db.query(GameServer)} == {0: "running", 1: "running"}


@pytest.mark.parametrize("status", ["running", "exited"])
@pytest.mark.parametrize("reset", [False, True])
def test_changement_de_version(docker, status, reset):  # noqa: F811
    docker.volumes.names.add(ANON)
    ancien = docker.seed(OLD, "omen", [dict(version.DATA, Name=ANON)], status=status)
    client, session = version.make(version.OWNER_ID, server_type="VANILLA", version="1.20", status="running")
    occuper(session, NUMERO)
    r = changer_version(client, reset_data=reset)
    assert r.status_code == 500 and "base de données" in r.json()["detail"]
    assert (list(docker.items), ancien.status, docker.volumes.names) == ([OLD], status, {ANON})
    s = lu(session)
    assert (s.docker_id, s.server_type, s.version, s.status) == (OLD, "VANILLA", "1.20", "running")


def test_changement_de_version_sans_ancien_conteneur(docker):  # noqa: F811
    client, session = version.make(version.OWNER_ID)
    occuper(session, NUMERO)
    assert changer_version(client).status_code == 500
    assert (docker.items, lu(session).docker_id) == ({}, OLD)


@pytest.mark.parametrize("status", ["running", "exited"])
def test_changement_de_port(docker, status):  # noqa: F811
    client, session, ancien = ports.make(docker, status)
    occuper(session, NUMERO)
    r = ports.add(client)
    assert r.status_code == 500 and "base de données" in r.json()["detail"]
    assert (list(docker.items), ancien.status, lu(session).docker_id) == ([OLD], status, OLD)


# --- La base est à jour : plus de retour arrière --------------------------------

def reste_eteint(faux, session):
    """L'ancien, impossible à supprimer, est arrêté pour de bon ; rend le nouveau."""
    ancien, neuf = faux.items.values()
    assert (ancien.id, ancien.status, ancien.redemarrage) == (OLD, "exited", {"Name": "no"})
    assert lu(session).docker_id == neuf.id
    return neuf


def test_demarrage_ancien_impossible_a_supprimer(omen, demarrage):  # noqa: F811
    status, demarrer = demarrage
    o = omen(status)
    o.memoire(8)
    o.docker.fail_remove = OLD
    reponse = demarrer(o)
    neuf = reste_eteint(o.docker, o.session)
    assert (neuf.status, o.serveur.status) == ("running", "running")
    if isinstance(reponse, dict):
        assert reponse["warning"] is None


@pytest.mark.parametrize("status", ["running", "paused"])
def test_version_ancien_impossible_a_supprimer(docker, status):  # noqa: F811
    docker.volumes.names.add(ANON)
    docker.volumes.in_use.add(ANON)  # l'ancien le tient encore
    docker.seed(OLD, "omen", [dict(version.DATA, Name=ANON)], status=status)
    docker.fail_remove = OLD
    client, session = version.make(version.OWNER_ID)
    r = changer_version(client, reset_data=True)
    assert (r.status_code, r.json()["kept_volumes"]) == (200, [ANON])
    assert reste_eteint(docker, session).status == "created"
    assert (lu(session).server_type, lu(session).version) == ("PAPER", "1.21.4")


def test_port_ancien_impossible_a_supprimer(docker):  # noqa: F811
    client, session, _ = ports.make(docker)
    docker.fail_remove = OLD
    assert ports.add(client).status_code == 200
    assert reste_eteint(docker, session).status == "running"
