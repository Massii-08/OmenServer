"""Helper LLM du harvester. SETUP ONLY : c'est sa seule étape IA.

Passe par la passerelle (`backend/llm_gateway.py`) : API d'abord, CLI Claude en
repli, coût inscrit au journal et plafond mensuel respecté.

CLI : `claude -p` lit le prompt sur stdin ; `--output-format json` renvoie une
enveloppe {..., "result": "<texte>"}. `run` est injectable → test sans CLI.
Chemin complet du binaire car le service systemd a un PATH minimal."""
import json
import os
import subprocess
import tempfile
from typing import Any, Callable, Dict, Optional

from backend import llm_gateway as gw

_REAL_RUN = subprocess.run
CLAUDE_BIN = os.environ.get("CLAUDE_BIN") or os.path.expanduser("~/.local/bin/claude")


def extract_json(text: str) -> Dict[str, Any]:
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("no JSON in LLM response: {0}".format(text[:200]))
    return json.loads(text[start:end + 1])


def _claude(prompt: str, model: str = "", timeout: int = 180,
            run: Callable = _REAL_RUN) -> Dict[str, Any]:
    """JSON de la réponse. Un `run` injecté (tests) va droit au CLI."""
    if run is not _REAL_RUN:
        return extract_json(_cli_text(prompt, model, timeout, run))
    res = gw.complete(prompt, label="harvester_setup", tier="sonnet",
                      model=model or None, timeout=timeout,
                      cli=lambda: _cli_text(prompt, model, timeout, subprocess.run,
                                            env=gw.cli_env()))
    return extract_json(res.text)


def _cli_text(prompt: str, model: str, timeout: int, run: Callable,
              env: Optional[Dict[str, str]] = None) -> str:
    cmd = [CLAUDE_BIN, "-p", "--output-format", "json"]
    if model:
        cmd += ["--model", model]
    extra = {} if env is None else {"env": env}
    # Dossier VIDE : ni CLAUDE.md ni fichiers du projet, le prompt contient le HTML
    # d'un site extérieur.
    with tempfile.TemporaryDirectory(prefix="harvester-llm-") as cwd:
        proc = run(cmd, input=prompt, capture_output=True, text=True, timeout=timeout,
                   cwd=cwd, **extra)
    if proc.returncode != 0:
        raise RuntimeError("claude cli rc={0}: {1}".format(
            proc.returncode, (proc.stderr or "")[:200]))
    envelope = json.loads(proc.stdout)
    if envelope.get("is_error"):
        raise RuntimeError("claude error: {0}".format(
            str(envelope.get("result", ""))[:200]))
    return envelope.get("result", "")
