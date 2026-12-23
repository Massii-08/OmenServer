'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const M = require('./meatJob');
const FJ = require('./furnaceJob');

const inv = (o) => Object.entries(o).map(([name, count]) => ({ name, count }));
const PACK = { beef: 5, furnace: 1, coal: 4, crafting_table: 1, stick: 4, torch: 8 };

test('meatJobPlan : le fer cuit → la viande dans un four de plus ; ce qui n’a pas fini reviendra cru', () => {
  const p = (o = {}, bag = PACK) => M.meatJobPlan({ items: inv(bag), cookMs: 33000, craftable: true, ...o });
  assert.deepStrictEqual(p(), { go: true, name: 'beef', out: 'cooked_beef', count: 5, craft: false });
  assert.strictEqual(p({}, { ...PACK, furnace: 0, cobblestone: 16 }).craft, true, 'les fours de poche cuisent le fer : huit pierres en font un autre');
  for (const [o, bag, why] of [[{}, { ...PACK, beef: 1 }, 'few_raw'], [{ cookMs: 13000 }, PACK, 'short'], [{ threatDist: 9 }, PACK, 'hostile'], [{ wet: true }, PACK, 'wet'],
    [{}, { ...PACK, furnace: 0, cobblestone: 12 }, 'no_furnace'], [{ craftable: false }, { ...PACK, furnace: 0, cobblestone: 32 }, 'no_furnace'],
    [{}, { ...PACK, coal: 1, raw_iron: 8 }, 'no_fuel']]) assert.strictEqual(p(o, bag).reason, why);
  assert.strictEqual(p({}, { ...PACK, coal: 0, oak_planks: 12 }).go, true, 'le bois brûle aussi');
  // 4 poulets gagnent 16 points, 3 bœufs 15 ; mais en 23 s il n'en cuit que deux, et deux bœufs gagnent plus
  assert.strictEqual(p({ cookMs: 43000 }, { ...PACK, beef: 3, chicken: 4 }).name, 'chicken');
  assert.strictEqual(p({ cookMs: 23000 }, { ...PACK, beef: 3, chicken: 4 }).name, 'beef');
});

test('meatCollectPlan : cuite ou on s’en va → on la prend ; loin ou en danger → plus tard', () => {
  const T0 = 1e12;
  const job = { at: T0, readyAt: T0 + 53000 };
  const c = (o) => M.meatCollectPlan({ job, now: T0 + 60000, dist: 3, ...o });
  assert.deepStrictEqual([c(), c({ now: T0 + 48000 }), c({ now: T0 + 20000 }), c({ dist: 40 }), c({ threatDist: 5 }), c({ hp: 4 }), c({ now: T0 + 11 * 60000 }), c({ job: null })],
    ['take', 'wait', 'take', 'later', 'later', 'later', 'forget', 'none']);
});

// ── câblage exécuté ───────────────────────────────────────────────────────────────────
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };
const line = (re) => { const m = SRC.match(re); assert.ok(m, String(re)); return m[0]; };
function sandbox(bag, o = {}) {
  const clock = { t: 1_800_000_000_000 };
  const IDS = { beef: 1, coal: 2, oak_planks: 3 };
  const NAME = { 1: 'beef', 2: 'coal', 3: 'oak_planks' };
  const oven = { raw: 0, fuel: 0, at: 0 };
  const done = () => Math.min(oven.raw, Math.floor((clock.t - oven.at) / 10000));
  const add = (n, q) => { bag[n] = (bag[n] || 0) + q; };
  const sb = {
    events: [], calls: [], bag, clock, NO_GIVE: true, IS_MAPPER: false, ...FJ, ...M, Date: { now: () => clock.t }, Math, Object, Promise,
    emit(e) { sb.events.push(e); }, swallow: (c, e) => { throw e; }, sleep: async (ms) => { clock.t += ms; }, stopMotion() {}, openFurnaceSoon: (b, block) => b.openFurnace(block), withTimeout: (p) => p,
    taskToken: { cancelled: false }, _furnaceJob: null, _parkedFurnaces: [], _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, _nearestThreatDist: () => (o.threat == null ? null : o.threat), isInWater: () => false,
    vec3Lib: (x, y, z) => ({ x, y, z }), pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } }, CRAFT_COMBAT_WAIT_MS: 8000,
    craftCombatNow: () => false, furnaceCraftable: () => (bag.crafting_table || 0) > 0, _mountainGo: async () => {},
    craftSmart: async (a) => { sb.calls.push('craft:' + a.name); if (a.name === 'furnace') { add('cobblestone', -8); add('furnace', 1); } return { ok: true }; },
    placeExtraFurnace: async (near) => { sb.calls.push('place:' + near.x); add('furnace', -1); return { x: 2, y: 64, z: 0 }; },
    makeRoomForTableReclaim: async () => {}, reclaimBlock: async () => { sb.calls.push('reclaim'); add('furnace', 1); return true; },
    bot: {
      health: 20, entity: { position: { x: 0, y: 64, z: 0 } }, inventory: { items: () => inv(bag).filter((i) => i.count > 0) },
      registry: { itemsByName: Object.fromEntries(Object.entries(IDS).map(([k, id]) => [k, { id }])) },
      blockAt: () => ({ name: o.gone ? 'air' : 'furnace' }), pathfinder: { goto: async (g) => { sb.calls.push('walk'); Object.assign(sb.bot.entity.position, { x: g.x, z: g.z }); } },
      openFurnace: async () => ({
        putFuel: async (id, m, q) => { add(NAME[id], -q); oven.fuel += q; }, putInput: async (id, m, q) => { add(NAME[id], -q); oven.raw += q; oven.at = clock.t; },
        outputItem: () => (done() ? { count: done() } : null), inputItem: () => (oven.raw - done() > 0 ? {} : null), fuelItem: () => null, close() {},
        takeOutput: async () => { const n = done(); add('cooked_beef', n); oven.raw -= n; oven.at = clock.t; }, takeInput: async () => { add('beef', oven.raw); oven.raw = 0; },
      }),
    },
  };
  vm.createContext(sb);
  vm.runInContext([line(/^let _meatJob = [^;]+;/m), ...['_invTotal', '_distToJob', 'emptyFurnace', '_jobHas', 'isMyFurnace', 'furnaceHands', 'craftHands', 'furnaceCalm', 'furnaceLit', 'loadFurnace',
    'takeFurnace', 'lastItems', 'openMyFurnace', 'meatBeside', 'meatJobCollect'].map(fnSrc)].join('\n'), sb);
  sb.G = (c) => vm.runInContext(c, sb);
  return sb;
}
const IRON = '33000, { x: 1, y: 64, z: 0 }';

test('meatBeside : four fabriqué, viande chargée, reprise cuite ; le four revient en poche', async () => {
  const sb = sandbox({ beef: 5, cobblestone: 20, coal: 4, crafting_table: 1, stick: 4 });
  await sb.G(`meatBeside(${IRON})`);
  assert.deepStrictEqual(sb.calls, ['craft:furnace', 'place:1']);
  assert.strictEqual(sb.G('isMyFurnace({ x: 2, y: 64, z: 0 })'), true, 'ni la mine ni le pathfinder ne le cassent');
  sb.clock.t += 80000;
  await sb.G('meatJobCollect("ready")');
  assert.deepStrictEqual([sb.bag.cooked_beef, sb.bag.beef, sb.bag.furnace, sb.G('_meatJob'), sb.G('_craftDepth')], [5, 0, 1, null, 0]);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.phase, e.count || e.cooked]), [['meat_job', 'start', 5], ['meat_job', 'collect', 5]]);
});

test('meatJobCollect : le fer est prêt avant la viande → le cuit et le cru repris ; un monstre à côté, ou loin → plus tard, rien n’est perdu', async () => {
  const sb = sandbox({ beef: 5, furnace: 1, coal: 4, crafting_table: 1, stick: 4 });
  await sb.G(`meatBeside(${IRON})`);
  sb.clock.t += 31000;
  await sb.G('meatJobCollect("ready")');
  assert.deepStrictEqual([sb.bag.cooked_beef, sb.bag.beef], [3, 2]);
  const o = {};
  const foe = sandbox({ beef: 5, furnace: 1, coal: 4, crafting_table: 1, stick: 4 }, o);
  await foe.G(`meatBeside(${IRON})`);
  foe.clock.t += 80000; o.threat = 4;
  await foe.G('meatJobCollect("ready")');
  assert.ok(foe.G('_meatJob'));
  o.threat = null; foe.bot.entity.position.x = 60;
  await foe.G('meatJobCollect("ready")');
  assert.ok(foe.G('_meatJob') && !foe.calls.includes('walk'));
  foe.bot.entity.position.x = 15;
  await foe.G('meatJobCollect("goal")');
  assert.deepStrictEqual([foe.bag.cooked_beef, foe.calls.slice(-2)], [5, ['walk', 'reclaim']]);
});

test('câblage : la viande suit le fer, à la pose et à la reprise, et passe avant toute autre fonte', () => {
  assert.match(fnSrc('startFurnaceJob'), /meatBeside\(readyAt - Date\.now\(\), units\[0\]\.pos\)/);
  assert.match(fnSrc('collectFurnaceJob'), /meatJobCollect\(why\)/);
  assert.match(fnSrc('smeltWithFurnace'), /meatJobCollect\('smelt'\)/);
  assert.match(fnSrc('cookBetweenGoals'), /meatJobCollect\('goal'\)/);
});
