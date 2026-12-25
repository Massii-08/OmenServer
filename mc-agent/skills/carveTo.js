'use strict';
// SE FRAYER UN PASSAGE jusqu'à un point PROCHE (23/12). carteC9/NethBot2 : son four 8 blocs au-dessus de lui, « sans
// chemin » pour le pathfinder ; 7 fers laissés 13 min. Un joueur creuse tout droit et monte sur sa pierre.
//   même niveau ou plus bas → tunnelTo (couloir, marches) ;
//   plus haut et presque dessous → pilier ; sinon, ou sans blocs, ou eau / gravier dans la colonne → marches montantes
//   (digOut.stairStep, qui refuse les fluides).
// Décision PURE (carvePlan, pillarClear) ; gestes injectables pour les tests.
const { tunnelTo } = require('./tunnelTo');
const { pillarUp, SCAFFOLD } = require('./pillarUp');
const { stairStep, defaultStepUp, isFluid, DIRS } = require('./digOut');
const { rockToolFor } = require('./digRetry');
const { boundedDig, boundedEquip } = require('../digBound');

let vec3; try { vec3 = require('vec3'); } catch (e) { vec3 = null; }
const _v = (x, y, z) => (vec3 ? vec3(x, y, z) : { x, y, z });

const CARVE_ARRIVED = 3.4;                // d'ici, le four s'ouvre
const CARVE_MS = 45000;
const CARVE_MAX_TURNS = 40;
const FALLING_RE = /^(gravel|sand|red_sand|suspicious_\w+|\w+_concrete_powder)$/;

/** PUR — peut-on ouvrir la colonne au-dessus de la tête sur `rise` blocs ? Ni fluide dedans ou contre, ni bloc qui tombe. */
function pillarClear(read, pos, rise) {
  for (let dy = 2; dy <= rise + 2; dy++) {
    const b = read(pos.x, pos.y + dy, pos.z);
    if (!b || isFluid(b) || FALLING_RE.test(String(b.name))) return false;
    if (dy === rise + 2) break;                              // celui-là reste en place : seulement ni eau ni gravier
    if (b.boundingBox === 'block' && b.diggable === false) return false;
    if (DIRS.some((d) => isFluid(read(pos.x + d.dx, pos.y + dy, pos.z + d.dz)))) return false;
  }
  return true;
}

/** PUR — comment avancer de `pos` (pieds, entiers) vers `t` ? → {act:'pillar', height} | {act:'stair'} | {act:'tunnel'} */
function carvePlan({ pos, t, blocks = 0, clear = () => true } = {}) {
  const h = Math.max(Math.abs(t.x - pos.x), Math.abs(t.z - pos.z));
  const dy = t.y - pos.y;
  if (dy <= 1) return { act: 'tunnel' };
  const height = h === 0 ? dy - 2 : dy - 1;                  // pile dessous : la tête s'arrête sous le four
  if (h <= 2 && height > 0 && blocks >= height && clear(height)) return { act: 'pillar', height };
  return { act: 'stair' };
}

/** Directions de marche montante, de la meilleure à la pire (celle qui rapproche d'abord). */
function _dirs(pos, t) {
  const d = (o) => Math.hypot(t.x - pos.x - o.dx, t.z - pos.z - o.dz);
  return DIRS.slice().sort((a, b) => d(a) - d(b));
}

/**
 * carveTo(bot, t, opts, token) → {ok, reason?, took_ms, dist}
 * opts : ms, danger() (relu à chaque pas), handBusy (repas/duel), now, sleep, pillar, tunnel, stepUp (tests).
 * reasons : cancelled | danger | no_pickaxe | timeout | no_progress | <raison du dernier geste>
 */
async function carveTo(bot, t, opts = {}, token = null) {
  const now = opts.now || Date.now;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pillar = opts.pillar || pillarUp;
  const tunnel = opts.tunnel || tunnelTo;
  const stepUp = opts.stepUp || ((b, to) => defaultStepUp(b, to, { sleep }));
  const t0 = now();
  const read = (x, y, z) => { try { return bot.blockAt(_v(x, y, z)); } catch (e) { return null; } };
  const dist = () => { const p = bot.entity && bot.entity.position; return p ? Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z) : Infinity; };
  const items = () => (bot.inventory && bot.inventory.items()) || [];
  const done = (ok, reason) => ({ ok, reason: reason || null, took_ms: now() - t0, dist: Math.round(dist() * 10) / 10 });
  let bad = 0;                                               // pas de suite sans rien gagner
  let why = 'no_progress';
  let noPillar = false;
  for (let turn = 0; turn < CARVE_MAX_TURNS; turn++) {
    if (dist() <= CARVE_ARRIVED) return done(true);
    if (token && token.cancelled) return done(false, 'cancelled');
    if (typeof opts.danger === 'function' && opts.danger()) return done(false, 'danger');
    if (now() - t0 > (opts.ms || CARVE_MS)) return done(false, 'timeout');
    if (!items().some((i) => /_pickaxe$/.test(i.name))) return done(false, 'no_pickaxe');
    if (bad >= 3) return done(false, why);
    const p = bot.entity.position;
    const pos = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    const before = dist();
    const blocks = noPillar ? 0 : items().reduce((n, i) => n + (SCAFFOLD.includes(i.name) ? i.count : 0), 0);
    const plan = carvePlan({ pos, t, blocks, clear: (h) => pillarClear(read, pos, h) });
    if (plan.act === 'pillar') {
      const r = await pillar(bot, { height: Math.min(4, plan.height) }, token, { bestToolFor: rockToolFor });   // par 4 : le danger se relit entre deux
      if (!(r && r.placed > 0)) { noPillar = true; why = (r && r.reason) || why; }
    } else if (plan.act === 'tunnel') {
      const r = await tunnel(bot, t, { maxSteps: 6, handBusy: opts.handBusy }, token);
      if (r && r.ok === false && r.reason !== 'max_steps') why = r.reason || why;
    } else {
      let moved = false;
      for (const dir of _dirs(pos, t)) {
        const s = stairStep(read, pos, dir);
        if (s.act !== 'step') { why = 'stair_' + s.why; continue; }
        if (s.dig.some((c) => read(c.x, c.y, c.z).name === 'furnace')) continue;   // jamais à travers un four
        for (const c of s.dig) {
          const b = read(c.x, c.y, c.z);
          if (!b || b.boundingBox !== 'block') continue;
          const tool = rockToolFor(bot, b);
          if (tool) await boundedEquip(bot, tool, 'hand');
          await boundedDig(bot, b, { token });
          if (token && token.cancelled) return done(false, 'cancelled');
        }
        try { moved = !!(await stepUp(bot, s.to)); } catch (e) { moved = false; }
        break;                                               // une marche, puis on refait le point
      }
      if (!moved) await sleep(200);
    }
    const q = bot.entity && bot.entity.position;
    // Gagné : plus près, ou plus haut quand le but est au-dessus (la première marche peut éloigner un peu).
    if (dist() < before - 0.3 || (q && t.y > pos.y + 1 && q.y >= pos.y + 0.9)) bad = 0; else bad++;
  }
  return done(false, why);
}

module.exports = { carveTo, carvePlan, pillarClear, CARVE_ARRIVED, CARVE_MS };
