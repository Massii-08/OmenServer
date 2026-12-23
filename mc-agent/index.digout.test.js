'use strict';
// CÂBLAGE des correctifs du 20/10 (run 943e2c) — le VRAI texte des fonctions de index.js exécuté dans un
// bac à sable `vm` strict (identifiant hors niveau module → ReferenceError ici, pas en prod, piège #56) :
//   1. home inexistant côté serveur (NethBot1) → noté, plus adopté, escalier de repli ;
//   2. manque de bois pour un craft (NethBot2) → demande au bûcheron ; pioche : plus d'échec muet ;
//   3. armure des cartographes PAR LOTS (NethBot2, 11 lingots).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const homewarp = require('./homewarp');
const { HOME_SAFE, HOME_WORK, SAFE_HOME_MIN_Y } = require('./homes');
const { isOutside } = require('./skills/digOut');
const J = require('./jamEscalate');
const L = require('./lumberjack');
const { buildCtxInv } = require('./goals');
const { giftSetPlan, pickMapperToEquip, teamStatus } = require('./teamwork');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);
const T0 = 1_800_000_000_000;

// Monde : pierre sous y 60, air au-dessus (NethBot1 emmuré à y 40).
const blockAt = (p) => (p.y < 60 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });

function base(o = {}) {
  const clock = { t: T0 };
  const sb = {
    events: [], chat: [], clock, memo: o.memo || {}, kicked: [], started: 0,
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t },
    Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp,
    bot: {
      username: 'NethBot1',
      entity: { position: Object.assign({ x: -43.5, y: 40, z: -339.5 }, o.pos || {}) },
      blockAt: o.blockAt || blockAt,
      chat: (m) => sb.chat.push(m),
      inventory: { items: () => o.items || [] },
    },
    vec3Lib: (x, y, z) => ({ x, y, z }),
    homewarp, HOME_SAFE, HOME_WORK, SAFE_HOME_MIN_Y,
    digOutIsOutside: isOutside,
    jamLoopAtStart: J.jamLoopAtStart, jamLoopMemoWith: J.jamLoopMemoWith, jamLoopCleared: J.jamLoopCleared,
    loadBaseState: () => JSON.parse(JSON.stringify(sb.memo)),
    saveBaseState: (st) => { sb.memo = JSON.parse(JSON.stringify(st)); return true; },
    isInWater: () => false,
    _homeMissingAt: {}, _homeMissingEvAt: {}, HOME_MISSING_EVENT_EVERY_MS: 60000, SAFE_MISSING_MEMO_KEY: 'safeHomeMissingAt',
    _homeRefusedAt: {}, _safeHomeSet: true, _safeHomeSurface: true, _workSet: true, _forgetDeepWork: () => {},
    _digOutBusy: false, _digOutFailAt: 0, DIG_OUT_RETRY_MS: 180000, _migrating: false,
    world: { objective: { type: 'mapper_armor', status: 'in_progress' } },
    startAutonomous: async () => { sb.started++; },
    ...(o.extra || {}),
  };
  sb.swallow = sb.swallow || (() => {}); sb.boundedTask = sb.boundedTask || (async (start) => start(sb.taskToken));   // audit 22/12
  vm.createContext(sb);
  return sb;
}

// ─── 1. Home inexistant ─────────────────────────────────────────────────────────────────────────
test('noteHomeMissing(safe) : plus de filet supposé, mémo marqué, event throttlé', () => {
  const sb = base({ memo: { base: { x: -43, y: 40, z: -340 } } });
  run(sb, fnSrc('noteHomeMissing') + fnSrc('safeHomeKnownMissing'));
  run(sb, 'noteHomeMissing(HOME_SAFE); noteHomeMissing(HOME_SAFE);');
  assert.strictEqual(run(sb, 'safeHomeKnownMissing()'), true);
  assert.strictEqual(run(sb, '_safeHomeSet'), false);
  assert.strictEqual(run(sb, '_homeRefusedAt.safe'), T0);
  assert.strictEqual(sb.memo.safeHomeMissingAt, T0);
  assert.deepStrictEqual(sb.memo.base, { x: -43, y: 40, z: -340 }, 'fusion du mémo');
  assert.strictEqual(sb.events.filter((e) => e.type === 'home_missing').length, 1);
  run(sb, 'noteHomeMissing(HOME_WORK);');
  assert.strictEqual(run(sb, '_workSet'), false);
});

test('messagestr : « Player has not set a home. » après /home safe → noteHomeMissing(safe)', () => {
  const m = SRC.match(/const missingH = refusedH \? null : homewarp\.missingHome\(bot, msg\);\n\s*if \(missingH\) noteHomeMissing\(missingH\);/);
  assert.ok(m, 'le handler messagestr doit attribuer le message au dernier /home');
  const bot = { chat() {} };
  homewarp.goSpawn(bot);
  assert.strictEqual(homewarp.missingHome(bot, 'Player has not set a home.'), 'safe');
});

test('adoption de base : refusée quand le serveur a dit que `safe` n’existe pas', () => {
  assert.match(SRC, /if \(st0 && st0\.base && Number\.isFinite\(st0\.base\.x\) && !_safeHomeSet && !_safeGone\)/);
});

test('noteSafeHome : un /sethome safe après un home manquant → home_set_recovered + mémo nettoyé', () => {
  assert.match(fnSrc('noteSafeHome'), /home_set_recovered/);
  assert.match(fnSrc('noteSafeHome'), /delete memo\[SAFE_MISSING_MEMO_KEY\]/);
});

// ─── Escalier ───────────────────────────────────────────────────────────────────────────────────
function digSb(o = {}) {
  const sb = base(o);
  run(sb, fnSrc('kickDigOut'));
  sb.digOutAndResume = async (why) => { sb.kicked.push(why); return { ok: true }; };
  return sb;
}

test('kickDigOut : emmuré sous terre → escalier lancé', () => {
  const sb = digSb();
  assert.strictEqual(run(sb, "kickDigOut('no_home')"), true);
  assert.deepStrictEqual(sb.kicked, ['no_home']);
});

test('kickDigOut : en surface, dans l’eau, déjà en cours, ou juste après un échec → rien', () => {
  assert.strictEqual(run(digSb({ pos: { y: 70 } }), "kickDigOut('no_home')"), false);
  assert.strictEqual(run(digSb({ extra: { isInWater: () => true } }), "kickDigOut('no_home')"), false);
  assert.strictEqual(run(digSb({ extra: { _digOutBusy: true } }), "kickDigOut('no_home')"), false);
  const sb = digSb({ extra: { _digOutFailAt: T0 - 1000 } });
  assert.strictEqual(run(sb, "kickDigOut('no_home')"), false);
  assert.strictEqual(run(sb, "kickDigOut('jam_loop_repeat')"), true, 'le jam_loop répété passe outre le délai');
});

test('kickDigOut : grande grotte sous terre (ciel ouvert sur 8 blocs) → escalier quand même (y < 58)', () => {
  const cave = (p) => (p.y < 30 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  assert.strictEqual(run(digSb({ blockAt: cave }), "kickDigOut('no_home')"), true);
});

test('digOutAtSpawnIfLooping : 2e jam_loop ici → escalier au démarrage ; 1er → non', () => {
  const p = { x: -43, y: 40, z: -340 };
  const one = J.jamLoopMemoWith({}, p, T0 - 120000);
  const two = J.jamLoopMemoWith(one, p, T0 - 60000);
  const sb1 = digSb({ memo: one });
  run(sb1, fnSrc('digOutAtSpawnIfLooping'));
  assert.strictEqual(run(sb1, 'digOutAtSpawnIfLooping()'), false);
  const sb2 = digSb({ memo: two });
  run(sb2, fnSrc('digOutAtSpawnIfLooping'));
  assert.strictEqual(run(sb2, 'digOutAtSpawnIfLooping()'), true);
  assert.deepStrictEqual(sb2.kicked, ['jam_loop_repeat']);
  assert.ok(sb2.events.some((e) => e.type === 'jam_loop_repeat'));
  // et onSpawn ne lance PAS le planner en parallèle
  assert.match(SRC, /if \(!digOutAtSpawnIfLooping\(\)\) startAutonomous\(null, \{ fromSpawn: true \}\);/);
});

test('digOutAndResume : préempte, creuse, nettoie le jam_loop, relance le planner', async () => {
  const sb = base({ memo: { jamLoop: { x: -43, y: 40, z: -340, count: 2, at: T0 }, base: { x: 1 } } });
  let begun = null;
  Object.assign(sb, {
    taskCtl: { begin: (n) => { begun = n; return { cancelled: false }; } },
    _skillInFlight: 0, _autoRunners: 0, MIGRATION_PREEMPT_WAIT_MS: 30000, DIG_OUT_MAX_MS: 90000,
    sleep: async () => {}, stopMotion: () => {}, taskToken: null, _jamEsc: { count: 2 }, _jamSample: {},
    digOutSkill: async () => ({ ok: true, steps: 18, dir: { dx: 1, dz: 0 } }),
  });
  run(sb, fnSrc('digOutAndResume'));
  const r = await run(sb, "digOutAndResume('no_home')");
  assert.strictEqual(r.ok, true);
  assert.strictEqual(begun, 'dig_out');
  assert.strictEqual(sb.memo.jamLoop, undefined);
  assert.deepStrictEqual(sb.memo.base, { x: 1 });
  assert.strictEqual(sb.started, 1);
  assert.strictEqual(run(sb, '_digOutBusy'), false);
  const ev = sb.events.find((e) => e.type === 'dig_out');
  assert.strictEqual(ev.ok, true); assert.strictEqual(ev.why, 'no_home'); assert.ok('took_s' in ev && 'dir' in ev);
});

test('digOutAndResume : échec → délai avant re-tentative, planner relancé quand même', async () => {
  const sb = base();
  Object.assign(sb, {
    taskCtl: { begin: () => ({ cancelled: false }) },
    _skillInFlight: 0, _autoRunners: 0, MIGRATION_PREEMPT_WAIT_MS: 30000, DIG_OUT_MAX_MS: 90000,
    sleep: async () => {}, stopMotion: () => {}, taskToken: null, _jamEsc: null, _jamSample: null,
    digOutSkill: async () => ({ ok: false, reason: 'all_blocked:fluid', steps: 0 }),
  });
  run(sb, fnSrc('digOutAndResume'));
  await run(sb, "digOutAndResume('no_home')");
  assert.strictEqual(run(sb, '_digOutFailAt'), T0);
  assert.strictEqual(sb.started, 1);
});

test('relocateToRegion (NO_GIVE) : home manquant → escalier direct ; /home sans effet → escalier', async () => {
  const sb = base();
  Object.assign(sb, {
    NO_GIVE: true, safeHomeVeto: () => null, stopMotion: () => {}, sleep: async () => {},
    args: {}, CONFINE: null, _confineDyn: null,
  });
  sb.kickDigOut = (why) => { sb.kicked.push(why); return true; };
  run(sb, 'let _relocSeq = 0;' + fnSrc('relocateToRegion') + fnSrc('safeHomeKnownMissing'));
  sb._homeMissingAt.safe = T0;
  await run(sb, 'relocateToRegion()');
  assert.deepStrictEqual(sb.kicked, ['no_home']);
  assert.strictEqual(sb.chat.length, 0, 'aucun /home envoyé pour rien');
  delete sb._homeMissingAt.safe;
  await run(sb, 'relocateToRegion()');
  assert.deepStrictEqual(sb.chat, ['/home safe']);
  assert.deepStrictEqual(sb.kicked, ['no_home', 'relocate_no_move']);
});

test('jam-watchdog : giveUp persiste le jam_loop (fusion) ; ignoré pendant l’escalier', () => {
  assert.match(SRC, /const m = jamLoopMemoWith\(loadBaseState\(\), \{ x: p\.x, y: p\.y, z: p\.z \}, now\);/);
  assert.match(SRC, /if \(_digOutBusy\) \{ _jamSample = null; return; \}/);
});

// ─── 2. Bois manquant pour un craft ─────────────────────────────────────────────────────────────
function woodSb(o = {}) {
  const sb = base({ items: o.items, extra: o.extra });
  Object.assign(sb, {
    buildCtxInv, woodShortForFailure: L.woodShortForFailure, isWoodGoal: L.isWoodGoal,
    IS_MAPPER: !!o.mapper, isLumberjackObjective: () => !!o.lj, _nearestTable: () => null,
    waits: [],
    woodWaitStep: async (g, why) => { sb.waits.push({ g, why }); return o.wait === undefined ? { ok: true } : o.wait; },
  });
  run(sb, fnSrc('woodRequestOnShortage'));
  return sb;
}
const NB2 = [{ name: 'acacia_planks', count: 1 }, { name: 'iron_ingot', count: 11 }, { name: 'cobblestone', count: 39 }];

test('woodRequestOnShortage : gift_pick no_sticks avec 1 planche → demande au bûcheron (why tracé)', async () => {
  const sb = woodSb({ items: NB2 });
  const r = await run(sb, "woodRequestOnShortage({ name: 'gift_pick', skill: 'ensurePick' }, 'pick_recovery:no_sticks')");
  assert.deepStrictEqual(r, { ok: true });
  assert.strictEqual(sb.waits.length, 1);
  assert.strictEqual(sb.waits[0].g.skill, 'gatherLog');
  assert.strictEqual(sb.waits[0].why, 'pick_recovery:no_sticks');
});

test('woodRequestOnShortage : pas de manque, but bois, cartographe, bûcheron → null', async () => {
  assert.strictEqual(await run(woodSb({ items: [{ name: 'oak_log', count: 4 }] }),
    "woodRequestOnShortage({ name: 'gift_pick', skill: 'ensurePick' }, 'pick_recovery:no_sticks')"), null);
  assert.strictEqual(await run(woodSb({ items: NB2 }),
    "woodRequestOnShortage({ name: 'logs', skill: 'gatherLog' }, 'not_found')"), null);
  assert.strictEqual(await run(woodSb({ items: NB2, mapper: true }),
    "woodRequestOnShortage({ name: 'gift_pick', skill: 'ensurePick' }, 'pick_recovery:no_sticks')"), null);
  assert.strictEqual(await run(woodSb({ items: NB2, lj: true }),
    "woodRequestOnShortage({ name: 'gift_pick', skill: 'ensurePick' }, 'pick_recovery:no_sticks')"), null);
});

test('runSkillWithTelemetry : un échec appelle la demande de bois ; woodWaitStep trace `why`', () => {
  assert.match(fnSrc('runSkillWithTelemetry'), /const _ww = await woodRequestOnShortage\(g, r && r\.reason\);/);
  assert.match(fnSrc('woodWaitStep'), /why: why \|\| 'wood_goal'/);
  assert.match(fnSrc('_recoverPickaxeInner'), /woodWaitStep\(\{ name: 'pick_recovery', skill: 'gatherLog'/);
});

// ─── 4. Pick recovery sans garde-fou danger (NethBot2 + MapBot2, 21/10) ─────────────────────────
// Mesuré en live : le gather de bois de la récupération de pioche n'avait AUCUN prédicat `danger`,
// contrairement à gatherWoodSafely (le chemin normal de `logs`/gatherLog). Sans lui, explore() ne
// peut jamais couper tôt quand un hostile menace — les réflexes de survie (fleeFrom/creeperTick)
// coupaient le pathfinder d'explore() en boucle, rejet « The goal was changed before it could be
// completed! » sur LES 6 waypoints du 1er anneau en <100ms (`explore_summary reached:0 failedFast:6
// stuck:true`), skill bloqué 240s pour rien, et le bot a frôlé la mort (hp 0.5, NethBot2) pendant le
// thrash au lieu de se cacher comme gatherWoodSafely sait le faire.
test('_recoverPickaxeInner : le gather de bois passe un `danger` — sinon explore() ne coupe jamais face à un hostile', () => {
  assert.match(fnSrc('_recoverPickaxeInner'),
    /gather\(bot, \{ name: logNames, count: 4, explore: true, fell: true, danger: \(\) => !!woodThreatNow\(\) \}, tok\)/);
});

test('recoverPickaxe : un 2e appel ATTEND l’expédition en vol et rend SA raison (plus de `unknown` instantané)', async () => {
  const sb = base();
  let release;
  Object.assign(sb, {
    _pickRecovering: false, _pickRecoveryRun: null,
    bestPickTier: () => -1,
    _recoverPickaxeInner: () => new Promise((res) => { release = res; }),
  });
  run(sb, fnSrc('recoverPickaxe'));
  const first = run(sb, 'recoverPickaxe()');
  const second = run(sb, 'recoverPickaxe()');
  let settled = false;
  second.then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(settled, false, 'le 2e appel ne rend plus la main tout de suite');
  release({ ok: false, reason: 'pick_recovery:no_sticks' });
  assert.deepStrictEqual(await second, { ok: false, reason: 'pick_recovery:no_sticks' });
  assert.deepStrictEqual(await first, { ok: false, reason: 'pick_recovery:no_sticks' });
  assert.strictEqual(run(sb, '_pickRecovering'), false);
  assert.ok(sb.events.some((e) => e.type === 'pick_recovery_join'));
});

// ─── 3. Armure des cartographes par lots ────────────────────────────────────────────────────────
function giftSb(o = {}) {
  const sb = base({ items: o.items });
  sb.bot.username = 'NethBot2';
  const claims = {};
  Object.assign(sb, {
    giftSetPlan, pickMapperToEquip, teamStatus, giftBatchFor: L.giftBatchFor, ljGiftReady: L.ljGiftReady,
    _teamLatchActive: () => false, NAKED_MAPPER_MAX_WORN: 1,   // cliquet de phase (index.teamlatch.test.js)
    buildCtxInv, isNearlyBroken: () => false, isAllowed: () => true, whitelist: null,
    _wornArmor: () => new Set(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']),
    presence: { list: () => o.mates || [] },
    _teamClaims: { tryClaim: (k) => { if (claims[k]) return false; claims[k] = 1; return true; }, release: (k) => { delete claims[k]; } },
    _giftTarget: null, _giftAt: 0, _giftDone: new Map(), _giftBatch: null, _giftNeed: null, mapperGiftNeed: L.mapperGiftNeed,
    GIFT_CACHE_MS: 15000, GIFT_DONE_TTL_MS: 300000,
    GIFT_PIECES: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'],
    craftSmart: async ({ name }) => { sb.items.push({ name, count: 1 }); sb.crafted.push(name); return { ok: true }; },
    crafted: [],
  });
  sb.items = (o.items || []).map((i) => Object.assign({}, i));
  sb.bot.inventory.items = () => sb.items;
  run(sb, fnSrc('_giftPocket') + fnSrc('_refreshGiftBatch') + fnSrc('_giftContext') + fnSrc('giftBatchCraftSkill'));
  return sb;
}
const MATES = [
  { name: 'MapBot2', role: 'mapper', at: T0 - 1000, armor: 0, missing: ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate'] },
  { name: 'MapBot1', role: 'mapper', at: T0 - 1000, armor: 1, missing: ['iron_helmet', 'iron_leggings', 'iron_chestplate'] },
];

test('_giftContext : 11 lingots (positions-943e2c réel) → lot PLASTRON pour MapBot2 (24/10), pas de mine', async () => {
  const sb = giftSb({ items: [{ name: 'iron_ingot', count: 11 }], mates: MATES });
  const c = run(sb, '_giftContext()');
  assert.strictEqual(c.target, 'MapBot2');
  assert.strictEqual(c.batch, true);
  assert.strictEqual(c.ready, false);
  assert.strictEqual(c.need, 24);                         // lingots du set restant (rien en poche)
  assert.deepStrictEqual(run(sb, '_giftBatch').pieces, ['iron_chestplate']);
  const ev = sb.events.find((e) => e.type === 'gift_batch');
  assert.deepStrictEqual([ev.to, ev.ingots], ['MapBot2', 8]);
  const r = await run(sb, 'giftBatchCraftSkill()');
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.crafted, ['iron_chestplate']);
  sb.clock.t += 1000;                                     // dans la fenêtre de cache : `ready` est relu
  const c2 = run(sb, '_giftContext()');
  assert.strictEqual(c2.ready, true);
  assert.strictEqual(c2.batch, true);
});

test('_giftContext : 2 lingots → pas de lot, chemin historique (set complet à miner)', () => {
  const sb = giftSb({ items: [{ name: 'iron_ingot', count: 2 }], mates: MATES });
  const c = run(sb, '_giftContext()');
  assert.strictEqual(c.target, 'MapBot2');
  assert.strictEqual(c.batch, false);
  assert.strictEqual(run(sb, '_giftBatch'), null);
});

test('giftBatchCraftSkill : craft impossible → raison du craft remontée (déclenche la demande de bois)', async () => {
  const sb = giftSb({ items: [{ name: 'iron_ingot', count: 11 }], mates: MATES });
  sb.craftSmart = async () => ({ ok: false, reason: 'no_table:unknown_item' });
  run(sb, '_giftContext()');
  const r = await run(sb, 'giftBatchCraftSkill()');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, reason: 'gift_batch_craft:no_table:unknown_item' });
  assert.strictEqual(L.woodShortForFailure({ reason: r.reason, goalName: 'gift_craft', inv: { iron_ingot: 11, acacia_planks: 1 } }), true);
});

test('livraison d’un lot : ses pièces seulement, re-servable après 90 s, event gift_batch delivered', () => {
  const del = SRC.match(/if \(goal\.skill === 'deliverMapperArmor'\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(del, /_batch \? _batch\.pieces\.slice\(\) : null/);
  assert.match(del, /GIFT_DONE_TTL_MS - GIFT_BATCH_REDO_MS/);
  assert.match(del, /phase: 'delivered'/);
  assert.match(SRC, /giftBatch: !!gift\.batch/);
});

// ─── EXPÉDITION NOURRITURE DEPUIS UN TROU (23/12, carteC2 : got:0, took_ms 60-170, legs:2) ───
function tripSandbox(o = {}) {
  const T = require('./foodTrip');
  const clock = { t: T0 };
  const st = { sealed: !!o.sealed, roofed: !!(o.sealed || o.tunnel) };
  const pos = { x: 0.5, y: 60, z: 0.5 };
  const sb = { events: [], calls: [], clock, st, emit: (e) => sb.events.push(e), Date: { now: () => clock.t }, Math, Object, Number, Infinity,
    setInterval: () => 1, clearInterval: () => {}, stopMotion: () => {}, sleep: async () => {}, swallow: (c, e) => { throw e; },
    foodTripLeg: T.foodTripLeg, FOOD_TRIP_NEAR: T.FOOD_TRIP_NEAR, FOOD_TRIP_ARRIVED: T.FOOD_TRIP_ARRIVED, FOOD_TRIP_LEG_MS: T.FOOD_TRIP_LEG_MS,
    FOOD_TRIP_LEG_MIN_MS: T.FOOD_TRIP_LEG_MIN_MS, FOOD_TRIP_MAX_LEGS: T.FOOD_TRIP_MAX_LEGS, FOOD_TRIP_STUCK_MAX: T.FOOD_TRIP_STUCK_MAX, LEG_STUCK_MIN: 16,
    Movements: class {}, withTempMovements: async (b, M, t, fn) => fn(), withTimeout: async (p) => p, _shelterInFlight: null, isInWater: () => false, isNight: () => !!o.night,
    pfGoals: { GoalNearXZ: function (x, z) { this.x = x; this.z = z; } }, vec3Lib: (x, y, z) => ({ x, y, z }), SAFE_HOME_MIN_Y,
    cellSealedNow: () => st.sealed, stuckInPitNow: () => st.sealed, digOutIsOutside: () => !st.roofed,
    exitPendingShelter: async () => { sb.calls.push('shelter'); clock.t += 4000; if (!o.exitFails) { st.sealed = false; st.roofed = false; } return { ok: !o.exitFails }; },
    escapePit: async () => { sb.calls.push('pit'); clock.t += 4000; if (!o.exitFails) { st.sealed = false; st.roofed = false; } return { ok: !o.exitFails, reason: 'no_block' }; },
    digOutSkill: async (b, a) => {
      sb.calls.push('dig'); clock.t += Math.min(20000, a.maxMs);
      if (o.climbs && sb.calls.filter((c) => c === 'dig').length <= o.climbs) { pos.y += 5; return { ok: false, reason: 'timeout', steps: 2, pillars: 3 }; }
      if (!o.digFails) { st.sealed = false; st.roofed = false; } return { ok: !o.digFails, reason: 'timeout' };
    },
    FOOD_HOME_NEAR: 12, FOOD_HOME_HUNGER: 6, foodHomeDist: () => (o.home ? Math.hypot(o.home.x - pos.x, o.home.y - pos.y, o.home.z - pos.z) : null),
    foodWarpHome: async () => { sb.calls.push('home'); clock.t += 3000; if (o.noWarp) return false; Object.assign(pos, o.home); st.roofed = false; return true; },
    foodTripCell: () => (o.homeCell ? { ...o.homeCell } : null),
    bot: { food: o.food == null ? 14 : o.food, health: 20, _mcaMoves: { canDig: false }, time: { timeOfDay: 1000 }, _mcaShelterPending: o.sealed ? { mode: 'pit', depth: 3 } : null, entity: { position: pos }, blockAt: () => null,
      pathfinder: { goto: async (g) => {
        const dig = sb.bot._mcaMoves.canDig;
        sb.calls.push(dig ? 'step' : 'leg');
        if (st.roofed && !(dig && o.digStep)) { clock.t += 60; return; }
        clock.t += dig ? 5000 : 15000; if (dig) st.roofed = false; pos.x = g.x; pos.z = g.z;
      } } } };
  vm.createContext(sb);
  run(sb, [grab(/^const FOOD_EXIT_MAX_MS = [^;]+;/m, 'FOOD_EXIT_MAX_MS'), grab(/^let _tripStillAt = [^;]+;/m, '_tripStillAt'), grab(/^let _tripStillPos = [^;]+;/m, '_tripStillPos'),
    grab(/^const FOOD_DIG_LEG_MS = [^;]+;/m, 'FOOD_DIG_LEG_MS'), fnSrc('foodTripHome'), fnSrc('foodTripDigLeg'), fnSrc('foodTripExit'),
    grab(/^async function foodTripWalk\([\s\S]*?^\}$/m, 'foodTripWalk'), 'this.walk = foodTripWalk; this.still = () => _tripStillAt;'].join('\n'));
  return sb;
}
const GO = () => ({ cell: { x: 140, z: 0 }, ms: 75000, token: { cancelled: false } });

test('expédition nourriture : encore muré dans son abri → il en sort d abord, puis il marche et arrive', async () => {
  const sb = tripSandbox({ sealed: true });
  const r = await sb.walk(GO());
  assert.strictEqual(sb.calls[0], 'shelter');
  assert.strictEqual(r.arrived, true);
  const ev = sb.events.find((e) => e.type === 'food_trip_exit');
  assert.deepStrictEqual([ev.how, ev.ok], ['shelter', true]);
  assert.strictEqual(sb.still(), 0);
});
test('expédition nourriture : galerie close → une jambe sur place, un escalier, puis il arrive', async () => {
  const sb = tripSandbox({ tunnel: true });
  const r = await sb.walk(GO());
  assert.deepStrictEqual(sb.calls.slice(0, 4), ['leg', 'step', 'dig', 'leg']);
  assert.strictEqual(r.arrived, true);
});
// escp1/NethBot1 19,74 à 20,00 (23/12) : 1,7 PV à la base, au bord de l'eau ; quatre marches vers des troupeaux connus, « No path » en 0,7 s.
test('expédition nourriture : pas de chemin sans creuser → quelques pas en creusant, et la marche repart', async () => {
  const sb = tripSandbox({ tunnel: true, digStep: true });
  const r = await sb.walk(GO());
  assert.deepStrictEqual(sb.calls.slice(0, 3), ['leg', 'step', 'leg']);
  assert.strictEqual(r.arrived, true);
  assert.strictEqual(sb.bot._mcaMoves.canDig, false, 'le droit de creuser est rendu');
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'food_trip_exit').map((e) => [e.how, e.ok]), [['step', true]]);
});
// escp1/NethBot2 41,41 à 44,68 : faim 3 dans un flanc de montagne creux, quatre escaliers `no_floor`, mort de faim ; un /home à la base.
test('expédition nourriture : affamé et coincé → /home safe d abord (3 s), puis le troupeau le plus proche de la base', async () => {
  const sb = tripSandbox({ tunnel: true, food: 3, home: { x: 90, y: 65, z: 20 }, homeCell: { x: 160, z: 20, biome: 'herd', herd: true, dist: 70 } });
  const go = GO(); go.cell.biome = 'plains';
  const r = await sb.walk(go);
  assert.deepStrictEqual(sb.calls.slice(0, 3), ['leg', 'home', 'leg']);
  assert.ok(!sb.calls.includes('dig') && !sb.calls.includes('step'), 'aucun escalier');
  assert.deepStrictEqual([go.cell.x, go.cell.herd, r.arrived], [160, true, true]);
  const near = tripSandbox({ tunnel: true, food: 3, home: { x: 5, y: 60, z: 0 }, digStep: true });
  await near.walk(GO());
  assert.ok(!near.calls.includes('home'), 'déjà à la base : le /home n y changerait rien');
  const camped = tripSandbox({ tunnel: true, food: 3, home: { x: 90, y: 65, z: 20 }, noWarp: true, digStep: true });
  assert.strictEqual((await camped.walk(GO())).arrived, true, 'home refusé : il creuse');
});
test('expédition nourriture : l escalier rate → un seul essai, borné, et la sortie se dit « sans un pas »', async () => {
  const sb = tripSandbox({ tunnel: true, digFails: true });
  const t0 = sb.clock.t;
  const r = await sb.walk(GO());
  assert.strictEqual(sb.calls.filter((c) => c === 'dig').length, 1);
  assert.strictEqual(r.moved, 0);
  assert.ok(sb.still() > 0 && sb.clock.t - t0 <= 75000);
});
test('expédition nourriture : l escalier montait encore quand le temps l a coupé → on le reprend, et l event compte les gestes', async () => {
  const sb = tripSandbox({ tunnel: true, climbs: 1 });
  const r = await sb.walk(GO());
  assert.strictEqual(sb.calls.filter((c) => c === 'dig').length, 2);
  assert.strictEqual(r.arrived, true);
  const ev = sb.events.find((e) => e.type === 'food_trip_exit' && e.how === 'dig');
  assert.deepStrictEqual([ev.ok, ev.reason, ev.steps, ev.pillars], [false, 'timeout', 2, 3]);
  const never = tripSandbox({ tunnel: true, climbs: 99 });
  const t0 = never.clock.t;
  await never.walk(GO());
  assert.ok(never.calls.filter((c) => c === 'dig').length <= 3 && never.clock.t - t0 <= 75000);
});
test('expédition nourriture : dehors, ou la nuit → aucun creusage', async () => {
  const out = tripSandbox();
  assert.strictEqual((await out.walk(GO())).arrived, true);
  assert.ok(out.calls.every((c) => c === 'leg'));
  const night = tripSandbox({ sealed: true, night: true });
  await night.walk(GO());
  assert.ok(night.calls.every((c) => c === 'leg'), 'la nuit, on n ouvre pas son abri pour un troupeau');
});
