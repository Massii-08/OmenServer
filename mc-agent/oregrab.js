'use strict';
// « Ramasser le minerai en passant » — Massii 2026-07-26 : « il y a plein de fois où les bots
// passent à côté du fer mais ne le prennent pas ».
//
// La collecte opportuniste n'existait QUE dans branchMine (les minerais que ses propres coups
// exposent). Partout ailleurs — trajet vers la base, descente, sortie de grotte, retour au
// chantier — un bloc de fer à un bloc du nez était ignoré : le planner ne mine que ce qu'il a
// décidé de miner. Un joueur, lui, casse ce qui est à portée de main et continue sa route.
//
// Contrat d'origine : on ne mine QUE ce qui est déjà à portée de bras (aucun déplacement). Il a
// grandi depuis — détour pour un minerai RARE (DETOUR_ORES), quelques pas vers du minerai visible
// (`oreStepPlan` 'walk'), marche vers un item au sol de valeur, approche quand le bloc est derrière
// une paroi — et chacun de ces gestes POSE UN BUT PATHFINDER. Or le pathfinder n'a qu'un but : poser
// le nôtre fait rejeter le `goto` en cours (GoalChanged). Mesure goal_trace (19/10) : le premier
// appelant qui interrompait un trajet du planner était CE timer (sa marche 'walk').
// D'où `grabScope` : pendant une migration, rien ; quand un AUTRE trajet est en cours, portée de bras
// seulement (le détour vers du rare reste permis : il vaut l'interruption) ; sans trajet, tout.
// Décisions pures ici ; le scan, les goto et le dig vivent dans index.js.

// Ce qui vaut un coup de pioche en passant. Pas de pierre/terre : on ne ramasse pas du remblai.
const WANTED_ORES = new Set([
  'iron_ore', 'deepslate_iron_ore',
  'coal_ore', 'deepslate_coal_ore',
  'diamond_ore', 'deepslate_diamond_ore',
  'gold_ore', 'deepslate_gold_ore',
  'redstone_ore', 'deepslate_redstone_ore',
  'lapis_ore', 'deepslate_lapis_ore',
  'emerald_ore', 'deepslate_emerald_ore',
  // CUIVRE RETIRE (mesure 27/07) : 106 `ore_grabbed` de cuivre pour 27 de fer — 78 % des
  // detours servaient un minerai INUTILE aux chaines fer et diamant, que `junkItems` fait
  // jeter juste apres (il n'est dans aucun quota). Miner pour jeter, et saturer l'inventaire
  // au passage (d'ou les makeRoomInPlace a repetition).
  'raw_iron_block', 'ancient_debris',
]);

function isWantedOre(name) {
  return WANTED_ORES.has(String(name || ''));
}

/**
 * L'outil tenu permet-il de RÉCOLTER ce bloc ? PUR.
 * Décisif ici : miner du fer à la pioche de bois casse le bloc et ne donne RIEN. mineflayer expose
 * `block.harvestTools` = { <itemId>: true } quand un outil est requis ; absent ⇒ tout va.
 */
function canHarvest(block, heldItemId) {
  if (!block) return false;
  const need = block.harvestTools;
  if (!need) return true;                         // aucun outil requis
  if (heldItemId == null) return false;
  return !!need[heldItemId] || !!need[String(heldItemId)];
}

/**
 * Faut-il tenter une prise opportuniste maintenant ? PUR.
 * Non pendant un combat, une panique, une noyade, un dig déjà en cours, ou si le bot est occupé
 * par une manœuvre critique — la prise en passant est un bonus, jamais une priorité.
 */
function shouldGrab(s = {}) {
  if (s.busy) return false;
  if (s.digging) return false;
  if (s.inWater) return false;
  if (s.hostilesNear) return false;
  if (typeof s.health === 'number' && s.health <= 8) return false;   // survie d'abord
  return true;
}

// ─── ITEMS AU SOL QUI VALENT UN DÉTOUR ─────────────────────────────────────────────────────────
// Massii, live 26/07 : « si il y a des item qui leur servent (genre diamant) il doivent les
// prendre ». Un minerai miné hors du rayon de ramassage automatique tombe au sol et y restait.
// Liste VOLONTAIREMENT étroite : on se détourne pour ce qui fait avancer la chaîne (minerais,
// lingots, combustible, outils, armure), jamais pour du remblai ou du décor — sinon le bot
// passerait sa vie à ramasser du gravier au lieu de miner.
const VALUABLE_DROPS = new Set([
  'diamond', 'emerald', 'ancient_debris', 'netherite_scrap', 'netherite_ingot',
  'raw_iron', 'iron_ingot', 'raw_gold', 'gold_ingot',   // cuivre exclu : rien ne le consomme
  'coal', 'charcoal', 'redstone', 'lapis_lazuli', 'quartz', 'amethyst_shard',
]);
const _VALUABLE_SUFFIX = ['_pickaxe', '_axe', '_sword', '_shovel', '_helmet', '_chestplate', '_leggings', '_boots'];

/** Cet item au sol vaut-il qu'on se détourne pour le ramasser ? (pur) */
function isValuableDrop(name) {
  if (!name || typeof name !== 'string') return false;
  if (VALUABLE_DROPS.has(name)) return true;
  return _VALUABLE_SUFFIX.some((sfx) => name.endsWith(sfx));   // outils/armure tombés (mort, toss)
}

const DROP_RADIUS = 10;          // blocs : au-delà ce n'est plus « en passant »
const DROP_UNDERFOOT = 1.3;      // plus près, il entre en poche tout seul
const DROP_OTHERS_GAP = 6;       // un objet aux pieds d'un joueur est à lui (minerai cassé, cadeau jeté)

/**
 * L'objet au sol à aller chercher, le plus proche, ou null (pur). Minerais, lingots et gemmes seulement : un outil au sol
 * est souvent un outil usé qu'on vient de jeter. `tried` : un seul essai par objet. `seen(d)` : on ne voit pas à travers la
 * roche. `room(nom)` : la poche peut le prendre.
 */
function dropWorth({ drops, self, others = [], tried, seen = () => true, room = () => true }) {
  const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const ok = (d) => VALUABLE_DROPS.has(d.name) && !tried.has(d.id) && gap(d, self) <= DROP_RADIUS && gap(d, self) > DROP_UNDERFOOT
    && !others.some((o) => gap(o, d) <= Math.max(DROP_OTHERS_GAP, gap(d, self))) && room(d.name) && seen(d);
  return drops.filter(ok).sort((a, b) => gap(a, self) - gap(b, self))[0] || null;
}

// ─── MINERAIS QUI VALENT DE QUITTER SA TÂCHE ───────────────────────────────────────────────────
// Massii, live 26/07 : « neth 4 a reussi a esquiver une cave, alors que dans la cave il y avait un
// diamant ». Le ramassage opportuniste ne mordait qu'à portée de BRAS (4,2 blocs) et `caveHunt`
// n'entre en scène qu'en fin de chaîne : pendant la DESCENTE, un diamant visible à dix blocs était
// simplement ignoré. Liste très courte — seul ce qui est rare justifie d'interrompre le travail ;
// le fer et le charbon restent opportunistes, à portée de bras.
const DETOUR_ORES = new Set([
  'diamond_ore', 'deepslate_diamond_ore',
  'emerald_ore', 'deepslate_emerald_ore',
  'ancient_debris',
]);

/** Ce minerai visible justifie-t-il un détour de quelques blocs ? (pur) */
function isDetourWorthy(name) {
  return !!name && DETOUR_ORES.has(String(name));
}

// ─── DÉTOUR SANS ISSUE (mesure 21/10, NethBot3) ────────────────────────────────────────────────
// 112 `ore_detour` vers le MÊME diamant (d = 12-14 à chaque fois) en 8,7 min de `iron_deep` — 40 % du
// but : le diamant était derrière une paroi que le goto (GoalNear, 25 s) ne franchissait pas, et chaque
// passe (800 ms) relançait le détour, qui volait le pathfinder au branch-mine. Un joueur essaie une
// fois ou deux, puis passe son chemin. Mémoire par position : au DETOUR_MAX_TRIES-ième détour vers la
// même case sans l'avoir minée, la case est ignorée DETOUR_BAN_MS.
const DETOUR_MAX_TRIES = 2;
const DETOUR_BAN_MS = 10 * 60 * 1000;

/** PUR — clé d'une case. */
function detourKey(p) { return p ? `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : ''; }

/** PUR — ce détour est-il encore permis ? memo = { [key]: { tries, at } } (jamais muté ici). */
function detourAllowed(memo, key, now) {
  const m = memo && memo[key];
  if (!m) return true;
  if ((Number(now) || 0) - (Number(m.at) || 0) > DETOUR_BAN_MS) return true;   // l'interdiction a expiré
  return (Number(m.tries) || 0) < DETOUR_MAX_TRIES;
}

/** PUR — note un détour vers `key` ; purge les entrées expirées. Rend un NOUVEL objet. */
function noteDetour(memo, key, now) {
  const t = Number(now) || 0;
  const out = {};
  for (const [k, v] of Object.entries(memo || {})) if (t - (Number(v.at) || 0) <= DETOUR_BAN_MS) out[k] = v;
  const prev = out[key];
  out[key] = { tries: (prev ? Number(prev.tries) || 0 : 0) + 1, at: t };
  return out;
}

// ─── QUELQUES PAS POUR DU MINERAI VISIBLE (Massii, photo à l'appui, 27/07) ─────────────────────
// « Il y a clairement 3 veines de fer et on voit le passage des bots, mais ils n'ont rien pris. »
// Et, correction de Massii : « certains ont encore des pioches mais ils ne creusent pas le fer »
// — donc ce n'était PAS un problème d'outil.
//
// La cause est dans le contrat d'origine de ce module : « on ne mine QUE ce qui est déjà à portée
// de bras (4,2 blocs), aucun déplacement ». Dans une salle creusée, le fer est dans les PAROIS, à
// 5-10 blocs — visible, atteignable en trois pas, et systématiquement ignoré. Un joueur fait les
// trois pas. Le détour existait déjà, mais réservé au diamant (`DETOUR_ORES`) : le fer, qui est
// LE goulot de la chaîne d'armure, en était exclu.
//
// On garde le principe (une ponctuation, pas une priorité) : rayon court, un seul minerai par
// passe, et toutes les gardes de `shouldGrab` inchangées.
const ORE_STEP_MAX = 12;      // portee de marche ET rayon de scan (index.js) : une seule source de verite
const ORE_REACH = 4.2;        // portée de BRAS (minage) : au-delà, le bloc est hors de portée de pioche

// ─── PORTÉE DE MINAGE ≠ PORTÉE DE RAMASSAGE (mesure veille 21/10, NethBot1-3) ───────────────────
// Miner un bloc depuis ORE_REACH (4,2 blocs) le détruit, mais le drop qui apparaît À LA POSITION DU
// BLOC reste hors de portée de ramassage auto d'un item (bien plus courte que la portée de bras) si
// le bot ne s'en approche pas ensuite. Preuve : "coal" n'apparaissait JAMAIS dans l'inventaire des
// 3 ouvriers malgré plusieurs `ore_grabbed` de coal_ore chacun → 0 torche posée de toute la session
// (`no_coal` en boucle) → branchMine creusait dans le noir total → morts répétées par squelette.
// `PICKUP_REACH` est la distance où le ramassage auto est garanti ; en-deçà, miner sans bouger est
// sûr. Au-delà (même dans ORE_REACH), il FAUT s'approcher du drop, sinon il est juste perdu.
const PICKUP_REACH = 1.6;

/**
 * Faut-il faire quelques pas pour ce minerai ? (pur)
 * @returns {'reach'|'walk'|null} — 'reach' = déjà à portée de RAMASSAGE, 'walk' = s'en approcher
 *   (pour pouvoir récupérer le drop, pas seulement le miner), null = laisser.
 */
function oreStepPlan({ name, dist, maxDist = ORE_STEP_MAX, reach = PICKUP_REACH } = {}) {
  if (!isWantedOre(name)) return null;
  if (typeof dist !== 'number' || !Number.isFinite(dist) || dist < 0) return null;
  if (dist <= reach) return 'reach';
  return dist <= maxDist ? 'walk' : null;
}

// ─── NE PAS VOLER LE TRAJET EN COURS (mesure goal_trace, 19/10) ────────────────────────────────
// Le premier appelant qui interrompait un `pathfinder.goto` du planner (explore, migration, branch-
// mine) était `Timeout._onTimeout@index.js:6083` : la marche 'walk' de ce timer. Tout ce qui fait
// MARCHER le bot (walk, drop, approche) pose un but → GoalChanged → le trajet du planner échoue.
//
// Le scan se limite à ce qu'on a le droit de miner : en portée de bras, `ORE_REACH` + 2 suffit
// (findBlocks mesure depuis la position ARRONDIE, oreStepPlan depuis la position EXACTE : < √3 d'écart).
const REACH_SCAN = ORE_REACH + 2;

/**
 * Ce que la prise opportuniste a le DROIT de faire maintenant, vu le trajet en cours. (PUR)
 *
 *   - migration en cours → RIEN (`run:false`) : la migration est EXCLUSIVE — un but posé sous ses
 *     jambes lui volerait le pathfinder, un dig se battrait avec les creusages de la jambe ;
 *   - un AUTRE but pathfinder est posé → minerais déjà à portée de bras SEULEMENT (ni marche, ni
 *     drop, ni approche) ; le DÉTOUR vers un minerai rare (DETOUR_ORES) reste permis — rare, il vaut
 *     l'interruption ;
 *   - aucun autre but → comportement d'avant, inchangé.
 *
 * « Autre » : `ownGoal` est le dernier but posé PAR le ramassage. mineflayer-pathfinder ne remet pas
 * `goal` à null après un NoPath ou un chemin vide — sans cette exception, un minerai inatteignable une
 * seule fois laisserait le timer en portée de bras jusqu'au prochain trajet de quelqu'un d'autre.
 *
 * @param {{migrating?: boolean, goal?: *, ownGoal?: *}} [s] — `goal` = bot.pathfinder.goal
 * @returns {{run: boolean, detour: boolean, walk: boolean, drops: boolean, approach: boolean,
 *            maxDist: number, scan: number}} — `maxDist` à passer à oreStepPlan, `scan` à findBlocks
 */
function grabScope({ migrating = false, goal = null, ownGoal = null, stair = false, rareHunt = false } = {}) {
  if (migrating) {
    return { run: false, detour: false, walk: false, drops: false, approach: false, maxDist: 0, scan: 0 };
  }
  // `rareHunt` (24/10) : la chasse au diamant de grotte (caveHunt) VISE déjà ces minerais rares. Le
  // détour du timer vers le MÊME diamant reposait son but par-dessus celui de l'approche → GoalChanged →
  // `cave_unreachable` en 0,5-3 s (session-601 : 21 des 70 cibles, goal_trace oreGrabGoto 3/3 interrompus).
  // Pendant la chasse : portée de bras seulement, ni détour ni approche — même entre deux jambes (goal null).
  if (rareHunt) {
    return { run: true, detour: false, walk: false, drops: false, approach: false, maxDist: PICKUP_REACH, scan: REACH_SCAN };
  }
  // `stair` (23/10) : une descente en escalier n'a pas de but posé entre deux paliers (dig à la main) —
  // c'est pourtant un trajet en cours : portée de bras seulement, sinon on avorte ses digs.
  const otherTrip = !!stair || (goal != null && goal !== ownGoal);
  if (otherTrip) {
    // maxDist = PICKUP_REACH (pas ORE_REACH) : aucun `walk` n'est permis ici (trajet en cours), donc
    // un minerai à portée de bras mais hors portée de ramassage ne doit PAS être miné (drop perdu) —
    // oreStepPlan doit rendre null, pas 'reach'. Voir PICKUP_REACH ci-dessus.
    // Pas de détour en descente (25/12) : le puits et le pathfinder creusaient en même temps, un coup coupant l'autre.
    return { run: true, detour: !stair, walk: false, drops: false, approach: false, maxDist: PICKUP_REACH, scan: REACH_SCAN };
  }
  return { run: true, detour: true, walk: true, drops: true, approach: true, maxDist: ORE_STEP_MAX, scan: ORE_STEP_MAX };
}

/**
 * Minerai à portée mais hors ligne de vue : peut-on s'en approcher (GoalGetToBlock = un but) ? (PUR)
 * Sans autre trajet, oui ; sinon seulement pour du rare — c'est un détour comme un autre.
 */
function mayApproach(scope, oreName) {
  if (!scope || !scope.run) return false;
  return !!scope.approach || (!!scope.detour && isDetourWorthy(oreName));
}

/**
 * Le dig a-t-il RÉELLEMENT enlevé le minerai ? (PUR)
 * `withTimeout` ne rejette jamais : un dig raté (bot sorti de portée, minage interrompu) rend
 * `{ok:false}` sans exception — l'event `ore_grabbed` tombait quand même. On relit le bloc : il doit
 * être devenu AUTRE CHOSE (air, eau qui a coulé dedans, gravier tombé). Relecture impossible (chunk
 * déchargé) → non : on ne compte pas ce qu'on n'a pas vu.
 */
function oreGone(before, after) {
  if (!before || !after) return false;
  if (before.type != null && after.type != null) return after.type !== before.type;
  return !!before.name && !!after.name && after.name !== before.name;
}

/**
 * Peut-on lancer un dig maintenant ? (PUR) mineflayer n'a qu'UN dig à la fois : `bot.dig` appelle
 * `stopDigging` sur celui en cours, qui rejette « Digging aborted » (23/10, l'escalier de descente).
 */
function mayStartDig(targetDigBlock) { return !targetDigBlock; }

module.exports = {
  mayStartDig,
  WANTED_ORES, isWantedOre, canHarvest, shouldGrab,
  VALUABLE_DROPS, isValuableDrop, dropWorth, DETOUR_ORES, isDetourWorthy,
  oreStepPlan, ORE_STEP_MAX, ORE_REACH, PICKUP_REACH,
  grabScope, mayApproach, REACH_SCAN, oreGone,
  DETOUR_MAX_TRIES, DETOUR_BAN_MS, detourKey, detourAllowed, noteDetour,
};
