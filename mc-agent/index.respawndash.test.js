'use strict';
// CÂBLAGE de la course de réapparition (respawnDash.js) — carteC12/NethBot2, 12,53 à 13,75 : huit morts en 70 s contre UN zombie.
// Les vraies fonctions d'index.js dans un bac à sable, avec le vrai verrou de but et le vrai calcul de chemin ; le monstre et
// le bot avancent d'un pas à chaque tick de 50 ms.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const respawnDash = require('./respawnDash');
const respawnCamp = require('./respawnCamp');
const respawnEscape = require('./respawnEscape');
const deathLoot = require('./deathLoot');
const GH = require('./goalHold');
const { RANGED } = require('./reflexes');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const T0 = 1_700_000_000_000;
const Y = 70;
const DIRT = 1; const STONE = 2;

/** Plaine à y 70 ; `walls` = cases pleines de 4 de haut, `ghost` = murs que seul le serveur connaît (le bot y cale). */
function world({ mobs = [], worn = 0, hp = 20, walls = [], ghost = [], deaths = [], debt = null, boot = true, sees = () => true } = {}) {
  const key = (x, z) => x + ',' + z;
  const solid = new Set(walls.map(([x, z]) => key(x, z)));
  const hidden = new Set(ghost.map(([x, z]) => key(x, z)));
  const w = { t: T0, events: [], keys: {}, yaw: 0, pvpStops: 0, digStops: 0, memo: null, debt, mobs };
  const pf = { goal: null, setGoal(g) { this.goal = g; } };
  const bot = {
    health: hp, username: 'NethBot2',
    entity: { position: { x: 0.5, y: Y, z: 0.5 } },
    get entities() { return Object.fromEntries(w.mobs.map((m, i) => [i + 1, m])); },
    registry: { blocksByStateId: { 0: { name: 'air', boundingBox: 'empty' }, [DIRT]: { name: 'dirt', boundingBox: 'block' }, [STONE]: { name: 'stone', boundingBox: 'block' } } },
    world: { getColumn: (cx, cz) => ({ getBlockStateId: (p) => {
      const x = cx * 16 + p.x; const z = cz * 16 + p.z;
      return p.y < Y ? DIRT : (solid.has(key(x, z)) && p.y < Y + 4 ? STONE : 0);
    } }) },
    pathfinder: pf,
    pvp: { target: null, stop() { w.pvpStops++; this.target = null; } },
    stopDigging() { w.digStops++; },
    setControlState(k, v) { w.keys[k] = v; },
    look(yaw) { w.yaw = yaw; },
  };
  const sb = {
    w, bot, bootDone: boot, Math, Number, Object, Infinity,
    Date: { now: () => w.t }, emit: (e) => w.events.push(e), swallow: (c, e) => { throw e; },
    respawnDash, respawnCamp, respawnEscape, deathLoot, RANGED,
    clientLoaded: { placed: () => w.placed !== false }, Promise, holdGoal: GH.hold, holdSetGoal: GH.holdSetGoal, releaseGoalHold: GH.release, _creeperHold: GH.createHoldState(),
    _isFoe: (e) => e.name !== 'cow', canSeeEntityNow: (e) => sees(e), isInWater: () => false,
    _wornArmor: () => new Set(['a', 'b', 'c', 'd'].slice(0, worn)), SPAWN_DANGER_MIN_WORN: 2,
    _lifeGen: 2, _escapeGen: 0, _escaping: false, _shelterInFlight: null, _meleePillar: null, _lavaExit: null, _creeperFlee: null,
    _witchFlee: null, _crowd: null, _witchFightUntil: 0, _skelRushBusy: false, skeletonRushYield() {}, duelRelease() { w.duelReleased = true; },
    held: false, _shelterTok: null, _stillBusy: false, _tpCount: 4, loadBaseState: () => w.memo, _recentDeathPositions: () => deaths,
    _agedDebt: (d) => d, loadDeathDebt: () => w.debt, persistDeathDebt: (d) => { w.debt = d; }, settleDeathDebt: (r) => { w.debt = null; w.settled = r; }, _lootItemsNow: () => [],
  };
  sb.lifeStale = (g) => g != null && g !== sb._lifeGen;
  sb.shelterHoldNow = () => sb.held;
  GH.installGoalHold(pf, sb._creeperHold, () => w.t);
  vm.createContext(sb);
  for (const c of ['SPAWN_SENSE_MS', 'DASH_TICK_MS', 'DASH_LOOK_MS', 'DASH_REPLAN_MS', 'DASH_STUCKS', 'DASH_WARP_HP']) run(sb, constSrc(c));
  for (const l of ['_respawnDash', '_dashWatch', '_dashLast']) run(sb, letSrc(l));
  for (const f of ['escapeMaster', 'abortShelterOnDeath', 'dashWatchOpen', 'dashThreatsNow', 'dashPlan', 'dashLeg', 'dashSteerTick', 'dashCampNow', 'dashStart', 'dashEnd', 'respawnDashTick', 'respawnDashSettled', 'dashJoin', 'deferDeathLoot']) run(sb, fnSrc(f));
  /** 50 ms : le bot suit ses touches (5,6 blocs/s), les monstres le bot (2,3), puis le tick. */
  w.step = () => {
    w.t += 50;
    const p = bot.entity.position;
    sb.dashSteerTick();
    if (w.keys.forward) {
      const nx = p.x - Math.sin(w.yaw) * 0.28; const nz = p.z - Math.cos(w.yaw) * 0.28;
      const c = key(Math.floor(nx), Math.floor(nz));
      bot.entity.isCollidedHorizontally = hidden.has(c) || solid.has(c);
      if (!bot.entity.isCollidedHorizontally) { p.x = nx; p.z = nz; }
    }
    for (const m of w.mobs) {
      if (m.still) continue;
      const dx = p.x - m.position.x; const dz = p.z - m.position.z; const n = Math.hypot(dx, dz) || 1;
      m.position.x += dx / n * Math.min(n, 0.115); m.position.z += dz / n * Math.min(n, 0.115);
      if (n < 1.4 && w.t - (m.hitAt || 0) >= 1000) { m.hitAt = w.t; bot.health -= 7.5; w.hits = (w.hits || 0) + 1; }
    }
    sb.respawnDashTick();
  };
  sb.sleep = async (ms) => { for (let i = 0; i < ms; i += 50) w.step(); };
  w.ev = (type, act) => w.events.find((e) => e.type === type && (!act || e.act === act));
  w.get = (name) => run(sb, name);
  return { w, sb, bot };
}
const mob = (x, z, still = false) => ({ name: 'zombie', still, position: { x: x + 0.5, y: Y, z: z + 0.5 } });

test('un zombie collé, bot nu : la course part au premier tick, et elle est seule maîtresse des jambes', () => {
  const { w, sb, bot } = world({ mobs: [mob(1, 0)] });
  bot.pvp.target = w.mobs[0];
  bot.targetDigBlock = {};
  sb.dashWatchOpen();
  sb.respawnDashTick();
  assert.ok(w.ev('respawn_dash', 'run'), JSON.stringify(w.events));
  assert.strictEqual(sb.escapeMaster(), 'respawn');
  assert.strictEqual(sb._creeperHold.owner, 'respawn');
  assert.strictEqual(sb._escaping, true);
  assert.deepStrictEqual([w.pvpStops, w.digStops, w.duelReleased], [1, 1, true]);
  sb.dashSteerTick();
  assert.deepStrictEqual([w.keys.forward, w.keys.sprint, w.keys.back], [true, true, false]);
  assert.ok(-Math.sin(w.yaw) < 0, 'dos au zombie : cap ' + w.yaw);
  bot.pathfinder.setGoal({ x: 1, y: Y, z: 0 });
  assert.strictEqual(bot.pathfinder.goal, null, 'butin, abri, planner : aucun ne prend le but');
});

test('jusqu au calme : 20 blocs au moins, plus personne à 12, pas un coup reçu', async () => {
  const { w, sb, bot } = world({ mobs: [mob(2, 0)] });
  sb.dashWatchOpen();
  const r = await sb.respawnDashSettled();
  assert.deepStrictEqual([r.why, r.clear, r.camp], ['calm', true, null]);
  assert.ok(r.dist >= 20, 'dist ' + r.dist);
  const p = bot.entity.position;
  assert.ok(Math.hypot(p.x - w.mobs[0].position.x, p.z - w.mobs[0].position.z) > 12);
  assert.strictEqual(w.hits || 0, 0);
  assert.strictEqual(sb.escapeMaster(), null);
  assert.strictEqual(sb._escaping, false);
  assert.strictEqual(sb._creeperHold.owner, null);
  assert.deepStrictEqual([w.keys.forward, w.keys.sprint, w.keys.jump], [false, false, false], 'touches rendues');
  const done = w.ev('respawn_dash_done');
  assert.ok(done.took_ms < 9000 && done.hp === 20, JSON.stringify(done));
});

test('personne, monstre caché, bot en armure, abri en cours : pas de course, et l attente reste courte', async () => {
  const quiet = [world(), world({ mobs: [mob(7, 0, true)], sees: () => false }), world({ mobs: [mob(1, 0, true)], worn: 3 }), world({ mobs: [mob(20, 0, true)] })];
  for (const { w, sb } of quiet) {
    sb.dashWatchOpen();
    assert.strictEqual(await sb.respawnDashSettled(), null);
    assert.ok(w.t - T0 <= 900, 'attente ' + (w.t - T0));
    assert.strictEqual(w.events.length, 0, JSON.stringify(w.events));
  }
  const { w, sb } = world({ mobs: [mob(1, 0)] });
  sb._shelterInFlight = {};
  sb.held = true;                                        // dans sa case : on y reste
  sb.dashWatchOpen();
  sb.respawnDashTick();
  assert.strictEqual(w.events.length, 0);
});

test('banc du 23/12 : un trou a peine commence par le planner de la vie d avant ne retient pas la course ; sans chemin, il continue', () => {
  const { w, sb } = world({ mobs: [mob(2, 0)] });
  const tok = { cancelled: false };
  Object.assign(sb, { _shelterInFlight: {}, _shelterTok: tok });
  sb.dashWatchOpen();
  sb.respawnDashTick();
  assert.ok(w.ev('respawn_dash', 'run'), JSON.stringify(w.events));
  assert.deepStrictEqual([tok.cancelled, sb._shelterInFlight, sb._shelterTok], [true, null, null]);
  assert.ok(w.get('_respawnDash.dest.x') < 0);

  const ring = [];
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (Math.max(Math.abs(x), Math.abs(z)) === 2) ring.push([x, z]);
  const c = world({ mobs: [mob(1, 0)], walls: ring });
  const t2 = { cancelled: false };
  Object.assign(c.sb, { _shelterInFlight: {}, _shelterTok: t2 });
  c.bot.targetDigBlock = {};
  c.sb.dashWatchOpen();
  c.sb.respawnDashTick();
  assert.deepStrictEqual([t2.cancelled, c.w.digStops, c.w.pvpStops], [false, 0, 0], 'enferme : personne n est derange');
  const h = world({ mobs: [mob(2, 0)], hp: 5 });
  Object.assign(h.sb, { _shelterInFlight: {}, _shelterTok: { cancelled: false } });
  h.sb.dashWatchOpen('warp');
  h.sb.respawnDashTick();
  assert.strictEqual(h.w.events.length, 0, 'rentre blesse : l abri commence reste le bon choix');
});

test('première connexion : la course attend que le pathfinder soit réglé, la veille aussi', () => {
  const { w, sb } = world({ mobs: [mob(6, 0, true)], boot: false });
  sb.dashWatchOpen();
  for (let i = 0; i < 200; i++) { w.t += 50; sb.respawnDashTick(); }
  assert.strictEqual(w.events.length, 0);
  sb.bootDone = true;
  sb.respawnDashTick();
  assert.ok(w.ev('respawn_dash', 'run'));
});

test('deux morts ici dans les dix minutes : 48 blocs, et le camp est rendu à la suite de la vie', async () => {
  const dead = (s) => ({ x: 2, z: 1, y: Y, at: T0 - s * 1000 });
  const { sb } = world({ mobs: [mob(1, 0)], deaths: [dead(8), dead(4)] });
  sb.dashWatchOpen();
  const r = await sb.respawnDashSettled();
  assert.strictEqual(r.clear, true);
  assert.ok(r.dist >= 48, 'dist ' + r.dist);
  assert.ok(r.camp && Math.hypot(r.camp.x, r.camp.z) < 4, JSON.stringify(r.camp));
});

test('la lave prend la main : la course s efface sans relâcher le verrou de l autre', () => {
  const { w, sb } = world({ mobs: [mob(1, 0)] });
  sb.dashWatchOpen();
  sb.respawnDashTick();
  sb._creeperHold.owner = 'lava';
  w.t += 50;
  sb.respawnDashTick();
  assert.strictEqual(w.ev('respawn_dash_done').why, 'preempted');
  assert.strictEqual(sb._creeperHold.owner, 'lava');
  assert.strictEqual(sb.escapeMaster(), null);
});

test('téléporté en pleine course (/home) : elle s arrête, et la veille reprend à l arrivée', () => {
  const { w, sb, bot } = world({ mobs: [mob(1, 0, true)], hp: 5 });
  sb.dashWatchOpen('warp');
  sb.respawnDashTick();
  Object.assign(bot.entity.position, { x: 100.5, z: 100.5 });
  w.mobs = [mob(103, 100, true)];
  for (let i = 0; i < 3; i++) { w.t += 50; sb.respawnDashTick(); }
  assert.strictEqual(w.ev('respawn_dash_done').why, 'warped');
  assert.strictEqual(w.events.filter((e) => e.type === 'respawn_dash' && e.act === 'run').length, 2, 'un zombie là aussi : il court');
  assert.ok(w.get('_respawnDash.dest.x') < 100);
});

test('mort en courant : bilan « died », et la vie suivante ne lit pas le bilan de celle-ci', async () => {
  const { w, sb, bot } = world({ mobs: [mob(1, 0)] });
  sb.dashWatchOpen();
  sb.respawnDashTick();
  bot.health = 0;
  w.t += 50;
  sb.respawnDashTick();
  assert.strictEqual(w.ev('respawn_dash_done').why, 'died');
  assert.strictEqual(sb._creeperHold.owner, null);
  sb._lifeGen = 4; bot.health = 20; w.mobs = [];
  sb.dashWatchOpen();
  assert.strictEqual(await sb.respawnDashSettled(), null);
});

test('calé contre ce qu il ne voit pas : il change de chemin, puis rend la main ; calé, il a le droit de frapper', () => {
  const ring = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) if (Math.max(Math.abs(x), Math.abs(z)) === 3) ring.push([x, z]);
  const { w, sb } = world({ mobs: [mob(6, 0, true)], ghost: ring });
  sb.dashWatchOpen();
  let stalled = false;
  for (let i = 0; i < 200 && !w.ev('respawn_dash_done'); i++) { w.step(); if (w.get('_respawnDash && _respawnDash.stalled')) stalled = true; }
  const done = w.ev('respawn_dash_done');
  assert.strictEqual(done.why, 'stuck');
  assert.strictEqual(done.stucks, 3);
  assert.ok(done.took_ms < 6000, 'rendu en ' + done.took_ms);
  assert.ok(stalled);
});

test('enfermé : « aucun chemin » une fois, et la main est rendue tout de suite', async () => {
  const box = [];
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (Math.max(Math.abs(x), Math.abs(z)) === 2) box.push([x, z]);
  const { w, sb, bot } = world({ mobs: [mob(1, 0)], walls: box });
  sb.dashWatchOpen();
  const r = await sb.respawnDashSettled();
  assert.deepStrictEqual([r.why, r.clear], ['no_way', false]);
  assert.strictEqual(w.events.filter((e) => e.type === 'respawn_dash').length, 1);
  assert.strictEqual(sb._creeperHold.owner, null);
  assert.strictEqual(bot.pathfinder.goal, null);
});

test('la position de la nouvelle vie n est pas encore là : pas de course depuis la place du mort', () => {
  const { w, sb } = world({ mobs: [mob(1, 0, true)] });
  w.placed = false;
  sb.dashWatchOpen();
  for (let i = 0; i < 6; i++) { w.t += 50; sb.respawnDashTick(); }
  assert.strictEqual(w.events.length, 0);
  w.placed = true;
  sb.respawnDashTick();
  assert.ok(w.ev('respawn_dash', 'run'));
});

test('repoussé loin du chemin : une autre jambe, d où il est', () => {
  const { w, sb, bot } = world({ mobs: [mob(1, 0, true)] });
  sb.dashWatchOpen();
  for (let i = 0; i < 12; i++) w.step();
  bot.entity.position.z += 4;
  for (let i = 0; i < 3; i++) w.step();
  assert.strictEqual(w.get('_respawnDash.legs'), 2);
});

test('le sol n est pas encore reçu : il réessaie en silence, et part dès qu il le voit', () => {
  const { w, sb, bot } = world({ mobs: [mob(4, 0, true)] });
  const real = bot.world.getColumn;
  bot.world.getColumn = () => null;
  sb.dashWatchOpen();
  for (let i = 0; i < 10; i++) { w.t += 50; sb.respawnDashTick(); }
  assert.strictEqual(w.events.length, 0, JSON.stringify(w.events));
  bot.world.getColumn = real;
  for (let i = 0; i < 4; i++) { w.t += 50; sb.respawnDashTick(); }
  assert.ok(w.ev('respawn_dash', 'run'));
});

test('/home de secours à 1,9 PV avec un zombie à la maison : il court ; à 15 PV, c est un combat ordinaire', () => {
  const low = world({ mobs: [mob(3, 0)], hp: 1.9, worn: 3 });
  low.sb.dashWatchOpen('warp');
  low.sb.respawnDashTick();
  assert.strictEqual(low.w.ev('respawn_dash', 'run').why, 'warp');
  const fit = world({ mobs: [mob(3, 0)], hp: 15 });
  fit.sb.dashWatchOpen('warp');
  fit.sb.respawnDashTick();
  assert.strictEqual(fit.w.events.length, 0);
});

test('butin gardé : ni voyage compté, ni oubli ; il attend 45 s, et la nuit le dernier moment', () => {
  const debt = { x: 1, y: Y, z: 1, at: T0 - 5000, exact: true, value: 20.5, mobs: ['zombie'], tries: 0, tp0: 3 };
  const { w, sb } = world({ debt });
  assert.strictEqual(sb.deferDeathLoot('camped'), true);
  assert.deepStrictEqual([w.debt.held, w.debt.tries, w.debt.tp0], [true, 0, 3], 'le compte des téléports reste celui de la mort');
  assert.strictEqual(w.ev('death_loot').phase, 'held');
  const plan = (s, night) => deathLoot.planRetry({ debt: w.debt, now: T0 + s * 1000, night, hp: 20 });
  assert.strictEqual(plan(10, false).reason, 'cooling');
  assert.strictEqual(plan(50, false).go, true);
  assert.strictEqual(plan(50, true).reason, 'night');
  assert.strictEqual(plan(210, true).reason, 'last_call');
  const other = world({ debt: Object.assign({}, debt, { tp0: 9 }) });
  other.sb.deferDeathLoot('camped');
  assert.strictEqual(other.w.debt.tp0, 4, 'noté par le programme d avant : le compte est reparti de zéro');
  const kept = world({ debt });
  kept.sb._lootItemsNow = () => [{ name: 'iron_ingot', count: 30 }];
  assert.strictEqual(kept.sb.deferDeathLoot('camped'), false);
  assert.strictEqual(kept.w.settled, 'kept_inventory');
});

// ── la garde d'une vie finie s'arrête à la mort (12,603 : l'ancienne vie creusait encore dans les jambes de la nouvelle) ──
function guardGlue({ dieAt }) {
  const sb = {
    events: [], calls: [], t: T0, _lifeGen: 2, Math, Object, Number, Promise,
    emit(e) { sb.events.push(e); }, Date: { now: () => sb.t },
    bot: { health: 20, entity: { position: { x: 0, y: Y, z: 0 } }, time: { timeOfDay: 18000 } },
    _shelterInFlight: null, _shelterTok: null, _shelterStartedAt: 0, lastShelterT: 0, _stillBusy: false, _meleePillar: null, _respawnFlee: null, THREAT_HIDE_MAX_MS: 90000, HIDE_CLOSE_EXTRA_MS: 15000,
    spawnDangerNow: () => ({ mob: 'zombie', dist: 2 }), meleePillarPlanNow: () => ({ act: 'none' }), isNight: () => true,
    respawnFleePlan: () => ({ dest: { x: -20, z: 0 }, hostiles: 1, dist: 2 }), respawnThreatsNow: () => [], fleeStuck: () => false,
    RESPAWN_FLEE_LEGS: 2, RESPAWN_FLEE_LEG_MS: 3000, RESPAWN_STUCK_MS: 600,
    holdGoal: GH.hold, holdSetGoal: GH.holdSetGoal, releaseGoalHold: GH.release, _creeperHold: GH.createHoldState(),
    pfGoals: { GoalNearXZ: function () {} }, stopMotion() {}, taskCtl: { cancel() {} }, _wornArmor: () => new Set(), hostilesNearNow: () => 1,
    dawnExitThreatsNow: () => null, exitAwayFromThreats() {}, nightLockdownNow: () => true, withTimeout: (p) => p,
    shelterUntilDawn: async () => { sb.calls.push('dig'); return { ok: true }; }, respawnCampRescue: async () => null, senseSpawnDanger: async () => ({ mob: 'zombie', dist: 2 }),
    spawnGuardPlan: () => ({ act: 'hide', reason: 'hostile_near' }), _escapeOnSpawn: false, escapeDeathCamp: async () => { sb.calls.push('escape'); return null; },
  };
  sb.lifeStale = (g) => g !== sb._lifeGen;
  sb.bot.pathfinder = { setGoal() { sb.calls.push('run'); } };
  sb.sleep = async (ms) => { sb.t += ms; if (sb.t - T0 >= dieAt) sb._lifeGen = 4; };
  vm.createContext(sb);
  for (const f of ['fleeBeforeHide', 'hideFromThreat', 'guardSpawn']) run(sb, fnSrc(f));
  return sb;
}

test('mort pendant la fuite d avant-abri : l ancienne vie ne creuse plus, ne court plus, ne dit plus rien', async () => {
  const dead = guardGlue({ dieAt: 600 });
  await dead.guardSpawn();
  assert.deepStrictEqual(dead.calls, ['run']);
  assert.deepStrictEqual(dead.events.map((e) => e.type), ['spawn_guard', 'respawn_flee']);
  const alive = guardGlue({ dieAt: Infinity });
  await alive.guardSpawn();
  assert.ok(alive.calls.includes('dig'), 'vivant : comme avant');
});

test('l ordre de la nouvelle vie : la course, puis la terre ferme, le butin, la garde', () => {
  const s = fnSrc('onSpawn');
  const i = (t) => { const k = s.indexOf(t); assert.ok(k > 0, t); return k; };
  assert.ok(i('await respawnDashSettled()') < i('await landFirstAtSpawn()'));
  assert.ok(i('await respawnDashSettled()') < i('await recoverDeathLoot()'));
  assert.ok(i('await recoverDeathLoot()') < i('await guardSpawn()'));
  assert.match(s, /base_return_skipped', reason: 'respawn_dash'/);
  assert.match(s, /'attack', 'strikeInPlace', 'onPanic', 'onCover', 'onSkeleton', 'onDefensive', 'onRanged'/);
  assert.match(SRC, /^setInterval\(respawnDashTick, DASH_TICK_MS\);\nbot\.on\('physicsTick', dashSteerTick\);/m);
  assert.match(SRC, /^bot\.on\('spawn', \(\) => \{\n {2}_lifeGen\+\+;[^\n]*\n[^\n]*\n[^\n]* dashWatchOpen\(\);/m);
  assert.match(SRC, /^bot\.on\('death', \(\) => \{\n[^\n]*\n[^\n]*\n[^\n]*_respawnDash\) dashEnd\('died', Date\.now\(\)\);/m);
});

test('butin repris sur son chantier, aucune base posée : il la pose là ou s en passe, il ne quitte pas sa mine', async () => {
  const s = fnSrc('onSpawn'); const i = s.indexOf("if (act === 'return' && _campRescued)"); const j = s.indexOf('await establishBase(', i); const k = s.indexOf('\n', j);
  assert.ok(i > 0 && j > i);
  const go = async (_loot) => {
    const out = []; const sb = { act: 'establish', _loot, _campRescued: false, _dash: null, emit: () => {}, establishBase: async (o) => { out.push(o.still); } };
    await vm.runInNewContext(`(async () => { ${s.slice(i, k)}\n } })()`, sb); return out;
  };
  assert.deepStrictEqual([await go({ ok: true }), await go({ ok: false }), await go(null)], [[true], [false], [false]]);
  assert.match(fnSrc('establishBase'), /const plans = opts\.still \? \[\] : \[\n/, 'sans trajet : la suite de la fonction juge l endroit où il est');
});

test('ceux qui prenaient les jambes ou la main se taisent pendant la course', () => {
  assert.match(fnSrc('duelBusy'), /!!_respawnDash/);
  assert.match(fnSrc('auraTick'), /_respawnDash && !_respawnDash\.stalled\) return;/);
  assert.match(fnSrc('creeperTick'), /_respawnDash\) return;/);
  assert.match(fnSrc('witchTick'), /!!_respawnDash/);
  assert.match(fnSrc('meleePillarPlanNow'), /!!_respawnDash/);
  assert.match(fnSrc('imminentVerdictNow'), /_respawnDash && !\(s && s\.inWater\)\) verdict = null;/);
  assert.match(fnSrc('wireFightBreaker'), /_respawnDash\) return undefined;/);
});

test('safeWarpHome : veille ouverte à l arrivée, et le murage s arrête au bout de ses 6 s', async () => {
  const calls = [];
  let tok = null;
  const sb = { bot: { inventory: { items: () => [] }, entity: { position: { x: 0, y: 64, z: 0, floored: () => ({ offset: () => ({}) }) } }, blockAt: () => null, setControlState() {} },
    HOME_SAFE: 'safe', SCAFFOLD: [], _lifeGen: 1, lifeStale: () => false, taskToken: { cancelled: false }, safeHomeVeto: () => null, isInWater: () => false, nearbyHostiles: () => [],
    homewarp: { sanitizeName: (n) => n, secureTactic: () => 'seal', goHome: () => 'safe' }, stopMotion() {}, emit() {}, awaitWarp: async () => ({ warped: true }),
    secureSpot: async (b, t, o) => { tok = o.token; }, withTimeout: async (p, ms, late) => { calls.push('wall:' + ms); late(); return null; },
    isSilentSafeFailure: () => false, _safeNoopStreak: 0, _waterLock: { holder: () => null }, noteSafeArrival: async () => { calls.push('arrival'); }, dashWatchOpen: (why) => calls.push('watch:' + why), Date, Math };
  vm.createContext(sb);
  run(sb, fnSrc('safeWarpHome'));
  const r = await sb.safeWarpHome('safe', { ctx: 'imminent' });
  assert.strictEqual(r.warped, true);
  assert.deepStrictEqual(calls, ['wall:6000', 'watch:warp', 'arrival']);
  assert.strictEqual(tok.cancelled, true, 'le murage lit l annulation');
});
