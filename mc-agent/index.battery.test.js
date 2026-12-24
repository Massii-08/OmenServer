'use strict';
// CÂBLAGE DE LA BATTERIE DE FOURS (23/12). Le VRAI texte d'index.js tourne dans un bac à sable strict (piège #56), avec
// autant de fours que le bot en pose et une horloge : 10 s par fer et par four, comme en jeu.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const FJ = require('./furnaceJob');
const { buildCtxInv, nextArmorCost, wantsOpportunisticArmor, armorNeed } = require('./goals');
const STONE = require('./stoneDig');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);
const letSrc = (n) => grab(new RegExp(`^let ${n} = [^;]+;`, 'm'), n);
const T0 = 1_800_000_000_000;
const FNS = ['_furnaceDist', 'furnaceJobNear', 'setFurnaceJob', 'deferFurnaceJob', 'placeFurnace', 'emptyFurnace', 'furnaceHands', 'craftHands', 'furnaceCraftable',
  'placeExtraFurnace', 'thinFurnace', 'spreadFurnaces', 'loadFurnace', 'furnaceLit', 'startFurnaceJob', 'furnaceCalm', 'takeFurnace', 'collectFurnaceJob', 'finishFurnaceJob', 'workNearFurnace', 'cookIron', '_invTotal',
  'setParkedFurnaces', 'parkFurnaceJob', 'adoptFurnace', '_distToJob', 'adoptNearbyFurnace', '_jobHas', 'furnacePocket', 'isMyFurnace', 'noteFurnaceDug', '_workAt', 'furnaceHome', 'furnaceHop',
  'furnaceReach', 'furnaceCarve', 'furnaceMakeWay', 'openMyFurnace', 'smashFurnace', 'takeDoneFurnace', 'lastItems', 'batteryHere', 'stoneHere', 'stoneByStair', 'digFurnaceStone', 'stoneNearFurnace', 'pocketShows', 'ironToCookNow', 'nearNeedsNow'];

const key = (p) => `${p.x},${p.y},${p.z}`;
/** o.near : ce qui est en vue autour du four ({ coal, stone, wood }) ; o.bag : la poche ; o.onOpen(sb, pos, n) : avant chaque ouverture ; o.dead : cases qui ne s'ouvrent pas ; o.mute : chargement perdu. */
function sandbox(o = {}) {
  const clock = { t: T0 };
  const near = o.near || {};
  const bag = Object.assign({ furnace: 1 }, o.bag);
  const ovens = new Map();
  const add = (n, q) => { bag[n] = (bag[n] || 0) + q; };
  const IDS = { raw_iron: 1, coal: 2, oak_planks: 3, oak_log: 4, birch_planks: 5 };
  const NAME = Object.fromEntries(Object.entries(IDS).map(([k, v]) => [v, k]));
  const itemMs = o.itemMs || 10000;
  const cook = (v) => {
    const n = Math.min(v.raw, Math.floor((clock.t - v.at) / itemMs), Math.floor(v.heat));
    if (n > 0) { v.raw -= n; v.out += n; v.heat -= n; v.at += n * itemMs; }
  };
  const put = (p) => { bag.furnace--; ovens.set(key(p), { raw: 0, heat: 0, out: 0, at: clock.t, fuel: null }); };
  const block = (p) => {
    const v = ovens.get(key(p));
    if (v) return { name: 'furnace', boundingBox: 'block', position: p, getProperties: () => { cook(v); return { lit: v.heat > 0 && v.raw > 0 }; } };
    const name = (o.blocks || {})[key(p)] || (p.y >= 64 ? 'air' : 'stone');
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: p };
  };
  const pos = { x: 0.5, y: 64, z: 0.5, floored: () => ({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) }) };
  let opens = 0;
  const late = [];                                                 // o.lag : la poche ne montre la fabrication qu'après ce délai
  const settle = () => { for (const l of late.splice(0)) if (clock.t >= l.at) l.fn(); else late.push(l); };
  const make = (fn) => { if (o.lag) late.push({ at: clock.t + o.lag, fn }); else fn(); };
  const sb = {
    events: [], clock, bag, ovens, block, depth: [],
    emit(e) { sb.events.push(e); }, swallow(ctx, e) { sb.swallowed = (sb.swallowed || []).concat(ctx + ':' + (e && e.message)); },
    Date: { now: () => clock.t }, Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp, Error, Infinity,
    ...FJ, buildCtxInv, nextArmorCost, wantsOpportunisticArmor, armorNeed,
    world: { objective: { type: 'iron_armor' } }, taskToken: { cancelled: false },
    _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, _fillCapBusy: false, _oreGrabBusy: false, _tpCount: 0, _tpWarmupAt: 0, CRAFT_COMBAT_WAIT_MS: 8000,
    _nearestThreatDist: () => (sb.foe == null ? null : sb.foe), craftCombatNow: () => !!sb.fight,
    went: [], foe: o.foe,
    _mountainGo: async (g) => { sb.went.push(clock.t); clock.t += 1000; Object.assign(pos, { x: g.x + 0.5, y: g.y, z: g.z + 1.5 }); }, _caveLegsTo: async () => false, _caveRouteTo: async () => false, _caveSettle: async () => true,
    pfGoals: { GoalNear: function G(x, y, z) { Object.assign(this, { x, y, z }); } }, vec3Lib: (x, y, z) => ({ x, y, z }),
    _workSet: false, _workPos: null, loadBaseState: () => sb.memo || {}, saveBaseState: (m) => { sb.memo = m; },
    isInWater: () => false, nightLockdownNow: () => false, nightUndergroundNow: () => false, settleSurvivalKit: async () => {},
    _wornArmor: () => new Set(o.worn || []), ironAidPure: require('./ironAid'), ironAidNow: () => o.aid || null, teamIronNow: () => o.team || 0, stepAsideForTable: async () => false, findLandTarget: () => null, makeRoomForTableReclaim: async () => {}, stopMotion() {},
    waitForBlock: async (p, n) => block(p).name === n, sleep: async (ms) => { clock.t += ms; settle(); if (o.onSleep) o.onSleep(sb); }, cellPlaceOpts: () => ({}),
    withTimeout: (p) => p, openFurnaceSoon: (b, block) => b.openFurnace(block), boundedTask: async (start) => start(sb.taskToken), lavaGuard: { strictFor() {} }, homewarp: { goWork() {}, bookmark: () => false }, awaitWarp: async () => ({}),
    placeBlockNear: async () => { sb.depth.push(sb._craftDepth); clock.t += 200; const p = { x: 1, y: 64, z: 0 }; put(p); return { ok: true, pos: p }; },
    // o.refuse(case, n, sb) : la pose n° n est refusée par le serveur ; 'late' : refusée chez nous, mais le four apparaît.
    placeAt: async (b, n, s, p = {}) => {
      sb.depth.push(sb._craftDepth); sb.poses = (sb.poses || 0) + 1;
      const no = o.noExtra ? true : o.refuse && o.refuse(s.cell, sb.poses, sb);
      clock.t += no && p.placeMs ? p.placeMs : 200;
      if (no !== true) put(s.cell);
      return no ? { ok: false, reason: 'refused', error: o.noExtra ? undefined : 'place_timeout' } : { ok: true, pos: s.cell };
    },
    bodyIn: () => false, FURNACE_CARVE_DIST: 20, LATE_COOK_MS: 12000, handBusy: () => null, rebuildPickHere: async () => true, carveTo: async () => ({ ok: false, reason: 'no_progress' }),
    reclaimBlock: async (p) => {
      sb.depth.push(sb._craftDepth); clock.t += 1500;
      const v = ovens.get(key(p));
      if (!v) return true;
      cook(v);
      if (sb.abortDig) { sb.abortDig = false; return false; }
      sb.lost = (sb.lost || 0) + v.raw + v.out;                      // cassé plein : tout tombe, et se ramasse au pied
      add('raw_iron', v.raw); add('iron_ingot', v.out);
      ovens.delete(key(p)); bag.furnace++;
      return true;
    },
    craftSmart: async (a) => {
      clock.t += 2000; sb.crafts = (sb.crafts || []).concat(a);
      make(() => { if (a.name === 'furnace') { bag.cobblestone -= 8 * a.count; bag.furnace += a.count; } else { bag[a.name.replace('_planks', '_log')] -= a.count; add(a.name, a.count * 4); } });
      if (a._stay && bag.crafting_table) { bag.crafting_table--; sb.table = true; }      // elle reste debout pour la pièce qui suit
      return { ok: true };
    },
    // L'escalier : trois pierres par marche, 0,8 s pièce. o.rock = 0 : que de la terre.
    pickTier: STONE.pickTier, stoneStairPlan: STONE.stoneStairPlan, stoneStairRetry: STONE.stoneStairRetry, turnYaw: (y) => y + 1, caveIronPick: { yawOf: () => 0 },
    stoneStart: async () => (o.deep ? { dx: 1, dz: 0 } : null), lavaNearby: () => !!o.lava, pluggedHere: () => false, skeletonFirstFlee: () => {}, fightGateDeps: () => ({}), survivalTick: async () => {}, eat: async () => {}, _creeperFlee: null,
    standingTableBlock: () => (sb.table ? { name: 'crafting_table' } : null),
    reclaimStandingTable: async () => { if (sb.table) { sb.table = false; add('crafting_table', 1); clock.t += 1500; } },
    descendDiagonal: async (b, a) => {
      sb.stairs = (sb.stairs || 0) + 1;
      for (let k = 0; k < 40; k++) {
        if (a.stopWhen()) return { ok: true, stopped: true };
        clock.t += 2400; add('cobblestone', o.rock == null ? 3 : o.rock);
        if (o.deep) { pos.x += 1; pos.y -= 1; sb.end = sb.job().readyAt; }
        if (o.onStep) o.onStep(sb, k);
      }
      return { ok: false, reason: 'max_depth' };
    },
    gathers: [], woodStillNeeded: () => o.woodNeed || 0,
    gather: async (b, a) => { sb.gathers.push([a.name[0], a.count]); clock.t += 5000; if (o.away) Object.assign(pos, o.away); for (const n of Object.keys(o.cut || {})) add(n, o.cut[n]); return { ok: false, reason: o.cut ? 'timeout' : 'collect_failed' }; },
    require: () => ({ scanExposedOres: (b, q) => (near.coal && q.names.includes('coal_ore') ? [{ x: 4, y: 64, z: 0 }] : []) }),
    smeltWithFurnace: async (i, out, n) => { sb.direct = n; return { ok: true, got: n }; },
    bot: {
      health: 20, entity: { position: pos, onGround: true }, look: async () => { if (o.noLook) throw new Error('look'); },
      inventory: { items: () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] })) },
      registry: { itemsByName: Object.fromEntries(Object.entries(IDS).map(([k, id]) => [k, { id }])), blocksByName: { furnace: { id: 50 }, stone: { id: 52 }, oak_log: { id: 53 } } },
      findBlock: () => null, findBlocks: ({ matching }) => ((near.stone && matching.includes(52)) || (near.wood && matching.includes(53)) ? [{ x: 3, y: 64, z: 0 }] : []), blockAt: (p) => block(p), pathfinder: { goto: async () => {} },
      openFurnace: async (b) => {
        opens++; clock.t += 150; sb.depth.push(sb._craftDepth);
        for (const l of late.splice(0)) l.fn();                      // ouverte, la fenêtre montre la poche du serveur
        if (o.onOpen) o.onOpen(sb, b.position, opens);
        const need = (n, q) => { if (!((bag[n] || 0) >= q)) throw new Error(`Can't find ${n} in slots [3 - 39]`); };
        if ((o.dead || []).includes(key(b.position))) throw new Error('timeout');
        const v = ovens.get(key(b.position));
        const mute = o.mute && o.mute === opens;                     // le serveur n'a rien reçu : tout revient en poche
        const back = [];
        return {
          outputItem: () => { cook(v); return v.out ? { count: v.out } : null; }, inputItem: () => (v.raw ? { count: v.raw } : null),
          items: () => sb.bot.inventory.items(),
          fuelItem: () => (v.fuel && !v.at ? { count: 1 } : null),
          putFuel: async (id, m, q) => { need(NAME[id], q); bag[NAME[id]] -= q; if (mute) back.push([NAME[id], q]); else { v.fuel = NAME[id]; v.heat += q * FJ.fuelValue(NAME[id]); } },
          putInput: async (id, m, q) => { need('raw_iron', q); bag.raw_iron -= q; if (mute) back.push(['raw_iron', q]); else { v.raw += q; v.at = clock.t; } },
          takeOutput: async () => { add('iron_ingot', v.out); v.out = 0; }, takeInput: async () => { add('raw_iron', v.raw); v.raw = 0; }, takeFuel: async () => {},
          close() { for (const [n, q] of back) add(n, q); },
        };
      },
    },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [letSrc('_furnaceJob'), letSrc('_furnaceJobBusy'), letSrc('_furnaceWaitUntil'), letSrc('_parkedFurnaces'), letSrc('_extraWhy'), constSrc('NEAR_WORK_NAMES'), constSrc('NEAR_WORK_DROPS'), constSrc('STONE_FOE_DIST'), constSrc('STONE_DIG_MAX_MS')].concat(FNS.map(fnSrc))
    .concat(FNS.map((n) => `this.${n} = ${n};`), 'this.job = () => _furnaceJob; this.parked = () => _parkedFurnaces;').join('\n'), sb);
  return sb;
}
const clean = (sb) => assert.strictEqual(sb.swallowed, undefined, 'erreur avalée : ' + sb.swallowed);
const ph = (sb, p) => sb.events.filter((e) => e.type === 'smelt_while_mining' && e.phase === p);
const RICH = { raw_iron: 8, coal: 9, cobblestone: 64, crafting_table: 1, stone_pickaxe: 1 };

test('lot de 8 : trois fours, moins de 50 s tout compris (89 s de médiane avec un seul), tout est repris', async () => {
  const sb = sandbox({ bag: RICH });
  const r = await sb.cookIron(8, 'armor', { work: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sb.bag.iron_ingot, 8);
  assert.ok(sb.clock.t - T0 < 50000, `${(sb.clock.t - T0) / 1000} s`);
  assert.strictEqual(sb.bag.furnace, 3, 'les trois fours sont en poche');
  assert.strictEqual(sb.ovens.size, 0);
  assert.strictEqual(sb.lost, 0, 'aucun four cassé plein');
  assert.strictEqual(sb.job(), null);
  assert.strictEqual(ph(sb, 'start').length, 1);
  assert.strictEqual(ph(sb, 'start')[0].raw, 8);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 3);
  assert.strictEqual(ph(sb, 'collect')[0].ingots, 8);
  assert.strictEqual(ph(sb, 'collect')[0].furnaces, 3);
  clean(sb);
});

test('la fin d un lot (23/12 : 13,8 s après le dernier fer) : devant quand ça finit, le four à deux fers repris en avance', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  const r = await sb.cookIron(8, 'armor', { work: true });
  assert.strictEqual(r.got, 8);
  assert.ok(sb.clock.t - T0 < 36500, `${(sb.clock.t - T0) / 1000} s`);
  assert.deepStrictEqual(ph(sb, 'collect').map((e) => [e.ingots, e.furnaces]), [[8, 3]], 'le compte rendu parle du lot entier');
  assert.strictEqual(sb.bag.furnace, 3);
  assert.strictEqual(sb.ovens.size, 0);
  assert.strictEqual(sb.lost, 0);
  assert.strictEqual(sb.job(), null);
  clean(sb);
});

test('serveur un peu lent : on attend le dernier fer fenêtre ouverte, il ne ressort pas cru', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 }, itemMs: 10250 });
  const r = await sb.cookIron(8, 'armor', { work: true });
  assert.strictEqual(r.got, 8);
  assert.strictEqual(sb.bag.raw_iron, 0);
  assert.ok(sb.clock.t - T0 < 38000, `${(sb.clock.t - T0) / 1000} s`);
  clean(sb);
});

test('plus de feu, ou un départ pressé : on n attend pas devant la fenêtre', async () => {
  const sb = sandbox({ bag: { ...RICH, raw_iron: 3, cobblestone: 0 } });
  await sb.startFurnaceJob(3);
  [...sb.ovens.values()][0].heat = 2;                          // il s éteint avant le troisième
  sb.clock.t = sb.job().readyAt;
  const t0 = sb.clock.t;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 2);
  assert.strictEqual(sb.bag.raw_iron, 1);
  assert.ok(sb.clock.t - t0 < 4000);
  const go = sandbox({ bag: { ...RICH, raw_iron: 3, cobblestone: 0 } });
  await go.startFurnaceJob(3);
  go.clock.t += 12000;
  const t1 = go.clock.t;
  await go.collectFurnaceJob('leave_night');
  assert.strictEqual(go.bag.iron_ingot, 1);
  assert.strictEqual(go.bag.raw_iron, 2);
  assert.ok(go.clock.t - t1 < 4000);
});

test('un combat pendant qu un four est prêt en avance : rien ne bouge, tout est repris à la fin', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 }, onSleep: (s) => { s.fight = s.clock.t - T0 > 20000 && s.clock.t - T0 < 27000; } });
  assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
  assert.strictEqual(sb.bag.furnace, 3);
  assert.strictEqual(sb.job(), null);
  clean(sb);
});

// 24/12, huit parties : 61 corvées de charbon, de bois et de pierre pendant la cuisson, 21 utiles ; la pierre 5 fois sur 19.
test('pendant la cuisson, il ne ramasse que ce qui manque : le reste du temps il attend devant, prêt à partir', async () => {
  const near = { coal: true, stone: true, wood: true };
  const run = async (o) => {
    const sb = sandbox({ near, ...o, bag: { ...RICH, torch: 8, ...o.bag } });
    assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
    clean(sb);
    return sb;
  };
  const calm = await run({ bag: { furnace: 3, coal: 6, cobblestone: 10 } });
  assert.deepStrictEqual([...calm.gathers], [], 'trois fours et trois charbons : tout est là pour les seize fers qui restent');
  const dark = await run({ bag: { furnace: 3, coal: 3, cobblestone: 10 } });
  assert.deepStrictEqual([...dark.gathers], [['coal_ore', 3]], 'plus rien à brûler ensuite');
  const wood = await run({ near: { stone: true, wood: true }, woodNeed: 13, bag: { furnace: 3, coal: 6, cobblestone: 10 } });
  assert.deepStrictEqual([...wood.gathers], [['oak_log', 4]], 'bâtons, bouclier : le bois qui manque');
});

// 24/12 (carteC20 et carteD10/NethBot1) : complet, il part miner pour un coéquipier et n'a plus rien à brûler, 63 et 34 s pour un arbre.
test('sa dernière pièce cuit et un coéquipier attend un plastron : il prend de quoi fondre huit fers de plus', async () => {
  const coal = async (o) => {
    const sb = sandbox({ near: { coal: true }, worn: ['iron_boots', 'iron_helmet', 'iron_leggings'], ...o, bag: { ...RICH, torch: 8, furnace: 3, coal: 3, cobblestone: 10, ...o.bag } });
    assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
    clean(sb);
    return JSON.stringify(sb.gathers);
  };
  assert.strictEqual(await coal({ team: 8 }), '[["coal_ore",3]]', 'un charbon par four');
  assert.strictEqual(await coal({}), '[]', 'personne n attend : il reste devant');
  assert.strictEqual(await coal({ team: 8, bag: { coal: 6 } }), '[]', 'il a déjà de quoi');
  assert.strictEqual(await coal({ team: 0, aid: { to: 'NethBot2', need: 8 } }), '[["coal_ore",3]]', 'une pièce d avance se fond aussi');
});

// 24/12 : collectBlock prend une pierre toutes les deux secondes, 12 en 25 s.
test('corvée de pierre : par l escalier, et il est remonté devant quand ça finit', async () => {
  const run = async (o) => {
    const sb = sandbox({ near: { stone: true }, foe: 5, onOpen: (s) => { s.foe = null; }, deep: true, ...o, bag: { ...RICH, torch: 8, coal: 6, cobblestone: 2, ...o.bag } });
    assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
    clean(sb);
    return { sb, work: sb.events.filter((e) => e.type === 'near_furnace_work') };
  };
  const { sb, work } = await run({});
  assert.deepStrictEqual([...sb.gathers], [], 'plus par collectBlock');
  assert.deepStrictEqual(work.map((e) => [e.kind, e.want, e.ok, e.got, e.reason]), [['stone', 18, true, 18, null]], 'un seul four : de quoi en tailler deux');
  assert.ok(work[0].took_ms < 20000, `${work[0].took_ms} ms`);
  assert.ok(sb.went[0] - T0 < 30000, 'il remonte tout de suite');
  assert.strictEqual(sb.went.length, 1, 'et il est encore devant à la fin');
  // Pas le temps de tout prendre : il s arrête assez tôt pour remonter.
  const short = await run({ bag: { furnace: 2 }, rock: 1, lava: true });
  assert.ok(short.work[0].got > 0 && short.work[0].got < short.work[0].want && short.work[0].ok);
  assert.ok(short.sb.went[0] <= short.sb.end, 'remonté avant la fin');
  // Un monstre à côté : pas de chantier.
  assert.deepStrictEqual((await run({ onOpen: null })).work, []);
  // Un geste qui casse ne coûte pas les lingots.
  const bad = sandbox({ near: { stone: true }, foe: 5, onOpen: (s) => { s.foe = null; }, deep: true, noLook: true, bag: { ...RICH, coal: 6, cobblestone: 2 } });
  assert.strictEqual((await bad.cookIron(8, 'armor', { work: true })).got, 8);
});

test('la corvée finie, il revient devant le four, il n attend pas là-bas que les lingots soient prêts', async () => {
  const sb = sandbox({ near: { coal: true }, away: { x: 9.5, y: 62, z: 0.5 }, bag: { ...RICH, torch: 8, furnace: 1, coal: 1, cobblestone: 0 } });
  assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
  assert.strictEqual(sb.gathers.length, 1);
  assert.ok(sb.went[0] - T0 < 12000, `parti à ${(sb.went[0] - T0) / 1000} s, la cuisson en dure 80`);
  assert.strictEqual(sb.went.length, 1);
  clean(sb);
});

// 24/12, sept parties : 34 charbons ramassés par 15 corvées comptées comme ratées, 69 pierres par 10 autres.
test('corvée coupée par la fin de la cuisson : ce qui est en poche compte', async () => {
  const run = async (o) => {
    const sb = sandbox({ near: { coal: true }, bag: { ...RICH, torch: 8, furnace: 3, coal: 3, cobblestone: 10 }, ...o });
    assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
    clean(sb);
    return sb.events.filter((e) => e.type === 'near_furnace_work').map((e) => [e.kind, e.ok, e.got, e.reason]);
  };
  assert.deepStrictEqual(await run({ cut: { coal: 3 } }), [['coal', true, 3, 'timeout']]);
  assert.deepStrictEqual(await run({}), [['coal', false, 0, 'collect_failed']]);
});

test('sans pierre ni four de rechange : un seul four, comme avant', async () => {
  const sb = sandbox({ bag: { raw_iron: 8, coal: 9, stone_pickaxe: 1 } });
  assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 1);
  assert.strictEqual(sb.crafts, undefined);
  assert.strictEqual(sb.bag.furnace, 1);
  clean(sb);
});

test('au bois : les bûches converties une fois, deux planches pour trois fers', async () => {
  const sb = sandbox({ bag: { raw_iron: 8, furnace: 3, oak_log: 3, crafting_table: 1, stick: 4, stone_pickaxe: 1 } });
  assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
  assert.strictEqual(ph(sb, 'start')[0].fuel, 'oak_planksx2+oak_planksx2+oak_planksx2');
  assert.strictEqual(sb.crafts.length, 1);
  clean(sb);
});

// LES TROIS FOURS DÈS LA PREMIÈRE FOURNÉE (23/12, dixs1 : 12 fers dans un four, 167 s ; 9 dans un four, 94 s ; 11 dans deux, 84 s).
const T1 = { furnace: 0, crafting_table: 1, stick: 4, stone_pickaxe: 1 };
const few = (sb) => sb.events.filter((e) => e.type === 'furnace_few');
const dug = (sb) => sb.events.filter((e) => e.type === 'furnace_stone');

test('douze fers, onze pierres, pas de four : les pierres d abord, puis trois fours (dixs1/NethBot1)', async () => {
  const sb = sandbox({ bag: { ...T1, raw_iron: 12, cobblestone: 11, oak_planks: 12 } });
  assert.strictEqual((await sb.cookIron(12, 'armor', { work: true })).got, 12);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 3);
  assert.strictEqual(ph(sb, 'start')[0].raw, 12);
  assert.deepStrictEqual(dug(sb).map((e) => [e.want, e.ok]), [[17, true]]);
  assert.ok(sb.clock.t - T0 < 80000, `${(sb.clock.t - T0) / 1000} s`);
  assert.strictEqual(few(sb).length, 0);
  clean(sb);
});

test('la table est debout : elle descend avec lui, et ses quatre planches brûlent (dixr1/NethBot1 : 9 fers, 116 s)', async () => {
  const sb = sandbox({ bag: { ...T1, crafting_table: 0, raw_iron: 9, cobblestone: 11, oak_planks: 6 } });
  sb.table = true;
  assert.strictEqual((await sb.cookIron(9, 'armor', { work: true })).got, 9);
  assert.strictEqual(ph(sb, 'start')[0].fuel, 'oak_planksx2+oak_planksx2+oak_planksx2');
  clean(sb);
});

test('sans table, mais avec de quoi en faire une : les fours se taillent quand même', async () => {
  const sb = sandbox({ bag: { ...T1, crafting_table: 0, furnace: 1, raw_iron: 9, cobblestone: 40, oak_log: 3 } });
  assert.strictEqual(sb.furnaceCraftable(), true);
  await sb.startFurnaceJob(9);
  assert.strictEqual(sb.crafts[0].name, 'furnace');
  assert.strictEqual(sandbox({ bag: { ...T1, crafting_table: 0, oak_planks: 2, birch_planks: 2 } }).furnaceCraftable(), false, 'quatre planches de la même essence');
});

test('au fond, ou près de la lave, seize pierres restent en poche ; avec un monstre à côté, il ne creuse pas', async () => {
  for (const o of [{ lava: true }, { y: 40 }]) {
    const sb = sandbox({ bag: { ...T1, furnace: 1, raw_iron: 8, cobblestone: 30, coal: 9 }, ...o });
    if (o.y) sb.bot.entity.position.y = o.y;
    await sb.startFurnaceJob(8);
    assert.ok(sb.bag.cobblestone >= 16, JSON.stringify([o, sb.bag.cobblestone]));
  }
  const sb = sandbox({ bag: { ...T1, furnace: 1, raw_iron: 8, cobblestone: 0, coal: 9 } });
  sb.foe = 9;
  await sb.startFurnaceJob(8);
  assert.strictEqual(sb.stairs, undefined);
  assert.strictEqual(few(sb)[0].why, 'stone');
});

test('que de la terre sous l herbe : il rend la main avant d avoir perdu ce qu il gagnait, et fond avec ce qu il a', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 1, raw_iron: 9, coal: 9 }, rock: 0 });
  const t0 = sb.clock.t;
  assert.strictEqual(await sb.startFurnaceJob(9), true);
  assert.ok(sb.clock.t - t0 < 45000, `${(sb.clock.t - t0) / 1000} s`);
  assert.deepStrictEqual(dug(sb).map((e) => [e.got, e.ok, e.why]), [[0, false, 'timeout']]);
  assert.deepStrictEqual(few(sb).map((e) => [e.raw, e.furnaces, e.why]), [[9, 1, 'stone']]);
  clean(sb);
});

test('parti d à peine y 60, l escalier passe sous le jour : les fours pour lesquels il a creusé se taillent', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 1, raw_iron: 9, coal: 9 }, onStep: (s) => { s.bot.entity.position.y--; } });
  sb.bot.entity.position.y = 60;
  await sb.startFurnaceJob(9);
  assert.ok(sb.bot.entity.position.y < 58);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 3);
  clean(sb);
});

test('la poche montre la fabrication en retard : on l attend, les trois fours sont posés (carteC15/NethBot3 : 10 fers dans un four)', async () => {
  const sb = sandbox({ bag: { ...T1, raw_iron: 9, cobblestone: 40, oak_log: 3 }, lag: 600 });
  assert.strictEqual(await sb.startFurnaceJob(9), true);
  assert.strictEqual(ph(sb, 'start')[0].fuel, 'oak_planksx2+oak_planksx2+oak_planksx2');
  assert.strictEqual(sb.crafts.length, 2, 'ni les fours ni les planches en double');
  clean(sb);
});

test('un four fabriqué qui n est pas posé dit pourquoi', async () => {
  const no = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 9, coal: 9 }, noExtra: true });
  await no.startFurnaceJob(9);
  assert.deepStrictEqual(few(no).map((e) => [e.raw, e.furnaces, e.spare, e.why]), [[9, 1, 2, 'refused']]);
  const hot = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 9, coal: 9 } });
  hot.fight = true;
  await hot.startFurnaceJob(9);
  assert.strictEqual(few(hot)[0].why, 'combat');
  const cold = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 9, oak_planks: 2 } });
  await cold.startFurnaceJob(9);
  assert.strictEqual(few(cold)[0].why, 'fuel');
});

// UNE POSE REFUSÉE N'ARRÊTE PAS LA BATTERIE (24/12, carteB21/NethBot2 7,11 : un `place_timeout`, 6 fers dans un seul four, deux en poche).
const B21 = { ...T1, furnace: 3, raw_iron: 6, coal: 3 };
const spread = (sb) => sb.events.filter((e) => e.type === 'furnace_spread');

test('une pose refusée : une autre case tout de suite, les trois fours partent ensemble', async () => {
  const sb = sandbox({ bag: { ...B21 }, refuse: (c, n) => n === 1 });
  assert.strictEqual((await sb.cookIron(6, 'armor', { work: true })).got, 6);
  assert.deepStrictEqual(ph(sb, 'start').map((e) => [e.raw, e.furnaces]), [[6, 3]]);
  assert.deepStrictEqual([spread(sb).length, few(sb).length], [0, 0]);
  assert.ok(sb.clock.t - T0 < 30000, `${(sb.clock.t - T0) / 1000} s`);
  assert.strictEqual(sb.bag.furnace, 3);
  clean(sb);
});

test('posé quand même, un peu tard : on s en sert, aucun four n est oublié', async () => {
  const sb = sandbox({ bag: { ...B21 }, refuse: (c, n) => (n === 1 ? 'late' : false) });
  assert.strictEqual(await sb.startFurnaceJob(6), true);
  assert.strictEqual(sb.poses, 2, 'deux fours de plus, deux poses');
  assert.strictEqual(sb.ovens.size, 3);
  assert.strictEqual(new Set(FJ.furnaceUnits(sb.job()).map((u) => key(u.pos))).size, 3);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 3);
  assert.strictEqual(sb.events.filter((e) => e.type === 'furnace_place_failed').length, 0);
  clean(sb);
});

test('quatre refus : le premier s allume, les deux autres sont posés pendant qu il cuit, et le fer se partage', async () => {
  const sb = sandbox({ bag: { ...B21 }, refuse: (c, n) => n <= 4 });
  assert.strictEqual((await sb.cookIron(6, 'armor', { work: true })).got, 6);
  assert.deepStrictEqual(ph(sb, 'start').map((e) => [e.raw, e.furnaces]), [[6, 1]]);
  const [s] = spread(sb);
  assert.deepStrictEqual([s.from, s.furnaces, s.moved, s.why], [1, 3, 4, null]);
  assert.strictEqual(few(sb).length, 0, 'ils cuisent à trois');
  assert.ok(sb.clock.t - T0 < 36000, `${(sb.clock.t - T0) / 1000} s au lieu de 65`);
  assert.deepStrictEqual([sb.bag.furnace, sb.ovens.size, sb.lost, sb.job()], [3, 0, 0, null]);
  clean(sb);
});

test('partage : jamais sans de quoi allumer les autres, et coupé en route aucun four n est oublié', async () => {
  // Une seule bûche de charbon : elle est partie dans le premier four, rien ne bouge et rien ne se pose pour rien.
  const dry = sandbox({ bag: { ...B21 }, refuse: (c, n, sb) => { if (n === 4) sb.bag.coal = 1; return n <= 4; } });
  assert.strictEqual(await dry.startFurnaceJob(6), true);
  assert.deepStrictEqual([dry.ovens.size, dry.poses, dry.bag.raw_iron], [1, 4, 0]);
  assert.deepStrictEqual(few(dry).map((e) => [e.furnaces, e.spare, e.why]), [[1, 2, 'place_timeout']]);
  const cut = sandbox({ bag: { ...B21 }, refuse: (c, n, sb) => { if (n === 6) sb.taskToken.cancelled = true; return n <= 4; } });
  await cut.startFurnaceJob(6);
  assert.strictEqual(FJ.furnaceUnits(cut.job()).length, cut.ovens.size, 'tous les fours posés restent en mémoire');
  assert.strictEqual(cut.ovens.size, 3);
  assert.strictEqual(FJ.furnaceUnits(cut.job()).reduce((n, u) => n + u.count, 0), 6, 'le fer est toujours dans le premier');
});

test('refusé partout : un four, comme avant, et un nombre de poses borné', async () => {
  const sb = sandbox({ bag: { ...B21 }, noExtra: true });
  assert.strictEqual((await sb.cookIron(6, 'armor', { work: true })).got, 6);
  assert.ok(sb.poses <= 8, `${sb.poses} poses`);
  assert.strictEqual(sb.ovens.size, 0);
  assert.strictEqual(sb.bag.furnace, 3);
  clean(sb);
});

// LE COMBUSTIBLE SE RELIT AU CHARGEMENT (23/12, dixs1/NethBot2 4,23 : « Can't find birch_log in slots », four repris, 42 s).
const swaps = (sb) => sb.events.filter((e) => e.type === 'furnace_fuel_swap').map((e) => [e.planned, e.fuel, e.count]);

test('les planches arrivent après le choix : les deux fours partent aux planches, rien n est démonté (dixs1/NethBot2)', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 2, cobblestone: 0, stone_pickaxe: 0, raw_iron: 7, oak_log: 4 }, lag: 9000 });
  assert.strictEqual(await sb.startFurnaceJob(7), true);
  const [s] = ph(sb, 'start');
  assert.deepStrictEqual([s.ok, s.raw, s.furnaces], [true, 7, 2]);
  assert.ok(/^oak_planksx3\+oak_planksx2$/.test(s.fuel), s.fuel);
  assert.strictEqual(sb.ovens.size, 2);
  clean(sb);
});

test('la conversion ratée ne met pas tout dans un seul four : les bûches brûlent telles quelles', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 2, stone_pickaxe: 0, raw_iron: 6, oak_log: 5 } });
  sb.craftSmart = async () => ({ ok: false, reason: 'window_failed' });
  assert.strictEqual(await sb.startFurnaceJob(6), true);
  assert.deepStrictEqual([ph(sb, 'start')[0].raw, ph(sb, 'start')[0].fuel], [6, 'oak_logx2+oak_logx2']);
  clean(sb);
});

test('le charbon parti en torches entre le choix et le chargement : des planches dans le même four', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 9, coal: 9, oak_planks: 8 }, onOpen: (s, p, n) => { if (n === 2) s.bag.coal = 0; } });
  assert.strictEqual((await sb.cookIron(9, 'armor', { work: true })).got, 9);
  assert.strictEqual(ph(sb, 'start')[0].fuel, 'coalx1+oak_planksx2+oak_planksx2');
  assert.deepStrictEqual(swaps(sb), [['coalx1', 'oak_planksx2', 3], ['coalx1', 'oak_planksx2', 3]]);
  clean(sb);
});

test('plus rien à brûler au deuxième four : il reste vide, son fer en poche, et tout se reprend', async () => {
  const sb = sandbox({ bag: { furnace: 2, stick: 2, raw_iron: 6, coal: 2, torch: 20 }, onOpen: (s, p, n) => { if (n === 2) s.bag.coal = 0; } });
  assert.strictEqual(await sb.startFurnaceJob(6), true);
  assert.deepStrictEqual([ph(sb, 'start')[0].raw, ph(sb, 'start')[0].furnaces], [3, 1]);
  assert.strictEqual(sb.bag.raw_iron, 3);
  assert.strictEqual(few(sb)[0].why, 'gone');
  sb.clock.t = sb.job().readyAt + 1;
  await sb.finishFurnaceJob('goal');
  assert.deepStrictEqual([sb.bag.iron_ingot, sb.bag.raw_iron, sb.bag.furnace], [3, 3, 2]);
  clean(sb);
});

test('pas de feu pour tout : ce qui brûle, réparti dans les trois fours, et il dit qu il manque du bois', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 24, oak_planks: 12 } });
  const r = await sb.cookIron(24, 'armor', { work: true, need: 4 });
  assert.deepStrictEqual([r.ok, r.got, sb.direct], [true, 18, undefined], 'douze planches, dix-huit fers : jamais debout devant un seul four');
  assert.deepStrictEqual([ph(sb, 'start')[0].raw, ph(sb, 'start')[0].furnaces], [18, 3]);
  assert.deepStrictEqual(few(sb).map((e) => [e.raw, e.furnaces, e.why]), [[24, 3, 'fuel']]);
  assert.ok(sb.clock.t - T0 < 85000, `${(sb.clock.t - T0) / 1000} s`);
  clean(sb);
});

test('ce qui brûle ne paie pas la pièce : devant le four, une sorte après l autre, comme avant', async () => {
  const sb = sandbox({ bag: { furnace: 1, crafting_table: 1, stick: 2, raw_iron: 5, oak_planks: 2 } });
  await sb.cookIron(5, 'armor', { work: true, need: 5 });
  assert.strictEqual(sb.direct, 5);
  assert.strictEqual(ph(sb, 'start').length, 0);
});

test('trois fours en poche, vingt-neuf fers : huit par four, d un coup (carteD6/NethBot3)', async () => {
  const sb = sandbox({ bag: { ...T1, furnace: 3, raw_iron: 29, coal: 9 } });
  assert.strictEqual((await sb.cookIron(24, 'armor', { work: true, need: 4 })).got, 24);
  assert.deepStrictEqual(ph(sb, 'start').map((e) => [e.raw, e.fuel]), [[24, 'coalx1+coalx1+coalx1']]);
  assert.ok(sb.clock.t - T0 < 100000, `${(sb.clock.t - T0) / 1000} s`);
  clean(sb);
});

test('la pose d un four de plus échoue → le lot entier part dans ceux qui sont posés', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 }, noExtra: true });
  assert.strictEqual((await sb.cookIron(8, 'armor', { work: true })).got, 8);
  assert.strictEqual(ph(sb, 'start')[0].furnaces, 1);
  assert.strictEqual(ph(sb, 'start')[0].raw, 8);
  assert.strictEqual(sb.bag.furnace, 3);
  clean(sb);
});

test('abri : un seul four, rien à fabriquer', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  assert.strictEqual(await sb.startFurnaceJob(8, { where: 'shelter' }), true);
  assert.strictEqual(sb.ovens.size, 1);
  assert.strictEqual(sb.crafts, undefined);
  clean(sb);
});

test('coupé pendant la reprise : ce qui reste dans les autres fours est gardé en mémoire, puis repris', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 }, onOpen: (s, p, n) => { if (n === 4) s.taskToken.cancelled = true; } });
  assert.strictEqual(await sb.startFurnaceJob(8), true);
  sb.clock.t = sb.job().readyAt + 1;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 3, 'le premier four est vidé');
  assert.strictEqual(sb.job().count, 5, 'les cinq autres fers ne sont pas oubliés');
  assert.strictEqual(FJ.furnaceUnits(sb.job()).length, 3, 'les trois fours non plus');
  assert.strictEqual(sb.memo.furnaceJob.count, 5, 'ni par une relance du process');
  sb.taskToken = { cancelled: false };
  sb.clock.t += 30000;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 8);
  assert.strictEqual(sb.bag.furnace, 3);
  assert.strictEqual(sb.job(), null);
  clean(sb);
});

test('un des fours a disparu : dit, et les autres sont repris', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  await sb.startFurnaceJob(8);
  const gone = sb.job().extra[0].pos;
  sb.ovens.delete(key(gone));
  sb.clock.t = sb.job().readyAt + 1;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(ph(sb, 'lost').length, 1);
  assert.strictEqual(ph(sb, 'lost')[0].count, 3);
  assert.strictEqual(sb.bag.iron_ingot, 5);
  assert.strictEqual(sb.job(), null);
  clean(sb);
});

/** À partir de maintenant ce four ne s'ouvre plus (les `n` prochaines fois). */
function jam(sb, at, n = Infinity) {
  sb.jammed = 0;
  sb.bot.openFurnace = ((open) => async (b) => { if (key(b.position) === key(at) && n-- > 0) { sb.jammed++; sb.clock.t += 3000; throw new Error('window_not_open:2'); } return open(b); })(sb.bot.openFurnace);
}

test('un four plein qui ne s ouvre pas : rouvert une fois, puis cassé, et tout son fer revient en poche (carteC13/NethBot1, 4 min 30)', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  await sb.startFurnaceJob(8);
  jam(sb, sb.job().extra[1].pos);
  sb.clock.t = sb.job().readyAt + 1;
  const t0 = sb.clock.t;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.jammed, 2, 'un second essai avant de casser');
  assert.strictEqual(sb.bag.iron_ingot, 8);
  assert.strictEqual(sb.bag.furnace, 3, 'les trois fours sont en poche');
  assert.strictEqual(sb.job(), null, 'rien ne reste en mémoire');
  assert.strictEqual(sb.ovens.size, 0);
  assert.ok(sb.clock.t - t0 < 25000, `${(sb.clock.t - t0) / 1000} s`);
  assert.deepStrictEqual(ph(sb, 'smashed').map((e) => [e.count, e.picked]), [[2, 2]]);
  assert.strictEqual(ph(sb, 'open_failed').length, 0);
  assert.strictEqual(ph(sb, 'collect')[0].ingots, 8);
});

test('un four qui ne s ouvre qu au second essai est vidé, pas cassé plein', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  await sb.startFurnaceJob(8);
  jam(sb, sb.job().pos, 1);
  sb.clock.t = sb.job().readyAt + 1;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 8);
  assert.strictEqual(sb.lost, 0);
  assert.strictEqual(ph(sb, 'smashed').length, 0);
  assert.strictEqual(sb.job(), null);
});

test('un seul four, bloqué en pleine cuisson : le fer cru revient aussi, le job est fini', async () => {
  const sb = sandbox({ bag: { ...RICH, raw_iron: 3, cobblestone: 0 } });
  await sb.startFurnaceJob(3);
  jam(sb, sb.job().pos);
  sb.clock.t += 8000;                                          // rien n'est encore fini
  assert.strictEqual(await sb.collectFurnaceJob('leave_night'), true);
  assert.strictEqual(sb.bag.iron_ingot + sb.bag.raw_iron, 3);
  assert.ok(sb.bag.raw_iron > 0);
  assert.strictEqual(sb.job(), null);
});

test('four bloqué, sans pioche : son fer reste en mémoire, il ne retient pas la suite', async () => {
  const sb = sandbox({ bag: { ...RICH, stone_pickaxe: 0, furnace: 3 } });
  await sb.startFurnaceJob(8);
  const stuck = sb.job().extra[1].pos;
  jam(sb, stuck);
  sb.clock.t = sb.job().readyAt + 1;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 6);
  assert.strictEqual(sb.job().count, 2);
  assert.strictEqual(key(sb.job().pos), key(stuck));
  assert.strictEqual(sb.furnaceJobNear(), false);
  assert.strictEqual(sb.furnaceMakeWay(), true, 'rangé en attente : une autre fonte peut partir ici');
  assert.strictEqual(sb.job(), null);
  assert.strictEqual(sb.parked()[0].count, 2);
});

test('aucune ouverture de four n attend les 20 s de mineflayer', () => {
  assert.doesNotMatch(SRC, /bot\.openFurnace\(/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'skills', 'smelt.js'), 'utf8'), /await bot\.openFurnace\(/);
});

test('four vide dont la reprise est coupée par un combat : repris au passage suivant', async () => {
  const sb = sandbox({ bag: { ...RICH, raw_iron: 3 } });
  await sb.startFurnaceJob(3);
  sb.clock.t = sb.job().readyAt + 1;
  sb.abortDig = true;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.bag.iron_ingot, 3);
  assert.strictEqual(sb.job().count, 0);
  sb.clock.t += 30000;
  await sb.finishFurnaceJob('goal');
  assert.strictEqual(sb.job(), null);
  assert.strictEqual(sb.bag.furnace, 1);
  clean(sb);
});

test('les fours d appoint sont à moi : jamais creusés par un trajet, et un coup de pioche dedans se voit', async () => {
  const sb = sandbox({ bag: { ...RICH, furnace: 3 } });
  await sb.startFurnaceJob(8);
  const e = sb.job().extra[0].pos;
  assert.strictEqual(sb.isMyFurnace(e), true);
  assert.strictEqual(sb.isMyFurnace({ x: 9, y: 9, z: 9 }), false);
  sb.noteFurnaceDug({ name: 'furnace', position: e }, { name: 'air', position: e });
  assert.ok(sb.job().dug);
  sb.ovens.delete(key(e));
  await sb.collectFurnaceJob('dug');
  assert.strictEqual(sb.job().count, 5, 'les autres continuent de cuire');
  assert.strictEqual(sb.job().dug, undefined);
  clean(sb);
});

test('gestes au four : la main est prise (ni aura, ni tri de poche), et rendue après', async () => {
  const sb = sandbox({ bag: RICH });
  await sb.cookIron(8, 'armor', { work: true });
  assert.ok(sb.depth.length >= 9);
  assert.ok(sb.depth.every((d) => d > 0), JSON.stringify(sb.depth));
  assert.strictEqual(sb._craftDepth, 0);
  clean(sb);
});

test('un tri de poche en cours finit avant qu on ouvre le four', async () => {
  const sb = sandbox({ bag: RICH, onSleep: (s) => { if (s.clock.t - T0 > 400) s._fillCapBusy = false; } });
  sb._fillCapBusy = true;
  await sb.startFurnaceJob(8);
  assert.strictEqual(sb._fillCapBusy, false);
  assert.strictEqual(sb.job().count, 8);
  clean(sb);
});

test('four chargé mais resté éteint (carteB9/NethBot3 : 112 s pour rien) : rechargé tout de suite', async () => {
  const sb = sandbox({ bag: { ...RICH, raw_iron: 3, cobblestone: 0 }, mute: 1 });
  assert.strictEqual((await sb.cookIron(3, 'armor', { work: true })).got, 3);
  assert.strictEqual(ph(sb, 'start')[0].relit, 1);
  clean(sb);
});

test('capFillStacks : une fenêtre ou un craft ouverts entre deux piles arrêtent le tri', () => {
  const f = fnSrc('capFillStacks');
  const loop = f.slice(f.indexOf('for (const it of out)'));
  assert.match(loop, /if \(_craftDepth > 0 \|\| bot\.currentWindow\) break;[^\n]*\n[\s\S]*tossStack/);
});
