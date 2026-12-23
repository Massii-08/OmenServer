'use strict';
// TROUSSE DE SECOURS (23/12) — décisions pures : quand la demander, quoi donner, à qui et par où.
const test = require('node:test');
const assert = require('node:assert');
const K = require('./rescueKit');
const { IRON_ARMOR_CHAIN, firstUnmet } = require('./goals');

const T0 = 1_800_000_000_000;
/** { nom: nombre } → piles de 64, comme dans un sac. */
const bag = (o) => Object.entries(o).flatMap(([name, n]) => {
  const max = /_(pickaxe|sword|axe)$|^shield$/.test(name) ? 1 : 64;
  const out = [];
  for (let left = n; left > 0; left -= max) out.push({ name, count: Math.min(max, left) });
  return out;
});

test('plus de pioche ni de quoi en refaire une : je le dis ; avec trois bûches, je me débrouille', () => {
  const s = (o) => K.stripped(bag(o));
  assert.strictEqual(s({}), true, 'réapparu sans rien');
  assert.strictEqual(s({ cobblestone: 60, crafting_table: 1 }), true, 'pioche cassée au fond, plus un bâton');
  assert.strictEqual(s({ oak_log: 1 }), true);
  assert.strictEqual(s({ oak_log: 3 }), false, 'table, bâtons et pioche de bois');
  assert.strictEqual(s({ cobblestone: 3, stick: 2, crafting_table: 1 }), false);
  assert.strictEqual(s({ cobblestone: 3, stick: 2 }), true);
  for (const p of ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe']) assert.strictEqual(s({ [p]: 1 }), false, p);
});

test('donneur complet (aprp1/NethBot2) : une pioche de pierre, l épée de bois, la table, des bâtons, du bois, une pile de pierre', () => {
  const k = K.kitPlan(bag({ oak_planks: 9, wooden_sword: 1, stone_sword: 1, stick: 14, cobblestone: 153, oak_log: 10, stone_pickaxe: 3,
    crafting_table: 1, stone_axe: 1, iron_pickaxe: 1, wooden_pickaxe: 1 }), { worn: 4 });
  assert.deepStrictEqual(k, { pick: 'stone_pickaxe', craft: false, items: { wooden_sword: 1, stick: 4, oak_log: 8, crafting_table: 1, cobblestone: 64 } });
});

test('la trousse suffit : le bot dépouillé n a plus que des crafts à faire avant de redescendre', () => {
  const wood = /^(logs|planks_|plank_buffer|cobble_|wooden_pickaxe|block_buffer)/;
  for (const [who, worn, o] of [
    ['aprp1 NB2', 4, { oak_planks: 9, wooden_sword: 1, stone_sword: 1, stick: 14, cobblestone: 153, oak_log: 10, stone_pickaxe: 3, crafting_table: 1, iron_pickaxe: 1 }],
    ['carteC10 NB1, au début', 0, { stick: 1, cobblestone: 90, birch_planks: 7, birch_log: 16, crafting_table: 1, stone_pickaxe: 3, stone_sword: 1 }],
  ]) {
    const k = K.kitPlan(bag(o), { worn });
    const inv = Object.assign({ [k.pick]: 1 }, k.items);
    const g = firstUnmet(IRON_ARMOR_CHAIN, { inv, worn: [], y: 66 });
    assert.ok(g && !wood.test(g.name), `${who} → ${g && g.name}`);
  }
});

test('le donneur garde de quoi travailler : une pioche, de quoi en refaire une, du bois, de la pierre', () => {
  const plan = (o, worn = 2) => K.kitPlan(bag(o), { worn });
  assert.strictEqual(plan({ stone_pickaxe: 1, cobblestone: 2 }), null, 'sa seule pioche');
  assert.strictEqual(plan({ stone_pickaxe: 2, cobblestone: 40 }), null, 'deux pioches, plus un bout de bois');
  assert.strictEqual(plan({ stone_pickaxe: 2, cobblestone: 40, oak_log: 2 }).pick, 'stone_pickaxe');
  assert.strictEqual(plan({ stone_pickaxe: 1, iron_pickaxe: 1 }).pick, 'stone_pickaxe', 'il a celle de fer');
  assert.deepStrictEqual(plan({ stone_pickaxe: 1, cobblestone: 30, stick: 6, crafting_table: 1 }), { pick: 'stone_pickaxe', craft: true, items: { stick: 2 } }, 'il en taille une avant de partir');
  assert.strictEqual(plan({ stone_pickaxe: 1, wooden_pickaxe: 1 }).pick, 'wooden_pickaxe', 'faute de mieux');
  assert.strictEqual(plan({ wooden_pickaxe: 1 }), null);
  const k = plan({ stone_pickaxe: 3, stone_sword: 1, stick: 5, oak_log: 4, cobblestone: 30, crafting_table: 1 });
  assert.deepStrictEqual(k.items, {}, 'ni sa seule épée, ni sa table, ni ses dernières bûches');
});

test('deux épées : la moins bonne ; un bouclier en poche alors qu il en porte un : donné', () => {
  const k = K.kitPlan(bag({ stone_pickaxe: 3, stone_sword: 2, iron_sword: 1, shield: 1 }), { worn: 4, shieldOn: true });
  assert.deepStrictEqual([k.items.stone_sword, k.items.iron_sword, k.items.shield], [1, undefined, 1]);
  assert.strictEqual(K.kitPlan(bag({ stone_pickaxe: 3, shield: 1 }), { worn: 4 }).items.shield, undefined, 'le sien');
});

test('le trajet : à pied s il est tout près, par la base depuis le fond ; plus de 40 s, non', () => {
  const mate = { x: 60, y: 67, z: 0 };
  // carteC10 18,49 : NethBot1 à y -16, NethBot2 en surface à 58 blocs : la marche creuse deux minutes, la base est à 20 blocs de lui.
  assert.deepStrictEqual([K.kitTrip({ self: { x: 2, y: -16, z: 0 }, mate, safe: { x: 42, y: 70, z: 0 } }).via, K.kitTrip({ self: { x: 2, y: -16, z: 0 }, mate })], ['home', undefined].map((v) => v || null));
  assert.strictEqual(K.kitTrip({ self: { x: 40, y: 66, z: 0 }, mate, safe: { x: 42, y: 70, z: 0 } }).via, 'walk');
  assert.strictEqual(K.kitTrip({ self: { x: 400, y: 66, z: 0 }, mate, safe: { x: 260, y: 70, z: 0 } }), null, 'trop loin');
  assert.strictEqual(K.kitTrip({ self: { x: 400, y: 66, z: 0 }, mate, canTp: true }).via, 'tpa');
});

test('à qui : celui qui n a plus de pioche, battement frais, pas deux fois ; un équipier complet passe d abord', () => {
  const m = (o) => Object.assign({ name: 'NethBot2', role: 'worker', x: 30, y: 66, z: 0, at: T0 - 5000, noPick: T0 - 9000 }, o);
  const pick = (o, x) => { const j = K.pickKitMate(Object.assign({ mates: [m(o)], selfName: 'NethBot1', now: T0, self: { x: 0, y: 66, z: 0 }, worn: 4 }, x)); return j && j.to; };
  assert.strictEqual(pick(), 'NethBot2');
  assert.strictEqual(pick({ noPick: undefined }), null);
  assert.strictEqual(pick({ at: T0 - 90000 }), null, 'plus de nouvelles');
  assert.strictEqual(pick({}, { rest: new Map([['NethBot2', T0 + 1000]]) }), null, 'déjà servi');
  assert.strictEqual(pick({ noPick: T0 - 3000 }, { worn: 2 }), null, 'je laisse passer un équipier complet');
  assert.strictEqual(pick({ noPick: T0 - 9000 }, { worn: 2 }), 'NethBot2');
  assert.strictEqual(pick({ name: 'NethBot1' }), null);
  // Il est là où l'un de nous vient de mourir : seulement un donneur complet et en forme.
  const nest = () => true;
  assert.deepStrictEqual([pick({}, { nest, worn: 3, hp: 20 }), pick({}, { nest, worn: 4, hp: 15 }), pick({}, { nest, worn: 4, hp: 20 })], [null, null, 'NethBot2']);
});

test('le donneur part en forme ; de nuit, en armure', () => {
  const f = (o) => K.donorFit(Object.assign({ hp: 20, food: 15, worn: 1 }, o));
  assert.deepStrictEqual([f(), f({ hp: 12 }), f({ food: 4 }), f({ threat: 9 }), f({ night: true }), f({ night: true, worn: 3 })], [true, false, false, false, false, true]);
});
