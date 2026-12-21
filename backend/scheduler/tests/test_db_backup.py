"""Sauvegarde de la base du panel."""
import json
import logging
import os
import sqlite3
import stat
import tarfile
from datetime import datetime, timedelta

import pytest

from backend.scheduler import db_backup as b

NOW = datetime(2026, 12, 21, 4, 15)


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.delenv(b.MIRROR_ENV, raising=False)
    data = tmp_path / "data"
    data.mkdir()
    db = data / "omenserver.db"
    conn = sqlite3.connect(str(db))
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE users (id INTEGER, name TEXT)")
    conn.execute("INSERT INTO users VALUES (1, 'massii')")
    conn.commit()
    yield {"data": data, "db": db, "conn": conn, "dest": data / "db-backups"}
    conn.close()


def _run(env, now=NOW, **kw):
    return b.run_backup(source=env["db"], data_dir=env["data"], dest=env["dest"], now=now, **kw)


def _mode(path):
    return stat.S_IMODE(os.stat(str(path)).st_mode)


def test_backup_contient_les_ecritures_encore_dans_le_wal(env):
    env["conn"].execute("PRAGMA wal_autocheckpoint=0")
    env["conn"].execute("INSERT INTO users VALUES (2, 'dans-le-wal')")
    env["conn"].commit()
    assert os.path.getsize(str(env["db"]) + "-wal") > 0     # le témoin est valable
    res = _run(env)
    conn = sqlite3.connect(str(res["db"]))
    assert conn.execute("SELECT count(*) FROM users").fetchone() == (2,)
    assert conn.execute("PRAGMA journal_mode").fetchone() == ("delete",)
    conn.close()
    b.verify(res["db"])


def test_fichiers_prives_et_aucun_temporaire(env):
    old = os.umask(0)
    try:
        res = _run(env)
    finally:
        os.umask(old)
    assert _mode(res["db"]) == 0o600 and _mode(res["config"]) == 0o600
    assert _mode(env["dest"]) == 0o700
    assert sorted(os.listdir(str(env["dest"]))) == sorted([res["db"].name, res["config"].name])


def test_archive_des_json_de_configuration(env):
    d = env["data"]
    for rel in ("power_schedule.json", "market_pulse/prefs.json", "agentchat/salons.json",
                "logs/a.json", "mc_agent_logs/a.json", "mc-captures/x/a.json", "backups/a.json",
                "market_pulse/runs/1/results.json", "servers/1/usercache.json",
                "paper_trading/agenda.cache.json"):
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        (d / rel).write_text(json.dumps({"k": rel}))
    (d / "notes.txt").write_text("x")
    (d / "gros.json").write_bytes(b"0" * (b.MAX_CONFIG_BYTES + 1))
    with tarfile.open(str(_run(env)["config"])) as tar:
        assert sorted(tar.getnames()) == ["agentchat/salons.json", "market_pulse/prefs.json",
                                          "power_schedule.json"]


def test_source_absente_ne_cree_rien(env, tmp_path):
    with pytest.raises(b.BackupError):
        b.run_backup(source=tmp_path / "absente.db", data_dir=env["data"], dest=env["dest"])
    assert not (tmp_path / "absente.db").exists()
    assert os.listdir(str(env["dest"])) == []


def test_source_corrompue_refusee_sans_toucher_aux_anciennes(env, tmp_path):
    good = _run(env, now=NOW - timedelta(days=1))
    bad = tmp_path / "bad.db"
    bad.write_bytes(b"pas une base" * 500)
    with pytest.raises(b.BackupError):
        b.run_backup(source=bad, data_dir=env["data"], dest=env["dest"], now=NOW)
    assert good["db"].exists() and len(os.listdir(str(env["dest"]))) == 2


def test_verify(env, tmp_path):
    res = _run(env)
    b.verify(res["config"])
    assert b.main(["--verify", str(res["db"])]) == 0
    blob = bytearray(res["db"].read_bytes())
    blob[4096:] = b"\xff" * (len(blob) - 4096)
    broken = tmp_path / "broken.db"
    broken.write_bytes(bytes(blob))
    assert b.main(["--verify", str(broken)]) == 1
    empty = tmp_path / "empty.db"
    empty.write_bytes(b"")
    assert b.main(["--verify", str(empty)]) == 1
    cut = tmp_path / "cut.tar.gz"
    cut.write_bytes(res["config"].read_bytes()[:20])
    assert b.main(["--verify", str(cut)]) == 1


def test_rotation_14_jours_et_8_semaines():
    stamps = [NOW - timedelta(days=i) for i in range(200)]
    keep = sorted(b.stamps_to_keep(stamps), reverse=True)
    assert keep[:14] == stamps[:14]
    weekly = keep[14:]
    assert len(weekly) == 8
    assert len({tuple(s.isocalendar())[:2] for s in weekly}) == 8


def test_rotation_jour_apres_jour_garde_l_historique():
    """Purge appliquée chaque jour (pas d'un coup) : les hebdomadaires survivent."""
    kept = set()
    for i in range(120):
        kept = b.stamps_to_keep(kept | {NOW + timedelta(days=i)})
    assert len(kept) == 22


def test_rotation_ne_touche_pas_aux_autres_fichiers(env):
    env["dest"].mkdir()
    (env["dest"] / "a-garder.db").write_text("x")
    for i in range(1, 121):
        s = (NOW - timedelta(days=i)).strftime(b._STAMP)
        (env["dest"] / ("omenserver-%s.db" % s)).write_text("x")
        (env["dest"] / ("config-%s.tar.gz" % s)).write_text("x")
    _run(env)
    names = os.listdir(str(env["dest"]))
    assert "a-garder.db" in names and len(names) == 1 + 22 * 2


def test_miroir(env, tmp_path, monkeypatch):
    mirror = tmp_path / "disque" / "panel"
    monkeypatch.setenv(b.MIRROR_ENV, str(mirror))
    res = _run(env)     # disque non monté
    assert "disque" in res["mirror_error"] and res["db"].exists()
    assert not mirror.parent.exists()
    mirror.parent.mkdir()
    res = _run(env, now=NOW + timedelta(days=1))
    assert res["mirror_error"] is None
    b.verify(mirror / res["db"].name)
    assert _mode(mirror / res["db"].name) == 0o600
    assert (mirror / res["config"].name).exists()


@pytest.mark.parametrize("last,now,expected", [
    (None, NOW, True),
    (NOW - timedelta(hours=27), NOW + timedelta(hours=2), True),
    (NOW, NOW + timedelta(hours=8), False),
    (NOW, NOW + timedelta(hours=23), False),
    # machine endormie à 04:15 : sauvegardée au réveil hier, à refaire aujourd'hui
    (datetime(2026, 12, 20, 6, 5), datetime(2026, 12, 21, 6, 5), True),
])
def test_rattrapage(last, now, expected):
    assert b.should_catch_up(last, now) is expected


class _Sched:
    def __init__(self):
        self.jobs = {}

    def add_job(self, func, **kw):
        self.jobs[kw["id"]] = kw


def test_arm_jobs(env, monkeypatch):
    monkeypatch.setattr(b, "DATA_DIR", env["data"])
    s = _Sched()
    b.arm_jobs(s, now=NOW + timedelta(hours=1))
    assert set(s.jobs) == {"db_backup", "db_backup_catchup"}
    assert "hour='4', minute='15'" in str(s.jobs["db_backup"]["trigger"])
    _run(env, now=NOW)
    s = _Sched()
    b.arm_jobs(s, now=NOW + timedelta(hours=1))
    assert set(s.jobs) == {"db_backup"}


def test_echec_journalise_jamais_leve(monkeypatch, caplog):
    def boom():
        raise OSError("disque plein")
    monkeypatch.setattr(b, "run_backup", boom)
    with caplog.at_level(logging.ERROR, logger="omenserver"):
        b.run_scheduled()
    assert [r.levelname for r in caplog.records] == ["ERROR"]
