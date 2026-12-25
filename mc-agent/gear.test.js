'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { Y_OPT, TIER_FOR, listPicks, bestTier, cheapestPickFor, pickaxePlan, mostLackingType, smeltPlan, smeltReady } = require('./gear');

test('Y_OPT : bandes de spawn 1.18+ (diamant/redstone profond, or -16, lapis -12 dense, fer 16)', () => {
  assert.strictEqual(Y_OPT.diamond, -58);
  assert.strictEqual(Y_OPT.redstone, -58);
  assert.strictEqual(Y_OPT.lapis, -12);  // bande dense ~y0, à -12 (sous l'aquifère de surface) : dense+accessible ≫ -58 sec mais stérile
  assert.strictEqual(Y_OPT.gold, -16);   // pic de spawn réel (le fix #10 -54 a été REVERT : gold rare en deepslate)
  assert.strictEqual(Y_OPT.iron, 16);
});

test('listPicks/bestTier : tri par palier, -1 sans pioche', () => {
  const items = [{ name: 'iron_pickaxe', count: 1 }, { name: 'stone_pickaxe', count: 2 }, { name: 'bread', count: 5 }];
  const picks = listPicks(items);
  assert.deepStrictEqual(picks.map((p) => p.name), ['stone_pickaxe', 'iron_pickaxe']);
  assert.strictEqual(bestTier(items), 3);
  assert.strictEqual(bestTier([]), -1);
});

test('cheapestPickFor : ore → la meilleure ; surface → la pierre plutôt que le fer ; sac vide → null', () => {
  const items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'iron_pickaxe', count: 1 }];
  assert.strictEqual(cheapestPickFor(items, 'stone'), 'stone_pickaxe');
  assert.strictEqual(cheapestPickFor(items, 'deepslate_diamond_ore'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor(items, 'ancient_debris'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor([], 'stone'), null);
});

const bag = (...n) => n.map((k) => ({ name: k + '_pickaxe', count: 1 }));
// pioche de fer à `left` coups restants
const worn = (left) => ({ name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 250 - left });

test('cheapestPickFor : la pierre est gratuite et casse deux fois plus vite que le bois (carteB11/NethBot2 13,2)', () => {
  assert.strictEqual(cheapestPickFor(bag('wooden', 'stone'), 'stone'), 'stone_pickaxe');
  assert.strictEqual(cheapestPickFor(bag('wooden', 'golden', 'iron'), 'stone'), 'golden_pickaxe');
  assert.strictEqual(cheapestPickFor(bag('wooden'), 'stone'), 'wooden_pickaxe');
});

test('cheapestPickFor : sans pierre, le fer avant le bois (siteD14)', () => {
  assert.strictEqual(cheapestPickFor(bag('wooden', 'iron'), 'stone'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor(bag('wooden', 'iron'), 'deepslate'), 'iron_pickaxe');
});

test('cheapestPickFor : une pioche en diamant au sac sert à la roche', () => {
  const items = bag('wooden', 'stone', 'diamond');
  assert.strictEqual(cheapestPickFor(items, 'stone'), 'diamond_pickaxe');
  assert.strictEqual(cheapestPickFor(items, 'deepslate'), 'diamond_pickaxe');
  assert.strictEqual(cheapestPickFor(bag('stone', 'netherite'), 'stone'), 'netherite_pickaxe');
});

test('cheapestPickFor : ardoise → fer au-delà de la réserve pour les minerais', () => {
  const items = [...bag('stone'), worn(250)];
  assert.strictEqual(cheapestPickFor(items, 'deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor(items, 'cobbled_deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor(items, 'stone'), 'stone_pickaxe');
});

test('cheapestPickFor : fer usé → gardé pour les minerais, sauf s il n y a que lui', () => {
  assert.strictEqual(cheapestPickFor([...bag('stone'), worn(60)], 'deepslate'), 'stone_pickaxe');
  assert.strictEqual(cheapestPickFor([...bag('stone'), worn(61)], 'deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor([...bag('stone'), worn(40), worn(40)], 'deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor([worn(10)], 'deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor([...bag('stone'), worn(10)], 'deepslate_diamond_ore'), 'iron_pickaxe');
});

test('cheapestPickFor : durabilité absente → comptée neuve', () => {
  const items = [...bag('stone'), { name: 'iron_pickaxe', count: 1, maxDurability: 250 }];
  assert.strictEqual(cheapestPickFor(items, 'deepslate'), 'iron_pickaxe');
  assert.strictEqual(cheapestPickFor(bag('stone', 'iron'), 'deepslate'), 'iron_pickaxe');
});

// 25/12, huit parties longues : 21 pioches en fer finies dans la roche, la dernière en pierre jamais refaite ; 3,9 min sans diamant à chaque fois.
const { needsStonePick, ironUsesLeft, installPickRule } = require('./gear');

test('needsStonePick : il ne reste que du fer, et 60 coups ou moins en tout', () => {
  for (const [left, want] of [[250, false], [61, false], [60, true], [0, true]]) assert.strictEqual(needsStonePick([worn(left)]), want, `${left} coups`);
  assert.deepStrictEqual([ironUsesLeft([worn(30), worn(31)]), needsStonePick([worn(30), worn(31)])], [61, false], 'deux pioches en fer : leurs coups s additionnent');
  assert.strictEqual(needsStonePick([worn(30), worn(30)]), true);
  assert.strictEqual(needsStonePick([worn(20), ...bag('wooden')]), true, 'le bois ne compte pas');
  for (const k of ['stone', 'golden', 'diamond', 'netherite']) assert.strictEqual(needsStonePick([worn(20), ...bag(k)]), false, k);
  for (const none of [[], null, undefined, [null]]) assert.strictEqual(needsStonePick(none), true, 'aucune pioche');
});

test('installPickRule : posée une seule fois, et le sac n est relu que si la bibliothèque répond du fer', () => {
  const items = [worn(250), ...bag('stone'), { name: 'iron_axe', count: 1 }];
  let reads = 0, asked = 0, answer = items[0];
  const bot = { inventory: { items: () => { reads++; return items; } } };
  assert.strictEqual(installPickRule(bot), false, 'pathfinder pas encore injecté');
  bot.pathfinder = { bestHarvestTool: () => { asked++; return answer; } };
  assert.deepStrictEqual([installPickRule(bot), installPickRule(bot)], [true, false]);
  assert.strictEqual(bot.pathfinder.bestHarvestTool({ name: 'stone' }), items[1]);
  assert.deepStrictEqual([asked, reads], [1, 1]);
  for (answer of [items[1], items[2], null]) assert.strictEqual(bot.pathfinder.bestHarvestTool({ name: 'stone' }), answer);
  assert.deepStrictEqual([asked, reads], [4, 1]);
});

test('pickaxePlan : tier 3 manquant + lingots → craft iron_pickaxe', () => {
  const items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'iron_ingot', count: 5 }, { name: 'stick', count: 8 }];
  const plan = pickaxePlan(items, ['diamond', 'iron']);
  assert.deepStrictEqual(plan, { craft: 'iron_pickaxe', why: 'tier3_needed' });
});

test('pickaxePlan : aucune pioche + cobble → craft stone_pickaxe ; sinon needs', () => {
  assert.deepStrictEqual(
    pickaxePlan([{ name: 'cobblestone', count: 10 }, { name: 'stick', count: 4 }], ['iron']),
    { craft: 'stone_pickaxe', why: 'no_pick' });
  assert.deepStrictEqual(pickaxePlan([], ['iron']), { ok: false, needs: 'cobble_or_sticks' });
});

test('pickaxePlan : pioche d\'avance (≥2 stone picks) pour le tunnel', () => {
  const items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'iron_pickaxe', count: 1 },
    { name: 'cobblestone', count: 30 }, { name: 'stick', count: 10 }];
  assert.deepStrictEqual(pickaxePlan(items, ['lapis']), { craft: 'stone_pickaxe', why: 'spare' });
  // déjà 2 stone picks → ok
  const items2 = [...items, { name: 'stone_pickaxe', count: 1 }];
  assert.deepStrictEqual(pickaxePlan(items2, ['lapis']), { ok: true });
});

test('mostLackingType : déficit RELATIF max (l\'or 0/15 bat le fer 32/64)', () => {
  const p = {
    diamond: { have: 15, target: 15 },
    gold: { have: 0, target: 15 },
    iron: { have: 32, target: 64 },
  };
  assert.strictEqual(mostLackingType(p), 'gold');
  assert.strictEqual(mostLackingType({ a: { have: 5, target: 5 } }), null);
  assert.strictEqual(mostLackingType({}), null);
});

test('TIER_FOR : diamant/or/redstone exigent fer (3), lapis/fer pierre (2)', () => {
  assert.strictEqual(TIER_FOR.diamond, 3);
  assert.strictEqual(TIER_FOR.gold, 3);
  assert.strictEqual(TIER_FOR.redstone, 3);
  assert.strictEqual(TIER_FOR.lapis, 2);
  assert.strictEqual(TIER_FOR.iron, 2);
});

test('pickaxePlan : raw_iron (sans lingots) suffit — la fonte est faite par le caller', () => {
  const items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'raw_iron', count: 30 }, { name: 'stick', count: 8 }];
  assert.deepStrictEqual(pickaxePlan(items, ['diamond']), { craft: 'iron_pickaxe', why: 'tier3_needed' });
});

const { armorPlan } = require('./gear');

test('armorPlan : bottes d\'abord (moins chères), respecte ironKeep', () => {
  // 6 lingots, ironKeep 0 → bottes (4) puis casque (5)
  assert.deepStrictEqual(armorPlan([{ name: 'iron_ingot', count: 6 }]).craft, 'iron_boots');
  // ironKeep 4 → spendable 2 → rien
  assert.strictEqual(armorPlan([{ name: 'iron_ingot', count: 6 }], { ironKeep: 4 }), null);
});

test('armorPlan : saute les pièces déjà portées/possédées', () => {
  const items = [{ name: 'iron_ingot', count: 20 }, { name: 'iron_boots', count: 1 }];
  // boots en poche → planifie le casque
  assert.strictEqual(armorPlan(items).craft, 'iron_helmet');
  // boots portées (have) → idem
  assert.strictEqual(armorPlan([{ name: 'iron_ingot', count: 20 }], { have: ['iron_boots'] }).craft, 'iron_helmet');
});

test('armorPlan : set complet possédé → null', () => {
  assert.strictEqual(armorPlan([{ name: 'iron_ingot', count: 30 }],
    { have: ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate'] }), null);
});

const { isMinimallyArmored } = require('./gear');

test('isMinimallyArmored : bottes + casque + bouclier (array)', () => {
  assert.strictEqual(isMinimallyArmored(['iron_boots', 'iron_helmet'], true), true);
  assert.strictEqual(isMinimallyArmored(['iron_boots', 'iron_helmet'], false), false);
  assert.strictEqual(isMinimallyArmored(['iron_boots'], true), false);          // pas de casque
  assert.strictEqual(isMinimallyArmored(['iron_helmet'], true), false);         // pas de bottes
});

test('isMinimallyArmored : accepte un Set + tout palier d\'armure', () => {
  assert.strictEqual(isMinimallyArmored(new Set(['iron_boots', 'iron_helmet']), true), true);
  assert.strictEqual(isMinimallyArmored(new Set(['iron_boots']), true), false);
  // n'importe quel palier compte (diamant)
  assert.strictEqual(isMinimallyArmored(['diamond_boots', 'diamond_helmet'], true), true);
});

// ─── Fonte OPPORTUNISTE (piste n°1 rapport water-wall) : la convergence fer+fuel+four n'arrivait
// jamais au but smeltIron de la chaîne (mort/reboucle avant) → décision PURE appelée par un timer.

test('smeltPlan : fer+fuel+four réunis → go avec count borné', () => {
  const items = [
    { name: 'raw_iron', count: 9 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 4 },
  ];
  const p = smeltPlan(items);
  assert.strictEqual(p.go, true);
  assert.strictEqual(p.count, 8);          // passe bornée à 8 (≈80 s de four)
});

test('smeltPlan : planches et bûches comptent comme fuel (leçon Bot2 : bois+four+fer sans décision)', () => {
  const withPlanks = [
    { name: 'raw_iron', count: 3 }, { name: 'furnace', count: 1 }, { name: 'oak_planks', count: 2 },
  ];
  assert.strictEqual(smeltPlan(withPlanks).go, true);
  const withLogs = [
    { name: 'raw_iron', count: 3 }, { name: 'furnace', count: 1 }, { name: 'birch_log', count: 1 },
  ];
  assert.strictEqual(smeltPlan(withLogs).go, true);
});

test('smeltPlan : pas assez de fer / pas de four / pas de fuel → no-go', () => {
  // 2 bruts = sous le seuil SEULEMENT une fois amorcé (≥1 lingot en poche) — cf. le seuil
  // adaptatif du 25/07 : sans aucun lingot, 1 brut suffit et c'est voulu.
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 2 }, { name: 'furnace', count: 1 },
    { name: 'coal', count: 1 }, { name: 'iron_ingot', count: 1 }]).go, false);
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 5 }, { name: 'coal', count: 1 }]).go, false);
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 5 }, { name: 'furnace', count: 1 }]).go, false);
  assert.strictEqual(smeltPlan([]).go, false);
});

test('smeltPlan : déjà assez de lingots (≥24 = armure complète) → no-go (rien à gagner)', () => {
  const items = [
    { name: 'raw_iron', count: 9 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 4 },
    { name: 'iron_ingot', count: 24 },
  ];
  assert.strictEqual(smeltPlan(items).go, false);
  assert.strictEqual(smeltPlan(items, { maxIngots: 30 }).go, true);   // seuil injectable
});

test('smeltPlan : count ne dépasse jamais le raw disponible', () => {
  const p = smeltPlan([{ name: 'raw_iron', count: 4 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 2 }]);
  assert.strictEqual(p.count, 4);
});

// smeltReady : la fonte opportuniste ratait la POSE du four en surface mouillée/mouvante (vécu live
// NethBot3 : opportunistic_smelt ok:false + armor_smelt no_furnace) → ne fondre que sur sol stable.
test('smeltReady : au sol + sec + immobile → true', () => {
  assert.strictEqual(smeltReady({ onGround: true, inWater: false, moving: false }), true);
});
test('smeltReady : en eau / en l\'air / en plein pathfinding → false', () => {
  assert.strictEqual(smeltReady({ onGround: true, inWater: true, moving: false }), false);
  assert.strictEqual(smeltReady({ onGround: false, inWater: false, moving: false }), false);
  assert.strictEqual(smeltReady({ onGround: true, inWater: false, moving: true }), false);
  assert.strictEqual(smeltReady({}), false);
});

// ─── Fonte d'AMORÇAGE (décision Massii 25/07, run world_ax4) ──────────────────
// Constat live : les 3 ouvriers atteignent le branch-mine Y16 de façon fiable mais meurent avant
// d'avoir accumulé 3 minerais bruts → 0 fonte, 0 lingot sur TOUT le run (4e run d'affilée).
// Tant qu'aucun lingot n'est banké, on fond dès le PREMIER minerai : ce lingot débloque le
// bouclier et représente un progrès que la mort ne peut plus annuler. Une fois amorcé, on
// revient au lot de 3 (fondre immobilise ~10 s, précieux sous terre).
test('fonte d\'amorçage : 1 seul minerai suffit quand on n\'a AUCUN lingot', () => {
  const p = smeltPlan([{ name: 'raw_iron', count: 1 }, { name: 'furnace', count: 1 }, { name: 'oak_planks', count: 8 }]);
  assert.strictEqual(p.go, true);
  assert.strictEqual(p.count, 1);
});

test('fonte d\'amorçage : 2 minerais passent aussi', () => {
  const p = smeltPlan([{ name: 'raw_iron', count: 2 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 1 }]);
  assert.strictEqual(p.go, true);
});

test('une fois AMORCÉ (≥1 lingot), on repasse au lot de 3', () => {
  const base = [{ name: 'furnace', count: 1 }, { name: 'oak_planks', count: 8 }, { name: 'iron_ingot', count: 1 }];
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 2 }, ...base]).go, false);
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 3 }, ...base]).go, true);
});

test('amorçage : sans four ou sans combustible, toujours non (rien ne change)', () => {
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 1 }, { name: 'oak_planks', count: 8 }]).why, 'furnace');
  assert.strictEqual(smeltPlan([{ name: 'raw_iron', count: 1 }, { name: 'furnace', count: 1 }]).why, 'fuel');
});

test('minRaw explicite reste prioritaire (appelants existants intacts)', () => {
  const items = [{ name: 'raw_iron', count: 1 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 1 }];
  assert.strictEqual(smeltPlan(items, { minRaw: 3 }).go, false);
});

// ─── USURE (analyse jeu humain 26/07 ; cause probable de la perte de T1) ─────
// Vécu : un bot portait 3 pièces d'armure + bouclier, puis tout a disparu. Une armure de fer
// s'USE et casse — et le bot n'avait AUCUNE notion de durabilité : il la portait jusqu'à la
// rupture, sans jamais anticiper. Un joueur remplace sa pièce AVANT qu'elle ne casse.
const { wearRatio, isNearlyBroken, WEAR_REPLACE } = require('./gear');

test('wearRatio : neuf = 0, à moitié usé = 0.5, mort = 1', () => {
  assert.strictEqual(wearRatio({ maxDurability: 100, durabilityUsed: 0 }), 0);
  assert.strictEqual(wearRatio({ maxDurability: 100, durabilityUsed: 50 }), 0.5);
  assert.strictEqual(wearRatio({ maxDurability: 100, durabilityUsed: 100 }), 1);
});

test('wearRatio : objet sans durabilité (lingot, bloc) → 0, jamais NaN', () => {
  assert.strictEqual(wearRatio({ name: 'iron_ingot' }), 0);
  assert.strictEqual(wearRatio(null), 0);
  assert.strictEqual(wearRatio({ maxDurability: 0, durabilityUsed: 0 }), 0);
});

test('isNearlyBroken : au-delà du seuil → à remplacer', () => {
  const casque = (used) => ({ name: 'iron_helmet', maxDurability: 165, durabilityUsed: used });
  assert.strictEqual(isNearlyBroken(casque(0)), false);
  assert.strictEqual(isNearlyBroken(casque(100)), false);
  assert.strictEqual(isNearlyBroken(casque(Math.ceil(165 * WEAR_REPLACE) + 1)), true);
  assert.strictEqual(isNearlyBroken(casque(164)), true, 'à un coup de la casse');
});

test('isNearlyBroken : seuil surchargeable + entrées bancales', () => {
  assert.strictEqual(isNearlyBroken({ maxDurability: 100, durabilityUsed: 50 }, 0.4), true);
  assert.strictEqual(isNearlyBroken(null), false);
  assert.strictEqual(isNearlyBroken({ name: 'diamond' }), false, 'sans durabilité → jamais cassé');
});

// ─── PLUS DE PIOCHE : ne re-crafter QUE si la matière est EN POCHE (18/08) ──────────────────────
// Mesuré en live : `pickaxe_missing` ~300/h. Le watchdog (index.js, toutes les 20 s) lançait
// craftSmart stone puis wooden SANS regarder la poche ; chaque appel passait par withCraftingTable
// → pathfinder.goto vers une table jusqu'à 30 s — ce qui annulait le but pathfinder du planner
// (explore/gather), la même classe de bug que la migration. Sans matière, il n'y a RIEN à crafter :
// c'est le planner qui va chercher le bois et la pierre.
const { pickaxeRecraftPlan, STONE_TOOL_MATERIALS } = require('./gear');
const _it = (pairs) => pairs.map(([name, count]) => ({ name, count }));

test('pioche : sans batons, rien a crafter (meme avec pierre et planches)', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['cobblestone', 10], ['oak_planks', 10], ['stick', 1]])), []);
});

test('pioche pierre : 2 batons + 3 cobblestone', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['cobblestone', 3]])), ['stone_pickaxe']);
});

test('pioche pierre : les 3 materiaux reels de la recette (deepslate, blackstone) comptent', () => {
  // minecraft-data 1.20.1/1.21.x : 3 recettes concretes cobblestone | cobbled_deepslate | blackstone.
  assert.deepStrictEqual(STONE_TOOL_MATERIALS.slice().sort(), ['blackstone', 'cobbled_deepslate', 'cobblestone']);
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['cobbled_deepslate', 3]])), ['stone_pickaxe']);
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['blackstone', 3]])), ['stone_pickaxe']);
});

test('pioche pierre : materiaux MELANGES ne suffisent pas (chaque recette = UN materiau)', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['cobblestone', 2], ['cobbled_deepslate', 2]])), []);
});

test('pioche pierre : les piles d un meme materiau s additionnent', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 1], ['stick', 1], ['cobblestone', 2], ['cobblestone', 1]])), ['stone_pickaxe']);
});

test('pioche bois : 2 batons + 3 planches d UNE essence', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['oak_planks', 3]])), ['wooden_pickaxe']);
});

test('pioche bois : planches d essences MELANGEES => non (aucune recette « n importe quelles planches »)', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['oak_planks', 2], ['birch_planks', 2]])), []);
});

test('pioche bois : des buches CONVERTIBLES comptent (craftItem les convertit), reserve charbon gardee', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['oak_log', 3]])), ['wooden_pickaxe']);
  // 2 buches seulement : les convertir entamerait la reserve du charbon de bois → non.
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 2], ['oak_log', 2]])), []);
});

test('pioche : les deux faisables => pierre d abord, bois en repli', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan(_it([['stick', 4], ['cobblestone', 3], ['spruce_planks', 3]])),
    ['stone_pickaxe', 'wooden_pickaxe']);
});

test('pioche : poche vide ou corrompue => rien (jamais de crash)', () => {
  assert.deepStrictEqual(pickaxeRecraftPlan([]), []);
  assert.deepStrictEqual(pickaxeRecraftPlan(null), []);
  assert.deepStrictEqual(pickaxeRecraftPlan([null, { name: 'stick' }, { count: 3 }]), []);
});
