"""Agent Chat lit et écrit des fichiers : jamais sur la boucle asyncio, qui sert
aussi tout le reste du site (consoles, tableau de bord)."""
import asyncio

import pytest

from backend.agentchat import store
from backend.agentchat.tests.test_agentchat import (  # noqa: F401
    ac_dir, add_member, agent_upload, call_tool, make_client, setup_room, upload)


@pytest.fixture
def sur_la_boucle(monkeypatch):
    """Noms des lectures/écritures de fichiers faites depuis la boucle asyncio."""
    fautes = []

    def surveille(nom):
        vrai = getattr(store, nom)

        def f(*args, **kwargs):
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return vrai(*args, **kwargs)
            fautes.append(nom)
            return vrai(*args, **kwargs)
        monkeypatch.setattr(store, nom, f)

    for nom in ("_load_rooms", "_load_personal", "_read_all", "save_file", "_append_line"):
        surveille(nom)
    return fautes


def test_aucun_fichier_lu_ou_ecrit_sur_la_boucle(ac_dir, sur_la_boucle):
    c = make_client()
    setup_room(c)
    cle = add_member(c)["key"]
    assert call_tool(c, cle, "envoyer_message", {"texte": "bonjour"})["isError"] is False
    assert call_tool(c, cle, "lire_messages")["isError"] is False
    assert upload(c, {"file": ("a.txt", b"abc")}).status_code == 200
    assert agent_upload(c, cle, {"file": ("b.txt", b"abc")}).status_code == 200
    assert c.post("/mcp/agentchat/statut", headers={"Authorization": "Bearer " + cle},
                  json={"state": "working"}).status_code == 200
    assert sur_la_boucle == []
