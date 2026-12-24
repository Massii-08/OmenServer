'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { looseIron, LIVE_MS, NEAR } = require('./looseIron');

const at = (id, x, y = 98, z = 0, n = 1) => ({ id, x: x + 0.5, y, z: z + 0.5, n });
const FAR = { x: 60, y: 74, z: 0 };
const none = () => null;
/** Il ouvre le minerai, l'objet tombe. */
const dug = (l, q, now = 0, w = 'w') => { l.broke({ x: Math.floor(q.x), y: q.y, z: Math.floor(q.z) }, now); l.drop(q, now + 50, w); };

test('huit fers laissés : un seul tas, à sa place, avec son compte ; un autre à dix blocs est un autre tas', () => {
  const l = looseIron();
  for (const q of [at(1, 3, 98, 0, 3), at(2, 4), at(3, 3, 97, 1, 4), at(9, 14)]) dug(l, q, 0, 'overworld');
  const s = l.spots(FAR, none, 1050, 'overworld');
  assert.deepStrictEqual(s.map((p) => [p.kind, p.key, p.count, p.ids, p.age]), [['drop', 'sol:1', 8, [1, 2, 3], 1], ['drop', 'sol:9', 1, [9], 1]]);
  assert.deepStrictEqual(s[0].ores, [{ x: 3, y: 98, z: 0 }, { x: 4, y: 98, z: 0 }, { x: 3, y: 97, z: 1 }]);
  assert.deepStrictEqual(l.spots(FAR, none, 1000, 'the_nether'), [], 'un autre monde');
});

test('le fer d un autre n est pas à lui : tombé loin de ce qu il vient d ouvrir, ou bien après', () => {
  const l = looseIron();
  l.drop(at(1, 3), 0, 'w');
  l.broke({ x: 20, y: 98, z: 0 }, 0); l.drop(at(2, 3), 100, 'w');
  l.broke({ x: 3, y: 98, z: 0 }, 0); l.drop(at(3, 3), 9000, 'w');
  assert.deepStrictEqual(l.spots(FAR, none, 9000, 'w'), []);
});

test('ramassé, ou cinq minutes passées : oublié ; sorti de vue en tombant : sa dernière place ; disparu sous ses yeux : fondu dans la pile d à côté', () => {
  const l = looseIron();
  for (const id of [1, 2, 3]) dug(l, at(id, id));
  l.taken(1);
  l.gone(3, at(3, 3), { x: 5, y: 98, z: 0 });
  l.drop(at(2, 2, 98, 0, 2), 9000, 'w');                                 // la pile a grossi, bien après le coup de pioche
  l.gone(2, { x: 2.5, y: 91, z: 0.5 }, { x: 2 + NEAR + 9, y: 98, z: 0 });
  const s = l.spots(FAR, none, 200000, 'w');
  assert.deepStrictEqual(s.map((p) => [p.ids, p.count, p.ores[0].y]), [[[2], 2, 91]]);
  assert.deepStrictEqual(l.spots(FAR, none, LIVE_MS + 50, 'w'), []);
});

test('tout près et rien à voir : ce n est pas une grappe ; il vient d être téléporté, l objet a deux secondes pour paraître', () => {
  const l = looseIron(); const me = { x: 5, y: 98, z: 0 };
  dug(l, at(1, 3)); dug(l, at(2, 4));
  assert.deepStrictEqual(l.spots(me, none, 1000, 'w'), []);
  const seen = (id) => (id === 2 ? { x: 4.5, y: 90, z: 0.5, n: 2 } : null);
  const s = l.spots(me, seen, 1500, 'w');
  assert.deepStrictEqual([s.length, s[0].ids, s[0].count, s[0].ores[0].y], [1, [2], 2, 90]);
  l.spots(me, seen, 3500, 'w');
  assert.deepStrictEqual(l.spots(FAR, none, 3600, 'w').map((p) => p.ids), [[2]], 'l autre n y est plus');
});

test('deux passages, pas trois', () => {
  const l = looseIron();
  dug(l, at(1, 3));
  l.tried([1]);
  assert.strictEqual(l.spots(FAR, none, 60, 'w').length, 1);
  l.tried([1]);
  assert.strictEqual(l.spots(FAR, none, 70, 'w').length, 0);
});
