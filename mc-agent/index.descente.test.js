'use strict';
// LA DESCENTE VERS LES DIAMANTS, SANS DÉTOUR (24/12, site6 et siteD14) : pas de /home work vers un chantier qu'on sait en surface, et
// une galerie de repli là où il est. Le vrai runGoalSkill dans un bac à sable vm, avec les vrais homewarp, branchMine et buts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const homewarp = require('./homewarp');
const { deepWorkWarpPlan, deepWorkLanded } = require('./deepWork');
const goals = require('./goals');
const { branchMine } = require('./skills/branchMine');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const find = (name) => (SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')) || [])[0];
const fnSrc = (name) => { const s = find(name); assert.ok(s, `function ${name} introuvable au niveau module`); return s; };
const goal = (name) => goals.DIAMOND_CHAIN.find((g) => g.name === name);

/** Un bot en surface, le serveur qui retient son home `work`, et son mémo de base. */
function world() {
  const sent = [], events = [];
  let home = null, landing = null;
  const bot = { username: 'NethBot3', food: 20, health: 20, entity: { position: { x: 60, y: 70, z: 60 }, yaw: 0 }, inventory: { items: () => [] }, blockAt: () => null,
    chat: (c) => { sent.push(c); if (c === '/sethome work') home = Object.assign({}, bot.entity.position); if (c === '/home work') landing = home; } };
  const sb = { bot, homewarp, HOME_WORK: 'work', NO_GIVE: true, Math, Number, Object, Date, Promise, args: {}, world: {}, memo: {}, dives: [], galleries: [],
    emit: (e) => events.push(e), swallow: (c, e) => { throw e; }, loadBaseState: () => sb.memo, saveBaseState: (st) => { sb.memo = st; },
    taskToken: { cancelled: false }, _lifeGen: 1, _workSet: false, _workPos: null, _stairDepth: 0, _drySteerTries: 3, _descendWaterFails: 0, _diamondHuntBusy: false,
    isInWater: () => false, workNest: () => null, DONOR_FUEL: new Set(), woodTripWanted: () => false, isNight: () => false, nightLockdownNow: () => false,
    boundedTask: async () => {}, withTimeout: async (p) => p, ensureTorches: async () => {}, sleep: async () => {}, applyDescendHeading: async () => {},
    buildCtxInv: () => ({}), foodPoints: () => 99, STOCK_POINTS: 12, huntSawNoPrey: () => false, descentFoodGateCheck: () => true,
    deepWorkWarpPlan, deepWorkLanded, _loadDeepWork: () => null, _recentDeathPositions: () => [],
    awaitWarp: async () => { if (landing) bot.entity.position = Object.assign({}, landing); landing = null; },
    descendDiagonal: async (b) => { sb.dives.push(b.entity.position.y); return { ok: true, cancelled: true }; },
    TORCH_EVERY: 12, branchSurvivalTick: async () => {}, rebuildPickHere: async () => false, galleryY: goals.galleryY,
    caveHunt: async () => ({ ok: false, reason: 'no_cave_target' }), caveHuntSkip: {}, caveHuntStrikes: {},
    branchMine: async (b, o, tok) => { sb.galleries.push(o.targetY); return branchMine(b, o, tok); } };
  vm.createContext(sb);
  const extra = ['dropSurfaceWork'].filter(find);
  vm.runInContext("'use strict';\n" + ['_botXZ', '_noteWorkDepth', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', 'caveGearTick', 'runGoalSkill', ...extra].map(fnSrc).join('\n'), sb);
  const w = { sb, sent, bot };
  w.go = (x, y, z) => { bot.entity.position = { x, y, z }; };
  w.pose = (x, y, z) => { w.go(x, y, z); assert.ok(homewarp.bookmark(bot, 'work')); vm.runInContext('_workSet = true; _workPos = _botXZ(); _noteWorkDepth();', sb); };
  w.run = (g) => { sb.g = g; return vm.runInContext('runGoalSkill(g, 1)', sb); };
  w.of = (type) => events.filter((e) => e.type === type);
  w.notDeep = () => w.of('work_not_deep').map((e) => [e.y, !!e.known]);
  return w;
}

// ── /home work ───────────────────────────────────────────────────────────────────────────────────────
test('chantier qu on sait en surface (site6 : y 96, le signet du four) : pas de /home work, il creuse d où il est', async () => {
  const w = world();
  w.pose(0.5, 96, 0.5); w.go(60, 70, 60);
  await w.run(goal('descend_y54'));
  assert.deepStrictEqual(w.sent, ['/sethome work']);
  assert.deepStrictEqual(w.notDeep(), [[96, true]]);
  assert.strictEqual(w.of('descend_via_home_work').length, 0);
  assert.strictEqual(w.sb._workSet, false);
  assert.deepStrictEqual(w.sb.dives, [70]);
});

test('chantier connu à y 12 : /home work, et il est en bas ; à y 30, /home work puis la descente de là', async () => {
  const w = world();
  w.pose(0.5, 12, 0.5); w.go(60, 70, 60);
  const r = await w.run(goal('descend_y54'));
  assert.deepStrictEqual([r.ok, r.viaHome, w.sent, w.sb.dives, w.sb._workSet], [true, true, ['/sethome work', '/home work'], [], true]);
  const v = world();
  v.pose(0.5, 30, 0.5); v.go(60, 70, 60);
  await v.run(goal('descend_y54'));
  assert.deepStrictEqual([v.sent[1], v.sb.dives, v.notDeep(), v.sb._workSet], ['/home work', [30], [], true]);
});

test('hauteur inconnue, ou notée ailleurs : /home work comme avant, et c est l atterrissage qui juge', async () => {
  const doubt = {
    'jamais notée': (sb) => { sb.memo = {}; },
    'pas de mémo': (sb) => { sb.memo = null; },
    'note sans hauteur': (sb) => { sb.memo.workDepth.y = null; },
    'notée à neuf blocs du chantier': (sb) => { sb.memo.workDepth.x += 9; },
    'chantier sans position': (sb) => { sb._workPos = null; },
  };
  for (const [why, change] of Object.entries(doubt)) {
    const w = world();
    w.pose(0.5, 96, 0.5); w.go(60, 70, 60); change(w.sb);
    await w.run(goal('descend_y54'));
    assert.deepStrictEqual([w.sent[1], w.notDeep(), w.sb.dives], ['/home work', [[96, false]], [96]], why);
  }
});

// `pick_recovery` repose le signet sans noter la hauteur : même colonne (il descend en puits), cent blocs plus bas.
test('signet reposé au fond depuis la note de surface : il y retourne', async () => {
  const w = world();
  w.pose(0.5, 96, 0.5);
  w.go(1.5, -30, 0.5); assert.ok(homewarp.bookmark(w.bot, 'work'));
  w.go(60, 70, 60);
  const r = await w.run(goal('descend_y54'));
  assert.deepStrictEqual([r.viaHome, w.sent[2], w.notDeep(), w.bot.entity.position.y], [true, '/home work', [], -30]);
});

test('déjà sous y 30, ou chantier dans un nid : le bloc ne s ouvre pas, le chantier de surface est gardé', async () => {
  for (const [y, nest] of [[20, null], [70, { why: 'death' }]]) {
    const w = world();
    w.pose(0.5, 96, 0.5); w.go(60, y, 60); w.sb.workNest = () => nest;
    await w.run(goal('descend_y54'));
    assert.deepStrictEqual([w.sent, w.notDeep(), w.sb.dives, w.sb._workSet], [['/sethome work'], [], [y], true]);
  }
});

// ── Plus de grotte en vue : la galerie de repli ──────────────────────────────────────────────────────
test('plus de grotte : la galerie se perce à sa hauteur, et le vrai branchMine ne la refuse plus de -51 à -45', async () => {
  for (const [y, targetY] of [[-45, -45], [-49, -49], [-51, -51], [-51.5, -52], [-52, -54], [-54, -54]]) {
    const w = world();
    w.go(0.5, y, 0.5);
    const r = await w.run(goal('diamond_caves'));
    assert.deepStrictEqual([w.sb.galleries, r.reason], [[targetY], 'no_pickaxe'], `y ${y} : la porte de profondeur est passée, il ne lui manque que la pioche`);
  }
  const high = world();
  high.go(0.5, -40, 0.5);
  assert.strictEqual((await high.run(goal('diamond_caves'))).reason, 'wrong_depth', 'plus haut : refusée comme avant, descend_y54 reprend la main');
  assert.deepStrictEqual(high.sb.galleries, [-54]);
});

// ── La pioche en pierre refaite quand le fer s'use (25/12) ───────────────────────────────────────────
test('elle se refait avant la descente et entre deux cibles de la chasse, jamais sur un jeton annulé', async () => {
  const w = world(), log = [], tok = w.sb.taskToken;
  const step = (name, r) => async () => { log.push(name); return r; };
  Object.assign(w.sb, { rebuildPickHere: async (where, o) => { log.push(o && o.calm ? `pioche(${where})` : where); return true; }, applyDescendHeading: step('cap'), descendDiagonal: step('descente', { ok: true, cancelled: true }),
    furnaceJobTick: step('four'), mineForgeTick: step('forge'), diamondCaveGoto: step('trajet', { reached: true }), caveHunt: async (b, d) => { await d.goTo({ x: 9, y: -50, z: 9 }); return { ok: true }; } });
  const done = async (name) => { await w.run(goal(name)); return log.splice(0).join(' '); };
  assert.strictEqual(await done('descend_y54'), 'pioche(descend) cap descente', 'avant le cap : poser la table tourne la tête');
  assert.strictEqual(await done('diamond_caves'), 'four forge pioche(cave_next) trajet');
  w.sb.mineForgeTick = async () => { log.push('forge'); tok.cancelled = true; };
  assert.strictEqual(await done('diamond_caves'), 'four forge trajet');
  tok.cancelled = false; w.pose(0.5, 30, 0.5); w.go(60, 70, 60);
  w.sb.sleep = async () => { tok.cancelled = true; };                 // annulé pendant le /home work qui précède la descente
  assert.strictEqual(await done('descend_y54'), 'cap descente');
});
