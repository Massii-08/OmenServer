'use strict';
// MARCHER LE BOUCLIER TOURNÉ VERS LE TIREUR (23/12). Un bouclier ne pare que devant soi, et mineflayer-pathfinder regarde où il
// marche : bouclier levé, le bot prenait les flèches de côté et de dos. Un joueur garde les yeux sur l'arc et avance de côté ou à
// reculons. Ici les autres (pathfinder, combat, fuite) continuent de dire où ils VONT ; tant que `aim()` rend un cap à tenir, ce
// sont nos touches et notre regard qui partent, dans la même direction (shieldGuard.guardSteer). Rien n'est changé dans node_modules.
const { guardSteer } = require('./shieldGuard');

const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
const DIRS = KEYS.slice(0, 4);
const TURN = 60 * Math.PI / 180;     // par tick : un demi-tour en trois ticks, comme une main
const PACE = { uuid: 'mca-shield', operation: 2, amount: -0.8 };   // bouclier levé, un joueur marche au cinquième de son pas
const BRACE_TICKS = 24;              // saut d'élan au-dessus d'un vide : on laisse passer la flèche, pas plus
const TICKS_PER_S = 20;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * À charger APRÈS le pathfinder et la foulée, AVANT la garde des bords (elle s'accroupit, elle garde le dernier mot).
 * `before(vitesse {x, z} en blocs/s)` : appelé d'abord, à chaque tick ; `aim()` → { yaw, pitch, still } | null ;
 * `raised()` : bouclier levé ; `eyes(cap, pitch)` → le pitch à prendre pour ce cap (ne pas fixer un enderman).
 */
function installShieldSteer(bot, { aim, raised = () => false, before = () => {}, human = true, eyes = (yaw, pitch) => pitch } = {}) {
  const raw = bot.setControlState, read = bot.getControlState, rawLook = bot.look, view = bot.controlState;
  const want = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
  let on = false, k = null, shown = 0, wantYaw = 0, wantPitch = 0, brace = 0, leaping = false, last = null;
  const set = (key, v) => raw.call(bot, key, v);
  const turnTo = (yaw, pitch, force) => { rawLook.call(bot, yaw, pitch, force).catch(() => {}); };

  bot.setControlState = function steeredControl(key, state) {
    if (!(key in want)) return raw.apply(this, arguments);
    want[key] = state;
    if (!on) return raw.apply(this, arguments);
    if (!DIRS.some((d) => want[d])) DIRS.forEach((d) => set(d, false));   // arrêt demandé : tout de suite
  };
  // Chacun relit ce qu'il a demandé : le pathfinder simule sa marche à partir de ces touches, et les nôtres (à reculons)
  // annuleraient son « avant ».
  bot.getControlState = function steeredRead(key) { return on && key in want ? want[key] : read.apply(this, arguments); };
  if (view) {
    bot.controlState = {};
    for (const key of KEYS) {
      Object.defineProperty(bot.controlState, key, {
        enumerable: true, get: () => (on && key in want ? want[key] : view[key]), set: (v) => { bot.setControlState(key, v); },
      });
    }
  }
  // Un regard demandé dit où l'autre veut aller ; les yeux, eux, restent sur l'arc.
  bot.look = function steeredLook(yaw, pitch) {
    if (!on) return rawLook.apply(this, arguments);
    wantYaw = yaw; wantPitch = pitch || 0;
    return Promise.resolve();
  };

  function pace(slow) {
    const key = bot.physics && bot.physics.movementSpeedAttribute;
    if (!key) return;
    const all = bot.entity.attributes || (bot.entity.attributes = {});
    const a = all[key];
    const has = !!a && a.modifiers.some((m) => m.uuid === PACE.uuid);
    if (slow === has) return;
    if (!slow) a.modifiers = a.modifiers.filter((m) => m.uuid !== PACE.uuid);
    else if (a) a.modifiers = a.modifiers.concat(PACE);
    else all[key] = { value: bot.physics.playerSpeed, modifiers: [PACE] };
  }

  /** Un vide dans les deux blocs et demi devant ? (il faut l'élan ; une marche se passe au pas) */
  function gapAhead(h) {
    const p = bot.entity.position;
    return [0.8, 1.6, 2.4].some((d) => ![0, -1, -2, -3].some((dy) => {
      const b = bot.blockAt(p.offset(-Math.sin(h) * d, dy + 0.01, -Math.cos(h) * d), false);
      return !!b && b.boundingBox === 'block';
    }));
  }

  function release() {
    on = false; k = null; brace = 0;
    for (const key of Object.keys(want)) set(key, want[key]);
    turnTo(wantYaw, wantPitch, false);          // la tête revient au chemin AVANT le prochain pas
  }

  bot.on('physicsTick', () => {
    const e = bot.entity;
    if (!e || !e.position) return;
    before(last ? { x: (e.position.x - last.x) * TICKS_PER_S, z: (e.position.z - last.z) * TICKS_PER_S } : null);
    last = { x: e.position.x, z: e.position.z };
    if (human) pace(!!raised());
    const target = aim();
    if (!target || leaping) {
      if (on) release();
      leaping = leaping && !!target && !(e.onGround && !want.jump);
      return;
    }
    if (!on) {
      if (!e.onGround) return;                  // en l'air, on finit son saut
      on = true; shown = wantYaw = e.yaw; wantPitch = e.pitch;
    }
    const f = want.forward - want.back, l = want.left - want.right;
    let heading = target.still || (!f && !l) ? null : wantYaw + Math.atan2(l, f);   // `still` : entre deux flèches écartées, un pas en découvrirait une
    let jump = want.jump && !bot._mcaPlaceHeld;   // pillarPlace.js attend la flèche pour poser sous lui : inutile de sauter sur place
    if (jump && want.sprint && heading != null && e.onGround && gapAhead(heading)) {
      if (++brace > BRACE_TICKS) { leaping = true; release(); return; }
      heading = null; jump = false;             // courir, ce serait tourner le dos : on tient la place
    } else if (e.onGround) brace = 0;
    const s = guardSteer({ heading, bearing: target.yaw, prev: k });
    const turn = wrap(s.yaw - shown);
    // Pendant le demi-tour, les touches suivent le regard du moment : la marche ne dévie pas.
    const far = Math.abs(turn) > TURN;
    const m = far ? guardSteer({ heading, bearing: shown + Math.sign(turn) * TURN }) : s;
    k = far ? null : s.k;
    set('sprint', false);
    set('jump', jump);
    for (const d of DIRS) set(d, m[d]);
    turnTo(m.yaw, eyes(m.yaw, target.pitch), true);
    shown = e.yaw;
  });
  return { steering: () => on };
}

module.exports = { installShieldSteer };
