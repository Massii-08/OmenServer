'use strict';
// CÂBLAGE du duel au contact (duel.js) : on EXÉCUTE le vrai texte des fonctions d'index.js dans un bac à sable
// `vm` (même technique que index.aura.test.js), avec le VRAI plugin mineflayer-pvp pour la cadence.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('./aura');
const D = require('./duel');
const { PVP } = require('mineflayer-pvp/lib/PVP');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable au niveau module d'index.js`);
  return m[0];
}
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:let|const) ${n} = [^;]+;`, 'm'), n);

const foe = (name, dx) => ({ id: 7, name, kind: 'Hostile mobs', type: 'hostile', position: vec(dx, 64, 0.5), height: 1.95, isValid: true });
function vec(x, y, z) {
  return { x, y, z, offset: (a, b, c) => vec(x + a, y + b, z + c), distanceTo: (o) => Math.hypot(o.x - x, o.y - y, o.z - z) };
}

function sandbox({ target, digging = true, held = 'stone_pickaxe', items = ['stone_pickaxe', 'stone_sword'], shelter = null } = {}) {
  const clock = { t: 1_700_000_000_000 };
  const calls = [], events = [];
  const bot = Object.assign(new EventEmitter(), {
    health: 20, food: 20, entity: { position: vec(0.5, 64, 0.5) }, entities: target ? { 7: target } : {},
    heldItem: held ? { name: held } : null,
    inventory: { items: () => items.map((name) => ({ name })), slots: [] },
    getEquipmentDestSlot: () => 45, supportFeature: () => false,
    targetDigBlock: digging ? { name: 'iron_ore' } : null,
    stopDigging() { calls.push('stop_dig'); bot.targetDigBlock = null; },
    dig(b) { calls.push('dig:' + b.name); return Promise.resolve(); },
    equip(it) { const n = it.name || it; calls.push('equip:' + n); bot.heldItem = { name: n }; bot.emit('heldItemChanged', bot.heldItem); return Promise.resolve(); },
    attack(e) { calls.push('attack:' + bot.heldItem.name + '@' + (clock.t - 1_700_000_000_000)); },
    lookAt: () => Promise.resolve(),
    setControlState(k, v) { calls.push(`${k}:${v}`); },
    blockAt: (q) => (q.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    pathfinder: { stop() {}, setGoal() {}, isMoving: () => false },
  });
  bot.pvp = Object.create(PVP.prototype);
  Object.assign(bot.pvp, { bot, target: null, timeToNextAttack: 0, wasInRange: false, blockingExplosion: false, followRange: 2, viewDistance: 128, attackRange: 3.5, movements: {} });
  const sb = {
    bot, calls, events, clock, Date: { now: () => clock.t }, emit: (e) => events.push(e), swallow: (c, e) => { throw e; },
    sleep: (ms) => { clock.t += ms; return Promise.resolve(); }, vec3Lib: vec,
    bestWeapon: () => bot.inventory.items().find((i) => i.name.endsWith('_sword')) || null,
    auraTarget: A.auraTarget, canSeeEntityNow: () => true, eatLockActive: () => false,
    _shelterInFlight: shelter, _meleePillar: null, panicInFlight: false, _imminentBusy: false, _respawnFlee: null, _creeperFlee: null, _craftDepth: 0, _auraLastHitAt: 0,
    duel: D,
  };
  vm.createContext(sb);
  for (const n of ['_duelLock', '_duelStats', '_duelBack', '_duelSprint', '_duelWiredBot', '_duelHeld', '_pvpSwingAt']) vm.runInContext(lineSrc(n), sb);
  for (const n of ['duelBusy', 'duelActive', 'duelGate', 'pvpDuelUpdate', 'wireDuel', 'duelFoe', 'duelRelease', 'duelChase', 'duelTick']) vm.runInContext(fnSrc(n), sb);
  vm.runInContext('wireDuel()', sb);
  return sb;
}
const run = (sb, c) => vm.runInContext(c, sb);

test('surpris en minant : le minage est coupé au contact, et ne repart qu après le duel', async () => {
  const z = foe('zombie', 3.5);
  const sb = sandbox({ target: z });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('stop_dig'), 'chaque balancement du minage remet la recharge à zéro');
  let done = false;
  sb.sleep = () => new Promise((r) => setImmediate(r));
  const p = sb.bot.dig({ name: 'stone' }).then(() => { done = true; });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.strictEqual(done, false, 'le skill attend la fin du duel');
  sb.bot.attack(z);
  sb.bot.entities = {};
  sb.clock.t += D.DUEL_LINGER_MS + 100;
  run(sb, 'duelTick()');
  await p;
  assert.ok(sb.calls.includes('dig:stone'));
  assert.ok(sb.events.some((e) => e.type === 'duel' && e.mob === 'zombie' && e.digs_cut === 1));
});

test('un outil demandé pendant le duel attend ; l arme et la nourriture passent tout de suite', () => {
  const sb = sandbox({ target: foe('zombie', 3.5) });
  run(sb, 'duelTick()');
  sb.calls.length = 0;
  sb.bot.equip({ name: 'stone_pickaxe' }, 'hand');
  assert.deepStrictEqual(sb.calls, []);
  sb.bot.equip({ name: 'stone_sword' }, 'hand');
  sb.bot.equip({ name: 'cooked_beef' }, 'hand');
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword', 'equip:cooked_beef']);
});

test('ni creeper, ni bot sans arme, ni abri en cours : le minage n est pas coupé', () => {
  for (const o of [{ target: foe('creeper', 3) }, { target: foe('zombie', 3), items: ['stone_pickaxe'] }, { target: foe('zombie', 3), shelter: {} }, { target: foe('zombie', 6) }]) {
    const sb = sandbox(o);
    run(sb, 'duelTick()');
    assert.ok(!sb.calls.includes('stop_dig'), JSON.stringify(o));
  }
});

test('mineflayer-pvp : ≥ 625 ms entre deux coups, même si la cible sort et revient à portée', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z;
  for (let i = 0; i < 80; i++) {                         // 4 s de ticks de 50 ms
    z.position = vec(i % 6 < 3 ? 2.5 : 4.4, 64, 0.5);    // repoussé, revient, repoussé…
    sb.bot.pvp.update();
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    sb.clock.t += 50;
  }
  const at = sb.calls.filter((c) => c.startsWith('attack:stone_sword@')).map((c) => Number(c.split('@')[1]));
  assert.ok(at.length >= 4, `${at.length} coups`);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 625, `écart ${at[i] - at[i - 1]} ms`);
});

test('mineflayer-pvp : pioche ou repas resté en main → l épée d abord, puis la recharge complète', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'cooked_beef' });
  sb.bot.pvp.target = z;
  for (let i = 0; i < 20; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; }
  const hits = sb.calls.filter((c) => /^(equip|attack)/.test(c));
  assert.strictEqual(hits[0], 'equip:stone_sword');
  assert.match(hits[1], /^attack:stone_sword@/);
  assert.ok(Number(hits[1].split('@')[1]) >= 625);
});

test('zombie collé : un pas de recul, relâché dès qu il s éloigne ; jamais dans le vide', () => {
  const z = foe('zombie', 1.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:true'));
  z.position = vec(3.5, 64, 0.5);
  run(sb, 'duelTick()');
  assert.strictEqual(sb.calls[sb.calls.length - 1], 'back:false');
  const sb2 = sandbox({ target: foe('zombie', 1.5), digging: false, held: 'stone_sword' });
  sb2.bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
  run(sb2, 'duelTick()');
  assert.ok(!sb2.calls.includes('back:true'));
});

test('une erreur dans un coup ne gèle pas le combat', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z;
  let n = 0;
  sb.bot.lookAt = () => (++n === 1 ? Promise.reject(new Error('look')) : Promise.resolve());
  for (let i = 0; i < 40; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; }
  assert.ok(sb.calls.some((c) => c.startsWith('attack:')));
});

test('squelette pris pour cible : course droite sur sol plat, sprint lâché près de lui, chemin normal sinon', () => {
  const s = foe('skeleton', 9.5);
  const sb = sandbox({ target: s, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = s;
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, true);
  assert.ok(sb.calls.includes('sprint:true'));
  s.position = vec(3.5, 64, 0.5);
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('sprint:false'));
  sb.bot.blockAt = (q) => (q.x === 2 ? { name: 'lava', boundingBox: 'empty' } : { name: q.y < 64 ? 'stone' : 'air', boundingBox: q.y < 64 ? 'block' : 'empty' });
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, false);
  sb.bot.pvp.target = null;
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, false);
});

test('mort en reculant : la touche est relâchée, le bot ne réapparaît pas en marche arrière', () => {
  const sb = sandbox({ target: foe('zombie', 1.5), digging: false });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:true'));
  sb.bot.health = 0;
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:false'));
});
