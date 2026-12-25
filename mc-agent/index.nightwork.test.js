'use strict';
// CÂBLAGE (21/10) : nuit au travail, pioche refaite sur place, fondre en minant, bûcheron qui mine.
// Le VRAI texte des fonctions de index.js tourne dans un bac à sable `vm` strict : un identifiant lu hors
// niveau module (piège #56) → ReferenceError ici, pas en prod.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const NW = require('./nightWork');
const FJ = require('./furnaceJob');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const T0 = 1_800_000_000_000;

function sandbox(o = {}) {
  const clock = { t: T0 };
  const world = o.world || {};   // "x,y,z" → nom de bloc ; absent = pierre
  const sb = {
    events: [], clock, items: o.items || [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 20 }],
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t },
    Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp, Error,
    nightWorkPlan: NW.nightWorkPlan, nightUnderground: NW.nightUnderground, nightDeferGoal: NW.nightDeferGoal, nightImpossibleGoal: NW.nightImpossibleGoal, woodGoalShortage: require('./lumberjack').woodGoalShortage,
    nightSealCells: NW.nightSealCells, shelterCraftNext: NW.shelterCraftNext, shelterLeaks: NW.shelterLeaks, shelterSmeltCount: NW.shelterSmeltCount,
    NIGHT_WALLED_CLEAR_DIST: 16, NIGHT_WALLED_FOE_FLOOR: NW.NIGHT_WALLED_FOE_FLOOR, SHELTER_LEAK_TRIES: NW.SHELTER_LEAK_TRIES, _wornArmor: () => new Set(o.worn || []), _shelterInFlight: null, _stillBusy: true, _forgeRetryAt: 0,
    forgeSig: () => ({ ingots: 0, raw: 0, nextCost: null, ironKeep: 0 }), ironNeedNow: () => 0, meatCookPlanNow: () => ({ go: false }), cookMeatLot: async () => 0,
    diamondFreeNow: () => false, isNight: () => true, isDuskTime: () => false,
    nightTryNote: NW.nightTryNote, nightTried: NW.nightTried, nightRetryable: NW.nightRetryable, NIGHT_DESCENT_TURNS: NW.NIGHT_DESCENT_TURNS,
    _skillInFlight: 0, criticalGesture: () => false,
    migrationOwnsBot: () => false,
    hungerNetTick: async (tag, opt) => { sb.eatCalls = (sb.eatCalls || []).concat([[tag, opt]]); return !!o.eats; },
    craftLowHpBlocked: () => !!sb.lowHpBlocked,
    shelterCraftThrottled: require('./lowhp').shelterCraftThrottled,
    fuelPrepPlan: FJ.fuelPrepPlan, stepAsideForTable: async () => false, findLandTarget: () => null,
    furnaceJobPlan: FJ.furnaceJobPlan, fuelLoadPlan: FJ.fuelLoadPlan, jobReadyAt: FJ.jobReadyAt,
    SMELT_JOB_ABANDON_DIST: FJ.SMELT_JOB_ABANDON_DIST, SMELT_JOB_COLLECT_DIST: FJ.SMELT_JOB_COLLECT_DIST,
    furnaceJobRestore: FJ.furnaceJobRestore, furnaceCollectRoute: FJ.furnaceCollectRoute, FURNACE_RETRY_MS: FJ.FURNACE_RETRY_MS,
    ...FJ, _tpCount: 0, _tpWarmupAt: 0, _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, craftCombatNow: () => false, CRAFT_COMBAT_WAIT_MS: 8000, _nearestThreatDist: () => null,
    stoneHere: () => ({}), digFurnaceStone: async () => {}, pocketShows: async () => true, lavaNearby: () => false,
    buildCtxInv: require('./goals').buildCtxInv, armorNeed: require('./goals').armorNeed,
    placeAt: async () => ({ ok: false, reason: 'refused' }), bodyIn: () => false, _mountainGo: async () => {}, _caveLegsTo: async () => false, _caveRouteTo: async () => false, _caveSettle: async () => true, _invTotal: () => 0,
    memo: o.memo || {},
    loadBaseState: () => sb.memo,
    saveBaseState: (st) => { sb.memo = st; return true; },
    _workSet: !!o.workPos, _workPos: o.workPos || null,
    homewarp: { goWork: () => { sb.warps = (sb.warps || 0) + 1; if (o.warpTo) Object.assign(sb.bot.entity.position, o.warpTo); } },
    awaitWarp: async () => ({ warped: true }),
    IS_MAPPER: false, isLumberjackObjective: () => false,
    nightLockdownNow: () => o.lockdown !== false,
    isInWater: () => false,
    taskToken: { cancelled: false },
    vec3Lib: (x, y, z) => ({ x, y, z }),
    respawnThreatsNow: () => o.threats || [],
    fleeBeforeHide: async () => { sb.fled = (sb.fled || 0) + 1; return true; },
    descentSurvivalTick: async () => {},
    withTimeout: (p) => p, openFurnaceSoon: (b, block) => b.openFurnace(block),
    stopMotion: () => {},
    sleep: async (ms) => { clock.t += ms; },
    require: (m) => { if (m === './skills/shelter') return { cellBlockItem: () => sb.items.find((i) => i.name === 'cobblestone'), placeRoof: require('./skills/shelter').placeRoof }; throw new Error(m); },
    descendDiagonal: async (bot, a) => {
      sb.descended = a; sb.descents = (sb.descents || 0) + 1;
      if (o.failFirst && sb.descents <= o.failFirst.length) return { ok: false, reason: o.failFirst[sb.descents - 1] };
      if (o.descendWait) await o.descendWait;
      if (o.descentFails) return { ok: false, reason: 'water_ahead' };
      bot.entity.position.y = a.targetY; return { ok: true };
    },
    craftSmart: async (a) => { sb.crafted = (sb.crafted || []).concat(a.name); if (a.name === 'stone_pickaxe' && !o.craftFails) sb.items.push({ name: 'stone_pickaxe', count: 1 }); return { ok: !o.craftFails }; },
    placeBlockNear: async () => ({ ok: true, pos: { x: 1, y: 16, z: 0 } }),
    waitForBlock: async () => true,
    reclaimBlock: async () => { sb.reclaimed = true; },
    pfGoals: { GoalNear: function (x, y, z) { this.x = x; this.y = y; this.z = z; }, GoalBlock: function (x, y, z) { this.x = x; this.y = y; this.z = z; } },
    bot: {
      time: { day: 7, timeOfDay: 14000 },
      entity: { position: Object.assign({ x: 0.5, y: 70, z: 0.5, floored() { return { offset: (a, b, c) => ({ x: Math.floor(this.x) + a, y: Math.floor(this.y) + b, z: Math.floor(this.z) + c }) }; } }, o.pos || {}), onGround: true },
      inventory: { items: () => sb.items },
      registry: { itemsByName: { raw_iron: { id: 1 }, coal: { id: 2 }, oak_planks: { id: 3 } } },
      blockAt: (v) => {
        const n = world[`${v.x},${v.y},${v.z}`];
        if (n === 'furnace') return { name: 'furnace', boundingBox: 'block', position: v };
        if (n) return { name: n, boundingBox: n === 'air' ? 'empty' : 'block', position: v };
        return { name: 'stone', boundingBox: 'block', position: v };
      },
      equip: async () => {},
      look: async (yaw) => { sb.bot.entity.yaw = yaw; sb.looks = (sb.looks || []).concat([Math.round(yaw * 100) / 100]); },
      placeBlock: async (ref, f) => { sb.placed = (sb.placed || []).concat([{ x: ref.position.x + f.x, y: ref.position.y + f.y, z: ref.position.z + f.z }]); },
      openFurnace: async () => {
        const f = { put: [], outputItem: () => ({ count: 9 }), inputItem: () => null, fuelItem: () => null,
          putFuel: async (id, m, q) => { f.put.push(['fuel', id, q]); }, putInput: async (id, m, q) => { f.put.push(['in', id, q]); },
          takeOutput: async () => { sb.items.push({ name: 'iron_ingot', count: 9 }); return { count: 9 }; },
          takeInput: async () => {}, takeFuel: async () => {}, close: () => {} };
        sb.furnace = f; return f;
      },
      pathfinder: { goto: async () => {} },
    },
  };
  sb.swallow = sb.swallow || (() => {}); sb.boundedTask = sb.boundedTask || (async (start) => start(sb.taskToken));   // audit 22/12
  vm.createContext(sb);
  run(sb, [letSrc('_nightWork'), letSrc('_nightWorkTriedNight'), letSrc('_nightWorkShelterTriedNight'), constSrc('_nightDeferAt'), constSrc('NIGHT_WORK_DESCENT_MS'),
    grab(/^const \{ cellBlockItem: _nightCellItem[^\n]*$/m, 'import de skills/shelter'),
    fnSrc('_nightId'), fnSrc('nightUndergroundNow'), fnSrc('nightSkipGoal'), fnSrc('_nearestThreatDist'),
    fnSrc('_nightFill'), fnSrc('_shelterFoeDist'), fnSrc('nightSealOpen'), fnSrc('nightSeal'), fnSrc('nightTorch'),
    letSrc('_nightWorkRun'), constSrc('NIGHT_HANDS_MAX_MS'), constSrc('NIGHT_HANDS_CANCEL_MS'), fnSrc('nightHandsFree'),
    fnSrc('tryNightWork'), fnSrc('_nightWorkDescend'), letSrc('_lastPickRebuildWhy'), fnSrc('rebuildPickHere'),
    letSrc('_shelterCraft'), constSrc('SHELTER_CRAFT_MS'), fnSrc('_shelterRecenter'), fnSrc('shelterStayWhy'), fnSrc('shelterWhileSealed'),
    'this.shelterWhileSealed = shelterWhileSealed; this.shelterCraft = () => _shelterCraft;',
    ...['_shelterReseal', 'cellPlaceOpts', '_shelterForge', 'nightTuckedNow', 'furnaceBeforeLeaving'].map(fnSrc), constSrc('SHELTER_SMELT_RETRY_MS'),
    'this.nightTuckedNow = nightTuckedNow; this.cellPlaceOpts = cellPlaceOpts; this.reseal = _shelterReseal;',
    letSrc('_furnaceJob'), letSrc('_furnaceJobBusy'), letSrc('_furnaceWaitUntil'), letSrc('_parkedFurnaces'), letSrc('_extraWhy'), constSrc('FURNACE_CARVE_DIST'), constSrc('LATE_COOK_MS'),
    'const carveTo = async () => ({ ok: false }); const handBusy = () => null;',
    ...['setParkedFurnaces', 'parkFurnaceJob', 'adoptFurnace', '_distToJob', 'adoptNearbyFurnace', 'isMyFurnace', 'noteFurnaceDug', '_workAt', 'furnaceHome', 'furnaceHop', 'furnaceReach', 'furnaceCarve',
      '_jobHas', 'furnacePocket', 'furnaceHands', 'craftHands', 'furnaceCalm', 'furnaceCraftable', 'placeExtraFurnace', 'thinFurnace', 'spreadFurnaces', 'furnaceLit', 'loadFurnace', 'takeFurnace', 'lastItems', 'openMyFurnace', 'peekFurnace', 'pocketLess', 'craftFurnaces', 'ovenAdder', 'leaveInSlot','smashFurnace', 'furnaceMakeWay', 'batteryHere'].map(fnSrc), constSrc('FURNACE_JOB_KEEP_SKILLS'),
    fnSrc('_furnaceDist'), fnSrc('furnaceJobNear'), fnSrc('setFurnaceJob'), letSrc('_furnaceJobRestored'), fnSrc('restoreFurnaceJob'),
    fnSrc('deferFurnaceJob'), fnSrc('placeFurnace'), fnSrc('emptyFurnace'), fnSrc('startFurnaceJob'), fnSrc('collectFurnaceJob'), fnSrc('furnaceJobTick'), fnSrc('finishFurnaceJob'),
    'this.tryNightWork = tryNightWork; this.nightUndergroundNow = nightUndergroundNow; this.nightSkipGoal = nightSkipGoal;',
    'this.rebuildPickHere = rebuildPickHere; this.furnaceJobTick = furnaceJobTick; this.finishFurnaceJob = finishFurnaceJob;',
    'this.job = () => _furnaceJob; this.restoreFurnaceJob = restoreFurnaceJob; this.collectFurnaceJob = collectFurnaceJob;',
    'this.furnaceJobNear = furnaceJobNear;'].join('\n'));
  return sb;
}

test('nuit au travail : pioche en poche → descente à 12 sous la surface, sceau, puis « sous terre »', async () => {
  const sb = sandbox({ world: { '-1,59,0': 'air', '0,60,0': 'air' } });
  assert.strictEqual(sb.nightUndergroundNow(), false);
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.strictEqual(sb.descended.targetY, 58);
  assert.strictEqual(sb.nightUndergroundNow(), true, 'y 58 compte comme sous-sol cette nuit');
  const sealed = sb.events.find((e) => e.type === 'night_work' && e.phase === 'sealed');
  assert.ok(sealed, 'event night_work sealed');
  assert.strictEqual(sealed.sealed, 2, 'la marche d où il vient et le dessus de la tête bouchés');
  assert.strictEqual(sealed.y, 58);
  assert.strictEqual(sealed.torch, false, 'pas de torche en poche');
  // Buts de surface différés, minage pas.
  assert.strictEqual(sb.nightSkipGoal({ name: 'plank_buffer', skill: 'gatherLog' }), true);
  assert.strictEqual(sb.nightSkipGoal({ name: 'iron_deep', skill: 'branchMine' }), false);
  assert.ok(sb.events.some((e) => e.type === 'night_defer' && e.goal === 'plank_buffer'));
});

test('nuit au travail : sans pioche → false (abri historique), aucune descente', async () => {
  const sb = sandbox({ items: [{ name: 'cobblestone', count: 5 }] });
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.strictEqual(sb.descended, undefined);
});

test('nuit au travail : descente ratée → false, et une seule tentative par nuit', async () => {
  const sb = sandbox({ descentFails: true });
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.ok(sb.events.some((e) => e.type === 'night_work' && e.phase === 'failed'));
  sb.descended = undefined;
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.strictEqual(sb.descended, undefined, 'pas de 2e essai la même nuit');
});

test('nuit au travail : hostile à 5 blocs → fuite d abord', async () => {
  const sb = sandbox({ threats: [{ x: 3, y: 70, z: 4 }] });
  await sb.tryNightWork();
  assert.strictEqual(sb.fled, 1);
});

test('nightSkipGoal : hors lockdown rien n est différé', () => {
  const sb = sandbox({ lockdown: false, pos: { y: 30 } });
  assert.strictEqual(sb.nightSkipGoal({ name: 'logs', skill: 'gatherLog' }), false);
});

test('pioche cassée en bas : 3 cobble + 2 bâtons → pioche pierre refaite, event pick_rebuilt', async () => {
  const sb = sandbox({ items: [{ name: 'cobblestone', count: 10 }, { name: 'stick', count: 4 }] });
  assert.strictEqual(await sb.rebuildPickHere('branch'), true);
  assert.deepStrictEqual(sb.crafted, ['stone_pickaxe']);
  assert.ok(sb.events.some((e) => e.type === 'pick_rebuilt' && e.where === 'branch'));
});

test('pioche cassée : planches seulement → bâtons puis pioche ; sans matière → false', async () => {
  const sb = sandbox({ items: [{ name: 'cobblestone', count: 10 }, { name: 'oak_planks', count: 4 }] });
  // craftSmart('stick') du bac à sable ne crée pas de bâton → sans bâtons, pas de pioche (et on le dit)
  assert.strictEqual(await sb.rebuildPickHere('branch'), false);
  assert.deepStrictEqual(sb.crafted, ['stick']);
  assert.ok(sb.events.some((e) => e.type === 'pick_rebuild_failed' && e.reason === 'no_matter'));
});

// 24/12 : la pioche en BOIS gardée en poche passait pour une pioche. carteD14/NethBot3 : 13 minerais visités en 69 s, zéro fer ;
// carteB23/NethBot1 : 81 s devant 20 minerais ; pierres et bois en poche à chaque fois.
const POCKET = (...l) => l.map(([name, count = 1]) => ({ name, count }));
test('pioche en bois ou en or : elle ne récolte pas le fer, celle en pierre est refaite ; de la pierre au netherite, rien à faire', async () => {
  for (const poor of ['wooden_pickaxe', 'golden_pickaxe']) for (const opts of [undefined, { ore: true }]) {
    const sb = sandbox({ items: POCKET([poor], ['cobbled_deepslate', 3], ['stick', 2]) });
    assert.strictEqual(await sb.rebuildPickHere('vein', opts), true);
    assert.deepStrictEqual(sb.crafted, ['stone_pickaxe'], poor);
    assert.ok(sb.events.some((e) => e.type === 'pick_rebuilt' && e.where === 'vein'));
  }
  for (const good of ['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']) {
    const sb = sandbox({ items: POCKET(['wooden_pickaxe'], [good], ['cobblestone', 20], ['stick', 9]) });
    assert.deepStrictEqual([await sb.rebuildPickHere('vein', { ore: true }), sb.crafted, sb.events.length], [true, undefined, 0], good);
  }
});

test('impossible d en refaire une : non pour un minerai ; pour percer la roche, celle en bois suffit encore', async () => {
  const ask = async (items, where, opts, more) => sandbox({ items, ...more }).rebuildPickHere(where, opts);
  const short = () => POCKET(['wooden_pickaxe'], ['cobblestone', 2], ['stick', 4]);
  assert.strictEqual(await ask(short(), 'vein', { ore: true }), false);
  assert.strictEqual(await ask(short(), 'cave_legs'), true);
  assert.strictEqual(await ask(short().slice(1), 'cave_legs'), false, 'plus aucune pioche');
  const all = () => POCKET(['wooden_pickaxe'], ['cobblestone', 9], ['stick', 4]);
  assert.strictEqual(await ask(all(), 'mountain', { ore: true }, { craftFails: true }), false);
  assert.strictEqual(await ask(all(), 'branch', undefined, { craftFails: true }), true);
});

test('la pioche en diamant est faisable ici (25/12) : ses deux bâtons ne partent pas dans une pioche en pierre', async () => {
  const sb = sandbox({ items: POCKET(['diamond', 4], ['cobblestone', 9], ['stick', 2], ['crafting_table']) });
  sb.diaPickHere = () => true;
  assert.deepStrictEqual([await sb.rebuildPickHere('branch'), await sb.rebuildPickHere('vein', { ore: true }), sb.crafted], [false, false, undefined]);
  assert.strictEqual(run(sb, '_lastPickRebuildWhy'), 'dia_pick_first');
  sb.diaPickHere = () => false; sb.clock.t += 31000;
  assert.strictEqual(await sb.rebuildPickHere('branch'), true);
  assert.deepStrictEqual(sb.crafted, ['stone_pickaxe']);
});

test('sans matière, d un filon à l autre : une ligne au journal, aucun craft ; la matière arrive, elle est faite aussitôt', async () => {
  const sb = sandbox({ items: POCKET(['wooden_pickaxe'], ['cobblestone', 9]) });
  for (let k = 0; k < 20; k++) {
    assert.strictEqual(await sb.rebuildPickHere('vein', { ore: true }), false);
    assert.strictEqual(await sb.rebuildPickHere('cave_legs'), true);
    sb.items[1].count++; sb.clock.t += 10000;                 // il perce : la pierre monte, ce sont les bâtons qui manquent
  }
  assert.deepStrictEqual([sb.events.filter((e) => e.type === 'pick_rebuild_failed').length, sb.crafted], [1, undefined]);
  assert.strictEqual(run(sb, '_lastPickRebuildWhy'), 'no_matter', 'la raison reste lisible (no_pick_stuck)');
  sb.items.push({ name: 'stick', count: 2 });
  assert.strictEqual(await sb.rebuildPickHere('vein', { ore: true }), true);
  assert.deepStrictEqual(sb.crafted, ['stone_pickaxe']);
});

test('craft raté, matière en poche : un essai par demi-minute, pas un par filon', async () => {
  const sb = sandbox({ craftFails: true, items: POCKET(['wooden_pickaxe'], ['cobblestone', 9], ['stick', 4]) });
  for (let k = 0; k < 5; k++) { await sb.rebuildPickHere('vein', { ore: true }); sb.clock.t += 5000; }
  assert.deepStrictEqual([sb.crafted, sb.events.length], [['stone_pickaxe'], 1]);
  sb.clock.t += 10000;
  await sb.rebuildPickHere('vein', { ore: true });
  assert.strictEqual(sb.crafted.length, 2);
});

test('fondre en minant : 9 minerais + charbon au fond → four posé, chargé, le bot repart ; ramassé une fois cuit', async () => {
  const sb = sandbox({ pos: { y: 16 }, world: { '1,16,0': 'furnace' },
    items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'raw_iron', count: 9 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 4 }] });
  await sb.furnaceJobTick();
  const st = sb.events.find((e) => e.type === 'smelt_while_mining' && e.phase === 'start');
  assert.ok(st, 'event start');
  assert.strictEqual(st.raw, 9);
  assert.strictEqual(st.fuel, 'coalx2');
  assert.deepStrictEqual(sb.furnace.put, [['fuel', 2, 2], ['in', 1, 9]]);
  assert.ok(sb.job(), 'four de mine en cours');
  await sb.furnaceJobTick();                         // pas encore cuit → rien
  assert.ok(sb.job());
  sb.clock.t += 95000;
  await sb.furnaceJobTick();
  assert.strictEqual(sb.job(), null);
  const c = sb.events.find((e) => e.type === 'smelt_while_mining' && e.phase === 'collect');
  assert.strictEqual(c.ingots, 9);
  assert.strictEqual(sb.reclaimed, true, 'le four revient en poche');
});

test('fondre en minant : en surface (y > 30) on ne pose pas de four de mine', async () => {
  const sb = sandbox({ pos: { y: 64 }, items: [{ name: 'raw_iron', count: 9 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 4 }] });
  await sb.furnaceJobTick();
  assert.strictEqual(sb.job(), null);
});

test('finishFurnaceJob : attend la fin de cuisson (bornée) puis ramasse', async () => {
  const sb = sandbox({ pos: { y: 16 }, world: { '1,16,0': 'furnace' },
    items: [{ name: 'raw_iron', count: 8 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 1 }] });
  await sb.furnaceJobTick();
  assert.ok(sb.job());
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.job(), null);
  assert.ok(sb.clock.t - T0 >= 80000, 'il a attendu la cuisson');
});

test('câblage : holdForNight tente la nuit au travail et lit nightUndergroundNow ; la chaîne passe skip', () => {
  const h = fnSrc('holdForNight');
  assert.match(h, /await tryNightWork\(\)/);
  assert.match(h, /underground: nightUndergroundNow\(\)/);
  assert.match(SRC, /const held = \(g, ctx\) => optionalGoalHeld\(g\) \|\| nightSkipGoal\(g, ctx\) \|\| stalls\.skip\(g, ctx\);\s+const skip = \(g, ctx\) => held\(g, ctx\) \|\| \(typeof hillWaits === 'function' && hillWaits\(g, ctx, chain, held\)\);/);
  assert.match(fnSrc('runAutonomousBody'), /runPlanner\(bot, \{[\s\S]*?\n    skip,\n/);
  assert.match(fnSrc('maybeNightShelter'), /underground: nightUndergroundNow\(\)/);
  assert.match(fnSrc('branchSurvivalTick'), /furnaceJobTick\(\)/);
  assert.match(fnSrc('smeltWithFurnace'), /if \(_furnaceJob && furnaceJobNear\(\)\) return \{ ok: false, reason: 'furnace_job_running' \}/);
  assert.match(fnSrc('runSkillWithTelemetry'), /finishFurnaceJob\('goal'\)/);
  assert.match(h, /nightDeferGoal\(\{ lockdown: true, underground: nightUndergroundNow\(\), skill: g\.skill \}\)/);
  assert.match(SRC, /onNoPickaxe: \(\) => rebuildPickHere\('branch'\)/);
  assert.match(fnSrc('ljIronSlice'), /act === 'mine'/);
  assert.match(fnSrc('ljIronSliceStep'), /canMine:/);
});

test('bûcheron, tranche mine : descente de 28 blocs puis branch-mine borné au fer, retour par /home work', async () => {
  const L = require('./lumberjack');
  const calls = [];
  const sb = {
    emit(e) { calls.push(['emit', e.type, e.ctx]); },
    taskToken: { cancelled: false }, TORCH_EVERY: 8,
    ljMineTargetY: L.ljMineTargetY,
    bot: { entity: { position: { x: 0, y: 70, z: 0 } } },
    descentSurvivalTick: async () => {}, branchSurvivalTick: async () => {},
    rebuildPickHere: async () => true,
    descendDiagonal: async (bot, a) => { calls.push(['descend', a.targetY]); bot.entity.position.y = a.targetY; return { ok: true }; },
    branchMine: async (bot, a) => { calls.push(['branch', a.targetY, a.stopOre.items[0], typeof a.onNoPickaxe]); return { ok: true }; },
    finishFurnaceJob: async () => { calls.push(['finish']); },
    homewarp: { goHome: (bot, name, o) => { calls.push(['home', name, o.ctx]); return true; } },
    HOME_WORK: 'work', awaitWarp: async () => {}, Math,
    ljMineDetour: L.ljMineDetour, isWaterFailReason: L.isWaterFailReason, _drownedSites: [], _drownedOffsetSeed: 0,
    Date,
  };
  sb.swallow = sb.swallow || (() => {}); sb.boundedTask = sb.boundedTask || (async (start) => start(sb.taskToken));   // audit 22/12
  vm.createContext(sb);
  run(sb, fnSrc('ljMineSlice') + '\n' + fnSrc('ljMineReturn') + '\nthis.s = ljMineSlice; this.r = ljMineReturn;');
  await sb.s();
  await sb.r();
  assert.deepStrictEqual(calls.filter((c) => c[0] !== 'emit'), [
    ['descend', 42], ['branch', 42, 'raw_iron', 'function'], ['finish'], ['home', 'work', 'lj_mine_return']]);
  assert.ok(calls.some((c) => c[1] === 'work_return'));
});

// ─── CRAFTER DANS LE TROU (22/10) ───────────────────────────────────────────────────────────────
const PIT = (y) => ({ mode: 'pit', depth: 3, anchor: { x: 0.5, y, z: 0.5 } });

test('trou de nuit : bûches en poche, pas de pioche → un craft par pas, SUR PLACE (_inPlace), event night_craft', async () => {
  const sb = sandbox({ items: [{ name: 'oak_log', count: 3 }], pos: { y: 67 } });
  const asked = [];
  sb.craftSmart = async (a) => { asked.push(a); return { ok: true }; };
  assert.strictEqual(await sb.shelterWhileSealed(PIT(67)), null, 'pas encore de pioche : on reste');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(asked)), [{ name: 'oak_planks', count: 3, _inPlace: true }]);
  const ev = sb.events.find((e) => e.type === 'night_craft');
  assert.strictEqual(ev.goal, 'oak_planks');
  assert.strictEqual(ev.ok, true);
});

test('trou de nuit : craft raté → pas retenté cette nuit ; PV critiques → retenté', async () => {
  const sb = sandbox({ items: [{ name: 'oak_planks', count: 12 }], pos: { y: 67 } });
  const asked = [];
  sb.craftSmart = async (a) => { asked.push(a.name); return { ok: false, reason: asked.length === 1 ? 'low_hp_skip' : 'no_table:no_space' }; };
  await sb.shelterWhileSealed(PIT(67));
  await sb.shelterWhileSealed(PIT(67));
  await sb.shelterWhileSealed(PIT(67));
  assert.deepStrictEqual(asked, ['crafting_table', 'crafting_table'], 'low_hp_skip retenté, no_space non');
  assert.ok(sb.events.some((e) => e.type === 'night_craft' && e.ok === false && e.reason === 'no_table:no_space'));
});

test('trou de nuit : PV bas + de quoi manger → manger AVANT tout craft (muré : sealed)', async () => {
  const sb = sandbox({ items: [{ name: 'oak_planks', count: 12 }], pos: { y: 67 }, eats: true });
  sb.craftSmart = async () => { throw new Error('ne doit pas crafter ce pas-ci'); };
  assert.strictEqual(await sb.shelterWhileSealed(PIT(67)), null);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.eatCalls)), [['shelter', { sealed: true }]]);
});

test('trou de nuit : craft refusé à PV critiques → une tentative par minute, pas à chaque pas', async () => {
  const sb = sandbox({ items: [{ name: 'oak_planks', count: 12 }], pos: { y: 67 } });
  const asked = [];
  sb.lowHpBlocked = true;
  sb.craftSmart = async (a) => { asked.push(a.name); return { ok: false, reason: 'low_hp_skip' }; };
  await sb.shelterWhileSealed(PIT(67));
  sb.clock.t += 5000; await sb.shelterWhileSealed(PIT(67));
  sb.clock.t += 5000; await sb.shelterWhileSealed(PIT(67));
  assert.deepStrictEqual(asked, ['crafting_table'], '10 s : une seule tentative');
  assert.strictEqual(sb.events.filter((e) => e.type === 'night_craft').length, 1, 'pas de spam night_craft');
  sb.clock.t += 60000; await sb.shelterWhileSealed(PIT(67));
  assert.deepStrictEqual(asked, ['crafting_table', 'crafting_table'], 'une minute plus tard : on retente');
  sb.lowHpBlocked = false; sb.craftSmart = async (a) => { asked.push(a.name); return { ok: true }; };
  sb.clock.t += 1000; await sb.shelterWhileSealed(PIT(67));
  assert.strictEqual(asked.length, 3, 'PV remontés : craft tout de suite');
});

test('trou de nuit : pioche en main → leave_down, surface = fond + profondeur, puis tryNightWork depuis l abri (hostile ignoré)', async () => {
  const sb = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }], pos: { y: 67 }, threats: [{ x: 1, y: 70, z: 1 }] });
  assert.strictEqual(await sb.shelterWhileSealed(PIT(67)), 'leave_down');
  const ho = sb.shelterCraft().handoff;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ho)), { surfaceY: 70, cellMode: 'pit' });
  assert.strictEqual(await sb.tryNightWork({ fromShelter: ho }), true);
  assert.strictEqual(sb.fled, undefined, 'pas de fuite : l hostile est au-dessus du toit');
  assert.strictEqual(sb.descended.targetY, 58, '12 sous la SURFACE');
  assert.ok(sb.events.some((e) => e.type === 'night_work' && e.phase === 'from_shelter' && e.target === 58));
  assert.ok(sb.events.some((e) => e.type === 'night_work' && e.phase === 'sealed'));
});

test('trou de nuit : cellule murée, pioche en main, personne autour → il descend au lieu d attendre l aube (dig1/NethBot2, 8 min)', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], pos: { y: 77 } });
  assert.strictEqual(await sb.shelterWhileSealed({ mode: 'walled', depth: 0, anchor: { x: 0.5, y: 77, z: 0.5 } }), 'leave_down');
  assert.strictEqual(await sb.tryNightWork({ fromShelter: sb.shelterCraft().handoff }), true);
  assert.strictEqual(sb.descended.targetY, 65);
});

test('trou de nuit : cellule murée avec un hostile à 9 blocs, cartographe, hors lockdown → jamais de descente', async () => {
  const a = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }], pos: { y: 67 } });
  a._nearestThreatDist = () => 9;
  assert.strictEqual(await a.shelterWhileSealed({ mode: 'walled', depth: 0, anchor: { x: 0.5, y: 67, z: 0.5 } }), null);
  const b = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }], pos: { y: 67 } });
  b.IS_MAPPER = true;
  assert.strictEqual(await b.shelterWhileSealed(PIT(67)), null);
  const c = sandbox({ lockdown: false, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], items: [{ name: 'oak_log', count: 3 }], pos: { y: 67 } });
  c.craftSmart = async () => { throw new Error('ne doit pas crafter'); };
  assert.strictEqual(await c.shelterWhileSealed(PIT(67)), null);
});

test('câblage : l abri reçoit whileSealed, maybeNightShelter enchaîne tryNightWork({ fromShelter }), les crafts ne marchent pas', () => {
  const m = fnSrc('maybeNightShelter');
  assert.match(m, /whileSealed: shelterWhileSealed/);
  assert.match(m, /sres\.handoff === 'night_work'/);
  assert.match(m, /await tryNightWork\(\{ fromShelter: ho \}\)/);
  assert.match(m, /sres\.handoff === 'food_call'[^]*foodGiftOnFoot\(pick, _lifeGen, true\)/);   // porter à manger depuis son trou
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, 'skills/shelter.js'), 'utf8'), /act === 'leave_food'[^]*handoff: 'food_call'/);
  const w = fnSrc('withCraftingTable');
  assert.match(w, /inPlace \? TABLE_REACH : tableSeekDist\(\)/);
  assert.match(w, /const spot = inPlace \? null : findLandTarget/);
  assert.match(w, /tableSeen: !inPlace &&/);
  assert.match(fnSrc('_craftSmartRaw'), /withCraftingTable\(\(\) => craftItem\(bot, args\), \{ inPlace, stay: /);
});

// ─── FOUR DE MINE DURABLE (22/10, NethBot1/3 : 44 + 13 minerais de fer laissés dans des fours) ──────────
test('four de mine : persisté dans le mémo base au lancement, effacé au ramassage', async () => {
  const sb = sandbox({ pos: { y: 16 }, world: { '1,16,0': 'furnace' },
    items: [{ name: 'raw_iron', count: 9 }, { name: 'furnace', count: 1 }, { name: 'coal', count: 4 }], memo: { base: { x: 1 } } });
  await sb.furnaceJobTick();
  assert.ok(sb.memo.furnaceJob, 'job écrit dans le mémo');
  assert.strictEqual(sb.memo.furnaceJob.count, 9);
  assert.deepStrictEqual(sb.memo.base, { x: 1 }, 'fusion : le reste du mémo est gardé');
  sb.clock.t += 95000;
  await sb.furnaceJobTick();
  assert.strictEqual(sb.job(), null);
  assert.strictEqual(sb.memo.furnaceJob, undefined, 'effacé une fois ramassé');
});

test('four de mine : relance du process → le job est relu du mémo (une seule fois)', () => {
  const job = { pos: { x: 1, y: 16, z: 0 }, count: 13, at: T0 - 60000, readyAt: T0 + 70000 };
  const sb = sandbox({ memo: { furnaceJob: job } });
  sb.restoreFurnaceJob();
  assert.deepStrictEqual(sb.job(), job);
  assert.ok(sb.events.some((e) => e.type === 'smelt_while_mining' && e.phase === 'restored' && e.count === 13));
});

test('four de mine : chunk pas chargé → PAS perdu, job gardé et re-tenté dans 3 min', async () => {
  const job = { pos: { x: 1, y: 16, z: 0 }, count: 13, at: T0 - 200000, readyAt: T0 - 60000 };
  const sb = sandbox({ pos: { y: 16 }, memo: { furnaceJob: job } });
  sb.restoreFurnaceJob();
  sb.bot.blockAt = () => null;
  assert.strictEqual(await sb.collectFurnaceJob('goal'), false);
  assert.ok(sb.job(), 'job gardé');
  assert.ok(!sb.events.some((e) => e.phase === 'lost'));
  assert.ok(sb.events.some((e) => e.phase === 'open_failed' && e.reason === 'unloaded'));
  assert.ok(sb.job().retryAt > T0);
  sb.events.length = 0;
  assert.strictEqual(await sb.collectFurnaceJob('goal'), false);
  assert.strictEqual(sb.events.length, 0, 'pas de nouvel essai avant 3 min');
});

test('four de mine 40 blocs plus bas, chantier `work` à côté → /home work puis ramassage', async () => {
  const job = { pos: { x: 1, y: 26, z: 0 }, count: 14, at: T0 - 200000, readyAt: T0 - 60000 };
  const sb = sandbox({ pos: { x: 3, y: 66, z: 1 }, world: { '1,26,0': 'furnace' }, memo: { furnaceJob: job },
    workPos: { x: 3, z: 2 }, warpTo: { x: 2.5, y: 26, z: 1.5 } });
  sb.restoreFurnaceJob();
  assert.strictEqual(sb.furnaceJobNear(), true, '40 blocs : à portée');
  assert.strictEqual(await sb.collectFurnaceJob('goal'), true);
  assert.strictEqual(sb.warps, 1);
  assert.strictEqual(sb.job(), null);
  assert.ok(sb.events.some((e) => e.phase === 'collect' && e.ingots === 9));
});

test('four de mine loin sans raccourci : ni oublié, ni ouvert à distance ; ne bloque plus les autres fours', async () => {
  const job = { pos: { x: 1, y: 16, z: 0 }, count: 13, at: T0 - 200000, readyAt: T0 - 60000 };
  const sb = sandbox({ pos: { x: 300, y: 64, z: 0 }, world: { '1,16,0': 'furnace' }, memo: { furnaceJob: job } });
  sb.restoreFurnaceJob();
  await sb.finishFurnaceJob('goal');
  assert.ok(sb.job(), 'gardé');
  assert.strictEqual(sb.furnace, undefined, 'aucune ouverture tentée');
  assert.strictEqual(sb.furnaceJobNear(), false);
});


// ─── CHRONO ZÉRO → ARMURE, itération 4 (26/10) ─────────────────────────────────────────────────────
test('nuit : descente de surface ratée → depuis le fond du puits, UNE nouvelle descente (puis plus rien)', async () => {
  const sb = sandbox({ descentFails: true, items: [{ name: 'stone_pickaxe', count: 1 }], pos: { y: 70 } });
  assert.strictEqual(await sb.tryNightWork(), false, 'surface : water_ahead');
  // l'abri historique : puits de 3, bot au fond à 67, plus rien à crafter
  sb.bot.entity.position.y = 67;
  assert.strictEqual(await sb.shelterWhileSealed(PIT(67)), 'leave_down', 'le puits est un départ neuf');
  const ho = sb.shelterCraft().handoff;
  sb.descended = undefined;
  assert.strictEqual(await sb.tryNightWork({ fromShelter: ho }), false, 'ratée aussi (même banc)');
  assert.ok(sb.descended, 'la descente depuis le puits a bien été tentée');
  assert.strictEqual(await sb.shelterWhileSealed(PIT(67)), null, 'une seule depuis le puits par nuit');
  sb.descended = undefined;
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.strictEqual(sb.descended, undefined, 'ni de nouvelle descente de surface');
});

test('nuit : descendu dans la poche, iron_cave vers une grappe au-dessus = différé ; une grappe à hauteur, non', async () => {
  const sb = sandbox({ world: { '-1,59,0': 'air', '0,60,0': 'air' } });
  assert.strictEqual(await sb.tryNightWork(), true);           // poche à 58
  const g = { name: 'iron_cave', skill: 'caveIron' };
  assert.strictEqual(sb.nightSkipGoal(g, { ironCave: { x: 10, y: 72, z: 0 } }), true);
  assert.ok(sb.events.some((e) => e.type === 'night_defer' && e.goal === 'iron_cave'));
  assert.strictEqual(sb.nightSkipGoal(g, { ironCave: { x: 10, y: 59, z: 0 } }), false);
  assert.strictEqual(sb.nightSkipGoal(g, {}), false, 'sans grappe : rien de changé');
  assert.strictEqual(sb.nightSkipGoal(g), false);
});

test('câblage : mountainIronForPlanner passe underground à mountainGate et borne la nuit (portée, montée)', () => {
  const f = fnSrc('mountainIronForPlanner');
  assert.match(f, /underground = night && typeof nightUndergroundNow === 'function' && nightUndergroundNow\(\)/);
  assert.match(f, /night, worn, inWater, underground,/);
  assert.match(f, /maxClimb: nightPocket \? mountainIronPick\.MOUNTAIN_NIGHT_MAX_CLIMB : undefined/);
  assert.match(SRC, /^let _nightWorkShelterTriedNight = null;/m);
});

// ─── LE BOIS ET LA NUIT (22/12) ────────────────────────────────────────────────────────────────
test('sous terre la nuit sans bûche : planches, table, bâtons et minage sans pioche différés (56 `planks:not_found`)', () => {
  const sb = sandbox({ pos: { y: -23 } });
  const ctx = { inv: {}, hasTable: false };
  for (const g of [{ name: 'logs', skill: 'gatherLog' }, { name: 'planks', skill: 'craftPlanks' }, { name: 'crafting_table', skill: 'craft' },
    { name: 'sticks', skill: 'craft' }, { name: 'wooden_pickaxe', skill: 'craft' }, { name: 'cobble_pick', skill: 'gather' }]) {
    assert.strictEqual(sb.nightSkipGoal(g, ctx), true, g.name);
  }
  const { firstUnmet, IRON_CHAIN } = require('./goals');
  assert.strictEqual(firstUnmet(IRON_CHAIN, { inv: {}, worn: [], y: -23 }, (g, c) => sb.nightSkipGoal(g, c)).name, 'logs', 'tout différé → il attend, pas de rafale');
  assert.strictEqual(sb.nightSkipGoal({ name: 'planks', skill: 'craftPlanks' }, { inv: { oak_log: 3 } }), false, '3 bûches : de quoi aller jusqu à la pioche');
  assert.strictEqual(sb.nightSkipGoal({ name: 'planks', skill: 'craftPlanks' }, { inv: { oak_log: 2 } }), true, '2 bûches : pas de pioche au bout');
  assert.strictEqual(sb.nightSkipGoal({ name: 'cobble_pick', skill: 'gather' }, { inv: { wooden_pickaxe: 1 } }), false);
  assert.strictEqual(sb.nightSkipGoal({ name: 'x', skill: 'ensureArmor' }, { inv: { iron_ingot: 5 } }), false, 'forge avec le fer en poche');
  assert.strictEqual(sb.nightSkipGoal({ name: 'stone_pickaxe', skill: 'craft' }, { inv: { cobblestone: 3, stick: 2 } }), false);
  const day = sandbox({ lockdown: false, pos: { y: -23 } });
  assert.strictEqual(day.nightSkipGoal({ name: 'planks', skill: 'craftPlanks' }, ctx), false);
});

function handSb(o = {}) {
  const parent = { cancelled: false };
  const clock = { t: T0 };
  const skillTok = { cancelled: false, skillParent: parent };
  const sb = { events: [], emit: (e) => sb.events.push(e), Date: { now: () => clock.t }, parent, skillTok, stops: 0,
    _nightHold: o.hold || 0, _nightWorkRun: null, _nightDash: { busy: false }, _nightPreempted: null,
    _skillInFlight: o.idle ? 0 : 1, _curGoal: o.idle ? null : { name: o.goal || 'logs', skill: o.skill || 'gatherLog' },
    nightLockdownNow: () => true, nightUndergroundNow: () => !!o.under, _foodTripBusy: false, _huntCookBusy: o.hunt ? 1 : 0, _armorBusy: false,
    isInWater: () => false, bot: {}, taskToken: skillTok, criticalGesture: () => false, stopMotion: () => { sb.stops++; },
    sleep: async (ms) => { clock.t += ms; if (!o.stuck && skillTok.cancelled) sb._curGoal = null; } };
  vm.createContext(sb);
  run(sb, constSrc('NIGHT_HAND_WAIT_MS') + '\n' + fnSrc('nightHandToPlanner') + '\nthis.f = nightHandToPlanner;');
  return sb;
}
test('nuit : le minuteur coupe le skill en cours et laisse le planner s abriter ; jamais le jeton du planner', async () => {
  const a = handSb();
  assert.strictEqual(await a.f(), true);
  assert.strictEqual(a.skillTok.cancelled, true);
  assert.strictEqual(a.parent.cancelled, false);
  assert.strictEqual(a._nightPreempted, 'logs');
  assert.ok(a.events.some((e) => e.type === 'night_preempt' && e.goal === 'logs'));
  assert.strictEqual(await handSb({ stuck: true }).f(), false, 'skill qui ne sort pas en 12 s → abri d ici, comme avant');
  assert.strictEqual(await handSb({ idle: true }).f(), false, 'personne aux commandes → abri d ici');
  assert.strictEqual(await handSb({ idle: true, hold: 1 }).f(), true, 'le planner tient déjà la nuit');
  const d = handSb({ skill: 'descendDiagonal' });
  assert.strictEqual(await d.f(), true);
  assert.strictEqual(d.skillTok.cancelled, false, 'il descend déjà : on ne le coupe pas');
  const h = handSb({ hunt: true });
  assert.strictEqual(await h.f(), false);
  assert.strictEqual(h.skillTok.cancelled, false, 'chasse : inchangé');
});

test('courte coupe de nuit : arbre proche, rien autour, 2 essais ; sinon l abri', () => {
  const b = { hasPick: false, planksEq: 0, treeDist: 9, hp: 20, threatDist: null, tries: 0 };
  const w = (o) => NW.nightWoodDash(Object.assign({}, b, o));
  assert.strictEqual(w({}).go, true);
  for (const [o, why] of [[{ hasPick: true }, 'has_pick'], [{ planksEq: 12 }, 'has_wood'], [{ underground: true }, 'place'], [{ inWater: true }, 'place'],
    [{ tries: 2 }, 'tried'], [{ hp: 9 }, 'low_hp'], [{ hp: undefined }, 'low_hp'], [{ threatDist: 14 }, 'threat'], [{ treeDist: 31 }, 'no_tree'],
    [{ treeDist: null }, 'no_tree'], [{ isMapper: true }, 'role']]) assert.deepStrictEqual(w(o), { go: false, why }, why);
});

test('coupe de nuit, nu : 40 blocs, 5 essais, monstres en vue seulement ; affamé ou riche, la règle d avant', () => {
  const b = { hasPick: false, planksEq: 0, treeDist: 33, hp: 20, food: 20, threatDist: 6, seenDist: null, tries: 3, bare: true };
  const w = (o) => NW.nightWoodDash(Object.assign({}, b, o));
  assert.strictEqual(w({}).go, true);
  assert.ok(w({}).reach >= 40);
  for (const [o, why] of [[{ treeDist: 41 }, 'no_tree'], [{ tries: 5 }, 'tried'], [{ seenDist: 14 }, 'threat'], [{ hp: 11 }, 'low_hp'], [{ food: 6, tries: 2 }, 'tried'],
    [{ bare: false, tries: 0 }, 'threat'], [{ bare: false, tries: 0, threatDist: null }, 'no_tree']]) assert.deepStrictEqual(w(o), { go: false, why }, JSON.stringify(o));
});

/** Le bot de la coupe de nuit : `trees` = troncs [x, y du pied, z, posé au sol ?], `mobs` = monstres [nom, x, y, z, en vue ?]. */
function dashSandbox(o = {}) {
  const items = o.items || [];
  const logs = {};
  const solid = new Set();
  for (const [x, y, z, ground = true] of o.trees || []) { for (let k = 0; k < 5; k++) logs[`${x},${y + k},${z}`] = true; if (ground) solid.add(`${x},${y - 1},${z}`); }
  const V = (x, y, z) => ({ x, y, z, floored: () => V(Math.floor(x), Math.floor(y), Math.floor(z)) });
  const sb = { events: [], emit: (e) => sb.events.push(e), Date, Object, Math, Map, Number, taskToken: { cancelled: false }, _skillInFlight: 0,
    _nightDash: { night: null, tries: 0, busy: false }, _nightId: () => 1, buildCtxInv: require('./goals').buildCtxInv, logCount: require('./lumberjack').logCount,
    nightWoodDash: NW.nightWoodDash, isInWater: () => false, nightUndergroundNow: () => false, woodThreatNow: () => null, IS_MAPPER: false, RANGED: new Set(['skeleton', 'stray', 'witch']),
    isLumberjackObjective: () => false, swallow: (c, e) => { throw e; }, boundedTask: async (f, ms) => { sb.ms = ms; return f({}); },
    _wornArmor: () => new Set(o.worn || []), deathLoot: require('./deathLoot'), trunksOf: require('./skills/fellTree').trunksOf,
    deadBlockIsLive: require('./skills/gather').deadBlockIsLive, realThreat: require('./threatgate').realThreat, isThreatHostile: () => true,
    vec3Lib: V, NIGHT_WALLED_FOE_FLOOR: NW.NIGHT_WALLED_FOE_FLOOR, NIGHT_DASH_THREAT_DIST: NW.NIGHT_DASH_THREAT_DIST, NIGHT_BARE_MELEE_DIST: NW.NIGHT_BARE_MELEE_DIST,
    canSeeEntityNow: (e) => e.seen, respawnThreatsNow: () => Object.values(sb.bot.entities).map((e) => e.position),
    gather: async (b, a) => { sb.args = a; if (o.onGather) o.onGather(sb, a); if (o.gatherFails) return { ok: false, reason: 'not_found' }; items.push({ name: 'oak_log', count: 5 }); return { ok: true, got: 5 }; },
    bot: { health: o.hp || 20, food: o.food != null ? o.food : 20, entity: { position: V(98.5, 63, 79.5) }, inventory: { items: () => items },
      registry: { blocksByName: { oak_log: { id: 17, name: 'oak_log' }, dirt: { id: 3, name: 'dirt' } } },
      entities: Object.fromEntries((o.mobs || []).map(([name, x, y, z, seen = true], i) => [i, { id: i, name, position: V(x, y, z), seen, height: 1.9 }])),
      findBlocks: ({ maxDistance }) => Object.keys(logs).map((k) => k.split(',').map(Number)).filter(([x, y, z]) => Math.hypot(x - 98, y - 63, z - 79) <= maxDistance).map(([x, y, z]) => V(x, y, z)),
      blockAt: (v) => { const k = `${v.x},${v.y},${v.z}`; return logs[k] ? { name: 'oak_log', boundingBox: 'block' } : solid.has(k) ? { name: 'grass_block', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }; } } };
  vm.createContext(sb);
  run(sb, [constSrc('_nightTree'), fnSrc('_nearestThreatDist'), fnSrc('_shelterFoeDist'), fnSrc('_seenThreatDist'), fnSrc('bareNow'), fnSrc('trunksNear'), fnSrc('nightTreeDist'), fnSrc('bareThreatNow'),
    fnSrc('nightDashPlanNow'), fnSrc('nightWoodDashStep'), 'this.f = nightWoodDashStep; this.plan = nightDashPlanNow; this.danger = bareThreatNow;'].join('\n'));
  return sb;
}

test('courte coupe de nuit : câblée avant l abri, abat l arbre, trace night_wood', async () => {
  const sb = dashSandbox({ trees: [[105, 63, 82]] });
  assert.strictEqual(await sb.f(), true);
  assert.strictEqual(sb.args.fell, true);
  assert.strictEqual(sb.args.explore, false);
  assert.strictEqual(sb.events[0].type, 'night_wood');
  assert.strictEqual(await sb.f(), false, 'du bois en poche : plus rien à couper');
  assert.match(fnSrc('_duskDeepStep'), /plan\.why === 'no_pick'[^\n]*await nightWoodDashStep\(\)/);
  assert.match(fnSrc('regroupNightGuard'), /await nightHandToPlanner\(\)\) return true/);
});

test('nu, rien à perdre (carteC7/NethBot2) : il va jusqu à 40 blocs, cinq fois par nuit, sans compter les monstres des grottes', async () => {
  const far = [[81, 64, 91], [77, 64, 66]];                      // les arbres vus à l'aube, à 21 et 25 blocs
  const sb = dashSandbox({ trees: far, mobs: [['zombie', 98, 40, 80, false], ['zombie', 104, 63, 79, false]] });
  assert.strictEqual(await sb.f(), true);
  assert.ok(sb.args.maxDistance >= 40, 'la récolte cherche au moins aussi loin que le plan');
  const ev = sb.events.find((e) => e.type === 'night_wood');
  assert.deepStrictEqual([ev.bare, ev.dist, ev.ok], [true, 21, true]);
  const rich = dashSandbox({ trees: far, items: [{ name: 'iron_ingot', count: 9 }] });
  assert.strictEqual(await rich.f(), false, 'du fer en poche : la règle prudente, 20 blocs');
  assert.deepStrictEqual(rich.events.map((e) => [e.type, e.why]), [['night_wood_skip', 'no_tree']]);
  assert.strictEqual(await dashSandbox({ trees: far, worn: ['head'] }).f(), false, 'une pièce portée');
  assert.strictEqual(await dashSandbox({ trees: far, food: 5 }).f(), false, 'trop faim pour courir');
  const no = dashSandbox({ trees: far, gatherFails: true });
  for (let k = 0; k < 8; k++) await no.f();
  assert.strictEqual(no._nightDash.tries, 5);
});

test('nu, de nuit : un monstre EN VUE l arrête ; du bois qui flotte ou un arbre déjà raté ne comptent pas', () => {
  const near = [[90, 63, 79]];
  assert.strictEqual(dashSandbox({ trees: near }).plan().go, true);
  assert.strictEqual(dashSandbox({ trees: near, mobs: [['zombie', 98, 63, 92]] }).plan().why, 'threat');
  assert.strictEqual(dashSandbox({ trees: [[95, 73, 92, false]] }).plan().why, 'no_tree', 'restes de feuillage');
  const dead = dashSandbox({ trees: near });
  dead.bot._mcaDeadBlocks = new Map([['90,63,79', Date.now()]]);
  assert.strictEqual(dead.plan().why, 'no_tree', 'raté il y a un instant');
});

test('nu, en pleine coupe : un zombie à 12 blocs ne l arrête pas, à 7 si ; un squelette en vue à 14 oui', () => {
  const at = (name, d, seen) => { const s = dashSandbox({ mobs: [[name, 98.5, 63, 79.5 + d, seen]] }); return !!s.danger(); };
  assert.strictEqual(at('zombie', 12), false);
  assert.strictEqual(at('zombie', 7), true);
  assert.strictEqual(at('skeleton', 14), true);
});

test('abri de jour : la lumière du CIEL compte (31 min d abris en plein soleil sur 11 parties)', () => {
  assert.match(fnSrc('maybeNightShelter'), /Math\.max\(b\.light, Number\.isFinite\(b\.skyLight\) \? b\.skyLight : 0\)/);
});

// ─── UN SEUL MAÎTRE POUR LA DESCENTE DE NUIT (22/12) ───────────────────────────────────────────────
// comb1 B1, minute 10,93, tout dans la même seconde : `regroup_caution` (timer) → `night_work descend`,
// `mountain_iron done`, `night_hold` (planner) → `shelter dig_in`, `night_work failed no_progress`.
test('descente de nuit : le timer descend, le planner arrive → il attend le MÊME résultat, une seule descente', async () => {
  let free; const gate = new Promise((r) => { free = r; });
  const sb = sandbox({ descendWait: gate });
  const timer = sb.tryNightWork();
  const planner = sb.tryNightWork();
  await new Promise((r) => setImmediate(r));
  free();
  assert.deepStrictEqual(await Promise.all([timer, planner]), [true, true]);
  assert.strictEqual(sb.descents, 1);
});

test('descente de nuit : un skill du planner tourne encore → son jeton est annulé, on descend une fois sorti', async () => {
  const sb = sandbox({});
  const parent = sb.taskToken;
  const skill = { cancelled: false, skillParent: parent };
  sb.taskToken = skill; sb._skillInFlight = 1;
  const seen = [];
  const sleep0 = sb.sleep;
  sb.sleep = async (ms) => {
    await sleep0(ms);
    if (skill.cancelled && sb._skillInFlight) { seen.push(sb.descents || 0); sb._skillInFlight = 0; sb.taskToken = parent; }
  };
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.strictEqual(skill.cancelled, true);
  assert.strictEqual(parent.cancelled, false, 'le planner, lui, continue');
  assert.deepStrictEqual(seen, [0], 'aucune descente avant la sortie du skill');
});

test('descente de nuit : skill qui ne sort pas → pas de descente, essai NON consommé, event busy', async () => {
  const sb = sandbox({});
  sb._skillInFlight = 1; sb._curGoal = { name: 'descend_y16', skill: 'descendDiagonal', at: 0 };
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.strictEqual(sb.descents, undefined);
  const busy = sb.events.find((e) => e.type === 'night_work' && e.phase === 'busy');
  assert.deepStrictEqual([busy.skill, busy.dig], ['descendDiagonal', null], 'l event dit ce qui bloque');
  sb._skillInFlight = 0;
  assert.strictEqual(await sb.tryNightWork(), true, 'mains libres : il descend');
});

test('descente de nuit : no_progress puis dig_failed (ref5 B2) → un autre cap à chaque fois, 3e essai réussi', async () => {
  const sb = sandbox({ failFirst: ['no_progress', 'dig_failed'] });
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.strictEqual(sb.descents, 3);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.looks)), [1.57, 3.14]);
  assert.ok(!sb.events.some((e) => e.phase === 'failed'));
});

test('descente de nuit : pioche cassée → pas de relance', async () => {
  const sb = sandbox({ failFirst: ['no_pickaxe', 'no_pickaxe', 'no_pickaxe'] });
  assert.strictEqual(await sb.tryNightWork(), false);
  assert.strictEqual(sb.descents, 1);
});

test('descente de nuit : mort, puis réapparu à la base plus bas que cette montagne → en surface, pas « sous terre » (23/12, carteC10/NethBot2)', async () => {
  const world = {};
  for (let y = 50; y < 100; y++) world[`98,${y},79`] = 'air';
  const sb = sandbox({ world });
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.strictEqual(sb.nightUndergroundNow(), true, 'dans sa poche, sous la roche');
  Object.assign(sb.bot.entity.position, { x: 98.5, y: 58, z: 79.5 });
  assert.strictEqual(sb.nightUndergroundNow(), false, 'le ciel au-dessus : il est dehors');
  assert.strictEqual(sb.nightSkipGoal({ name: 'logs', skill: 'gatherLog' }), false, 'plus aucun but reporté à l aube');
});

test('descente de nuit : remonté après une descente réussie (comb3 B1) → il redescend au lieu d attendre l aube', async () => {
  const sb = sandbox({});
  assert.strictEqual(await sb.tryNightWork(), true);
  sb.bot.entity.position.y = 70; sb.clock.t += 60000;
  assert.strictEqual(sb.nightUndergroundNow(), false);
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.strictEqual(sb.descents, 2);
});

test('câblage 22/12 : l abri rejoint la descente en cours ; PV critiques sans pioche = récupération ; chantier de surface oublié', () => {
  assert.match(fnSrc('maybeNightShelter'), /down = await _nightWorkRun;[\s\S]*if \(down\) return true;/);
  const g = fnSrc('runGoalSkill');
  assert.match(g, /if \(isLowHpSkip\(why\)\) return \{ ok: false, reason: why \};/);
  assert.match(g, /_py >= 45\) \{ _workSet = false; emit\(\{ type: 'work_not_deep'/);
  assert.match(g, /r && r\.ok && !r\.cancelled\)/);
  assert.match(fnSrc('descendDiagonal'), /maxTurns: 6/);
  assert.match(SRC, /isLowHpSkip[\s\S]{0,400}require\('\.\/lowhp'\)/);
});

test('nuit au travail : tombé dans une mare → il en sort AVANT le cap suivant (23/12, rdvp1/NethBot1)', async () => {
  const sb = sandbox({ failFirst: ['water_ahead'] });
  let wet = false; const order = [];
  const dd = sb.descendDiagonal;
  sb.descendDiagonal = async (b, a) => { order.push('descente'); const r = await dd(b, a); wet = !r.ok; return r; };
  sb.isInWater = () => wet;
  sb.escapeWater = async () => { order.push('sortie'); wet = false; };
  assert.strictEqual(await sb.tryNightWork(), true);
  assert.deepStrictEqual(order, ['descente', 'sortie', 'descente']);
});

// ─── LA NUIT À L'ABRI SERT (23/12, fin1/NethBot2 : 2 pièces, 12 fers bruts, 7,3 min muré sans rien faire) ──────
const TWO = ['iron_boots', 'iron_helmet'];
const FIN1 = () => [{ name: 'stone_pickaxe', count: 1 }, { name: 'stone_sword', count: 1 }, { name: 'raw_iron', count: 12 },
  { name: 'furnace', count: 1 }, { name: 'coal', count: 2 }, { name: 'torch', count: 16 }];
/** L'abri de fin1 : 2 pièces portées, donc hors discipline de nuit ; four posé à (1, 99, 0). */
function fin1(o = {}) {
  const sb = sandbox(Object.assign({ lockdown: false, worn: TWO, items: FIN1(), pos: { y: 99 } }, o));
  const cnt = (n) => sb.items.reduce((s, i) => s + (i.name === n ? i.count : 0), 0);
  const drop = (n) => { sb.items = sb.items.filter((i) => i.name !== n); };
  let furnaceAt = false;
  sb.bot.health = 20;
  sb.asked = [];
  sb.placeBlockNear = async (b, name, opt) => { sb.asked.push([name, opt]); furnaceAt = true; drop('furnace'); return { ok: true, pos: { x: 1, y: 99, z: 0 } }; };
  sb.reclaimBlock = async () => { sb.reclaimed = true; furnaceAt = false; sb.items.push({ name: 'furnace', count: 1 }); return true; };
  const at = sb.bot.blockAt;
  sb.bot.blockAt = (v) => (furnaceAt && v.x === 1 && v.y === 99 && v.z === 0 ? { name: 'furnace', boundingBox: 'block', position: v } : at(v));
  const open = sb.bot.openFurnace;
  sb.bot.openFurnace = async () => { const f = await open(); const put = f.putInput; f.putInput = async (...a) => { await put(...a); drop('raw_iron'); }; return f; };
  sb.forgeSig = () => ({ ingots: cnt('iron_ingot'), raw: cnt('raw_iron'), nextCost: 7, ironKeep: 0 });
  sb.ironNeedNow = () => 15;
  sb.forged = [];
  sb._forgeRun = async (where, plan, opts) => { sb.forged.push([where, plan.act, opts]); drop('iron_ingot'); };
  return sb;
}

test('abri, 2 pièces : 12 fers bruts et 2 charbons → la fonte part au premier pas, sans marcher', async () => {
  const sb = fin1();
  sb.stepAsideForTable = async () => { throw new Error('jamais de marche depuis l abri'); };
  sb.findLandTarget = () => { throw new Error('jamais de marche depuis l abri'); };
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), null);
  const st = sb.events.find((e) => e.type === 'smelt_while_mining' && e.phase === 'start');
  assert.ok(st, 'four posé et chargé');
  assert.strictEqual(st.raw, 12);
  assert.strictEqual(sb.asked[0][0], 'furnace');
});

test('abri : un four laissé à 200 blocs est gardé en mémoire et n empêche pas d en charger un ici', async () => {
  const sb = fin1({ memo: { furnaceJob: { pos: { x: 200, y: 64, z: 0 }, count: 5, at: T0 - 200000, readyAt: T0 - 60000 } } });
  sb.restoreFurnaceJob();
  assert.ok(sb.job());
  await sb.shelterWhileSealed(PIT(99));
  assert.strictEqual(sb.job().count, 12);
  assert.ok(sb.events.some((e) => e.phase === 'parked' && e.count === 5));
});

test('abri, 2 pièces : ça cuit → on reste ; cuit → four repris, pièce forgée sur place, puis on descend', async () => {
  const sb = fin1();
  await sb.shelterWhileSealed(PIT(99));
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), null, 'ça cuit : on reste');
  assert.ok(sb.job());
  sb.clock.t += 130000;
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), null);
  assert.strictEqual(sb.job(), null, 'four vidé');
  assert.strictEqual(sb.reclaimed, true);
  assert.strictEqual(sb.forged.length, 0, 'un geste par pas');
  await sb.shelterWhileSealed(PIT(99));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.forged)), [['shelter', 'craft', { ironKeep: 0, noSmelt: true, inPlace: true }]]);
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), 'leave_down', 'plus rien à fondre, il manque du fer');
});

test('abri, 2 pièces, rien en poche, y 102 → descendre travailler, buts de surface différés', async () => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  assert.strictEqual(sb.nightTuckedNow(), false, 'en surface : rien de changé');
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), 'leave_down');
  assert.strictEqual(await sb.tryNightWork({ fromShelter: sb.shelterCraft().handoff }), true);
  assert.strictEqual(sb.descended.targetY, 90);
  assert.strictEqual(sb.nightTuckedNow(), true);
  assert.strictEqual(sb.nightSkipGoal({ name: 'plank_buffer', skill: 'gatherLog' }), true);
  assert.strictEqual(sb.nightSkipGoal({ name: 'iron_deep', skill: 'branchMine' }), false);
  sb._wornArmor = () => new Set(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']);
  assert.strictEqual(sb.nightTuckedNow(), false, 'complet : libre');
});

// carteB3 (23/12) : 6 et 7,6 PV, poche vide, faim < 18, 5 à 9 min d'attente sans reprendre un PV.
const hurtAt = (o = {}) => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  Object.assign(sb.bot, { health: 7, food: 14, username: 'moi' }, o.bot);
  delete o.bot;
  Object.assign(sb, { points: 0, mates: [], shelterWaitWhy: NW.shelterWaitWhy, foodPoints: () => sb.points, buildCtxInv: () => ({}), presence: { list: () => sb.mates },
    isAllowed: () => true, whitelist: [], foodMatesNear: (m) => m, pickFoodDonor: require('./hungerFirst').pickFoodDonor }, o);
  return sb;
};
const PITA = PIT(99);

test('abri, blessé, rien à manger, faim < 18 → il descend tout de suite, et l event dit pourquoi', async () => {
  const sb = hurtAt();
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
  const ho = sb.shelterCraft().handoff;
  assert.strictEqual(ho.why, 'no_regen');
  assert.strictEqual(await sb.tryNightWork({ fromShelter: ho }), true);
  const ev = sb.events.find((e) => e.type === 'night_work' && e.phase === 'from_shelter');
  assert.deepStrictEqual([ev.hp, ev.food, ev.why], [7, 14, 'no_regen']);
});

// carteC9/NethBot1, 13,70 à 18,70 : 3,3 PV, faim 12, poche vide ; `night_craft torch low_hp_skip` une fois par minute, et le pas
// s'arrêtait là : la décision de partir, juste en dessous, n'était jamais atteinte. Nourri 7 min plus tard, à l'aube.
test('abri, blessé : un craft refusé pour ses PV n empêche plus de décider de partir', async () => {
  const sb = hurtAt({ bot: { health: 7, food: 12 } });
  sb.items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'coal', count: 3 }, { name: 'stick', count: 4 }];
  const asked = [];
  sb.craftSmart = async (a) => { asked.push(a.name); return { ok: false, reason: 'low_hp_skip' }; };
  sb.lowHpBlocked = true;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
  assert.strictEqual(sb.shelterCraft().handoff.why, 'no_regen');
  assert.deepStrictEqual(asked, ['torch']);
  sb.clock.t += 5000;                                       // refus déjà noté : pas de second essai, et toujours la même décision
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
  assert.deepStrictEqual(asked, ['torch']);
});

test('abri, 3,3 PV et rien à manger → il attend l aube ou un don : descendre miner à ces PV l a tué (escp1/NethBot1)', async () => {
  const sb = hurtAt({ bot: { health: 3.3, food: 12 } });
  sb.dyingNow = () => sb.bot.health < 6;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), null);
  sb.nightLockdownNow = () => true;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), null, 'nu de nuit non plus');
  sb.nightLockdownNow = () => false;
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'shelter_wait').map((e) => e.why), ['dying']);
  sb.bot.health = 7;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
});

test('abri, blessé mais ça remonte (faim 18) → rester ; plus un PV en 30 s → descendre', async () => {
  const sb = hurtAt({ bot: { health: 5, food: 19 } });
  for (let i = 0; i < 4; i++) {
    assert.strictEqual(await sb.shelterWhileSealed(PITA), null, 'PV ' + sb.bot.health);
    sb.clock.t += 20000; sb.bot.health += 1;
  }
  assert.strictEqual(sb.events.filter((e) => e.type === 'shelter_wait' && e.why === 'regen').length, 1, 'dit une fois');
  assert.strictEqual(await sb.shelterWhileSealed(PITA), null);
  sb.clock.t += 31000;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
});

test('abri, blessé : un équipier a de quoi → 45 s, pas davantage', async () => {
  const sb = hurtAt();
  sb.mates = [{ name: 'B', at: T0 + 60000, foodStock: 40 }];
  assert.strictEqual(await sb.shelterWhileSealed(PITA), null);
  sb.clock.t += 40000;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), null);
  sb.clock.t += 6000;
  assert.strictEqual(await sb.shelterWhileSealed(PITA), 'leave_down');
});

test('abri : la 4e pièce posée pendant l abri → sortir ; entré déjà complet → rester (mort récente, PV bas)', async () => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'iron_ingot', count: 8 }] });
  let worn = TWO;
  sb._wornArmor = () => new Set(worn);
  sb._forgeRun = async () => { worn = TWO.concat(['iron_leggings', 'iron_chestplate']); };
  const info = PIT(99);
  assert.strictEqual(await sb.shelterWhileSealed(info), null);
  sb._nearestThreatDist = () => 6;
  assert.strictEqual(await sb.shelterWhileSealed(info), null, 'un monstre à 6 blocs : on attend');
  sb._nearestThreatDist = () => null;
  assert.strictEqual(await sb.shelterWhileSealed(info), 'leave_armed');
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), null, 'autre abri, entré complet');
});

// ─── UN DONNEUR COMPLET, BLESSÉ, TERRÉ (23/12, carteE1/NethBot2 : 0,35 PV, 18 fers bruts, du charbon, ses trois fours restés au fond) ──────
const FOUR = TWO.concat(['iron_leggings', 'iron_chestplate']);
function donor(o = {}) {
  const items = [{ name: 'iron_pickaxe', count: 1 }, { name: 'raw_iron', count: 18 }, { name: 'coal', count: 6 }, { name: 'cobblestone', count: 30 }, { name: 'crafting_table', count: 1 }];
  const sb = fin1(Object.assign({ items: items.concat(o.furnace ? [{ name: 'furnace', count: 1 }] : []), worn: FOUR }, o));
  const cnt = (n) => sb.items.reduce((s, i) => s + (i.name === n ? i.count : 0), 0);
  const take = (n, q) => { let left = q; for (const i of sb.items) if (i.name === n && left > 0) { const k = Math.min(left, i.count); i.count -= k; left -= k; } sb.items = sb.items.filter((i) => i.count > 0); };
  Object.assign(sb.bot, { health: 0.35, food: 17 });
  let want = [['iron_chestplate', 8], ['iron_leggings', 7]];
  let cooking = 0;
  const open = sb.bot.openFurnace;
  sb.bot.openFurnace = async () => {
    const f = await open();
    f.putInput = async (id, m, q) => { take('raw_iron', q); cooking = q; };
    f.outputItem = () => (cooking ? { count: cooking } : null);
    f.takeOutput = async () => { sb.items.push({ name: 'iron_ingot', count: cooking }); cooking = 0; return {}; };
    return f;
  };
  sb.forgeSig = () => ({ ingots: cnt('iron_ingot'), raw: cnt('raw_iron'), nextCost: null, ironKeep: 0 });
  sb.donorHoleNow = () => { const w = want.find((x) => cnt(x[0]) === 0 && cnt('iron_ingot') + cnt('raw_iron') + cooking >= x[1]); return w ? { to: 'NethBot3', piece: w[0], cost: w[1] } : null; };
  sb.crafts = [];
  sb.craftSmart = async (a) => {
    sb.crafts.push(a.name); assert.strictEqual(a._inPlace, true, 'jamais hors du trou');
    if (o.noTable) return { ok: false, reason: 'no_table:no_wood_for_table' };
    const w = want.find((x) => x[0] === a.name);
    if (w) take('iron_ingot', w[1]); else take('cobblestone', 8);
    sb.items.push({ name: a.name, count: 1 });
    return { ok: true };
  };
  // La vraie garde des PV très bas, un zombie à deux blocs : la niche du four repris reste vide derrière lui.
  let carved = false;
  const at = sb.bot.blockAt;
  sb.bot.blockAt = (v) => { const b = at(v); if (v.x !== 1 || v.y !== 99 || v.z !== 0) return b; carved = carved || b.name === 'furnace'; return carved && b.name === 'stone' ? { name: 'air', boundingBox: 'empty', position: v } : b; };
  sb.cellSealed = NW.cellSealed;
  sb.craftLowHpBlocked = () => require('./lowhp').craftBlockedAtLowHp({ health: sb.bot.health, food: sb.bot.food, hasFood: false, threatDist: o.foe === undefined ? 2 : o.foe, cellSealed: sb.cellSealedNow() });
  sb.ready = () => want.some((x) => cnt(x[0]) > 0);
  Object.assign(sb, { _ironAid: { to: 'NethBot3' }, _ironAidAt: 0, _plugged: null });
  sb.ironAidNow = () => ({ to: 'NethBot3', ready: sb.ready(), pieces: [] });
  sb.aidFirstNow = () => sb.ready() && sb.bot.health >= 4;
  run(sb, ['donorForge', 'donorInShelter', 'donorPitStep', 'cellSealedNow'].map(fnSrc).concat([constSrc('DYING_AID_GAP_MS'), 'this.donorPitStep = donorPitStep; this.cellSealedNow = cellSealedNow;']).join('\n'));
  return sb;
}
const steps = async (sb, info, n, ms = 5000) => { const out = []; for (let i = 0; i < n; i++) { out.push(await sb.shelterWhileSealed(info)); sb.clock.t += ms; } return out; };

test('carteE1/NethBot2, muré à 0,35 PV : il se fait un four, fond et forge les deux pièces de son équipier ; il ne sort qu à 4 PV', async () => {
  const sb = donor();
  const info = PIT(99);
  const out = await steps(sb, info, 60);
  assert.deepStrictEqual(sb.crafts, ['furnace', 'iron_chestplate', 'iron_leggings']);
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'gift_craft').map((e) => [e.item, e.to, e.aid, e.where]),
    [['iron_chestplate', 'NethBot3', true, 'shelter'], ['iron_leggings', 'NethBot3', true, 'shelter']]);
  assert.ok(out.every((x) => x === null), 'à 0,35 PV, la nuit, il reste');
  assert.strictEqual(sb.forged.length, 0, 'rien pour lui');
  sb.bot.health = 4.4;
  assert.strictEqual(await sb.shelterWhileSealed(info), 'leave_aid');
  assert.strictEqual(await sb.shelterWhileSealed(info), null, 'un départ par 3 min');
  sb.clock.t += 181000;
  assert.strictEqual(await sb.shelterWhileSealed(info), 'leave_aid');
});

test('abri, donneur : tant que ça cuit il attend la pièce ; ni table ni bois → un essai, puis il part avec ce qui est prêt', async () => {
  const sb = donor({ furnace: true });
  sb.bot.health = 8;
  sb.items.push({ name: 'iron_chestplate', count: 1 });
  const info = PIT(99);
  assert.deepStrictEqual(await steps(sb, info, 2), [null, null], 'les jambières cuisent : une seule sortie pour les deux');
  sb.clock.t += 90000;
  const out = await steps(sb, info, 3);
  assert.strictEqual(out.at(-1), 'leave_aid');
  assert.deepStrictEqual(sb.crafts, ['iron_leggings']);
  const ko = donor({ noTable: true });
  ko.bot.health = 8;
  ko.items.push({ name: 'iron_chestplate', count: 1 });
  assert.deepStrictEqual(await steps(ko, PIT(99), 2), [null, 'leave_aid']);
  assert.deepStrictEqual(ko.crafts, ['furnace']);
});

test('abri, donneur guéri et personne autour → il ressort travailler ; un monstre à 6 blocs → il attend', async () => {
  const sb = donor({ items: [{ name: 'iron_pickaxe', count: 1 }] });
  sb.bot.health = 12;
  sb._nearestThreatDist = () => 6;
  const info = PIT(99);
  assert.strictEqual(await sb.shelterWhileSealed(info), null);
  sb._nearestThreatDist = () => null;
  assert.strictEqual(await sb.shelterWhileSealed(info), 'leave_armed');
});

test('donneur retenu sous terre par la faim : même travail, sa case fermée d abord', async () => {
  const sb = donor({ furnace: true });
  let n = 0;
  while (await sb.donorPitStep() && n++ < 200) sb.clock.t += 2000;
  assert.deepStrictEqual(sb.crafts, ['iron_chestplate', 'iron_leggings']);
  assert.ok(n < 100, n + ' pas');
  const open = donor({ furnace: true, world: { '1,99,0': 'air', '2,99,0': 'air' } });
  open.items = open.items.filter((i) => i.name !== 'cobblestone');           // rien pour fermer
  assert.strictEqual(await open.donorPitStep(), false);
  assert.strictEqual(open.crafts.length + open.asked.length, 0);
  const poor = donor({ furnace: true, world: { '1,99,0': 'air', '2,99,0': 'air' } });
  poor.items = poor.items.filter((i) => i.name !== 'raw_iron');
  assert.deepStrictEqual([await poor.donorPitStep(), poor.placed], [false, undefined], 'pas de fer : il ne se mure pas');
});

test('câblage : la pièce prête sort le donneur de l abri sans l ouvrir, et le planner re-décide', () => {
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, 'skills/shelter.js'), 'utf8'), /act === 'leave_aid'\) return leaveToAid\(\)/);   // joué en entier dans test/shelter.test.js
  assert.match(fnSrc('maybeNightShelter'), /sres\.handoff === 'aid_ready'[^]*_aidHandoff = true/);
  assert.match(fnSrc('maybeNightShelter'), /aidFirst: typeof aidFirstNow === 'function' \? aidFirstNow : null/);
  const tick = fnSrc('foodRunTick');
  assert.ok(tick.indexOf('aidBeforeFood()') > 0 && tick.indexOf('aidBeforeFood()') < tick.indexOf('foodRunTakeover()'), 'le minuteur de la faim aussi');
  assert.match(fnSrc('runSkillWithTelemetry'), /_aidHandoff\) return \{ held: 'aid' \}/);
});

test('abri muré au sol : four seulement si personne à 16 blocs et de quoi reboucher', async () => {
  const wall = { mode: 'walled', depth: 0, anchor: { x: 0.5, y: 99, z: 0.5 } };
  const cobble = { name: 'cobblestone', count: 6 };
  const near = fin1({ items: FIN1().concat([cobble]) });
  near._nearestThreatDist = () => 9;
  assert.strictEqual(await near.shelterWhileSealed(wall), null);
  assert.strictEqual(near.asked.length, 0);
  const bare = fin1();
  await bare.shelterWhileSealed(wall);
  assert.strictEqual(bare.asked.length, 0, 'rien pour reboucher');
  const ok = fin1({ items: FIN1().concat([cobble]) });
  await ok.shelterWhileSealed(wall);
  assert.strictEqual(ok.asked.length, 1);
});

test('abri : la niche du four repris est rebouchée si elle donne dehors, laissée sinon', async () => {
  const cell = { '0,60,0': 'air', '0,61,0': 'air', '1,60,0': 'air' };
  const shut = sandbox({ pos: { y: 60 }, world: cell });
  await shut.reseal(PIT(60));
  assert.strictEqual(shut.placed, undefined);
  const open = sandbox({ pos: { y: 60 }, world: Object.assign({ '2,60,0': 'air' }, cell) });
  await open.reseal(PIT(60));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(open.placed)), [{ x: 1, y: 60, z: 0 }]);
});

test('abri : équipier affamé → four vidé avant de partir ; four refusé → pas retenté à chaque pas', async () => {
  const sb = fin1();
  await sb.shelterWhileSealed(PIT(99));
  sb.foodCallPick = () => ({ mate: 'NethBot1' });
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), 'leave_food');
  assert.strictEqual(sb.job(), null);
  const ko = fin1();
  let n = 0;
  ko.placeBlockNear = async () => { n++; return { ok: false, reason: 'no_space' }; };
  await ko.shelterWhileSealed(PIT(99));
  const n1 = n;
  assert.ok(n1 > 0);
  await ko.shelterWhileSealed(PIT(99));
  assert.strictEqual(n, n1);
});

test('abri : la viande crue est cuite une fois le fer fait ; le drapeau d immobilité est reposé', async () => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'furnace', count: 1 }, { name: 'beef', count: 4 }] });
  const calls = [];
  sb._shelterInFlight = Promise.resolve();
  sb.meatCookPlanNow = (x) => { calls.push(x); return { go: true }; };
  sb.cookMeatLot = async (tag, x) => { calls.push([tag, x]); sb._stillBusy = false; return 4; };
  assert.strictEqual(await sb.shelterWhileSealed(PIT(99)), null);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [{ walk: false, sealed: true }, ['shelter', { walk: false, sealed: true }]]);
  assert.strictEqual(sb._stillBusy, true);
});

test('abri : paroi du four et de la table — jamais l eau, la grotte en dernier', () => {
  const sb = sandbox({ pos: { y: 60 }, world: { '0,60,0': 'air', '2,60,0': 'water', '0,60,2': 'air' } });
  assert.deepStrictEqual(Object.keys(sb.cellPlaceOpts()), [], 'hors abri : pose ordinaire');
  sb._shelterInFlight = Promise.resolve();
  const { rank } = sb.cellPlaceOpts();
  assert.deepStrictEqual([rank({ x: 1, y: 60, z: 0 }), rank({ x: 0, y: 60, z: 1 }), rank({ x: -1, y: 60, z: 0 })], [null, 1, 0]);
});

test('câblage 23/12 : descente ratée depuis l abri → se terrer aussitôt ; fer de montagne à portée courte ; planner retenu', () => {
  assert.match(fnSrc('maybeNightShelter'), /if \(!down\) lastShelterT = 0;/);
  assert.match(fnSrc('mountainIronForPlanner'), /nightTuckedNow\(\)\) worn = Math\.min\(worn, 1\)/);
  assert.match(fnSrc('holdForNight'), /!nightLockdownNow\(\) && !\(typeof nightTuckedNow === 'function' && nightTuckedNow\(\)\)/);
  assert.match(fnSrc('withCraftingTable'), /cellPlaceOpts\(\)/);
  assert.match(fnSrc('placeFurnace'), /where !== 'shelter'/);
});

// ─── aubep1 et aube1 / NethBot3 (23/12) : four cassé par la pose de la table, abri quitté sans le savoir ───────
test('abri : le four qui cuit compte comme possédé — pas de second four', async () => {
  const sb = fin1();
  sb.items.push({ name: 'cobblestone', count: 30 }, { name: 'crafting_table', count: 1 }, { name: 'stone_pickaxe', count: 1 });
  for (let i = 0; i < 3; i++) await sb.shelterWhileSealed(PIT(99));
  assert.ok(sb.job(), 'ça cuit');
  assert.ok(!(sb.crafted || []).includes('furnace'), JSON.stringify(sb.crafted));
});

test('abri : four disparu pendant la cuisson → vu au pas suivant, pas à la fin', async () => {
  const sb = fin1();
  await sb.shelterWhileSealed(PIT(99));
  assert.ok(sb.job());
  await sb.reclaimBlock();                                   // quelqu'un le casse
  sb.clock.t += 5000;
  await sb.shelterWhileSealed(PIT(99));
  const lost = sb.events.find((e) => e.phase === 'lost');
  assert.ok(lost && lost.cause === 'gone');
  assert.strictEqual(sb.job(), null);
});

test('abri : la paroi du four n est jamais choisie pour la table', () => {
  const sb = sandbox({ pos: { y: 60 }, world: { '0,60,0': 'air', '1,60,0': 'furnace' } });
  sb._shelterInFlight = Promise.resolve();
  assert.strictEqual(sb.cellPlaceOpts().rank({ x: 1, y: 60, z: 0 }), null);
});

test('abri : ramené 3 blocs plus haut par un /home, ou dans l eau deux pas de suite → leave_open, 3 fois par nuit', async () => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  const info = PIT(99);
  sb.bot.entity.position.y = 102;
  for (let i = 0; i < 3; i++) assert.strictEqual(await sb.shelterWhileSealed(info), 'leave_open');
  assert.notStrictEqual(await sb.shelterWhileSealed(info), 'leave_open');
  const w = fin1();
  w.isInWater = () => true;
  assert.strictEqual(await w.shelterWhileSealed(info), null);
  assert.strictEqual(await w.shelterWhileSealed(info), 'leave_open');
});

test('abri : fuite pas rebouchée → reprise au pas suivant', async () => {
  const sb = fin1({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  let n = 0;
  const info = PIT(99);
  await sb.shelterWhileSealed(info);
  sb.shelterCraft().leak = 2;
  sb.shelterLeaks = () => { n++; return n === 1 ? [{ x: 1, y: 99, z: 0 }] : []; };
  sb._nightCellItem = () => null;
  await sb.shelterWhileSealed(info);
  assert.strictEqual(n, 1);
  await sb.shelterWhileSealed(info);
  assert.strictEqual(n, 2);
});

// ─── carteC9/NethBot1 (23/12, 13,5 → 19,4 min) : 3,3 PV, faim 12, rien à manger, cellule murée sans toit, 5 minutes ───
/** Bot muré sur du plat : quatre murs de 2, le ciel au-dessus. Le monde retient les blocs posés. */
function flatCell(o = {}) {
  const { Vec3 } = require('vec3');
  const y = o.y || 99;
  const world = { [`0,${y},0`]: 'air', [`0,${y + 1},0`]: 'air' };
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let dy = 2; dy <= 5; dy++) world[`${x},${y + dy},${z}`] = 'air';
  const sb = hurtAt({ items: o.items || [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 20 }], bot: Object.assign({ health: 3.3, food: 12 }, o.bot) });
  sb.bot.entity.position = new Vec3(0.5, y, 0.5);
  sb.vec3Lib = (a, b, c) => new Vec3(a, b, c);
  sb.bot.blockAt = (v) => { const n = world[`${v.x},${v.y},${v.z}`] || 'stone'; return { name: n, boundingBox: n === 'air' ? 'empty' : 'block', position: new Vec3(v.x, v.y, v.z) }; };
  sb.bot.placeBlock = async (ref, f) => { const t = ref.position.plus(new Vec3(f.x, f.y, f.z)); world[`${t.x},${t.y},${t.z}`] = 'cobblestone'; };
  if (o.threats) sb.respawnThreatsNow = () => o.threats;
  return Object.assign(sb, { cellWorld: world, info: { mode: 'walled', depth: 0, sealed: false, anchor: { x: 0.5, y, z: 0.5 } } });
}

test('abri muré : le toit manquant se pose sur un mur, contre un support (9 × `open:1 filled:0`)', async () => {
  const sb = flatCell();
  await sb.reseal(sb.info);
  const ev = sb.events.find((e) => e.type === 'shelter_reseal');
  assert.deepStrictEqual([ev.open, ev.filled], [1, 1]);
  assert.strictEqual(sb.cellWorld['0,101,0'], 'cobblestone');
});

test('abri : craft refusé à PV critiques et rien ne remonte → il descend, il n attend pas l aube pour une torche', async () => {
  const sb = flatCell({ items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'stick', count: 4 }, { name: 'coal', count: 3 }, { name: 'cobblestone', count: 20 }] });
  sb.lowHpBlocked = true;
  sb.craftSmart = async () => ({ ok: false, reason: 'low_hp_skip' });
  assert.strictEqual(await sb.shelterWhileSealed(sb.info), 'leave_down');
  assert.strictEqual(sb.shelterCraft().handoff.why, 'no_regen');
  assert.strictEqual(sb.events.filter((e) => e.type === 'night_craft').length, 1);
});

test('abri muré : un monstre dans une grotte 7 blocs plus bas ne retient pas ; au même niveau, si', async () => {
  const cave = flatCell({ threats: [{ x: 2, y: 92, z: 0 }] });
  assert.strictEqual(await cave.shelterWhileSealed(cave.info), 'leave_down');
  assert.strictEqual(await cave.tryNightWork({ fromShelter: cave.shelterCraft().handoff }), true);
  const zombie = flatCell({ threats: [{ x: 9, y: 99, z: 0 }] });
  assert.strictEqual(await zombie.shelterWhileSealed(zombie.info), null);
  assert.ok(zombie.events.some((e) => e.type === 'shelter_wait' && e.why === 'stuck:walled'), 'et on sait pourquoi');
});

test('abri qui ne ferme pas, sans pioche : trois essais, puis on en sort ; pas avec un monstre à la porte', async () => {
  const sb = flatCell({ items: [], bot: { health: 20, food: 20 } });
  assert.strictEqual(await sb.shelterWhileSealed(sb.info), null);
  assert.strictEqual(await sb.shelterWhileSealed(sb.info), null);
  assert.strictEqual(await sb.shelterWhileSealed(sb.info), 'leave_open');
  const near = flatCell({ items: [], bot: { health: 20, food: 20 }, threats: [{ x: 6, y: 99, z: 0 }] });
  for (let i = 0; i < 5; i++) assert.strictEqual(await near.shelterWhileSealed(near.info), null);
});

test('câblage : reshelter → la rive si mouillé, puis se terrer aussitôt', () => {
  assert.match(fnSrc('maybeNightShelter'), /handoff === 'reshelter'[\s\S]{0,300}reachDryLand\('shelter'\)[\s\S]{0,200}lastShelterT = 0;/);
});

// carteC3/NethBot1 (12,0 → 13,5 min) : 7 bûches en poche, nu, la nuit, cinq abris ratés de suite.
function openSandbox(o = {}) {
  const clock = { t: T0 };
  const items = [{ name: 'oak_log', count: 7 }];
  const add = (name, n) => { const i = items.find((x) => x.name === name); if (i) i.count += n; else items.push({ name, count: n }); };
  const RECIPES = { oak_planks: [['oak_log', 1, 4]], crafting_table: [['oak_planks', 4, 1]], stick: [['oak_planks', 2, 4]], wooden_pickaxe: [['oak_planks', 3, 1], ['stick', 2, 0]] };
  const sb = { events: [], crafts: [], clock, emit: (e) => sb.events.push(e), Date: { now: () => clock.t }, Math, Object, Number, taskToken: { cancelled: false },
    _nightId: () => 1, nightOpenCraft: NW.nightOpenCraft, OPEN_CRAFT_STEPS: NW.OPEN_CRAFT_STEPS, OPEN_CRAFT_MS: NW.OPEN_CRAFT_MS, SHELTER_CRAFT_MS: 45000,
    shelterCraftNext: NW.shelterCraftNext, _seenThreatDist: () => sb.threat, threat: null, isInWater: () => false, nightUndergroundNow: () => false,
    migrationOwnsBot: () => false, stopMotion: () => {}, withTimeout: (p) => p, swallow: (c, e) => { throw e; },
    craftSmart: async (a) => {
      sb.crafts.push(a.name); clock.t += 700;
      assert.strictEqual(a._inPlace, true);
      if (o.craftFails) return { ok: false, reason: 'no_table:no_space' };
      if (o.onCraft) o.onCraft(sb);
      for (const [n, q, out] of RECIPES[a.name]) { add(n, -q * a.count); add(a.name, out * a.count); }
      for (let i = items.length - 1; i >= 0; i--) if (items[i].count <= 0) items.splice(i, 1);
      return { ok: true };
    },
    bot: { health: 20, inventory: { items: () => items } } };
  vm.createContext(sb);
  run(sb, letSrc('_nightOpen') + '\n' + fnSrc('nightOpenCraftStep') + '\nthis.f = nightOpenCraftStep;');
  return sb;
}
test('nuit, 7 bûches, personne → planches, table, bâtons, pioche sur place, puis la descente', async () => {
  const sb = openSandbox();
  assert.strictEqual(await sb.f(), true);
  assert.strictEqual(sb.crafts.at(-1), 'wooden_pickaxe');
  assert.ok(sb.crafts.length <= NW.OPEN_CRAFT_STEPS, sb.crafts.join());
  const ev = sb.events.at(-1);
  assert.deepStrictEqual([ev.type, ev.ok, ev.why], ['night_open_craft', true, 'has_pick']);
  const d = fnSrc('_duskDeepStep');
  assert.ok(d.indexOf('nightWoodDashStep()') < d.indexOf('nightOpenCraftStep()') && d.indexOf('nightOpenCraftStep()') < d.indexOf('tryNightWork()'));
});
test('nuit, craft à découvert : un monstre approche → on arrête ; craft refusé → trois essais par nuit, pas plus', async () => {
  const sb = openSandbox({ onCraft: (s) => { s.threat = 10; } });
  assert.strictEqual(await sb.f(), false);
  assert.strictEqual(sb.crafts.length, 1);
  assert.strictEqual(sb.events.at(-1).why, 'threat');
  const bad = openSandbox({ craftFails: true });
  for (let i = 0; i < 6; i++) assert.strictEqual(await bad.f(), false);
  assert.strictEqual(bad.crafts.length, NW.OPEN_CRAFT_TRIES);
});
