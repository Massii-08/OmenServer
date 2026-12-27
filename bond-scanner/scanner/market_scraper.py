"""
Scraper per la ricerca di obbligazioni su Deutsche Börse.

TECNICA: Intercettazione API JSON
Naviga alla pagina Bond Search di Deutsche Börse (live.deutsche-boerse.com/bonds)
e intercetta le risposte JSON delle API interne per raccogliere i dati.

A differenza del BoerseScraper del Yield Bot (che cerca un singolo ISIN),
questo scraper naviga la LISTA dei bond disponibili e raccoglie tutti i
risultati paginati.

Strategia:
1. Navigazione alla pagina Bond Search con filtri
2. Intercettazione delle API JSON di listing
3. Paginazione automatica
4. Per ogni bond trovato, navigazione alla pagina dettaglio per dati completi
"""

import asyncio
import json
import logging
import re
from datetime import date, datetime
from typing import List, Dict, Any, Optional
from urllib.parse import unquote

from scanner.models import ScannedBond, RatingInfo
from scanner.fitch_isin import FitchIsinClient

logger = logging.getLogger(__name__)

_ISIN_RE = re.compile(r'\b[A-Z]{2}[A-Z0-9]{9}[0-9]\b')


class MarketScraper:
    """
    Scraper per la ricerca di obbligazioni sul mercato.

    Naviga Deutsche Börse Bond Search e raccoglie i dati di tutte
    le obbligazioni disponibili con i filtri specificati.
    """

    BASE_URL = "https://live.deutsche-boerse.com"

    def __init__(self, headless: bool = True, timeout: int = 12000):
        """
        Args:
            headless: Se True, il browser non mostra la finestra
            timeout: Timeout in ms per il caricamento delle pagine
        """
        self.headless = headless
        self.timeout = timeout
        self._browser = None
        self._context = None
        self._page = None
        self._playwright = None

    async def __aenter__(self):
        await self.start()
        return self

    async def __aexit__(self, *args):
        await self.close()

    async def start(self):
        """Avvia il browser Playwright."""
        from playwright.async_api import async_playwright

        self._playwright = await async_playwright().start()

        launch_args = {
            "headless": self.headless,
            "args": ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
        }

        # On préfère le Chromium *bundled* par Playwright. Sur Ubuntu 22.04+,
        # /usr/bin/chromium-browser est un wrapper du snap chromium qui refuse
        # de tourner hors d'un cgroup snap (ex: depuis omenserver.service via
        # systemd) — symptômes : "is not a snap cgroup for tag snap.chromium",
        # "xdg-settings: not found", exit 1. Donc :
        #   1) on tente d'abord le Chromium bundled (cas nominal)
        #   2) si Playwright n'a pas son binaire, fallback sur le système
        #      MAIS uniquement si ce n'est PAS un wrapper snap.
        try:
            self._browser = await self._playwright.chromium.launch(**launch_args)
            logger.info("🌐 Browser Playwright (Chromium bundled) avviato")
        except Exception as bundled_err:
            logger.warning(
                f"⚠️ Chromium bundled Playwright KO ({type(bundled_err).__name__}): "
                f"{bundled_err}. Tentative fallback système (non-snap uniquement)."
            )
            system_chromium = self._find_non_snap_chromium()
            if not system_chromium:
                logger.error(
                    "❌ Aucun Chromium utilisable. Installe-le avec : "
                    "`playwright install chromium` dans le venv du bond-scanner."
                )
                raise bundled_err
            launch_args["executable_path"] = system_chromium
            self._browser = await self._playwright.chromium.launch(**launch_args)
            logger.info(f"🌐 Browser système avviato (fallback): {system_chromium}")

        self._context = await self._browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/125.0.0.0 Safari/537.36"
            ),
            viewport={"width": 1280, "height": 900},
            locale="en-US",
        )
        self._page = await self._context.new_page()
        logger.info("🌐 Browser Playwright avviato")

    async def close(self):
        """Chiude il browser."""
        if self._browser:
            await self._browser.close()
        if self._playwright:
            await self._playwright.stop()
        logger.info("Browser chiuso")

    @staticmethod
    def _find_non_snap_chromium():
        """
        Cherche un Chromium système qui n'est PAS un wrapper snap.

        Sur Ubuntu 22.04+, `/usr/bin/chromium-browser` est un script qui
        appelle `snap run chromium`, et le snap chromium ne tourne pas
        depuis un cgroup non-snap (typique d'un service systemd). On le
        détecte de deux manières (cumulatives) :
          1. realpath traverse-t-il /snap/... ?
          2. les premiers Ko du fichier contiennent-ils 'snap run' / '/snap/' ?

        Returns:
            Path d'un binaire utilisable, ou None si aucun valide.
        """
        import shutil
        import os

        candidates = [
            shutil.which("google-chrome-stable"),  # apt google-chrome, jamais snap
            shutil.which("google-chrome"),
            shutil.which("chromium"),
            shutil.which("chromium-browser"),
        ]
        for path in candidates:
            if not path:
                continue
            try:
                real = os.path.realpath(path)
                if "/snap/" in real:
                    logger.debug(f"  ⏭️  Skip snap binary: {path} → {real}")
                    continue
                with open(path, "rb") as f:
                    head = f.read(2048)
                if b"snap run" in head or b"/snap/" in head:
                    logger.debug(f"  ⏭️  Skip snap wrapper script: {path}")
                    continue
            except (OSError, IOError) as e:
                logger.debug(f"  ⚠️ Ne peut pas inspecter {path}: {e}")
                continue
            return path
        return None

    # ================================================================
    #  SCANSIONE DEL MERCATO
    # ================================================================

    async def _kill_overlays(self):
        """
        Neutralise DÉFINITIVEMENT les overlays Deutsche Börse via CSS injecté.

        Bug observé en prod 2026-05-28 : le scan plantait au click de
        pagination parce que deux overlays Angular interceptaient les
        pointer events :
          - <app-cookie-hint>     : bannière cookies (RGPD)
          - <app-loading-spinner> : spinner pendant le chargement

        Première tentative (18:59→19:16) : masquage inline via `evaluate`
        (el.style.display='none'). ÉCHEC + régression : Angular re-render
        écrase le style inline, et le `wait_for(spinner hidden)` ajoutait
        un délai qui décalait le timing du click → page 2 plantait.

        Approche finale : `add_style_tag` injecte un <style> avec `!important`
        dans le <head>. Avantages :
          - `!important` sur stylesheet BAT les styles inline non-important
            qu'Angular pose lors du re-render → le masquage tient.
          - La règle CSS s'applique AUSSI aux éléments qui apparaissent
            APRÈS l'injection (le banner peut charger en retard) — pas
            besoin de re-masquer avant chaque click.
          - `display:none` retire l'élément du layout → ne peut plus
            intercepter les pointer events.
          - Le <style> dans <head> survit aux changements de route Angular
            (SPA, pas de full reload) → injection one-shot après goto().

        Le spinner est masqué AUSSI : son seul rôle est visuel. Le timing
        du chargement est géré par wait_for_load_state("networkidle"), pas
        par la visibilité du spinner. Le masquer élimine son intercept sans
        risque de cliquer trop tôt.
        """
        try:
            await self._page.add_style_tag(content="""
                app-cookie-hint,
                [class*="cookie-hint"],
                [class*="cookie-banner"],
                [class*="cookie-consent"],
                app-loading-spinner {
                    display: none !important;
                    pointer-events: none !important;
                    visibility: hidden !important;
                }
            """)
            logger.info("  ✓ Overlays Deutsche Börse neutralisés (CSS !important persistant)")
        except Exception as e:
            logger.debug(f"  ⚠️ add_style_tag overlays: {e}")

    async def _click_robust(self, locator):
        """
        Clique un bouton page-bar Deutsche Börse de façon FIABLE en headless.

        Bug headless 2026-05-28 (reproduit + diagnostiqué en local) : les
        boutons page-bar Angular (taille de page "100", pagination "Show
        page N") NE répondent NI à Playwright `.click()` NI au native
        `element.click()` — les deux sont des no-ops silencieux (0 nouveau
        bond_search, données inchangées). Le handler Angular est bindé sur
        la SÉQUENCE D'ÉVÉNEMENTS POINTER complète. Seul le dispatch manuel
        de pointerdown+mousedown+pointerup+mouseup+click déclenche le fetch
        (confirmé : 50→200 liens, +1 bond_search).

        Stratégie : scroll-into-view → dispatch de la séquence complète via
        evaluate sur l'element handle. Fallback Playwright .click() (force)
        au cas où.
        """
        try:
            await locator.scroll_into_view_if_needed(timeout=5000)
        except Exception:
            pass

        # Méthode principale : dispatch de la séquence pointer complète.
        try:
            handle = await locator.element_handle(timeout=5000)
            if handle is not None:
                await self._page.evaluate(
                    """(el) => {
                        ['pointerdown','mousedown','pointerup','mouseup','click']
                          .forEach(type => el.dispatchEvent(new MouseEvent(type, {
                              bubbles: true, cancelable: true, view: window,
                          })));
                    }""",
                    handle,
                )
                return
        except Exception as e:
            logger.warning(f"  ⚠️ Dispatch click échoué ({type(e).__name__}), fallback Playwright click")

        # Fallback : Playwright click classique (force pour bypass intercept).
        try:
            await locator.click(timeout=10000)
        except Exception:
            await locator.click(force=True, timeout=10000)

    async def _wait_for_bond_search(self, api_responses: dict, timeout_ms: int = 20000):
        """
        Attend qu'une nouvelle réponse bond_search arrive dans api_responses.

        Après un click page-bar (dispatch), la requête bond_search part en
        async et la réponse peut prendre ~10s (mesuré en diag local). Le
        couple networkidle+timeout fixe était trop court → on parsait avant
        l'arrivée → "Nessun nuovo bond". On poll donc explicitement la
        présence d'une clé bond_search dans api_responses (qui est rempli
        par le handler capture_response), avec un timeout généreux.

        Suppose que api_responses a été .clear() AVANT le click.
        Returns True si une réponse bond_search est arrivée, False sur timeout.
        """
        waited = 0
        step = 500
        while waited < timeout_ms:
            if any('bond_search' in u and 'total_count' not in u for u in api_responses):
                # Laisse le temps à la réponse complète d'être parsée + à
                # d'éventuelles réponses complémentaires d'arriver.
                await self._page.wait_for_timeout(1200)
                return True
            await self._page.wait_for_timeout(step)
            waited += step
        logger.debug("  ⚠️ _wait_for_bond_search: timeout, aucune réponse bond_search")
        return False

    async def scan_market(self, currency: str = "EUR", max_pages: int = 20) -> List[ScannedBond]:
        """
        Scansiona il mercato obbligazionario di Deutsche Börse.

        Naviga alla pagina bond search, intercetta le API JSON e
        raccoglie tutti i bond disponibili.

        Args:
            currency: Valuta da cercare (EUR, USD, GBP)
            max_pages: Numero massimo di pagine da scansionare

        Returns:
            Lista di ScannedBond con dati base (prezzo, cedola, scadenza)
        """
        logger.info(f"\n{'='*60}")
        logger.info(f"🔍 Scansione mercato: {currency}")
        logger.info(f"{'='*60}")

        all_bonds: List[ScannedBond] = []
        api_responses: Dict[str, Any] = {}

        async def capture_response(response):
            url = response.url
            if ('api.live.deutsche-boerse.com' in url or
                'api.boerse-frankfurt.de' in url):
                try:
                    if response.status == 200:
                        content_type = response.headers.get('content-type', '')
                        if 'json' in content_type:
                            body = await response.json()
                            if body:
                                api_responses[url] = body
                                logger.debug(f"  📦 API catturata: {url[:80]}")
                except Exception:
                    pass

        self._page.on("response", capture_response)

        # Deutsche Börse accetta i codici valuta standard (EUR, USD, GBP)
        # direttamente nel parametro URL — NON il nome completo

        try:
            # Naviga alla pagina Bond Search CON filtro valuta
            bonds_url = (
                f"{self.BASE_URL}/bonds/search"
                f"?CURRENCIES={currency}"
                f"&ORDER_BY=TURNOVER&ORDER_DIRECTION=DESC"
            )
            logger.info(f"📡 Navigazione: {bonds_url}")

            await self._page.goto(
                bonds_url,
                wait_until="domcontentloaded",
                timeout=self.timeout,
            )

            # Attendi caricamento API (non tutto il network)
            await self._page.wait_for_load_state("networkidle")
            await self._page.wait_for_timeout(2000)

            # Neutralise les overlays (cookie banner + spinner) UNE FOIS via CSS
            # !important persistant — survit aux re-renders Angular et à la
            # pagination SPA. Évite que les clicks soient interceptés (bug 28/05).
            await self._kill_overlays()

            # Analizza le risposte API per la lista bond
            bonds_from_api = self._parse_bond_list_responses(api_responses, currency)
            if bonds_from_api:
                all_bonds.extend(bonds_from_api)
                logger.info(f"  📊 Trovati {len(bonds_from_api)} bond dalla pagina iniziale")

            # Clicca su "100" per mostrare più risultati per pagina
            try:
                btn_100 = self._page.locator('button.page-bar-type-button:has-text("100")').first
                if await btn_100.is_visible(timeout=3000):
                    api_responses.clear()
                    await self._click_robust(btn_100)
                    # La réponse bond_search peut prendre ~10s (diag local) —
                    # on poll explicitement au lieu de networkidle (trop court).
                    await self._wait_for_bond_search(api_responses)

                    # Raccogli i bond con 100 risultati
                    bonds_100 = self._parse_bond_list_responses(api_responses, currency)
                    if bonds_100:
                        all_bonds = bonds_100  # Rimpiazza, contiene i primi 25 + altri 75
                        logger.info(f"  📊 Modalità 100/pagina: {len(bonds_100)} bond")
                    else:
                        logger.warning("  ⚠️ Click 100 : pas de nouvelle réponse bond_search")
            except Exception as e:
                logger.debug(f"  ⚠️ Bottone 100/pagina : {e}")

            # Paginazione: clicca "Next" per caricare più risultati
            page_num = 1
            while page_num < max_pages:
                api_responses.clear()

                # Trova il numero della pagina attiva
                try:
                    active_btn = self._page.locator('button.page-bar-type-button.active').first
                    active_text = await active_btn.text_content(timeout=2000)
                    current_page = int(active_text.strip())
                except Exception:
                    current_page = page_num

                next_page = current_page + 1

                # Cerca il bottone "Show page N" (struttura Deutsche Börse)
                next_btn = None
                next_selectors = [
                    f'button.page-bar-type-button[title="Show page {next_page}"]',
                    f'button[title="Show page {next_page}"]',
                    'button.page-bar-type-button:has-text("|>")',  # bottone avanti
                    'button[aria-label*="Next"]',
                    'button[aria-label*="next"]',
                ]

                for selector in next_selectors:
                    try:
                        locator = self._page.locator(selector).first
                        if await locator.is_visible(timeout=2000):
                            is_disabled = await locator.is_disabled()
                            if not is_disabled:
                                next_btn = locator
                                break
                    except Exception:
                        continue

                if not next_btn:
                    logger.info(f"  📄 Fine paginazione (pagina {page_num})")
                    break

                # Clicca Next (overlays déjà neutralisés par _kill_overlays via
                # CSS persistant — pas besoin de re-dismiss à chaque page)
                page_num += 1
                logger.info(f"  📄 Pagina {page_num}...")
                await self._click_robust(next_btn)
                # Poll explicite de la réponse bond_search (peut prendre ~10s).
                await self._wait_for_bond_search(api_responses)

                # Raccogli i nuovi bond
                new_bonds = self._parse_bond_list_responses(api_responses, currency)
                if new_bonds:
                    all_bonds.extend(new_bonds)
                    logger.info(f"  📊 +{len(new_bonds)} bond (totale: {len(all_bonds)})")
                else:
                    logger.info(f"  📄 Nessun nuovo bond, fine paginazione")
                    break

        finally:
            self._page.remove_listener("response", capture_response)

        # Deduplica per ISIN
        seen_isins = set()
        unique_bonds = []
        for bond in all_bonds:
            if bond.isin not in seen_isins:
                seen_isins.add(bond.isin)
                unique_bonds.append(bond)

        logger.info(f"\n✅ Totale bond trovati per {currency}: {len(unique_bonds)}")
        return unique_bonds

    async def enrich_bond(self, bond: ScannedBond) -> ScannedBond:
        """
        Arricchisce un bond con dati dettagliati dalla pagina singola.

        Naviga alla pagina del bond su Deutsche Börse e raccoglie
        tutti i dati disponibili (volume, min piece, ecc.).
        I rating sono gestiti separatamente da fetch_ratings().

        Args:
            bond: ScannedBond con almeno l'ISIN

        Returns:
            ScannedBond con dati completi
        """
        self._last_api_responses: Dict[str, Any] = {}

        async def capture_response(response):
            url = response.url
            if ('api.live.deutsche-boerse.com' in url or
                'api.boerse-frankfurt.de' in url):
                try:
                    if response.status == 200:
                        content_type = response.headers.get('content-type', '')
                        if 'json' in content_type:
                            body = await response.json()
                            if body:
                                self._last_api_responses[url] = body
                except Exception:
                    pass

        self._page.on("response", capture_response)

        try:
            bond_url = f"{self.BASE_URL}/bond/{bond.isin.lower()}"

            # Tentativo con retry (il server può essere lento)
            for attempt in range(2):
                try:
                    await self._page.goto(
                        bond_url,
                        wait_until="domcontentloaded",
                        timeout=self.timeout,
                    )
                    break
                except Exception as nav_err:
                    if attempt == 0:
                        logger.debug(f"    ⚠️ Retry navigazione: {nav_err}")
                        await self._page.wait_for_timeout(1000)
                    else:
                        raise

            # Attendi il tempo necessario per le API JSON
            # (il server headless ha bisogno di più tempo)
            await self._page.wait_for_timeout(2500)

            # Estrai dati dalle API (prezzo, cedola, scadenza, volume, etc.)
            self._enrich_from_api(bond, self._last_api_responses)

        finally:
            self._page.remove_listener("response", capture_response)

        return bond

    async def fetch_ratings(self, bond: ScannedBond) -> ScannedBond:
        """
        Recupera il rating Fitch PAR ISIN (api.fitchratings.com via curl_cffi).

        Strategia (2026-05-29, demande Massii « fitch only ISIN ») :
        - Source UNIQUE = recherche Fitch par ISIN (term=ISIN, item=IDENTIFIERS).
          L'ISIN est unique → ZÉRO ambiguïté de nom (le `name` n'est PAS utilisé).
        - Politica fitch_only : pas de fallback (ni Brave, ni S&P/Moody's).
        - Bond exclu si Fitch ne note pas l'ISIN (bond.rating_display = None).

        Returns:
            ScannedBond avec bond.ratings/rating/rating_display/rating_url MAJ.

        Raises:
            FitchNoAnswer: Fitch n'a pas répondu — aucun verdict sur ce titre.
        """
        # Lazy init du client, réutilisé entre les bonds (session curl_cffi +
        # cache + flag `unreachable` persistants).
        if not hasattr(self, '_fitch_client') or self._fitch_client is None:
            self._fitch_client = FitchIsinClient()

        # curl_cffi est synchrone → on l'exécute dans un thread pour ne pas
        # bloquer la boucle asyncio (Playwright).
        rating_info = await asyncio.to_thread(
            self._fitch_client.fetch, bond.isin, bond.name,
        )

        if rating_info:
            bond.ratings = [rating_info]
            bond.rating = rating_info.value
            bond.rating_display = f"{rating_info.value} (Fitch)"
            bond.rating_url = rating_info.source_url or None  # lien vérifiable Excel
            logger.info(f"    📊 Rating finale: {bond.rating_display}")
        else:
            bond.ratings = []
            bond.rating = None
            bond.rating_display = None
            bond.rating_url = None
            logger.info(f"    ⚠️  Nessun rating Fitch per ISIN {bond.isin}")

        return bond

    @property
    def quota_exhausted(self) -> bool:
        """True si Fitch est devenu injoignable (TLS/Cloudflare) → on arrête le
        scan proprement et on génère l'Excel partiel. (Nom conservé pour compat
        avec bond_scanner.py — il n'y a plus de quota Brave.)"""
        return bool(
            getattr(self, '_fitch_client', None)
            and self._fitch_client.unreachable
        )

    @property
    def brave_quota_low(self) -> bool:
        """Obsolète (plus de réserve Brave) — toujours False."""
        return False

    @property
    def brave_remaining(self) -> Optional[int]:
        """Obsolète (plus de quota mensuel Brave) — toujours None (rien à persister)."""
        return None

    # ================================================================
    #  PARSING DELLE RISPOSTE API
    # ================================================================

    def _parse_bond_list_responses(
        self, responses: Dict[str, Any], currency: str
    ) -> List[ScannedBond]:
        """
        Analizza le risposte API della pagina Bond Search per estrarre la lista bond.
        """
        bonds = []

        for url, data in responses.items():
            # Cerca liste di bond nelle risposte
            bond_list = self._find_bond_list(data)
            if bond_list:
                for item in bond_list:
                    bond = self._parse_bond_item(item, currency)
                    if bond:
                        bonds.append(bond)

        return bonds

    def _find_bond_list(self, data: Any, depth: int = 0) -> Optional[List]:
        """Cerca ricorsivamente una lista di bond nei dati JSON."""
        if depth > 5:
            return None

        if isinstance(data, dict):
            # Cerca chiavi che indicano una lista di bond
            for key in ('data', 'results', 'bonds', 'instruments', 'items',
                        'hits', 'rows', 'content', 'list'):
                if key in data and isinstance(data[key], list):
                    items = data[key]
                    # Verifica che siano bond (hanno ISIN o name)
                    if items and isinstance(items[0], dict):
                        if any(k in items[0] for k in ('isin', 'ISIN', 'name', 'instrumentName')):
                            return items
                        # Ricorsione nei sotto-elementi
                        for item in items[:3]:
                            sub = self._find_bond_list(item, depth + 1)
                            if sub:
                                return sub

            # Ricorsione nei sotto-dizionari
            for key, value in data.items():
                if isinstance(value, (dict, list)):
                    result = self._find_bond_list(value, depth + 1)
                    if result:
                        return result

        elif isinstance(data, list) and len(data) > 0:
            if isinstance(data[0], dict):
                if any(k in data[0] for k in ('isin', 'ISIN', 'name', 'instrumentName')):
                    return data

        return None

    def _parse_bond_item(self, item: dict, currency: str) -> Optional[ScannedBond]:
        """Parsea un elemento bond dalla risposta API."""
        if not isinstance(item, dict):
            return None

        # Cerca l'ISIN
        isin = None
        for key in ('isin', 'ISIN', 'isinCode'):
            if key in item and item[key]:
                isin = str(item[key]).strip()
                break

        if not isin or len(isin) < 12:
            return None

        bond = ScannedBond(isin=isin, currency=currency, fetch_date=date.today())

        # Estrai dati ricorsivamente (prix, coupon via keyData.coupon, etc.)
        self._extract_fields_recursive(bond, item, depth=0, max_depth=4)

        # Optimisation 2026-05-28 : le listing fournit déjà le NOM complet
        # ("ISSUER COUPON% YY/YY") dans name.originalValue. On en extrait
        # l'émetteur (pour Brave) ET l'année de maturité (dernier /YY).
        # Combiné au coupon (keyData.coupon) + prix (lastQuote), le bond
        # devient is_complete() → l'enrich (5s/bond, navigation page détail)
        # est SKIP pour la majorité → on peut ratisser tout le marché.
        raw_name = item.get('name')
        if isinstance(raw_name, dict):
            raw_name = raw_name.get('originalValue')
        if isinstance(raw_name, str) and raw_name.strip():
            issuer, mat_year, coupon = self._parse_name_fields(raw_name)
            if issuer and len(issuer) >= 3:
                bond.name = issuer
            if coupon is not None and bond.coupon_rate is None:
                # Zéro-coupon ("0,000%") : keyData.coupon est null mais le
                # nom le donne → permet is_complete() sur ces bonds aussi.
                bond.coupon_rate = coupon
            if mat_year and bond.maturity_date is None:
                # Année seule depuis le nom → on prend fin d'année : approx
                # suffisante pour le pré-filtre, PAS pour livrer un rendement
                # (un bond court y perd plusieurs points). BondScanner.
                # _refine_finalists va chercher la date exacte des finalistes.
                try:
                    bond.maturity_date = date(mat_year, 12, 31)
                    bond.maturity_approx = True
                except ValueError:
                    pass

        return bond

    # Regex pour parser le nom listing "ISSUER COUPON% YY/YY".
    _NAME_COUPON_RE = re.compile(r'\s+\d+(?:[.,]\d+)?\s*%')
    _NAME_COUPON_VAL_RE = re.compile(r'\s(\d+(?:[.,]\d+)?)\s*%')
    _NAME_MATUR_RE = re.compile(r'(\d{2})/(\d{2})\s*$')

    def _parse_name_fields(self, name: str):
        """
        Parse le nom listing Deutsche Börse "ISSUER COUPON% YY/YY".

        Format ultra-consistant (vérifié sur échantillon réel) :
          "Deutschland, Bundesrepublik 2% 24/26" → ("Deutschland, Bundesrepublik", 2026, 2.0)
          "Mizuho Financial Group Inc. 3,21% 26/32" → ("Mizuho Financial Group Inc.", 2032, 3.21)
          "Argentinien, Republik 0,000%" (sans date) → ("Argentinien, Republik", None, 0.0)

        Returns (issuer, maturity_year, coupon).
        - maturity_year : 2000+YY du dernier "YY/YY", None si absent.
        - coupon : float du "X,XX%" (virgule décimale EU → point), None si absent.
        """
        if not name:
            return None, None, None
        issuer = self._NAME_COUPON_RE.split(name)[0].strip().rstrip(',').strip()
        m = self._NAME_MATUR_RE.search(name)
        mat_year = (2000 + int(m.group(2))) if m else None
        c = self._NAME_COUPON_VAL_RE.search(name)
        coupon = float(c.group(1).replace(',', '.')) if c else None
        return (issuer or None), mat_year, coupon

    # Valute accettate (codici ISO 3166)
    _VALID_CURRENCIES = {'EUR', 'USD', 'GBP', 'CHF'}

    # Valeurs poubelles captées par erreur dans les API UI de Deutsche Börse
    # (états de widgets, flags, etc.) — NE SONT PAS des noms de bond.
    _NAME_BLACKLIST = {
        'disabled', 'enabled', 'true', 'false', 'null', 'none', 'undefined',
        'loading', 'error', 'default', 'active', 'inactive', 'hidden',
        'visible', 'expanded', 'collapsed', 'selected', 'unknown', 'n/a',
    }

    def _looks_like_bond_name(self, value) -> bool:
        """
        True se `value` ressemble à un vrai nom de bond / émetteur.

        Garde-fou contre le bug "disabled" (2026-05-28) : la recherche
        récursive de champs name/title captait des états de widgets UI.
        Un vrai nom de bond Deutsche Börse (ex. "ALLIANZ SE EO-MED.TERM
        NOTES 20(28)", "Bundesrepublik Deutschland 0% 31") contient
        TOUJOURS un espace ou un chiffre. Un mot UI seul ("disabled",
        "loading") n'en a pas → rejeté.

        Au pire un faux négatif laisse bond.name vide → fetch_ratings()
        skip (cellule Excel vide). C'est SÛR. Un faux positif produirait
        un faux rating — c'est ça qu'on élimine.
        """
        if not isinstance(value, str):
            return False
        v = value.strip()
        if len(v) < 5 or len(v) > 120:
            return False
        if v.lower() in self._NAME_BLACKLIST:
            return False
        # Un vrai nom de bond a un espace OU un chiffre (coupon/échéance/type).
        if ' ' not in v and not any(c.isdigit() for c in v):
            return False
        # Exclut slugs média / fichiers / URLs.
        if any(x in v.lower() for x in
               ('boersen-radio', 'podcast', '.mp3', '.pdf',
                'http', '//', 'image', 'video', 'thumbnail')):
            return False
        return True

    def _enrich_from_api(self, bond: ScannedBond, responses: Dict[str, Any]):
        """Arricchisce un bond con dati dalle API della pagina dettaglio.

        Solo le risposte che parlano di QUESTO ISIN ; in loro assenza, quelle senza
        titolo (testata del sito). Mai quelle di un altro titolo, come una risposta
        in ritardo della pagina precedente.
        """
        isin = bond.isin.upper()
        ours, anonymous = [], []
        for url, data in responses.items():
            asked = _ISIN_RE.findall(unquote(url).upper())
            if isin in asked or (not asked and isin in json.dumps(data).upper()):
                ours.append(data)
            elif not asked:
                anonymous.append(data)
        for data in ours or anonymous:
            if isinstance(data, dict):
                self._extract_fields_recursive(bond, data, depth=0, max_depth=5)

        if bond.maturity_approx or bond.maturity_date is None:
            exact = self._find_exact_maturity(bond, responses)
            if exact is not None:
                bond.maturity_date = exact
                bond.maturity_approx = False

    # Le chiavi della scadenza, dalla più esplicita alla più ambigua : le
    # seconde contano solo se le prime sono assenti.
    _MATURITY_KEYS = (('maturity', 'maturitydate'),
                      ('redemptiondate', 'expirationdate', 'enddate'))

    def _find_exact_maturity(
        self, bond: ScannedBond, responses: Dict[str, Any]
    ) -> Optional[date]:
        """La data di scadenza esatta nelle risposte della pagina di dettaglio.

        Creduta solo se è un campo dell'oggetto che porta QUESTO ISIN (la stessa
        risposta può elencare titoli simili), se cade nell'anno annunciato dal
        listing, e se è una sola : una data dubbia lascia il bond
        « approssimativo », mai una falsa precisione.
        """
        isin = (bond.isin or '').strip().upper()
        if not isin:
            return None
        records = list(self._records_of(list(responses.values()), isin))
        for keys in self._MATURITY_KEYS:
            found = {
                parsed for parsed in
                (self._parse_json_date(value) for record in records
                     for key, value in record.items() if str(key).lower() in keys)
                if parsed is not None
            }
            if found:
                exact = found.pop() if len(found) == 1 else None
                if exact and (bond.maturity_date is None
                              or exact.year == bond.maturity_date.year):
                    return exact
                return None
        return None

    def _records_of(self, data: Any, isin: str, depth: int = 0):
        """Gli oggetti JSON il cui campo ISIN è proprio `isin`."""
        if depth > 7:
            return
        if isinstance(data, dict):
            if any(str(key).lower() in ('isin', 'isincode')
                   and str(value).strip().upper() == isin
                   for key, value in data.items()):
                yield data
            data = data.values()
        elif not isinstance(data, list):
            return
        for item in data:
            yield from self._records_of(item, isin, depth + 1)

    def _extract_fields_recursive(
        self, bond: ScannedBond, data: Any, depth: int, max_depth: int
    ):
        """
        Cerca ricorsivamente nei dati JSON i campi che ci interessano.

        Stessa logica robusta del Yield Bot: non cerchiamo un campo
        a un percorso specifico (fragile), ma cerchiamo QUALSIASI campo
        con un nome riconosciuto (robusto).
        """
        if depth > max_depth or data is None:
            return

        if isinstance(data, dict):
            # L'oggetto di un altro titolo (elenco di simili) non ci riguarda.
            if any(key.lower() in ('isin', 'isincode') and isinstance(value, str)
                   and value.strip().upper() not in ('', bond.isin.upper())
                   for key, value in data.items()):
                return
            for key, value in data.items():
                key_lower = key.lower()

                # --- PREZZO ---
                if bond.current_price is None and value is not None:
                    if key_lower in ('lastprice', 'last', 'close', 'price',
                                     'lastvalue', 'closeprice', 'currentprice',
                                     'lasttraded', 'settleprice'):
                        if isinstance(value, (int, float)) and 10 < value < 300:
                            bond.current_price = float(value)

                # --- CEDOLA ---
                if bond.coupon_rate is None and value is not None:
                    if key_lower in ('coupon', 'couponrate', 'interestrate',
                                     'nominalinterest', 'couponpercent'):
                        if isinstance(value, (int, float)) and 0 < value < 20:
                            bond.coupon_rate = float(value)

                # La scadenza ha le sue regole : cf. _find_exact_maturity.

                # --- DATA EMISSIONE ---
                if bond.issue_date is None and value is not None:
                    if key_lower in ('issuedate', 'emissiondate', 'startdate',
                                     'firsttradingdate'):
                        parsed = self._parse_json_date(value)
                        if parsed:
                            bond.issue_date = parsed

                # --- NOME ---
                # Bug prod 2026-05-28 19:25 : la recherche récursive captait
                # un champ name/title="disabled" d'une API UI de Deutsche Börse
                # → query Brave "site:fitchratings.com disabled" → faux rating
                # CCC Scripps appliqué à TOUS les bonds. Fix : valider que la
                # valeur ressemble à un vrai nom de bond (cf. _looks_like_bond_name).
                if not bond.name and value is not None:
                    if key_lower in ('instrumentname', 'designation', 'longname',
                                     'shortname', 'name', 'title'):
                        if self._looks_like_bond_name(value):
                            bond.name = value.strip()

                # --- VALUTA (solo issueCurrency) ---
                # ATTENZIONE: il campo 'currency' e 'tradingCurrency' dell'API
                # indica la valuta di NEGOZIAZIONE (borsa), NON la valuta
                # di emissione del bond. Solo 'issueCurrency' è affidabile.
                if value is not None and key_lower == 'issuecurrency':
                    if isinstance(value, str) and len(value) == 3:
                        normalized = value.upper()
                        if normalized in self._VALID_CURRENCIES:
                            bond.currency = normalized

                # --- VOLUME ---
                if bond.volume is None:
                    if key_lower in ('volume', 'issuevolume', 'outstanding',
                                     'outstandingamount'):
                        if value is not None:
                            bond.volume = str(value)

                # --- RATING ---
                # I rating sono ora gestiti dai RatingProvider in rating_providers.py
                # (multi-source con tracciabilità della fonte)

                # --- MIN PIECE ---
                # NB: 'lotsize' e 'minlot' indicano il numero di LOTTI
                # (es. 1, 0), NON la denominazione minima in valuta.
                if bond.min_piece is None:
                    if key_lower in ('minimumdenomination', 'smallestunit', 'minpiece',
                                     'minimumtradableunit',
                                     'smallesttransferableunit', 'denomination'):
                        if value is not None:
                            try:
                                num_val = float(str(value).replace(',', '').replace("'", ''))
                                if num_val >= 100:  # Filtra valori assurdi (1, 0, ecc.)
                                    bond.min_piece = str(value)
                            except (ValueError, TypeError):
                                bond.min_piece = str(value)

                # Ricorsione
                if isinstance(value, (dict, list)):
                    self._extract_fields_recursive(bond, value, depth + 1, max_depth)

        elif isinstance(data, list):
            for item in data[:10]:
                self._extract_fields_recursive(bond, item, depth + 1, max_depth)

    # ================================================================
    #  UTILITY
    # ================================================================

    def _parse_json_date(self, value) -> Optional[date]:
        """Converte vari formati data JSON in oggetto date."""
        if isinstance(value, str):
            for fmt in ('%Y-%m-%dT%H:%M:%S', '%Y-%m-%d', '%d.%m.%Y', '%d/%m/%Y'):
                try:
                    return datetime.strptime(value[:19], fmt).date()
                except ValueError:
                    continue

            if value.isdigit() and len(value) > 10:
                try:
                    return datetime.fromtimestamp(int(value) / 1000).date()
                except Exception:
                    pass

        elif isinstance(value, (int, float)):
            try:
                if value > 1e12:
                    return datetime.fromtimestamp(value / 1000).date()
                elif value > 1e9:
                    return datetime.fromtimestamp(value).date()
            except Exception:
                pass

        return None

    def _collect_keys(self, data: Any, keys: set, depth: int, max_depth: int):
        """Raccoglie tutte le chiavi presenti nei dati JSON (per debug)."""
        if depth > max_depth or data is None:
            return
        if isinstance(data, dict):
            for key, value in data.items():
                keys.add(key)
                if isinstance(value, (dict, list)):
                    self._collect_keys(value, keys, depth + 1, max_depth)
        elif isinstance(data, list):
            for item in data[:5]:
                self._collect_keys(item, keys, depth + 1, max_depth)
