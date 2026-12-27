"""
Orchestratore principale del Bond Scanner.

Coordina lo scraping del mercato, il filtraggio, il calcolo yield
e la generazione del report Excel.

Flusso:
1. Scansiona Deutsche Börse per ogni valuta (EUR, USD, GBP)
2. Filtra secondo i criteri (prezzo, scadenza, yield, rating)
3. Calcola il yield per ogni bond filtrato
4. Genera il report Excel nel formato "Lista acquisti"

Rate limit: max 2 scansioni al giorno.
Tutti i log sono in italiano 🇮🇹
"""

import asyncio
import logging
import time
from datetime import date
from pathlib import Path
from typing import List, Optional

from scanner.models import ScannedBond, add_months
from scanner.market_scraper import MarketScraper
from scanner.scoring import top_n_per_currency, compute_quotas
from scanner.found_store import FoundStore
from scanner.seen_store import SeenStore
from filter.criteria import ScanCriteria
from calculator.yield_calculator import (
    calculate_yield_at_current_price,
    calculate_yield_zero_coupon,
    calculate_yield_perpetual,
)
from excel.report_generator import ReportGenerator
from bot.rate_limiter import check_rate_limit, record_scan, get_usage_info

logger = logging.getLogger(__name__)

# Sotto i 18 mesi, qualche mese d'errore sulla scadenza sposta il rendimento di
# punti interi : senza data esatta, un bond così non viene classificato.
SHORT_MATURITY_MONTHS = 18


class BondScanner:
    """
    Bot principale che coordina la scansione del mercato obbligazionario.

    ⚠️ Limite: max 2 scansioni al giorno.
    """

    def __init__(
        self,
        criteria: ScanCriteria = None,
        headless: bool = True,
        delay: float = 1.0,
        price_threshold: float = 101.0,
        target_count: int = 20,
        dedup: bool = True,
    ):
        """
        Args:
            criteria: Criteri di filtro configurabili
            headless: Se True, browser invisibile
            delay: Pausa tra le richieste (secondi)
            price_threshold: Soglia di prezzo per la colorazione rosso/nero
            target_count: Numero target di bond nell'Excel finale (Task 15,
                          2026-05-28). Il pool completo viene comunque scansionato
                          per avere abbastanza candidati da scorere e ordinare;
                          alla fine si prendono i top-N per valuta secondo lo
                          split equilibrato (1 valuta=100, 2=50/50, 3=34/33/33).
                          0 = nessun cap (rende l'intero pool, sconsigliato).
        """
        self.criteria = criteria or ScanCriteria()
        self.headless = headless
        self.delay = delay
        self.price_threshold = price_threshold
        self.target_count = target_count
        # Dédup persistante inter-scans (2026-05-28) : un bond déjà livré dans
        # un Excel précédent n'est jamais re-recherché. Économise aussi la
        # quota Brave. Set dedup=False pour désactiver (ex. test).
        self.dedup = dedup
        self.found_store = FoundStore() if dedup else None
        # Mémoire des rejetés (2026-05-28) : skip 60j les bonds évalués-mais-
        # pas-retenus (yield/rating/no-Fitch) pour ne pas les re-scanner.
        self.seen_store = SeenStore() if dedup else None
        # Task 18 (2026-05-28) : timeout hard di 45 min per evitare scansioni
        # che si bloccano indefinitamente (Brave rate-limit a cascata, Deutsche
        # Börse lento, ecc.). Allo scadere si interrompe la raccolta e si
        # genera comunque l'Excel con i bond trovati fin qui.
        self.scan_timeout_seconds = 45 * 60
        self.stats = {
            'total_scanned': 0,
            'total_filtered': 0,
            'total_with_yield': 0,
            'total_discarded': 0,
            'total_errors': 0,
            'by_currency': {},
            'timed_out': False,        # True se _scan_timed_out() ha sparato
            'quota_exhausted': False,  # True se Fitch non risponde più (nome storico)
            'elapsed_seconds': 0,      # tempo totale della fase scan
        }
        self._stopped = False
        self._scan_start: Optional[float] = None  # time.monotonic() al via di scan()
        # Budget Brave (2026-05-28, demande Massii) : nb max d'appels Brave
        # par scan. Élevé (1500) car la DÉDUP + le CACHE amortissent : un ISIN
        # déjà analysé n'est pas re-payé (cache hit), un bond déjà livré est
        # skippé (found_store). Donc chaque relance trouve du NOUVEAU sans
        # re-burn la quota. La détection 429 quota-exhausted (rating_providers)
        # reste le garde-fou si on dépasse les 1000/mois free.
        self._rating_calls = 0
        self.rating_budget = 1500
        # Brave free tier = 1 req/sec → on espace les appels pour éviter les
        # 429 transitoires (qui seraient pris à tort pour un quota épuisé).
        self._brave_min_interval = 1.1
        # Data esatta dei FINALISTI (audit 22/12/2026) : una visita di pagina
        # ciascuno, più quelli che subentrano. Tetto duro in visite e in tempo.
        self.detail_budget = (min(120, max(20, 2 * target_count))
                              if target_count > 0 else 120)
        self.detail_seconds = 10 * 60
        self._user_stopped = False

    def _scan_timed_out(self) -> bool:
        """True se abbiamo superato self.scan_timeout_seconds dall'avvio."""
        if self._scan_start is None:
            return False
        return (time.monotonic() - self._scan_start) >= self.scan_timeout_seconds

    def stop(self):
        """Arresta la scansione in corso."""
        self._stopped = True
        self._user_stopped = True
        logger.info("⏹ Arresto scansione richiesto...")

    async def scan(self, output_path: str = None) -> dict:
        """
        Esegue la scansione completa del mercato.

        Args:
            output_path: Percorso del file Excel di output.
                         Se None, genera un nome automatico.

        Returns:
            Dizionario con statistiche e percorso del file.
        """
        # Check rate limit
        allowed, remaining = check_rate_limit()
        logger.info(get_usage_info())

        if not allowed:
            logger.error(
                "🚫 Limite giornaliero raggiunto (2/2 scansioni).\n"
                "   Il contatore si resetta a mezzanotte."
            )
            return {'error': 'Limite giornaliero raggiunto (2/2)'}

        # Output path
        if output_path is None:
            today = date.today().strftime('%Y-%m-%d')
            output_path = f"Opportunita_Bond_{today}.xlsx"

        logger.info("=" * 60)
        logger.info("🚀 BOND SCANNER — Avvio scansione del mercato")
        logger.info("=" * 60)
        logger.info(f"📋 {self.criteria}")
        if self.target_count > 0:
            logger.info(f"🎯 Target Excel: {self.target_count} bond ({len(self.criteria.currencies)} valute)")
        logger.info(f"📂 Output: {output_path}")
        logger.info("")

        # Task 18 — avvia il cronometro per il timeout 45 min
        self._scan_start = time.monotonic()
        logger.info(f"⏱ Timeout scan impostato a {self.scan_timeout_seconds // 60} min")

        all_filtered_bonds: List[ScannedBond] = []
        seen_isins: set = set()  # Deduplica globale tra scansioni multi-valuta
        # ISINs évalués-mais-rejetés ce scan (yield/rating/no-Fitch) → seront
        # ajoutés au seen_store en fin de scan (skip 60j au prochain run).
        rejected_isins: set = set()

        # "Continue jusqu'au target" (2026-05-28) : quota par devise. Quand
        # une devise atteint son quota de bonds VALIDES, on arrête de la
        # scanner (early-stop) et on passe à la suivante. compute_quotas
        # répartit le target sur les devises (3 sur EUR seul = 3 ; 3 sur
        # EUR+USD+GBP = 1/1/1).
        currencies_list = list(self.criteria.currencies)
        quotas = compute_quotas(self.target_count, len(currencies_list)) if self.target_count > 0 else []
        currency_quota = dict(zip(currencies_list, quotas)) if quotas else {}

        async with MarketScraper(headless=self.headless) as scraper:
            record_scan()       # browser pronto : solo ora la scansione conta
            for currency in self.criteria.currencies:
                if self._stopped:
                    logger.info("⏹ Scansione interrotta dall'utente")
                    break

                logger.info(f"\n{'─'*60}")
                logger.info(f"🔍 Scansione {currency}...")
                logger.info(f"{'─'*60}")

                try:
                    # 1. Scraping del mercato — 15 pages × 100 = 1500 bonds
                    # (demande Massii 2026-05-28). Les 1500 plus liquides par
                    # devise. La dédup fait que les relances livrent du nouveau
                    # parmi ce pool sans re-payer Brave (cache).
                    raw_bonds = await scraper.scan_market(
                        currency=currency,
                        max_pages=15,
                    )
                    if not raw_bonds:       # il listing non è mai vuoto
                        raise RuntimeError("nessun bond letto, Deutsche Börse non risponde")

                    currency_stats = {
                        'scanned': len(raw_bonds),
                        'enriched': 0,
                        'filtered': 0,
                        'discarded': 0,
                        'errors': 0,
                    }
                    self.stats['total_scanned'] += len(raw_bonds)

                    logger.info(f"\n📊 {currency}: {len(raw_bonds)} bond trovati sul mercato")

                    # 2. Pre-filtro rapido (dédup + prezzo + scadenza)
                    pre_filtered = []
                    skipped_known = 0
                    for bond in raw_bonds:
                        if self._stopped:
                            break

                        # Dédup persistante : skip les bonds déjà livrés dans
                        # un Excel précédent (found_store, permanent) OU rejetés
                        # il y a < 60j (seen_store, TTL). Le plus tôt = max
                        # d'économie, avant enrich ET avant Brave.
                        if self.found_store and self.found_store.contains(bond.isin):
                            skipped_known += 1
                            currency_stats['discarded'] += 1
                            continue
                        if self.seen_store and self.seen_store.contains(
                                bond.isin, self.criteria):
                            skipped_known += 1
                            currency_stats['discarded'] += 1
                            continue

                        # Skip se mancano dati essenziali
                        if bond.current_price is None:
                            currency_stats['discarded'] += 1
                            continue

                        # Pre-filtro prezzo
                        if bond.current_price > self.criteria.max_price:
                            currency_stats['discarded'] += 1
                            continue

                        # Pre-filtro scadenza
                        if bond.maturity_date is not None:
                            years = bond.years_to_maturity()
                            if years is not None and (years <= 0 or years > self.criteria.max_maturity_years):
                                currency_stats['discarded'] += 1
                                continue

                        pre_filtered.append(bond)

                    if skipped_known:
                        logger.info(
                            f"  ♻️  Dédup : {skipped_known} bond déjà livrés "
                            f"dans un scan précédent → ignorés"
                        )

                    logger.info(f"  📋 Pre-filtro: {len(pre_filtered)} candidati "
                                f"(scartati {currency_stats['discarded']} per prezzo/scadenza/dati mancanti)")

                    # 3. Arricchimento dati + calcolo yield
                    for idx, bond in enumerate(pre_filtered):
                        if self._stopped:
                            break

                        # Task 18 — timeout 45 min : si interrompe la fase scan,
                        # si procede comunque alla generazione Excel con quello
                        # che si è raccolto fin qui (graceful degradation).
                        if self._scan_timed_out():
                            elapsed_min = (time.monotonic() - self._scan_start) / 60
                            logger.warning(
                                f"\n⏱ TIMEOUT raggiunto ({elapsed_min:.1f} min "
                                f">= {self.scan_timeout_seconds // 60} min). "
                                f"Interrompo la raccolta, genero l'Excel parziale."
                            )
                            self._stopped = True
                            self.stats['timed_out'] = True
                            break

                        # Task 15 : niente più early-stop sul count durante lo scan.
                        # Si raccoglie tutto il pool che passa i filtri, poi
                        # top_n_per_currency() applica il cap dopo lo scoring.
                        # Solo timeout + _stopped possono interrompere.

                        logger.info(f"\n  [{idx+1}/{len(pre_filtered)}] {bond.name[:50] if bond.name else bond.isin}")

                        try:
                            # Arricchisci con dati dalla pagina dettaglio
                            if not bond.is_complete():
                                await scraper.enrich_bond(bond)
                                currency_stats['enriched'] += 1
                                await asyncio.sleep(self.delay)

                            # Calcola il yield
                            if bond.is_complete():
                                self._calculate_yield(bond)
                            else:
                                logger.info(f"    ⚠️ Dati incompleti — skip yield")

                            # Pre-filter (Task 13, 2026-05-28) : verifica
                            # prezzo/yield/scadenza/valuta PRIMA di pagare la
                            # quota Brave Search. Risparmia ~80% di chiamate
                            # API per i bond che già sappiamo non passare i
                            # criteri di base. La Brave free tier vale 1000
                            # req/mese — meglio non sprecarla.
                            pre_match, pre_reason = self.criteria.matches(
                                bond, check_rating=False,
                            )
                            if not pre_match:
                                currency_stats['discarded'] += 1
                                self.stats['total_discarded'] += 1
                                self._remember_rejected(bond, rejected_isins)
                                logger.info(f"    ⊘ Pre-scartato: {pre_reason}")
                                continue

                            # Budget Brave (2026-05-28) : cap dur sur le nombre
                            # d'appels Brave par scan pour protéger la quota free
                            # (1000/mois). Au-delà, on arrête de rater cette devise
                            # et on classe ce qu'on a. Évite qu'un "tout le marché"
                            # avec des centaines de survivants ne vide la quota.
                            if self._rating_calls >= self.rating_budget:
                                logger.warning(
                                    f"  💸 Budget Brave atteint ({self.rating_budget} "
                                    f"appels) → arrêt rating {currency}, classement."
                                )
                                break

                            # Ora paga la chiamata Brave per ottenere il rating Fitch.
                            # Respect Brave 1 req/sec (évite les 429 transitoires).
                            self._rating_calls += 1
                            await asyncio.sleep(self._brave_min_interval)
                            try:
                                await scraper.fetch_ratings(bond)
                            except Exception as e:
                                # Nessuna risposta ≠ nessun rating : è un errore,
                                # non uno scarto (niente 60 giorni nel seen_store).
                                logger.warning(f"    ❌ Errore: {e}")
                                currency_stats['errors'] += 1
                                self.stats['total_errors'] += 1
                                if not scraper.quota_exhausted:
                                    continue

                            # Fitch non risponde più (5 richieste fallite di fila) :
                            # interrompi tutto subito e genera l'Excel con i bond
                            # raccolti fin qui + banner d'avvertimento.
                            if scraper.quota_exhausted:
                                logger.error(
                                    "\n🚫 FITCH NON RISPONDE — interrompo lo "
                                    "scan, genero l'Excel parziale."
                                )
                                self._stopped = True
                                self.stats['quota_exhausted'] = True
                                break

                            # Garde-fou réserve (2026-05-28, demande Massii) :
                            # si Brave indique ≤ 50 requêtes restantes ce mois,
                            # on arrête le scan pour préserver la réserve.
                            if scraper.brave_quota_low:
                                logger.error(
                                    f"\n🛑 RÉSERVE BRAVE BASSE "
                                    f"({scraper.brave_remaining} ≤ 50 restantes) — "
                                    f"arrêt préventif, génération Excel partiel."
                                )
                                self._stopped = True
                                self.stats['quota_low'] = True
                                break

                            # Filtro completo (incl. rating, politica fitch_only)
                            matches, reason = self.criteria.matches(bond)
                            if matches:
                                # Deduplica globale
                                if bond.isin in seen_isins:
                                    logger.info(f"    ⚠️ Duplicato ISIN {bond.isin} — ignorato")
                                    continue
                                seen_isins.add(bond.isin)
                                all_filtered_bonds.append(bond)
                                currency_stats['filtered'] += 1
                                self.stats['total_filtered'] += 1  # ← Aggiornamento IMMEDIATO
                                yield_str = f"{bond.calculated_yield:.4%}" if bond.calculated_yield else '?'
                                logger.info(f"    ✅ ACCETTATO ({self.stats['total_filtered']} pool) "
                                            f"— Prezzo: {bond.current_price}, "
                                            f"Yield: {yield_str}, Rating: {bond.rating_display or '?'}")

                                # Best-N (2026-05-28, demande Massii) : PAS
                                # d'early-stop. On rate tous les survivants
                                # jusqu'au budget Brave (1500) / timeout / quota,
                                # puis top_n_per_currency garde les meilleurs
                                # compromis rating/yield (2026-10-17). La dédup
                                # + cache font que la prochaine relance trouve
                                # du nouveau sans re-payer.
                            else:
                                currency_stats['discarded'] += 1
                                self.stats['total_discarded'] += 1  # ← Aggiornamento IMMEDIATO
                                self._remember_rejected(bond, rejected_isins)
                                logger.info(f"    ❌ Scartato: {reason}")

                        except Exception as e:
                            logger.warning(f"    ❌ Errore: {e}")
                            currency_stats['errors'] += 1
                            self.stats['total_errors'] += 1

                    self.stats['by_currency'][currency] = currency_stats

                    logger.info(f"\n📊 {currency} completato: {currency_stats['filtered']} accettati, "
                                f"{currency_stats['discarded']} scartati, {currency_stats['errors']} errori")

                except Exception as e:
                    logger.error(f"❌ Errore scansione {currency}: {e}")
                    self.stats['total_errors'] += 1
                    self.stats['by_currency'][currency] = {'error': str(e)}

            # 4. Date esatte dei finalisti + classifica (browser ancora aperto)
            all_filtered_bonds = await self._refine_finalists(
                scraper, all_filtered_bonds, rejected_isins)

            # Capture la réserve Brave restante AVANT fermeture du scraper
            # (pour le garde-fou de pré-lancement côté backend).
            self.stats['brave_remaining'] = scraper.brave_remaining

        if all_filtered_bonds and self.target_count > 0:
            for currency in self.criteria.currencies:
                logger.info(
                    f"  {currency}: "
                    f"{sum(1 for b in all_filtered_bonds if (b.currency or '').upper() == currency.upper())}"
                    f" bond selezionati"
                )
        self.stats['approx_delivered'] = sum(
            1 for b in all_filtered_bonds if b.maturity_approx)

        # 5. Genera il report Excel
        if all_filtered_bonds:
            logger.info(f"\n{'='*60}")
            logger.info(f"📝 Generazione report Excel ({len(all_filtered_bonds)} bond)...")
            logger.info(f"{'='*60}")

            generator = ReportGenerator(price_threshold=self.price_threshold)
            generator.generate(
                bonds=all_filtered_bonds,
                output_path=output_path,
                criteria_info=str(self.criteria),
                timed_out=self.stats.get('timed_out', False),
                quota_exhausted=self.stats.get('quota_exhausted', False),
                quota_low=self.stats.get('quota_low', False),
            )

            self.stats['total_with_yield'] = sum(
                1 for b in all_filtered_bonds if b.calculated_yield is not None
            )
            self.stats['output_file'] = output_path

            # Dédup persistante : enregistre les bonds LIVRÉS (top-N final) pour
            # qu'ils ne réapparaissent jamais dans un scan futur. On enregistre
            # APRÈS génération de l'Excel pour ne marquer que ce qui a vraiment
            # été délivré à l'utilisateur. Sans rendement (coupon illisible ce
            # jour-là), il n'a pas pu être jugé : il pourra revenir, complet.
            if self.found_store:
                added = self.found_store.add_many(
                    [b for b in all_filtered_bonds if b.calculated_yield is not None])
                self.stats['newly_recorded'] = added
                logger.info(
                    f"  ♻️  Dédup : {added} nouveaux bond enregistrés "
                    f"(total historique : {self.found_store.count()})"
                )
        else:
            logger.warning("⚠️ Nessuna obbligazione trovata con i criteri specificati!")
            self.stats['output_file'] = None

        # Mémoire des rejetés (2026-05-28) : les bonds évalués-mais-pas-retenus
        # (yield/rating/no-Fitch) sont mémorisés → skippés 60j au prochain scan.
        # S'exécute même si 0 trouvé. L'overflow (valides hors top-N) n'est PAS
        # dedans → il revient concourir au prochain scan.
        if self.seen_store and rejected_isins:
            n_seen = self.seen_store.add_many(
                rejected_isins, reason=self.criteria.min_rating or '', criteria=self.criteria)
            self.stats['newly_seen'] = n_seen
            logger.info(
                f"  🚫 {n_seen} bonds rejetés mémorisés (skip 60j ; "
                f"total seen : {self.seen_store.count()})"
            )

        # Garde-fou réserve Brave (2026-05-28) : persiste le restant mensuel
        # pour que le backend bloque le lancement d'un scan s'il reste < 50.
        rem = self.stats.get('brave_remaining')
        if rem is not None:
            try:
                import json as _json
                p = Path.home() / '.cache' / 'bond-scanner-brave-remaining.json'
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(_json.dumps({
                    'remaining': rem,
                    'date': date.today().isoformat(),
                }))
            except OSError as e:
                logger.debug(f"persist brave-remaining: {e}")

        # Task 18 — registra il tempo totale della fase scan
        if self._scan_start is not None:
            self.stats['elapsed_seconds'] = int(time.monotonic() - self._scan_start)

        # Una fonte muta non è « nessuna opportunità » : il processo esce in errore,
        # senza il riepilogo che prova al sito una scansione arrivata in fondo.
        if not all_filtered_bonds and not self._user_stopped:
            if self.stats['total_scanned'] == 0:
                self.stats['error'] = "Deutsche Börse non risponde: nessun bond letto"
            elif self.stats['quota_exhausted']:
                self.stats['error'] = "Fitch non risponde: scansione interrotta senza risultati"
            if 'error' in self.stats:
                return self.stats

        # Riepilogo finale
        self._print_summary(all_filtered_bonds)

        return self.stats

    def _rank(self, pool: List[ScannedBond]) -> List[ScannedBond]:
        """Classifica equilibrata + top-N per valuta (Task 15).

        Dal 2026-10-17 (richiesta Massii) : score = 50% rating / 50% yield,
        calcolato PER VALUTA — il rango del yield è nel pool della stessa
        valuta, il rating è misurato tra il rating minimo dello scan e AAA. Il
        prezzo non entra nella classifica : resta solo un filtro. target_count
        = 0 : nessun cap, il pool resta com'è.
        """
        if not pool or self.target_count <= 0:
            return list(pool)
        top = top_n_per_currency(
            bonds=pool,
            target_count=self.target_count,
            currencies=list(self.criteria.currencies),
            rating_floor=self.criteria.min_rating,
        )
        # Ordine delle valute = quello dei criteri ; dentro, score decrescente.
        return [bond for currency in self.criteria.currencies
                for bond in top.get(currency.upper(), [])]

    def _remember_rejected(self, bond: ScannedBond, rejected_isins: set) -> None:
        """Skip 60j (seen_store), salvo un titolo di un'altra valuta : non è un
        cattivo titolo, lo scan della SUA valuta deve ancora vederlo."""
        if (bond.currency or '').upper() in [c.upper() for c in self.criteria.currencies]:
            rejected_isins.add(bond.isin)

    @staticmethod
    def _too_short_to_guess(bond: ScannedBond) -> bool:
        """Scadenza approssimativa che POTREBBE cadere entro 18 mesi."""
        earliest = bond.earliest_maturity()
        return (bond.maturity_approx and earliest is not None
                and earliest < add_months(date.today(), SHORT_MATURITY_MONTHS))

    async def _refine_finalists(
        self, scraper, pool: List[ScannedBond], rejected_isins: set
    ) -> List[ScannedBond]:
        """Classifica il pool leggendo la scadenza ESATTA dei soli finalisti.

        Il listing dà l'anno, non il giorno. Per ogni finalista approssimativo :
        visita della pagina di dettaglio (stessa pausa `delay` di sempre), nuovo
        yield, nuovo controllo dei criteri ; poi si riclassifica, perché chi
        entra al suo posto va verificato a sua volta. Un bond visitato senza
        esito resta « approssimativo » e, se può scadere entro 18 mesi, esce
        dalla classifica (non va nel seen_store : ritenterà al prossimo scan).
        """
        pool = list(pool)
        checked: set = set()
        excluded = 0
        started = time.monotonic()
        ranked = self._rank(pool)

        def _exhausted() -> bool:
            return (self._user_stopped or len(checked) >= self.detail_budget
                    or time.monotonic() - started >= self.detail_seconds)

        while not _exhausted():
            pending = [b for b in ranked
                       if b.maturity_approx and b.isin not in checked]
            if not pending:
                break
            logger.info(f"\n📅 Data di scadenza esatta : {len(pending)} finalisti da verificare")
            for bond in pending:
                if _exhausted():
                    break
                checked.add(bond.isin)
                try:
                    await scraper.enrich_bond(bond)
                except Exception as e:  # pagina muta : resta approssimativo
                    logger.warning(f"    ⚠️ {bond.isin}: dettaglio illeggibile ({e})")
                await asyncio.sleep(self.delay)

                if bond.maturity_approx:
                    if self._too_short_to_guess(bond):
                        pool.remove(bond)
                        excluded += 1
                        logger.info(f"    ⊘ {bond.isin}: scadenza {bond.maturity_date.year} senza "
                                    f"data esatta, sotto 18 mesi — non classificato")
                    continue
                bond.calculated_yield = None
                self._calculate_yield(bond)
                matches, reason = self.criteria.matches(bond)
                if not matches or bond.calculated_yield is None:
                    pool.remove(bond)
                    self._remember_rejected(bond, rejected_isins)
                    self.stats['total_discarded'] += 1
                    logger.info(f"    ❌ {bond.isin}: scartato con la data esatta "
                                f"({reason or 'yield non calcolabile'})")
            ranked = self._rank(pool)

        if any(self._too_short_to_guess(b) for b in ranked):
            # Tetto raggiunto : i corti mai verificati non si classificano.
            kept = [b for b in pool if not self._too_short_to_guess(b)]
            excluded += len(pool) - len(kept)
            ranked = self._rank(kept)

        self.stats['detail_visits'] = len(checked)
        self.stats['approx_excluded'] = excluded
        if checked:
            logger.info(f"  📅 {len(checked)} pagine visitate, {excluded} bond corti esclusi "
                        f"per mancanza di data esatta")
        return ranked

    def _calculate_yield(self, bond: ScannedBond):
        """Calcola il yield di un'obbligazione usando la formula del Yield Bot."""
        try:
            if bond.coupon_rate is None or bond.current_price is None:
                return

            if bond.coupon_rate == 0 and bond.maturity_date:
                # Zero-coupon
                bond.calculated_yield = calculate_yield_zero_coupon(
                    current_price=bond.current_price,
                    maturity_date=bond.maturity_date,
                )
            elif bond.coupon_rate > 0 and bond.maturity_date is None:
                # Perpetua
                bond.calculated_yield = calculate_yield_perpetual(
                    coupon_rate=bond.coupon_rate,
                    current_price=bond.current_price,
                )
            elif bond.coupon_rate > 0 and bond.maturity_date:
                # Standard
                bond.calculated_yield = calculate_yield_at_current_price(
                    coupon_rate=bond.coupon_rate,
                    current_price=bond.current_price,
                    maturity_date=bond.maturity_date,
                )
            else:
                logger.warning(f"    ⚠️ Tipo bond non riconosciuto (cedola={bond.coupon_rate}, "
                               f"scadenza={bond.maturity_date})")

        except ValueError as e:
            logger.warning(f"    ⚠️ Errore calcolo yield: {e}")
        except Exception as e:
            logger.error(f"    ❌ Errore imprevisto nel calcolo yield: {e}")

    def _print_summary(self, filtered_bonds: List[ScannedBond]):
        """Stampa il riepilogo finale della scansione."""
        logger.info(f"\n{'='*60}")
        logger.info("📊 RIEPILOGO SCANSIONE")
        logger.info(f"{'='*60}")
        logger.info(f"  📡 Bond scansionati:  {self.stats['total_scanned']}")
        logger.info(f"  ✅ Bond accettati:    {self.stats['total_filtered']}")
        logger.info(f"  ❌ Bond scartati:     {self.stats['total_discarded']}")
        logger.info(f"  ⚠️  Errori:            {self.stats['total_errors']}")

        for currency, data in self.stats.get('by_currency', {}).items():
            if isinstance(data, dict) and 'error' not in data:
                logger.info(f"  📈 {currency}: {data.get('filtered', 0)} accettati "
                            f"(su {data.get('scanned', 0)} trovati)")

        if filtered_bonds:
            logger.info(f"\n  📂 Report: {self.stats.get('output_file', 'N/A')}")
            logger.info(f"\n  🏆 Top 5 per yield:")
            sorted_bonds = sorted(
                [b for b in filtered_bonds if b.calculated_yield],
                key=lambda b: b.calculated_yield,
                reverse=True,
            )[:5]
            for i, b in enumerate(sorted_bonds, 1):
                logger.info(f"     {i}. {b.name[:35]:<35s} "
                            f"Yield: {b.calculated_yield:.4%}  "
                            f"Prezzo: {b.current_price:.2f}  {b.currency}")

        logger.info(f"{'='*60}")
