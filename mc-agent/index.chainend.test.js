'use strict';
// BOUT DE CHAÎNE (23/12) : tout le fer est là, la pièce d'armure passe avant la pioche en fer, et un but atteint pendant la
// fonte ne se refait pas. carteB5/NethBot2 : 17 lingots repris à 22.32, 4 fers recuits, plastron à 23.43 ; carteB9/NethBot3 :
// 13 lingots à 20.55, plastron à 22.48. Le VRAI texte d'index.js tourne dans un bac à sable strict (piège #56).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { smeltBatch, batteryPlan } = require('./furnaceJob');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);
const T0 = 1_800_000_000_000;

/** o.furnace(sb) : ce que la reprise du four donne ; o.forge(sb) : ce que fait la forge ; o.cook(sb) : ce que cuit le lot de viande ; o.objective. */
function sandbox(o = {}) {
  const clock = { t: T0 };
  const sb = {
    events: [], ran: [], inv: Object.assign({}, o.inv), worn: new Set(o.worn || []), clock, Date: { now: () => clock.t }, Object, Set, Promise,
    emit(e) { sb.events.push(e); }, swallow(c, e) { sb.errors = (sb.errors || []).concat(c + ':' + (e && e.message)); },
    _lifeGen: 1, lifeStale: () => false, dropStaleTask: () => ({}), migrationOwnsBot: () => false, foodTripYield: async () => {}, settleSurvivalKit: async () => {},
    holdForNight: async () => ({}), maybeNightShelter: async () => false, _preShelterGoal: null, peerWoodGiftStep: async () => {},
    woodWaitStep: async () => null, woodGoalRequestStep: async () => null, woodMateTpaStep: async () => {}, cookBetweenGoals: async () => { if (o.cook) { clock.t += 27000; o.cook(sb); } }, sleep: async (ms) => { clock.t += ms; },
    taskToken: { cancelled: false }, world: { objective: { type: o.objective || 'iron_armor' } }, bot: {}, buildCtxInv: () => sb.inv, ctxExtra: () => ({ worn: sb.worn }),
    _furnaceJob: o.furnace ? { count: 8 } : null, FURNACE_JOB_KEEP_SKILLS: new Set(), furnaceHolds: () => false,
    finishFurnaceJob: async () => { clock.t += 30000; o.furnace(sb); sb._furnaceJob = null; }, ironAidShareStep: async () => {}, _wornArmor: () => sb.worn,
    pickFrontier: async () => {}, craftLowHpBlocked: () => false, _forgeRetryAt: 0, FORGE_MAX_MS: 1, FORGE_ROUNDS: 4,
    forgeSig: () => ({ ironKeep: 0 }), forgePlan: () => (o.forge ? { act: 'craft' } : null), _forgeRun: async () => { clock.t += 3000; sb.forged = (sb.forged || 0) + 1; o.forge(sb); },
    boundedTask: async (f) => f(), timeoutFor: () => 1, _skillInFlight: 0, _curGoal: null, MINING_GOALS: new Set(), _zoneMiningMs: 0, isLowHpSkip: () => false,
    runGoalSkill: async (g) => { sb.ran.push(g.name); return { ok: true }; },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [constSrc('FORGE_SKIP_SKILLS'), constSrc('ARMOR_FIRST_GOALS')].concat(['armorFirst', 'goalMetNow', 'forgeFrontier', 'runSkillWithTelemetry'].map(fnSrc))
    .concat('this.go = runSkillWithTelemetry;').join('\n'), sb);
  return sb;
}
const INGOT = { name: 'iron_ingot', skill: 'smeltIron', args: { count: 4 }, met: (c) => (c.inv.iron_ingot || 0) >= 4 };
const plate = (sb) => { sb.inv.iron_ingot -= 8; sb.worn.add('iron_chestplate'); };

test('17 lingots sortent du four pour le but « 4 lingots » : le plastron se forge aussitôt, rien n est recuit', async () => {
  const sb = sandbox({ worn: ['iron_boots', 'iron_helmet'], furnace: (s) => { s.inv.iron_ingot = 17; }, forge: plate });
  const r = await sb.go(INGOT);
  assert.deepStrictEqual({ ...r }, { ok: true, why: 'forged_first' });
  assert.deepStrictEqual(sb.ran, [], 'le skill (4 fers de plus) ne part pas');
  assert.ok(sb.worn.has('iron_chestplate'));
  assert.ok(sb.clock.t - T0 < 40000);
  assert.strictEqual(sb.errors, undefined);
});

test('rien à forger : le but atteint pendant la fonte rend la main ; pas atteint, le skill part', async () => {
  const met = sandbox({ furnace: (s) => { s.inv.iron_ingot = 5; } });
  assert.deepStrictEqual({ ...(await met.go(INGOT)) }, { ok: true, why: 'already_met' });
  assert.strictEqual(met.events.find((e) => e.type === 'goal_already_met').name, 'iron_ingot');
  const not = sandbox({ furnace: (s) => { s.inv.iron_ingot = 2; } });
  await not.go(INGOT);
  assert.deepStrictEqual(not.ran, ['iron_ingot']);
  // Rien n'a pris de temps : on ne relit rien, jamais de boucle à vide avec le planner.
  const quick = sandbox({ inv: { iron_ingot: 9 } });
  await quick.go(INGOT);
  assert.deepStrictEqual(quick.ran, ['iron_ingot']);
});

// Le fer de la pioche passe dans les fours de la viande (24/12, cookMeatOvens) : sans relire la poche, le but rallumait un four ou échouait `no_input`.
test('les trois fers ont cuit avec la viande : le but est atteint, le skill ne part pas ; il en manque : il part', async () => {
  const goal = { name: 'iron_ingot', skill: 'smeltIron', args: { count: 3 }, met: (c) => (c.inv.iron_ingot || 0) >= 3 };
  const all = sandbox({ objective: 'diamond', cook: (s) => { s.inv.iron_ingot = 3; } });
  assert.deepStrictEqual({ ...(await all.go(goal)) }, { ok: true, why: 'already_met' });
  assert.deepStrictEqual([all.ran, all.events.find((e) => e.type === 'goal_already_met').name], [[], 'iron_ingot']);
  const some = sandbox({ objective: 'diamond', cook: (s) => { s.inv.iron_ingot = 2; } });
  await some.go(goal);
  assert.deepStrictEqual(some.ran, ['iron_ingot']);
});

test('la pioche en fer attend aussi ; hors armure de fer, et pour les autres crafts, rien ne change', async () => {
  const pick = { name: 'iron_pickaxe', skill: 'craft', args: { name: 'iron_pickaxe' }, met: () => false };
  const a = sandbox({ inv: { iron_ingot: 9 }, forge: plate });
  assert.strictEqual((await a.go(pick)).why, 'forged_first');
  const b = sandbox({ inv: { iron_ingot: 9 }, forge: plate, objective: 'resource' });
  await b.go(pick);
  assert.deepStrictEqual([b.forged, b.ran.join()], [undefined, 'iron_pickaxe']);
  const c = sandbox({ inv: { iron_ingot: 9 }, forge: plate });
  await c.go({ name: 'shield', skill: 'craft', args: { name: 'shield' }, met: () => false });
  assert.deepStrictEqual([c.forged, c.ran.join()], [undefined, 'shield']);
});

// Le but « iron_armor » passe lui aussi par la forge (24/12) : finie par elle, le skill ne repart pas.
test('but iron_armor : la forge pose la dernière pièce → ensureArmor n est pas relancé', async () => {
  const sb = sandbox({ inv: { iron_ingot: 9 }, worn: ['iron_boots', 'iron_helmet', 'iron_leggings'], forge: plate });
  const r = await sb.go({ name: 'armor', skill: 'ensureArmor', args: {}, met: (c) => c.worn.size >= 4 });
  assert.deepStrictEqual([r.ok, sb.forged, sb.ran], [true, 1, []]);
});

test('fournée d armure : à trois fours, 18 fers d un coup ; à un four, 12 comme avant', () => {
  const items = (o) => Object.keys(o).map((name) => ({ name, count: o[name] }));
  const n = (o, raw) => (batteryPlan({ items: items({ raw_iron: raw, ...o }), count: raw, canCraft: true }) || { n: 1 }).n;
  const rich = { furnace: 1, cobblestone: 64, coal: 12, crafting_table: 1 };
  assert.strictEqual(smeltBatch({ need: 4, raw: 20, total: 24, furnaces: n(rich, 20) }), 20);
  assert.strictEqual(smeltBatch({ need: 4, raw: 20, total: 24, furnaces: n({ furnace: 1, coal: 12 }, 20) }), 12);
  assert.match(fnSrc('ensureArmor'), /furnaces: ovens \? ovens\.n : 1/);
});

test('but « 4 lingots » : seulement ce qui manque', () => {
  assert.match(fnSrc('runGoalSkill'), /\(goal\.args\.count \|\| 3\) - \(buildCtxInv\(bot\)\.iron_ingot \|\| 0\)/);
});
