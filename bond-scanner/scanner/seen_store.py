"""
Mémoire des bonds "rejetés" — skip au prochain scan pendant 60j (2026-05-28).

Massii : "le prochain scan ne doit pas re-scanner ceux déjà scannés (les bons
ET les pas bons)".

Distinction des 3 cas après un scan :
- LIVRÉS (dans l'Excel)         → FoundStore (permanent, jamais re-livré)
- REJETÉS (yield/rating/no-Fitch) → SeenStore (skip 60j, puis re-évalué car
                                     le prix bouge → un rejeté peut devenir bon)
- OVERFLOW (valides mais hors top-N) → RIEN : reviennent au prochain scan pour
                                     concourir (cf. demande Massii précédente)

Pourquoi un TTL (et pas "pour toujours") : le yield d'un bond dépend de son
prix courant (coupon fixe + prix variable). Un bond rejeté à 3,6% aujourd'hui
peut passer 4% si son prix baisse. 60j = on évite le re-scan inutile à court
terme mais on rattrape les opportunités si le marché bouge.

Un rejet ne vaut que pour les critères du scan qui l'a prononcé : un scan plus
LARGE (rating plus bas, yield plus bas…) revoit le titre. Une entrée sans critères
(écrite avant le 27/12/2026) reste valable jusqu'à son expiration.

Stockage : ~/.cache/bond-scanner-seen.json {isin: {date, reason, criteria}}.
"""
from __future__ import annotations

import logging
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable, Optional

from scanner import json_store

logger = logging.getLogger(__name__)

SEEN_STORE_PATH = Path.home() / '.cache' / 'bond-scanner-seen.json'
SEEN_TTL = timedelta(days=60)


class SeenStore:
    """ISINs de bonds rejetés, skippés au pré-filtre pendant SEEN_TTL."""

    def __init__(self, path: Optional[Path] = None):
        self.path = path or SEEN_STORE_PATH
        self._data: dict = {}
        self._load()

    def _load(self):
        self._data = json_store.load(self.path)

    def contains(self, isin: str, criteria=None) -> bool:
        """True si cet ISIN a été rejeté il y a MOINS de 60j (donc à skipper),
        et que `criteria` (ScanCriteria) le rejetterait encore."""
        if not isin:
            return False
        entry = self._data.get(isin)
        if not entry:
            return False
        try:
            seen_date = date.fromisoformat(entry.get('date', ''))
        except ValueError:
            return False
        if date.today() - seen_date > SEEN_TTL:
            return False  # expiré → re-évaluable (le prix a pu bouger)
        old = entry.get('criteria')
        return not (criteria and old and criteria.wider_than(old))

    def add_many(self, isins: Iterable[str], reason: str = '', criteria=None) -> int:
        """Enregistre des ISINs rejetés (date du jour). Returns nb nouveaux/MAJ."""
        entry = {'date': date.today().isoformat(), 'reason': reason[:40]}
        if criteria:
            entry['criteria'] = criteria.to_dict()
        new = {isin: entry for isin in isins if isin}
        data = json_store.change(self.path, lambda d: d.update(new))
        if data is None:
            return 0
        self._data = data
        return len(new)

    def count(self) -> int:
        return len(self._data)

    def prune(self) -> int:
        """Supprime les entrées expirées (> 60j). Returns nb supprimés."""
        today = date.today()
        removed = []

        def edit(data):
            for isin, entry in list(data.items()):
                try:
                    if today - date.fromisoformat(entry.get('date', '')) <= SEEN_TTL:
                        continue
                except ValueError:
                    pass
                removed.append(data.pop(isin))

        data = json_store.change(self.path, edit)
        if data is None:
            return 0
        self._data = data
        return len(removed)

    def reset(self) -> int:
        n = len(self._data)
        self._data = {}
        try:
            if self.path.exists():
                self.path.unlink()
        except OSError as e:
            logger.warning(f"Impossible de supprimer {self.path}: {e}")
        return n
