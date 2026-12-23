'use strict';
// ─── PLUSIEURS MONSTRES (23/12) ─────────────────────────────────────────────────────────────────
// rdvp1/NethBot1, 4 pièces de fer, 43,33 min : 2 zombies et 2 araignées, 6 coups donnés à la bonne cadence sur UN
// zombie, 17,2 PV perdus en 6 s, combat lâché à 6,2 PV. Le duel regarde celui qu'on frappe ; ici on compte ceux qui
// peuvent frapper. Un joueur entouré recule AVANT d'être entamé : dans un couloir où un seul l'atteint, sinon il court.
// PUR : ni bot ni horloge. Câblage : index.js, section DUEL.

const CROWD_RADIUS = 6;
const MELEE = new Set(['zombie', 'husk', 'zombie_villager', 'drowned', 'spider', 'cave_spider', 'silverfish', 'vindicator', 'wither_skeleton']);
const FAST = new Set(['spider', 'cave_spider']);     // aussi rapides qu'un sprint : on ne les sème pas longtemps
const RETREAT_MAX_MS = 5000;
const REST_MS = 6000;               // repli fini : pas un autre tout de suite
const CLEAR_REST_MS = 500;          // semés : s'ils reviennent, on repart aussitôt
const PURSUIT_DIST = CROWD_RADIUS + 3;
const CLOSE_DIST = 6;               // au bout du trajet, un poursuivant à cette distance : on continue
const LEGS_MAX = 3;
const RUNS_MAX = 3;                 // autant de replis en RUNS_MS : ils nous retrouvent, on fait face
const RUNS_MS = 30000;

// Dégâts en Hard (x1,5) avant armure. dig1/NethBot3 : 2 coups de 9,594 PV = pelle de fer (9,75) sous 2 points d'armure.
const BASE = { zombie: 3, husk: 3, zombie_villager: 3, drowned: 3, spider: 2, cave_spider: 2, silverfish: 1, vindicator: 5, wither_skeleton: 5 };
const HELD = { iron_sword: 5, iron_shovel: 3.5, trident: 8, stone_sword: 4, iron_axe: 8, golden_sword: 3, wooden_sword: 3, diamond_sword: 6 };
/** PUR — PV retirés par un coup de ce mob, armure du bot comprise (0-20 points). */
function mobHit(name, held, armorPts = 0) {
  const d = ((BASE[name] || 3) + (HELD[held] || 0)) * 1.5;
  const a = Math.min(20, Math.max(armorPts / 5, armorPts - d / 2));
  return Math.round(d * (1 - a / 25) * 10) / 10;
}

const HEAVY_HIT = 7;                // zombie armé : 2-3 coups suffisent
/** PV sous lesquels on se replie devant `n` ennemis. */
function retreatBelow(n, armorPieces, worstHit) {
  const armored = armorPieces >= 3;
  if (n >= 3) return armored ? 16 : 21;
  if (n === 2) return (armored ? 12 : 16) + (worstHit >= HEAVY_HIT ? 3 : 0);
  return worstHit >= HEAVY_HIT ? 14 : 0;
}

/**
 * PUR — tenir ou se replier ? `foes` = [{ name, held, x, y, z }] de mêlée, visibles, à ≤ CROWD_RADIUS.
 * → { act: 'hold' | 'retreat', n, worstHit }. Un seul ennemi déjà collé : on finit le duel (fuir = coups dans le dos).
 */
function crowdPlan({ foes = [], self, hp, armorPieces = 0, armorPts = 0 } = {}) {
  const near = foes.filter((f) => MELEE.has(f.name));
  const n = near.length;
  const worstHit = near.reduce((m, f) => Math.max(m, mobHit(f.name, f.held, armorPts)), 0);
  const out = { act: 'hold', n, worstHit };
  if (!n || !self || !Number.isFinite(hp)) return out;
  const d = Math.min(...near.map((f) => Math.hypot(f.x - self.x, f.y - self.y, f.z - self.z)));
  if (n === 1 && d <= 3.5) return out;
  if (hp < retreatBelow(n, armorPieces, worstHit)) out.act = 'retreat';
  return out;
}

const BAD = /lava|water|fire|magma|cactus|sweet_berry|powder_snow|wither_rose/;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const solid = (b) => !!b && b.boundingBox === 'block';
const free = (b) => !!b && b.boundingBox !== 'block' && !BAD.test(b.name);

/**
 * PUR — la case debout la plus proche où UN SEUL peut m'atteindre (un seul côté ouvert), que j'atteins avant eux.
 * `blockAt(x,y,z)` ; bloc inconnu = pas retenu. → { x, y, z } | null.
 */
function chokeSpot(blockAt, self, foes, { radius = 6 } = {}) {
  const X = Math.floor(self.x); const Y = Math.floor(self.y + 0.01); const Z = Math.floor(self.z);
  let best = null; let bestD = Infinity;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
    const x = X + dx; const y = Y + dy; const z = Z + dz;
    const d = Math.hypot(dx, dy, dz);
    if (d > radius || d >= bestD) continue;
    if (foes.some((f) => Math.hypot(f.x - x - 0.5, f.y - y, f.z - z - 0.5) <= d + 1)) continue;
    const floor = blockAt(x, y - 1, z);
    if (!solid(floor) || BAD.test(floor.name) || !free(blockAt(x, y, z)) || !free(blockAt(x, y + 1, z))) continue;
    let open = 0; let unknown = false;
    for (const [ax, az] of DIRS) {
      const a = blockAt(x + ax, y, z + az); const b = blockAt(x + ax, y + 1, z + az);
      if (!a || !b) { unknown = true; break; }
      if (!solid(a) || !solid(b)) open++;
    }
    if (unknown || open !== 1) continue;
    best = { x, y, z }; bestD = d;
  }
  return best;
}

/** PUR — le cap qui s'éloigne le mieux de TOUS (fuir le plus proche jetait le bot dans les bras des autres). */
function awayPoint(self, foes, dist = 14) {
  let best = null; let bestS = -Infinity;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const at = (r) => ({ x: self.x + Math.cos(a) * r, z: self.z + Math.sin(a) * r });
    const gap = (p) => Math.min(...foes.map((f) => Math.hypot(f.x - p.x, f.z - p.z)));
    const s = Math.min(gap(at(2)), gap(at(4))) * 2 + gap(at(dist));
    if (s > bestS) { bestS = s; best = at(dist); }
  }
  return best;
}

/** PUR — où se replier ? Sans sprint (faim ≤ 6) ou devant des araignées, seul un couloir vaut le coup. null = tenir. */
function retreatTarget({ blockAt, self, foes, food = 20, route = null } = {}) {
  const spot = chokeSpot(blockAt, self, foes);
  if (spot) return Object.assign({ kind: 'choke' }, spot);
  if (food <= 6 || foes.every((f) => FAST.has(f.name))) return null;
  const way = route && route();                             // un couloir ouvert, sans rien creuser
  if (way) return { kind: 'run', x: way.x, y: way.y, z: way.z };
  return Object.assign({ kind: 'away' }, awayPoint(self, foes));
}

/** PUR — le repli en cours est-il fini ? null = non, sinon 'arrived' | 'clear' | 'stuck' | 'max'. */
function retreatDone({ target, self, foesNear, elapsedMs, movedLast = Infinity } = {}) {
  if (!foesNear) return 'clear';
  const mid = target.kind === 'away' ? 0 : 0.5;              // 'choke' et 'run' visent une case, 'away' un point
  if (Math.hypot(target.x + mid - self.x, target.z + mid - self.z) <= ({ choke: 0.6, run: 1 }[target.kind] || 2)) return 'arrived';
  if (elapsedMs >= 1200 && movedLast < 1) return 'stuck';
  return elapsedMs >= RETREAT_MAX_MS ? 'max' : null;
}

/**
 * PUR — les poursuivants encore proches : ceux qu'on voit, et ceux qu'on a vus pendant CE repli même cachés par un coin.
 * carteB3/NethBot2 7,73 : `clear` dès le premier virage, les zombies à 2 blocs ; le bot s'arrêtait et perdait 9 PV.
 * `foes` = [{ id, x, y, z, seen }] ; `known` = Set d'id, complété ici.
 */
function pursuers(foes, known, self) {
  for (const f of foes) if (f.seen) known.add(f.id);
  return foes.filter((f) => known.has(f.id) && Math.hypot(f.x - self.x, f.y - self.y, f.z - self.z) <= PURSUIT_DIST);
}

/** PUR — au bout d'un trajet, repartir pour un autre ? Toujours talonnés, encore du souffle, et on avançait. */
function retreatAgain({ why, kind, near = [], self, legs = 1, food = 20 } = {}) {
  if ((why !== 'arrived' && why !== 'max') || kind === 'choke' || legs >= LEGS_MAX || food <= 6) return false;
  return near.some((f) => Math.hypot(f.x - self.x, f.y - self.y, f.z - self.z) <= CLOSE_DIST);
}

/** PUR — le repli est fini : combien de temps sans en refaire un, et fait-on face ? */
function afterRetreat({ why, runs = 1 } = {}) {
  if (why === 'preempted') return { restMs: REST_MS, fight: false };
  if (why === 'clear' && runs < RUNS_MAX) return { restMs: CLEAR_REST_MS, fight: false };
  return { restMs: REST_MS, fight: true };
}

module.exports = { pursuers, retreatAgain, afterRetreat, PURSUIT_DIST, RUNS_MS, crowdPlan, chokeSpot, awayPoint, retreatTarget, retreatDone, mobHit, retreatBelow, MELEE, CROWD_RADIUS, REST_MS, RETREAT_MAX_MS, HEAVY_HIT };
