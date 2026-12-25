'use strict';
// DES PROVISIONS AVANT LA PREMIÈRE DESCENTE AU DIAMANT (25/12) : le câblage. Le vrai texte d'index.js dans un bac à sable vm, avec les vrais
// mealTrip, homewarp, huntReach, joinDeep et choix de la proie ; le serveur, la marche, la chasse et les fours sont simulés, l'horloge avance avec eux.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const homewarp = require('./homewarp');
const joinDeep = require('./joinDeep');
const goals = require('./goals');
const mealTrip = require('./mealTrip');
const huntReach = require('./huntReach');
const foodTrip = require('./foodTrip');
const { cheapestPrey } = require('./skills/hunt');
const { RAW2COOKED, SATURATION } = require('./cookMeat');
const { foodPoints } = require('./food');
const { hurtDawn, needsFoodFirst } = require('./hungerFirst');
const { isNightTime } = require('./skills/shelter');
const { isAllowed } = require('./commands');
const { wornIronCount } = require('./lumberjack');
const { deepWorkWarpPlan, deepWorkLanded } = require('./deepWork');
const lowhp = require('./lowhp');
const { FOODS, EMERGENCY_FOODS } = require('./reflexes');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const find = (re) => (SRC.match(re) || [])[0];
const fnSrc = (name) => { const s = find(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(s, `function ${name} introuvable au niveau module`); return s; };
const varSrc = (name) => { const s = find(new RegExp(`^(?:let|const) ${name} = [^;]+;`, 'm')); assert.ok(s, `${name} introuvable au niveau module`); return s; };
const IRON = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const VARS = ['MATE_IN_MS', '_mateIn', '_joinRest', '_joinSkip', '_galleryCap', '_pack', '_mealTrip', 'MEAL_AGAIN_MS',
  '_diveMend', 'LOWHP_PROCEED_PAUSE_MS', 'LOWHP_MAX_REFUSED', '_lowHpFoodRunAt', '_lowHpRecoverBusy', '_noRegenAt', '_noRegenGoal'];
const FNS = ['_botXZ', '_noteWorkDepth', 'workHomePos', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', 'dropSurfaceWork', 'awaitWarp', 'mateArriving', 'runGoalSkill',
  'joinAvoid', 'deepMate', 'joinDeepStep', 'deepMateWatch', 'digOrJoin', 'mealWork', 'herdGone', 'mealHerd', 'mealLook', 'mealTripStep', 'mealTripRun', 'mealGoBack', 'huntSawNoPrey',
  'mendBeforeDive', 'recoverLowHp', 'lowHpSignals'];
const BASE = [0.5, 70, 0.5];
const T0 = 1_000_000;

/** NethBot1 au fond de sa mine de fer (y 18), armé, la poche vide, à midi ; sa base au-dessus. o.cows : où sont les bêtes. */
function world(o = {}) {
  const sent = [], events = [], listeners = [], homes = { safe: new Vec3(...BASE) };
  let coming = null, nextId = 1;
  const inv = Object.assign({ iron_pickaxe: 1, cobblestone: 64, coal: 5 }, o.inv);
  const herd = (o.cows || []).map(([x, y, z, name = 'cow']) => ({ id: nextId++, name, type: 'animal', isValid: true, position: new Vec3(x, y, z) }));
  const place = (at) => { sb.bot.entity.position = at.clone(); listeners.slice().forEach((f) => f()); };
  const step = (ms) => {
    for (let k = 0; k < ms; k += 50) {
      sb.clock += 50;
      if (sb.bot.food >= 18 && sb.bot.health < 20 && !sb.noRegen) {
        sb.bot.health += 0.0125;                                // un PV toutes les quatre secondes ; il coûte 1,5 point quand `sat` est suivie
        if (sb.sat != null && (sb.sat -= 0.01875) < 0) { sb.sat += 1; sb.bot.food -= 1; }
      }
      if (coming && sb.clock >= coming.at) { const c = coming; coming = null; place(c.to); }
      if (sb.onTick) sb.onTick();
    }
  };
  const add = (n, c) => { inv[n] = (inv[n] || 0) + c; if (inv[n] <= 0) delete inv[n]; };
  const since = () => (sb.clock - T0) / 1000;
  const walk = async (to, near, tok) => {                          // cinq blocs par seconde, à vol d'oiseau
    for (;;) {
      const p = sb.bot.entity.position; const d = Math.hypot(to.x - p.x, to.z - p.z);
      if (d <= near) return true;
      if (tok.cancelled) return false;
      const k = Math.min(1, 1.25 / d);
      sb.bot.entity.position = new Vec3(p.x + (to.x - p.x) * k, p.y + (to.y == null ? 0 : (to.y - p.y) * k), p.z + (to.z - p.z) * k);
      step(250);
    }
  };
  const no = () => false;
  const sb = {
    clock: T0, dives: [], cooks: [], hunts: [], old: [], memo: {}, foe: null, world: { objective: { type: 'diamond' } }, args: {}, Math, Number, Object, Array, Map, Set, String, Promise, Infinity, RegExp,
    Date: { now: () => sb.clock }, mates: [], whitelist: [{ cmd: '/tpa' }, { cmd: '/home' }, { cmd: '/sethome' }], isAllowed, wornIronCount, joinDeep, homewarp, deepWorkWarpPlan, deepWorkLanded,
    ...mealTrip, ...huntReach, ...foodTrip, cheapestPrey, foodPoints, hurtDawn, isNight: (b) => isNightTime(b.time.timeOfDay),
    HOME_WORK: 'work', HOME_SAFE: 'safe', NO_GIVE: true, IS_MAPPER: false, buildCtxInv: goals.buildCtxInv, NIGHT_WALLED_FOE_FLOOR: -5, SURFACE_TRIP_SETTLE_MS: 1500,
    bot: { username: 'NethBot1', health: 20, food: 14, entity: { position: new Vec3(30.5, 18, 10.5), yaw: 0 }, players: {}, blockAt: () => null, pvp: {},
      time: { day: 0, get timeOfDay() { return (o.tod == null ? 6000 : o.tod) + (sb.clock - T0) / 50; } },
      // Le serveur ne montre que les bêtes à 96 blocs à plat ; elles arrivent une demi-seconde après un voyage.
      get entities() { const p = sb.bot.entity.position; return Object.fromEntries(herd.filter((e) => e.isValid && Math.hypot(e.position.x - p.x, e.position.z - p.z) <= 96).map((e) => [e.id, e])); },
      inventory: { items: () => Object.entries(inv).map(([name, count]) => ({ name, count })) },
      on: (ev, f) => { listeners.push(f); }, removeListener: (ev, f) => { listeners.splice(listeners.indexOf(f), 1); },
      chat: (c) => {
        sent.push(c);
        const s = /^\/sethome (\w+)$/.exec(c); if (s) homes[s[1]] = sb.bot.entity.position.clone();
        const h = /^\/home (\w+)$/.exec(c); if (h && homes[h[1]] && sb.deaf !== h[1]) coming = { at: sb.clock + 500, to: homes[h[1]] };
        const m = /^\/tpa (\w+)$/.exec(c); const b = m && sb.mates.find((x) => x.name === m[1]);
        if (b) coming = { at: sb.clock + 3000, to: new Vec3(b.x + 0.5, b.y, b.z + 0.5) };
      } },
    presence: { list: () => sb.mates.map((m) => ({ at: sb.clock - 5000, ...m })) }, _teamClaims: null,
    emit: (e) => events.push(JSON.parse(JSON.stringify(e))), swallow: (c, e) => { throw e; }, stopMotion: no, sleep: async (ms) => step(Math.max(50, ms)),
    loadBaseState: () => sb.memo, saveBaseState: (st) => { sb.memo = st; }, _wornArmor: () => new Set(IRON), nestAt: () => null, _fledAt: null, FLED_CALM_MS: 60000, FLED_RADIUS: 16,
    taskToken: { cancelled: false }, _lifeGen: 1, _tpCancelledAt: 0, _workSet: false, _workPos: null, _workDrownTimes: [], _workStuckTimes: [], _stairDepth: 0, _drySteerTries: 3,
    _descendWaterFails: 0, _descendHeading: null, _lastSquadAt: 0, _lastRegroupAt: 0, _beatNow: null,
    _huntCookBusy: 0, _foodTripBusy: false, _foodRunBusy: false, _surfaceTripBusy: false, _cookBusy: false, _migrating: false, _rdvBusy: false, _rdvPending: null, _safeHomePos: { x: 0.5, y: 70, z: 0.5 }, _safeHomeSurface: true,
    craftCombatNow: no, aidOverMeal: no, safeHomeVeto: () => null, _nearestThreatDist: () => sb.foe, furnaceBeforeLeaving: async () => {},
    isInWater: no, workNest: () => null, DONOR_FUEL: new Set(), woodTripWanted: no, nightLockdownNow: no, STOCK_POINTS: 12, HUNT_COOK_TIMEOUT_MS: 60000, FOOD_TRIP_MS: 75000, FOOD_TRIP_LONG_EXTRA_MS: 0, COOK_LOT_HARD_MS: 55000,
    withTimeout: async (p) => p, ensureTorches: async () => {}, applyDescendHeading: async () => {}, descentFoodGateCheck: (g) => { sb.gate = g; return true; },
    boundedTask: async (start, ms, opts = {}) => { sb.limits = (sb.limits || []).concat([[opts.name, ms]]); const up = opts.parent || sb.taskToken; return start({ get cancelled() { return up.cancelled; } }); },
    huntCookGoal: async (n) => { sb.old.push(n); return { ok: false, reason: 'no_prey:no_passive' }; },
    huntMakeRoom: async () => {}, huntBite: async () => {}, noteHuntPrey: (e, by) => events.push({ type: 'hunt_prey', by, ...e }), armorUp: async () => {},
    _loadDeepWork: () => null, _recentDeathPositions: () => [], rebuildPickHere: async () => false, DESCEND_POSITIONAL_RE: /drop_ahead/, onDropAhead: async () => {},
    recordWorkStuck: (times) => ({ times, abandon: false }), _forgetDeepWork: no,
    safeWarpHome: async (name) => (homewarp.goHome(sb.bot, name) ? vm.runInContext('awaitWarp()', sb) : { warped: false, notSent: true }),
    foodTripWalk: async ({ cell, ms, token }) => { const end = sb.clock + ms; sb.walked = (sb.walked || 0) + 1; await walk(cell, 6, { get cancelled() { return token.cancelled || sb.clock >= end; } }); return { ok: true }; },
    // La chasse : la vraie règle de choix, deux pièces par bête (`loot`), deux secondes de coups.
    huntPassive: async (b, { count = 1, maxDistance = 32, maxCost = Infinity, ms = null } = {}, token = null, deps = {}) => {
      sb.hunts.push({ count, maxDistance, maxCost });
      const end = sb.clock + (ms == null ? Infinity : ms); const tok = { get cancelled() { return !!(token && token.cancelled) || sb.clock >= end; } };
      let kills = 0;
      while (kills < count && !tok.cancelled && !(deps.enough && deps.enough())) {
        const pick = cheapestPrey(b, { radius: maxDistance });
        if (!pick || pick.cost > maxCost) break;
        if (sb.stuck || !(await walk(pick.prey.position, 2, tok))) { while (!tok.cancelled) step(250); break; }
        step(2000); if (tok.cancelled) break;
        pick.prey.isValid = false; kills++; add({ cow: 'beef', sheep: 'mutton', chicken: 'chicken' }[pick.prey.name], sb.loot || 2); step(800);
        if (deps.onPrey) deps.onPrey({ name: pick.prey.name, outcome: 'kill' });
      }
      return { ok: kills > 0, kills, fails: 0 };
    },
    // Les fours (index.meatovens.test.js) : dix-huit secondes, tout le cru d'un coup, si le temps le permet.
    diveCook: async (leftMs) => {
      const raw = Object.keys(inv).filter((n) => RAW2COOKED[n]); const n = raw.reduce((s, k) => s + inv[k], 0);
      sb.cooks.push({ left: leftMs, y: Math.round(sb.bot.entity.position.y), n });
      if (n < 2 || leftMs < 18000 || sb.nofire || (sb.foe != null && sb.foe <= 12)) return 0;
      step(18000); if (sb.taskToken.cancelled) return 0;
      for (const k of raw) { const c = inv[k]; add(k, -c); add(RAW2COOKED[k], c); }
      return n;
    },
    // Le soin (partie E) : la vraie recoverLowHp ; il mange le meilleur d'abord, et la sortie nourriture rapporte `bring`.
    ...lowhp, FOODS, EMERGENCY_FOODS, isFleeHostile: no, NEUTRAL_NO_PROVOKE: new Set(), migrationOwnsBot: no, nightSeal: async () => 0, runs: [], healFoe: (near) => sb.foe != null && sb.foe <= near,
    foodRunTick: async (o) => { sb.runs.push(o); step(20000); if (sb.bring) add(sb.bring, 2); },
    hungerNetTick: async () => {
      const n = Object.keys(inv).sort((a, b) => foodPoints({ [b]: 1 }) - foodPoints({ [a]: 1 }))[0];
      if (sb.bot.food >= 18 || !n || !(foodPoints({ [n]: 1 }) > 0)) return false;
      step(1600); add(n, -1); sb.bot.food = Math.min(20, sb.bot.food + foodPoints({ [n]: 1 }));
      if (sb.sat != null) sb.sat = Math.min(sb.bot.food, sb.sat + (SATURATION[n] || 0.6 * foodPoints({ [n]: 1 })));
      return true;
    },
    descendDiagonal: async (b, opts) => { sb.dives.push(Math.round(b.entity.position.y)); step(2000); b.entity.position = b.entity.position.offset(0, opts.targetY - b.entity.position.y, 0); return { ok: true, reachedY: opts.targetY }; },
  };
  Object.assign(sb, o.sb);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + VARS.map(varSrc).concat(FNS.map(fnSrc)).join('\n'), sb);
  const w = { sb, sent, events, inv, herd, homes, bot: sb.bot, since, step };
  w.dive = () => { sb.g = goals.DIAMOND_CHAIN.find((g) => g.name === 'descend_y54'); return vm.runInContext('runGoalSkill(g, _lifeGen)', sb); };
  w.eval = (code) => vm.runInContext(code, sb);
  w.go = (x, y, z) => { sb.bot.entity.position = new Vec3(x, y, z); };
  w.of = (type) => events.filter((e) => e.type === type).map(({ type: _, ...e }) => e);
  w.trips = () => w.of('meal_trip').map((e) => [e.phase, e.why]);
  w.skips = () => w.of('meal_trip_skip').map((e) => e.why);
  w.free = () => assert.deepStrictEqual([sb._huntCookBusy, sb._foodTripBusy, sb._surfaceTripBusy, sb._stairDepth, w.eval('_mealTrip.busy')], [0, false, false, 0, false], 'drapeaux rendus');
  return w;
}
const HERD = [[20, 70, 10], [24, 70, 12], [28, 70, 10], [90, 70, 80]];

// ── Depuis le fond ──────────────────────────────────────────────────────────────────────────────────
test('y 18, poche vide, trois vaches près de la base : signet, /home safe, chasse, fours, /home work, et l escalier part d où il était', async () => {
  const w = world({ cows: HERD });
  const r = await w.dive();
  assert.deepStrictEqual([r.ok, w.sent.slice(0, 3), w.sb.dives, w.sb.old], [true, ['/sethome work', '/home safe', '/home work'], [18], []]);
  assert.deepStrictEqual([w.inv.cooked_beef, w.inv.beef], [6, undefined], 'trois vaches, cuites en haut');
  assert.deepStrictEqual(w.sb.cooks.map((c) => [c.y, c.n]), [[70, 6]]);
  const [go, done] = w.of('meal_trip');
  assert.deepStrictEqual([go.phase, go.why, go.from_y, go.points, go.value], ['go', 'prey', 18, 0, 0]);
  assert.deepStrictEqual([done.phase, done.why, done.from_y, done.points, done.after, done.value, done.kills, done.cooked], ['done', 'ok', 18, 0, 48, 124.8, 3, 6]);
  assert.ok(done.took_ms > 30000 && done.took_ms < 60000 && done.took_ms <= w.since() * 1000, `${done.took_ms} ms`);
  assert.deepStrictEqual(w.of('work_bookmarked').map((e) => e.why), ['meal_trip', undefined]);
  w.free();
});

test('la première bête jusqu à 64 blocs, les suivantes à 16 de la dernière, et il s arrête à cinq pièces', async () => {
  const w = world({ cows: [[50, 70, 10], [56, 70, 10], [60, 70, 14], [64, 70, 10], [90, 70, 10]] });
  await w.dive();
  assert.deepStrictEqual(w.sb.hunts.map((h) => [h.count, h.maxDistance]), [[1, 64], [5, 16]]);
  assert.deepStrictEqual([w.inv.cooked_beef, w.herd.filter((e) => e.isValid).length], [6, 2]);
  const one = world({ cows: [[20, 70, 10], [60, 70, 10]] });
  await one.dive();
  assert.deepStrictEqual([one.inv.cooked_beef, one.herd.filter((e) => e.isValid).length], [2, 1], 'la seconde est à quarante blocs : il n y va pas');
});

test('ni bête en vue ni troupeau connu près de la base : il descend tout de suite', async () => {
  const w = world({ cows: [[90, 70, 80]] });
  await w.dive();
  assert.deepStrictEqual([w.sent, w.sb.dives, w.skips(), w.trips()], [['/sethome work'], [18], ['no_prey'], []], 'un seul signet, celui du bas');
  assert.ok(w.since() < 5);
});

test('un troupeau connu, hors de vue d en bas : il y va et marche jusqu à lui', async () => {
  const w = world({ cows: [[-40, 70, 30], [-42, 70, 32]], sb: { memo: { herds: [{ x: -41, z: 31, n: 2, species: ['cow'], at: T0 - 60000 }] } } });
  w.go(120.5, 18, 10.5);
  await w.dive();
  assert.deepStrictEqual([w.trips(), w.inv.cooked_beef, w.sb.dives], [[['go', 'herd'], ['done', 'ok']], 4, [18]]);
  assert.deepStrictEqual([w.bot.entity.position.x, w.bot.entity.position.z], [120.5, 10.5]);
});

test('un troupeau connu dont on devrait voir les bêtes d ici : il n y est plus, pas de voyage', async () => {
  const w = world({ sb: { memo: { herds: [{ x: 40, z: 31, n: 2, species: ['cow'], at: T0 - 60000 }] } } });
  await w.dive();
  assert.deepStrictEqual([w.skips(), w.sent.includes('/home safe')], [['no_prey'], false]);
  // Lui ne juge qu'à 64 blocs : à 70 du bot (et 40 de la base), sans une bête en vue, il le garde.
  const far = world({ sb: { memo: { herds: [{ x: -39, z: 0, n: 2, species: ['cow'], at: T0 - 60000 }] } } });
  assert.strictEqual(vm.runInContext('mealHerd(_safeHomePos)', far.sb).x, -39);
});

test('une fois par vie : pas deux, et de nouveau dans la suivante', async () => {
  const w = world({ cows: HERD.slice(0, 1), sb: { nofire: true } });
  await w.dive();
  assert.strictEqual(w.trips().length, 2);
  for (const e of w.herd) e.isValid = true;
  delete w.inv.beef; w.go(30.5, 18, 10.5); await w.dive();
  assert.strictEqual(w.trips().length, 2);
  assert.deepStrictEqual(w.skips(), [], 'déjà fait : rien à redire');
  w.sb._lifeGen = 2; w.go(30.5, 18, 10.5); await w.dive();
  assert.strictEqual(w.trips().length, 4);
});

// siteB13/NethBot1 23,26 : trente secondes derrière un cochon, à 27 blocs de lui, puis /home work avec 66 s devant lui ; à la minute 40 il chassait des lapins de nuit.
test('la bête s est échappée trente secondes : encore une fois s il reste du temps, d où il est arrivé', async () => {
  const w = world({ cows: HERD });
  const real = w.sb.huntPassive; let n = 0;
  w.sb.huntPassive = async (...a) => { if (n++) return real(...a); w.sb.hunts.push({ count: a[1].count, maxDistance: a[1].maxDistance }); w.step(30000); return { ok: false, kills: 0, fails: 1 }; };
  await w.dive();
  assert.deepStrictEqual(w.sb.hunts.map((h) => [h.count, h.maxDistance]), [[1, 64], [1, 64], [5, 16]]);
  assert.deepStrictEqual(w.trips(), [['go', 'prey'], ['done', 'ok']]);
  assert.ok(w.of('meal_trip')[1].took_ms <= 100000);
  const late = world({ cows: HERD }); let m = 0;
  late.sb.huntPassive = async (b, o) => { m++; late.step(o.ms - 5000); return { ok: false, kills: 0, fails: 1 }; };
  await late.dive();
  assert.strictEqual(m, 1, 'cinq secondes : il rentre');
});

test('revenu bredouille : une nouvelle sortie quatre minutes après, pas avant, et deux en tout', async () => {
  const noon = (w) => { Object.defineProperty(w.sb.bot.time, 'timeOfDay', { value: 6000 }); return w; };
  const w = noon(world({ cows: HERD, sb: { stuck: true } }));
  const again = async (ms) => { w.go(30.5, 18, 10.5); w.sb.foe = null; w.step(ms); await w.dive(); return w.trips().filter((t) => t[0] === 'go').length; };
  assert.strictEqual(await again(0), 1);
  assert.strictEqual(await again(60000), 1, 'une minute après : non');
  assert.strictEqual(await again(4 * 60000), 2);
  assert.strictEqual(await again(4 * 60000), 2, 'deux en tout');
  const ok = noon(world({ cows: HERD }));
  await ok.dive();
  ok.go(30.5, 18, 10.5); Object.keys(ok.inv).filter((k) => /beef/.test(k)).forEach((k) => delete ok.inv[k]); ok.step(4 * 60000);
  await ok.dive();
  assert.strictEqual(ok.trips().filter((t) => t[0] === 'go').length, 1, 'réussie : une fois par vie, comme avant');
});

// siteB13/NethBot3 7,54 : un poulet cru en seize secondes, sur cent ; plus rien jusqu'à la minute 38, de nuit, devant quatre squelettes.
test('un seul morceau : une autre bête tant qu il reste du temps', async () => {
  const w = world({ cows: [[14, 70, 6, 'chicken'], [50, 70, 10]], sb: { loot: 1 } });
  await w.dive();
  assert.deepStrictEqual(w.sb.hunts.map((h) => [h.count, h.maxDistance]), [[1, 64], [5, 16], [1, 64], [5, 16]]);
  assert.deepStrictEqual([w.of('meal_trip')[1].kills, w.of('meal_trip')[1].cooked], [2, 2]);
  const full = world({ cows: HERD });
  await full.dive();
  assert.strictEqual(full.sb.hunts.length, 2, 'six morceaux : pas une bête de plus');
});

test('un seul morceau et plus de bête : la sortie compte comme bredouille', async () => {
  const w = world({ cows: [[14, 70, 6, 'chicken']], sb: { loot: 1 } });
  Object.defineProperty(w.sb.bot.time, 'timeOfDay', { value: 6000 });
  await w.dive();
  assert.deepStrictEqual(w.trips()[1], ['done', 'ok']);
  for (const e of w.herd) e.isValid = true;
  w.go(30.5, 18, 10.5); w.step(4 * 60000);
  await w.dive();
  assert.strictEqual(w.trips().filter((t) => t[0] === 'go').length, 2);
});

test('de quoi manger, un équipier qui attend son fer, la nuit : il descend', async () => {
  for (const [why, o] of Object.entries({ stocked: { inv: { cooked_beef: 2 } }, aid_first: { sb: { aidOverMeal: () => true } }, night: { tod: 13000 }, late: { tod: 11600 }, no_home: { sb: { _safeHomeSurface: false } },
    camped: { sb: { safeHomeVeto: () => ({ veto: true, why: 'night' }) } }, armor: { sb: { _wornArmor: () => new Set(IRON.slice(1)) } }, busy: { sb: { _rdvPending: { from: 'NethBot2' } } } })) {
    const w = world({ cows: HERD, ...o });
    await w.dive();
    assert.deepStrictEqual([w.skips(), w.trips(), w.sent.includes('/home safe'), w.sb.dives], [[why], [], false, [18]], why);
  }
});

test('un équipier au fond : le /tpa à 14 de faim, les provisions à 13', async () => {
  const mates = [{ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40 }];
  const w = world({ cows: HERD, sb: { mates } });
  await w.dive();
  assert.deepStrictEqual([w.skips(), w.sent.slice(0, 1), w.trips()], [['mate_deep'], ['/tpa NethBot2'], []]);
  const hungry = world({ cows: HERD, sb: { mates } });
  hungry.bot.food = 13;
  await hungry.dive();
  assert.deepStrictEqual([hungry.trips()[1], hungry.sent.slice(0, 4)], [['done', 'ok'], ['/sethome work', '/home safe', '/home work', '/tpa NethBot2']]);
});

test('un monstre à douze blocs en arrivant : il repart aussitôt', async () => {
  const w = world({ cows: HERD });
  w.sb.onTick = () => { w.sb.foe = w.bot.entity.position.y > 60 ? 11 : null; };
  await w.dive();
  assert.deepStrictEqual([w.trips(), w.sb.dives, w.inv.beef], [[['go', 'prey'], ['done', 'hostile']], [18], undefined]);
  assert.ok(w.since() < 12, `${w.since()} s`);
  w.free();
});

test('la nuit tombe pendant la chasse : il rentre avec ce qu il a, et cuit en bas', async () => {
  const w = world({ cows: [[10, 70, 10], [24, 70, 12], [38, 70, 10]], tod: 11480 });
  w.sb.loot = 1; w.sb.stuckAt = 0;
  w.sb.onTick = () => { if (w.bot.time.timeOfDay < 12780 && w.herd[0].isValid === false && w.bot.entity.position.y > 60) w.sb.clock += 60000; };
  w.herd[2].isValid = false;
  w.inv.mutton = 1;
  await w.dive();
  assert.deepStrictEqual([w.trips()[1][1], w.sb.dives], ['night', [18]]);
  assert.deepStrictEqual(w.sb.cooks.map((c) => c.y), [18]);
});

test('jamais plus de 100 s de bout en bout, 60 en surface, même si la chasse n en finit pas', async () => {
  const w = world({ cows: HERD, sb: { stuck: true } });
  await w.dive();
  const took = w.of('meal_trip')[1].took_ms;
  assert.ok(took >= 60000 && took <= 100000, `${took}`);
  assert.deepStrictEqual([w.trips()[1][1], w.sb.dives], ['time', [18]]);
  const s = world({ cows: HERD, sb: { stuck: true } });
  s.go(0.5, 70, 0.5);
  await s.dive();
  assert.ok(s.of('meal_trip')[1].took_ms <= 60000, `${s.of('meal_trip')[1].took_ms}`);
  assert.deepStrictEqual(w.sb.limits.filter(([n]) => n === 'meal_trip').concat(s.sb.limits.filter(([n]) => n === 'meal_trip')).map(([, ms]) => ms), [105000, 65000]);
});

test('les fours d en haut ont tout pris sans rien cuire : en bas, seulement ce qui reste des 100 s', async () => {
  const w = world({ cows: HERD.slice(0, 1), inv: { mutton: 2 } });
  const cook = w.sb.diveCook;
  w.sb.diveCook = async (left) => { if (w.bot.entity.position.y > 60) { w.step(left); return 0; } return cook(left); };
  let dug = null;
  const dig = w.sb.descendDiagonal; w.sb.descendDiagonal = async (...a) => { dug = w.since(); return dig(...a); };
  await w.dive();
  assert.deepStrictEqual([w.trips().length, w.sb.cooks.length, w.sb.dives], [2, 1, [18]]);
  assert.ok(w.sb.cooks[0].left <= 100000 - w.of('meal_trip')[1].took_ms, `${w.sb.cooks[0].left} ms`);
  assert.ok(dug <= 101, `${dug} s`);
});

test('le chantier profond déjà connu reste le sien ; signet refusé : pas de voyage', async () => {
  const w = world({ cows: HERD });
  w.go(30.5, 16, 10.5); w.eval("homewarp.bookmark(bot, 'work'); _workSet = true; _workPos = _botXZ(); _noteWorkDepth();"); w.go(40.5, 24, 10.5); w.sent.length = 0;
  await w.dive();
  assert.deepStrictEqual([w.sent.slice(0, 2), w.sb.dives], [['/home safe', '/home work'], [16]], 'y 16 vaut mieux que y 24');
  const high = world({ cows: HERD });
  high.go(0.5, 60, 0.5); high.eval("homewarp.bookmark(bot, 'work'); _workSet = true; _workPos = _botXZ(); _noteWorkDepth();"); high.go(30.5, 18, 10.5); high.sent.length = 0;
  await high.dive();
  assert.deepStrictEqual([high.sent.slice(0, 3), high.sb.dives], [['/sethome work', '/home safe', '/home work'], [18]], 'un signet de surface ne ramène pas au fond');
  const wet = world({ cows: HERD, sb: { workNest: (op) => (op === 'set' ? { x: 30, y: 18, z: 10 } : null) } });
  wet.bot._mcaWorkVeto = (op) => wet.sb.workNest(op);
  await wet.dive();
  assert.deepStrictEqual([wet.sent.includes('/home safe'), wet.skips(), wet.sb.dives], [false, ['no_work'], [18]]);
});

test('/home safe sans réponse, /home work sans réponse : la descente continue d où il est', async () => {
  const w = world({ cows: HERD, sb: { deaf: 'safe' } });
  await w.dive();
  assert.deepStrictEqual([w.trips()[1], w.sb.dives, w.sb.hunts, w.sent.includes('/home work')], [['done', 'no_warp'], [18], [], false]);
  const lost = world({ cows: HERD, sb: { deaf: 'work' } });
  await lost.dive();
  assert.deepStrictEqual([lost.trips()[1], lost.sb.dives, lost.inv.cooked_beef], [['done', 'ok'], [70], 6]);
  lost.free();
});

test('mort ou coupé pendant le voyage : ni /home, ni fours, ni escalier', async () => {
  const w = world({ cows: HERD });
  w.sb.onTick = () => { if (w.herd[0].isValid === false && w.sb._lifeGen === 1) w.sb._lifeGen = 2; };
  const r = await w.dive();
  assert.deepStrictEqual([r.ok, w.sent, w.sb.cooks, w.sb.dives, w.trips()[1][1]], [false, ['/sethome work', '/home safe'], [], [], 'cancelled']);
  w.free();
  const cut = world({ cows: HERD });
  cut.sb.onTick = () => { if (cut.herd[0].isValid === false) cut.sb.taskToken.cancelled = true; };
  assert.deepStrictEqual([(await cut.dive()).reason, cut.sb.dives, cut.sent.includes('/home work')], ['cancelled', [], false]);
  cut.free();
});

test('une erreur en route ne retient ni la descente ni les drapeaux', async () => {
  const seen = [];
  const w = world({ cows: HERD, sb: { swallow: (tag) => seen.push(tag), huntPassive: async () => { throw new Error('chasse'); } } });
  const r = await w.dive();
  assert.deepStrictEqual([seen, w.trips().length, r.viaHome, w.bot.entity.position.y], [['meal:trip'], 2, true, 18], 'le /home work de la descente le ramène');
  w.free();
});

// ── En surface ──────────────────────────────────────────────────────────────────────────────────────
test('en surface : la même chasse, sans /home, et la chasse d avant descente ne repart pas derrière', async () => {
  const w = world({ cows: HERD });
  w.go(0.5, 70, 0.5);
  await w.dive();
  assert.deepStrictEqual([w.sent, w.sb.dives, w.sb.old, w.inv.cooked_beef], [['/sethome work'], [70], [], 6], 'le signet du fond, c est tout');
  assert.deepStrictEqual([w.trips(), w.of('meal_trip')[1].from_y], [[['go', 'prey'], ['done', 'ok']], 70]);
  assert.strictEqual(w.sb.gate.noPrey, false);
});

test('en surface, chasse pour rien : la porte de descente ne le retient pas ; pas de bête à 64 blocs : la chasse d avant, comme avant', async () => {
  const w = world({ cows: HERD, sb: { stuck: true } });
  w.go(0.5, 70, 0.5);
  await w.dive();
  assert.deepStrictEqual([w.sb.old, w.sb.gate.noPrey, w.sb.dives], [[], true, [70]]);
  const far = world({ cows: [[90, 70, 80]] });
  far.go(0.5, 70, 0.5);
  await far.dive();
  assert.deepStrictEqual([far.sb.old, far.skips()], [[4], ['no_prey']]);
  const again = world({ cows: HERD });
  again.go(0.5, 70, 0.5); again.eval('_pack = { day: 0, life: 1, donor: true, tries: 1, at: Date.now() - 50000 };');
  await again.dive();
  assert.deepStrictEqual([again.skips(), again.sb.old], [['hunted'], [4]], 'grazeStep vient de chasser ici');
});

// ── Cuire avant de descendre ────────────────────────────────────────────────────────────────────────
test('déjà de la viande crue en poche : elle passe au four là où il est, sans voyage', async () => {
  const w = world({ cows: HERD, inv: { beef: 3 } });
  await w.dive();
  assert.deepStrictEqual([w.sent.includes('/home safe'), w.inv.cooked_beef, w.sb.cooks.map((c) => c.y), w.sb.dives, w.skips()], [false, 3, [18], [18], ['stocked']]);
  const aid = world({ inv: { beef: 3 }, sb: { aidOverMeal: () => true } });
  await aid.dive();
  assert.deepStrictEqual(aid.sb.cooks, [], 'un équipier attend son fer');
});

test('un refus se dit une fois par minute', async () => {
  const w = world();
  const again = async (ms) => { w.go(30.5, 18, 10.5); w.sb.clock += ms; await w.dive(); return w.skips().length; };
  assert.deepStrictEqual([await again(0), await again(20000), await again(60000)], [1, 1, 2]);
  assert.deepStrictEqual(Object.keys(w.of('meal_trip_skip')[0]).sort(), ['food', 'value', 'why', 'y']);
});

test('la descente vers le fer, un cartographe, un serveur à commandes : rien de neuf', async () => {
  const iron = world({ cows: HERD });
  iron.go(0.5, 70, 0.5);
  iron.sb.g = { name: 'descend_y16', skill: 'descendDiagonal', args: { targetY: 16 } }; iron.sb.ironCaveWatch = () => () => false;
  await iron.eval('runGoalSkill(g, 1)');
  assert.deepStrictEqual([iron.trips(), iron.skips(), iron.sb.cooks], [[], [], []]);
  for (const o of [{ IS_MAPPER: true }, { NO_GIVE: false }]) {
    const w = world({ cows: HERD, sb: o });
    await w.dive();
    assert.deepStrictEqual([w.trips(), w.skips(), w.sb.cooks], [[], [], []]);
  }
});

// ── Jamais de redescente blessé (partie E) ──────────────────────────────────────────────────────────
/** Remonté blessé : à sa base (y 70), un chantier de diamant connu à y -54. */
function hurtWorld(hp, food, o = {}) {
  const w = world({ ...o, tod: o.tod == null ? 14000 : o.tod, sb: { _loadDeepWork: () => ({ x: 30, y: -54, z: 10, at: T0 - 60000 }), ...o.sb } });   // la nuit : pas de provisions
  w.homes.work = new Vec3(30.5, -54, 10.5);
  w.go(...BASE);
  Object.assign(w.bot, { health: hp, food });
  w.mends = () => w.of('dive_mend').map((e) => e.why);
  return w;
}

test('9 PV, la faim à 18 : il attend 14 PV en haut, puis /home work', async () => {
  const w = hurtWorld(9, 20);
  const r = await w.dive();
  assert.deepStrictEqual([r.viaHome, w.sent, w.mends(), w.sb.runs], [true, ['/home work'], ['healed'], []]);
  assert.ok(w.since() > 18 && w.since() < 28, `${w.since()} s`);
  const fit = hurtWorld(10, 12);
  await fit.dive();
  assert.deepStrictEqual([fit.sent, fit.mends()], [['/home work'], []], 'à dix PV il descend comme avant');
  assert.ok(fit.since() < 5);
});

test('1,7 PV et de quoi tenir à 18 de faim : 45 s en haut, puis il descend au-dessus de 10', async () => {
  const w = hurtWorld(1.7, 16, { inv: { mutton: 2 }, sb: { diveCook: async () => 0 } });
  let hp = null;
  const chat = w.bot.chat; w.bot.chat = (c) => { if (c === '/home work') hp = w.bot.health; chat(c); };
  await w.dive();
  assert.ok(hp > 10 && hp < 14, `${hp} PV au départ`);
  assert.deepStrictEqual([w.mends(), w.inv.mutton], [['time'], 1]);
  assert.ok(w.since() > 45 && w.since() < 52, `${w.since()} s`);
});

test('siteE8/NethBot3 30,2 min, comme relevé : 1,7 PV, faim 18, un mouton cru, des bêtes à neuf blocs, et chaque PV coûte sa faim', async () => {
  const w = hurtWorld(1.7, 18, { inv: { mutton: 1 }, sb: { sat: 0, diveCook: async () => 0 } });
  let hp = null, hunts = 0;
  const chat = w.bot.chat; w.bot.chat = (c) => { if (c === '/home work') hp = w.bot.health; chat(c); };
  const log = [];
  for (let k = 0; k < 12 && hp == null; k++) {
    // foodFirstStep passe avant chaque but : blessé, la poche vide et sous 18 de faim, il chasse d'abord.
    if (needsFoodFirst({ health: w.bot.health, food: w.bot.food, points: foodPoints(w.inv) })) { hunts++; w.step(20000); w.inv.mutton = 2; }
    await w.dive();
    log.push([Math.round(w.since()), Math.round(w.bot.health * 10) / 10, w.bot.food]);
  }
  assert.ok(hp >= 10, `${hp} PV au départ ; ${JSON.stringify(log)} ${w.mends()}`);
  assert.deepStrictEqual([hunts, w.sb.runs.length], [2, 0], `${JSON.stringify(log)} ${w.mends()}`);
  assert.ok(w.since() < 120, `${w.since()} s ; ${JSON.stringify(log)} ${w.mends()}`);
});

test('un monstre arrive : il n attend pas sous son nez ; trois tours pour les réflexes, puis il part', async () => {
  const w = hurtWorld(8, 20, { sb: { noRegen: true } });
  w.sb.foe = 11;
  const turn = async () => { const r = await w.dive(); return [r.ok, r.reason, r.wait]; };
  for (let k = 0; k < 3; k++) assert.deepStrictEqual(await turn(), [false, 'recovering', true]);
  assert.deepStrictEqual([w.sent, w.mends()], [[], ['foe', 'foe', 'foe']]);
  assert.ok(w.since() > 5 && w.since() < 20, 'ni boucle chaude, ni longue pause');
  assert.deepStrictEqual([(await w.dive()).viaHome, w.sent, w.mends().slice(3)], [true, ['/home work'], ['spent']]);
  const fit = hurtWorld(9.5, 20);
  fit.sb.onTick = () => { if (fit.bot.health > 11) fit.sb.foe = 9; };
  await fit.dive();
  assert.deepStrictEqual([fit.sent, fit.mends()], [['/home work'], ['foe']], 'au-dessus de dix, le monstre l envoie en bas');
});

test('rien à manger et la faim sous 18 : la sortie nourriture d abord ; bredouille, il ne reste pas planté là-haut', async () => {
  const w = hurtWorld(7, 12, { sb: { bring: 'cooked_mutton' } });
  let turns = 0;
  while (!w.sent.includes('/home work') && turns++ < 8) await w.dive();
  assert.deepStrictEqual([w.sb.runs.map((o) => ({ ...o })), w.sent], [[{ inGoal: true }], ['/home work']]);
  assert.ok(w.bot.health >= 10, `${w.bot.health} PV`);
  const dry = hurtWorld(7, 12);
  turns = 0;
  while (!dry.sent.includes('/home work') && turns++ < 8) await dry.dive();
  assert.deepStrictEqual([turns, dry.sb.runs.length, dry.mends()], [4, 1, ['no_regen', 'no_regen', 'no_regen', 'spent']]);
  assert.ok(dry.since() < 60, `${dry.since()} s`);
});

test('des PV gagnés, ou trois minutes passées : les refus repartent de zéro', async () => {
  const w = hurtWorld(8, 20, { sb: { noRegen: true } });
  w.sb.foe = 11;
  for (let k = 0; k < 3; k++) await w.dive();
  w.bot.health = 9; await w.dive();
  assert.deepStrictEqual([w.mends(), w.sent], [Array(4).fill('foe'), []]);
  w.eval('_diveMend.n = 3'); w.bot.health = 5; w.sb.clock += 200000;
  await w.dive();
  assert.deepStrictEqual([w.mends().length, w.sent], [5, []]);
});

test('le /home work d un chantier de cette vie aussi ; la descente vers le fer, elle, ne change pas', async () => {
  const w = hurtWorld(9, 20, { sb: { _loadDeepWork: () => null } });
  w.homes.work = new Vec3(30.5, 12, 10.5); w.eval('_workSet = true; _workPos = { x: 30, z: 10 };');
  await w.dive();
  assert.deepStrictEqual([w.mends(), w.sent, w.bot.entity.position.y], [['healed'], ['/home work'], 12]);
  const iron = hurtWorld(8, 20);
  iron.sb.g = { name: 'descend_y16', skill: 'descendDiagonal', args: { targetY: 16 } }; iron.sb.ironCaveWatch = () => () => false;
  await iron.eval('runGoalSkill(g, 1)');
  assert.deepStrictEqual([iron.sent, iron.mends()], [['/home work'], []]);
});

test('sans chantier où revenir, ou un chantier de surface : l escalier, sans attendre ; il s y soigne en creusant', async () => {
  const w = hurtWorld(8, 20, { sb: { _loadDeepWork: () => null } });
  await w.dive();
  assert.deepStrictEqual([w.mends(), w.sb.dives, w.sent.includes('/home work')], [[], [70], false]);
  const top = hurtWorld(8, 20, { sb: { _loadDeepWork: () => null } });
  top.go(0.5, 60, 0.5); top.eval("homewarp.bookmark(bot, 'work'); _workSet = true; _workPos = _botXZ(); _noteWorkDepth();"); top.go(...BASE); top.sent.length = 0;
  await top.dive();
  assert.deepStrictEqual([top.mends(), top.sent.includes('/home work')], [[], false]);
});

test('mort ou coupé pendant l attente : il ne descend pas', async () => {
  const w = hurtWorld(8, 20);
  w.sb.onTick = () => { if (w.since() > 6) w.sb._lifeGen = 2; };
  assert.deepStrictEqual([(await w.dive()).ok, w.sent], [false, []]);
  const cut = hurtWorld(8, 20);
  cut.sb.onTick = () => { if (cut.since() > 6) cut.sb.taskToken.cancelled = true; };
  assert.deepStrictEqual([(await cut.dive()).reason, cut.sent], ['cancelled', []]);
});

test('blessé aux provisions : il mange et se soigne avant le /home work du retour', async () => {
  const w = world({ cows: HERD });
  w.sb.onTick = () => { if (w.herd[0].isValid === false && !w.hit) { w.hit = true; w.bot.health = 7; } };
  let hp = null;
  const chat = w.bot.chat; w.bot.chat = (c) => { if (c === '/home work') hp = w.bot.health; chat(c); };
  const r = await w.dive();
  assert.deepStrictEqual([r.viaHome, w.sent.filter((c) => c === '/home work').length, w.of('dive_mend').map((e) => e.why)], [true, 1, ['healed']]);
  assert.ok(hp >= 14, `${hp} PV au départ`);
  w.free();
});
