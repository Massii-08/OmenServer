'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('./ironWorth');

test('fer attendu : la montagne montre tout, la grotte cache la moitié du filon', () => {
  assert.strictEqual(W.ironOf('hill', 7), 7);
  assert.ok(Math.abs(W.ironOf('cave', 5.9) - 8.7) < 0.1);
});

test('petite grappe : elle ne vaut que toute proche ; douze minerais valent près d une minute de marche de plus', () => {
  for (const n of [1, 2, 3, 4, 5]) assert.ok(W.gainOf('hill', n) < 10, n + ' en montagne');
  assert.ok(W.gainOf('hill', 12) - W.gainOf('hill', 4) > 45);
  assert.ok(W.gainOf('cave', 8) - W.gainOf('cave', 3) > 30);
  for (const k of ['hill', 'cave']) for (let n = 2; n < 20; n++) assert.ok(W.gainOf(k, n, 99) >= W.gainOf(k, n - 1, 99) - 1e-9, 'plus de minerai ne vaut jamais moins');
});

test('au-delà du besoin, le minerai de trop ne compte pas : la plus proche des deux suffit', () => {
  assert.strictEqual(W.gainOf('hill', 5, 5), W.gainOf('hill', 15, 5));
  assert.ok(Number.isFinite(W.gainOf('hill', 5, 0)) && Number.isFinite(W.gainOf('cave', 5, -3)));
});

test('fer resté au sol : dix secondes par fer, sans rien pour le four ; huit à vingt secondes valent mieux que dix en montagne à trente', () => {
  assert.ok(Math.abs(W.gainOf('drop', 1) - 10.6) < 1e-9);
  assert.ok(W.gainOf('drop', 8) - 20 > W.gainOf('hill', 10) - 31);
  assert.ok(W.gainOf('drop', 2) - 6 > W.gainOf('hill', 10) - 31 && W.gainOf('drop', 1) - 6 < W.gainOf('hill', 10) - 31, 'un seul attend son tour');
  assert.strictEqual(W.gainOf('drop', 9, 3), W.gainOf('drop', 3));
});

test('retards : la meilleure grappe part à zéro, chaque minerai connaît la sienne', () => {
  const list = [{ kind: 'hill', count: 2, ores: [{ x: 1, y: 70, z: 1 }, { x: 2, y: 70, z: 1 }] }, { kind: 'cave', count: 9, ores: [{ x: 9, y: 40, z: 9, material: 'iron_ore' }] }];
  const o = W.lateOres(list, 24);
  assert.deepStrictEqual(o.map((q) => q.of), [0, 0, 1]);
  assert.strictEqual(o[2].late, 0);
  assert.ok(o[0].late > 30 && o[0].late === o[1].late);
});

test('liste courte : la grosse grappe de grotte assez loin reste, la petite très loin tombe, l ordre est celui du profit deviné', () => {
  const from = { x: 0, y: 75, z: 0 };
  const c = (kind, key, count, x, y) => ({ kind, key, count, x, y, z: 0, ores: [{ x, y, z: 0 }] });
  const all = [c('hill', 'loin2', 2, 50, 80), c('hill', 'près3', 3, 10, 76), c('cave', 'grosse', 8, 40, 40), c('hill', 'neuf', 9, 25, 85), c('cave', 'fond1', 1, 45, 20), c('cave', 'près2', 2, 8, 62)];
  const keys = W.shortlist(all, from, 24).map((q) => q.key);
  assert.strictEqual(keys.length, W.KEEP);
  assert.ok(keys.includes('grosse') && keys.includes('neuf') && !keys.includes('fond1') && !keys.includes('loin2'), keys.join());
  assert.deepStrictEqual(W.shortlist([], from), []);
  assert.strictEqual(W.shortlist(all.slice(0, 1), from)[0], all[0]);
});

test('la recherche arrêtée à sa limite : une grotte jamais atteinte passe devant si elle promet nettement plus ; sinon on garde l atteinte', () => {
  const from = { x: 0, y: 80, z: 0 };
  const c = (kind, count, x, y) => ({ kind, count, x, y, z: 0, ores: [{ x, y, z: 0 }] });
  const big = c('cave', 9, 35, 40); const near = c('hill', 2, 10, 82); const list = W.shortlist([near, big], from, 24);
  assert.strictEqual(list[0], big);
  assert.strictEqual(W.settle(list, from, 24, { hit: near, est: 18, full: true }), big);
  assert.strictEqual(W.settle(list, from, 24, { hit: near, est: 18, full: false }), near, 'recherche finie : elle a comparé les vrais trajets');
  const good = c('hill', 9, 12, 82);
  assert.strictEqual(W.settle([big, good], from, 24, { hit: good, est: 15, full: true }), good);
  assert.strictEqual(W.settle(list, from, 24, {}), big, 'rien d atteint : la plus prometteuse');
  assert.strictEqual(W.settle([], from, 24, {}), null);
});
