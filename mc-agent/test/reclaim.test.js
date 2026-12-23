'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { reclaimPlaced } = require('../skills/reclaim');

function world({ at = new Vec3(1, 64, 0), name = 'crafting_table', me = new Vec3(0.5, 64, 0.5), pocketAfterMs = 100, drop = true, dig = null, items = [] } = {}) {
  const inv = items.map((n) => ({ name: n, count: 1 }));
  const bot = {
    placed: true, digs: 0, goals: [], equips: [], entities: {}, targetDigBlock: null,
    entity: { position: me },
    inventory: { items: () => inv },
    // comme prismarine-world : une position nue `{x,y,z}` lève
    blockAt: (p) => { const q = p.floored(); return { name: bot.placed && q.equals(at) ? name : 'air', position: q }; },
    equip: async (i) => { bot.equips.push(i.name); },
    digTime: () => 50,
    dig: dig || (async () => {
      bot.digs++; bot.placed = false;
      if (drop) bot.entities[9] = { name: 'item', position: at.offset(0.5, 0.1, 0.5), getDroppedItem: () => ({ name }) };
      if (pocketAfterMs != null) setTimeout(() => bot.give(), pocketAfterMs);
    }),
    stopDigging: () => { bot.stopped = true; },
    give: () => { inv.push({ name, count: 1 }); delete bot.entities[9]; },
    pathfinder: { goal: null, setGoal: (g) => { bot.pathfinder.goal = g; }, goto: (g) => { bot.goals.push(g); bot.pathfinder.goal = g; return bot.onGoto ? bot.onGoto(g) : new Promise(() => {}); } },
  };
  return bot;
}

test('table à portée : cassée, arrivée en poche, aucun trajet', async () => {
  const bot = world();
  const t0 = Date.now();
  assert.deepEqual(await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table'), { ok: true, got: true });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(bot.goals.length, 0);
});

test('position NUE {x,y,z} (four en mémoire) : reprise quand même', async () => {
  const bot = world({ name: 'furnace' });
  assert.equal((await reclaimPlaced(bot, { x: 1, y: 64, z: 0 }, 'furnace')).got, true);
});

test('objet dans une niche injoignable mais ramassé en route : fini dès que la poche monte', async () => {
  const bot = world({ pocketAfterMs: null });
  bot.onGoto = () => { setTimeout(() => bot.give(), 100); return new Promise(() => {}); };   // le trajet ne finit jamais
  const t0 = Date.now();
  assert.equal((await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table', { pickupMs: 100 })).got, true);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(bot.pathfinder.goal, null, 'le trajet abandonné est coupé');
});

test('objet jamais ramassé : borné, raison dite', async () => {
  const bot = world({ pocketAfterMs: null });
  const t0 = Date.now();
  const r = await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table', { pickupMs: 100, fetchMs: 400 });
  assert.equal(r.reason, 'not_picked');
  assert.ok(Date.now() - t0 < 2500);
});

test('trop loin → far, sans un pas ; plus là → rien à faire', async () => {
  const at = new Vec3(30, 64, 0);
  const bot = world({ at });
  assert.equal((await reclaimPlaced(bot, at, 'crafting_table')).reason, 'far');
  assert.equal(bot.goals.length, 0);
  assert.deepEqual(await reclaimPlaced(bot, new Vec3(5, 64, 0), 'crafting_table'), { ok: true, got: false });
});

test('casse qui ne rend jamais la main : coupée, deux essais, dig_failed', async () => {
  const bot = world({ dig: () => new Promise(() => {}) });
  const r = await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table');
  assert.equal(r.reason, 'dig_failed');
  assert.equal(bot.stopped, true);
});

test('jeton annulé : on ne casse rien', async () => {
  const bot = world();
  const r = await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table', { token: { cancelled: true } });
  assert.equal(r.reason, 'cancelled');
  assert.equal(bot.digs, 0);
});

test('le but d\'un autre n\'est jamais coupé', async () => {
  const bot = world({ pocketAfterMs: null });
  const other = { other: true };
  bot.onGoto = () => { bot.pathfinder.goal = other; return new Promise(() => {}); };
  await reclaimPlaced(bot, new Vec3(1, 64, 0), 'crafting_table', { pickupMs: 50, fetchMs: 200 });
  assert.equal(bot.pathfinder.goal, other);
});

test('à la chaîne : le premier est cassé sans attendre, le dernier attend les deux', async () => {
  const bot = world({ name: 'furnace', pocketAfterMs: 700 });
  const t0 = Date.now();
  assert.equal((await reclaimPlaced(bot, new Vec3(1, 64, 0), 'furnace', { noWait: true })).ok, true);
  assert.ok(Date.now() - t0 < 400, 'pas d attente');
  assert.equal(bot.digs, 1);
  bot.placed = true;                                           // le second four, au même endroit pour l essai
  const r = await reclaimPlaced(bot, new Vec3(1, 64, 0), 'furnace', { had: 0, due: 2 });
  assert.deepEqual(r, { ok: true, got: true });
  assert.equal(bot.inventory.items().length, 2, 'les deux sont en poche');
});

test('à la chaîne : un objet manque → on va le chercher, puis on dit combien', async () => {
  const bot = world({ name: 'furnace', pocketAfterMs: null });
  const r = await reclaimPlaced(bot, new Vec3(1, 64, 0), 'furnace', { had: 0, due: 2, pickupMs: 50, fetchMs: 200 });
  assert.equal(r.reason, 'not_picked');
  assert.ok(bot.goals.length >= 1);
});
