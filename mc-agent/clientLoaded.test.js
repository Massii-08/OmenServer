'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { installClientLoaded } = require('./clientLoaded');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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

test('index.js pose l\'annonce juste après createBot', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('const bot = mineflayer.createBot(botOpts);');
  const call = src.indexOf('installClientLoaded(bot', at);
  assert.ok(at > 0 && call > at && call - at < 900);
});
