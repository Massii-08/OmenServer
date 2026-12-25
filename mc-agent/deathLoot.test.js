'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('./deathLoot');
const NOW = 10_000_000;
const debt = (o) => Object.assign({ x: 0, y: 20, z: 0, at: NOW - 5000, exact: true, value: 27, mobs: [], underground: true, tries: 0 }, o);
const plan = (o, ctx) => D.planLootTrip(Object.assign({ debt: debt(o), now: NOW }, ctx));

test('valeur : le fer compte, la pierre non', () => {
  const set = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield'].map((name) => ({ name, count: 1 }));
  assert.strictEqual(D.lootValue(set), 27);
  assert.strictEqual(D.lootValue([{ name: 'cobblestone', count: 64 }, { name: 'dirt', count: 64 }, null]), 0);
  assert.strictEqual(D.lootValue([{ name: 'raw_iron', count: 9 }]), 9);
});

test('équipement complet, un squelette, de nuit sous terre → on y va', () => {
  const r = plan({ mobs: ['skeleton'] }, { night: true });
  assert.strictEqual(r.go, true);
  assert.strictEqual(r.risk, 6, 'sous terre, la nuit n ajoute rien');
});

test('renoncements : chacun dit sa raison', () => {
  assert.strictEqual(plan({ at: NOW - 290000 }).reason, 'despawned');
  assert.strictEqual(plan({ lava: true }).reason, 'lava');
  assert.strictEqual(plan({ value: 1 }).reason, 'worthless');
  assert.strictEqual(plan({ mobs: ['warden'], value: 200 }).reason, 'deadly_mob');
  assert.strictEqual(plan({ tries: 1, value: 12 }).reason, 'already_tried');
  assert.strictEqual(plan({ tries: 1 }).reason, 'later', 'une armure : un autre voyage, pas tout de suite');
  assert.strictEqual(plan({ tries: 3 }).reason, 'already_tried');
  assert.strictEqual(plan({ value: 7, mobs: ['skeleton', 'skeleton'] }).reason, 'not_worth_it', 'perte1 NethBot1 52.3');
  assert.strictEqual(plan({}, { kept: true }).reason, 'kept_inventory');
  assert.strictEqual(plan({ exact: false }).reason, 'not_a_death');
  assert.strictEqual(D.planLootTrip({ debt: debt({ x: null }), now: NOW }).go, false);
});

test('nuit en surface : un petit butin ne vaut pas la sortie, un gros oui', () => {
  assert.strictEqual(plan({ value: 3, underground: false }, { night: true }).go, false);
  assert.strictEqual(plan({ value: 12, underground: false }, { night: true }).go, true);
});

test('mergeDebt : re-mourir près d un butin déjà tenté interdit un 3e voyage ; ailleurs, compte neuf', () => {
  const old = debt({ tries: 1 });
  assert.strictEqual(D.mergeDebt(old, debt({ x: 6 }), NOW).tries, 1);
  assert.strictEqual(D.mergeDebt(old, debt({ x: 60 }), NOW).tries, 0);
});

test('mergeDebt : mort nu avant d avoir rien tenté → le vrai butin reste la cible ; périmé → le nouveau', () => {
  const old = debt({ value: 27 });
  assert.strictEqual(D.mergeDebt(old, debt({ x: 300, value: 0 }), NOW), old);
  const next = debt({ x: 300, value: 0 });
  assert.strictEqual(D.mergeDebt(debt({ at: NOW - 400000 }), next, NOW), next);
  assert.strictEqual(D.mergeDebt(debt({ exact: false }), next, NOW), next, 'un signet d alerte n est pas une mort');
});

test('chemins : /back d abord, le home death seulement s il pointe au bon endroit, à pied si près', () => {
  assert.deepStrictEqual(D.lootRoutes({ dist: 10 }), ['walk']);
  assert.deepStrictEqual(D.lootRoutes({ dist: 500, homeDist: 96 }), ['back'], 'perte2 NethBot3 : signet à 96 blocs');
  assert.deepStrictEqual(D.lootRoutes({ dist: 60, homeDist: 3 }), ['back', 'home', 'walk']);
  assert.deepStrictEqual(D.lootRoutes({ dist: 60, night: true }), ['back']);
});

test('ramassage : l armure avant la pierre ; sous les coups, rien d inutile', () => {
  const drops = [{ id: 1, name: 'cobblestone', count: 64, dist: 0.5 }, { id: 2, name: 'iron_chestplate', count: 1, dist: 3 }];
  assert.strictEqual(D.pickDrop(drops).id, 2);
  assert.strictEqual(D.pickDrop(drops, { skip: new Set([2]) }).id, 1);
  assert.strictEqual(D.pickDrop(drops, { skip: new Set([2]), hostiles: 1 }), null);
});

test('sweepStep : attend les entités, ramasse, finit, décampe', () => {
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 20 }), 'wait');
  assert.strictEqual(D.sweepStep({ elapsedMs: 3000, hp: 20 }), 'done');
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 20, target: true }), 'collect');
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 9, hostiles: 1, shooters: 1, target: true }), 'escape');
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 9, hostiles: 1, target: true }), 'collect');
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 5, target: true }), 'collect', 'seul : on ramasse');
  assert.strictEqual(D.sweepStep({ elapsedMs: 100, hp: 20, creeperDist: 2, target: true }), 'escape');
  assert.strictEqual(D.sweepStep({ elapsedMs: 26000, hp: 20, target: true }), 'timeout');
});

test('une armure vaut trois voyages ; l âge ne court pas quand le chunk dort', () => {
  assert.deepStrictEqual([D.maxTries(54.6), D.maxTries(12)], [3, 1]);
  assert.strictEqual(D.lootAge({ at: NOW - 400000, frozen: 300000 }, NOW), 100000);
  assert.strictEqual(plan({ at: NOW - 400000, frozen: 300000 }).go, true);
});

test('debtAfterTrip : arraché du lieu ou en fuite → la dette reste ; lieu fouillé et vide → soldée', () => {
  const d = debt({ value: 54.6, tries: 1 });
  assert.strictEqual(D.debtAfterTrip(d, { got: 0, seen: false, now: NOW }).value, 54.6, 'secp1 NethBot3 36.7');
  assert.strictEqual(D.debtAfterTrip(d, { got: 0, left: 0, seen: true, now: NOW }), null);
  assert.strictEqual(D.debtAfterTrip(d, { got: 3, left: 36, seen: true, now: NOW }).value, 36);
  assert.strictEqual(D.debtAfterTrip({ ...d, tp0: 3 }, { got: 0, seen: false, now: NOW }).tp0, undefined, 'ce voyage a déplacé /back');
  assert.strictEqual(D.debtAfterTrip(d, { got: 50, seen: false, now: NOW }), null, 'le reste ne vaut pas un voyage');
  assert.strictEqual(D.debtAfterTrip(debt({ value: 54.6, tries: 3 }), { now: NOW }), null);
  assert.strictEqual(D.debtAfterTrip(debt({ value: 54.6, tries: 1, at: NOW - 400000 }), { now: NOW }), null);
});

test('planRetry : souffler, être remis, attendre le jour en surface, ou le dernier moment', () => {
  const r = (o, c) => D.planRetry(Object.assign({ debt: debt(Object.assign({ value: 54.6, tries: 1, triedAt: NOW - 60000, at: NOW - 60000, underground: false }, o)), now: NOW, night: true, hp: 20 }, c));
  assert.strictEqual(r({}).reason, 'night');
  assert.strictEqual(r({}, { night: false }).go, true);
  assert.strictEqual(r({ underground: true }).go, true);
  assert.strictEqual(r({ at: NOW - 220000 }).reason, 'last_call');
  assert.strictEqual(r({ triedAt: NOW - 5000 }, { night: false }).reason, 'cooling');
  assert.strictEqual(r({}, { night: false, hp: 9 }).reason, 'low_hp');
  assert.strictEqual(r({ at: NOW - 400000 }).drop, true);
  assert.strictEqual(r({ tries: 3 }).drop, true);
  assert.strictEqual(r({ tries: 0 }).reason, 'none', 'un butin jamais tenté se décide à la réapparition');
});

// 24/12, site8 : NethBot1, quatre morts en 48 s (34,69 → 35,03) : deux /back immédiats au pied du Warden, `mobs: []`, « risk 0 ». NethBot2 et
// NethBot3 : 325 et 247 lingots abandonnés d'office. Un Warden s'enfonce après 60 s sans rien entendre : on attend, on prend, on s'en va.
test('mort par un warden : ni tout de suite, ni jamais', () => {
  const w = { warden: NOW - 5000, value: 265.8 };
  assert.deepStrictEqual([plan(w).go, plan(w).reason], [false, 'warden_wait']);
  assert.strictEqual(plan(w, { waited: true }).go, true);
  assert.strictEqual(plan({ ...w, lava: true }).reason, 'lava');
  assert.strictEqual(plan({ ...w, value: 1 }).reason, 'worthless');
  assert.strictEqual(plan({ ...w, tries: 2 }, { waited: true }).reason, 'already_tried', 'deux voyages, quelle que soit la valeur');
  assert.strictEqual(plan({ ...w, mobs: ['warden'] }).reason, 'deadly_mob', 'un warden vu là maintenant reste mortel');
});

test('planRetry après un warden : 78 s après la mort ou la dernière alerte de l équipe, puis 90 s, et c est fini', () => {
  const r = (o, c) => D.planRetry(Object.assign({ debt: debt(Object.assign({ value: 265.8, held: true, triedAt: NOW - 1000, warden: NOW - 60000, at: NOW - 60000 }, o)), now: NOW, night: true, hp: 20 }, c));
  assert.deepStrictEqual([r({}).go, r({}).reason, r({}).drop], [false, 'warden', false], 'à 60 s');
  assert.strictEqual(r({ warden: NOW - 79000, at: NOW - 79000 }).go, true, 'à 79 s, la nuit, au fond');
  assert.strictEqual(r({ warden: NOW - 79000, at: NOW - 79000 }, { quietAt: NOW - 20000 }).reason, 'warden', 'un équipier l a réveillé il y a 20 s');
  assert.strictEqual(r({ warden: NOW - 100000, at: NOW - 100000 }, { quietAt: NOW - 79000 }).go, true);
  assert.strictEqual(r({ warden: NOW - 79000, at: NOW - 79000, triedAt: NOW - 1000 }).go, true, 'mort nu ailleurs entre-temps : l attente ne repart pas de zéro');
  // Le voyage coupé : une seule reprise, 90 s plus tard.
  const cut = { tries: 1, triedAt: NOW - 80000, warden: NOW - 80000, at: NOW - 170000 };
  assert.strictEqual(r(cut).reason, 'warden');
  assert.strictEqual(r({ ...cut, triedAt: NOW - 91000, warden: NOW - 91000 }).go, true);
  assert.strictEqual(r({ ...cut, triedAt: NOW - 20000, warden: NOW - 200000, at: NOW - 210000 }).reason, 'cooling', 'chassé par un creeper : l attente ordinaire');
  assert.deepStrictEqual([r({ ...cut, tries: 2 }).drop, r({ ...cut, tries: 2 }).reason], [true, 'already_tried']);
  assert.strictEqual(r({ warden: NOW - 79000, at: NOW - 79000 }, { hp: 9 }).reason, 'low_hp');
  assert.strictEqual(r({ warden: NOW - 79000, at: NOW - 290000 }).drop, true, 'disparu');
});

test('voyage coupé par un warden : ce qui reste est dû, même un petit butin, une seule fois', () => {
  const d = debt({ value: 12, tries: 1, warden: NOW - 90000, at: NOW - 90000 });
  const k = D.debtAfterTrip(d, { got: 2, seen: false, now: NOW, warden: true });
  assert.deepStrictEqual([k.value, k.warden, k.triedAt, k.tries], [10, NOW, NOW, 1], 'l attente repart du dernier signe');
  assert.strictEqual(D.debtAfterTrip(d, { got: 11, seen: false, now: NOW, warden: true }), null, 'le reste ne vaut rien');
  assert.strictEqual(D.debtAfterTrip({ ...d, tries: 2 }, { got: 0, seen: false, now: NOW, warden: true }), null);
  assert.strictEqual(D.debtAfterTrip(d, { got: 2, seen: false, now: NOW }), null, 'chassé par autre chose : la règle ordinaire');
});

test('mergeDebt : re-mort sous le warden → la valeur, l âge et la tentative restent, l attente repart', () => {
  const old = debt({ value: 265.8, tries: 1, warden: NOW - 85000, at: NOW - 85000 });
  const m = D.mergeDebt(old, debt({ x: 3, value: 0, at: NOW, warden: NOW }), NOW);
  assert.deepStrictEqual([m.value, m.tries, m.at, m.warden], [265.8, 1, NOW - 85000, NOW]);
  const z = D.mergeDebt(old, debt({ x: 3, value: 0, at: NOW, mobs: ['zombie'] }), NOW);
  assert.strictEqual(z.warden, NOW - 85000, 'tué par un zombie au même endroit : c est toujours chez le warden');
  assert.strictEqual(D.mergeDebt({ ...old, tries: 2 }, debt({ x: 3, value: 0, at: NOW, warden: NOW }), NOW).value, 0, 'deux voyages : on n y retourne plus');
});

test('butin repris chez un warden : on part, toujours', () => {
  assert.strictEqual(D.leaveAfterLoot({ camp: [], mobs: [], nest: false, warden: true }), 'warden');
  assert.strictEqual(D.leaveAfterLoot({ camp: ['witch'], mobs: [], nest: true, warden: true }), 'warden');
});

test('un butin gardé, aucun téléport depuis : /back, sinon le signet proche', () => {
  assert.deepStrictEqual(D.lootRoutes({ dist: 160, retry: true, night: true }), []);
  assert.deepStrictEqual(D.lootRoutes({ dist: 160, retry: true, night: true, workDist: 18 }), ['work'], 'site8 : le chantier était à 18 blocs du butin');
  assert.deepStrictEqual(D.lootRoutes({ dist: 160, homeDist: 4, retry: true, workDist: 18 }), ['home']);
  assert.deepStrictEqual(D.lootRoutes({ dist: 160, retry: true, workDist: 60 }), []);
  assert.deepStrictEqual(D.lootRoutes({ dist: 160, workDist: 5 }), ['back'], 'à la réapparition, /back suffit');
});

test('mergeDebt : re-mort nu sur son armure → sa valeur, son âge et ses tentatives restent', () => {
  const old = debt({ value: 54.6, tries: 1, at: NOW - 60000 });
  const m = D.mergeDebt(old, debt({ x: 5, value: 0, at: NOW }), NOW);
  assert.deepStrictEqual([m.value, m.tries, m.at], [54.6, 1, NOW - 60000]);
  assert.strictEqual(D.mergeDebt(old, debt({ x: 300, value: 2 }), NOW), old, 'mort nu ailleurs');
});

test('plus tard, on passe par le signet, jamais par /back', () => {
  assert.deepStrictEqual(D.lootRoutes({ dist: 110, homeDist: 2, retry: true }), ['home']);
  assert.deepStrictEqual(D.lootRoutes({ dist: 80, retry: true }), ['walk']);
  assert.strictEqual(D.sweepStep({ elapsedMs: 3000, hp: 20, dist: 110 }), 'moved');
});

// 23/12, carteC1/NethBot2 29,87 : butin repris au milieu de 7 monstres, puis le travail reprend sur place. Mort 4 s après.
test('leaveCamp : butin repris, on ne s attarde pas au milieu d un camp', () => {
  const { leaveCamp } = require('./deathLoot');
  assert.strictEqual(leaveCamp(['creeper', 'creeper', 'skeleton', 'witch', 'zombie']), true);
  assert.strictEqual(leaveCamp(['witch']), true);
  assert.strictEqual(leaveCamp(['zombie']), false);
  assert.strictEqual(leaveCamp(['zombie', 'zombie']), false);
  assert.strictEqual(leaveCamp([]), false);
});

// 23/12, 42 butins repris sur 16 parties : 11 suivis d'une autre mort au même endroit en moins de 6 min.
test('leaveAfterLoot : on quitte un nid (camp en vue, tueurs à la mort, déjà mort là), pas après un zombie ou une chute', () => {
  const { leaveAfterLoot } = require('./deathLoot');
  assert.strictEqual(leaveAfterLoot({ camp: ['witch'], mobs: [], nest: false }), 'camp');
  assert.strictEqual(leaveAfterLoot({ camp: [], mobs: ['skeleton', 'creeper', 'zombie', 'creeper'], nest: false }), 'mobs');
  assert.strictEqual(leaveAfterLoot({ camp: [], mobs: ['creeper'], nest: false }), 'mobs');
  assert.strictEqual(leaveAfterLoot({ camp: [], mobs: [], nest: true }), 'nest', 'chute au bord du même nid (carteC7 25,05)');
  assert.strictEqual(leaveAfterLoot({ camp: ['zombie'], mobs: ['zombie'], nest: false }), null);
  assert.strictEqual(leaveAfterLoot({ camp: [], mobs: [], nest: false }), null);
  assert.strictEqual(leaveAfterLoot(), null);
});
