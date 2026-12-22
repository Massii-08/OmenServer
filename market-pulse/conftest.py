import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))


@pytest.fixture(autouse=True)
def _isolated_llm_gateway(monkeypatch, tmp_path):
    """Aucun test n'atteint l'API ni n'écrit dans le vrai journal de dépense."""
    monkeypatch.setenv("LLM_BACKEND", "cli")
    monkeypatch.setenv("LLM_GATEWAY_STATE_DIR", str(tmp_path / "llm-gateway"))
    monkeypatch.setenv("LLM_GATEWAY_ENV_FILE", str(tmp_path / "absent.env"))
    for name in ("LLM_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
        monkeypatch.delenv(name, raising=False)
