"""La mémoire et les options Java enregistrées sont celles du prochain démarrage.

Docker fige l'environnement d'un conteneur à sa création : le démarrer ne suffit pas, il
faut le recréer quand il ne dit plus ce que dit la base. Vraies routes, vraie remise en
route du matin et vraie tâche planifiée, sur le faux Docker de test_container_lifecycle.
"""

import copy
import threading

import docker as sdk
import pytest

import backend.webserver.models  # noqa: F401
from backend.activity.models import ServerActivity
from backend.game_server import autostart, backup_manager, docker_manager
from backend.game_server import router as gs
from backend.game_server.models import GameServer
from backend.game_server.tests.conftest import OWNER_ID, build_client
from backend.game_server.tests.test_container_lifecycle import FakeContainer, docker  # noqa: F401
from backend.scheduler import engine
from backend.scheduler.models import ScheduledTask

OLD = "deadbeefcafe"
GO = 1024 ** 3
MARGE = 512 * 1024 ** 2


class Omen:
    def __init__(self, faux, monkeypatch, status, memoire, options, **serveur):
        self.docker = faux
        env = ["EULA=TRUE", "MOTD=a=b", f"MEMORY={memoire}G",
               *(f"{nom}={valeur}" for nom, valeur in options.items())]
        self.ancien = faux.seed(
            OLD, "omen-minecraft-ownerserver", status=status,
            Config={"Env": env, "Labels": {"omen": "1"}, "Image": "itzg/minecraft-server:latest"},
            HostConfig={
                "Memory": memoire * GO + MARGE, "MemorySwap": 2 * (memoire * GO + MARGE), "CpuQuota": 150000,
                "RestartPolicy": {"Name": "unless-stopped"}, "NetworkMode": "default",
                "PortBindings": {"25565/tcp": [{"HostIp": "", "HostPort": "25570"}],
                                 "8123/tcp": [{"HostIp": "127.0.0.1", "HostPort": "30001"}]}},
            Mounts=[{"Type": "volume", "Name": "v" * 64, "Destination": "/data", "RW": True}])
        self.limites = []
        poser = FakeContainer.update

        def update(conteneur, **kw):
            self.limites.append(kw)
            poser(conteneur, **kw)
        monkeypatch.setattr(FakeContainer, "update", update)
        monkeypatch.setattr(sdk, "from_env", lambda *a, **k: faux)
        faux.ping = lambda: True
        self.client, self.session = build_client(gs.router, lambda: OWNER_ID)
        monkeypatch.setattr(engine, "SessionLocal", self.session)
        monkeypatch.setattr(engine, "_scheduler", None)
        with self.session() as db:
            db.query(GameServer).update({
                "memory_mb": memoire * 1024, "status": "running" if status == "running" else "stopped",
                "desired_status": "running", **serveur})
            db.commit()

    def appeler(self, methode, chemin, code=200, **corps):
        r = getattr(self.client, methode)(f"/api/servers/1/{chemin}", **({"json": corps} if corps else {}))
        assert r.status_code == code, r.text
        return r.json()

    def memoire(self, go, cpu=100):
        return self.appeler("put", "resources", memory_mb=int(go * 1024), cpu_percent=cpu)

    def options(self, texte):
        return self.appeler("put", "jvm-flags", jvm_flags=texte)

    def matin(self):
        with self.session() as db:
            assert autostart.start_wanted_servers(db)

    def tache(self):
        with self.session() as db:
            db.add(ScheduledTask(id=7, server_id=1, task_type="restart", interval_hours=6))
            db.commit()
        engine._execute_task(7)
        with self.session() as db:
            return db.get(ScheduledTask, 7).last_run

    @property
    def serveur(self):
        with self.session() as db:
            return db.get(GameServer, 1)

    def neuf(self):
        """Le seul conteneur qui reste : recréé, enregistré en base, allumé."""
        (seul,) = self.docker.items.values()
        assert seul.id != OLD, "le conteneur n'a pas été recréé"
        assert (self.serveur.docker_id, seul.status) == (seul.id, "running")
        return seul.kw["config"]

    def env(self):
        return dict(ligne.split("=", 1) for ligne in self.neuf()["Env"])


@pytest.fixture
def omen(docker, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(backup_manager, "BACKUPS_DIR", tmp_path / "backups")
    return lambda status="running", memoire=4, options={}, **serveur: Omen(
        docker, monkeypatch, status, memoire, options, **serveur)


DEMARRAGES = {
    "démarrer": ("exited", lambda o: o.appeler("post", "start")),
    "redémarrer": ("running", lambda o: o.appeler("post", "restart")),
    "matin": ("exited", lambda o: o.matin()),
    "tâche planifiée": ("running", lambda o: o.tache()),
}


@pytest.fixture(params=DEMARRAGES)
def demarrage(request):
    return DEMARRAGES[request.param]


# --- Ce qui a changé est pris au démarrage suivant ----------------------------

@pytest.mark.parametrize("go, memory", [(8, "8G"), (2, "2G"), (2.5, "2560M")])
def test_la_memoire_choisie_arrive_a_java(omen, demarrage, go, memory):
    status, demarrer = demarrage
    o = omen(status)
    o.memoire(go)
    demarrer(o)
    assert o.env()["MEMORY"] == memory
    limite = int(go * GO) + MARGE
    assert (o.neuf()["HostConfig"]["Memory"], o.neuf()["HostConfig"]["MemorySwap"]) == (limite, 2 * limite)


def test_les_options_java_arrivent_a_java(omen, demarrage):
    status, demarrer = demarrage
    o = omen(status, options={"JVM_XX_OPTS": "-XX:+UseSerialGC"}, jvm_flags="-XX:+UseSerialGC")
    o.options("-Xss1M -XX:+UseG1GC")
    demarrer(o)
    assert (o.env()["JVM_XX_OPTS"], o.env()["JVM_OPTS"]) == ("-XX:+UseG1GC", "-Xss1M")


def test_des_options_retirees_sont_videes(omen):
    """Absente, Docker la reprendrait de l'image faite avec l'ancien conteneur."""
    o = omen(options={"JVM_XX_OPTS": "-XX:+UseG1GC"}, jvm_flags="-XX:+UseG1GC")
    o.options("")
    o.appeler("post", "restart")
    assert o.env()["JVM_XX_OPTS"] == ""
    assert "JVM_OPTS" not in o.env()


def test_tout_le_reste_est_garde(omen):
    o = omen()
    avant = copy.deepcopy(o.ancien.attrs)
    o.memoire(8)
    o.appeler("post", "restart")
    config, host = o.neuf(), o.neuf()["HostConfig"]
    assert config["Env"][:2] == ["EULA=TRUE", "MOTD=a=b"]
    assert config["Labels"] == avant["Config"]["Labels"]
    assert host["Binds"] == ["v" * 64 + ":/data:rw"]
    for cle in ("PortBindings", "RestartPolicy", "NetworkMode", "CpuQuota"):
        assert host[cle] == avant["HostConfig"][cle]
    # Le jeu a enregistré avant la copie, et l'ancien ne part qu'une fois le nouveau allumé
    assert [e[0] for e in o.docker.log] == ["stop", "commit", "create", "start", "remove"]


# --- Rien à changer, ou pas maintenant ----------------------------------------

def test_sans_changement_le_conteneur_reste_le_meme(omen, demarrage):
    status, demarrer = demarrage
    o = omen(status, options={"JVM_OPTS": "-Xss1M"}, jvm_flags="-Xss1M")
    demarrer(o)
    assert list(o.docker.items) == [OLD]
    assert o.docker.log == ([("stop", OLD)] if status == "running" else []) + [("start", OLD)]


def test_un_jeu_sans_reglage_de_memoire_n_est_pas_recree(omen):
    o = omen(game_type="valheim")
    assert o.memoire(8)["applies_at"] is None
    o.appeler("post", "restart")
    assert list(o.docker.items) == [OLD]


def test_demarrer_un_serveur_deja_allume_ne_coupe_pas_les_joueurs(omen):
    o = omen()
    o.memoire(8)
    o.appeler("post", "start")
    assert o.docker.log == [("start", OLD)]


@pytest.mark.parametrize("status", ["running", "exited"])
def test_la_limite_ne_descend_pas_sous_l_ancien_java(omen, status):
    o = omen(status, memoire=8)
    o.memoire(4, cpu=200)
    (pose,) = o.limites
    assert pose["mem_limit"] == 8 * GO + MARGE
    assert pose["cpu_quota"] == 200000      # le CPU, lui, s'applique tout de suite


def test_un_conteneur_sans_limite_n_en_recoit_pas_sous_l_ancien_java(omen):
    o = omen(memoire=8)
    o.ancien.attrs["HostConfig"]["Memory"] = 0
    o.memoire(4)
    assert "mem_limit" not in o.limites[0]


def test_le_site_sait_quand_le_changement_sera_pris(omen):
    o = omen()
    assert o.memoire(4, cpu=200)["applies_at"] is None
    assert o.memoire(8)["applies_at"] == "restart"
    assert o.options("-Xss1M")["applies_at"] == "restart"
    o.appeler("post", "stop")
    assert o.memoire(6)["applies_at"] == "start"


# --- Échecs -------------------------------------------------------------------

@pytest.mark.parametrize("panne", ["fail_create", "fail_start_new"])
def test_recreation_ratee_l_ancien_tourne_et_c_est_dit(omen, demarrage, panne):
    status, demarrer = demarrage
    o = omen(status)
    o.memoire(8)
    setattr(o.docker, panne, OLD)
    reponse = demarrer(o)
    assert list(o.docker.items) == [OLD]
    assert (o.ancien.status, o.serveur.docker_id, o.serveur.status) == ("running", OLD, "running")
    if isinstance(reponse, dict):
        assert "anciens réglages" in reponse["warning"]
    with o.session() as db:
        (trace,) = db.query(ServerActivity).filter(ServerActivity.action == "Erreur")
        assert "anciens réglages" in trace.details


def test_reglages_illisibles_rien_n_est_recree(omen, demarrage):
    status, demarrer = demarrage
    o = omen(status)
    o.memoire(8)
    del o.ancien.attrs["Config"]
    demarrer(o)
    assert (list(o.docker.items), o.ancien.status) == ([OLD], "running")


def test_jamais_l_ancien_a_cote_d_un_nouveau_qu_on_n_arrive_pas_a_arreter(omen, monkeypatch):
    o = omen()
    o.memoire(8)

    def refuse(*a):
        raise RuntimeError("daemon muet")
    arreter = docker_manager.stop_container
    monkeypatch.setattr(autostart, "save_container", lambda *a: refuse)
    monkeypatch.setattr(docker_manager, "delete_container", refuse)
    monkeypatch.setattr(docker_manager, "stop_container", lambda i: arreter(i) if i == OLD else refuse())
    o.appeler("post", "restart", code=500)
    assert o.ancien.status == "exited"


def test_pendant_une_sauvegarde_le_conteneur_lu_n_est_pas_supprime(omen):
    o = omen()
    o.memoire(8)
    with backup_manager.exclusive(1, "sauvegarde"):
        assert "sauvegarde" in o.appeler("post", "restart")["warning"]
    assert (list(o.docker.items), o.ancien.status) == ([OLD], "running")
    o.appeler("post", "restart")
    assert o.env()["MEMORY"] == "8G"


def test_deux_demarrages_a_la_fois_un_seul_conteneur(omen, monkeypatch, tmp_path):
    """Deux copies sur le même monde l'abîmeraient : le second attend, puis ne change rien."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from backend.database import Base
    o = omen("exited")
    moteur = create_engine(f"sqlite:///{tmp_path / 'panel.db'}")
    Base.metadata.create_all(moteur)
    session = sessionmaker(bind=moteur)
    with session() as db:
        db.add(GameServer(id=1, name="S", game_type="minecraft", docker_id=OLD, memory_mb=8192))
        db.commit()
    entre, sortir = threading.Event(), threading.Event()
    copier = docker_manager.clone_container

    def lente(*a, **k):
        entre.set()
        assert sortir.wait(5)
        return copier(*a, **k)
    monkeypatch.setattr(docker_manager, "clone_container", lente)
    erreurs = []

    def demarrer():
        try:
            with session() as db:
                autostart.start_server(db.get(GameServer, 1), db)
        except Exception as e:  # noqa: BLE001
            erreurs.append(e)
    fils = [threading.Thread(target=demarrer) for _ in range(2)]
    fils[0].start()
    assert entre.wait(5)
    fils[1].start()
    fils[1].join(0.2)
    sortir.set()
    for fil in fils:
        fil.join(5)
    moteur.dispose()
    assert erreurs == []
    assert [e[0] for e in o.docker.log].count("create") == 1
    (seul,) = o.docker.items.values()
    assert seul.status == "running"
