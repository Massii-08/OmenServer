'use strict';
// ─── LE COUP CRITIQUE : FRAPPER EN RETOMBANT D'UN SAUT (24/12) ─────────────────────────────────────
// Aucun de nos combats n'en faisait. Mesuré sur Paper 1.21.4 (PV du creeper avant et après, 6 coups par case) : ×1,5 dès qu'on
// retombe, à la hache comme à l'épée ; rien en montant, rien en sprint. La hache de pierre passe de 9 à 13,5 : un coup et un
// critique tuent un creeper, un squelette ou un zombie (20 PV), au lieu de quatre coups d'épée.
// Le serveur rejoue la chute entre deux positions reçues : près du sol, un coup parti 25 ms après la nôtre est simple. Il part donc
// juste après elle (index.js, wireDuel : 115 critiques sur 116), et jamais au dernier tick en l'air.
// Le saut est joué d'avance dans la vraie physique : le plafond, l'élan et les marches y sont. Câblage : index.js, critLeap.

const { PlayerState } = require('prismarine-physics');

const CRIT = 1.5;
const TICK_MS = 50;
const MAX_TICKS = 12;            // un saut sur du plat ; plus bas, on tombe déjà d'une marche
const MIN_RISE = 0.9;            // plafond bas : le saut dure trois ticks, dont un seul en descente
const TRACK_MS = 500;
const STOPPED_MS = 250;          // pas de position nouvelle depuis : il ne marche plus
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];

/** PUR — retombe-t-on, aux yeux du serveur aussi ? La vitesse lue est celle du tick suivant : au sommet elle est déjà négative. */
const falling = ({ onGround, vy }) => !onGround && vy < -0.1;

/** PUR — la place de sauter : rien de plein deux cases au-dessus des pieds, sous toute la largeur du corps. */
function headroom(blockAt, p) {
  const y = Math.floor(p.y + 0.01) + 2;
  return [-0.3, 0.3].every((a) => [-0.3, 0.3].every((b) => { const q = blockAt(Math.floor(p.x + a), y, Math.floor(p.z + b)); return !!q && q.boundingBox !== 'block'; }));
}

/**
 * Touche saut maintenant : à quel tick le coup partirait-il en retombant ? → 6 à 10, ou null (plafond bas, posé trop tôt, jamais possible).
 * `keys` : les touches tenues en l'air ; `can(pos, ms)` : chargé et à portée, de là, à cet instant ?
 */
function critTick(bot, { keys = {}, yaw = bot.entity.yaw, can, run = (st, w) => bot.physics.simulatePlayer(st, w) } = {}) {
  const control = {}; for (const k of KEYS) control[k] = !!keys[k];
  control.jump = true;
  const world = { getBlock: (p) => bot.blockAt(p, false) };
  const st = new PlayerState(bot, control); st.yaw = yaw;
  const y0 = st.pos.y;
  let top = y0, was = null;                                // was : en descente au tick d'avant, et toujours en l'air à celui-ci
  for (let i = 1; i <= MAX_TICKS; i++) {
    const y = st.pos.y;
    run(st, world);
    control.jump = false;
    if (st.onGround || st.isInWater || st.isInLava) return null;
    if (was && can(was, (i - 1) * TICK_MS)) return i - 1;
    top = Math.max(top, st.pos.y);
    was = st.pos.y < y && top - y0 >= MIN_RISE ? { x: st.pos.x, y: st.pos.y, z: st.pos.z } : null;
  }
  return null;
}

/**
 * Où sera ce monstre ? Le serveur n'envoie sa position que tous les trois ticks : la vitesse se lit d'une position nouvelle à
 * l'autre. → { x, z } en blocs/s ; age : depuis combien de ms la dernière position est arrivée.
 */
function createTrack() {
  let id = null, at = [];
  return {
    see(e, now) {
      const p = e.position, last = at[at.length - 1];
      if (e.id !== id) { id = e.id; at = []; }
      if (!at.length || p.x !== last.x || p.z !== last.z) at.push({ t: now, x: p.x, z: p.z });
      while (at.length > 2 && now - at[0].t > TRACK_MS) at.shift();
      const a = at[0], b = at[at.length - 1], s = (b.t - a.t) / 1000, age = now - b.t;
      return s > 0 && age <= STOPPED_MS ? { x: (b.x - a.x) / s, z: (b.z - a.z) / s, age } : { x: 0, z: 0, age: 0 };
    },
  };
}

module.exports = { CRIT, falling, headroom, critTick, createTrack };
