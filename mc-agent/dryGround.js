'use strict';
// SOL SEC POUR UN SIGNET (secp1, 23/12) — `safe` reposé au fond de l'abri de nuit (y 62), noyé ensuite : chaque
// secours ramenait le bot dans l'eau, deux morts en 6 min. Les gardes ne regardaient que les pieds DU BOT (« pas
// dans l'eau »), jamais ce qu'il y a dessous, à côté, ni si l'on est dans un trou.
// Module PUR : lit des blocs par `blockAt({x,y,z})`, ne touche à rien. Bloc illisible → ne condamne jamais.

const { enclosed } = require('./footReach');

const WET_NAMES = new Set(['water', 'flowing_water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']);
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SAFE_RADIUS = 2;    // le serveur décale l'arrivée d'un /home : 2 blocs mesurés sur secp1 (86 → 88)
const WORK_RADIUS = 1;    // chantier profond : seule l'eau qui touche compte
const FLOOR_DEPTH = 4;    // eau sous un plancher mince : même colonne

function isWet(b) {
  if (!b) return false;
  if (WET_NAMES.has(b.name)) return true;
  if (b.isWaterlogged === true) return true;
  try { const p = typeof b.getProperties === 'function' ? b.getProperties() : null; return !!(p && p.waterlogged === true); } catch (e) { return false; }
}
const isFull = (b) => !!b && b.boundingBox === 'block' && !isWet(b);
const isCanopy = (b) => !!b && /_leaves$/.test(b.name || '');
const isOpen = (b) => !!b && !isWet(b) && b.name !== 'lava' && b.boundingBox !== 'block';

function cellOf(pos) { return { x: Math.floor(pos.x), y: Math.floor(pos.y + 0.001), z: Math.floor(pos.z) }; }

/**
 * Peut-on poser un signet ici ? → { ok: true|false|null, why }. ok:null = pieds ou sol illisibles.
 * why : in_water | over_water | near_water | pit (murs de tous côtés, plafond, ou nulle part où aller à pied) | no_floor.
 * opts : radius (eau à côté), pit (refuser un trou ; à ne demander qu'en surface).
 */
function drySpot(blockAt, pos, opts = {}) {
  if (typeof blockAt !== 'function' || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return { ok: null, why: 'unknown' };
  const c = cellOf(pos);
  const at = (dx, dy, dz) => { try { return blockAt({ x: c.x + dx, y: c.y + dy, z: c.z + dz }) || null; } catch (e) { return null; } };
  const feet = at(0, 0, 0);
  if (isWet(feet) || isWet(at(0, 1, 0))) return { ok: false, why: 'in_water' };
  for (let d = 1; d <= FLOOR_DEPTH; d++) if (isWet(at(0, -d, 0))) return { ok: false, why: 'over_water' };
  const r = Number.isFinite(opts.radius) ? opts.radius : SAFE_RADIUS;
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -r; dy <= 1; dy++) {
    if (isWet(at(dx, dy, dz))) return { ok: false, why: 'near_water' };
  }
  const floor = at(0, -1, 0);
  if (!feet || !floor) return { ok: null, why: 'unknown' };
  if (opts.pit && !isFull(feet)) {   // pieds « pleins » = lecture incohérente : on ne juge pas le trou
    const solid = (b) => isFull(b) && !isCanopy(b);
    if (SIDES.every(([dx, dz]) => solid(at(dx, 0, dz)))) return { ok: false, why: 'pit' };
    if ([2, 3].some((dy) => solid(at(0, dy, 0)))) return { ok: false, why: 'pit' };
    if (enclosed((x, y, z) => at(x - c.x, y - c.y, z - c.z), c)) return { ok: false, why: 'pit' };   // fosse à la paroi percée (carteC7)
  }
  if (opts.floor && !isFull(floor)) return { ok: false, why: 'no_floor' };
  return { ok: true, why: null };
}

/** Case sèche, à sol plein et à l'air libre la plus proche, à pied (≤ `radius` blocs, dénivelé ≤ 3). null sinon. */
function findDrySpot(blockAt, pos, opts = {}) {
  if (!pos || typeof blockAt !== 'function') return null;
  const c = cellOf(pos);
  const R = opts.radius || 8;
  const cells = [];
  for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) {
    const d = Math.hypot(dx, dz);
    if (d <= R) cells.push([dx, dz, d]);
  }
  cells.sort((a, b) => a[2] - b[2]);
  const at = (x, y, z) => { try { return blockAt({ x, y, z }) || null; } catch (e) { return null; } };
  for (const [dx, dz] of cells) for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
    const p = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
    if (!isFull(at(p.x, p.y - 1, p.z)) || isCanopy(at(p.x, p.y - 1, p.z))) continue;
    if (!isOpen(at(p.x, p.y, p.z)) || !isOpen(at(p.x, p.y + 1, p.z))) continue;
    if ((!opts.accept || opts.accept(p)) && drySpot(blockAt, p, { radius: SAFE_RADIUS, pit: true, floor: true }).ok === true) return p;
  }
  return null;
}

/**
 * Surface à portée de nage ? Remonte la colonne depuis la tête : que de l'eau, puis de l'air → nombre de blocs
 * d'eau à traverser (0 = tête déjà à l'air). Plafond, bloc illisible ou trop profond → null.
 */
function waterAbove(blockAt, pos, max = 12) {
  if (typeof blockAt !== 'function' || !pos) return null;
  const x = Math.floor(pos.x); const z = Math.floor(pos.z); const y = Math.floor(pos.y + 1.62);
  for (let i = 0; i <= max; i++) {
    let b = null;
    try { b = blockAt({ x, y: y + i, z }); } catch (e) { b = null; }
    if (!b) return null;
    if (isWet(b)) continue;
    return b.boundingBox === 'block' ? null : i;
  }
  return null;
}

module.exports = { drySpot, findDrySpot, waterAbove, isWet, SAFE_RADIUS, WORK_RADIUS };
