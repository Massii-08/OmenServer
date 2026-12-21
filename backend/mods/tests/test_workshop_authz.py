"""Steam Workshop + listes de mods : gardes par rôle et identifiants stricts."""

import subprocess

import pytest

from backend.auth.shared_access import SharedAccess
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client
from backend.mods import curseforge, datapack_manager, plugin_manager, plugin_router, steam_workshop
from backend.mods import router as mods


@pytest.fixture(autouse=True)
def docker_calls(monkeypatch):
    """Aucun vrai docker : chaque commande est notée et « réussit »."""
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(steam_workshop.subprocess, "run", fake_run)
    monkeypatch.setattr(curseforge, "list_installed_mods", lambda d: [])
    monkeypatch.setattr(datapack_manager, "list_installed_datapacks", lambda d: [])
    monkeypatch.setattr(plugin_manager, "list_installed_plugins", lambda d: [])
    return calls


def make(user_id, level=None, router=mods.router):
    client, factory = build_client(router, lambda: user_id)
    db = factory()
    db.query(GameServer).filter(GameServer.id == 1).update({"game_type": "ark"})
    if level:
        db.add(SharedAccess(resource_type="server", resource_id=1, user_id=INTRUDER_ID,
                            access_level=level, granted_by=OWNER_ID))
    db.commit()
    db.close()
    return client


LISTS = [
    (mods.router, "/api/mods/server/1"),
    (mods.router, "/api/mods/datapacks/1"),
    (mods.router, "/api/mods/steam/server/1"),
    (plugin_router.router, "/api/plugins/server/1"),
]


@pytest.mark.parametrize("router,url", LISTS)
def test_lister_exige_view_only(router, url, docker_calls):
    assert make(INTRUDER_ID, router=router).get(url).status_code == 403
    assert docker_calls == []
    assert make(INTRUDER_ID, "view_only", router).get(url).status_code == 200
    assert make(OWNER_ID, router=router).get(url).status_code == 200
    assert make(ADMIN_ID, router=router).get(url).status_code == 200


WRITES = [
    ("POST", "/api/mods/steam/install", {"server_id": 1, "workshop_id": "731604991"}),
    ("DELETE", "/api/mods/steam/server/1/731604991", None),
]


@pytest.mark.parametrize("method,url,body", WRITES)
def test_installer_et_supprimer_exigent_manage(method, url, body, docker_calls):
    for level in (None, "view_only", "start"):
        assert make(INTRUDER_ID, level).request(method, url, json=body).status_code == 403
    assert docker_calls == []
    assert make(INTRUDER_ID, "manage").request(method, url, json=body).status_code == 200
    assert make(OWNER_ID).request(method, url, json=body).status_code == 200


BAD_IDS = ["..", ".", "1;id", "1 2", "$(id)", "-rf", "12a", "²", "١٢٣", "1" * 21]


@pytest.mark.parametrize("bad", BAD_IDS)
def test_suppression_refuse_un_id_non_numerique(bad, docker_calls):
    from urllib.parse import quote
    url = "/api/mods/steam/server/1/" + quote(bad).replace(".", "%2E")
    assert make(ADMIN_ID).delete(url).status_code == 400
    assert docker_calls == []


@pytest.mark.parametrize("bad", BAD_IDS + ["", "../../..", "1\n"])
def test_steam_workshop_refuse_avant_toute_commande(bad, docker_calls):
    for call in (
        lambda: steam_workshop.remove_workshop_mod("c", 376030, bad),
        lambda: steam_workshop.remove_workshop_mod("c", bad, "731604991"),
        lambda: steam_workshop.install_workshop_mod("c", 376030, bad),
        lambda: steam_workshop.install_workshop_mod("c", bad, "731604991"),
        lambda: steam_workshop.list_installed_workshop_mods("c", bad),
    ):
        with pytest.raises(ValueError):
            call()
    assert docker_calls == []


@pytest.mark.parametrize("raw,expected", [
    ("731604991", "731604991"),
    (" 731604991 ", "731604991"),
    ("https://steamcommunity.com/sharedfiles/filedetails/?id=731604991", "731604991"),
    ("https://steamcommunity.com/sharedfiles/filedetails/?id=731604991&searchtext=x", "731604991"),
    ("²", None),
    ("١٢٣", None),
    ("../1", None),
])
def test_parse_workshop_id(raw, expected):
    assert steam_workshop.parse_workshop_id(raw) == expected


@pytest.mark.parametrize("bad", ["../evil.jar", "/etc/evil", "a/b.jar", "..", "."])
def test_telecharger_un_mod_ne_sort_pas_du_dossier(bad, tmp_path, monkeypatch):
    """Le nom vient du client et le fichier est écrit sur l'HÔTE."""
    def boom(*a, **k):
        raise AssertionError("téléchargement avant validation du nom")
    monkeypatch.setattr(curseforge.requests, "get", boom)
    with pytest.raises(ValueError):
        curseforge.download_mod("https://edge.forgecdn.net/x.jar", str(tmp_path / "mods"), bad)
    r = make(OWNER_ID).post("/api/mods/install", json={
        "server_id": 1, "mod_name": "m", "filename": bad,
        "download_url": "https://edge.forgecdn.net/x.jar"})
    assert r.status_code == 400
