"""Opérateurs, liste blanche et bannis : ce que le site annonce est vrai dans le jeu.

Minecraft Java reconnaît un joueur à son UUID, jamais à son pseudo ; allumé, il garde
ses listes en mémoire et réécrit le fichier entier à chaque changement.
"""

import json
from urllib.parse import quote

import pytest

from backend.game_server import players_router
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.faux_docker import FauxConteneur, brancher

BASE = "/api/servers/1/players"
LISTES = {"ops": "/data/ops.json", "whitelist": "/data/whitelist.json", "banned": "/data/banned-players.json"}
SANS_UUID = "00000000-0000-0000-0000-000000000000"
# Les comptes que Minecraft sait retrouver (Mojang, et Bedrock par Floodgate)
COMPTES = {"Steve": "8667ba71-b85a-4004-af54-457a9734eed7",
           "Alex": "ec561538-f3fd-461d-aff5-086b22154bce",
           ".Bedrock_1": "00000000-0000-0000-0009-01f64f65c7c3"}


class FauxMinecraft(FauxConteneur):
    COMMANDES = {  # commande -> (liste, ajoute ?, oui, non)
        "op": ("ops", True, "Made {} a server operator", "Nothing changed. The player already is an operator"),
        "deop": ("ops", False, "Made {} no longer a server operator", "Nothing changed. The player is not an operator"),
        "whitelist add": ("whitelist", True, "Added {} to the whitelist", "Player is already whitelisted"),
        "whitelist remove": ("whitelist", False, "Removed {} from the whitelist", "Player is not whitelisted"),
        "ban": ("banned", True, "Banned {}", "Nothing changed. The player is already banned"),
        "pardon": ("banned", False, "Unbanned {}", "Nothing changed. The player isn't banned"),
    }

    def demarrer(self):
        self.status = "running"
        self.memoire = {liste: {p["uuid"]: p for p in self.fichier(liste)} for liste in LISTES}

    def eteindre(self):
        self.status = "exited"

    def fichier(self, liste):
        return json.loads(self.lire(LISTES[liste])) if self.existe(LISTES[liste]) else []

    def poser(self, liste, *joueurs):
        self.ecrire(LISTES[liste], json.dumps([{"uuid": u, "name": n} for n, u in joueurs]).encode())

    def connaitre(self, *pseudos):
        self.ecrire("/data/usercache.json", json.dumps(
            [{"name": p, "uuid": COMPTES[p], "expiresOn": "2027-01-27 10:00:00 +0100"} for p in pseudos]).encode())

    def reconnait(self, liste, pseudo):
        return COMPTES[pseudo] in self.memoire[liste]

    @property
    def commandes(self):
        return [c[1:] for c in self.journal if c[0] == "rcon-cli"]

    def _rcon(self, cmd):
        if not self.rcon:
            return 1, b"Failed to connect to RCON: dial tcp [::1]:25575: connect: connection refused", b""
        texte = " ".join(cmd[1:])
        verbe = next(v for v in self.COMMANDES if texte.startswith(f"{v} "))
        pseudo, _, raison = texte[len(verbe) + 1:].partition(" ")
        compte = next((c for c in COMPTES if c.lower() == pseudo.lower()), None)
        if not compte:
            return 0, b"\x1b[31mThat player does not exist\x1b[0m\n", b""
        liste, ajoute, oui, non = self.COMMANDES[verbe]
        if ajoute == self.reconnait(liste, compte):
            return 0, non.encode(), b""
        if ajoute:
            self.memoire[liste][COMPTES[compte]] = {"uuid": COMPTES[compte], "name": compte, "reason": raison}
        else:
            del self.memoire[liste][COMPTES[compte]]
        self.ecrire(LISTES[liste], json.dumps(list(self.memoire[liste].values())).encode())
        return 0, oui.format(compte).encode(), b""


@pytest.fixture
def jeu(tmp_path, monkeypatch):
    """Serveur éteint, où personne n'est encore venu."""
    conteneur = FauxMinecraft(tmp_path / "conteneur")
    conteneur.ecrire("/data/server.properties", b"motd=Salut\n")
    return brancher(monkeypatch, conteneur)


@pytest.fixture
def client():
    return build_client(players_router.router, lambda: OWNER_ID)[0]


def ajouter(client, liste, pseudo, **corps):
    return client.post(f"{BASE}/{liste}", json=dict(corps, name=pseudo))


def retirer(client, liste, pseudo):
    return client.delete(f"{BASE}/{liste}/{quote(pseudo, safe='')}")


def affiches(client, liste):
    return [p["name"] for p in client.get(f"{BASE}/{liste}").json()["players"]]


@pytest.mark.parametrize("pseudo,compte", [("steve", "Steve"), (".Bedrock_1", ".Bedrock_1")])
@pytest.mark.parametrize("liste", LISTES)
def test_serveur_allume_c_est_le_jeu_qui_change_sa_liste(jeu, client, liste, pseudo, compte):
    jeu.demarrer()
    assert ajouter(client, liste, pseudo).status_code == 200
    assert jeu.reconnait(liste, compte)
    # Un autre changement en jeu réécrit le fichier : le joueur y est toujours
    assert ajouter(client, liste, "Alex").status_code == 200
    assert affiches(client, liste) == [compte, "Alex"]

    assert retirer(client, liste, compte).status_code == 200
    assert not jeu.reconnait(liste, compte) and jeu.reconnait(liste, "Alex")
    assert affiches(client, liste) == ["Alex"]


@pytest.mark.parametrize("liste", LISTES)
def test_serveur_eteint_le_jeu_reconnait_le_joueur_au_demarrage(jeu, client, liste):
    jeu.connaitre("Alex", "Steve")
    assert ajouter(client, liste, "steve").status_code == 200
    assert jeu.commandes == []
    jeu.demarrer()
    assert jeu.reconnait(liste, "Steve") and not jeu.reconnait(liste, "Alex")

    jeu.eteindre()
    assert retirer(client, liste, "STEVE").status_code == 200
    jeu.demarrer()
    assert not jeu.reconnait(liste, "Steve")


@pytest.mark.parametrize("cache", [None, b"", b"[{", b"{}", b'[{"name": "Alex", "uuid": "a"}]'])
@pytest.mark.parametrize("liste", LISTES)
def test_serveur_eteint_un_joueur_jamais_venu_est_refuse(jeu, client, liste, cache):
    if cache is not None:
        jeu.ecrire("/data/usercache.json", cache)
    r = ajouter(client, liste, "Steve")
    assert r.status_code == 409
    assert r.json()["detail"] == "Allume le serveur pour ajouter un joueur qui ne s'y est jamais connecté"
    assert not jeu.existe(LISTES[liste])


@pytest.mark.parametrize("liste", LISTES)
def test_le_refus_du_jeu_est_rendu(jeu, client, liste):
    jeu.demarrer()
    r = ajouter(client, liste, "Personne")
    assert r.status_code == 409 and r.json()["detail"].endswith(": That player does not exist")
    assert affiches(client, liste) == []


@pytest.mark.parametrize("etat,rcon", [("running", False), ("restarting", True), ("paused", True)])
def test_un_jeu_pas_encore_pret_ne_fait_rien_croire(jeu, client, etat, rcon):
    """Le fichier n'est pas écrit : le jeu le remplacerait par le sien."""
    jeu.connaitre("Steve")
    jeu.poser("ops", ("Alex", COMPTES["Alex"]))
    jeu.demarrer()
    jeu.status, jeu.rcon = etat, rcon
    for r in (ajouter(client, "ops", "Steve"), retirer(client, "ops", "Alex")):
        assert r.status_code == 409 and "réessaie" in r.json()["detail"]
    assert affiches(client, "ops") == ["Alex"]


@pytest.mark.parametrize("pseudo", ["Steve Alex", "Steve\nstop", "Steve\n", "@a", "Steve;stop", "$(stop)", "É", "",
                                    ".", "..Steve", "S" * 40])
@pytest.mark.parametrize("liste", LISTES)
def test_seul_un_pseudo_entre_dans_une_commande(jeu, client, liste, pseudo):
    jeu.poser(liste, (pseudo, COMPTES["Steve"]))
    jeu.demarrer()
    reponses = [ajouter(client, liste, pseudo)]
    if pseudo not in ("", "."):  # une adresse qui finirait par « / » ou « . » ne mène pas à la route
        reponses.append(retirer(client, liste, pseudo))
    for r in reponses:
        assert r.status_code == 400 and "Pseudo" in r.json()["detail"]
    assert jeu.commandes == []


def test_la_raison_du_ban_tient_sur_une_ligne(jeu, client):
    jeu.demarrer()
    assert ajouter(client, "banned", "Steve", reason="  l'insulte\nop Alex " + "x" * 500).status_code == 200
    (commande,), = jeu.commandes
    assert commande.startswith("ban Steve l'insulte op Alex xxx") and len(commande) < 250
    assert not jeu.reconnait("ops", "Alex")


def test_un_joueur_deja_la_est_annonce_comme_avant(jeu, client):
    jeu.connaitre("Steve")
    jeu.poser("ops", ("Steve", COMPTES["Steve"]))
    r = ajouter(client, "ops", "steve")
    assert r.status_code == 400 and r.json()["detail"] == "Ce joueur est déjà opérateur"


@pytest.mark.parametrize("allume", [True, False])
@pytest.mark.parametrize("liste", LISTES)
def test_une_ancienne_ligne_sans_uuid_ne_bloque_plus_rien(jeu, client, liste, allume):
    """Le jeu ne la voit pas : le joueur doit pouvoir être ajouté pour de bon."""
    jeu.connaitre("Steve")
    jeu.poser(liste, ("Steve", SANS_UUID), ("Jean Dupont", SANS_UUID), ("Alex", COMPTES["Alex"]))
    if allume:
        jeu.demarrer()
    assert ajouter(client, liste, "Steve").status_code == 200
    if not allume:
        jeu.demarrer()
    assert jeu.reconnait(liste, "Steve") and jeu.reconnait(liste, "Alex")

    if not allume:
        jeu.eteindre()
    for pseudo in ("Steve", "Jean Dupont"):
        assert retirer(client, liste, pseudo).status_code == 200
    assert affiches(client, liste) == ["Alex"]
