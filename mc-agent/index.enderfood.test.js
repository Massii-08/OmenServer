'use strict';
// CÂBLAGE des 3 correctifs du run 20/10 (enderman, faim sous terre, boucle drop_ahead).
// La logique est dans enderman.js / foodGate.js / dropAhead.js ; ici on EXÉCUTE le vrai texte des
// fonctions de index.js dans un bac à sable `vm` strict : un identifiant lu hors niveau module
// (piège #56) → ReferenceError ici, pas en prod.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const E = require('./enderman');
const G = require('./foodGate');
const D = require('./dropAhead');
const S = require('./survival');
const { fleeTarget } = require('./skills/fleeFrom');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);
const flush = () => new Promise((r) => setImmediate(r));

function goalCtor(kind) {
  return function (...a) { this.kind = kind; this.a = a; };
}

function sandbox(o = {}) {
  const clock = o.clock || { t: 1_800_000_000_000 };
  const sb = {
    events: [], calls: [], clock, base: o.base || {},
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t },
    Object, Math, Number, Array, JSON, Promise,
    bot: {
      health: o.health != null ? o.health : 20,
      food: o.food != null ? o.food : 20,
      entity: { position: Object.assign({ x: 0, y: 70, z: 0 }, o.pos || {}), yaw: o.yaw || 0, pitch: o.pitch || 0, eyeHeight: 1.62 },
      entities: Object.fromEntries((o.entities || []).map((e, i) => [i, e])),
      registry: require('minecraft-data')('1.21.4'),
      inventory: { items: () => (o.items || []).map((name) => ({ name, count: 1 })) },
      pvp: { target: null, attack: (e) => { sb.calls.push('attack:' + e.name); sb.bot.pvp.target = e; } },
      equip: (it) => { sb.calls.push('equip:' + it.name); return Promise.resolve(); },
      look: async (y, p, f) => { sb.calls.push(['look', Math.round(y * 100) / 100, Math.round(p * 100) / 100, !!f]); },
      findBlock: () => o.water || null,
      pathfinder: {
        setGoal: (g) => sb.calls.push(['goal', g.kind]),
        goto: async (g) => { sb.calls.push(['goto', g.kind, ...g.a.map((v) => Math.round(v))]); },
      },
    },
    pfGoals: { GoalNearXZ: goalCtor('xz'), GoalNear: goalCtor('near') },
    bestWeapon: () => null,
    withTimeout: (p) => p,
    stopMotion: () => {},
    loadBaseState: () => sb.base,
    saveBaseState: (st) => { sb.base = st; sb.calls.push('save'); return true; },
    buildCtxInv: () => ({}),
    foodPoints: () => (o.points != null ? o.points : 0),
    // modules purs réels
    lookIsUnsafe: E.lookIsUnsafe, safeLook: E.safeLook, wrapLook: E.wrapLook, creepyIndex: E.creepyIndex,
    isAngryEnderman: E.isAngryEnderman, endermanResponse: E.endermanResponse,
    angerReason: E.angerReason, hurtCulprit: E.hurtCulprit, sweptEnderman: E.sweptEnderman,
    IS_MAPPER: !!o.mapper, SCAFFOLD: ['dirt', 'cobblestone'], setTimeout,
    secureSpot: async (b, tactic) => { sb.calls.push('seal:' + tactic); return o.sealResult || { ok: true, tactic, placed: 4 }; },
    canDealWith: S.canDealWith, attackDamage: S.attackDamage, boldFightAdvised: S.boldFightAdvised,
    armorPoints: () => (o.armor || 0), fleeTarget,
    descentFoodGate: G.descentFoodGate, foodGateLoad: G.foodGateLoad,
    noteDropAhead: D.noteDropAhead, turnYaw: D.turnYaw, shiftTarget: D.shiftTarget,
    _imminentBusy: false, panicInFlight: false,
  };
  vm.createContext(sb);
  for (const c of ['ENDER_EVENT_EVERY_MS', 'ENDER_SCAN_RADIUS', 'ENDER_ACT_MS', 'ENDER_HOLD_MS', 'DESCEND_HEADING_TTL_MS']) run(sb, constSrc(c));
  for (const l of ['_enderBusy', '_enderBusyUntil', '_enderEvAt', '_enderCreepyIdx', '_enderHurtAt', '_enderHurtId', '_enderHoldUntil',
    '_dropSites', '_dropShiftSeed', '_descendHeading', '_foodGateEvAt']) run(sb, letSrc(l));
  for (const f of ['_enderEmit', 'enderEye', 'installEndermanGuard', 'endermanGazeTick', 'enderSpare', 'endermanTick', 'noteEndermanHurt', 'endermanHoldWait',
    'descentFoodGateCheck', 'onDropAhead', 'applyDescendHeading']) run(sb, fnSrc(f));
  return sb;
}
const md = (creepy) => { const a = []; a[17] = creepy; return a; };
const ender = (x, z, extra = {}) => Object.assign({ id: 7, name: 'enderman', kind: 'Hostile mobs', position: { x, y: 70, z } }, extra);

// ── 1. ENDERMAN ──────────────────────────────────────────────────────────────────────────────
test('installEndermanGuard : bot.look enveloppé → pitch abaissé face à un enderman + enderman_look_avoided', async () => {
  const sb = sandbox({ entities: [ender(0, -15)] });
  run(sb, 'installEndermanGuard()');
  await run(sb, 'bot.look(0, 0, false)');
  const l = sb.calls.find((c) => c[0] === 'look');
  assert.ok(l && l[2] < 0, 'regarde le sol au lieu de la tête');
  assert.ok(sb.events.some((e) => e.type === 'enderman_look_avoided'));
});

test('endermanGazeTick : regard fixe sur la tête (aucune visée en cours) → corrigé', async () => {
  const sb = sandbox({ entities: [ender(0, -15, { metadata: md(false) })] });
  run(sb, 'installEndermanGuard()');
  run(sb, 'endermanGazeTick()');
  await run(sb, 'endermanTick()');
  const l = sb.calls.find((c) => c[0] === 'look');
  assert.ok(l && l[2] < 0);
  assert.ok(!sb.calls.some((c) => c[0] === 'goal'), 'calme : pas de fuite');
});

test('endermanTick : enderman en colère, eau à 4 blocs → va dans l\'eau', async () => {
  const sb = sandbox({ entities: [ender(3, 3, { metadata: md(true) })], water: { position: { x: -4, y: 70, z: 0 } } });
  await run(sb, 'endermanTick()');
  assert.ok(sb.calls.some((c) => c[0] === 'goal' && c[1] === 'near'));
  const ev = sb.events.find((e) => e.type === 'enderman_flee');
  assert.ok(ev && ev.to === 'water');
});

test('endermanTick : en colère, pas d\'eau, nu → fuite (but XZ) ; blindé et armé → combat', async () => {
  const a = sandbox({ entities: [ender(3, 3, { metadata: md(true) })] });
  await run(a, 'endermanTick()');
  assert.ok(a.calls.some((c) => c[0] === 'goal' && c[1] === 'xz'));
  assert.strictEqual(a.events.find((e) => e.type === 'enderman_flee').to, 'away');
  const b = sandbox({ entities: [ender(3, 3, { metadata: md(true) })], armor: 15, items: ['iron_sword'] });
  await run(b, 'endermanTick()');
  assert.ok(b.calls.includes('attack:enderman'));
  // et une fois la cible prise, la garde de regard le laisse viser
  run(b, 'installEndermanGuard()');
  await run(b, 'bot.look(0, 0, false)');
  assert.deepStrictEqual(b.calls.filter((c) => c[0] === 'look').pop(), ['look', 0, 0, false]);
});

test('endermanTick : calme et loin → rien ; puis noteEndermanHurt (il nous frappe) → réaction', async () => {
  const sb = sandbox({ entities: [ender(2, 2, { metadata: md(false) })] });
  await run(sb, 'endermanTick()');
  assert.ok(!sb.events.some((e) => e.type === 'enderman_flee'));
  sb.lui = sb.bot.entities[0];
  run(sb, 'noteEndermanHurt(lui)');
  await run(sb, 'endermanTick()');
  assert.ok(sb.events.some((e) => e.type === 'enderman_flee'));
});

// carteD5/NethBot1, 5,49 → 5,58 (23/12) : squelette achevé, 1 PV de chute, un enderman CALME à 1,1 bloc. Le bot l'a tenu pour
// coupable (`enderman_fight why:hurt`), l'a attaqué, et en est mort en cinq secondes : 19 → 9,7 → 0,1 PV.
test('une chute à côté d un enderman calme : il n y est pour rien, on ne le frappe pas', async () => {
  const sb = sandbox({ health: 19, entities: [ender(1, 0.5, { metadata: [] })], armor: 2, items: ['stone_sword'] });
  run(sb, 'noteEndermanHurt(undefined)');        // damage_event sans entité responsable
  await run(sb, 'endermanTick()');
  assert.deepStrictEqual(sb.calls, []);
  assert.deepStrictEqual(sb.events, []);
});

// Vanilla se fâche après 5 à 6 ticks de regard. La visée était corrigée toutes les 500 ms : une fois sur deux, trop tard.
test('un enderman vient se mettre dans un regard immobile : corrigé au tick suivant', async () => {
  const sb = sandbox({ entities: [] });
  run(sb, 'installEndermanGuard()');
  run(sb, 'endermanGazeTick()');
  assert.strictEqual(sb.calls.length, 0);
  sb.bot.entities = { 0: ender(0, -15, { metadata: [] }) };
  run(sb, 'endermanGazeTick()');
  assert.ok(sb.calls.length === 1 && sb.calls[0][0] === 'look' && sb.calls[0][2] < 0 && sb.calls[0][3] === true, JSON.stringify(sb.calls));
  // il se bat contre lui exprès : on le laisse le regarder
  sb.calls.length = 0; sb.bot.pvp.target = sb.bot.entities[0];
  run(sb, 'endermanGazeTick()');
  assert.strictEqual(sb.calls.length, 0);
});

test('enderSpare : le coup d épée qui balaierait un enderman calme est signalé ; à la pioche, rien', () => {
  const zo = { id: 9, name: 'zombie', kind: 'Hostile mobs', position: { x: 2, y: 70, z: 0 } };
  const sb = sandbox({ entities: [ender(2.1, 1.4, { metadata: [] }), zo] });
  sb.zo = zo; sb.bot.heldItem = { name: 'stone_sword' };
  assert.strictEqual(run(sb, 'enderSpare(zo)'), true);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.mob, e.dist]), [['enderman_spared', 'zombie', 2.5]]);
  sb.bot.heldItem = { name: 'stone_pickaxe' };
  assert.strictEqual(run(sb, 'enderSpare(zo)'), false);
});

// ── Live 21/10 : 3 cartographes nus tués par un enderman qu'ils avaient frappé ──
test('endermanTick : enderman CALME collé (métadonnée lue, pas creepy) → aucune réaction, aucun coup', async () => {
  const sb = sandbox({ entities: [ender(1.5, 1, { metadata: [] })], armor: 15, items: ['iron_sword'] });
  await run(sb, 'endermanTick()');
  assert.ok(!sb.calls.includes('attack:enderman'));
  assert.ok(!sb.events.some((e) => /^enderman_(flee|fight|hide)$/.test(e.type)));
});

test('noteEndermanHurt : frappé par un ZOMBIE (source) avec un enderman à côté → l\'enderman reste calme', async () => {
  const zo = { id: 9, name: 'zombie', kind: 'Hostile mobs', position: { x: 1, y: 70, z: 0 } };
  const sb = sandbox({ entities: [ender(2, 2, { metadata: [] }), zo], armor: 15, items: ['iron_sword'] });
  sb.zo = zo;
  run(sb, 'noteEndermanHurt(zo)');
  await run(sb, 'endermanTick()');
  assert.ok(!sb.calls.includes('attack:enderman'));
  assert.ok(!sb.events.some((e) => /^enderman_(flee|fight|hide)$/.test(e.type)));
});

test('endermanTick : CARTOGRAPHE face à un enderman en colère → se mure (jamais de coup) + hold, la boucle attend', async () => {
  const sb = sandbox({ mapper: true, entities: [ender(3, 3, { metadata: md(true) })], armor: 0, items: ['stone_sword', 'dirt'] });
  await run(sb, 'endermanTick()');
  assert.ok(!sb.calls.includes('attack:enderman'));
  assert.ok(sb.calls.includes('seal:seal'));
  const ev = sb.events.find((e) => e.type === 'enderman_hide');
  assert.ok(ev && ev.ok && ev.why === 'creepy');
  assert.ok(run(sb, '_enderHoldUntil') > sb.clock.t);
  // l'enderman s'est calmé → le hold rend la main tout de suite
  sb.bot.entities = {};
  await run(sb, 'endermanHoldWait()');
  assert.strictEqual(run(sb, '_enderHoldUntil'), 0);
});

test('endermanTick : CARTOGRAPHE sans blocs, ou murage raté → fuite, jamais de combat', async () => {
  const a = sandbox({ mapper: true, entities: [ender(3, 3, { metadata: md(true) })], armor: 15, items: ['iron_sword'] });
  await run(a, 'endermanTick()');
  assert.ok(!a.calls.includes('attack:enderman'));
  assert.strictEqual(a.events.find((e) => e.type === 'enderman_flee').to, 'away');
  const b = sandbox({ mapper: true, entities: [ender(3, 3, { metadata: md(true) })], items: ['dirt'], sealResult: { ok: false, placed: 0 } });
  await run(b, 'endermanTick()');
  assert.ok(b.calls.some((c) => c[0] === 'goal' && c[1] === 'xz'));
  assert.strictEqual(run(b, '_enderHoldUntil'), 0);
});

// ── 2. FAIM ──────────────────────────────────────────────────────────────────────────────────
test('descentFoodGateCheck : repu et indemne → passe (fed), rien persisté ; blessé, ou en armure complète → refus', () => {
  const go = (o, worn = 2) => { const sb = sandbox({ points: 0, food: 18, health: 11.2, ...o }); sb._wornArmor = () => new Set(['a', 'b', 'c', 'd'].slice(0, worn)); return [run(sb, 'descentFoodGateCheck()'), sb.calls.includes('save'), sb.events.map((e) => e.reason).join()].join(' '); };
  assert.strictEqual(go({}), 'true false fed');
  assert.strictEqual(go({ health: 6 }), 'false true gate');
  assert.strictEqual(go({}, 4), 'false true gate');
});

test('descentFoodGateCheck : 0 point en surface → refus persisté + food_gate ; 3e fois → passe', () => {
  const sb = sandbox({ points: 0, food: 12 });
  assert.strictEqual(run(sb, 'descentFoodGateCheck()'), false);
  assert.deepStrictEqual(sb.base.foodGate.refusals, [sb.clock.t]);
  const ev = sb.events.find((e) => e.type === 'food_gate');
  assert.ok(ev && ev.need === G.DESCENT_MIN_POINTS && ev.points === 0);
  sb.clock.t += 1000;
  assert.strictEqual(run(sb, 'descentFoodGateCheck()'), false);
  sb.clock.t += 1000;
  assert.strictEqual(run(sb, 'descentFoodGateCheck()'), true, 'au-delà de 2 refus : on descend');
});

test('descentFoodGateCheck : stock suffisant → passe sans rien écrire ; le reste du mémo est préservé', () => {
  const sb = sandbox({ points: 8, base: { deathDebt: { x: 1 } } });
  assert.strictEqual(run(sb, 'descentFoodGateCheck()'), true);
  assert.ok(!sb.calls.includes('save'));
  const sb2 = sandbox({ points: 0, food: 12, base: { deathDebt: { x: 1 } } });
  run(sb2, 'descentFoodGateCheck()');
  assert.deepStrictEqual(sb2.base.deathDebt, { x: 1 }, 'saveBaseState fusionne');
});

test('le hook de descente consulte la porte nourriture et rend food_gate', () => {
  const body = fnSrc('runGoalSkill');
  assert.match(body, /descentFoodGateCheck\(\{ noPrey: huntSawNoPrey\(_hunt\) \}\)/);
  assert.match(body, /_hunt = await withTimeout\(huntCookGoal\(/, 'le résultat de la chasse est capturé');
  assert.match(body, /reason: 'food_gate'/);
});

test('descentFoodGateCheck({noPrey}) : chasse sans proie en vue → passe aussitôt, rien persisté, food_gate no_prey', () => {
  const sb = sandbox({ points: 0, food: 12 });
  assert.strictEqual(run(sb, 'descentFoodGateCheck({ noPrey: true })'), true);
  assert.ok(!sb.calls.includes('save'), 'aucun refus persisté');
  assert.ok(sb.events.some((e) => e.type === 'food_gate' && e.allow && e.reason === 'no_prey'));
});

test('huntSawNoPrey : seul `no_prey:no_passive` (rien vu) compte — pas une chasse ratée sur du gibier vu', () => {
  const sb = sandbox();
  run(sb, fnSrc('huntSawNoPrey'));
  assert.strictEqual(run(sb, "huntSawNoPrey({ ok: false, reason: 'no_prey:no_passive' })"), true);
  assert.strictEqual(run(sb, "huntSawNoPrey({ ok: false, reason: 'no_prey:hunt_failed' })"), false);
  assert.strictEqual(run(sb, "huntSawNoPrey({ ok: true, reason: null })"), false);
  assert.strictEqual(run(sb, 'huntSawNoPrey(null)'), false);
  assert.strictEqual(run(sb, "huntSawNoPrey({ ok: false, reason: 'timeout' })"), false);
});

test('foodRunTick : la remontée sous terre (undergroundFoodTripDue) contourne la sourdine', () => {
  const body = fnSrc('foodRunTick');
  assert.match(body, /undergroundFoodTripDue\(/);
  assert.match(body, /returnToWork\('food'\)/);
  assert.match(fnSrc('ensureFood'), /foodWarpHome\(/);
  assert.match(fnSrc('foodWarpHome'), /markWorkBeforeTrip\('food'\)/);
});

// ── 3. DROP_AHEAD ────────────────────────────────────────────────────────────────────────────
test('onDropAhead : 1er → rien ; 2e au même endroit → tourne de 90° + drop_ahead_turn', async () => {
  const sb = sandbox({ yaw: 0 });
  await run(sb, 'onDropAhead()');
  assert.strictEqual(sb.events.length, 0);
  await run(sb, 'onDropAhead()');
  const ev = sb.events.find((e) => e.type === 'drop_ahead_turn');
  assert.ok(ev && ev.mode === 'turn' && ev.count === 2);
  assert.ok(Math.abs(run(sb, '_descendHeading.yaw') - Math.PI / 2) < 1e-9);
  // la descente suivante part dans le nouveau cap
  await run(sb, 'applyDescendHeading()');
  const l = sb.calls.filter((c) => c[0] === 'look').pop();
  assert.deepStrictEqual(l, ['look', 1.57, 0, true]);
});

test('onDropAhead : 3e → tourne encore (cumulé), 4e → décalage 30-50 blocs à pied', async () => {
  const sb = sandbox({ yaw: 0 });
  for (let i = 0; i < 3; i++) await run(sb, 'onDropAhead()');
  assert.ok(Math.abs(run(sb, '_descendHeading.yaw') - Math.PI) < 1e-9);
  await run(sb, 'onDropAhead()');
  const ev = sb.events.filter((e) => e.type === 'drop_ahead_turn').pop();
  assert.strictEqual(ev.mode, 'shift');
  const g = sb.calls.find((c) => c[0] === 'goto');
  assert.ok(g && g[1] === 'xz');
  const d = Math.hypot(g[2], g[3]);
  assert.ok(d >= 29 && d <= 51, `décalage ${d}`);
});

test('onDropAhead(no_progress|max_depth) : surplace de descente → même règle de cap + descend_loop_break (21/10)', async () => {
  const sb = sandbox({ yaw: 0 });
  run(sb, constSrc('DESCEND_POSITIONAL_RE'));
  assert.ok(run(sb, "DESCEND_POSITIONAL_RE.test('no_progress') && DESCEND_POSITIONAL_RE.test('lava_ahead') && DESCEND_POSITIONAL_RE.test('max_depth') && !DESCEND_POSITIONAL_RE.test('water_ahead')"));
  await run(sb, "onDropAhead('max_depth')");
  assert.strictEqual(sb.events.length, 0, '1er : rien');
  await run(sb, "onDropAhead('no_progress')");
  const br = sb.events.find((e) => e.type === 'descend_loop_break');
  assert.ok(br && br.reason === 'no_progress' && br.action === 'turn' && br.count === 2, JSON.stringify(sb.events));
  assert.ok(sb.events.some((e) => e.type === 'drop_ahead_turn' && e.mode === 'turn'));
  for (let i = 0; i < 2; i++) await run(sb, "onDropAhead('no_progress')");
  assert.ok(sb.events.some((e) => e.type === 'descend_loop_break' && e.action === 'shift'), 'au 4e : décalage à pied');
  assert.ok(sb.calls.some((c) => c[0] === 'goto' && c[1] === 'xz'));
});

test('runGoalSkill : la descente traite no_progress/max_depth comme drop_ahead ; descend_relocate en GoalNearXZ', () => {
  const body = fnSrc('runGoalSkill');
  assert.match(body, /DESCEND_POSITIONAL_RE\.test\(String\(r\.reason \|\| ''\)\)\) await onDropAhead\(r\.reason\)/);
  assert.match(body, /descend_relocate[\s\S]{0,800}GoalNearXZ\(_tx, _tz, 3\)/);
  assert.doesNotMatch(body, /descend_relocate'[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*\n\s*try \{ await withTimeout\(bot\.pathfinder\.goto\(new pfGoals\.GoalNear\(_tx, Math/);
});

test('runGoalSkill : un trou au bord même où /home work nous a posés → chantier oublié au premier échec (carteC9/NethBot2)', () => {
  const body = fnSrc('runGoalSkill');
  assert.match(body, /_viaWork = true;\s*\n\s*emit\(\{ type: 'descend_via_home_work' \}\)/);
  assert.match(body, /recordWorkStuck\(_workStuckTimes, Date\.now\(\), _viaWork && r\.reason === 'drop_ahead' \? \{ threshold: 1 \} : undefined\)/);
  assert.strictEqual(require('./workStuck').recordWorkStuck([], 1000, { threshold: 1 }).abandon, true);
  assert.strictEqual(require('./workStuck').recordWorkStuck([], 1000, undefined).abandon, false);
});

test('applyDescendHeading : cap périmé (> 10 min) → ignoré', async () => {
  const sb = sandbox();
  run(sb, '_descendHeading = { yaw: 1, at: Date.now() - DESCEND_HEADING_TTL_MS - 1 }');
  await run(sb, 'applyDescendHeading()');
  assert.ok(!sb.calls.some((c) => c[0] === 'look'));
});

test('runGoalSkill : la descente applique le cap mémorisé et traite drop_ahead', () => {
  const body = fnSrc('runGoalSkill');
  assert.match(body, /await applyDescendHeading\(\);\s*\n\s*(?:const|let) r = await descendDiagonal/);
  assert.match(body, /onDropAhead\(/);
});

function foodTickSandbox({ y = 15, food = 6, points = 0, tripAt = null, base = {} } = {}) {
  const C = require('./caution');
  const clock = { t: 1_800_000_000_000 };
  const log = { ensure: 0, back: [] };
  const sb = {
    events: [], log, base, clock,
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t }, Object, Math,
    bot: { food, entity: { position: { x: 0, y, z: 0 } }, inventory: { items: () => [] } },
    _foodRunBusy: false, _imminentBusy: false, _imminentRescue: false, panicInFlight: false, _armorBusy: false, _baseBusy: false,
    _huntCookBusy: 0, foodRunTakeover: async () => null, foodRunRelease: () => false,
    foodStock: () => 0, foodRunNeeded: C.foodRunNeeded, foodRunCooldownAfter: C.foodRunCooldownAfter,
    _foodRunSterile: 0, _lastFoodRunAt: clock.t - 60000, _foodRunCooldownMs: 900000,           // sourdine 15 min, posée il y a 1 min
    nightLockdownNow: () => false, nightGateNote: () => {},
    withTimeout: (p) => p, FOOD_RUN_TIMEOUT_MS: 70000, FOOD_TRIP_MS: 75000, FOOD_TRIP_LONG_EXTRA_MS: require('./foodTrip').FOOD_TRIP_LONG_EXTRA_MS, COOK_LOT_HARD_MS: 55000, stopMotion() {},
    ensureFood: async () => { log.ensure++; if (tripAt !== null) sb._foodSurfaceTripAt = clock.t + tripAt; },
    foodPoints: () => points, buildCtxInv: () => ({}),
    loadBaseState: () => sb.base, saveBaseState: (st) => { sb.base = st; return true; },
    returnToWork: async (why) => { log.back.push(why); return true; },
    undergroundFoodTripDue: G.undergroundFoodTripDue, foodGateLoad: G.foodGateLoad, _foodSurfaceTripAt: 0,
  };
  vm.createContext(sb);
  run(sb, fnSrc('foodRunTick'));
  return sb;
}

test('foodRunTick : sous terre, faim 6, sac vide, sourdine 15 min active → la quête part quand même (persistée)', async () => {
  const sb = foodTickSandbox({ y: 15, food: 6 });
  await run(sb, 'foodRunTick()');
  assert.strictEqual(sb.log.ensure, 1);
  assert.strictEqual(sb.base.foodGate.lastUnderTripAt, sb.clock.t);
  // re-tick 1 min plus tard : cooldown propre (4 min) → rien
  sb.clock.t += 60000;
  await run(sb, 'foodRunTick()');
  assert.strictEqual(sb.log.ensure, 1);
});

test('foodRunTick : le fer d un équipier passe avant (deux morts de donneurs dans carteE1) ; depuis un but, la sortie demandée part', async () => {
  const sb = foodTickSandbox({ y: 15, food: 8 });
  sb.aidBeforeFood = () => true;
  await run(sb, 'foodRunTick()');
  assert.strictEqual(sb.log.ensure, 0);
  await run(sb, 'foodRunTick({ inGoal: true })');
  assert.strictEqual(sb.log.ensure, 1);
});

test('foodRunTick : retenue (trajet presque fini, alerte) → rien ne part et rien n est consommé ; au tick suivant elle part', async () => {
  const sb = foodTickSandbox({ y: 15, food: 8 });
  let who = 'creeper';
  sb.foodHeldBy = () => who;
  const last = sb._lastFoodRunAt;
  await run(sb, 'foodRunTick()');
  assert.deepStrictEqual([sb.log.ensure, sb._lastFoodRunAt, sb.base.foodGate], [0, last, undefined]);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.why, e.food]), [['food_wait', 'creeper', 8]]);
  who = null;
  await run(sb, 'foodRunTick()');
  assert.strictEqual(sb.log.ensure, 1);
  who = 'iron_cave';
  sb.clock.t += 5 * 60000;
  await run(sb, 'foodRunTick({ inGoal: true })');
  assert.strictEqual(sb.log.ensure, 2, 'demandée par un but : il a déjà décidé');
  const full = foodTickSandbox({ y: 15, food: 18 });
  full.foodHeldBy = () => 'iron_cave';
  await run(full, 'foodRunTick()');
  assert.strictEqual(full.events.length, 0, 'pas faim : rien à retenir, rien à dire');
});

test('foodHeldBy : une alerte retient trois ticks de suite au plus ; ensuite seul le trajet compte', () => {
  const sb = { _caveAlert: () => sb.alert, alert: 'creeper', _caveWay: null, foodWaits: require('./skills/caveTravel').foodWaits, bot: { food: 9, health: 20 } };
  vm.createContext(sb);
  run(sb, SRC.match(/^let _foodAlertHolds = .+$/m)[0] + '\n' + fnSrc('foodHeldBy'));
  const now = () => run(sb, 'foodHeldBy()');
  assert.deepStrictEqual([now(), now(), now(), now()], ['creeper', 'creeper', 'creeper', null], 'un verrou jamais rendu n affame pas le bot');
  assert.strictEqual(now(), 'creeper');
  sb.alert = null;
  assert.strictEqual(now(), null);
  sb._caveWay = { d0: 30, dist: () => 20 };
  assert.strictEqual(now(), null);
  sb._caveWay.dist = () => 15;
  assert.strictEqual(now(), 'iron_cave');
  sb.bot.food = 6;
  assert.strictEqual(now(), null);
});

// dixu3/NethBot2 4,71 et carteC20/NethBot2 7,24 : en forme, 8 ou 9 de faim, coupés au premier bloc d'une grappe et devant douze fers au four.
function heldSandbox() {
  const sb = { t: 1e6, Date: { now: () => sb.t }, _caveAlert: () => null, _caveWay: null, foodWaits: require('./skills/caveTravel').foodWaits,
    mealWaits: require('./caution').mealWaits, FOOD_RUN_HUNGER: 10, isMiningGoal: require('./regroup').isMiningGoal, bot: { food: 9, health: 20 },
    _skillInFlight: 1, _curGoal: { name: 'mountain_iron', skill: 'mountainIron', at: 1 }, _furnaceJob: null, near: true, furnaceJobNear: () => sb.near,
    prey: null, cheapestPrey: () => sb.prey, foe: null, _seenThreatDist: () => sb.foe, _struckBy: null, _foeAgo: (r) => (r ? sb.t - r.at : null) };
  vm.createContext(sb);
  run(sb, [SRC.match(/^let _foodAlertHolds = .+$/m)[0], SRC.match(/^let _mealHeld = .+$/m)[0], ...['foodWorkNow', 'foodFightNow', 'mealHeldBy', 'foodHeldBy'].map(fnSrc)].join('\n'));
  return sb;
}

test('foodHeldBy : en plein filon ou près de ses fours allumés le repas attend ; une bête à deux pas, un combat ou une grotte : il part', () => {
  const sb = heldSandbox();
  const now = (o = {}) => { Object.assign(sb, o); run(sb, '_mealHeld = null'); return run(sb, 'foodHeldBy()'); };   // un épisode de faim à chaque question
  assert.strictEqual(now(), 'vein');
  assert.strictEqual(now({ prey: { cost: 30 } }), null, 'une bête à deux pas');
  assert.strictEqual(now({ prey: null, _curGoal: { name: 'ingot_coal', skill: 'gather', at: 2 } }), null, 'ni filon ni four');
  assert.strictEqual(now({ _furnaceJob: { readyAt: 2e6 } }), 'furnace');
  assert.strictEqual(now({ near: false }), null, 'four laissé loin derrière');
  Object.assign(sb.bot, { health: 11 });
  assert.strictEqual(now({ _curGoal: { name: 'iron_deep', skill: 'branchMine', at: 3 } }), 'vein');
  assert.strictEqual(now({ foe: 12 }), null, 'blessé, un monstre en vue');
  assert.strictEqual(now({ foe: null, _struckBy: { at: sb.t - 5000 } }), null, 'touché il y a cinq secondes');
  assert.strictEqual(now({ _struckBy: null, _curGoal: { name: 'iron_cave', skill: 'caveIron', at: 4 } }), null, 'blessé, dans une grotte');
});

// 25/12, site9/NethBot3 : 9 de faim, poche vide, onze `food_wait why=vein` de suite, puis des squelettes, puis la faim.
test('foodHeldBy : une minute par épisode de faim, quel que soit le nombre de filons ; il en a une autre quand il a mangé', () => {
  const sb = heldSandbox();
  const vein = (at) => ({ name: 'mine_diamonds', skill: 'branchMine', at });
  const now = (o = {}) => { Object.assign(sb, o); return run(sb, 'foodHeldBy()'); };
  assert.deepStrictEqual([0, 30000, 30000, 30000, 600000].map((ms) => now({ t: sb.t + ms, _curGoal: vein(1) })), ['vein', 'vein', null, null, null], 'le même filon, 9 de faim');
  assert.strictEqual(now({ _curGoal: vein(2) }), null, 'sorti bredouille, revenu à un autre filon : il ne rattend pas');
  sb.bot.food = 4;
  assert.strictEqual(now(), null, 'le même épisode, plus creux');
  sb.bot.food = 16;
  now();
  sb.bot.food = 9;
  assert.strictEqual(now({ _curGoal: vein(3) }), 'vein', 'il avait mangé');
  assert.strictEqual(now({ t: sb.t + 30000, _curGoal: vein(4) }), null, 'le filon fini, il part sans attendre la minute');
});

test('foodRunTick : de quoi manger en poche clôt l épisode ; à jeun il reste ouvert', async () => {
  for (const [stock, left] of [[2, null], [0, { key: 1, at: 5 }]]) {
    const sb = foodTickSandbox({ y: 15, food: 8 });
    Object.assign(sb, { _mealHeld: { key: 1, at: 5 }, foodStock: () => stock });
    await run(sb, 'foodRunTick()');
    assert.deepStrictEqual([sb._mealHeld && { ...sb._mealHeld }, sb.log.ensure], [left, stock ? 0 : 1]);
  }
});

// carteE3/NethBot3 7,22-7,47 : la sortie nourriture part en pleine fuite, son but est reposé à la fin, il ressort vers le creeper.
test('foodRunTick : un creeper est là → la sortie attend la fin de la fuite avant de prendre la main', async () => {
  const sb = foodTickSandbox({ y: 15, food: 6 }); const order = [];
  sb.creeperFirst = async () => { order.push('attend'); };
  sb.foodRunTakeover = async () => { order.push('prend la main'); return null; };
  await run(sb, 'foodRunTick()');
  assert.deepStrictEqual([order.join(), sb.log.ensure], ['attend,prend la main', 1]);
  const two = foodTickSandbox({ y: 15, food: 6 });
  two.creeperFirst = async () => { two._foodRunBusy = true; };   // une autre sortie est partie pendant l'attente
  await run(two, 'foodRunTick()');
  assert.strictEqual(two.log.ensure, 0);
});

test('foodRunTick : en surface la sourdine reste respectée (comportement d\'avant)', async () => {
  const sb = foodTickSandbox({ y: 70, food: 6 });
  await run(sb, 'foodRunTick()');
  assert.strictEqual(sb.log.ensure, 0);
});

test('foodRunTick : remonté et nourri → retour /home work ; remonté bredouille → reste en surface', async () => {
  const fed = foodTickSandbox({ y: 15, food: 6, points: 4, tripAt: 1 });
  await run(fed, 'foodRunTick()');
  assert.deepStrictEqual(fed.log.back, ['food']);
  const empty = foodTickSandbox({ y: 15, food: 6, points: 0, tripAt: 1 });
  await run(empty, 'foodRunTick()');
  assert.deepStrictEqual(empty.log.back, []);
});

// carteE1/NethBot2, 20,06 : 0,15 PV, faim 18, `work_return why food` vers y 14, mort une seconde après.
test('foodRunTick : nourri là-haut mais à 6 PV ou moins → soigné d abord ; toujours à 6 PV → il ne redescend pas', async () => {
  const go = async (hp, healed, call = 'foodRunTick()') => {
    const sb = foodTickSandbox({ y: 15, food: 6, points: 4, tripAt: 1 });
    Object.assign(sb, { HOLD_HP: 6, healDueNow: () => sb.bot.health <= 6, healFirstStep: async () => { sb.log.heal = (sb.log.heal || 0) + 1; sb.bot.health = healed; } });
    sb.bot.health = hp;
    run(sb, fnSrc('returnFed'));
    await run(sb, call);
    return [sb.log.heal || 0, sb.log.back.length, sb.events.filter((e) => e.type === 'work_return_held').length].join();
  };
  assert.deepStrictEqual([await go(0.15, 10), await go(0.15, 4), await go(9, 9)], ['1,1,0', '1,0,1', '0,1,0']);
  assert.strictEqual(await go(5, 10, 'foodRunTick({ inGoal: true })'), '0,0,1', 'appelé par la récupération elle-même : c est elle qui soigne');
});

test('descentFoodGateCheck : troupeau connu, marche refusée `underground` à l instant → on descend (siteB11/NethBot2, y 56) ; refus ancien ou autre → la porte tient', () => {
  const HR = require('./huntReach'); const FT = require('./foodTrip');
  const go = (last, y = 56) => {
    const sb = sandbox({ points: 0, food: 17, health: 10.4, pos: { x: 24.5, y, z: 43.5 } });
    Object.assign(sb, { herdsLoad: HR.herdsLoad, knownHerdNear: HR.knownHerdNear, triedCellsLoad: FT.triedCellsLoad, HERD_CELL: HR.HERD_CELL, _wornArmor: () => new Set(['a', 'b', 'c', 'd']),
      _huntLast: last && { at: sb.clock.t - last[1], trip: last[0], reason: 'no_prey:timeout' } });
    sb.base = { herds: [{ x: 33, z: 107, n: 6, at: sb.clock.t - 60000, species: ['cow'] }] };
    const ok = run(sb, 'descentFoodGateCheck()'); const e = sb.events.find((x) => x.type === 'food_gate');
    return `${ok} ${e.reason}`;
  };
  assert.strictEqual(go(null), 'false herd_known');
  assert.strictEqual(go(['underground', 40]), 'true herd_unreachable');
  assert.strictEqual(go(['underground', 5 * 60000]), 'false herd_known');
  assert.strictEqual(go(['went', 40]), 'false herd_known');
});

// L'expédition ne va plus vers un troupeau qu'on verrait d'ici et qui n'y est plus : l'attendre à la porte retiendrait le bot en haut pour rien.
test('descentFoodGateCheck : le seul troupeau connu n est plus là → on descend ; s il est là, ou trop loin pour le savoir, la porte tient', () => {
  const HR = require('./huntReach'); const FT = require('./foodTrip');
  const go = (z, see = []) => {
    const sb = sandbox({ points: 0, food: 6, entities: see });
    Object.assign(sb, { herdsLoad: HR.herdsLoad, knownHerdNear: HR.knownHerdNear, triedCellsLoad: FT.triedCellsLoad, HERD_CELL: HR.HERD_CELL, PASSIVE_NAMES: HR.PASSIVE_NAMES, _tpAt: 0, _wornArmor: () => new Set() });
    run(sb, fnSrc('herdGone') + '\n' + fnSrc('herdsLeft'));
    sb.bot.nearestEntity = () => null;                          // aucun animal à 64 blocs
    sb.base = { herds: [{ x: 0, z, n: 6, at: sb.clock.t - 60000, species: ['cow'] }] };
    const ok = run(sb, 'descentFoodGateCheck({ noPrey: true })');
    return `${ok} ${sb.events.find((x) => x.type === 'food_gate').reason}`;
  };
  assert.strictEqual(go(58), 'true barren_surface');
  assert.strictEqual(go(76, [{ name: 'cow', position: { x: 0, y: 70, z: 80 } }]), 'false starving');
  assert.strictEqual(go(120), 'false starving');
});
