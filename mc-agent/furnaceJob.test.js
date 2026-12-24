'use strict';
const test = require('node:test');
const assert = require('node:assert');
const F = require('./furnaceJob');

test('fuelLoadPlan : charbon d abord, juste ce qu il faut', () => {
  assert.deepStrictEqual(F.fuelLoadPlan([{ name: 'coal', count: 5 }, { name: 'oak_planks', count: 20 }], 12),
    { loads: [{ name: 'coal', qty: 2 }], units: 16, smeltable: 12 });
});

test('fuelLoadPlan : un seul charbon contre beaucoup de planches → les planches (fondent plus)', () => {
  const p = F.fuelLoadPlan([{ name: 'coal', count: 1 }, { name: 'oak_planks', count: 20 }], 12);
  assert.deepStrictEqual(p.loads, [{ name: 'oak_planks', qty: 8 }]);
  assert.strictEqual(p.smeltable, 12);
});

test('fuelLoadPlan : pas de combustible → rien ; bâtons ignorés', () => {
  assert.deepStrictEqual(F.fuelLoadPlan([{ name: 'stick', count: 30 }], 8), { loads: [], units: 0, smeltable: 0 });
});

test('furnaceJobPlan : 8+ minerais + four + combustible → lancer', () => {
  assert.deepStrictEqual(F.furnaceJobPlan({ raw: 9, hasFurnace: true, items: [{ name: 'coal', count: 3 }] }), { act: 'start', count: 9 });
  assert.strictEqual(F.furnaceJobPlan({ raw: 7, hasFurnace: true, items: [{ name: 'coal', count: 3 }] }).act, null, 'moins de 8');
  assert.strictEqual(F.furnaceJobPlan({ raw: 9, hasFurnace: false, items: [{ name: 'coal', count: 3 }] }).act, null);
  assert.strictEqual(F.furnaceJobPlan({ raw: 9, hasFurnace: true, items: [{ name: 'oak_planks', count: 2 }] }).act, null, '3 fontes de combustible seulement');
});

test('furnaceJobPlan : four en cours → attendre, ramasser quand prêt et proche, abandonner trop loin/trop vieux', () => {
  const job = { pos: { x: 0, y: 0, z: 0 }, count: 8, at: 0, readyAt: F.jobReadyAt(0, 8) };
  assert.strictEqual(job.readyAt, 83000);
  assert.strictEqual(F.furnaceJobPlan({ job, now: 50000, dist: 5 }).act, 'wait');
  assert.strictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 5 }).act, 'collect');
  assert.strictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 60 }).act, 'wait', 'prêt mais loin : au retour');
  // Loin = on ATTEND (le fer reste dans le four) — oublier le four, c'était perdre son contenu (22/10).
  assert.strictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 200 }).act, 'wait');
  assert.strictEqual(F.furnaceJobPlan({ job, now: F.SMELT_JOB_ABANDON_MS + 1, dist: 5 }).act, 'abandon');
});

test('furnaceJobPlan : loin ET de quoi relancer un four ici → on abandonne le vieux pour repartir', () => {
  const job = { pos: { x: 0, y: 0, z: 0 }, count: 8, at: 0, readyAt: F.jobReadyAt(0, 8) };
  const items = [{ name: 'coal', count: 4 }];
  assert.deepStrictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 200, raw: 9, hasFurnace: true, items }),
    { act: 'abandon', why: 'far' });
  assert.strictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 200, raw: 3, hasFurnace: true, items }).act, 'wait');
  assert.strictEqual(F.furnaceJobPlan({ job, now: 90000, dist: 60, raw: 9, hasFurnace: true, items }).act, 'wait',
    'à portée de retour : on ne l abandonne pas');
});

test('furnaceJobPlan : un four vieux de 30 min n est plus oublié (le contenu attend), 2 h oui', () => {
  const job = { pos: { x: 0, y: 0, z: 0 }, count: 8, at: 0, readyAt: F.jobReadyAt(0, 8) };
  assert.strictEqual(F.furnaceJobPlan({ job, now: 30 * 60000, dist: 200 }).act, 'wait');
  assert.ok(F.SMELT_JOB_ABANDON_MS >= 2 * 3600 * 1000);
});

test('furnaceJobRestore : relit le four du mémo (relance du process), refuse un mémo abîmé ou périmé', () => {
  const j = { pos: { x: -237, y: 26, z: 242 }, count: 14, at: 1000, readyAt: 150000 };
  assert.deepStrictEqual(F.furnaceJobRestore({ furnaceJob: j }, 2000), j);
  assert.strictEqual(F.furnaceJobRestore({}, 2000), null);
  assert.strictEqual(F.furnaceJobRestore(null, 2000), null);
  assert.strictEqual(F.furnaceJobRestore({ furnaceJob: { pos: { x: 'a', y: 1, z: 2 }, count: 3, at: 1 } }, 2000), null);
  assert.strictEqual(F.furnaceJobRestore({ furnaceJob: j }, 1000 + F.SMELT_JOB_ABANDON_MS + 1), null);
  assert.strictEqual(F.furnaceJobRestore({ furnaceJob: Object.assign({}, j, { at: 5000 }) }, 2000), null, 'futur = mémo d un autre monde');
});

test('autour du four : 12 blocs, 3 plus bas au plus ; bien dessous, le signet work vaut mieux que la marche', () => {
  const j = { pos: { x: 0, y: 64, z: 0 } };
  const A = (x, y, z) => F.furnaceAround(j, { x, y, z });
  assert.deepStrictEqual([A(12, 64, 0), A(13, 64, 0), A(2, 61, 2), A(2, 60, 2), A(2, 69, 2), A(2, 70, 2)], [true, false, true, false, true, false]);
  assert.strictEqual(F.furnaceAround(null, { x: 0, y: 0, z: 0 }), false);
  assert.strictEqual(F.furnaceCollectRoute({ dist: 17, dy: -17, workDist: 1, workDy: 0 }), 'warp_work');
});

test('furnaceCollectRoute : à côté / à pied / par /home work / plus tard', () => {
  const R = F.furnaceCollectRoute;
  assert.strictEqual(R({ dist: 2, dy: 0, workDist: null }), 'here');
  assert.strictEqual(R({ dist: 20, dy: 2, workDist: null }), 'walk');
  // NethBot1 12:03 : four 40 blocs SOUS la surface, chantier `work` à côté → /home work, pas 40 s de pathfinder
  assert.strictEqual(R({ dist: 45, dy: 40, workDist: 6 }), 'warp_work');
  assert.strictEqual(R({ dist: 300, dy: 10, workDist: 4 }), 'warp_work');
  assert.strictEqual(R({ dist: 45, dy: 40, workDist: null }), 'walk', 'pas de chantier : on tente à pied');
  assert.strictEqual(R({ dist: 14, dy: -10, workDist: 4 }), 'walk', 'four AU-DESSUS, tout près (galerie voisine) : à pied, pas de TP en plein branch-mine');
  assert.strictEqual(R({ dist: 300, dy: 10, workDist: null }), 'later');
  assert.strictEqual(R({ dist: 300, dy: 10, workDist: 40 }), 'later', 'le chantier est ailleurs');
  assert.strictEqual(R({ dist: 300, dy: 10, workDist: 4, inWater: true }), 'later', 'jamais de /home depuis l eau');
  assert.strictEqual(R({ dist: null, dy: 0, workDist: null }), 'walk');
});

// ─── LE FOUR CUIT PENDANT QUE JE TRAVAILLE, AU CHARBON COMME AU BOIS (22/12) ────────────────────────
const KIT = [{ name: 'crafting_table', count: 1 }, { name: 'stick', count: 4 }];   // table + bâtons : rien à réserver

test('woodReserve : de quoi refaire une table et des bâtons, seulement s il en manque', () => {
  assert.strictEqual(F.woodReserve([]), 6);
  assert.strictEqual(F.woodReserve([{ name: 'crafting_table', count: 1 }]), 2);
  assert.strictEqual(F.woodReserve(KIT), 0);
});

test('fuelPrepPlan : sans charbon, les bûches sont converties en planches (1 bûche = 6 fontes)', () => {
  const p = F.fuelPrepPlan([...KIT, { name: 'oak_log', count: 3 }], 9);
  assert.deepStrictEqual(p.convert, { from: 'oak_log', to: 'oak_planks', logs: 2 });
  assert.deepStrictEqual(p.load, { name: 'oak_planks', qty: 6 });
  assert.strictEqual(p.smeltable, 9);
});

test('fuelPrepPlan : planches déjà en poche d abord, on ne convertit que ce qui manque', () => {
  const p = F.fuelPrepPlan([...KIT, { name: 'oak_planks', count: 6 }, { name: 'oak_log', count: 5 }], 8);
  assert.strictEqual(p.convert, null);
  assert.deepStrictEqual(p.load, { name: 'oak_planks', qty: 6 });
});

test('fuelPrepPlan : la réserve de bois (table, bâtons) n est pas brûlée', () => {
  const p = F.fuelPrepPlan([{ name: 'oak_planks', count: 8 }], 8);
  assert.deepStrictEqual(p.load, { name: 'oak_planks', qty: 2 });
  assert.strictEqual(p.smeltable, 3);
});

test('fuelPrepPlan : charbon en poche prioritaire', () => {
  const p = F.fuelPrepPlan([...KIT, { name: 'coal', count: 5 }, { name: 'oak_log', count: 9 }], 8);
  assert.deepStrictEqual(p.load, { name: 'coal', qty: 1 });
  assert.strictEqual(p.convert, null);
});

test('fuelPrepPlan : 2 charbons gardés pour des torches quand le bois peut les remplacer, sinon on les brûle', () => {
  const wood = F.fuelPrepPlan([...KIT, { name: 'coal', count: 2 }, { name: 'oak_log', count: 4 }], 8);
  assert.strictEqual(wood.load.name, 'oak_planks');
  const lit = F.fuelPrepPlan([...KIT, { name: 'torch', count: 12 }, { name: 'coal', count: 2 }, { name: 'oak_log', count: 4 }], 8);
  assert.strictEqual(lit.load.name, 'coal', 'assez de torches : rien à garder');
  const noWood = F.fuelPrepPlan([...KIT, { name: 'coal', count: 1 }], 8);
  assert.deepStrictEqual(noWood.load, { name: 'coal', qty: 1 });
});

test('fuelPrepPlan : rien à brûler → load null ; une bûche écorcée brûle telle quelle', () => {
  assert.strictEqual(F.fuelPrepPlan(KIT, 5).load, null);
  assert.strictEqual(F.fuelPrepPlan(null, 5).smeltable, 0);
  const p = F.fuelPrepPlan([...KIT, { name: 'stripped_oak_log', count: 4 }], 5);
  assert.strictEqual(p.convert, null);
  assert.deepStrictEqual(p.load, { name: 'stripped_oak_log', qty: 4 });
});

test('furnaceJobPlan : au bois seul, et dès le besoin de la prochaine pièce (minRaw)', () => {
  const items = [...KIT, { name: 'oak_log', count: 2 }];
  assert.deepStrictEqual(F.furnaceJobPlan({ raw: 9, hasFurnace: true, items }), { act: 'start', count: 9 });
  assert.strictEqual(F.furnaceJobPlan({ raw: 4, hasFurnace: true, items }).act, null, 'défaut : 8');
  assert.deepStrictEqual(F.furnaceJobPlan({ raw: 4, hasFurnace: true, items, minRaw: 4 }), { act: 'start', count: 4 });
});

test('forgePlan : lingots → crafter ; brut → fondre ce qui manque ; pas assez ou plus rien à forger → null', () => {
  assert.deepStrictEqual(F.forgePlan({ ingots: 4, raw: 0, nextCost: 4 }), { act: 'craft', need: 0 });
  assert.deepStrictEqual(F.forgePlan({ ingots: 1, raw: 6, nextCost: 4 }), { act: 'smelt', need: 3 });
  assert.strictEqual(F.forgePlan({ ingots: 1, raw: 2, nextCost: 4 }), null);
  assert.strictEqual(F.forgePlan({ ingots: 4, raw: 4, nextCost: 4, ironKeep: 8 }), null, 'quota de fer préservé');
  assert.strictEqual(F.forgePlan({ ingots: 20, raw: 0, nextCost: null }), null);
});

test('smeltBatch : au moins la prochaine pièce, au plus le besoin total, une fournée bornée', () => {
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 24 }), 12);
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 6, total: 24 }), 6);
  assert.strictEqual(F.smeltBatch({ need: 4, raw: 30, total: 5 }), 5);
  assert.strictEqual(F.smeltBatch({ need: 15, raw: 30, total: 15 }), 15);
});

test('furnaceStay : four prêt → on ramasse avant tout but ; four de surface → seul un but sur place le laisse cuire', () => {
  const surf = { pos: { x: 0, y: 70, z: 0 }, readyAt: 100 };
  const mine = { pos: { x: 0, y: 16, z: 0 }, readyAt: 100 };
  assert.strictEqual(F.furnaceStay({ job: surf, now: 200, near: true, skill: 'craft' }), false);
  assert.strictEqual(F.furnaceStay({ job: surf, now: 50, near: true, skill: 'craft' }), true);
  assert.strictEqual(F.furnaceStay({ job: surf, now: 50, near: true, skill: 'gather', local: true }), true);
  assert.strictEqual(F.furnaceStay({ job: surf, now: 50, near: true, skill: 'gather' }), false);
  assert.strictEqual(F.furnaceStay({ job: surf, now: 50, near: true, skill: 'descendDiagonal' }), false, 's éloigne');
  assert.strictEqual(F.furnaceStay({ job: mine, now: 50, near: true, skill: 'branchMine' }), true, 'fondre en minant, inchangé');
  assert.strictEqual(F.furnaceStay({ job: mine, now: 50, near: true, skill: 'smeltIron' }), false);
  assert.strictEqual(F.furnaceStay({ job: surf, now: 200, near: false, skill: 'branchMine' }), true, 'loin : on n y remonte pas en minant');
});

test('nearWorkPick : fer visible, puis charbon, bois, pierre, autant qu il en manque ; rien d utile → null (attendre devant le four)', () => {
  const seen = { iron: true, coal: true, wood: true, stone: true };
  const need = { coal: 2, wood: 3, stone: 20 };
  const base = { seen, hasPick: true, ironWanted: true, coal: 0, need, tried: [] };
  assert.strictEqual(F.nearWorkPick(base).kind, 'iron');
  assert.deepStrictEqual(F.nearWorkPick({ ...base, tried: ['iron'] }), { kind: 'coal', count: 2 });
  assert.deepStrictEqual(F.nearWorkPick({ ...base, ironWanted: false, need: { ...need, coal: 0 } }), { kind: 'wood', count: 3 });
  assert.deepStrictEqual(F.nearWorkPick({ ...base, ironWanted: false, need: { coal: 0, wood: 0, stone: 20 } }), { kind: 'stone', count: 20 });
  assert.strictEqual(F.nearWorkPick({ ...base, ironWanted: false, need: { coal: 0, wood: 0, stone: 0 } }), null, 'tout est là : prêt à partir');
  assert.strictEqual(F.nearWorkPick({ ...base, hasPick: false }).kind, 'wood', 'sans pioche : le bois seulement');
  assert.strictEqual(F.nearWorkPick({ ...base, outside: false }), null, 'nuit nue en surface : on ne s éloigne pas');
  // La grappe d à côté n attend pas un charbon dont on n a pas besoin.
  assert.strictEqual(F.nearWorkPick({ seen: { site: true, coal: true }, hasPick: true, ironWanted: true, coal: 0, need: { coal: 0 } }).kind, 'site');
});

// 24/12, huit parties : 61 corvées de charbon, de bois et de pierre pendant la cuisson, 17 utiles.
test('nearNeeds : trois fours et de quoi les chauffer → rien à ramasser ; sinon juste ce qui manque', () => {
  const kit = { crafting_table: 1, stick: 4, torch: 8 };
  const need = (bag, o) => F.nearNeeds({ items: Object.entries({ ...kit, ...bag }).map(([name, count]) => ({ name, count })), ovens: 3, iron: 16, keep: 4, ...o });
  assert.deepStrictEqual(need({ coal: 3, cobblestone: 10 }), { coal: 0, wood: 0, stone: 0 }, '15 corvées de pierre sur 19 : les trois fours étaient là');
  assert.strictEqual(need({ coal: 3, cobblestone: 2 }, { ovens: 1 }).stone, 18, 'carteE7/NethBot1 3,45 : un four, deux à tailler et la réserve');
  assert.strictEqual(need({ coal: 3, cobblestone: 2 }, { ovens: 1, keep: 16 }).stone, 30, 'au fond : la réserve anti-lave');
  assert.strictEqual(need({ coal: 3, furnace: 2 }, { ovens: 1 }).stone, 0, 'deux autres en poche');
  assert.strictEqual(need({ coal: 3 }, { ovens: 1, iron: 3 }).stone, 0, 'trois fers : un four suffit');
  assert.strictEqual(need({ oak_planks: 12 }).coal, 0, 'le bois en poche fond la suite');
  assert.strictEqual(need({ oak_planks: 5 }, { iron: 12 }).coal, 1, 'carteD8/NethBot1 4,90 : 5 planches et pas un charbon à la fin');
  assert.strictEqual(need({}).coal, 3, 'plus rien à brûler : un par four');
  assert.strictEqual(need({ oak_planks: 10 }, { iron: 12, planks: 6 }).coal, 2, 'un charbon libère cinq planches, le bouclier les attend');
  assert.strictEqual(need({ oak_planks: 20, torch: 0 }).coal, 2, 'pas une torche, pas un charbon');
  assert.strictEqual(need({ oak_planks: 20, torch: 1 }).coal, 0);
  assert.deepStrictEqual(need({}, { iron: 0 }), { coal: 0, wood: 0, stone: 0 }, 'plus rien à fondre');
  assert.strictEqual(need({}, { iron: 0, planks: 13 }).wood, 4);
  assert.strictEqual(need({}, { iron: 0, planks: -5 }).wood, 0);
});

// 23/12, six parties : 78 fontes de 50 s, où un donneur travaille 6 % du temps ; 16 fois sur 27 il partait ensuite à une grappe voisine.
test('sideSite : la grappe d à côté se mine pendant la cuisson, pas celle d en face', () => {
  const at = (x, y, z, count, dist, left) => F.sideSite({ job: { pos: { x: 0, y: 100, z: 0 } }, site: { x, y, z, count, dist }, left });
  assert.strictEqual(at(3, 91, 0, 6, 10, 28000), true, 'carteC11/NethBot2 14,9');
  assert.strictEqual(at(12, 97, 0, 6, 12, 40000), true, 'pausep1/NethBot3 5,7');
  assert.strictEqual(at(17, 110, 0, 8, 20, 48000), true, 'pausep1/NethBot3 3,6');
  assert.strictEqual(at(17, 110, 0, 8, 20, 15000), false, 'plus le temps');
  assert.strictEqual(at(10, 100, 0, 8, 10, 15000), false, 'le retour au four mangerait le gain');
  assert.strictEqual(at(37, 114, 0, 8, 39, 38000), false, 'carteD1/NethBot1 5,0 : à 37 blocs');
  assert.strictEqual(at(16, 86, 0, 4, 21, 38000), false, 'carteB11/NethBot2 5,8 : 14 blocs plus bas');
  assert.strictEqual(at(10, 100, 0, 2, 10, 38000), false, 'deux minerais ne valent pas le détour');
  assert.strictEqual(F.sideSite({ job: null, site: null, left: 40000 }), false);
});
test('nearWorkPick : fer visible, puis la grappe d à côté ; à court de charbon, le charbon d abord', () => {
  const base = { seen: { site: true, coal: true, stone: true }, hasPick: true, ironWanted: true, coal: 5, tried: [] };
  assert.strictEqual(F.nearWorkPick(base).kind, 'site');
  assert.strictEqual(F.nearWorkPick({ ...base, seen: { ...base.seen, iron: true } }).kind, 'iron');
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 2 }).kind, 'coal', 'un charbon par four, trois fours');
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 1, seen: { site: true } }).kind, 'site');
  assert.strictEqual(F.nearWorkPick({ ...base, tried: ['site'] }).kind, 'coal');
  assert.strictEqual(F.nearWorkPick({ ...base, ironWanted: false }).kind, 'coal');
});

test('nearestFuel : le plus proche des deux ; le charbon exige une pioche', () => {
  assert.strictEqual(F.nearestFuel({ coal: 8, wood: 20, hasPick: true }), 'coal');
  assert.strictEqual(F.nearestFuel({ coal: 30, wood: 10, hasPick: true }), 'wood');
  assert.strictEqual(F.nearestFuel({ coal: 3, wood: 10, hasPick: false }), 'wood');
  assert.strictEqual(F.nearestFuel({ coal: 3, wood: null, hasPick: true }), 'coal');
  assert.strictEqual(F.nearestFuel({ coal: null, wood: null, hasPick: true }), null);
});
