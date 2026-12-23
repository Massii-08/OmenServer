'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('./witchEscape');
const { escapeRoute } = require('./creeperEscape');

test('witchPlan : courir si un chemin existe, frapper au contact sans issue, sinon murer', () => {
  const p = (o) => W.witchPlan(Object.assign({ dist: 6, seen: true, route: null, hasBlock: true, armed: true, hp: 15 }, o));
  assert.strictEqual(p({ route: {} }), 'run');
  assert.strictEqual(p({ dist: 3 }), 'fight');
  assert.strictEqual(p({}), 'wall');
  assert.strictEqual(p({ hasBlock: false }), 'fight', 'jamais immobile');
  assert.strictEqual(p({ hasBlock: false, armed: false }), 'dig');
  assert.strictEqual(p({ route: {}, runs: 3 }), 'fight', 'elle nous suit : on règle la question');
  assert.strictEqual(p({ route: {}, runs: 3, hp: 8 }), 'run');
  assert.strictEqual(p({ seen: false }), null);
  assert.strictEqual(p({ dist: 12 }), null);
});

test('witchFleeDone : cachée mais collée derrière le coin, ce n est pas fini', () => {
  assert.strictEqual(W.witchFleeDone({ dist: 3, seen: false, hiddenMs: 2000 }), null);
  assert.strictEqual(W.witchFleeDone({ dist: 6, seen: false, hiddenMs: 900 }), 'hidden');
  assert.strictEqual(W.witchFleeDone({ dist: 14, seen: true }), 'far');
  assert.strictEqual(W.witchFleeDone({ dist: 4, seen: false, walled: true }), 'walled');
  assert.strictEqual(W.witchFleeDone({ dist: null }), 'gone');
  assert.strictEqual(W.witchFleeDone({ dist: 6, seen: true, elapsedMs: 8000 }), 'max');
});

test('escapeRoute({ stopAt }) : s arrête à la première case qui suffit', () => {
  const flat = (x, y) => (y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const o = { blockAt: flat, self: { x: 0.5, y: 64, z: 0.5 }, creeper: { x: 4.5, y: 64, z: 0.5 }, keep: 14 };
  const near = escapeRoute(Object.assign({ stopAt: (c) => c.dist >= 6 }, o));
  assert.ok(near.steps < escapeRoute(o).steps && near.dist < 8, JSON.stringify(near));
});
