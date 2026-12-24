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

// `returnPos` : la case de retour ; `after` : ce qui arrive au bot pendant qu'il revient (un appel par tick).
async function placeThenGetStuck(guard, { returnPos = new Vec3(8, 64, 0), maxMs = 600, onDrop, after } = {}) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry: require('prismarine-registry')('1.21.11'),
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, onGround: true, velocity: new Vec3(0, 0, 0) },
    controlState: {}, setControlState() {}, clearControlStates() {}, stopDigging() {},
    look: async () => {}, lookAt: async () => {}, equip: async () => {}, placeBlock: async () => {},
    blockAt: () => ({ name: 'stone', position: new Vec3(0, 63, 0) }),
  });
  pathfinder(bot);
  if (guard) installPlaceReturnGuard(bot, { maxMs, onDrop });  // 600 : machine chargée, les six premiers ticks doivent tenir dedans
  let asked = 0;
  bot.pathfinder.getPathTo = () => {
    asked++;
    if (asked > 1) return { status: 'noPath', path: [] };
    const place = { x: 0, y: 64, z: 0, dx: 1, dy: 0, dz: 0, returnPos };   // par défaut : case d'où un /home l'a sorti
    // nœud SOUS le bot : le retour abandonné dès la pose, la bibliothèque le dépasse sans simuler de physique (absente ici)
    return { status: 'success', path: [{ x: 0.5, y: 64, z: 0.5, toBreak: [], toPlace: [place] }] };
  };
  bot.pathfinder.setMovements({ clearCollisionIndex() {}, getScaffoldingItem: () => ({ name: 'dirt' }) });
  bot.pathfinder.setGoal(goal());
  for (let i = 0; i < 6; i++) { bot.emit('physicsTick'); await tick(); }   // chemin, pose, début du retour
  bot.pathfinder.setGoal(goal());                                          // nouveau but : ailleurs
  asked = 1;
  for (let i = 0, t0 = Date.now(); asked < 2 && Date.now() - t0 < (guard ? 2500 : 700); i++) {
    if (after) after(bot, i, Date.now() - t0, asked - 1);
    bot.emit('physicsTick');
    await tick();
  }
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
  bot.entity = { position: new Vec3(9.2, 64, 0.5), onGround: true };
  installPlaceReturnGuard(bot, { maxMs: 1000 });
  const returnPos = new Vec3(8, 64, 0);
  bot.emit('path_update', { path: [{ toPlace: [{ returnPos }] }, { toPlace: [] }] });
  const live = returnPos.clone();
  bot.emit('physicsTick');
  assert.ok(live.equals(new Vec3(8, 64, 0)) && live instanceof Vec3);
});

const near = () => new Vec3(0.7, 64, 0);   // le bot, en (0,5 ; 64 ; 0,5), en est à 0,7 bloc

test('il tombe quand le délai expire : un chemin est de nouveau calculé pour le nouveau but', async () => {
  const after = (bot, i, ms) => {
    if (ms < 300) return;            // puis tombe sans toucher le sol : sa hauteur change à chaque tick quand les 600 ms expirent
    bot.entity.onGround = false;
    bot.entity.position.y -= 0.4;
  };
  assert.ok(await placeThenGetStuck(true, { returnPos: near(), after }) >= 1);
});

test('téléporté à 20 blocs : libéré au tick suivant, sans attendre le délai', async () => {
  let ticks = 0;
  const after = (bot, i) => { ticks = i + 1; if (i === 0) bot.entity.position.set(20.5, 64, 0.5); };
  assert.ok(await placeThenGetStuck(true, { returnPos: near(), maxMs: 60000, after }) >= 1);
  assert.strictEqual(ticks, 1);
});

test('un vrai retour (0,7 bloc, même hauteur) n\'est pas coupé et finit normalement', async () => {
  const drops = [];
  let early = 0;
  const after = (bot, i, ms, computed) => {
    const p = bot.entity.position;
    if (p.x < 1.15) { early += computed; p.x += 0.1; }
  };
  assert.ok(await placeThenGetStuck(true, { returnPos: near(), maxMs: 5000, onDrop: (why) => drops.push(why), after }) >= 1);
  assert.strictEqual(early, 0);
  assert.deepStrictEqual(drops, []);
});

test('onDrop dit la bonne raison, une seule fois, et son erreur ne bloque rien', async () => {
  const run = (x, y, onGround, maxMs) => {
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(x, y, 0.5), onGround };
    const drops = [];
    installPlaceReturnGuard(bot, { maxMs, onDrop: (why) => { drops.push(why); throw new Error('trace'); } });
    const returnPos = near();
    bot.emit('path_update', { path: [{ toPlace: [{ returnPos }] }] });
    const live = returnPos.clone();
    bot.emit('physicsTick');
    bot.emit('physicsTick');
    if (drops.length) assert.ok(live.offset(0.5, 0, 0.5).distanceTo(bot.entity.position) < 0.2);
    return drops;
  };
  assert.deepStrictEqual(run(20.5, 64, true, 60000), ['far']);
  assert.deepStrictEqual(run(0.5, 63.5, true, 60000), ['level']);    // une marche plus bas, au sol
  assert.deepStrictEqual(run(0.5, 63.5, false, 60000), []);          // en l'air à 0,5 : on attend
  assert.deepStrictEqual(run(0.5, 63.2, false, 60000), ['level']);
  assert.deepStrictEqual(run(0.5, 64, true, 0), ['late']);
});

test('index.js pose la garde avec le pathfinder', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('bot.loadPlugin(pathfinder);');
  const call = src.indexOf('installPlaceReturnGuard(bot', at);
  assert.ok(at > 0 && call > at && call - at < 400);
});
