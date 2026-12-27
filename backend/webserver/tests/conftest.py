"""Supprimer un site déplace des dossiers : aucun test ne doit voir les vrais sites
de la machine (~/omenserver/websites)."""

import pytest

from backend.webserver import router as web


@pytest.fixture(autouse=True)
def dossier_jetable(tmp_path, monkeypatch):
    monkeypatch.setattr(web, "WEBSITES_DIR", str(tmp_path / "websites"))
