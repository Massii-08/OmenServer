'use strict';
// Le VRAI mineflayer-pathfinder qui se hisse, un saut de joueur tick par tick, et la règle du serveur : pas de bloc dans un corps.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { pathfinder } = require('mineflayer-pathfinder');
const { installPillarPlace } = require('./pillarPlace');

const JUMP = [0.42, 0.753, 1.001, 1.166, 1.249, 1.252, 1.176, 1.024, 0.796, 0.494, 0.12, 0];   // hauteur des pieds, tick par tick
const beat = () => new Promise((r) => setImmediate(r));
const UP = new Vec3(0, 1, 0);

/** Un bot sur le bloc (0, 63, 0), pieds à 64. `sent` : hauteur des pieds à chaque pose reçue par le serveur. */
function world({ ceiling = false } = {}) {
  const bot = new EventEmitter();
  const w = { bot, sent: [], looks: [], stone: false, jumpAt: -1 };
  const keys = {};
  Object.assign(bot, {
    registry: require('prismarine-registry')('1.21.11'),
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, onGround: true, velocity: new Vec3(0, 0, 0), yaw: 1, pitch: 0 },
    controlState: keys, setControlState: (k, v) => { keys[k] = v; }, getControlState: (k) => !!keys[k], stopDigging() {},
    clearControlStates() { for (const k of Object.keys(keys)) keys[k] = false; },
    look: async (yaw, pitch, force) => { w.looks.push([yaw, pitch, force]); }, lookAt: async () => {}, equip: async () => {},
    blockAt: (p) => ({ name: p.y <= 63 || (w.stone && p.y === 64) ? 'stone' : 'air', position: p }),
  });
  // le serveur : refusé sans un mot si le corps occupe la case ; mineflayer attend alors 5 s
  bot._placeBlockWithOptions = async (ref, face) => {
    const y = bot.entity.position.y;
    w.sent.push(+(y - 64).toFixed(3));
    if (y < ref.position.y + face.y + 1) return new Promise(() => {});
    w.stone = true;
  };
  bot.placeBlock = (ref, face) => bot._placeBlockWithOptions(ref, face, { swingArm: 'right' });
  w.tick = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      if (keys.jump && w.jumpAt < 0 && !ceiling) w.jumpAt = 0;
      const h = w.jumpAt >= 0 ? JUMP[w.jumpAt++] : 0;
      if (w.jumpAt >= JUMP.length) w.jumpAt = -1;
      const floor = w.stone ? 65 : 64;
      bot.entity.position.y = Math.max(floor, 64 + h);
      if (bot.entity.position.y === floor) w.jumpAt = -1;
      bot.entity.onGround = bot.entity.position.y === floor;
      bot.emit('physicsTick');
      await beat();
    }
  };
  return w;
}

/** Le pathfinder doit monter d'un étage : un bloc sous ses pieds, en sautant (`getMoveUp`). → ticks jusqu'au bloc posé, ou null. */
async function climb(guard) {
  const w = world();
  pathfinder(w.bot);
  if (guard) installPillarPlace(w.bot);
  w.bot.pathfinder.getPathTo = () => ({ status: 'success', path: [{ x: 0, y: 65, z: 0, toBreak: [], toPlace: [{ x: 0, y: 63, z: 0, dx: 0, dy: 1, dz: 0, jump: true }] }] });
  w.bot.pathfinder.setMovements({ clearCollisionIndex() {}, getScaffoldingItem: () => ({ name: 'dirt' }) });
  w.bot.pathfinder.setGoal({ isEnd: (n) => n.y >= 65, isValid: () => true, hasChanged: () => false });
  for (let i = 0; i < 40; i++) { await w.tick(); if (w.stone) return { ticks: i, w }; }
  return { ticks: null, w };
}

test('témoin (arène carteD2, 59,61,64) : la bibliothèque pose dès que les pieds quittent le sol, le serveur refuse, rien de posé', async () => {
  const { ticks, w } = await climb(false);
  assert.strictEqual(ticks, null);
  assert.ok(w.sent[0] < 1, `pose à +${w.sent[0]}`);
});

test('la pose part quand les pieds ont dépassé la case : un étage en moins d un demi-tour de saut, sans refus', async () => {
  const { ticks, w } = await climb(true);
  assert.ok(ticks !== null && ticks <= 12, `${ticks} ticks`);
  assert.deepStrictEqual(w.sent.length, 1);
  assert.ok(w.sent[0] >= 1, `pose à +${w.sent[0]}`);
  assert.deepStrictEqual(w.looks.at(-1), [1, -Math.PI / 2, true]);        // tête baissée sans tourner sur soi
});

test('une pose de côté, ou sans sauter, part tout de suite, par la voie d origine', async () => {
  const w = world();
  let raw = 0;
  w.bot.placeBlock = async () => { raw++; };
  installPillarPlace(w.bot);
  await w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP);                                // pas de saut
  w.bot.setControlState('jump', true);
  await w.bot.placeBlock({ position: new Vec3(3, 63, 0) }, UP);                                // pas sous lui
  await w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, new Vec3(1, 0, 0));                 // face de côté
  assert.deepStrictEqual([raw, w.sent, w.looks], [3, [], []]);
});

test('il ne monte pas (plafond) ou le saut est lâché : échec rapide, aucune pose envoyée pour rien', async () => {
  const stuck = world({ ceiling: true });
  installPillarPlace(stuck.bot);
  stuck.bot.setControlState('jump', true);
  let err = null;
  stuck.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { err = e; });
  await stuck.tick(40);
  assert.match(String(err && err.message), /rise/);
  const free = world();
  installPillarPlace(free.bot);
  free.bot.setControlState('jump', true);
  let off = null;
  free.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { off = e; });
  await free.tick(1);
  free.bot.setControlState('jump', false);
  await free.tick(1);
  assert.match(String(off && off.message), /released/);
  assert.deepStrictEqual([stuck.sent, free.sent], [[], []]);
});

test('deux demandes pour la même case partagent la même pose ; un refus rend la main en 1,5 s au lieu de 5', async () => {
  const w = world();
  installPillarPlace(w.bot);
  w.bot.setControlState('jump', true);
  const a = w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP), b = w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP);
  await w.tick(6);
  await Promise.all([a, b]);
  assert.strictEqual(w.sent.length, 1);

  const no = world();
  const said = [];
  installPillarPlace(no.bot, { seenMs: 30, onEvent: (e) => said.push(e) });
  no.bot._placeBlockWithOptions = () => new Promise(() => {});                                 // un corps dans la case : silence du serveur
  no.bot.setControlState('jump', true);
  let err = null;
  const p = no.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { err = e; });
  await no.tick(6);
  await p;
  assert.match(String(err && err.message), /refused/);
  assert.deepStrictEqual([said[0].type, said[0].n, said[0].ko], ['pillar_place', 1, 1]);
});

test('branché dans index.js, une seule fois', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /bot\.loadPlugin\(\(b\) => installPillarPlace\(b, \{ onEvent: emit \}\)\);/);
  const w = world();
  assert.strictEqual(installPillarPlace(w.bot), true);
  assert.strictEqual(installPillarPlace(w.bot), false);
});

test('la main reste au pathfinder tant qu il a un bloc à poser devant lui, et entre deux étages', () => {
  let t = 0;
  const w = world();
  const { bot } = w;
  pathfinder(bot);
  installPillarPlace(bot, { now: () => t });
  const node = (put) => ({ x: 0, y: 64, z: 0, toBreak: [], toPlace: put ? [{ x: 0, y: 63, z: 0 }] : [] });
  const trip = [...Array.from({ length: 12 }, () => node()), node(true), node()];
  assert.strictEqual(bot._mcaPlacing(), false, 'aucun trajet');
  bot.pathfinder.setGoal({ isEnd: () => false, isValid: () => true, hasChanged: () => false });
  bot.emit('path_update', { path: trip });
  assert.strictEqual(bot._mcaPlacing(), false, 'la pose est à douze pas : la main est libre');
  trip.splice(0, 9);                                           // la bibliothèque retire les pas faits du même tableau
  assert.strictEqual(bot._mcaPlacing(), true);
  bot.emit('path_update', { path: [node(), node()] });         // chemin recalculé sans pose : entre deux étages, il se refait à chaque bloc
  t += 1000;
  assert.strictEqual(bot._mcaPlacing(), true);
  t += 1000;
  assert.strictEqual(bot._mcaPlacing(), false);
  bot.emit('path_update', { path: [node(true)] });
  bot.pathfinder.setGoal(null);
  assert.strictEqual(bot._mcaPlacing(), false, 'trajet fini');
});
