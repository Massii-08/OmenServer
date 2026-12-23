'use strict';
// ─── NE PAS TOMBER QUAND ON N'EN A PLUS LES MOYENS, NI DANS LA LAVE (23/12) ─────────────────────
// carteB3/NethBot1 23,71 : 5,4 PV, chute libre de y 62 à y 35 pendant la chasse. carteC2/NethBot3 80,01 : 1,7 PV, y 85 → 69.
// Sur du dur, `maxDropDown` = 4 s'arrête à 3 blocs de chute, sans dégât ; mais une chute dans l'EAU n'a aucune limite
// chez mineflayer-pathfinder (`infiniteLiquidDropdownDistance`) — un pas à côté, et c'est
// le fond du ravin. S'y ajoute l'élan : un sprint déborde du chemin. Un joueur blessé s'accroupit au bord ; le jeu
// interdit alors de tomber. Même geste au bord d'une mare de lave, quels que soient les PV.
// PUR : `blockAt(x, y, z)` et les PV sont injectés. Câblage : index.js (Movements d'onSpawn, physicsTick).

const CAREFUL_HP = 8;
const HP_MARGIN = 4;                // une chute ne doit jamais laisser moins que ça
const FRAIL_HP = 6;                 // en dessous (escp1/NethBot1 et 2 : 1,7 et 1 PV, tués par 5 et 7 blocs) : aucun saut par-dessus un trou
const WALK_DROP = 6;                // en pleine forme : au-delà, on ne marche pas dans le vide
const SCAN_DOWN = 24;
const LOOK_AHEAD_TICKS = 2.5;
const GUARDED = Symbol.for('mca.edgeGuard.guarded');

const isLava = (b) => !!b && (b.name === 'lava' || b.name === 'flowing_lava');
const isFull = (b) => !!b && b.boundingBox === 'block';
const isWater = (b) => !!b && (b.name === 'water' || b.name === 'flowing_water');

/** PUR — hauteur de chute permise avec ces PV (3 blocs = sans dégât). PV inconnus : pas de limite de plus. */
function safeDrop(hp) {
  if (!Number.isFinite(hp)) return Infinity;
  return hp <= CAREFUL_HP ? 3 : 3 + Math.floor(hp - HP_MARGIN);
}

/** PUR — sous la case (x, y, z) des pieds : { depth, on: 'floor' | 'water' | 'lava' | 'void' | 'unknown' }. */
function below(blockAt, x, y, z, max = SCAN_DOWN) {
  for (let d = 0; d <= max; d++) {
    const b = blockAt(x, y - d, z);
    if (!b) return { depth: d, on: 'unknown' };
    if (isLava(b)) return { depth: d, on: 'lava' };
    if (isWater(b)) return { depth: d, on: 'water' };
    if (isFull(b)) return { depth: Math.max(0, d - 1), on: 'floor' };
  }
  return { depth: max, on: 'void' };
}

/**
 * PUR — un trou où l'on ne va pas. En forme aussi (carteC3/NethBot3 24,27 : y 8 → −18 après un filon), l'eau exceptée.
 * Même règle pour le bord et pour les sauts : freiné au bord d'un trou qu'il voulait sauter, le bot tomberait dedans.
 */
function tooDeep(b, hp) {
  if (b.on === 'unknown' || !Number.isFinite(hp)) return false;
  return hp <= CAREFUL_HP ? b.depth > safeDrop(hp) : b.on !== 'water' && b.depth > WALK_DROP;
}

/**
 * PUR — l'élan du bot (`vel`, blocs par tick) l'emmène-t-il au-dessus de la lave ou d'une chute trop chère ?
 * → null | 'lava' | 'fall'. En pleine forme, seule une vraie chute compte (les sauts ne passent pas par ici).
 */
function edgeHazard({ blockAt, pos, vel, hp } = {}) {
  if (typeof blockAt !== 'function' || !pos || !vel) return null;
  const n = Math.hypot(vel.x, vel.z);
  // Au moins un demi-bloc devant : au pas accroupi, l'élan retombe et le geste se relâcherait au bord même. À l'arrêt, la
  // case sous le corps : accroupi, il déborde du bord d'un tiers de bloc, et tomberait en se relevant.
  const k = n > 0.03 ? Math.max(0.5, n * LOOK_AHEAD_TICKS) / n : 0;
  const x = Math.floor(pos.x + vel.x * k); const z = Math.floor(pos.z + vel.z * k); const y = Math.floor(pos.y + 0.01);
  if (isFull(blockAt(x, y, z))) return null;               // un mur : on n'y tombera pas
  const b = below(blockAt, x, y, z);
  if (b.on === 'lava') return 'lava';
  return tooDeep(b, hp) ? 'fall' : null;
}

/**
 * Refuse dans une Movements les descentes trop chères pour les PV du moment, eau comprise, et les sauts par-dessus la
 * lave ou d'un trou profond. Lu à chaque calcul, donc aucun réglage à rendre. Idempotent ; les copies
 * `Object.assign` (withTempMovements) en héritent. `blockAt` reçoit x, y, z.
 */
function installFallGuard(moves, blockAt, hp) {
  if (!moves || typeof blockAt !== 'function' || typeof hp !== 'function') return false;
  if (moves[GUARDED]) return true;
  const wrap = (meth, keep) => {
    const base = moves[meth];
    if (typeof base !== 'function') return;
    moves[meth] = function fallGuarded(...args) {
      const list = args[args.length - 1];
      const before = Array.isArray(list) ? list.length : 0;
      const out = base.apply(this, args);
      if (Array.isArray(list)) {
        for (let i = list.length - 1; i >= before; i--) if (!keep(args[0], list[i])) list.splice(i, 1);
      }
      return out;
    };
  };
  const dropOk = (node, mv) => node.y - mv.y <= safeDrop(hp());
  wrap('getMoveDropDown', dropOk);
  wrap('getMoveDown', dropOk);
  wrap('getMoveParkourForward', (node, mv) => {
    if (hp() < FRAIL_HP) return false;
    const n = Math.max(Math.abs(mv.x - node.x), Math.abs(mv.z - node.z));
    const dx = Math.sign(mv.x - node.x); const dz = Math.sign(mv.z - node.z);
    for (let i = 1; i < n; i++) {
      const b = below(blockAt, node.x + dx * i, node.y, node.z + dz * i);
      if (b.on === 'lava') return false;
      if (tooDeep(b, hp())) return false;
    }
    return true;
  });
  moves[GUARDED] = true;
  return true;
}

module.exports = { safeDrop, below, edgeHazard, installFallGuard, CAREFUL_HP };
