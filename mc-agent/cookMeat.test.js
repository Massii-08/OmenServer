'use strict';
// CUIRE LA VIANDE (23/10) — décisions PURES. Mesure live sur 6 h (NethBot1-3) : 288 viandes CRUES
// mangées pour 8 cuites, 102 `hunt_cook_done` sur 103 à `cooked:0`.
const test = require('node:test');
const assert = require('node:assert');
const C = require('./cookMeat');

const inv = (o) => Object.entries(o).map(([name, count]) => ({ name, count }));

test('rawMeatStacks : piles crues cuisables, la plus abondante d abord ; la chair putréfiée ne se cuit pas', () => {
  const st = C.rawMeatStacks(inv({ mutton: 2, beef: 5, rotten_flesh: 9, cooked_beef: 3, stick: 4 }));
  assert.deepStrictEqual(st, [
    { name: 'beef', out: 'cooked_beef', count: 5 },
    { name: 'mutton', out: 'cooked_mutton', count: 2 },
  ]);
  assert.strictEqual(C.rawMeatCount(inv({ mutton: 2, beef: 5, rotten_flesh: 9 })), 7);
  assert.strictEqual(C.isRawMeat('chicken'), true);
  assert.strictEqual(C.isRawMeat('rotten_flesh'), false);
  assert.strictEqual(C.isRawMeat('cooked_beef'), false);
});

test('ironFuelReserve : le fer en poche + ce qui reste à fondre pour l armure + une marge', () => {
  assert.strictEqual(C.ironFuelReserve({ rawIron: 6, smeltNeed: 10 }), 6 + 10 + C.COOK_FUEL_MARGIN);
  assert.strictEqual(C.ironFuelReserve({}), C.COOK_FUEL_MARGIN);
});

test('cookLotPlan : moins de 3 crus → on ne sort pas le four', () => {
  const p = C.cookLotPlan({ items: inv({ beef: 2 }), furnace: 'pocket', fuelUnits: 80, reserveUnits: 0 });
  assert.strictEqual(p.go, false);
  assert.strictEqual(p.reason, 'few_raw');
});

test('cookLotPlan : 3 crus de types MÉLANGÉS comptent (un mouton + deux poulets)', () => {
  const p = C.cookLotPlan({ items: inv({ mutton: 1, chicken: 2 }), furnace: 'pocket', fuelUnits: 80, reserveUnits: 0 });
  assert.strictEqual(p.go, true);
  assert.strictEqual(p.pieces, 3);
});

test('cookLotPlan : pas de four (ni en poche ni posé) → non', () => {
  const p = C.cookLotPlan({ items: inv({ beef: 5 }), furnace: null, fuelUnits: 80, reserveUnits: 0 });
  assert.deepStrictEqual([p.go, p.reason], [false, 'no_furnace']);
});

test('cookLotPlan : le combustible RÉSERVÉ au fer n est jamais brûlé pour la viande', () => {
  // 2 charbons = 16 unités ; il en faut 14 pour le fer → il en reste 2 : on ne cuit que 2 pièces
  const p = C.cookLotPlan({ items: inv({ beef: 6 }), furnace: 'pocket', fuelUnits: 16, reserveUnits: 14 });
  assert.strictEqual(p.go, true);
  assert.strictEqual(p.pieces, 2);
  // plus rien au-delà de la réserve → no_fuel
  const q = C.cookLotPlan({ items: inv({ beef: 6 }), furnace: 'pocket', fuelUnits: 16, reserveUnits: 16 });
  assert.deepStrictEqual([q.go, q.reason], [false, 'no_fuel']);
});

test('cookLotPlan : borné par le temps (~45 s → 4 pièces à 10 s), réparti par abondance', () => {
  const p = C.cookLotPlan({ items: inv({ beef: 3, mutton: 5 }), furnace: 'pocket', fuelUnits: 200, reserveUnits: 0 });
  assert.strictEqual(p.go, true);
  assert.strictEqual(p.pieces, 4);
  assert.deepStrictEqual(p.lots, [{ name: 'mutton', out: 'cooked_mutton', count: 4 }]);
  const q = C.cookLotPlan({ items: inv({ beef: 2, mutton: 1 }), furnace: 'placed', fuelUnits: 200, reserveUnits: 0 });
  assert.deepStrictEqual(q.lots, [{ name: 'beef', out: 'cooked_beef', count: 2 }, { name: 'mutton', out: 'cooked_mutton', count: 1 }]);
});

test('cookLotPlan : entrées illisibles → non, sans exception', () => {
  assert.strictEqual(C.cookLotPlan().go, false);
  assert.strictEqual(C.cookLotPlan({ items: null, furnace: 'pocket', fuelUnits: NaN }).go, false);
});

test('rawEatAllowed : le cru seulement si faim ≤ 6 OU s il est impossible de cuire', () => {
  assert.strictEqual(C.rawEatAllowed({ food: 6, canCook: true }), true);
  assert.strictEqual(C.rawEatAllowed({ food: 7, canCook: true }), false);
  assert.strictEqual(C.rawEatAllowed({ food: 14, canCook: false }), true);
  // on a différé trop longtemps (aucune occasion de cuire) : on mange quand même
  assert.strictEqual(C.rawEatAllowed({ food: 14, canCook: true, deferredMs: C.RAW_DEFER_MAX_MS }), true);
  assert.strictEqual(C.rawEatAllowed({ food: 14, canCook: true, deferredMs: C.RAW_DEFER_MAX_MS - 1 }), false);
});

test('ateFields : `raw`/`cooked` dans l event ate', () => {
  assert.deepStrictEqual(C.ateFields('beef'), { raw: true, cooked: false });
  assert.deepStrictEqual(C.ateFields('cooked_beef'), { raw: false, cooked: true });
  assert.deepStrictEqual(C.ateFields('bread'), { raw: false, cooked: false });
});

// 24/10 : à 1,1 PV et faim 13 la règle « cru seulement à faim ≤ 6 » laissait le bot SANS régénération.
test('rawEatAllowed : BLESSÉ (faim < 18 coupe la régénération) → le cru se mange tout de suite', () => {
  assert.strictEqual(C.rawEatAllowed({ food: 13, canCook: true, hurt: true }), true);
  assert.strictEqual(C.rawEatAllowed({ food: 13, canCook: true, hurt: false }), false, 'indemne : on diffère comme avant');
});

// ─── LE LOT D'UN BOT EN FORME, DANS PLUSIEURS FOURS (24/12) ─────────────────────────────────────────
// Douze bots entre l'armure et la descente : 31 s debout devant UN four ; site7, sept pièces en deux fois, 69 à 77 s, trois à cinq fours en poche.
const POCKET = { crafting_table: 1, stick: 12, torch: 8 };
const lot = (bag, o = {}) => C.meatOvensPlan({ items: inv(Object.assign({}, POCKET, bag)), reserve: C.COOK_FUEL_MARGIN, ...o });
const shares = (p) => p.loads.map((l) => `${l.name} ${l.count}`);
const fires = (p) => p.loads.map((l) => `${l.fuel.name} ${l.fuel.qty}`);

test('ovensMs : un four seul coûte ce que les journaux mesurent ; les suivants, leurs gestes et rien de plus', () => {
  assert.ok(C.ovensMs([3]) >= 33000 && C.ovensMs([3]) <= 41000, 'site7, siteC10, site6 : 35 à 41 s');
  assert.ok(C.ovensMs([4]) >= 40000 && C.ovensMs([4]) <= 47000);
  assert.ok(C.ovensMs([1, 1]) >= 15000 && C.ovensMs([1, 1]) <= 18000, 'lot de soin, deux morceaux dans deux fours : 17,6 s, une bouchée comprise');
  assert.ok(C.ovensMs([1, 1, 1, 1]) < 22000);
  assert.ok(C.ovensMs([1, 1], { stand: 2 }) < C.ovensMs([1, 1]), 'des fours déjà debout ne se reprennent pas');
  assert.ok(C.ovensMs([1, 1], { craft: 1 }) > C.ovensMs([1, 1]) + 2000, 'tailler se paie');
});

test('meatOvensPlan : quatre côtelettes, quatre fours en poche → une par four, 45 s deviennent 21', () => {
  const p = lot({ beef: 4, furnace: 4, oak_planks: 8 });
  assert.deepStrictEqual([p.n, p.craft, p.pieces, p.iron], [4, 0, 4, 0]);
  assert.deepStrictEqual(p.loads[0], { name: 'beef', out: 'cooked_beef', count: 1, fuel: { name: 'oak_planks', qty: 1 } });
  assert.deepStrictEqual(shares(p), ['beef 1', 'beef 1', 'beef 1', 'beef 1']);
  assert.ok(p.ms < 22000 && p.oneMs - p.ms > 20000, `${p.ms} contre ${p.oneMs}`);
});

test('meatOvensPlan : sept pièces de deux sortes, cinq fours → une sorte par four, deux pièces au plus, les plus longues d’abord', () => {
  const p = lot({ chicken: 4, beef: 3, furnace: 5, oak_planks: 12 });
  assert.deepStrictEqual([p.n, p.pieces], [5, 7]);
  assert.deepStrictEqual(p.loads.map((l) => l.count), [2, 2, 1, 1, 1]);
  const of = (n) => p.loads.filter((l) => l.name === n).reduce((s, l) => s + l.count, 0);
  assert.deepStrictEqual([of('chicken'), of('beef')], [4, 3]);
  assert.ok(p.ms < 28000);
});

test('meatOvensPlan : jamais plus de fours qu’il n’en faut, ni plus de cinq', () => {
  assert.strictEqual(lot({ beef: 3, furnace: 5, oak_planks: 9 }).n, 3, 'trois pièces, trois fours');
  assert.strictEqual(lot({ beef: 3, furnace: 2, oak_planks: 9 }).ms, C.ovensMs([2, 1]));
  const many = lot({ beef: 12, furnace: 9, oak_planks: 40 });
  assert.deepStrictEqual([many.n, many.pieces, many.loads.every((l) => l.count === 2)], [5, 10, true]);
  assert.strictEqual(lot({ beef: 2, furnace: 4, oak_planks: 9 }), null, 'moins de trois pièces : on ne sort pas les fours');
});

test('meatOvensPlan : un four en poche et de la pierre → les autres se taillent ; ni pierre ni four de plus → un seul four, comme avant', () => {
  const p = lot({ beef: 4, furnace: 1, cobblestone: 50, oak_planks: 8 }, { craft: 4 });
  assert.deepStrictEqual([p.n, p.craft, p.pieces], [4, 3, 4]);
  assert.ok(p.ms < 27000 && p.ms < p.oneMs - 15000);
  assert.strictEqual(lot({ beef: 4, furnace: 1, oak_planks: 8 }), null);
  assert.strictEqual(lot({ beef: 4, oak_planks: 8 }, { stand: 1 }), null);
  // Quatre fours en poche : en tailler un cinquième pour un seul morceau de plus, ou pour gagner deux secondes, ne paie pas.
  assert.deepStrictEqual(((q) => [q.n, q.craft, q.pieces])(lot({ mutton: 4, porkchop: 3, beef: 1, furnace: 4, oak_planks: 20 }, { craft: 3 })), [4, 0, 7]);
  assert.deepStrictEqual(((q) => [q.n, q.craft])(lot({ beef: 5, furnace: 4, oak_planks: 20 }, { craft: 3 })), [4, 0]);
});

test('meatOvensPlan : les fours debout à portée de main comptent', () => {
  const p = lot({ beef: 4, furnace: 2, oak_planks: 8 }, { stand: 2 });
  assert.deepStrictEqual([p.n, p.craft], [4, 0]);
  assert.strictEqual(p.ms, C.ovensMs([1, 1, 1, 1], { stand: 2 }));
});

test('meatOvensPlan : le feu — bois en trop d’abord, une bûche se fend, le charbon complète', () => {
  const log = lot({ beef: 4, furnace: 4, oak_log: 1, coal: 6 });
  assert.deepStrictEqual([log.convert, fires(log)], [[{ from: 'oak_log', to: 'oak_planks', logs: 1 }], ['oak_planks 1', 'oak_planks 1', 'oak_planks 1', 'oak_planks 1']]);
  const mix = lot({ beef: 4, furnace: 4, oak_planks: 2, coal: 6 });
  assert.deepStrictEqual([mix.n, fires(mix).filter((f) => f === 'coal 1').length, fires(mix).filter((f) => f === 'oak_planks 1').length], [4, 2, 2]);
});

test('meatOvensPlan : ce que le fer, les torches, la table et les bâtons réclament ne brûle jamais', () => {
  assert.strictEqual(lot({ beef: 4, furnace: 4, coal: 3, raw_iron: 3 }, { reserve: 11 }), null, 'deux charbons partis, il n’en resterait qu’un pour onze fontes');
  assert.ok(lot({ beef: 4, furnace: 4, coal: 6, raw_iron: 3 }, { reserve: 11 }), 'il en reste deux');
  assert.strictEqual(lot({ beef: 4, furnace: 4, coal: 3, torch: 0 }), null, 'deux charbons pour les torches');
  assert.strictEqual(lot({ beef: 4, furnace: 4, crafting_table: 0, oak_planks: 5 }), null, 'quatre planches pour la table');
  assert.strictEqual(lot({ beef: 4, furnace: 4, stick: 14, coal: 1 }), null, 'les bâtons des deux pioches et des torches');
});

// Le fer de la pioche : la viande cuisait debout AVANT (site7/NethBot1 : 40,7 s, puis 15 s de fer), dans les mêmes fours.
test('meatOvensPlan : le fer de la pioche passe dans le même lot, tout entier, et la viande dans les fours qu’il laisse', () => {
  const p = lot({ beef: 4, raw_iron: 3, furnace: 5, oak_planks: 12 }, { iron: 3, reserve: 11 });
  assert.deepStrictEqual([p.n, p.iron, p.pieces], [5, 3, 4]);
  const iron = p.loads.filter((l) => l.name === 'raw_iron');
  assert.deepStrictEqual([iron.reduce((s, l) => s + l.count, 0), iron[0].out, p.loads.every((l) => l.count <= 2)], [3, 'iron_ingot', true]);
  assert.ok(p.ms < C.ovensMs([1, 1, 1, 1]) + C.ovensMs([1, 1, 1]) - 10000, `${p.ms} : dix secondes de mieux que l’un après l’autre`);
  const one = lot({ beef: 3, raw_iron: 1, furnace: 4, oak_planks: 12 }, { iron: 1 });
  assert.deepStrictEqual([one.n, one.iron, one.pieces, one.ms], [4, 1, 3, C.ovensMs([1, 1, 1, 1])]);
});

test('meatOvensPlan : s’il fallait un second lot de viande après, le fer attend son tour', () => {
  const p = lot({ beef: 10, raw_iron: 3, furnace: 5, oak_planks: 30 }, { iron: 3, reserve: 11 });
  assert.deepStrictEqual([p.iron, p.pieces], [0, 10]);
  const few = lot({ beef: 3, raw_iron: 3, furnace: 3, oak_planks: 30 }, { iron: 3, reserve: 11 });
  assert.deepStrictEqual([few.iron, few.pieces], [0, 3], 'trois fours : pas la place des deux');
  assert.strictEqual(lot({ beef: 2, raw_iron: 3, furnace: 5, oak_planks: 30 }, { iron: 3 }), null);
});

test('meatOvensPlan : site7 rejoué, un seul lot par bot au lieu de deux', () => {
  // Poches relevées à la fin de l'armure et au charbon ramassé depuis ; viande d'après les bêtes tuées. `was` : secondes debout mesurées.
  const cases = [
    { bot: 'NethBot1', was: 76.7, bag: { chicken: 4, beef: 3, furnace: 5, oak_planks: 3, oak_log: 1, coal: 6, raw_iron: 1, cobblestone: 24 }, craft: 1, want: [5, 7] },
    { bot: 'NethBot2', was: 68.7, bag: { mutton: 4, porkchop: 3, beef: 1, furnace: 4, oak_log: 2, coal: 2, stick: 13, cobblestone: 25 }, craft: 1, want: [4, 7] },
    { bot: 'NethBot3', was: 76.1, bag: { beef: 6, chicken: 2, mutton: 2, furnace: 4, spruce_log: 5, coal: 5, stick: 17, cobblestone: 21 }, craft: 0, want: [4, 8] },
  ];
  for (const c of cases) {
    const p = lot(c.bag, { craft: c.craft, reserve: C.COOK_FUEL_MARGIN + (c.bag.raw_iron || 0) });
    assert.deepStrictEqual([p.n, p.pieces], c.want, c.bot);
    assert.ok(c.was - p.ms / 1000 > 35, `${c.bot} : ${c.was} s → ${p.ms / 1000}`);
  }
});

test('meatOvensPlan : entrées illisibles → null, sans exception', () => {
  assert.strictEqual(C.meatOvensPlan(), null);
  assert.strictEqual(C.meatOvensPlan({ items: null, stand: 5 }), null);
  assert.strictEqual(C.meatOvensPlan({ items: [null, { name: 'beef' }], stand: 5, craft: 3 }), null);
});

// ── AVANT DE DESCENDRE AU DIAMANT (25/12) ────────────────────────────────────────────────────────
// 18 premières descentes, une seule viande cuite juste avant (dix refus `no_furnace`) : 85 chairs putréfiées et 100 crues mangées au fond pour 25
// cuites. Une pièce crue mangée perd les trois quarts de ce qu'elle soigne. Dès deux pièces, une par four, dix secondes ; les fours restent là.
const dive = (inv, o = {}) => C.diveOvensPlan(Object.assign({ items: Object.entries(Object.assign({ crafting_table: 1, stick: 8, torch: 8 }, inv)).map(([name, count]) => ({ name, count })), maxMs: 25000 }, o));

test('diveOvensPlan : deux pièces suffisent, aucun four sous la main : ils se taillent, un par pièce', () => {
  const p = dive({ beef: 2, oak_planks: 12 }, { craft: 6 });
  assert.deepStrictEqual([p.n, p.craft, p.pieces, p.leave], [2, 2, 2, true]);
  assert.deepStrictEqual(p.loads.map((l) => [l.name, l.out, l.count, l.fuel.qty]), [['beef', 'cooked_beef', 1, 1], ['beef', 'cooked_beef', 1, 1]]);
  assert.strictEqual(p.ms, C.ovensMs([1, 1], { stand: 2, craft: 2 }), 'les fours restent là : les vider suffit');
  assert.ok(p.ms < 18000, `${p.ms}`);
  assert.strictEqual(dive({ beef: 1, oak_planks: 12 }, { craft: 6 }), null, 'une seule pièce : elle se mange crue');
});

test('diveOvensPlan : cinq pièces, cinq fours, une fournée de dix secondes', () => {
  const p = dive({ beef: 3, mutton: 2, oak_planks: 20 }, { craft: 7 });
  assert.deepStrictEqual([p.n, p.pieces, p.loads.every((l) => l.count === 1)], [5, 5, true]);
  assert.ok(p.ms < 22000, `${p.ms}`);
});

test('diveOvensPlan : trop de viande pour une fournée → ce qui tient dans le temps, les plus nourrissantes d’abord', () => {
  const p = dive({ beef: 4, chicken: 4, oak_planks: 20 }, { craft: 7 });
  assert.deepStrictEqual([p.n, p.pieces, p.loads.filter((l) => l.name === 'beef').length], [5, 5, 4]);
  assert.strictEqual(dive({ beef: 4, chicken: 4, oak_planks: 20 }, { craft: 7, maxMs: 12000 }), null, 'plus le temps d’une fournée');
});

test('diveOvensPlan : un seul four et pas de pierre → deux pièces l’une derrière l’autre ; debout à portée de main, sans tailler', () => {
  const one = dive({ beef: 3, furnace: 1, oak_planks: 12 });
  assert.deepStrictEqual([one.n, one.craft, one.pieces], [1, 0, 2]);
  assert.ok(one.ms < 25000, `${one.ms}`);
  assert.deepStrictEqual([dive({ beef: 3, oak_planks: 12 }, { stand: 3, craft: 5 }).craft, dive({ beef: 3, oak_planks: 12 })], [0, null]);
});

test('diveOvensPlan : le feu du fer et des torches reste en poche ; pas de quoi tout cuire → une pièce de moins', () => {
  assert.strictEqual(dive({ beef: 3, coal: 2 }, { craft: 5, reserve: 16 }), null);
  const p = dive({ beef: 4, oak_planks: 3 }, { craft: 6 });
  assert.deepStrictEqual([p.pieces, p.loads.every((l) => l.fuel.name === 'oak_planks')], [3, true]);
  assert.strictEqual(C.diveOvensPlan(), null);
});

test('diveOvensPlan : ni bois ni charbon → les outils en bois déjà remplacés brûlent, un par pièce ; le seul de sa sorte reste', () => {
  // Quatorze des cinquante poches n’avaient rien d’autre ; douze portaient encore la pioche et la hache du premier matin.
  const old = { wooden_pickaxe: 1, wooden_axe: 1, stone_pickaxe: 1, stone_axe: 1, stone_sword: 1 };
  const p = dive({ beef: 3, ...old }, { craft: 5 });
  assert.deepStrictEqual([p.n, p.pieces, p.loads.map((l) => [l.count, l.fuel.name, l.fuel.qty])], [2, 2, [[1, 'wooden_pickaxe', 1], [1, 'wooden_axe', 1]]]);
  assert.strictEqual(dive({ beef: 3, wooden_pickaxe: 1, wooden_axe: 1 }, { craft: 5 }), null);
  const mix = dive({ beef: 4, ...old, oak_planks: 2 }, { craft: 5 });
  assert.deepStrictEqual([mix.pieces, mix.loads.map((l) => l.fuel.name).sort()], [4, ['oak_planks', 'oak_planks', 'wooden_axe', 'wooden_pickaxe']], 'le bois en trop ne va qu’aux autres');
  assert.deepStrictEqual(dive({ beef: 2, ...old, coal: 5 }, { craft: 5, reserve: 40 }).loads.map((l) => l.fuel.name), ['wooden_pickaxe', 'wooden_axe'], 'le charbon du fer ne bouge pas');
});
