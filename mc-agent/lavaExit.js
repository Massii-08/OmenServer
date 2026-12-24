'use strict';
// ─── SORTIR DE LA LAVE DÈS LE PREMIER CONTACT (23/12) ───────────────────────────────────────────
// carteC2/NethBot2 37,3 et NethBot1 45,2 : à côté du four, le bot entre dans la lave ; rien ne réagit avant
// `imminent_escape`, à 2,5 PV, et il finit de brûler à la base. La lave prend 4 PV par demi-seconde, puis le feu 1 PV
// par seconde pendant 15 s : il faut sortir tout de suite, puis s'éteindre dans l'eau. mineflayer-pathfinder ne sait
// pas nager dans la lave (il ne tient `jump` que dans l'eau) : la sortie se fait aux touches, case par case.
// PUR : `blockAt(x, y, z)` injecté, positions = pieds. Câblage : index.js, lavaExitTick.

const { stepTo } = require('./creeperEscape');
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const HOT = /lava|fire|magma|cactus|sweet_berry|powder_snow|wither_rose|cobweb/;
const EXIT_NODES = 500;
const EXIT_RADIUS = 7;
const WATER_NODES = 2500;
const WATER_STEPS = 22;             // ~4 s de course : de quoi se dérouter d'un travail
const LAVA_FIRE_S = 15;             // ce que dure le feu après la lave, 1 PV par seconde
const LAVA_HP = 10;                 // PV par bloc de lave à nager : 0,8 bloc/s, 4 PV par demi-seconde
const RUN_BPS = 5;
const KEEP_HP = 6;                  // ce qu'il doit lui rester une fois éteint (en dessous, un monstre suffit à le renvoyer chez lui)
const HOME_GAIN = 4;                // rentrer coûte un trajet : pas pour moins de deux cœurs

const full = (b) => !!b && b.boundingBox === 'block';
const isLava = (b) => !!b && (b.name === 'lava' || b.name === 'flowing_lava');
const isWater = (b) => !!b && (b.name === 'water' || b.name === 'flowing_water');
const pass = (b) => !!b && b.boundingBox !== 'block';
const cool = (b) => pass(b) && !HOT.test(b.name);
const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) });

/** Case où l'on ne brûle plus : 2 = lave loin des 4 côtés, 1 = au bord, 0 = non. */
function safety(blockAt, c) {
  const feet = blockAt(c.x, c.y, c.z);
  if (!cool(feet) || !cool(blockAt(c.x, c.y + 1, c.z))) return 0;
  const floor = blockAt(c.x, c.y - 1, c.z);
  if (!isWater(feet) && !(full(floor) && !HOT.test(floor.name))) return 0;
  return DIRS.some(([dx, dz]) => isLava(blockAt(c.x + dx, c.y, c.z + dz)) || isLava(blockAt(c.x + dx, c.y + 1, c.z + dz))) ? 1 : 2;
}

/**
 * PUR — le plus court chemin hors de la lave ou du feu, à travers la lave s'il le faut. → { x, y, z, steps, next, lava } | null.
 * `next` = la première case à viser, `lava` = blocs de lave à nager d'ici là. Une case qui borde la lave ne vaut que s'il n'y a pas
 * mieux à 2 pas de plus.
 */
function exitRoute({ blockAt, self } = {}) {
  if (typeof blockAt !== 'function' || !self) return null;
  const start = Object.assign(cellOf(self), { steps: 0, first: null });
  const hot = isLava(blockAt(start.x, start.y, start.z));
  start.lava = 0;
  /** Ce qui reste de la case de départ dans cette direction, demi-largeur comprise. */
  const rest = (n) => (n.x !== start.x ? (n.x > start.x ? start.x + 1 - self.x : self.x - start.x) + 0.2
    : n.z !== start.z ? (n.z > start.z ? start.z + 1 - self.z : self.z - start.z) + 0.2 : n.y > start.y ? start.y + 1 - self.y : 0);
  const queue = [start];
  const seen = new Set([start.x + ',' + start.y + ',' + start.z]);
  let edge = null;
  const done = (c) => ({ x: c.x, y: c.y, z: c.z, steps: c.steps, lava: c.lava, next: c.first || { x: c.x, y: c.y, z: c.z } });
  for (let i = 0; i < queue.length && i < EXIT_NODES; i++) {
    const c = queue[i];
    if (edge && c.steps > edge.steps + 2) break;
    const s = safety(blockAt, c);
    if (s === 2) return done(c);
    if (s === 1 && !edge) edge = c;
    const wet = isLava(blockAt(c.x, c.y, c.z)) || isWater(blockAt(c.x, c.y, c.z));
    const steps = [];
    if (wet) steps.push([0, 1, 0]);                         // on remonte à la nage
    steps.push([0, -1, 0]);
    for (const [dx, dz] of DIRS) steps.push([dx, 0, dz], [dx, 1, dz]);
    for (const [dx, dy, dz] of steps) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
      if (Math.max(Math.abs(n.x - start.x), Math.abs(n.y - start.y), Math.abs(n.z - start.z)) > EXIT_RADIUS) continue;
      if (!pass(blockAt(n.x, n.y, n.z)) || !pass(blockAt(n.x, n.y + 1, n.z))) continue;
      // Monter d'une marche : la tête doit passer, et il faut un appui (la marche elle-même). Au-dessus de la lave, en l'air, rien
      // ne le porte : il ne saute pas de là (carteC15/NethBot3, carteC18/NethBot2 et carteC19/NethBot3 visaient une rive deux blocs trop haute).
      if (dy === 1 && (dx || dz) && (!pass(blockAt(c.x, c.y + 2, c.z)) || !full(blockAt(n.x, n.y - 1, n.z)) || !(wet || full(blockAt(c.x, c.y - 1, c.z))))) continue;
      const key = n.x + ',' + n.y + ',' + n.z;
      if (seen.has(key)) continue;
      seen.add(key);
      n.steps = c.steps + 1;
      n.lava = (c === start ? (hot ? rest(n) : 0) : c.lava) + (isLava(blockAt(n.x, n.y, n.z)) ? 1 : 0);
      n.first = c.first || { x: n.x, y: n.y, z: n.z };
      queue.push(n);
    }
  }
  return edge ? done(edge) : null;
}

/**
 * PUR — en feu (24/12 : 15 s de feu après la lave, 15 PV ; trois morts à la carte C, brûlés dans la grotte ou trop tard à la maison).
 * Chaque voie se compte en PV : la lave encore à nager (`lava` blocs, null = pas de sortie), puis 1 PV par seconde jusqu'à
 * l'eau (`water` pas, null = aucune à pied) ou jusqu'à la fin du feu (`left` secondes). À pied s'il lui en reste assez ; sinon la
 * maison (`home()` → { steps: pas de la maison à l'eau, camped } | null) si elle coûte nettement moins, ou moins tout court quand un
 * coup de plus le tuerait ici.
 * → { go: 'water' | 'home' | 'stay', foot, far }
 */
function burnPlan({ hp, left = LAVA_FIRE_S, lava = 0, water = null, bucket = false, home = null } = {}) {
  const run = (steps) => Math.min(left, Number.isFinite(steps) ? steps / RUN_BPS + 0.5 : left);
  const foot = lava === null ? Infinity : lava * LAVA_HP + (bucket ? 1 : run(water));
  const near = lava !== null && (bucket || Number.isFinite(water)) ? 'water' : 'stay';
  if (hp - foot >= KEEP_HP) return { go: near, foot, far: null };
  const h = typeof home === 'function' ? home() : null;
  if (!h) return { go: near, foot, far: null };
  const far = (lava === 0 ? 0.5 : 1) + run(h.steps);
  const better = !h.camped && far < foot && (foot - far >= HOME_GAIN || hp - foot < HOME_GAIN);
  return { go: better || hp <= foot ? 'home' : near, foot, far };
}

/** PUR — l'eau la plus proche à pied sans creuser, pour s'éteindre. → { x, y, z, steps } | null. */
function waterRoute({ blockAt, self, maxSteps = WATER_STEPS } = {}) {
  if (typeof blockAt !== 'function' || !self) return null;
  const start = Object.assign(cellOf(self), { steps: 0 });
  const queue = [start];
  const seen = new Set([start.x + ',' + start.y + ',' + start.z]);
  for (let i = 0; i < queue.length && i < WATER_NODES; i++) {
    const c = queue[i];
    if (isWater(blockAt(c.x, c.y, c.z))) return { x: c.x, y: c.y, z: c.z, steps: c.steps };
    if (c.steps >= maxSteps) continue;
    for (const [dx, dz] of DIRS) {
      const x = c.x + dx; const z = c.z + dz;
      for (let y = c.y; y >= c.y - 3 && pass(blockAt(x, y, z)) && pass(blockAt(x, y + 1, z)); y--) {
        if (isWater(blockAt(x, y, z))) return { x, y, z, steps: c.steps + 1 };
        if (!cool(blockAt(x, y, z))) break;
      }
      const n = stepTo(blockAt, c, dx, dz);
      const key = n && n.x + ',' + n.y + ',' + n.z;
      if (!n || seen.has(key)) continue;
      seen.add(key);
      n.steps = c.steps + 1;
      queue.push(n);
    }
  }
  return null;
}

module.exports = { exitRoute, waterRoute, burnPlan, safety, WATER_STEPS, LAVA_FIRE_S, KEEP_HP, RUN_BPS };
