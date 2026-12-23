'use strict';
// BOUCHER LE PASSAGE AVANT DE FABRIQUER (23/12, carteC10/NethBot2, 6,02 → 6,70). Son escalier s'ouvre sur une grotte ; il y
// fabrique un four et deux pioches, 35 s au même endroit, avec deux squelettes cachés à 9 blocs, puis 3, 7, 9 monstres : mort.
// Un joueur pose deux ou trois blocs autour de lui, fabrique tranquille, et repart. Ce n'est pas un abri : il y travaille.
// Module PUR : la géométrie arrive par des fonctions, la pose est celle de la nuit (index.js, nightSealOpen / _nightFill).

const PLUG_RADIUS = 12;
const PLUG_FOES = 2;
const PLUG_FOES_BRAVE = 3;      // en armure et en forme, deux monstres ça se bat
const PLUG_HURT_HP = 10;        // blessé : un seul suffit
const PLUG_MAX_HOLES = 5;       // au-delà c'est une salle, pas un passage
const PLUG_MAX_STEPS = 6;
const PLUG_FOE_KEEP = 4;        // on ne va pas se fermer sous le nez d'un monstre

/** PUR : y a-t-il de quoi se méfier ? `foes` = distances des hostiles, cachés compris. */
function plugWanted({ foes = [], hp = 20, brave = false } = {}) {
  const near = foes.filter((d) => Number.isFinite(d) && d <= PLUG_RADIUS).length;
  return near >= (hp <= PLUG_HURT_HP ? 1 : brave ? PLUG_FOES_BRAVE : PLUG_FOES);
}

const _gap = (c, foes) => foes.reduce((m, f) => Math.min(m, Math.hypot(f.x - c.x - 0.5, f.y - c.y, f.z - c.z - 0.5)), Infinity);

/**
 * PUR : la case la plus proche qui se ferme en peu de blocs (ici, ou quelques marches plus haut).
 * standAt(c) → on y tient debout ; holesAt(c) → nombre de cases à boucher ; foes = positions ; blocks = blocs en poche.
 * Un pas vaut un demi-bloc posé. → { x, y, z, steps, holes } ou null.
 */
function plugSpot({ from, standAt, holesAt, foes = [], blocks = 0, maxSteps = PLUG_MAX_STEPS, maxHoles = PLUG_MAX_HOLES } = {}) {
  if (!from || typeof standAt !== 'function' || typeof holesAt !== 'function') return null;
  const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z), steps: 0 };
  const seen = new Set([start.x + ',' + start.y + ',' + start.z]);
  const gap0 = _gap(start, foes);
  let best = null;
  for (let queue = [start], i = 0; i < queue.length; i++) {
    const c = queue[i];
    if (best && c.steps / 2 >= best.cost) break;                       // plus loin ne peut plus être mieux
    const gap = _gap(c, foes);
    if (!c.steps || gap >= Math.max(PLUG_FOE_KEEP, Math.min(gap0, PLUG_RADIUS) - 1)) {
      const holes = holesAt(c);
      const cost = holes + c.steps / 2;
      if (Number.isFinite(holes) && holes <= maxHoles && holes <= blocks && (!best || cost < best.cost)) best = { x: c.x, y: c.y, z: c.z, steps: c.steps, holes, cost };
    }
    if (c.steps >= maxSteps) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1, -1]) {
        const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz, steps: c.steps + 1 };
        const k = n.x + ',' + n.y + ',' + n.z;
        if (seen.has(k) || !standAt(n)) continue;
        seen.add(k); queue.push(n);
        break;
      }
    }
  }
  if (!best) return null;
  delete best.cost;
  return best;
}

module.exports = { plugWanted, plugSpot, PLUG_RADIUS, PLUG_FOES, PLUG_FOES_BRAVE, PLUG_HURT_HP, PLUG_MAX_HOLES, PLUG_MAX_STEPS };
