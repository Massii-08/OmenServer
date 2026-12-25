'use strict';
// CÂBLAGE DU LOT DE VIANDE DANS PLUSIEURS FOURS (24/12) : le VRAI texte d'index.js (cookMeatLot, meatOvensNow, cookMeatOvens, healOvenFill, loadFurnace…)
// dans un bac `vm` strict, devant de faux fours qui cuisent à l'horloge virtuelle. Site7, entre l'armure et la descente : 69 à 77 s par bot
// debout devant UN four, en deux lots, avec trois à cinq fours en poche. Les gestes du banc durent ce que les journaux mesurent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('./cookMeat');
const J = require('./furnaceJob');
const M = require('./meatJob');
const E = require('./eatSafe');
const { FOOD_POINTS, foodPoints } = require('./food');
const { FOODS, EMERGENCY_FOODS, pickFood, eatWanted, RANGED } = require('./reflexes');
const { fuelUnits } = require('./skills/smelt');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; }
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const lineFn = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{.*\\}(?:\\s*//.*)?$`, 'm'), `function ${name}`);
const anyFn = (name) => { try { return lineFn(name); } catch (e) { return fnSrc(name); } };
const letSrc = (name) => grab(new RegExp(`^(?:let|const) ${name} = [^;]+;`, 'm'), name);

const BURN = (n) => (/^(coal|charcoal)$/.test(n) ? 80000 : n === 'stick' ? 5000 : /^wooden_/.test(n) ? 10000 : 15000);
const key = (p) => `${p.x},${p.y},${p.z}`;
const POCKET = { crafting_table: 1, stick: 12, torch: 8 };
const PICK_IRON = { name: 'iron_ingot', skill: 'smeltIron', args: { count: 3 } };

/** o = { hp, food, inv, objective, stand: [positions de fours debout], full: {clé: contenu}, foe(t, w), fight(t, w), noSpot, shut(w), onTick(w), flags } */
function world(o = {}) {
  const w = { t: 1e6, hp: o.hp ?? 20, food: o.food ?? 18, inv: Object.assign({}, POCKET, o.inv), ovens: new Map(), ev: [], ate: [], smelts: [], crafts: [], walks: 0, spot: 0, most: 0 };
  const add = (n, c) => { w.inv[n] = (w.inv[n] || 0) + c; if (w.inv[n] <= 0) delete w.inv[n]; };
  const oven = (pos, content = {}) => { const v = Object.assign({ pos, input: null, fuel: null, out: null, burn: 0, prog: 0 }, content); w.ovens.set(key(pos), v); w.most = Math.max(w.most, w.ovens.size); return v; };
  for (const p of o.stand || []) oven(p, (o.full || {})[key(p)]);
  const step = (ms) => {
    for (let k = 0; k < ms; k += 50) {
      w.t += 50;
      for (const v of w.ovens.values()) {
        if (v.burn > 0) v.burn -= 50;
        if (v.input && v.burn <= 0 && v.fuel) { v.burn = BURN(v.fuel.name); if (--v.fuel.count <= 0) v.fuel = null; }   // dans le même temps : la cuisson ne s'interrompt pas
        if (!v.input || v.burn <= 0) { v.prog = 0; continue; }
        v.prog += 50;
        if (v.prog < (o.itemMs || 10000)) continue;
        v.prog = 0;
        const name = v.input.name === 'raw_iron' ? 'iron_ingot' : C.RAW2COOKED[v.input.name];
        v.out = { name, count: (v.out ? v.out.count : 0) + 1 };
        if (--v.input.count <= 0) v.input = null;
      }
      if (o.onTick) o.onTick(w);
    }
  };
  const items = () => Object.entries(w.inv).map(([name, count]) => ({ name, count }));
  const at = { x: 0.5, y: 64, z: 0.5 };
  const since = () => w.t - 1e6;
  const foe = () => (o.foe ? o.foe(since(), w) : null);
  const no = () => false;
  const sb = {
    Object, Math, Number, Array, JSON, Promise, String, Error, Set, Map, Infinity, console, Date: { now: () => w.t },
    sleep: async (ms) => { step(Math.max(50, ms)); }, swallow: (tag, e) => { w.swallowed = (w.swallowed || []).concat(`${tag}: ${e && e.message}`); }, emit: (e) => w.ev.push(Object.assign({ t: w.t }, e)),
    ...C, ...J, meatCollectPlan: M.meatCollectPlan, healEatWanted: E.healEatWanted, eatWanted, pickFood, FOODS, EMERGENCY_FOODS, RANGED, foodPoints,
    fuelUnits, fuelNames: () => ['coal', 'charcoal', 'oak_planks', 'oak_log', 'spruce_planks', 'spruce_log'], buildCtxInv: () => w.inv, armorNeed: () => 0, _wornArmor: () => new Set([1, 2, 3, 4]),
    world: { objective: { type: o.objective || 'iron_armor' } }, forgeSig: () => ({ nextCost: null }), furnaceJobNear: () => true, setFurnaceJob: (j) => { sb._furnaceJob = j; }, STONE_FOE_DIST: 12, LATE_COOK_MS: 12000, CRAFT_COMBAT_WAIT_MS: 8000,
    NIGHT_WALLED_FOE_FLOOR: -5, HOLD_HP: 6, FLED_HP: 12, FLED_CALM_MS: 60000, IS_MAPPER: false, NO_GIVE: true, _eatBackoffUntil: 0, _lifeGen: 1, taskToken: { cancelled: false }, _curGoal: null,
    _cookBusy: false, _cookFailUntil: 0, _furnaceJobBusy: false, _stillBusy: false, _shelterInFlight: null, _huntCookBusy: 0, _skillInFlight: 0, _rdvGoalRuns: 0, _craftDepth: 0,
    _furnaceJob: null, _parkedFurnaces: [], _meatJob: null, _extraWhy: null, _furnaceDist: () => null, _ironAidBusy: false, _rdvBusy: false, _rdvPending: null, _giftRecvBusy: false, _foodRecvBusy: false,
    _skelRushBusy: false, _nightHold: 0, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false, _forgeWait: false, _migrating: false, _escaping: false, _deathDebtBusy: false, _foodTripBusy: false,
    lavaNearby: () => !!o.lava, stoneHere: () => ({}), aidFirstNow: no, ironToCookNow: () => 0, isInWater: no, isNight: no, nightUndergroundNow: no, escapeMaster: () => null, migrationOwnsBot: no, duelActive: no, canSeeEntityNow: no, atMyBase: no,
    craftCombatNow: () => !!(o.fight && o.fight(since(), w)), lifeStale: (g) => g !== sb._lifeGen, netCookFree: () => !(sb._skillInFlight > 0) && !sb._cookBusy, netMeatCookable: no,
    rdvPure: { receiverGate: (s) => (s.busy ? 'busy' : null) },
    _seenThreatDist: foe, _nearestThreatDist: foe, foesInSight: () => (foe() == null || o.unseen ? [] : [{ name: 'zombie', dist: foe() }]), _diamondFaceVisible: () => true,
    _distToJob: (j) => Math.hypot(at.x - j.pos.x, at.y - j.pos.y, at.z - j.pos.z), vec3Lib: (x, y, z) => ({ x, y, z }), stopMotion() { step(2400); }, withTimeout: (p) => p, furnaceHands: (fn) => fn(),
    pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    _mountainGo: async (g) => { w.walks++; step(1500); if (!o.stuck) { at.x = g.x + 0.5; at.z = g.z + 0.5; } },
    craftSmart: async (a) => {
      w.crafts.push(a);
      if (o.noCraft) { step(500); return { ok: false, reason: 'craft_no_effect' }; }
      const [from, n, out] = a.name === 'furnace' ? ['cobblestone', 8, 1] : [a.name.replace('_planks', '_log'), 1, 4];
      if (a.name === 'furnace') { assert.ok(w.inv.crafting_table || o.table, 'tailler demande une table'); at.x += o.tableFar || 0; }
      assert.ok(w.inv[from] >= n * a.count, `${n * a.count} ${from}`);
      add(from, -n * a.count); add(a.name, out * a.count); step(a.name === 'furnace' ? 2500 : 200); return { ok: true };
    },
    craftItem: async (b, a) => { add(a.name.replace('_planks', '_log'), -a.count); add(a.name, 4 * a.count); step(200); return { ok: true }; },
    pocketShows: async (n, c) => (w.inv[n] || 0) >= c, _invTotal: (f) => items().filter(f).reduce((s, i) => s + i.count, 0), standingTableBlock: () => (o.table ? {} : null),
    makeRoomForTableReclaim: async () => {}, cellSealedNow: () => true, nightSeal: async () => 0,
    placeExtraFurnace: async () => {
      if (o.noSpot || !w.inv.furnace) { sb._extraWhy = 'no_spot'; return null; }
      add('furnace', -1); step(400); return Object.assign({}, oven({ x: Math.floor(at.x) + 1, y: 64, z: Math.floor(at.z) + w.spot++ }).pos);
    },
    placeFurnace: async () => assert.fail('la paroi de l’abri'),
    reclaimBlock: async (pos) => {
      const v = w.ovens.get(key(pos)); assert.ok(v, 'il casse un four qui n’est plus là');
      assert.ok(!sb.isMyFurnace(pos), 'gardé (keepFurnace) : bot.dig le refuserait');
      assert.ok(!v.input && !v.out, 'rien ne reste dans un four qu’on casse');
      step(1700); w.ovens.delete(key(pos)); add('furnace', 1); if (v.fuel) add(v.fuel.name, v.fuel.count);
    },
    eatBite: async (food, tag) => {
      assert.ok(w.inv[food.name] > 0, `il mange ${food.name}, qu’il n’a pas`);
      step(1650); add(food.name, -1); w.food = Math.min(20, w.food + FOOD_POINTS[food.name]); w.ate.push(food.name); w.ev.push({ t: w.t, type: 'ate', item: food.name, via: tag }); return true;
    },
    openMyFurnace: async (pos) => {
      const v = w.ovens.get(key(pos)); if (!v || (o.shut && o.shut(w, pos))) return null;
      step(100);
      const take = (slot) => async () => { const i = v[slot]; v[slot] = null; if (i) add(i.name, i.count); };
      const put = (slot) => async (name, _m, n) => { assert.ok(!v[slot] || v[slot].name === name, 'slot pris'); assert.ok(w.inv[name] >= n, `${n} ${name} en poche`); add(name, -n); v[slot] = { name, count: (v[slot] ? v[slot].count : 0) + n }; step(50); };
      return { inputItem: () => v.input, outputItem: () => v.out, fuelItem: () => v.fuel, takeOutput: take('out'), takeInput: take('input'), takeFuel: take('fuel'), putFuel: put('fuel'), putInput: put('input'), items, close() {} };
    },
    // Un seul four, comme avant : il cuit la pile et le reprend.
    smeltWithFurnace: async (input, out, n) => { w.smelts.push([input, n]); step(4000 + n * 10000); add(input, -n); add(out, n); return { ok: true, got: n }; },
  };
  const names = new Proxy({}, { get: (_, n) => ({ id: n }) });
  sb.bot = {
    entity: { position: at }, currentWindow: null, registry: { itemsByName: names, blocksByName: { furnace: { id: 61 } } }, inventory: { items },
    get health() { return w.hp; }, get food() { return w.food; }, get foodSaturation() { return 0; },
    findBlocks: ({ maxDistance }) => [...w.ovens.values()].map((v) => v.pos).filter((p) => sb._distToJob({ pos: p }) <= maxDistance + 1),
    blockAt: (p) => { const v = w.ovens.get(key(p)); return v ? { name: 'furnace', position: v.pos, getProperties: () => ({ lit: v.burn > 0 }) } : { name: 'air' }; },
  };
  Object.assign(sb, o.flags);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + ['_healCooking', '_healOvens', '_healOffUntil', '_healKeepAt', 'HEAL_FOE_SEEN', 'HEAL_FOE_NEAR', 'HEAL_REACH', 'HEAL_KEEP_MS', 'HEAL_KEEP_HUNT_MS', 'HEAL_STAY_MS', 'HEAL_DIGEST_MS', 'HEAL_KICK_MS', 'HEAL_QUEUE_MS', 'DIVE_COOK_SLACK_MS', 'HEAL_HOOKED', 'NO_HEAL_LOT'].map(letSrc)
    .concat(['giftUnderway', 'healFoe', 'freeOvens', 'healOvensHere', 'ironOvenSoon', 'healLotNow', 'healOvenQueue', 'healOvenFill', 'healOvenTake', 'healOvenBack', 'healCook', 'healCookStep', 'healLeftCollect',
      'isMyFurnace', '_jobHas', 'furnaceLit', 'furnaceCalm', 'loadFurnace', 'emptyFurnace', 'lastItems', 'takeFurnace', 'meatJobCollect', 'craftFurnaces', 'mateGateNow',
      'meatCookAccess', 'meatCookPlanNow', 'furnaceCraftable', 'batteryHere', 'cookBetweenGoals', 'ironOfGoal', 'meatOvensNow', 'cookMeatOvens', 'cookMeatLot', 'diveCook'].map(anyFn),
    ['this.G = { cookMeatLot, diveCook, cookBetweenGoals, meatOvensNow, ironOfGoal, healCookStep, healLeftCollect, mateGateNow, ovens: () => _healOvens, cooking: () => _healCooking };']).join('\n')
    .replace(/^let (_healCooking|_healOvens)/gm, 'var $1'), sb);
  return Object.assign(w, { sb, G: sb.G, at, step, add, last: (type) => w.ev.filter((e) => e.type === type).pop(), since: () => since() / 1000 });
}
const SITE7 = { chicken: 4, beef: 3, furnace: 5, oak_planks: 3, oak_log: 1, coal: 6 };
const free = (w) => assert.deepStrictEqual([w.sb._cookBusy, w.sb._stillBusy, w.G.cooking(), w.swallowed], [false, false, false, undefined]);

test('site7/NethBot1 : sept pièces, cinq fours en poche → un seul lot en moins de 33 s, et tout revient', async () => {
  const w = world({ inv: SITE7 });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 7);
  assert.deepStrictEqual([w.inv.cooked_chicken, w.inv.cooked_beef, w.inv.furnace, w.inv.coal, w.inv.oak_log, w.ovens.size, w.G.ovens().length], [4, 3, 5, 6, undefined, 0, 0]);
  assert.ok(w.since() < 30, `${w.since()} s`);
  assert.deepStrictEqual(w.smelts, []);
  const ev = w.last('meat_cooked');
  assert.deepStrictEqual([ev.count, ev.planned, ev.via, ev.furnaces, ev.reason, ev.left], [7, 7, 'goal', 5, undefined, undefined]);
  assert.strictEqual(ev.took_ms, w.t - 1e6);
  free(w);
});

test('quatre côtelettes : une par four, vingt secondes au lieu de quarante-cinq', async () => {
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.ok(w.since() < 23, `${w.since()} s`);
  // La fonction pure compte juste : à une seconde près de ce que font les gestes.
  assert.ok(Math.abs(w.since() * 1000 - C.ovensMs([1, 1, 1, 1])) < 1000, `${w.since()} s, ${C.ovensMs([1, 1, 1, 1])} comptées`);
  assert.deepStrictEqual([w.most, w.inv.furnace, w.inv.oak_planks], [4, 4, 4]);
});

test('un four en poche et cinquante pierres : les autres se taillent, la réserve de pierre reste', async () => {
  const w = world({ inv: { beef: 4, furnace: 1, cobblestone: 50, oak_planks: 8 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.crafts.map((c) => [c.name, c.count, c._stay]), w.most, w.inv.furnace, w.inv.cobblestone], [[['furnace', 3, true]], 4, 4, 26]);
  assert.ok(w.since() < 27, `${w.since()} s`);
  assert.strictEqual(w.last('meat_cooked').crafted, 3);
  // La table laissée debout par le dernier outil sert aussi ; sans table du tout, on ne taille pas.
  const up = world({ table: true, inv: { crafting_table: 0, beef: 4, furnace: 1, cobblestone: 50, oak_planks: 8 } });
  delete up.inv.crafting_table;
  assert.strictEqual(await up.G.cookMeatLot('goal'), 4);
  assert.strictEqual(up.most, 4);
  const none = world({ inv: { beef: 4, furnace: 1, cobblestone: 50, coal: 3 } });
  delete none.inv.crafting_table;
  await none.G.cookMeatLot('goal');
  assert.deepStrictEqual([none.crafts, none.smelts], [[], [['beef', 4]]]);
});

test('taille ratée : on cuit dans les fours qu’on a, deux pièces l’une derrière l’autre', async () => {
  const w = world({ noCraft: true, inv: { beef: 4, furnace: 2, cobblestone: 50, oak_planks: 8 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.most, w.inv.furnace, w.smelts], [2, 2, []]);
  assert.ok(w.since() < 31, `${w.since()} s`);
});

test('ni four de plus ni pierre, muré, en chasse, dans la galerie, au filet : un seul four, comme avant', async () => {
  const one = world({ inv: { beef: 4, furnace: 1, oak_planks: 8 } });
  assert.strictEqual(await one.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([one.smelts, one.most, one.last('meat_cooked').furnaces], [[['beef', 4]], 0, undefined]);
  for (const [tag, opts] of [['shelter', { walk: false, sealed: true }], ['hunt', {}], ['mine', { walk: false }], ['net', { walk: false }]]) {
    const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 } });
    assert.strictEqual(await w.G.cookMeatLot(tag, opts), 4, tag);
    assert.deepStrictEqual([w.smelts, w.most], [[['beef', 4]], 0], tag);
  }
});

test('à 10 PV, dans l’eau, en combat, un monstre à douze blocs (vu ou non), une remise en cours, un cartographe : comme avant', async () => {
  const cases = { hp: { hp: 10 }, eau: { flags: { isInWater: () => true } }, combat: { fight: () => true }, vu: { foe: () => 14 }, cache: { foe: () => 12, unseen: true },
    remise: { flags: { _rdvPending: {} } }, fuite: { flags: { escapeMaster: () => 'creeper' } }, carte: { flags: { IS_MAPPER: true } } };
  for (const [k, o] of Object.entries(cases)) {
    const w = world(Object.assign({ inv: { beef: 4, furnace: 4, oak_planks: 8 } }, o));
    assert.strictEqual(w.G.meatOvensNow('goal'), null, k);
    await w.G.cookMeatLot('goal');
    assert.deepStrictEqual([w.smelts.length, w.most], [1, 0], k);
  }
  assert.ok(world({ foe: () => 13, unseen: true, inv: { beef: 4, furnace: 4, oak_planks: 8 } }).G.meatOvensNow('goal'), 'plus loin, derrière la roche : rien à craindre');
});

test('le feu du fer reste au fer : pas de quoi allumer quatre fours sans l’entamer → un seul, comme avant', async () => {
  const w = world({ inv: { beef: 4, furnace: 4, coal: 3, raw_iron: 3 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.smelts.length, w.most], [1, 0]);
});

test('des fours debout à portée de main servent d’abord, et restent là ; celui d’un autre n’est pas touché', async () => {
  const stand = [{ x: 2, y: 64, z: 0 }, { x: 2, y: 64, z: 1 }, { x: 2, y: 64, z: 2 }];
  const w = world({ stand, full: { '2,64,1': { input: { name: 'sand', count: 5 } } }, inv: { beef: 4, furnace: 2, oak_planks: 8 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.ovens.size, w.inv.furnace, w.ovens.get('2,64,1').input.count, w.inv.sand], [3, 2, 5, undefined]);
  free(w);
});

test('pas une case libre : le lot se fait devant un seul four, comme avant', async () => {
  const w = world({ noSpot: true, inv: { beef: 4, furnace: 4, oak_planks: 8 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.smelts, w.most], [[['beef', 4]], 0]);
  free(w);
});

test('coupé en plein lot : les fours restent en mémoire, viande et fours se reprennent en repassant', async () => {
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 }, onTick: (x) => { if (x.t - 1e6 > 6000 && !x.cut) { x.cut = true; x.sb.taskToken.cancelled = true; } } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 0);
  assert.ok(w.since() < 7, `la main est rendue à ${w.since()} s`);
  assert.deepStrictEqual([w.G.ovens().length, w.last('meat_cooked').reason, w.last('meat_cooked').left, w.sb._cookFailUntil], [4, 'cancelled', 4, 0]);
  w.sb.taskToken = { cancelled: false };
  w.step(15000);
  await w.G.healLeftCollect('goal');
  assert.deepStrictEqual([w.inv.cooked_beef, w.inv.furnace, w.ovens.size, w.G.ovens().length], [4, 4, 0, 0]);
  free(w);
});

test('blessé en plein lot : la main passe au lot de soin devant les mêmes fours ; un monstre en vue, il s’en va et les fours l’attendent', async () => {
  const hit = (x) => { if (x.t - 1e6 > 6000 && !x.cut) { x.cut = true; x.hp = 8; } };
  const w = world({ food: 14, inv: { beef: 4, furnace: 4, oak_planks: 8 }, onTick: hit });
  await w.G.cookBetweenGoals({ name: 'stone_pickaxe', skill: 'craft', args: {} });
  assert.deepStrictEqual([w.last('meat_cooked').reason, w.last('heal_cook').outcome], ['hurt', 'ok']);
  assert.deepStrictEqual([(w.inv.cooked_beef || 0) + w.ate.length, w.ate[0], w.inv.furnace, w.ovens.size, w.G.ovens().length], [4, 'cooked_beef', 4, 0, 0]);
  free(w);
  const run = world({ food: 14, inv: { beef: 4, furnace: 4, oak_planks: 8 }, onTick: hit, foe: (t) => (t > 6000 ? 12 : null) });
  await run.G.cookBetweenGoals({ name: 'stone_pickaxe', skill: 'craft', args: {} });
  assert.ok(run.since() < 8, `${run.since()} s`);
  assert.deepStrictEqual([run.G.ovens().length, run.G.ovens().every((u) => u.fled > 0 && u.count === 1), run.ovens.size], [4, true, 4]);
});

test('un combat au pied des fours : il se bat, revient, et reprend tout', async () => {
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 }, fight: (t) => t > 5000 && t < 12000, onTick: (x) => { if (x.t - 1e6 > 6000 && !x.cut) { x.cut = true; x.at.x = 9.5; } } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.walks, w.inv.cooked_beef, w.inv.furnace, w.ovens.size], [1, 4, 4, 0]);
  assert.ok(w.since() < 30, `${w.since()} s`);
  // Il ne peut plus revenir : trois essais, puis la main est rendue et les fours restent en mémoire.
  const far = world({ stuck: true, inv: { beef: 4, furnace: 4, oak_planks: 8 }, onTick: (x) => { if (x.t - 1e6 > 6000) x.at.x = 9.5; } });
  assert.strictEqual(await far.G.cookMeatLot('goal'), 0);
  assert.deepStrictEqual([far.last('meat_cooked').reason, far.G.ovens().length], ['moved', 4]);
  assert.ok(far.since() < 15, `${far.since()} s`);
});

test('taillés à une table huit blocs plus loin, puis un combat : il revient devant ses fours, pas d’où il était parti', async () => {
  const w = world({ tableFar: 8, inv: { beef: 4, furnace: 1, cobblestone: 50, oak_planks: 8 }, fight: (t) => t > 9000 && t < 12000,
    onTick: (x) => { if (x.t - 1e6 > 10000 && !x.cut) { x.cut = true; x.at.x += 9; } } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 4);
  assert.deepStrictEqual([w.walks, w.inv.furnace, w.ovens.size], [1, 4, 0]);
});

test('un four qui ne s’ouvre plus ne le retient pas : les autres rendent leur viande, lui reste en mémoire', async () => {
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 }, shut: (x, p) => p.z === 2 && x.t - 1e6 > 9000 });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 3);
  assert.deepStrictEqual([[...w.G.ovens()].map((u) => u.pos.z), w.inv.furnace, w.last('meat_cooked').left], [[2], 3, 1]);
  assert.ok(w.since() < 26, `${w.since()} s`);
});

test('entre deux buts : le four resté fermé est retenté dès la fin du lot ; celui d’un soin d’avant n’est pas retenté deux fois', async () => {
  const goal = { name: 'stone_pickaxe', skill: 'craft', args: {} };
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 }, shut: (x, p) => p.z === 2 && x.t - 1e6 > 9000 && !x.last('meat_cooked') });
  await w.G.cookBetweenGoals(goal);
  assert.deepStrictEqual([w.last('meat_cooked').left, w.last('meat_job').phase, w.inv.cooked_beef, w.inv.furnace, w.ovens.size, w.G.ovens().length], [1, 'collect', 4, 4, 0, 0]);
  let knocks = 0;
  const old = world({ stand: [{ x: 2, y: 64, z: 0 }], shut: () => { knocks++; return true; } });
  old.sb._healOvens = [{ pos: { x: 2, y: 64, z: 0 }, name: 'beef', out: 'cooked_beef', count: 1, at: 1e6 - 60000, readyAt: 1e6 - 47000, next: 0, mine: true, fails: 0 }];
  await old.G.cookBetweenGoals(goal);
  assert.deepStrictEqual([knocks, old.G.ovens().length], [2, 1]);
});

test('serveur en retard sur l’horloge : on attend le dernier morceau, jamais de viande à moitié cuite', async () => {
  const w = world({ itemMs: 11500, inv: { beef: 6, furnace: 4, oak_planks: 14 } });
  assert.strictEqual(await w.G.cookMeatLot('goal'), 6);
  assert.deepStrictEqual([w.inv.beef, w.ovens.size], [undefined, 0]);
  assert.ok(w.since() < 36, `${w.since()} s`);
});

test('affamé devant ses fours : il mange ce qui vient de cuire, jamais le cru', async () => {
  const w = world({ food: 7, inv: { beef: 6, furnace: 3, oak_planks: 14 } });
  await w.G.cookMeatLot('goal');
  assert.strictEqual(w.ate[0], 'cooked_beef');
  assert.ok(!w.ate.includes('beef'));
});

test('le fer de la pioche cuit avec la viande : un seul lot, et les fours reviennent', async () => {
  const w = world({ inv: { beef: 4, raw_iron: 3, furnace: 5, oak_planks: 14 } });
  await w.G.cookBetweenGoals(PICK_IRON);
  assert.deepStrictEqual([w.inv.iron_ingot, w.inv.raw_iron, w.inv.cooked_beef, w.inv.furnace, w.ovens.size], [3, undefined, 4, 5, 0]);
  assert.ok(w.since() < 30, `${w.since()} s`);
  assert.deepStrictEqual([w.last('meat_cooked').count, w.last('meat_cooked').iron], [4, 3]);
  // Le surplus pour un équipier a sa propre règle ; un four de fer déjà en route aussi ; et un autre but n'a pas de fer à cuire.
  assert.strictEqual(w.G.ironOfGoal(Object.assign({}, PICK_IRON, { name: 'iron_surplus' })), 0);
  const raw = world({ inv: { raw_iron: 5, iron_ingot: 1 } });
  assert.deepStrictEqual([raw.G.ironOfGoal(PICK_IRON), raw.G.ironOfGoal({ name: 'logs', skill: 'gatherLog', args: { count: 6 } }), raw.G.ironOfGoal(null)], [2, 0, 0]);
  raw.sb._furnaceJob = { pos: { x: 9, y: 64, z: 9 }, count: 3 };
  assert.strictEqual(raw.G.ironOfGoal(PICK_IRON), 0);
});

// Dix lots de viande entre l'armure et la descente, quatre suivis d'une fonte de fer : deux fois sur quatre, la viande avait cuit un but trop tôt.
test('la viande cuit à un autre but : les trois fers de la prochaine pioche, déjà en poche, vont avec elle', async () => {
  const goal = { name: 'planks', skill: 'craft', args: {} };
  const w = world({ objective: 'diamond', inv: { beef: 4, raw_iron: 3, iron_ingot: 3, furnace: 5, oak_planks: 14 } });
  await w.G.cookBetweenGoals(goal);
  assert.deepStrictEqual([w.inv.iron_ingot, w.inv.raw_iron, w.inv.cooked_beef, w.inv.furnace, w.ovens.size], [6, undefined, 4, 5, 0]);
  assert.ok(w.since() < 30, `${w.since()} s`);
  const iron = (inv, o = {}) => world(Object.assign({ objective: 'diamond', inv }, o)).G.ironOfGoal(goal);
  assert.strictEqual(iron({ raw_iron: 3 }), 3, 'la première');
  assert.strictEqual(iron({ raw_iron: 2, iron_ingot: 1 }), 2, 'un lingot resté de l’armure');
  assert.strictEqual(iron({ raw_iron: 2 }), 0, 'il en manque un : les trois cuiront ensemble');
  assert.strictEqual(iron({ raw_iron: 5, iron_pickaxe: 1 }), 3, 'celle de rechange, pas plus');
  assert.strictEqual(iron({ raw_iron: 3, iron_ingot: 3, iron_pickaxe: 1 }), 0, 'ses lingots sont déjà là');
  assert.strictEqual(iron({ raw_iron: 3, iron_pickaxe: 1, diamond_pickaxe: 1 }), 0, 'deux pioches');
  // Pendant l'armure et l'aide, le fer a ses propres règles ; un inventaire illisible ne prive pas de viande.
  for (const o of [{ objective: 'iron_armor' }, { objective: 'iron_help' }, { flags: { _wornArmor: () => new Set(['iron_boots']) } }, { flags: { _wornArmor: () => { throw new Error('illisible'); } } }]) {
    assert.strictEqual(iron({ raw_iron: 3 }, o), 0, JSON.stringify(o));
  }
});

test('coupé avec du fer au four : il redevient un travail de four, la viande reste dans les siens', async () => {
  const w = world({ inv: { beef: 4, raw_iron: 3, furnace: 5, oak_planks: 14 }, onTick: (x) => { if (x.t - 1e6 > 8000 && !x.cut) { x.cut = true; x.sb.taskToken.cancelled = true; } } });
  await w.G.cookBetweenGoals(PICK_IRON);
  const j = w.sb._furnaceJob;
  assert.deepStrictEqual([j.count, J.furnaceUnits(j).reduce((n, u) => n + u.count, 0), w.G.ovens().every((u) => u.name === 'beef')], [3, 3, true]);
  assert.ok(j.readyAt > w.t && j.readyAt < w.t + 25000);
  assert.strictEqual(w.G.ovens().reduce((n, u) => n + u.count, 0), 4);
});

test('un donneur attend la fin du lot d’un bot en forme, comme devant un seul four ; le soin, lui, se laisse appeler', async () => {
  const seen = [];
  const w = world({ inv: { beef: 4, furnace: 4, oak_planks: 8 }, onTick: (x) => { if (x.G.cooking()) seen.push(x.G.mateGateNow(null, true)); } });
  await w.G.cookMeatLot('goal');
  assert.ok(seen.length > 100 && seen.every((v) => v === 'busy'));
  assert.strictEqual(w.G.mateGateNow(null, true), null);
  w.sb._healCooking = true; w.sb._stillBusy = true;
  assert.strictEqual(w.G.mateGateNow(null, true), null);
});

// ─── AVANT DE DESCENDRE AU DIAMANT (25/12) : dès deux pièces, un four par pièce, taillés sur place et laissés là ─────────────────────────
test('deux bœufs crus et aucun four : ils se taillent, cuisent ensemble et restent là ; la table revient en poche', async () => {
  const w = world({ objective: 'diamond', inv: { beef: 2, cobblestone: 64, oak_planks: 6 } });
  assert.strictEqual(await w.G.diveCook(30000), 2);
  assert.deepStrictEqual([w.inv.cooked_beef, w.inv.beef, w.inv.cobblestone, w.ovens.size, w.G.ovens().length], [2, undefined, 48, 2, 0]);
  assert.deepStrictEqual(w.crafts.map((c) => [c.name, c.count, !!c._inPlace, !!c._stay]), [['furnace', 2, true, false]], 'reprise tout de suite : il s’en va');
  assert.ok(w.since() < 19, `${w.since()} s`);
  const ev = w.last('meat_cooked');
  assert.deepStrictEqual([ev.via, ev.count, ev.furnaces, ev.crafted, ev.reason], ['dive', 2, 2, 2, undefined]);
  free(w);
});

test('cinq pièces de la chasse, trois fours en poche : une fournée, et il ne perd pas de temps à les reprendre', async () => {
  const w = world({ objective: 'diamond', inv: { beef: 3, mutton: 2, furnace: 3, cobblestone: 40, oak_planks: 12 } });
  assert.strictEqual(await w.G.diveCook(30000), 5);
  assert.deepStrictEqual([w.inv.cooked_beef, w.inv.cooked_mutton, w.ovens.size + (w.inv.furnace || 0), w.G.ovens().length], [3, 2, 5, 0]);
  assert.ok(w.ovens.size >= 4 && w.since() < 21, `${w.ovens.size} fours, ${w.since()} s`);
});

test('un four se reprend seulement pendant que l’autre cuit encore', async () => {
  const w = world({ inv: { beef: 5, furnace: 3, oak_planks: 10 } });
  assert.strictEqual(await w.G.diveCook(40000), 5, 'deux pièces de plus valent une seconde fournée');
  assert.deepStrictEqual([w.inv.furnace, w.ovens.size, w.G.ovens().length], [1, 2, 0]);
  assert.ok(w.since() < 27, `${w.since()} s`);
});

test('avant la descente, le charbon ne garde que le fer déjà en poche', async () => {
  // Cinquante poches relevées au premier départ : la fonte d’avance gardée d’habitude en privait douze de feu.
  const w = world({ objective: 'diamond', inv: { beef: 2, coal: 2, furnace: 2 } });
  assert.strictEqual(await w.G.diveCook(30000), 2);
  assert.strictEqual(w.inv.coal, undefined);
  const iron = world({ objective: 'diamond', inv: { beef: 2, coal: 2, furnace: 2, raw_iron: 3 } });
  assert.deepStrictEqual([await iron.G.diveCook(30000), iron.inv.coal, iron.most], [2, 1, 1], 'dans un seul four : l’autre charbon cuira les trois fers');
  const last = world({ objective: 'diamond', inv: { beef: 2, coal: 1, furnace: 2, raw_iron: 3 } });
  assert.deepStrictEqual([await last.G.diveCook(30000), last.inv.coal, last.ev.length], [0, 1, 0]);
});

test('avant la descente, ni bois ni charbon : la pioche et la hache en bois déjà remplacées font cuire deux pièces', async () => {
  const w = world({ objective: 'diamond', inv: { beef: 3, furnace: 3, wooden_pickaxe: 1, wooden_axe: 1, stone_pickaxe: 2, stone_axe: 1 } });
  assert.strictEqual(await w.G.diveCook(30000), 2);
  assert.deepStrictEqual([w.inv.cooked_beef, w.inv.beef, w.inv.wooden_pickaxe, w.inv.wooden_axe, w.last('meat_cooked').fuel], [2, 1, undefined, undefined, 'wooden_pickaxex1+wooden_axex1']);
});

test('avant la descente : ni le temps, ni le feu, ni le calme → il ne sort rien', async () => {
  const bag = { beef: 4, furnace: 4, oak_planks: 8 };
  for (const o of [{ inv: { beef: 1, furnace: 4, oak_planks: 8 } }, { inv: { beef: 4, furnace: 4 } }, { inv: bag, foe: () => 12 }, { inv: bag, hp: 10 }, { inv: bag, flags: { isInWater: () => true } }, { inv: bag, flags: { _cookFailUntil: 2e6 } }]) {
    const w = world(o);
    assert.deepStrictEqual([await w.G.diveCook(30000), w.ev.length, w.since()], [0, 0, 0], JSON.stringify(o));
  }
  const late = world({ inv: bag });
  assert.deepStrictEqual([await late.G.diveCook(14000), late.since()], [0, 0]);
  // Un monstre dans une grotte sous ses pieds ne l’empêche pas de cuire dehors.
  const cave = world({ inv: bag, flags: { _nearestThreatDist: (floor) => (floor === -5 ? null : 9) } });
  assert.strictEqual(await cave.G.diveCook(30000), 4);
});

test('avant la descente, le temps compté ne se dépasse pas : ce qui cuit encore reste en mémoire', async () => {
  const w = world({ itemMs: 40000, inv: { beef: 4, furnace: 4, coal: 4 } });
  await w.G.diveCook(25000);
  assert.ok(w.since() < 27, `${w.since()} s`);
  assert.deepStrictEqual([w.last('meat_cooked').reason, w.G.ovens().length], ['timeout', 4]);
  free(w);
});
