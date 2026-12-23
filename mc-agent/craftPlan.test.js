'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('./craftPlan');

test('objet hors table → known:false (l appelant fait comme avant)', () => {
  assert.deepStrictEqual(P.planIntermediates('golden_apple', { gold_ingot: 9 }), { known: false });
});

test('cas MapBot2 (session 318) : 3 planches, 8 bâtons, 930 cobble, pas de table → no_wood:table', () => {
  const r = P.planIntermediates('stone_pickaxe', { cobblestone: 930, birch_planks: 3, stick: 8 }, { tableAvailable: false });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_wood:table');
  assert.strictEqual(r.need, 4);
  assert.strictEqual(r.have, 3);
});

test('même poche avec une table en vue → prêt, aucune étape', () => {
  const r = P.planIntermediates('stone_pickaxe', { cobblestone: 930, birch_planks: 3, stick: 8 }, { tableAvailable: true });
  assert.deepStrictEqual(r, { known: true, ok: true, steps: [] });
});

test('bûches seulement (birch_log 15, acacia_planks 1) → planches birch, bâtons, table, dans cet ordre', () => {
  const r = P.planIntermediates('stone_pickaxe', { cobblestone: 188, birch_log: 15, acacia_planks: 1 }, { tableAvailable: false });
  assert.strictEqual(r.ok, true);
  // table 4 + bâtons 2 = 6 planches birch → 2 bûches (8 planches) ; l'acacia isolé ne sert à rien
  assert.deepStrictEqual(r.steps, [
    { name: 'birch_planks', count: 2 }, { name: 'stick', count: 1 }, { name: 'crafting_table', count: 1 },
  ]);
});

test('essences mélangées : 3 oak + 3 birch ne font PAS une table (même essence exigée)', () => {
  const r = P.planIntermediates('crafting_table', { oak_planks: 3, birch_planks: 3 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_wood:planks');
  const r2 = P.planIntermediates('crafting_table', { oak_planks: 3, birch_planks: 3, oak_log: 1 });
  assert.deepStrictEqual(r2.steps, [{ name: 'oak_planks', count: 1 }]);
});

test('torche : bûches 47 + 1 oak + 1 birch, pas de charbon → no_coal (pas de bois brûlé pour rien)', () => {
  const r = P.planIntermediates('torch', { birch_log: 47, oak_planks: 1, birch_planks: 1 });
  assert.deepStrictEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'no_coal' });
  const r2 = P.planIntermediates('torch', { birch_log: 47, oak_planks: 1, birch_planks: 1, coal: 2 });
  // birch : 1 planche + 1 bûche → 5 ≥ 2 ; oak n'a pas de bûche
  assert.deepStrictEqual(r2.steps, [{ name: 'birch_planks', count: 1 }, { name: 'stick', count: 1 }]);
});

test('pierre : la SOMME des pierres de taille suffit à ne pas rejeter ; sinon no_stone', () => {
  assert.strictEqual(P.planIntermediates('stone_pickaxe', { cobblestone: 2, cobbled_deepslate: 1, stick: 2 }, { tableAvailable: true }).ok, true);
  const r = P.planIntermediates('stone_pickaxe', { cobblestone: 2, stick: 2 }, { tableAvailable: true });
  assert.strictEqual(r.reason, 'no_stone');
});

test('fer : iron_helmet avec 4 lingots → no_iron ; avec 11 et sans table ni bois → no_wood:table', () => {
  assert.strictEqual(P.planIntermediates('iron_helmet', { iron_ingot: 4 }, { tableAvailable: true }).reason, 'no_iron');
  const r = P.planIntermediates('iron_helmet', { iron_ingot: 11, acacia_planks: 1, cobblestone: 39 }, { tableAvailable: false });
  assert.strictEqual(r.reason, 'no_wood:table');
});

test('count multiplie le besoin : 4 crafts de bâtons = 8 planches d une essence', () => {
  const r = P.planIntermediates('stick', { spruce_log: 2 }, { count: 4 });
  assert.deepStrictEqual(r.steps, [{ name: 'spruce_planks', count: 2 }]);
  assert.strictEqual(P.planIntermediates('stick', { spruce_log: 1 }, { count: 4 }).reason, 'no_wood:planks');
});

test('mushroom_stem et bois écorcé ne comptent pas comme bûches', () => {
  const r = P.planIntermediates('crafting_table', { mushroom_stem: 9, stripped_oak_log: 9 });
  assert.strictEqual(r.reason, 'no_wood:planks');
});

test('accepte un tableau d items mineflayer', () => {
  const r = P.planIntermediates('stick', [{ name: 'oak_planks', count: 1 }, { name: 'oak_planks', count: 1 }]);
  assert.deepStrictEqual(r, { known: true, ok: true, steps: [] });
});

test('craftSignature : ignore ce qui n est pas de la matière de craft, ordre stable', () => {
  const a = P.craftSignature([{ name: 'dirt', count: 3 }, { name: 'stick', count: 2 }, { name: 'oak_log', count: 1 }]);
  const b = P.craftSignature({ oak_log: 1, stick: 2, rotten_flesh: 4 });
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, P.craftSignature({ oak_log: 2, stick: 2 }));
});

test('backoff : exponentiel par (item, raison) tant que la matière ne change pas', () => {
  const B = P.createCraftBackoff({ baseMs: 1000, maxMs: 5000 });
  assert.strictEqual(B.blocked('x', 's', 0), null);
  assert.strictEqual(B.fail('x', 'r', 's', 0), 1000);
  assert.ok(B.blocked('x', 's', 500));
  assert.strictEqual(B.blocked('x', 's', 1000), null, 'attente écoulée');
  assert.strictEqual(B.fail('x', 'r', 's', 1000), 2000);
  assert.strictEqual(B.fail('x', 'r', 's', 3000), 4000);
  assert.strictEqual(B.fail('x', 'r', 's', 7000), 5000, 'plafonné');
  assert.strictEqual(B.fail('x', 'autre', 's', 8000), 1000, 'autre raison → repart de la base');
});

test('backoff : la matière change → levé immédiatement ; ok() efface', () => {
  const B = P.createCraftBackoff({ baseMs: 1000 });
  B.fail('x', 'r', 's1', 0);
  assert.strictEqual(B.blocked('x', 's2', 10), null);
  assert.strictEqual(B.fail('x', 'r', 's2', 10), 1000, 'nouvelle matière = compteur repart');
  B.ok('x');
  assert.strictEqual(B.size(), 0);
});

// MapBot2 (session-113, 22/10) : `goal_failed name:planks reason:unknown_item` ×8 en boucle serrée.
// `logBase` est déjà testé en PRIVÉ via planIntermediates (cf. test mushroom_stem/stripped_oak_log
// plus haut) mais n'était pas exporté → le dispatcher de index.js (goal.skill==='craftPlanks')
// réimplémentait sa propre recherche de bûche en `.endsWith('_log')` NU, sans exclure `stripped_*`,
// et nommait la planche par simple `.replace('_log','_planks')` → `stripped_birch_boat`/`_planks`
// n'existent PAS comme items (minecraft-data), boucle infinie. `logBase` exporté = la seule vraie
// essence convertible, prête à être branchée là où c'est encore fait à la main.
test('logBase exporté : exclut stripped_* et mushroom_stem, gère _log et _stem', () => {
  assert.strictEqual(P.logBase('birch_log'), 'birch');
  assert.strictEqual(P.logBase('crimson_stem'), 'crimson');
  assert.strictEqual(P.logBase('stripped_birch_log'), null);
  assert.strictEqual(P.logBase('mushroom_stem'), null);
  assert.strictEqual(P.logBase('cobblestone'), null);
});

test('woodCountFallback : 4 fournées de bâtons sans essence assez fournie (birch 6 + oak 2, NethBot2 23/10) → 1 fournée', () => {
  const inv = { birch_planks: 6, oak_planks: 2, stick: 1 };
  assert.strictEqual(P.planIntermediates('stick', inv, { count: 4 }).reason, 'no_wood:planks');
  assert.strictEqual(P.woodCountFallback('stick', inv, { count: 4 }), 1);
  assert.strictEqual(P.woodCountFallback('stick', { birch_planks: 8 }, { count: 4 }), 4);   // tient : inchangé
  assert.strictEqual(P.woodCountFallback('stick', { oak_planks: 1 }, { count: 4 }), 4);     // même 1 ne tient pas : inchangé (la raison reste vraie)
  assert.strictEqual(P.woodCountFallback('iron_helmet', { iron_ingot: 4 }, { count: 2 }), 2); // pas un manque de bois
  assert.strictEqual(P.woodCountFallback('unknown_thing', {}, { count: 3 }), 3);
});

test('épées : pierre = 2 blocs (pas 1), diamant = 2 diamants + bâtons fabriqués depuis les planches', () => {
  const cp = require('./craftPlan');
  assert.strictEqual(cp.planIntermediates('stone_sword', { cobblestone: 1, stick: 1 }, { tableAvailable: true }).reason, 'no_stone');
  assert.strictEqual(cp.planIntermediates('stone_sword', { cobblestone: 2, stick: 1 }, { tableAvailable: true }).ok, true);
  assert.strictEqual(cp.planIntermediates('diamond_sword', { diamond: 1, stick: 1 }, { tableAvailable: true }).reason, 'no_diamond');
  const r = cp.planIntermediates('diamond_sword', { diamond: 2, oak_planks: 2 }, { tableAvailable: true });
  assert.deepStrictEqual(r.steps, [{ name: 'stick', count: 1 }]);
});

// ─── HACHE EN BOIS AU PREMIER ARBRE (23/12) ─────────────────────────────────────────────────────────
// Départ mesuré en jeu : un arbre de 5 bûches = 17 s, dont moins de 2 s de marche ; tout le reste est la coupe à la main.
test('firstAxeWanted : le premier arbre paie la hache quand il reste au moins 8 bûches à couper', () => {
  const { firstAxeWanted } = require('./craftPlan');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5 }, left: 11 }), true);
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 3 }, left: 8 }), true, 'trois bûches paient table, bâtons, hache et pioche');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5 }, left: 4 }), true, 'pas de pioche : la table sert de toute façon');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5 }, left: 3 }), false);
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5, wooden_pickaxe: 1 }, left: 7 }), false, 'plus assez à couper : la hache ne rembourse pas la table');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 2 }, left: 14 }), false, 'table 4 + bâtons 2 + hache 3 = 9 planches');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 2, crafting_table: 1 }, left: 14 }), true, 'table déjà en poche');
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5, wooden_axe: 1 }, left: 11 }), false);
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5, stone_axe: 1 }, left: 11 }), false);
  assert.strictEqual(firstAxeWanted({ inventory: { oak_log: 5, wooden_pickaxe: 1 }, left: 11 }), true, 'une pioche n est pas une hache');
  assert.strictEqual(firstAxeWanted(), false);
});

test('index.js : firstAxeHook ne tente la hache qu une fois par expédition, et l expédition bois du planner le passe à gather', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const fn = src.match(/^function firstAxeHook\(\) \{[\s\S]*?^\}$/m)[0];
  const calls = [], events = [];
  const sb = { bot: { inventory: { items: () => [{ name: 'oak_log', count: 5 }] } }, firstAxeWanted: require('./craftPlan').firstAxeWanted,
    craftSmart: async (a) => { calls.push(a); return { ok: false, reason: 'no_table:no_space' }; }, emit: (e) => events.push(e), Date };
  vm.createContext(sb); vm.runInContext(fn + '; hook = firstAxeHook();', sb);
  assert.strictEqual(await sb.hook(3), false); assert.strictEqual(calls.length, 0);
  assert.strictEqual(await sb.hook(11), true); assert.strictEqual(await sb.hook(9), false);
  assert.deepStrictEqual(calls.map((c) => c.name), ['wooden_axe']);
  assert.strictEqual(events.length, 1);
  assert.deepStrictEqual([events[0].type, events[0].ok, events[0].reason, events[0].left], ['first_axe', false, 'no_table:no_space', 11]);
  assert.match(src, /count: _count, explore: true, fell: true, afterTree: firstAxeHook\(\) \}/);
  // La hache faite : la pioche à la même table, puis on la reprend. Pioche déjà en poche, ou plus de quoi : la hache seule.
  const inv = { oak_planks: 3, stick: 2 };
  const made = [];
  const ok = { ...sb, bot: { inventory: { items: () => [{ name: 'oak_log', count: 3 }, ...Object.entries(inv).map(([name, count]) => ({ name, count }))] } },
    planIntermediates: require('./craftPlan').planIntermediates, reclaimStandingTable: async (g) => made.push('table:' + g),
    craftSmart: async (a) => { made.push(a.name + (a._stay ? '+' : '')); return { ok: true }; }, emit: (e) => events.push(e) };
  vm.createContext(ok); vm.runInContext(fn + '; hook = firstAxeHook();', ok);
  await ok.hook(8);
  assert.deepStrictEqual(made, ['wooden_axe+', 'wooden_pickaxe+', 'table:null']);
  assert.strictEqual(events[1].pick, true);
  made.length = 0; inv.stone_pickaxe = 1;
  vm.runInContext('hook = firstAxeHook();', ok); await ok.hook(8);
  assert.deepStrictEqual(made, ['wooden_axe+', 'table:null']);
});
