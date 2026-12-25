'use strict';
const test = require('node:test');
const assert = require('node:assert');
const F = require('./furnaceJob');

// siteD20/NethBot1 2,26 (25/12) : replié à 8 PV à 48 blocs, ramené au four parmi trois zombies 17 s après.
test('ovenHold : blessé, peu armé, loin d un four fui depuis moins d une minute → il attend', () => {
  const base = { hp: 8, iron: 0, fledMs: 1000, dist: 48 };
  const at = (o) => F.ovenHold({ ...base, ...o });
  assert.strictEqual(at({}), true);
  assert.deepStrictEqual([at({ hp: 17.9 }), at({ hp: 18 }), at({ hp: 0 })], [true, false, false]);
  assert.deepStrictEqual([at({ iron: 2 }), at({ iron: 3 })], [true, false]);
  assert.deepStrictEqual([at({ fledMs: 59000 }), at({ fledMs: 60000 }), at({ fledMs: null })], [true, false, false]);
  assert.deepStrictEqual([at({ dist: 16 }), at({ dist: 17 })], [false, true]);
});

// carteE17/NethBot3 6,61 (24/12) : la forge comptait sur deux fers, une bûche débitée, un seul fer cuit. Sur 10 080 poches essayées, 623 promettaient
// ainsi plus que la fonte debout n'en cuisait : les planches de la table étaient comptées comme du feu.
test('logsForSmelt : débiter juste assez pour que le four ait tout son feu, la réserve gardée', () => {
  const at = (bag, n, o) => F.logsForSmelt(Object.keys(bag).map((name) => ({ name, count: bag[name] })), n, o).map((l) => [l.name, l.logs]);
  assert.deepStrictEqual(at({ birch_log: 2, stick: 2 }, 2), [['birch_log', 2]], 'la première bûche paie la table');
  assert.deepStrictEqual(at({ birch_log: 2, stick: 7 }, 2), [], 'cinq bâtons en trop : deux fers');
  assert.deepStrictEqual(at({ birch_log: 2, stick: 2, crafting_table: 1 }, 2), [['birch_log', 1]]);
  assert.deepStrictEqual(at({ oak_log: 1, birch_log: 1, stick: 2 }, 2), [['oak_log', 1], ['birch_log', 1]], 'deux essences');
  assert.deepStrictEqual(at({ oak_planks: 8, oak_log: 2, crafting_table: 1, stick: 2 }, 8), [], 'les planches suffisent');
  assert.deepStrictEqual(at({ coal: 1, oak_log: 2, stick: 2 }, 8), [], 'le charbon aussi');
  assert.deepStrictEqual(at({ coal: 1, oak_log: 3, crafting_table: 1, stick: 2 }, 8, { ignoreCoal: true }), [['oak_log', 2]], 'sauf s il est pour les torches');
  assert.deepStrictEqual(at({ stripped_oak_log: 3, stick: 2 }, 2), []);
});

test('ce que forgeBurns promet, la fonte debout le tient, quelle que soit la poche', () => {
  const S = require('./skills/smelt');
  const FUEL = ['coal', 'oak_planks', 'birch_planks', 'oak_log', 'birch_log', 'wooden_axe', 'stick'];
  let n = 0;
  for (const crafting_table of [0, 1]) for (const stick of [0, 1, 4]) for (const oak_planks of [0, 1, 2, 3, 5]) for (const oak_log of [0, 1, 2]) for (const birch_planks of [0, 3])
    for (const birch_log of [0, 1]) for (const coal of [0, 1]) for (const wooden_axe of [0, 1]) for (const need of [1, 2, 4, 8]) {
      const bag = { crafting_table, stick, oak_planks, oak_log, birch_planks, birch_log, coal, wooden_axe };
      const items = () => Object.keys(bag).filter((k) => bag[k] > 0).map((name) => ({ name, count: bag[name] }));
      if (F.fuelPrepPlan(items(), need).smeltable < need && F.spareFuelUnits(items()) < need) continue;
      const before = JSON.stringify(bag);
      for (const { name, logs } of F.logsForSmelt(items(), need)) { bag[name] -= logs; bag[name.replace('_log', '_planks')] += 4 * logs; }
      assert.ok(Math.floor(S.fuelUnits(S.spareItems(items(), F.fuelKeep(items())), FUEL)) >= need, `${need} fers, ${before}`);
      n++;
    }
  assert.ok(n > 1000, `${n} poches`);
});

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
  assert.strictEqual(R({ dist: 20, dy: 2, workDist: 1, workDy: 0, home: true }), 'warp_work', 'la maison est devant les fours : cinq secondes');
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

// 24/12, huit parties : 61 corvées de charbon, de bois et de pierre pendant la cuisson, 21 utiles.
test('nearNeeds : cinq fours au plus, jamais plus de trois charbons à aller chercher', () => {
  const need = (bag, o) => F.nearNeeds({ items: Object.entries({ crafting_table: 1, stick: 4, torch: 8, ...bag }).map(([name, count]) => ({ name, count })), ovens: 5, keep: 4, ...o });
  for (const iron of [8, 12, 15, 16, 24]) {
    assert.ok(need({}, { iron }).coal <= 3, `${iron} fers`);
    assert.strictEqual(need({ coal: 3 }, { iron }).coal, 0, `${iron} fers, trois charbons en poche`);
  }
  const base = { seen: { coal: true, site: true }, hasPick: true, ironWanted: true, need: {} };
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 3 }).kind, 'site', 'trois charbons : il part à la grappe, comme avant');
  assert.strictEqual(need({ coal: 3 }, { iron: 15 }).stone, 0, 'les cinq fours sont là');
  assert.strictEqual(need({ coal: 3 }, { iron: 15, ovens: 3 }).stone, 20, 'deux à tailler et la réserve du jour');
});

test('nearNeeds : assez de fours et de quoi les chauffer → rien à ramasser ; sinon juste ce qui manque', () => {
  const kit = { crafting_table: 1, stick: 4, torch: 8 };
  const need = (bag, o) => F.nearNeeds({ items: Object.entries({ ...kit, ...bag }).map(([name, count]) => ({ name, count })), ovens: 3, iron: 16, keep: 4, ...o });
  assert.deepStrictEqual(need({ coal: 3, cobblestone: 12 }), { coal: 0, wood: 0, stone: 0 }, 'trois fours et la pierre du quatrième');
  assert.deepStrictEqual(need({ coal: 3 }, { iron: 6 }), { coal: 0, wood: 0, stone: 0 }, '14 corvées de pierre sur 19 : les trois fours étaient là');
  assert.strictEqual(need({ coal: 3, cobblestone: 2 }, { ovens: 1 }).stone, 26, 'carteE7/NethBot1 3,45 : un four, trois à tailler et la réserve');
  assert.strictEqual(need({ coal: 3, cobblestone: 2 }, { ovens: 1, keep: 16 }).stone, 38, 'au fond : la réserve anti-lave');
  assert.strictEqual(need({ coal: 3, furnace: 3 }, { ovens: 1 }).stone, 0, 'trois autres en poche');
  assert.strictEqual(need({ coal: 3 }, { ovens: 1, iron: 2 }).stone, 0, 'deux fers : un four suffit (trois se partagent depuis le 24/12)');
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

// 24/12, huit parties : 78 lots, 137 s d'attente par bot. L'aller se paie dans les deux cas : c'est le retour au four qui décide.
const OVEN = { pos: { x: 0, y: 100, z: 0 } };
const HOME = { x: 1, y: 100, z: 1 };
test('homeHelps : la maison devant le four, et le bot à plus de 17 blocs d elle', () => {
  const H = (from, home) => F.homeHelps(OVEN, from, home);
  assert.strictEqual(H({ x: 30, y: 95, z: 0 }, HOME), true);
  assert.strictEqual(H({ x: 12, y: 100, z: 0 }, HOME), false, 'si près, la marche va aussi vite, et le saut ne se voit pas');
  assert.strictEqual(H({ x: 3, y: 60, z: 0 }, HOME), true, '40 blocs plus bas');
  assert.strictEqual(H({ x: 30, y: 95, z: 0 }, { x: 14, y: 100, z: 0 }), false, 'la maison n est pas devant le four');
  assert.strictEqual(H({ x: 30, y: 95, z: 0 }, { x: 1, y: 86, z: 1 }), false, 'quatorze blocs dessous : dans la roche (rdvp1)');
  assert.strictEqual(H({ x: 30, y: 95, z: 0 }, { x: 1, y: null, z: 1 }), false);
  assert.strictEqual(H({ x: 30, y: 95, z: 0 }, null), false);
});
test('sideTrip : il part quand le retour coûte moins que 0,7 fois ce qui reste à cuire, colline ou grotte', () => {
  const at = (o) => F.sideTrip({ job: OVEN, from: OVEN.pos, site: { kind: 'hill', count: 8, x: 17, y: 110, z: 0 }, est: 12, left: 50, need: 24, ...o });
  const go = at({});
  assert.strictEqual(go.go, true);
  assert.strictEqual(go.back, 12, 'le chemin de l aller, ouvert');
  assert.strictEqual(Math.round(at({ est: 30 }).back), 16, '17 blocs à plat et 10 plus haut : l aller creusait');
  assert.strictEqual(Math.round(at({ from: { x: -10, y: 100, z: 0 } }).back), 16, 'parti d une corvée, dix blocs de l autre côté');
  assert.strictEqual(go.until, 98, 'la grappe finie au plus tard, et une minute de plus que la cuisson pour les lingots');
  assert.strictEqual(at({ left: 16 }).why, 'back', 'le retour mangerait la cuisson');
  assert.strictEqual(at({ left: 18 }).go, true);
  assert.strictEqual(at({ est: null }).why, 'no_route', 'jamais sur un trajet deviné');
  assert.strictEqual(at({ est: 65 }).why, 'late');
  const deep = { kind: 'cave', count: 4, x: 20, y: 75, z: 0 };
  assert.strictEqual(at({ site: deep, est: 22, left: 30 }).why, 'back', 'à pied : 22 s');
  const home = at({ site: deep, est: 22, left: 30, home: HOME });
  assert.deepStrictEqual([home.go, home.back], [true, 5], 'la maison est au four');
  assert.strictEqual(at({ site: { kind: 'cave', count: 1, x: 4, y: 98, z: 0 }, est: 4, left: 20 }).go, true, 'un seul minerai, à cinq secondes : 8 des 17 grappes laissées en avaient un ou deux');
  assert.strictEqual(at({ site: { kind: 'hill', count: 8, x: 40, y: 80, z: 0 }, est: 20, home: HOME }).why, 'far');
  assert.strictEqual(at({ site: { kind: 'hill', count: 20, x: 17, y: 110, z: 0 }, est: 30, left: 30, need: 24 }).why, 'late');
  assert.strictEqual(at({ site: { kind: 'hill', count: 20, x: 17, y: 110, z: 0 }, est: 30, left: 30, need: 6 }).go, true, 'six fers lui suffisent');
});
test('sideTrip : des lingots attendus (première pièce, armure finie) → revenu quand c est cuit, quitte à laisser du minerai', () => {
  const at = (o) => F.sideTrip({ job: OVEN, from: OVEN.pos, site: { kind: 'hill', count: 9, x: 12, y: 100, z: 0 }, est: 8, left: 40, hold: true, ...o });
  const go = at({});
  assert.strictEqual(go.go, true);
  assert.ok(go.until + go.back <= 40, `il quitte la grappe à ${go.until} s, le retour en prend ${go.back}`);
  assert.strictEqual(at({ left: 20 }).why, 'late', '8 s pour y aller, 8 pour revenir : pas trois fers dans ce qui reste');
  assert.strictEqual(at({ left: 20, hold: false }).go, true);
  assert.strictEqual(at({ est: 30 }).why, 'late');
});
// 24/12, douze parties : 29 refus pour des lingots attendus, 24 s debout chacun, et 21 fois il part ensuite à la même grappe.
test('sideTrip : la première pièce peut attendre un peu, jamais plus de vingt secondes ni que ce qui reste à cuire', () => {
  const at = (o, n = 7) => F.sideTrip({ job: OVEN, from: OVEN.pos, home: HOME, site: { kind: 'hill', count: n, x: 21, y: 98, z: 18 }, est: 36, left: 38, need: 18, hold: true, late: 20, ...o });
  const go = (o, n) => { const r = at(o, n); return [r.go, r.back, Math.round(r.late), r.why]; };
  assert.deepStrictEqual(go({}), [true, 5, 17, undefined], 'carteC26/NethBot3 3,72 : sept fers à 36 s');
  assert.ok(at({}).until >= 36 + 14 + 8, 'mountainMine ne change plus de minerai dans les huit dernières secondes : il finit la grappe');
  assert.ok(at({}).until + 5 <= 38 + 20 + 8);
  assert.deepStrictEqual(go({ late: 0 }), [false, 5, 9, 'late'], 'le lot qui finit l armure, ou un don : à l heure, comme avant');
  assert.deepStrictEqual(go({ est: 20, left: 29 }, 4), [true, 5, 4, undefined], 'carteB27/NethBot2 2,05');
  assert.deepStrictEqual(go({ est: 27, left: 18 }, 2), [true, 5, 18, undefined], 'carteC26/NethBot1 2,92 : autant de retard que de cuisson');
  assert.deepStrictEqual(go({ est: 28, left: 14 }, 2), [false, 5, 23, 'late'], 'carteC26/NethBot1 2,99 : il perdrait plus qu il ne gagne');
  assert.deepStrictEqual(go({ est: 50, left: 28 }, 8), [false, 5, 43, 'late'], 'carteC28/NethBot1 2,93');
  // Une grande grappe : le plus gros tient dans les vingt secondes, il laisse le reste.
  const part = at({ est: 21, left: 20 }, 10);
  assert.deepStrictEqual([part.go, Math.round(part.late), part.until], [true, 20, 21 + 14 + 8], 'dixv8/NethBot1 2,03 : sept fers sur dix');
  assert.deepStrictEqual(go({ est: 27, left: 26 }, 13), [false, 5, 32, 'late'], 'sept sur treize : non');
  // Jamais plus difficile que sans ce droit au retard.
  for (const est of [2, 8, 15, 22]) for (const left of [20, 30, 45]) for (const n of [1, 5, 15, 30]) {
    if (at({ est, left, late: 0 }, n).go) assert.ok(at({ est, left }, n).go, `${n} fers à ${est} s, reste ${left}`);
  }
});
test('sideLate : valide, et une colline de jour ou le bouclier au bras ; les autres lots attendus restent à l heure', () => {
  const s = (o) => F.sideLate({ hold: 'first', hp: 20, kind: 'hill', night: false, shield: false, ...o });
  assert.strictEqual(s({}), 20);
  assert.strictEqual(s({ hp: 14 }), 20);
  assert.strictEqual(s({ hp: 13.5 }), 0, 'blessé');
  assert.strictEqual(s({ hold: 'last' }), 0);
  assert.strictEqual(s({ hold: null }), 0);
  assert.strictEqual(s({ kind: 'cave' }), 0, 'une grotte sans bouclier');
  assert.strictEqual(s({ kind: 'cave', shield: true }), 20);
  assert.strictEqual(s({ night: true }), 0);
});
// Neuf chantiers de colline partis sans trajet calculé : tous arrivés, en 32 à 77 s pour 18 à 49 blocs.
test('sideTrip : une colline sans trajet calculé, à moins de trente blocs, se compte au plus large', () => {
  const at = (o, site) => F.sideTrip({ job: { pos: { x: 84, y: 82, z: 30 } }, from: { x: 84, y: 82, z: 30 }, home: { x: 84, y: 82, z: 30 }, site: { kind: 'hill', count: 8, x: 78, y: 99, z: 43, ...site }, est: null, left: 60, need: 18, hold: true, late: 20, blind: true, ...o });
  const go = at({});
  assert.strictEqual(go.go, true);
  assert.ok(go.est >= 51 && go.est <= 60, `dixv9/NethBot1 : 51 s, dixv8/NethBot3 : 56 s ; ici ${go.est}`);
  assert.strictEqual(go.guess, true);
  assert.strictEqual(at({ left: 29 }).why, 'late', 'dixv9/NethBot1 1,89 : il serait revenu 43 s trop tard');
  assert.strictEqual(at({ blind: false }).why, 'no_route');
  assert.strictEqual(at({}, { x: 60 }).why, 'no_route', 'à 32 blocs');
  assert.strictEqual(at({ est: 20, left: 29 }).guess, undefined, 'un trajet calculé reste celui qui compte');
  // carteB29/NethBot3 7,18 : personne n'attend ces lingots, cinq fers à quatorze blocs.
  const b29 = F.sideTrip({ job: { pos: { x: 53, y: 84, z: 7 } }, from: { x: 53, y: 84, z: 7 }, site: { kind: 'hill', count: 5, x: 64, y: 93, z: 16 }, left: 38, need: 12, blind: true });
  assert.strictEqual(b29.go, true);
});
test('nearWorkPick : fer visible, puis la grappe d à côté ; à court de charbon, le charbon d abord', () => {
  const base = { seen: { site: true, coal: true, stone: true }, hasPick: true, ironWanted: true, coal: 5, tried: [] };
  assert.strictEqual(F.nearWorkPick(base).kind, 'site');
  assert.strictEqual(F.nearWorkPick({ ...base, seen: { ...base.seen, iron: true } }).kind, 'iron');
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 2 }).kind, 'coal', 'un charbon par four, trois fours');
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 2, rush: true }).kind, 'site', 'déjà en retard en partant (dixv8/NethBot1 2,03 : 18 s de charbon pour rien, et plus le temps d y aller)');
  assert.strictEqual(F.nearWorkPick({ ...base, coal: 1, seen: { site: true } }).kind, 'site');
  assert.strictEqual(F.nearWorkPick({ ...base, tried: ['site'] }).kind, 'coal');
  assert.strictEqual(F.nearWorkPick({ ...base, ironWanted: false }).kind, 'coal');
});

// 24/12, carteB21/NethBot1 : 61 s de percée vers un arbre à 28 blocs, la base et ses arbres à une commande de là.
test('fuelRoute : le combustible le plus vite en main, trajet compris', () => {
  assert.strictEqual(F.fuelRoute({ coal: null, wood: null, home: 3 }), 'home', 'aucun arbre à pied d ici');
  assert.strictEqual(F.fuelRoute({ coal: null, wood: null, home: undefined }), 'home', 'base trop loin pour être lue : elle a des arbres');
  assert.strictEqual(F.fuelRoute({ coal: null, wood: 6, home: 3 }), 'wood', '/home coûte cinq secondes');
  assert.strictEqual(F.fuelRoute({ coal: null, wood: 12, home: 3 }), 'home');
  assert.strictEqual(F.fuelRoute({ coal: 4, wood: 6, home: 3 }), 'coal');
  assert.strictEqual(F.fuelRoute({ coal: 9, wood: null, home: null }), 'coal', 'maison campée');
  assert.strictEqual(F.fuelRoute({ coal: null, wood: null, home: null }), null, 'rien de mesuré : comme avant');
});

test('nearestFuel : le plus proche des deux ; le charbon exige une pioche', () => {
  assert.strictEqual(F.nearestFuel({ coal: 8, wood: 20, hasPick: true }), 'coal');
  assert.strictEqual(F.nearestFuel({ coal: 30, wood: 10, hasPick: true }), 'wood');
  assert.strictEqual(F.nearestFuel({ coal: 3, wood: 10, hasPick: false }), 'wood');
  assert.strictEqual(F.nearestFuel({ coal: 3, wood: null, hasPick: true }), 'coal');
  assert.strictEqual(F.nearestFuel({ coal: null, wood: null, hasPick: true }), null);
});

// LE FER EN POCHE (24/12, 48 parties : 21 fois devant ses fours avec du fer brut, allumé après la récolte, 30 s perdues).
const NOW = 1_800_000_000_000;
const oven = (count, s, i = 0) => ({ pos: { x: i, y: 64, z: 0 }, count, end: NOW + s * 1000 });
const bagOf = (o) => Object.keys(o).map((name) => ({ name, count: o[name] }));
const pocket = (units, raw, bag, o) => F.pocketPlan(Object.assign({ units, raw, items: bagOf(bag), now: NOW, canCraft: true, keep: 4 }, o));
const sum = (p) => p.units.reduce((s, u) => s + u.count, 0);

test('pocketPlan : carteE16/NethBot1, treize fers au feu et douze en poche → des fours neufs maintenant', () => {
  const p = pocket([oven(7, 40), oven(6, 35, 1)], 12, { cobblestone: 32, coal: 5, crafting_table: 1 });
  assert.ok(p, 'un plan');
  assert.deepStrictEqual([p.count, sum(p)], [12, 12]);
  assert.ok(p.units.length >= 2 && p.units.length <= 3 && p.craft === p.units.length, JSON.stringify(p));
  assert.ok(p.later - p.ms >= 6000, JSON.stringify(p));
});

test('pocketPlan : carteB37/NethBot1, deux fers au feu, six en poche, trois fours en poche', () => {
  const p = pocket([oven(2, 20)], 6, { furnace: 3, coal: 8 }, { canCraft: false });
  assert.deepStrictEqual([p.count, p.units.length, p.craft], [6, 3, 0]);
});

test('pocketPlan : rien sans marge, sans assez de fer, sans four, ni au-delà de `max`', () => {
  const rich = { furnace: 3, coal: 9 };
  assert.strictEqual(pocket([oven(2, 8)], 12, rich), null, 'huit secondes restantes');
  assert.strictEqual(pocket([], 12, rich), null, 'rien ne cuit');
  assert.strictEqual(pocket([oven(8, 80)], 2, rich), null, 'deux fers, pas désœuvré');
  assert.ok(pocket([oven(8, 80)], 2, rich, { idle: true }), 'désœuvré, deux fers suffisent');
  assert.strictEqual(pocket([oven(8, 80)], 12, { coal: 9 }), null, 'ni four ni pierre');
  assert.strictEqual(pocket([oven(8, 80)], 12, { furnace: 3 }), null, 'ni feu');
  assert.strictEqual(pocket([oven(8, 80), oven(8, 80, 1)], 24, { furnace: 5, coal: 9 }, { max: 3 }).units.length, 1);
  assert.strictEqual(pocket([oven(8, 80)], 24, rich, { max: 1 }), null);
});

test('pocketPlan : fin proche et beaucoup de fer → une partie seulement ; si c est plus lent, rien', () => {
  const p = pocket([oven(3, 30)], 20, { furnace: 1, coal: 10 }, { canCraft: false });
  assert.ok(p && p.count > 0 && p.count < 20, JSON.stringify(p));
  assert.strictEqual(pocket([oven(2, 13)], 4, { furnace: 1, coal: 4 }, { canCraft: false, walkMs: 30000 }), null);
});

// carteB38/NethBot1 (24/12) : 35 s de chasse avec tout le fer brut en poche, puis trois fours et 33 s d'attente — 7,06 au lieu de 6,4.
test('lightFirst : dernière fournée → forger ; première pièce → allumer et chasser ; poche qui ne paie rien en fondant → rien', () => {
  const at = (ingots, raw, nextCost, missing, ironKeep = 0) => F.lightFirst({ ingots, raw, nextCost, missing, ironKeep });
  assert.strictEqual(at(1, 7, 8, 8), 'forge', 'B38 : tout le fer est là');
  assert.strictEqual(at(0, 5, 4, 24), 'light', 'des bottes payées, le reste à miner');
  assert.strictEqual(at(0, 3, 4, 24), null);
  assert.strictEqual(at(8, 0, 8, 8), null, 'déjà en lingots : rien à allumer');
  assert.strictEqual(at(1, 7, 8, 8, 8), null, 'le quota réservé ne paie pas');
  assert.strictEqual(at(0, 9, null, 0), null);
});
