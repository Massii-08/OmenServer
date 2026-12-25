'use strict';
// TRAJETS VISÉS (25/12) : la première descente marche jusqu'à une colonne puis descend sur une grappe qu'on voit déjà ; plus rien à côté,
// un tunnel va chercher la suivante, et sinon une galerie droite. Le vrai runGoalSkill et ses vraies aides dans un bac à sable vm strict,
// une vraie carte des réservations ; la marche, l'escalier, les jambes et la galerie sont joués.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const homewarp = require('./homewarp');
const voidGuard = require('./voidGuard');
const goals = require('./goals');
const { foodPoints } = require('./food');
const { createDeathSpots, stairInNests } = require('./deathspots');
const { createClaims } = require('./claims');
const { deepWorkWarpPlan, deepWorkLanded } = require('./deepWork');
const { caveHunt, createSkipStore } = require('./skills/caveHunt');
const { createStrikeStore } = require('./skills/diamondDig');
const { tripCut } = require('./skills/caveTravel');
const { cardinalFromYaw } = require('./skills/descendDiagonal');
const { usable, mapDiamonds, pickFar, keyOf } = require('./farDiamonds');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const need = (re, what) => { const m = SRC.match(re); assert.ok(m, `${what} introuvable au niveau module`); return m[0]; };
const fnSrc = (name) => need(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => need(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const goal = (name) => goals.DIAMOND_CHAIN.find((g) => g.name === name);
const plain = (x) => JSON.parse(JSON.stringify(x));     // un objet né dans le bac n'a pas nos prototypes
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dia-vises-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
let files = 0;

/** NethBot3 en bonne santé, de quoi manger, debout en (0, 70, 0) face à l'est. Les gestes joués s'écrivent dans `order`. */
function world({ y = 70, seen = [] } = {}) {
  const w = { seen, order: [], events: [], sent: [], walks: [], stairs: [], legs: [], galleries: [], dives: [], asked: [], timers: [], settled: 0,
    t: 1e9, night: false, anchors: [], inv: { cooked_beef: 4 }, digs: [] };
  const bot = w.bot = { username: 'NethBot3', food: 20, health: 20, entity: { position: { x: 0.5, y, z: 0.5 }, yaw: -Math.PI / 2 }, inventory: { items: () => [] },
    blockAt: () => null, chat: (c) => { w.sent.push(c); w.order.push(c); if (c === '/home work') w.landing = w.home; if (c === '/sethome work') w.home = Object.assign({}, bot.entity.position); } };
  w.go = (x, h, z) => { bot.entity.position = { x, y: h, z }; };
  const file = path.join(DIR, `claims-${++files}.json`); const now = () => w.t;
  w.mate = createClaims(file, { username: 'NethBot1', now });
  // Ce que font les gestes joués ; un essai les remplace.
  w.onWalk = (g) => w.go(g.x + 0.5, bot.entity.position.y, g.z + 0.5);
  w.onStair = (t) => { w.go(t.x + 1.5, t.y + 1, t.z + 0.5); return { tried: true, reached: true, overshot: false, teleported: false }; };
  w.onLegs = (t) => { w.go(t.x - 40, t.y, t.z + 0.5); return true; };
  w.onGallery = (o) => { const p = bot.entity.position; w.go(p.x + o.heading.dx * 32, p.y, p.z + o.heading.dz * 32); return { ok: true }; };
  w.onTick = () => {};
  const sb = w.sb = { bot, homewarp, HOME_WORK: 'work', NO_GIVE: true, Math, Number, Object, Promise, JSON, Map, Array, args: {}, world: { objective: { type: 'diamond' } }, memo: {},
    Date: class extends Date { static now() { return w.t; } }, fs,
    emit: (e) => { w.events.push(e); if (/^(dive|far)_target$/.test(e.type)) w.order.push('cible'); }, swallow: (c, e) => { throw e; }, loadBaseState: () => sb.memo, saveBaseState: (st) => { sb.memo = st; },
    taskToken: { cancelled: false }, _lifeGen: 1, _workSet: false, _workPos: null, _stairDepth: 0, _drySteerTries: 3, _descendWaterFails: 0, _workDrownTimes: [], _workStuckTimes: [], _descendHeading: null,
    _diamondHuntBusy: false, _caveTripBusy: false, _caveDown: null, _caveDiaNearCache: { at: 5, val: false }, _tpCount: 0, _galleryCap: null, _teamClaims: createClaims(file, { username: 'NethBot3', now }),
    isInWater: () => false, workNest: () => null, DONOR_FUEL: new Set(), woodTripWanted: () => false, isNight: () => w.night, nightLockdownNow: () => false, cautionNightNow: () => w.night,
    boundedTask: async () => {}, withTimeout: async (p) => p, ensureTorches: async () => {}, sleep: async () => {}, applyDescendHeading: async () => { w.order.push('cap'); },
    buildCtxInv: () => w.inv, foodPoints, STOCK_POINTS: 0, huntSawNoPrey: () => false, descentFoodGateCheck: () => true, DESCEND_POSITIONAL_RE: /^drop_ahead$/,
    deepWorkWarpPlan, deepWorkLanded, _loadDeepWork: () => null, _recentDeathPositions: () => [],
    awaitWarp: async () => { if (w.landing) bot.entity.position = Object.assign({}, w.landing); w.landing = null; },
    descendDiagonal: async (b, o) => { w.order.push('descente'); w.dives.push({ y: b.entity.position.y, args: plain(o) }); return { ok: true, cancelled: true }; },
    TORCH_EVERY: 12, rebuildPickHere: async () => false, galleryY: goals.galleryY,
    branchSurvivalTick: async () => { w.order.push('survie'); w.ticks = (w.ticks || 0) + 1; await w.onTick(w.ticks); },
    caveHunt: async () => ({ ok: false, reason: 'no_cave_target' }), caveHuntSkip: createSkipStore(20 * 60000, now), caveHuntStrikes: createStrikeStore({ now }), _diveSkip: createSkipStore(20 * 60000, now),
    branchMine: async (b, o, tok) => { w.order.push('galerie'); w.galleries.push(o); return w.onGallery(o, tok); },
    Movements: class {}, pfGoals: { GoalNearXZ: class { constructor(x, z, r) { Object.assign(this, { x, z, r }); } } }, withTempMovements: async (b, M, moves, fn) => { w.moves = moves; w.digs.push(moves.canDig); return fn(); }, CAVE_WALK_IDLE_MS: 10000, CAVE_DIG_IDLE_MS: 15000, tripCut,
    _caveGo: async (g, ms, errs, d, idle) => { w.order.push('marche'); w.walks.push({ x: g.x, z: g.z, r: g.r, ms: Math.round(ms), left: Math.round(d()), idle, busy: [sb._caveTripBusy, sb._diamondHuntBusy] }); await w.onWalk(g, errs); },
    _caveSettle: async () => { w.settled++; return true; },
    _caveStairTo: async (t, tok) => { w.order.push('escalier'); w.stairs.push({ t, x: bot.entity.position.x, z: bot.entity.position.z, busy: [sb._caveTripBusy, sb._diamondHuntBusy] }); return w.onStair(t, tok); },
    _caveLegsTo: async (t, tok, errs, deadline, stop, idle) => { w.order.push('jambes'); w.legs.push({ t, ms: deadline - w.t, stop, idle, hunt: sb._diamondHuntBusy }); return w.onLegs(t, errs, tok); },
    setInterval: (fn, ms) => { const h = { fn, ms }; w.timers.push(h); return h; }, clearInterval: (h) => { h.off = true; },
    loadNests: () => {}, nestBrave: () => false, deathSpots: createDeathSpots({ now }), stairInNests, voidGuard, _voidAnchors: () => w.anchors, cardinalFromYaw,
    listDiamonds: () => w.seen, mapDiamonds, diaUsable: usable, diaKey: keyOf, pickFar,
    pickDive: (b, list, o) => { w.asked.push(o); const t = usable(list, o)[0]; return t ? { t, col: { x: t.x + 2, z: t.z, top: 64, holes: 1 }, n: 3, flat: Math.abs(t.x + 2), holes: 1, cost: 99.6 } : null; } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + ['AIM_MIN_HP', 'AIM_HOLD_MS', 'DIVE_SLACK', 'FAR_STOP', 'GALLERY_LOOK_MS'].map(constSrc).join('\n') + '\n'
    + ['_botXZ', '_noteWorkDepth', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', 'dropSurfaceWork', 'nestAt', 'aimRefused', 'aimNot', 'holdDiamond', 'aimHeld', 'diveColumnOk', 'aimedDive', 'farSeen', 'farTunnel', 'galleryLine', 'runGoalSkill']
      .map(fnSrc).join('\n'), sb);
  w.run = (name) => { sb.g = goal(name); return vm.runInContext('runGoalSkill(g, 1)', sb); };
  w.of = (type) => plain(w.events.filter((e) => e.type === type));
  /** Plus rien derrière lui : minuteries arrêtées, drapeaux baissés. */
  w.clean = () => assert.deepStrictEqual([w.timers.every((h) => h.off), sb._caveTripBusy, sb._caveDown, sb._diamondHuntBusy], [true, false, null, false]);
  return w;
}
const A = { x: 40, y: -50, z: 0 }, B = { x: 10, y: -52, z: 60 };
const PLAIN = Object.assign({ onSurvivalTick: null }, goal('descend_y54').args);

// ── La première descente ─────────────────────────────────────────────────────────────────────────────
test('une grappe en vue : il marche jusqu à la colonne, descend dessus, pose son chantier ; la descente d avant ne part pas', async () => {
  const w = world({ seen: [A] });
  const r = await w.run('descend_y54');
  assert.deepStrictEqual(w.order, ['survie', 'cible', 'marche', 'escalier', 'survie', '/sethome work']);
  assert.deepStrictEqual(w.walks, [{ x: 42, z: 0, r: 0, ms: 31000, left: 42, idle: 10000, busy: [true, true] }]);
  assert.deepStrictEqual([w.moves.canDig, w.stairs], [false, [{ t: A, x: 42.5, z: 0.5, busy: [true, true] }]]);
  assert.deepStrictEqual([r.ok, r.reachedY, w.dives, w.sb._workSet, w.of('work_bookmarked').length], [true, -49, [], true, 1]);
  assert.strictEqual(w.sb._caveDiaNearCache.at, 0, 'relu tout de suite : le but est tenu');
  assert.deepStrictEqual(w.of('dive_target'), [{ type: 'dive_target', x: 40, y: -50, z: 0, n: 3, flat: 42, holes: 1, cost_s: 100, seen: 1 }]);
  assert.deepStrictEqual(w.of('dive_done'), [{ type: 'dive_done', ok: true, why: null, walk_s: 0, took_s: 0, y: -49 }]);
  w.clean();
});

test('la grappe est réservée pendant tout le trajet, et le reste à l arrivée', async () => {
  const w = world({ seen: [A] }); let held = 0;
  w.onStair = (t) => { w.t += 110000; w.timers[0].fn(); w.t += 110000; held = w.mate.peek('dia:40,-50,0'); return { tried: true, reached: true }; };
  await w.run('descend_y54');
  assert.deepStrictEqual([w.timers.map((h) => h.ms), held && held.by], [[30000], 'NethBot3']);
  assert.strictEqual(w.mate.peek('dia:40,-50,0').by, 'NethBot3', 'pas rendue : l équipier va ailleurs');
  w.clean();
});

test('rien à viser : la descente d aujourd hui, mêmes arguments', async () => {
  const w = world();
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([w.order, w.dives, r.cancelled], [['survie', 'cap', 'descente'], [{ y: 70, args: PLAIN }], true]);
  assert.deepStrictEqual(w.of('dive_done').map((e) => [e.ok, e.why]), [[false, 'no_target']]);
  w.clean();
});

test('arrêté en marche : à 24 blocs de la colonne il descend de là, plus loin c est la descente d aujourd hui', async () => {
  for (const [x, stair] of [[20.5, true], [10.5, false]]) {
    const w = world({ seen: [A] }); w.onWalk = (g, errs) => { w.t += 8000; w.go(x, 66, 0.5); errs.push({ name: 'NoPath' }); };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.walks.length, w.stairs.length === 1, w.dives.length === 1, w.of('dive_done')[0].why], [1, stair, !stair, stair ? null : 'walk'], `à x ${x}`);
    if (!stair) assert.deepStrictEqual(w.dives, [{ y: 66, args: PLAIN }]);
    w.clean();
  }
});

test('coupé par un monstre : une reprise une fois calme, pas deux', async () => {
  const w = world({ seen: [A] });
  w.onWalk = (g, errs) => { w.go(w.walks.length === 1 ? 5.5 : 42.5, 70, 0.5); if (w.walks.length === 1) errs.push({ name: 'GoalChanged' }); };
  await w.run('descend_y54');
  assert.deepStrictEqual([w.walks.length, w.settled, w.stairs.length, w.dives.length], [2, 1, 1, 0]);
  const v = world({ seen: [A] }); v.onWalk = (g, errs) => { errs.push({ name: 'GoalChanged' }); };
  await v.run('descend_y54');
  assert.deepStrictEqual([v.walks.length, v.stairs.length, v.dives.length], [2, 0, 1]);
});

// 24 bots relus : 13 plongées visées ratées, 5 en marchant. Deux refusées à 0 s (siteD17/NethBot1 7,33, site9/NethBot2 5,76) : il était dans un trou
// qu'il venait de creuser, et la marche ne creuse pas. Une sur un délai de calcul après 16 s (siteD18/NethBot2 7,61), puis 1,4 min à l'aveugle.
const NO_WAY = { name: 'NoPath', message: 'No path to the goal!' }, TOO_LONG = { name: 'Timeout', message: 'Took to long to decide path to goal!' }, STOLEN = { name: 'GoalChanged' };

test('refusé tout de suite, dans son trou : la même marche, à la pioche, une fois', async () => {
  for (const err of [{ name: 'NoPath' }, { message: NO_WAY.message }]) {
    const w = world({ seen: [A] });
    w.onWalk = (g, errs) => { if (w.walks.length === 1) { w.t += 2900; errs.push(err); } else { w.t += 14000; w.go(42.5, 70, 0.5); } };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.digs, w.walks.map((m) => [m.x, m.z, m.r, m.idle]), w.settled, w.dives], [[false, true], [[42, 0, 0, 10000], [42, 0, 0, 15000]], 0, []]);
    assert.deepStrictEqual(w.of('dive_done'), [{ type: 'dive_done', ok: true, why: null, walk_s: 17, took_s: 17, y: -49, dug: true }]);
    w.clean();
  }
  // Ni après trois secondes, ni sur un délai de calcul, ni une fois annulé ou téléporté.
  for (const [ms, err, stop] of [[3000, NO_WAY], [1000, TOO_LONG], [0, NO_WAY, (w) => { w.sb.taskToken.cancelled = true; }], [0, NO_WAY, (w) => { w.sb._tpCount++; }]]) {
    const w = world({ seen: [A] }); w.onWalk = (g, errs) => { w.t += ms; errs.push(err); if (stop) stop(w); };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.digs, w.of('dive_done')[0].dug], [[false], undefined], `${ms} ms, ${err.name}`);
    w.clean();
  }
});

test('coupé par un combat, même tout de suite : au calme, la marche reprend sans creuser ; coupé en sortant de son trou, pareil', async () => {
  for (const [first, digs, dug] of [[[STOLEN], [false, false], undefined], [[NO_WAY, STOLEN], [false, true, false], true]]) {
    const w = world({ seen: [A, B] });
    w.onWalk = (g, errs) => { const e = first[w.walks.length - 1]; if (e) errs.push(e); else w.go(g.x + 0.5, 70, 0.5); };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.digs, w.settled, w.stairs.map((s) => s.t), w.of('dive_done').map((e) => [e.ok, e.dug])], [digs, 1, [A], [[true, dug]]]);
    w.clean();
  }
  const w = world({ seen: [A, B] }); w.onWalk = (g, errs) => { errs.push(w.walks.length === 1 ? STOLEN : NO_WAY); };
  await w.run('descend_y54');
  assert.deepStrictEqual([w.digs, w.of('dive_target').length, w.dives.length], [[false, false], 1, 1], 'reprise puis refusée : ni pioche, ni autre grappe');
});

test('le terrain refuse la première grappe : la suivante, pas sa voisine, avant la descente à l aveugle ; jamais une troisième', async () => {
  const near = { x: 46, y: -50, z: 3 }, C = { x: -60, y: -50, z: -30 };
  const w = world({ seen: [A, near, B] }); w.onWalk = (g, errs) => { if (g.x > 12) errs.push(NO_WAY); else w.go(g.x + 0.5, 70, g.z + 0.5); };
  await w.run('descend_y54');
  assert.deepStrictEqual(w.order, ['survie', 'cible', 'marche', 'marche', 'survie', 'cible', 'marche', 'escalier', 'survie', '/sethome work']);
  assert.deepStrictEqual([w.stairs.map((s) => s.t), w.sb._diveSkip.keys(), w.dives], [[B], ['40,-50,0'], []]);
  assert.deepStrictEqual(w.of('dive_done').map((e) => [e.ok, e.why, e.dug, e.try]), [[false, 'walk', true, undefined], [true, null, undefined, 2]]);
  w.clean();
  const v = world({ seen: [A, B, C] }); v.onWalk = (g, errs) => { v.t += 16000; errs.push(TOO_LONG); };
  await v.run('descend_y54');
  assert.deepStrictEqual([v.of('dive_target').map((e) => e.x), v.digs, v.stairs.length, v.dives], [[40, 10], [false, false], 0, [{ y: 70, args: PLAIN }]]);
  v.clean();
});

test('pas de seconde grappe après plus de 25 s de marche, un combat, ou un coup reçu ; rien d autre en vue se dit', async () => {
  for (const [what, ms, err, targets] of [['25 s', 25000, NO_WAY, 2], ['26 s', 26000, NO_WAY, 1], ['un combat', 4000, STOLEN, 1]]) {
    const w = world({ seen: [A, B] }); w.onWalk = (g, errs) => { w.t += ms; errs.push(err); };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.of('dive_target').length, w.of('dive_done')[0].why, w.dives.length], [targets, 'walk', 1], what);
    w.clean();
  }
  for (const [seen, hp, why] of [[[A, B], 9, 'low_hp'], [[A], 20, 'no_target']]) {
    const w = world({ seen }); w.onWalk = (g, errs) => { w.bot.health = hp; errs.push(TOO_LONG); };
    await w.run('descend_y54');
    assert.deepStrictEqual([w.of('dive_done').map((e) => [e.why, e.try]), w.walks.length, w.dives.length], [[['walk', undefined], [why, 2]], 1, 1], why);
    w.clean();
  }
});

test('escalier pas arrivé : la survie, puis la descente d aujourd hui part de là où il est', async () => {
  const w = world({ seen: [A] }); w.onStair = () => { w.go(42.5, 12, 0.5); return { tried: true, reached: false, alert: 'skeleton' }; };
  await w.run('descend_y54');
  assert.deepStrictEqual([w.order.slice(-4), w.dives], [['escalier', 'survie', 'cap', 'descente'], [{ y: 12, args: PLAIN }]]);
  assert.deepStrictEqual(w.of('dive_done').map((e) => [e.ok, e.why, e.y]), [[false, 'skeleton', 12]]);
  assert.strictEqual(w.sb._caveDiaNearCache.at, 5);
  w.clean();
});

test('le terrain l a arrêté : au prochain essai, la grappe suivante ; coupé par un monstre, la même', async () => {
  const w = world({ seen: [A, B] }); w.onStair = () => { w.go(42.5, 60, 0.5); return { tried: true, reached: false }; };
  await w.run('descend_y54'); await w.run('descend_y54');
  assert.deepStrictEqual([w.stairs.map((s) => s.t), w.sb.caveHuntSkip.size()], [[A, B], 0], 'du fond, la chasse peut encore prendre la première');
  const v = world({ seen: [A, B] }); v.onStair = () => { v.go(42.5, 60, 0.5); return { tried: true, reached: false, alert: 'creeper' }; };
  await v.run('descend_y54'); await v.run('descend_y54');
  assert.deepStrictEqual(v.stairs.map((s) => s.t), [A, A]);
});

test('le monstre ne lâche pas : ni seconde marche, ni puits visé', async () => {
  const w = world({ seen: [A] }); w.onWalk = (g, errs) => { w.go(30.5, 70, 0.5); errs.push({ name: 'GoalChanged' }); }; w.sb._caveSettle = async () => false;
  await w.run('descend_y54');
  assert.deepStrictEqual([w.walks.length, w.stairs.length, w.dives.length, w.of('dive_done')[0].why, w.sb._diveSkip.size()], [1, 0, 1, 'alert', 0]);
  w.clean();
});

test('jeton annulé ou téléporté en route : plus rien ne part', async () => {
  for (const when of ['onWalk', 'onStair']) {
    const w = world({ seen: [A] }); w[when] = () => { w.sb.taskToken.cancelled = true; return { tried: true, reached: false }; };
    const r = await w.run('descend_y54');
    assert.deepStrictEqual([r.ok, r.cancelled, w.stairs.length, w.dives.length, w.sent], [true, true, when === 'onWalk' ? 0 : 1, 0, []], when);
    assert.strictEqual(w.order.filter((o) => o === 'survie').length, 1, when);
    w.clean();
    const v = world({ seen: [A] }); v[when] = () => { v.sb._tpCount++; return { tried: true, reached: false, teleported: true }; };
    const q = await v.run('descend_y54');
    assert.deepStrictEqual([q.ok, q.reason, q.wait, v.stairs.length, v.dives.length, v.sent, v.of('dive_done')[0].why], [false, 'teleported', true, when === 'onWalk' ? 0 : 1, 0, [], 'teleported'], when);
    v.clean();
  }
  const tick = world({ seen: [A] }); tick.onTick = (n) => { if (n === 2) tick.sb._tpCount++; };   // ramené à la base par la survie d'arrivée
  assert.deepStrictEqual([(await tick.run('descend_y54')).reason, tick.sent], ['teleported', []], 'pas de chantier posé en surface');
});

test('un équipier y va : la grappe suivante ; toutes prises, ou la carte bloquée : la descente d aujourd hui', async () => {
  const w = world({ seen: [A, B] }); w.mate.tryClaim('dia:44,-58,-6');                   // à 10 blocs de A
  await w.run('descend_y54');
  assert.deepStrictEqual(w.stairs.map((s) => s.t), [B]);
  const v = world({ seen: [A] }); v.mate.tryClaim('dia:40,-50,0'); v.t += 119000; await v.run('descend_y54');
  assert.deepStrictEqual([v.walks.length, v.dives.length], [0, 1]);
  const late = world({ seen: [A] }); late.mate.tryClaim('dia:40,-50,0'); late.t += 120000; await late.run('descend_y54');
  assert.strictEqual(late.stairs.length, 1, 'éteinte : à prendre');
  const stuck = world({ seen: [A] }); let tries = 0; stuck.sb._teamClaims.tryClaim = () => { tries++; return false; };
  await stuck.run('descend_y54');
  assert.deepStrictEqual([tries, stuck.walks.length, stuck.dives.length, stuck.of('dive_done')[0].why], [3, 0, 1, 'claimed']);
  const alone = world({ seen: [A] }); alone.sb._teamClaims = null; await alone.run('descend_y54');
  assert.deepStrictEqual([alone.stairs.length, alone.timers.length], [1, 0], 'seul : rien à réserver');
});

test('sous 14 PV ou sans rien à manger : aucun trajet visé ; ce que la survie répare avant compte', async () => {
  for (const [why, change] of [['low_hp', (w) => { w.bot.health = 13.5; }], ['no_food', (w) => { w.inv = { cobblestone: 64 }; w.bot.food = 13; }]]) {
    const w = world({ seen: [A] }); change(w);
    await w.run('descend_y54');
    assert.deepStrictEqual([w.order, w.of('dive_done').map((e) => e.why)], [['survie', 'cap', 'descente'], [why]]);
    const v = world({ y: -54, seen: [{ x: 70, y: -54, z: 0 }] }); change(v);
    await v.run('diamond_caves');
    assert.deepStrictEqual([v.order, v.of('far_done').map((e) => e.why)], [['survie', 'galerie'], [why]]);
  }
  const full = world({ seen: [A] }); full.inv = { cobblestone: 64 }; full.bot.food = 14;
  await full.run('descend_y54');
  assert.strictEqual(full.stairs.length, 1, 'le ventre plein suffit, comme pour rejoindre un équipier');
  const fed = world({ seen: [A] }); fed.bot.health = 13; fed.onTick = () => { fed.bot.health = 14; };
  await fed.run('descend_y54');
  assert.strictEqual(fed.stairs.length, 1);
});

test('la nuit, les nids et la base se disent à celui qui choisit', async () => {
  const w = world({ seen: [A] }); w.night = true;
  w.sb.deathSpots.addNests([{ x: 60, y: 10, z: 0, at: w.t, why: 'death' }, { x: -40, y: 70, z: 0, at: w.t, why: 'death', surface: true }]); w.anchors = [{ x: 0, y: 64, z: 0 }];
  await w.run('descend_y54');
  const { night, ok } = w.asked[0];
  assert.strictEqual(night, true);
  assert.deepStrictEqual([ok(42, 0, 64, -50), ok(42, 0, 64, 40), ok(42, 60, 64, -50), ok(-40, 0, 64, -50), ok(3, 0, 64, -50), ok(6, 0, 64, -50)], [false, true, true, true, false, true]);
});

test('une grappe dans un nid où l on est mort ne se vise pas, ni d en haut ni d en bas', async () => {
  const w = world({ seen: [A, B] }); w.sb.deathSpots.addNests([{ x: 45, y: -45, z: 5, at: w.t, why: 'death' }]);
  await w.run('descend_y54');
  assert.deepStrictEqual(w.stairs.map((s) => s.t), [B]);
  const v = world({ y: -54, seen: FAR.slice(0, 2) }); v.sb.deathSpots.addNests([{ x: 75, y: -50, z: 0, at: v.t, why: 'death' }]);
  await v.run('diamond_caves');
  assert.deepStrictEqual(v.legs.map((l) => l.t), [FAR[1]]);
});

test('blessé en marchant : ni seconde marche, ni puits vers la grotte ; il s enterre où il est', async () => {
  const w = world({ seen: [A] }); w.onWalk = (g, errs) => { w.go(25.5, 70, 0.5); w.bot.health = 11; errs.push({ name: 'GoalChanged' }); };
  await w.run('descend_y54');
  assert.deepStrictEqual([w.walks.length, w.stairs.length, w.of('dive_done')[0].why, w.dives.map((d) => d.y), w.sb._diveSkip.size()], [1, 0, 'low_hp', [70], 0]);
  w.clean();
  const v = world({ seen: [A] }); v.onWalk = (g) => { v.go(g.x + 0.5, 70, 0.5); v.bot.health = 9; };                 // des flèches en route, sans que son but soit coupé
  await v.run('descend_y54');
  assert.deepStrictEqual([v.walks.length, v.stairs.length, v.of('dive_done')[0].why, v.dives.map((d) => d.y), v.sb._diveSkip.size()], [1, 0, 'low_hp', [70], 0], 'pas de grotte à 9 PV');
});

test('la lecture casse : l erreur se dit, la descente et la galerie se font quand même', async () => {
  const w = world(); const said = []; w.sb.swallow = (c, e) => said.push(`${c} ${e.message}`); w.sb.listDiamonds = () => { throw new Error('section'); };
  await w.run('descend_y54'); assert.deepStrictEqual([w.dives.length, said.splice(0)], [1, ['aim:dive section']]);
  w.go(0.5, -54, 0.5); await w.run('diamond_caves'); assert.deepStrictEqual([w.galleries.length, said], [1, ['aim:far section', 'aim:gallery section']]);
  w.clean();
});

test('autre objectif, déjà bas, ou ramené par /home work : la descente d avant, sans rien viser', async () => {
  const other = world({ seen: [A] }); other.sb.world.objective.type = 'diamond_armor';
  const low = world({ y: 44, seen: [A] });
  const give = world({ seen: [A] }); give.sb.NO_GIVE = false;
  for (const w of [other, low, give]) { await w.run('descend_y54'); assert.deepStrictEqual([w.order, w.events.length], [['cap', 'descente'], 0]); }
  const iron = world({ seen: [A] }); iron.sb.g = { name: 'iron_gather', skill: 'descendDiagonal', args: { targetY: 16 } }; await vm.runInContext('runGoalSkill(g, 1)', iron.sb);
  assert.deepStrictEqual([iron.walks.length, iron.dives.length], [0, 1], 'une descente au fer');
  for (const y of [44, 60]) {
    const back = world({ y: 50, seen: [A] }); assert.ok(homewarp.bookmark(back.bot, 'work')); vm.runInContext('_workSet = true;', back.sb); back.go(300, 70, 300);
    back.home = { x: 0.5, y, z: 0.5 }; await back.run('descend_y54');
    assert.deepStrictEqual([back.of('descend_via_home_work').length, back.walks.length, back.dives.map((d) => d.y)], [1, 0, [y]], 'arrivé par /home work');
  }
});

// ── Plus de grotte à côté ────────────────────────────────────────────────────────────────────────────
const FAR = [{ x: 70, y: -54, z: 0 }, { x: 0, y: -50, z: 80 }, { x: -85, y: -50, z: 0 }];

test('une grappe au loin : le tunnel jusqu à 40 blocs d elle, pas de galerie, et la chasse reprend', async () => {
  const w = world({ y: -54, seen: FAR.slice(0, 1) });
  const r = await w.run('diamond_caves');
  assert.deepStrictEqual([r.ok, w.order], [true, ['survie', 'cible', 'jambes', 'survie']]);
  assert.deepStrictEqual(w.legs.map((l) => [l.t, l.stop, l.idle, l.hunt]), [[FAR[0], 40, 15000, true]]);
  assert.ok(Math.abs(w.legs[0].ms - (30000 + 2000 * 29.5)) < 20, `${w.legs[0].ms} ms`);
  assert.deepStrictEqual(w.of('far_target'), [{ type: 'far_target', x: 70, y: -54, z: 0, n: 1, dist: 70 }]);
  assert.deepStrictEqual(w.of('far_done'), [{ type: 'far_done', ok: true, why: null, took_s: 0, dist: 40 }]);
  assert.deepStrictEqual([w.sb._caveDiaNearCache.at, w.mate.peek('dia:70,-54,0').by, w.sb.caveHuntSkip.size()], [0, 'NethBot3', 0]);
  w.clean();
});

test('deux trajets ratés : les deux grappes de côté, puis la galerie droite, sans branches', async () => {
  const w = world({ y: -54, seen: FAR.slice() }); w.onLegs = (t, errs) => { errs.push({ name: 'NoPath' }); return false; };
  await w.run('diamond_caves');
  assert.deepStrictEqual(w.order, ['survie', 'cible', 'jambes', 'survie', 'cible', 'jambes', 'survie', 'galerie']);
  assert.deepStrictEqual([w.legs.map((l) => l.t), w.sb.caveHuntSkip.keys()], [FAR.slice(0, 2), ['70,-54,0', '0,-50,80']]);
  const o = w.galleries[0];
  assert.deepStrictEqual([o.targetY, o.mainLength, o.branchLength, plain(o.heading), o.torchEvery, o.survivalEvery, typeof o.stopWhen, typeof o.isStale, typeof o.onSurvivalTick, typeof o.onNoPickaxe],
    [-54, 32, 0, { dx: 1, dz: 0 }, 12, 4, 'function', 'function', 'function', 'function']);
  assert.deepStrictEqual(w.of('far_done').map((e) => e.why), ['no_way', 'no_way']);
  w.clean();
});

test('coupé par un monstre n est pas un verdict : la même, une fois ; rien au loin, ou réservée : la galerie tout de suite', async () => {
  const w = world({ y: -54, seen: FAR.slice(0, 1) }); w.onLegs = (t, errs) => { errs.push({ name: 'GoalChanged' }); return false; };
  await w.run('diamond_caves');
  assert.deepStrictEqual([w.legs.length, w.settled, w.sb.caveHuntSkip.size(), w.galleries.length], [2, 2, 0, 1]);
  const none = world({ y: -54, seen: [{ x: 30, y: -54, z: 0 }] }); await none.run('diamond_caves');
  assert.deepStrictEqual([none.legs.length, none.galleries.length, none.of('far_done')[0].why], [0, 1, 'no_target']);
  const taken = world({ y: -54, seen: FAR.slice(0, 1) }); taken.mate.tryClaim('dia:75,-54,5'); await taken.run('diamond_caves');
  assert.deepStrictEqual([taken.legs.length, taken.galleries.length], [0, 1]);
});

test('jeton annulé ou téléporté dans le tunnel : ni second trajet, ni galerie', async () => {
  const w = world({ y: -54, seen: FAR.slice() }); w.onLegs = () => { w.sb.taskToken.cancelled = true; return false; };
  const r = await w.run('diamond_caves');
  assert.deepStrictEqual([r.ok, r.cancelled, w.legs.length, w.galleries.length, w.sb.caveHuntSkip.size()], [true, true, 1, 0, 0]);
  w.clean();
  const v = world({ y: -54, seen: FAR.slice() }); v.onLegs = () => { v.sb._tpCount++; return true; };
  const q = await v.run('diamond_caves');
  assert.deepStrictEqual([q.ok, q.reason, q.wait, v.legs.length, v.galleries.length], [false, 'teleported', true, 1, 0]);
  v.clean();
});

test('la galerie garde son cap d un appel à l autre, et tourne d un quart quand elle n a pas avancé de huit blocs', async () => {
  const w = world({ y: -54 }); const caps = () => w.galleries.map((o) => [o.heading.dx + 0, o.heading.dz + 0].join());
  await w.run('diamond_caves'); w.bot.entity.yaw = Math.PI; await w.run('diamond_caves');
  assert.deepStrictEqual(caps(), ['1,0', '1,0'], 'le regard a tourné, pas elle');
  const short = (n) => (o) => { const p = w.bot.entity.position; w.go(p.x + o.heading.dx * n, p.y, p.z + o.heading.dz * n); return { ok: true, reason: 'lava' }; };
  w.onGallery = short(7); await w.run('diamond_caves'); await w.run('diamond_caves'); w.onGallery = short(8); await w.run('diamond_caves'); await w.run('diamond_caves');
  assert.deepStrictEqual(caps().slice(2), ['1,0', '0,-1', '-1,0', '-1,0']);
  w.onGallery = (o, tok) => { tok.cancelled = true; return { ok: true, cancelled: true }; }; await w.run('diamond_caves'); w.sb.taskToken.cancelled = false; await w.run('diamond_caves');
  assert.deepStrictEqual(caps().slice(6), ['-1,0', '-1,0'], 'coupée : rien à lui reprocher');
});

test('une galerie neuve tourne le dos au coéquipier ; commencée, elle garde son cap', async () => {
  const w = world({ y: -54 }); let away = { dx: 0, dz: -1 }; w.sb.awayFromMate = () => away;
  await w.run('diamond_caves'); away = { dx: -1, dz: 0 }; await w.run('diamond_caves');
  assert.deepStrictEqual(w.galleries.map((o) => [o.heading.dx, o.heading.dz]), [[0, -1], [0, -1]]);
  away = null; w.sb._galleryCap = null; await w.run('diamond_caves');
  assert.deepStrictEqual([w.galleries[2].heading.dx, w.galleries[2].heading.dz + 0], [1, 0], 'personne : le regard');
});

// ── Le deep dark ─────────────────────────────────────────────────────────────────────────────────────
/** La galerie jouée passe par le vrai darkGalleryStart : droit devant (l est), la cité à 4 blocs. `dug` : blocs avancés sur le cap retenu. */
function turning(dug) {
  const w = world({ y: -54 }); w.caps = []; const said = (d) => `${d.dx + 0},${d.dz + 0}`;
  Object.assign(w.sb, { deepDarkAvoid: () => false, deepDark: { shared: { clearRun: (b, at, c) => (c.dx === 1 ? 4 : 16) } } });
  vm.runInContext(fnSrc('darkGalleryStart'), w.sb);
  w.onGallery = (o) => {
    w.sb.darkGalleryStart(w.bot, o); w.caps.push(said(o.heading));
    const p = w.bot.entity.position; w.go(p.x + o.heading.dx * dug, p.y, p.z + o.heading.dz * dug); return { ok: true };
  };
  return w;
}

test('la galerie tournée par le deep dark garde son nouveau cap, et l avance se juge le long de lui', async () => {
  const w = turning(32); await w.run('diamond_caves'); await w.run('diamond_caves');
  assert.deepStrictEqual(w.caps, ['0,1', '0,1'], 'au sud, puis encore au sud : pas de retour dans son tunnel');
  const short = turning(7); await short.run('diamond_caves');
  assert.deepStrictEqual(plain(short.sb._galleryCap), { dx: 1, dz: 0 }, 'bouchée : un quart de tour depuis le nouveau cap');
  // Un cap qui n est pas celui de la galerie droite (lacets, fer) ne la touche pas, même pareil.
  w.sb._galleryCap = { dx: 1, dz: 0 }; w.sb.darkGalleryStart(w.bot, { heading: { dx: 1, dz: 0 } });
  assert.deepStrictEqual(plain(w.sb._galleryCap), { dx: 1, dz: 0 });
  w.sb._galleryCap = null; w.sb.darkGalleryStart(w.bot, {});
  assert.strictEqual(w.sb._galleryCap, null);
});

test('les jambes du tunnel tournent sous darkGuarded, rendu même sur une erreur', async () => {
  const run = async (src) => {
    const w = world({ y: -54, seen: FAR.slice(0, 1) }); const during = [];
    w.sb._darkGuard = 0; vm.runInContext(fnSrc('darkGuarded'), w.sb); if (src) vm.runInContext(src, w.sb);
    w.onLegs = () => { during.push(w.sb._darkGuard); return true; };
    await vm.runInContext('farTunnel(taskToken, null)', w.sb);
    w.onLegs = () => { during.push(w.sb._darkGuard); throw new Error('chemin'); };
    w.go(0.5, -54, 0.5); w.t += 180000; await assert.rejects(vm.runInContext('farTunnel(taskToken, null)', w.sb), /chemin/);
    return [...during, w.sb._darkGuard];
  };
  assert.deepStrictEqual(await run(), [1, 1, 0]);
  const bare = fnSrc('farTunnel').replace("await (typeof darkGuarded === 'function' ? darkGuarded(legs) : legs())", 'await legs()');
  assert.deepStrictEqual(await run(bare), [0, 0, 0], 'sans la ligne, l essai le voit');
});

test('sous ses pieds, la cité : sans grappe à viser, la descente rend le verdict tel quel ; une descente visée ne le demande pas', async () => {
  const run = async (seen, src) => {
    const w = world({ seen }); const verdict = { ok: false, reason: 'deep_dark' }; let asked = 0;
    w.sb.clearOfDeepDark = async () => { asked++; return verdict; };
    if (src) vm.runInContext(src, w.sb);
    const r = await w.run('descend_y54');
    return [r === verdict, asked, w.dives.length];
  };
  assert.deepStrictEqual(await run([]), [true, 1, 0]);
  assert.deepStrictEqual(await run([A]), [false, 0, 0]);
  const without = (bit, by) => { const src = fnSrc('runGoalSkill'); assert.ok(src.includes(bit), bit); return src.replace(bit, by); };
  assert.deepStrictEqual(await run([], without('if (_dark) return _dark;', '')), [true, 1, 1], 'sans le retour, il creuse quand même');
  assert.deepStrictEqual(await run([], without("_dark = typeof clearOfDeepDark === 'function' ? await clearOfDeepDark(goal.args && goal.args.targetY, _tok) : null;", '_dark = null;')), [false, 0, 1], 'sans l appel');
  assert.deepStrictEqual(await run([A], without('let r = _dive || await _plain();', 'let r = await _plain(); r = _dive || r;')), [true, 1, 0], 'sans le court-circuit, la cité sous ses pieds efface sa descente visée');
});

test('la galerie s arrête dès qu une cible paraît, relue toutes les 3 s, ou au premier diamant', async () => {
  const w = world({ y: -54 }); const log = [];
  const on = (fn) => { w.onGallery = (o) => { fn(o.stopWhen); return { ok: true }; }; return w.run('diamond_caves'); };
  await on((stop) => { log.push(stop()); w.seen = [FAR[0]]; w.t += 2900; log.push(stop()); w.t += 100; log.push(stop()); });
  assert.deepStrictEqual(log.splice(0), [false, false, true], 'une grappe lointaine de plus');
  assert.strictEqual(JSON.stringify(w.sb._galleryCap), '{"dx":1,"dz":0}', 'arrêtée par une cible : le cap était bon');
  w.seen = []; await on((stop) => { w.inv = { cooked_beef: 4, diamond: 1 }; log.push(stop()); });
  assert.deepStrictEqual(log.splice(0), [true]);
  // Ce qui était déjà là au départ vient d'être refusé (par la chasse, ou par le tunnel) : s'arrêter pour lui tournerait à vide.
  w.go(0.5, -54, 0.5); w.bot.health = 10; w.seen = [FAR[0], { x: 20, y: -54, z: 0 }];
  await on((stop) => { w.t += 3000; log.push(stop()); w.go(28, -54, 0.5); w.t += 3000; log.push(stop()); w.go(31, -54, 0.5); w.t += 3000; log.push(stop()); });
  assert.deepStrictEqual(log.splice(0), [false, false, true], 'la lointaine est maintenant à 39 blocs : la chasse la voit');
  const v = world({ y: -54, seen: FAR.slice() }); v.onLegs = () => false; let third = null;   // deux trajets ratés, une troisième grappe au loin
  v.onGallery = (o) => { v.t += 3000; third = o.stopWhen(); return { ok: true }; }; await v.run('diamond_caves');
  assert.deepStrictEqual([v.legs.length, third], [2, false], 'elle attendra la fin de la galerie');
  w.go(0.5, -54, 0.5); w.seen = [];
  await on((stop) => { w.seen = [FAR[1]]; w.t += 3000; log.push(stop()); w.bot.health = 20; w.t += 3000; log.push(stop()); });
  assert.deepStrictEqual(log.splice(0), [false, true], 'une lointaine ne sert à rien tant qu il est trop blessé pour y aller');
});

// ── La carte de l'équipe ─────────────────────────────────────────────────────────────────────────────
/** La vraie chasse, au fond ; elle ne voit rien, et la carte connaît un diamant à `x` blocs devant lui (tronçons absents : on la croit). */
function mapped(x) {
  const w = world({ y: -54 }); w.hunted = []; w.bot.inventory.items = () => [{ name: 'iron_pickaxe', count: 1 }];
  w.bot._worldMemory = { worlds: { overworld: { ores: [{ material: 'deepslate_diamond_ore', x, y: -54, z: 0, exposed: true, wet: false }] } } };
  Object.assign(w.sb, { caveHunt, caveGearTick: async () => {}, caveHpAllowed: () => true, vec3Lib: (...a) => a, diamondOreStateOf: () => 'unknown',
    diamondCaveGoto: async (t) => { w.order.push('chasse'); w.hunted.push(t.x); return { reached: true }; }, _digDiamondAt: async () => ({ outcome: 'mined', mined: 8 }) });
  return w;
}

test('un diamant de la carte à 30 blocs : la chasse y va ; à 57, plus rien pour elle, c est le tunnel', async () => {
  const w = mapped(30); await w.run('diamond_caves');
  assert.deepStrictEqual([w.order, w.hunted, w.of('cave_travel').length], [['chasse'], [30], 0]);
  const v = mapped(57); const r = await v.run('diamond_caves');
  assert.deepStrictEqual([r.ok, v.order, v.of('cave_travel').map((e) => e.reason)], [true, ['survie', 'cible', 'jambes', 'survie'], ['no_cave_target']]);
  assert.deepStrictEqual(v.of('far_target'), [{ type: 'far_target', x: 57, y: -54, z: 0, n: 1, dist: 57, src: 'memory' }]);
  assert.strictEqual(v.mate.peek('dia:57,-54,0').by, 'NethBot3');
  v.clean();
});

test('sans le tunnel (mode avec /give) la chasse va jusqu à 64 blocs, comme avant ; au-delà, personne', async () => {
  const give = mapped(57); give.sb.NO_GIVE = false; await give.run('diamond_caves');
  assert.deepStrictEqual([give.order, give.hunted], [['chasse'], [57]]);
  const far = mapped(66); await far.run('diamond_caves');
  assert.deepStrictEqual([far.order, far.hunted], [['survie', 'galerie'], []]);
});

test('un trajet raté vers la carte la met de côté pour la chasse aussi ; la galerie s arrête quand la carte est à portée', async () => {
  const w = mapped(57); w.onLegs = () => { w.go(12.5, -54, 0.5); return false; }; await w.run('diamond_caves');
  assert.deepStrictEqual([w.order, w.sb.caveHuntSkip.keys()], [['survie', 'cible', 'jambes', 'survie', 'galerie'], ['57,-54,0']]);
  w.order.length = 0; w.go(20.5, -54, 0.5); await w.run('diamond_caves');
  assert.deepStrictEqual([w.order, w.hunted], [['survie', 'galerie'], []], 'à 37 blocs : ni l une ni l autre');
  const v = mapped(80); const log = [];
  v.onGallery = (o) => { for (const x of [10.5, 17.5]) { v.go(x, -54, 0.5); v.t += 3000; log.push(o.stopWhen()); } return { ok: true }; }; await v.run('diamond_caves');
  assert.deepStrictEqual(log, [false, true]);
});
