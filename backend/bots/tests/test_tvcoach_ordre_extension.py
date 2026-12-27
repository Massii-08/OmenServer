"""La demande d'ouverture de l'extension TradingView, jouée contre le serveur.

Les JSON sont partagés avec ``tools/tv-coach-extension/tests/theme.test.js`` et
``these.test.js``, qui vérifient que ``buildOrderPayload`` produit exactement ces
contenus. Un champ rendu obligatoire par le serveur fait donc échouer cette suite.
"""
import json
from pathlib import Path

from backend.bots.tests.test_paper_router import make_client, portfolio_of

ORDRE = (Path(__file__).resolve().parents[3]
         / "tools" / "tv-coach-extension" / "tests" / "ordre_extension.json")
CONFIRME = ORDRE.with_name("ordre_extension_confirme.json")


def _demande(fichier=ORDRE):
    return json.loads(fichier.read_text(encoding="utf-8"))


def test_deux_avertissements_exigent_la_justification(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    sans_texte = _demande(CONFIRME)
    del sans_texte["confirm_justification"]

    for demande in (dict(sans_texte, confirmed=False), sans_texte):
        response = client.post("/api/paper/orders", json=demande)

        assert response.status_code == 200, response.text
        body = response.json()
        assert body.get("needs_confirm") is True, response.text
        assert body["justification_required"] is True, response.text
        assert len(body["warnings"]) >= 2, response.text
        assert portfolio_of(client)["portfolio"]["positions"] == []


def test_la_demande_confirmee_de_l_extension_ouvre_la_ligne(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)

    response = client.post("/api/paper/orders", json=_demande(CONFIRME))

    assert response.status_code == 200, response.text
    assert not response.json().get("needs_confirm"), response.text
    positions = portfolio_of(client)["portfolio"]["positions"]
    assert [p["symbol"] for p in positions] == ["NESN.SW"]


def test_la_demande_de_l_extension_ouvre_la_ligne(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    demande = _demande()

    response = client.post("/api/paper/orders", json=demande)

    assert response.status_code == 200, response.text
    assert not response.json().get("needs_confirm"), response.text
    positions = portfolio_of(client)["portfolio"]["positions"]
    assert [p["symbol"] for p in positions] == ["NESN.SW"]
    assert positions[0]["macro_theme"] == demande["macro_theme"]
    assert positions[0]["stop_loss"] == demande["stop_loss"]


def test_sans_theme_la_meme_demande_est_refusee(tmp_path, monkeypatch):
    client, _ = make_client(tmp_path, monkeypatch)
    demande = _demande()
    del demande["macro_theme"]

    response = client.post("/api/paper/orders", json=demande)

    assert response.status_code == 400, response.text
    assert portfolio_of(client)["portfolio"]["positions"] == []
