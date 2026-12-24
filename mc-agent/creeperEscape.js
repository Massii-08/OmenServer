'use strict';
// ─── ÉCHAPPER À UN CREEPER PAR UN VRAI CHEMIN (23/12) ───────────────────────────────────────────
// carteB1 : 5 des 7 morts sont « blown up by Creeper » PENDANT creeper_flee, dont 13,5 et 14,1 PV perdus d'un coup.
// La fuite visait un point à 10 blocs à l'opposé, sans regarder le terrain : sous terre, de la roche. Le bot creusait,
// et le but reposé chaque seconde annulait le bloc en cours (resetPath → stopDigging) : 6 s de « fuite » sur place.
// Un joueur court par le couloir ouvert ; s'il n'y en a pas, il pose deux blocs : sans ligne de vue la mèche
// s'éteint, et le mur absorbe le souffle.
// PUR : `blockAt(x, y, z)` injecté, positions = pieds. Câblage : index.js, creeperTick.

const ESCAPE_MIN = 7.5;             // la mèche s'éteint au-delà de 7 blocs
const ESCAPE_KEEP = 11;
const MAX_NODES = 900;
const CREEPER_PACE = 0.5;           // blocs gagnés par le creeper pendant que le bot en court un
const CREEPER_CLEAR = 3;            // en deçà il allume : on ne se rapproche jamais autant
const FOE_CLEAR = 1.8;
const APPROACH_MAX = 10;
const BAD = /lava|water|fire|magma|cactus|sweet_berry|powder_snow|wither_rose|cobweb/;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const full = (b) => !!b && b.boundingBox === 'block';
const open = (b) => !!b && b.boundingBox !== 'block' && !BAD.test(b.name);
const okPos = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

/** La case voisine où l'on se retrouve debout (marche d'un bloc, chute ≤ 3), ou null. */
function stepTo(blockAt, c, dx, dz) {
  const x = c.x + dx; const z = c.z + dz;
  if (!open(blockAt(x, c.y + 1, z))) return null;
  if (!open(blockAt(x, c.y, z))) {
    const low = blockAt(x, c.y, z);
    return full(low) && !BAD.test(low.name) && open(blockAt(x, c.y + 2, z)) && open(blockAt(c.x, c.y + 2, c.z)) ? { x, y: c.y + 1, z } : null;
  }
  for (let y = c.y; y >= c.y - 3; y--) {
    const floor = blockAt(x, y - 1, z);
    if (full(floor)) return BAD.test(floor.name) ? null : { x, y, z };
    if (!open(floor)) return null;
  }
  return null;
}

// ── LA POURSUITE (24/12) ── Le trajet se juge contre des creepers qui MARCHENT, tous à la fois. Avant, un seul comptait, planté là
// où il était : la fuite menait à l'autre (carteC21/NethBot1), ou au fond d'une poche où il arrivait derrière (carteE11/NethBot3).
const STEP_MS = 220;                // un bloc de course, virages et marches compris (4,6 blocs/s)
const PURSUIT = 0.6;                // ce qu'un creeper fait pendant ce temps (2,7 blocs/s)
const HEAD_START = 1;               // un pas perdu à se retourner et à s'élancer
const LIGHT = 3.2;                  // d'ici il s'arrête et gonfle
const FUSE_STEPS = 6;               // 1,5 s de mèche, marge comprise
const BLAST = 6.5;                  // plus près quand il saute, on est blessé (mesuré : 15,5 PV à 4 blocs, 1,5 à 5,5)
const PUT_OUT = 7;                  // plus loin, il s'éteint et repart
const SETTLE = 5;                   // la place qu'il faut à l'arrivée pour un mur, un coup ou le bouclier
const DIAG = Math.SQRT2;            // il coupe en biais, on compte ses pas de case en case

/** Les cases que ce creeper atteint à pied (il saute d'un bloc, tombe de trois), et en combien de pas. */
function walkCells(blockAt, p, max = 14) {
  const cells = [{ x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z), s: 0 }];
  const seen = new Set([cells[0].x + ',' + cells[0].y + ',' + cells[0].z]);
  for (let i = 0; i < cells.length && i < 400; i++) {
    const c = cells[i];
    if (c.s >= max) continue;
    for (const [dx, dz] of DIRS) {
      const n = stepTo(blockAt, c, dx, dz);
      if (!n) continue;
      const key = n.x + ',' + n.y + ',' + n.z;
      if (seen.has(key)) continue;
      seen.add(key);
      n.s = c.s + 1;
      cells.push(n);
    }
  }
  return cells;
}

/** Rien de plein entre ses yeux et les nôtres, d'une case à l'autre ? Sans vue il ne gonfle pas. */
function sights(blockAt, q, n) {
  const dx = n.x - q.x, dy = n.y - q.y + 0.17, dz = n.z - q.z, k = Math.ceil(Math.hypot(dx, dy, dz) * 4);
  for (let i = 1; i < k; i++) if (full(blockAt(Math.floor(q.x + 0.5 + dx * i / k), Math.floor(q.y + 1.45 + dy * i / k), Math.floor(q.z + 0.5 + dz * i / k)))) return false;
  return true;
}

/**
 * Les creepers le long d'un trajet, au pire : `lit` par case = où chacun s'est arrêté pour gonfler. `next(avant, case)` complète la
 * case (`room` : au plus près où l'un d'eux peut être quand on y arrive) ; faux si l'un nous barre la route ou nous souffle.
 */
function pursuit({ blockAt, creepers, head = HEAD_START, light = LIGHT }) {
  const mobs = creepers.map((p) => ({ x: p.x, y: p.y, z: p.z, litMs: p.litMs, cells: null }));
  const far = (n, p) => Math.hypot(n.x + 0.5 - p.x, n.y - p.y, n.z + 0.5 - p.z);
  const gap = (m, n) => {
    const t = (n.steps + head) * PURSUIT, d = far(n, m);
    if (d - t >= SETTLE) return d - t;
    let best = Infinity;
    for (const q of m.cells || (m.cells = walkCells(blockAt, m))) {
      if (q.s / DIAG > t) break;
      const e = Math.hypot(n.x - q.x, n.y - q.y, n.z - q.z);
      if (e < best && (e >= light || sights(blockAt, q, n))) best = e;
    }
    return best;
  };
  return {
    first(n) {
      n.lit = mobs.map((m) => (m.litMs != null || gap(m, n) < light - 0.2 ? { s: -(m.litMs || 0) / STEP_MS, x: m.x, y: m.y, z: m.z } : null));
      n.room = Math.min(...mobs.map((m) => far(n, m)));
      return n;
    },
    next(c, n) {
      n.lit = []; n.room = Infinity;
      for (let i = 0; i < mobs.length; i++) {
        const m = mobs[i], was = c.lit[i];
        if (was) {
          const d = far(n, was);
          if (d <= PUT_OUT && (n.steps - was.s >= FUSE_STEPS ? d < BLAST : d < 1.5 && d < far(c, was))) return false;
          n.lit.push(d > PUT_OUT ? null : was); n.room = Math.min(n.room, d);
          continue;
        }
        const g = gap(m, n), d = far(n, m);
        n.room = Math.min(n.room, g);
        if (g >= light) { n.lit.push(null); continue; }
        if (g < 1.5 || d < far(c, m)) return false;                  // il y est avant nous, ou c'est nous qui allons vers lui
        const r = Math.min(1, light / d);
        n.lit.push({ s: n.steps, x: n.x + 0.5 + (m.x - n.x - 0.5) * r, y: n.y + (m.y - n.y) * r, z: n.z + 0.5 + (m.z - n.z - 0.5) * r });
      }
      return true;
    },
    /** S'arrêter là : personne n'y gonfle à portée, et il reste de quoi faire autre chose. */
    ends: (n, room = SETTLE) => n.room >= room && n.lit.every((l) => !l || far(n, l) >= BLAST),
  };
}

/**
 * PUR — la case où courir SANS creuser, ou null (cul-de-sac, monde inconnu). La première à ≥ `keep` blocs du creeper ;
 * à défaut la plus éloignée, si elle met hors de portée de la mèche. `stopAt(case)` (sorcière) : une case qui suffit déjà,
 * parce qu'elle sort de sa vue. `creepers` ({x, y, z, litMs} : tous, `creeper` compris) : ils marchent vers nous pendant la
 * course. → { x, y, z, steps, dist, path }
 */
function escapeRoute({ blockAt, self, creeper, creepers = null, foes = [], keep = ESCAPE_KEEP, stopAt = null } = {}) {
  if (typeof blockAt !== 'function' || !okPos(self) || !okPos(creeper)) return null;
  const all = creepers && creepers.length ? creepers.filter(okPos) : [creeper];
  const far = (c, p) => Math.hypot(c.x + 0.5 - p.x, c.y - p.y, c.z + 0.5 - p.z);
  const near = (c) => Math.min(...all.map((p) => far(c, p)));
  const chase = creepers ? pursuit({ blockAt, creepers: all }) : null;
  const start = { x: Math.floor(self.x), y: Math.floor(self.y + 0.01), z: Math.floor(self.z), steps: 0 };
  start.dist = near(start);
  if (chase) chase.first(start);
  const queue = [start];
  const seen = new Set([start.x + ',' + start.y + ',' + start.z]);
  let best = null;
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const c = queue[i];
    if (c.dist > start.dist && c.dist >= ESCAPE_MIN && (!best || c.dist > best.dist) && (!chase || chase.ends(c))) best = c;   // jamais un pas vers lui
    if (c.steps && stopAt && stopAt(c) && (!chase || chase.ends(c, SETTLE - 1))) { best = c; break; }
    if (best && best.dist >= keep) break;
    for (const [dx, dz] of DIRS) {
      const n = stepTo(blockAt, c, dx, dz);
      if (!n) continue;
      const key = n.x + ',' + n.y + ',' + n.z;
      if (seen.has(key)) continue;
      n.steps = c.steps + 1;
      n.prev = c;
      n.dist = near(n);
      if (chase) { if (!chase.next(c, n)) continue; }              // par un autre chemin, la case peut encore servir
      seen.add(key);
      if (!chase && n.dist < c.dist && n.dist < CREEPER_CLEAR + n.steps * CREEPER_PACE) continue;   // il y serait avant nous
      if (foes.some((f) => far(n, f) < FOE_CLEAR)) continue;
      queue.push(n);
    }
  }
  if (!best) return null;
  const path = [];
  for (let c = best; c && c.steps; c = c.prev) path.unshift({ x: c.x, y: c.y, z: c.z });
  return { x: best.x, y: best.y, z: best.z, steps: best.steps, dist: best.dist, path };
}

/**
 * PUR — le chemin à pied jusqu'à une case d'où on le touche (`hits(case)`), marches d'un bloc comprises : [] si on y est déjà,
 * null s'il n'y en a pas de court. Jamais en sautant dans un trou (`drop` blocs au plus) : on n'en ressort pas.
 */
function approachPath({ blockAt, self, hits, max = APPROACH_MAX, drop = 1 } = {}) {
  if (typeof blockAt !== 'function' || typeof hits !== 'function' || !okPos(self)) return null;
  const queue = [{ x: Math.floor(self.x), y: Math.floor(self.y + 0.01), z: Math.floor(self.z), steps: 0 }];
  const seen = new Set([queue[0].x + ',' + queue[0].y + ',' + queue[0].z]);
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i];
    if (hits(c)) {
      const path = [];
      for (let k = c; k.steps; k = k.prev) path.unshift({ x: k.x, y: k.y, z: k.z });
      return path;
    }
    if (c.steps >= max) continue;
    for (const [dx, dz] of DIRS) {
      const n = stepTo(blockAt, c, dx, dz);
      if (!n || n.y < c.y - drop) continue;
      const key = n.x + ',' + n.y + ',' + n.z;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(Object.assign(n, { steps: c.steps + 1, prev: c }));
    }
  }
  return null;
}

/** PUR — tout droit jusqu'à cette case, au même niveau, le corps (0,6 de large) toujours sur un sol sûr ? */
function lineOk(blockAt, self, cell) {
  const y = Math.floor(self.y + 0.01);
  if (cell.y !== y) return false;
  const dx = cell.x + 0.5 - self.x; const dz = cell.z + 0.5 - self.z;
  const n = Math.hypot(dx, dz);
  if (!(n > 0.05)) return true;
  for (let d = 0; ; d = Math.min(n, d + 0.4)) {
    for (const side of [-0.3, 0.3]) {
      const x = Math.floor(self.x + (dx * d - dz * side) / n); const z = Math.floor(self.z + (dz * d + dx * side) / n);
      const floor = blockAt(x, y - 1, z);
      if (!full(floor) || BAD.test(floor.name) || !open(blockAt(x, y, z)) || !open(blockAt(x, y + 1, z))) return false;
    }
    if (d >= n) return true;
  }
}

/**
 * PUR — où viser maintenant sur ce trajet, pour courir aux touches sans attendre le pathfinder : la case la plus lointaine
 * qu'on rejoint tout droit, sinon la suivante. `at` : le rang déjà atteint. → { at, x, z, jump, sprint } | null (arrivé)
 */
function steer({ blockAt, self, path, at = 0 } = {}) {
  if (!Array.isArray(path) || !path.length || !okPos(self)) return null;
  const fx = Math.floor(self.x); const fz = Math.floor(self.z);
  for (let k = path.length - 1; k >= at; k--) {
    if (path[k].x === fx && path[k].z === fz && Math.abs(path[k].y - self.y) < 1.3) { at = k + 1; break; }
  }
  if (at >= path.length) return null;
  let j = at;
  while (j + 1 < path.length && j < at + 5 && lineOk(blockAt, self, path[j + 1])) j++;
  const t = path[j];
  const dx = t.x + 0.5 - self.x; const dz = t.z + 0.5 - self.z; const n = Math.hypot(dx, dz) || 1;
  // Un virage au bord d'un vide ou d'une mare : l'élan emporterait un bloc trop loin, on y arrive au pas.
  const bx = Math.floor(t.x + 0.5 + dx / n); const bz = Math.floor(t.z + 0.5 + dz / n);
  const under = [1, 2, 3].map((k) => blockAt(bx, t.y - k, bz));
  const floor = under.find((b) => !open(b));
  const risky = open(blockAt(bx, t.y, bz)) && (!full(floor) || BAD.test(floor.name));
  return { at, x: t.x + 0.5, z: t.z + 0.5, jump: path[at].y > Math.floor(self.y + 0.01), sprint: !(n < 2 && risky) };
}

const OFF_PATH = 2.5;               // plus loin de ce qui reste du trajet, on ne le suit plus (un combat nous en a écartés)

/** Ce qui reste du trajet, les creepers là où ils sont maintenant : personne en travers ? (sans le pas perdu au départ) */
function pathHolds({ blockAt, self, path, at = 0, creepers }) {
  let k = -1, near = OFF_PATH;
  for (let i = at; i < path.length; i++) {
    const d = Math.hypot(path[i].x + 0.5 - self.x, path[i].y - self.y, path[i].z + 0.5 - self.z);
    if (d < near) { near = d; k = i; }
  }
  if (k < 0) return false;
  const chase = pursuit({ blockAt, creepers, head: 0, light: LIGHT - 0.4 });
  let c = chase.first({ x: Math.floor(self.x), y: Math.floor(self.y + 0.01), z: Math.floor(self.z), steps: 0 });
  for (let i = k; i < path.length; i++) {
    const n = { x: path[i].x, y: path[i].y, z: path[i].z, steps: i - k + 1 };
    if (!chase.next(c, n)) return false;
    c = n;
  }
  return true;
}

/**
 * PUR — garder le trajet en cours ? Le reposer sans raison coupe le pathfinder : arrêt, touches relâchées, minage annulé.
 * `creepers` : tous, pour juger le reste du trajet et pas seulement l'arrivée.
 */
function keepRoute({ dest, creeper, self, movedLast = Infinity, blockAt = null, at = 0, creepers = null } = {}) {
  if (!dest || !okPos(creeper) || !okPos(self)) return false;
  const gap = (p) => Math.hypot(dest.x + 0.5 - p.x, dest.y - p.y, dest.z + 0.5 - p.z);
  if (!(gap(self) > 1 && gap(creeper) >= ESCAPE_MIN && gap(self) < gap(creeper) && movedLast >= 0.8)) return false;
  return !creepers || !dest.path || pathHolds({ blockAt, self, path: dest.path, at, creepers });
}

/** PUR — combien de ms avant d'être à `radius` blocs de lui, en suivant ce trajet ; Infinity s'il n'y mène pas. */
function clearMs({ self, path, at = 0, creeper, radius = BLAST - 0.5 } = {}) {
  if (!okPos(self) || !okPos(creeper)) return Infinity;
  if (Math.hypot(self.x - creeper.x, self.y - creeper.y, self.z - creeper.z) >= radius) return 0;
  if (!Array.isArray(path)) return Infinity;
  for (let i = at; i < path.length; i++) {
    if (Math.hypot(path[i].x + 0.5 - creeper.x, path[i].y - creeper.y, path[i].z + 0.5 - creeper.z) >= radius) return (i - at + 1) * STEP_MS;
  }
  return Infinity;
}

const ZONE = Symbol.for('mca.creeperEscape.zone');
/**
 * Le trajet d'après contourne un creeper encore vivant : à moins de 7 blocs chaque pas coûte, à moins de 4 il coûte cher, et
 * casser un bloc près de lui aussi (c'est souvent notre mur). Jamais interdit (> 100) : le but peut être là. `foesNow()` →
 * positions, ou null. Idempotent.
 */
function installFoeZone(moves, foesNow) {
  if (!moves || !Array.isArray(moves.exclusionAreasStep) || typeof foesNow !== 'function') return false;
  if (moves[ZONE]) return true;
  moves[ZONE] = true;
  const cost = (near, far) => (b) => {
    const foes = foesNow();
    if (!foes || !b || !b.position) return 0;
    let c = 0;
    for (const p of foes) {
      if (Math.abs(b.position.y - p.y) > 4) continue;
      const d = Math.hypot(b.position.x + 0.5 - p.x, b.position.y - p.y, b.position.z + 0.5 - p.z);
      if (d < 7) c = Math.max(c, d < 4 ? near : far);
    }
    return c;
  };
  moves.exclusionAreasStep.push(cost(25, 4));
  if (Array.isArray(moves.exclusionAreasBreak)) moves.exclusionAreasBreak.push(cost(25, 0));
  return true;
}

module.exports = { installFoeZone, stepTo, escapeRoute, approachPath, keepRoute, clearMs, lineOk, steer, ESCAPE_MIN, ESCAPE_KEEP, BLAST };
