'use strict';
// VISER LES DIAMANTS QU'ON A DÉJÀ (25/12). Le serveur ne cache que les minerais enterrés : ceux qui touchent de l'air arrivent avec leurs
// tronçons. Debout en surface, le bot en a 26 à 52, exposés et secs, à moins de 96 blocs, et il creusait au hasard : première descente
// droit sous lui (4 à 7 min jusqu'au premier diamant, contre 105 à 155 s en marchant d'abord à la bonne colonne), puis galeries aveugles
// dès que la chasse ne voyait plus rien à 48 blocs (37 % du temps, 0,66 diamant par minute contre 2,6 en grotte).
// Module PUR : lire et choisir, jamais bouger. Tout se lit par numéros d'état (quickFind.js).
const { stateReader, stateTable, wantTable, wantedCells } = require('./quickFind');
const { isExposed, isWaterAdjacent, listOres, oreBase } = require('./ores');
const { nearSkipped } = require('./skills/caveHunt');
const { WATER, LAVA } = require('./skills/fallCheck');
const { isOpen, HOT } = require('./skills/stepTo');
const { LOOK, FALL_MAX, GROUND } = require('./skills/shaft');

const BOTTOM = -60;                                 // plus bas : la roche-mère
const WALK = 1 / 3.5;                               // s par bloc de surface
const SINK = 1.15;                                  // s par niveau de puits (un escalier : 3,7)
const DIG = 1.5;                                    // s par bloc d'approche, au fond
const HOLE = 15;                                    // s par passage que le puits refuse
const LOW = -45;                                    // une grappe plus haute oblige à redescendre ensuite (goals.js, DEEP_ENOUGH_Y)
const CLUSTER = 16, WORTH = 6, WORTH_MAX = 8;       // un diamant de plus à 16 blocs vaut 6 s de trajet, jusqu'à huit
const DAY = 72, NIGHT = 24;                         // blocs de marche en surface, au plus
const FAR = 40;                                     // plus près : la chasse les voit elle-même
const MAP = 64;                                     // la carte de l'équipe, en 3D : la portée qu'elle avait dans la chasse
const TRIES = 8, APART = 8;                         // cibles dont on cherche la colonne : à 8 blocs l'une de l'autre, sinon la même grappe les prend toutes

const keyOf = (t) => `${t.x},${t.y},${t.z}`;
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Les diamants EXPOSÉS et SECS des tronçons chargés : à `maxFlat` blocs à plat au plus, de y -60 à `top`, d'aussi haut que le bot regarde. */
function listDiamonds(bot, { maxFlat = 96, top = -17 } = {}) {
  const out = []; const p = bot && bot.entity && bot.entity.position;
  if (!p || !stateReader(bot)) return out;
  const want = wantTable(bot, ['diamond_ore', 'deepslate_diamond_ore'].map((n) => bot.registry.blocksByName[n].id));
  const X = Math.floor(p.x), Z = Math.floor(p.z), low = bot.game.minY >> 4;
  const off = (c, v) => Math.max(c * 16 - v, v - c * 16 - 15, 0);
  for (let cx = X - maxFlat >> 4; cx <= X + maxFlat >> 4; cx++) for (let cz = Z - maxFlat >> 4; cz <= Z + maxFlat >> 4; cz++) {
    const c = Math.hypot(off(cx, X), off(cz, Z)) <= maxFlat && bot.world.getColumn(cx, cz);
    for (let cy = BOTTOM >> 4; c && cy <= top >> 4; cy++) {
      const hits = c.sections[cy - low] && wantedCells(c.sections[cy - low], want);
      for (let i = hits ? hits.indexOf(1) : -1; i >= 0; i = hits.indexOf(1, i + 1)) {
        const t = { x: cx * 16 + (i & 15), y: cy * 16 + (i >> 8), z: cz * 16 + (i >> 4 & 15) };
        if (t.y >= BOTTOM && t.y <= top && Math.hypot(t.x - X, t.z - Z) <= maxFlat && isExposed(bot, t) && !isWaterAdjacent(bot, t)) out.push(t);
      }
    }
  }
  return out;
}

/**
 * Ce que la carte de l'équipe sait de plus que `seen` : des diamants notés exposés et secs, la moitié plus haut que -17 (14 cibles sur 29
 * dans six parties). Tronçon chargé, on relit : ce doit en être encore un, exposé et sec. Tronçon absent, on la croit.
 */
function mapDiamonds(bot, memory, world, seen, { from = bot.entity.position, maxDist = MAP } = {}) {
  const at = stateReader(bot), had = new Set(seen.map(keyOf));
  const ore = at && stateTable(bot.registry, 'dive:ore', (b) => oreBase(b.name) === 'diamond');
  const real = (t) => { const s = at ? at(t.x, t.y, t.z) : null; return s === null || (!!ore[s] && isExposed(bot, t) && !isWaterAdjacent(bot, t)); };
  return listOres(memory, world).filter((o) => oreBase(o.material) === 'diamond' && o.exposed && !o.wet && gap(o, from) <= maxDist)
    .map(({ x, y, z }) => ({ x, y, z, src: 'memory' })).filter((t) => !had.has(keyOf(t)) && had.add(keyOf(t)) && real(t));
}

/** PUR — sans ce qu'on a mis de côté (toute la grappe), banni, ou ce qu'un équipier a réservé. */
function usable(list, { skip, banned, taken } = {}) {
  return list.filter((t) => !nearSkipped(skip, t) && !(banned && banned(keyOf(t))) && !(taken && taken(t)));
}

/**
 * Par quelle colonne descendre jusqu'à `t` : { x, z, top, holes } ou null. Le moins de trous, puis le sol le plus bas, puis la plus proche.
 * Une colonne sur deux autour de lui, 24 en tout : la voisine traverse presque toujours la même chose.
 * `top` : le premier bloc plein vu du ciel ; ce doit être du terrain (ni eau, ni feuillage, ni toit). `holes` : les passages, de là à
 * t.y + 1, où skills/shaft.js refuse de creuser. Un tronçon absent ne se juge pas. `ok(x, z, top, bas)` : le mot de l'appelant.
 */
function landing(bot, t, { near = 4, ok = null } = {}) {
  const at = stateReader(bot);
  if (!at) return null;
  const table = (key, test) => stateTable(bot.registry, 'dive:' + key, test);
  const wet = table('wet', (b) => WATER.has(b.name) || LAVA.has(b.name));
  const thin = table('thin', (b) => b.boundingBox === 'empty' && !WATER.has(b.name) && !LAVA.has(b.name) && !HOT.has(b.name));
  const earth = table('earth', (b) => b.boundingBox === 'block' && GROUND.test(b.name));
  const open = table('open', isOpen);
  const sky = bot.game.minY + (bot.game.height || 384) - 1;
  let best = null;
  for (let dx = -near; dx <= near; dx++) for (let dz = -near; dz <= near; dz++) {
    const d = Math.abs(dx) + Math.abs(dz);
    if (!d || d > near || d % 2) continue;
    const x = t.x + dx, z = t.z + dz;
    let top = sky; let s = at(x, top, z);
    while (s !== null && thin[s] && top > t.y) s = at(x, --top, z);
    if (s === null || !earth[s] || top <= t.y) continue;
    let holes = 0, run = 0, last = Infinity;                 // `last` : le bas du dernier passage refusé
    for (let y = top; y > t.y && !(best && holes > best.holes); y--) {
      const cells = [at(x, y, z), at(x + 1, y, z), at(x - 1, y, z), at(x, y, z + 1), at(x, y, z - 1)];
      if (cells.includes(null)) { holes = Infinity; break; }
      run = open[cells[0]] ? run + 1 : 0;
      const w = cells.some((c) => wet[c]);
      if (!w && run < FALL_MAX) continue;
      if (last > (w ? y : y + FALL_MAX - 1) + LOOK) holes++;   // debout là, il ne voyait pas encore celui-ci : il avait recommencé à creuser
      last = y;
    }
    const c = { x, z, top, holes };
    const worse = !best ? 0 : c.holes - best.holes || c.top - best.top || Math.hypot(dx, dz) - Math.hypot(best.x - t.x, best.z - t.z);
    if (holes < Infinity && (!best || worse < 0) && !(ok && !ok(x, z, top, t.y))) best = c;
  }
  return best;
}

const worth = (n) => WORTH * Math.min(n, WORTH_MAX);
const crowd = (all, t) => all.reduce((n, o) => n + (gap(o, t) <= CLUSTER ? 1 : 0), 0);

/**
 * La cible de la première descente : { t, col, n, flat, holes, cost } ou null. `n` diamants à 16 blocs d'elle, `flat` blocs jusqu'à la
 * colonne, `cost` secondes de trajet. La plus petite note gagne : le trajet, moins 6 s par diamant de la grappe.
 */
function pickDive(bot, list, { from = bot.entity.position, night = false, skip, banned, taken, ok } = {}) {
  const all = usable(list, { skip, banned, taken });
  const price = (t, flat, top, holes) => flat * WALK + (top - t.y + Math.max(0, t.y - LOW)) * SINK + holes * HOLE;
  const by = (a, b) => a.note - b.note;
  // Les moins chers d'abord, au jugé (sol plat, sans trou) : chercher la colonne coûte 24 colonnes lues.
  const line = all.map((t) => ({ t, n: crowd(all, t), flat: Math.hypot(t.x + 0.5 - from.x, t.z + 0.5 - from.z) }))
    .filter((c) => c.flat <= (night ? NIGHT : DAY))
    .map((c) => Object.assign(c, { note: price(c.t, c.flat, from.y - 1, 0) - worth(c.n) })).sort(by);
  const tried = [], found = [];
  for (const { t, n } of line) {
    if (tried.length >= TRIES) break;
    if (tried.some((o) => gap(o, t) < APART)) continue;
    tried.push(t);
    const col = landing(bot, t, { ok });
    if (!col) continue;
    const flat = Math.hypot(col.x + 0.5 - from.x, col.z + 0.5 - from.z); const cost = price(t, flat, col.top, col.holes);
    found.push({ t, col, n, flat, holes: col.holes, cost, note: cost - worth(n) });
  }
  if (!found.length) return null;
  const { note, ...best } = found.sort(by)[0];
  return best;
}

/**
 * La cible du tunnel, quand la chasse ne voit plus rien : { t, n, dist, cost } ou null. Même note, à 1,5 s le bloc, redescente comprise :
 * six parties, 23 redescentes après un diamant plus haut que -45, 83 s en moyenne.
 */
function pickFar(bot, list, { from = bot.entity.position, skip, banned, taken } = {}) {
  const all = usable(list, { skip, banned, taken }); let best = null;
  for (const t of all) {
    const dist = gap(t, from);
    if (dist <= FAR) continue;
    const n = crowd(all, t); const cost = dist * DIG + Math.max(0, t.y - LOW) * SINK;
    if (!best || cost - worth(n) < best.cost - worth(best.n)) best = { t, n, dist, cost };
  }
  return best;
}

module.exports = { listDiamonds, mapDiamonds, usable, landing, pickDive, pickFar, keyOf };
