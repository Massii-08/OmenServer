"""
Modelli dati per il Bond Scanner.

ScannedBond rappresenta un'obbligazione trovata durante la scansione
del mercato, con tutti i dati necessari per il filtraggio e il calcolo yield.
"""

import calendar
from dataclasses import dataclass, field
from datetime import date
from typing import List, Optional


def add_months(day: date, months: int) -> date:
    """`day` + mesi di CALENDARIO (il 31 agosto + 6 mesi è l'ultimo di febbraio)."""
    year, month0 = divmod(day.year * 12 + day.month - 1 + months, 12)
    last = calendar.monthrange(year, month0 + 1)[1]
    return date(year, month0 + 1, min(day.day, last))


@dataclass
class RatingInfo:
    """Un rating proveniente da una fonte specifica."""

    value: str        # Es: "AA-", "BBB+", "Baa1"
    source: str       # Tag corto: "DB", "BF", "BS"
    source_full: str  # Nome completo: "Deutsche Börse", "Börse Frankfurt", "Börse Stuttgart"
    source_url: str = ""  # URL Fitch de la page qui PROUVE le rating (vérifiable à la main)

    def __repr__(self) -> str:
        return f"{self.value} ({self.source})"


@dataclass
class ScannedBond:
    """Dati di un'obbligazione trovata durante la scansione del mercato."""

    isin: str
    name: str = ""

    # Dati di prezzo
    current_price: Optional[float] = None
    currency: str = "EUR"

    # Dati master
    coupon_rate: Optional[float] = None  # Tasso cedola (es: 3.375)
    maturity_date: Optional[date] = None
    # True = il listing dà solo l'ANNO e maturity_date vale 31/12 per
    # convenzione (audit 22/12/2026). Diventa False solo con la data esatta
    # letta nella pagina di dettaglio.
    maturity_approx: bool = False
    issue_date: Optional[date] = None

    # Dati aggiuntivi
    volume: Optional[str] = None
    min_piece: Optional[str] = None

    # Rating multi-source
    ratings: List[RatingInfo] = field(default_factory=list)  # Tutti i rating trovati
    rating: Optional[str] = None          # Rating finale (per filtro compatibilità)
    rating_display: Optional[str] = None  # Per Excel: "AA- (DB, BS)" o "AA- (DB) / A+ (BS)"
    rating_url: Optional[str] = None      # URL Fitch vérifiable (lien hypertexte Excel col. G)

    # Yield calcolato dal bot
    calculated_yield: Optional[float] = None

    # Task 15 (2026-05-28) : score equilibrato 50% rating / 50% yield (scoring.py)
    # impostato da scanner.scoring.top_n_per_currency() prima di passare al
    # ReportGenerator. Usato per ordinare il foglio Excel per qualità globale.
    composite_score: float = 0.0

    # Metadata
    source: str = "Deutsche Börse"
    fetch_date: Optional[date] = None
    error: Optional[str] = None

    def is_complete(self) -> bool:
        """Verifica se abbiamo tutti i dati necessari per calcolare il yield."""
        return all([
            self.current_price is not None,
            self.coupon_rate is not None,
            self.maturity_date is not None,
        ])

    def years_to_maturity(self) -> Optional[float]:
        """Calcola gli anni rimanenti alla scadenza."""
        if self.maturity_date is None:
            return None
        today = date.today()
        delta = self.maturity_date - today
        return delta.days / 365.25

    def earliest_maturity(self) -> Optional[date]:
        """La scadenza più VICINA possibile : la data stessa se è esatta, il
        1° gennaio dell'anno se ne conosciamo solo l'anno."""
        if self.maturity_date is None or not self.maturity_approx:
            return self.maturity_date
        return date(self.maturity_date.year, 1, 1)

    def __repr__(self) -> str:
        return (
            f"ScannedBond(isin={self.isin}, name='{self.name[:40]}', "
            f"price={self.current_price}, coupon={self.coupon_rate}%, "
            f"maturity={self.maturity_date}, yield={self.calculated_yield}, "
            f"currency={self.currency})"
        )
