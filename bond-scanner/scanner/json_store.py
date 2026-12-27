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
from typing import Iterator, Optional

logger = logging.getLogger(__name__)


def _parse(path: Path) -> Optional[dict]:
    """Il contenuto, {} se il file non esiste, None se è rovinato. Un OSError (disco
    occupato, troppi file aperti) risale : il file è forse sano, non si sa."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def load(path: Path) -> dict:
    """In sola lettura : {} se il file manca, è rovinato o non si legge adesso."""
    try:
        data = _parse(path)
    except OSError as e:
        logger.warning(f"⚠️ {path.name} non leggibile adesso, si continua senza : {e}")
        return {}
    return data or {}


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
def _update(path: Path) -> Iterator[dict]:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(f"{path}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = _parse(path)
        if data is None:        # contenuto rovinato : conservato, mai sovrascritto
            logger.warning(f"⚠️ {path.name} illeggibile : messo da parte, si riparte da zero")
            os.replace(path, f"{path}.illeggibile")
            data = {}
        before = dict(data)
        yield data
        if data != before:
            save(path, data)


def change(path: Path, edit) -> Optional[dict]:
    """Rilegge, applica ``edit(data)``, salva. None se il disco non lo permette : il
    file resta com'è, la modifica è persa e registrata, la scansione continua."""
    try:
        with _update(path) as data:
            edit(data)
        return data
    except OSError as e:
        logger.error(f"⚠️ {path.name} non aggiornato : {e}")
        return None
