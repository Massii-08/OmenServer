'use strict';
// LE LOT DE SOIN (24/12, cookMeat.healLotPlan) : à 10 PV ou moins, la viande se cuit avant d'être mangée. Décision pure.
const test = require('node:test');
const assert = require('node:assert');
const C = require('./cookMeat');

const pocket = (o) => Object.entries(o).map(([name, count]) => ({ name, count }));
const TABLE = { crafting_table: 1, stick: 2 };                 // rien à garder du bois : la table et les bâtons sont là
/** La scène du brief : 5 PV, faim 14, deux fours, des planches. */
const plan = (o = {}, items = { porkchop: 3, oak_planks: 6 }) => C.healLotPlan(Object.assign({ hp: 5, food: 14, sat: 0, ovens: 2, items: pocket(Object.assign({}, TABLE, items)) }, o));

test('healReach : ce qu’un morceau cuit rend vraiment (1,5 point le PV, saturation d’abord, 18 de faim)', () => {
  const at = { hp: 5, food: 14, sat: 0 };
  assert.strictEqual(C.healReach(at), 5, 'rien mangé, faim sous 18 : rien ne revient');
  assert.strictEqual(C.healReach({ hp: 5, food: 20, sat: 12.8 }), 15, 'il vient de manger : ça remonte tout seul');
  assert.strictEqual(C.healReach(at, ['porkchop']), 15);
  assert.ok(C.healReach(at, ['porkchop', 'porkchop']) >= 18);
  assert.ok(C.healReach(at, ['chicken', 'chicken']) >= 16);
  assert.ok(C.healReach(at, ['chicken', 'chicken']) < 18);
  assert.strictEqual(C.healReach({ hp: 5, food: 2, sat: 0 }, ['chicken']), 5, 'à 8 de faim, un seul morceau ne rend rien');
});

test('5 PV, faim 14, deux fours, trois côtelettes, des planches : deux morceaux, un par four, une planche chacun', () => {
  const p = plan();
  assert.deepStrictEqual([p.go, p.reason, p.pieces, p.held, p.can], [true, 'ok', 2, true, true]);
  assert.deepStrictEqual(p.loads, [
    { name: 'porkchop', out: 'cooked_porkchop', count: 1, fuel: { name: 'oak_planks', qty: 1 } },
    { name: 'porkchop', out: 'cooked_porkchop', count: 1, fuel: { name: 'oak_planks', qty: 1 } },
  ]);
  assert.deepStrictEqual(p.convert, []);
});

test('les portes : 10 PV, deux morceaux, un four, personne en vue, pas de remise', () => {
  assert.deepStrictEqual([plan({ hp: 10.5 }).go, plan({ hp: 10.5 }).reason, plan({ hp: 10.5 }).can], [false, 'fine', false]);
  assert.strictEqual(plan({ hp: 10 }).go, true);
  assert.strictEqual(plan({ hp: 0 }).reason, 'fine');
  assert.deepStrictEqual([plan({ ovens: 0 }).reason, plan({ ovens: 0 }).can], ['no_furnace', false]);
  assert.deepStrictEqual([plan({ gift: true }).reason, plan({ gift: true }).can], ['gift', false]);
  const one = plan({}, { porkchop: 1, oak_planks: 6 });
  assert.deepStrictEqual([one.go, one.reason, one.can, one.held], [false, 'few_raw', true, false], 'un seul morceau : il cuirait, il lui en manque un');
  const seen = plan({ clear: false });
  assert.deepStrictEqual([seen.go, seen.reason, seen.can, seen.held], [false, 'threat', true, true], 'quelqu’un en vue : pas maintenant, mais la chasse est finie');
  assert.strictEqual(plan({ hp: 8, food: 20, sat: 12.8 }).reason, 'healing', 'il vient de manger cuit : rien à attendre du four');
  assert.strictEqual(plan({ food: 20, sat: 0 }).go, true);
});

test('combien de morceaux : ce qui ramène vers 18 PV, quatre au plus, jamais moins que les fours n’en prennent pour rien', () => {
  assert.strictEqual(plan({ ovens: 3 }, { chicken: 9, oak_planks: 9 }).pieces, 3);
  assert.strictEqual(plan({ ovens: 4, food: 4, hp: 2 }, { chicken: 9, oak_planks: 9 }).pieces, 4);
  assert.strictEqual(plan({ hp: 10, ovens: 1 }, { beef: 5, oak_planks: 9 }).pieces, 1, 'un seul four : dix secondes, pas vingt');
  assert.strictEqual(plan({ hp: 10, ovens: 2 }, { beef: 5, oak_planks: 9 }).pieces, 2, 'le second four cuit pendant ce temps');
});

test('un four ne prend qu’une sorte ; le meilleur morceau d’abord ; les fours en trop vont au plus gros tas', () => {
  const two = plan({}, { chicken: 4, beef: 1, oak_planks: 6 });
  assert.deepStrictEqual(two.loads.map((l) => [l.name, l.count]), [['beef', 1], ['chicken', 1]]);
  const one = plan({ ovens: 1 }, { beef: 1, mutton: 1, oak_planks: 6 });
  assert.deepStrictEqual(one.loads.map((l) => [l.name, l.count]), [['beef', 1]], 'un seul four, deux sortes : la meilleure');
  const long = plan({ ovens: 1 }, { porkchop: 2, oak_planks: 6 });
  assert.deepStrictEqual(long.loads.map((l) => [l.name, l.count, l.fuel.qty]), [['porkchop', 2, 2]]);
  const three = plan({ ovens: 3 }, { chicken: 3, oak_planks: 6 });
  assert.deepStrictEqual(three.loads.map((l) => l.count), [1, 1, 1]);
});

test('le feu : le bois et les bâtons en trop d’abord, une bûche se fend, le charbon seulement s’il en reste pour le fer', () => {
  const fuel = (p) => p.loads.map((l) => `${l.fuel.name}x${l.fuel.qty}`).join('+');
  assert.strictEqual(fuel(plan({}, { porkchop: 2, oak_planks: 6, coal: 5 })), 'oak_planksx1+oak_planksx1', 'pas le charbon');
  assert.strictEqual(fuel(plan({}, { porkchop: 2, stick: 9, coal: 5 })), 'stickx2+stickx2');
  const log = plan({}, { porkchop: 2, oak_log: 1 });
  assert.deepStrictEqual([fuel(log), log.convert], ['oak_planksx1+oak_planksx1', [{ from: 'oak_log', to: 'oak_planks', logs: 1 }]]);
  assert.strictEqual(fuel(plan({ iron: 8 }, { porkchop: 2, coal: 3 })), 'coalx1+coalx1');
  assert.strictEqual(plan({ iron: 9 }, { porkchop: 2, coal: 3 }).reason, 'no_fuel', 'il ne resterait pas de quoi fondre ses neuf fers');
  assert.strictEqual(plan({ iron: 9, ovens: 1 }, { porkchop: 2, coal: 3 }).go, true, 'dans un seul four, un charbon suffit aux deux');
  assert.deepStrictEqual([plan({}, { porkchop: 2 }).reason, plan({}, { porkchop: 2 }).can], ['no_fuel', false]);
  // sans table en poche, quatre planches lui restent pour en refaire une
  assert.strictEqual(C.healLotPlan({ hp: 5, food: 14, ovens: 2, items: pocket({ porkchop: 2, oak_planks: 4, stick: 2 }) }).reason, 'no_fuel');
});

test('la chasse s’arrête quand la poche tient le lot : les points comptés CUITS', () => {
  const held = (items, o) => plan(o, Object.assign({ oak_planks: 6 }, items)).held;
  assert.strictEqual(held({ porkchop: 1 }), false);
  assert.strictEqual(held({ porkchop: 2 }), true);
  assert.strictEqual(held({ chicken: 2 }), true);
  assert.strictEqual(held({ rabbit: 2 }, { food: 3, hp: 3 }), false, 'à 3 de faim, deux lapins ne le remontent pas : encore une bête');
});

test('un repas déjà prêt en poche se mange d’abord : le four ne cuit que ce qui manque, ou rien', () => {
  assert.strictEqual(plan({}, { porkchop: 3, cooked_beef: 2, oak_planks: 6 }).reason, 'healing');
  const one = plan({ ovens: 1 }, { porkchop: 3, cooked_beef: 1, oak_planks: 6 });
  assert.deepStrictEqual([one.go, one.pieces, one.held], [true, 1, true], 'un cuit, un au four');
  assert.strictEqual(plan({}, { porkchop: 3, rotten_flesh: 9, oak_planks: 6 }).go, true, 'la chair putréfiée n’est pas un repas');
  assert.strictEqual(plan({ hp: 4, food: 15 }, { porkchop: 3, bread: 1, oak_planks: 6 }).rawFirst, null, 'du pain : pas de cru');
});

test('très bas : un morceau cru d’abord s’il relance la régénération, sans entamer un lot tout juste prêt', () => {
  assert.strictEqual(plan({ hp: 4, food: 15 }, { porkchop: 3, oak_planks: 6 }).rawFirst, 'porkchop');
  assert.strictEqual(plan({ hp: 4, food: 15 }, { porkchop: 2, oak_planks: 6 }).rawFirst, null, 'les deux au four');
  assert.strictEqual(plan({ hp: 4, food: 15 }, { porkchop: 1, oak_planks: 6 }).rawFirst, 'porkchop', 'en pleine chasse, le premier relance');
  assert.strictEqual(plan({ hp: 4, food: 14 }, { porkchop: 3, oak_planks: 6 }).rawFirst, null, 'faim 17 : il ne relancerait rien');
  assert.strictEqual(plan({ hp: 5, food: 15 }, { porkchop: 3, oak_planks: 6 }).rawFirst, null);
  assert.strictEqual(plan({ hp: 4, food: 16 }, { beef: 2, chicken: 1, oak_planks: 6 }).rawFirst, 'chicken', 'le moins bon morceau');
  assert.strictEqual(plan({ hp: 9, food: 0 }, { porkchop: 2, oak_planks: 6 }).rawFirst, 'porkchop', 'à jeun complet, il perd un PV toutes les quatre secondes');
});

test('un bot en forme : ses règles n’ont pas bougé', () => {
  assert.strictEqual(C.COOK_LOT_MIN, 3);
  assert.strictEqual(C.cookLotPlan({ items: pocket({ beef: 5 }), furnace: 'pocket', fuelUnits: 40, armorFirst: true }).reason, 'armor_first');
  assert.strictEqual(C.rawEatAllowed({ food: 14, canCook: true }), false);
});
