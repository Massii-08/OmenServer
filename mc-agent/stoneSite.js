'use strict';
// OÙ COMMENCER L'ESCALIER DES PREMIÈRES PIERRES (23/12). 57 départs, 22 s en moyenne pour trois pierres, presque tout en terre : la
// marche ouvre trois cases à la fois, et la roche est à quatre ou cinq blocs sous l'herbe. Un joueur regarde d'abord autour de lui :
// une roche qui affleure, une paroi, ou un creux où la terre est mince. Module PUR : le monde se lit par `cell(x, y, z)`.
const { AIR, ROCK, LEAF, HARD, BAD } = require('./oreRoute');

const WALK_MAX_S = 5;           // plus loin, ça ne se rembourse plus
const START_S = 1;              // calculer le chemin, partir, freiner
const STEP_S = 0.45;            // avancer d'une marche
const STEPS_MAX = 12;
const MATE_NEAR = 3;            // pas dans les jambes d'un coéquipier
const MIN_STONE_S = 1;          // au moins ça par pierre : au-delà du meilleur trouvé, on arrête de chercher
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** PUR — secondes pour `need` pierres par un escalier de (x, y, z) vers (dx, dz) (descendDiagonal : trois cases par marche), ou Infinity. */
function stairSeconds(cell, x, y, z, dx, dz, need, max = Infinity) {
  let t = 0;
  let got = 0;
  for (let k = 0; k < STEPS_MAX && t < max; k++) {
    const a = x + dx;
    const b = z + dz;
    for (let h = y + 1; h >= y - 1; h--) {
      const c = cell(a, h, b);
      if (c.k !== AIR && c.k !== ROCK && c.k !== LEAF) return Infinity;
      t += c.s;
      if (c.stone) got++;
      if (h <= y && cell(a + dx, h, b + dz).k >= BAD) return Infinity;     // eau, lave ou inconnu juste après
    }
    const floor = cell(a, y - 2, b).k;
    if (floor !== ROCK && floor !== HARD) return Infinity;
    t += STEP_S;
    if (got >= need) return t;
    x = a; y--; z = b;
  }
  return Infinity;
}

/**
 * PUR — la case où commencer et le cap, au plus court en secondes, marche comprise : { x, y, z, dx, dz, walk_s, s, here_s }, ou null
 * (pas de roche à portée). `cell(x, y, z)` → { k, s, stone } (oreRoute.kindOf, plus `stone`). `avoid` : positions des coéquipiers.
 * Générateur : rend la main toutes les 32 cases (oreRoute.sliced).
 */
function* stoneSite(cell, from, { need = 3, avoid = [], maxWalkS = WALK_MAX_S } = {}) {
  const solid = (k) => k === ROCK || k === HARD;
  const free = (x, y, z) => cell(x, y, z).k === AIR && cell(x, y + 1, z).k === AIR;
  const taken = (q) => avoid.some((m) => Math.hypot(m.x - q.x - 0.5, m.z - q.z - 0.5) < MATE_NEAR && Math.abs(m.y - q.y) < 4);
  const id = (x, y, z) => x + ',' + y + ',' + z;
  const first = { c: 0, x: Math.floor(from.x), y: Math.floor(from.y + 0.01), z: Math.floor(from.z) };
  const cost = new Map([[id(first.x, first.y, first.z), 0]]);
  const open = [first];
  let best = null;
  let here = Infinity;
  for (let n = 1; open.length; n++) {
    if (n % 32 === 0) yield n;
    let i = 0;
    for (let j = 1; j < open.length; j++) if (open[j].c < open[i].c) i = j;
    const q = open[i];
    open[i] = open[open.length - 1]; open.pop();
    if (q.c > cost.get(id(q.x, q.y, q.z))) continue;                         // retrouvée plus vite entre-temps
    const walk = q.c > 0 ? q.c + START_S : 0;
    if (q.c > maxWalkS || (best && walk + need * MIN_STONE_S >= best.s)) break;
    if (!taken(q)) {
      for (const [dx, dz] of DIRS) {
        const s = walk + stairSeconds(cell, q.x, q.y, q.z, dx, dz, need, best ? best.s - walk : Infinity);
        if (q.c === 0) here = Math.min(here, s);
        if (s < (best ? best.s : Infinity)) best = { x: q.x, y: q.y, z: q.z, dx, dz, walk_s: q.c, s };
      }
    }
    for (const [dx, dz] of DIRS) {
      const a = q.x + dx;
      const b = q.z + dz;
      let y = null;
      let c = 0;
      if (free(a, q.y, b)) {
        for (let d = 0; d <= 3 && y === null; d++) {
          const k = cell(a, q.y - d - 1, b).k;
          if (solid(k)) { y = q.y - d; c = d ? 0.3 + 0.08 * d : 0.2; } else if (k !== AIR) break;
        }
      } else if (solid(cell(a, q.y, b).k) && free(a, q.y + 1, b) && cell(q.x, q.y + 2, q.z).k === AIR) { y = q.y + 1; c = 0.42; }
      if (y === null) continue;
      const k = id(a, y, b);
      if (cost.has(k) && cost.get(k) <= q.c + c) continue;
      cost.set(k, q.c + c);
      open.push({ c: q.c + c, x: a, y, z: b });
    }
  }
  return best && Object.assign(best, { here_s: here });
}

module.exports = { stoneSite, stairSeconds, WALK_MAX_S };
