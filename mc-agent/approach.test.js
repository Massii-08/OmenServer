'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createApproach, STALL_MS, STALL_REST_MS } = require('./approach');

const me = { x: 0, y: 64, z: 0 };
const mob = (x, over = {}) => Object.assign({ id: 7, name: 'zombie', position: { x, y: 64, z: 0 } }, over);

/** Fait marcher un zombie de `from` vers nous à `speed` blocs/s ; rend la distance où il est pris en main. */
function walk({ from = 12, speed = 2.33, self = () => me, canSee = () => true, readyMs, to = 3.2 } = {}) {
  const a = createApproach();
  let t = 1000;
  for (let x = from; x > to; x -= speed / 10, t += 100) {
    const z = mob(x);
    a.see([z], self(t), t);
    if (a.pick([z], t, { canSee, readyMs })) return Math.round(x * 10) / 10;
  }
  return null;
}

test('un zombie qui vient est pris en main avec le temps de lâcher le bloc et de recharger l épée', () => {
  const d = walk();
  assert.ok(d >= 5.6 && d <= 6.8, 'pris à ' + d);               // (6,2 − 3,2) / 2,33 = 1,3 s
});

test('un bébé, deux fois plus rapide, est vu de bien plus loin', () => {
  assert.ok(walk({ speed: 5.2 }) >= 8.5);
});

test('un zombie armé demande plus de temps : monter ou se boucher', () => {
  assert.ok(walk({ readyMs: () => 2200 }) >= 7.8);
});

test('caché derrière la roche, immobile, ou qui s éloigne : rien', () => {
  assert.strictEqual(walk({ canSee: () => false }), null);
  const a = createApproach();
  for (let t = 1000; t < 4000; t += 100) {
    const self = { x: (t - 1000) / 250, y: 64, z: 0 };            // c est le BOT qui marche vers un zombie planté
    const z = mob(17);
    a.see([z], self, t);
    assert.strictEqual(a.pick([z], t, { canSee: () => true }), null);
  }
  for (let t = 5000, x = 5; t < 7000; t += 100, x += 0.23) {
    a.see([mob(x)], me, t);
    assert.strictEqual(a.pick([mob(x)], t, { canSee: () => true }), null);
  }
  for (let t = 20000, x = 0; t < 22000; t += 100, x -= 0.43) {   // il nous suit, on marche deux fois plus vite
    const z = mob(5 + ((x / 0.43) * 0.233));
    a.see([z], { x, y: 64, z: 0 }, t);
    assert.strictEqual(a.pick([z], t, { canSee: () => true }), null);
  }
});

test('deux qui viennent : le premier arrivé d abord', () => {
  const a = createApproach();
  let got = null;
  for (let t = 1000, i = 0; t < 4000 && !got; t += 100, i++) {
    const l = [mob(11 - i * 0.233, { id: 1 }), mob(9 - i * 0.233, { id: 2 })];
    a.see(l, me, t);
    got = a.pick(l, t, { canSee: () => true });
  }
  assert.strictEqual(got.id, 2);
});

test('il tourne en rond derrière une grille : on rend la main, et on ne s y reprend pas tout de suite', () => {
  const a = createApproach();
  const picks = [];
  for (let t = 1000, x = 5.8, v = -0.233; t < 16000; t += 100) {
    x += v;
    if (x < 5 || x > 5.8) v = -v;                                // il avance de 0,8, recule de 0,8…
    a.see([mob(x)], me, t);
    if (a.pick([mob(x)], t, { canSee: () => true })) picks.push(t);
  }
  assert.ok(picks.length > 3, 'il vient vraiment, par moments');
  assert.ok(picks.filter((t) => t < 6000).at(-1) <= 1000 + STALL_MS + 1500, picks.join());
  assert.strictEqual(picks.filter((t) => t > 6000 && t < 1000 + STALL_REST_MS).length, 0, picks.join());
});

test('coming : repoussé par un coup il revient ; planté, il ne vient plus', () => {
  const a = createApproach();
  let t = 1000;
  for (let x = 6; x > 3.2; x -= 0.233, t += 100) a.see([mob(x)], me, t);
  assert.strictEqual(a.coming(7, t), true);
  for (let x = 3.2; x < 4.6; x += 0.35, t += 100) a.see([mob(x)], me, t);
  assert.strictEqual(a.coming(7, t), true, 'il vient d être repoussé');
  for (let i = 0; i < 25; i++, t += 100) a.see([mob(4.6)], me, t);
  assert.strictEqual(a.coming(7, t), false);
  assert.strictEqual(a.coming(99, t), false);
});
