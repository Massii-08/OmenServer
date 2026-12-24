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

const HOME = [200.5, 64, 1.5];        // une base au sec, de l'eau à dix pas
function sandbox({ at = [1.5, 63, 1.5], items = [], water = false, home = false, pit = false, foes = 0 } = {}) {
  const clock = { t: 1_700_000_000_000 }; const events = []; const keys = {}; const calls = [];
  const inPool = (q) => q.x >= 0 && q.x <= 3 && q.z >= 0 && q.z <= 2;
  const blockAt = (q) => (q.y === 63 && inPool(q) ? B('lava') : pit && q.x < 20 && q.y < 66 && !inPool(q) ? B('stone', true)
    : q.y === 63 && q.z === 1 && (q.x === 210 || (water && q.x === -8)) ? B('water') : q.y < 64 ? B('stone', true) : B('air'));
  const bot = { health: 20, entity: { position: vec(...at), isInLava: at[1] < 64, isInWater: false, onGround: true, metadata: [0] }, blockAt,
    targetDigBlock: { name: 'coal_ore' }, inventory: { items: () => items.map((name) => ({ name })) },
    setControlState: (k, v) => { keys[k] = v; }, look: () => Promise.resolve(),
    pathfinder: { goal: { name: 'charbon' }, setGoal(g) { this.goal = g; } } };
  const sb = { bot, events, keys, calls, clock, Date: { now: () => clock.t }, emit: (e) => events.push(e), swallow: (c, e) => { throw e; }, vec3Lib: vec,
    lavaExit: require('./lavaExit'), lavaGuard: require('./lavaGuard'), WATER_PRIO, _waterLock: createWaterLock({ now: () => clock.t }),
    _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release,
    pfGoals: { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    stopMotion: (o) => { calls.push('stop:' + o.vital); bot.targetDigBlock = null; }, safeWarpHome: (n, o) => { calls.push('home'); sb.warp = o; return Promise.resolve(); },
    HOME_SAFE: 'safe', homewarp: require('./homewarp'), holdImminent: () => () => {}, nearbyHostiles: () => Array(foes).fill({ name: 'zombie' }), _struckBy: null, _foeAgo: () => null,
    _safeHomePos: home ? vec(...HOME) : null, safeWarpDown: () => false, safeHomeKnownMissing: () => false, safeHomeVeto: () => null,
    _distTo: (q) => Math.hypot(q.x - bot.entity.position.x, q.y - bot.entity.position.y, q.z - bot.entity.position.z),
    douseWithBucket: () => { calls.push('bucket'); bot.entity.metadata = [0]; return Promise.resolve(true); },
    escapeMaster: () => null, _shelterInFlight: null, _creeperFlee: null, _crowd: null, _witchFlee: null };
  G.installGoalHold(bot.pathfinder, sb._creeperHold, () => clock.t);
  vm.createContext(sb);
  for (const n of ['LAVA_EXIT_MAX_MS', 'BURN_CHECK_MS', 'BURN_ALONE_HP', 'BURN_STEPS', 'BURN_WARP_MS', '_lavaExit', '_dousing', '_burnCheckAt', '_hot', '_dousedAt']) vm.runInContext(lineSrc(n), sb);
  for (const n of ['burnState', 'burnLeft', 'burnHome', 'burnDecide', 'burnWarp', 'burnIdle', 'lavaExitEnd', 'lavaSteer', 'lavaExitTick']) vm.runInContext(fnSrc(n), sb);
  return sb;
}
const run = (sb, c) => vm.runInContext(c, sb);
const tick = (sb, ms = 50) => { run(sb, 'lavaExitTick()'); sb.clock.t += ms; };
const put = (sb, at, state) => { Object.assign(sb.bot.entity, { position: vec(...at), isInLava: state === 'lava', isInWater: state === 'water', metadata: [state === 'fire' ? 1 : 0] }); };
const burn = (sb, sec) => { for (let i = 1; i <= sec * 20; i++) { tick(sb); if (i % 20 === 0) sb.bot.health -= 1; } };   // 1 PV par seconde
const homes = (sb) => sb.calls.filter((c) => c === 'home').length;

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

test('sorti en feu : vers l eau proche ; avec un seau, on l utilise ; sans rien, il finit de brûler sans bouger', () => {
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
  const s = after({});
  assert.strictEqual(s.events.at(-1).type, 'burn_wait');
  s.bot.health = 16; burn(s, 10);                          // le travail attend encore
  s.bot.pathfinder.setGoal({ name: 'travail' });
  assert.strictEqual(s.bot.pathfinder.goal, null);
  put(s, [-3.5, 64, 1.5], null); tick(s);
  assert.strictEqual(s.events.at(-1).why, 'out');
  assert.strictEqual(after({ foes: 1 }).events.at(-1).why, 'out_burning', 'un monstre au contact : il se défend');
});

test('en feu sans eau à pied : la maison une seule fois, puis l eau de là-bas (carteC18/NethBot3)', () => {
  const sb = sandbox({ home: true });
  sb.bot.health = 16.6;
  tick(sb);
  assert.strictEqual(homes(sb), 1, 'dès le contact');
  assert.deepStrictEqual({ ...sb.warp }, { ctx: 'burn', tactic: 'none' });
  assert.strictEqual(sb.keys.forward, true, 'ses touches le sortent en attendant');
  sb.bot.health = 12.6;
  put(sb, HOME, 'fire'); tick(sb);
  assert.strictEqual(sb.keys.forward, false);
  assert.deepStrictEqual([sb.bot.pathfinder.goal.x, sb.bot.pathfinder.goal.y], [210, 63]);
  put(sb, [206.5, 64, 1.5], 'fire'); tick(sb);
  put(sb, [210.5, 63, 1.5], 'water'); tick(sb);
  assert.deepStrictEqual([sb.events.at(-1).why, sb.events.at(-1).home, sb.events.at(-1).water, homes(sb)], ['doused', true, 10, 1]);
});

test('au bord, l eau à portée : à pied, sans voyage ; emporté en route, il oublie celle de la grotte', () => {
  const sb = sandbox({ home: true, water: true, at: [0.2, 63, 1.5] });
  tick(sb); put(sb, [-3.5, 64, 1.5], 'fire'); tick(sb);
  assert.strictEqual(homes(sb), 0);
  assert.strictEqual(sb.bot.pathfinder.goal.x, -8);
  put(sb, HOME, 'fire'); tick(sb);
  assert.strictEqual(sb.bot.pathfinder.goal.x, 210);
});

test('fosse sans issue : la maison au premier contact, même à 20 PV', () => {
  const sb = sandbox({ home: true, pit: true });
  tick(sb);
  assert.strictEqual(homes(sb), 1);
  assert.strictEqual(sb.events.find((e) => e.type === 'burn_home').hp, 20);
});

test('l eau visée ne vient pas (1,5 s sur place) : la maison ; pas partie, il finit de brûler sans la redemander', () => {
  const sb = sandbox({ home: true, water: true, at: [0.2, 63, 1.5] });
  tick(sb); put(sb, [-3.5, 64, 1.5], 'fire'); tick(sb);
  sb.bot.health = 16;
  burn(sb, 1); assert.strictEqual(homes(sb), 0);
  burn(sb, 1); assert.strictEqual(homes(sb), 1);
  burn(sb, 4); assert.strictEqual(homes(sb), 1);
  assert.strictEqual(sb.events.at(-1).type, 'burn_wait');
});

test('la main n est tenue que le temps du feu : 15 s après la lave, une seconde de marge', () => {
  const sb = sandbox();
  tick(sb); put(sb, [-3.5, 64, 1.5], 'fire');
  sb.bot.health = 16;
  burn(sb, 14);
  assert.ok(!sb.events.some((e) => e.type === 'lava_exit'), 'il brûle encore : tenu');
  burn(sb, 3);                                             // une marque « en feu » restée collée ne le tient pas plus longtemps
  assert.strictEqual(sb.events.find((e) => e.type === 'lava_exit').why, 'max');
});

test('borné : coincé dans la lave, 8 s au plus, un seul /home, et la mort rend tout', () => {
  const sb = sandbox();
  sb.lavaExit = Object.assign({}, sb.lavaExit, { exitRoute: () => null, waterRoute: () => null });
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
