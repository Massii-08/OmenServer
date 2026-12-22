'use strict';
// `PVP.stop()` de mineflayer-pvp arme `pathfinder.stop()` puis attend `path_stop` 5 s : au contact (chemin
// vide) rien ne consomme le drapeau, le setGoal SUIVANT est annulé, ou `setGoal(null)` l'efface 5 s plus
// tard. Vrais plugins (mineflayer-pathfinder + mineflayer-pvp) sur un bot de laboratoire.
const { test } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const { Vec3 } = require('vec3');
const registry = require('prismarine-registry')('1.21.4');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { PVP } = require('mineflayer-pvp/lib/PVP');
const { installPvpStop } = require('./pvpStop');
const { createHoldState, installGoalHold, holdSetGoal, hold } = require('./goalHold');

function rawBot() {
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
  return bot;
}

function labBot(opts) {
  const bot = rawBot();
  bot.pvp = new PVP(bot);
  installPvpStop(bot, opts);
  return bot;
}

const zombie = (x = 2) => ({ name: 'zombie', height: 1.9, isValid: true, position: new Vec3(x, 64, 0.5) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const count = (bot) => { const c = { n: 0 }; bot.on('stoppedAttacking', () => { c.n++; }); return c; };

test('a) cible morte au contact : le but posé aussitôt après reste actif (1 tick puis 5,2 s)', async () => {
  const bot = labBot();
  const prey = zombie();
  await bot.pvp.attack(prey);
  bot.emit('entityGone', prey);
  const g = new goals.GoalNear(8, 64, 0, 1);
  bot.pathfinder.setGoal(g);
  bot.emit('physicsTick');
  assert.strictEqual(bot.pathfinder.goal, g, 'après un tick');
  await wait(5200);
  assert.strictEqual(bot.pathfinder.goal, g, 'après 5,2 s');
});

test('b) stoppedAttacking part en moins de 50 ms, une seule fois', async () => {
  const bot = labBot();
  await bot.pvp.attack(zombie());
  const c = count(bot);
  const stopped = bot.pvp.stop();
  await wait(45);
  assert.strictEqual(c.n, 1);
  await stopped;
  await wait(20);
  assert.strictEqual(c.n, 1);
  assert.ok(!bot.pvp.target);
  assert.strictEqual(bot.pathfinder.goal, null, 'le GoalFollow de pvp est retiré');
});

test('c) le but d’un AUTRE est conservé', async () => {
  const bot = labBot();
  await bot.pvp.attack(zombie());
  const g = new goals.GoalNear(8, 64, 0, 1);
  bot.pathfinder.setGoal(g);
  await bot.pvp.stop();
  bot.emit('physicsTick');
  assert.strictEqual(bot.pathfinder.goal, g);
});

test('d) attack(B) pendant attack(A) : B est la cible et son but est actif', async () => {
  const bot = labBot();
  const a = zombie(2); const b = zombie(3);
  const log = [];
  bot.on('startedAttacking', () => log.push(['start', bot.pvp.target]));
  bot.on('stoppedAttacking', () => log.push(['stop', bot.pvp.target]));
  await bot.pvp.attack(a);
  await bot.pvp.attack(b);
  bot.emit('physicsTick');
  assert.strictEqual(bot.pvp.target, b);
  assert.strictEqual(bot.pathfinder.goal.entity, b);
  assert.deepStrictEqual(log, [['start', a], ['stop', undefined], ['start', b]]);
});

test('e) stop sans cible : rien', async () => {
  const bot = labBot();
  const c = count(bot);
  const g = new goals.GoalNear(8, 64, 0, 1);
  bot.pathfinder.setGoal(g);
  await bot.pvp.stop();
  assert.strictEqual(c.n, 0);
  assert.strictEqual(bot.pathfinder.goal, g);
});

test('f) double installation : une seule méthode, un seul événement', async () => {
  const bot = labBot();
  const stop = bot.pvp.stop;
  installPvpStop(bot);
  assert.strictEqual(bot.pvp.stop, stop);
  await bot.pvp.attack(zombie());
  const c = count(bot);
  await bot.pvp.stop();
  assert.strictEqual(c.n, 1);
});

test('g) plugin pvp pas encore injecté : posé à inject_allowed, une seule fois', () => {
  const bot = rawBot();
  // le chargeur de mineflayer écoute inject_allowed AVANT nous : il crée bot.pvp, puis notre écouteur passe
  bot.once('inject_allowed', () => { bot.pvp = new PVP(bot); });
  installPvpStop(bot);
  installPvpStop(bot);
  assert.strictEqual(bot.listenerCount('inject_allowed'), 2);
  bot.emit('inject_allowed');
  assert.ok(Object.prototype.hasOwnProperty.call(bot.pvp, 'stop'));
});

test('h) but de pvp sous verrou (charge squelette) : la fin du combat le retire quand même', async () => {
  const bot = rawBot();
  const state = createHoldState();
  installGoalHold(bot.pathfinder, state);
  bot.pvp = new PVP(bot);
  installPvpStop(bot, { clearGoal: () => holdSetGoal(bot.pathfinder, state, null) });
  const prey = zombie();
  await bot.pvp.attack(prey);
  hold(state, Date.now() + 60000, 'skeleton_rush');
  bot.emit('entityGone', prey);
  assert.strictEqual(bot.pathfinder.goal, null);
});

test('i) un écouteur qui lève ne casse pas l’appelant : l’erreur est dite', async () => {
  const errors = [];
  const bot = labBot({ onError: (e) => errors.push(e.message) });
  await bot.pvp.attack(zombie());
  bot.on('stoppedAttacking', () => { throw new Error('boum'); });
  await bot.pvp.stop();
  assert.deepStrictEqual(errors, ['boum']);
});
