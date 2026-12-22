'use strict';
// Le vrai `craft` de mineflayer (plugins/craft.js) face à une table qui ignore des clics.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { withTableWindow } = require('./openTable');

const FAST = { reclickMs: 30, giveUpMs: 200 };
function rig({ opensAt }) {
  const bot = new EventEmitter();
  const log = { clicks: 0, sneak: null, events: [], closed: 0 };
  bot.registry = require('minecraft-data')('1.21.4');
  bot._emit = (e) => log.events.push(e);
  bot.setControlState = (k, v) => { log[k] = v; };
  bot.lookAt = async () => {};
  bot.closeWindow = () => { log.closed++; };
  bot.activateBlock = async () => {
    log.clicks++;
    if (log.clicks === opensAt) setTimeout(() => bot.emit('windowOpen', { type: 'minecraft:furnace' }), 5);
  };
  require('mineflayer/lib/plugins/craft')(bot);
  return { bot, log, table: { position: new Vec3(1, 64, 1) }, recipe: { requiresTable: true, delta: [], inShape: [[]] } };
}

test('la fenêtre s ouvre au 1er clic : aucun re-clic, aucun event', async () => {
  const { bot, log, table, recipe } = rig({ opensAt: 1 });
  // la fenêtre du banc n'est pas une table : le vrai craft lève APRÈS l'ouverture, preuve qu'il l'a reçue
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
  assert.strictEqual(log.clicks, 1);
  assert.deepStrictEqual(log.events, []);
});

test('1er clic ignoré : on re-clique, debout, et le même craft reprend', async () => {
  const { bot, log, table, recipe } = rig({ opensAt: 2 });
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
  assert.strictEqual(log.clicks, 2);
  assert.strictEqual(log.sneak, false);
  assert.deepStrictEqual(log.events, [{ type: 'table_reclick', clicks: 2, opened: true }]);
});

test('jamais ouverte : abandon borné, et une fenêtre tardive ne réveille pas le craft abandonné', async () => {
  const { bot, log, table, recipe } = rig({ opensAt: 0 });
  const t0 = Date.now();
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /window_not_open/);
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(bot.listenerCount('windowOpen'), 0);
  bot.emit('windowOpen', { type: 'minecraft:furnace' });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(log.closed, 0);
});

test('craft sans fenêtre (ou bot sans événements) : transparent', async () => {
  assert.strictEqual(await withTableWindow({}, null, async () => 7), 7);
  const { bot, table } = rig({ opensAt: 0 });
  assert.strictEqual(await withTableWindow(bot, table, async () => 8, FAST), 8);
});
