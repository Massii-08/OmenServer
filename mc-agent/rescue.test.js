'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('./rescue');
const T0 = 1e12;
const STONE = { name: 'stone', boundingBox: 'block' }; const AIR = { name: 'air', boundingBox: 'empty' }; const WATER = { name: 'water', boundingBox: 'empty' };
// Trou d'une case (2 de haut) en pleine roche, y 45.
const pit = (x, y, z) => (x === 0 && z === 0 && (y === 45 || y === 46) ? AIR : STONE);

test('pinnedWhy : 0,99 PV ou muré → il ne viendra pas', () => {
  assert.strictEqual(R.pinnedWhy({ hp: 0.99 }), 'hurt');
  assert.strictEqual(R.pinnedWhy({ hp: 15, sheltered: true }), 'sealed');
  assert.strictEqual(R.pinnedWhy({ hp: 15 }), null);
});

test('healFirst : 0,99 PV et 9 points en poche → guérir ; rien à manger ni régénération → non', () => {
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 12, points: 9 }), true);
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 18, points: 0 }), true);
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 12, points: 0 }), false);
  assert.strictEqual(R.healFirst({ hp: 12, food: 12, points: 9 }), false);
  assert.strictEqual(R.healFirst({ hp: 2, food: 12, points: 9, now: T0, restUntil: T0 + 1 }), false);
});

// 23/12, escp1/NethBot2 : 8,35 PV, faim 4, rien à manger, armure complète, plastron en poche → 22 attentes de 15 à 34 s, dix minutes.
test('donorTrip : la vie qui compte est celle sous l armure ; une vie qui ne remontera pas ne s attend jamais', () => {
  const d = (o) => R.donorTrip({ hp: 8.35, worn: 4, food: 4, points: 0, base: true, ...o });
  assert.strictEqual(d(), 'any', 'escp1 : il part');
  assert.strictEqual(d({ base: false }), 'any');
  assert.strictEqual(d({ hp: 6.5 }), 'base', 'par /home et le rendez-vous seulement');
  assert.strictEqual(d({ hp: 6.5, food: 19 }), 'base');
  assert.strictEqual(d({ hp: 3 }), 'base', 'trop faible et sans régénération : le lieu le plus sûr, le receveur vient');
  assert.strictEqual(d({ hp: 3, food: 19 }), 'rest', 'ses PV remontent : quelques secondes');
  assert.strictEqual(d({ hp: 3, points: 5 }), 'rest', 'il a de quoi manger');
  assert.strictEqual(d({ hp: 6.5, food: 19, base: false }), 'rest', 'à pied, il faut 8 PV');
  assert.strictEqual(d({ hp: 8.35, worn: 2, food: 19 }), 'rest', 'sans armure complète, l ancienne règle : 10 PV');
  assert.strictEqual(d({ hp: 10, worn: 0 }), 'any');
});

test('donorTrip : jamais plus de deux refus de suite', () => {
  const d = (rests, base = false) => R.donorTrip({ hp: 4, worn: 4, food: 19, points: 9, base, rests });
  assert.deepStrictEqual([d(0), d(1), d(2)], ['rest', 'rest', 'any']);
  assert.strictEqual(d(2, true), 'base');
});

test('rescueFoodPoints : repu → tout ce qu il a ; affamé → il garde sa réserve', () => {
  assert.strictEqual(R.rescueFoodPoints({ points: 8, food: 20 }), 8);
  assert.strictEqual(R.rescueFoodPoints({ points: 8, food: 12 }), 0);
  assert.strictEqual(R.rescueFoodPoints({ points: 20, food: 12 }), 8);
  assert.strictEqual(R.rescueFoodPoints({ points: 13, food: 12, hurt: true }), 7, 'lui est blessé : je garde un repas');
});

test('deadlySpot : rdvp1/NethBot1 44,08 — mort il y a 40 s, monstres sur place → pas maintenant', () => {
  const s = { death: { x: 70, y: 87, z: 85, at: T0 - 40000 }, mate: { x: 70, z: 92 }, now: T0, hp: 20, seen: 5 };
  assert.strictEqual(R.deadlySpot(s), 'mobs');
  assert.strictEqual(R.deadlySpot({ ...s, seen: 0 }), null, 'ils sont partis : on livre');
  assert.strictEqual(R.deadlySpot({ ...s, seen: 1 }), null);
  assert.strictEqual(R.deadlySpot({ ...s, seen: 1, hp: 9 }), 'mobs');
  assert.strictEqual(R.deadlySpot({ ...s, mate: { x: 150, z: 92 } }), null, 'il a bougé');
  assert.strictEqual(R.deadlySpot({ ...s, seen: null }), 'unseen');
  assert.strictEqual(R.deadlySpot({ ...s, seen: null, now: T0 + 60000 }), null, 'jamais une longue attente');
  assert.strictEqual(R.deadlySpot({ ...s, death: null }), null);
});

test('roomCells : à deux dans un trou d une case → 3 blocs de recul à creuser, jamais vers l eau', () => {
  const me = { x: 0.5, y: 45, z: 0.5 }; const mate = { x: 0.5, y: 45, z: 0.4 };
  assert.strictEqual(R.roomCells(pit, me, mate).length, 6);
  const wet = (x, y, z) => (x >= 2 && z === 0 ? WATER : pit(x, y, z));
  assert.ok(R.roomCells(wet, me, mate).every((c) => c.x <= 0));
  assert.strictEqual(R.roomCells((x, y, z) => (y >= 45 && (x || z) ? WATER : pit(x, y, z)), me, mate), null);
  assert.deepStrictEqual(R.roomCells((x, y) => (y < 45 ? STONE : AIR), me, mate), [], 'en plaine : rien à creuser');
});

test('wallCells : la paroi du receveur muré ; rien si on se voit ; jamais une paroi qui retient l eau', () => {
  const two = (x, y, z) => (z === 0 && (x === 0 || x === 2) && (y === 45 || y === 46) ? AIR : STONE);
  const a = { x: 0.5, y: 45, z: 0.5 }; const b = { x: 2.5, y: 45, z: 0.5 };
  const w = R.wallCells(two, a, b);
  assert.ok(w.length >= 1 && w.every((c) => c.x === 1 && c.z === 0));
  assert.deepStrictEqual(R.wallCells((x, y) => (y < 45 ? STONE : AIR), a, b), []);
  assert.strictEqual(R.wallCells((x, y, z) => (z === 1 ? WATER : two(x, y, z)), a, b), null);
});

// Le vrai texte de healFirstStep (index.js) : guérir, puis rendre la main sans échec ; sans effet, ne pas s'y enfermer.
test('healFirstStep : muré, soigné à 10 PV, puis le planner re-décide ; sans gain → le but repart', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');
  const i = src.indexOf('async function healFirstStep(');
  const mk = (gain) => {
    const sb = { rescue: R, calls: [], _healRestUntil: 0, Date: { now: () => T0 }, bot: { health: 0.99, food: 12 }, foodPoints: () => 9, buildCtxInv: () => ({}),
      nightUndergroundNow: () => true, nightSealOpen: () => [1], stopMotion() {}, withTimeout: (p) => p, nightSeal: async () => { sb.calls.push('seal'); },
      recoverLowHp: async (n, o) => { sb.calls.push(n + ':' + o.targetHp); sb.bot.health += gain; return { outcome: gain ? 'healed' : 'timeout' }; } };
    const vm = require('node:vm');
    vm.createContext(sb);
    vm.runInContext(src.slice(i, src.indexOf('\n}\n', i) + 2), sb);
    return sb;
  };
  const ok = mk(9.5);
  const r = await ok.healFirstStep({ name: 'iron_deep' });
  assert.deepStrictEqual([ok.calls.join(), r.wait, r.reason], ['seal,iron_deep:10', true, 'recovering']);
  assert.strictEqual(await ok.healFirstStep({ name: 'iron_deep' }), null, 'guéri : le but part tout de suite');
  const no = mk(0);
  await no.healFirstStep({ name: 'iron_deep' });
  assert.strictEqual(await no.healFirstStep({ name: 'iron_deep' }), null);
  assert.ok(src.indexOf('await healFirstStep(g)') < src.indexOf('runGoalSkill(g, _gen)'));
});
