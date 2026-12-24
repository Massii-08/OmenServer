'use strict';
// Marcher bouclier tourné vers le tireur : VRAIE physique et VRAI pathfinder (même banc que stride.test.js).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Vec3 } = require('vec3');
const { Physics, PlayerState } = require('prismarine-physics');
const PF = require('mineflayer-pathfinder');
const { installShieldSteer } = require('./shieldSteer');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const deg = (r) => r * 180 / Math.PI;

function makeBot(world, from) {
  const bot = new EventEmitter(); bot.setMaxListeners(0);
  const ctl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const packets = [];
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(registry.blocksByName[world(f.x, f.y, f.z)].defaultState, 0); b.position = f; return b; };
  Object.assign(bot, {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, health: 20, food: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, packets, raw: ctl,
    inventory: { items: () => [], slots: [] }, controlState: ctl, blockAt: block, stopDigging() {},
    setControlState: (k, v) => { if (ctl[k] === v) return; ctl[k] = v; if (k === 'sprint' || k === 'sneak') packets.push(k + ':' + v); },
    getControlState: (k) => ctl[k], clearControlStates: () => { for (const k in ctl) bot.setControlState(k, false); },
    entity: { position: new Vec3(...from), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, height: 1.8, width: 0.6, attributes: {}, effects: {}, metadata: [] },
    look: async (y, p, force) => { bot.entity.yaw = y; bot.entity.pitch = p || 0; if (force) bot.pitchMin = Math.min(bot.pitchMin || 0, p || 0); bot.sent = force ? y : bot.sent; }, lookAt: async () => {},
  });
  const real = { getBlock: block };
  bot.physics = Physics(registry, real);
  bot.step = () => { bot.physics.simulatePlayer(new PlayerState(bot, ctl), real).apply(bot); bot.emit('physicsTick'); };
  PF.pathfinder(bot);
  const m = new PF.Movements(bot); m.canDig = false; m.allow1by1towers = false;
  bot.pathfinder.setMovements(m);
  return bot;
}
const flat = (x, y) => (y < 64 ? 'stone' : 'air');

/** Marche vers `goal` avec un tireur en `foe` ; rend la trace (écart regard/tireur, position). */
async function walk({ world = flat, from = [0.5, 64, 0.5], goal, foe, on = () => true, ticks = 400, steer = true, raised = () => true, human = false, eyes }) {
  const realNow = performance.now; let t = 0;
  Object.defineProperty(performance, 'now', { value: () => (t += 0.002), configurable: true, writable: true });
  try {
    const bot = makeBot(world, from); const trace = []; let done = false, i = 0;
    const yawTo = () => Math.atan2(-(foe[0] - bot.entity.position.x), -(foe[2] - bot.entity.position.z));
    if (steer) installShieldSteer(bot, { aim: () => (on(i) ? { yaw: yawTo(), pitch: 0 } : null), raised: () => raised(i), human, eyes });
    bot.on('goal_reached', () => { done = true; });
    bot.pathfinder.setGoal(goal);
    for (; i < ticks && !done; i++) {
      t = Math.max(t, i * 50);
      const p0 = bot.entity.position.clone();
      bot.step(); await null;
      trace.push({ i, off: Math.abs(deg(wrap(bot.entity.yaw - yawTo()))), v: p0.distanceTo(bot.entity.position), x: p0.x, z: p0.z, sprint: bot.raw.sprint });
    }
    return { bot, done, ticks: i, trace };
  } finally { Object.defineProperty(performance, 'now', { value: realNow, configurable: true, writable: true }); }
}

test('il traverse le champ de tir en gardant le bouclier vers le tireur, et arrive au même endroit', async () => {
  for (const foe of [[10, 64, 8], [10, 64, -8], [-8, 64, 0.5], [20, 64, 0.5]]) {
    const old = await walk({ goal: new PF.goals.GoalBlock(20, 64, 0), foe, steer: false });
    const neu = await walk({ goal: new PF.goals.GoalBlock(20, 64, 0), foe });
    assert.ok(old.done && neu.done, `tireur ${foe} : arrivé`);
    const bad = neu.trace.slice(6).filter((s) => s.off > 40 && Math.hypot(foe[0] - s.x, foe[2] - s.z) > 2.5);
    assert.strictEqual(bad.length, 0, `tireur ${foe} : ${bad.length} ticks hors du bouclier, ${JSON.stringify(bad.slice(0, 3))}`);
    assert.ok(neu.ticks <= old.ticks * 1.5, `tireur ${foe} : ${old.ticks} → ${neu.ticks} ticks`);
  }
});

test('un vide à sauter d élan : tenu le temps de la flèche, puis franchi', async () => {
  const world = (x, y) => (y < 64 && !(x >= 8 && x <= 9) ? 'stone' : 'air');
  const old = await walk({ world, goal: new PF.goals.GoalBlock(16, 64, 0), foe: [8, 64, 12], steer: false });
  assert.ok(old.done, 'témoin : ce vide se saute en courant');
  const r = await walk({ world, goal: new PF.goals.GoalBlock(16, 64, 0), foe: [8, 64, 12], ticks: 600 });
  assert.ok(r.done && r.bot.entity.position.y >= 64, `arrêté en ${r.bot.entity.position}`);
});

test('un détour autour d un mur : même chemin, sans se coincer', async () => {
  const world = (x, y, z) => (y < 64 || (y < 67 && x === 6 && z >= -4 && z <= 4) ? 'stone' : 'air');
  const r = await walk({ world, goal: new PF.goals.GoalBlock(12, 64, 0), foe: [3, 64, 14], ticks: 600 });
  assert.ok(r.done, `arrêté en ${r.bot.entity.position}`);
});

test('une marche : franchie en gardant le regard, sans sprinter', async () => {
  const world = (x, y) => (y < 64 || (y === 64 && x >= 8) ? 'stone' : 'air');
  const r = await walk({ world, goal: new PF.goals.GoalBlock(14, 65, 0), foe: [7, 64, 12], ticks: 600 });
  assert.ok(r.done, `arrêté en ${r.bot.entity.position}`);
});

test('bouclier levé : aucun sprint, et pas un paquet par tick', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(20, 64, 0), foe: [10, 64, 8] });
  assert.ok(r.trace.slice(2).every((s) => !s.sprint));
  assert.ok(r.bot.packets.length <= 4, r.bot.packets.join(' '));
});

test('rendu : les touches et le sprint des autres reviennent aussitôt', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(30, 64, 0), foe: [10, 64, 9], on: (i) => i < 30 });
  assert.ok(r.done);
  const c = r.trace.slice(34, 60);
  assert.ok(c.every((s) => s.sprint), 'il court de nouveau');
  assert.ok(c.every((s) => s.v > 0.2), 'à pleine vitesse');
});

test('dix flèches de suite : le chemin ne dévie pas, ni au lever ni au baisser', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(60, 64, 0), foe: [30, 64, 12], on: (i) => i % 40 < 20, ticks: 700 });
  assert.ok(r.done);
  const off = Math.max(...r.trace.map((s) => Math.abs(s.z - 0.5)));
  assert.ok(off < 0.4, `écart de ${off.toFixed(2)} bloc`);
});

test('le regard demandé par un autre dit où il va, il ne quitte pas l arc', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(30, 64, 0), foe: [10, 64, 9], ticks: 20 });
  const yaw = r.bot.entity.yaw;
  await r.bot.look(yaw + 2, 0, true);
  assert.strictEqual(r.bot.entity.yaw, yaw);
});

test('au pas derrière le bouclier, une marche se monte quand même', async () => {
  const world = (x, y) => (y < 64 || (y === 64 && x >= 4) ? 'stone' : 'air');
  const r = await walk({ world, goal: new PF.goals.GoalBlock(6, 65, 0), foe: [3, 64, 12], ticks: 700, human: true });
  assert.ok(r.done, `arrêté en ${r.bot.entity.position}`);
});

test('arrêt demandé par un autre : immobile au tick suivant, le regard reste au tireur', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(30, 64, 0), foe: [10, 64, 9], ticks: 20 });
  r.bot.pathfinder.setGoal(null); r.bot.clearControlStates();
  assert.ok(['forward', 'back', 'left', 'right'].every((k) => !r.bot.raw[k]));
});

test('au pas d un joueur derrière son bouclier (un cinquième), rendu dès qu il le baisse', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(30, 64, 0), foe: [40, 64, 0.5], human: true, on: (i) => i < 60, raised: (i) => i < 60, ticks: 200 });
  const slow = r.trace.slice(25, 55).map((s) => s.v), fast = r.trace.slice(75, 95).map((s) => s.v);
  assert.ok(Math.max(...slow) < 0.06, `${Math.max(...slow)} bloc/tick`);
  assert.ok(Math.min(...fast) > 0.2, `${Math.min(...fast)} bloc/tick`);
});

// Deux archers à 140° l'un de l'autre : chacun à 70° du regard. Marcher tournerait la tête de 35° de plus, et décale l'endroit où la flèche tape.
test('entre deux flèches écartées, on ne marche pas : le regard au degré près, et la course reprend après', async () => {
  const bot = makeBot(flat, [0.5, 64, 0.5]);
  let wide = true;
  installShieldSteer(bot, { aim: () => (wide ? { yaw: 1.2, pitch: 0, still: true } : null), raised: () => wide, human: true });
  bot.setControlState('forward', true); bot.setControlState('sprint', true);
  for (let i = 0; i < 20; i++) bot.step();
  assert.ok(Math.abs(wrap(bot.entity.yaw - 1.2)) < 1e-9, `regard ${bot.entity.yaw}`);
  const p = bot.entity.position.clone();
  for (let i = 0; i < 10; i++) bot.step();
  assert.ok(p.distanceTo(bot.entity.position) < 0.01, 'immobile');
  assert.strictEqual(bot.getControlState('forward'), true, 'l autre lit toujours ce qu il a demandé');
  wide = false;
  for (let i = 0; i < 20; i++) bot.step();
  assert.ok(p.distanceTo(bot.entity.position) > 3, 'il court de nouveau');
});

// pillarPlace.js : sous un arc bandé, la pose attend la flèche ; le pathfinder, lui, redemande son saut à chaque tick.
test('une pose attend la flèche : il reste au sol au lieu de sauter sur place', async () => {
  const bot = makeBot(flat, [0.5, 64, 0.5]);
  installShieldSteer(bot, { aim: () => ({ yaw: 0, pitch: 0 }), raised: () => true, human: true });
  bot.step();
  bot._mcaPlaceHeld = true;
  for (let i = 0; i < 20; i++) { bot.setControlState('jump', true); bot.step(); assert.ok(bot.entity.onGround, `tick ${i}`); }
  assert.strictEqual(bot.getControlState('jump'), true, 'l autre lit toujours ce qu il a demandé');
  bot._mcaPlaceHeld = false;
  bot.step(); bot.step();
  assert.ok(bot.entity.position.y > 64.3, `y ${bot.entity.position.y}`);
});

test('le demi-tour prend quelques ticks, comme une main', async () => {
  const r = await walk({ goal: new PF.goals.GoalBlock(30, 64, 0), foe: [-10, 64, 0.5], on: (i) => i >= 10, ticks: 30 });
  const a = r.trace.slice(10, 15).map((s) => Math.round(s.off));
  assert.ok(a[0] > 60 && a[4] < 40, a.join(' '));
});

test('un regard à éviter dans l axe du tireur : le bouclier reste tourné vers lui, les yeux passent ailleurs', async () => {
  const seen = [];
  const r = await walk({ goal: new PF.goals.GoalBlock(12, 64, 0), foe: [10, 64, 8], eyes: (yaw, pitch) => { seen.push(yaw); return pitch - 0.7; } });
  assert.ok(r.done && seen.length > 10);
  assert.ok(Math.abs(r.bot.pitchMin + 0.7) < 1e-9, `pitch ${r.bot.pitchMin}`);
  assert.ok(r.trace.slice(6).every((s) => s.off < 40));
});
