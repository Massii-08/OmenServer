'use strict';
// DES PROVISIONS AVANT LA PREMIÈRE DESCENTE AU DIAMANT (25/12) : les décisions pures. Les gestes : index.mealtrip.test.js.
const test = require('node:test');
const assert = require('node:assert');
const M = require('./mealTrip');

// Prêt pour le diamant : armure complète, pioche en fer, le matin, au fond de sa mine de fer, une bête en vue de la base, la poche vide.
const READY = Object.freeze({ done: false, worn: 4, pick: true, value: 0, hp: 20, food: 18, y: 18, day: true, leftMs: 300000,
  home: { x: 0, y: 70, z: 0 }, camped: false, foe: null, prey: 'prey', mate: false, aid: false, busy: false });
const why = (o) => M.mealTripWhy({ ...READY, ...o });

test('ce que vaut une pièce, faim et saturation : cuite, quatre fois la même pièce crue', () => {
  const v = (n) => M.mealValue({ [n]: 1 });
  assert.deepStrictEqual(['beef', 'porkchop', 'mutton', 'chicken'].map(v), [4.8, 4.8, 3.2, 3.2]);
  assert.deepStrictEqual(['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'bread'].map(v), [20.8, 20.8, 15.6, 13.2, 11]);
  assert.deepStrictEqual(['cod', 'salmon', 'rotten_flesh'].map(v), [2.4, 2.4, 2], 'la chair putréfiée ne soigne presque rien');
  assert.deepStrictEqual([M.mealValue({ cooked_beef: 3 }), M.mealValue({ cooked_mutton: 4 })], [62.4, 62.4], 'la cible : trois bœufs ou quatre moutons');
});

test('la poche en carte ou en liste ; le cru compté cuit sur demande ; ce qui ne se mange pas ne compte pas', () => {
  assert.strictEqual(M.mealValue([{ name: 'beef', count: 1 }, null, { name: 'beef', count: 1 }, { name: 'cobblestone', count: 64 }]), 9.6);
  assert.strictEqual(M.mealValue({ beef: 2, bread: 1, iron_pickaxe: 1 }, { cooked: true }), 52.6);
  assert.deepStrictEqual([M.mealValue(null), M.mealValue({}), M.mealValue({ constructor: 3, beef: 0 })], [0, 0, 0]);
  assert.deepStrictEqual(M.mealPieces({ beef: 2, cooked_chicken: 1, rotten_flesh: 9, bread: 4 }), { raw: 2, all: 3 });
  assert.deepStrictEqual(M.mealPieces([{ name: 'mutton', count: 1 }, { name: 'mutton', count: 3 }]), { raw: 4, all: 4 });
});

test('prêt, de jour, sous 40 de valeur, une bête en vue de la base : il y va', () => {
  assert.strictEqual(why({}), null);
  assert.strictEqual(why({ value: 39.9 }), null);
  assert.strictEqual(why({ y: 70 }), null, 'en surface aussi');
  assert.strictEqual(why({ y: 70, home: null, camped: true }), null, 'en surface, la base ne sert pas');
  assert.strictEqual(why({ prey: 'herd' }), null);
});

test('chaque refus a sa raison', () => {
  const cases = { done: { done: true }, armor: { worn: 3 }, no_pick: { pick: false }, stocked: { value: 40 }, busy: { busy: true }, aid_first: { aid: true }, hurt: { hp: 6 },
    night: { day: false }, no_home: { home: null }, camped: { camped: true }, no_prey: { prey: null }, mate_deep: { mate: true, food: 14 } };
  for (const [k, o] of Object.entries(cases)) assert.strictEqual(why(o), k);
  assert.strictEqual(why({ day: null }), 'night', 'heure inconnue : on n y va pas');
  assert.strictEqual(M.mealTripWhy(), 'armor');
});

test('un équipier au fond : le /tpa d abord, sauf à moins de 14 de faim', () => {
  assert.deepStrictEqual([14, 13].map((food) => why({ mate: true, food })), ['mate_deep', null]);
  // Lire la présence prend un verrou de fichier : seulement quand tout le reste dit oui.
  let reads = 0;
  const s = (o) => Object.defineProperty({ ...READY, ...o }, 'mate', { get() { reads++; return false; } });
  M.mealTripWhy(s({ prey: null })); M.mealTripWhy(s({ food: 13 })); M.mealTripWhy(s({ day: false }));
  assert.strictEqual(reads, 0);
  M.mealTripWhy(s({}));
  assert.strictEqual(reads, 1);
});

test('un monstre à douze blocs ferme la surface ; au fond il ne dit rien de la base', () => {
  assert.deepStrictEqual([12, 13, null].map((foe) => why({ y: 70, foe })), ['hostile', null, null]);
  assert.strictEqual(why({ y: 18, foe: 5 }), null);
});

test('en surface, la bonne chasse vient d avoir lieu (grazeStep) : on ne la refait pas ; depuis le fond, c est un autre endroit', () => {
  assert.deepStrictEqual([70, 18].map((y) => why({ y, hunted: true })), ['hunted', null]);
});

test('100 s depuis sous terre, 60 s en surface ; le jour doit durer autant que la chasse', () => {
  assert.deepStrictEqual([M.mealCap(18), M.mealCap(44.9), M.mealCap(45), M.mealCap(70)], [100000, 100000, 60000, 60000]);
  assert.deepStrictEqual([64999, 65000].map((leftMs) => why({ leftMs })), ['late', null]);
  assert.deepStrictEqual([34999, 35000].map((leftMs) => why({ y: 70, leftMs })), ['late', null]);
  // La nuit tombe à 12800 ; un tick = 50 ms.
  assert.deepStrictEqual([0, 10800, 11600, 12800, 18000, 23500, null].map(M.mealDayLeftMs), [640000, 100000, 60000, 0, 0, 665000, 0]);
});

test('le temps de chasse : ce que laissent la cuisson et le retour', () => {
  assert.strictEqual(M.mealHuntMs({ y: 18, spentMs: 8000 }), 57000);
  assert.strictEqual(M.mealHuntMs({ y: 70, spentMs: 0 }), 35000);
  assert.strictEqual(M.mealHuntMs({ y: 18, spentMs: 95000 }), 0);
});

test('en route : un monstre à douze blocs, la nuit ou le temps l arrêtent', () => {
  const stop = (o) => M.mealStop({ foe: null, tod: 6000, leftMs: 20000, ...o });
  assert.strictEqual(stop({}), null);
  assert.deepStrictEqual([12, 12.1].map((foe) => stop({ foe })), ['hostile', null]);
  assert.deepStrictEqual([12799, 12800, 23200].map((tod) => stop({ tod })), [null, 'night', 'night']);
  assert.strictEqual(stop({ leftMs: 0 }), 'time');
});

// 31 redescentes par /home : sous 14 PV, 7 sur 16 sont remontés dans les deux minutes ; au-dessus, 2 sur 15.
test('diveMend : jamais de redescente sous 10 PV tant que les PV peuvent revenir', () => {
  const act = (o) => M.diveMend({ hp: 8, food: 20, points: 0, refused: 0, ...o });
  assert.deepStrictEqual([10, 14, 20, undefined].map((hp) => act({ hp })), ['go', 'go', 'go', 'go'], 'PV inconnus : comme avant');
  assert.deepStrictEqual([act({}), act({ hp: 9.9, food: 18 }), act({ food: 6, points: 2 })], ['mend', 'mend', 'mend']);
  assert.strictEqual(act({ food: 17 }), 'eat', 'rien en poche et la faim coupe le soin : un repas d abord');
  assert.deepStrictEqual([2, 3].map((refused) => act({ refused })), ['mend', 'spent'], 'trois refus sans un PV de gagné : il y va');
  assert.deepStrictEqual([M.MEND_HP, M.MEND_TO_HP, M.MEND_MS], [10, 14, 45000]);
});
