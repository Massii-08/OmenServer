'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { looseIron, LIVE_MS, NEAR, LEFT_MS } = require('./looseIron');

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

// ─── LE MÊME TRAJET COUPÉ EN BOUCLE (24/12, trois parties : 99, 84 et 58 s à repartir vers le même tas, coupé par la même fuite) ───
/** Il est à `d` blocs du tas, qu'il voit : le lui propose-t-on ? Alors il y va, et le trajet est coupé là. */
const near = (d) => ({ x: 3.5 + d, y: 98, z: 0.5 });
const offered = (l, d, now) => l.spots(near(d), (id) => at(id, 3), now, 'w').length === 1;
const pass = (l, d, now, from) => { const on = offered(l, from || d, now); if (on) l.cut([1], d, now, from); return on; };
const pile = () => { const l = looseIron(); dug(l, at(1, 3)); return l; };

test('coupé trois fois sans approcher : laissé (siteC11/NethBot3 : dix-sept fois de suite, à dix-neuf blocs)', () => {
  const l = pile();
  assert.deepStrictEqual([19, 19, 19, 19, 20, 19].map((d) => pass(l, d, 1000)), [true, true, true, false, false, false]);
});

test('coupé, mais chaque fois plus près : le compte repart ; laissé à la troisième qui n avance pas (siteD2/NethBot3)', () => {
  const l = pile();
  assert.deepStrictEqual([111, 49, 23, 52, 49, 53].map((d) => pass(l, d, 1000)), Array(6).fill(true));
  assert.strictEqual(offered(l, 53, 1000), false, 'à la sixième');
});

test('laissé, puis plus près que jamais : repris (siteC4/NethBot3, coupé à trente puis passé à dix)', () => {
  const l = pile();
  assert.deepStrictEqual([28, 24, 30, 30, 10].map((d) => pass(l, d, 1000)), Array(5).fill(true));
  const m = pile();
  assert.deepStrictEqual([28, 24, 30, 30, 30, 30, 22, 10].map((d) => pass(m, d, 1000)), [true, true, true, true, true, false, false, true], 'vingt-deux : deux blocs de mieux ne suffisent pas');
  assert.deepStrictEqual([10, 10, 10, 10].map((d) => pass(m, d, 1000)), [true, true, true, false], 'à dix, le compte est reparti');
});

test('quarante-cinq secondes plus tard : un tas comme un autre, le compte à zéro, et rien ne s est effacé', () => {
  const l = pile();
  for (let i = 0; i < 3; i++) l.cut([1], 19, 1000);
  assert.deepStrictEqual([offered(l, 19, 1000 + LEFT_MS - 1), offered(l, 19, 1000 + LEFT_MS)], [false, true]);
  assert.deepStrictEqual([40, 30, 30, 30, 30, 30].map((d) => pass(l, d, 50000)), [true, true, true, true, true, false], 'l ancienne distance est oubliée aussi');
  const m = pile();
  for (let i = 0; i < 3; i++) m.cut([1], 19, 1000);
  m.cut([1], 19, 1000 + LEFT_MS);
  assert.strictEqual(offered(m, 19, 1000 + LEFT_MS), true, 'sans être relu entre-temps : la première d un nouveau compte');
});

test('parti de plus près qu il n est coupé : le départ compte aussi comme une distance atteinte, sinon la boucle reprend', () => {
  const l = pile();
  assert.deepStrictEqual([1, 2, 3, 4].map(() => pass(l, 23, 1000, 19)), [true, true, true, false]);
  assert.deepStrictEqual([offered(l, 17, 1000), offered(l, 16, 1000)], [false, true]);
});

test('le tas entier est laissé, même grossi d un objet neuf ; un autre tas, non', () => {
  const l = looseIron();
  for (const q of [at(1, 3), at(2, 4), at(9, 30)]) dug(l, q);
  for (let i = 0; i < 3; i++) l.cut([1, 2], 19, 1000);
  dug(l, at(3, 5), 1000);
  const ids = (now) => l.spots({ x: 60, y: 98, z: 0 }, none, now, 'w').map((p) => p.ids);
  assert.deepStrictEqual(ids(1100), [[9]]);
  assert.deepStrictEqual(ids(1000 + LEFT_MS), [[1, 2, 3], [9]]);
  l.cut([77], 19, 1000);                                                 // ramassé entre-temps par un autre : rien à noter
});
