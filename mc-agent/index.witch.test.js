'use strict';
// CÂBLAGE de la fuite de sorcière : le vrai texte d'index.js dans un bac à sable `vm`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const G = require('./goalHold');
const { hasLineOfSight } = require('./threatgate');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, `${l} introuvable au niveau module`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:let|const) ${n} = [^;]+;`, 'm'), n);
const vec = (x, y, z) => ({ x, y, z });
const STONE = { name: 'stone', boundingBox: 'block' }; const AIR = { name: 'air', boundingBox: 'empty' };
// Galerie z = 0 de x -12 à 6, avec un coude vers z > 0 en x = -6 ; tout le reste est de la roche (carteB3/NethBot1, y 42).
const gallery = (q) => ((q.y === 42 || q.y === 43) && ((q.z === 0 && q.x >= -6 && q.x <= 6) || (q.x === -6 && q.z >= 0 && q.z <= 8)) ? AIR : STONE);
const cell = (q) => ((q.y === 42 || q.y === 43) && q.z === 0 && q.x >= -1 && q.x <= 6 ? AIR : STONE);       // cul-de-sac

function sandbox({ world = gallery, dist = 5, armed = true, block = true, hp = 18 } = {}) {
  const clock = { t: 1_700_000_000_000 }; const events = []; const calls = [];
  const witch = { id: 9, name: 'witch', isValid: true, height: 1.95, position: vec(0.5 + dist, 42, 0.5) };
  const bot = { health: hp, entity: { position: vec(0.5, 42, 0.5) }, entities: { 9: witch }, blockAt: world, targetDigBlock: { name: 'stone' },
    stopDigging() { calls.push('stop_dig'); bot.targetDigBlock = null; }, setControlState: () => {},
    pvp: { target: null, stop() {}, attack: (e) => calls.push('attack:' + e.name) },
    pathfinder: { goal: null, setGoal(g) { if (g) calls.push('goal'); this.goal = g; } } };
  const sb = { bot, witch, events, calls, clock, Date: { now: () => clock.t }, emit: (e) => events.push(e), swallow: (c, e) => { throw e; }, vec3Lib: vec,
    witchEscape: require('./witchEscape'), creeperEscape: require('./creeperEscape'), lavaGuard: { strictFor() {} }, hasLineOfSight,
    creeperAwayPoint: require('./creeper').awayPoint, isThreatHostile: () => true, withTimeout: (p) => p, bestWeapon: () => (armed ? {} : null),
    pickCoverBlock: () => (block ? {} : null), takeCover: async () => { calls.push('wall'); sb.hidden = true; return { ok: true }; },
    _fightBreaker: { grant: () => calls.push('grant') }, duelRelease() {},
    _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release,
    pfGoals: { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z, far: true }); } } },
    IS_MAPPER: false, _lavaExit: null, _creeperFlee: null, _shelterInFlight: null, _meleePillar: null, _waterEscape: null, _crowd: null, _skelBusy: false };
  G.installGoalHold(bot.pathfinder, sb._creeperHold, () => clock.t);
  vm.createContext(sb);
  for (const n of ['WITCH_REPLAN_MS', 'WITCH_DIG_MS', 'WITCH_REST_MS', 'WITCH_FIGHT_MS', '_witchFlee', '_witchRuns', '_witchRestUntil', '_witchFightUntil']) vm.runInContext(lineSrc(n), sb);
  for (const n of ['canSeeEntityNow', 'witchFleeEnd', 'witchWall', 'witchStep', 'witchTick']) vm.runInContext(fnSrc(n), sb);
  const see = vm.runInContext('canSeeEntityNow', sb);
  sb.canSeeEntityNow = (e) => !sb.hidden && see(e);
  return sb;
}
const run = (sb, c) => vm.runInContext(c, sb);
const settle = () => new Promise((r) => setImmediate(r));

test('sous terre : la fuite prend la galerie ouverte et tourne au coin, le minage est lâché', () => {
  const sb = sandbox();
  run(sb, 'witchTick()');
  assert.ok(sb.calls.includes('stop_dig'));
  const g = sb.bot.pathfinder.goal;
  assert.ok(!g.far && gallery(g).name === 'air', JSON.stringify(g));
  assert.ok(g.x === -6 && g.z > 0, 'derrière le coude');
  assert.strictEqual(sb.events[0].mode, 'run');
  sb.bot.pathfinder.setGoal({ name: 'travail' });
  assert.strictEqual(sb.bot.pathfinder.goal, g);
  for (let i = 0; i < 4; i++) { sb.bot.entity.position = vec(-0.5 - i, 42, 0.5); sb.clock.t += 700; run(sb, 'witchTick()'); }
  assert.strictEqual(sb.calls.filter((c) => c === 'goal').length, 1, 'le but n est pas reposé : le bot ne s arrête pas');
  sb.bot.entity.position = vec(-5.5, 42, 4.5);
  for (let i = 0; i < 5; i++) { sb.clock.t += 250; run(sb, 'witchTick()'); }
  const e = sb.events.at(-1);
  assert.strictEqual(e.type, 'witch_flee_end'); assert.strictEqual(e.why, 'hidden');
  assert.strictEqual(sb._creeperHold.owner, null);
});

test('sans issue : à 3 blocs l épée, plus loin un muret, sans rien on creuse', async () => {
  const f = sandbox({ world: cell, dist: 3 });
  run(f, 'witchTick()');
  assert.ok(f.calls.includes('attack:witch') && f.calls.includes('grant'));
  assert.strictEqual(f._creeperHold.owner, null, 'le verrou est rendu avant de frapper');
  const w = sandbox({ world: cell, dist: 5 });
  run(w, 'witchTick()'); await settle(); w.clock.t += 250; run(w, 'witchTick()');
  assert.ok(w.calls.includes('wall'));
  assert.strictEqual(w.events.at(-1).why, 'walled');
  const d = sandbox({ world: cell, dist: 5, armed: false, block: false });
  run(d, 'witchTick()');
  assert.strictEqual(d.bot.pathfinder.goal.far, true);
});

test('bornée : 8 s au plus, verrou rendu ; trois fuites de suite → on l achève', () => {
  const sb = sandbox();
  for (let i = 0; i < 40; i++) { run(sb, 'witchTick()'); sb.clock.t += 250; }
  assert.strictEqual(sb.events.find((e) => e.type === 'witch_flee_end').why, 'max');
  for (let i = 0; i < 120 && !sb.calls.includes('attack:witch'); i++) { run(sb, 'witchTick()'); sb.clock.t += 250; }
  assert.ok(sb.calls.includes('attack:witch'));
});

test('hors de vue ou à 12 blocs : on travaille', () => {
  const sb = sandbox();
  sb.hidden = true; run(sb, 'witchTick()');
  assert.deepStrictEqual(sb.events, []);
});
