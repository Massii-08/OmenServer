'use strict';
// PIERRE « COMME UN JOUEUR » (Massii 21/10 : « que les bots soient RAPIDES pour passer de zéro à
// l'armure de fer »).
//
// Mesure (run de zéro du 21/10, 3 ouvriers, 303 min) : `cobble_furnace` 25 min + `cobble_lava` 22 min
// pour 8 et 12 pierres. Hors nuit et migration, ~35 min passées dans `gather('stone')` : trois tranches
// de 480 s finies en `timeout` sans un seul bloc (collectBlock qui marche vers une pierre trouvée par
// findBlock à 30-60 blocs — souvent dans une colline, 90 s de collect × 2 par bloc), une autre partie
// explorer 17 waypoints de surface faute de pierre « visible » à 64 blocs, alors qu'elle était 3-5 blocs
// SOUS ses pieds. Un humain creuse un escalier (jamais un puits droit) et a ses 30 cobble en une minute.
//
// Ici : la décision PURE (faut-il l'escalier, jusqu'où) et la TAILLE DU LOT. Le câblage (index.js, but
// `gather` pierre) appelle descendDiagonal avec `stopWhen` = « le lot est en poche », puis retombe sur
// l'ancien chemin (mineDown + gather explore) si l'escalier s'arrête sur de l'eau, de la lave ou un vide.

// LOT : la chaîne T1 demande la pierre en QUATRE fois (pioche 3, four 8, pioche de rechange 6, réserve
// anti-lave 12, + épée 2 et hache 3) — quatre trajets, quatre recherches. Un joueur en prend une
// trentaine d'un coup. 32 = four 8 + rechange 3 + lave 12 + épée 2 + hache 3 + 4 de marge (1 pile).
const STONE_BATCH = 32;
// Jamais d'escalier au-dessous de ça pour de la pierre : la deepslate (y ≤ 8) donne de la
// cobbled_deepslate, que les buts ne comptent pas.
const STONE_STAIR_MIN_Y = 20;
// Paliers max par appel : 2 blocs par palier, ~4 de terre au-dessus de la roche → 32 cobble ≈ 20 paliers.
const STONE_STAIR_MAX_STEPS = 40;

const STONE_PICKS = new Set(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe', 'golden_pickaxe']);

/** PUR — meilleure pioche en poche : 'stone' (pierre ou mieux), 'wood', ou null. `items` = [{name,count}]. */
function pickTier(items) {
  let wood = false;
  for (const i of items || []) {
    if (!i || !i.name) continue;
    if (STONE_PICKS.has(i.name)) return 'stone';
    if (i.name === 'wooden_pickaxe') wood = true;
  }
  return wood ? 'wood' : null;
}

/**
 * PUR — combien de pierres récolter pour ce but. `count` = ce que le but demande, `have` = cobble en poche.
 * Avec une pioche pierre (durable) et hors cartographe, on prend le LOT (on complète jusqu'à STONE_BATCH) ;
 * avec une pioche en bois (59 coups) on s'en tient au besoin du but — la casser coûterait tout le bootstrap.
 * `ironSeen` (23/12) : une grappe de fer est en vue → le besoin du but aussi, la suite se ramasse là-bas (goals.js, le fer d'abord).
 */
function stoneBatchWant({ count = 1, have = 0, tier = null, isMapper = false, ironSeen = false } = {}) {
  const c = Math.max(1, Number(count) || 1);
  if (tier !== 'stone' || isMapper || ironSeen) return c;
  return Math.max(c, STONE_BATCH - Math.max(0, Number(have) || 0));
}

/**
 * PUR — l'escalier est-il le bon moyen ? null = non (pas de pioche, déjà trop bas, altitude inconnue).
 * → { targetY, maxDepth }. `y` = altitude des pieds.
 */
function stoneStairPlan({ y, tier = null } = {}) {
  if (!tier) return null;                                   // sans pioche on ne creuse pas la roche
  if (!(typeof y === 'number' && Number.isFinite(y))) return null;
  if (y <= STONE_STAIR_MIN_Y + 2) return null;
  return { targetY: STONE_STAIR_MIN_Y, maxDepth: STONE_STAIR_MAX_STEPS };
}

// ESCALIER RATÉ PAR LE GESTE (carteC1/NethBot3, 23/12 : `dig_failed` pendant un combat à 2 pierres sur 3, puis 8 min de
// collectBlock sans chemin ; un escalier neuf a marché du premier coup). L'eau, la lave et le vide restent au repli.
const STONE_STAIR_TRIES = 3;
const STAIR_RETRY_RE = /^(dig_failed|too_slow|no_progress)$/;

/** PUR — refaire un escalier dans un autre cap ? `reason` : fin de l'escalier, ou `path_stuck` (gather sans chemin). */
function stoneStairRetry({ reason, tries } = {}) {
  if (!(Number(tries) < STONE_STAIR_TRIES)) return false;
  return reason === 'path_stuck' || STAIR_RETRY_RE.test(String(reason || ''));
}

// AU-DESSOUS DE L'ESCALIER (24/12, carteE18 : arrivé à y 20 il rend 12 pierres sur 24, puis 2 sur 11 ; de 34 lots partis dans trop peu de fours, 19 étaient
// sous y 22). Un couloir à plat, pieds et tête : deux pierres par pas. La deepslate concassée fait des fours elle aussi.
const FLAT_WALK_MAX = 5;                  // la paroi d'une grotte : quelques pas, pas une promenade
const FLAT_ROCK = /^(stone|cobblestone|deepslate|cobbled_deepslate)$/;

/**
 * PUR — par où l'ouvrir ? La paroi la plus proche devant soi, dans les quatre sens, telle qu'on la voit : pieds et tête dans la roche, le sol ferme
 * jusque-là et rien qui coule. sig = { feet: {x,y,z}, read(x,y,z) → bloc } → { dx, dz, walk (pas jusqu'à elle) } | null
 */
function flatStone({ feet, read } = {}) {
  if (!feet || typeof read !== 'function') return null;
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let k = 1; k <= FLAT_WALK_MAX + 1; k++) {
      const [floor, low, high] = [-1, 0, 1].map((dy) => read(feet.x + dx * k, feet.y + dy, feet.z + dz * k));
      if (!floor || !low || !high || floor.boundingBox !== 'block' || [low, high].some((b) => /water|lava|fire|cobweb/.test(b.name))) break;
      if (low.boundingBox === 'empty' && high.boundingBox === 'empty') continue;
      if (FLAT_ROCK.test(low.name) && FLAT_ROCK.test(high.name) && (!best || k - 1 < best.walk)) best = { dx, dz, walk: k - 1 };
      break;
    }
  }
  return best;
}

module.exports = { flatStone, stoneStairRetry, STONE_STAIR_TRIES, pickTier, stoneBatchWant, stoneStairPlan, STONE_BATCH, STONE_STAIR_MIN_Y, STONE_STAIR_MAX_STEPS };
