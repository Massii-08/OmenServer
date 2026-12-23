'use strict';
// LES TOUCHES de la course de réapparition, dans la vraie physique du jeu (bench/monde.js). Banc du 23/12 : confiée au
// pathfinder, la course restait sur place — « pas de chemin » tant qu'un zombie touchait le bot, et un calcul repris à zéro à
// chaque colonne de terrain reçue.
const test = require('node:test');
const assert = require('node:assert');
const dash = require('./respawnDash');
const { world, waitTicks } = require('./bench/monde');

const zombie = (x, z, y = 10) => ({ x: x + 0.5, y, z: z + 0.5, pace: dash.paceOf({ name: 'zombie' }) });
const from0 = (p) => Math.hypot(p.x - 0.5, p.z - 0.5);

/** Fuit `threats` sur `solid` ; `bump(bot, tick)` = un coup reçu. S'arrête au bout du chemin, ou après `max` ticks. */
async function sprint(solid, { threats = [zombie(1, 0)], max = 260, bump = () => {} } = {}) {
  const w = world(solid);
  const { bot } = w;
  const kindAt = (x, y, z) => dash.kindOf(w.at(x, y, z));
  const o = { trace: [], jumps: 0, r: dash.dashRoute({ kindAt, self: bot.entity.position, threats }) };
  assert.ok(o.r, 'un chemin');
  let i = 0;
  bot.on('physicsTick', () => {
    const e = bot.entity;
    bump(bot, bot.ticks);
    const s = dash.dashSteer({ path: o.r.path, i, self: e.position, kindAt, onGround: e.onGround, blocked: e.isCollidedHorizontally });
    i = s.i;
    if (s.off) { o.r = dash.dashRoute({ kindAt, self: e.position, threats }) || o.r; i = 0; }
    if (s.jump) o.jumps++;
    e.yaw = s.yaw;
    bot.keys.forward = bot.keys.sprint = s.forward;
    bot.keys.jump = s.jump;
    o.trace.push({ x: e.position.x, y: e.position.y, z: e.position.z });
  });
  const left = () => Math.hypot(bot.entity.position.x - o.r.x - 0.5, bot.entity.position.z - o.r.z - 0.5);
  while (bot.ticks < max && left() > 1.2) await waitTicks(bot, 1);
  w.stop();
  const dist = from0(bot.entity.position);
  return Object.assign(o, { ticks: bot.ticks, dist, left: left(), pace: dist / (bot.ticks / 20), low: Math.min(...o.trace.map((p) => p.y)),
    at20: o.trace.findIndex((p) => from0(p) >= 20) });
}
const flat = (x, y) => (y < 10 ? 'stone' : null);

test('en plaine : parti au premier tick, vingt blocs en quatre secondes', async () => {
  const r = await sprint(flat);
  assert.ok(from0(r.trace[9]) > 1.3, 'dix ticks : ' + from0(r.trace[9]).toFixed(2));
  assert.ok(r.at20 > 0 && r.at20 <= 80, `20 blocs au tick ${r.at20}, fin à ${r.dist.toFixed(1)}`);
  assert.strictEqual(r.jumps, 0);
});

test('des marches d un bloc, à monter et à descendre : jamais à l arrêt', async () => {
  for (const up of [1, -1]) {
    const top = (x) => 10 + up * Math.min(8, Math.max(0, Math.floor(-x / 3)));
    const r = await sprint((x, y, z) => (Math.abs(z) > 3 || y < top(x) ? 'stone' : null), { threats: [zombie(2, 0)] });
    assert.ok(r.left <= 1.2, `sens ${up} : reste ${r.left.toFixed(1)}`);
    assert.ok(r.pace >= 3.6, `sens ${up} : ${r.pace.toFixed(1)} blocs/s`);
  }
});

test('un couloir coudé au-dessus d un gouffre : il tourne sans déborder', async () => {
  const deck = (x, z) => (z >= -1 && z <= 1 && x <= 2 && x >= -12) || (x >= -12 && x <= -10 && z >= -1 && z <= 25);
  const r = await sprint((x, y, z) => ((y === 9 && deck(x, z)) || y < -20 ? 'stone' : null), { threats: [zombie(2, 0)] });
  assert.ok(r.low >= 9.9, 'tombé à ' + r.low);
  assert.ok(r.left <= 1.2 && r.dist > 18, `reste ${r.left.toFixed(1)}, à ${r.dist.toFixed(1)}`);
});

test('soulevé et repoussé par deux coups : il repart aussitôt', async () => {
  const hit = (bot, t) => { if (t === 12 || t === 32) { const v = bot.entity.velocity; v.x = 0.4; v.y = 0.4; v.z = 0.3; } };
  const r = await sprint(flat, { bump: hit });
  assert.ok(r.at20 > 0 && r.at20 <= 110, '20 blocs au tick ' + r.at20);
});

test('bosses, creux et murets au hasard : il va au bout sans rester calé', async () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 12; n++) {
    const h = new Map();
    const top = (x, z) => {
      const k = x + ',' + z;
      if (!h.has(k)) { const q = rnd(); h.set(k, Math.abs(x) <= 1 && Math.abs(z) <= 1 ? 10 : q < 0.07 ? 13 : q < 0.16 ? 11 : q < 0.22 ? 8 : 10); }
      return h.get(k);
    };
    const r = await sprint((x, y, z) => (y < top(x, z) ? 'stone' : null));
    assert.ok(r.left <= 1.2, `terrain ${n} : reste ${r.left.toFixed(1)} après ${r.ticks} ticks`);
    assert.ok(r.pace >= 3.2, `terrain ${n} : ${r.pace.toFixed(1)} blocs/s`);
  }
});
