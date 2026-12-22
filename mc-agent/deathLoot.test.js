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
  assert.strictEqual(plan({ tries: 1 }).reason, 'already_tried');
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
