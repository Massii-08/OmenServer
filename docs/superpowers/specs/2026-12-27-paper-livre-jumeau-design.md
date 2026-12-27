# Livre jumeau mécanique — spécification (27/12/2026)

Accord de Massii : 27/12/2026 (la piste attendait depuis l'audit du 11/11).

## 1. La question

**La gestion active du coach ajoute-t-elle de la valeur, ou en retire-t-elle ?**

Pour chaque entrée réelle du coach, on tient un double virtuel géré par la règle la
plus simple qui soit : même entrée, même taille, mêmes frais, **stop de départ jamais
déplacé, sortie au stop ou à l'échéance**. Pas d'objectif, pas de sortie décidée, pas
de resserrement. L'écart `réel − jumeau` est ce que la gestion a apporté.

Mesure qui a motivé le lot (audit du 11/11, 11 entrées) : +872 CHF pour le jumeau,
+190 CHF pour le réel.

## 2. Ce que le jumeau n'a PAS le droit de faire

Il n'influence jamais le vrai compte : ni ordre, ni trésorerie, ni taille, ni prompt.

- Il **lit** `coach.json` depuis le disque, il ne reçoit jamais l'objet `Portfolio` du tick.
- Il n'écrit qu'un fichier à lui, `data/paper_trading/coach.twin.json` (radical à point :
  jamais pris pour un compte, sauvegardé la nuit avec le reste du dossier).
- Il tourne en **dernier volet** de `coach_trader.maybe_run`, après le tick, la photo, la
  passe et le gardien : une lenteur ou une panne du jumeau ne retarde ni ne casse rien.
- `twin` n'est importé qu'à deux endroits : ce volet et la route `GET /coach-trader`.
- Aucun appel à l'IA. Interrupteur : `twin.TWIN_BOOK`.

## 3. Le vocabulaire

- **Ligne** : une position réelle de son ouverture à zéro titre. Identité
  `SYMBOLE|sens|opened_at` (`Trade.entry_at` vaut `Position.opened_at`).
- **Lot** : une entrée réelle. Une ligne a un lot à l'ouverture, plus un par renfort.
- **Réel d'une ligne** : somme des `pnl_chf` de ses `trades`, plus le latent du reste ouvert.
- **Jumeau d'une ligne** : somme de ses lots.
- Une sortie PARTIELLE du réel ne touche pas le jumeau : il garde toute sa taille.

## 4. Observer le vrai livre — `observe(state, book, now_iso)` (PUR)

Le jumeau se déduit du portefeuille lui-même : `positions` et `trades` portent tout ce
qu'il faut. Le même code sert donc au direct, au redémarrage et à la reconstitution du
passé.

- **Ligne inconnue** → créée avec un lot : quantité totale (détenue + déjà clôturée),
  prix moyen, `initial_stop` (repli `stop_loss` ; `planned_stop` pour un trade clos),
  échéance `thesis_deadline`. `reconstructed` = ouverte avant `state.started_at`.
- **Renfort** : la quantité totale (détenue + clôturée) a augmenté depuis la dernière
  photo (`seen`). Prix du lot ajouté déduit du prix moyen ; stop = `stop_loss` du moment.
- **Échéance absente** : `opened_at + horizon_days` ; à défaut `opened_at +
  DEFAULT_HORIZON_D`, marquée `deadline_assumed`.
- **Ligne disparue du livre** (compte remis à zéro) → retirée du jumeau.
- **Sortie réelle déjà mécanique** : ligne entièrement close dont la dernière sortie est
  `deadline`, ou `stop` avec `final_stop` égal au stop du lot. Le coach n'a rien changé :
  le lot sort au même prix, à la même heure, au même taux (`mirrored`). L'écart d'un
  trade auquel le coach n'a pas touché vaut donc exactement 0, sans bruit de mesure.

## 5. Faire vivre un lot divergent — `advance(...)` (PUR)

Un lot **suit** le réel (aucun téléchargement) tant que la ligne réelle est ouverte, que
son stop est au moins aussi serré que celui du lot, et que l'échéance n'est pas passée :
le stop de départ ne peut pas avoir sauté si un stop plus serré tient encore.

Dès qu'il diverge, il est rejoué sur les bougies depuis son entrée, puis au fil de l'eau :

1. bougies strictement postérieures à l'entrée (même règle que `run_tick`) ;
2. première bougie ouverte à l'échéance ou après → sortie à son **ouverture** (`deadline`) ;
3. sinon `fills.check_protective_stops` : stop touché → sortie au stop, ou à l'ouverture si
   la bougie a sauté par-dessus (`stop`) ;
4. sinon le lot reste ouvert, son dernier cours est gardé (`mark`).

`checked_until` n'avance que sur une bougie TERMINÉE. Après une coupure, la plage demandée
à Yahoo remonte jusqu'à la dernière bougie lue : aucun stop n'est perdu. Jour férié ou
week-end : pas de bougie nouvelle, donc rien ne se passe.

**Résultat** : formule exacte de `paper_router._close_leg` (taux de change de la sortie sur
les deux jambes, frais de l'aller et du retour). Un test compare les deux moteurs.

**Réseau** : 4 titres au plus par passage, chacun relu au plus une fois par heure (6 heures
marché fermé). Le rejeu repart de la dernière bougie lue : une lecture par heure ne perd
aucun stop. La reconstitution se fait donc toute seule, en moins d'une heure.

**Durée bornée** : `newswatch.run_once` ne tourne qu'en un exemplaire. Un passage de plus de
5 minutes ferait sauter le tick suivant du vrai compte. Dès qu'un téléchargement échoue, le
passage n'en lance plus d'autre (le titre fautif attend son intervalle normal), et rien
n'est téléchargé au-delà de 30 secondes.

**Taux de change** : lus dans les bougies journalières de la paire, jamais par
`quotes.fx_to_chf`. Cette fonction remplit un cache partagé avec le vrai compte : le jumeau
pourrait alors changer le taux d'une exécution réelle.

## 6. Ce qu'on affiche — `view(...)` (PUR)

- `total` : toutes les lignes, latent compris. `matured` : lignes closes des deux côtés
  **et dont l'échéance est passée** ; c'est le seul groupe qui sert au verdict. Sans cette
  condition, les jumeaux stoppés tôt (des pertes) entreraient dans le compte avant les
  jumeaux gagnants, qui attendent leur échéance : le verdict pencherait contre le jumeau.
- Écart moyen par trade avec son intervalle à 95 %, et un `verdict` : `too_few` sous 30
  trades, puis `unclear` / `active_better` / `twin_better` selon que l'intervalle contient 0.
- `by_intervention` : où la gestion gagne ou perd (stop resserré, objectif, sortie décidée…).
- Une ligne sans aucune bougie est `unmeasured` : hors des totaux, comptée à part. Une
  absence de données n'est pas un résultat (piège #77).

## 7. Limites assumées

- Le jumeau n'est pas un compte : aucune contrainte de trésorerie. Il garde ses lignes plus
  longtemps, donc il est plus exposé ; la durée moyenne de détention est affichée à côté.
- Une ligne reconstituée est rejouée en bougies d'une heure au-delà de 29 jours : le reste de
  l'heure d'entrée n'est pas vu.
- Un renfort antérieur à la première observation est fondu dans le prix moyen de la ligne.
