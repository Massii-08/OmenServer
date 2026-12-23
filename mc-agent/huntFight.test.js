'use strict';
// Fin de combat de chasse avec les VRAIS plugins (mineflayer-pathfinder + mineflayer-pvp) sur un bot de
// laboratoire : `pathfinder.stop()` ne fait qu'ARMER un drapeau, lu au prochain setGoal — qui est alors
// ANNULÉ. Le ramassage qui suivait une mise à mort partait donc dans le vide (kills:1, viande:0).
const { test } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const { Vec3 } = require('vec3');
const registry = require('prismarine-registry')('1.21.4');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { PVP } = require('mineflayer-pvp/lib/PVP');
const { huntPassive, endFight } = require('./skills/hunt');

function labBot() {
  const bot = new EventEmitter();
  bot.setMaxListeners(100);
  bot.version = '1.21.4';
  bot.registry = registry;
  bot.entities = {};
  bot.game = { minY: -64, height: 384 };
  bot.entity = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), effects: {}, height: 1.8, onGround: true };
  bot.inventory = { items: () => [], slots: [] };
  bot.supportFeature = () => true;
  bot.clearControlStates = () => {};
  bot.setControlState = () => {};
  bot.blockAt = () => null;
  bot.world = { raycast: () => null };
  bot.physics = { yawSpeed: 3 };
  bot.lookAt = async () => {};
  bot.stopDigging = () => {};
  pathfinder(bot);
  bot.pathfinder.setMovements(new Movements(bot));
  bot.pvp = new PVP(bot);
  return bot;
}

test('témoin : pvp.stop() seul laisse un drapeau armé qui ANNULE le trajet suivant', async () => {
  const bot = labBot();
  bot.pvp.target = { position: new Vec3(3, 64, 0) };
  bot.pvp.stop().catch(() => {});
  const g = new goals.GoalNear(5, 64, 0, 1);
  bot.pathfinder.setGoal(g);
  assert.strictEqual(bot.pathfinder.goal, null, 'le but posé après stop() est avalé par la lib');
});

test('endFight : le trajet posé juste après la fin du combat est gardé', async () => {
  const bot = labBot();
  const prey = { position: new Vec3(3, 64, 0) };
  bot.pvp.target = prey;
  endFight(bot, prey);
  const g = new goals.GoalNear(5, 64, 0, 1);
  bot.pathfinder.setGoal(g);
  assert.strictEqual(bot.pathfinder.goal, g);
  assert.ok(!bot.pvp.target);
});

test('endFight : ne coupe pas la défense quand pvp vise déjà un AUTRE (zombie)', () => {
  const bot = labBot();
  const zombie = { name: 'zombie', position: new Vec3(2, 64, 0) };
  bot.pvp.target = zombie;
  endFight(bot, { name: 'cow', position: new Vec3(3, 64, 0) });
  assert.strictEqual(bot.pvp.target, zombie);
});

// ── bot factice pour le déroulé ───────────────────────────────────────────────────────────────────
function fakeBot(preys, { onAttack } = {}) {
  const bot = new EventEmitter();
  let food = 0;
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.inventory = { items: () => (food ? [{ name: 'beef', count: food }] : []) };
  bot.nearestEntity = (f) => preys.filter((p) => p.isValid && f(p))
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] || null;
  bot.equip = async () => {};
  bot.attacks = [];
  bot.pvp = {
    target: undefined,
    attack(e) { bot.pvp.target = e; bot.attacks.push(e); if (onAttack) onAttack(bot, e); },
    stop() { bot.pvp.target = undefined; },
  };
  bot.kill = (e) => { e.isValid = false; bot.emit('entityDead', e); food++; };
  return bot;
}
const cow = (id, x) => ({ id, name: 'cow', isValid: true, position: new Vec3(x, 64, 0) });
const fast = { sleep: () => new Promise((r) => setTimeout(r, 1)), pickupMs: 0, retargetMs: 0 };

test('un réflexe a retiré la cible : la chasse frappe à nouveau au lieu d’attendre 15 s devant la bête', async () => {
  const c = cow(1, 3);
  const bot = fakeBot([c], { onAttack: (b, e) => { if (b.attacks.length === 1) b.pvp.target = undefined; else b.kill(e); } });
  const r = await huntPassive(bot, { count: 1 }, null, { ...fast, killTimeoutMs: 400, goto: async () => {} });
  assert.strictEqual(r.kills, 1);
  assert.strictEqual(bot.attacks.length, 2);
});

test('ramassage qui ne finit jamais : borné, la chasse continue', async () => {
  const bot = fakeBot([cow(1, 3), cow(2, 4)], { onAttack: (b, e) => b.kill(e) });
  const r = await huntPassive(bot, { count: 2 }, null, { ...fast, goto: () => new Promise(() => {}), pickupGotoMs: 30 });
  assert.strictEqual(r.kills, 2);
});

test('échéance : à la fin du temps la chasse rend ce qu’elle a tué, avec les causes des bêtes ratées', async () => {
  const a = cow(1, 3); const b2 = cow(2, 4);
  const bot = fakeBot([a, b2], { onAttack: (b, e) => { if (e === a) b.kill(e); } });
  const seen = [];
  const r = await huntPassive(bot, { count: 4, ms: 600 }, null, { ...fast, killTimeoutMs: 5000, graceMs: 0, goto: async () => {}, onPrey: (o) => seen.push(o) });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.kills, 1);
  assert.deepStrictEqual(r.causes, { deadline: 1 });
  assert.deepStrictEqual(seen.map((s) => s.outcome), ['kill', 'deadline']);
});

test('bête blessée encore au contact à la fin du délai : on la finit au lieu de la lâcher à 3 blocs', async () => {
  const c = cow(1, 3);
  const bot = fakeBot([c], { onAttack: (b, e) => setTimeout(() => b.kill(e), 120) });
  const r = await huntPassive(bot, { count: 1 }, null, { ...fast, killTimeoutMs: 40, contactMs: 5000, goto: async () => {} });
  assert.strictEqual(r.kills, 1);
});

test('causes : injoignable et hors de portée sont distinguées', async () => {
  const far = cow(1, 40); const gone = cow(2, 50);
  const bot = fakeBot([far, gone], { onAttack: (b, e) => { e.isValid = false; } });
  const r = await huntPassive(bot, { count: 2, maxDistance: 96, maxFails: 2 }, null,
    { ...fast, goto: async () => {}, approach: async (p) => (p === far ? 'stuck' : true) });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.causes, { stuck: 1, lost: 1 });
});

test('approche : une bête qu’on ne rejoint pas est abandonnée en ~6 s, pas en 30 s', async () => {
  const c = cow(1, 40);
  const bot = fakeBot([c]);
  bot.pathfinder = { setGoal() {}, goto: () => new Promise(() => {}) };
  let t = 0;
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, {
    ...fast, now: () => t, tick: async () => { t += 250; }, goto: async () => {},
  });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.causes, { stuck: 1 });
  assert.ok(t <= 8000, 'abandonnée à ' + t);
});

test('échéance : une bête presque rejointe est finie, pas lâchée à 10 blocs (banc 22/12)', async () => {
  const c = cow(1, 70);
  const bot = fakeBot([c], { onAttack: (b, e) => b.kill(e) });
  bot.pathfinder = { setGoal() {}, goto: () => new Promise(() => {}) };
  let t = 0;
  // 4 blocs/s : 54 blocs à faire avant d'être à portée = 13,5 s ; l'échéance tombe à 11 s.
  const r = await huntPassive(bot, { count: 1, maxDistance: 96, ms: 11000 }, null, {
    ...fast, now: () => t, tick: async () => { t += 250; bot.entity.position.x += 1; }, goto: async () => {},
  });
  assert.strictEqual(r.kills, 1);
});

test('un zombie en chemin : la marche attend la défense (sans lui voler le pathfinder) puis reprend', async () => {
  const c = cow(1, 40);
  const zombie = { name: 'zombie', isValid: true, position: new Vec3(1, 64, 0) };
  const bot = fakeBot([c], { onAttack: (b, e) => b.kill(e) });
  let t = 0; let gotosEnCombat = 0;
  bot.pvp.target = zombie;
  bot.pathfinder = { setGoal() {}, goto: () => { if (bot.pvp.target === zombie) gotosEnCombat++; return new Promise(() => {}); } };
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, {
    ...fast, now: () => t, goto: async () => {},
    tick: async () => { t += 250; if (t === 9000) bot.pvp.target = undefined; if (t > 9000) bot.entity.position.x += 1; },
  });
  assert.strictEqual(r.kills, 1);
  assert.strictEqual(gotosEnCombat, 0);
});
