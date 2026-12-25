'use strict';
// skills/reclaim.js : reprendre sa table ne vaut ni une noyade, ni une demi-minute.
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { reclaimPlaced } = require('./reclaim');

function fakeBot(digMs) {
  const at = new Vec3(0, 61, 0);
  const bot = {
    entity: { position: new Vec3(1.5, 60, 0.5) }, entities: {}, digs: 0, bag: [], block: { name: 'crafting_table', position: at },
    inventory: { items: () => bot.bag }, blockAt: (p) => (p.equals(at) ? bot.block : null), digTime: () => digMs(),
    dig: async () => { bot.digs++; bot.block = { name: 'air', position: at }; bot.bag = [{ name: 'crafting_table', count: 1 }]; },
    equip: async () => {}, stopDigging() {}, pathfinder: { goal: null, setGoal() {}, goto: async () => {} },
  };
  return { bot, at };
}

test('sous l\'eau et sans appui, 47 s pour une table : elle est laissée (site8/NethBot2, 12 → 4 PV noyé)', async () => {
  const { bot, at } = fakeBot(() => 46900);
  const r = await reclaimPlaced(bot, at, 'crafting_table');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'slow');
  assert.strictEqual(bot.digs, 0);
});

test('en plein saut, on attend de toucher terre, puis on la casse', async () => {
  const t0 = Date.now();
  const { bot, at } = fakeBot(() => (Date.now() - t0 < 300 ? 18750 : 3750));
  assert.deepStrictEqual(await reclaimPlaced(bot, at, 'crafting_table'), { ok: true, got: true });
  assert.strictEqual(bot.digs, 1);
});

test('à pied sec : reprise tout de suite', async () => {
  const { bot, at } = fakeBot(() => 900);
  assert.deepStrictEqual(await reclaimPlaced(bot, at, 'crafting_table'), { ok: true, got: true });
});
