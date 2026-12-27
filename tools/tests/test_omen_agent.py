"""Tests de tools/omen_agent.py, l'agent copié tel quel sur chaque PC.

Le script est EXÉCUTÉ (psutil et requests factices, aucun réseau) : un PC qui
n'arrive pas à le démarrer ne se signale nulle part, il manque juste sur le
tableau de bord.
"""

import runpy
import sys
import types
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "omen_agent.py"


class _Fin(BaseException):
    """Coupe la boucle infinie de l'agent (n'est pas une Exception : l'agent les avale)."""


def _psutil(temperature):
    mesure = types.SimpleNamespace(total=8 * 1024 ** 3, used=2 * 1024 ** 3)
    capteurs = {"cpu": [types.SimpleNamespace(current=temperature)]} if temperature else {}
    return types.SimpleNamespace(
        cpu_percent=lambda interval=None: 12.5,
        cpu_count=lambda: 4,
        virtual_memory=lambda: mesure,
        disk_usage=lambda chemin: mesure,
        sensors_temperatures=lambda: capteurs,
        boot_time=lambda: 1_700_000_000,
    )


def _lancer(monkeypatch, temperature, reponse):
    """Fait tourner l'agent pendant un tour ; rend les requêtes envoyées."""
    envois = []

    def post(url, json=None, headers=None, timeout=None):
        envois.append({"url": url, "stats": json, "headers": headers})
        return types.SimpleNamespace(status_code=200, json=lambda: reponse)

    faux_requests = types.SimpleNamespace(
        post=post,
        exceptions=types.SimpleNamespace(ConnectionError=ConnectionError),
    )
    monkeypatch.setitem(sys.modules, "psutil", _psutil(temperature))
    monkeypatch.setitem(sys.modules, "requests", faux_requests)

    def dormir(secondes):
        raise _Fin

    monkeypatch.setattr("time.sleep", dormir)
    with pytest.raises(_Fin):
        runpy.run_path(str(SCRIPT), run_name="__main__")
    return envois


@pytest.mark.parametrize("temperature", [51.4, None])
def test_l_agent_demarre_et_envoie_ses_mesures(monkeypatch, capsys, temperature):
    envois = _lancer(monkeypatch, temperature, {"status": "ok", "commands": []})
    assert len(envois) == 1
    assert envois[0]["url"].endswith("/api/nodes/heartbeat")
    assert envois[0]["stats"]["cpu_percent"] == 12.5
    sortie = capsys.readouterr().out
    assert "CPU 12.5%" in sortie
    assert ("51.4°C" in sortie) is (temperature is not None)
    assert "Erreur" not in sortie
