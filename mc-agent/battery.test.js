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

test('batteryPlan : 8 fers, un four en poche et de la pierre → quatre fours, 20 s de cuisson au lieu de 80', () => {
  const p = F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 64, coal: 9 }), count: 8, canCraft: true });
  assert.strictEqual(p.n, 4);
  assert.strictEqual(p.craft, 3);
  assert.deepStrictEqual(p.units.map((u) => u.count), [2, 2, 2, 2]);
  assert.strictEqual(p.cookMs, 20000);
  assert.strictEqual(p.count, 8);
});

// JUSQU'À CINQ FOURS (24/12, douze parties : 60 s par bot debout devant la cuisson ; dernier lot 8,2 fers dans 2,7 fours).
test('batteryPlan : un quatrième, un cinquième four seulement quand ils rapportent plus que leurs gestes', () => {
  const n = (count, o) => F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, cobblestone: 64, coal: 20, torch: 8, ...o }), count, canCraft: true }).n;
  // 24/12 : trois fers se partagent aussi (BATTERY_SPLIT_IRON, avant : un seul four) : 8 fournées de 3 dans un four, 32 à 49 s.
  assert.deepStrictEqual([3, 4, 5, 6].map((c) => n(c)), [3, 2, 3, 3], 'un petit lot prend les fours que ses secondes de cuisson paient');
  assert.deepStrictEqual([7, 8, 9, 10, 12].map((c) => n(c)), [4, 4, 3, 5, 4]);
  assert.deepStrictEqual([15, 16, 20, 24].map((c) => n(c)), [5, 4, 5, 5], 'carteE17/NethBot3 4,41 : vingt fers dans deux fours, 100 s');
  assert.strictEqual(n(24, { cobblestone: 0, furnace: 9 }), F.BATTERY_MAX, 'neuf en poche : cinq au plus');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 5, coal: 3, torch: 8 }), count: 15 }).n, 3, 'un charbon par four : trois charbons, trois fours');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 5, oak_planks: 10 }), count: 15 }).n, 5, 'cinq fois trois fers, deux planches chacun');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, cobblestone: 64, coal: 20, torch: 8 }), count: 15, short: 24, canCraft: true }).n, 5, 'les neuf fers d après cuiront dans trois : ils ne pèsent pas sur ceux-ci');
  const dug = F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, coal: 20, torch: 8 }), count: 24, canCraft: true, keep: 4, dig: 60 });
  assert.deepStrictEqual([dug.n, dug.stone], [3, 20], 'la pierre des deux derniers se casse pendant que ça cuit, pas avant');
});

test('batteryPlan : 4 fers → deux fours ; 3 fers → trois ; 2 fers → un seul', () => {
  const items = bag({ furnace: 1, cobblestone: 64, coal: 9 });
  assert.strictEqual(F.batteryPlan({ items, count: 4, canCraft: true }).n, 2);
  assert.strictEqual(F.batteryPlan({ items, count: 3, canCraft: true }).n, 3, 'avant le 24/12 : un seul (seuil 4), 32 à 49 s par fournée');
  assert.strictEqual(F.batteryPlan({ items, count: 2, canCraft: true }).n, 1);
});

test('batteryPlan : la réserve de pierre (anti-lave) reste en poche, le deepslate concassé compte en plus', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 20, coal: 9 }), count: 5, canCraft: true }).n, 1);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 24, coal: 9 }), count: 8, canCraft: true }).n, 2);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 4, cobbled_deepslate: 16, coal: 9 }), count: 8, canCraft: true }).n, 3);
});

// 24/12, carteE18/NethBot1 5,25 : 24 pierres voulues, 12 prises, vingt en poche ; seize gardées, 14 fers dans UN four, 142 s.
test('batteryPlan : la réserve cède quand elle coûte plus de trente secondes de cuisson, jamais près de la lave', () => {
  const o = { items: bag({ crafting_table: 1, stick: 4, furnace: 1, cobblestone: 20, birch_planks: 10 }), count: 14, canCraft: true, keep: F.BATTERY_STONE_KEEP };
  const p = F.batteryPlan(o);
  assert.deepStrictEqual([p.n, p.craft, p.stone, p.cookMs], [3, 2, 0, 60000]);
  assert.strictEqual(F.batteryPlan(Object.assign({ keepMs: Infinity }, o)).n, 1, 'la lave est à quatre blocs');
  const q = F.batteryPlan(Object.assign({ dig: 28 }, o));
  assert.deepStrictEqual([q.n, q.stone], [2, 4], 'quatre pierres à casser ici : sept secondes, la réserve reste');
  assert.strictEqual(F.batteryPlan(Object.assign({ dig: 28, digMs: 9000 }, o)).stone, 0, 'trop chères');
  const two = F.batteryPlan({ items: bag({ furnace: 2, cobblestone: 12, coal: 9 }), count: 10, canCraft: true, keep: F.BATTERY_STONE_KEEP });
  assert.deepStrictEqual([two.n, two.craft], [2, 0], 'un troisième four ne gagnerait que dix secondes');
});

// LES PIERRES D'ABORD (23/12, dixs1) : 12 fers dans un four = 167 s, 9 dans un four = 94 s ; huit pierres se cassent en huit secondes.
const WOOD = { crafting_table: 1, stick: 4 };
test('batteryPlan : au jour, quatre pierres suffisent en réserve ; sous terre, seize restent contre la lave', () => {
  const o = { items: bag({ cobblestone: 28, coal: 9 }), count: 12, canCraft: true };
  const p = F.batteryPlan(Object.assign({ keep: F.STONE_SPARE_KEEP }, o));
  assert.deepStrictEqual([p.n, p.craft, p.stone], [3, 3, 0]);
  assert.strictEqual(F.batteryPlan(Object.assign({ keepMs: Infinity }, o)).n, 1);
});

test('batteryPlan : les pierres qui manquent se prennent avant d allumer, trois fours dès la première fournée', () => {
  const dig = { canCraft: true, keep: 4, dig: 28, short: 24 };
  const p = F.batteryPlan({ items: bag({ ...WOOD, cobblestone: 11, oak_planks: 12 }), count: 12, ...dig });
  assert.deepStrictEqual([p.n, p.craft, p.stone, p.cookMs], [3, 3, 17, 40000]);
  const q = F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, cobblestone: 3, oak_planks: 12 }), count: 9, ...dig });
  assert.deepStrictEqual([q.n, q.craft, q.stone], [3, 2, 17]);
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, cobblestone: 3, coal: 9 }), count: 7, ...dig }).n, 3, 'même sans de quoi faire le premier');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 3, coal: 9 }), count: 9, ...dig }).stone, 0, 'les fours sont en poche');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, coal: 9 }), count: 3, ...dig, short: 3 }).stone, 0, 'trois fers et rien après : tailler pour eux seuls ne paie pas');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, coal: 9 }), count: 9, canCraft: true, keep: 4 }).n, 1, 'rien à casser ici');
  assert.strictEqual(F.batteryPlan({ items: bag({ ...WOOD, furnace: 1, coal: 9 }), count: 9, canCraft: false, keep: 4, dig: 28 }).stone, 0, 'sans table');
});

test('batteryPlan : des pierres trop chères, ou trop nombreuses, et on allume avec ce qu on a', () => {
  const items = bag({ ...WOOD, furnace: 1, coal: 9 });
  assert.strictEqual(F.batteryPlan({ items, count: 6, canCraft: true, keep: 4, dig: 28, digMs: 9000 }).stone, 0);
  assert.strictEqual(F.batteryPlan({ items, count: 4, canCraft: true, keep: 4, dig: 28 }).stone, 0, 'quatre fers : 12 s de pierre pour 20 s de cuisson');
  assert.strictEqual(F.batteryPlan({ items, count: 6, canCraft: true, keep: 4, dig: 28 }).n, 2, 'six : on y gagne déjà');
  assert.strictEqual(F.batteryPlan({ items, count: 9, canCraft: true, keep: 4, dig: 13 }).n, 2, 'treize pierres : un four de plus');
});

test('batteryPlan : trois fers, deux planches ; aussi peu de bois en plusieurs fours qu en un seul (dixr1 : 9 fers, 116 s)', () => {
  const plan = (furnace, planks, count) => F.batteryPlan({ items: bag({ ...WOOD, furnace, oak_planks: planks }), count });
  assert.deepStrictEqual(plan(2, 6, 9).units.map((u) => [u.count, u.load.qty]), [[6, 4], [3, 2]]);
  assert.deepStrictEqual(plan(2, 7, 9).units.map((u) => u.count), [5, 4], 'assez de bois : parts égales');
  assert.deepStrictEqual(plan(3, 6, 9).units.map((u) => u.count), [3, 3, 3]);
  assert.deepStrictEqual(plan(3, 8, 12).units.map((u) => u.count), [6, 6], 'un troisième four n irait pas plus vite');
  assert.deepStrictEqual(plan(3, 9, 12).units.map((u) => u.count), [4, 4, 4]);
  assert.deepStrictEqual(plan(3, 5, 7).units.map((u) => u.count), [3, 3, 1]);
});

test('fuelAtLoad : le combustible prévu s il est là, un autre dans le même four sinon, jamais plus de fer qu en poche', () => {
  const at = (o, load, count) => F.fuelAtLoad(bag(o), { load, count });
  const logs = { name: 'birch_log', qty: 5 };
  assert.deepStrictEqual(at({ raw_iron: 7, birch_log: 5 }, logs, 7), { load: logs, count: 7 });
  assert.deepStrictEqual(at({ raw_iron: 7, birch_planks: 20 }, logs, 7), { load: { name: 'birch_planks', qty: 5 }, count: 7 }, 'dixs1/NethBot2 : elles sont devenues des planches');
  assert.deepStrictEqual(at({ raw_iron: 7, birch_planks: 2 }, logs, 7), { load: { name: 'birch_planks', qty: 2 }, count: 3 }, 'ce que ça fond');
  assert.deepStrictEqual(at({ raw_iron: 2, coal: 3 }, { name: 'coal', qty: 1 }, 4), { load: { name: 'coal', qty: 1 }, count: 2 });
  assert.strictEqual(at({ raw_iron: 7, dirt: 9 }, logs, 7), null);
  assert.strictEqual(at({ coal: 9 }, { name: 'coal', qty: 1 }, 7), null, 'plus de fer');
  assert.deepStrictEqual(F.fuelAtLoad(bag({ beef: 3, coal: 1 }), { item: 'beef', load: { name: 'oak_planks', qty: 2 }, count: 3 }), { load: { name: 'coal', qty: 1 }, count: 3 });
});

test('batteryWhy : ce qui a manqué pour un four de plus', () => {
  const o = { count: 9, canCraft: true, keep: 4 };
  assert.strictEqual(F.batteryWhy({ ...o, items: bag({ ...WOOD, furnace: 1, coal: 9 }) }, 1), 'stone');
  assert.strictEqual(F.batteryWhy({ ...o, items: bag({ ...WOOD, furnace: 3, oak_planks: 2 }) }, 1), 'fuel');
  assert.strictEqual(F.batteryWhy({ ...o, canCraft: false, items: bag({ furnace: 1, cobblestone: 40, coal: 9 }) }, 1), 'table');
  assert.strictEqual(F.batteryWhy({ ...o, items: bag({ ...WOOD, furnace: 3, coal: 9 }) }, 1), 'placed', 'le calcul en voulait plus : la pose');
});

test('batteryPlan : sans table, seulement les fours en poche', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, cobblestone: 64, coal: 9 }), count: 8, canCraft: false }).n, 1);
  const p = F.batteryPlan({ items: bag({ furnace: 3, coal: 9 }), count: 8, canCraft: false });
  assert.strictEqual(p.n, 3);
  assert.strictEqual(p.craft, 0);
});

test('batteryPlan : les deux charbons des torches valent dix secondes de cuisson, pas trente', () => {
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 2, coal: 2 }), count: 4 }).n, 2, 'deux fers par four : 20 s au lieu de 40');
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 3 }), count: 8 }).n, 3, 'dixr1/NethBot3 : 8 fers dans un four, 80 s, pour huit torches');
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 2 }), count: 6 }).n, 2);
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

test('batteryPlan : pas assez de feu → ce qu il peut fondre, réparti pareil ; rien à brûler → null', () => {
  const p = F.batteryPlan({ items: bag({ furnace: 3, crafting_table: 1, stick: 2, oak_planks: 2 }), count: 8 });
  assert.strictEqual(p.n, 1);
  assert.strictEqual(p.count, 3);
  const q = F.batteryPlan({ items: bag({ furnace: 3, crafting_table: 1, stick: 4, oak_planks: 8 }), count: 24 });
  assert.deepStrictEqual([q.n, q.count, q.cookMs], [2, 12, 60000], 'huit planches, vingt-quatre fers : douze, pas dans un seul four');
  const r = F.batteryPlan({ items: bag({ furnace: 3, crafting_table: 1, stick: 4, oak_planks: 4, birch_planks: 4, coal: 1 }), count: 24 });
  assert.deepStrictEqual([r.n, r.count], [3, 20], 'une sorte par four : le charbon et les deux bois');
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3 }), count: 8 }), null);
});

test('batteryPlan : le troisième four compte aussi les lots suivants (carteD6/NethBot2 : 11 fers dans deux fours, puis 14)', () => {
  const o = { items: bag({ crafting_table: 1, stick: 4, furnace: 2, cobblestone: 0, coal: 9 }), count: 11, canCraft: true, keep: 4, dig: 28 };
  assert.strictEqual(F.batteryPlan(o).n, 2, 'le dernier lot : douze pierres pour rien');
  const p = F.batteryPlan(Object.assign({ short: 24 }, o));
  assert.deepStrictEqual([p.n, p.stone], [3, 12]);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 3, coal: 9 }), count: 24, short: 24 }).cookMs, 80000, 'tout ce qui sert, huit par four');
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
  assert.strictEqual(F.batteryPlan({ items: bag({ cobblestone: 64, coal: 9 }), count: 8, canCraft: true }).craft, 4);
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

test('furnaceSpots : cinq fours, une sortie reste toujours, en plein air comme dans un tunnel 1×2', () => {
  const feet = { x: 0, y: 64, z: 0 };
  const near = { x: 1, y: 64, z: 0 };
  // Posés l'un après l'autre, chacun dans la meilleure case qui reste.
  const four = (open, canDig) => {
    const put = { '1,64,0': OVEN };
    const cells = [];
    for (let i = 1; i < F.BATTERY_MAX; i++) {
      const [s] = F.furnaceSpots({ feet, near, read: world(open, put), canDig });
      if (!s) break;
      cells.push(s);
      put[`${s.cell.x},${s.cell.y},${s.cell.z}`] = OVEN;
    }
    const read = world(open, put);
    return { cells, exits: [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => read(x, 64, z) === AIR && read(x, 65, z) === AIR).length };
  };
  const plain = four((x, y) => y >= 64, false);
  assert.deepStrictEqual([plain.cells.length, plain.exits], [4, 3], 'les quatre coins');
  const tunnel = four((x, y, z) => z === 0 && (y === 64 || y === 65) && x <= 1 && x >= -9, true);
  assert.deepStrictEqual([tunnel.cells.length, tunnel.exits], [4, 1], 'au-dessus du premier, puis des niches');
  assert.ok(tunnel.cells.every((s) => Math.hypot(s.cell.x, s.cell.z) <= 1), 'tout à portée de main');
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

// LE LOT PARTI DANS TROP PEU DE FOURS (24/12 : un combat, une pose refusée ou la pierre qui manque ; de 73 à 165 s debout devant UN four).
const P0 = { x: 0, y: 64, z: 0 };
const P1 = { x: 1, y: 64, z: 0 };
/** Un four chargé à l'heure 0 : `count` fers et leur combustible. */
const oven = (count, name, qty, o) => Object.assign({ pos: P0, count, end: count * 10000, load: { name, qty } }, o);

test('le combustible de chaque four suit le lot, une relance du process aussi', () => {
  const j = F.furnaceJobOf({ at: 0, spreads: 1 }, [oven(6, 'coal', 1), oven(5, 'oak_planks', 4, { pos: P1 })]);
  const again = F.furnaceJobRestore({ furnaceJob: JSON.parse(JSON.stringify(j)) }, 1000);
  assert.deepStrictEqual(F.furnaceUnits(again).map((u) => u.load), [{ name: 'coal', qty: 1 }, { name: 'oak_planks', qty: 4 }]);
  assert.strictEqual(F.furnaceJobOf(again, F.furnaceUnits(again)).spreads, 1);
  assert.deepStrictEqual(F.furnaceUnits(F.furnaceJobOf(j, [{ pos: P1, count: 2 }])), [{ pos: P1, count: 2 }], 'le four d un autre n hérite de rien');
});

test('ovenAt : ce qui reste dans un four qui cuit, et ce que la planche entamée porte encore', () => {
  // carteB27/NethBot2 5,92 : seize fers, onze planches.
  assert.deepStrictEqual(F.ovenAt(oven(16, 'spruce_planks', 11), 16000), { left: 15, fuel: { name: 'spruce_planks', qty: 9 }, whole: 2 });
  assert.deepStrictEqual(F.ovenAt(oven(16, 'spruce_planks', 11), 80500), { left: 8, fuel: { name: 'spruce_planks', qty: 5 }, whole: 1 });
  assert.deepStrictEqual(F.ovenAt(oven(6, 'coal', 1), 0), { left: 6, fuel: { name: 'coal', qty: 0 }, whole: 8 });
  assert.strictEqual(F.ovenAt(oven(6, 'coal', 1), 99000).left, 0);
  assert.deepStrictEqual(F.ovenAt({ pos: P0, count: 6, end: 60000 }, 15000), { left: 5, fuel: null, whole: 0 }, 'feu inconnu : on n y touchera pas');
});

const shared = (u, t, k, items = {}) => {
  const r = F.spreadShare({ lit: [F.ovenAt(u, t)], items: bag(items), k });
  return r && `${r.keep} | ${r.loads.map((l) => `${l.count}/${l.qty}`).join(' ')}`;
};

test('spreadShare : le fer et le feu en trop passent dans les fours neufs (fers/planches des vrais lots, rien en poche)', () => {
  assert.strictEqual(shared(oven(16, 'spruce_planks', 11), 16000, 2), '6 | 6/4 3/2', 'carteB27/NethBot2 5,92 : 60 s au lieu de 144');
  assert.strictEqual(shared(oven(6, 'oak_planks', 4), 10000, 1), '2 | 3/2', 'carteC27/NethBot2 5,21');
  assert.strictEqual(shared(oven(14, 'birch_planks', 10), 10000, 1), '7 | 6/4', 'carteE17/NethBot2 5,36');
  assert.strictEqual(shared(oven(12, 'spruce_planks', 8), 0, 2), '6 | 3/2 3/2', 'carteD20/NethBot2 4,49');
  assert.strictEqual(shared(oven(6, 'coal', 1), 10000, 1), null, 'un seul charbon, déjà au feu');
  assert.strictEqual(shared(oven(6, 'coal', 1), 10000, 2, { coal: 2 }), '2 | 2/1 1/1', 'celui de la poche');
});

test('spreadShare : le bois de la poche, moins la table et les bâtons à refaire', () => {
  assert.strictEqual(shared(oven(6, 'coal', 1), 10000, 1, { oak_planks: 6 }), null);
  for (const pocket of [{ oak_planks: 8 }, { oak_planks: 2, crafting_table: 1, stick: 2 }, { oak_planks: 2, oak_log: 2 }]) assert.strictEqual(shared(oven(6, 'coal', 1), 10000, 1, pocket), '3 | 2/2', JSON.stringify(pocket));
  assert.strictEqual(shared(oven(6, 'coal', 1), 10000, 1, { crafting_table: 1, stick: 9 }), null, 'les bâtons sont pour la pioche');
});

test('spreadShare : à tout âge d un lot, aucun fer perdu et jamais un four sans de quoi finir', () => {
  let seen = 0;
  for (const [name, v] of [['oak_planks', 1.5], ['coal', 8]]) for (let n = 4; n <= 24; n++) for (let t = 0; t < n * 10000; t += 3700) for (let k = 1; k <= 3; k++) {
    const at = F.ovenAt(oven(n, name, Math.ceil(n / v)), t);
    const r = F.spreadShare({ lit: [at], items: [], k });
    if (!r) continue;
    const label = JSON.stringify([name, n, t, k, at, r]);
    const sum = (f) => r.loads.reduce((s, l) => s + l[f], 0);
    seen++;
    assert.strictEqual(r.keep + sum('count'), at.left, label);
    assert.ok(r.loads.length === k && r.loads.every((l) => l.count > 0 && l.qty * v >= l.count), label);
    assert.ok(r.keep >= 1 && at.whole + (at.fuel.qty - sum('qty')) * v >= r.keep, label);
    assert.ok(Math.max(r.keep, ...r.loads.map((l) => l.count)) === r.most && r.most < at.left, label);
  }
  assert.ok(seen > 500, `${seen} partages`);
});

test('latePlan : les lots mesurés, relancés dès que c est calme', () => {
  const plan = (units, now, items, o) => { const p = F.latePlan(Object.assign({ units, now, items: bag(items) }, o)); return p && [p.k, p.craft, p.stone]; };
  assert.deepStrictEqual(plan([oven(16, 'spruce_planks', 11)], 10000, { furnace: 2 }), [2, 0, 0], 'carteB27/NethBot2 5,92');
  assert.deepStrictEqual(plan([oven(6, 'oak_planks', 4)], 8000, { furnace: 2 }), [1, 0, 0], 'carteC27/NethBot2 5,21');
  assert.deepStrictEqual(plan([oven(14, 'birch_planks', 10)], 10000, { furnace: 1 }), [1, 0, 0], 'carteE17/NethBot2 5,36');
  // carteE18/NethBot1 5,863 : revenu devant, 103 s debout, vingt pierres en poche au fond.
  const e18 = [[oven(14, 'birch_planks', 10)], 37000, { cobblestone: 20, crafting_table: 1, stick: 4 }];
  const o = { canCraft: true, keep: F.BATTERY_STONE_KEEP };
  assert.deepStrictEqual(plan(...e18, { ...o, dig: 28 }), [2, 2, 12], 'douze pierres cassées sur place, deux fours');
  assert.deepStrictEqual(plan(...e18, o), [2, 2, 0], 'sans chantier, la réserve');
  assert.strictEqual(plan(...e18, { ...o, keepMs: Infinity }), null, 'pas près de la lave');
  assert.strictEqual(plan(...e18, { ...o, canCraft: false, dig: 28 }), null, 'pas de table');
  const p = F.latePlan({ units: e18[0], now: e18[1], items: bag(e18[2]), ...o, dig: 28 });
  assert.ok(p.left === 103000 && p.ms < 65000, JSON.stringify(p));
});

test('latePlan : un four déjà posé et resté vide sert ; rien à gagner, rien ne bouge', () => {
  const units = [oven(14, 'birch_planks', 10), { pos: P1, count: 0 }];
  assert.strictEqual(F.latePlan({ units, now: 10000 }).craft, 0);
  assert.strictEqual(F.latePlan({ units, now: 122000 }), null, 'dix-huit secondes : trop tard');
  assert.strictEqual(F.latePlan({ units: [oven(3, 'coal', 1)], now: 0, items: bag({ furnace: 2, coal: 9 }) }), null, 'trois fers');
  assert.strictEqual(F.latePlan({ units: [oven(14, 'birch_planks', 10)], now: 10000, items: bag({ furnace: 1 }), walkMs: 110000 }), null, 'trop loin');
  assert.strictEqual(F.latePlan({ units: Array.from({ length: F.BATTERY_MAX }, () => oven(8, 'coal', 1)), now: 0, items: bag({ furnace: 2, coal: 9 }) }), null, 'au complet');
  assert.strictEqual(F.latePlan(), null);
});

test('smeltBatch : avec plusieurs fours, une fournée plus grosse (une seule fois les gestes)', () => {
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24 }), 12, 'un four : inchangé');
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24, furnaces: 3 }), 24);
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 29, total: 20, furnaces: 3 }), 20, 'des bottes portées : ce qui manque, pas plus');
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24, furnaces: 2 }), 24, 'dix-huit, puis six autres : plus long');
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 9, total: 24, furnaces: 3 }), 9);
});

// LE DERNIER LOT EMPORTE LE FER DE L'ÉQUIPE (24/12) : 12 forges finales de donneur sur 45 cuisaient 1 ou 2 fers debout devant un four.
test('teamLoad : le fer attendu part au même feu (carteC37 : 3 fers de plus ; carteD29 : 8, un plastron)', () => {
  const c37 = { items: bag({ ...WOOD, furnace: 3, oak_planks: 12 }), canCraft: true };
  assert.strictEqual(F.teamLoad({ ...c37, own: 2, spare: 4, team: 3 }), 3);
  assert.strictEqual(F.teamLoad({ ...c37, items: bag({ ...WOOD, furnace: 4, oak_planks: 12 }), own: 2, spare: 4, team: 3 }), 3);
  const d29 = { items: bag({ ...WOOD, furnace: 5, oak_log: 16 }), canCraft: true };
  assert.strictEqual(F.teamLoad({ ...d29, own: 8, spare: 14, team: 10 }), 8);
});

test('teamLoad : mon feu d abord, jamais plus de 22 s de plus, rien sans équipe ni réserve, huit au plus', () => {
  const one = { items: bag({ furnace: 1, coal: 9 }) };
  assert.ok(F.teamLoad({ ...one, own: 2, spare: 4, team: 4 }) <= 2, 'un seul four : deux couches de plus au plus');
  assert.strictEqual(F.teamLoad({ items: bag({ ...WOOD, furnace: 1, oak_planks: 2 }), own: 3, spare: 5, team: 5 }), 0, 'pas de feu pour plus que les miens');
  const rich = { items: bag({ ...WOOD, furnace: 5, coal: 64 }), canCraft: true };
  assert.strictEqual(F.teamLoad({ ...rich, own: 8, spare: 14, team: 0 }), 0);
  assert.strictEqual(F.teamLoad({ ...rich, own: 8, spare: 0, team: 10 }), 0);
  assert.strictEqual(F.teamLoad({ ...rich, own: 0, spare: 14, team: 10 }), 0);
  assert.strictEqual(F.teamLoad({ ...rich, own: 8, spare: 60, team: 60 }), 8);
  assert.strictEqual(F.teamLoad(), 0);
});

// Mesuré : 8 fournées de 3 fers dans UN four, 32 à 49 s, contre 24 à 27 s pour 4 à 7 fers dans 3 ou 4 fours.
test('batteryPlan : trois fers se partagent quand les fours sont là, deux non', () => {
  const three = bag({ ...WOOD, furnace: 3, oak_planks: 8 });
  assert.strictEqual(F.batteryPlan({ items: three, count: 3 }).n, 3);
  assert.strictEqual(F.batteryPlan({ items: bag({ furnace: 1, coal: 9 }), count: 3 }).n, 1);
  assert.strictEqual(F.batteryPlan({ items: three, count: 2 }).n, 1);
});
