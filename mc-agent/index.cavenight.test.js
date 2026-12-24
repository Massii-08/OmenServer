'use strict';
// LA NUIT LAISSE DESCENDRE CELUI QUI DESCEND DÉJÀ (23/12). carteC10/NethBot3 11.08 : `shelter dig_in` lancé pendant que caveIron
// creusait son escalier, les deux se disputaient le bot, puis `night_preempt` à 11.91, 12 marches et 52 s perdues ;
// carteC3/NethBot3 10.88 : coupé 28 blocs sous la surface.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, l + ' introuvable dans index.js'); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const line = (n) => grab(new RegExp(`^(?:const|let) ${n} = [^;]+;`, 'm'), n);

function night(o = {}) {
  const parent = { cancelled: false };
  const skillTok = { cancelled: false, skillParent: parent };
  const sb = {
    events: [], emit: (e) => sb.events.push(e), Date, Math, Object, Array, Number, skillTok, taskToken: skillTok,
    bot: { health: 20, time: { timeOfDay: 14000, day: 1 }, entity: { position: { x: 0, y: 70, z: 0, floored: () => ({ x: 0, y: 70, z: 0 }) } }, blockAt: () => ({ light: 0, skyLight: 4 }), nearestEntity: () => null },
    _nightHold: 0, _nightWorkRun: null, _nightDash: { busy: false }, _nightPreempted: null, _skillInFlight: o.idle ? 0 : 1, _curGoal: { name: 'iron_cave', skill: 'caveIron' },
    _foodTripBusy: false, _huntCookBusy: 0, _armorBusy: false, isInWater: () => false, criticalGesture: () => false, stopMotion() {},
    sleep: async () => { if (skillTok.cancelled) sb._curGoal = null; }, swallow: (c, e) => { throw e; },
    nightLockdownNow: () => true, nightUndergroundNow: () => !!o.under, _nightId: () => 1, _wornArmor: () => new Set(), deathTimes: [], diamondFreeNow: () => false,
    isNight: () => true, isDuskTime: () => false, shouldShelter: () => ({ shelter: true, reason: 'night' }), _shelterInFlight: null, lastShelterT: 0,
    NIGHT_SHELTER_GAP_MS: 20000, FORCED_SHELTER_MIN_GAP_MS: 60000, _duskDeepStep: async () => { sb.deep = true; if (o.during) o.during(sb); return false; },
    lockdownShelterNote: () => { throw new Error('ABRI'); }, _lockdownShelters: null, nightSealOpen: () => [1, 2],
    _nightFill: async () => { sb.filling = true; await new Promise((r) => setTimeout(r, 20)); sb.filling = false; return true; }, _nightWork: null,
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [line('_caveTripBusy'), line('_caveDown'), line('CAVE_DUSK_WALK'), line('CAVE_DIG_START_MS'), line('NIGHT_HAND_WAIT_MS'),
    line('NIGHT_HANDS_MAX_MS'), line('NIGHT_HANDS_CANCEL_MS'),
    ...['caveGoingDown', 'caveNightSeal', 'nightHandToPlanner', 'nightHandsFree', 'maybeNightShelter'].map(fnSrc),
    'this.trip = (d) => { _caveTripBusy = !!d; _caveDown = d && Object.assign({ top: d.start ? -Infinity : d.y0, at: Date.now() }, d); }; this.down = () => _caveDown; this.hand = nightHandToPlanner; this.shelter = maybeNightShelter; this.seal = caveNightSeal; this.hands = nightHandsFree;'].join('\n'), sb);
  return sb;
}

test('escalier de grotte lancé : la nuit ne coupe pas le skill', async () => {
  const sb = night();
  sb.trip({ y0: 72, start: null, dig: true });
  assert.strictEqual(await sb.hand(), true);
  assert.strictEqual(sb.skillTok.cancelled, false);
  sb.bot.entity.position.y = 58;                                 // escalier fini, il rejoint le minerai 14 blocs plus bas
  sb.trip({ y0: 72, start: null, dig: false });
  assert.strictEqual(await sb.hand(), true);
  assert.strictEqual(sb.skillTok.cancelled, false);
  sb.trip({ y0: 58, top: 72, start: { x: 40, z: 0 }, dig: false });   // trajet repris après une alerte : il marche dans la grotte
  assert.strictEqual(await sb.hand(), true);
  assert.strictEqual(sb.skillTok.cancelled, false);
  assert.deepStrictEqual(sb.events, []);
});

test('à deux pas de la première marche : il y va ; encore loin en surface, ou remonté sur une colline : coupé comme avant', async () => {
  const near = night();
  near.trip({ y0: 70, start: { x: 10, z: 4 }, dig: false });
  assert.strictEqual(await near.hand(), true);
  assert.strictEqual(near.skillTok.cancelled, false);
  for (const [d, y] of [[{ y0: 70, start: { x: 30, z: 4 }, dig: false }, 70], [{ y0: 64, start: { x: 10, z: 4 }, dig: false }, 84],   // carteC10/NethBot2 10.74
    [{ y0: 70, start: null, dig: false }, 69], [null, 70]]) {                            // escalier raté en haut : il marcherait dehors
    const sb = night();
    sb.trip(d); sb.bot.entity.position.y = y;
    assert.strictEqual(await sb.hand(), true, 'le planner re-décide');
    assert.strictEqual(sb.skillTok.cancelled, true, JSON.stringify(d));
    assert.deepStrictEqual(sb.events.map((e) => e.type), ['night_preempt']);
  }
});

test('un escalier qui ne descend pas (eau, gravier) ne retient pas la nuit : 45 s pour gagner 3 blocs', async () => {
  const sb = night();
  sb.trip({ y0: 72, start: null, dig: true, at: Date.now() - 50000 });
  assert.strictEqual(await sb.hand(), true);
  assert.strictEqual(sb.skillTok.cancelled, true, 'toujours à 2 blocs du haut : le planner reprend la nuit');
  const ok = night();
  ok.trip({ y0: 72, start: null, dig: true, at: Date.now() - 50000 }); ok.bot.entity.position.y = 68;
  await ok.hand();
  assert.strictEqual(ok.skillTok.cancelled, false);
});

test('aucun abri creusé pendant l\'escalier, même quand il a commencé pendant que la nuit attendait les mains libres', async () => {
  const a = night();
  a.trip({ y0: 72, start: null, dig: true });
  assert.strictEqual(await a.shelter(true, { force: true }), false);
  assert.ok(!a.deep, 'ni retour au chantier par /home, ni autre descente');
  const b = night({ during: (sb) => sb.trip({ y0: 72, start: null, dig: true }) });   // `night_work busy`, puis `dig_in`
  assert.strictEqual(await b.shelter(true, { force: true }), false);
  assert.deepStrictEqual(b.events, []);
  await assert.rejects(night({ idle: true }).shelter(true, { force: true }), /ABRI/, 'aucun skill : l\'abri part comme avant');
});

test('skill parti pendant l\'attente, encore en surface : le planner reprend la nuit, pas de trou creusé pendant qu\'il travaille', async () => {
  const sb = night({ during: (s) => s.trip({ y0: 70, start: { x: 30, z: 0 }, dig: false }) });
  assert.strictEqual(await sb.shelter(true, { force: true }), false);
  assert.strictEqual(sb.skillTok.cancelled, true);
  assert.deepStrictEqual(sb.events.map((e) => e.type), ['night_preempt']);
  const own = night(); own._nightHold = 1;                       // c'est le planner lui-même qui s'abrite
  await assert.rejects(own.shelter(true, { force: true }), /ABRI/);
  assert.strictEqual(own.skillTok.cancelled, false);
});

test('l\'attente des mains libres ne coupe pas un escalier de grotte', async () => {
  const sb = night();
  sb.trip({ y0: 72, start: null, dig: true });
  assert.strictEqual(await sb.hands(), false);
  assert.strictEqual(sb.skillTok.cancelled, false);
});

test('de nuit, 8 blocs sous la surface : les ouvertures derrière lui rebouchées une fois, et la nuit le sait sous terre', async () => {
  const sb = night();
  sb.trip({ y0: 72, start: null, dig: true });
  sb.bot.entity.position.y = 66;
  await sb.seal();
  assert.strictEqual(sb._nightWork, null, 'trop haut');
  sb.bot.entity.position.y = 63;
  await sb.seal();
  assert.strictEqual(sb.filling, false, 'l\'escalier ne reprend qu\'une fois la pose finie : sinon elle lui changeait l\'outil en main');
  await sb.seal();
  assert.strictEqual(sb._nightWork.surfaceY, 72);
  assert.strictEqual(sb._nightWork.night, 1);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.phase, e.y, e.sealed]), [['night_work', 'cave_sealed', 63, 2]]);
  const day = night(); day.nightLockdownNow = () => false;
  day.trip({ y0: 72, start: null, dig: true }); day.bot.entity.position.y = 50;
  await day.seal();
  assert.deepStrictEqual(day.events, [], 'de jour, ou armé : rien');
});

// carteC10/NethBot2 12.20 (poche à y 72, escalier parti de y 79 dehors : squelette, 20 → 8 PV) et carteC2/NethBot2 12.88.
test('de nuit, la marche d\'approche ne ressort pas de sa poche : arrêtée avant la surface, l\'escalier part de là', async () => {
  const walk = async (tucked, flee) => {
    let fail = null;
    const log = [];
    const pos = { x: 33, y: 66, z: 128 };
    const sb = {
      bot: { entity: { position: pos }, look: async () => {}, pathfinder: { goto: () => new Promise((ok, no) => {
        fail = no;
        const iv = setInterval(() => { if (!fail) return clearInterval(iv); pos.y += 1; if (pos.y >= 84) { clearInterval(iv); fail = null; Object.assign(pos, { x: 27, z: 115 }); ok(); } }, 60);
      }) } },
      caveIronPick: require('./caveIron'), _tpCount: 0, emit: (e) => log.push(e), stopMotion() { const f = fail; fail = null; if (f) f(new Error('The goal was changed')); },
      Date, Math, Object, Number, String, setInterval, clearInterval, withTimeout: (p) => p.catch(() => null), _caveGo: (g) => sb.bot.pathfinder.goto(g).catch(() => null), CAVE_WALK_IDLE_MS: 10000,
      Movements: function () {},
      withTempMovements: async (b, M, t, fn) => fn(), pfGoals: { GoalNearXZ: function (x, z) { Object.assign(this, { x, z }); } },
      descendDiagonal: async () => { log.push({ type: 'dig', y: pos.y }); return { ok: true }; }, descentSurvivalTick: async () => {}, rebuildPickHere: async () => false,
      nightTuckedNow: () => tucked, nightUndergroundNow: () => pos.y <= 76, _caveAlert: () => (flee ? 'creeper' : null),
    };
    vm.createContext(sb);
    vm.runInContext("'use strict';\n" + line('_caveDown') + fnSrc('_caveStairTo') + '\nthis.stair = _caveStairTo; this.down = () => _caveDown;', sb);
    await sb.stair({ x: 58, y: 34, z: 114 }, { cancelled: false });
    const y = log.find((e) => e.type === 'dig').y;
    assert.strictEqual(sb.down().top, y);
    pos.y = 60; Object.assign(pos, { x: 32, z: 114 });            // coupé à mi-chemin, repris de là
    await sb.stair({ x: 58, y: 34, z: 114 }, { cancelled: false });
    assert.strictEqual(sb.down().top, y, 'la surface reste celle du premier départ');
    return y;
  };
  const y = await walk(true);
  assert.ok(y >= 77 && y <= 82, 'parti de y ' + y);               // un contrôle toutes les 250 ms, 60 ms par bloc
  assert.strictEqual(await walk(false), 84, 'de jour, ou armé : il marche jusqu\'à la première marche');
  assert.strictEqual(await walk(true, true), 84, 'pendant une fuite : on ne lui coupe pas les jambes');
});

test('câblage : l\'escalier dit où il en est, runCaveIron remet à zéro', () => {
  const st = fnSrc('_caveStairTo');
  const at = (x) => { const i = st.indexOf(x); assert.ok(i > 0, x); return i; };
  assert.ok(at('start: plan.start, dig: false') < at('start: null, dig: true') && at('start: null, dig: true') < at('_caveDown.dig = false'));
  assert.match(st, /await caveNightSeal\(\)/);
  assert.strictEqual((fnSrc('runCaveIron').match(/_caveDown = null;/g) || []).length, 2);
});
