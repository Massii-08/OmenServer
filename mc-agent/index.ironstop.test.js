'use strict';
// Fin de galerie et de descente (23/12) : le vrai code d'index.js dans un bac à sable strict.
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const SRC = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^}`, 'm')); assert.ok(m, n); return m[0]; };
const { armorNeed } = require('./goals');

function sandbox(o = {}) {
  const sb = { inv: o.inv || {}, worn: o.worn || [], cave: null, _furnaceJob: o.job || null, near: o.near !== false, bot: {}, _ironAid: null,
    world: { objective: { type: 'iron_armor' } }, Math, Number, armorNeed, swallow: () => {},
    buildCtxInv: () => sb.inv, _wornArmor: () => sb.worn, furnaceJobNear: () => sb.near, incomingLeave: () => o.coming || [], ironCaveForPlanner: () => sb.cave };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + ['ironStillToFind', 'ironCaveWatch', 'ironDeepStop'].map(fnSrc).join('\n'), sb);
  return sb;
}
const WORN3 = ['iron_chestplate', 'iron_leggings', 'iron_helmet'];

test('besoin de fer : poche, pièces portées et four proche déduits', () => {
  const sb = sandbox({ inv: { iron_pickaxe: 1, raw_iron: 1 }, worn: WORN3, job: { count: 2 } });
  assert.strictEqual(sb.ironStillToFind(), 1, 'bottes 4 − 1 en poche − 2 au four');
  assert.strictEqual(sandbox({ inv: { iron_pickaxe: 1 }, worn: WORN3, coming: ['iron_boots'] }).ironStillToFind(), 0, 'les bottes arrivent');
  sb.near = false;
  assert.strictEqual(sb.ironStillToFind(), 3, 'un four laissé loin ne compte pas');
  assert.strictEqual(sandbox({ inv: { stone_pickaxe: 1, raw_iron: 1 }, worn: WORN3 }).ironStillToFind(), 3, 'la pioche en fer n est pas dans le compte');
});

// carteB30/NethBot3 7,26 (24/12) : sept lingots, le fer brut qui manquait au plastron, et la galerie continuait pour la pioche en fer.
test('ironDeepStop : le fer du plastron trouvé → la galerie s arrête, sans chercher ceux de la pioche', () => {
  const sb = sandbox({ inv: { stone_pickaxe: 1, iron_ingot: 7 }, worn: ['iron_boots', 'iron_helmet', 'iron_leggings'] });
  const stop = sb.ironDeepStop('iron_deep');
  assert.strictEqual(stop(), false);
  sb.inv.raw_iron = 1;
  assert.strictEqual(stop(), true);
});

test('ironDeepStop : charger ou vider le four ne fausse pas le compte', () => {
  const sb = sandbox({ inv: { iron_pickaxe: 1, raw_iron: 2 }, worn: WORN3 });
  const stop = sb.ironDeepStop('iron_deep');
  assert.strictEqual(stop(), false);
  sb.inv.raw_iron = 0; sb._furnaceJob = { count: 2 };
  assert.strictEqual(stop(), false, 'mis à cuire');
  sb.inv.iron_ingot = 2; sb._furnaceJob = null;
  assert.strictEqual(stop(), false, 'repris : toujours 2 à trouver');
  sb.inv.raw_iron = 2;
  assert.strictEqual(stop(), true);
});

test('ironDeepStop : 16 de trouvés → on remonte forger ; rien à trouver → null', () => {
  const sb = sandbox({ inv: {} });
  const stop = sb.ironDeepStop('iron_deep');
  sb.inv.raw_iron = 15; assert.strictEqual(stop(), false);
  sb.inv.raw_iron = 16; assert.strictEqual(stop(), true);
  assert.strictEqual(sandbox({ inv: { iron_pickaxe: 1, raw_iron: 4 }, worn: WORN3 }).ironDeepStop('iron_deep'), null);
});

test('fer en vue : la galerie de fer rend la main, une galerie de diamant non', () => {
  const sb = sandbox({ inv: {} });
  const iron = sb.ironDeepStop('iron_deep'); const dia = sb.ironDeepStop('diamond');
  sb.cave = { key: 'c' };
  assert.strictEqual(iron(), true);
  assert.strictEqual(dia(), false);
  assert.strictEqual(sb.ironCaveWatch('descend_y16')(), false, 'grappe déjà là au départ : le planner l a refusée, pas d arrêt à vide');
  sb.cave = null; const down = sb.ironCaveWatch('descend_y16'); const y54 = sb.ironCaveWatch('descend_y54'); sb.cave = { key: 'c' };
  assert.deepStrictEqual([down(), y54()], [true, false]);
});

test('handBusy : repas, creeper, panique, pilier, muret, duel ; sinon rien', () => {
  const sb = { eat: false, duel: false, _lavaExit: null, _witchFlee: null, _creeperFlee: null, panicInFlight: false, _meleePillar: null, eatLockActive: () => sb.eat, duelActive: () => sb.duel };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + fnSrc('handBusy'), sb);
  assert.strictEqual(sb.handBusy(), null);
  // carteE22/NethBot1 1,53 (24/12) : le filon reprenait sa pioche entre l'equip et la pose, la tête du mur n'est jamais partie (20 → 2,5 PV).
  sb.bot = { _mcaCoverInFlight: null }; assert.strictEqual(sb.handBusy(), null);
  sb.bot._mcaCoverInFlight = Promise.resolve(); assert.strictEqual(sb.handBusy(), 'cover');
  sb.bot._mcaCoverInFlight = null; assert.strictEqual(sb.handBusy(), null);
  sb.duel = true; assert.strictEqual(sb.handBusy(), 'duel');
  sb._meleePillar = {}; assert.strictEqual(sb.handBusy(), 'pillar');
  sb.panicInFlight = true; assert.strictEqual(sb.handBusy(), 'panic');
  sb._creeperFlee = {}; assert.strictEqual(sb.handBusy(), 'creeper');
  sb._lavaExit = {}; assert.strictEqual(sb.handBusy(), 'lava');
  sb.eat = true; assert.strictEqual(sb.handBusy(), 'eat');
});

test('câblage : descente et galerie reçoivent les arrêts, la descente interrompue ne devient pas un chantier', () => {
  const g = fnSrc('runGoalSkill');
  assert.match(g, /stopWhen: ironCaveWatch\(goal\.name\)/);
  assert.ok(g.indexOf('r.stopped') < g.indexOf("type: 'work_bookmarked' }"), 'avant la mémorisation');
  assert.match(g, /_stopWhen \? \{ stopWhen: _stopWhen \}/);
  assert.match(fnSrc('descendDiagonal'), /handBusy: typeof handBusy === 'function' \? handBusy : null/);
});
