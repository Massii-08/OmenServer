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

/**
 * PUR — la case où courir SANS creuser, ou null (cul-de-sac, monde inconnu). La première à ≥ `keep` blocs du creeper ;
 * à défaut la plus éloignée, si elle met hors de portée de la mèche. `stopAt(case)` (sorcière) : une case qui suffit déjà,
 * parce qu'elle sort de sa vue. → { x, y, z, steps, dist }
 */
function escapeRoute({ blockAt, self, creeper, foes = [], keep = ESCAPE_KEEP, stopAt = null } = {}) {
  if (typeof blockAt !== 'function' || !okPos(self) || !okPos(creeper)) return null;
  const far = (c, p) => Math.hypot(c.x + 0.5 - p.x, c.y - p.y, c.z + 0.5 - p.z);
  const start = { x: Math.floor(self.x), y: Math.floor(self.y + 0.01), z: Math.floor(self.z), steps: 0 };
  start.dist = far(start, creeper);
  const queue = [start];
  const seen = new Set([start.x + ',' + start.y + ',' + start.z]);
  let best = null;
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const c = queue[i];
    if (c.steps && c.dist >= ESCAPE_MIN && (!best || c.dist > best.dist)) best = c;
    if (c.steps && stopAt && stopAt(c)) { best = c; break; }
    if (best && best.dist >= keep) break;
    for (const [dx, dz] of DIRS) {
      const n = stepTo(blockAt, c, dx, dz);
      if (!n) continue;
      const key = n.x + ',' + n.y + ',' + n.z;
      if (seen.has(key)) continue;
      seen.add(key);
      n.steps = c.steps + 1;
      n.dist = far(n, creeper);
      if (n.dist < c.dist && n.dist < CREEPER_CLEAR + n.steps * CREEPER_PACE) continue;   // il y serait avant nous
      if (foes.some((f) => far(n, f) < FOE_CLEAR)) continue;
      queue.push(n);
    }
  }
  return best && { x: best.x, y: best.y, z: best.z, steps: best.steps, dist: best.dist };
}

/** PUR — garder le trajet en cours ? Le reposer sans raison coupe le pathfinder : arrêt, touches relâchées, minage annulé. */
function keepRoute({ dest, creeper, self, movedLast = Infinity } = {}) {
  if (!dest || !okPos(creeper) || !okPos(self)) return false;
  const gap = (p) => Math.hypot(dest.x + 0.5 - p.x, dest.y - p.y, dest.z + 0.5 - p.z);
  return gap(self) > 1 && gap(creeper) >= ESCAPE_MIN && gap(self) < gap(creeper) && movedLast >= 0.8;
}

module.exports = { stepTo, escapeRoute, keepRoute, ESCAPE_MIN, ESCAPE_KEEP };
