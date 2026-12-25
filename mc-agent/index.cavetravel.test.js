'use strict';
// UN TRAJET VERS LE FER VA AU BOUT, OU S'ARRÊTE VITE (23/12). Le vrai texte de index.js (approche, jambes, runCaveIron) et le
// vrai skill tournent en temps SIMULÉ contre un pathfinder jouet qui a les travers du vrai : un seul but, un goto rejeté en
// « The goal was changed » par TOUT changement de but — le nôtre compris — un tour plus tard, et le verrou de goalHold.js.
const test = require('node:test');
const assert = require('node:assert');
const { routeSnags, refusedSteps } = require('./oreRoute');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const goalHoldLib = require('./goalHold');
const caveIronPick = require('./caveIron');
const { caveIron } = require('./skills/caveIron');
const { legWaypoint, approachBudgetMs } = require('./skills/caveHunt');
const caveTravel = require('./skills/caveTravel');
const { foodWaits } = caveTravel;

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, l + ' introuvable dans index.js'); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const line = (n) => grab(new RegExp(`^(?:const|let) ${n} = [^;]+;`, 'm'), n);

/** Horloge simulée : les minuteries tirent dans l'ordre, les promesses avancent entre deux. */
function fakeClock() {
  const c = { t: 1_800_000_000_000, q: new Map(), id: 0 };
  c.set = (f, ms, every) => { c.q.set(++c.id, { f, at: c.t + (ms || 0), every }); return c.id; };
  c.run = async (p) => {
    let end = null;
    p.then((v) => { end = { v }; }, (e) => { end = { e }; });
    for (;;) {
      await new Promise(setImmediate);
      if (end) { if (end.e) throw end.e; return end.v; }
      let k = null;
      for (const [i, e] of c.q) if (k === null || e.at < c.q.get(k).at) k = i;
      assert.ok(k !== null, 'plus aucune minuterie : le bot attend pour toujours');
      const e = c.q.get(k);
      c.t = Math.max(c.t, e.at);
      if (e.every) e.at = c.t + e.every; else c.q.delete(k);
      e.f();
    }
  };
  return c;
}

const err = (name, message) => Object.assign(new Error(message), { name });
const V = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z); }, floored() { return { x: Math.floor(this.x), y: Math.floor(this.y), z: Math.floor(this.z) }; } });

/**
 * way(goal, canDig, sb) → vitesse en blocs/s, 0 = aucun mouvement ni erreur, ou un nom d'erreur ('NoPath' après 1 s, 'Timeout' après 5 s).
 */
function world(o = {}) {
  const ck = fakeClock();
  const T0 = ck.t;
  const pos = Object.assign(V(0, 40, 0), o.from || {});
  const ores = o.ores || [{ material: 'iron_ore', x: 30, y: 40, z: 0 }];
  const left = new Set(ores.map((q) => [q.x, q.y, q.z].join(',')));
  const items = [{ name: 'stone_pickaxe', count: 1 }];
  const waiting = new Set();                                   // goto en attente
  const pf = {
    goal: null, since: 0, canDig: true,
    setGoal(g) { pf.goal = g; pf.since = ck.t; for (const w of [...waiting]) if (w.g !== g) w.end(err('GoalChanged', 'The goal was changed before it could be completed!')); },
    isMoving: () => !!pf.goal && Number(o.way ? o.way(pf.goal, pf.canDig, sb) : 1) > 0,
    goto: (g) => new Promise((res, rej) => {
      const w = { g, end(e) { waiting.delete(w); ck.set(() => (e ? rej(e) : res()), 0); } };
      waiting.add(w);
      pf.setGoal(g);
    }),
  };
  const sb = {
    caveIronEnough: () => false,                 // l'armure n'est pas encore payée : la grappe se finit
    ck, pos, events: [], items, noted: [], budget: [], foreign: 0, alert: null, busy: null, tunnels: 0, rebuilt: [], digs: [],
    at: () => Math.round((ck.t - T0) / 1000),
    emit(e) { sb.events.push(Object.assign({ s: sb.at() }, e)); },
    Math, Number, Object, Array, Set, Map, String, Promise, Error, JSON, RegExp, Infinity,
    Date: { now: () => ck.t }, setTimeout: (f, ms) => ck.set(f, ms), clearTimeout: (i) => ck.q.delete(i),
    setInterval: (f, ms) => ck.set(f, ms, ms), clearInterval: (i) => ck.q.delete(i), sleep: (ms) => new Promise((r) => ck.set(r, ms)),
    swallow() {}, vec3Lib: V, caveIronPick, caveIronSkill: (d, tok) => caveIron(Object.assign({ now: () => ck.t }, d), tok),
    caveLegWaypoint: legWaypoint, caveApproachBudgetMs: approachBudgetMs,
    progressClock: (d) => caveTravel.progressClock(d, () => ck.t), approachDeadline: (t0, ms, d) => caveTravel.approachDeadline(t0, ms, d, () => ck.t), APPROACH_MAX_MS: caveTravel.APPROACH_MAX_MS, resumeTrip: caveTravel.resumeTrip, tripCut: caveTravel.tripCut, placeHeld: caveTravel.placeHeld,
    goalHeld: goalHoldLib.isHeld, _creeperHold: goalHoldLib.createHoldState(), _goalTrace: { lastInterrupter: () => 'fuite@test' },
    canSeeEntityNow: (e) => !e.hidden, escapeMaster: () => sb.alert, handBusy: () => sb.alert || sb.busy, _waterLock: { holder: () => null },
    _skelRushBusy: false, _imminentBusy: false, _escaping: false, panicInFlight: false, _ironCaveCache: null,
    stopMotion() { pf.setGoal(null); },
    withSearchRadius: require('./movement').withSearchRadius, ROUTE_SEARCH_RADIUS: require('./movement').ROUTE_SEARCH_RADIUS, creeperZoneNow: () => sb.zone || null,
    Movements: function () {}, withTempMovements: async (b, M, t, fn) => { const c = pf.canDig; pf.canDig = t.canDig; try { return await fn(); } finally { pf.canDig = c; } },
    pfGoals: { GoalNear: function (x, y, z, r) { Object.assign(this, { x, y, z, r }); }, GoalNearXZ: function (x, z, r) { Object.assign(this, { x, z, r }); } },
    MOUNTAIN_ROUTE_MIN: 8, _mountainRoute: async () => {},               // le trajet calculé a ses tests (index.mountainmine.test.js)
    openNeighborOf: () => null, boundedTask: async (start, ms, q) => start(q.parent),
    tunnelTo: async (b, t, q) => { sb.tunnels++; sb.tunnelAt = sb.at(); sb.tunnelOpts = q; if (t.y - pos.y > 2 + (q.climb || 0)) return { ok: false, reason: 'target_above' }; await sb.sleep(6000); if (o.tunnel === false) return { ok: false, reason: 'lava_ahead' }; Object.assign(pos, { x: t.x - 2, y: t.y, z: t.z }); return { ok: true }; },
    rebuildPickHere: async (w) => {
      if (items.some((i) => /_pickaxe$/.test(i.name))) return true;
      if (o.noMatter) return false;
      await sb.sleep(2000); sb.rebuilt.push(w); items.push({ name: 'stone_pickaxe', count: 1 });
      return true;
    },
    // Trajet calculé (_caveRouteTo) : `o.route(minerais, réglages)` rend le trajet ; sans elle, aucun trajet et l'approche d'avant.
    ...(o.route ? {
      routeToOre: async (cell, from, ores_, q) => { sb.asked.push({ ores: ores_.slice(), q, cell }); return o.route(ores_, q, sb); }, asked: [], _routeCell: () => () => 7, _routeSnags: routeSnags(), refusedSteps, SCAFFOLD: ['cobblestone'], routeMoves: () => ({}),
      routeGoal: (G, r) => { const e = r.path[r.path.length - 1]; const g = { x: e.x, y: e.y, z: e.z, r: 0, route: true }; g.heuristic = (n) => 8 * Math.hypot(n.x - e.x, n.y - e.y, n.z - e.z); return g; },
      nightUndergroundNow: () => !!o.nuit, nightLockdownNow: () => !!o.nuit, nightTuckedNow: () => false, caveNightSeal: async () => { sb.sealed = (sb.sealed || 0) + 1; },
    } : { _caveRouteTo: async () => false }),
    ...(o.stair ? { descendDiagonal: o.stair, descentSurvivalTick: async () => {}, caveNightSeal: async () => {} } : { _caveStairTo: async () => ({ tried: false }) }), ironCaveCtx: () => ({ key: 'cave:1', x: ores[0].x, y: ores[0].y, z: ores[0].z, count: ores.length, dist: 30, ores }),
    _beatNow: () => { sb.beats = (sb.beats || 0) + 1; }, _teamClaims: { tryClaim: () => true, refresh: () => { sb.refreshed = (sb.refreshed || 0) + 1; }, release: () => { sb.released = (sb.released || 0) + 1; } }, taskToken: { cancelled: false },
    isInWater: () => false, escapeWater: async () => {}, _diamondFaceVisible: () => true, isLumberjackObjective: () => true,
    floodFillVein: async (b, q) => { sb.digs.push(sb.at()); left.delete([q.x, q.y, q.z].join(',')); items.push({ name: 'raw_iron', count: 1 }); }, branchSurvivalTick: async () => {}, _caveTorch: async () => {},
    _caveBudgetRecord: (r) => { sb.book = caveIronPick.caveBudgetRecord(sb.book, { why: r.reason || 'done', iron: r.iron_got, took_s: r.took_s }, ck.t); sb.budget = sb.book.attempts.map((a) => a.why); }, noteCaveTried: (c, why) => sb.noted.push(why),
    bot: {
      health: 20, _worldKey: 'overworld', pvp: { target: null }, look: async () => {}, entity: { position: pos }, entities: {}, _mcaMoves: { getNeighbors: (q) => [{ x: q.x + 1, y: q.y, z: q.z }] }, inventory: { items: () => items }, canSeeBlock: () => true,
      blockAt: (q) => ({ name: left.has([q.x, q.y, q.z].join(',')) ? 'iron_ore' : 'stone' }), pathfinder: pf,
    },
  };
  goalHoldLib.installGoalHold(pf, sb._creeperHold, () => ck.t);
  ck.set(() => {                                                // le corps du bot : 100 ms par pas
    const g = pf.goal;
    if (!g) return;
    const w = g.flee ? 5 : (o.way ? o.way(g, pf.canDig, sb) : 1);
    if (typeof w === 'string') {
      if (ck.t - pf.since < (w === 'Timeout' ? 5000 : 1000)) return;
      for (const q of [...waiting]) if (q.g === g) q.end(err(w, w === 'Timeout' ? 'Took to long to decide path to goal!' : 'No path to the goal!'));
      return;
    }
    const d = Math.hypot(g.x + 0.5 - pos.x, (g.y == null ? 0 : g.y - pos.y), g.z + 0.5 - pos.z);
    const step = Math.min(w / 10, d);
    if (d > 0) { pos.x += (g.x + 0.5 - pos.x) / d * step; pos.z += (g.z + 0.5 - pos.z) / d * step; if (g.y != null) pos.y += (g.y - pos.y) / d * step; }
    if (d - step <= g.r + 0.5) { pf.goal = null; for (const q of [...waiting]) q.end(); }
  }, 100, 100);
  /** Une fuite de creeper à `s` secondes, `ms` de long : verrou, but de fuite, puis verrou rendu sans reposer le but du trajet. */
  sb.flee = (s, ms = 3000, away = 6) => ck.set(() => {
    sb.alert = 'creeper';
    goalHoldLib.hold(sb._creeperHold, ck.t + ms, 'creeper');
    goalHoldLib.holdSetGoal(pf, sb._creeperHold, { flee: true, x: pos.x - away, z: pos.z, r: 0 });
    ck.set(() => { goalHoldLib.holdSetGoal(pf, sb._creeperHold, null); sb.foreign += goalHoldLib.release(sb._creeperHold); sb.alert = null; }, ms);
  }, s * 1000);
  vm.createContext(sb);
  const opt = (re) => (SRC.match(re) || []).slice(0);           // absents de l'ancien code : le test montre alors SON comportement
  vm.runInContext("'use strict';\n" + [line('_tpCount'), line('_caveTripBusy'), line('_caveDown'), ...opt(/^let _caveWay = .+$/m), line('_caveInterrupts'), line('CAVE_INTERRUPT_WINDOW_MS'), line('CAVE_PULLED_AWAY'),
    ...opt(/^const CAVE_(?:WALK_IDLE|DIG_IDLE|LEG_IDLE|CALM|SAME_ALERT)_MS = .+$/mg), ...opt(/^let _caveCutAt = .+$/m), ...opt(/^let _routeBusy = .+$/m), ...opt(/^const ROUTE_STALL_MS = .+$/m),
    ...['withTimeout', 'caveTravelVerdict', 'caveInterruptCause', '_caveLegsTo', '_caveSettle', '_caveGotoOre', 'runCaveIron',
      'diamondCaveGoto', '_mountainGo', '_mountainReach', '_mountainGoto', ...(o.stair ? ['_caveStairTo'] : []), ...(o.route ? ['_routePlan', '_routeMissed', '_routeRadius', '_caveRouteTo'] : [])].map(fnSrc),
    ...opt(/^const CAVE_ROUTE_(?:BOX|CELLS) = .+$/mg), 'this.state = () => ({ down: _caveDown && Object.assign({}, _caveDown), routing: _routeBusy });',
    ...['_caveAlert', '_caveGo', '_caveResumable'].filter((n) => new RegExp(`^(?:async )?function ${n}\\(`, 'm').test(SRC)).map(fnSrc),
    'this.go = runCaveIron; this.gotoOre = _caveGotoOre; this.diamond = diamondCaveGoto; this.mountain = _mountainGoto; this.tp = () => { _tpCount++; }; this.way = () => (typeof _caveWay === "undefined" ? null : _caveWay);',
    'if (typeof _caveGo === "function") this.caveGo = _caveGo; if (typeof _caveRouteTo === "function") this.routeTo = _caveRouteTo;'].join('\n'), sb);
  return sb;
}
const of = (sb, t) => sb.events.filter((e) => e.type === t);

// ═════════════════════ 1. une alerte ne finit pas le trajet ════════════════════════════════════════
test('creeper à mi-chemin : le trajet attend la fin de la fuite, repart vers la même grappe et mine', async () => {
  const sb = world();
  sb.flee(10);
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.strictEqual(of(sb, 'cave_target').length, 1);
  assert.strictEqual(sb.foreign, 0, 'aucun but posé pendant la fuite');
  const e = of(sb, 'cave_resume');
  assert.deepStrictEqual(e.map((x) => x.act), ['go']);
  assert.ok(e[0].by && e[0].alert === 'creeper' && Number.isFinite(e[0].waited_ms));
  assert.deepStrictEqual([sb.budget, sb.noted], [['done'], ['done']]);
  assert.ok(sb.digs[0] < 60, `miné à ${sb.digs[0]} s`);
});

// carteE21/NethBot1 1,84, carteE22/NethBot2 1,87, carteE7/NethBot3 1,33 (24/12) : le trajet repartait 0,5 s après l'arrêt, au milieu de la pose.
test('un muret contre un archer à mi-chemin : le trajet attend qu il soit posé, puis repart vers la même grappe et mine', async () => {
  const sb = world();
  Object.assign(sb, { eatLockActive: () => false, duelActive: () => false, _lavaExit: null, _creeperFlee: null, _witchFlee: null, _meleePillar: null });
  vm.runInContext(fnSrc('handBusy'), sb);                       // le vrai
  let during = 0, x0 = null, x1 = null;
  sb.ck.set(() => {
    sb.stopMotion(); x0 = sb.pos.x;
    sb.bot._mcaCoverInFlight = Promise.resolve();
    const seen = sb.ck.set(() => { if (sb.bot.pathfinder.goal) during++; }, 100, 100);
    sb.ck.set(() => { sb.bot._mcaCoverInFlight = null; x1 = sb.pos.x; sb.ck.q.delete(seen); }, 2500);
  }, 10000);
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual([during, x1], [0, x0], 'il ne bouge pas pendant la pose');
  assert.deepStrictEqual(of(sb, 'cave_resume').map((e) => [e.act, e.alert]), [['go', 'cover']]);
  assert.deepStrictEqual([sb.budget, sb.noted], [['done'], ['done']], 'une pause, pas un abandon');
});

test('la sortie nourriture attend dès la moitié du trajet, puis pendant le minage ; plus après', async () => {
  const seen = [];
  const sb = world({ way: (g, dig, s) => { const w = s.way(); seen.push([Math.round(w.dist()), foodWaits({ food: 12, hp: 20, d0: w.d0, d: w.dist(), mining: w.mining })]); return 1; } });
  const vein = sb.floodFillVein;
  let mining = null;
  sb.floodFillVein = async (...a) => { mining = sb.way().mining; return vein(...a); };
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true);
  const d0 = seen[0][0];
  assert.ok(seen.every(([d, w]) => Math.abs(d - d0 / 2) <= 1 || w === (d < d0 / 2)), JSON.stringify(seen));
  assert.ok(seen.some(([, w]) => w) && seen.some(([, w]) => !w));
  assert.strictEqual(mining, true);
  assert.strictEqual(sb.way(), null);
});

test('alerte déjà là au départ : rien n\'est posé avant sa fin', async () => {
  const sb = world();
  sb.flee(0, 4000);
  await sb.ck.run(sb.sleep(200));
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sb.foreign, 0);
});

test('alerte pendant l\'approche d\'un minerai de la grappe : il n\'est pas sauté', async () => {
  const sb = world({ ores: [{ material: 'iron_ore', x: 10, y: 40, z: 0 }, { material: 'iron_ore', x: 22, y: 40, z: 0 }] });
  sb.flee(12);
  await sb.ck.run(sb.go());
  assert.strictEqual(sb.digs.length, 2, JSON.stringify(sb.events));
});

test('chassé à chaque retour : 3 reprises sans s\'être rapproché, puis la grappe est laissée tout de suite', async () => {
  const sb = world({ way: (g, dig, s) => { if (s.pos.x > 12 && !s.alert) s.flee(0, 3000, 8); return 2; } });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.reason, 'interrupted');
  const e = of(sb, 'cave_resume');
  assert.deepStrictEqual([e.length, e[e.length - 1].act, e[e.length - 1].why], [4, 'stop', 'no_progress']);
  assert.deepStrictEqual(sb.noted, ['interrupted'], 'mise de côté sans attendre une 2e coupure');
  assert.deepStrictEqual([sb.released, sb.beats, of(sb, 'cave_held').map((x) => [x.why, x.cuts])], [undefined, 1, [['no_progress', 4]]], 'réservation gardée, équipiers prévenus');
  assert.ok(sb.at() < 90, `${sb.at()} s`);
});

// Entre deux calculs de chemin, un bot qui poursuit un zombie paraît à l'arrêt : le trajet lui reprenait le but (`pvp_dropped goal_taken`).
test('combat engagé (cible pvp hostile et visible) : on repart après lui, pas entre deux pas de la poursuite', async () => {
  const sb = world();
  sb.ck.set(() => { sb.bot.pvp.target = { kind: 'Hostile mobs', name: 'zombie' }; sb.bot.pathfinder.setGoal(null); }, 10000);
  let after = null;
  sb.ck.set(() => { sb.bot.pvp.target = null; after = sb.pos.x; }, 17000);
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.ok(after < 12, `reparti pendant le combat : x ${after}`);
  assert.deepStrictEqual(of(sb, 'cave_resume').map((e) => [e.act, e.alert]), [['go', 'fight']]);
  for (const t of [{ kind: 'Hostile mobs', name: 'zombie', hidden: true }, { kind: 'Passive mobs', name: 'cow' }]) {
    const s2 = world();
    s2.bot.pvp.target = t;                                     // derrière la roche, ou une chasse oubliée : pas un combat
    assert.strictEqual((await s2.ck.run(s2.go())).ok, true);
    assert.strictEqual(of(s2, 'cave_resume').length, 0);
  }
});

test('téléporté ou blessé (moins de 10 PV) pendant l\'alerte : on ne repart pas', async () => {
  for (const hit of [(s) => s.tp(), (s) => { s.bot.health = 7; }]) {
    const sb = world();
    sb.flee(10);
    sb.ck.set(() => hit(sb), 11000);
    assert.strictEqual((await sb.ck.run(sb.go())).reason, 'interrupted');
    assert.deepStrictEqual(of(sb, 'cave_resume').map((x) => x.act), ['stop']);
    assert.deepStrictEqual(sb.noted, [], 'pas un verdict sur la grappe');
    assert.deepStrictEqual([sb.released, sb.beats], [1, undefined]);
  }
});

// carteC13 : (39,9,79) essayée trois fois en 5 min par deux bots, 172 s et une mort ; coupés 4 et 5 fois en route, elle restait la première.
test('chassé deux fois et blessé : la grappe est mise de côté dès le premier essai et la réservation reste prise', async () => {
  const sb = world();
  sb.flee(8); sb.flee(18);
  sb.ck.set(() => { sb.bot.health = 9; }, 19000);
  assert.strictEqual((await sb.ck.run(sb.go())).reason, 'interrupted');
  assert.deepStrictEqual(of(sb, 'cave_resume').map((x) => [x.act, x.why || null]), [['go', null], ['stop', 'low_hp']]);
  assert.deepStrictEqual([sb.noted, sb.released, sb.beats], [['interrupted'], undefined, 1]);
});

test('grappe vidée par un coéquipier pendant l\'alerte : on n\'y retourne pas', async () => {
  const sb = world();
  sb.flee(10);
  sb.ck.set(() => { sb.bot.blockAt = () => ({ name: 'stone' }); }, 11000);
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.reason, 'all_gone');
  assert.ok(sb.at() < 20);
  assert.deepStrictEqual(of(sb, 'ore_gone').map((e) => [e.world, e.x, e.y, e.z]), [['overworld', 30, 40, 0]], 'retiré de la carte partagée');
});

test('long trajet : la réservation est tenue en route (elle s\'éteint à 120 s)', async () => {
  const sb = world({ ores: [{ material: 'iron_ore', x: 100, y: 40, z: 0 }], way: () => 0.6 });
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.ok(sb.refreshed >= 4);
});

// ═════════════════════ 2. notre échéance n'est pas un vol ══════════════════════════════════════════
test('le vrai goto de mineflayer-pathfinder : notre propre arrêt le rejette comme un vol, le même but reposé non', async () => {
  const goto = require('mineflayer-pathfinder/lib/goto');
  const bot = new (require('node:events'))();
  bot.pathfinder = { setGoal: (g) => bot.emit('goal_updated', g, false) };
  const goal = {};
  const end = goto(bot, goal).then(() => 'arrivé', (e) => e.name);
  const soon = () => Promise.race([end, new Promise((r) => setTimeout(r, 20, 'en route'))]);
  bot.pathfinder.setGoal(goal);
  assert.strictEqual(await soon(), 'en route');
  bot.pathfinder.setGoal(null);
  assert.strictEqual(await soon(), 'GoalChanged');
});

// carteB9/NethBot3 15.9 (137 s) et carteC3/NethBot3 60.0 (85 s) : aucun réflexe, `interrupted`, jamais de galerie.
test('trajet calé à 10 blocs, personne d\'autre : percé à la main en moins de 30 s, avant les jambes, pas « interrompu »', async () => {
  const sb = world({ from: { x: 20 }, way: () => 0 });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(sb.tunnels, 1, JSON.stringify(sb.events));
  assert.ok(sb.tunnelAt < 30, `galerie à ${sb.tunnelAt} s`);
  assert.strictEqual(of(sb, 'cave_legs').length, 0);
  assert.strictEqual(typeof sb.tunnelOpts.handBusy, 'function', 'une bouchée ne casse pas la galerie');
  assert.strictEqual(r.ok, true);
});

// carteC7/NethBot1 7.0 et 9.8 : la galerie ne savait pas monter (`target_above`), et rien d'autre n'était tenté.
test('minerai 6 blocs au-dessus : la galerie y monte ; bloquée, les jambes ont leur chance', async () => {
  const above = { from: { x: 23 }, ores: [{ material: 'iron_ore', x: 30, y: 46, z: 0 }] };
  const sb = world(Object.assign({ way: () => 'Timeout' }, above));
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.strictEqual(sb.tunnels, 1);
  assert.ok(sb.digs[0] < 45, `miné à ${sb.digs[0]} s`);
  assert.deepStrictEqual(of(sb, 'cave_tunnel').map((e) => [e.ok, e.up]), [[true, 6]]);
  const wet = world(Object.assign({ tunnel: false, way: (g, dig, s) => (dig && of(s, 'cave_legs').length ? 1 : 'Timeout') }, above));
  assert.strictEqual((await wet.ck.run(wet.go())).ok, true, JSON.stringify(wet.events));
  assert.strictEqual(of(wet, 'cave_legs').length, 1);
});

test('galerie arrêtée par la lave à 10 blocs : les jambes ont leur chance', async () => {
  const sb = world({ from: { x: 20 }, way: () => 'NoPath', tunnel: false });
  assert.strictEqual((await sb.ck.run(sb.go())).reason, 'unreachable');
  assert.strictEqual(of(sb, 'cave_reach')[0].steps, 'walk>dig>tunnel>legs');
  assert.ok(sb.at() < 30, `${sb.at()} s`);
});

test('calé loin de tout : « inatteignable » en moins de 60 s, jamais « interrompu », et l\'événement dit ce qui a été tenté', async () => {
  const sb = world({ way: () => 0 });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.reason, 'unreachable');
  assert.ok(sb.at() < 60, `${sb.at()} s`);
  const e = of(sb, 'cave_reach');
  assert.strictEqual(e.length, 1);
  assert.deepStrictEqual([e[0].ok, e[0].steps], [false, 'walk>dig>legs']);
});

test('même défaut vers un diamant et vers le fer de montagne : notre échéance laisse leur chance aux jambes de 8 blocs', async () => {
  for (const go of ['diamond', 'mountain']) {
    const sb = world({ way: () => 0 });
    const r = await sb.ck.run(sb[go]({ x: 30, y: 40, z: 0 }, { cancelled: false }, 240000));
    assert.deepStrictEqual([r.reached, r.interrupted], [false, false], go);
    assert.strictEqual(of(sb, 'cave_legs').length, 1, go);
  }
});

test('but refusé par un verrou : reposé dès qu\'il est rendu, le bot ne reste pas planté jusqu\'à notre échéance', async () => {
  const sb = world();
  const errs = [];
  goalHoldLib.hold(sb._creeperHold, sb.ck.t + 4000, 'melee_pillar');   // rendu sans reposer le dernier but refusé
  await sb.ck.run(sb.caveGo({ x: 12, y: 40, z: 0, r: 1 }, 60000, errs, { x: 12, y: 40, z: 0 }, 15000));
  assert.ok(sb.pos.x > 9 && sb.at() < 25, `x ${sb.pos.x} à ${sb.at()} s`);
  assert.deepStrictEqual(errs, []);
});

test('un but refusé par l\'A* ne reste pas posé : il poussait le bot pendant la galerie à la main', async () => {
  const sb = world({ from: { x: 21.5 }, way: () => 'NoPath' });
  const tunnel = sb.tunnelTo;
  sb.tunnelTo = async (...a) => { sb.goalInTunnel = sb.bot.pathfinder.goal; return tunnel(...a); };
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true);
  assert.strictEqual(sb.goalInTunnel, null);
  assert.ok(sb.tunnelAt < 10, 'trois refus en une seconde chacun : la galerie part aussitôt');
});

// ═════════════════════ 3. tant que ça avance, on continue ══════════════════════════════════════════
test('trajet lent (0,5 bloc/s, 95 blocs) : pas coupé à 60 s, arrivé', async () => {
  const sb = world({ ores: [{ material: 'iron_ore', x: 95, y: 40, z: 0 }], way: (g, dig) => (g.z === undefined || dig ? 0.5 : 'NoPath') });
  sb.pos.y = 39;
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
});

test('« Took to long to decide path » vers un but lointain → jambes de 8 blocs, sans attendre', async () => {
  const sb = world({ way: (g, dig, s) => (Math.abs(g.x - s.pos.x) > 12 ? 'Timeout' : dig ? 1 : 'NoPath') });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.strictEqual(of(sb, 'cave_legs').length, 1);
});

test('pioche cassée en route : refaite sur place et le trajet finit ; sans matière, coupé et non « inatteignable »', async () => {
  const breaks = (g, dig, s) => {
    if (!s.items.some((i) => /_pickaxe$/.test(i.name))) return 'Timeout';           // à mains nues, l'A* cherche sans fin
    if (s.pos.x > 14 && !s.broke) { s.broke = true; s.items.splice(s.items.findIndex((i) => /_pickaxe$/.test(i.name)), 1); }
    return dig ? 1 : 'NoPath';
  };
  const sb = world({ way: breaks });
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.strictEqual(sb.rebuilt.length, 1);
  const no = world({ way: breaks, noMatter: true });
  assert.strictEqual((await no.ck.run(no.go())).reason, 'interrupted');
  assert.deepStrictEqual(no.noted, []);
  assert.ok(no.at() < 45, `${no.at()} s`);
});

// ═════════════════════ 4. l'escalier ═══════════════════════════════════════════════════════════════
/** Escalier joué marche par marche ; `stop(n, y)` rend l'échec du n-ième appel, ou rien. */
const stairs = (stop) => {
  let n = 0;
  return async (b, opts) => {
    n++;
    for (;;) {
      if (opts.stopWhen()) return { ok: true, stopped: true };
      const r = await stop(n, b.entity.position.y);
      if (r) return r;
      await b.sleep(2000);
      b.entity.position.y -= 1; b.entity.position.x += 1;
    }
  };
};

test('escalier coupé par un duel à mi-pente : repris d\'où l\'on est, pas « raté » (30 min de mise de côté)', async () => {
  let sb = null;
  sb = world({ from: { y: 70 }, stair: stairs(async (n, y) => {
    if (n > 1 || y > 55) return null;
    sb.busy = 'duel';
    sb.ck.set(() => { sb.busy = null; }, 22000);
    await sb.sleep(20000);
    return { ok: false, reason: 'dig_failed', err: 'Digging aborted' };
  }) });
  sb.bot.sleep = sb.sleep;
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual(of(sb, 'cave_stair_done').map((e) => [e.reached, e.alert]), [[false, 'duel'], [true, undefined]]);
  assert.deepStrictEqual(of(sb, 'cave_resume').map((e) => [e.act, e.alert]), [['go', 'duel']]);
  assert.deepStrictEqual(sb.noted, ['done']);
});

test('escalier arrêté par l\'eau, même en plein duel : c\'est le terrain, autre cap puis « raté »', async () => {
  let sb = null;
  let calls = 0;
  sb = world({ from: { y: 70 }, way: () => 'NoPath', stair: stairs(async () => { calls++; sb.busy = 'duel'; sb.ck.set(() => { sb.busy = null; }, 3000); return { ok: false, reason: 'water_ahead' }; }) });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.reason, 'stair_missed', JSON.stringify(sb.events));
  assert.strictEqual(calls, 3);
});

// 23/12, pausep1/NethBot2 14.5, carteC11/NethBot1 11.5 et 18.5 : approche refusée (« No path to the goal! »), but resté posé. Le pathfinder
// creusait son propre chemin pendant l'escalier et coupait chaque coup de pioche : 18 escaliers sur 173 perdus sans une marche.
test('marche vers l\'escalier refusée : son but ne reste pas posé pendant qu\'on creuse ; calée, elle rend la main en 10 s', async () => {
  const start = async (way) => {
    let sb = null;
    const seen = {};
    sb = world({ from: { x: -20, y: 70 }, way: (g) => (g.y == null ? way : 1), stair: stairs(async () => {
      if (seen.at === undefined) Object.assign(seen, { at: sb.at(), goal: sb.bot.pathfinder.goal });
      return null;
    }) });
    sb.bot.sleep = sb.sleep;
    assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
    return seen;
  };
  assert.deepStrictEqual(await start('NoPath'), { at: 1, goal: null });
  const stuck = await start(0);
  assert.strictEqual(stuck.goal, null);
  assert.ok(stuck.at <= 12, `carteC11/NethBot3 3.2 : 59 s contre un mur ; ici ${stuck.at} s`);
});

test('descendu trop bas, remontée refusée : pas de but fantôme pendant le minage', async () => {
  const goals = [];
  const sb = world({ from: { x: 28, y: 48 }, way: () => 'NoPath', stair: async (b) => { b.entity.position.y = 37; return { ok: true }; } });
  const mine = sb.floodFillVein;
  sb.floodFillVein = async (b, q) => { goals.push(b.pathfinder.goal); return mine(b, q); };
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.strictEqual(of(sb, 'cave_stair_done')[0].overshot, true);
  assert.deepStrictEqual(goals, [null]);
});

// ═════════════════════ 5. qui d'autre coupait ══════════════════════════════════════════════════════
test('câblage : ni rappel à la base ni verdict de zone en plein trajet vers le fer, ni rappel d\'un mineur à son chantier', () => {
  const timer = SRC.slice(SRC.indexOf('// ENFORCEMENT confine no-give'), SRC.indexOf('// VERDICT DE ZONE (Massii 27/07)'));
  const busy = timer.match(/const busy = [^;]+;/)[0];
  assert.match(busy, /_caveTripBusy \|\| _furnaceJobBusy \|\| atWorkSite\(\{ pos: p, work: _workSet \? _workPos : null \}\)/);
  const zone = fnSrc('checkZoneVerdict');
  const at = (x) => { const i = zone.indexOf(x); assert.ok(i > 0, x); return i; };
  // Le fer miné reste relevé chaque minute (perdu à la mort, il compterait zéro pour la zone) ; seul le jugement attend.
  assert.ok(at('sampleZoneIron()') < at('if (_caveTripBusy || _mountainBusy) return;') && at('if (_caveTripBusy || _mountainBusy) return;') < at('migrateZone('));
});

// ═════════════════════ 6. une alerte = une coupure ═════════════════════════════════════════════════
test('deux essais coupés sous la même alerte ne comptent qu\'une fois contre la grappe ; jamais dans le budget de grottes', async () => {
  const sb = world();
  sb.caveIronSkill = async () => ({ ok: false, reason: 'interrupted', iron_got: 0, took_s: 1 });
  const cut = async (s) => { await sb.ck.run(sb.sleep(s * 1000)); await sb.ck.run(sb.go()); };
  await cut(0); await cut(11); await cut(11);
  assert.deepStrictEqual([sb.budget, sb.noted], [[], []]);
  await cut(40);
  assert.deepStrictEqual([sb.budget, sb.noted], [[], ['interrupted']], 'à 60 s d\'écart : l\'endroit est tenu, mise de côté');
});

// ═════════════════════ 7. le trajet calculé (oreRoute.js) ══════════════════════════════════════════
// 21 vrais départs rejoués au banc (cartes B et D) : 883 s par l'escalier et la galerie, 511 s par le plus court en secondes.
/** Un trajet droit jusqu'à `to` : une case par bloc, `s` secondes par case, `dy` : hauteur de la case i. */
const straight = (from, to, { places = 0, s = 0.2, y = () => 40 } = {}) => {
  const n = to.x - from.x; const path = []; for (let i = 0; i <= n; i++) path.push({ x: from.x + i, y: y(i), z: to.z });
  return { path, rest: path.map((_, i) => (n - i) * s), opens: 3, places, cells: 900 };
};

test('trajet calculé : il mène au minerai le plus vite atteint, sans escalier ; la grappe se mine à partir de celui-là', async () => {
  const ores = [{ material: 'iron_ore', x: 30, y: 40, z: 0 }, { material: 'iron_ore', x: 40, y: 40, z: 0 }];
  const seen = [];
  const sb = world({ ores, stair: async () => { throw new Error('pas d\'escalier'); }, way: () => { seen.push(sb.state().routing); return 4; }, route: () => straight({ x: 0 }, { x: 39, z: 0 }) });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual(sb.asked[0].ores.map((q) => q.x), [30, 40], 'tous les minerais de la grappe sont des arrivées');
  assert.ok(sb.asked[0].q.box.down >= 64 && sb.asked[0].q.maxCells > 16000 && sb.asked[0].q.maxS === 90);
  const e = of(sb, 'cave_route');
  assert.deepStrictEqual([e.length, e[0].ok, e[0].est_s, e[0].opens], [1, true, 8, 3]);
  assert.strictEqual(of(sb, 'cave_stair').length, 0);
  assert.deepStrictEqual(of(sb, 'ore_mined').map((q) => q.x), [40, 30], 'le plus proche de l\'arrivée d\'abord');
  assert.ok(seen[0] === true && sb.state().routing === false, 'la main est au trajet, puis rendue');
});

test('aucun trajet, ou il faudrait plus de blocs qu\'en poche : l\'approche d\'avant prend la suite', async () => {
  for (const route of [() => null, () => straight({ x: 0 }, { x: 29, z: 0 }, { places: 4 })]) {
    const sb = world({ route });
    assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
    assert.deepStrictEqual(of(sb, 'cave_route').map((e) => [e.ok, e.est_s]), [[null, null]]);
  }
});

// Zone d'un creeper sur le trajet : le vrai chemin dépasse le plafond général (« No path » alors qu'il existe).
for (const [zone, radius] of [[[{ x: 9, y: 40, z: 2 }], 1200], [null, 256]]) {
  test(`trajet calculé, ${zone ? 'un creeper fui il y a peu : le plafond de recherche est levé pendant le trajet, puis revient' : 'aucun creeper : le plafond ne bouge pas'}`, async () => {
    const seen = [];
    const sb = world({ route: () => straight({ x: 0 }, { x: 29, z: 0 }), way: (g) => { if (g.route) seen.push(sb.bot.pathfinder.searchRadius); return 4; } });
    sb.zone = zone;
    sb.bot.pathfinder.searchRadius = 256;
    assert.strictEqual(await sb.ck.run(sb.routeTo([{ x: 30, y: 40, z: 0 }], { cancelled: false }, [])), true, JSON.stringify(sb.events));
    assert.ok(seen.length && seen.every((r) => r === radius), JSON.stringify(seen.slice(0, 3)));
    assert.strictEqual(sb.bot.pathfinder.searchRadius, 256);
  });
}

test('trajet calculé qui cale : 15 s, puis l\'approche d\'avant ; ni vol de but ni grappe mise de côté', async () => {
  const sb = world({ route: () => straight({ x: 0 }, { x: 29, z: 0 }), way: (g) => (g.route ? 0 : 3) });
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  const e = of(sb, 'cave_route')[0];
  assert.deepStrictEqual([e.ok, e.why], [false, 'OwnTimeout']);
  assert.ok(e.took_ms <= 17000, e.took_ms + ' ms');
  assert.deepStrictEqual([sb.noted, sb.state().routing], [['done'], false]);
});

test('creeper pendant le trajet calculé : il se recalcule d\'où l\'on est, pas de galerie entre les deux', async () => {
  const sb = world({ route: (ores, q, w) => straight({ x: Math.floor(w.pos.x) }, { x: 29, z: 0 }), way: () => 2 });
  sb.flee(5);
  const r = await sb.ck.run(sb.go());
  assert.strictEqual(r.ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual(of(sb, 'cave_route').map((e) => e.ok), [false, true]);
  assert.strictEqual(of(sb, 'cave_resume')[0].act, 'go');
  assert.strictEqual(sb.foreign, 0, 'aucun but posé pendant la fuite');
  assert.strictEqual(sb.tunnels, 0);
});

test('emporté loin du filon entre deux minerais : il y revient par un trajet calculé, pas à coups de galerie', async () => {
  const ores = [{ material: 'iron_ore', x: 30, y: 40, z: 0 }, { material: 'iron_ore', x: 33, y: 40, z: 0 }];
  const sb = world({ ores, tunnel: false, route: (list, q, w) => straight({ x: Math.floor(w.pos.x) }, { x: list[0].x - 1, z: 0 }), way: (g) => (g.route ? 4 : 0) });
  const dig = sb.floodFillVein; let swept = false;
  sb.floodFillVein = async (b, q) => { await dig(b, q); if (!swept) { swept = true; Object.assign(sb.pos, { x: 5, y: 40 }); } };
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual([sb.asked.map((a) => a.ores.length), sb.asked[1].q.maxS, of(sb, 'cave_route').map((e) => e.ok)], [[2, 1], 60, [true, true]]);
  assert.deepStrictEqual([of(sb, 'ore_mined').map((e) => e.x), sb.tunnels], [[30, 33], 0]);
});

test('trajet calculé, « No path » en route : recalculé une seule fois, d\'où il est, puis l\'approche d\'avant', async () => {
  for (const misses of [1, 2]) {
    const goals = [];
    const sb = world({ route: (ores, q, w) => straight({ x: Math.floor(w.pos.x) }, { x: 29, z: 0 }),
      way: (g) => { if (!g.route) return 3; if (!goals.includes(g)) goals.push(g); return goals.indexOf(g) < misses ? 'NoPath' : 3; } });
    assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
    assert.deepStrictEqual(of(sb, 'cave_route').map((e) => [e.ok, e.why, e.again]), [[false, 'NoPath', undefined], misses === 1 ? [true, undefined, true] : [false, 'NoPath', true]]);
    assert.strictEqual(sb.asked.length, 2);
    assert.deepStrictEqual(sb.noted, ['done']);
  }
});

test('trajet calculé : ni par l\'endroit qui en a arrêté deux, ni en posant là où le serveur refuse', async () => {
  const sb = world({ route: () => straight({ x: 0 }, { x: 29, z: 0 }), way: () => 0 });
  sb.bot._mcaNoPlace = (x, y, z) => x === 5 && y === 40 && z === 0;
  for (let i = 0; i < 3; i++) assert.strictEqual(await sb.ck.run(sb.routeTo([{ x: 30, y: 40, z: 0 }], { cancelled: false }, [])), false);
  assert.deepStrictEqual(of(sb, 'cave_route').map((e) => e.why), ['OwnTimeout', 'OwnTimeout', 'OwnTimeout']);
  assert.deepStrictEqual([sb.asked[0].q.noPut(5, 40, 0), sb.asked[0].q.noPut(6, 40, 0)], [true, false]);
  assert.deepStrictEqual(sb.asked.map((q) => q.cell(0, 40, 0) === 7), [true, true, false], 'fermé au troisième');
  assert.strictEqual(sb.asked[2].cell(3, 40, 0), 7, 'cet endroit seulement');
});

test('trajet calculé qui s\'enterre : la nuit le sait (là où il descend, puis rien), et il se referme une fois arrivé', async () => {
  const down = [];
  const route = () => straight({ x: 0 }, { x: 29, z: 0 }, { y: (i) => 40 - Math.max(0, i - 15) });
  const sb = world({ ores: [{ material: 'iron_ore', x: 30, y: 26, z: 0 }], route, way: () => { down.push(sb.state().down); return 4; } });
  const seal = sb.caveNightSeal; let at = null;
  sb.caveNightSeal = async () => { at = sb.state().down; return seal(); };
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual([down[0].y0, down[0].top, down[0].start.x, down[0].start.y, down[0].dig], [40, 40, 18, 37, false]);
  assert.deepStrictEqual([at.start, at.top, sb.sealed], [null, 40, 1]);
  const flat = world({ route: () => straight({ x: 0 }, { x: 29, z: 0 }) });
  await flat.ck.run(flat.go());
  assert.strictEqual(flat.sealed, undefined, 'à plat : rien à refermer');
});

test('la nuit dans sa poche : pas de trajet calculé, le plus court passerait dehors', async () => {
  const sb = world({ nuit: true, route: () => straight({ x: 0 }, { x: 29, z: 0 }) });
  assert.strictEqual((await sb.ck.run(sb.go())).ok, true, JSON.stringify(sb.events));
  assert.deepStrictEqual([sb.asked.length, of(sb, 'cave_route').length], [0, 0]);
});

test('minerai quatre blocs au-dessus, en vue et à portée de pioche : on y est, sans un pas de plus', async () => {
  const sb = world({ ores: [{ material: 'iron_ore', x: 1, y: 44, z: 2 }] });      // carte B, 117,31,42 : 14 s de détours au pied du minerai
  assert.strictEqual(await sb.ck.run(sb.gotoOre({ x: 1, y: 44, z: 2 }, { cancelled: false }, [], 30000, { tunnel: true })), true);
  assert.strictEqual(sb.at(), 0);
  sb._diamondFaceVisible = () => false;
  await sb.ck.run(sb.gotoOre({ x: 1, y: 44, z: 2 }, { cancelled: false }, [], 30000, { tunnel: true }));
  assert.ok(sb.at() > 0, 'caché : il s\'approche');
});

// ═════════════════════ 8. l'approche d'un diamant ══════════════════════════════════════════════════
// 25/12, 6 parties : 21 approches coupées à l'échéance (30 min), 7 sur 8 avançaient encore, à moins de 11 blocs du diamant.
const approach = async (o, x = 45, y = 40) => {
  const sb = world(o);
  const r = await sb.ck.run(sb.diamond({ x, y, z: 0 }, { cancelled: false }));
  return { sb, at: sb.at(), left: Math.round(Math.hypot(sb.pos.x - x, sb.pos.y - y)), r: [r.reached, r.interrupted, r.why] };
};

test('45 blocs à 0,4 bloc/s, creusage compris : plus coupée à 90 s, elle arrive', async () => {
  const { at, left, r } = await approach({ way: (g, dig) => (dig ? 0.4 : 'NoPath') });
  assert.deepStrictEqual(r, [true, false, 'legs']);
  assert.ok(left <= 6 && at < 115, `à ${at} s, reste ${left}`);
});

test('calée à 20 blocs : coupée au budget d’aujourd’hui', async () => {
  const { at, left, r } = await approach({ way: (g, dig, s) => (s.pos.x < 25 ? 1 : 0) });
  assert.deepStrictEqual([r.slice(0, 2), left], [[false, false], 20]);
  assert.ok(at <= 90, `${at} s`);
});

test('jamais plus de 180 s, même en avançant toujours, escalier et remontée compris', async () => {
  const slow = await approach({ way: (g, dig) => (dig ? 0.2 : 'NoPath') }, 60);
  assert.deepStrictEqual([slow.at, slow.r], [180, [false, false, 'timeout']], `reste ${slow.left}`);
  // Un escalier sans fin, puis un autre qui dépasse le diamant à 170 s : la remontée ne prend que ce qui reste.
  const stair = (secs) => async (b, q, tk) => {
    for (let k = 0; k < secs / 2 && !tk.cancelled; k++) await b.sleep(2000);
    b.entity.position.y = 20;
    return tk.cancelled ? { ok: false, reason: 'cancelled' } : { ok: true };
  };
  for (const secs of [400, 170]) {
    const o = { from: { y: 80 }, way: () => 0, stair: stair(secs) };
    const sb = world(o);
    sb.bot.sleep = sb.sleep;
    const r = await sb.ck.run(sb.diamond({ x: 8, y: 30, z: 0 }, { cancelled: false }));
    assert.deepStrictEqual([r.reached, r.interrupted, r.why], [false, false, 'timeout']);
    assert.ok(sb.at() <= 182, `${secs} s d’escalier : ${sb.at()} s`);
  }
});
