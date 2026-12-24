'use strict';
// CHASSER POUR UN ÉQUIPIER QUI SE MEURT (23/12) — décisions pures. Cas de référence : carteC14, 10,2 à 21,65 min.
const test = require('node:test');
const assert = require('node:assert');
const R = require('./foodRescue');

const T0 = 1_800_000_000_000;
const NB1 = (o = {}, sos = {}) => Object.assign({ name: 'NethBot1', role: 'worker', x: 39, y: -18, z: 79, at: T0 - 5000, worn: 3, safe: { x: 86, y: 65, z: 76 },
  sos: Object.assign({ at: T0 - 30000, level: 'dying', hp: 0.35, food: 11 }, sos) }, o);
const NB2 = (o = {}, sos = {}) => NB1(Object.assign({ name: 'NethBot2', x: 90, y: 66, z: 80 }, o), Object.assign({ level: 'hurt', hp: 10.42, food: 17, at: T0 - 90000 }, sos));
const pick = (o) => R.pickDistress(Object.assign({ mates: [NB1()], selfName: 'NethBot3', now: T0, worn: 4, dark: 'night' }, o));

test('détresse : mourant à jeun, à toute heure ; seulement blessé, la nuit et quand les grottes lui sont fermées', () => {
  const d = (o) => R.distress(Object.assign({ hp: 0.35, food: 11, points: 0, dying: true, caveOk: false, night: true }, o));
  assert.strictEqual(d({}), 'dying');
  assert.strictEqual(d({ night: false }), 'dying');
  assert.strictEqual(d({ hp: 10.42, food: 17, dying: false }), 'hurt');
  assert.strictEqual(d({ hp: 10.42, food: 17, dying: false, night: false }), null, 'de jour, il chasse lui-même');
  assert.strictEqual(d({ hp: 12.5, food: 17, dying: false, caveOk: true }), null);
  for (const o of [{ points: 3 }, { food: 18 }, { hp: 0 }, { points: undefined }]) assert.strictEqual(d(o), null, JSON.stringify(o));
});

test('le repas : de quoi repasser à 18 de faim, et de quoi remonter', () => {
  assert.deepStrictEqual(R.mealFor({ hp: 0.35, food: 11 }), { min: 7, want: 24 });
  assert.deepStrictEqual(R.mealFor({ hp: 10.42, food: 17 }), { min: 3, want: 9 });
  assert.deepStrictEqual(R.mealFor({ hp: 5.4, food: 2 }), { min: 16, want: 24 });
});

// siteD14 (24/12, 34 à 39,6 min) : trois secouristes partis avec « de quoi » (de la chair putréfiée) n'ont rien jeté ; et pour trois points, un steak ne partait pas.
test('« j ai de quoi le nourrir » : ça part de ma poche, au moins une pièce et jusqu au repas qu il lui faut, une pièce de trop au plus', () => {
  const { foodTossPlan } = require('./hungerFirst');
  const { foodPoints } = require('./food');
  const names = ['cooked_beef', 'cooked_mutton', 'bread', 'beef', 'chicken', 'rotten_flesh', 'potato', 'suspicious_stew'];
  let seen = 0;
  for (const a of names) for (const b of names) for (const n of [1, 2, 5]) for (const k of [0, 1, 4]) for (const mine of [8, 20]) for (const food of [2, 11, 16, 17]) for (const extra of [0, 7]) {
    const items = [{ type: 1, name: a, count: n }, { type: 2, name: b, count: a === b ? 0 : k }];
    const { min } = R.mealFor({ hp: 4.8, food });
    const total = foodPoints(items);
    const have = R.giveable({ points: total, food: mine });
    if (!(have > 0)) continue;
    const plan = foodTossPlan(items, Math.max(min, have - extra), min);   // comme foodRescueStep
    const gone = foodPoints(plan);
    const say = JSON.stringify({ items, mine, food, extra, plan });
    assert.ok(plan.length > 0 && gone >= Math.min(total, min), say);
    assert.ok(gone <= Math.max(have - extra, min + 7) && plan.every((p) => p.name !== 'suspicious_stew' && p.count <= items[p.type - 1].count), say);
    seen += 1;
  }
  assert.ok(seen > 2000, String(seen));
});

test('carteC14 : NethBot1 à 0,35 PV, la nuit → l équipier complet y va tout de suite ; le blessé passe après, son repas dans le même voyage', () => {
  const p = pick({ mates: [NB2(), NB1()] });
  assert.deepStrictEqual([p.to, p.level, p.min, p.want], ['NethBot1', 'dying', 7, 27]);
  assert.strictEqual(pick({ mates: [NB2()], have: 6 }).to, 'NethBot2');
  assert.deepStrictEqual([pick({ mates: [NB2()] }), pick({ mates: [NB2()], have: 6, worn: 3 })], [null, null], 'un blessé qui n est pas mourant : aucune chasse de nuit pour lui, et seulement un bot complet');
});

test('un seul secouriste : pris par un autre, au repos, battement vieux, cartographe ou moi-même → personne', () => {
  assert.strictEqual(pick({ free: () => false }), null);
  assert.strictEqual(pick({ rest: new Map([['NethBot1', T0 + 1000]]) }), null);
  assert.strictEqual(pick({ mates: [NB1({ at: T0 - 70000 })] }), null);
  assert.strictEqual(pick({ mates: [NB1({ role: 'mapper' })] }), null);
  assert.strictEqual(pick({ selfName: 'NethBot1' }), null);
  assert.strictEqual(pick({ mates: [{ name: 'NethBot2', at: T0 }] }), null);
});

test('armure pas finie : je laisse huit secondes à un équipier complet ; de jour, une minute au mourant pour chasser lui-même', () => {
  const at = (ms, o) => !!pick(Object.assign({ mates: [NB1({}, { at: T0 - ms })] }, o));
  assert.deepStrictEqual([at(2000), at(2000, { worn: 3 }), at(9000, { worn: 3 })], [true, false, true]);
  assert.deepStrictEqual([at(30000, { dark: null }), at(61000, { dark: null })], [false, true]);
  assert.strictEqual(at(2000, { dark: null, have: 9 }), true, 'j ai déjà de quoi : rien à attendre');
  assert.strictEqual(at(2000, { dark: 'dusk' }), true, 'la nuit tombe avant qu il ait chassé');
});

// 80 parties (mc-remise) : 31 chasses de nuit de bots complets, 4 nourris, 5 morts. Dans 35 agonies sur 63 un équipier avait déjà de quoi en poche.
test('la viande déjà en poche d abord : celui qui devrait chasser laisse douze secondes à celui qui en a', () => {
  const mates = [NB1({}, { at: T0 - 5000 }), { name: 'NethBot2', role: 'worker', at: T0 - 20000, foodStock: 12, worn: 3 }];
  const go = (o) => !!pick(Object.assign({ mates }, o));
  assert.deepStrictEqual([go({}), go({ have: 8 }), go({ now: T0 + 8000 })], [false, true, true]);
  assert.strictEqual(!!pick({ mates: [mates[0], { ...mates[1], foodStock: 6 }] }), true, 'il n en a pas assez');
  assert.strictEqual(!!pick({ mates: [mates[0], { ...mates[1], sos: { level: 'hurt', at: T0, hp: 8, food: 12 } }] }), true);
  assert.deepStrictEqual([R.giveable({ points: 9, food: 17 }), R.giveable({ points: 9, food: 5 }), R.giveable({ points: 3, food: 5 })], [9, 3, 0]);
});

test('en état d y aller : la nuit, complet à 14 PV ou trois pièces à 18 ; jamais avec un monstre à 12 blocs ni sans arme', () => {
  const f = (o) => R.fitWhy(Object.assign({ hp: 20, worn: 4, armed: true, dark: 'night' }, o));
  assert.strictEqual(f({}), null);
  assert.strictEqual(f({ hp: 14 }), null);
  assert.strictEqual(f({ hp: 12 }), 'hurt');
  assert.strictEqual(f({ worn: 3, hp: 15 }), 'hurt', 'carteC14/NethBot2 à 10,7 min');
  assert.strictEqual(f({ worn: 3, hp: 18 }), null);
  assert.strictEqual(f({ worn: 2 }), 'bare', 'carteC14/NethBot3 à 10,7 min');
  assert.deepStrictEqual([f({ worn: 2, hp: 14, hunt: false }), f({ worn: 1, hp: 20, hunt: false }), f({ hp: 12, hunt: false })], [null, 'bare', null], 'il a la viande : vingt secondes dehors');
  assert.strictEqual(f({ threat: 9 }), 'threat');
  assert.strictEqual(f({ armed: false }), 'unarmed');
  assert.deepStrictEqual([f({ dark: null, worn: 0, hp: 12 }), f({ dark: null, hp: 11 })], [null, 'hurt']);
  assert.deepStrictEqual([f({ dark: 'dusk', worn: 2, hp: 16.47 }), f({ dark: 'dusk', worn: 1 }), f({ dark: 'dusk', worn: 2, hp: 14 })], [null, 'bare', 'hurt'], 'carteC15/NethBot2 à 10,17 min');
  assert.deepStrictEqual([f({ dark: 'late', worn: 2 }), f({ dark: 'late', worn: 3, hp: 16 }), f({ dark: 'late', hp: 12 })], ['bare', null, null], 'il ne serait pas rentré avant la nuit');
});

test('la nuit tombe à 11 000 ; heure inconnue : on ne suppose rien', () => {
  assert.deepStrictEqual([R.darkness({ night: true, tod: 15000 }), R.darkness({ tod: 11500 }), R.darkness({ tod: 12600 }), R.darkness({ tod: 5000 }), R.darkness({ tod: 23500 }), R.darkness({})],
    ['night', 'dusk', 'late', null, null, null]);
});

test('où chasser : la bête en vue, sinon le troupeau connu le plus proche de moi ou de ma base ; de nuit, pas au-delà de 48 blocs', () => {
  const herd = { x: 60, z: 60, n: 6 };
  const near = (p, max) => { const dist = Math.hypot(p.x - herd.x, p.z - herd.z); return dist <= max ? Object.assign({ dist }, herd) : null; };
  const g = (o) => R.huntGround(Object.assign({ safe: { x: 86, z: 76 }, near, dark: 'night' }, o));
  assert.deepStrictEqual([g({}).from, Math.round(g({}).herd.dist)], ['home', 31], 'au fond : /home safe d abord');
  assert.deepStrictEqual(g({ self: { x: 0, z: 0 }, preyCost: 20 }), { from: 'here', herd: null });
  assert.strictEqual(g({ self: { x: 64, z: 60 }, preyCost: 55 }).from, 'here');
  assert.strictEqual(g({ self: { x: 20, z: 60 } }).from, 'here', 'le /home ne gagne pas assez');
  assert.strictEqual(g({ safe: { x: 120, z: 90 } }), null, '67 blocs, de nuit, armure pas finie');
  assert.strictEqual(g({ safe: { x: 120, z: 90 }, worn: 4 }).from, 'home', 'carteC15/NethBot1 : 60 blocs, complet');
  assert.strictEqual(g({ safe: { x: 120, z: 90 }, dark: null }).from, 'home');
  assert.strictEqual(g({ safe: null }), null);
});

test('assez de viande : le compte voulu, ou de quoi le remettre à 18 de faim dès qu un monstre approche ou que ça dure ; il a mangé sans moi, ou je suis touché : fini', () => {
  const d = (o) => R.huntDone(Object.assign({ have: 9, min: 7, want: 24, ms: 10000 }, o));
  assert.strictEqual(d({}), false);
  assert.strictEqual(d({ have: 24 }), true);
  assert.strictEqual(d({ foe: true }), true);
  assert.strictEqual(d({ ms: 36000 }), true);
  assert.strictEqual(d({ have: 3, foe: true, ms: 50000 }), false, 'une bouchée ne le guérit pas');
  assert.deepStrictEqual([d({ have: 0, moot: true }), d({ have: 0, hp: 7 })], [true, true]);
});
