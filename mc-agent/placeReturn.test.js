'use strict';
// Le VRAI mineflayer-pathfinder sur un bot immobile (coincé derrière une marche) : il pose un bloc, puis
// doit « revenir » à sa case. Le chemin est écrit à la main ; tout le reste est la bibliothèque.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { pathfinder } = require('mineflayer-pathfinder');
const { installPlaceReturnGuard } = require('./placeReturn');

const tick = () => new Promise((r) => setTimeout(r, 5));
const goal = () => ({ isEnd: () => false, isValid: () => true, hasChanged: () => false });

async function placeThenGetStuck(guard) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry: require('prismarine-registry')('1.21.11'),
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, onGround: true, velocity: new Vec3(0, 0, 0) },
    controlState: {}, setControlState() {}, clearControlStates() {}, stopDigging() {},
    look: async () => {}, lookAt: async () => {}, equip: async () => {}, placeBlock: async () => {},
    blockAt: () => ({ name: 'stone', position: new Vec3(0, 63, 0) }),
  });
  pathfinder(bot);
  if (guard) installPlaceReturnGuard(bot, { maxMs: 600 });     // large : machine chargée, les six premiers ticks doivent tenir dedans
  let asked = 0;
  bot.pathfinder.getPathTo = () => {
    asked++;
    if (asked > 1) return { status: 'noPath', path: [] };
    const place = { x: 0, y: 64, z: 0, dx: 1, dy: 0, dz: 0, returnPos: new Vec3(8, 64, 0) };   // case d'où un /home l'a sorti
    return { status: 'success', path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [place] }] };
  };
  bot.pathfinder.setMovements({ clearCollisionIndex() {}, getScaffoldingItem: () => ({ name: 'dirt' }) });
  bot.pathfinder.setGoal(goal());
  for (let i = 0; i < 6; i++) { bot.emit('physicsTick'); await tick(); }   // chemin, pose, début du retour
  bot.pathfinder.setGoal(goal());                                          // nouveau but : ailleurs
  asked = 1;
  for (const t0 = Date.now(); asked < 2 && Date.now() - t0 < (guard ? 5000 : 700);) { bot.emit('physicsTick'); await tick(); }
  return asked - 1;                                                        // chemins calculés pour ce nouveau but
}

test('témoin : sans la garde, plus AUCUN chemin n\'est calculé, même pour un nouveau but', async () => {
  assert.strictEqual(await placeThenGetStuck(false), 0);
});

test('avec la garde, le retour impossible est abandonné et le nouveau but est traité', async () => {
  assert.ok(await placeThenGetStuck(true) >= 1);
});

test('un retour normal n\'est pas touché : la copie garde sa position avant le délai', () => {
  const bot = new EventEmitter();
  bot.entity = { position: new Vec3(3, 64, 3) };
  installPlaceReturnGuard(bot, { maxMs: 1000 });
  const returnPos = new Vec3(8, 64, 0);
  bot.emit('path_update', { path: [{ toPlace: [{ returnPos }] }, { toPlace: [] }] });
  const live = returnPos.clone();
  assert.ok(live.equals(new Vec3(8, 64, 0)) && live instanceof Vec3);
});

test('index.js pose la garde avec le pathfinder', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('bot.loadPlugin(pathfinder);');
  const call = src.indexOf('installPlaceReturnGuard(bot', at);
  assert.ok(at > 0 && call > at && call - at < 400);
});
