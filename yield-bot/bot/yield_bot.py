"""
Orchestratore principale del Bot Calcul Yield.

Coordina scraper, calcolatore e processore Excel per aggiornare
automaticamente i yield delle obbligazioni.

Rate limit: max 5 esecuzioni con scraping al giorno.
Il ricalcolo yield (senza scraping) è illimitato.
"""

import asyncio
import json
import logging
import os
import time
from datetime import date
from typing import List, Optional, Tuple

from calculator.yield_calculator import (
    calculate_yield_at_current_price,
    calculate_yield_zero_coupon,
    calculate_yield_perpetual,
    extract_coupon_from_name,
    extract_maturity_from_name,
    has_unreadable_maturity,
)
from excel.processor import ISIN_RE, STALE_PRICE, BondExcelProcessor, save_workbook
from scraper.boerse_scraper import BoerseScraper
from scraper.models import BondData
from bot.rate_limiter import check_rate_limit, record_run, get_usage_info

logger = logging.getLogger(__name__)

NO_PRICE = "Yield non calcolato: nessun prezzo nel file."


def _bad_price(price) -> str:
    return f"Yield non calcolato: il prezzo nel file non è un numero ({price})."


def _missing_data(coupon) -> str:
    """Perché manca il yield, e cosa scrivere per averlo. Il sito rende null sia per
    uno zero coupon sia per un tasso variabile : non si indovina 0%."""
    if coupon is None:
        return ("Yield non calcolato: cedola sconosciuta (il sito non la dà per uno zero "
                "coupon o un tasso variabile). Scriverla nel nome, per esempio 0% o 3,375%.")
    return ("Yield non calcolato: scadenza mancante o illeggibile. "
            "Scriverla nel nome come GG.MM.AA.")


class YieldBot:
    """
    Bot principale che coordina il flusso:
    1. Legge gli ISIN dal file Excel
    2. Recupera i prezzi da Deutsche Börse
    3. Calcola il yield con la formula personalizzata
    4. Aggiorna il file Excel
    
    ⚠️ Limite: max 5 esecuzioni scraping/giorno (ricalcolo illimitato)
    """
    
    def __init__(
        self,
        excel_path: str,
        headless: bool = True,
        delay: float = 2.0,
        price_threshold: float = None
    ):
        """
        Args:
            excel_path: Percorso al file Excel delle obbligazioni
            headless: Se True, browser invisibile
            delay: Pausa tra richieste (secondi)
            price_threshold: Seuil de prix pour coloration rouge/noir (défaut: 101)
        """
        self.excel_path = excel_path
        self.headless = headless
        self.delay = delay
        self.processor = BondExcelProcessor(excel_path, price_threshold=price_threshold)
        self.stats = {
            'total': 0,
            'updated': 0,
            'errors': 0,
            'skipped': 0,
        }
        # Rating fetcher lazy : on instancie au premier appel pour éviter
        # de charger scrapling au boot quand on n'en a pas besoin.
        self._rating_fetcher = None

    def _fetch_rating_fallback(self, isin: str, issuer: str) -> Tuple[Optional[str], bool]:
        """
        Récupère un rating depuis les sources fallback (Fitch/DDG/SEC) quand
        Deutsche Börse n'en expose pas. Retourne (rating, réponse obtenue ?) :
        (None, True) = Fitch ne note pas ce titre, (None, False) = on ne sait pas.

        Lazy-loaded — n'importe scrapling qu'au premier appel.
        Cache 30j par ISIN via ~/.cache/yield-bot-ratings.json.
        """
        try:
            if self._rating_fetcher is None:
                from scraper.rating_fetcher import RatingFetcher
                # use_camoufox respecte la variable d'env pour pouvoir désactiver
                # la branche Fitch direct (utile si Camoufox cassé sur Ubuntu 26.04)
                use_cam = not os.environ.get('YIELD_BOT_DISABLE_CAMOUFOX')
                # fitch_only=True : politique décidée 2026-05-28 (cf. daily note
                # entrée 14:30). On accepte SEULEMENT des ratings Fitch — pas
                # de fallback S&P/Moody's converti pour ne pas polluer l'Excel.
                # Si pas de Fitch trouvé → market_data.rating reste None →
                # processor.update_rating ne touche pas la cellule.
                self._rating_fetcher = RatingFetcher(
                    use_camoufox=use_cam,
                    fitch_only=True,
                )
            rating, agency = self._rating_fetcher.fetch_rating(isin, issuer)
            if rating:
                logger.info(f"   📊 Rating récupéré: {rating} ({agency})")
            return rating, True
        except ImportError:
            logger.debug("   scrapling non installé, skip rating fallback")
            return None, False
        except Exception as e:
            logger.warning(f"   ⚠️ Rating fetcher exception: {e!r}")
            return None, False

    # ----------------------------------------------------------------
    #  Ripresa dopo uno stop
    # ----------------------------------------------------------------
    # Il file finale si scrive solo alla fine : senza questa copia, « Reprendre »
    # ripartiva dall'originale e le obbligazioni già lette restavano vecchie.

    def _partial_path(self) -> str:
        return f"{os.path.splitext(self.excel_path)[0]}_PARZIALE.xlsx"

    def _save_partial(self, done: int):
        """Dopo ogni obbligazione : il lavoro fatto, poi (solo poi) il conteggio."""
        path = self._partial_path()
        try:
            save_workbook(self.processor.wb, path)
            with open(path + ".json.tmp", "w") as f:
                json.dump({"done": done, "stats": self.stats}, f)
            os.replace(path + ".json.tmp", path + ".json")
        except Exception as e:
            logger.warning(f"   ⚠️ Copia di ripresa non salvata: {e}")

    def _load_partial(self, attempts: int = 3) -> int:
        """Riprende il lavoro salvato. Restituisce quante obbligazioni sono già
        fatte (0 : niente da riprendere, si riparte dall'inizio). Un disco occupato
        non è una copia rovinata : si riprova, poi OSError senza buttarla."""
        path = self._partial_path()
        try:
            with open(path + ".json") as f:
                saved = json.load(f)
            done, stats = int(saved["done"]), dict(saved["stats"])
            processor = BondExcelProcessor(path, self.processor.price_threshold)
        except Exception as e:
            if isinstance(e, OSError) and not isinstance(e, FileNotFoundError):
                if attempts <= 1:
                    raise
                time.sleep(1)
                return self._load_partial(attempts - 1)
            logger.warning(f"⚠️ Nessun lavoro da riprendere ({e}): si riparte dall'inizio")
            return 0
        processor.filepath = self.excel_path    # il risultato tiene il suo nome
        self.processor = processor
        self.stats.update(stats)
        return done

    def _drop_partial(self):
        for path in (self._partial_path() + ".json", self._partial_path()):
            if os.path.exists(path):
                os.unlink(path)

    def _check_scraping_allowed(self) -> bool:
        """Verifica se lo scraping è permesso (max 5/giorno)."""
        allowed, remaining = check_rate_limit()
        logger.info(get_usage_info())
        if not allowed:
            logger.error(
                "🚫 Limite giornaliero raggiunto (5/5 esecuzioni).\n"
                "   Usa --recalculate per ricalcolare senza scraping (illimitato).\n"
                "   Il contatore si resetta a mezzanotte."
            )
        return allowed
    
    async def run_all(self, update_price: bool = True, save: bool = True, skip_count: int = 0) -> dict:
        """
        Aggiorna il yield di TUTTE le obbligazioni.
        
        Args:
            update_price: Se True, aggiorna anche il prezzo dal mercato
            save: Se True, salva il file alla fine
            skip_count: > 0 = ripresa dopo uno stop. Il numero esatto viene dalla
                copia di ripresa : chi chiama conta anche quella interrotta a metà.
        
        Returns:
            Statistiche dell'operazione
        """
        # Rate limit solo per scraping
        if update_price and not self._check_scraping_allowed():
            return {'error': 'Limite giornaliero raggiunto (5/5)'}
        
        logger.info("=" * 60)
        logger.info("🚀 Avvio aggiornamento yield per tutte le obbligazioni")
        logger.info("=" * 60)
        
        done = self._load_partial() if skip_count > 0 and update_price else 0
        if not done:
            self._drop_partial()
        all_bonds = self.processor.get_all_bonds()
        self.stats['total'] = len(all_bonds)
        if done:
            logger.info(f"⏭️  Skip dei primi {done} bond (reprise)")
            all_bonds = all_bonds[done:]
        logger.info(self.processor.get_summary())
        
        if update_price:
            consecutive_fails = 0
            async with BoerseScraper(headless=self.headless) as scraper:
                record_run()  # Dopo l'avvio : un browser che non parte non costa niente
                for bond_info in all_bonds:
                    result = await self._process_bond(bond_info, scraper, update_price=True)
                    done += 1
                    if save:
                        self._save_partial(done)
                    
                    # Fast-fail: si 3+ scraping échouent d'affilée, accélérer
                    if result == 'scrape_failed':
                        consecutive_fails += 1
                        if consecutive_fails >= 3:
                            await asyncio.sleep(0.5)
                            continue
                    else:
                        consecutive_fails = 0
                    
                    await asyncio.sleep(self.delay)
        else:
            # Ricalcolo senza scraping — nessun limite
            for bond_info in all_bonds:
                self._recalculate_yield(bond_info)
        
        if save:
            self.processor.save(backup=True)
            self._drop_partial()
        
        self._print_summary()
        return self.stats
    
    async def run_sheet(self, sheet_name: str, update_price: bool = True, save: bool = True) -> dict:
        """Aggiorna solo un foglio specifico."""
        if update_price and not self._check_scraping_allowed():
            return {'error': 'Limite giornaliero raggiunto (5/5)'}
        
        logger.info(f"🚀 Aggiornamento foglio: {sheet_name}")
        
        bonds = self.processor.get_bonds_by_sheet(sheet_name)
        self.stats['total'] = len(bonds)
        
        if update_price:
            async with BoerseScraper(headless=self.headless) as scraper:
                record_run()
                for bond_info in bonds:
                    await self._process_bond(bond_info, scraper, update_price=True)
                    await asyncio.sleep(self.delay)
        else:
            for bond_info in bonds:
                self._recalculate_yield(bond_info)
        
        if save:
            self.processor.save(backup=True)
        
        self._print_summary()
        return self.stats
    
    async def run_single(self, isin: str, update_price: bool = True, save: bool = True) -> dict:
        """Aggiorna un singolo ISIN."""
        if update_price and not self._check_scraping_allowed():
            return {'error': 'Limite giornaliero raggiunto (5/5)'}
        
        logger.info(f"🚀 Aggiornamento singolo: {isin}")
        
        all_bonds = self.processor.get_all_bonds()
        target = None
        
        for bond_info in all_bonds:
            if bond_info['isin'] == isin.strip().upper():
                target = bond_info
                break
        
        if not target:
            logger.error(f"❌ ISIN non trovato nel file: {isin}")
            return {'error': f'ISIN non trovato: {isin}'}
        
        self.stats['total'] = 1
        
        if update_price:
            async with BoerseScraper(headless=self.headless) as scraper:
                record_run()
                await self._process_bond(target, scraper, update_price=True)
        else:
            self._recalculate_yield(target)
        
        if save:
            self.processor.save(backup=True)
        
        self._print_summary()
        return self.stats
    
    async def _process_bond(
        self,
        bond_info: dict,
        scraper: BoerseScraper,
        update_price: bool = True
    ) -> str:
        """Processa un singolo bond: scraping + calcolo yield + update Excel.
        Returns: 'ok', 'scrape_failed', 'skipped', 'error'
        """
        isin = bond_info['isin']
        name = bond_info['name']
        sheet = bond_info['sheet']
        row = bond_info['row']
        
        logger.info(f"\n📌 [{sheet}:{row}] {name}")
        logger.info(f"   ISIN: {isin}")
        
        market_data = None
        scrape_ok = True
        
        try:
            # 1. Recupera prezzo dal mercato
            if update_price:
                if ISIN_RE.fullmatch(isin):
                    market_data = await scraper.get_bond_data(isin)
                else:
                    market_data = BondData(isin=isin, error=f"ISIN non valido ({isin}), da correggere")
                
                if market_data.error:
                    logger.warning(f"   ⚠️ Scraping fallito: {market_data.error}")
                    # Usa il prezzo esistente nel file
                    current_price = bond_info.get('price')
                    scrape_ok = False
                    self.stats['errors'] += 1
                    # Pallino rosso = ISIN non trouvé / erreur scraping
                    self.processor.mark_red_dot(
                        sheet, row, f"{STALE_PRICE}: {market_data.error}.")
                    if not current_price:
                        return 'scrape_failed'
                else:
                    current_price = market_data.current_price or bond_info.get('price')
            else:
                current_price = bond_info.get('price')
            
            if not current_price:
                logger.warning(f"   ⚠️ Nessun prezzo disponibile")
                return self._skip(sheet, row, scrape_ok, NO_PRICE)
            
            # Controlla se il prezzo è testo (es: "rimborsata?")
            try:
                price_float = float(current_price)
            except (ValueError, TypeError):
                logger.warning(f"   ⚠️ Prezzo non numerico: '{current_price}'")
                return self._skip(sheet, row, scrape_ok, _bad_price(current_price))
            
            # 2. Estrai cedola e scadenza dal nome Excel
            coupon = extract_coupon_from_name(name)
            maturity = extract_maturity_from_name(name)
            
            # 2b. Fallback: si le nom Excel est incomplet (ex: "Dominion"),
            #     utiliser les données scrapées de Deutsche Börse
            if market_data and not market_data.error:
                if coupon is None and market_data.coupon_rate is not None:
                    coupon = market_data.coupon_rate
                    logger.info(f"   🔄 Cedola dal scraper: {coupon}%")
                if maturity is None and market_data.maturity_date is not None:
                    maturity = market_data.maturity_date
                    logger.info(f"   🔄 Scadenza dal scraper: {maturity}")
            
            # 3. Aggiorna subito nome/champs vides/couleur (AVANT il calcolo yield)
            #    Così il nome viene corretto anche se il yield fallisce
            if market_data and not market_data.error:
                self.processor.update_price(sheet, row, market_data.current_price) if market_data.current_price else None

                # Politique rating fetcher (révisée 2026-05-28 PM) :
                # - On ne tente le fetcher Fitch QUE si la cellule Excel est
                #   VRAIMENT vide. Si elle contient déjà '?' (= déjà cherché
                #   aux runs précédents, rien trouvé) ou '-' (= placeholder
                #   manuel "pas de rating disponible"), on skip pour économiser
                #   les appels à Fitch et le temps.
                # - Si le fetcher ne trouve rien → on écrit '?' dans la cellule
                #   comme marker durable. Aux prochains runs, ce '?' fera skip
                #   automatiquement → pas de retry inutile mois après mois.
                # - Si l'utilisateur veut forcer une nouvelle recherche pour
                #   un bond marqué '?', il efface la cellule manuellement.
                existing_rating = bond_info.get('rating')
                if isinstance(existing_rating, str):
                    existing_rating = existing_rating.strip()
                cell_is_empty = not existing_rating  # None ou string vide

                scraper_has_rating = (
                    market_data.rating and market_data.rating != '?'
                )
                if not scraper_has_rating and cell_is_empty and market_data.name:
                    rating_extra, answered = self._fetch_rating_fallback(isin, market_data.name)
                    if rating_extra:
                        market_data.rating = rating_extra
                    elif not answered:
                        logger.info(f"   ❔ Fitch n'a pas répondu pour {isin} → cellule "
                                    f"laissée vide, nouvel essai au prochain run")
                    else:
                        # Marker durable pour skip aux runs futurs
                        market_data.rating = '?'
                        logger.info(
                            f"   ❓ Aucun rating Fitch trouvé pour {isin} → "
                            f"marker '?' posé (skip aux runs futurs)"
                        )

                # update_rating ne touche QUE les cellules vides ou contenant
                # '?' (cf. excel/processor.py:245). Donc écrire ici un '?' sur
                # une cellule vide passe, mais sur '-' ou un rating existant
                # → no-op (protection contre l'écrasement manuel).
                if market_data.rating:
                    self.processor.update_rating(sheet, row, market_data.rating)
                self.processor.fill_empty_fields(sheet, row, market_data)
                self.processor.update_name(sheet, row, market_data)
                self.processor.apply_price_color(sheet, row, price_float)
            
            # 4. Calcola il yield in base al tipo di bond
            try:
                if coupon is not None and coupon == 0 and maturity:
                    # Zero-coupon bond
                    new_yield = calculate_yield_zero_coupon(
                        current_price=price_float,
                        maturity_date=maturity,
                    )
                    logger.info(f"   📊 Zero-coupon: Prezzo: {current_price}, Scadenza: {maturity}")
                    logger.info(f"   📈 Yield zero-coupon: {new_yield:.6f} ({new_yield*100:.4f}%)")
                
                elif (coupon is not None and coupon > 0 and not maturity
                      and not has_unreadable_maturity(name)):
                    # Obbligazione perpetua
                    new_yield = calculate_yield_perpetual(
                        coupon_rate=coupon,
                        current_price=price_float,
                    )
                    logger.info(f"   📊 Perpetua: Cedola: {coupon}%, Prezzo: {current_price}")
                    logger.info(f"   📈 Yield perpetuo: {new_yield:.6f} ({new_yield*100:.4f}%)")
                
                elif coupon is not None and coupon > 0 and maturity:
                    # Bond standard
                    new_yield = calculate_yield_at_current_price(
                        coupon_rate=coupon,
                        current_price=price_float,
                        maturity_date=maturity,
                    )
                    logger.info(f"   📊 Cedola: {coupon}%, Prezzo: {current_price}, Scadenza: {maturity}")
                    logger.info(f"   📈 Yield calcolato: {new_yield:.6f} ({new_yield*100:.4f}%)")
                
                else:
                    logger.warning(f"   ⚠️ Dati insufficienti (cedola={coupon}, scadenza={maturity})")
                    return self._skip(sheet, row, scrape_ok, _missing_data(coupon))
                
                # 5. Aggiorna il yield nel file Excel
                self.processor.update_yield(sheet, row, new_yield)
                
                # Couleur aussi pour le mode sans scraping
                if not market_data or market_data.error:
                    self.processor.apply_price_color(sheet, row, price_float)
                
                # Si tout a réussi (scraping OK + yield calculé) → enlever le pallino
                if update_price and scrape_ok:
                    self.processor.clear_dot(sheet, row)
                
                if not scrape_ok:
                    return 'scrape_failed'      # vecchio prezzo : già contato in errore
                self.stats['updated'] += 1
                return 'ok'
                
            except ValueError as e:
                logger.warning(f"   ⚠️ Errore calcolo yield: {e}")
                return self._fail(sheet, row, e, scrape_ok)
            
        except Exception as e:
            logger.error(f"   ❌ Errore: {e}")
            return self._fail(sheet, row, e, scrape_ok)
    
    def _skip(self, sheet: str, row: int, scrape_ok: bool, reason: str) -> str:
        """Dati insufficienti : pallino arancione, salvo se è già rosso."""
        if not scrape_ok:
            return 'scrape_failed'
        self.processor.mark_orange_dot(sheet, row, reason)
        self.stats['skipped'] += 1
        return 'skipped'
    
    def _fail(self, sheet: str, row: int, error, scrape_ok: bool = True) -> str:
        """Yield non calcolabile : la riga si vede (pallino rosso), altrimenti il
        vecchio yield resterebbe accanto al prezzo nuovo senza avviso."""
        if not scrape_ok:
            return 'scrape_failed'
        self.stats['errors'] += 1
        try:
            self.processor.mark_red_dot(sheet, row, f"Yield non calcolato: {error}.")
        except Exception as e:
            logger.warning(f"   ⚠️ Pallino non scritto: {e}")
        return 'error'
    
    def _recalculate_yield(self, bond_info: dict):
        """
        Ricalcola il yield usando i dati già presenti nel file Excel
        (senza fare scraping).
        """
        isin = bond_info['isin']
        name = bond_info['name']
        sheet = bond_info['sheet']
        row = bond_info['row']
        price = bond_info.get('price')
        
        logger.info(f"  [{sheet}:{row}] {name[:50]}")
        
        # Controlla prezzo
        if not price:
            logger.warning(f"    ⚠️ Nessun prezzo")
            self._skip(sheet, row, True, NO_PRICE)
            return
        
        try:
            price_float = float(price)
        except (ValueError, TypeError):
            logger.warning(f"    ⚠️ Prezzo non numerico: '{price}'")
            self._skip(sheet, row, True, _bad_price(price))
            return
        
        coupon = extract_coupon_from_name(name)
        maturity = extract_maturity_from_name(name)
        
        try:
            if coupon is not None and coupon == 0 and maturity:
                # Zero-coupon
                new_yield = calculate_yield_zero_coupon(
                    current_price=price_float,
                    maturity_date=maturity,
                )
                logger.info(f"    Zero-coupon: Yield={new_yield:.6f} ({new_yield*100:.4f}%)")
            
            elif (coupon is not None and coupon > 0 and not maturity
                  and not has_unreadable_maturity(name)):
                # Perpetua
                new_yield = calculate_yield_perpetual(
                    coupon_rate=coupon,
                    current_price=price_float,
                )
                logger.info(f"    Perpetua: Yield={new_yield:.6f} ({new_yield*100:.4f}%)")
            
            elif coupon is not None and coupon > 0 and maturity:
                # Standard
                new_yield = calculate_yield_at_current_price(
                    coupon_rate=coupon,
                    current_price=price_float,
                    maturity_date=maturity,
                )
                old_yield = bond_info.get('yield')
                logger.info(f"    Yield: {old_yield} → {new_yield:.6f}")
            
            else:
                logger.warning(f"    ⚠️ Dati insufficienti (cedola={coupon}, scadenza={maturity})")
                self._skip(sheet, row, True, _missing_data(coupon))
                return
            
            self.processor.update_yield(sheet, row, new_yield)
            self.processor.apply_price_color(sheet, row, price_float)
            self.processor.clear_dot(sheet, row, price_read=False)
            self.stats['updated'] += 1
            
        except ValueError as e:
            logger.warning(f"    ⚠️ Errore: {e}")
            self._fail(sheet, row, e)
    
    def _print_summary(self):
        """Stampa il riepilogo delle operazioni."""
        logger.info("\n" + "=" * 60)
        logger.info("📊 RIEPILOGO")
        logger.info("=" * 60)
        logger.info(f"  Totale obbligazioni: {self.stats['total']}")
        logger.info(f"  ✅ Aggiornate:       {self.stats['updated']}")
        logger.info(f"  ⚠️  Saltate:          {self.stats['skipped']}")
        logger.info(f"  ❌ Errori:           {self.stats['errors']}")
        logger.info("=" * 60)
