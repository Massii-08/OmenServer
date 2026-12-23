'use strict';
// CÂBLAGE de la sortie de lave : le vrai texte d'index.js dans un bac à sable `vm` (comme index.duel.test.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const G = require('./goalHold');
const { createWaterLock, WATER_PRIO } = require('./waterLock');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, `${l} introuvable au niveau module`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:let|const) ${n} = [^;]+;`, 'm'), n);
const vec = (x, y, z) => ({ x, y, z });
const B = (name, solid) => ({ name, boundingBox: solid ? 'block' : 'empty' });

function sandbox({ at = [1.5, 63, 1.5], items = [], water = false } = {}) {
  const clock = { t: 1_700_000_000_000 }; const events = []; const keys = {}; const calls = [];
  const blockAt = (q) => (q.y === 63 && q.x >= 0 && q.x <= 3 && q.z >= 0 && q.z <= 2 ? B('lava')
    : water && q.y === 63 && q.x === -8 && q.z === 1 ? B('water') : q.y < 64 ? B('stone', true) : B('air'));
  const bot = { health: 20, entity: { position: vec(...at), isInLava: at[1] < 64, isInWater: false, onGround: true, metadata: [0] }, blockAt,
    targetDigBlock: { name: 'coal_ore' }, inventory: { items: () => items.map((name) => ({ name })) },
    setControlState: (k, v) => { keys[k] = v; }, look: () => Promise.resolve(),
    pathfinder: { goal: { name: 'charbon' }, setGoal(g) { this.goal = g; } } };
  const sb = { bot, events, keys, calls, clock, Date: { now: () => clock.t }, emit: (e) => events.push(e), swallow: (c, e) => { throw e; }, vec3Lib: vec,
    lavaExit: require('./lavaExit'), lavaGuard: require('./lavaGuard'), WATER_PRIO, _waterLock: createWaterLock({ now: () => clock.t }),
    _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release,
    pfGoals: { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    stopMotion: (o) => { calls.push('stop:' + o.vital); bot.targetDigBlock = null; }, safeWarpHome: () => { calls.push('home'); return Promise.resolve(); },
    douseWithBucket: () => { calls.push('bucket'); bot.entity.metadata = [0]; return Promise.resolve(true); },
    escapeMaster: () => null, _shelterInFlight: null, _creeperFlee: null, _crowd: null, _witchFlee: null };
  G.installGoalHold(bot.pathfinder, sb._creeperHold, () => clock.t);
  vm.createContext(sb);
  for (const n of ['LAVA_EXIT_MAX_MS', 'BURN_CHECK_MS', 'BURN_ALONE_HP', '_lavaExit', '_dousing', '_burnCheckAt']) vm.runInContext(lineSrc(n), sb);
  for (const n of ['burnState', 'lavaExitEnd', 'lavaSteer', 'lavaExitTick']) vm.runInContext(fnSrc(n), sb);
  return sb;
}
const run = (sb, c) => vm.runInContext(c, sb);
const tick = (sb, ms = 50) => { run(sb, 'lavaExitTick()'); sb.clock.t += ms; };

test('premier contact, 20 PV : on lâche le minage et on nage vers la rive dès le premier tick', () => {
  const sb = sandbox();
  tick(sb);
  assert.deepStrictEqual(sb.calls, ['stop:lava_escape']);
  assert.strictEqual(sb.events[0].type, 'lava_contact');
  assert.strictEqual(sb.events[0].doing, 'dig:coal_ore');
  assert.strictEqual(sb.keys.jump, true);
  assert.strictEqual(sb.keys.forward, true);
  sb.bot.pathfinder.setGoal({ name: 'travail' });
  assert.strictEqual(sb.bot.pathfinder.goal, null, 'le travail attend');
});

test('sorti, éteint : tout est rendu, touches, bail et verrou', () => {
  const sb = sandbox();
  tick(sb);
  sb.bot.entity.isInLava = false; sb.bot.entity.position = vec(-3.5, 64, 1.5);
  tick(sb);
  const e = sb.events.at(-1);
  assert.strictEqual(e.type, 'lava_exit'); assert.strictEqual(e.why, 'out');
  assert.strictEqual(sb.keys.jump, false); assert.strictEqual(sb.keys.forward, false);
  assert.strictEqual(sb._creeperHold.owner, null);
  assert.ok(!sb._waterLock.holder());
});

test('sorti en feu : vers l eau proche ; avec un seau, on l utilise ; sans rien, on rend la main', () => {
  const after = (o) => {
    const sb = sandbox(o);
    tick(sb);
    sb.bot.entity.isInLava = false; sb.bot.entity.position = vec(-3.5, 64, 1.5); sb.bot.entity.metadata = [1];
    tick(sb);
    return sb;
  };
  const w = after({ water: true });
  assert.deepStrictEqual([w.bot.pathfinder.goal.x, w.bot.pathfinder.goal.y], [-8, 63]);
  w.bot.entity.isInWater = true; tick(w);
  assert.strictEqual(w.events.at(-1).why, 'doused');
  const b = after({ items: ['water_bucket'] });
  assert.ok(b.calls.includes('bucket'));
  tick(b);
  assert.strictEqual(b.events.at(-1).why, 'out');
  assert.strictEqual(after({}).events.at(-1).why, 'out_burning');
});

test('borné : coincé dans la lave, 8 s au plus, un seul /home, et la mort rend tout', () => {
  const sb = sandbox();
  sb.lavaExit = { exitRoute: () => null, safety: () => 0, waterRoute: () => null };
  sb.bot.health = 9;
  for (let i = 0; i < 161; i++) tick(sb);
  assert.strictEqual(sb.calls.filter((c) => c === 'home').length, 1);
  assert.strictEqual(sb.events.find((e) => e.type === 'lava_exit').why, 'max');
  const d = sandbox();
  tick(d); d.bot.health = 0; tick(d);
  assert.strictEqual(d.events.at(-1).why, 'dead');
  assert.strictEqual(d._creeperHold.owner, null);
});

test('enflammé ailleurs (flèche) avec beaucoup de PV : le travail continue', () => {
  const sb = sandbox({ at: [-3.5, 64, 1.5], water: true });
  sb.bot.entity.metadata = [1];
  tick(sb);
  assert.deepStrictEqual(sb.events, []);
  sb.bot.health = 9; sb.clock.t += 600;
  tick(sb);
  assert.strictEqual(sb.events[0].state, 'burning');
});
