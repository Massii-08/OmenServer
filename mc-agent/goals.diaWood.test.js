'use strict';
const test = require('node:test');
const assert = require('assert');
const G = require('./goals');

const logsGoal = () => G.diamondChain(192).find((g) => g.name === 'logs');

test('phase diamant : bâtons + table en poche → pas de bois', () => {
  const c = { inv: { stick: 2, crafting_table: 1, diamond: 1 }, worn: [] };
  assert.strictEqual(G.diaWoodEnough(c), true);
  assert.strictEqual(logsGoal().met(c), true);
});
test('phase diamant : planches pour bâtons et table → pas de bois', () => {
  assert.strictEqual(G.diaWoodEnough({ inv: { oak_planks: 6 } }), true);
  // une table POSÉE à côté ne suit pas le bot : il faut la table EN POCHE, ou 4 planches de plus
  assert.strictEqual(G.diaWoodEnough({ inv: { oak_planks: 2 }, hasTable: true }), false);
  assert.strictEqual(G.diaWoodEnough({ inv: { oak_planks: 2, crafting_table: 1 }, hasTable: true }), true);
  assert.strictEqual(G.diaWoodEnough({ inv: { stick: 2, oak_planks: 4 }, hasTable: true }), true);
});
test('phase diamant : ni bâtons ni planches → bois dû (vrai besoin)', () => {
  const c = { inv: { diamond: 1 }, worn: [] };
  assert.strictEqual(G.diaWoodEnough(c), false);
  assert.strictEqual(logsGoal().met(c), false);
});
test('début de partie (aucun diamant) : 6 planches ne dispensent PAS du bois', () => {
  assert.strictEqual(logsGoal().met({ inv: { oak_planks: 6 }, worn: [] }), false);
});
test('phase diamant : pioche fer+ en poche → bois satisfait', () => {
  assert.strictEqual(logsGoal().met({ inv: { diamond_pickaxe: 1 }, worn: [] }), true);
});

test('diaWoodEnough : planches de deux essences ne font pas des bâtons', () => {
  const { diaWoodEnough } = require('./goals');
  assert.strictEqual(diaWoodEnough({ inv: { oak_planks: 1, birch_planks: 1, crafting_table: 1 } }), false);
  assert.strictEqual(diaWoodEnough({ inv: { oak_planks: 2, crafting_table: 1 } }), true);
});

// ─── LE BOIS D'APRÈS L'ARMURE (24/12) ───────────────────────────────────────────────────────────────
// site7/NethBot3 : une table à refaire, deux planches en poche ; seize bûches demandées, trois arbres, 68 s. site6/NethBot1 : quatre, 66 s.
const WORN = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const after = (inv, o) => Object.assign({ inv, worn: WORN }, o);

test('armure portée : un arbre, pas trois — ce qui manque à la table, aux bâtons, aux deux boucliers et au feu', () => {
  const { need } = logsGoal();
  assert.deepStrictEqual([need(after({ stone_pickaxe: 1 }, { offhand: 'shield' })), need(after({ stone_pickaxe: 1 }, { offhand: null }))], [6, 8], 'poche vide : la rechange ; plus un bouclier : les deux');
  assert.strictEqual(need(after({ stone_pickaxe: 1, oak_planks: 2, stick: 17, cobblestone: 21, shield: 1 }, { offhand: 'shield' })), 3, 'site7/NethBot3 : la table et un peu de feu');
  assert.strictEqual(need(after({ stone_pickaxe: 1, stick: 17, coal: 5, shield: 1 }, { offhand: 'shield' })), 2, 'du charbon en poche : il ne manque que la table');
  assert.ok(need(after({}, { offhand: 'shield' })) <= 7);
  assert.strictEqual(need(after({ stone_pickaxe: 1, oak_log: 9 }, { offhand: 'shield' })), 1, 'jamais zéro ni moins');
});

test('armure portée : couper ce qui est demandé suffit, le but ne redemande pas un second arbre', () => {
  const g = logsGoal();
  const pockets = [{}, { oak_log: 3 }, { wooden_pickaxe: 1 }, { stone_pickaxe: 1 }, { stone_pickaxe: 1, oak_planks: 2, stick: 17 }, { stone_pickaxe: 1, birch_planks: 3, stick: 1 },
    { stone_pickaxe: 1, raw_iron: 3, coal: 4 }, { crafting_table: 1 }, { wooden_pickaxe: 1, oak_planks: 7 }];
  for (const inv of pockets) {
    const c = after(inv);
    assert.strictEqual(g.met(c), false, JSON.stringify(inv));
    assert.strictEqual(g.met(after(Object.assign({}, inv, { spruce_log: g.need(c) }))), true, `${g.need(c)} bûches pour ${JSON.stringify(inv)}`);
  }
});

test('début de partie, sans armure : seize bûches, comme avant ; IRON_CHAIN n’a pas changé', () => {
  const { need, args } = logsGoal();
  assert.deepStrictEqual([need({ inv: {}, worn: [] }), need({ inv: { oak_log: 4 }, worn: ['iron_boots'] }), args.count], [16, 16, 16]);
  assert.strictEqual(need({ inv: { oak_log: 6 }, worn: [] }), 1, 'assez pour le but : une bête qui le coupe ne le renvoie pas au bois (woodToFinish)');
  assert.strictEqual(G.IRON_CHAIN.find((g) => g.name === 'logs').need, undefined);
});
