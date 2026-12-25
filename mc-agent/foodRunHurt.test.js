'use strict';
// 24/10 : blessé à faim 15-17, rien en poche → la quête de nourriture ne partait qu'à faim ≤ 14
// (FOOD_RUN_HUNGER), alors que sous 18 la régénération est déjà coupée : le bot restait à 1-2 PV.
const { test } = require('node:test');
const assert = require('node:assert');
const { foodRunNeeded, FOOD_RUN_HUNGER, mealWaits } = require('./caution');

// 24/12 : sur 64 parties, 38 sorties sur 103 lâchaient un filon ou un four allumé avec plus de 8 PV et plus de 6 de faim.
test('mealWaits : en forme, un filon ou une cuisson passe avant le repas (rejeu de quatre parties)', () => {
  const cas = {
    'dixu3/NethBot2 4,71 : premier bloc d une grappe de dix, bêtes à 59 blocs': { food: 9, hp: 20, work: 'vein', preyCost: 59 },
    'dixv1/NethBot1 3,08 : en route vers neuf fers': { food: 9, hp: 20, work: 'vein', preyCost: 144 },
    'carteC20/NethBot2 7,24 : douze fers au four, les derniers de son armure': { food: 8, hp: 19, work: 'furnace', preyCost: null },
    'carteE9/NethBot3 5,88 : vingt-cinq fers au four': { food: 9, hp: 19, work: 'furnace', preyCost: 185 },
  };
  for (const [name, s] of Object.entries(cas)) assert.strictEqual(mealWaits(s), true, name);
  const vein = { food: 9, hp: 20, work: 'vein', preyCost: null };
  assert.strictEqual(mealWaits({ ...vein, work: null }), false, 'ni filon ni four : comme avant');
  assert.strictEqual(mealWaits({ ...vein, preyCost: 40 }), false, 'une bête à moins de dix secondes');
  assert.strictEqual(mealWaits({ ...vein, hp: 8 }), false, 'blessé : il ne remonte plus');
  assert.strictEqual(mealWaits({ ...vein, hp: 11 }), true, 'rien ne le menace');
  assert.strictEqual(mealWaits({ ...vein, hp: 11, fight: true }), false, 'un combat probable sans régénération');
  assert.strictEqual(mealWaits({ ...vein, hp: 20, fight: true }), true, 'en forme, il se bat');
});

// 25/12, site9/NethBot3 35,4 à 43,2 min : 9 de faim, poche vide, onze attentes de suite en cinq minutes et demie, mort de faim avec 101 diamants.
test('mealWaits : 10 de faim ou moins et la poche vide : il finit le filon entamé, une minute au plus, puis il part', () => {
  const s = { food: 4, hp: 18, work: 'vein', preyCost: 150 };       // dixv1/NethBot1 6,08 : coupé en route vers dix fers, rien trouvé
  assert.deepStrictEqual([0, 30000, 60000, Infinity].map((heldMs) => mealWaits({ ...s, heldMs })), [true, true, false, false]);
  assert.deepStrictEqual([10, 9, 7, 6, 3].map((food) => [mealWaits({ ...s, food, heldMs: 31000 }), mealWaits({ ...s, food, heldMs: 59000 })]), Array(5).fill([true, false]),
    'relu toutes les trente secondes : la minute compte la marge du minuteur');
  assert.strictEqual(mealWaits({ ...s, food: 14, hp: 10, heldMs: 600000 }), true, 'la sortie d un blessé qui n a pas faim : inchangée');
  assert.strictEqual(mealWaits({ ...s, food: 2 }), false, 'presque à sec : tout de suite');
  assert.strictEqual(mealWaits({ ...s, food: undefined }), false, 'faim inconnue');
});

test('foodRunNeeded : blessé (≤ 10 PV) à faim 15-17 et ventre vide → quête prioritaire', () => {
  assert.strictEqual(foodRunNeeded({ food: 17, health: 2, foodItems: 0, now: 1e6, lastRunAt: 0 }), true);
  assert.strictEqual(foodRunNeeded({ food: 17, health: 20, foodItems: 0, now: 1e6, lastRunAt: 0 }), false, 'indemne : inchangé');
  assert.strictEqual(foodRunNeeded({ food: 17, health: 2, foodItems: 3, now: 1e6, lastRunAt: 0 }), false, 'il a à manger : au filet');
  assert.strictEqual(foodRunNeeded({ food: 18, health: 2, foodItems: 0, now: 1e6, lastRunAt: 0 }), false, 'régénère');
  assert.strictEqual(foodRunNeeded({ food: FOOD_RUN_HUNGER, foodItems: 0, now: 1e6, lastRunAt: 0 }), true, 'rétro-compat sans health');
});

test('foodRunNeeded : ventre presque vide et rien en poche → la sourdine de 15 min ne tient plus (mort de faim, 22/12)', () => {
  const base = { health: 11, foodItems: 0, now: 1e6, lastRunAt: 1e6 - 70000, cooldownMs: 900000 };
  assert.strictEqual(foodRunNeeded({ ...base, food: 4 }), true);
  assert.strictEqual(foodRunNeeded({ ...base, food: 0 }), true);
  assert.strictEqual(foodRunNeeded({ ...base, food: 6 }), false, 'pas encore la famine : la sourdine tient');
  assert.strictEqual(foodRunNeeded({ ...base, food: 0, lastRunAt: 1e6 - 30000 }), false, 'une minute entre deux quêtes');
  assert.strictEqual(foodRunNeeded({ ...base, food: 0, foodItems: 2 }), false, 'il a à manger');
});
