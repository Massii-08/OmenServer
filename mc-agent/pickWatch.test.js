'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { watchPickLoss, lossWhy } = require('./pickWatch');
const Item = require('prismarine-item')('1.21.4');
const { createWindow } = require('prismarine-windows')('1.21.4');
const reg = require('prismarine-registry')('1.21.4');

function setup() {
  const inv = createWindow(0, 'minecraft:inventory', 'Inventory');
  const bot = { inventory: inv, registry: reg, currentWindow: null, targetDigBlock: null, tossStack: async (it) => inv.updateSlot(it.slot, null) };
  const pick = (used) => { const i = new Item(reg.itemsByName.stone_pickaxe.id, 1); i.durabilityUsed = used; return i; };
  return { inv, bot, pick, events: [] };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('pick_lost : cassée, jetée, partie dans une fenêtre ; déplacée ou usée → rien', async () => {
  const s = setup();
  s.inv.updateSlot(36, s.pick(10));
  watchPickLoss(s.bot, { emit: (e) => s.events.push(e), settleMs: 5 });
  s.inv.updateSlot(36, s.pick(11));
  s.inv.updateSlot(36, null); s.inv.updateSlot(12, s.pick(11));
  await settle();
  assert.strictEqual(s.events.length, 0);
  s.bot.currentWindow = { type: 'minecraft:crafting' };
  s.inv.updateSlot(12, null);
  await settle();
  assert.deepStrictEqual([s.events[0].why, s.events[0].item, s.events[0].left], ['window', 'stone_pickaxe', 120]);
  s.bot.currentWindow = null;
  s.inv.updateSlot(36, s.pick(130)); await settle();
  s.inv.updateSlot(36, null); await settle();
  assert.strictEqual(s.events[1].why, 'broken');
  s.inv.updateSlot(36, s.pick(3)); await settle();
  await s.bot.tossStack(s.inv.slots[36]); await settle();
  assert.deepStrictEqual([s.events[2].why, s.events[2].last_toss], ['tossed', 'stone_pickaxe']);
});

// carteC7/NethBot2 51,43 et 20 autres : pioche usée jusqu'au bout, comptée « jetée » parce qu'une pile de roche était partie moins de 3 s avant.
test('lossWhy : usée jusqu au bout → cassée, même si autre chose vient d être jeté', () => {
  assert.strictEqual(lossWhy({ left: 1, tossedAgoMs: 1500, window: null }), 'broken');
  assert.strictEqual(lossWhy({ left: 40, tossedAgoMs: 1500, window: null }), 'tossed');
  assert.strictEqual(lossWhy({ left: null, tossedAgoMs: 1500, window: null }), 'tossed');
});
