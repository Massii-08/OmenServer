"""Agent installé sur les PC : choix du jeton et script de configuration."""
import importlib.util
import json
import os
import stat
import sys
from pathlib import Path

import pytest

AGENT_DIR = Path(__file__).resolve().parents[3] / "tools" / "diagnostic_agent"
TOKEN = "oma_" + "A" * 43
KEYS = ("OMEN_AGENT_TOKEN", "OMEN_JWT_SECRET", "OMEN_AGENT_USERNAME", "OMEN_AGENT_ID",
        "OMEN_HUB_URL", "OMEN_AGENT_MACHINE")


def _load(name, filename, monkeypatch):
    monkeypatch.syspath_prepend(str(AGENT_DIR))
    spec = importlib.util.spec_from_file_location(name, str(AGENT_DIR / filename))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture
def load_agent(monkeypatch):
    def _go(**env):
        for k in KEYS:
            monkeypatch.delenv(k, raising=False)
        for k, v in dict({"OMEN_AGENT_USERNAME": "admin", "OMEN_AGENT_MACHINE": "mon pc"}, **env).items():
            monkeypatch.setenv(k, v)
        # Ne jamais lire le .env d'une vraie installation pendant les tests.
        monkeypatch.setattr(Path, "exists", lambda self: False)
        return _load("diag_agent_main", "main.py", monkeypatch)
    yield _go
    for name in [n for n in sys.modules if n == "modules" or n.startswith("modules.")]:
        del sys.modules[name]


def test_le_jeton_est_prioritaire_et_absent_de_l_url(load_agent):
    agent = load_agent(OMEN_AGENT_TOKEN=" " + TOKEN + "\n", OMEN_JWT_SECRET="ancien")
    assert json.loads(agent.auth_message()) == {"type": "auth", "token": TOKEN}
    assert agent.agent_url().endswith("/agent/admin/mon-pc")
    assert "token" not in agent.agent_url()


def test_repli_sur_l_ancien_secret(load_agent):
    import jwt
    agent = load_agent(OMEN_JWT_SECRET="ancien-secret-de-test-assez-long-0123456789")
    token = json.loads(agent.auth_message())["token"]
    payload = jwt.decode(token, "ancien-secret-de-test-assez-long-0123456789", algorithms=["HS256"])
    assert payload["sub"] == "admin"


def test_sans_aucun_secret_pas_de_connexion(load_agent):
    assert load_agent().auth_message() is None


# --- configure.py -------------------------------------------------------------

@pytest.fixture
def cfg(monkeypatch):
    return _load("diag_agent_configure", "configure.py", monkeypatch)


def test_nettoyage_et_controle_du_jeton(cfg):
    assert cfg.clean_token(" \t" + TOKEN[:20] + "\r\n" + TOKEN[20:] + "\n") == TOKEN
    assert cfg.token_error(TOKEN) is None
    assert cfg.token_error("")
    assert "2" in cfg.token_error(TOKEN * 2)           # collé deux fois
    assert cfg.token_error(TOKEN[:-1])
    assert cfg.token_error("x" * len(TOKEN))


def _run(cfg, tmp_path, answers, secrets):
    out = []
    answers, secrets = iter(answers), iter(secrets)
    code = cfg.main(env_path=tmp_path / ".env", ask=lambda p: next(answers),
                    ask_secret=lambda p: next(secrets), say=out.append)
    return code, "\n".join(out)


def test_configure_ecrit_un_env_0600_sans_l_ancien_secret(cfg, tmp_path):
    env = tmp_path / ".env"
    env.write_text("OMEN_AGENT_USERNAME=admin\nOMEN_HUB_URL=wss://hub/ws/sysdoc\n"
                   "OMEN_JWT_SECRET=vieille-cle\n")
    os.chmod(str(env), 0o644)
    # Réponses vides : on garde le compte et le hub déjà réglés.
    code, out = _run(cfg, tmp_path, ["", "", "mon pc"], [TOKEN * 2, " " + TOKEN + "\r"])
    assert code == 0
    text = env.read_text()
    assert "vieille-cle" not in text and "OMEN_JWT_SECRET" not in text
    assert "OMEN_AGENT_TOKEN=" + TOKEN + "\n" in text
    assert "OMEN_AGENT_USERNAME=admin\n" in text
    assert "OMEN_HUB_URL=wss://hub/ws/sysdoc\n" in text
    assert "OMEN_AGENT_MACHINE=mon-pc\n" in text
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    assert TOKEN not in out


def test_configure_abandonne_sans_toucher_au_env(cfg, tmp_path):
    env = tmp_path / ".env"
    env.write_text("OMEN_JWT_SECRET=vieille-cle\n")
    code, _ = _run(cfg, tmp_path, ["admin", "", "pc"], ["", "trop-court", TOKEN * 3])
    assert code == 1
    assert env.read_text() == "OMEN_JWT_SECRET=vieille-cle\n"


@pytest.mark.parametrize("name", ["setup_macos.sh", "setup_windows.bat"])
def test_les_installateurs_ne_demandent_plus_la_cle_du_hub(name):
    src = (AGENT_DIR / name).read_text(encoding="utf-8")
    assert "configure.py" in src
    assert "SECRET_KEY" not in src and "OMEN_JWT_SECRET" not in src


# --- Geler les applications ---------------------------------------------------

def test_l_agent_ne_se_gele_jamais_lui_meme(monkeypatch):
    """Gelé, il ne recevrait plus la commande « Reprendre » : ce PC serait perdu."""
    pm = _load("diag_agent_process_manager", "modules/process_manager.py", monkeypatch)
    moi, autre = os.getpid(), os.getpid() + 1
    geles = []

    class FauxProcess:
        def __init__(self, pid):
            self.pid = pid
            self.info = {"pid": pid, "name": self.name(), "exe": self.exe(),
                         "status": "running", "memory_info": None}

        def name(self):
            return "python3"

        def exe(self):
            return "/opt/venv/python3"

        def suspend(self):
            geles.append(self.pid)

    monkeypatch.setattr(pm.psutil, "Process", FauxProcess)
    monkeypatch.setattr(pm.psutil, "process_iter", lambda _champs: [FauxProcess(moi), FauxProcess(autre)])

    assert [p["pid"] for p in pm.get_suspensible_processes()] == [autre]
    bilan = pm.bulk_suspend([moi, autre])
    assert geles == [autre]
    assert [r["status"] for r in bilan["results"]] == ["error", "success"]
