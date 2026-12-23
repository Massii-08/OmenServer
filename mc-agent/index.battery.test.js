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

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);
const letSrc = (n) => grab(new RegExp(`^let ${n} = [^;]+;`, 'm'), n);
const T0 = 1_800_000_000_000;
const FNS = ['_furnaceDist', 'furnaceJobNear', 'setFurnaceJob', 'deferFurnaceJob', 'placeFurnace', 'emptyFurnace', 'furnaceHands', 'craftHands', 'furnaceCraftable',
  'placeExtraFurnace', 'loadFurnace', 'furnaceLit', 'startFurnaceJob', 'furnaceCalm', 'takeFurnace', 'collectFurnaceJob', 'finishFurnaceJob', 'workNearFurnace', 'cookIron', '_invTotal',
  'setParkedFurnaces', 'parkFurnaceJob', 'adoptFurnace', '_distToJob', 'adoptNearbyFurnace', '_jobHas', 'furnacePocket', 'isMyFurnace', 'noteFurnaceDug', '_workAt',
  'furnaceReach', 'furnaceCarve', 'furnaceMakeWay', 'openMyFurnace', 'smashFurnace', 'takeDoneFurnace', 'lastItems'];

const key = (p) => `${p.x},${p.y},${p.z}`;
/** o.bag : la poche ; o.onOpen(sb, pos, n) : avant chaque ouverture ; o.dead : cases qui ne s'ouvrent pas ; o.mute : chargement perdu. */
function sandbox(o = {}) {
  const clock = { t: T0 };
  const bag = Object.assign({ furnace: 1 }, o.bag);
  const ovens = new Map();
  const add = (n, q) => { bag[n] = (bag[n] || 0) + q; };
  const IDS = { raw_iron: 1, coal: 2, oak_planks: 3, oak_log: 4 };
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
  const sb = {
    events: [], clock, bag, ovens, block, depth: [],
    emit(e) { sb.events.push(e); }, swallow(ctx, e) { sb.swallowed = (sb.swallowed || []).concat(ctx + ':' + (e && e.message)); },
    Date: { now: () => clock.t }, Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp, Error, Infinity,
    ...FJ, buildCtxInv, nextArmorCost, wantsOpportunisticArmor, armorNeed,
    world: { objective: { type: 'iron_armor' } }, taskToken: { cancelled: false },
    _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, _fillCapBusy: false, _oreGrabBusy: false, _tpCount: 0, CRAFT_COMBAT_WAIT_MS: 8000,
    _nearestThreatDist: () => (sb.foe == null ? null : sb.foe), craftCombatNow: () => !!sb.fight,
    _mountainGo: async (g) => { clock.t += 1000; Object.assign(pos, { x: g.x + 0.5, y: g.y, z: g.z + 1.5 }); }, _caveLegsTo: async () => false, _caveRouteTo: async () => false, _caveSettle: async () => true,
    pfGoals: { GoalNear: function G(x, y, z) { Object.assign(this, { x, y, z }); } }, vec3Lib: (x, y, z) => ({ x, y, z }),
    _workSet: false, _workPos: null, loadBaseState: () => sb.memo || {}, saveBaseState: (m) => { sb.memo = m; },
    isInWater: () => false, nightLockdownNow: () => false, nightUndergroundNow: () => false, settleSurvivalKit: async () => {},
    _wornArmor: () => new Set(), stepAsideForTable: async () => false, findLandTarget: () => null, makeRoomForTableReclaim: async () => {}, stopMotion() {},
    waitForBlock: async (p, n) => block(p).name === n, sleep: async (ms) => { clock.t += ms; if (o.onSleep) o.onSleep(sb); }, cellPlaceOpts: () => ({}),
    withTimeout: (p) => p, openFurnaceSoon: (b, block) => b.openFurnace(block), boundedTask: async (start) => start(sb.taskToken), lavaGuard: { strictFor() {} }, homewarp: { goWork() {}, bookmark: () => false }, awaitWarp: async () => ({}),
    placeBlockNear: async () => { sb.depth.push(sb._craftDepth); clock.t += 200; const p = { x: 1, y: 64, z: 0 }; put(p); return { ok: true, pos: p }; },
    placeAt: async (b, n, s) => { sb.depth.push(sb._craftDepth); clock.t += 200; if (o.noExtra) return { ok: false, reason: 'refused' }; put(s.cell); return { ok: true, pos: s.cell }; },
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
      if (a.name === 'furnace') { bag.cobblestone -= 8 * a.count; bag.furnace += a.count; } else { bag[a.name.replace('_planks', '_log')] -= a.count; add(a.name, a.count * 4); }
      return { ok: true };
    },
    gather: async () => { clock.t += 5000; return { ok: false, reason: 'collect_failed' }; }, require: () => ({ scanExposedOres: () => [] }),
    smeltWithFurnace: async (i, out, n) => { sb.direct = n; return { ok: true, got: n }; },
    bot: {
      health: 20, entity: { position: pos, onGround: true },
      inventory: { items: () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] })) },
      registry: { itemsByName: Object.fromEntries(Object.entries(IDS).map(([k, id]) => [k, { id }])), blocksByName: { furnace: { id: 50 }, stone: { id: 52 } } },
      findBlock: () => null, findBlocks: () => [], blockAt: (p) => block(p), pathfinder: { goto: async () => {} },
      openFurnace: async (b) => {
        opens++; clock.t += 150; sb.depth.push(sb._craftDepth);
        if (o.onOpen) o.onOpen(sb, b.position, opens);
        if ((o.dead || []).includes(key(b.position))) throw new Error('timeout');
        const v = ovens.get(key(b.position));
        const mute = o.mute && o.mute === opens;                     // le serveur n'a rien reçu : tout revient en poche
        const back = [];
        return {
          outputItem: () => { cook(v); return v.out ? { count: v.out } : null; }, inputItem: () => (v.raw ? { count: v.raw } : null),
          fuelItem: () => (v.fuel && !v.at ? { count: 1 } : null),
          putFuel: async (id, m, q) => { bag[NAME[id]] -= q; if (mute) back.push([NAME[id], q]); else { v.fuel = NAME[id]; v.heat += q * FJ.fuelValue(NAME[id]); } },
          putInput: async (id, m, q) => { bag.raw_iron -= q; if (mute) back.push(['raw_iron', q]); else { v.raw += q; v.at = clock.t; } },
          takeOutput: async () => { add('iron_ingot', v.out); v.out = 0; }, takeInput: async () => { add('raw_iron', v.raw); v.raw = 0; }, takeFuel: async () => {},
          close() { for (const [n, q] of back) add(n, q); },
        };
      },
    },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [letSrc('_furnaceJob'), letSrc('_furnaceJobBusy'), letSrc('_furnaceWaitUntil'), letSrc('_parkedFurnaces'), constSrc('NEAR_WORK_NAMES')].concat(FNS.map(fnSrc))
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
