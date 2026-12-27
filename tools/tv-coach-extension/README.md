# OmenServer Coach — l'extension TradingView

Le coach OmenServer, dans l'onglet TradingView : fiche du titre affiché, alertes
évaluées sur le prix live, ticket avec pré-check, mode scalp (ledger et
garde-fous), volet Bitcoin, et dessin des paris du coach sur le graphique.

**Manifest V3, vanilla JS, zéro build, zéro dépendance.** Le dossier se charge
tel quel dans Chrome.

---

## Installation (extension non empaquetée)

1. Ouvre `chrome://extensions`.
2. Active **Mode développeur** (en haut à droite).
3. **Charger l'extension non empaquetée** → choisis ce dossier
   (`tools/tv-coach-extension`).
4. Ouvre un graphique TradingView (`https://www.tradingview.com/chart/...`) :
   le panneau apparaît en bas à droite.

Après chaque modification de fichier : bouton **Actualiser** sur la carte de
l'extension dans `chrome://extensions`, puis recharge l'onglet TradingView.

## Connecter le token (aucun mot de passe ne passe par l'extension)

1. Ouvre `https://omenserver.org` et connecte-toi normalement.
2. Un bouton **« Connecter l'extension coach »** apparaît en bas à droite.
3. Clique : le token JWT du site (`localStorage.omenserver_token`) et la langue
   (`omen-lang`) sont copiés dans `chrome.storage.local`. Rien n'est copié sans
   ce clic.

Le token vaut 24 h. Expiré, le panneau affiche « Session expirée » : reconnecte-toi
sur omenserver.org, PUIS re-clique « Connecter l'extension coach » (le token du
site ne se propage pas tout seul à l'extension). Le panneau repart de lui-même —
pas besoin de recharger l'onglet TradingView. Un collage manuel reste possible
dans les options ; laisser le champ **Token** vide à l'enregistrement conserve
le jeton déjà stocké (ça n'écrase rien).

## Options

`chrome://extensions` → OmenServer Coach → **Détails** → **Options de
l'extension** (ou le bouton « Options » dans l'en-tête du panneau).

| Réglage | Rôle |
|---|---|
| **Profil de frais** | `tv_paper`, `kraken_spot`, `kraken_futures`, `yuh`, `swissquote`, `ibkr`, `custom`. **Obligatoire** : tant qu'il est vide, un bandeau le réclame et le ticket refuse d'ouvrir un scalp. Aucun défaut caché. |
| Frais personnalisés | % par côté, utilisé par le profil `custom`. |
| Risque par trade | 1 % par défaut ; sert au calcul de la quantité par `POST /precheck`. |
| Langue | FR / IT / EN (celle d'OmenServer est reprise à la connexion). |
| Mode scalp auto | Bascule en mode scalp quand l'intervalle du graphique est 1, 2, 3 ou 5 minutes. |
| URL de l'Omen | `https://omenserver.org` par défaut, `http://localhost:8000` pour la vérification locale. |
| Token | Collage manuel (voie de secours). |
| Recharger l'extension | Bouton en bas de la page d'options = le ↻ de `chrome://extensions` après une mise à jour des fichiers (extension non empaquetée) ; recharge ensuite l'onglet TradingView. |
| Fermeture auto des pubs | Cochée par défaut. Voir les trois lignes ci-dessous. |

- **Ce qu'elle ferme** : la pub du coin bas gauche du graphique (le toast `#charting-ad`, bouton « Fermer la publicité ») et le pop-up qui propose un plan « sans pub » (`data-dialog-name` de la famille `gopro`/`offer`, ou texte qui parle de publicité), dès qu'ils apparaissent.
- **Ce qu'elle ne touche jamais** : alertes, recherche de symbole, paramètres du graphique, menus, infobulles — un dialogue n'est fermé que s'il parle de pub, et jamais par un bouton d'achat (« Essayer », « Upgrade », « Acheter »).
- **La désactiver** : Options → décocher « Fermer automatiquement les pubs TradingView » ; effet immédiat, sans recharger l'onglet. Le panneau affiche « Pubs fermées : N » en pied quand elle a agi.

**Le profil de frais est celui de l'extension, pas celui du site.** Il part
avec chaque demande de fiche (`GET /brief?fee_profile=…`), donc c'est lui —
et lui seul — qui chiffre l'aller-retour affiché dans la fiche, le coût de la
taille auto, les garde-fous du mode scalp et les scalps enregistrés. Laissé
vide (ou inconnu du serveur), la fiche retombe en silence sur le courtier du
portefeuille OmenServer. Avant, elle répondait **toujours** avec celui du site :
sur UKOIL, « frais A/R ≈ 128.98 CHF » était le barème de Yuh (1,3 % l'A/R) pour
un scalp qui en paie 0,52 % chez Kraken.

## Vérification locale

```bash
# 1. le serveur, dans TON terminal (tu veux les logs et le Ctrl+C)
cd "/Users/massimiliano/omenserver Project/Projet serveur"
venv/bin/python3 -m uvicorn backend.main:app --reload --port 8000

# 2. dans les options de l'extension : URL de l'Omen = http://localhost:8000
# 3. ouvre http://localhost:8000, connecte-toi, clique « Connecter l'extension coach »
# 4. ouvre un graphique TradingView : le panneau parle au serveur local
```

Les deux origines (`omenserver.org` et `localhost:8000`) sont déjà dans
`host_permissions` : rien d'autre à régler.

## Tests

```bash
cd "/Users/massimiliano/omenserver Project/Projet serveur"
node --test "tools/tv-coach-extension/tests/*.test.js"
```

Node 22. Le motif entre guillemets est volontaire : sur cette machine,
`node --test <dossier>/` essaie de charger le dossier comme un module et
échoue ; le motif de fichiers, lui, fonctionne (`node --test` sans argument,
lancé depuis ce dossier, marche aussi).

Ce qui est couvert : la table des symboles (miroir du serveur), les alertes
(hystérésis, one-shot), la parité des trois langues, le manifeste (JSON,
`world: "MAIN"`, permissions, fichiers cités présents), les commandes de
dessin, les barres/garde-fous/ledger du mode scalp, la taille automatique d'un
scalp (le cas vécu du 11/09, chiffres à l'appui), et un test de fumée qui
CHARGE vraiment `content.js` et `bridge.js` avec un DOM bouchon — sans objet
`chrome` : la voie dégradée doit tenir debout toute seule.

## Les fichiers

| Fichier | Rôle |
|---|---|
| `manifest.json` | MV3. `bridge.js` en `world: "MAIN"`, le panneau en monde isolé, `content-omen.js` sur OmenServer. |
| `bridge.js` | Monde MAIN : lit `TradingViewApi` (symbole, intervalle, prix du titre, bid/ask des pastilles), exécute les commandes de dessin, renvoie les déplacements de lignes. Ne voit ni token ni réseau. |
| `content.js` | Le panneau `omen-coach` en shadow DOM : état, rendu, alertes live, ticket, ledger, garde-fous, file de scalps. |
| `sw.js` | Service worker : token, appels HTTP, WebSocket `/ws/paper` (reconnexion 1→30 s après une coupure ; jeton refusé : une tentative toutes les 5 min, immédiate dès qu'il change), WebSocket Binance en mode scalp BTC, notifications. |
| `content-omen.js` | Le bouton « Connecter l'extension coach » sur omenserver.org. |
| `lib/symbols.js` | `BATS:AAPL → AAPL`, `SIX:NESN → NESN.SW`, `BINANCE:BTCUSDT.P → BTC-USD`, inconnu → `null`. Miroir de `brief.tv_to_yahoo`. |
| `lib/alerts.js` | Franchissement avec hystérésis 0,05 %, one-shot. |
| `lib/i18n.js` | FR / IT / EN, clés à parité stricte. |
| `lib/api.js` | Appels via le service worker + relève des travaux détachés (`{"job": id}` puis `GET /job/{id}` toutes les 3 s). |
| `lib/draw.js` | Construit les commandes de dessin (niveaux, paris du coach, repères de scalp). Tout texte posé commence par `⌂ coach`. |
| `lib/bars.js`, `lib/guards.js`, `lib/ledger.js` | Barres 1 min / ATR, garde-fous du scalp, ledger P&L (lot `ext-scalp`). |
| `lib/price_axis.js` | L'ordonnée d'un Alt+clic → un prix (interpolation linéaire), l'arrondi d'affichage, le choix `above`/`below`. |
| `lib/watchlist.js` | Le plan d'import « watchlist TV → favoris Omen » : à créer / déjà suivis / inconnus, plafonné à 30. |
| `lib/note.js` | La note rapide : nettoyage, coupe à 500 caractères, charge utile de `POST /ideas/note`. |
| `lib/idle.js` | Le minuteur du bilan automatique (20 min sans scalp), muet jusqu'au lendemain après un 429. |
| `lib/sizing.js` | La taille automatique d'un scalp : risque × équité / distance de stop, **plafonnée par le capital**. |
| `lib/outage.js` | Machine à états « Omen injoignable » : `ok → suspect → down`, bandeau au 2ᵉ échec de suite seulement, ré-essai à 6 s puis toutes les 15 s. |
| `panel.css` | Tokens Ion (sombre) et Givre (clair), `prefers-color-scheme`, 320 px, 70 vh, chiffres tabulaires. |

## Les quatre gestes du panneau

| Geste | Ce qui se passe |
|---|---|
| **Alt+clic sur le graphique** | Le pont mesure le pane et l'échelle affichée, le panneau en tire un prix et propose une alerte : niveau **éditable**, condition (« Au-dessus » / « En dessous ») choisie selon le cours live, bouton « Créer » → `POST /alerts`. Aucun dessin n'est nécessaire : ça marche même sans être connecté à TradingView. **L'échelle logarithmique n'est pas gérée en v1** — le prix proposé s'écarte alors du niveau cliqué, d'où le champ éditable. |
| **Importer la watchlist** | Section « Watchlist » : le pont lit les symboles du panneau de droite, le panneau les traduit en symboles Yahoo, saute ceux qui sont déjà en favoris, ignore les inconnus (nommés dans le récapitulatif) et poste les autres un par un, **30 au maximum**. Un sens unique : TradingView → Omen. |
| **Note rapide** | Deux lignes dans la section « Le coach », 500 caractères, `Ctrl`/`Cmd`+`Entrée` pour envoyer → `POST /ideas/note`. |
| **Bilan automatique** | En mode scalp, 20 minutes après le **dernier scalp fermé** : `POST /scalps/review` (travail détaché, comme le bouton « Bilan de session »), réponse affichée dans le panneau + notification navigateur. Le serveur plafonne à trois bilans par jour : un 429 fait taire le minuteur jusqu'au lendemain, sans réessai. |

## Taille d'un scalp

En mode scalp il n'y a le plus souvent **pas de ticket**, donc pas de quantité
calculée par le serveur. Le panneau la calcule lui-même (`lib/sizing.js`) et
**l'affiche avant le clic**, avec son coût :

> `Taille auto : 0.1593 ≈ 9999 CHF · frais A/R ≈ 52.00 CHF`

La règle, deux bornes et la plus petite gagne :

- **le risque** — `risk_pct × équité / distance de stop` (le risque est celui
  des options, 1 % par défaut ; l'équité vient de la fiche) ;
- **le capital** — l'exposition ne dépasse **jamais** l'équité du portefeuille
  papier : c'est du comptant, il n'y a pas de levier.

La **distance de stop est implicite** (un scalp n'a pas de stop saisi) : `2 ×
ATR 1 min`, avec un plancher à 0,15 % du prix ; sans ATR du tout, 0,3 % du prix.
La quantité est **arrondie par le bas** — quatre décimales pour une crypto,
l'entier pour le reste. Si même le lot minimal dépasse le capital, le panneau
affiche « Capital insuffisant pour une unité à ce prix » et **refuse le scalp**.

Tout repli **sous-dimensionne** : un taux de change manquant vaut 1, donc un
titre en dollars est compté plus cher qu'il ne l'est et on achète moins. Ce
taux (`quote.fx_to_chf`) vient de la fiche ; quand le serveur ne l'a pas, il le
dit dans `degraded` au lieu de l'inventer.

Le **remplissage** suit la même logique de précision : ouvrir et fermer un
scalp se fait au bid/ask réel (`fillPrice`) — achat au BUY, vente au SELL —
jamais au dernier échange, dont l'écart est un coût et non un détail ; seuls
les échantillons 1 Hz du suivi (MAE/MFE) restent au dernier échange.

> Pourquoi c'est écrit noir sur blanc : le 11/09, faute de ticket, le panneau
> ouvrait « 1 » — soit **un bitcoin**, 62 770 CHF d'exposition sur un compte de
> 10 000 CHF, refermé 43 secondes plus tard pour 326 CHF de frais.

## Ce qu'il faut savoir

- **Le dessin exige d'être connecté à TradingView** (un compte gratuit suffit).
  Anonyme, le panneau affiche dès le chargement « connecte-toi à TradingView
  pour le dessin » et n'essaie plus qu'une fois par titre. L'extension n'efface
  QUE les tracés qu'elle a posés.
- **« Dessiner les paris »** ne trace que les paris **ouverts** du coach sur le
  titre affiché. S'il n'en a aucun (ou pas de ticket/position pour les niveaux),
  le panneau le dit au lieu de rester muet.
- **Sélecteurs DOM** : les trois familles (bid/ask, pane du graphique, rangées
  de watchlist) vivent dans trois constantes commentées en tête de `bridge.js`.
  Le pane (`.chart-markup-table.pane`), la watchlist
  (`.widgetbar-widget-watchlist [data-symbol-full]`) et
  `activeChart().getVisiblePriceRange()` ont été **relevés sur la page réelle
  le 09/09** — les autres entrées des constantes sont des replis qui ne
  répondent pas aujourd'hui.
  TradingView refond son interface régulièrement ; leur absence n'est pas une
  erreur — le prix continue d'être lu dans le titre de l'onglet, un Alt+clic
  hors du pane est ignoré, et une watchlist introuvable le dit au lieu
  d'importer au hasard. Tout ça se trace en `console.debug('[omen-coach] …')`.
- **Enveloppe des messages du pont** : `omen`, `nonce`, `to` et `type` sont des
  clés RÉSERVÉES (la charge utile est aplatie dans l'enveloppe). D'où
  `range_from` / `range_to` dans `tv:alt_click` : un champ `to` écraserait le
  destinataire et le message serait jeté en silence.
- **Rien n'est bloquant** : garde-fous et avertissements informent, l'humain
  décide. Le serveur reste autoritaire (il recalcule `precheck` et `scalps`).
- **Omen injoignable** : la dernière fiche reçue reste affichée (horodatée), les
  alertes continuent d'être évaluées, le ticket se verrouille, et un scalp fermé
  part dans une file locale (`chrome.storage.local`) rejouée au prochain succès —
  jamais perdu, jamais dupliqué (`client_id`).
- **Bandeau débounced** (`lib/outage.js`) : un push sur `main` redémarre l'Omen
  quelques secondes (auto-déploiement) — le bandeau n'apparaît qu'au **second**
  appel raté de suite, jamais au premier (un simple redémarrage reste invisible).
  Une fois affiché, l'extension retente toutes les **15 s** (le tout premier
  ré-essai part après **6 s**) jusqu'au retour, sans action de l'utilisateur.
