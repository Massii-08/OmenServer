'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('./stoneDig');

test('pickTier : pierre ou mieux > bois > rien', () => {
  assert.strictEqual(S.pickTier([{ name: 'wooden_pickaxe' }, { name: 'stone_pickaxe' }]), 'stone');
  assert.strictEqual(S.pickTier([{ name: 'iron_pickaxe' }]), 'stone');
  assert.strictEqual(S.pickTier([{ name: 'wooden_pickaxe' }]), 'wood');
  assert.strictEqual(S.pickTier([{ name: 'stone_axe' }]), null);
  assert.strictEqual(S.pickTier(null), null);
});

test('stoneBatchWant : pioche pierre → on complète le LOT (32), jamais moins que le but', () => {
  assert.strictEqual(S.stoneBatchWant({ count: 8, have: 0, tier: 'stone' }), 32);
  assert.strictEqual(S.stoneBatchWant({ count: 8, have: 20, tier: 'stone' }), 12);
  assert.strictEqual(S.stoneBatchWant({ count: 12, have: 30, tier: 'stone' }), 12, 'le but prime quand le lot est déjà là');
});

test('stoneBatchWant : fer en vue → le besoin du but, le reste se ramasse là-bas', () => {
  assert.strictEqual(S.stoneBatchWant({ count: 8, have: 0, tier: 'stone', ironSeen: true }), 8);
});

test('stoneBatchWant : pioche en bois (fragile) ou cartographe → le besoin du but seulement', () => {
  assert.strictEqual(S.stoneBatchWant({ count: 3, have: 0, tier: 'wood' }), 3);
  assert.strictEqual(S.stoneBatchWant({ count: 8, have: 0, tier: 'stone', isMapper: true }), 8);
  assert.strictEqual(S.stoneBatchWant({ count: 0, tier: null }), 1);
});

// AU-DESSOUS DE L'ESCALIER (24/12, carteE18 : il s'arrête à y 20, 12 pierres sur 24, 2 sur 11 ; dix-neuf lots courts sur trente-quatre sous y 22).
const ROCK = { name: 'stone', boundingBox: 'block' };
const AIR = { name: 'air', boundingBox: 'empty' };
/** Une galerie 1×2 le long de x, de `a` à `b`, à y 14 ; `put` : blocs posés. */
const gallery = (a, b, put = {}, wall = ROCK) => (x, y, z) => put[`${x},${y},${z}`] || (z === 0 && (y === 14 || y === 15) && x >= a && x <= b ? AIR : wall);
const FEET = { x: 0, y: 14, z: 0 };

test('flatStone : la paroi la plus proche, pieds et tête dans la roche', () => {
  const at = S.flatStone({ feet: FEET, read: gallery(-9, 3) });
  assert.strictEqual(at.dx, 0, 'le mur de côté, pas le bout de la galerie');
  assert.strictEqual(at.walk, 0);
  const side = { '0,14,1': { name: 'granite', boundingBox: 'block' }, '0,14,-1': { name: 'furnace', boundingBox: 'block' } };
  assert.deepStrictEqual(S.flatStone({ feet: FEET, read: gallery(-9, 3, side) }), { dx: 1, dz: 0, walk: 3 }, 'ni granite, ni son four : le bout, à trois pas');
  assert.strictEqual(S.flatStone({ feet: FEET, read: gallery(-9, 0, {}, { name: 'deepslate', boundingBox: 'block' }) }).walk, 0, 'la deepslate taille des fours aussi');
});

test('flatStone : rien qui coule, sol ferme, et pas plus loin que quelques pas', () => {
  const closed = { '0,14,1': { name: 'dirt', boundingBox: 'block' }, '0,14,-1': { name: 'dirt', boundingBox: 'block' } };
  const water = { name: 'water', boundingBox: 'empty' };
  assert.strictEqual(S.flatStone({ feet: FEET, read: gallery(-9, 2, { ...closed, '2,14,0': water }) }), null, 'de l eau en chemin');
  assert.strictEqual(S.flatStone({ feet: FEET, read: gallery(-9, 2, { ...closed, '2,13,0': AIR }) }), null, 'un trou en chemin');
  assert.strictEqual(S.flatStone({ feet: FEET, read: gallery(-20, 20, closed) }), null, 'trop loin');
  assert.strictEqual(S.flatStone({ feet: FEET, read: () => null }), null, 'rien de chargé');
  assert.strictEqual(S.flatStone(), null);
});

test('stoneStairPlan : escalier jusqu\'à Y20 au plus, 40 paliers, seulement avec une pioche et assez haut', () => {
  assert.deepStrictEqual(S.stoneStairPlan({ y: 70, tier: 'stone' }), { targetY: 20, maxDepth: 40 });
  assert.deepStrictEqual(S.stoneStairPlan({ y: 70, tier: 'wood' }), { targetY: 20, maxDepth: 40 });
  assert.strictEqual(S.stoneStairPlan({ y: 70, tier: null }), null);
  assert.strictEqual(S.stoneStairPlan({ y: 21, tier: 'stone' }), null, 'déjà au fond');
  assert.strictEqual(S.stoneStairPlan({ y: undefined, tier: 'stone' }), null);
});
