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
- Il passe en **tout dernier** dans `newswatch.run_once`, après la convergence et la
  traduction. La convergence peut passer un vrai ordre du coach : placées avant elle, les
  lectures du jumeau retarderaient cet ordre de quelques secondes, donc changeraient son prix.
- Il ne démarre que si le cycle a duré 150 secondes au plus (un cycle part toutes les 300
  secondes, en un seul exemplaire). Sinon il attend le suivant, et rien n'est perdu.
- `twin` n'est importé qu'à deux endroits : le cycle de veille et la route `GET /coach-trader`.
- Un fichier du jumeau abîmé ne cache que sa carte. Un bloc que JSON strict ne sait pas
  écrire (un `NaN`) part à `null` ; le reste de la page arrive normalement.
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
  échéance `thesis_deadline`. `reconstructed` = ouverte avant `state.started_at`, ou vue
  pour la première fois plus de 3 heures après son ouverture (un renfort a pu s'y fondre).
- **Renfort** : la quantité totale (détenue + clôturée) a augmenté depuis la dernière
  photo (`seen`). Prix du lot ajouté déduit du prix moyen ; stop = `stop_loss` du moment ;
  date = celle du passage. Le livre ne garde pas la date d'un renfort. Un lot découvert plus
  de 3 heures après le dernier passage (`updated_at`), ou dans une ligne déjà close, porte
  donc `guessed` : sa date et son stop sont une déduction, et la ligne sort du verdict.
- **Échéance absente** : `opened_at + horizon_days` ; à défaut `opened_at +
  DEFAULT_HORIZON_D`, marquée `deadline_assumed`.
- **Ligne disparue du livre** (compte remis à zéro) → retirée du jumeau.
- **Sortie réelle déjà mécanique** : ligne entièrement close dont la dernière sortie est
  `deadline`, ou `stop` avec `final_stop` égal au stop du lot. Le coach n'a rien changé :
  le lot sort au même prix, à la même heure, au même taux (`mirrored`). L'écart d'un
  trade auquel le coach n'a pas touché vaut donc exactement 0, sans bruit de mesure.
- **Une sortie au stop qu'un renfort ne copie pas** : son stop n'est pas celui du premier
  lot. Il a déplacé le stop de toute la ligne, et le vrai moteur compare ce stop aux bougies
  du jour, même d'avant le renfort (piège 81c a) : la vente peut venir d'un cours que ce lot
  n'a pas connu. Il se rejoue depuis sa propre entrée. Un lot `guessed` garde la copie : sa
  date est inconnue, le rejouer n'aurait pas de sens.
- **Ligne abîmée dans le fichier** (champ absent, drapeau qui n'est pas un booléen, nombre
  illisible ou de plus de mille milliards) → oubliée, puis recréée depuis le vrai livre. La
  carte guérit donc toute seule, au lieu de rester masquée.

## 5. Faire vivre un lot divergent — `advance(...)` (PUR)

Un lot **suit** le réel (aucun téléchargement) tant que la ligne réelle est ouverte, que
son stop est au moins aussi serré que celui du lot, et que l'échéance n'est pas passée :
le stop de départ ne peut pas avoir sauté si un stop plus serré tient encore.

Dès qu'il diverge, il est rejoué sur les bougies depuis son entrée, puis au fil de l'eau :

1. bougies strictement postérieures à l'entrée (même règle que `run_tick`) ;
2. ouverture à plus de 1,4 fois le dernier cours connu, dans un sens ou dans l'autre → le
   lot n'est plus mesuré (`split`), rien d'autre n'est testé ;
3. première bougie ouverte à l'échéance ou après → sortie à son **ouverture** (`deadline`) ;
4. sinon `fills.check_protective_stops` : stop touché → sortie au stop, ou à l'ouverture si
   la bougie a sauté par-dessus (`stop`) ;
5. sinon le lot reste ouvert, son dernier cours est gardé (`mark`).

`checked_until` n'avance que sur une bougie TERMINÉE, et `checked_price` garde sa clôture.
Après une coupure, la plage demandée à Yahoo remonte jusqu'à la dernière bougie lue : aucun
stop n'est perdu. Jour férié ou week-end : pas de bougie nouvelle, donc rien ne se passe.

**Saut de cours** : après une division d'actions 10 pour 1, Yahoo réécrit tout le passé à la
nouvelle échelle, ou le cours tombe d'un coup. Le jumeau « sauterait » son stop à un dixième
du prix : 1 350 CHF d'écart fictif sur 1 500. Le dernier cours connu est la clôture de la
dernière bougie finie déjà lue, à défaut le prix d'entrée, puis la clôture de la bougie
précédente. Un lot `split` se relit toutes les 6 heures : une vraie division redonne le même
résultat, un cours aberrant que Yahoo corrige se répare tout seul.

**Résultat** : formule exacte de `paper_router._close_leg` (taux de change de la sortie sur
les deux jambes, frais de l'aller et du retour). Un test compare les deux moteurs.

**Taux illisible le jour de la sortie** : le lot garde le taux de l'entrée EN ATTENDANT
(`fx_assumed`), et la ligne reste hors du verdict. Il redemande celui de son jour de sortie
toutes les 6 heures, toujours après les titres à lire ; dès qu'il l'a, son résultat est
recalculé.

**Titre sans cours** (radié ou suspendu) : plus de 10 jours après l'échéance ET après huit
lectures de suite qui n'ont rien appris, le lot sort à son dernier cours connu (raison
`deadline`, drapeau `last_price`). Dix jours, c'est plus long que toute fermeture de Bourse.
Huit lectures, c'est pour qu'une panne passagère de Yahoo ou un passage joué avec une horloge
fausse ne ferme rien. Si le vrai compte sort ensuite à l'échéance, sa sortie remplace ce
dernier cours. Un lot qui n'a jamais eu de cours reste `unmeasured`.

**Réseau** : 4 titres au plus par passage, chacun relu au plus une fois par heure (6 heures
marché fermé). Le rejeu repart de la dernière bougie lue : une lecture par heure ne perd
aucun stop. La reconstitution se fait donc toute seule, en moins d'une heure. Un titre
commencé finit sa seconde fenêtre même si les 4 sont épuisés.

**Deux lignes du même titre** partagent une lecture seulement si la même fenêtre et la même
bougie leur vont. Sinon elles sont lues à part : une ligne de 40 jours imposerait ses bougies
d'une heure à celle de la semaine, et un stop touché dans l'heure de l'entrée disparaîtrait.
En régime normal toutes les lignes d'un titre sont à jour, donc une seule lecture suffit.

**Durée bornée** : `newswatch.run_once` ne tourne qu'en un exemplaire. Un passage de plus de
5 minutes ferait sauter le tick suivant du vrai compte. Dès qu'un téléchargement échoue, le
passage n'en lance plus d'autre (le titre fautif attend son intervalle normal), et rien
n'est téléchargé au-delà de 30 secondes. Un titre que le temps arrête entre ses deux fenêtres
est noté « essayé » : il attend son tour, au lieu de repasser premier à chaque cycle et de
bloquer les autres. Un essai daté du futur (un passage joué avec une horloge en avance) compte
comme jamais fait : le lot ne serait sinon plus relu avant cette date.

**Le fichier** est réécrit quand son contenu change, et au moins une fois par heure. La date
du dernier passage (`updated_at`) reste ainsi fraîche : c'est elle qui dit si un renfort est
vu à temps, et si le jumeau tourne encore.

**Taux de change** : lus dans les bougies journalières de la paire, jamais par
`quotes.fx_to_chf`. Cette fonction remplit un cache partagé avec le vrai compte : le jumeau
pourrait alors changer le taux d'une exécution réelle.

## 6. Ce qu'on affiche — `view(...)` (PUR)

- `total` : toutes les lignes mesurées, latent compris.
- `matured` : lignes closes des deux côtés, **finies depuis 5 jours**, et où rien n'est
  supposé. Une ligne est finie à la plus tardive de ses échéances et de ses sorties réelles.
  Les 5 jours (`WAIT_ALL_S`, plus que Pâques ou Noël) sont les mêmes pour toutes, quoi qu'ait
  fait le jumeau. Sans eux, un jumeau stoppé tôt (une perte) compterait dès l'échéance, et un
  jumeau encore ouvert seulement à la séance suivante : tout un week-end, seuls les perdants
  compteraient.
- `by_intervention` : `matured` rangé selon ce que le coach a fait (stop resserré, objectif,
  sortie décidée…). `none` = le jumeau a copié TOUTES les sorties, l'écart vaut 0. Une sortie
  conforme qu'un lot n'a pas pu copier est `mixed` : un renfort avait éloigné le stop de la
  ligne, et ce lot était parti seul sur le sien. L'écart est l'œuvre du coach.
- Une ligne `unmeasured` est hors des totaux et comptée à part : sans aucune bougie
  (`why` = `no_data`, `n_unmeasured`), ou dont le cours a sauté (`split`, `n_split`). Une
  absence de données n'est pas un résultat (piège #77).
- `behind` : aucun passage écrit depuis plus de 3 heures, ou jamais. Un cycle de veille
  toujours trop long arrêterait le jumeau sans un bruit.

**Les approximations.** `approx_why` liste ce que le résultat du jumeau suppose, dans cet
ordre ; `approx` dit s'il y en a au moins une. Une telle ligne n'entre jamais dans `matured`,
donc ni dans `by_intervention`, ni dans le verdict. Elle reste dans `total` et `rows`.

| Raison | Ce qui est supposé |
|---|---|
| `deadline` | un lot non copié a une échéance supposée (les 20 jours par défaut) |
| `old_price` | jumeau ouvert dont le cours manque ou a plus de 4 jours, ou sorti à son dernier cours connu |
| `fx` | un lot non copié est converti au taux de l'entrée, faute de mieux |
| `late` | un renfort vu trop tard, même si le lot est copié |
| `both` | objectif et stop en concurrence |

Une échéance supposée tient une ligne hors de `matured` même quand sa sortie est copiée.
`both` : le vrai moteur exécute les objectifs avant de regarder les stops, le jumeau garde le
stop. Quand le même mouvement touche les deux, l'un encaisse un gain et l'autre une perte, et
rien ne dit lequel fut le premier. Si le coach avait DESSERRÉ son stop, le réel n'aurait pas
sauté : l'écart est bien son choix, la ligne compte.

**Le verdict** ne porte que sur les lignes de `matured` où le coach est **intervenu**. Un
trade qu'il n'a pas touché vaut 0 par construction : 26 zéros et 4 gains égaux donnaient « le
coach fait mieux ». Une intervention sans effet (écart 0), elle, compte.

- Il se rend à des **paliers fixés d'avance** : 30, 60, 120, 240… trades, sans fin. Entre deux
  paliers rien ne bouge, même après un trade énorme.
- Au palier `n`, l'intervalle de l'écart moyen porte sur les `n` PREMIERS trades. Son risque
  d'erreur est de 1 % au premier palier, puis divisé par deux à chaque fois : 2 % en tout.
- `too_few` sous 30, puis `unclear` / `active_better` / `twin_better` selon que l'intervalle
  du dernier palier contient 0.
- L'ordre est celui des fins de trade (la définition plus haut), puis l'identifiant : rien n'y
  dépend du jumeau. Une ligne réglée en retard (taux arrivé plus tard, titre radié) prend sa
  place à son rang.
- `judged` : `n` trades jugés à ce jour, `next` le prochain palier, `look` le dernier rendu
  (`at` = le jour où son dernier trade a compté).

Pourquoi des paliers : sans aucun avantage réel, un intervalle à 95 % relu à chaque trade
désigne un gagnant au moins une fois entre 30 et 120 trades dans 22 % des cas (3 000 comptes
simulés, trades indépendants). Avec cette règle : 2 % sur 240 trades. Un test mesure les deux
à chaque passage de la suite.

## 7. Limites assumées

- Le jumeau n'est pas un compte : aucune contrainte de trésorerie. Il garde ses lignes plus
  longtemps, donc il est plus exposé ; la durée moyenne de détention est affichée à côté.
- Une ligne reconstituée est rejouée en bougies d'une heure au-delà de 29 jours : le reste de
  l'heure d'entrée n'est pas vu.
- Un renfort antérieur à la première observation est fondu dans le prix moyen de la ligne.
- Les 2 % supposent des trades indépendants. Des lignes ouvertes la même semaine bougent
  ensemble : par grappes de trois, corrélées à 0,3, le même calcul donne 7 % (38 % avec
  l'ancienne lecture). Un premier verdict à 30 trades reste donc un indice, pas une preuve.
- Les défauts connus du vrai moteur (piège 81c) ne touchent que le réel, donc le coach. Le plus
  fréquent compare un stop resserré aux cours du matin : sur 180 lignes simulées, 6 % sont
  vendues à tort, soit 0,6 CHF de moins par trade en moyenne (± 0,4). Il ne fait pas un verdict.
- `both` n'écarte que des écarts favorables au coach (un objectif encaissé contre un stop) : c'est
  prudent, pas neutre. Ces lignes restent dans le total et à l'écran.
- Un objectif PARTIEL puis le stop de départ dans la même bougie : le jumeau copie la sortie au
  stop, donc la ligne n'est pas `both` et compte, alors que l'ordre des deux est inconnu.
- Le seuil de 1,4 arrête une division 3 pour 2 et laisse passer un krach de 28 % en une
  bougie. Une division plus petite ou une scission passe inaperçue ; un vrai saut de plus de
  28 % sort aussi du verdict.
- Une division pendant que le VRAI compte détient encore le titre fausse le réel lui-même : il
  ne les connaît pas. Si le jumeau est déjà sorti, l'écart de cette ligne ne veut rien dire.
- Le serveur dort de 1 h à 6 h, plus que les 3 heures tolérées : un renfort fait dans le tout
  premier cycle du matin est noté `late`, alors qu'il est vu aussitôt. Rare, et prudent.
- Un verdict peut changer sans trade nouveau si une ligne en retard prend sa place parmi les
  `n` premiers.
