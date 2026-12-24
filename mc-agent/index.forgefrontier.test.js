'use strict';
// CÂBLAGE (22/12) : fondre et forger dans le contexte du planner, jamais depuis un timer pendant un skill ;
// un four interrompu ne perd pas son fer. Le VRAI texte d'index.js tourne dans un bac à sable strict (piège #56).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const FJ = require('./furnaceJob');
const { buildCtxInv, nextArmorCost, wantsOpportunisticArmor, armorNeed } = require('./goals');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);
const letSrc = (n) => grab(new RegExp(`^let ${n} = [^;]+;`, 'm'), n);

const T0 = 1_800_000_000_000;
const FNS = ['_furnaceDist', 'furnaceJobNear', 'setFurnaceJob', 'deferFurnaceJob', 'placeFurnace', 'emptyFurnace', 'rescueFurnace',
  'startFurnaceJob', 'collectFurnaceJob', 'finishFurnaceJob', 'plannerBusy', 'gearGestureBusy', 'ironKeepNow', 'forgeSig', 'mineSmeltMin',
  'armorFirst', 'furnaceHolds', 'lightBeforeHunt', 'fuelInSight', 'workNearFurnace', 'cookIron', 'pickFrontier', 'forgeBurns', 'forgeFrontier', 'mineForgeTick', '_forgeRun', '_invTotal',
  '_smeltWithFurnaceInner', 'schedulePickupEquip', 'fetchForgeFuel',
  'setParkedFurnaces', 'parkFurnaceJob', 'adoptFurnace', '_distToJob', 'adoptNearbyFurnace', 'isMyFurnace', 'noteFurnaceDug', '_workAt', 'furnaceHome', 'furnaceHop', 'furnaceReach', 'furnaceCarve',
  '_jobHas', 'furnacePocket', 'furnaceHands', 'craftHands', 'furnaceCalm', 'furnaceCraftable', 'placeExtraFurnace', 'thinFurnace', 'spreadFurnaces', 'furnaceLit', 'loadFurnace', 'takeFurnace', 'lastItems', 'openMyFurnace', 'peekFurnace', 'pocketLess', 'craftFurnaces', 'ovenAdder', 'leaveInSlot','smashFurnace', 'furnaceMakeWay', 'batteryHere', 'ironToCookNow', 'nearNeedsNow', 'runSideIron', 'lotAwaited'];

/** Monde minimal : une poche, un four qui cuit à l'horloge du bac (10 s par fer), des minerais en vue. */
function sandbox(o = {}) {
  const clock = { t: T0 };
  const bag = Object.assign({ furnace: 1 }, o.bag);
  const oven = { raw: 0, fuel: 0, out: 0, at: 0 };
  const cook = () => { const n = Math.min(oven.raw, Math.floor((clock.t - oven.at) / 10000)); if (n > 0) { oven.raw -= n; oven.out += n; oven.at = clock.t; } };
  const add = (n, q) => { bag[n] = (bag[n] || 0) + q; };
  const IDS = { raw_iron: 1, coal: 2, oak_planks: 3, oak_log: 4 };
  const NAME = Object.fromEntries(Object.entries(IDS).map(([k, v]) => [v, k]));
  const sb = {
    events: [], clock, bag, oven, timers: [], armorCalls: [], gathers: [],
    emit(e) { sb.events.push(e); }, swallow(ctx, e) { sb.swallowed = (sb.swallowed || []).concat(ctx + ':' + (e && e.message)); },
    Date: { now: () => clock.t }, Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp, Error, Infinity,
    setTimeout: (fn, ms) => { sb.timers.push({ fn, ms }); return sb.timers.length; }, clearTimeout() {},
    ...FJ, buildCtxInv, nextArmorCost, wantsOpportunisticArmor, armorNeed,
    world: { objective: { type: o.objective || 'iron_armor' } }, taskToken: { cancelled: false },
    _rdvPending: null, _skillInFlight: 0, _autoRunners: 1, _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, _stillBusy: false, _pickFixBusy: false, _armorBusy: false,
    stoneHere: () => ({}), woodStillNeeded: () => 0, helpIronLeftNow: () => 0, ironAidPure: require('./ironAid'), ironAidNow: () => null, teamIronNow: () => 0, digFurnaceStone: async () => {}, pocketShows: async () => true, lavaNearby: () => false, 
    FURNACE_CARVE_DIST: 20, LATE_COOK_MS: 12000, handBusy: () => null, rebuildPickHere: async () => true, carveTo: async () => ({ ok: false, reason: 'no_progress' }),
    craftCombatNow: () => false, CRAFT_COMBAT_WAIT_MS: 8000, placeAt: async () => ({ ok: false, reason: 'refused' }), bodyIn: () => false,
    _tpCount: 0, _tpWarmupAt: 0, _lifeGen: 1, _nearestThreatDist: () => null, foesInSight: () => sb.foes || [], _mountainGo: async () => {}, _caveLegsTo: async () => false, _caveRouteTo: async () => false, _caveSettle: async () => true,
    runGoalSkill: async (g) => { sb.fuelRuns = (sb.fuelRuns || []).concat(g); return o.fuelFound ? (add('coal', 3), { ok: true }) : { ok: false, reason: 'not_found' }; },
    _workSet: false, _workPos: null, loadBaseState: () => ({}), saveBaseState: () => true,
    craftLowHpBlocked: () => false, isInWater: () => false, nightLockdownNow: () => !!o.night, nightUndergroundNow: () => false,
    settleSurvivalKit: async () => { sb.stood = (sb.stood || 0) + 1; },
    pickaxeRecraftPlan: () => [], pickFixPass: async () => { sb.pickFixed = true; },
    _wornArmor: () => new Set(o.worn || []), armorUp: async () => {},
    ensureArmor: async (a) => { sb.armorCalls.push(a); return { ok: false, why: 'smelt:no_furnace' }; },
    stepAsideForTable: async () => false, findLandTarget: () => null, makeRoomForTableReclaim: async () => {},
    waitForBlock: async () => true, stopMotion() {}, sleep: async (ms) => { clock.t += ms; },
    withTimeout: (p) => p, openFurnaceSoon: (b, block) => b.openFurnace(block), vec3Lib: (x, y, z) => ({ x, y, z }), pfGoals: { GoalNear: function G() {} },
    boundedTask: async (start) => start(sb.taskToken),
    lavaGuard: { strictFor() {} },
    placeBlockNear: async () => { if (o.noSpace) return { ok: false, reason: 'no_space', around: ['stone'], under: ['stone'] }; bag.furnace--; sb.standing = true; return { ok: true, pos: { x: 1, y: 64, z: 0 } }; },
    reclaimBlock: async () => { sb.reclaimed = { raw: oven.raw, out: oven.out }; sb.standing = false; bag.furnace = 1; },
    craftSmart: async (a) => { const log = a.name.replace('_planks', '_log'); bag[log] -= a.count; add(a.name, a.count * 4); return { ok: true }; },
    gather: async (bot, a) => { sb.gathers.push(a); clock.t += o.gatherMs == null ? 15000 : o.gatherMs; if (o.onGather) o.onGather(sb); return o.gatherRes || { ok: true, got: 4 }; },
    require: () => ({ scanExposedOres: (b, q) => (o.ores || []).filter((x) => q.names.includes(x.name)).map((x) => ({ x: 4, y: 64, z: 0, ...x })), isExposed: () => true }),
    fuelNames: () => ['coal', 'oak_planks', 'oak_log'], logsToConvert: require('./skills/smelt').logsToConvert,
    smelt: async () => sb.smeltResult, smeltWithFurnace: async (i, out, n) => { sb.direct = n; return { ok: true, got: n }; },
    bot: {
      entity: { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true },
      inventory: { items: () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] })) },
      registry: { itemsByName: Object.fromEntries(Object.entries(IDS).map(([k, id]) => [k, { id }])),
        blocksByName: { furnace: { id: 50 }, oak_log: { id: 51 }, stone: { id: 52 } } },
      findBlock: ({ matching }) => ((matching.includes(51) && o.log) ? { position: o.log } : null), findBlocks: ({ matching }) => ((matching.includes(51) && o.log) ? [o.log] : []),
      blockAt: () => ({ name: sb.standing ? 'furnace' : 'air', boundingBox: 'block' }),
      pathfinder: { goto: async () => {} },
      openFurnace: async () => ({
        outputItem: () => { cook(); return oven.out ? { count: oven.out } : null; }, inputItem: () => (oven.raw ? { count: oven.raw } : null),
        fuelItem: () => null, close() {},
        putFuel: async (id, m, q) => { sb.fuel = NAME[id]; bag[NAME[id]] -= q; }, putInput: async (id, m, q) => { bag.raw_iron -= q; oven.raw += q; oven.at = clock.t; },
        takeOutput: async () => { if (o.full) throw new Error('inventory full'); add('iron_ingot', oven.out); oven.out = 0; },
        takeInput: async () => { add('raw_iron', oven.raw); oven.raw = 0; }, takeFuel: async () => {},
      }),
    },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [letSrc('_forgeWait'), letSrc('_furnaceJob'), letSrc('_furnaceJobBusy'), letSrc('_furnaceWaitUntil'), letSrc('_sideTrip'), letSrc('_parkedFurnaces'), letSrc('_extraWhy'), constSrc('IRON_EXTRA_FUEL'), constSrc('FUEL_GOALS'), letSrc('_forgeFuelAt'), constSrc('FORGE_FUEL_RETRY_MS'), constSrc('FORGE_FUEL_MS'), letSrc('_forgeRetryAt'), constSrc('FORGE_RETRY_MS'), constSrc('FORGE_MAX_MS'),
    constSrc('FORGE_SKIP_SKILLS'), constSrc('ARMOR_FIRST_GOALS'), constSrc('NEAR_WORK_NAMES'), constSrc('NEAR_WORK_DROPS'), letSrc('_pickupEquipTimer'), 'const PICKUP_EQUIP_DELAY_MS = 1200;'].concat(FNS.map(fnSrc))
    .concat(FNS.map((n) => `this.${n} = ${n};`), 'this.job = () => _furnaceJob; this.G = (n) => eval(n);').join('\n'), sb);
  return sb;
}
const ev = (sb, type) => sb.events.filter((e) => e.type === type);

test('le four cuit pendant que je travaille : 5 fers au BOIS, minerai ramassé à côté, 5 lingots repris', async () => {
  const sb = sandbox({ bag: { raw_iron: 5, oak_log: 3, crafting_table: 1, stick: 4, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore', x: 5, y: 64, z: 0 }] });
  const r = await sb.cookIron(5, 'armor', { work: true });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.got, 5);
  assert.strictEqual(sb.fuel, 'oak_planks', 'les bûches sont devenues des planches');
  assert.ok(sb.gathers.length >= 2, 'le minerai qui rend se refait tant que le four cuit');
  assert.strictEqual(sb.gathers[0].explore, false);
  assert.ok(sb.gathers[0].maxDistance <= 24);
  assert.strictEqual(sb.gathers[0].lavaClear, 2, 'jamais au bord de la lave pour un appoint (carteC2, 23/12)');
  assert.deepStrictEqual({ ...sb.reclaimed }, { raw: 0, out: 0 }, 'four cassé VIDE');
  assert.strictEqual(sb.job(), null);
});

test('à côté du four : une sorte ratée, ou rendue sans rien faire, n\'est pas retentée', async () => {
  for (const o of [{ gatherRes: { ok: false, reason: 'collect_failed' } }, { gatherMs: 0 }]) {
    const sb = sandbox({ ...o, bag: { raw_iron: 5, coal: 20, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore' }] });
    assert.strictEqual((await sb.cookIron(5, 'armor', { work: true })).got, 5);
    assert.strictEqual(sb.gathers.length, 1);
  }
});

test('travail d appoint : autour du four et à son niveau (carteC9/NethBot2, escp1/NethBot2 : 16 blocs plus bas)', async () => {
  const deep = sandbox({ bag: { raw_iron: 5, coal: 20, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore', x: 3, y: 48, z: 2 }, { name: 'coal_ore', x: 20, y: 64, z: 0 }] });
  assert.strictEqual((await deep.cookIron(5, 'armor', { work: true })).got, 5);
  assert.strictEqual(deep.gathers.length, 0, 'il attend devant');
  const near = sandbox({ bag: { raw_iron: 5, coal: 20, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore', x: 9, y: 62, z: 2 }],
    onGather: (s) => { const { skip } = s.gathers[0]; s.skips = [skip({ x: 9, y: 62, z: 2 }), skip({ x: 3, y: 48, z: 2 }), skip({ x: 15, y: 64, z: 0 })]; } });
  await near.cookIron(5, 'armor', { work: true });
  assert.deepStrictEqual([...near.skips], [false, true, true]);
  // Emmené loin pendant la cuisson (carteC7/NethBot1, laisse à 178 blocs) : on n'attend pas là-bas.
  const gone = sandbox({ bag: { raw_iron: 5, coal: 20, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore' }], onGather: (s) => { s.bot.entity.position.x = 178; } });
  await gone.cookIron(5, 'armor', { work: true });
  assert.ok(gone.clock.t - T0 < 25000, `${(gone.clock.t - T0) / 1000} s`);
  assert.ok(gone.job(), 'le four reste en mémoire');
});

// 24/12, huit parties : 78 lots, 42 s d'attente chacun, et la grappe suivante à 18 s de là. La règle est dans furnaceJob.sideTrip.
test('fer encore attendu → la grappe suivante pendant la cuisson, colline ou grotte, bornée ; plus rien d attendu, ou bot nu la nuit → devant le four', async () => {
  const run = async (o = {}) => {
    const sb = sandbox({ objective: 'iron_help', worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], bag: { raw_iron: 5, coal: 20, stone_pickaxe: 1 }, ...o });
    sb.trips = []; sb.asked = [];
    sb.ironShortNow = () => (o.short == null ? 12 : o.short);
    sb.sideIron = async (until, hold) => {
      sb.asked.push([until - sb.clock.t, hold]);
      return sb.trips.length ? null : { go: true, site: { kind: o.kind || 'hill', key: 'k', x: 4, y: 70, z: 8, count: 9 }, est: 8.4, back: 7, until: 80 };
    };
    const trip = (kind) => async (a) => {
      sb.trips.push({ ...a, kind, ms: a.deadline - sb.clock.t, side: sb.G('_sideTrip') });
      sb.clock.t += o.tripMs || 45000; sb.bag.raw_iron = (sb.bag.raw_iron || 0) + 9; return { ok: true, iron_got: 9 };
    };
    sb.runMountainIron = trip('hill'); sb.runCaveIron = trip('cave');
    const r = await sb.cookIron(5, 'smelt_goal', { work: true });
    assert.strictEqual(sb.swallowed, undefined);
    assert.strictEqual(r.got, 5);
    return sb;
  };
  const sb = await run();
  assert.strictEqual(sb.trips.length, 1);
  assert.deepStrictEqual([sb.trips[0].target.key, sb.bag.raw_iron, sb.trips[0].kind, sb.trips[0].ms], ['k', 9, 'hill', 80000]);
  const e = ev(sb, 'near_furnace_work')[0];
  assert.deepStrictEqual([e.kind, e.got, e.ore, e.est_s, e.back_s], ['site', 9, 'hill', 8, 7]);
  assert.ok(sb.trips[0].tok, 'annulable avec la fonte');
  assert.deepStrictEqual([sb.trips[0].side, sb.G('_sideTrip')], [true, false], 'blessé en route, il est coupé comme dans un but de mine');
  assert.strictEqual((await run({ kind: 'cave' })).trips[0].kind, 'cave');
  const quick = await run({ tripMs: 15000 });
  assert.deepStrictEqual([quick.trips.length, quick.asked.length], [1, 2], 'revenu tôt : on regarde la suivante, une fois');
  assert.strictEqual((await run({ short: 0 })).asked.length, 0);
  assert.strictEqual((await run({ night: true, worn: [] })).asked.length, 0);
  // Un minerai VISIBLE à deux pas du four se prend aussi quand il est pour un équipier.
  const cave = await run({ ores: [{ name: 'iron_ore' }] });
  assert.deepStrictEqual([...cave.gathers[0].name], ['iron_ore', 'deepslate_iron_ore']);
});

test('lingots attendus : la première pièce portée, l armure que ce lot termine, le don qu il complète', () => {
  const held = (o, more) => { const sb = sandbox(o); sb.setFurnaceJob({ pos: { x: 1, y: 64, z: 0 }, count: o.lot, at: T0, readyAt: T0 + 40000 }); Object.assign(sb, more); return sb.lotAwaited(); };
  assert.strictEqual(held({ lot: 9 }), 'first', 'aucune pièce sur lui');
  assert.strictEqual(held({ lot: 28 }), 'last', 'le premier lot finit toute l armure : il ne sera pas en retard');
  assert.strictEqual(held({ lot: 9, worn: ['iron_helmet'] }), null, 'il lui en faut 19');
  assert.strictEqual(held({ lot: 9, worn: ['iron_helmet', 'iron_chestplate', 'iron_boots'] }), 'last', 'les jambières finissent l armure');
  assert.strictEqual(held({ lot: 5, bag: { iron_ingot: 2 }, worn: ['iron_helmet', 'iron_chestplate', 'iron_boots'] }), 'last', 'avec la poche');
  const FULL = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
  assert.strictEqual(held({ lot: 5, objective: 'iron_help', worn: FULL }, { helpIronLeftNow: () => 0 }), 'last');
  assert.strictEqual(held({ lot: 5, objective: 'iron_help', worn: FULL }, { helpIronLeftNow: () => 3 }), null);
});

// dixv8/NethBot1 2,03 : le trajet accepté avec du retard se fait tout de suite ; une corvée de charbon le mangerait. Et le lot est repris au retour.
test('partir en retard pour la première pièce : avant le charbon, puis les lingots repris, une seule sortie', async () => {
  const sb = sandbox({ bag: { raw_iron: 9, coal: 2, stone_pickaxe: 1 }, ores: [{ name: 'coal_ore' }] });
  sb.trips = 0; sb.asked = [];
  sb.ironShortNow = () => 18;
  sb.sideIron = async (until, hold) => {
    sb.asked.push([Math.round((until - sb.clock.t) / 1000), hold]);
    return sb.trips ? null : { go: true, site: { kind: 'hill', key: 'k', x: 4, y: 70, z: 8, count: 10 }, est: 21, back: 5, late: 20, rush: true, until: 43 };
  };
  sb.runMountainIron = async () => { sb.trips++; sb.clock.t += 110000; sb.bag.raw_iron = 7; return { ok: true, iron_got: 7 }; };
  const r = await sb.cookIron(9, 'armor', { work: true });
  assert.strictEqual(sb.swallowed, undefined);
  assert.deepStrictEqual([sb.trips, sb.asked.length, sb.asked[0][1], sb.gathers.length], [1, 1, 'first', 0], 'parti avant le charbon, et une fois');
  assert.deepStrictEqual([r.got, sb.bag.iron_ingot, sb.bag.raw_iron, sb.job()], [9, 9, 7, null], 'le lot repris au retour');
  assert.strictEqual(ev(sb, 'near_furnace_work')[0].kind, 'site');
});

test('nu, de nuit, en surface : on attend devant le four au lieu de s\'éloigner', async () => {
  const sb = sandbox({ night: true, bag: { raw_iron: 4, coal: 3, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore' }] });
  assert.strictEqual((await sb.cookIron(4, 'armor', { work: true })).got, 4);
  assert.strictEqual(sb.gathers.length, 0);
  assert.ok(sb.stood > 0);
});

test('tâche annulée pendant la cuisson → le four reste en mémoire, rien n\'est cassé', async () => {
  const sb = sandbox({ bag: { raw_iron: 5, coal: 3, stone_pickaxe: 1 }, ores: [{ name: 'iron_ore' }], onGather: (s) => { s.taskToken.cancelled = true; } });
  const r = await sb.cookIron(5, 'armor', { work: true });
  assert.strictEqual(r.reason, 'cancelled');
  assert.strictEqual(sb.job().count, 5);
  assert.strictEqual(sb.reclaimed, undefined);
});

test('poche pleine : la reprise échoue → four gardé en mémoire, jamais cassé plein, et il ne bloque pas la suite', async () => {
  const sb = sandbox({ full: true, bag: { raw_iron: 4, coal: 3 } });
  const r = await sb.cookIron(4, 'armor', { work: true });
  assert.strictEqual(r.reason, 'furnace_deferred');
  assert.strictEqual(sb.reclaimed, undefined);
  assert.ok(sb.job());
  assert.strictEqual(sb.furnaceJobNear(), false, 'pas de furnace_job_running en boucle avant le prochain essai');
});

test('fonte debout interrompue, bot emmené → four enregistré ; à portée → vidé puis repris', async () => {
  const gone = sandbox({ bag: { raw_iron: 4, coal: 3 } });
  gone.smeltResult = { ok: false, reason: 'window_closed', got: 0, left: 4 };
  gone.smelt = async () => { gone.bot.entity.position.x = 90; return gone.smeltResult; };
  await gone._smeltWithFurnaceInner('raw_iron', 'iron_ingot', 4);
  assert.strictEqual(gone.job().count, 4);
  assert.strictEqual(gone.reclaimed, undefined, 'jamais cassé plein');
  assert.strictEqual(ev(gone, 'furnace_rescue')[0].why, 'far');

  const near = sandbox({ bag: { raw_iron: 0, coal: 3 } });
  near.smeltResult = { ok: false, reason: 'window_closed', got: 0, left: 4 };
  near.oven.out = 3; near.oven.raw = 1; near.oven.at = T0;
  const r = await near._smeltWithFurnaceInner('raw_iron', 'iron_ingot', 4);
  assert.strictEqual(near.bag.iron_ingot, 3); assert.strictEqual(near.bag.raw_iron, 1);
  assert.strictEqual(r.left, 0);
  assert.deepStrictEqual({ ...near.reclaimed }, { raw: 0, out: 0 });
});

test('pose impossible → furnace_place_failed dit pourquoi, no_furnace porte la cause', async () => {
  const sb = sandbox({ noSpace: true, bag: { raw_iron: 4, coal: 3 } });
  const r = await sb._smeltWithFurnaceInner('raw_iron', 'iron_ingot', 4);
  assert.deepStrictEqual({ ...r }, { ok: false, reason: 'no_furnace', why: 'no_space' });
  assert.deepStrictEqual([...ev(sb, 'furnace_place_failed')[0].around], ['stone']);
});

test('forgeFrontier : assez de fer pour une pièce → ensureArmor ; échec → 3 min sans retenter ; buts qui craftent → rien', async () => {
  const sb = sandbox({ bag: { raw_iron: 4, oak_planks: 8, crafting_table: 1, stick: 4 } });
  await sb.forgeFrontier({ name: 'stone_pickaxe', skill: 'craft' });
  await sb.forgeFrontier({ name: 'iron_surplus', skill: 'smeltIron' });
  assert.strictEqual(sb.armorCalls.length, 0);
  await sb.forgeFrontier({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(sb.armorCalls.length, 1);
  assert.strictEqual(ev(sb, 'forge_frontier')[0].reason, 'smelt:no_furnace');
  assert.strictEqual(sb._skillInFlight, 0); assert.strictEqual(sb._armorBusy, false);
  await sb.forgeFrontier({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(sb.armorCalls.length, 1, 'cooldown');
});

// ─── ELLE BOUCLE (24/12) ─── 29 parties : une pièce posée, la poche payait déjà la suivante 73 fois sur 201 et tout le reste 37 fois ; le but
// choisi avant la forge partait quand même. dixv10/NethBot3 4,19 : casque et jambières, 9 bruts, puis 35 s de colline avant le four du plastron.
const PIECES = [['iron_boots', 4], ['iron_helmet', 5], ['iron_leggings', 7], ['iron_chestplate', 8]];
/** ensureArmor du bac : cuit ce qui manque à la pièce la moins chère, puis forge tout ce que les lingots paient. */
function forging(o, after = () => {}) {
  const sb = sandbox(o);
  const worn = new Set(o.worn || []);
  sb._wornArmor = () => worn;
  const next = () => PIECES.find(([p]) => !worn.has(p));
  sb.ensureArmor = async (a) => {
    sb.armorCalls.push(a);
    const short = next()[1] - (sb.bag.iron_ingot || 0);
    if (short > 0) { sb.bag.raw_iron -= short; sb.bag.iron_ingot = (sb.bag.iron_ingot || 0) + short; }
    for (let p = next(); p && sb.bag.iron_ingot >= p[1]; p = next()) { worn.add(p[0]); sb.bag.iron_ingot -= p[1]; }
    after(sb);
    return { ok: true };
  };
  return { sb, worn };
}
const HILL = { name: 'mountain_iron', skill: 'mountainIron' };

test('la forge boucle : la poche paie la suivante → elle recommence sans rendre la main', async () => {
  const run = async (o, after) => { const { sb, worn } = forging(o, after); await sb.forgeFrontier(HILL); return [worn.size, sb.armorCalls.length]; };
  assert.deepStrictEqual(await run({ worn: ['iron_boots'], bag: { iron_ingot: 12, raw_iron: 9, coal: 4 } }), [4, 2], 'casque et jambières, puis le plastron');
  assert.deepStrictEqual(await run({ bag: { raw_iron: 24, coal: 6 } }), [4, 4], 'nu, tout son fer en poche : les quatre');
  assert.deepStrictEqual(await run({ worn: ['iron_boots'], bag: { iron_ingot: 12, raw_iron: 7, coal: 4 } }), [3, 1], 'sept bruts ne font pas un plastron');
});

test('la forge boucle, mais rend la main : jeton tombé, donneur qui appelle, monstre en vue, blessé, pièce qui ne sort pas', async () => {
  const run = async (after) => { const { sb, worn } = forging({ worn: ['iron_boots'], bag: { iron_ingot: 12, raw_iron: 9, coal: 4 } }, after); await sb.forgeFrontier(HILL); return [worn.size, sb.armorCalls.length]; };
  assert.deepStrictEqual(await run((sb) => { sb.taskToken.cancelled = true; }), [3, 1]);
  assert.deepStrictEqual(await run((sb) => { sb.taskToken = { cancelled: false }; }), [3, 1], 'le jeton du suivant n est pas le sien');
  assert.deepStrictEqual(await run((sb) => { sb._rdvPending = { from: 'NethBot1' }; }), [3, 1]);
  assert.deepStrictEqual(await run((sb) => { sb.foes = [{ name: 'creeper', dist: 8 }]; }), [3, 1]);
  assert.deepStrictEqual(await run((sb) => { sb.foes = [{ name: 'zombie', dist: 20 }]; }), [4, 2], 'loin : il a le temps de charger');
  assert.deepStrictEqual(await run((sb) => { sb.craftLowHpBlocked = () => true; }), [3, 1]);
  assert.deepStrictEqual(await run((sb) => { sb.nightLockdownNow = () => true; }), [3, 1], 'la nuit tombe sur un nu : l abri d abord');
  const stuck = sandbox({ bag: { raw_iron: 24, coal: 6 } });
  await stuck.forgeFrontier(HILL);
  assert.strictEqual(stuck.armorCalls.length, 1, 'rien n est sorti : pas de seconde fonte');
});

// ─── CHAQUE REFUS DIT POURQUOI (24/12) ─── 36 passages où la poche payait la suite et où rien ne cuisait, sans une ligne au journal.
test('forgeFrontier : la poche paie une pièce et rien ne part → forge_skipped dit pourquoi, une fois par raison et par vingt secondes', async () => {
  const MIX = { raw_iron: 3, iron_ingot: 2, coal: 2 };
  const whys = (sb) => ev(sb, 'forge_skipped').map((e) => [e.why, e.fuel].filter(Boolean).join(':'));
  const run = async (set = () => {}, bag = MIX, g = HILL) => { const sb = sandbox({ bag }); set(sb); await sb.forgeFrontier(g); return [sb.armorCalls.length, ...whys(sb)]; };
  assert.deepStrictEqual(await run(), [1], 'elle forge : rien à dire');
  assert.deepStrictEqual(await run(undefined, { raw_iron: 3 }), [0], 'la poche ne paie rien : rien à dire non plus');
  assert.deepStrictEqual(await run(undefined, MIX, { name: 'help_smelt', skill: 'smeltIron' }), [0, 'skill']);
  // carteC36/NethBot3 : ce but forgeait par l'ancien chemin, sans `_forgeWait`, et refusait 35 s le plastron qu'on lui tendait.
  assert.deepStrictEqual(await run(undefined, MIX, { name: 'armor', skill: 'ensureArmor' }), [1], 'il passe par la forge comme les autres');
  assert.deepStrictEqual(await run((sb) => { sb.craftLowHpBlocked = () => true; }), [0, 'low_hp']);
  assert.deepStrictEqual(await run(undefined, { raw_iron: 4, coal: 2, furnace: 0 }), [0, 'no_furnace']);
  assert.deepStrictEqual(await run(undefined, { raw_iron: 4 }), [0, 'no_fuel:not_found']);
  assert.deepStrictEqual(await run((sb) => { sb.foes = [{ name: 'zombie', dist: 6 }]; }, { raw_iron: 4 }), [0, 'no_fuel:foe']);
  assert.deepStrictEqual(await run((sb) => { sb.setFurnaceJob({ pos: { x: 1, y: 64, z: 0 }, count: 5, at: T0, readyAt: T0 + 50000 }); }), [0, 'furnace_busy']);
  const one = sandbox({ bag: { ...MIX, furnace: 0 } });
  await one.forgeFrontier(HILL);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ev(one, 'forge_skipped'))),
    [{ type: 'forge_skipped', where: 'frontier', goal: 'mountain_iron', why: 'no_furnace', raw: 3, ingots: 2, cost: 4, need: 2 }]);
  one.clock.t += 15000; await one.forgeFrontier(HILL);
  one.craftLowHpBlocked = () => true; await one.forgeFrontier(HILL);
  one.craftLowHpBlocked = () => false; one.clock.t += 6000; await one.forgeFrontier(HILL);
  assert.deepStrictEqual(whys(one), ['no_furnace', 'low_hp', 'no_furnace']);
  const again = sandbox({ bag: MIX });
  for (let i = 0; i < 2; i++) await again.forgeFrontier(HILL);
  assert.deepStrictEqual([again.armorCalls.length, ...whys(again)], [1, 'retry']);
});

test('forgeFrontier : arrêtée entre deux pièces, elle dit aussi pourquoi', async () => {
  const run = async (after) => { const { sb } = forging({ worn: ['iron_boots'], bag: { iron_ingot: 12, raw_iron: 9, coal: 4 } }, after); await sb.forgeFrontier(HILL); return ev(sb, 'forge_skipped').map((e) => e.why); };
  assert.deepStrictEqual(await run((sb) => { sb.foes = [{ name: 'creeper', dist: 8 }]; }), ['foe']);
  assert.deepStrictEqual(await run((sb) => { sb.nightLockdownNow = () => true; }), ['night']);
  assert.deepStrictEqual(await run((sb) => { sb._rdvPending = { from: 'NethBot1' }; }), ['rdv']);
  assert.deepStrictEqual(await run((sb) => { sb.taskToken.cancelled = true; }), [], 'jeton tombé : il rend la main sans rien dire');
});

const THREE = ['iron_boots', 'iron_helmet', 'iron_leggings'];
test('un ou deux fers manquent → cuits tout de suite, debout, en pleine galerie (carteB30/NethBot3 7,26 : sept lingots et le huitième en brut)', async () => {
  const run = async (bag, set = () => {}, y = 16) => {
    const sb = sandbox({ worn: THREE, bag });
    sb.bot.entity.position.y = y; set(sb);
    await sb.mineForgeTick();
    return [sb.armorCalls.map((a) => ({ ...a })), ev(sb, 'forge_skipped').map((e) => e.why)];
  };
  const LAST = { iron_ingot: 7, raw_iron: 1, coal: 1 }, COOK = [{ ironKeep: 0, inPlace: true }];
  assert.deepStrictEqual(await run(LAST), [COOK, []]);
  assert.deepStrictEqual(await run({ iron_ingot: 5, raw_iron: 3, coal: 1 }), [[], []], 'trois fers : le four de mine cuit pendant qu il creuse');
  assert.deepStrictEqual(await run({ iron_ingot: 7, raw_iron: 5, coal: 1 }), [[], []], 'assez de brut pour ce four-là : pareil');
  assert.deepStrictEqual(await run({ iron_ingot: 7, raw_iron: 5, coal: 1 }, undefined, 45), [COOK, []], 'mais il ne s allume qu au fond');
  assert.deepStrictEqual(await run(LAST, (sb) => { sb.setFurnaceJob({ pos: { x: 1, y: 16, z: 0 }, count: 5, at: T0, readyAt: T0 + 50000 }); }), [[], []], 'un four cuit déjà ici');
  assert.deepStrictEqual(await run(LAST, (sb) => { sb.foes = [{ name: 'zombie', dist: 9 }]; }), [[], ['foe']], 'pas de four au nez d un monstre');
  assert.deepStrictEqual(await run({ iron_ingot: 7, raw_iron: 1 }), [[], ['no_fuel']]);
  assert.deepStrictEqual(await run({ iron_ingot: 7, raw_iron: 1, coal: 1, furnace: 0 }), [[], ['no_furnace']]);
  assert.deepStrictEqual(await run(LAST, (sb) => { sb.isInWater = () => true; }), [[], ['water']]);
  // carteB28/NethBot1 9,0 : la poche exacte ; le refus venait de la grotte qui continuait, la forge, elle, sait faire.
  const { sb, worn } = forging({ worn: THREE, bag: { raw_iron: 7, iron_ingot: 1, furnace: 4, crafting_table: 2, oak_planks: 2, oak_log: 2, stick: 14, cobblestone: 49 } });
  await sb.forgeFrontier({ name: 'iron_cave', skill: 'caveIron' });
  assert.deepStrictEqual([worn.size, ev(sb, 'forge_skipped').length], [4, 0]);
});

// carteE17/NethBot3 6,61 (24/12) : une bûche débitée, UN fer cuit sur les deux qui manquaient (`no_piece`), treize bruts encore en poche. La forge se
// mettait alors trois minutes au repos ; dans cette partie le but d'armure l'a refaite trois secondes après.
test('fonte coupée à mi-chemin → la forge finit tout de suite, pas trois minutes plus tard', async () => {
  const { sb, worn } = forging({ worn: THREE, bag: { raw_iron: 13, iron_ingot: 6, coal: 4 } });
  const cook = sb.ensureArmor;
  sb.ensureArmor = async (a) => {
    if (sb.armorCalls.length) return cook(a);
    sb.armorCalls.push(a); sb.bag.raw_iron--; sb.bag.iron_ingot++; return { ok: false };
  };
  await sb.forgeFrontier(HILL);
  assert.deepStrictEqual([worn.size, sb.armorCalls.length], [4, 2]);
});

test('forge coupée (blessé pendant la sortie, mort) → elle reprend au but suivant, pas trois minutes plus tard', async () => {
  for (const cut of [(sb) => { sb.taskToken.cancelled = true; }, (sb) => { sb.boundedTask = async () => ({ ok: false, reason: 'cancelled' }); }]) {
    const sb = sandbox({ bag: { raw_iron: 8, coal: 2 } });
    sb.ensureArmor = async (a) => { sb.armorCalls.push(a); return { ok: false, why: 'cancelled' }; };
    cut(sb); await sb._forgeRun('frontier', { act: 'smelt', need: 4 }, {}, 1000, 'iron_cave');
    assert.strictEqual(sb.G('_forgeRetryAt'), 0);
  }
});

test('forgeFrontier : fer brut, rien à brûler → le combustible devient le but, puis la forge ; introuvable → 4 min sans retenter', async () => {
  const sb = sandbox({ fuelFound: true, bag: { raw_iron: 6 } });
  await sb.forgeFrontier({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(sb.fuelRuns.length, 1);
  assert.strictEqual(sb.fuelRuns[0].name, 'armor_fuel', 'le nom que runGoalSkill sait envoyer au plus proche');
  assert.strictEqual(sb.armorCalls.length, 1, 'puis la pièce');
  assert.strictEqual(sb._skillInFlight, 0);
  const none = sandbox({ bag: { raw_iron: 6 } });
  for (let i = 0; i < 2; i++) await none.forgeFrontier({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(none.fuelRuns.length, 1);
  const foe = sandbox({ bag: { raw_iron: 6 } });
  foe.foes = [{ name: 'zombie', dist: 6 }];
  await foe.forgeFrontier({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(foe.fuelRuns, undefined, 'menacé : rien');
  const wall = sandbox({ fuelFound: true, bag: { raw_iron: 6 } });
  wall._nearestThreatDist = () => 6;
  await wall.forgeFrontier({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(wall.armorCalls.length, 1, 'sous terre il y en a toujours un derrière la roche : il ne le voit pas, il y va');
});

test('fonte debout du fer : les bûches se débitent réserve déduite (carteE17/NethBot3 : une bûche débitée, un fer cuit sur les deux attendus)', async () => {
  const run = async (bag, n) => {
    const sb = sandbox({ bag: { raw_iron: 13, stick: 2, ...bag } });
    let q = null;
    sb.smelt = async (b, a) => { q = a; return { ok: true, got: n }; };
    await sb._smeltWithFurnaceInner('raw_iron', 'iron_ingot', n);
    const S = require('./skills/smelt');
    return [sb.bag.oak_log || 0, sb.bag.oak_planks || 0, Math.min(n, Math.floor(S.fuelUnits(S.spareItems(sb.bot.inventory.items(), q.keep), q.fuel)))];
  };
  assert.deepStrictEqual(await run({ oak_log: 2 }, 2), [0, 8, 2]);
  assert.deepStrictEqual(await run({ oak_log: 3, crafting_table: 1 }, 2), [2, 4, 2], 'une table en poche : une bûche suffit');
  assert.deepStrictEqual(await run({ oak_log: 2, coal: 4 }, 2), [2, 0, 2], 'le charbon d abord');
  assert.deepStrictEqual(await run({ oak_log: 2, coal: 1 }, 2), [0, 8, 2], 'sauf le dernier, pour les torches');
});

test('panne de combustible en pleine fonte → la frontière suivante va en chercher, sans trois minutes d attente (carteC13/NethBot1)', async () => {
  const sb = sandbox({ bag: { raw_iron: 5, coal: 1 }, fuelFound: true });
  sb.ensureArmor = async (a) => { sb.armorCalls.push(a); sb.bag.coal = 0; return { ok: false, why: 'smelt:no_fuel_left' }; };
  await sb.forgeFrontier({ name: 'iron_cave', skill: 'mineIronCaves' });
  assert.strictEqual(sb.armorCalls.length, 1);
  assert.strictEqual(sb.fuelRuns, undefined);
  await sb.forgeFrontier({ name: 'iron_cave', skill: 'mineIronCaves' });
  assert.strictEqual(sb.fuelRuns.length, 1, 'le combustible devient le but');
  assert.strictEqual(sb.armorCalls.length, 2, 'puis la forge repart');
});

test('fonte du fer : bâtons et outils en bois en trop acceptés, la réserve dite au four', async () => {
  const sb = sandbox({ bag: { raw_iron: 4, stick: 12, wooden_axe: 1, stone_axe: 1 } });
  let q = null;
  sb.smelt = async (b, a) => { q = a; return { ok: true, got: 4 }; };
  await sb._smeltWithFurnaceInner('raw_iron', 'iron_ingot', 4);
  assert.ok(q.fuel.includes('stick') && q.fuel.includes('wooden_axe'));
  assert.strictEqual(q.keep.stick, 2); assert.strictEqual(q.keep.wooden_axe, undefined);
  await sb._smeltWithFurnaceInner('beef', 'cooked_beef', 2);
  assert.ok(!q.fuel.includes('stick'), 'la viande ne brûle pas les bâtons');
});

test('fonte immédiate : la fin d un jet de cailloux d abord, une seconde et demie au plus ; la main reste libre pendant la cuisson', async () => {
  const run = async (tossEnds) => {
    const sb = sandbox({ bag: { raw_iron: 4, coal: 3 } });
    sb.bot.findBlock = () => ({ position: { x: 1, y: 64, z: 0 } });              // four déjà debout : rien à poser, on l'ouvre tout de suite
    sb._fillCapBusy = true;
    sb.sleep = async (ms) => { sb.clock.t += ms; if (sb.clock.t - T0 >= tossEnds) sb._fillCapBusy = false; };
    let at = null;
    sb.smelt = async () => { at = [sb.clock.t - T0, sb._fillCapBusy, sb._craftDepth]; return { ok: true, got: 4 }; };
    await sb._smeltWithFurnaceInner('raw_iron', 'iron_ingot', 4);
    return at;
  };
  assert.deepStrictEqual(await run(360), [400, false, 0], 'carteB30/NethBot3 : le jet finissait 0,36 s après le début de la fonte');
  assert.deepStrictEqual(await run(60000), [1500, true, 0]);
});

test('four figé, tout le fer revenu en poche → la forge reprend dix secondes plus tard, une fois de suite ; sinon trois minutes', async () => {
  const run = async (whys, lose = 0) => {
    const sb = sandbox({ bag: { raw_iron: 12, coal: 4 } });
    const waits = [];
    for (const why of whys) {
      sb.ensureArmor = async () => { sb.bag.raw_iron -= lose; if (!why) sb._wornArmor = () => new Set(['iron_boots', 'iron_helmet']); return { ok: !why, why }; };
      sb._wornArmor = () => new Set(['iron_boots']);
      const was = sb.G('_forgeRetryAt');
      await sb._forgeRun('frontier', { act: 'smelt', need: 8 }, {}, 1000, 'iron_cave');
      waits.push(sb.G('_forgeRetryAt') === was ? 0 : (sb.G('_forgeRetryAt') - sb.clock.t) / 1000);
      sb.clock.t += 1000;
    }
    return waits;
  };
  assert.deepStrictEqual(await run(['smelt:stalled', 'smelt:stalled', 'smelt:stalled']), [10, 180, 10]);
  assert.deepStrictEqual(await run(['smelt:timeout', 'smelt:stalled']), [10, 180]);
  assert.deepStrictEqual(await run(['smelt:stalled', null, 'smelt:stalled']), [10, 0, 10], 'une pièce entre les deux : ce n est plus de suite');
  assert.deepStrictEqual(await run(['smelt:stalled'], 1), [180], 'du fer manque : il est peut-être resté dans le four');
  assert.deepStrictEqual(await run(['smelt:no_furnace']), [180]);
});

test('forgeFrontier : fer brut sans combustible ou objectif sans armure → rien', async () => {
  const dry = sandbox({ bag: { raw_iron: 4 } });
  await dry.forgeFrontier({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(dry.armorCalls.length, 0);
  const other = sandbox({ objective: 'rien_a_forger', bag: { iron_ingot: 9 } });
  await other.forgeFrontier({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(other.armorCalls.length, 0);
});

test('mineForgeTick : lingots prêts → forge sur place sans fondre ; fer brut seul → rien', async () => {
  const raw = sandbox({ bag: { raw_iron: 8, coal: 4 } });
  await raw.mineForgeTick();
  assert.strictEqual(raw.armorCalls.length, 0);
  const sb = sandbox({ bag: { iron_ingot: 5 } });
  await sb.mineForgeTick();
  assert.deepStrictEqual({ ...sb.armorCalls[0] }, { ironKeep: 0, noSmelt: true, inPlace: true });
});

// carteC27/NethBot3 7,34 (24/12) : dix lingots repris, trois fours cassés sous lui ou contre lui, et les jambières forgées 2,4 min plus tard seulement.
test('mineForgeTick : encore en l air → il attend ses pieds, une seconde et demie au plus, puis forge', async () => {
  const run = async (lands, o) => {
    const sb = sandbox({ bag: { iron_ingot: 10 }, ...o });
    sb.bot.entity.onGround = false;
    sb.sleep = async (ms) => { sb.clock.t += ms; if (sb.clock.t - T0 >= lands) sb.bot.entity.onGround = true; if (o && o.cutAt && sb.clock.t - T0 >= o.cutAt) sb.taskToken.cancelled = true; };
    await sb.mineForgeTick();
    return { forged: sb.armorCalls.length, ms: sb.clock.t - T0, skips: ev(sb, 'forge_skipped').map((e) => ({ ...e })) };
  };
  assert.deepStrictEqual(await run(600), { forged: 1, ms: 600, skips: [] });
  assert.deepStrictEqual(await run(Infinity), { forged: 0, ms: 1500, skips: [{ type: 'forge_skipped', why: 'in_air', ingots: 10, cost: 4 }] });
  assert.deepStrictEqual(await run(Infinity, { cutAt: 300 }), { forged: 0, ms: 300, skips: [] }, 'jeton annulé : il rend la main, sans rien dire');
  assert.deepStrictEqual(await run(600, { cutAt: 600 }), { forged: 0, ms: 600, skips: [] }, 'annulé en touchant le sol : pas de forge non plus');
  assert.deepStrictEqual(await run(Infinity, { bag: { raw_iron: 10, coal: 4 } }), { forged: 0, ms: 0, skips: [] }, 'rien à forger tout de suite : aucune attente');
});

test('mineForgeTick : des lingots pour une pièce et pas de forge → forge_skipped dit pourquoi, une fois par vingt secondes', async () => {
  const why = async (set) => {
    const sb = sandbox({ bag: { iron_ingot: 5 } });
    set(sb);
    await sb.mineForgeTick();
    assert.strictEqual(sb.armorCalls.length, 0);
    assert.strictEqual(sb.clock.t, T0, 'pas d attente pour ce qui ne passera pas en une seconde');
    return ev(sb, 'forge_skipped').map((e) => e.why);
  };
  assert.deepStrictEqual(await why((sb) => { sb.craftLowHpBlocked = () => true; }), ['low_hp']);
  assert.deepStrictEqual(await why((sb) => { sb.isInWater = () => true; sb.bot.entity.onGround = false; }), ['water']);
  const sb = sandbox({ bag: { iron_ingot: 5 } });
  await sb.mineForgeTick();                                          // la pièce ne sort pas : trois minutes de repos
  assert.strictEqual(sb.armorCalls.length, 1);
  for (let i = 0; i < 5; i++) { sb.clock.t += 9000; await sb.mineForgeTick(); }
  assert.strictEqual(sb.armorCalls.length, 1);
  assert.deepStrictEqual(ev(sb, 'forge_skipped').map((e) => e.why), ['retry', 'retry']);
});

test('ramassage pendant un skill → s\'équiper seulement ; fenêtre de four ouverte → reporté', async () => {
  const sb = sandbox();
  sb.schedulePickupEquip();
  sb.timers.shift().fn();
  assert.strictEqual(sb.armorCalls[0].equipOnly, true);
  sb.armorCalls.length = 0;
  sb.bot.currentWindow = { id: 3 };
  sb.schedulePickupEquip();
  sb.timers.shift().fn();
  assert.strictEqual(sb.armorCalls.length, 0);
  assert.strictEqual(sb.timers.length, 1, 'reprogrammé');
});

test('combustible en vue : distances du charbon exposé et du bois', () => {
  const sb = sandbox({ bag: { stone_pickaxe: 1 }, ores: [{ name: 'coal_ore', x: 20.5, y: 64, z: 0.5 }], log: { x: 6.5, y: 64, z: 0.5 } });
  assert.deepStrictEqual({ ...sb.fuelInSight() }, { coal: 20, wood: 6, hasPick: true });
  assert.strictEqual(FJ.nearestFuel(sb.fuelInSight()), 'wood');
});

test('la fonte entre deux buts est une attente (un donneur peut m appeler) ; coupée pour lui, elle reprend sans délai', async () => {
  const seen = [];
  const run = async (bag, cut) => {
    const sb = sandbox({ bag });
    sb._rdvPending = cut ? { cut: true } : null;
    sb.ensureArmor = async () => { seen.push(sb.G('_forgeWait')); return { ok: false, why: 'cancelled' }; };
    await sb.forgeFrontier({ name: 'iron_cave', skill: 'caveIron' });
    return [sb.G('_forgeWait'), sb.G('_forgeRetryAt') > sb.clock.t];
  };
  assert.deepStrictEqual(await run({ raw_iron: 8, coal: 2 }, false), [false, true]);
  assert.deepStrictEqual(await run({ raw_iron: 8, coal: 2 }, true), [false, false]);
  assert.deepStrictEqual(await run({ iron_ingot: 8 }, false), [false, true]);
  assert.deepStrictEqual(seen, [true, true, false], 'forger des lingots prêts : deux secondes, on finit');
  const after = SRC.slice(SRC.indexOf('await forgeFrontier(g); }'), SRC.indexOf('await forgeFrontier(g); }') + 700);
  assert.match(after, /_rdvPending && await rdvReceiveStep\(_gen\)/, 'le rendez-vous passe avant le but suivant');
});

test('câblage : les trois timers s\'abstiennent pendant un skill, la frontière forge dans le planner', () => {
  const timer = SRC.slice(SRC.indexOf('let _armorBusy = false;'), SRC.indexOf('// WATCHDOG DESYNC (piste n°5)'));
  assert.ok(timer.indexOf('if (plannerBusy()) {') < timer.indexOf('ensureArmor({ ironKeep })'));
  assert.match(timer, /if \(!gearGestureBusy\(\)\) await ensureArmor\(\{ equipOnly: true \}\);/);
  assert.ok(timer.indexOf('if (plannerBusy()) return;') < timer.indexOf("smeltWithFurnace('raw_iron'"));
  assert.match(SRC, /if \(plannerBusy\(\)\) return;\n    _pickFixBusy = true;/);
  assert.match(fnSrc('runSkillWithTelemetry'), /await forgeFrontier\(g\)/);
  assert.match(fnSrc('branchSurvivalTick'), /await mineForgeTick\(\)/);
  const ea = fnSrc('ensureArmor');
  assert.ok(ea.indexOf('if (opts.equipOnly) return') > 0 && ea.indexOf('if (opts.equipOnly) return') < ea.indexOf('cookIron('));
  assert.ok(ea.indexOf('if (opts.equipOnly) return') < ea.indexOf('craftSmart('), 'aucune table avant');
  assert.match(fnSrc('ctxExtra'), /furnaceIron:/);
});

// AVANT LA CHASSE, LE FOUR (24/12, 50 parties : 32 chasses ou repas avec le brut en poche, 1 175 s).
const first = { raw_iron: 5, coal: 3, stone_pickaxe: 1 };

test('lightBeforeHunt : il reste des pièces → le four est allumé et il part chasser', async () => {
  const sb = sandbox({ bag: first });
  assert.strictEqual(await sb.lightBeforeHunt('graze'), 'lit');
  assert.ok(sb.job(), 'four en route');
  assert.strictEqual(sb.bag.raw_iron, 0);
  assert.strictEqual(sb.G('_furnaceJobBusy'), false);
  const e = ev(sb, 'light_first')[0];
  assert.deepStrictEqual([e.act, e.why, e.raw, e.ingots], ['lit', 'graze', 5, 0]);
});

test('lightBeforeHunt : dernière fournée → « forge », rien d allumé ; forge: false (il a faim) → allumé', async () => {
  const last = { bag: { raw_iron: 7, iron_ingot: 1, coal: 3 }, worn: ['iron_helmet', 'iron_leggings', 'iron_boots'] };
  const sb = sandbox(last);
  assert.strictEqual(await sb.lightBeforeHunt('graze'), 'forge');
  assert.deepStrictEqual([sb.job(), sb.bag.raw_iron, ev(sb, 'light_first')[0].act], [null, 7, 'forge']);
  const hungry = sandbox(last);
  assert.strictEqual(await hungry.lightBeforeHunt('food_first', { forge: false }), 'lit');
  assert.ok(hungry.job());
});

test('lightBeforeHunt : four en route, monstre à 8 blocs, PV bas, ni four ni feu, nu la nuit, bête loin → null, rien d allumé', async () => {
  const cases = {
    job: (s) => vm.runInContext('_furnaceJob = { count: 1, pos: { x: 90, y: 64, z: 0 }, readyAt: 0 };', s),
    busy: (s) => vm.runInContext('_furnaceJobBusy = true;', s),
    armor: (s) => { s._armorBusy = true; },
    cancelled: (s) => { s.taskToken.cancelled = true; },
    foe: (s) => { s.foes = [{ dist: 8 }]; },
    hp: (s) => { s.craftLowHpBlocked = () => true; },
    water: (s) => { s.isInWater = () => true; },
    air: (s) => { s.bot.entity.onGround = false; },
    night: (s) => { s.nightLockdownNow = () => true; },
    furnace: (s) => { delete s.bag.furnace; },
    fuel: (s) => { delete s.bag.coal; },
  };
  for (const [name, set] of Object.entries(cases)) {
    const sb = sandbox({ bag: { ...first } });
    set(sb);
    assert.strictEqual(await sb.lightBeforeHunt('graze'), null, name);
    assert.deepStrictEqual([sb.bag.raw_iron, ev(sb, 'light_first').length], [5, 0], name);
  }
  const far = sandbox({ bag: { ...first } });
  assert.strictEqual(await far.lightBeforeHunt('graze', { local: false }), null);
  assert.strictEqual(far.bag.raw_iron, 5);
});

test('lightBeforeHunt : allumage raté → null, tracé, et le four n est pas resté « occupé »', async () => {
  const sb = sandbox({ bag: { ...first }, noSpace: true });
  assert.strictEqual(await sb.lightBeforeHunt('graze'), null);
  assert.deepStrictEqual([sb.job(), sb.G('_furnaceJobBusy'), ev(sb, 'light_first')[0].act], [null, false, 'failed']);
});
