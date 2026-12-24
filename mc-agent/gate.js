'use strict';
// ─── FERMER LE PASSAGE DEVANT UN GROUPE (24/12) ──────────────────────────────────────────────────────────────────────
// carteB19/NethBot1 7,25 : cinq zombies, dont un à la pelle de fer, devant la galerie qu'il a creusée ; repli `away` droit dans la
// roche, `stuck`, mort (12 replis « stuck » dans les journaux, 7 morts dans les 9 s). Un joueur recule d'une case dans son boyau et
// pose UN bloc à ses pieds : sous un plafond de deux, plus un marcheur ne passe, aucun ne le touche (1,6 bloc au moins, ils frappent à
// 1,43), et lui les frappe par-dessus. Plafond plus haut, escalier, tireur dans le lot : deux blocs, et on s'en va.
// PUR : ni bot ni horloge. `blockAt(x, y, z)` → { name, boundingBox } | null. Câblage : index.js, crowdGo / gateTick.

const GATE_STEPS = 8;
const DETOUR = 24;              // pas : plus long que ça pour nous rejoindre, on a le temps de voir venir
const RUN = 4.3;                // nous, blocs/s
const WALK = 2.33;              // eux
const PLACE_S = 0.15;           // se tourner, changer d'objet, poser
const START_S = 0.2;            // calculer le chemin, prendre son élan
const ROOM = 1.15;              // au centre de la case à remplir : sa demi-largeur, celle du bloc, et 3 ticks de retard à l'écran
const GATE_CALM_MS = 2500;      // plus personne en vue : on rouvre et le travail reprend
const GATE_IDLE_MS = 6000;      // en vue mais ils ne viennent pas sur l'épée : pareil
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BAD = /lava|water|fire|magma|cactus|sweet_berry|powder_snow|wither_rose/;
const SOFT = /^((cave_|void_)?air|short_grass|tall_grass|fern|large_fern|dead_bush|snow|vine|glow_lichen|hanging_roots)$/;   // un bloc s'y pose
const key = (x, y, z) => x + ',' + y + ',' + z;

/** Le terrain lu une fois ; `shut` = cases qu'on aurait remplies. */
function terrain(blockAt) {
  const memo = new Map();
  const at = (x, y, z) => { const k = key(x, y, z); let b = memo.get(k); if (b === undefined) memo.set(k, b = blockAt(x, y, z) || null); return b; };
  const view = (shut) => {
    const full = (x, y, z) => { if (shut && shut.has(key(x, y, z))) return true; const b = at(x, y, z); return !b || b.boundingBox === 'block'; };
    const stand = (x, y, z) => !full(x, y, z) && !full(x, y + 1, z) && full(x, y - 1, z);
    /** Les cases où mène un pas : à plat, une marche, ou une chute de trois. */
    const next = (n) => {
      const out = [];
      for (const [dx, dz] of DIRS) {
        const x = n.x + dx, z = n.z + dz;
        if (stand(x, n.y, z)) out.push({ x, y: n.y, z });
        else if (!full(n.x, n.y + 2, n.z) && stand(x, n.y + 1, z)) out.push({ x, y: n.y + 1, z });
        else if (!full(x, n.y, z) && !full(x, n.y + 1, z)) {
          for (let y = n.y - 1; y >= n.y - 3 && !full(x, y, z); y--) if (full(x, y - 1, z)) { out.push({ x, y, z }); break; }
        }
      }
      return out;
    };
    return { full, stand, next };
  };
  return { at, view };
}

/** La case où il se tient, même à cheval sur un bord. */
function cellOf(v, p) {
  const x = Math.floor(p.x), y = Math.floor(p.y + 0.01), z = Math.floor(p.z);
  for (const [dx, dz] of [[0, 0], ...DIRS]) for (const dy of [0, -1, -2, 1]) if (v.stand(x + dx, y + dy, z + dz)) return { x: x + dx, y: y + dy, z: z + dz };
  return { x, y, z };
}

/** Jusqu'où vont-ils, et en combien de pas ? Map case → pas. */
function flood(v, starts) {
  const steps = new Map();
  const queue = [];
  for (const s of starts) { const k = key(s.x, s.y, s.z); if (!steps.has(k)) { steps.set(k, 0); queue.push(s); } }
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i], d = steps.get(key(n.x, n.y, n.z));
    if (d >= DETOUR) continue;
    for (const m of v.next(n)) { const k = key(m.x, m.y, m.z); if (!steps.has(k)) { steps.set(k, d + 1); queue.push(m); } }
  }
  return steps;
}

/** Les cases d'où un marcheur nous frappe en `s`, atteintes par eux : { side: [celles d'à côté], corner: en diagonale ? }. */
function threats(steps, s) {
  const side = [];
  let corner = false;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) {
    const d = steps.get(key(s.x + dx, s.y + dy, s.z + dz));
    if (d === undefined || (!dx && !dz)) continue;
    if (dx && dz) corner = true; else side.push({ x: s.x + dx, y: s.y + dy, z: s.z + dz, d });
  }
  return { side: side.sort((a, b) => a.d - b.d), corner };
}

/**
 * PUR — où se tenir et quoi fermer pour qu'aucun marcheur ne nous atteigne ? La case la plus proche qui convient.
 * @param {{blockAt:Function, self:{x,y,z}, foes:Array<{x,y,z}>, maxSteps?:number, blocks?:number, shut?:boolean}} o
 *   foes[].pace = blocs/s (un bébé : 5,2) ; blocks = blocs en poche ; shut = fermer pieds ET tête (tireur, bébé, creeper)
 * → { stand, cells (0 à 4), steps, slit } | null ; slit = on peut frapper par-dessus
 */
function gateSpot({ blockAt, self, foes = [], maxSteps = GATE_STEPS, blocks = 64, shut = false } = {}) {
  if (!self || !foes.length || typeof blockAt !== 'function') return null;
  const land = terrain(blockAt);
  const open = land.view(null);
  const starts = foes.map((f) => cellOf(open, f));
  const pace = Math.max(WALK, ...foes.map((f) => f.pace || 0));
  const theirs = flood(open, starts);
  const from = Object.assign(cellOf(open, self), { steps: 0 });
  const seen = new Set([key(from.x, from.y, from.z)]);
  const queue = [from];
  let best = null, bestFar = -1;                                                             // à pas égaux, le plus loin d'eux
  for (let i = 0; i < queue.length; i++) {
    const s = queue[i];
    if (best && s.steps > best.steps) break;
    const g = closeAt(s);
    if (g) { const far = theirs.get(key(s.x, s.y, s.z)); if (far === undefined || far > bestFar) { best = g; bestFar = far === undefined ? Infinity : far; } continue; }
    if (best || s.steps >= maxSteps) continue;
    for (const n of open.next(s)) {
      const k = key(n.x, n.y, n.z), d = theirs.get(k), steps = s.steps + 1;
      if (seen.has(k) || (d !== undefined && d / pace <= steps / RUN + 0.2)) continue;      // ils y sont avant nous
      if ([-1, 0, 1].some((dy) => { const b = land.at(n.x, n.y + dy, n.z); return b && BAD.test(b.name); })) continue;
      seen.add(k); queue.push(Object.assign(n, { steps }));
    }
  }
  return best;

  /** Fermer ici ? Une colonne à la fois, la plus menacée d'abord. */
  function closeAt(s) {
    const first = threats(theirs, s);
    if (first.corner || first.side.length > 2) return null;
    const ms = (s.steps ? START_S : 0) + s.steps / RUN + PLACE_S;                            // l'un d'eux y sera avant le bloc ?
    if (first.side.some((n) => foes.some((f) => Math.max(Math.hypot(f.x - n.x - 0.5, f.z - n.z - 0.5), n.d - 1.5) - ROOM < ms * pace))) return null;
    const filled = new Set(), cells = [];
    let slit = !shut;
    for (let round = 0; round < 3; round++) {
      const t = round ? threats(flood(land.view(filled), starts), s) : first;
      if (t.corner) return null;
      if (!t.side.length) return cells.length ? { stand: { x: s.x, y: s.y, z: s.z }, cells, steps: s.steps, slit } : null;
      const n = t.side[0], col = (dy) => ({ x: n.x, y: n.y + dy, z: n.z });
      const feet = col(0), head = col(1);
      let done = null;
      for (const add of n.y === s.y ? (shut ? [[feet, head]] : [[feet], [feet, head]]) : [[head], [feet, head]]) {
        if (cells.length + add.length > blocks || add.some((c) => { const b = land.at(c.x, c.y, c.z); return !b || (b.boundingBox !== 'block' && !SOFT.test(b.name)); })) continue;
        const trial = new Set(filled);
        for (const c of add) trial.add(key(c.x, c.y, c.z));
        const left = threats(flood(land.view(trial), starts), s);
        if (!left.corner && !left.side.some((m) => m.x === n.x && m.z === n.z)) { done = add; break; }
      }
      if (!done) return null;
      if (done.length > 1 || done[0] !== feet) slit = false;
      for (const c of done) { filled.add(key(c.x, c.y, c.z)); cells.push(c); }
    }
    return null;
  }
}

/** PUR — ce passage est-il encore fermé, et nous derrière ? */
function gateFits({ gate, self, blockAt } = {}) {
  if (!gate || !self) return false;
  const s = gate.stand;
  if (Math.abs(self.x - s.x - 0.5) > 0.8 || Math.abs(self.z - s.z - 0.5) > 0.8 || Math.abs(self.y - s.y) > 1) return false;
  return gate.cells.every((c) => { const b = blockAt(c.x, c.y, c.z); return !!b && b.boundingBox === 'block'; });
}

module.exports = { gateSpot, gateFits, GATE_STEPS, GATE_CALM_MS, GATE_IDLE_MS };
