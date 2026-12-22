'use strict';
// Le dernier combustible quitte sa case dès qu'il s'allume : « case vide + poche vide » n'est pas une panne
// sèche (22/12). Four simulé : la case se vide au 2e relevé, les 4 lingots sortent au 8e.
const { test } = require('node:test');
const assert = require('node:assert');
const { smelt } = require('./smelt');

function furnaceBot({ coal, flame }) {
  const bag = { raw_iron: 4, coal, iron_ingot: 0 };
  const slot = { in: 0, fuel: 0, out: 0 };
  let polls = 0;
  const f = {
    fuel: null,
    putInput: async (id, m, q) => { bag.raw_iron -= q; slot.in += q; },
    putFuel: async (id, m, q) => { bag.coal -= q; slot.fuel += q; },
    inputItem: () => (slot.in ? { name: 'raw_iron', count: slot.in } : null),
    fuelItem: () => (slot.fuel ? { name: 'coal', count: slot.fuel } : null),
    outputItem: () => {
      polls++;
      if (polls === 2) { slot.fuel = 0; f.fuel = flame; }
      if (polls === 8) { slot.out = slot.in; slot.in = 0; }
      return slot.out ? { name: 'iron_ingot', count: slot.out } : null;
    },
    takeOutput: async () => { const n = slot.out; slot.out = 0; bag.iron_ingot += n; return { count: n }; },
    takeInput: async () => { bag.raw_iron += slot.in; slot.in = 0; },
    takeFuel: async () => { bag.coal += slot.fuel; slot.fuel = 0; },
    close: () => {},
  };
  return {
    bag,
    registry: { itemsByName: { raw_iron: { id: 1 }, iron_ingot: { id: 2 }, coal: { id: 3 } }, blocksByName: { furnace: { id: 9 } } },
    inventory: { items: () => Object.keys(bag).filter((n) => bag[n]).map((name) => ({ name, count: bag[name] })) },
    findBlock: () => ({ position: { x: 0, y: 64, z: 0 } }),
    openFurnace: async () => f,
  };
}
const RUN = { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['coal'], pollMs: 1 };

test('smelt : dernier charbon en train de brûler (flamme connue) → on attend la fin', async () => {
  const r = await smelt(furnaceBot({ coal: 1, flame: 0.9 }), RUN);
  assert.deepStrictEqual(r, { ok: true, got: 4 });
});

test('smelt : dernier charbon en train de brûler (progression jamais reçue) → on se fie à ce qui est chargé', async () => {
  const r = await smelt(furnaceBot({ coal: 1, flame: null }), RUN);
  assert.deepStrictEqual(r, { ok: true, got: 4 });
});

test('smelt : four qui brûle encore → pas de charbon de plus', async () => {
  const bot = furnaceBot({ coal: 5, flame: 0.9 });
  await smelt(bot, RUN);
  assert.strictEqual(bot.bag.coal, 4);
});

test('smelt : vraiment à sec → no_fuel_left, le fer revient en poche', async () => {
  const bot = furnaceBot({ coal: 1, flame: 0 });
  const r = await smelt(bot, RUN);
  assert.strictEqual(r.reason, 'no_fuel_left');
  assert.strictEqual(r.left, 0);
  assert.strictEqual(bot.bag.raw_iron, 4);
});
