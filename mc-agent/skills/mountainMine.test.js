'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { mountainMine, nearestOre, MAX_CUTS } = require('./mountainMine');

const O = (x, y = 70, z = 0) => ({ x, y, z });
function rig(o = {}) {
  const s = { t: 0, at: { x: 0, y: 70, z: 0 }, visits: [], veins: 0, settles: 0, tok: { cancelled: false }, broken: new Set() };
  const d = {
    ores: o.ores || [O(5), O(6), O(20)], tok: s.tok, deadline: 240000,
    now: () => s.t, pos: () => s.at, stateOf: (q) => (s.broken.has(q) ? 'gone' : 'ore'),
    stop: () => null, moved: () => false, canMine: () => true, survival: async () => {},
    goto: async (q) => { s.visits.push(q.x); s.t += 5000; s.at = { ...q }; return { reached: true }; },
    settle: async () => { s.settles++; }, wet: async () => false,
    dig: async (q, left) => { const g = left.filter((k) => Math.abs(k.x - s.at.x) <= 4); g.forEach((k) => s.broken.add(k)); s.t += 1000 * g.length; return g; },
    vein: async () => { s.veins++; return 1; },
  };
  return { s, d: Object.assign(d, o.d ? o.d(s) : {}) };
}

test('un arrêt casse tous les minerais à portée : 2 trajets pour 3 minerais', async () => {
  const { s, d } = rig();
  const r = await mountainMine(d);
  assert.deepStrictEqual(s.visits, [5, 20]);
  assert.deepStrictEqual([r.outcome, r.reached, r.mined, r.gone, r.left], ['done', 2, 3, 0, 0]);
});

test('le minerai suivant est le plus proche d où l on est, pas du départ', async () => {
  const { s, d } = rig({ ores: [O(10), O(-12), O(16)] });
  await mountainMine(d);
  assert.deepStrictEqual(s.visits, [10, 16, -12]);
  assert.strictEqual(nearestOre([], { x: 0, y: 0, z: 0 }), null);
});

test('un trajet coupé est retenté, pas compté comme inatteignable', async () => {
  let n = 0;
  const { s, d } = rig({ ores: [O(5)], d: (st) => ({ goto: async (q) => { st.t += 1000; if (++n < 3) return { reached: false, interrupted: true, why: 'goal_changed' }; st.at = q; return { reached: true }; } }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.outcome, r.mined, r.cut, s.settles], ['done', 1, 2, 2]);
});

// 9 des 11 grappes « unreachable » de toutes les parties n'avaient que des trajets coupés (dixp1/NethBot2 : 3 fois en 90 s).
test('coupé sans arrêt par une fuite → ni unreachable ni minerai rayé : interrupted, et il change de minerai entre-temps', async () => {
  const seen = [];
  const { d } = rig({ ores: [O(5), O(9), O(14)], d: (st) => ({ goto: async (q) => { st.t += 3000; seen.push(q.x); return { reached: false, interrupted: true, why: 'GoalChanged' }; } }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.outcome, r.cut, r.left, r.why], ['interrupted', MAX_CUTS, 3, 'GoalChanged']);
  assert.deepStrictEqual(seen.slice(0, 7), [5, 5, 5, 9, 9, 9, 14]);
});

test('coupé dix fois puis tranquille → la grappe est minée quand même', async () => {
  let n = 0;
  const { d } = rig({ d: (st) => ({ goto: async (q) => { st.t += 3000; if (++n <= 10) return { reached: false, interrupted: true, why: 'GoalChanged' }; st.at = q; return { reached: true }; } }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.outcome, r.mined, r.left], ['done', 3, 0]);
});

test('compte atteint (ou soir) pendant un geste : le jeton du creusage tombe, celui du ramassage reste ; une vraie coupure fait tomber les deux', async () => {
  let why = null; const seen = [];
  const look = (tok) => seen.push([tok.cancelled, tok.grab.cancelled]);
  const { d } = rig({ ores: [O(5)], d: (st) => ({ stop: () => why, dig: async (q, left, tok) => { look(tok); why = 'enough'; look(tok); st.tok.cancelled = true; look(tok); return [q]; } }) });
  await mountainMine(d);
  assert.deepStrictEqual(seen, [[false, false], [true, false], [true, true]]);
});

test('l heure passée : plus un coup de pioche, mais ce qui est tombé se ramasse encore quatre secondes ; l heure est donnée aux gestes', async () => {
  const seen = [];
  const { d } = rig({ ores: [O(5)], d: (st) => ({ deadline: 20000, dig: async (q, left, tok) => {
    for (const t of [19999, 20000, 23999, 24000]) { st.t = t; seen.push([tok.cancelled, tok.grab.cancelled]); }
    seen.push(tok.until); return [q]; } }) });
  await mountainMine(d);
  assert.deepStrictEqual(seen, [[false, false], [true, false], [true, false], [true, true], 20000]);
});

test('trois impasses d affilée → on quitte la grappe, et la raison est dite', async () => {
  let n = 0;
  const { d } = rig({ ores: [O(5), O(9), O(14), O(18), O(22)], d: () => ({ goto: async () => { n++; return { reached: false, why: 'nopath' }; } }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.outcome, r.why, n], ['unreachable', 'nopath', 3]);
});

test('assez de fer, ou le soir : arrêt pendant le geste, avec la raison', async () => {
  for (const why of ['enough', 'dusk']) {
    let halt = null;
    const { s, d } = rig({ d: (st) => ({ stop: () => halt, dig: async (q, l, tok) => { halt = why; assert.strictEqual(tok.cancelled, true); return [q]; } }) });
    const r = await mountainMine(d);
    assert.deepStrictEqual([r.outcome, r.mined, r.left, s.veins], [why, 1, 2, 0]);
  }
});

test('échéance : jamais de nouveau trajet au-delà, le budget restant est transmis', async () => {
  const ms = [];
  const { s, d } = rig({ ores: [O(5), O(50), O(100)], d: (st) => ({ deadline: 20000, goto: async (q, tok, left) => { ms.push(left); st.t += 7000; st.at = q; return { reached: true }; } }) });
  const r = await mountainMine(d);
  assert.strictEqual(r.outcome, 'timeout');
  assert.deepStrictEqual(ms, [20000, 12000]);
  assert.ok(s.t <= 20000);
});

test('annulé pendant le trajet → cancelled, rien de creusé', async () => {
  const { s, d } = rig({ d: (st) => ({ goto: async () => { st.tok.cancelled = true; return { reached: false, interrupted: true }; } }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.outcome, r.mined, s.broken.size], ['cancelled', 0, 0]);
});

test('minerai atteint mais pas en vue → l ancien geste (vein), une seule fois', async () => {
  const { s, d } = rig({ ores: [O(5)], d: () => ({ dig: async () => [] }) });
  const r = await mountainMine(d);
  assert.deepStrictEqual([r.mined, s.veins, r.left], [1, 1, 0]);
});

test('tout déjà parti → gone ; plus de pioche → no_pick', async () => {
  const a = rig({ d: () => ({ stateOf: () => 'gone' }) });
  assert.strictEqual((await mountainMine(a.d)).outcome, 'gone');
  const b = rig({ d: () => ({ canMine: () => false }) });
  assert.strictEqual((await mountainMine(b.d)).outcome, 'no_pick');
  let pick = false;                                          // cassée entre deux minerais : refaite, on continue
  const c = rig({ d: () => ({ canMine: () => pick, repick: async () => (pick = true) }) });
  assert.deepStrictEqual([(await mountainMine(c.d)).outcome, c.s.visits], ['done', [5, 20]]);
});

// 24/12 : cassée devant le DERNIER minerai, le chantier finissait « done » et la grappe, encore pleine, était mise de côté.
test('pioche cassée devant le dernier minerai → no_pick, il reste à prendre ; refaite entre-temps → il est pris', async () => {
  for (const makes of [false, true]) {
    let pick = true, asked = 0;
    const { s, d } = rig({ ores: [O(5)], d: (st) => ({ canMine: () => pick, repick: async () => { asked++; return (pick = makes); },
      dig: async (q) => { if (st.visits.length < 2) { pick = false; return []; } return [q]; }, vein: async () => 0 }) });
    const r = await mountainMine(d);
    assert.deepStrictEqual([r.outcome, r.mined, r.left, asked, s.visits.length], makes ? ['done', 1, 0, 1, 2] : ['no_pick', 0, 1, 1, 1]);
  }
});
