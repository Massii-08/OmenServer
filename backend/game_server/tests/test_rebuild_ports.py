"""Ajout / retrait de port : le conteneur est recréé à l'identique, sur les MÊMES
volumes, et l'ancien reste utilisable au moindre échec."""

import copy

import pytest

from backend.game_server import access_router
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.test_container_lifecycle import docker  # noqa: F401

OLD = "deadbeefcafe"
ATTRS = {
    "Config": {
        "Hostname": OLD, "Image": "itzg/minecraft-server:latest",
        "Env": ["EULA=TRUE", "MOTD=a=b"], "Cmd": ["--foo"], "Entrypoint": ["/start"],
        "Labels": {"omen": "1"}, "ExposedPorts": {"25565/tcp": {}}, "Volumes": {"/data": {}},
    },
    "HostConfig": {
        "Memory": 2684354560, "CpuQuota": 150000, "CpuPeriod": 100000,
        "RestartPolicy": {"Name": "unless-stopped", "MaximumRetryCount": 0},
        "NetworkMode": "jeux", "Binds": ["/srv/cfg:/config:ro"],
        "PortBindings": {"25565/tcp": [{"HostIp": "", "HostPort": "25565"}],
                         "8123/tcp": [{"HostIp": "127.0.0.1", "HostPort": "30001"}]},
    },
    "Mounts": [
        {"Type": "volume", "Name": "v" * 64, "Destination": "/data", "RW": True},
        {"Type": "bind", "Source": "/srv/cfg", "Destination": "/config", "RW": False},
    ],
    "NetworkSettings": {"Networks": {
        "jeux": {"Aliases": [OLD, "survie"], "IPAMConfig": {"IPv4Address": "10.9.0.5"}},
        "autre": {"Aliases": [OLD], "IPAMConfig": None},
    }},
}


def make(docker, status="running"):  # noqa: F811
    old = docker.seed(OLD, "omen-minecraft-ownerserver", status=status, **copy.deepcopy(ATTRS))
    client, factory = build_client(access_router.router, lambda: OWNER_ID)
    return client, factory, old


def add(client):
    return client.post("/api/servers/1/ports", json={"host_port": 30000, "container_port": 8080})


def test_ajout_de_port_garde_volumes_et_configuration(docker):  # noqa: F811
    client, factory, _ = make(docker)
    r = add(client)
    assert r.status_code == 200, r.text
    (new,) = docker.items.values()
    assert factory().query(GameServer).first().docker_id == new.id
    cfg = new.kw["config"]
    for key in ("Env", "Cmd", "Entrypoint", "Labels"):
        assert cfg[key] == ATTRS["Config"][key]
    assert cfg["Image"] == "sha256:temp"          # état hors volume conservé
    assert "Hostname" not in cfg                  # n'était que l'ancien id
    assert set(cfg["ExposedPorts"]) == {"25565/tcp", "8123/tcp", "8080/tcp"}
    host = cfg["HostConfig"]
    for key in ("Memory", "CpuQuota", "CpuPeriod", "RestartPolicy", "NetworkMode"):
        assert host[key] == ATTRS["HostConfig"][key]
    assert sorted(host["Binds"]) == ["/srv/cfg:/config:ro", "v" * 64 + ":/data:rw"]
    assert host["PortBindings"] == {
        **ATTRS["HostConfig"]["PortBindings"], "8080/tcp": [{"HostIp": "", "HostPort": "30000"}]}
    assert cfg["NetworkingConfig"]["EndpointsConfig"] == {
        "jeux": {"Aliases": ["survie"], "IPAMConfig": {"IPv4Address": "10.9.0.5"}}}
    assert [(c, n) for c, n, _ in docker.connected] == [(new.id, "autre")]


def test_l_ancien_n_est_supprime_qu_apres_le_demarrage_du_nouveau(docker):  # noqa: F811
    client, _, _ = make(docker)
    add(client)
    assert [e[0] for e in docker.log] == ["stop", "commit", "create", "start", "remove"]


def test_serveur_arrete_reste_arrete(docker):  # noqa: F811
    client, _, _ = make(docker, status="exited")
    assert add(client).status_code == 200
    assert [e[0] for e in docker.log] == ["commit", "create", "remove"]


@pytest.mark.parametrize("failure", ["fail_create", "fail_start_new"])
@pytest.mark.parametrize("status", ["running", "exited"])
def test_echec_laisse_l_ancien_utilisable(docker, failure, status):  # noqa: F811
    if failure == "fail_start_new" and status == "exited":
        pytest.skip("le nouveau n'est pas démarré si l'ancien ne tournait pas")
    client, factory, old = make(docker, status)
    setattr(docker, failure, OLD)
    assert add(client).status_code == 500
    assert list(docker.items) == [OLD]
    assert old.status == status
    assert factory().query(GameServer).first().docker_id == OLD


def test_echec_de_connexion_reseau_supprime_le_nouveau(docker):  # noqa: F811
    client, _, old = make(docker)

    def boom(*a, **k):
        raise RuntimeError("réseau absent")
    docker.connect_container_to_network = boom
    assert add(client).status_code == 500
    assert list(docker.items) == [OLD] and old.status == "running"


def test_retrait_de_port(docker):  # noqa: F811
    client, _, _ = make(docker)
    assert client.delete("/api/servers/1/ports/30001").status_code == 200
    (new,) = docker.items.values()
    assert new.kw["config"]["HostConfig"]["PortBindings"] == {
        "25565/tcp": [{"HostIp": "", "HostPort": "25565"}]}


def test_deuxieme_port_vers_le_meme_port_interne_garde_le_principal(docker):  # noqa: F811
    client, _, _ = make(docker)
    r = client.post("/api/servers/1/ports", json={"host_port": 30002, "container_port": 25565})
    assert r.status_code == 200
    (new,) = docker.items.values()
    binds = new.kw["config"]["HostConfig"]["PortBindings"]["25565/tcp"]
    assert [b["HostPort"] for b in binds] == ["25565", "30002"]


def test_suppression_faite_mais_reponse_perdue(docker, monkeypatch):  # noqa: F811
    """L'ancien n'existe plus : supprimer le nouveau laisserait le serveur sans rien."""
    client, factory, old = make(docker)

    def lost(**kw):
        del docker.items[OLD]
        raise RuntimeError("timeout")
    monkeypatch.setattr(old, "remove", lost)
    assert add(client).status_code == 200
    (new,) = docker.items.values()
    assert factory().query(GameServer).first().docker_id == new.id and new.status == "running"


def test_jamais_deux_serveurs_actifs_sur_les_memes_donnees(docker, monkeypatch):  # noqa: F811
    """Nouveau impossible à supprimer ET à arrêter : l'ancien reste arrêté."""
    client, _, old = make(docker)
    from backend.game_server import docker_manager

    def refuse(*a):
        raise RuntimeError("daemon muet")
    stop = docker_manager.stop_container
    monkeypatch.setattr(access_router.autostart, "save_container", lambda *a: refuse)
    monkeypatch.setattr(docker_manager, "delete_container", refuse)
    monkeypatch.setattr(docker_manager, "stop_container", lambda i: stop(i) if i == OLD else refuse())
    assert add(client).status_code == 500
    assert [c.status for c in docker.items.values()] == ["exited", "running"]
