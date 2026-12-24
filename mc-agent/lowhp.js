'use strict';
// ─── PV CRITIQUES : RÉCUPÉRER AVANT DE CRAFTER (22/10) ──────────────────────────────────────────
// 0990f4c (veille 21/10) a fait refuser tout craft à PV critiques (≤ 6, homewarp.IMMINENT_HP) :
// `_craftDepth > 0` coupe l'aura/équipement pendant la fenêtre de craft (et cette fenêtre comprend
// la marche vers une table), donc crafter pendant un combat à 4,33 PV désarmait le bot — NethBot3 en
// est mort ~500 ms après. L'intention est juste ; le défaut était ce qui venait APRÈS le refus :
// `{ok:false, reason:'low_hp_skip'}` remontait au planner comme un échec ordinaire, il relançait le
// même but en boucle (NethBot1 `furnace` ×12, NethBot3 `crafting_table` ×16 en 10 min, 4 échecs en
// 300 ms → stall), et le bot restait planté à ~3,6-5,3 PV qui ne remontaient jamais (food 13-14 :
// sous 18, pas de régénération vanilla) jusqu'à sa mort.
// Un joueur à deux cœurs ne réessaie pas son craft : il mange, va chercher à manger si la faim lui
// coupe la régénération, se mure si un monstre est collé, sinon il attend que ça remonte.
//
// `lowHpStep` est la décision PURE d'un pas de récupération ; elle sert aussi de GARDE au craft
// (craftSmart refuse tant qu'elle ne rend pas 'ok' ou 'proceed').
const { IMMINENT_HP } = require('./homewarp');
const { REGEN_FOOD } = require('./reflexes');

const LOWHP_THREAT_RADIUS = 16;        // un hostile en vue : il peut revenir pendant le craft
const LOWHP_SEAL_RADIUS = 8;           // assez près pour se murer plutôt qu'attendre à découvert
const LOWHP_UNDERGROUND_SEAL_DIST = 3; // sous terre : seulement un hostile COLLÉ (urgence réelle)
const LOWHP_RECOVERY_BUDGET_MS = 60000;   // une récupération rend la main au planner au bout d'1 min
const LOWHP_FOOD_RUN_TTL_MS = 5 * 60000;  // une sortie nourriture tentée vaut pour 5 min
const LOWHP_HIDDEN_DIST = 4;           // derrière la roche, un hostile ne compte que tout près
const LOWHP_CONTACT_DIST = 5;          // il frappe dans la seconde : la défense d'abord
const LOWHP_CONTACT_WAIT_MS = 4000;    // …quatre secondes au plus quand attendre ne rend aucun PV
const LOWHP_MAX_EAT_FAILS = 3;         // eat_failed répété → on cesse d'essayer (pas de spin)

function isCritical(health) {
  return typeof health === 'number' && !Number.isNaN(health) && health <= IMMINENT_HP;
}

/**
 * Un pas de récupération. Entrées (toutes optionnelles, rien ne lève) :
 *   health, food (0-20, null = inconnu), hasFood (nourriture en poche), eatFails,
 *   threatDist (distance du plus proche hostile, null = aucun), sealed (déjà muré dans cet épisode),
 *   foodRunTriedRecently.
 * Rend :
 *   'ok'      PV au-dessus du seuil critique : rien à récupérer, le craft peut partir ;
 *   'seal'    hostile à ≤ 8 blocs et pas encore muré (passe AVANT 'eat' depuis le 24/10) ;
 *   'eat'     de quoi manger et la faim coupe (ou coupera) la régénération ;
 *   'wait'    hostile en vue (≤ 16) OU régénération en cours (food ≥ 18) : rester immobile ;
 *   'food_run' rien à manger, pas de régénération : lancer la sortie nourriture bornée ;
 *   'proceed' rien à manger, sortie déjà tentée : attendre ne rendra AUCUN PV — la main est rendue.
 */
function lowHpStep(s = {}) {
  // `targetHp` (24/10) : seuil d'un skill PLUS exigeant que le critique (caveHunt refuse blessé, `low_hp`) —
  // on récupère jusqu'à lui, pas seulement jusqu'à 6.
  const target = typeof s.targetHp === 'number' && Number.isFinite(s.targetHp) ? s.targetHp : null;
  if (target != null ? !(typeof s.health === 'number' && s.health < target) : !isCritical(s.health)) return 'ok';
  const food = typeof s.food === 'number' ? s.food : null;
  const regen = food != null && food > REGEN_FOOD;
  const threat = typeof s.threatDist === 'number' && Number.isFinite(s.threatDist) ? s.threatDist : null;
  // RIEN NE PEUT REVENIR (23/12, escp1/NethBot2 : 44 récupérations `no_regen` de 15 s et plus en 10 min, un plastron à livrer
  // en main, puis mort de faim) : sous 18 de faim et sans rien à manger, ni l'attente ni un mur ne rendent de PV. Quel que
  // soit le seuil demandé, on cherche à manger une fois, puis on rend la main.
  const canEat = !!s.hasFood && (s.eatFails || 0) < LOWHP_MAX_EAT_FAILS;
  if (food != null && !regen && !canEat) {
    if (threat != null && threat <= LOWHP_CONTACT_DIST && (Number(s.waitedMs) || 0) < LOWHP_CONTACT_WAIT_MS) return 'wait';
    return s.foodRunTriedRecently ? 'proceed' : 'food_run';
  }
  // 24/10 : se murer AVANT de manger quand un hostile est collé — une bouchée rengaine l'arme 1,6 s et
  // le coup suivant tombe pendant le repas (« reculer/se murer d'abord »). Muré, on mange.
  // SOUS TERRE (Massii 25/10 : « s'ils passent leur temps sous terre à miner, pas besoin de se faire un
  // couvert ») : pas de mur sauf URGENCE RÉELLE — hostile collé (≤ 3 blocs) ET PV critiques (≤ 6). Sinon
  // il mange / attend en se défendant (l'aura), comme tout le reste du minage.
  const sealOk = !s.underground || (isCritical(s.health) && threat != null && threat <= LOWHP_UNDERGROUND_SEAL_DIST);
  if (threat != null && threat <= LOWHP_SEAL_RADIUS && !s.sealed && sealOk) return 'seal';
  if (canEat && !regen) return 'eat';
  if (threat != null && threat <= LOWHP_THREAT_RADIUS) return 'wait';
  if (regen) return 'wait';
  if (!s.foodRunTriedRecently) return 'food_run';
  return 'proceed';
}

/**
 * La raison d'échec d'un skill est-elle un craft refusé à PV critiques ? (24/10) Les skills qui
 * enchaînent plusieurs crafts remontent la raison PRÉFIXÉE (`gift_batch_craft:low_hp_skip`) : elle
 * échappait au `reason === 'low_hp_skip'` de runSkillWithTelemetry → goal_failed relancé en boucle
 * (NethBot2, ×16 en 10 min à 1,1 PV) au lieu de la récupération.
 */
// 24/10 (NethBot1, `diamond_caves → goal_failed low_hp` ×12 en 10 min) : la garde PV de caveHunt rend la
// raison BRUTE `low_hp` (sous caveIron.CAVE_MIN_HP) — elle échappait aussi à la récupération.
function isLowHpSkip(reason) {
  return typeof reason === 'string' && /(^|:)low_hp(_skip)?$/.test(reason);
}

/** PV à atteindre pour une raison PV donnée : `low_hp` (garde de grotte) → 12 ; `low_hp_skip` → critique (null). */
const LOWHP_CAVE_TARGET = 12;                // qui se soigne se soigne jusque-là (la grotte, elle, s'ouvre dès 10)
function lowHpTargetFor(reason) {
  return (typeof reason === 'string' && /(^|:)low_hp$/.test(reason)) ? LOWHP_CAVE_TARGET : null;
}

const CELL_INSIDE_DIST = 0.55;               // plus près que ça : le monstre est DANS la case (1×1) ; derrière la paroi, il est à ≥ 0,6

/**
 * Le craft doit-il être refusé ? (garde de craftSmart)
 * `cellSealed` (23/12, carteC3/NethBot1) : 8 minutes de `night_craft … low_hp_skip` au fond d'un trou fermé, donc
 * pas de pioche, donc pas de descente. La garde protège d'un COMBAT ; dans une case close, il n'y en a pas.
 * 23/12 bis (carteC9/NethBot2, `sticks` ×9 puis `spare_sticks` ×7 à 6 PV) : fabriquer prend 0,1 s, seul un ennemi
 * l'interdit. En vue si les PV peuvent remonter (on récupère d'abord) ; au contact seulement si rien ne reviendra.
 */
function craftBlockedAtLowHp(s) {
  if (!s || !isCritical(s.health)) return false;
  const threat = typeof s.threatDist === 'number' && Number.isFinite(s.threatDist) ? s.threatDist : null;
  if (threat == null || (s.cellSealed === true && threat > CELL_INSIDE_DIST)) return false;
  const hopeless = typeof s.food === 'number' && s.food <= REGEN_FOOD && !s.hasFood;
  return threat <= (hopeless ? LOWHP_CONTACT_DIST : LOWHP_THREAT_RADIUS);
}

// ─── LE TROU DE NUIT NE MARTÈLE PLUS UN CRAFT REFUSÉ (22/10) ─────────────────────────────────────
// Chrono de 61 min : NethBot3, 56 `night_craft torch low_hp_skip` dans son abri — un essai à chaque pas
// de l'attente (≈ 5 s), alors que la garde ne pouvait que refuser tant que les PV ne remontaient pas.
// Une tentative par minute suffit : la garde se relit au pas suivant, et le refus ne coûte rien.
const LOWHP_SKIP_RETRY_MS = 60000;

/** Faut-il NE PAS retenter le craft ce pas-ci ? (refus encore en vigueur, dernier refus < 1 min) (pur) */
function shelterCraftThrottled({ blocked, lastSkipAt, now } = {}) {
  if (!blocked) return false;
  if (typeof lastSkipAt !== 'number' || !(lastSkipAt > 0) || typeof now !== 'number') return false;
  return now - lastSkipAt < LOWHP_SKIP_RETRY_MS && now >= lastSkipAt;
}

module.exports = {
  shelterCraftThrottled, LOWHP_SKIP_RETRY_MS,
  lowHpStep, craftBlockedAtLowHp, CELL_INSIDE_DIST, isCritical, isLowHpSkip, lowHpTargetFor, LOWHP_CAVE_TARGET,
  LOWHP_HIDDEN_DIST, LOWHP_CONTACT_DIST, LOWHP_CONTACT_WAIT_MS,
  LOWHP_THREAT_RADIUS, LOWHP_SEAL_RADIUS, LOWHP_UNDERGROUND_SEAL_DIST, LOWHP_RECOVERY_BUDGET_MS, LOWHP_FOOD_RUN_TTL_MS, LOWHP_MAX_EAT_FAILS,
};
