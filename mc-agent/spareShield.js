'use strict';
// LE BOUCLIER DE RECHANGE, RÈGLES PURES (25/12). Huit parties de 45 min : 15 bots sur 24 cassent le leur entre 11 et 40 min et aucun ne le refait ;
// 453 des 614 points de vie perdus sous les flèches et les coups le sont sans bouclier au bras. Câblage : goals.diamondChain et index.js.
// `c` = le contexte du planificateur : { inv, offhand, y, tableStanding, furnaceNear }.
const { logBase } = require('./craftPlan');

const WANT = 2;                      // un au bras, un dans le sac
const SHIELD_PLANKS = 6, TABLE_PLANKS = 4, STICK_PLANKS = 2, PLANKS_PER_LOG = 4;
const PICK_IRON = 3;
const DEEP_Y = 50;                   // au-dessus, une simple rechange ne vaut pas un four pour un seul fer
const SURFACE_Y = 62;                // comme index.woodTripWanted
const TRIP_AFTER_MS = 30000, TRIP_EVERY_MS = 10 * 60000;

const count = (c, name) => Number(c && c.inv && c.inv[name]) || 0;
const diaPick = (c) => count(c, 'diamond_pickaxe') + count(c, 'netherite_pickaxe') > 0;
const minePick = (c) => diaPick(c) || count(c, 'iron_pickaxe') > 0;
const tableHeld = (c) => count(c, 'crafting_table') > 0 || !!c.tableStanding;   // pas `hasTable` : celle d'un autre, à 40 blocs, ne nous suit pas
const ovenHeld = (c) => count(c, 'furnace') > 0 || !!c.furnaceNear;

/** PUR — boucliers à faire (0 à 2). Main secondaire inconnue (contexte d'avant) : aucun. */
function missing(c) {
  if (!c || !c.inv || c.offhand === undefined) return 0;
  return Math.max(0, WANT - count(c, 'shield') - (c.offhand === 'shield' ? 1 : 0));
}

/** Les lingots, moins les trois de la pioche en fer tant qu'elle n'est pas faite. */
const spareIngots = (c) => count(c, 'iron_ingot') - (minePick(c) ? 0 : PICK_IRON);

/** Planches par essence, bûches comprises : aucune recette ne mélange deux bois. */
function piles(inv) {
  const by = {};
  for (const [name, k] of Object.entries(inv || {})) {
    const planks = name.endsWith('_planks'), base = planks ? name.slice(0, -7) : logBase(name);
    if (base && k > 0) by[base] = (by[base] || 0) + k * (planks ? 1 : PLANKS_PER_LOG);
  }
  return Object.values(by);
}
const planksOfOne = (inv) => Math.max(0, ...piles(inv));

/** Bâtons à garder, en fournées de quatre : ceux de la pioche en diamant (deux seulement quand il n'y a plus un bouclier), plus deux pour celle en fer. */
function stickBatches(c) {
  const keep = (diaPick(c) ? 0 : missing(c) === WANT ? 2 : 4) + (minePick(c) ? 0 : 2);
  return Math.ceil(Math.max(0, keep - count(c, 'stick')) / 4);
}

/**
 * Ces tas suffisent-ils ? `any` : le feu et la table prennent l'essence qu'ils veulent (l'ordre des recettes), il faut donc que ça marche quel que
 * soit leur choix. Six planches de bouleau et quatre de chêne sans table : la table prend le bouleau, et le bouclier ne sort pas.
 */
function serves(tas, any, own) {
  if (any.length) {
    const from = tas.map((v, i) => i).filter((i) => tas[i] >= any[0]);
    return from.length > 0 && from.every((i) => serves(tas.map((v, j) => (j === i ? v - any[0] : v)), any.slice(1), own));
  }
  const left = tas.slice();
  return own.every((need) => { const i = left.indexOf(Math.max(...left)); left[i] -= need; return left[i] >= 0; });
}

/** Le bois de `shields` boucliers est-il là, la table et les bâtons de la pioche en diamant mis de côté ? `fire` : un fer à cuire. `extra` : planches d'une essence neuve. */
function woodFor(c, shields, fire, extra = 0) {
  const any = [];
  if (fire && count(c, 'coal') + count(c, 'charcoal') < 1) any.push(1);
  if (!tableHeld(c)) any.push(TABLE_PLANKS);
  return serves(piles(c.inv).concat(extra || []), any, Array(shields).fill(SHIELD_PLANKS).concat(Array(stickBatches(c)).fill(STICK_PLANKS)));
}

/** PUR — un bouclier manque et tout est en poche. */
const craftDue = (c) => missing(c) > 0 && spareIngots(c) >= 1 && woodFor(c, 1, false);

/** PUR — il ne manque que le lingot, et le fer brut est là. Un four pour un seul fer : au fond, ou quand il n'y a plus un bouclier. */
function smeltDue(c) {
  return missing(c) > 0 && spareIngots(c) < 1 && minePick(c) && count(c, 'raw_iron') >= 1 && ovenHeld(c) && (missing(c) === WANT || c.y < DEEP_Y) && woodFor(c, 1, true);
}

/** PUR — bûches à couper (essence inconnue) ; 0 : le bois d'un bouclier est là. Même sans fer : il est au fond, pas les arbres. */
function logsShort(c) {
  const fire = spareIngots(c) < 1;
  if (missing(c) < 1 || woodFor(c, 1, fire)) return 0;
  const shields = Math.max(1, Math.min(missing(c), spareIngots(c) + count(c, 'raw_iron')));
  let logs = 1;
  while (logs < 8 && !woodFor(c, shields, fire, PLANKS_PER_LOG * logs)) logs++;
  return logs;
}

/**
 * PUR — remonter exprès : au fond, cassé depuis trente secondes, le bois seul manque. De jour, un signet pour revenir, une fois par dix minutes.
 * Trente secondes de trajet ; à découvert, un bot perd en moyenne 28 PV et deux à trois fuites.
 */
function tripDue({ c, y, brokenMs = null, sinceTripMs = Infinity, day = false, work = false } = {}) {
  if (!day || !work || brokenMs === null || brokenMs < TRIP_AFTER_MS || sinceTripMs < TRIP_EVERY_MS || !(y < SURFACE_Y)) return false;
  const iron = spareIngots(c) >= 1 || (minePick(c) && count(c, 'raw_iron') >= 1 && ovenHeld(c));
  return iron && missing(c) === WANT && logsShort(c) > 0;
}

/** La casse : au bras au relevé d'avant, plus au bras, et pas un de plus dans le sac. Une mort, un retrait, un échange de mains n'en sont pas. */
function createArmWatch() {
  let on = null;                     // { life, bag } : un bouclier était au bras
  return {
    see({ arm, bag, life, alive, cursor = false }) {
      if (!alive) { on = null; return false; }      // la poche se vide avant que les PV tombent à zéro
      if (cursor) return false;                     // au curseur : on attend de voir où il retombe
      const was = on;
      on = arm ? { life, bag } : null;
      return !!was && !arm && was.life === life && bag <= was.bag;
    },
  };
}

module.exports = { WANT, missing, craftDue, smeltDue, logsShort, woodFor, tripDue, createArmWatch, planksOfOne };
