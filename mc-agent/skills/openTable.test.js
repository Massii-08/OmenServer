'use strict';
// Le vrai `craft` de mineflayer (plugins/craft.js) face à une table qui ignore des clics.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { withTableWindow, openFurnaceSoon } = require('./openTable');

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

// ─── LE FOUR AUSSI (carteC13/NethBot1, 23/12) : une ouverture ratée tenait 20 s, puis le four restait là avec trois fers ───
const { once } = require('node:events');
function furnaceRig({ opensAt }) {
  const { bot, log } = rig({ opensAt: 0 });
  bot._client = new EventEmitter();
  bot.activateBlock = async () => {
    log.clicks++;
    if (log.clicks === opensAt) setTimeout(() => bot.emit('windowOpen', Object.assign(new EventEmitter(), { type: 'minecraft:furnace', slots: [] })), 5);
  };
  bot.openBlock = async (b) => { bot.activateBlock(b); const [w] = await once(bot, 'windowOpen'); return w; };
  require('mineflayer/lib/plugins/furnace')(bot);
  return { bot, log, oven: { position: new Vec3(1, 64, 1) } };
}

test('four : un clic perdu est refait, et la fenêtre rendue est bien celle d un four', async () => {
  const { bot, log, oven } = furnaceRig({ opensAt: 2 });
  const f = await openFurnaceSoon(bot, oven, FAST);
  assert.strictEqual(typeof f.takeOutput, 'function');
  assert.strictEqual(log.clicks, 2);
  assert.deepStrictEqual(log.events, [{ type: 'table_reclick', clicks: 2, opened: true, block: 'furnace' }]);
});

test('four sourd : abandon en trois secondes environ, sans écouteur qui traîne', async () => {
  const { bot, oven } = furnaceRig({ opensAt: 0 });
  await assert.rejects(openFurnaceSoon(bot, oven, FAST), /window_not_open/);
  assert.strictEqual(bot.listenerCount('windowOpen'), 0);
  const { FURNACE_OPEN } = require('./openTable');
  assert.ok(FURNACE_OPEN.giveUpMs <= 3500 && FURNACE_OPEN.reclickMs < FURNACE_OPEN.giveUpMs / 2);
});

// ─── ACCROUPI AUX YEUX DU SERVEUR (carteE23/bot 2, 24/12) : 19 `table_reclick` de suite, posable mais pas ouvrable ───
const { serverSneaks, standUp } = require('./openTable');

/** Banc de la table, plus les drapeaux que le serveur renvoie (metadata[0]) et le fil des envois dans l'ordre. */
function crouchRig({ opensAt = 1, flags, stringMapper = false }) {
  const r = rig({ opensAt });
  const { bot, log } = r;
  const wire = [];
  bot.entity = { id: 42, position: new Vec3(1.5, 64, 3.5), metadata: flags === undefined ? undefined : [flags] };
  bot.supportFeature = (f) => f === 'newPlayerInputPacket' || (f === 'entityActionUsesStringMapper' && stringMapper);
  bot._client = { write: (name, data) => wire.push({ name, data }) };
  bot.setControlState = (k, v) => { log[k] = v; wire.push({ name: 'control:' + k, data: v }); };
  const click = bot.activateBlock;
  bot.activateBlock = async (b) => { wire.push({ name: 'click' }); return click(b); };
  return Object.assign(r, { wire });
}
const actions = (wire) => wire.filter((w) => w.name === 'entity_action');
const stoodUps = (log) => log.events.filter((e) => e.type === 'stood_up');

test('accroupi aux yeux du serveur : relevé par entity_action avant le premier clic, et dit', async () => {
  const { bot, log, table, recipe, wire } = crouchRig({ flags: 2 });
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
  const sent = wire.findIndex((w) => w.name === 'entity_action');
  assert.ok(sent >= 0 && sent < wire.findIndex((w) => w.name === 'click'), 'relevé avant le clic');
  assert.deepStrictEqual(wire[sent].data, { entityId: 42, actionId: 1, jumpBoost: 0 });
  assert.strictEqual(log.sneak, false);
  assert.deepStrictEqual(log.events, [{ type: 'stood_up', n: 1, opened: true, x: 1, y: 64, z: 1 }]);
});

test('toujours accroupi au re-clic : relevé à chaque fois, compté une seule fois à la fin', async () => {
  const { bot, log, table, recipe, wire } = crouchRig({ flags: 2, opensAt: 2 });
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
  assert.strictEqual(actions(wire).length, 2);
  assert.deepStrictEqual(stoodUps(log), [{ type: 'stood_up', n: 2, opened: true, x: 1, y: 64, z: 1 }]);
});

for (const [nom, flags] of [['debout', 0], ['en course', 8], ['sans metadata', undefined]]) {
  test(`serveur ${nom} : aucun paquet, aucun stood_up`, async () => {
    const { bot, log, table, recipe, wire } = crouchRig({ flags });
    await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
    assert.deepStrictEqual(actions(wire), []);
    assert.deepStrictEqual(log.events, []);
  });
}

test('1.21.6 et plus : setControlState seulement, pas d entity_action', async () => {
  const { bot, log, table, recipe, wire } = crouchRig({ flags: 2, stringMapper: true });
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /non craftingTable/);
  assert.deepStrictEqual(actions(wire), []);
  assert.deepStrictEqual(wire[0], { name: 'control:sneak', data: false });
  assert.strictEqual(stoodUps(log).length, 1);
});

test('serverSneaks / standUp : ne lèvent jamais sur un bot incomplet', () => {
  for (const bot of [null, {}, { entity: {} }, { entity: { metadata: [] } }]) {
    assert.strictEqual(serverSneaks(bot), false);
    assert.strictEqual(standUp(bot), false);
  }
  assert.strictEqual(standUp({ entity: { metadata: [2] } }), true);
});

test('jamais ouverte : table_reclick dit où, à quelle distance, quoi en main, et ce que le serveur voit', async () => {
  const { bot, log, table, recipe } = crouchRig({ flags: 0, opensAt: 0 });
  bot.heldItem = { name: 'cobblestone' };
  bot.blockAt = (p) => (p.equals(table.position) ? { name: 'crafting_table' } : null);
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /window_not_open/);
  const [e] = log.events;
  assert.ok(e.clicks > 1);
  // yeux (1.5, 65.62, 3.5) → centre (1.5, 64.5, 1.5) : 2,29
  assert.deepStrictEqual(e, { type: 'table_reclick', clicks: e.clicks, opened: false, x: 1, y: 64, z: 1, d: 2.3, held: 'cobblestone', srv: 0, is: 'crafting_table' });
});

test('jamais ouverte, bot qui ne sait rien dire : la trace rend null, pas d erreur', async () => {
  const { bot, log, table, recipe } = rig({ opensAt: 0 });
  bot.blockAt = () => { throw new Error('chunk absent'); };
  await assert.rejects(withTableWindow(bot, table, () => bot.craft(recipe, 1, table), FAST), /window_not_open/);
  const [e] = log.events;
  assert.deepStrictEqual(e, { type: 'table_reclick', clicks: e.clicks, opened: false, x: 1, y: 64, z: 1, d: null, held: null, srv: null, is: null });
});
