'use strict';
// REJOINDRE UN COÉQUIPIER AU FOND (25/12) : le câblage. Le vrai texte d'index.js dans un bac à sable vm, avec les vrais joinDeep, homewarp,
// claims, regroup, commandes et buts ; le serveur (qui répond ou non au /tpa) et l'escalier sont simulés, l'horloge avance avec eux.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const homewarp = require('./homewarp');
const joinDeep = require('./joinDeep');
const goals = require('./goals');
const { createClaims } = require('./claims');
const { isAllowed } = require('./commands');
const { wornIronCount } = require('./lumberjack');
const { deepWorkWarpPlan, deepWorkLanded } = require('./deepWork');
const { squadTarget } = require('./regroup');
const { parseTpRequest, isTrusted } = require('./trust');
const { isGiftForMe } = require('./handoff');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const find = (re) => (SRC.match(re) || [])[0];
const fnSrc = (name) => { const s = find(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(s, `function ${name} introuvable au niveau module`); return s; };
const varSrc = (name) => { const s = find(new RegExp(`^(?:let|const) ${name} = [^;]+;`, 'm')); assert.ok(s, `${name} introuvable au niveau module`); return s; };
const goal = (name) => goals.DIAMOND_CHAIN.concat(goals.IRON_CHAIN).find((g) => g.name === name);
const IRON = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const VARS = ['MATE_IN_MS', '_mateIn', '_joinRest', '_joinSkip', '_deepBeat', '_diaTaken', '_galleryCap', '_caveDiaNearCache', 'AIM_HOLD_MS'];
const FNS = ['_botXZ', '_noteWorkDepth', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', 'dropSurfaceWork', 'awaitWarp', 'mateArriving', 'runGoalSkill',
  'joinAvoid', 'deepMate', 'joinDeepStep', 'deepMateWatch', 'mateBelow', 'walkMateWatch', 'digOrJoin', 'deepBeatTick', 'diamondTaken', 'claimDiamond', 'awayFromMate', 'caveDiamondNearNow'];

/** NethBot1 en surface, équipé ; ses coéquipiers dans la présence ; un serveur qui répond au /tpa `tpa` ms après (null : jamais). */
function world(o = {}) {
  const sent = [], events = [], listeners = [];
  let coming = null, home = null;
  const place = (at) => { sb.bot.entity.position = at.clone(); listeners.slice().forEach((f) => f()); };
  const sb = {
    clock: 1_000_000, reads: 0, dives: [], memo: {}, world: { objective: { type: 'diamond' } }, args: {}, Math, Number, Object, Array, Map, Set, String, Promise,
    Date: { now: () => sb.clock }, mates: [{ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 }],   // sans `at` : vu il y a 5 s
    whitelist: [{ cmd: '/tpa' }, { cmd: '/home' }, { cmd: '/sethome' }], isAllowed, wornIronCount, joinDeep, homewarp, deepWorkWarpPlan, deepWorkLanded,
    HOME_WORK: 'work', NO_GIVE: true, IS_MAPPER: false, buildCtxInv: goals.buildCtxInv, galleryY: goals.galleryY,
    bot: { username: 'NethBot1', health: 20, food: 20, entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0 }, players: {}, blockAt: () => null,
      inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'bread', count: 4 }] },
      on: (ev, f) => { assert.strictEqual(ev, 'forcedMove'); listeners.push(f); }, removeListener: (ev, f) => { listeners.splice(listeners.indexOf(f), 1); },
      chat: (c) => {
        sent.push(c);
        if (c === '/sethome work') home = sb.bot.entity.position.clone();
        if (c === '/home work') coming = { at: sb.clock + 500, to: home };
        const m = /^\/tpa (\w+)$/.exec(c); const b = m && sb.mates.find((x) => x.name === m[1]);
        if (b && sb.tpa !== null) coming = { at: sb.clock + sb.tpa, to: new Vec3(b.x + 0.5, b.y, b.z + 0.5) };
      } },
    timers: [], setInterval: (fn, ms) => { const h = { fn, ms }; sb.timers.push(h); return h; }, clearInterval: (h) => { if (h) h.off = true; },
    tpa: 3000, presence: { list: () => { sb.reads++; return sb.mates.map((m) => ({ at: sb.clock - 5000, ...m })); } }, _teamClaims: null,
    emit: (e) => events.push(JSON.parse(JSON.stringify(e))), swallow: (c, e) => { throw e; }, stopMotion: () => sent.push('stop'),
    sleep: async (ms) => { sb.clock += ms; if (coming && sb.clock >= coming.at) { const c = coming; coming = null; place(c.to); } if (sb.onSleep) sb.onSleep(); },
    loadBaseState: () => sb.memo, saveBaseState: (st) => { sb.memo = st; }, _wornArmor: () => new Set(IRON), nestAt: () => null, _fledAt: null, FLED_CALM_MS: 60000, FLED_RADIUS: 16,
    taskToken: { cancelled: false }, _lifeGen: 1, _tpCancelledAt: 0, _workSet: false, _workPos: null, _workDrownTimes: [], _workStuckTimes: [], _stairDepth: 0, _drySteerTries: 3,
    _descendWaterFails: 0, _descendHeading: null, _diamondHuntBusy: false, _lastSquadAt: 0, _lastRegroupAt: 0, _beatNow: null,
    isInWater: () => false, workNest: () => null, DONOR_FUEL: new Set(), woodTripWanted: () => false, isNight: () => false, nightLockdownNow: () => false, foodPoints: () => 99, STOCK_POINTS: 12,
    boundedTask: async () => {}, withTimeout: async (p) => p, ensureTorches: async () => {}, applyDescendHeading: async () => {}, huntSawNoPrey: () => false, descentFoodGateCheck: () => true,
    _loadDeepWork: () => null, _recentDeathPositions: () => [], ironCaveWatch: () => () => false, rebuildPickHere: async () => false, DESCEND_POSITIONAL_RE: /drop_ahead/, onDropAhead: async () => { sb.dropped = true; },
    recordWorkStuck: (times) => { sb.stuck = true; return { times, abandon: false }; }, _forgetDeepWork: () => {},
    // L'escalier : une marche toutes les deux secondes, `stopWhen` relu avant chacune, comme skills/descendDiagonal.js.
    descendDiagonal: async (b, opts, tok) => {
      sb.dives.push(Math.round(b.entity.position.y));
      for (;;) {
        const p = b.entity.position;
        if (p.y <= opts.targetY) return { ok: true, reachedY: p.y };
        if (tok.cancelled) return { ok: true, reachedY: p.y, cancelled: true };
        let stop = false; try { stop = !!(opts.stopWhen && opts.stopWhen()); } catch (e) { /* comme le vrai : un prédicat qui lève = non */ }
        if (stop) return { ok: true, reachedY: p.y, stopped: true };
        if (sb.wall != null && p.y <= sb.wall) return { ok: false, reachedY: p.y, reason: 'drop_ahead' };
        sb.clock += 2000; b.entity.position = p.offset(0, -1, 0);
        if (sb.onStep) sb.onStep(Math.round(p.y) - 1);
      }
    },
    TORCH_EVERY: 12, branchSurvivalTick: async () => {}, caveHuntSkip: { keys: () => [] }, caveHuntStrikes: {}, caveNearSkipped: () => false,
    caveHunt: async (b, opts) => { sb.hunt = opts; return { ok: false, reason: 'no_cave_target' }; },
    branchMine: async (b, opts) => { sb.gallery = opts; return { ok: true }; },
    require: () => sb.ores,
  };
  Object.assign(sb, o);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + VARS.map(varSrc).concat(FNS.map(fnSrc)).join('\n'), sb);
  const w = { sb, sent, events, bot: sb.bot };
  w.run = (name) => { sb.g = goal(name); return vm.runInContext('runGoalSkill(g, 1)', sb); };
  w.eval = (code) => vm.runInContext(code, sb);
  w.go = (x, y, z) => { sb.bot.entity.position = new Vec3(x, y, z); };
  w.of = (type) => events.filter((e) => e.type === type).map(({ type: _, ...e }) => e);
  w.asked = () => sent.filter((c) => c.startsWith('/tpa'));
  return w;
}

// ── Avant de creuser ─────────────────────────────────────────────────────────────────────────────────
test('un coéquipier déjà au fond : /tpa, signet du chantier, et pas une marche de creusée', async () => {
  const w = world({ _descendWaterFails: 2, _workStuckTimes: [1], _descendHeading: { yaw: 1, at: 1 },
    _drownedRelocate: { x: 40, z: 0 }, _drownedSites: [], isDrownedNear: () => false, deathSpots: { isBanned: () => false }, tunnelAside: async () => true });
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.sb.dives], [true, -53, []]);
  assert.deepStrictEqual(w.sent, ['stop', '/tpa NethBot2', '/sethome work']);
  assert.deepStrictEqual(w.of('deep_join'), [{ to: 'NethBot2', y: 70, from_y: 70, when: 'before', mate_y: -53 }]);
  const [d] = w.of('deep_join_done');
  assert.deepStrictEqual([d.ok, d.why, d.y, d.took_ms >= 3000 && d.took_ms < 8000], [true, null, -53, true]);
  assert.deepStrictEqual([w.sb._workSet, { ...w.sb._workPos }, w.sb.memo.workDepth.y], [true, { x: 90.5, z: 40.5 }, -53], 'le chantier est ici');
  assert.deepStrictEqual([w.sb._descendWaterFails, w.sb._workStuckTimes.length, w.sb._descendHeading, w.sb._stairDepth], [0, 0, null, 0], 'les ratés de l autre lieu ne comptent plus');
  assert.ok(goal('descend_y54').met({ inv: {}, y: r.reachedY }), 'le planner passe tout de suite à la chasse');
  assert.ok(w.sb._lastSquadAt > 0 && w.sb._lastRegroupAt > 0, 'l équipe ne lance pas un second /tpa pendant celui-ci');
});

test('/home work valable : lui d abord, personne n est dérangé', async () => {
  const w = world();
  w.go(10.5, 12, 10.5); assert.ok(homewarp.bookmark(w.bot, 'work')); w.eval('_workSet = true; _workPos = _botXZ(); _noteWorkDepth();'); w.go(0.5, 70, 0.5);
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.viaHome, w.asked(), w.sb.dives], [true, [], []]);
});

test('sol refusé pour le signet (au-dessus du vide, dans l eau) : arrivé quand même, l ancien signet reste', async () => {
  const w = world({ isInWater: () => w.bot.entity.position.y < 0 });
  assert.deepStrictEqual([(await w.run('descend_y54')).ok, w.sent.includes('/sethome work'), w.sb._workSet], [true, false, false]);
});

test('serveur sans /tpa, sans présence, cartographe, personne au fond : la descente creusée, comme avant', async () => {
  for (const [why, o] of Object.entries({ no_tpa: { whitelist: [{ cmd: '/home' }] }, solo: { presence: null }, mapper: { IS_MAPPER: true }, no_mate: { mates: [] } })) {
    const w = world(o);
    const r = await w.run('descend_y54');
    assert.deepStrictEqual([r.ok, r.reachedY, w.sb.dives, w.asked(), w.of('deep_join')], [true, -54, [70], [], []], why);
    assert.deepStrictEqual(w.of('deep_join_skip').map((e) => e.why), why.startsWith('no_') ? [why] : [], why);
  }
});

test('présence illisible : la descente creusée, sans une question', async () => {
  const w = world({ swallow: () => {}, presence: { list: () => { throw new Error('verrou'); } } });
  assert.deepStrictEqual([(await w.run('descend_y54')).reachedY, w.sb.dives, w.asked()], [-54, [70], []]);
});

test('la descente vers le fer ne rejoint personne', async () => {
  const w = world();
  w.sb.g = { name: 'descend_y16', skill: 'descendDiagonal', args: { targetY: 16 } };
  await w.eval('runGoalSkill(g, 1)');
  assert.deepStrictEqual([w.asked(), w.sb.dives, w.sb.reads], [[], [70], 0]);
});

test('pas de réponse : 15 s au plus, puis il creuse ; pas redemandé au même avant une minute', async () => {
  const w = world({ tpa: null });
  const t0 = w.sb.clock; let start = null;
  const dig = w.sb.descendDiagonal;
  w.sb.descendDiagonal = async (b, o, t) => { start = w.sb.clock; w.sb.mates = []; return dig(b, o, t); };
  const mates = w.sb.mates;
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.asked(), w.sb.dives], [true, -54, ['/tpa NethBot2'], [70]]);
  assert.ok(start - t0 >= 15000 && start - t0 < 15400, `${start - t0} ms perdues`);
  assert.deepStrictEqual(w.of('deep_join_done').map((e) => [e.ok, e.why, e.y]), [[false, 'no_answer', 70]]);
  const again = async (ms) => { w.go(0.5, 70, 0.5); w.sb._workSet = false; w.sb.clock = start + ms; w.sb.mates = mates; await w.run('descend_y54'); return w.asked().length; };
  assert.deepStrictEqual([await again(59_000), await again(60_000)], [1, 2]);
});

test('refusé par le serveur : il creuse tout de suite', async () => {
  const w = world({ tpa: null, onSleep: () => { w.sb._tpCancelledAt = w.sb.clock; w.sb.mates = []; } });
  await w.run('descend_y54');
  assert.deepStrictEqual(w.of('deep_join_done').map((e) => [e.ok, e.why, e.took_ms]), [[false, 'refused', 300]]);
  assert.deepStrictEqual(w.sb.dives, [70]);
});

test('il était remonté entre-temps : pas un chantier, il creuse de là', async () => {
  const w = world();
  w.sb.onSleep = () => { w.sb.mates = []; };
  w.sb.mates[0].y = -53; const chat = w.bot.chat;
  w.bot.chat = (c) => { if (c.startsWith('/tpa')) w.sb.mates[0].y = 66; chat(c); };
  await w.run('descend_y54');
  assert.deepStrictEqual(w.of('deep_join_done').map((e) => [e.ok, e.why, e.y]), [[false, 'not_deep', 66]]);
  assert.deepStrictEqual([w.sb.dives, w.sent.filter((c) => c === '/sethome work').length], [[66], 1], 'un seul signet : celui du fond');
});

test('annulé ou mort pendant l attente : ni signet, ni marche au point de réapparition', async () => {
  const cut = world({ onSleep: () => { cut.sb.taskToken.cancelled = true; } });
  const r = await cut.run('descend_y54');
  assert.deepStrictEqual([r.cancelled, cut.sent.includes('/sethome work'), cut.bot.entity.position.y, cut.sb.stuck], [true, false, -53, undefined]);
  assert.deepStrictEqual(cut.of('deep_join_done').map((e) => e.why), ['cancelled']);
  const dead = world({ onSleep: () => { dead.sb._lifeGen = 2; } });
  assert.strictEqual((await dead.run('descend_y54')).stale, true);
  assert.deepStrictEqual([dead.sb.dives, dead.sent.includes('/sethome work')], [[], false]);
});

test('pas chez les monstres : un nid connu ; le lieu que je viens de fuir, le temps que ça se calme', async () => {
  const nest = world({ nestAt: (p) => (p.x === 90 && p.y === -53 ? { why: 'death' } : null) });
  await nest.run('descend_y54');
  assert.deepStrictEqual([nest.asked(), nest.of('deep_join_skip'), nest.sb.dives], [[], [{ why: 'avoid' }], [70]]);
  const fled = world({ _fledAt: { x: 90, y: -50, z: 50, at: 1_000_000 - 30_000 } });
  await fled.run('descend_y54');
  const [j] = fled.of('deep_join');
  assert.deepStrictEqual([fled.of('deep_join_skip'), j.when, j.y <= 55], [[{ why: 'avoid' }], 'during', true], 'trente secondes de marches plus tard');
});

test('un équipier que j ai accepté arrive chez moi : je ne pars pas sous son nez', async () => {
  const w = world({ mates: [{ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 }] });
  w.eval("_mateIn = { who: 'NethBot3', at: Date.now() }");
  await w.run('descend_y54');
  const [j] = w.of('deep_join');
  assert.deepStrictEqual([w.of('deep_join_skip'), j.when, j.y], [[{ why: 'mate_in' }], 'during', 64], 'au premier regard après ses dix secondes');
});

// ── La marche en surface d'avant l'escalier ──────────────────────────────────────────────────────────
// Après une descente ratée à cause de l'eau, un équipier déjà au fond : 75 et 147 s de marche (site9/NethBot1), 55 s (siteC13/NethBot3),
// 57 s (siteD18/NethBot3), quand son /tpa prend 1,5 s.
const MATE = { name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 };

/** Un puits noyé juste avant, une cellule sèche à 200 blocs ; un bloc par seconde, les minuteries tournent, un arrêt rejette le trajet (trueGoto.js). */
function surface({ wet = false, ...o } = {}) {
  const w = world({ mates: [], _descendWaterFails: 2, _drownedRelocate: { x: 40, z: 0 }, _drownedSites: [], isDrownedNear: () => false, deathSpots: { isBanned: () => false },
    tunnelAside: async () => { w.tunnels++; return false; }, driestCell: require('./ores').driestCell, pfGoals: { GoalNearXZ: class { constructor(x, z, r) { Object.assign(this, { x, z, r }); } } }, ...o });
  Object.assign(w, { walks: [], tunnels: 0 });
  w.bot._worldKey = 'w';
  w.bot._worldMemory = { worlds: { w: { ores: Array.from({ length: 12 }, (_, i) => ({ material: 'diamond_ore', x: 130 + i, y: -50, z: 10, wet })) } } };
  let halted; const stop = w.sb.stopMotion;
  w.sb.stopMotion = () => { halted = true; stop(); };
  w.bot.pathfinder = { goto: async (g) => {
    const walk = { x: g.x, z: g.z, s: 0 }; w.walks.push(walk);
    for (halted = false; !halted;) {
      await null;                                                  // comme le vrai : l'appelant a déjà sa promesse, donc sa minuterie
      const p = w.bot.entity.position, d = Math.hypot(g.x - p.x, g.z - p.z);
      if (d <= g.r) return;
      w.go(p.x + (g.x - p.x) / d, p.y, p.z + (g.z - p.z) / d); w.sb.clock += 1000; walk.s++;
      if (w.sb.onWalk) w.sb.onWalk(walk.s);
      w.sb.timers.forEach((h) => { if (!h.off) h.fn(); });
    }
    throw new Error('GoalChanged');
  } };
  return w;
}

test('eau ratée, un équipier déjà au fond : ni marche, ni galerie, ni essai compté ; son /tpa part tout de suite', async () => {
  const w = surface({ mates: [MATE], _drySteerTries: 0 });
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.walks, w.tunnels, w.of('dry_steer'), w.of('descend_relocate'), w.of('deep_join').length], [true, -53, [], 0, [], [], 1]);
  assert.deepStrictEqual([w.sb._drySteerTries, w.sb._drownedRelocate, w.sb.timers], [0, { x: 40, z: 0 }, []]);
});

test('il ne répond pas : l escalier, d où il est ; à la descente d après, la marche', async () => {
  const w = surface({ mates: [MATE], tpa: null, descendDiagonal: async () => ({ ok: false, reason: 'water_ahead', reachedY: 70 }) });
  await w.run('descend_y54');
  assert.deepStrictEqual([w.walks, w.asked().length, w.sb._descendWaterFails], [[], 1, 3], 'deux ratés, plus celui-ci');
  await w.run('descend_y54');
  assert.deepStrictEqual([w.asked().length, w.of('descend_relocate'), w.walks.length], [1, [{ x: 40, z: 0, fails: 3 }], 1], 'pas redemandé avant une minute');
});

test('personne au fond : les marches d avant, jusqu au bout ; rien à marcher, pas une lecture de plus', async () => {
  const dryOnly = { _drySteerTries: 0, _descendWaterFails: 0 };
  const [far, dry, wet] = [surface(), surface(dryOnly), surface({ ...dryOnly, wet: true })];
  for (const w of [far, dry, wet]) {
    const dig = w.sb.descendDiagonal;
    w.sb.descendDiagonal = (...a) => { w.looked = w.sb.reads; return dig(...a); };
    assert.strictEqual((await w.run('descend_y54')).reachedY, -54);
    assert.deepStrictEqual([w.asked(), w.of('deep_join_skip'), w.sb.timers.every((h) => h.off)], [[], [{ why: 'no_mate' }], true]);
  }
  assert.deepStrictEqual([far.of('descend_relocate'), far.sb._drownedRelocate, far.walks.length], [[{ x: 40, z: 0, fails: 2 }], null, 1]);
  assert.ok(far.walks[0].s > 30 && far.looked <= far.walks[0].s / 5 + 2, `${far.looked} lectures en ${far.walks[0].s} s`);
  assert.deepStrictEqual([dry.of('dry_steer').map((e) => [e.x, e.z, e.try]), dry.of('dry_steer_arrived').length, dry.sb._drySteerTries], [[[192, 64, 1]], 1, 3]);
  assert.deepStrictEqual([wet.walks, wet.sb._drySteerTries, wet.looked], [[], 3, 1], 'cellule mouillée : le seul regard est celui de la jonction');
});

test('un équipier arrive au fond pendant la marche : elle s arrête, et son /tpa suit', async () => {
  for (const [kind, o] of [['descend_relocate', {}], ['dry_steer', { _drySteerTries: 0 }]]) {
    const w = surface(o);
    w.sb.onWalk = (s) => { if (s === 10) w.sb.mates = [MATE]; };
    const r = await w.run('descend_y54');
    assert.deepStrictEqual([w.of(kind).length, r.ok, r.reachedY, w.sb.dives, w.of('deep_join').map((e) => e.when)], [1, true, -53, [], ['before']], kind);
    assert.ok(w.walks.length === 1 && w.walks[0].s >= 10 && w.walks[0].s <= 15, `${kind} : ${JSON.stringify(w.walks)}`);
    assert.deepStrictEqual(w.sb.timers.map((h) => [h.ms, h.off]), [[1000, true]], kind);
    if (kind === 'dry_steer') assert.deepStrictEqual([w.of('dry_steer_failed').map((e) => e.reason), w.sb._drySteerTries], [['mate'], 1], 'arrêtée pour lui, pas ratée');
  }
});

test('la minuterie de la marche est rendue quoi qu il arrive, et ne lève jamais', async () => {
  const noPath = surface(), cut = surface(), late = surface({ withTimeout: async (p, ms, stop) => { stop(); return { ok: false, reason: 'timeout' }; } }), gone = surface({ swallow: () => {} });
  noPath.sb.onWalk = () => { throw new Error('NoPath'); };
  cut.sb.onWalk = (s) => { if (s === 7) { cut.sb.taskToken.cancelled = true; cut.sb.stopMotion(); } };
  late.bot.pathfinder.goto = () => new Promise(() => {});          // le but est tenu par une fuite : le délai passe, le trajet reste en attente
  gone.sb.onWalk = () => {                                         // mort, pas encore réapparu
    const e = gone.bot.entity; gone.bot.entity = null;
    gone.sb.timers.forEach((h) => { gone.sb.clock += 5000; h.fn(); });
    gone.bot.entity = e;
  };
  for (const [why, w] of Object.entries({ noPath, cut, late, gone })) {
    await w.run('descend_y54');
    assert.deepStrictEqual([w.of('descend_relocate').length, w.sb.timers.map((h) => h.off)], [1, [true]], why);
  }
});

test('vers le fer, ou présence illisible : la marche d avant, sans une question', async () => {
  const iron = surface({ mates: [MATE] });
  iron.sb.g = { name: 'descend_y16', skill: 'descendDiagonal', args: { targetY: 16 } };
  await iron.eval('runGoalSkill(g, 1)');
  assert.deepStrictEqual([iron.walks.length, iron.sb.reads, iron.sb.timers, iron.asked()], [1, 0, [], []]);
  const blind = surface({ swallow: () => {}, presence: { list: () => { throw new Error('verrou'); } } });
  await blind.run('descend_y54');
  assert.deepStrictEqual([blind.walks.length, blind.walks[0].s > 30, blind.sb.dives, blind.asked()], [1, true, [70], []]);
});

// ── Pendant la descente ──────────────────────────────────────────────────────────────────────────────
test('un coéquipier arrive au fond pendant que je creuse : l escalier s arrête à la marche suivante, le /tpa prend la suite', async () => {
  const w = world({ mates: [{ name: 'NethBot2', role: 'worker', x: 90, y: 20, z: 40 }] });
  w.sb.onStep = (y) => { if (y === 40) w.sb.mates[0].y = -21; };
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.sb.dives], [true, -21, [70]]);
  const [j] = w.of('deep_join');
  assert.deepStrictEqual([j.when, j.from_y, j.mate_y], ['during', 70, -21]);
  assert.ok(j.y <= 40 && j.y >= 37, `coupé à y ${j.y}`);
  assert.deepStrictEqual(w.of('descend_iron_seen'), [], 'ce n est pas du fer');
  assert.deepStrictEqual([w.sent.filter((c) => c === '/sethome work').length, w.sb._workSet, w.sb.memo.workDepth.y], [1, true, -21], 'le chantier est ici, posé une fois');
  assert.deepStrictEqual([w.sb.stuck, w.sb.dropped, w.sb._descendWaterFails], [undefined, undefined, 0], 'ni échec, ni chantier à oublier');
});

test('coupé, puis sans réponse : l escalier reprend où il en était, et n est plus coupé que deux fois', async () => {
  const w = world({ tpa: null, mates: [] });
  w.sb.onStep = () => { w.sb.mates = ['NethBot2', 'NethBot3', 'NethBot4'].map((name) => ({ name, role: 'worker', x: 90, y: -53, z: 40 })); };
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.asked().length], [true, -54, 2]);
  assert.strictEqual(w.sb.dives.length, 3);
  assert.deepStrictEqual(w.of('deep_join').map((e) => e.y), w.sb.dives.slice(1), 'repris là où il s était arrêté');
  assert.deepStrictEqual([w.sb.stuck, w.sb._workSet], [undefined, true]);
});

test('coupé puis repris, l échec de l escalier garde sa raison', async () => {
  const w = world({ tpa: null, mates: [], wall: 0 });
  w.sb.onStep = () => { w.sb.mates = [{ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 }]; };
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reason, w.sb.dropped], [false, 'drop_ahead', true]);
});

test('la présence prend un verrou : une lecture par 5 s au plus, et plus aucune à 40 blocs du but', async () => {
  const w = world({ mates: [] });
  await w.run('descend_y54');
  const secs = (70 + 14) * 2;                                      // jusqu'à y -14, deux secondes la marche
  assert.ok(w.sb.reads > 10 && w.sb.reads <= secs / 5 + 1, `${w.sb.reads} lectures en ${secs} s`);
});

test('pioche refaite en chemin : la descente relancée est surveillée elle aussi', async () => {
  const w = world({ mates: [], rebuildPickHere: async () => true });
  const dig = w.sb.descendDiagonal; let n = 0;
  w.sb.descendDiagonal = async (b, o, t) => { if (!n++) return { ok: false, reason: 'no_pickaxe', reachedY: 70 }; w.sb.mates = [{ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 }]; return dig(b, o, t); };
  const r = await w.run('descend_y54');
  assert.deepStrictEqual([r.ok, r.reachedY, w.of('deep_join').map((e) => e.when), w.of('descend_iron_seen')], [true, -53, ['during'], []]);
  assert.strictEqual(w.sent.filter((c) => c === '/sethome work').length, 1);
});

test('la raison de ne pas rejoindre : dite quand elle change, à 30 s d écart au moins', () => {
  const w = world({ mates: [] });
  const look = (ms, mates) => { w.sb.clock += ms; w.sb.mates = mates.map((m) => ({ role: 'worker', name: 'NethBot2', x: 90, z: 40, y: -53, ...m })); w.eval('deepMate()'); };
  look(0, []); look(40_000, []); look(5000, [{ pinned: 'hurt' }]); look(10_000, []); look(20_000, [{ pinned: 'hurt' }]);
  assert.deepStrictEqual(w.of('deep_join_skip').map((e) => e.why), ['no_mate', 'pinned']);
  look(29_999, []); look(1, []);
  assert.deepStrictEqual(w.of('deep_join_skip').map((e) => e.why), ['no_mate', 'pinned', 'no_mate']);
});

// ── La présence, au passage du fond ──────────────────────────────────────────────────────────────────
test('passer sous y -20, ou quitter le fond : publié tout de suite, dix secondes d écart au moins', () => {
  const w = world(); const beats = [];
  w.sb._beatNow = () => beats.push([w.sb.clock, Math.round(w.bot.entity.position.y)]);
  const at = (s, y) => { w.sb.clock = 1_000_000 + s * 1000; w.go(0, y, 0); w.eval('deepBeatTick()'); };
  at(0, 70); at(20, -19); assert.deepStrictEqual(beats, []);
  at(21, -20); at(22, -40); assert.deepStrictEqual(beats.map((b) => b[1]), [-20]);
  at(23, 70); at(30, 70); assert.strictEqual(beats.length, 1, 'remonté deux secondes après : ça attend');
  at(31, 70); at(32, 70); assert.deepStrictEqual(beats.map((b) => b[1]), [-20, 70]);
  assert.match(SRC, /^setInterval\(deepBeatTick, 1000\);$/m, 'minuteur au niveau module');
});

test('présence pas encore branchée, ou en panne : le minuteur ne lève pas', () => {
  const w = world({ swallow: () => {} });
  w.eval('deepBeatTick()'); w.go(0, -40, 0); w.eval('deepBeatTick()');
  w.sb._beatNow = () => { throw new Error('disque plein'); };
  w.eval('deepBeatTick()');
  w.bot.entity = null; w.eval('deepBeatTick()');
});

// ── Deux robots dans la même grotte ──────────────────────────────────────────────────────────────────
function twoBots() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'joindeep-')), 'claims.json');
  const box = (username) => { const w = world(); w.bot.username = username; w.sb._teamClaims = createClaims(file, { username, now: () => w.sb.clock }); w.go(0, -53, 0); return w; };
  return [box('NethBot1'), box('NethBot2')];
}
const D = { x: 5, y: -53, z: 5 };

test('le diamant réservé par l un, et son filon à moins de 4 blocs, n est plus une cible pour l autre ; rendu, il l est', async () => {
  const [a, b] = twoBots();
  await a.run('diamond_caves'); await b.run('diamond_caves');       // les crochets sont ceux que runGoalSkill donne à la chasse
  const free = a.sb.hunt.claim(D);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(a.sb._teamClaims.file, 'utf8')).claims, { 'dia:5,-53,5': { by: 'NethBot1', at: a.sb.clock } });
  assert.deepStrictEqual([D, { x: 8, y: -53, z: 5 }, { x: 9, y: -53, z: 5 }].map((t) => b.sb.hunt.taken(t)), [true, true, false]);
  assert.strictEqual(a.sb.hunt.taken(D), false, 'la mienne');
  assert.strictEqual(b.sb.hunt.claim({ x: 6, y: -52, z: 5 }), null, 'même filon');
  assert.strictEqual(typeof a.sb.hunt.claim(D), 'function', 'déjà à moi (réservée pour un trajet) : je la garde');
  free(); b.sb.clock += 1001;
  assert.strictEqual(b.sb.hunt.taken(D), false);
});

test('entre deux lectures (une par seconde), l autre vient de la prendre : `claim` relit et rend null', async () => {
  const [a, b] = twoBots();
  await a.run('diamond_caves'); await b.run('diamond_caves');
  assert.strictEqual(b.sb.hunt.taken(D), false);
  a.sb.hunt.claim(D);
  assert.strictEqual(b.sb.hunt.taken(D), false, 'lu il y a moins d une seconde');
  assert.strictEqual(b.sb.hunt.claim(D), null);
  assert.strictEqual(b.sb.hunt.taken(D), true);
});

test('une approche de trois minutes puis le minage : la cible reste réservée tout du long, et la minuterie s arrête avec elle', async () => {
  const [a, b] = twoBots();
  await a.run('diamond_caves'); await b.run('diamond_caves');
  const free = a.sb.hunt.claim(D);
  for (let k = 0; k < 8; k++) { a.sb.clock += 30_000; b.sb.clock += 30_000; a.sb.timers.forEach((h) => { if (!h.off) h.fn(); }); }
  assert.deepStrictEqual([b.sb.hunt.taken(D), a.sb.timers.map((h) => h.ms)], [true, [30_000]]);
  free(); b.sb.clock += 1001;
  assert.deepStrictEqual([b.sb.hunt.taken(D), a.sb.timers[0].off], [false, true]);
  b.sb.hunt.claim(D);
  assert.strictEqual(a.sb.hunt.claim({ x: 6, y: -52, z: 5 }), null);
  assert.strictEqual(a.sb.timers[1].off, true, 'prise par l autre : rien à renouveler');
});

test('sans fichier de réservations, ou illisible : la chasse va où elle veut', async () => {
  const w = world(); w.go(0, -53, 0);
  await w.run('diamond_caves');
  assert.deepStrictEqual([w.sb.hunt.taken(D), typeof w.sb.hunt.claim(D)], [false, 'function']);
  w.sb.hunt.claim(D)();
  w.sb._teamClaims = createClaims('/nulle/part/claims.json', { username: 'NethBot1' });
  assert.deepStrictEqual([w.sb.hunt.taken(D), typeof w.sb.hunt.claim(D)], [false, 'function']);
});

// À y -30, un diamant en vue fait passer la descente ; réservé par l'autre, la chasse le saute et la galerie se refuse à cette hauteur.
test('le seul diamant en vue est celui de l autre : la descente reprend, la chasse ne tourne pas à vide', async () => {
  const [a, b] = twoBots();
  const ores = { scanExposedOres: () => [D], isWaterAdjacent: () => false, nextOreTarget: () => null };
  a.sb.ores = b.sb.ores = ores; b.go(0, -30, 0);
  assert.strictEqual(b.eval('caveDiamondNearNow()'), true);
  a.eval('claimDiamond')(D); b.sb.clock += 1001;
  await b.run('diamond_caves');
  assert.strictEqual(b.eval('caveDiamondNearNow()'), false, 'la chasse n a rien trouvé : sans attendre les 20 s de mémoire');
  b.sb.clock += 20_001;
  assert.strictEqual(b.eval('caveDiamondNearNow()'), false, 'réservé');
  b.sb.ores = { ...ores, scanExposedOres: () => [], nextOreTarget: () => D }; b.bot._worldMemory = {}; b.sb.clock += 20_001;
  assert.strictEqual(b.eval('caveDiamondNearNow()'), false, 'connu par la carte : pareil');
  b.sb.clock += 80_000;
  assert.strictEqual(b.eval('caveDiamondNearNow()'), true, 'la réservation s est éteinte');
});

// ── La galerie de repli ──────────────────────────────────────────────────────────────────────────────
test('à côté d un coéquipier, une galerie neuve lui tourne le dos ; seul ou loin, le cap du regard', () => {
  const w = world(); w.go(0.5, -53, 0.5); const cap = () => JSON.stringify(w.eval('awayFromMate()'));
  w.bot.players = { NethBot1: { entity: w.bot.entity }, NethBot2: { entity: { position: new Vec3(8, -53, 2), yaw: 0 } }, Passant: { entity: { position: new Vec3(0, -53, -3), yaw: 0 } } };
  assert.strictEqual(cap(), '{"dx":-1,"dz":0}');
  for (const change of [() => { w.bot.players.NethBot2.entity.position = new Vec3(30, -53, 2); }, () => { w.bot.players = {}; }, () => { w.sb.presence = null; }]) { change(); assert.strictEqual(cap(), 'null'); }
});

test('arrivé chez lui par /tpa : le cap de la galerie d avant est oublié', async () => {
  const w = world(); w.eval('_galleryCap = { dx: 1, dz: 0 }');
  await w.run('descend_y54');
  assert.strictEqual(w.eval('_galleryCap'), null);
});

// ── Rien ne le rappelle, et celui qui l'accueille continue ───────────────────────────────────────────
test('arrivé au fond : ni la zone de la base, ni la squad ne le tirent en surface', () => {
  assert.match(SRC, /if \(p\.y <= -16 \|\| diamondFreeNow\(\)\) return;/, 'rappel de zone');
  const goals3 = [null, { name: 'diamond_caves', skill: 'caveHunt' }, { name: 'descend_y54', skill: 'descendDiagonal' }];
  for (const [y, why] of [[70, []], [-50, ['underground']]]) {      // un chef en surface, puis un autre mineur au fond, à 560 blocs
    const skips = [], chief = { name: 'NethBot3', role: 'worker', x: 400, z: 400, y, ironZone: 9, at: 1000 };
    for (const g of goals3) assert.strictEqual(squadTarget({ self: { x: 0, z: 0, y: -53, ironZone: 0 }, selfName: 'NethBot1', mates: [chief], armorComplete: false, busy: false, now: 1000, lastAt: 0, goal: g, onSkip: (w) => skips.push(w) }), null);
    assert.deepStrictEqual([...new Set(skips)], why);
  }
});

test('celui qui est au fond accepte et continue : /tpaccept, rien d arrêté, rien de donné', () => {
  const i = SRC.indexOf('  const tpWho = parseTpRequest(msg);'), j = SRC.indexOf('  if (policy.trade) {', i);
  assert.ok(i > 0 && j > i);
  const said = [], stop = (what) => () => { throw new Error(what); };
  const sb = { parseTpRequest, isTrusted, isAllowed, isGiftForMe, policy: { trusted: ['Massii'], group_bots: ['NethBot1', 'NethBot2'] }, whitelist: [{ cmd: '/tpaccept' }], Date, _mateIn: null,
    bot: { username: 'NethBot2', chat: (c) => said.push(c) }, emit: () => {}, swallow: stop('swallow'), stopMotion: stop('arrêté'), taskCtl: { cancel: stop('annulé') },
    _teamClaims: { peek: () => null }, receiveGiftFrom: stop('don'), receiveFoodFrom: stop('repas') };
  vm.createContext(sb);
  vm.runInContext(`'use strict';\nfunction onTp(msg) {\n${SRC.slice(i, j)}\n}`, sb);
  sb.onTp('NethBot1 has requested to teleport to you.');
  assert.deepStrictEqual([said, sb._mateIn.who], [['/tpaccept'], 'NethBot1']);
});
