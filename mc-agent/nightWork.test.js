'use strict';
const test = require('node:test');
const assert = require('node:assert');
const N = require('./nightWork');

test('nightWorkTargetY : 12 sous la surface, jamais plus bas que 44 (frontière du sous-sol)', () => {
  assert.strictEqual(N.nightWorkTargetY(70), 58);
  assert.strictEqual(N.nightWorkTargetY(64.7), 52);
  assert.strictEqual(N.nightWorkTargetY(50), 44);
  assert.strictEqual(N.nightWorkTargetY(100), 88);
});

test('nightWorkPlan : pioche en poche, sec, personne autour → descendre', () => {
  assert.deepStrictEqual(N.nightWorkPlan({ y: 70.2, hasPick: true }), { action: 'descend', targetY: 58, surfaceY: 70 });
});

test('nightWorkPlan : sans pioche, cartographe, bûcheron, eau, déjà tenté → l abri historique', () => {
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: false }).action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, isMapper: true }).action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, isLumberjack: true }).action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, inWater: true }).action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, triedThisNight: true }).action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ hasPick: true }).action, 'shelter', 'altitude inconnue');
  assert.strictEqual(N.nightWorkPlan().action, 'shelter');
  assert.strictEqual(N.nightWorkPlan({ y: 44.5, hasPick: true }).action, 'shelter', 'déjà sous la frontière : rien à descendre');
});

test('nightWorkPlan : hostile à ≤ 8 blocs → fuir d abord ; plus loin → descendre', () => {
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, hostileDist: 6 }).action, 'flee');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, hostileDist: 8 }).action, 'flee');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, hostileDist: 12 }).action, 'descend');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, hostileDist: null }).action, 'descend');
});

test('nightUnderground : y < 45 toujours ; descendu cette nuit et ≥ 8 sous la surface ; sinon non', () => {
  const st = { surfaceY: 70, night: 3, at: 1000 };
  assert.strictEqual(N.nightUnderground(null, { y: 40 }), true);
  assert.strictEqual(N.nightUnderground(null, { y: 58 }), false);
  assert.strictEqual(N.nightUnderground(st, { y: 58, night: 3, now: 2000 }), true);
  assert.strictEqual(N.nightUnderground(st, { y: 62, night: 3, now: 2000 }), true, 'pile 8 sous la surface');
  assert.strictEqual(N.nightUnderground(st, { y: 63, night: 3, now: 2000 }), false, 'remonté : surface');
  assert.strictEqual(N.nightUnderground(st, { y: 58, night: 4, now: 2000 }), false, 'autre nuit');
  assert.strictEqual(N.nightUnderground(st, { y: 58, night: 3, now: 1000 + N.NIGHT_WORK_TTL_MS + 1 }), false, 'état périmé');
  assert.strictEqual(N.nightUnderground(st, {}), false);
});

test('nightDeferGoal : seuls les buts de surface, sous terre, en lockdown', () => {
  assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground: true, skill: 'gatherLog' }), true);
  assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground: true, skill: 'huntCook' }), true);
  assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground: true, skill: 'ensureBed' }), true);
  assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground: true, skill: 'branchMine' }), false);
  assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground: false, skill: 'gatherLog' }), false);
  assert.strictEqual(N.nightDeferGoal({ lockdown: false, underground: true, skill: 'gatherLog' }), false);
});

test('nightSealCells : bouche la marche d où l on vient et le dessus de la tête, jamais sous les pieds', () => {
  // Escalier vers +x : marche précédente = (-1, 1) (pieds) et (-1, 2) (tête) depuis le bot en (0,0,0).
  const open = new Set(['-1,1,0', '-1,2,0', '0,1,0', '0,0,0', '0,-1,0']);
  const cells = N.nightSealCells({ x: 0.5, y: 0, z: 0.5 }, (c) => open.has(`${c.x},${c.y},${c.z}`));
  assert.deepStrictEqual(cells, [{ x: -1, y: 1, z: 0 }]);
  const all = N.nightSealCells({ x: 0, y: 0, z: 0 }, () => true);
  assert.strictEqual(all.length, 9);
  assert.ok(!all.some((c) => c.y < 0));
  assert.deepStrictEqual(N.nightSealCells(null, () => true), []);
});

// ─── CRAFTER DANS LE TROU (22/10) ───────────────────────────────────────────────────────────────
test('shelterCraftNext : 3 bûches, rien d autre → planches, puis table, bâtons, pioche en bois (une étape à la fois)', () => {
  assert.deepStrictEqual(N.shelterCraftNext([{ name: 'oak_log', count: 3 }], { cellMode: 'pit' }), { name: 'oak_planks', count: 3 });
  assert.deepStrictEqual(N.shelterCraftNext([{ name: 'oak_planks', count: 12 }], { cellMode: 'pit' }), { name: 'crafting_table', count: 1 });
  assert.deepStrictEqual(N.shelterCraftNext([{ name: 'oak_planks', count: 8 }, { name: 'crafting_table', count: 1 }], { cellMode: 'pit' }), { name: 'stick', count: 1 });
  assert.deepStrictEqual(N.shelterCraftNext([{ name: 'oak_planks', count: 6 }, { name: 'crafting_table', count: 1 }, { name: 'stick', count: 4 }], { cellMode: 'pit' }),
    { name: 'wooden_pickaxe', count: 1 });
});

test('shelterCraftNext : pas assez de bois pour aller jusqu à la pioche → rien (pas de craft inutile)', () => {
  assert.strictEqual(N.shelterCraftNext([{ name: 'oak_log', count: 1 }], { cellMode: 'pit' }), null);
  assert.strictEqual(N.shelterCraftNext([{ name: 'oak_planks', count: 8 }], { cellMode: 'pit' }), null);
  assert.strictEqual(N.shelterCraftNext([], { cellMode: 'pit' }), null);
  assert.strictEqual(N.shelterCraftNext(null), null);
});

test('shelterCraftNext : cellule MURÉE → aucune recette 3×3 (la table ne se pose pas dans un mur posé)', () => {
  assert.deepStrictEqual(N.shelterCraftNext([{ name: 'oak_log', count: 3 }], { cellMode: 'walled' }), null);
  const inv = [{ name: 'wooden_pickaxe', count: 1 }, { name: 'coal', count: 2 }, { name: 'stick', count: 4 }];
  assert.deepStrictEqual(N.shelterCraftNext(inv, { cellMode: 'walled' }), { name: 'torch', count: 1 }, 'torches = 2×2, permises');
});

test('shelterCraftNext : un craft raté cet abri n est pas retenté', () => {
  const inv = [{ name: 'oak_planks', count: 12 }];
  assert.strictEqual(N.shelterCraftNext(inv, { cellMode: 'pit', skip: new Set(['crafting_table']) }), null);
  assert.strictEqual(N.shelterCraftNext([{ name: 'oak_log', count: 3 }], { cellMode: 'pit', skip: ['oak_planks'] }), null);
});

test('shelterCraftNext : avec pioche en bois + cobble en poche → pioche pierre, épée, four, torches', () => {
  const base = [{ name: 'wooden_pickaxe', count: 1 }, { name: 'crafting_table', count: 1 }, { name: 'stick', count: 4 }];
  assert.deepStrictEqual(N.shelterCraftNext(base.concat([{ name: 'cobblestone', count: 3 }]), { cellMode: 'pit' }), { name: 'stone_pickaxe', count: 1 });
  const inv2 = [{ name: 'stone_pickaxe', count: 1 }, { name: 'crafting_table', count: 1 }, { name: 'stick', count: 2 }, { name: 'cobblestone', count: 10 }];
  assert.deepStrictEqual(N.shelterCraftNext(inv2, { cellMode: 'pit' }), { name: 'stone_sword', count: 1 });
  const inv3 = inv2.concat([{ name: 'stone_sword', count: 1 }]);
  assert.deepStrictEqual(N.shelterCraftNext(inv3, { cellMode: 'pit' }), { name: 'furnace', count: 1 });
  // rien en poche qui serve : null → l'appelant passe à la descente
  assert.strictEqual(N.shelterCraftNext([{ name: 'stone_pickaxe', count: 1 }], { cellMode: 'pit' }), null);
  // bâtons manquants mais planches : bâtons d'abord
  const inv4 = [{ name: 'wooden_pickaxe', count: 1 }, { name: 'crafting_table', count: 1 }, { name: 'oak_planks', count: 2 }, { name: 'cobblestone', count: 3 }];
  assert.deepStrictEqual(N.shelterCraftNext(inv4, { cellMode: 'pit' }), { name: 'stick', count: 1 });
});

test('nightWorkPlan fromShelter : surface relevée au-dessus du puits, hostiles ignorés, cellule murée refusée', () => {
  // fond du puits à 67, surface 70 → cible 58 (12 sous la SURFACE, pas sous le fond)
  assert.deepStrictEqual(N.nightWorkPlan({ y: 67, hasPick: true, fromShelter: true, cellMode: 'pit', surfaceY: 70, hostileDist: 2 }),
    { action: 'descend', targetY: 58, surfaceY: 70 });
  assert.strictEqual(N.nightWorkPlan({ y: 67, hasPick: true, fromShelter: true, cellMode: 'walled', surfaceY: 70 }).why, 'walled');
  const walled = (d) => N.nightWorkPlan({ y: 67, hasPick: true, fromShelter: true, cellMode: 'walled', surfaceY: 70, hostileDist: d }).action;
  assert.deepStrictEqual([walled(null), walled(17), walled(16), walled(3)], ['descend', 'descend', 'shelter', 'shelter']);
  assert.strictEqual(N.nightWorkPlan({ y: 67, hasPick: false, fromShelter: true, cellMode: 'pit', surfaceY: 70 }).action, 'shelter');
  // 26/10 : depuis le puits, seule une descente DEPUIS LE PUITS déjà tentée cette nuit l'interdit
  assert.strictEqual(N.nightWorkPlan({ y: 67, hasPick: true, fromShelter: true, cellMode: 'pit', surfaceY: 70, triedFromShelter: true }).action, 'shelter');
  // sans fromShelter, le comportement historique (fuite) est intact
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, hostileDist: 2 }).action, 'flee');
});

// ─── SOUS TERRE, LA NUIT NE CHANGE RIEN (Massii 24/10 : « les bots sous terre n'ont pas besoin de se murer
// pendant la nuit, de toute façon les mobs spawnent même de jour dans les cavernes ») ────────────────────
test('nightUnderground : y < 50 SOUS ROCHE (pas de ciel) = sous terre ; à ciel ouvert y 46-49 = surface', () => {
  assert.strictEqual(N.nightUnderground(null, { y: 47, covered: true }), true);
  assert.strictEqual(N.nightUnderground(null, { y: 47, covered: false }), false);
  assert.strictEqual(N.nightUnderground(null, { y: 52, covered: true }), false, 'au-dessus de 50 : la règle historique');
  assert.strictEqual(N.nightUnderground(null, { y: -54 }), true);
});

test('mineur à y -54 la NUIT, nu : aucun abri, le minage continue (abri, planner, report de but)', () => {
  const { shouldShelter } = require('./skills/shelter');
  const { nightPlannerStep } = require('./caution');
  const underground = N.nightUnderground(null, { y: -54, covered: true });
  assert.deepStrictEqual(shouldShelter({ night: true, lightLevel: 0, naked: true, lowHp: false, hostilesNear: true, proactive: true, underground }),
    { shelter: false, reason: 'underground' });
  for (const skill of ['branchMine', 'caveHunt', 'descendDiagonal', 'craft', 'smeltIron']) {
    assert.strictEqual(nightPlannerStep({ lockdown: true, y: -54, skill, underground }), 'run', skill);
    assert.strictEqual(N.nightDeferGoal({ lockdown: true, underground, skill }), false, skill);
  }
  // Les trajets de SURFACE restent prudents la nuit (bois, chasse).
  assert.strictEqual(nightPlannerStep({ lockdown: true, y: -54, skill: 'gatherLog', underground }), 'wait');
});

// ─── CHRONO ZÉRO → ARMURE, itération 4 (26/10) ─────────────────────────────────────────────────────
// Mesure : 3 nuits sur 9 passées entières au fond d'un puits (8,7 / 8,4 / 3,4 min) après UNE descente de
// surface ratée (no_progress, water_ahead, dig_failed — échecs POSITIONNELS) : `triedThisNight` interdisait
// aussi la descente depuis le fond du puits, 3 blocs plus bas, point de départ neuf. Une tentative de
// chaque sorte par nuit : jamais de boucle.
test('nightWorkPlan : une descente de surface ratée n interdit pas la descente depuis le puits (une chacune)', () => {
  const pit = { y: 67, hasPick: true, fromShelter: true, cellMode: 'pit', surfaceY: 70 };
  assert.strictEqual(N.nightWorkPlan(Object.assign({}, pit, { triedThisNight: true })).action, 'descend');
  assert.strictEqual(N.nightWorkPlan(Object.assign({}, pit, { triedFromShelter: true })).why, 'tried');
  assert.strictEqual(N.nightWorkPlan(Object.assign({}, pit, { triedThisNight: true, triedFromShelter: true })).why, 'tried');
  // en surface, seule la tentative de surface compte
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, triedThisNight: true }).why, 'tried');
  assert.strictEqual(N.nightWorkPlan({ y: 70, hasPick: true, triedFromShelter: true }).action, 'descend');
});

// Mesure : NethBot3 descend à 85 (surface 97) à la tombée de la nuit, puis `iron_cave` le renvoie vers une
// grappe à y 100 → il sort de sa poche, se retrouve en surface, et attend l'aube 8,4 min. Une grappe
// au-dessus de la poche est un but de SURFACE la nuit.
test('nightDeferGoal : caveIron différé la nuit sous terre quand la grappe est au-dessus de la poche', () => {
  const base = { lockdown: true, underground: true, skill: 'caveIron', y: 85 };
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 100 })), true);
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 85 + N.NIGHT_POCKET_CLIMB })), false, 'à hauteur : on y va en creusant');
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 60 })), false, 'plus bas : sous terre');
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: null })), false, 'cible inconnue : rien de changé');
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 100, underground: false })), false);
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 100, lockdown: false })), false);
  assert.strictEqual(N.nightDeferGoal(Object.assign({}, base, { targetY: 100, y: null })), false);
});

// ─── PLUSIEURS DESCENTES PAR NUIT (22/12) ─────────────────────────────────────────────────────────
test('nightTryNote / nightTried : 4 descentes par nuit, espacées de 40 s, remises à zéro la nuit suivante', () => {
  let st = null;
  assert.strictEqual(N.nightTried(st, 7, 1000), false);
  for (let i = 0; i < N.NIGHT_TRY_MAX; i++) {
    const t = 1000 + i * N.NIGHT_TRY_GAP_MS;
    assert.strictEqual(N.nightTried(st, 7, t), false, 'essai ' + (i + 1));
    st = N.nightTryNote(st, 7, t);
    assert.strictEqual(N.nightTried(st, 7, t + 1000), true, 'trop tôt');
  }
  assert.strictEqual(st.n, 4);
  assert.strictEqual(N.nightTried(st, 7, 1000 + 60 * 60000), true, 'épuisé pour cette nuit');
  assert.strictEqual(N.nightTried(st, 8, 1000 + 60 * 60000), false, 'nuit suivante');
  assert.strictEqual(N.nightTryNote(st, 8, 5).n, 1);
  assert.strictEqual(N.nightTried(st, null, 5000), false, 'nuit inconnue : jamais « tenté », comme avant');
});

// ─── LA NUIT À L'ABRI SERT (23/12) ─────────────────────────────────────────────────────────────────
test('shelterCraftNext full : du bois mais pas de table en poche → la table d abord, puis le four', () => {
  const base = [{ name: 'stone_pickaxe', count: 1 }, { name: 'stone_sword', count: 1 }, { name: 'stick', count: 4 }, { name: 'cobblestone', count: 9 }];
  const next = (extra, full) => N.shelterCraftNext(base.concat(extra), { cellMode: 'pit', full });
  assert.strictEqual(next([{ name: 'oak_log', count: 1 }], false), null, 'sans `full` : comme avant');
  assert.deepStrictEqual(next([{ name: 'oak_log', count: 1 }], true), { name: 'oak_planks', count: 1 });
  assert.deepStrictEqual(next([{ name: 'oak_planks', count: 4 }], true), { name: 'crafting_table', count: 1 });
  assert.deepStrictEqual(next([{ name: 'crafting_table', count: 1 }], true), { name: 'furnace', count: 1 });
  assert.strictEqual(next([], true), null);
});

test('shelterCraftNext full : une seule pioche de rechange, en gardant 8 pierres pour reboucher', () => {
  const next = (picks, cobble, full) => N.shelterCraftNext([{ name: 'stone_pickaxe', count: picks }, { name: 'stone_sword', count: 1 }, { name: 'furnace', count: 1 },
    { name: 'crafting_table', count: 1 }, { name: 'stick', count: 4 }, { name: 'cobblestone', count: cobble }], { cellMode: 'pit', full });
  assert.deepStrictEqual(next(1, 11, true), { name: 'stone_pickaxe', count: 1 });
  assert.strictEqual(next(2, 40, true), null);
  assert.strictEqual(next(1, 10, true), null);
  assert.strictEqual(next(1, 40, false), null, 'sans `full` : comme avant');
});

test('shelterLeaks : une niche aux parois pleines reste fermée ; ouverte derrière, ou le toit parti : à boucher', () => {
  const feet = { x: 0.5, y: 60, z: 0.5 };
  const niche = { x: 1, y: 60, z: 0 };
  const leaks = (cells, ...air) => N.shelterLeaks(cells, feet, (c) => !air.includes(`${c.x},${c.y},${c.z}`));
  assert.deepStrictEqual(leaks([niche], '0,60,0', '0,61,0', '1,60,0'), []);
  assert.deepStrictEqual(leaks([niche], '0,60,0', '0,61,0', '1,60,0', '2,60,0'), [niche], 'une grotte derrière');
  assert.deepStrictEqual(leaks([niche], '0,60,0', '0,61,0', '1,60,0', '1,59,0'), [niche], 'le vide dessous');
  assert.deepStrictEqual(leaks([{ x: 0, y: 62, z: 0 }], '0,62,0'), [{ x: 0, y: 62, z: 0 }]);
  assert.deepStrictEqual(leaks(null), []);
});

test('shelterSmeltCount : ce qui manque à l armure et à la pioche, jamais une poignée inutile', () => {
  const n = (raw, ingots, need, nextCost) => N.shelterSmeltCount({ raw, ingots, need, nextCost });
  assert.strictEqual(n(12, 0, 15, 7), 12, 'fin1/NethBot2');
  assert.strictEqual(n(30, 0, 24, 4), 12, 'par fournées : la première pièce tôt');
  assert.strictEqual(n(2, 2, 24, 4), 2, 'il ne manque que ça');
  assert.strictEqual(n(2, 0, 24, 4), 0);
  assert.strictEqual(n(9, 4, 4, 4), 0, 'assez de lingots : on forge');
  assert.strictEqual(n(9, 0, 0, null), 0);
  const late = (timeOfDay) => N.shelterSmeltCount({ raw: 12, ingots: 0, need: 24, nextCost: 4, timeOfDay });
  assert.deepStrictEqual([late(14000), late(22000), late(22500), late(23000)], [12, 5, 0, 0], 'rien qui cuirait encore à l aube');
});

test('nightRetryable : terrain ou bras interrompu → autre cap ; sans pioche, près de la base → non', () => {
  for (const r of ['no_progress', 'dig_failed', 'water_ahead', 'drop_ahead', 'lava_ahead']) assert.strictEqual(N.nightRetryable(r), true, r);
  for (const r of ['no_pickaxe', 'near_base', 'max_depth', undefined]) assert.strictEqual(N.nightRetryable(r), false, String(r));
});

test('shelterWaitWhy : on n attend que si les PV remontent, si un repas part ou si un équipier arrive', () => {
  const w = require('./nightWork').shelterWaitWhy;
  assert.strictEqual(w({ hp: 7.6, food: 14, points: 0 }), null, 'carteB3 : rien ne reviendra');
  assert.strictEqual(w({ hp: 7, food: 18, points: 0, stuckMs: 5000 }), 'regen');
  assert.strictEqual(w({ hp: 7, food: 20, points: 0, stuckMs: 30000 }), null, 'faim pleine mais plus un PV');
  assert.strictEqual(w({ hp: 7, food: 12, points: 6, waitedMs: 1000 }), 'eat');
  assert.strictEqual(w({ hp: 7, food: 12, points: 6, waitedMs: 60000 }), null, 'le repas ne part pas');
  assert.strictEqual(w({ hp: 7, food: 12, points: 0, donor: 'B', waitedMs: 44000 }), 'donor');
  assert.strictEqual(w({ hp: 7, food: 12, points: 0, donor: 'B', waitedMs: 45000 }), null);
  assert.strictEqual(w({ hp: 10.5, food: 3, points: 0 }), null);
  assert.strictEqual(w({}), 'unknown');
});

test('cellSealed : quatre côtés aux pieds et à la tête, plus le toit ; un trou ou une case illisible → non', () => {
  const holes = new Set();
  const solid = (c) => !holes.has([c.x, c.y, c.z].join());
  const at = { x: 0.6, y: 64, z: 0.4 };
  assert.strictEqual(require('./nightWork').cellSealed(at, solid), true);
  for (const h of ['0,66,0', '1,64,0', '0,65,-1']) { holes.clear(); holes.add(h); assert.strictEqual(require('./nightWork').cellSealed(at, solid), false, h); }
  assert.strictEqual(require('./nightWork').cellSealed(at, () => { throw new Error('monde'); }), false);
  assert.strictEqual(require('./nightWork').cellSealed(null, solid), false);
  // Un four ou une table repris laisse une niche : pleine tout autour, elle n'ouvre pas la case (donneur mourant, 23/12).
  const sealed = (open, air = () => true) => { holes.clear(); open.forEach((h) => holes.add(h)); return require('./nightWork').cellSealed(at, solid, air); };
  assert.strictEqual(sealed(['1,64,0']), true);
  assert.strictEqual(sealed(['1,64,0', '1,65,0']), true, 'deux niches superposées');
  assert.strictEqual(sealed(['1,64,0', '2,64,0']), false, 'elle donne dans une galerie');
  assert.strictEqual(sealed(['1,64,0'], () => false), false, 'eau, ou case illisible');
  assert.strictEqual(sealed(['0,66,0']), false, 'le toit, jamais');
});

test('nightOpenCraft : du bois, personne à 16 blocs, au sec, plus de 6 PV → la pioche ici même', () => {
  const { nightOpenCraft, shelterCraftNext } = require('./nightWork');
  const next = shelterCraftNext([{ name: 'oak_log', count: 7 }], { cellMode: 'pit' });
  const w = (o) => nightOpenCraft({ hasPick: false, next, hp: 20, threatDist: null, tries: 0, ...o });
  assert.deepStrictEqual(w({}), { go: true, why: 'ok' });
  assert.deepStrictEqual(w({ threatDist: 17 }), { go: true, why: 'ok' });
  for (const [o, why] of [[{ hasPick: true }, 'has_pick'], [{ next: null }, 'no_wood'], [{ threatDist: 16 }, 'threat'], [{ hp: 6 }, 'low_hp'],
    [{ hp: undefined }, 'low_hp'], [{ inWater: true }, 'place'], [{ underground: true }, 'place'], [{ tries: 3 }, 'tried']]) {
    assert.deepStrictEqual(w(o), { go: false, why }, why);
  }
});
