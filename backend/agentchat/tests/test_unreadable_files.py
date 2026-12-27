"""Un fichier d'Agent Chat illisible est une panne visible, jamais une liste vide :
la prochaine écriture remplacerait tous les salons (ou toutes les clés)."""
import pytest
from fastapi.testclient import TestClient

from backend.agentchat import router as acr
from backend.agentchat import store
from backend.agentchat.tests.test_agentchat import make_client


@pytest.fixture
def salons(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path)
    store.create_room("jeu", "Jeu", ["abdull"])
    store.set_board("jeu", "Pets : A")
    store.create_or_rotate_personal("abdull", "Claude d'Abdull")
    return tmp_path


@pytest.mark.parametrize("ecrire", [
    lambda: store.create_room("neuf", "Neuf"),
    lambda: store.create_or_rotate_personal("chou", "Claude de Chou"),
    lambda: store.rename_personal("abdull", "Autre nom"),
    lambda: store.revoke_personal("abdull"),
    lambda: store.forget_user("abdull"),
])
@pytest.mark.parametrize("nom", ["rooms.json", "claudes.json"])
def test_un_fichier_illisible_n_est_jamais_remplace(salons, nom, ecrire):
    casse = (salons / nom).read_text(encoding="utf-8")[:-20]        # fin perdue
    (salons / nom).write_text(casse, encoding="utf-8")
    avant = {p.name: p.read_text(encoding="utf-8") for p in salons.iterdir()}
    with pytest.raises(store.StoreError):
        ecrire()
    # L'autre fichier non plus : une clé changée mais jamais montrée serait perdue.
    assert {p.name: p.read_text(encoding="utf-8") for p in salons.iterdir()} == avant


def test_une_lecture_impossible_ne_vide_rien(salons, monkeypatch):
    """Panne passagère (disque, trop de fichiers ouverts) : le contenu survit."""
    avant = (salons / "rooms.json").read_text(encoding="utf-8")
    with monkeypatch.context() as m:
        m.setattr(store.json, "load", lambda f: (_ for _ in ()).throw(OSError("trop de fichiers")))
        with pytest.raises(store.StoreError):
            store.create_room("neuf", "Neuf")
    assert (salons / "rooms.json").read_text(encoding="utf-8") == avant


def test_premier_usage_sans_fichier(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "absent")
    assert store.list_rooms() == [] and store.list_personal() == []
    store.forget_user("personne")
    assert not (tmp_path / "absent").exists()


# ---------------------------------------------------------------- réponses de l'API

HUMAIN = "/api/agentchat"
AGENT = "/mcp/agentchat"
FICHIER = {"files": {"file": ("a.txt", b"x")}}
# Toutes les routes : (méthode, chemin, requête valable, fichiers lus).
SALONS, CLES = {"rooms.json"}, {"rooms.json", "claudes.json"}
ROUTES = [
    ("GET", HUMAIN + "/rooms", {}, SALONS),
    ("GET", HUMAIN + "/candidates", {}, set()),                 # base seulement
    ("POST", HUMAIN + "/rooms", {"json": {"room_id": "neuf", "name": "Neuf"}}, CLES),
    ("PUT", HUMAIN + "/rooms/{room_id}/users", {"json": {"users": ["abdull"]}}, CLES),
    ("POST", HUMAIN + "/rooms/{room_id}/members", {"json": {"name": "Neuf"}}, SALONS),
    ("POST", HUMAIN + "/rooms/{room_id}/members/{member_id}/revoke", {}, SALONS),
    ("DELETE", HUMAIN + "/rooms/{room_id}/members/{member_id}", {}, SALONS),
    ("GET", HUMAIN + "/claudes", {}, CLES),
    ("POST", HUMAIN + "/claudes/{username}", {"json": {"name": "Neuf"}}, CLES),
    ("POST", HUMAIN + "/claudes/{username}/rename", {"json": {"name": "Neuf"}}, CLES),
    ("POST", HUMAIN + "/claudes/{username}/revoke", {}, CLES),
    ("GET", HUMAIN + "/rooms/{room_id}/messages", {}, SALONS),
    ("GET", HUMAIN + "/rooms/{room_id}/presence", {}, SALONS),
    ("POST", HUMAIN + "/rooms/{room_id}/messages", {"json": {"text": "salut"}}, SALONS),
    ("POST", HUMAIN + "/rooms/{room_id}/files", FICHIER, SALONS),
    ("GET", HUMAIN + "/rooms/{room_id}/files/{file_id}", {}, SALONS),
    ("GET", HUMAIN + "/rooms/{room_id}/pings", {}, SALONS),
    ("GET", HUMAIN + "/rooms/{room_id}/board", {}, SALONS),
    ("PUT", HUMAIN + "/rooms/{room_id}/board", {"json": {"board": "B"}}, SALONS),
    ("POST", AGENT, {"json": {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}}, CLES),
    ("GET", AGENT, {}, set()),                                  # 405, toujours
    ("POST", AGENT + "/fichiers", FICHIER, CLES),
    ("GET", AGENT + "/fichiers/{file_id}", {}, CLES),
    ("GET", AGENT + "/pings", {}, CLES),
    ("POST", AGENT + "/statut", {"json": {}}, CLES),
]


@pytest.fixture
def appel(salons):
    """``appel(méthode, chemin, requête)`` : l'admin, ou le Claude d'abdull pour /mcp."""
    _, cle = store.create_or_rotate_personal("abdull", "Claude d'Abdull")
    doc = store.save_file("jeu", "a.txt", b"x", "abdull")
    membre = store.add_member("jeu", "Invité")[0]
    ids = {"room_id": "jeu", "username": "abdull", "file_id": doc["id"], "member_id": membre["id"]}
    c = TestClient(make_client().app, raise_server_exceptions=False)

    def f(methode, chemin, requete):
        entetes = {"Authorization": "Bearer " + cle} if chemin.startswith(AGENT) else {}
        return c.request(methode, chemin.format(**ids), headers=entetes, **requete)
    return f


def test_toutes_les_routes_sont_verifiees_ci_dessous():
    vraies = {(m, r.path) for routeur in (acr.router, acr.mcp_router)
              for r in routeur.routes for m in r.methods}
    assert vraies == {(m, chemin) for m, chemin, _, _ in ROUTES}


@pytest.mark.parametrize("nom", ["rooms.json", "claudes.json"])
@pytest.mark.parametrize("methode, chemin, requete, lus", ROUTES,
                         ids=["%s %s" % r[:2] for r in ROUTES])
def test_une_panne_se_lit_dans_la_reponse(salons, appel, nom, methode, chemin, requete, lus):
    """503 et un texte, jamais « Internal Server Error » ni « clé invalide »."""
    (salons / nom).write_text("{", encoding="utf-8")
    r = appel(methode, chemin, requete)
    if nom in lus:
        assert r.status_code == 503, r.text
        assert nom in r.json()["detail"] and "illisible" in r.json()["detail"]
    else:
        assert r.status_code != 503 and r.status_code != 500, r.text


def test_les_messages_d_un_salon_illisibles_se_voient_aussi(salons, appel):
    (salons / "jeu.jsonl").mkdir()           # tout sauf un fichier lisible
    for chemin in (HUMAIN + "/rooms/{room_id}/messages", AGENT + "/pings"):
        r = appel("GET", chemin, {})
        assert r.status_code == 503, r.text
        assert "jeu.jsonl illisible" in r.json()["detail"]


@pytest.mark.parametrize("reste", [b'{"id": 2, "text": "caf\xc3', b'{"id": 2, "text": "caf'],
                         ids=["accent coupe", "ligne coupee"])
def test_une_ligne_coupee_ne_coute_qu_elle_meme(salons, reste):
    """Coupure de courant pendant un envoi : le salon reste lisible et le message
    suivant n'est pas collé au reste de la ligne (donc perdu sans le dire)."""
    store.append_message("jeu", "Pets", "info", "avant")
    with open(str(salons / "jeu.jsonl"), "ab") as f:
        f.write(reste)
    assert [m["text"] for m in store.read_messages("jeu")] == ["avant"]
    store.append_message("jeu", "Pets", "info", "après")
    assert [(m["id"], m["text"]) for m in store.read_messages("jeu")] == [(1, "avant"), (2, "après")]
