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

// ─── FERMER DERRIÈRE SOI (24/12, carteE6/NethBot1 1,31 → 1,64) ──────────────────────────────────
// Échappé à un zombie à la pelle de fer (9,8 PV par coup), il creuse son escalier de pierre et le laisse ouvert : le zombie y
// descend derrière lui, mort 18 s plus tard. Sur 1834 chantiers (64 parties), un monstre revient dans les 90 s pour 30 des 194
// ouverts moins de 30 s après un combat, 19 morts (10 %) ; pour 34 des 1640 autres, 17 morts (1 %).
const BEHIND_MS = 30000;        // pas revu depuis : il ne suit plus
const BEHIND_RADIUS = 24;
const BEHIND_SIGHT = 16;        // je le vois de si près : lui aussi
const BEHIND_MAX_CELLS = 3;     // plus : une salle, ou l'entrée à ciel ouvert. À la marche suivante

/** PUR : ce monstre peut-il arriver dans mon dos, moi qui creuse vers `dir` ? Devant, à ma hauteur, c'est le duel qui répond. */
function fromBehind(foe, me, dir) {
  const dx = foe.x - me.x, dy = foe.y - me.y, dz = foe.z - me.z;
  return Math.hypot(dx, dy, dz) <= BEHIND_RADIUS && (dy >= 2 || dx * dir.dx + dz * dir.dz <= 1);
}

/**
 * PUR : les cases à boucher autour d'un bot posé en `feet` qui creuse vers `dir`, dans l'ordre de la pose (le dessus en dernier).
 * `open` = cases ouvertes (nightSealCells) ; solid(c) = de quoi s'appuyer ; busy(c) = un corps y déborde.
 * [] = déjà fermé. null = pas ici : trop ouvert, rien contre quoi poser, ou quelqu'un dedans.
 */
function behindCells(open, { feet, dir, solid, busy = () => false, max = BEHIND_MAX_CELLS }) {
  const cells = open.filter((c) => c.x !== feet.x + dir.dx || c.z !== feet.z + dir.dz).sort((a, b) => a.y - b.y);
  if (cells.length > max) return null;
  const held = (c, i) => [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([x, y, z]) => {
    const n = { x: c.x + x, y: c.y + y, z: c.z + z };
    return cells.slice(0, i).some((q) => q.x === n.x && q.y === n.y && q.z === n.z) || solid(n);
  });
  return cells.every((c, i) => !busy(c) && held(c, i)) ? cells : null;
}

module.exports = { fromBehind, behindCells, BEHIND_MS, BEHIND_RADIUS, BEHIND_SIGHT, BEHIND_MAX_CELLS, plugWanted, plugSpot, PLUG_RADIUS, PLUG_FOES, PLUG_FOES_BRAVE, PLUG_HURT_HP, PLUG_MAX_HOLES, PLUG_MAX_STEPS };
