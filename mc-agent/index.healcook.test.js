'use strict';
// CÂBLAGE DU LOT DE SOIN (24/12) : le VRAI texte d'index.js (healLotNow, healRawUse, healCook, hungerNetTick, loadFurnace…) dans un bac `vm`
// strict, devant de faux fours qui cuisent, une faim et des PV qui suivent les règles du jeu, à l'horloge virtuelle.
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

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; }
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const lineFn = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{.*\\}(?:\\s*//.*)?$`, 'm'), `function ${name}`);
const anyFn = (name) => { try { return lineFn(name); } catch (e) { return fnSrc(name); } };
const letSrc = (name) => grab(new RegExp(`^(?:let|const) ${name} = [^;]+;`, 'm'), name);

const SAT = { cooked_porkchop: 12.8, cooked_beef: 12.8, cooked_chicken: 7.2, cooked_mutton: 9.6, porkchop: 1.8, beef: 1.8, chicken: 1.2, mutton: 1.2, bread: 6 };
const BURN = (n) => (/^(coal|charcoal)$/.test(n) ? 80000 : n === 'stick' ? 5000 : 15000);
const key = (p) => `${p.x},${p.y},${p.z}`;

/** o = { hp, food, sat, inv, stand: [positions de fours debout], full: {clé: contenu}, foe(t), flags } */
function world(o = {}) {
  const w = { t: 1e6, hp: o.hp ?? 5, food: o.food ?? 14, sat: o.sat ?? 0, exh: 0, heal: 0, inv: Object.assign({ crafting_table: 1, stick: 2 }, o.inv), ovens: new Map(), raw: 0, ev: [], ate: [], spot: 0 };
  const add = (n, c) => { w.inv[n] = (w.inv[n] || 0) + c; if (w.inv[n] <= 0) delete w.inv[n]; };
  const oven = (pos, content = {}) => { const v = Object.assign({ pos, input: null, fuel: null, out: null, burn: 0, prog: 0 }, content); w.ovens.set(key(pos), v); return v; };
  for (const p of o.stand || []) oven(p, (o.full || {})[key(p)]);
  const step = (ms) => {
    for (let k = 0; k < ms; k += 50) {
      w.t += 50;
      for (const v of w.ovens.values()) {
        if (v.input && v.burn <= 0 && v.fuel) { v.burn = BURN(v.fuel.name); if (--v.fuel.count <= 0) v.fuel = null; }
        if (v.burn > 0) v.burn -= 50;
        if (!v.input || v.burn <= 0) { v.prog = 0; continue; }
        v.prog += 50;
        if (v.prog < 10000) continue;
        v.prog = 0;
        const name = v.input.name === 'raw_iron' ? 'iron_ingot' : C.RAW2COOKED[v.input.name];
        v.out = { name, count: (v.out ? v.out.count : 0) + 1 };
        if (--v.input.count <= 0) v.input = null;
      }
      if (w.hp <= 0 || w.hp >= 20) continue;
      w.heal += 50;
      const spend = (e) => { w.exh += e; while (w.exh >= 4) { w.exh -= 4; if (w.sat > 0) w.sat = Math.max(0, w.sat - 1); else w.food--; } };
      if (w.food >= 20 && w.sat > 0) { if (w.heal >= 500) { const f = Math.min(w.sat, 6); w.hp = Math.min(20, w.hp + f / 6); spend(f); w.heal = 0; } }
      else if (w.food >= 18) { if (w.heal >= 4000) { w.hp = Math.min(20, w.hp + 1); spend(6); w.heal = 0; } }
      else w.heal = 0;
    }
    if (o.onTick) o.onTick(w);
  };
  const items = () => Object.entries(w.inv).map(([name, count]) => ({ name, count }));
  const sleep = async (ms) => { step(Math.max(50, ms)); };
  const at = { x: 0.5, y: 64, z: 0.5 };
  const foe = () => (o.foe ? o.foe(w.t - 1e6, w) : null);
  const sb = {
    Object, Math, Number, Array, JSON, Promise, String, Error, Set, Map, Infinity, console,
    Date: { now: () => w.t },
    w, sleep, swallow: (tag, e) => { w.swallowed = (w.swallowed || []).concat(`${tag}: ${e && e.message}`); }, emit: (e) => w.ev.push(Object.assign({ t: w.t }, e)),
    healLotPlan: C.healLotPlan, HEAL_LOT_HP: C.HEAL_LOT_HP, HEAL_TARGET: C.HEAL_TARGET, HEAL_ENOUGH: C.HEAL_ENOUGH, isRawMeat: C.isRawMeat, rawEatAllowed: C.rawEatAllowed,
    COOK_LOT_HARD_MS: C.COOK_LOT_HARD_MS, SMELT_ITEM_MS: J.SMELT_ITEM_MS, jobReadyAt: J.jobReadyAt, furnaceUnits: J.furnaceUnits, fuelAtLoad: J.fuelAtLoad, meatCollectPlan: M.meatCollectPlan,
    healEatWanted: E.healEatWanted, cookFirstWhenHurt: E.cookFirstWhenHurt, MAX_HEAL_BITES: E.MAX_HEAL_BITES, eatWanted, pickFood, FOODS, EMERGENCY_FOODS, RANGED, foodPoints, buildCtxInv: () => w.inv,
    doneEarly: J.doneEarly, TAKE_MS: J.TAKE_MS, PLANKS_PER_LOG: J.PLANKS_PER_LOG, LATE_COOK_MS: 12000, CRAFT_COMBAT_WAIT_MS: 8000, FLED_HP: 12, FLED_CALM_MS: 60000, _curGoal: null, _mountainGo: async () => {},
    HOLD_HP: 6, IS_MAPPER: false, _eatBackoffUntil: 0, _rawDeferSince: 0, _hungerBusy: false, _lifeGen: 1, taskToken: { cancelled: false },
    _cookBusy: false, _furnaceJobBusy: false, _stillBusy: false, _shelterInFlight: null, _huntCookBusy: 0, _skillInFlight: 0, _rdvGoalRuns: 0, _craftDepth: 0,
    _furnaceJob: null, _parkedFurnaces: [], _meatJob: null, _extraWhy: null, _furnaceDist: () => null,
    _ironAidBusy: false, _rdvBusy: false, _rdvPending: null, _giftRecvBusy: false, _foodRecvBusy: false, aidFirstNow: () => false, ironToCookNow: () => 0,
    rescue: require('./rescue'), _healing: false, _healingOut: false, _healRestUntil: 0, _healOutRestUntil: 0,
    isInWater: () => false, isNight: () => false, nightUndergroundNow: () => false, escapeMaster: () => null, craftCombatNow: () => false, migrationOwnsBot: () => false,
    lifeStale: (g) => g !== sb._lifeGen, netCookFree: () => !(sb._skillInFlight > 0) && !sb._cookBusy, netMeatCookable: () => false, cookMeatLot: async () => 0,
    _seenThreatDist: () => foe(), _nearestThreatDist: () => foe(), foesInSight: () => (foe() == null ? [] : [{ name: o.foeName || 'zombie', dist: foe() }]),
    _diamondFaceVisible: () => o.blind !== true,
    _distToJob: (j) => Math.hypot(at.x - j.pos.x, at.y - j.pos.y, at.z - j.pos.z),
    vec3Lib: (x, y, z) => ({ x, y, z }), stopMotion() {}, withTimeout: (p) => p, furnaceHands: (fn) => fn(), craftItem: async (b, a) => {
      const log = a.name.replace('_planks', '_log'); add(log, -a.count); add(a.name, 4 * a.count); step(200); return { ok: true };
    },
    pocketShows: async (n, c) => (w.inv[n] || 0) >= c, _invTotal: (f) => items().filter(f).reduce((s, i) => s + i.count, 0),
    makeRoomForTableReclaim: async () => {}, cellSealedNow: () => true, nightSeal: async () => 0, pfGoals: {},
    placeExtraFurnace: async () => {
      if (o.noSpot || !w.inv.furnace) { sb._extraWhy = 'no_spot'; return null; }
      add('furnace', -1); step(400); return Object.assign({}, oven({ x: 1, y: 64, z: w.spot++ }).pos);
    },
    placeFurnace: async (where) => { w.where = where; const p = await sb.placeExtraFurnace(); return p ? { ok: true, pos: p } : { ok: false, reason: 'no_space' }; },
    reclaimBlock: async (pos) => {
      const v = w.ovens.get(key(pos)); assert.ok(v, 'il casse un four qui n’est plus là');
      assert.ok(!sb.isMyFurnace(pos), 'gardé (keepFurnace) : bot.dig le refuserait');
      step(1800); w.ovens.delete(key(pos)); add('furnace', 1); for (const i of [v.input, v.out, v.fuel]) if (i) add(i.name, i.count);
    },
    eatBite: async (food, tag) => {
      if (o.noBite && o.noBite(w)) return false;
      assert.ok(w.inv[food.name] > 0, `il mange ${food.name}, qu’il n’a pas`);
      const hp = w.hp; step(1650); add(food.name, -1); w.food = Math.min(20, w.food + FOOD_POINTS[food.name]); w.sat = Math.min(w.food, w.sat + (SAT[food.name] || 0));
      w.ate.push(food.name); w.ev.push({ t: w.t, type: 'ate', item: food.name, via: tag, hp }); return true;
    },
    openMyFurnace: async (pos) => {
      const v = w.ovens.get(key(pos)); if (!v || (o.shut && o.shut(w))) return null;
      step(100);
      const take = (slot) => async () => { const i = v[slot]; v[slot] = null; if (i) add(i.name, i.count); };
      const put = (slot) => async (name, _m, n) => { assert.ok(!v[slot] || v[slot].name === name, 'slot pris'); assert.ok(w.inv[name] >= n, `${n} ${name} en poche`); add(name, -n); v[slot] = { name, count: (v[slot] ? v[slot].count : 0) + n }; step(50); };
      return { inputItem: () => v.input, outputItem: () => v.out, fuelItem: () => v.fuel, takeOutput: take('out'), takeInput: take('input'), takeFuel: take('fuel'), putFuel: put('fuel'), putInput: put('input'), items, close() {} };
    },
  };
  const names = new Proxy({}, { get: (_, n) => ({ id: n }) });
  sb.bot = {
    entity: { position: at }, currentWindow: null, registry: { itemsByName: names, blocksByName: { furnace: { id: 61 } } }, inventory: { items },
    get health() { return w.hp; }, get food() { return w.food; }, get foodSaturation() { return w.sat; },
    findBlocks: ({ maxDistance }) => [...w.ovens.values()].map((v) => v.pos).filter((p) => sb._distToJob({ pos: p }) <= maxDistance + 1),
    blockAt: (p) => { const v = w.ovens.get(key(p)); return v ? { name: 'furnace', position: v.pos, getProperties: () => ({ lit: v.burn > 0 }) } : { name: 'air' }; },
  };
  Object.assign(sb, o.flags);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + ['_healCooking', '_healOvens', '_healOffUntil', '_healKeepAt', 'HEAL_FOE_SEEN', 'HEAL_FOE_NEAR', 'HEAL_REACH', 'HEAL_KEEP_MS', 'HEAL_KEEP_HUNT_MS', 'HEAL_STAY_MS', 'HEAL_DIGEST_MS', 'HEAL_KICK_MS', 'HEAL_QUEUE_MS', 'HEAL_HOOKED', 'NO_HEAL_LOT'].map(letSrc)
    .concat(['giftUnderway', 'healFoe', 'freeOvens', 'healOvensHere', 'ironOvenSoon', 'healLotNow', 'healRawUse', 'mealKeepsRaw', 'healHoldsBite', 'healOvenQueue', 'healOvenFill', 'healOvenTake', 'healOvenBack', 'healCook', 'healCookStep', 'healOutNow', 'healDueNow',
      'healCookMine', 'healLeftCollect', 'huntHealReady', 'hungerNetTick', 'isMyFurnace', '_jobHas', 'furnaceLit', 'furnaceCalm', 'loadFurnace', 'emptyFurnace', 'lastItems', 'takeFurnace', 'meatJobCollect'].map(anyFn),
    ['this.G = { healLotNow, healRawUse, healHoldsBite, healCook, healCookStep, healCookMine, healLeftCollect, huntHealReady, hungerNetTick, freeOvens, ovens: () => _healOvens, cooking: () => _healCooking, off: () => _healOffUntil };']).join('\n')
    .replace(/^let (_healCooking|_healOvens)/gm, 'var $1'), sb);
  return Object.assign(w, { sb, G: sb.G, step, add, items, last: (type) => w.ev.filter((e) => e.type === type).pop(), since: () => (w.t - 1e6) / 1000 });
}
const PIG = { porkchop: 3, furnace: 2, oak_planks: 6 };
/** Attend 16 PV, le filet passant toutes les cinq secondes. → secondes */
async function until16(w, tick) { while (w.hp < 16 && w.since() < 400) { await tick(); w.step(1000); } return w.since(); }

test('5 PV, faim 14, deux fours, des planches : deux morceaux au four, mangés cuits, 16 PV en moins de 28 s, les fours reviennent', async () => {
  const w = world({ inv: PIG });
  const got = await w.G.healCook('goal');
  assert.strictEqual(got, 2);
  assert.deepStrictEqual(w.ate, ['cooked_porkchop', 'cooked_porkchop']);
  const ev = w.last('heal_cook');
  w.step(1500);                                                 // la seconde bouchée agit pendant qu'il repart
  assert.ok(w.hp >= 16 && w.since() < 28, `${w.hp} PV en ${w.since()} s`);
  assert.deepStrictEqual([ev.via, ev.pieces, ev.cooked, ev.ate, ev.furnaces, ev.standing, ev.fuel, ev.outcome], ['goal', 2, 2, 2, 2, 0, 'oak_planksx1+oak_planksx1', 'ok']);
  assert.deepStrictEqual([ev.hp0, ev.food0], [5, 14]);
  assert.ok(ev.hp >= 14 && ev.took_ms > 10000);
  assert.deepStrictEqual([w.inv.furnace, w.inv.porkchop, w.inv.oak_planks, w.ovens.size], [2, 1, 4, 0], 'rien ne reste derrière');
  assert.deepStrictEqual([w.sb._cookBusy, w.sb._stillBusy, w.G.cooking(), w.G.ovens().length], [false, false, false, 0]);
  assert.strictEqual(w.swallowed, undefined);
});

test('avant, après : le filet mangeait le cru ; il cuit d’abord quand il est libre', async () => {
  const cru = world({ inv: { porkchop: 3 } });                  // sans four : la règle d'avant
  const s0 = await until16(cru, () => cru.G.hungerNetTick());
  const cuit = world({ inv: PIG });
  const s1 = await until16(cuit, () => cuit.G.hungerNetTick());
  assert.ok(cru.ate.every((n) => n === 'porkchop') && cuit.ate.every((n) => n === 'cooked_porkchop'), `${cru.ate} | ${cuit.ate}`);
  assert.ok(s1 < 30 && s0 > 2 * s1, `cru ${s0} s, cuit ${s1} s`);
});

test('des fours debout à portée de main servent d’abord, et restent là', async () => {
  const stand = [{ x: 2, y: 64, z: 0 }, { x: -2, y: 64, z: 0 }];
  const w = world({ inv: PIG, stand });
  assert.strictEqual(await w.G.healCook('goal'), 2);
  const ev = w.last('heal_cook');
  assert.deepStrictEqual([ev.furnaces, ev.standing, w.inv.furnace, w.ovens.size], [2, 2, 2, 2]);
  assert.strictEqual(world({ inv: { porkchop: 3, oak_planks: 6 }, stand, blind: true }).G.healLotNow().reason, 'no_furnace', 'derrière la roche il ne les voit pas');
});

test('un four debout qui contient quelque chose n’est pas à nous : rien n’est jeté, le suivant sert', async () => {
  const stand = [{ x: 2, y: 64, z: 0 }, { x: -2, y: 64, z: 0 }];
  const w = world({ inv: { porkchop: 2, oak_planks: 6 }, stand, full: { '2,64,0': { input: { name: 'raw_iron', count: 4 } } } });
  assert.strictEqual(await w.G.healCook('goal'), 2, 'les deux parts dans le four qui reste');
  assert.deepStrictEqual([w.last('heal_cook').pieces, w.last('heal_cook').furnaces], [2, 1]);
  assert.deepStrictEqual(w.ovens.get('2,64,0').input, { name: 'raw_iron', count: 4 });
  assert.strictEqual(w.inv.raw_iron, undefined);
  assert.ok(w.since() < 35, `${w.since()} s`);
});

test('dernière bouchée avalée à 5 PV : il attend de repasser dix PV (quatre secondes au plus), il ne repart pas dans la zone rouge', async () => {
  const w = world({ food: 8, inv: { mutton: 2, oak_planks: 6 }, stand: [{ x: 2, y: 64, z: 0 }, { x: -2, y: 64, z: 0 }] });
  assert.strictEqual(await w.G.healCook('goal'), 2);
  assert.ok(w.last('heal_cook').hp >= 8 && w.since() < 21, `${w.last('heal_cook').hp} PV à ${w.since()} s`);
});

test('mon fer cuit dans tous les fours : on attend sa fin s’il finit bientôt, sinon le cru se mange', () => {
  const job = (left) => ({ pos: { x: 2, y: 64, z: 0 }, count: 3, readyAt: 1e6 + left, end: 1e6 + left });
  const stand = [{ x: 2, y: 64, z: 0 }];
  const w = world({ inv: { porkchop: 2, oak_planks: 6 }, stand, flags: { _furnaceJob: job(8000) } });
  assert.deepStrictEqual([w.G.freeOvens().length, w.G.healLotNow().go], [0, true]);
  const late = world({ inv: { porkchop: 2, oak_planks: 6 }, stand, flags: { _furnaceJob: job(40000) } });
  assert.strictEqual(late.G.healLotNow().reason, 'no_furnace');
});

test('la suite de la file : le fer sort, puis la viande prend la place', async () => {
  const w = world({ inv: { porkchop: 2, oak_planks: 6 }, stand: [{ x: 2, y: 64, z: 0 }], full: { '2,64,0': { input: { name: 'raw_iron', count: 1 }, fuel: { name: 'coal', count: 1 } } },
    flags: { _furnaceJob: { pos: { x: 2, y: 64, z: 0 }, count: 1, readyAt: 1e6 + 10000, end: 1e6 + 10000 } } });
  w.sb.takeDoneFurnace = async () => false;
  w.sb.collectFurnaceJob = async (why) => { w.why = why; const v = w.ovens.get('2,64,0'); w.sb._furnaceJob = null; assert.ok(v.out, 'le fer est cuit'); w.add('iron_ingot', v.out.count); w.ovens.delete('2,64,0'); w.add('furnace', 1); return true; };
  assert.strictEqual(await w.G.healCook('goal'), 2);
  assert.deepStrictEqual([w.why, w.inv.iron_ingot, w.sb._furnaceJobBusy], ['heal', 1, false]);
});

test('un monstre arrive : il laisse tout, sans rien manger de cru ; en repassant il reprend viande et fours', async () => {
  let gone = false;
  const w = world({ inv: PIG, foe: (ms) => (ms > 6000 && !gone ? 7 : null) });
  assert.strictEqual(await w.G.healCook('goal'), 0);
  assert.ok(w.since() < 8, `parti à ${w.since()} s`);
  assert.deepStrictEqual([w.last('heal_cook').outcome, w.last('heal_cook').left, w.ate.length, w.G.ovens().length, w.sb._stillBusy], ['threat', 2, 0, 2, false]);
  assert.ok(w.G.ovens().every((u) => w.sb.isMyFurnace(u.pos)), 'personne ne les casse');
  gone = true;
  w.hp = 14;                                                  // soigné autrement entre-temps
  w.step(20000);
  await w.G.healLeftCollect('goal');
  assert.deepStrictEqual([w.inv.cooked_porkchop, w.inv.furnace, w.G.ovens().length, w.sb._meatJob], [2, 2, 0, null]);
});

test('revenu blessé devant ses fours : il attend et mange ce qu’il y avait mis, il n’en pose pas d’autres', async () => {
  let foe = 7;
  const w = world({ inv: PIG, foe: (ms) => (ms > 6000 ? foe : null) });
  await w.G.healCook('goal');
  foe = null;
  w.step(6000);
  assert.strictEqual(await w.G.healCook('goal'), 2);
  assert.deepStrictEqual([w.last('heal_cook').pieces, w.inv.furnace, w.inv.porkchop, w.ate[0]], [0, 2, 1, 'cooked_porkchop']);
  w.step(1500);
  assert.ok(w.hp >= 16, `${w.hp} PV`);
});

test('chassé de ses fours : il n’y retourne pas exprès avant une minute, ni sous 12 PV', async () => {
  const w = world({ inv: PIG, foe: (ms) => (ms > 6000 ? 7 : null) });
  await w.G.healCook('goal');
  w.sb._nearestThreatDist = () => null;
  const walks = []; const at = w.sb.bot.entity.position;
  w.sb.bot.pathfinder = { goto: async () => { walks.push(w.hp); at.x = 0.5; } };
  w.sb.pfGoals.GoalNear = function GoalNear() {};
  for (const [hp, ms] of [[14, 20000], [9, 60000]]) {
    at.x = 12; w.hp = hp; w.step(ms); w.hp = hp;
    await w.G.healLeftCollect('goal');
    assert.deepStrictEqual([walks.length, w.G.ovens().length], [0, 2], `${hp} PV, ${ms / 1000} s plus tard`);
  }
  w.hp = 13;
  await w.G.healLeftCollect('goal');
  assert.deepStrictEqual([walks.length, w.inv.cooked_porkchop, w.inv.furnace, w.G.ovens().length], [1, 2, 2, 0]);
});

test('trop loin ou trop tard : tant pis pour la viande', async () => {
  const w = world({ inv: PIG, foe: (ms) => (ms > 6000 ? 7 : null) });
  await w.G.healCook('goal');
  w.sb._nearestThreatDist = () => null;
  w.hp = 14;
  w.sb.bot.entity.position.x = 60;
  await w.G.healLeftCollect('goal');
  assert.deepStrictEqual([w.G.ovens().length, w.sb._meatJob], [2, null], 'gardés en mémoire');
  w.step(11 * 60000);
  await w.G.healLeftCollect('goal');
  assert.strictEqual(w.G.ovens().length, 0);
});

// EN AIDANT, ON N'ATTEND JAMAIS LA VIANDE (carteD28 : 10 et 19 s devant le four pendant que le dernier attendait son plastron).
test('meatJobCollect : en entraide, ce qui est cuit est pris et le reste revient cru, sans attendre ; hors entraide, il attend', async () => {
  const run = async (type) => {
    const pos = { x: 1, y: 64, z: 0 };
    const lot = { input: { name: 'porkchop', count: 2 }, out: { name: 'cooked_porkchop', count: 1 } };
    const w = world({ hp: 20, inv: { furnace: 1 }, stand: [pos], full: { '1,64,0': lot } });
    w.sb.world = { objective: { type } };
    w.sb._meatJob = { pos, out: 'cooked_porkchop', count: 3, at: w.t, readyAt: w.t + 7000 };                                     // sous MEAT_WAIT_MS : « wait »
    const t0 = w.t;
    await w.sb.meatJobCollect('goal');
    return [w.t - t0, w.inv.cooked_porkchop || 0, w.inv.porkchop || 0];
  };
  const [aid, cooked, raw] = await run('iron_help');
  assert.ok(aid < 5000, `${aid / 1000} s`);
  assert.deepStrictEqual([cooked, raw], [1, 2]);
  assert.ok((await run('iron_armor'))[0] >= 7000, 'pour moi, la viande vaut l attente');
});

test('le jeton annulé, la vie finie, une remise qui attend : la main est rendue', async () => {
  const tok = { cancelled: false };
  const w = world({ inv: PIG, onTick: (x) => { if (x.t - 1e6 > 4000) tok.cancelled = true; } });
  await w.G.healCook('low_hp_recover', { token: tok });
  assert.deepStrictEqual([w.last('heal_cook').outcome, w.since() < 6], ['cancelled', true]);
  const call = world({ inv: PIG, onTick: (x) => { if (x.t - 1e6 > 5000) call.sb._rdvPending = { at: x.t, cut: false }; } });
  assert.strictEqual(await call.G.healCook('goal'), 0, 'un donneur appelle : il se libère');
  assert.deepStrictEqual([call.last('heal_cook').outcome, call.last('heal_cook').left, call.since() < 7], ['gift', 2, true]);
  for (const flags of [{ _ironAidBusy: true }, { _rdvBusy: true }, { _rdvPending: { at: 1 } }, { _giftRecvBusy: true }, { _foodRecvBusy: true }, { aidFirstNow: () => true }]) {
    const g = world({ inv: PIG, flags });
    assert.strictEqual(await g.G.healCook('goal'), 0, JSON.stringify(flags));
    assert.strictEqual(g.ev.length, 0);
    assert.strictEqual(await g.G.hungerNetTick(), true);
    assert.strictEqual(g.ate[0], 'porkchop', 'il mange comme avant');
  }
});

test('un lot qui rate (pas une case libre) : le cru se mange tout de suite, et on n’insiste pas une minute', async () => {
  const w = world({ inv: PIG, noSpot: true });
  assert.strictEqual(await w.G.hungerNetTick(), true);
  assert.strictEqual(w.ate[0], 'porkchop');
  assert.deepStrictEqual([w.last('heal_cook').cooked, w.last('heal_cook').outcome], [0, 'no_spot']);
  assert.ok(w.G.off() - w.t > 50000);
  assert.strictEqual(w.G.healLotNow().can, false);
});

test('en chasse : le premier morceau attend, la chasse s’arrête au lot ; sans four il mange comme avant', async () => {
  const w = world({ inv: { porkchop: 1, furnace: 2, oak_planks: 6 }, flags: { _huntCookBusy: 1 } });
  assert.strictEqual(await w.G.hungerNetTick('hunt'), false);
  assert.strictEqual(w.G.huntHealReady(), false);
  assert.strictEqual(w.G.healHoldsBite(), true, 'le réflexe non plus');
  w.add('porkchop', 1);
  assert.strictEqual(w.G.huntHealReady(), true, 'deux côtelettes à cuire : le lot est là');
  w.step(70000);
  assert.strictEqual(await w.G.hungerNetTick('hunt'), true, 'une minute de chasse sans lot : il mange');
  const none = world({ inv: { porkchop: 1 }, flags: { _huntCookBusy: 1 } });
  assert.strictEqual(await none.G.hungerNetTick('hunt'), true);
  assert.deepStrictEqual([none.G.huntHealReady(), none.G.healHoldsBite()], [false, false]);
  const low = world({ hp: 4, food: 15, inv: { porkchop: 1, furnace: 2, oak_planks: 6 }, flags: { _huntCookBusy: 1 } });
  assert.strictEqual(await low.G.hungerNetTick('hunt'), true, '4 PV et la faim à trois points de 18 : ce morceau-là tout de suite');
});

// 25/12 : 85 viandes sur 211 avalées crues au fond. Aux provisions, les fours sont à une minute de là : en forme, le cru les attend.
test('aux provisions avant le diamant : le cru attend les fours, sauf à 6 de faim ou à 10 PV', async () => {
  const trip = (o) => world({ hp: 13, food: 8, inv: { beef: 2 }, ...o, flags: { _huntCookBusy: 1, _mealTrip: { busy: true } } });
  const w = trip();
  assert.deepStrictEqual([await w.G.hungerNetTick('hunt'), w.G.healHoldsBite(), w.ate], [false, true, []]);
  assert.deepStrictEqual([await trip({ food: 6 }).G.hungerNetTick('hunt'), await trip({ hp: 10 }).G.hungerNetTick('hunt')], [true, true]);
  const bread = trip({ inv: { beef: 2, bread: 1 } });
  assert.deepStrictEqual([await bread.G.hungerNetTick('hunt'), bread.ate[0]], [true, 'bread'], 'ce qui se mange tel quel, tout de suite');
  const after = trip(); after.sb._mealTrip.busy = false;
  assert.deepStrictEqual([await after.G.hungerNetTick('hunt'), after.G.healHoldsBite()], [true, false]);
});

test('le filet et le planner : entre deux buts le cru attend vingt secondes ; en plein but, comme avant au-dessus de 6 PV', async () => {
  const w = world({ hp: 9, inv: PIG, flags: { _rdvGoalRuns: 1 } });
  assert.strictEqual(await w.G.hungerNetTick(), false);
  assert.strictEqual(w.G.healHoldsBite(), true);
  w.step(21000);
  assert.strictEqual(await w.G.hungerNetTick(), true);
  const busy = world({ hp: 9, inv: PIG, flags: { _rdvGoalRuns: 1, _skillInFlight: 1 } });
  assert.strictEqual(await busy.G.hungerNetTick(), true);
  assert.strictEqual(busy.ate[0], 'porkchop');
  const low = world({ hp: 6, inv: PIG, flags: { _rdvGoalRuns: 1, _skillInFlight: 1 } });
  assert.strictEqual(await low.G.hungerNetTick(), false, 'à 6 PV son but va être coupé (dyingCutTick)');
  const fit = world({ hp: 12, inv: PIG });
  assert.deepStrictEqual([fit.G.healLotNow().can, fit.G.healHoldsBite(), await fit.G.healCookStep()], [false, false, 0], 'en forme : rien ne change');
});

test('dans un escalier ou une galerie, le lot cuit à l’arrêt, au crochet de survie ; ailleurs le but n’est pas arrêté', async () => {
  const w = world({ hp: 9, inv: PIG, flags: { _rdvGoalRuns: 1, _skillInFlight: 1, _curGoal: { skill: 'branchMine' } } });
  assert.strictEqual(await w.G.hungerNetTick(), false, 'le cru attend le prochain arrêt');
  assert.ok(await w.G.healCookMine() > 0);
  assert.ok(w.ate.length && w.ate.every((n) => n === 'cooked_porkchop'));
  const cave = world({ hp: 9, inv: PIG, flags: { _rdvGoalRuns: 1, _skillInFlight: 1, _curGoal: { skill: 'diamondCave' } } });
  assert.deepStrictEqual([await cave.G.healCookMine(), cave.ev.length], [0, 0]);
});

test('4 PV et la faim à deux points de 18 : un cru tout de suite, les autres au four', async () => {
  const w = world({ hp: 4, food: 16, inv: PIG });
  assert.ok(await w.G.healCook('goal') > 0);
  assert.deepStrictEqual([w.ate[0], w.last('heal_cook').raw_first, w.ate.slice(1).every((n) => n === 'cooked_porkchop')], ['porkchop', 'porkchop', true]);
  assert.ok(w.hp >= 16, `${w.hp} PV`);
});

test('du cuit plein la poche : il le mange, pas de four', async () => {
  const w = world({ inv: Object.assign({ cooked_beef: 3 }, PIG) });
  assert.deepStrictEqual([w.G.healLotNow().reason, await w.G.healCook('goal'), await w.G.hungerNetTick()], ['healing', 0, true]);
  assert.strictEqual(w.ate[0], 'cooked_beef');
});

test('le cuit et le pain ne sont jamais retenus ; pendant la cuisson, il mange ce qui est prêt', async () => {
  const w = world({ inv: Object.assign({ bread: 1 }, PIG) });
  assert.strictEqual(w.G.healHoldsBite(), false);
  await w.G.healCook('goal');
  assert.strictEqual(w.ate[0], 'bread');
  assert.ok(!w.ate.includes('porkchop'));
});

test('muré : ce qui rôde dehors ne compte pas, le premier four va dans la paroi de l’abri', async () => {
  const w = world({ inv: PIG, foe: () => 3, flags: { _shelterInFlight: {} } });
  assert.strictEqual(await w.G.healCook('low_hp_recover'), 0);
  assert.strictEqual(await w.G.healCook('low_hp_recover', { sealed: true }), 2);
  assert.deepStrictEqual([w.where, w.sb._stillBusy], ['shelter', true], 'toujours terré');
});

test('à 6 PV, sous terre ou la nuit, il se met à couvert avant de cuire ; dehors la nuit, dès 10 PV', async () => {
  assert.strictEqual(await world({ hp: 6, inv: PIG, flags: { nightUndergroundNow: () => true } }).G.healCookStep(), 0);
  assert.strictEqual(await world({ hp: 6, inv: PIG, flags: { isNight: () => true } }).G.healCookStep(), 0);
  assert.strictEqual(await world({ hp: 6, inv: PIG }).G.healCookStep(), 2);
  // À 7 PV, dehors la nuit, healFirstStep creuse son trou et la viande y cuit. Sous terre, ou une pièce à livrer : sur place, comme avant.
  assert.strictEqual(await world({ hp: 7, inv: PIG, flags: { isNight: () => true } }).G.healCookStep({ skill: 'gatherLog' }), 0);
  assert.strictEqual(await world({ hp: 7, inv: PIG, flags: { isNight: () => true, nightUndergroundNow: () => true } }).G.healCookStep() > 0, true);
  assert.strictEqual(await world({ hp: 7, inv: PIG, flags: { isNight: () => true } }).G.healCookStep({ skill: 'deliverIronAid' }) > 0, true);
  assert.strictEqual(await world({ hp: 7, inv: PIG, flags: { isNight: () => true, _healOutRestUntil: 2e6 } }).G.healCookStep() > 0, true, 'le trou n a rien donné : il cuit ici');
});

test('une seule sorte de four, deux morceaux : le premier se mange pendant que l’autre cuit ; une bûche se fend', async () => {
  const w = world({ inv: { porkchop: 2, furnace: 1, oak_log: 1 } });
  assert.strictEqual(await w.G.healCook('goal'), 2);
  const first = w.ev.find((e) => e.type === 'ate');
  assert.ok((first.t - 1e6) / 1000 < 14, `première bouchée à ${(first.t - 1e6) / 1000} s`);
  assert.strictEqual(w.last('heal_cook').fuel, 'oak_planksx2');
  assert.deepStrictEqual([w.inv.oak_planks, w.inv.furnace], [2, 1]);
});

test('un four qui ne s’ouvre plus ne le retient pas', async () => {
  const w = world({ inv: PIG, shut: (x) => x.t - 1e6 > 9000 });
  assert.strictEqual(await w.G.healCook('goal'), 0);
  assert.ok(w.since() < 30, `${w.since()} s`);
  assert.strictEqual(w.last('heal_cook').left, 2);
});

test('câblage : le planner, la récupération, la chasse, le réflexe et la garde des fours', () => {
  const run = fnSrc('runSkillWithTelemetry');
  assert.ok(run.indexOf('healCookStep') > run.indexOf('foodFirstStep(g') && run.indexOf('healCookStep') < run.indexOf('healFirstStep(g)'), 'après la faim, avant le trou de soin');
  for (const src of [run, fnSrc('cookBetweenGoals')]) assert.match(src, /await healCookStep\(g\)/, 'une livraison se reconnaît à son but');
  assert.match(fnSrc('recoverLowHp'), /healCook\('low_hp_recover', \{ sealed, token: opts\.token \}\)/);
  assert.match(fnSrc('huntCookGoal'), /healLot: \(\) => healCook\('hunt'\)/);
  assert.match(fnSrc('grazeStep'), /huntHealReady\(\)[\s\S]*_huntCookBusy--[\s\S]*healCook\('hunt'\)/, 'la chasse en passant cuit aussi, une fois finie');
  assert.match(fnSrc('cookBetweenGoals'), /healLeftCollect\('goal'\)/);
  assert.match(fnSrc('smeltWithFurnace'), /healLeftCollect\('smelt'\)/);
  assert.match(SRC, /return healHoldsBite\(\{ sealed \}\) \|\| _combatEatHeld\('reflex', \{ sealed \}\);/);
  assert.match(fnSrc('branchSurvivalTick'), /healCookMine\(\)[\s\S]*cookMeatLot\('mine'/);
  assert.match(fnSrc('descentSurvivalTick'), /healCookMine\(\)/);
  // Arène, 24/12 : blessé à 8 PV en plein `descend_y16`, il attendait un crochet que cette descente-là n'avait pas, puis mangeait cru.
  assert.match(fnSrc('runGoalSkill'), /onSurvivalTick: typeof healCookMine === 'function' \? healCookMine : null[\s\S]*descendDiagonal\(bot, _dArgs, _tok\)/);
  assert.match(fnSrc('fightGateDeps'), /eatHeld: .*healHoldsBite\(\)/);
  assert.match(fnSrc('mateGateNow'), /_stillBusy && !walled && !\(typeof _healCooking !== 'undefined' && _healCooking\)/, 'un donneur peut l’appeler');
  assert.match(fnSrc('sosTick'), /!cooking/, 'son repas cuit : pas d’appel à l’aide');
  assert.match(fnSrc('foodRunTick'), /_healCooking\) return;[\s\S]*foodStock\(\)/, 'ni de sortie nourriture : la poche est vide, les fours non');
});
