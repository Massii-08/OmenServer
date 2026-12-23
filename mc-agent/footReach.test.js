'use strict';
// ENFERMÉ OU PAS (23/12, carteC7/NethBot2, 40.09) : `shelter out escaped:true` au fond d'une fosse dont deux parois sont percées.
const { test } = require('node:test');
const assert = require('node:assert');
const { canWalkTo, enclosed } = require('./footReach');

const TOP = 63;   // sable plein jusqu'à y=62 : dehors, on a les pieds à 63
/** Plage plate ; `cells` : "x,y,z" → nom. */
const world = (cells = {}) => (x, y, z) => {
  const n = cells[`${x},${y},${z}`] || (y < TOP ? 'sand' : 'air');
  return { name: n, boundingBox: /^(air|water|lava|vine|ladder|.*_carpet)$/.test(n) ? 'empty' : 'block' };
};
const dig = (...cs) => Object.fromEntries(cs.map((c) => [c.join(), 'air']));
const pit = (depth) => dig(...Array.from({ length: depth }, (_, i) => [0, TOP - 1 - i, 0]));
const at = (y) => ({ x: 0.5, y, z: 0.5 });

test('fosse de quatre, deux parois percées : enfermé ; une marche taillée jusqu en haut : libre', () => {
  const cells = Object.assign(pit(4), dig([1, 59, 0], [1, 60, 0]));
  assert.strictEqual(enclosed(world(cells), at(59)), true);
  Object.assign(cells, dig([1, 61, 0], [1, 62, 0], [2, 60, 0], [2, 61, 0], [2, 62, 0], [3, 61, 0], [3, 62, 0], [4, 62, 0]));
  assert.strictEqual(enclosed(world(cells), at(59)), false);
});

test('en surface, au fond d un trou d un bloc, dans une mare, derrière une porte : libre', () => {
  assert.strictEqual(enclosed(world(), at(TOP)), false);
  assert.strictEqual(enclosed(world(pit(1)), at(TOP - 1)), false);
  const pool = {};
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (const y of [60, 61, 62]) pool[`${x},${y},${z}`] = 'water';
  assert.strictEqual(enclosed(world(pool), at(60)), false, 'il remonte à la nage');
  const room = {};
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (const y of [63, 64, 65]) if (Math.max(Math.abs(x), Math.abs(z)) === 2 || y === 65) room[`${x},${y},${z}`] = 'oak_planks';
  assert.strictEqual(enclosed(world(room), at(TOP)), true);
  Object.assign(room, { '2,63,0': 'oak_door', '2,64,0': 'oak_door' });
  assert.strictEqual(enclosed(world(room), at(TOP)), false);
});

test('fosse de deux, clôture d un enclos, à-pic : la tête au ras du bord ne suffit pas, une clôture ne se saute pas, dix blocs de chute non plus', () => {
  assert.strictEqual(enclosed(world(pit(2)), at(TOP - 2)), true);
  const pen = {};
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (Math.max(Math.abs(x), Math.abs(z)) === 2) pen[`${x},63,${z}`] = 'oak_fence';
  assert.strictEqual(enclosed(world(pen), at(TOP)), true);
  const tower = (x, y, z) => ({ name: x === 0 && z === 0 && y < 80 ? 'dirt' : 'air', boundingBox: x === 0 && z === 0 && y < 80 ? 'block' : 'empty' });
  assert.strictEqual(enclosed(tower, at(80)), true);
});

test('chunk pas chargé : aucune conclusion ; debout sur un chemin de terre : libre', () => {
  assert.strictEqual(canWalkTo(() => null, at(TOP), () => false), null);
  assert.strictEqual(enclosed(() => null, at(TOP)), false);
  assert.strictEqual(enclosed(world({ '0,63,0': 'dirt_path' }), at(63.9375)), false);
});
