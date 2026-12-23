'use strict';
// PLUSIEURS FOURS CÔTE À CÔTE (23/12) — décisions pures de furnaceJob.js.
// Mesuré sur 9 parties : 105 lots, 10 471 s d'attente, 10 s par fer dans UN four (lot de 8 : 89 s en médiane).
const test = require('node:test');
const assert = require('node:assert');
const F = require('./furnaceJob');

const bag = (o) => Object.entries(o).map(([name, count]) => ({ name, count }));

test('batteryShares : parts égales, la plus grosse d abord, jamais de four vide', () => {
  assert.deepStrictEqual(F.batteryShares(8, 3), [3, 3, 2]);
  assert.deepStrictEqual(F.batteryShares(4, 2), [2, 2]);
  assert.deepStrictEqual(F.batteryShares(2, 3), [1, 1]);
  assert.deepStrictEqual(F.batteryShares(7, 1), [7]);
  assert.deepStrictEqual(F.batteryShares(0, 2), []);
});

test('batteryFuel : une part par four, un charbon chacune', () => {
  const f = F.batteryFuel(bag({ coal: 9 }), [3, 3, 2]);
  assert.deepStrictEqual(f.loads, [{ name: 'coal', qty: 1, count: 3 }, { name: 'coal', qty: 1, count: 3 }, { name: 'coal', qty: 1, count: 2 }]);
  assert.deepStrictEqual(f.convert, []);
});

test('batteryFuel : au bois, 2 planches pour 3 fers ; les bûches converties en une fois', () => {
  const f = F.batteryFuel(bag({ crafting_table: 1, stick: 4, oak_log: 2 }), [3, 3, 2]);
  assert.deepStrictEqual(f.loads.map((l) => [l.name, l.qty]), [['oak_planks', 2], ['oak_planks', 2], ['oak_planks', 2]]);
  assert.deepStrictEqual(f.convert, [{ from: 'oak_log', to: 'oak_planks', logs: 2 }]);
  assert.strictEqual(F.batteryFuel(bag({ crafting_table: 1, stick: 4, oak_planks: 3 }), [3, 3]), null, 'une part sans feu : pas de batterie');
});

test('batteryPlan : 8 fers, un four en poche et de la pierre → trois fours, 30 s de cuisson au lieu de 80', () => {
  const p = F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 64, coal: 9 }), count: 8, canCraft: true });
  assert.strictEqual(p.n, 3);
  assert.strictEqual(p.craft, 2);
  assert.deepStrictEqual(p.units.map((u) => u.count), [3, 3, 2]);
  assert.strictEqual(p.cookMs, 30000);
  assert.strictEqual(p.count, 8);
});

test('batteryPlan : 4 fers → deux fours ; 3 fers → un seul', () => {
  const items = bag({ furnace: 1, cobblestone: 64, coal: 9 });
  assert.strictEqual(F.batteryPlan({ items, count: 4, canCraft: true }).n, 2);
  assert.strictEqual(F.batteryPlan({ items, count: 3, canCraft: true }).n, 1);
});

test('batteryPlan : la réserve de pierre (anti-lave) reste en poche, le deepslate concassé compte en plus', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 20, coal: 9 }), count: 8, canCraft: true }).n, 1);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 24, coal: 9 }), count: 8, canCraft: true }).n, 2);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 4, cobbled_deepslate: 16, coal: 9 }), count: 8, canCraft: true }).n, 3);
});

test('batteryPlan : sans table, seulement les fours en poche', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 64, coal: 9 }), count: 8, canCraft: false }).n, 1);
  const p = F.batteryPlan({ items: bag({ furnace: 3, coal: 9 }), count: 8, canCraft: false });
  assert.strictEqual(p.n, 3);
  assert.strictEqual(p.craft, 0);
});

test('batteryPlan : la réserve de charbon des torches n est pas vidée pour un four de plus', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 3 }), count: 8 }).n, 1, 'deux fours en laisseraient un');
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 4 }), count: 8 }).n, 2);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 3, torch: 12 }), count: 8 }).n, 3, 'assez de torches : le charbon est libre');
  const mix = F.batteryPlan({ items: bag({ furnace: 3, coal: 3, crafting_table: 1, stick: 4, oak_planks: 8 }), count: 8 });
  assert.strictEqual(mix.n, 3, 'charbon d abord, planches ensuite');
  assert.ok(mix.units.reduce((s, u) => s + (u.load.name === 'coal' ? u.load.qty : 0), 0) <= 1);
});

test('batteryPlan : deux combustibles qui ne suffisent qu ensemble', () => {
  const p = F.batteryPlan({ items: bag({ furnace: 2, coal: 1, crafting_table: 1, stick: 4, oak_planks: 4 }), count: 12 });
  assert.strictEqual(p.n, 2);
  assert.strictEqual(p.count, 12);
});

test('batteryPlan : pas assez de feu → un four, ce qu il peut fondre ; rien à brûler → null', () => {
  const p = F.batteryPlan({ items: bag({ furnace: 3, crafting_table: 1, stick: 4, oak_planks: 2 }), count: 8 });
  assert.strictEqual(p.n, 1);
  assert.strictEqual(p.count, 3);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3 }), count: 8 }), null);
});

test('batteryPlan : max borne le nombre de fours (abri : un seul)', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 9 }), count: 8, max: 1 }).n, 1);
});

test('batteryPlan : aucun four en poche → le premier se taille ici, avant la réserve de pierre', () => {
  const p = F.batteryPlan({ items: bag({ cobblestone: 9, coal: 9 }), count: 8, canCraft: true });
  assert.strictEqual(p.n, 1);
  assert.strictEqual(p.craft, 1);
  assert.strictEqual(F.batteryPlan({ items: bag({ cobblestone: 9, coal: 9 }), count: 8 }), null, 'sans table : rien');
  assert.strictEqual(F.batteryPlan({ items: bag({ cobblestone: 5, coal: 9 }), count: 8, canCraft: true }), null);
  assert.strictEqual(F.batteryPlan({ items: bag({ cobblestone: 64, coal: 9 }), count: 8, canCraft: true }).craft, 3);
  assert.strictEqual(F.furnaceAtHand(bag({ furnace: 1 }), false), true);
  assert.strictEqual(F.furnaceAtHand(bag({ cobbled_deepslate: 8 }), true), true);
  assert.strictEqual(F.furnaceAtHand(bag({ cobblestone: 64 }), false), false);
});

test('furnaceUnits : le four principal puis les autres ; un ancien job (un seul four) reste valide', () => {
  const a = { x: 1, y: 2, z: 3 };
  const b = { x: 2, y: 2, z: 3 };
  assert.deepStrictEqual(F.furnaceUnits({ pos: a, count: 5 }), [{ pos: a, count: 5 }]);
  assert.deepStrictEqual(F.furnaceUnits({ pos: a, count: 5, extra: [{ pos: b, count: 2 }] }), [{ pos: a, count: 3 }, { pos: b, count: 2 }]);
  assert.deepStrictEqual(F.furnaceUnits(null), []);
});

test('furnaceJobOf : le total du job est la somme des fours ; plus de four → null', () => {
  const a = { x: 1, y: 2, z: 3 };
  const b = { x: 2, y: 2, z: 3 };
  const j = F.furnaceJobOf({ at: 5, readyAt: 9, fails: 1 }, [{ pos: a, count: 3 }, { pos: b, count: 2 }]);
  assert.deepStrictEqual(j, { at: 5, readyAt: 9, fails: 1, pos: a, count: 5, extra: [{ pos: b, count: 2 }] });
  const one = F.furnaceJobOf(j, [{ pos: b, count: 2 }]);
  assert.deepStrictEqual(one.pos, b);
  assert.strictEqual(one.count, 2);
  assert.ok(!('extra' in one));
  assert.strictEqual(F.furnaceJobOf(j, []), null);
});

test('chaque four garde l heure de sa fin ; l heure du lot est celle du dernier qui reste', () => {
  const [a, b, c] = [1, 2, 3].map((x) => ({ x, y: 2, z: 3 }));
  const j = F.furnaceJobOf({ at: 0, readyAt: 1 }, [{ pos: a, count: 3, end: 30000 }, { pos: b, count: 3, end: 30500 }, { pos: c, count: 2, end: 21000 }]);
  assert.strictEqual(j.readyAt, 30500);
  assert.deepStrictEqual(F.furnaceUnits(j).map((u) => u.end), [30000, 30500, 21000]);
  assert.strictEqual(F.furnaceJobOf(j, F.furnaceUnits(j).filter((u) => u.pos !== b)).readyAt, 30000);
  assert.strictEqual(F.furnaceJobOf(j, [{ pos: a, count: 0 }]).readyAt, 30500, 'fours vides : l heure du lot ne bouge pas');
  assert.deepStrictEqual(F.furnaceUnits(F.furnaceJobRestore({ furnaceJob: j }, 40000)).map((u) => u.end), [30000, 30500, 21000], 'après une relance aussi');
});

test('takeFrom : se mettre à vider quand le premier est prêt, si les autres finissent pendant ce temps', () => {
  const at = (...ends) => ({ pos: { x: 0, y: 0, z: 0 }, count: ends.length, readyAt: Math.max(...ends), end: ends[0],
    extra: ends.slice(1).map((end, i) => ({ pos: { x: i + 1, y: 0, z: 0 }, count: 1, end })) });
  assert.strictEqual(F.takeFrom(at(30000, 30500, 31000)), 30000);
  assert.strictEqual(F.takeFrom(at(30000, 30200, 40000)), 39000, 'le dernier commande');
  assert.strictEqual(F.takeFrom({ pos: { x: 0, y: 0, z: 0 }, count: 8, readyAt: 83000 }), 83000, 'job d avant : son heure');
});

test('doneEarly : le four à deux fers est prêt dix secondes avant ceux qui en ont trois', () => {
  const j = F.furnaceJobOf({ at: 0 }, [{ pos: { x: 1, y: 2, z: 3 }, count: 3, end: 30000 }, { pos: { x: 2, y: 2, z: 3 }, count: 2, end: 21000 }]);
  assert.strictEqual(F.doneEarly(j, 20000), null);
  assert.strictEqual(F.doneEarly(j, 21000).pos.x, 2);
  assert.strictEqual(F.doneEarly(j, 28500), null, 'les autres finissent : tout ensemble');
  assert.strictEqual(F.doneEarly(F.furnaceJobOf(j, [{ pos: { x: 1, y: 2, z: 3 }, count: 3, end: 30000 }]), 31000), null, 'un seul four');
  assert.strictEqual(F.doneEarly(null, 0), null);
});

test('furnaceJobRestore : un four d appoint illisible est retiré, les autres restent', () => {
  const now = 1000000;
  const j = { pos: { x: 1, y: 2, z: 3 }, count: 5, at: now - 1000, readyAt: now, extra: [{ pos: { x: 2, y: 2, z: 3 }, count: 2 }, { pos: null, count: 1 }, { pos: { x: 'a' }, count: 1 }] };
  const r = F.furnaceJobRestore({ furnaceJob: j }, now);
  assert.deepStrictEqual(r.extra, [{ pos: { x: 2, y: 2, z: 3 }, count: 2 }]);
});

// ─── OÙ POSER LES FOURS SUIVANTS ────────────────────────────────────────────────────────────────
const AIR = { name: 'air', boundingBox: 'empty' };
const ROCK = { name: 'stone', boundingBox: 'block' };
const OVEN = { name: 'furnace', boundingBox: 'block' };
/** Monde : `open` = cases d'air « x,y,z » ; le reste est de la roche ; `put` = blocs posés. */
const world = (open, put = {}) => (x, y, z) => put[`${x},${y},${z}`] || (open(x, y, z) ? AIR : ROCK);

test('furnaceSpots : en plein air, à côté du premier four, sans rien creuser ni fermer', () => {
  const read = world((x, y) => y >= 64, { '1,64,0': OVEN });
  const l = F.furnaceSpots({ feet: { x: 0, y: 64, z: 0 }, near: { x: 1, y: 64, z: 0 }, read, canDig: true });
  assert.ok(l.length >= 2);
  assert.strictEqual(l[0].dig, false);
  assert.strictEqual(l[0].cell.x, 1);
  assert.strictEqual(Math.abs(l[0].cell.z), 1);
  assert.deepStrictEqual(l[0].face, { x: 0, y: 1, z: 0 }, 'sur le sol');
});

test('furnaceSpots : tunnel 1×2, premier four devant → jamais la dernière sortie, jamais accroché au four', () => {
  const tunnel = (x, y, z) => z === 0 && (y === 20 || y === 21) && x <= 1 && x >= -9;
  const read = world(tunnel, { '1,20,0': OVEN });
  const l = F.furnaceSpots({ feet: { x: 0, y: 20, z: 0 }, near: { x: 1, y: 20, z: 0 }, read, canDig: true });
  assert.ok(l.length >= 2, 'au-dessus du premier four, puis une niche');
  assert.ok(!l.some((s) => s.cell.x === -1), 'la sortie reste libre');
  assert.deepStrictEqual(l[0].cell, { x: 1, y: 21, z: 0 });
  assert.ok(!l.some((s) => s.ref.x === 1 && s.ref.y === 20 && s.ref.z === 0), 'un clic sur le four l ouvrirait');
  assert.strictEqual(l[1].dig, true);
});

test('furnaceSpots : sans pioche, pas de niche ; jamais au bord de l eau ou de la lave', () => {
  const tunnel = (x, y, z) => z === 0 && (y === 20 || y === 21) && x <= 1 && x >= -9;
  const lava = { name: 'lava', boundingBox: 'empty' };
  const read = world(tunnel, { '1,20,0': OVEN, '0,20,2': lava, '0,21,2': lava });
  assert.ok(F.furnaceSpots({ feet: { x: 0, y: 20, z: 0 }, near: { x: 1, y: 20, z: 0 }, read, canDig: false }).every((s) => !s.dig));
  const l = F.furnaceSpots({ feet: { x: 0, y: 20, z: 0 }, near: { x: 1, y: 20, z: 0 }, read, canDig: true });
  assert.ok(!l.some((s) => s.cell.z === 1), 'la lave est juste derrière cette paroi');
});

test('furnaceSpots : une case où déborde un corps est écartée', () => {
  const read = world((x, y) => y >= 64, { '1,64,0': OVEN });
  const l = F.furnaceSpots({ feet: { x: 0, y: 64, z: 0 }, near: { x: 1, y: 64, z: 0 }, read, busy: (c) => c.x === 1 && c.z === 1 });
  assert.ok(!l.some((s) => s.cell.x === 1 && s.cell.z === 1));
  assert.deepStrictEqual(l[0].cell, { x: 1, y: 64, z: -1 });
});

test('smeltBatch : avec plusieurs fours, une fournée plus grosse (une seule fois les gestes)', () => {
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24 }), 12, 'un four : inchangé');
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24, furnaces: 3 }), 24);
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24, furnaces: 2 }), 18);
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 9, total: 24, furnaces: 3 }), 9);
});
