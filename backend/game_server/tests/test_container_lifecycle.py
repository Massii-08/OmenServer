"""Création / changement de version / flags JVM : aucun conteneur existant ne
doit être supprimé à la création, et les données (volumes) doivent survivre.

Le client Docker est un faux : rien ne touche au vrai démon.
"""

import pytest

from backend.auth.shared_access import SharedAccess
from backend.game_server import docker_manager, router as gs
from backend.game_server.models import GameServer
import backend.webserver.models  # noqa: F401  (table lue par la création de serveur)
from backend.game_server.tests.conftest import ADMIN_ID, INTRUDER_ID, OWNER_ID, build_client


class _Conflict(Exception):
    status_code = 409


class _NotFound(Exception):
    status_code = 404


class FakeContainer:
    def __init__(self, docker, cid, name, kw):
        self._docker, self.id, self.name, self.kw = docker, cid, name, kw
        self.short_id = cid[:12]
        self.status = "created"
        self.attrs = {"Mounts": kw.get("mounts", []),
                      "Config": {"Env": [f"{k}={v}" for k, v in kw.get("environment", {}).items()]}}

    def stop(self, **kw):
        self._docker.log.append(("stop", self.id))
        self.status = "exited"

    def start(self):
        if self._docker.fail_start_new and self.id.startswith("new"):
            raise RuntimeError("port is already allocated")
        self._docker.log.append(("start", self.id))
        self.status = "running"

    def rename(self, name):
        self.name = name

    def commit(self, **kw):
        self._docker.log.append(("commit", self.id))
        return type("Img", (), {"id": "sha256:temp"})()

    def remove(self, **kw):
        if self.id == self._docker.fail_remove:
            raise RuntimeError("remove impossible")
        self._docker.log.append(("remove", self.id))
        assert not kw.get("v"), "le volume de données ne doit jamais être supprimé"
        del self._docker.items[self.id]


class FakeVolumes:
    """volumes.get(name).remove() ; un volume « in_use » refuse, comme Docker."""

    def __init__(self, docker):
        self._docker, self.names, self.in_use, self.labels = docker, set(), set(), {}

    def get(self, name):
        if name not in self.names:
            raise _NotFound(name)
        parent = self

        class _V:
            attrs = {"Labels": parent.labels.get(name)}

            def remove(self):
                if name in parent.in_use:
                    raise _Conflict("volume is in use")
                parent._docker.log.append(("rmvol", name))
                parent.names.discard(name)
        return _V()


class FakeDocker:
    def __init__(self):
        self.items, self.log = {}, []
        self.conflict = self.fail_create = False
        self.fail_remove = None
        self.fail_start_new = False
        self.containers = self.api = self
        self.images = type("I", (), {"get": staticmethod(lambda n: None),
                                     "remove": staticmethod(lambda *a, **k: None)})()
        self.volumes = FakeVolumes(self)
        self.connected = []

    def seed(self, cid, name, mounts=(), status="running", **attrs):
        self.items[cid] = c = FakeContainer(self, cid, name, {"mounts": list(mounts)})
        c.status = status
        c.attrs.update(attrs)
        return c

    def create_container_from_config(self, config, name=None):
        return {"Id": self.create(name=name, config=config).id}

    def connect_container_to_network(self, cid, net, **kw):
        self.connected.append((cid, net, kw))

    def get(self, key):
        for c in self.items.values():
            if key in (c.id, c.name):
                return c
        raise _NotFound("not found")

    def create(self, **kw):
        if self.conflict:
            raise _Conflict("name already in use")
        if self.fail_create:
            raise RuntimeError("boom")
        cid = f"new{len(self.log)}{len(self.items)}"
        self.items[cid] = FakeContainer(self, cid, kw["name"], kw)
        self.log.append(("create", cid))
        return self.items[cid]


@pytest.fixture
def docker(monkeypatch):
    fake = FakeDocker()
    monkeypatch.setattr(docker_manager, "_get_docker_client", lambda: fake)
    import backend.game_server.sftp_manager as sftp
    monkeypatch.setattr(sftp, "rebuild_sftp_container", lambda db: {})
    return fake


def make(user_id, level=None, **server):
    client, factory = build_client(gs.router, lambda: user_id)
    db = factory()
    if server:
        db.query(GameServer).filter(GameServer.id == 1).update(server)
    if level:
        db.add(SharedAccess(resource_type="server", resource_id=1, user_id=INTRUDER_ID,
                            access_level=level, granted_by=OWNER_ID))
    db.commit()
    db.close()
    return client, factory


# --- Nom unique -------------------------------------------------------------

def test_deux_serveurs_de_meme_nom_coexistent(docker):
    a = docker_manager.create_game_server("Mon Serveur")
    b = docker_manager.create_game_server("Mon Serveur")
    assert a["container_name"] != b["container_name"]
    assert a["container_name"].startswith("omen-minecraft-mon-serveur-")
    assert set(docker.items) == {a["docker_id"], b["docker_id"]}


def test_le_conteneur_historique_sans_suffixe_n_est_pas_supprime(docker):
    docker.seed("old", "omen-minecraft-survie")
    docker_manager.create_game_server("survie")
    assert "old" in docker.items
    assert not [e for e in docker.log if e[0] in ("remove", "stop")]


@pytest.mark.parametrize("name", ["Été & fun!", "???", "a/b;c"])
def test_nom_de_conteneur_toujours_valide_pour_docker(docker, name):
    import re
    made = docker_manager.create_game_server(name)["container_name"]
    assert re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]+", made)


def test_conflit_de_nom_409_sans_suppression(docker):
    docker.seed("old", "omen-minecraft-x")
    docker.conflict = True
    client, factory = make(ADMIN_ID)
    r = client.post("/api/servers/", json={"name": "x"})
    assert r.status_code == 409
    assert "old" in docker.items
    assert factory().query(GameServer).count() == 1


# --- Changement de version ----------------------------------------------------

DATA = {"Type": "volume", "Name": "vol-abc", "Destination": "/data", "RW": True}
VERSION = {"server_type": "PAPER", "version": "1.21.4"}


def test_changer_de_version_garde_les_donnees(docker):
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    client, factory = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 200
    new = factory().query(GameServer).first().docker_id
    assert list(docker.items) == [new]
    assert docker.items[new].kw["volumes"] == ["vol-abc:/data:rw"]
    # Le nouveau existe AVANT que l'ancien soit arrêté puis supprimé.
    assert [e[0] for e in docker.log] == ["create", "stop", "remove"]


def test_changer_de_version_avec_reset_repart_de_zero(docker):
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    client, _ = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=dict(VERSION, reset_data=True)).status_code == 200
    (new,) = docker.items.values()
    assert not new.kw.get("volumes")


@pytest.mark.parametrize("game_type", ["minecraft", "valheim", "palworld"])
def test_sans_volume_le_monde_partirait_avec_le_conteneur(docker, game_type):
    """Un conteneur recréé ne reprend que ses volumes : sans eux, seule la remise à
    zéro demandée peut le remplacer."""
    docker.seed("deadbeefcafe", f"omen-{game_type}-ownerserver")
    client, factory = make(OWNER_ID, game_type=game_type, status="running")

    r = client.put("/api/servers/1/version", json=VERSION)

    assert (r.status_code, list(docker.items), docker.log) == (409, ["deadbeefcafe"], [])
    assert "volume" in r.json()["detail"]
    srv = factory().query(GameServer).first()
    assert (srv.docker_id, srv.status) == ("deadbeefcafe", "running")

    assert client.put("/api/servers/1/version", json=dict(VERSION, reset_data=True)).status_code == 200
    assert list(docker.items) == [factory().query(GameServer).first().docker_id] != ["deadbeefcafe"]


def test_echec_de_creation_laisse_l_ancien_intact(docker):
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    docker.fail_create = True
    client, factory = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 500
    assert list(docker.items) == ["deadbeefcafe"]
    assert docker.log == []
    assert factory().query(GameServer).first().docker_id == "deadbeefcafe"


def test_ancien_non_supprimable_on_annule_le_nouveau(docker):
    """Jamais deux conteneurs sur le même volume de données."""
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    docker.fail_remove = "deadbeefcafe"
    client, factory = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 500
    assert list(docker.items) == ["deadbeefcafe"]
    assert factory().query(GameServer).first().docker_id == "deadbeefcafe"


def test_ancien_relance_s_il_tournait_et_si_le_nouveau_n_est_pas_adopte(docker):
    old = docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    docker.fail_remove = "deadbeefcafe"
    client, factory = make(OWNER_ID, server_type="VANILLA", status="running")
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 500
    assert old.status == "running"
    srv = factory().query(GameServer).first()
    assert (srv.docker_id, srv.server_type, srv.status) == ("deadbeefcafe", "VANILLA", "running")


def test_ancien_deja_arrete_n_est_pas_demarre(docker):
    old = docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA], status="exited")
    docker.fail_remove = "deadbeefcafe"
    client, _ = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 500
    assert old.status == "exited"


def test_volumes_illisibles_on_ne_touche_a_rien(docker):
    """Une panne Docker n'est pas « pas de données » : refuser, pas repartir à vide."""
    def broken(key):
        raise RuntimeError("daemon muet")
    docker.get = broken
    client, _ = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 500
    assert docker.items == {} and docker.log == []


# --- Reset : sort de l'ancien volume --------------------------------------------

ANON = "a" * 64


def _reset(docker, name, **vol):
    docker.volumes.names.add(name)
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [dict(DATA, Name=name)])
    client, _ = make(OWNER_ID)
    return client.put("/api/servers/1/version", json=dict(VERSION, reset_data=True))


def test_reset_supprime_le_volume_anonyme_apres_le_succes(docker):
    r = _reset(docker, ANON)
    assert r.status_code == 200 and r.json()["kept_volumes"] == []
    assert [e[0] for e in docker.log] == ["create", "stop", "remove", "rmvol"]


def test_reset_reconnait_l_etiquette_anonyme_de_docker(docker):
    docker.volumes.labels["court"] = {"com.docker.volume.anonymous": ""}
    assert _reset(docker, "court").json()["kept_volumes"] == []


def test_reset_garde_un_volume_nomme_et_le_dit(docker):
    r = _reset(docker, "mes-mondes")
    assert r.json()["kept_volumes"] == ["mes-mondes"]
    assert docker.volumes.names == {"mes-mondes"}


def test_reset_garde_un_volume_encore_utilise(docker):
    docker.volumes.in_use.add(ANON)
    assert _reset(docker, ANON).json()["kept_volumes"] == [ANON]


@pytest.mark.parametrize("failure", ["fail_create", "fail_remove"])
def test_reset_en_echec_ne_supprime_aucun_volume(docker, failure):
    setattr(docker, failure, "deadbeefcafe")
    assert _reset(docker, ANON).status_code == 500
    assert docker.volumes.names == {ANON}


def test_sans_reset_le_volume_n_est_jamais_supprime(docker):
    docker.volumes.names.add(ANON)
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [dict(DATA, Name=ANON)])
    client, _ = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 200
    assert docker.volumes.names == {ANON}


def test_ancien_conteneur_introuvable_on_recree_sans_volume(docker):
    """Conteneur supprimé à la main : le changement de version doit réparer."""
    client, factory = make(OWNER_ID)
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 200
    assert factory().query(GameServer).first().docker_id in docker.items


# --- Flags JVM ----------------------------------------------------------------

@pytest.mark.parametrize("level,code", [
    (None, 403), ("view_only", 403), ("start", 403), ("manage", 200)])
def test_flags_jvm_exigent_manage(level, code):
    client, factory = make(INTRUDER_ID, level)
    r = client.put("/api/servers/1/jvm-flags", json={"jvm_flags": "-XX:+UseG1GC"})
    assert r.status_code == code
    assert factory().query(GameServer).first().jvm_flags == ("-XX:+UseG1GC" if code == 200 else "")


def test_flags_jvm_message_honnete():
    client, _ = make(OWNER_ID)
    body = client.put("/api/servers/1/jvm-flags",
                      json={"jvm_flags": "  -XX:+UseG1GC   -Dfoo=bar "}).json()
    assert body["jvm_flags"] == "-XX:+UseG1GC -Dfoo=bar"
    assert body["applies_at"] == "start"     # serveur éteint


@pytest.mark.parametrize("bad", [
    "-jar evil.jar", "-javaagent:x.jar", "UseG1GC", "-X", "-Da=$(id)", "-Da=`id`",
    "-Da=1;id", "-Da=1|id", "-Da=1&id", "-Da='x'", '-Da="x"', "-Da=1>x", "-Da=\\x",
    "-XX:+UseG1GC -version", "@argfile", "-Da=*", "-Da=é", "-Da=" + "x" * 3000,
])
def test_flags_jvm_invalides_refuses(bad):
    client, factory = make(OWNER_ID)
    assert client.put("/api/servers/1/jvm-flags", json={"jvm_flags": bad}).status_code == 400
    assert factory().query(GameServer).first().jvm_flags == ""


def test_flags_jvm_refuses_hors_minecraft_java():
    client, _ = make(OWNER_ID, game_type="valheim")
    assert client.put("/api/servers/1/jvm-flags", json={"jvm_flags": "-Xss1M"}).status_code == 400


def test_flags_jvm_transmis_a_la_creation(docker):
    client, factory = make(ADMIN_ID)
    r = client.post("/api/servers/", json={"name": "x", "jvm_flags": "-Xss1M -XX:+UseG1GC -Da=b"})
    assert r.status_code == 201
    env = docker.items[r.json()["docker_id"]].kw["environment"]
    # -XX doit précéder les autres options → variable dédiée de l'image itzg.
    assert env["JVM_XX_OPTS"] == "-XX:+UseG1GC"
    assert env["JVM_OPTS"] == "-Xss1M -Da=b"
    assert r.json()["jvm_flags"] == "-Xss1M -XX:+UseG1GC -Da=b"


def test_creation_refuse_des_flags_invalides_sans_conteneur(docker):
    client, _ = make(ADMIN_ID)
    assert client.post("/api/servers/", json={"name": "x", "jvm_flags": "-jar a"}).status_code == 400
    assert docker.items == {}


def test_flags_jvm_transmis_au_changement_de_version(docker):
    docker.seed("deadbeefcafe", "omen-minecraft-ownerserver", [DATA])
    client, factory = make(OWNER_ID, jvm_flags="-XX:+UseG1GC")
    assert client.put("/api/servers/1/version", json=VERSION).status_code == 200
    (new,) = docker.items.values()
    assert new.kw["environment"]["JVM_XX_OPTS"] == "-XX:+UseG1GC"


def test_sans_flags_pas_de_variable_jvm(docker):
    docker_manager.create_game_server("x")
    (new,) = docker.items.values()
    assert not [k for k in new.kw["environment"] if k.startswith("JVM")]


# --- Lectures sans garde (sauvegardes, stats) -----------------------------------

def test_lister_les_sauvegardes_exige_un_acces(monkeypatch):
    from backend.game_server import backup_router
    monkeypatch.setattr(backup_router.backup_manager, "list_backups", lambda *a, **k: [])
    codes = {}
    for uid in (INTRUDER_ID, OWNER_ID, ADMIN_ID):
        client, _ = build_client(backup_router.router, lambda: uid)
        codes[uid] = client.get("/api/servers/1/backups").status_code
    assert codes == {INTRUDER_ID: 403, OWNER_ID: 200, ADMIN_ID: 200}


def test_stats_du_conteneur_exigent_un_acces(docker):
    from backend.monitoring import container_router
    codes = {}
    for uid in (INTRUDER_ID, OWNER_ID, ADMIN_ID):
        client, _ = build_client(container_router.router, lambda: uid)
        codes[uid] = client.get("/api/servers/1/stats").status_code
    assert codes == {INTRUDER_ID: 403, OWNER_ID: 200, ADMIN_ID: 200}


def test_volume_sans_nom_refuse_au_lieu_de_vider_le_monde(monkeypatch):
    """Vu sur un vrai Docker (21/12) : Binds ["/data"] donne un montage de type
    volume au Name vide ; l'ignorer recréait le serveur sur un /data vide."""
    class _C:
        attrs = {"Mounts": [{"Type": "volume", "Name": "", "Source": "", "Destination": "/data"}]}
    client = type("D", (), {"containers": type("L", (), {"get": staticmethod(lambda _id: _C())})})()
    monkeypatch.setattr(docker_manager, "_get_docker_client", lambda: client)
    with pytest.raises(RuntimeError, match="/data"):
        docker_manager.get_container_volumes("abc")


def test_un_gros_monde_a_le_temps_d_etre_enregistre(monkeypatch):
    """L'image itzg laisse 60 s au jeu pour enregistrer. Passé `t`, Docker le tue ; le
    vrai client Docker doit aussi attendre la réponse plus longtemps que ça."""
    import docker as sdk
    import requests

    demandes = {}

    def request(self, method, url, params=None, timeout=None, **kw):
        demandes[url.rsplit("/", 1)[-1]] = params, timeout
        reponse = requests.Response()
        reponse.status_code, reponse._content = 200, b'{"Id": "deadbeefcafe"}'
        return reponse

    monkeypatch.setattr(requests.Session, "request", request)
    client = sdk.DockerClient(base_url="tcp://127.0.0.1:1", version="1.43")
    monkeypatch.setattr(docker_manager, "_get_docker_client", lambda: client)
    assert docker_manager.stop_container("deadbeefcafe") is True
    params, attente = demandes["stop"]
    assert params["t"] >= 90
    assert attente > params["t"]


# --- Mémoire -----------------------------------------------------------------

def test_changer_la_memoire_garde_la_marge_de_java(docker, monkeypatch):
    """La limite couvre Java ET le reste (512 Mo) : sinon Linux tue le serveur."""
    from docker.utils import parse_bytes

    poses = []
    monkeypatch.setattr(FakeContainer, "update", lambda self, **kw: poses.append(kw), raising=False)
    docker_manager.create_game_server("A", port=25565, memory_mb=2048)
    (cid, cree), = docker.items.items()
    docker_manager.update_container_resources(cid, "minecraft", memory_mb=2048, cpu_percent=100)
    change, = poses
    assert parse_bytes(change["mem_limit"]) == parse_bytes(cree.kw["mem_limit"]) == 2560 * 1024 ** 2
    assert parse_bytes(change["memswap_limit"]) == 2 * 2560 * 1024 ** 2
