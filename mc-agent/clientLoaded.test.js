'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { installClientLoaded } = require('./clientLoaded');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Attend que `ok()` soit vrai (2 s au plus) : une machine chargée ne fait pas échouer l'essai. */
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); };
function fakeBot(version) {
  const bot = new EventEmitter();
  bot.sent = [];
  bot.ground = { name: 'stone' };
  bot.registry = require('prismarine-registry')(version);
  bot.entity = { position: new Vec3(0.5, 64, 0.5) };
  bot.blockAt = () => bot.ground;
  bot._client = { write: (name) => bot.sent.push(name) };
  return bot;
}

test('player_loaded part à chaque spawn (connexion puis respawn), une seule fois', () => {
  for (const v of ['1.21.4', '1.21.8', '1.21.11']) {
    const bot = fakeBot(v);
    installClientLoaded(bot);
    bot.emit('spawn');
    assert.deepStrictEqual(bot.sent, ['player_loaded'], v);
    bot.emit('spawn');
    assert.strictEqual(bot.sent.length, 2, v);
  }
});

test('le sol pas encore reçu → on attend ; jamais reçu → on annonce au bout du délai', async () => {
  const bot = fakeBot('1.21.11');
  bot.ground = null;
  installClientLoaded(bot, { pollMs: 5 });
  bot.emit('spawn');
  await wait(30);
  assert.deepStrictEqual(bot.sent, []);
  bot.ground = { name: 'grass_block' };
  await wait(40);
  assert.deepStrictEqual(bot.sent, ['player_loaded']);
  const lost = fakeBot('1.21.11');
  lost.ground = null;
  installClientLoaded(lost, { pollMs: 5, maxWaitMs: 20 });
  lost.emit('spawn');
  await wait(80);
  assert.deepStrictEqual(lost.sent, ['player_loaded']);
});

test('avant 1.21.4 le paquet n\'existe pas : rien n\'est envoyé ; déconnexion → plus rien non plus', async () => {
  const old = fakeBot('1.21.1');
  installClientLoaded(old);
  old.emit('spawn');
  assert.deepStrictEqual(old.sent, []);
  const gone = fakeBot('1.21.11');
  gone.ground = null;
  installClientLoaded(gone, { pollMs: 5, maxWaitMs: 20 });
  gone.emit('spawn');
  gone.emit('end');
  await wait(60);
  assert.deepStrictEqual(gone.sent, []);
});

// ── Après une mort (banc du 23/12) : 1,5 s figé, vulnérable, à côté du zombie ──
/** Le VRAI greffon physique de mineflayer sur un faux bot. */
function physBot(version = '1.21.4') {
  const bot = fakeBot(version);
  bot.supportFeature = bot.registry.supportFeature;
  bot._client = Object.assign(new EventEmitter(), { write: (name) => bot.sent.push(name) });
  Object.assign(bot.entity, { velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true, height: 1.8 });
  require('mineflayer/lib/plugins/physics')(bot, {});
  return bot;
}
const placeAt = (bot, x) => bot._client.emit('position', { x, y: 64, z: 0.5, yaw: 0, pitch: 0, flags: {}, teleportId: 7 });

test('réapparu : la position reçue est acquittée tout de suite, comme le jeu, et le corps mort ne bouge plus', () => {
  const bot = physBot();
  installClientLoaded(bot);
  bot.emit('spawn');
  bot.sent.length = 0;
  bot.emit('death');
  assert.strictEqual(bot.physicsEnabled, false, 'mort : figé');
  bot.emit('respawn');
  assert.strictEqual(bot.physicsEnabled, true);
  let moved = 0;
  bot.on('forcedMove', () => { moved++; });
  placeAt(bot, 100.5);
  assert.deepStrictEqual(bot.sent, ['teleport_confirm', 'position_look']);
  assert.strictEqual(moved, 1, 'il peut courir');
});

test('avant 1.21.4 : le délai de la bibliothèque est gardé (renvois des vieux serveurs)', () => {
  const bot = physBot('1.21.1');
  installClientLoaded(bot);
  bot.emit('spawn');
  bot.sent.length = 0;
  bot.emit('death');
  bot.emit('respawn');
  placeAt(bot, 100.5);
  assert.ok(!bot.sent.includes('position_look'));
});

test('après une mort, « chargé » attend la position de la nouvelle vie, puis les colonnes d à côté (0,7 s au plus)', async () => {
  const bot = fakeBot('1.21.4');
  const cols = new Set(['0,0']);
  bot.world = { getColumn: (x, z) => (cols.has(x + ',' + z) ? {} : null) };
  installClientLoaded(bot, { pollMs: 5, aroundMs: 60 });
  bot.emit('death');
  bot.emit('spawn');
  await wait(90);
  assert.deepStrictEqual(bot.sent, [], 'encore à la place du mort');
  bot.emit('forcedMove');
  await until(() => bot.sent.length > 0);
  assert.deepStrictEqual(bot.sent, ['player_loaded'], 'les voisines ne le retiennent pas plus longtemps que prévu');
  bot.emit('death');
  bot.emit('forcedMove');
  bot.emit('spawn');
  await wait(20);
  assert.strictEqual(bot.sent.length, 1, 'trois colonnes manquent');
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) cols.add(x + ',' + z);
  await until(() => bot.sent.length > 1);
  assert.strictEqual(bot.sent.length, 2);
});

test('index.js pose l\'annonce juste après createBot', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('const bot = mineflayer.createBot(botOpts);');
  const call = src.indexOf('installClientLoaded(bot', at);
  const next = src.indexOf('bot.loadPlugin(', at);   // avant tout greffon, quelle que soit la longueur des commentaires
  assert.ok(at > 0 && call > at && next > call);
});
