"""Piccoli file JSON condivisi da più scansioni (consegnati, rifiutati, rating).

Ogni aggiunta rilegge il file sotto lock e lo scrive in un colpo solo : due scansioni
simultanee si sommano, un'interruzione non lascia mai un file a metà, e una memoria
svuotata dal sito mentre uno scan gira resta svuotata.
"""
from __future__ import annotations

import fcntl
import json
import logging
import os
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

logger = logging.getLogger(__name__)


def load(path: Path) -> dict:
    """Il contenuto, {} se il file non esiste. Un file illeggibile è messo da parte
    (`.illeggibile`) : la prossima scrittura non deve cancellarlo."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        pass
    logger.warning(f"⚠️ {path.name} illeggibile : messo da parte, si riparte da zero")
    try:
        os.replace(path, f"{path}.illeggibile")
    except OSError:
        pass
    return {}


def save(path: Path, data: dict) -> None:
    """Scrive a parte, poi sostituisce : mai un file a metà."""
    tmp = Path(f"{path}.{os.getpid()}.tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise


@contextmanager
def update(path: Path) -> Iterator[dict]:
    """``with update(path) as data:`` rilegge, lascia modificare, poi salva."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(f"{path}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = load(path)
        before = dict(data)
        yield data
        if data != before:
            save(path, data)
