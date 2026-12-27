# 🧠 CLAUDE.md — Mémoire Projet Bond Scanner

@../docs/context/bonds-yield.md

> Ce fichier contient tout le contexte nécessaire pour travailler sur le Bond Scanner.
> Dernière mise à jour : 14 mai 2026

---

## 📦 Projet : Bond Scanner — Recherche Automatique d'Obligations

| Clé | Valeur |
|-----|--------|
| **Emplacement standalone** | `/Users/massimiliano/bot obbligation/` |
| **Emplacement OmenServer** | `/Users/massimiliano/Projet serveur/bond-scanner/` |
| **Stack** | Python + Playwright + openpyxl |
| **Output** | `Opportunita_Bond_YYYY-MM-DD.xlsx` |
| **IA utilisée** | ❌ Aucune — 100% algorithmique |
| **Source de données** | Deutsche Börse (live.deutsche-boerse.com) |
| **Langue interface** | 🇮🇹 Italien (logs, Excel, UI) |

---

## 🏗️ Architecture

```
bot obbligation/
├── main.py                      → CLI entry point (argparse)
├── requirements.txt             → openpyxl, playwright
├── scanner/
│   ├── models.py                → Dataclass ScannedBond
│   ├── market_scraper.py        → Scraper Deutsche Börse Bond Search (Playwright)
│   └── bond_scanner.py          → Orchestrateur principal
├── filter/
│   └── criteria.py              → Moteur de filtrage configurable + échelle ratings
├── calculator/
│   ├── days360.py               → Convention 30/360 (copie Yield Bot)
│   └── yield_calculator.py      → 3 formules de yield (copie Yield Bot)
├── excel/
│   └── report_generator.py      → Génération Excel format "Lista acquisti"
└── bot/
    ├── rate_limiter.py           → Max 2 scansions/jour
    └── .rate_limit.json          → Stockage rate limit
```

---

## ⚙️ Fonctionnement

### Flux Complet
```
🔍 Deutsche Börse Bond Search
   ↓ (Playwright + API JSON interception)
📋 Liste brute de bonds
   ↓ (pré-filtrage prezzo + scadenza)
🔬 Enrichissement données (page détail de chaque bond)
   ↓
📊 Calcul Yield (formule 30/360)
   ↓ (filtrage complet : yield, rating, valuta)
📗 Génération Excel (3 fogli : Euro, USD, GBP)
```

### Critères de Filtrage (Configurables)
| Critère | Défaut | Range UI | Configurable ? |
|---------|--------|----------|----------------|
| Prezzo massimo | ≤ 100 | slider 85-110 | ✅ Oui |
| Yield minimo | ≥ 3% | slider 1-10% | ✅ Oui |
| Scadenza | ≤ 9 anni | dropdown | ✅ Oui |
| Rating minimo | BBB | dropdown BBB-→AAA | ✅ Oui |
| Valute | EUR, USD, GBP | checkboxes | ✅ Oui |
| **Target count** | 50 | **slider 1-100** | ✅ Oui (best-N) |

### Pipeline V2 (refonte 2026-05-28) — flux réel
```
1. scan_market : pagine 15 pages × 100 = 1500 bonds les plus liquides/devise
   • Pagination headless via DISPATCH d'événements pointer (pointerdown+
     mousedown+pointerup+mouseup+click) — Playwright .click() ne marche PAS
     sur les boutons Angular page-bar en headless (piège #30)
   • Attente de la réponse bond_search via poll (≈10s async, pas networkidle)
   • Overlays cookie+spinner neutralisés via add_style_tag CSS !important
2. Extraction depuis le LISTING (name.originalValue) : émetteur + coupon +
   maturité (année du "/YY") → 97% des bonds is_complete() SANS enrich
   (l'enrich page-détail à 5s/bond était le bottleneck → quasi éliminé)
3. Pré-filtre GRATUIT : found_store + seen_store + prix + yield + maturité
4. Rating Brave (cache + délai 1.1s anti-429) sur les survivants
5. Classement 50 % rating / 50 % yield + top-N par devise (2026-10-17 — avant : rating d'abord).
   Rating = position linéaire min_rating (0) → AAA (1) ; yield = RANG dans le pool de SA devise ;
   le prix n'est plus dans le score (il reste un filtre). Voir scanner/scoring.py + piège #70.
6. Excel + enregistrement dédup
```

### Rating (FITCH PAR ISIN — `scanner/fitch_isin.py`, 2026-05-29 PM)
- **Source UNIQUE = Fitch par ISIN** (Brave abandonné — voir piège #33 racine).
  L'ISIN est unique → AUCUNE ambiguïté de nom (fini Iccrea→ICBC, Bund→Telefonica).
- API GraphQL `POST https://api.fitchratings.com/` `search(term:<ISIN>,item:IDENTIFIERS)`
  via **`curl_cffi` (impersonate chrome)** — imite l'empreinte TLS de Chrome pour passer
  Cloudflare (un httpx normal est refusé au handshake `TLSV1_ALERT_PROTOCOL_VERSION`).
- Note rendue = **note du TITRE exact** (`issue` matchant l'ISIN ; ex. Oncor secured → A),
  fallback sur la note émetteur `entity` Long Term IDR si le titre n'a pas de note propre
  (décision Massii 2026-05-29). `PREFER_SECURITY_RATING=True` par défaut.
- `WD`/non-noté → None (émetteur dont Fitch a retiré la note, ex. Mercedes → ∅, correct).
- **Retry** anti-challenge Cloudflare (1ʳᵉ requête d'une session = parfois HTML, pas JSON) ;
  `unreachable` seulement après 5 échecs consécutifs.
- **Rating OBLIGATOIRE** : `criteria.matches()` rejette TOUT bond sans rating vérifié →
  un bond non noté par Fitch n'entre JAMAIS dans l'Excel.
- **Lien vérifiable** : cellule G Excel = hyperlien `fitchratings.com/search/?query=<ISIN>`
  (= la recherche manuelle exacte de Massii).
- Cache `~/.cache/bond-scanner-ratings.json` (TTL 30j, négatifs inclus, stocke l'URL).
- ⚠️ **`pip install curl_cffi`** requis dans le venv backend Omen (les bots tournent via
  `sys.executable` ; l'auto-deploy ne réinstalle pas les deps).

### Dédup persistante (3 stores)
| Store | Fichier | TTL | Rôle |
|-------|---------|-----|------|
| **found** | `~/.cache/bond-scanner-found-isins.json` | permanent | bonds LIVRÉS (Excel) avec un yield calculé → jamais re-livrés (sans yield, ils pourront revenir) |
| **seen** | `~/.cache/bond-scanner-seen.json` | **60j** | bonds REJETÉS (yield/rating/no-Fitch) → skippés 60j puis ré-évalués (le prix bouge) ; un scan aux critères plus LARGES que ceux du rejet les revoit tout de suite |
| **rating cache** | `~/.cache/bond-scanner-ratings.json` | 30j | ratings (évite de re-payer Brave) |
- **Overflow** (valides mais hors top-N) → enregistré dans AUCUN store → revient concourir au prochain scan
- Reset : CLI `--reset-found` (vide found+seen) / endpoint `POST /reset-found` / `--reset-cache`

### Garde-fou réserve Brave (2026-05-28)
- Brave renvoie `X-RateLimit-Remaining` (par_sec, par_mois). On lit le restant mensuel.
- Si ≤ **50** : (a) le scan en cours s'arrête (Excel partiel + banner), (b) le lancement d'un nouveau scan est **bloqué** (HTTP 429).
- Ces 50 sont **réservées au Yield Bot** (clé partagée → sinon il ne pourrait plus rater ses bonds).
- Restant persisté dans `~/.cache/bond-scanner-brave-remaining.json` pour le check pré-lancement.

### Résilience
- Scan détaché (`start_new_session=True`) → survit à un reload uvicorn (auto-deploy)
- Timeout hard 45 min → Excel partiel + banner si dépassé
- Échelle S&P / conversions Moody's (`MOODY_TO_SP`, `RATING_SCALE`) conservées (consommées par `filter/criteria.py`)

### Formules de Yield (copiées du Yield Bot)
| Type | Formule |
|------|---------|
| **Standard** | `yield = (taux/100)/(prix/100) - (100-prix)/tempo_scadenza/100` |
| **Zero-coupon** | `yield = (100/prix)^(1/anni) - 1` |
| **Perpétuelle** | `yield = (taux/100)/(prix/100)` |

---

## 🖥️ Commandes CLI

```bash
python main.py --scan                             # Scansione standard
python main.py --scan --max-price 98              # Solo bond sotto 98
python main.py --scan --min-yield 0.05            # Solo yield > 5%
python main.py --scan --currencies EUR,USD        # Solo EUR e USD
python main.py --scan --max-maturity 7            # Solo scadenza ≤ 7 anni
python main.py --scan --min-rating A-             # Solo rating ≥ A-
python main.py --scan --output risultati.xlsx     # File output custom
python main.py --scan --show                      # Browser visibile (debug)
python main.py --usage                            # Stato rate limit
```

---

## 🔗 Intégration OmenServer

### Backend
| Fichier | Rôle |
|---------|------|
| `backend/bots/scanner_router.py` | Router FastAPI — 6 routes API |
| `backend/main.py` | Enregistrement du router |

### Routes API
| Méthode | Route | Rôle |
|---------|-------|------|
| `POST` | `/api/bots/scanner/run` | Lancer un scan avec critères |
| `GET` | `/api/bots/scanner/status/{id}` | État + logs temps réel |
| `GET` | `/api/bots/scanner/download/{id}` | Télécharger le résultat |
| `GET` | `/api/bots/scanner/usage` | Vérifier rate limit (2/jour) |
| `POST` | `/api/bots/scanner/stop/{id}` | Arrêter un scan |
| `GET` | `/api/bots/scanner/active` | Reconnexion à un job actif |

### Frontend
| Fichier | Modification |
|---------|-------------|
| `bots_module.js` | Carte virtuelle (vert émeraude) + 3 écrans UI |
| `lang.js` | 29 clés `scanner.*` en FR, EN, IT |

### Écrans UI
1. **Config** — Sliders (prezzo, yield), dropdowns (scadenza, rating), checkboxes (valute)
2. **Running** — Barre de progression, stats temps réel, logs live, bouton stop
3. **Completed** — Résumé stats, bouton download Excel, bouton nouvelle scansione

### Accès
- **Rôles autorisés** : `admin`, `money`
- **Rate limit** : 2 scansions/jour (géré via `.rate_limit.json`)

---

## 📗 Format Excel de Sortie

### Structure (3 fogli)
```
Euro  →  Bonds en EUR, classés 50 % rating / 50 % yield (meilleur compromis en haut)
USD   →  Bonds en USD, idem
GBP   →  Bonds en GBP, idem
```

### Colonnes
| Col | Nom | Description |
|-----|-----|-------------|
| A | PAPY | Vide (l'utente segna a mano) |
| B | Nom | ISSUER COUPON% - DD.MM.YY |
| C | Emissione | Date d'émission (format italien: mag.25) |
| D | ISIN | Code ISIN |
| E | Price | Prix courant |
| F | Yield | Rendement calculé (format %) |
| G | Rating (to check) | Rating Fitch/S&P si disponible, sinon `?` |
| H | Volume | Volume d'émission (format Xk) |
| I | Min. pie | Plus petit lot négociable (format Xk) |

### Coloration
- **Noir** : prix ≤ seuil (101 par défaut)
- **Rouge** : prix > seuil

---

## 🔒 Sécurité & Confidentialité

```
✅ RESTE LOCAL                          ⚠️ SORT (mais public)
─────────────────────                   ─────────────────────
• Résultats de la scansione             • Navigation Deutsche Börse
• Yields calculés                         (site public, pas d'API key)
• Fichier Excel généré                  • User-Agent simulé Chrome
• Critères de recherche
```

- **Aucune IA** — formules déterministes uniquement
- **Aucune API key** — scraping du site public
- **Aucune base de données** — fichiers JSON + Excel

---

## 🚨 Points d'Attention

- Le scraper dépend de la structure des API JSON de Deutsche Börse → peut casser si elles changent
- Le rating n'est **pas toujours disponible** sur Deutsche Börse → colonne `(to check)`
- Le rate limit est de **2 scansions/jour** (pas 5 comme le Yield Bot)
- L'exécution prend ~5-15 min selon le nombre de bonds et la connexion
- Le bot utilise Playwright avec Chromium → nécessite `playwright install chromium`

---

## 📋 Relation avec le Yield Bot

| Aspect | Yield Bot | Bond Scanner |
|--------|-----------|-------------|
| **But** | Mettre à jour les yields d'un Excel existant | Trouver de nouvelles obligations sur le marché |
| **Input** | Fichier Excel avec ISIN | Aucun (scanne le marché) |
| **Output** | `_AGGIORNATO.xlsx` | `Opportunita_Bond_YYYY-MM-DD.xlsx` |
| **Scraping** | 1 page par ISIN | Pages de listing + détail |
| **Rate limit** | 5/jour | 2/jour |
| **Code partagé** | — | `days360.py`, `yield_calculator.py` (copiés) |
