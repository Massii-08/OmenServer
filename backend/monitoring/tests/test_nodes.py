"""PC du réseau : clé de l'agent et commandes à distance (redémarrer, éteindre)."""
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth.utils import get_current_user
from backend.monitoring import nodes_router as nr


@pytest.fixture
def panel(monkeypatch, tmp_path):
    """``panel.battement(pc)`` = un heartbeat ; ``panel.t`` = l'heure, à avancer."""
    monkeypatch.setattr(nr, "_KEY_DIR", tmp_path)
    monkeypatch.setattr(nr, "_KEY_FILE", tmp_path / "cle.txt")
    monkeypatch.setattr(nr, "_nodes", {})
    monkeypatch.setattr(nr, "_pending_commands", {})
    p = types.SimpleNamespace(t=1000.0, fichier=tmp_path / "cle.txt")
    monkeypatch.setattr(nr, "time", types.SimpleNamespace(time=lambda: p.t))
    app = FastAPI()
    app.include_router(nr.router)
    app.dependency_overrides[get_current_user] = lambda: types.SimpleNamespace(is_admin=True)
    p.client = TestClient(app, raise_server_exceptions=False)
    p.cle = nr._get_or_create_api_key()

    def battement(pc, cle=p.cle):
        entetes = {"X-Agent-Key": cle} if cle is not None else {}
        return p.client.post("/api/nodes/heartbeat", json={"hostname": pc}, headers=entetes)
    p.battement = battement
    p.action = lambda pc, quoi: p.client.post("/api/nodes/%s/%s" % (pc, quoi))
    return p


def _recues(reponse):
    assert reponse.status_code == 200, reponse.text
    return [c["command"] for c in reponse.json()["commands"]]


def test_une_commande_arrive_une_fois_au_battement_suivant(panel):
    panel.battement("pc-salon")
    panel.battement("pc-bureau")
    assert panel.action("pc-salon", "shutdown").status_code == 200
    panel.t += 10
    assert _recues(panel.battement("pc-bureau")) == []
    assert _recues(panel.battement("pc-salon")) == ["shutdown"]
    assert _recues(panel.battement("pc-salon")) == []


def test_un_pc_rallume_le_lendemain_ne_s_eteint_pas(panel):
    """Deuxième clic pendant que le PC s'éteint : la commande n'est jamais livrée,
    elle ne doit pas attendre le prochain démarrage."""
    panel.battement("pc-salon")
    panel.action("pc-salon", "shutdown")
    panel.t += 10
    assert _recues(panel.battement("pc-salon")) == ["shutdown"]
    panel.t += 5
    assert panel.action("pc-salon", "shutdown").status_code == 200     # encore « en ligne »
    panel.t += 9 * 3600
    assert _recues(panel.battement("pc-salon")) == []


@pytest.mark.parametrize("contenu", ["", "\n"])
def test_un_fichier_de_cle_vide_n_ouvre_pas_la_porte(panel, contenu):
    """Disque plein pendant l'écriture : une clé neuve, pas « aucune clé »."""
    panel.fichier.write_text(contenu)
    assert panel.battement("intrus", cle=None).status_code == 403
    assert panel.battement("intrus", cle="").status_code == 403
    assert len(panel.client.get("/api/nodes/key").json()["key"]) >= 32


def test_une_cle_avec_un_accent_est_refusee(panel):
    assert panel.battement("pc", cle="clé".encode("utf-8")).status_code == 403


def test_une_ecriture_ratee_garde_l_ancienne_cle(panel, monkeypatch):
    def disque_plein(*args, **kwargs):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(nr.os, "fdopen", disque_plein)
        assert panel.client.post("/api/nodes/key/reset").status_code == 500
    assert panel.battement("pc").status_code == 200


@pytest.mark.parametrize("valeur", ["NaN", "Infinity"])
def test_une_mesure_impossible_ne_cache_pas_les_autres_pc(panel, valeur):
    """Un capteur muet sur un PC ne doit pas vider le tableau de bord de tout le monde."""
    panel.battement("pc-salon")
    r = panel.client.post(
        "/api/nodes/heartbeat",
        content='{"hostname": "pc-bureau", "ram_percent": 40, "cpu_percent": %s, "temperature": %s}' % (valeur, valeur),
        headers={"X-Agent-Key": panel.cle, "Content-Type": "application/json"})
    assert r.status_code == 200
    liste = panel.client.get("/api/nodes")
    assert liste.status_code == 200
    pcs = {pc["hostname"]: pc for pc in liste.json()}
    assert sorted(pcs) == ["pc-bureau", "pc-salon"]
    assert (pcs["pc-bureau"]["cpu_percent"], pcs["pc-bureau"]["temperature"]) == (0, None)
    assert pcs["pc-bureau"]["ram_percent"] == 40
