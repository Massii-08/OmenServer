'use strict';
// COINCÉ DANS UN BLOC (24/12, siteD1/NethBot3 2,56 min) : 20 PV → 1 en 11 s à côté de son four, rien ne réagissait à `in_wall`.
const vec3 = require('vec3');
const { unsafe, isOpen } = require('./skills/stepTo');
const { bestToolFor } = require('./tools');
const { swallow } = require('./swallow');

const EYE = 1.62;
const HALF = 0.24;            // le serveur teste cette demi-largeur autour des yeux
const HIT_GAP_MS = 1500;      // le premier coup peut être déjà réglé par le travail en cours
const ROUNDS = 6;
const MAX_MS = 8000;
const FALL_WAIT_MS = 400;     // le gravier met un instant à redescendre
const STEP_MS = 800;
const NONE_EVERY_MS = 5000;
const UNBREAKABLE = new Set(['bedrock', 'barrier', 'end_portal_frame', 'reinforced_deepslate']);

const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;

/** PUR — que faire ? { act:'dig', cells } | { act:'step', to } | null. `pos` : les pieds, `read(x,y,z)` : bloc ou null. */
function wallPlan({ read, pos }) {
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z), eye = Math.floor(pos.y + EYE);
  const solid = (b) => !!b && b.boundingBox === 'block' && b.diggable !== false && !UNBREAKABLE.has(b.name);
  const head = [];
  for (const cx of new Set([x, Math.floor(pos.x - HALF), Math.floor(pos.x + HALF)])) {   // celle du centre d'abord
    for (const cz of new Set([z, Math.floor(pos.z - HALF), Math.floor(pos.z + HALF)])) if (solid(read(cx, eye, cz))) head.push({ x: cx, y: eye, z: cz });
  }
  if (head.length) {
    const feet = read(x, y, z);
    // Une dalle sous moi est aussi « dans la case des pieds » : seulement si sa forme monte plus haut que mes pieds.
    const inside = solid(feet) && (!feet.shapes || feet.shapes.some((s) => s[4] > pos.y - y + 0.01));
    return { act: 'dig', cells: inside ? head.concat({ x, y, z }) : head };
  }
  const floored = (cx, cz) => [y - 1, y - 2].some((h) => { const b = read(cx, h, cz); return !!b && b.boundingBox === 'block'; });
  const around = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ dx, dz, d: Math.hypot(x + dx + 0.5 - pos.x, z + dz + 0.5 - pos.z) }))
    .sort((a, b) => a.d - b.d);
  for (const { dx, dz } of around) {
    if (unsafe(read, x + dx, y, z + dz)) continue;
    const beyond = read(x + 2 * dx, y, z + 2 * dz);     // emporté un peu plus loin, je ne dois pas tomber
    if (!beyond || (isOpen(beyond) && !floored(x + 2 * dx, z + 2 * dz))) continue;
    return { act: 'step', to: { x: x + dx, y, z: z + dz } };
  }
  return null;
}

/** Rend `onHit(why)`, à appeler à chaque coup. Un seul dégagement à la fois ; la tâche en cours n'est pas annulée. */
function installWallEscape(bot, { emit = () => {}, lifeGen = () => 0, now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onError = (e) => swallow('wall:escape', e) } = {}) {
  let last = -Infinity, busy = false, noneAt = -Infinity;
  const read = (x, y, z) => { try { return bot.blockAt(vec3(x, y, z)); } catch (e) { return null; } };
  const plan = () => wallPlan({ read, pos: bot.entity.position });

  async function digCell(c, ms) {
    const block = read(c.x, c.y, c.z);
    if (!block || block.boundingBox !== 'block') return;
    let timer = null;
    try {
      const tool = bestToolFor(bot, block);
      if (tool) await bot.equip(tool, 'hand');
      await Promise.race([bot.dig(block), new Promise((_, no) => { timer = setTimeout(() => { try { bot.stopDigging(); } catch (e) { onError(e); } no(new Error('dig timeout')); }, ms); })]);
    } catch (e) { onError(e); } finally { clearTimeout(timer); }
  }

  async function dig(first, gen, t0) {
    let p = first;
    for (let round = 0; round < ROUNDS && p && p.act === 'dig'; round++) {
      for (const c of p.cells) {
        const left = MAX_MS - (now() - t0);
        if (lifeGen() !== gen || left <= 0) return false;
        await digCell(c, left);
      }
      await sleep(FALL_WAIT_MS);
      if (lifeGen() !== gen) return false;
      p = plan();
    }
    return !(p && p.act === 'dig');
  }

  async function step(to, gen) {
    const t0 = now(), cx = to.x + 0.5, cz = to.z + 0.5;
    const off = () => Math.hypot(bot.entity.position.x - cx, bot.entity.position.z - cz);
    try {
      await bot.look(Math.atan2(-(cx - bot.entity.position.x), -(cz - bot.entity.position.z)), 0, true);
      if (lifeGen() !== gen) return false;
      bot.setControlState('forward', true);
      while (off() > 0.25 && now() - t0 < STEP_MS && lifeGen() === gen) await sleep(50);
    } finally { bot.setControlState('forward', false); }
    return lifeGen() === gen && off() <= 0.5;
  }

  return async function onHit(why) {
    if (why !== 'in_wall') return;
    const t = now(), again = t - last < HIT_GAP_MS;
    last = t;
    if (!again || busy || !bot.entity) return;
    busy = true;
    try {
      const p = plan(), gen = lifeGen(), hp = bot.health;
      const mine = bot.targetDigBlock && bot.targetDigBlock.position;
      if (p && p.act === 'dig' && p.cells.some((c) => same(c, mine))) return;   // le travail en cours s'en charge
      if (!p) { if (t - noneAt < NONE_EVERY_MS) return; noneAt = t; }
      const at = p && (p.act === 'dig' ? p.cells[0] : p.to);
      const b = at && read(at.x, at.y, at.z);
      const block = b ? b.name : null;
      let ok = false;
      try { if (p) ok = p.act === 'dig' ? await dig(p, gen, t) : await step(p.to, gen); } catch (e) { onError(e); }
      emit({ type: 'wall_escape', act: p ? p.act : 'none', block, hp, ok, took_ms: now() - t });
    } finally { busy = false; }
  };
}

module.exports = { wallPlan, installWallEscape };
