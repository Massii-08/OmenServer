'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stoneSite } = require('./stoneSite');
const R = require('./oreRoute');

const GRASS = { k: R.ROCK, s: 1.1 };
const STONE = { k: R.ROCK, s: 1.48, stone: true };
const AIR = { k: R.AIR, s: 0 };
const WATER = { k: R.WATER, s: Infinity };
/** Une prairie : le dessus de l'herbe est à y 64, la roche commence quatre blocs plus bas ; `over(x, y, z)` change des cases. */
const meadow = (over = () => null) => (x, y, z) => over(x, y, z) || (y >= 64 ? AIR : y >= 60 ? GRASS : STONE);
const site = (cell, o = {}) => {
  const g = stoneSite(cell, { x: 0.5, y: 64, z: 0.5 }, o);
  let r;
  do { r = g.next(); } while (!r.done);
  return r.value;
};

test('prairie nue : on creuse où l on est', () => {
  const r = site(meadow());
  assert.deepStrictEqual([r.x, r.y, r.z, r.walk_s], [0, 64, 0, 0]);
  assert.ok(r.s > 15 && r.s < 24, String(r.s));
});

test('une roche qui affleure à huit blocs vaut mieux que quatre blocs de terre', () => {
  const r = site(meadow((x, y, z) => (y <= 63 && x >= 8 && x <= 12 && Math.abs(z) <= 1 ? STONE : null)));
  assert.ok(r.x >= 5 && r.x <= 11 && r.walk_s <= 2.5, JSON.stringify(r));
  assert.ok(r.here_s - r.s > 6, `${r.here_s} → ${r.s}`);
});

test('une paroi à six blocs se prend de face, tout de suite', () => {
  const r = site(meadow((x, y, z) => (z <= -6 && y < 70 ? STONE : null)));
  assert.deepStrictEqual([r.z, r.dx, r.dz], [-5, 0, -1]);
  assert.ok(r.s < 8, String(r.s));
});

test('ni vers l eau, ni trop loin, ni dans les jambes d un coéquipier', () => {
  const pond = site(meadow((x, y) => (y < 64 && y >= 60 && x >= 2 ? WATER : null)));
  assert.notStrictEqual(pond.dx, 1);
  const far = site(meadow((x, y) => (x >= 40 && y < 70 ? STONE : null)));
  assert.strictEqual(far.walk_s, 0);
  const cliff = meadow((x, y, z) => (z <= -6 && y < 70 ? STONE : null));
  const beside = site(cliff, { avoid: [{ x: 0.5, y: 64, z: -4.5 }] });
  assert.ok(Math.hypot(beside.x, beside.z + 5) >= 3 && beside.s < 9, JSON.stringify(beside));
});

test('pas de roche à portée : null, l appelant fait comme avant', () => {
  assert.strictEqual(site(meadow((x, y) => (y < 64 ? GRASS : null))), null);
});
