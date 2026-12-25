'use strict';
// CÂBLAGE du warden et du deep dark : le vrai texte d'index.js dans un bac à sable `vm`, avec les vrais deepDark, homewarp, goalHold,
// creeperEscape, survival et deathLoot. Les scènes sont celles des journaux des 24 et 25/12 : site7/NethBot3, siteD15/NethBot2, site8 et site10 (les trois).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const D = require('./deepDark');
const G = require('./goalHold');
const homewarp = require('./homewarp');
const deathLoot = require('./deathLoot');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, `${l} introuvable au niveau module`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^\\}$`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:let|const) ${n} = [^;]+;`, 'm'), n).replace(/^(let|const)/, 'var');
const clone = (x) => JSON.parse(JSON.stringify(x));

const REG = { effectsByName: { Darkness: { id: 32 }, Hunger: { id: 16 } } };
const BASE = { x: 53.5, y: 108, z: 18.5 };
const ROCK = { name: 'deepslate', boundingBox: 'block' };
const AIR = { name: 'air', boundingBox: 'empty' };
const T0 = 1_798_157_288_211;
const STATE = ['_wardenRun', '_wardenSeq', '_wardenQuietUntil', '_wardenPreempted', '_wardenSign', '_wardenLast', '_wardenLeft', '_darkUntil', '_darkGuard', '_darkLoaded', '_darkReadAt',
  '_darkEvAt', '_lootCutAt', '_tpaHeldAt', 'WARDEN_RUN_MS', 'WARDEN_WALK_MS', 'WARDEN_QUIET_MS', 'WARDEN_NEAR', 'WARDEN_AWAY'];
const FNS = ['wardenAlert', 'wardenLeave', 'wardenWalk', 'wardenEnd', 'wardenTick', 'wardenHold', 'wardenSpawned', 'wardenEffect', 'cutSkillForWarden', 'loadDark', 'darkZoneAt', 'noteDarkZone',
  'saveDark', 'shareDark', 'mateZonesNow', 'darkBeat', 'deepDarkAvoid', 'darkStepCost', 'darkGuarded', 'nestAt', 'workHomePos', 'dropWorkInNest', 'fledWork', 'workNest', 'holdImminent',
  'safeHomeVeto', 'safeWarpHome', 'awaitWarp', 'lifeStale', 'rdvSafeNow', 'atMyBase', 'mateInWarden', 'matesToJoin', 'tpaHeldBy', 'isAllowed', 'lootKeepsBack', 'lootDueNow', 'lootQuietAt', 'lootBackGood'];

/** Un bot, son serveur (/home, /back) et une horloge simulée. `o.home` : 'ok' | 'refused' | 'missing' ; `o.tick(w, sb)` à chaque attente. */
function scene(o = {}) {
  const w = { t: T0, events: [], cmds: [], calls: [], moves: [], timers: [], memo: clone(o.memo || {}), warps: [] };
  const at = o.at || [94.5, -24, -112.5];
  const me = { id: 1, name: 'player', position: new Vec3(...at), onGround: true };
  class ClockDate extends Date { static now() { return w.t; } }
  const bot = {
    username: 'NethBot1', health: o.hp == null ? 20 : o.hp, isAlive: true, entity: me, entities: { 1: me }, players: {}, registry: REG, game: { dimension: 'overworld' }, _mcaSeed: 's7',
    time: { timeOfDay: 6000 }, inventory: { items: () => [] },
    chat(c) {
      w.cmds.push({ c, t: w.t });
      const to = c === '/home safe' ? (o.home || 'ok') === 'ok' && [BASE.x, BASE.y, BASE.z] : c === '/back' ? o.back : c === '/home work' ? o.work : null;
      if (c === '/home safe' && o.home === 'missing') w.warps.push({ at: w.t + 100, fn: () => { sb._homeMissingAt.safe = w.t; } });
      if (c === '/home safe' && o.home === 'refused') w.warps.push({ at: w.t + 100, fn: () => { sb._homeRefusedAt.safe = w.t; } });
      if (to) w.warps.push({ at: w.t + (o.lagMs || 150), fn: () => { me.position = new Vec3(...to); sb.onTeleport(); } });
    },
    setControlState(k, v) { w.calls.push(`${k}:${v}`); },
    pvp: { target: null, stop() { this.target = null; w.calls.push('pvp_stop'); }, attack(e) { this.target = e; w.calls.push('attack:' + e.name); } },
    targetDigBlock: { name: 'deepslate' }, stopDigging() { w.calls.push('stop_dig'); this.targetDigBlock = null; },
    pathfinder: { goal: { name: 'galerie' }, movements: {}, setGoal(g) { this.goal = g; w.calls.push(g ? 'goal' : 'no_goal'); }, isMoving: () => false },
    blockAt: o.blockAt || (() => ROCK),
  };
  const planner = { cancelled: false };
  const skill = { cancelled: false, skillParent: planner };
  const tick = async (ms) => {
    await new Promise((r) => setImmediate(r));                      // rien n'avance dans l'instant de l'appel
    w.t += ms;
    for (const list of ['warps', 'timers']) { const due = w[list].filter((k) => k.at <= w.t); w[list] = w[list].filter((k) => k.at > w.t); due.forEach((k) => k.fn()); }
    if (o.tick) o.tick(w, sb);
    await new Promise((r) => setImmediate(r));
  };
  const sb = {
    bot, Date: ClockDate, Math, Object, Set, Map, Number, String, Array, JSON, Promise, Infinity, console, setTimeout: (fn, ms) => { w.timers.push({ fn, at: w.t + ms }); },
    deepDark: Object.assign({}, D, { shared: D.createDeepDark({ now: () => w.t }) }), homewarp, deathLoot,
    emit: (e) => w.events.push(clone(e)), swallow: (c, e) => { throw e; }, sleep: tick,
    HOME_SAFE: 'safe', HOME_WORK: 'work', HOME_DEATH: 'death', IS_MAPPER: false, REGROUP: true, whitelist: [], commandAllowed: (c) => o.commands !== false || !/^\//.test(c),
    loadBaseState: () => clone(w.memo), saveBaseState: (s) => { w.memo = clone(s); }, _beatNow: () => w.calls.push('beat'),
    presence: o.mates ? { list: () => clone(o.mates) } : null,
    deathSpots: { addNests: () => [], nests: () => [], nestAt: (x, y, z) => (o.nest ? o.nest({ x, y, z }) : null) }, loadNests() {}, nestBrave: () => false,
    _workSet: true, _forgetDeepWork: (why) => w.calls.push('forget:' + why), _fledAt: null, _nestEvAt: {}, FLED_RADIUS: 16, FLED_CALM_MS: 60000, FLED_MAX_MS: 300000, FLED_HP: 12,
    _ironCaveCache: { at: w.t, cave: {} }, _caveDiaNearCache: { at: w.t, val: true },
    _lifeGen: 3, taskToken: skill, taskCtl: { active: 'autonomous' }, _curGoal: { name: 'diamond_caves', skill: 'caveHunt' }, migrationOwnsBot: () => false,
    _shelterInFlight: o.shelter ? Promise.resolve() : null, _shelterTok: o.shelter ? { cancelled: false } : null, lastShelterT: 5, _lavaExit: null, _creeperFlee: null, _waterEscape: null,
    _imminentBusy: false, _imminentRescue: false, _imminentSeq: 0, _imminentRetryAt: 0,
    _homeRefusedAt: {}, _homeMissingAt: {}, _rdvNoHomeUntil: 0, _safeHomeSurface: true, _safeHomePos: { x: 53, y: 108, z: 18 }, _safeWet: !!o.wet, _wornArmor: () => new Set(),
    rescueWarpVeto: () => ({ veto: !!o.camped, why: 'camped', deaths: 3 }), _recentDeathPositions: () => [], isNight: () => !!o.night, noteHostileNearSafeHome: () => false, _homeCampedEventAt: 0, CAMPED_EVENT_EVERY_MS: 60000,
    furnaceBeforeLeaving: async () => {}, isInWater: () => false, nearbyHostiles: () => [], SCAFFOLD: [], secureSpot: async () => { w.calls.push('mur'); }, withTimeout: (p) => p, _tpWarmupAt: o.warmup || 0, _tpCancelledAt: 0,
    isSilentSafeFailure: () => false, _waterLock: { holder: () => null }, _safeNoopStreak: 0, SAFE_NOOP_MAX: 3, dashWatchOpen() {}, noteSafeArrival: async () => false, _tpCount: 0, _floatSettleUntil: 0,
    skeletonRushYield: (by) => { w.calls.push('yield:' + by); return false; },
    stopMotion: (x = {}) => { w.calls.push('stop' + (x.force ? '!' : '')); bot.pathfinder.setGoal(null); bot.pvp.stop(); if (x.arm && bot.targetDigBlock) bot.stopDigging(); },
    _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release,
    creeperEscape: require('./creeperEscape'), creeperAwayPoint: require('./creeper').awayPoint, lavaGuard: { strictFor() {} }, vec3Lib: (x, y, z) => new Vec3(x, y, z), Movements: class {},
    withTempMovements: async (b, M, tweaks, fn) => { w.moves.push(tweaks); return fn(); }, isThreatHostile: (e) => e.name !== 'warden' && e.name !== 'player',
    pfGoals: { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z, r) { Object.assign(this, { x, z, r }); } } },
    _deathDebtBusy: false, _lootLater: null, _deathHomePos: null, _agedDebt: (d) => d,
  };
  G.installGoalHold(bot.pathfinder, sb._creeperHold, () => w.t);
  vm.createContext(sb);
  vm.runInContext([...STATE.map(lineSrc), ...FNS.map(fnSrc)].join('\n'), sb);
  const run = (c) => vm.runInContext(c, sb);
  run('bot._mcaSafeVeto = (ctx) => !!safeHomeVeto(ctx); bot._mcaWorkVeto = (op) => workNest(op);');
  run(grab(/^bot\._mcaWarpHold = .*$/m, '_mcaWarpHold'));
  run('var onTeleport = ' + grab(/onTeleport: \(\) => \{[^\n]*\}(?=,)/, 'onTeleport').replace('onTeleport: ', ''));
  w.home = () => w.cmds.filter((c) => c.c === '/home safe');
  w.ev = (type) => w.events.filter((e) => e.type === type);
  w.pass = async (ms, step = 250) => { for (let i = 0; i < ms; i += step) await tick(step); };
  w.mob = (id, name, x, y, z) => { bot.entities[id] = { id, name, type: 'hostile', isValid: true, position: new Vec3(x, y, z) }; return bot.entities[id]; };
  return { w, sb, bot, me, run, planner, skill };
}

// ─── B. PARTIR ─────────────────────────────────────────────────────────────────────────────────

test('site8/NethBot1, 34,61 : le cri sans aucun warden en vue (20 → 5 PV) : /home safe part dans le même instant, le but est coupé, le second coup n\'ajoute rien', async () => {
  const s = scene({ lagMs: 1500 });
  s.run('wardenAlert("hit")');
  assert.deepStrictEqual(s.w.cmds, [{ c: '/home safe', t: T0 }], 'avant le paquet de vie, sans attendre une seconde');
  assert.strictEqual(s.skill.cancelled, true, 'la chasse au diamant est coupée');
  assert.strictEqual(s.planner.cancelled, false, 'le planner, lui, vit : il re-décide à la maison');
  assert.ok(s.w.calls.includes('stop_dig') && s.bot.pathfinder.goal === null);
  assert.strictEqual(s.run('_imminentBusy'), true, 'la garde des PV, le bouchon et le soin attendent');
  assert.strictEqual(s.sb._creeperHold.owner, 'warden');
  const a = s.w.ev('warden_alert')[0];
  assert.deepStrictEqual([a.by, a.dist, a.act, a.x, a.y, a.z], ['hit', null, 'home', 94, -24, -113]);
  s.bot.health = 5;
  await s.w.pass(100, 50);
  s.run('wardenAlert("hit")');
  await s.w.pass(2000);
  assert.strictEqual(s.w.home().length, 1, 'une seule sortie');
  const end = s.w.ev('warden_escape_end')[0];
  assert.deepStrictEqual([end.why, end.by, end.hits, end.hp0], ['home', 'hit', 2, 20]);
  assert.strictEqual(s.run('_imminentBusy'), false);
  assert.strictEqual(s.sb._creeperHold.owner, null);
  assert.ok(s.me.position.y > 100, 'à la maison');
  assert.ok(!s.w.calls.includes('mur'));
});

test('siteD15/NethBot2, 32,91 : à 1,3 PV, ni signet de mort, ni bouchon, ni soin sur place ne passent devant', async () => {
  const s = scene({ at: [231.5, -40, -24.5], hp: 1.3 });
  s.w.mob(77, 'warden', 238.6, -42, -22.5);
  s.run('wardenAlert("hit")');
  assert.strictEqual(s.w.home().length, 1);
  assert.strictEqual(s.w.ev('warden_alert')[0].dist, 7.6);
  vm.runInContext(fnSrc('imminentTick'), s.sb);
  s.sb.imminentState = () => { throw new Error('la garde des PV ne regarde rien pendant la sortie'); };
  s.run('imminentTick()');
  // Chacun rend la main avant de lire quoi que ce soit (un nom inconnu lèverait).
  for (const [n, call] of [['plugStep', 'plugStep("dia_armor")'], ['healFirstStep', 'healFirstStep({ name: "dia_armor" })'], ['recoverLowHp', 'recoverLowHp("dia_armor")']]) {
    const sb = vm.createContext({ _wardenRun: { by: 'hit' } });
    vm.runInContext(fnSrc(n), sb);
    const r = await vm.runInContext(call, sb);
    assert.ok(r === false || r === null || r.outcome === 'cancelled', `${n} : ${JSON.stringify(r)}`);
  }
  s.bot.health = 0;
  s.run('wardenEnd("died")');
  assert.strictEqual(s.sb._creeperHold.owner, null);
});

test('un warden chargé à 32 blocs suffit, à travers les murs, à peine sorti de terre', async () => {
  const s = scene({ at: [231.5, -40, -24.5] });
  const e = s.w.mob(77, 'warden', 263.5, -40, -24.5);
  s.run('wardenSpawned(bot.entities[77])');
  assert.strictEqual(s.w.home().length, 1);
  assert.strictEqual(s.w.ev('warden_alert')[0].by, 'mob');
  await s.w.pass(1500);
  assert.strictEqual(s.w.ev('warden_escape_end')[0].why, 'home');
  // Un zombie n'est pas un warden, et la seconde d'après relit les entités déjà là.
  const b = scene({ at: [231.5, -40, -24.5] });
  b.w.mob(5, 'zombie', 232, -40, -24);
  b.run('wardenSpawned(bot.entities[5]); wardenTick()');
  assert.deepStrictEqual(b.w.cmds, []);
  b.bot.entities[77] = e;
  b.run('wardenTick()');
  assert.strictEqual(b.w.home().length, 1);
});

test('à 40 blocs, il continue son travail (un repli coûte 85 s), le lieu est noté et personne n\'ira ; la seconde où le warden est à 32, il part', () => {
  const s = scene({ at: [231.5, -40, -24.5] });
  const far = s.w.mob(77, 'warden', 271.5, -40, -24.5);
  s.run('wardenSpawned(bot.entities[77]); wardenTick(); wardenTick()');
  assert.deepStrictEqual([s.w.cmds.length, s.run('_wardenRun'), s.skill.cancelled, s.bot.targetDigBlock !== null], [0, null, false, true]);
  assert.deepStrictEqual(s.w.ev('warden_alert').map((a) => [a.act, a.dist]), [['stay', 40]], 'dit une fois');
  assert.strictEqual(s.run('_wardenSign'), null, 'ce n\'est pas une alerte : les équipiers peuvent venir');
  assert.ok(s.w.calls.includes('beat'), 'ils savent où il est');
  assert.strictEqual(s.run('deepDarkAvoid({ x: 250, y: -40, z: -24 }, "diamond")'), true, 'pas de cible vers lui');
  assert.strictEqual(s.run('deepDarkAvoid(bot.entity.position, "gallery")'), false, 'ici, si');
  s.w.t += 241000;                                                                  // quatre minutes plus tard, il est toujours là
  s.run('wardenTick(); wardenTick()');
  assert.deepStrictEqual(s.w.ev('warden_alert').map((a) => a.act), ['stay', 'stay'], 'redit : sa zone reste chaude');
  assert.strictEqual(s.run('deepDarkAvoid({ x: 250, y: -40, z: -24 }, "diamond")'), true);
  far.position = new Vec3(263.6, -40, -24.5);
  s.run('wardenTick()');
  assert.strictEqual(s.w.home().length, 0, '32,1');
  far.position = new Vec3(263.5, -40, -24.5);
  s.run('wardenTick()');
  assert.strictEqual(s.w.home().length, 1);
});

test('rester ne m\'enferme jamais : le départ se juge à la distance réelle, la zone est un cylindre ; à 31 blocs de côté et 10 plus bas, elle naît froide', () => {
  const s = scene({ at: [0.4, -50, 0.4] });
  const war = s.w.mob(77, 'warden', 0, 0, 0);
  const see = (dx, dy, dz) => {
    s.sb.deepDark.shared = D.createDeepDark({ now: () => s.w.t });
    s.run('_wardenLeft.clear()');
    war.position = new Vec3(0.4 + dx, -50 + dy, 0.4 + dz);
    s.run('wardenTick()');
    return [s.run('deepDark.shared.zones()').map((z) => (z.at ? 'chaude' : 'froide')).join(), s.run('deepDarkAvoid(bot.entity.position)')];
  };
  assert.deepStrictEqual(see(31, -10, 0), ['froide', false]);
  assert.deepStrictEqual(see(40, 0, 0), ['chaude', false]);
  assert.deepStrictEqual(see(10, -31, 0), ['chaude', false], 'juste dessous, mais pas au même étage');
  let n = 0;
  for (let dx = 0; dx <= 45; dx += 2.9) for (let dz = 0; dz <= 34; dz += 6.7) for (let dy = -45; dy <= 45; dy += 4.5) {
    if (Math.hypot(dx, dy, dz) <= 32) continue;
    n++;
    const [zones, shut] = see(dx, dy, dz);
    assert.ok(zones && !shut, `warden à ${[dx, dy, dz].join()} : ${zones}`);
  }
  assert.ok(n > 1000 && !s.w.cmds.length, String(n));
  // À la maison il reste dès 24 blocs : 15 de côté et 20 plus bas, la zone garde la hauteur du warden, pas la mienne.
  const h = scene({ at: [BASE.x, BASE.y, BASE.z] });
  h.w.mob(77, 'warden', BASE.x + 15, BASE.y - 20, BASE.z);
  h.run('wardenTick()');
  assert.deepStrictEqual([h.w.ev('warden_alert')[0].act, h.w.ev('warden_alert')[0].dist, h.run('deepDarkAvoid(bot.entity.position)')], ['stay', 25, false]);
});

test('site10 : avant tout coup, en marche (NethBot3, 18,5), en plein repas (NethBot1, 19,6), en creusant (NethBot1, 33,5) ou en plein combat, au premier signe', () => {
  const busy = {
    marche: (s) => { s.bot.targetDigBlock = null; s.bot.pathfinder.setGoal({ name: 'diamant' }); },
    repas: (s) => { s.bot.usingHeldItem = true; s.bot.targetDigBlock = null; s.sb.eatLockActive = () => true; },
    minage: (s) => { s.bot.targetDigBlock = { name: 'deepslate_diamond_ore' }; },
    combat: (s) => { s.bot.pvp.target = s.w.mob(5, 'zombie', 7, -41, 146); G.hold(s.sb._creeperHold, T0 + 5000, 'duel'); },
    foule: (s) => { G.hold(s.sb._creeperHold, T0 + 5000, 'crowd'); },
  };
  const signs = {
    'il sort de terre': (s) => { s.w.mob(77, 'warden', 20, -45, 146); s.run('wardenSpawned(bot.entities[77])'); },
    'il était déjà là': (s) => { s.w.mob(77, 'warden', 7.6, -41, 146); s.run('wardenTick()'); },
    'le premier crieur, avant qu\'il existe': (s) => s.run('wardenEffect(bot.entity, { id: 32, amplifier: 0, duration: 260 })'),
  };
  for (const [doing, set] of Object.entries(busy)) for (const [sign, give] of Object.entries(signs)) {
    const s = scene({ at: [6.5, -41, 146.5], hp: 19 });
    set(s);
    give(s);
    assert.deepStrictEqual(s.w.home(), [{ c: '/home safe', t: T0 }], `${doing}, ${sign}`);
    assert.deepStrictEqual([s.bot.pathfinder.goal, s.bot.pvp.target, s.bot.targetDigBlock], [null, null, null], `${doing}, ${sign}`);
    assert.strictEqual(s.sb._creeperHold.owner, 'warden', `${doing}, ${sign}`);
    assert.strictEqual(s.skill.cancelled, true);
  }
});

test('site10/NethBot1, 32,78 puis 33,51 : après le premier cri, le diamant du même endroit n\'est plus une cible', async () => {
  const s = scene({ at: [-32.5, -51, -31.5] });
  s.run('wardenAlert("hit")');
  s.bot.health = 5;
  await s.w.pass(44000, 1000);                                    // soigné à la maison, il re-choisit
  assert.strictEqual(s.run('deepDarkAvoid({ x: -33, y: -53, z: -33 }, "diamond_near")'), true);
  assert.strictEqual(s.w.ev('deep_dark_skip')[0].why, 'zone');
  assert.strictEqual(s.run('deepDarkAvoid({ x: 40, y: -53, z: -33 }, "diamond_near")'), false, 'ailleurs, si');
});

test('l\'effet Darkness (numéro 32) fait partir ; un autre effet, un autre joueur, ou la maison : rien', async () => {
  const s = scene();
  s.run('wardenEffect({ id: 9 }, { id: 32, amplifier: 0, duration: 260 }); wardenEffect(bot.entity, { id: 16, amplifier: 0, duration: 600 })');
  assert.deepStrictEqual(s.w.cmds, []);
  s.run('wardenEffect(bot.entity, { id: 32, amplifier: 0, duration: 260 })');
  assert.strictEqual(s.w.home().length, 1);
  assert.strictEqual(s.w.ev('warden_alert')[0].by, 'darkness');
  const b = scene({ at: [BASE.x, BASE.y, BASE.z] });
  b.run('wardenEffect(bot.entity, { id: 32, amplifier: 0, duration: 260 })');
  assert.deepStrictEqual(b.w.cmds, []);
  assert.strictEqual(b.run('_wardenRun'), null);
});

test('pendant le voyage du butin, un warden à 40 blocs ne le coupe pas ; à 30, si', () => {
  const s = scene({ at: [231.5, -40, -24.5] });
  s.sb._deathDebtBusy = true;
  const war = s.w.mob(77, 'warden', 271.5, -40, -24.5);
  s.run('wardenTick()');
  assert.deepStrictEqual([s.w.home().length, s.run('_wardenSeq'), s.skill.cancelled], [0, 0, false]);
  war.position = new Vec3(261.5, -40, -24.5);
  s.run('wardenTick()');
  assert.deepStrictEqual([s.w.home().length, s.run('_wardenSeq')], [1, 1]);
});

test('dix signes d\'affilée : une seule sortie, puis vingt secondes de silence ; le même warden, loin, n\'en relance pas, de près si', async () => {
  const s = scene({ at: [231.5, -40, -24.5] });
  s.w.mob(77, 'warden', 238.6, -42, -22.5);
  for (let i = 0; i < 10; i++) s.run('wardenAlert("mob"); wardenAlert("darkness"); wardenTick()');
  await s.w.pass(1500);
  s.me.position = new Vec3(200, -40, -24.5);                                     // il y retourne, ou on l'y emmène
  await s.w.pass(3000);
  s.run('wardenTick()');
  assert.strictEqual(s.w.home().length, 1);
  await s.w.pass(20000);
  s.me.position = new Vec3(150, -40, -24.5);
  s.run('wardenTick()');
  assert.strictEqual(s.w.home().length, 1, 'à 88 blocs, celui qu\'on vient de quitter ne compte plus');
  s.me.position = new Vec3(208, -40, -24.5);
  s.run('wardenTick()');
  assert.strictEqual(s.w.home().length, 2, 'à 31 blocs, si');
  assert.strictEqual(s.w.ev('warden_escape_end').length, 1);
});

test('un coup, même pendant le silence d\'après-sortie, relance la sortie', async () => {
  const s = scene();
  s.run('wardenAlert("hit")');
  await s.w.pass(1000);
  s.me.position = new Vec3(94.5, -24, -112.5);
  s.run('wardenAlert("darkness")');
  assert.strictEqual(s.w.home().length, 1);
  s.run('wardenAlert("hit")');
  assert.strictEqual(s.w.home().length, 2);
});

test('/home refusé : il s\'éloigne à pied sous son verrou, sans creuser, un /home toutes les huit secondes au plus', async () => {
  const corridor = (q) => ((q.y === -24 || q.y === -23) && q.z === -113 && q.x >= 60 && q.x <= 140 ? AIR : ROCK);
  const s = scene({ home: 'refused', blockAt: corridor, at: [94.5, -24, -112.5] });
  const war = s.w.mob(77, 'warden', 88.5, -24, -112.5);
  s.run('wardenAlert("mob")');
  await s.w.pass(1200);
  const goal = s.bot.pathfinder.goal;
  assert.ok(goal && goal.x > 94, 'du côté opposé : ' + JSON.stringify(goal));
  assert.deepStrictEqual([s.w.moves[0].canDig, s.w.moves[0].scafoldingBlocks.length, s.w.moves[0].allow1by1towers], [false, 0, false]);
  assert.strictEqual(s.w.ev('warden_alert').length, 2);
  assert.strictEqual(s.w.ev('warden_alert')[1].act, 'walk');
  s.bot.pathfinder.setGoal({ name: 'minerai' });
  assert.strictEqual(s.bot.pathfinder.goal, goal, 'personne ne lui vole ses jambes');
  await s.w.pass(12000);
  const at = s.w.home().map((c) => c.t);
  assert.ok(at.length >= 2 && at.every((t, i) => !i || t - at[i - 1] >= 8000), at.map((t) => t - T0).join(' '));
  assert.ok(!s.w.calls.includes('mur'));
  war.position = new Vec3(54.5, -24, -112.5);
  await s.w.pass(9000);
  assert.strictEqual(s.w.ev('warden_escape_end').length, 0, 'à 40 blocs il marche encore : arrêté au seuil du départ, il repartirait au premier pas du warden');
  war.position = new Vec3(20, -24, -112.5);
  await s.w.pass(9000);
  assert.strictEqual(s.w.ev('warden_escape_end')[0].why, 'away');
  assert.strictEqual(s.sb._creeperHold.owner, null);
  assert.strictEqual(s.bot.pathfinder.goal, null);
});

test('pas de signet du tout : une seule commande, puis à pied ; maison campée ou mouillée : elle vaut mieux qu\'un warden', async () => {
  const s = scene({ home: 'missing' });
  s.run('wardenAlert("darkness")');
  await s.w.pass(30000);
  assert.strictEqual(s.w.home().length, 1);
  assert.strictEqual(s.w.ev('warden_escape_end').length, 1, 'plus d\'obscurité ni de warden : fini');
  for (const o of [{ camped: true }, { wet: true }]) {
    const c = scene(o);
    c.run('wardenAlert("hit")');
    assert.strictEqual(c.w.home().length, 1, JSON.stringify(o));
  }
});

test('parti devant un warden, il arrive chez lui comme un blessé (fledHome, depuis le début de la sortie) ; /home refusé ou mort en route : non', async () => {
  const s = scene({ lagMs: 1500 }); const fled = [];
  s.sb.fledHome = (since) => fled.push(since);
  s.run('wardenAlert("hit")');
  await s.w.pass(3000);
  assert.deepStrictEqual([fled, s.w.ev('warden_escape_end').map((e) => e.why)], [[T0], ['home']]);
  const no = scene({ home: 'refused' });
  no.sb.fledHome = (since) => fled.push(since);
  no.run('wardenAlert("hit")');
  await no.w.pass(5000);
  const dead = scene();
  dead.sb.fledHome = (since) => fled.push(since);
  dead.sb.safeWarpHome = async () => { dead.sb._lifeGen++; return { warped: true }; };
  dead.run('wardenAlert("hit")');
  await dead.w.pass(1000);
  assert.deepStrictEqual(fled, [T0]);
});

test('le warden d\'un mineur, 150 blocs sous la base : on ne bouge pas, on retient le lieu à SA hauteur, une fois', () => {
  const s = scene({ at: [80, 108, 30] });
  s.w.mob(77, 'warden', 60, -45, 20);
  s.run('wardenTick(); wardenTick(); wardenSpawned(bot.entities[77])');
  assert.deepStrictEqual(s.w.cmds, []);
  assert.strictEqual(s.run('_wardenRun'), null);
  assert.deepStrictEqual(s.w.ev('warden_alert').map((e) => e.act), ['stay']);
  assert.deepStrictEqual(s.w.memo.darkZones.map((z) => [z.x, z.y, z.z]), [[60, -45, 20]]);
  assert.strictEqual(s.skill.cancelled, false);
});

test('dans son abri de nuit : l\'abri est coupé aussi, et pourra être refait à la maison', async () => {
  const s = scene({ shelter: true, night: true });
  s.run('wardenAlert("hit")');
  assert.strictEqual(s.sb._shelterTok.cancelled, true);
  assert.strictEqual(s.sb.lastShelterT, 0);
  assert.strictEqual(s.w.home().length, 1);
});

test('en lave ou devant un creeper, leur sortie garde les jambes ; le /home part quand même', () => {
  for (const k of ['_lavaExit', '_creeperFlee']) {
    const s = scene();
    s.sb[k] = { t0: 1 };
    G.hold(s.sb._creeperHold, T0 + 6000, k === '_lavaExit' ? 'lava' : 'creeper');
    s.run('wardenAlert("hit")');
    assert.strictEqual(s.w.home().length, 1);
    assert.notStrictEqual(s.sb._creeperHold.owner, 'warden');
  }
});

test('entre deux buts : wardenHold attend la fin de la sortie ; la mort la clôt', async () => {
  const s = scene();
  assert.strictEqual(await s.run('wardenHold(3)'), false, 'rien en cours : pas une milliseconde');
  s.run('wardenAlert("hit")');
  assert.strictEqual(await s.run('wardenHold(3)'), true);
  assert.strictEqual(s.run('_wardenRun'), null);
  assert.strictEqual(s.run('_wardenPreempted'), 'diamond_caves');
  const d = scene();
  d.run('wardenAlert("hit")');
  d.run('_lifeGen++; wardenEnd("died")');
  assert.strictEqual(d.w.ev('warden_escape_end')[0].why, 'died');
  await d.w.pass(4000);
  assert.strictEqual(d.w.ev('warden_escape_end').length, 1);
  assert.strictEqual(d.run('_wardenQuietUntil') <= d.w.t, true, 'la vie suivante part à zéro');
});

test('l\'enveloppe des buts : coupé par une sortie, un but n\'est ni raté ni réussi', () => {
  const src = fnSrc('runSkillWithTelemetry');
  assert.match(src, /_wardenPreempted === g\.name\) \{[^\n]*held: 'warden'/);
  const at = (re) => { const i = src.search(re); assert.ok(i >= 0, String(re)); return i; };
  assert.ok(at(/await wardenHold\(_gen\)/) < at(/await lootRetryStep\(\)/) && at(/await wardenHold\(_gen\)/) < at(/await plugStep\(/), 'avant tout le reste');
  assert.ok(at(/_wardenSeq !== _wseq/) < at(/const _t0 = Date\.now\(\)/), 'et juste avant de lancer le but');
});

// ─── A. JAMAIS SE BATTRE ───────────────────────────────────────────────────────────────────────

test('site7/NethBot3, 34,125 : une araignée et un warden → il part, et ne se retourne jamais contre lui', async () => {
  const { survivalTick } = require('./survival');
  const me = { position: new Vec3(148.5, -50, 27.5) };
  const spider = { id: 2, name: 'spider', type: 'hostile', kind: 'Hostile mobs', isValid: true, position: new Vec3(150.5, -50, 27.5) };
  const warden = { id: 3, name: 'warden', type: 'hostile', kind: 'Hostile mobs', isValid: true, position: new Vec3(153.5, -50, 27.5) };
  for (const mobs of [[spider, warden], [warden], [warden, spider]]) {
    const hits = []; const fled = [];
    const bot = { health: 20, food: 20, entity: me, entities: Object.fromEntries(mobs.map((m) => [m.id, m])), inventory: { items: () => [{ name: 'diamond_sword', count: 1 }], slots: [] }, heldItem: { name: 'diamond_sword' },
      pvp: { target: null, attack(e) { hits.push(e.name); this.target = e; }, stop() { this.target = null; } }, attack: (e) => hits.push(e.name), equip: async () => {}, setControlState() {}, pathfinder: { setGoal() {} },
      nearestEntity: (f) => mobs.find((m) => f(m)) || null };
    await survivalTick(bot, { fleeFrom: async (b, e) => { fled.push(e && e.name); return { ok: true }; }, emit() {}, hunt: false });
    assert.ok(!hits.includes('warden'), mobs.map((m) => m.name).join('+') + ' → ' + hits.join(','));
    assert.ok(fled.length > 0 && !hits.length, 'il s\'en va : ' + JSON.stringify({ hits, fled }));
  }
});

test('site8/NethBot2, 35,25 : ni secours ni couverture contre un warden (team_assist, gift_cover)', () => {
  const { isFleeOnlyMob } = require('./reflexes');
  assert.strictEqual(isFleeOnlyMob('warden', 20), true);
  const { pickMobAssist } = require('./teamwork');
  const warden = { name: 'warden', x: 22, z: -28, ranged: false };
  const ask = { self: { x: 15, z: -30, health: 20 }, mates: [{ name: 'NethBot3', x: 20, z: -28 }], isFleeOnly: (n) => isFleeOnlyMob(n, 20), opts: { shooterRadius: 14 } };
  assert.ok(!pickMobAssist(Object.assign({ hostiles: [warden] }, ask)));
  assert.ok(pickMobAssist(Object.assign({ hostiles: [{ name: 'zombie', x: 22, z: -28 }] }, ask)), 'un zombie, si');
  assert.match(fnSrc('teamAssistTick'), /isFleeOnly: \(n\) => isFleeOnlyMob\(n, bot\.health\)/);
  assert.match(fnSrc('coverMate'), /fleeOnly: isFleeOnlyMob\(foe\.name, bot\.health\)/);
});

test('le dernier filet : aucun coup, d\'où qu\'il vienne, ne part vers un warden, ni vers personne pendant la sortie', () => {
  const s = scene();
  const war = s.w.mob(77, 'warden', 97, -24, -112);
  const zom = s.w.mob(5, 'zombie', 96, -24, -112);
  Object.assign(s.sb, { isFleeHostile: () => true, _fightCanEngage: () => ({ ok: true }), _fightRefuseFleeAt: 0, _fightRefusedAt: 0, _respawnDash: null, _gate: null, _auraLastHitAt: 0, _pvpSwingAt: 0,
    _strikes: { note() {} }, _blowWatch: { pushed() {} }, _duelLock: { hit() {} }, _duelStats: { hit() {} }, enderSpare: () => false, hopStrike() {}, origAttack: (e) => s.w.calls.push('pvp:' + e.name),
    attack: (e) => s.w.calls.push('coup:' + e.name) });
  s.run('var gated = ' + grab(/bot\.pvp\.attack = function gatedAttack\([\s\S]*?\n  \};/, 'gatedAttack').replace('bot.pvp.attack = ', ''));
  s.run('var timed = ' + grab(/bot\.attack = function duelTimedAttack\([\s\S]*?\n  \};/, 'duelTimedAttack').replace('bot.attack = ', ''));
  s.run('gated(bot.entities[5]); timed(bot.entities[5])');
  assert.deepStrictEqual(s.w.calls.filter((c) => /^(pvp|coup):/.test(c)), ['pvp:zombie', 'coup:zombie']);
  s.run('timed(bot.entities[77]); gated(bot.entities[77])');
  assert.deepStrictEqual(s.w.calls.filter((c) => /^(pvp|coup):/.test(c)), ['pvp:zombie', 'coup:zombie'], 'refusé');
  assert.strictEqual(s.w.home().length, 1, 'et l\'ordre de l\'attaquer le fait partir');
  s.run('gated(bot.entities[5])');
  assert.strictEqual(s.w.calls.filter((c) => c === 'pvp:zombie').length, 1, 'pendant la sortie, il ne poursuit personne');
  assert.ok(war && zom);
});

// ─── C. NE PAS Y RETOURNER ─────────────────────────────────────────────────────────────────────

test('le lieu est retenu pour de bon : au mémo, relu après un redémarrage, publié aux équipiers ; le chantier dedans est oublié', async () => {
  const s = scene({ at: [231.5, -41, -25.5] });
  s.bot._mcaWorkHome = { x: 238, y: -41, z: -22 };                                  // siteD15, 32,56 : `work` posé en plein deep dark
  s.w.mob(77, 'warden', 238.6, -42, -22.5);
  s.run('wardenAlert("mob")');
  const z = s.w.memo.darkZones;
  assert.strictEqual(z.length, 1);
  assert.deepStrictEqual([z[0].x, z[0].y, z[0].z, z[0].at], [239, -41, -22, T0], 'le warden, à la hauteur du bot, et l\'heure');
  assert.ok(s.w.calls.includes('forget:deep_dark') && s.sb._workSet === false);
  assert.ok(s.w.calls.includes('beat'), 'les équipiers le savent tout de suite');
  await s.w.pass(1000);
  assert.strictEqual(homewarp.goHome(s.bot, 'work'), false, '/home work refusé');
  const beat = s.run('darkBeat()');
  assert.deepStrictEqual(beat.dark.map((k) => k.at), [T0]);
  assert.strictEqual(beat.warden.at, T0);
  await s.w.pass(91000, 1000);
  assert.strictEqual(s.run('darkBeat()').warden, undefined, 'l\'alerte, elle, dure 90 s');
  // Après un redémarrage : à trente blocs, fermé jusqu'à quatre minutes du dernier signe ; à quinze, toujours.
  const b = scene({ memo: s.w.memo });
  const shut = () => [269, 254].map((x) => b.run(`!!nestAt({ x: ${x}, y: -41, z: -22 })`));
  b.w.t = T0 + 239000;
  assert.deepStrictEqual(shut(), [true, true]);
  b.w.t = T0 + 241000;
  assert.deepStrictEqual(shut(), [false, true]);
  b.w.t = T0 + 3600000;
  assert.strictEqual(b.run('nestAt({ x: 250, y: -30, z: -20 }).why'), 'deep_dark', 'une heure plus tard');
  assert.strictEqual(b.run('nestAt({ x: 239, y: 70, z: -22 })'), null, 'la forêt au-dessus reste ouverte');
});

test('sans warden chargé, le crieur le plus proche ; sinon là où il se tient', () => {
  const s = scene({ at: [231.5, -40, -24.5] });
  s.sb.deepDark.shared.nearestShrieker = () => ({ x: 248, y: -36, z: -28, dist: 18 });
  s.run('wardenAlert("hit")');
  assert.deepStrictEqual(s.w.memo.darkZones.map((z) => [z.x, z.z]), [[248, -28]]);
  const b = scene({ at: [94.5, -24, -112.5] });
  b.run('wardenAlert("hit")');
  assert.deepStrictEqual(b.w.memo.darkZones.map((z) => [z.x, z.y]), [[95, -24]]);
});

test('la zone d\'un équipier vaut pour moi, avec son heure à lui, et ne me fait pas republier ; un signe plus récent la réchauffe', () => {
  const zone = { x: 239, y: -41, z: -22, w: D.worldOf({ game: { dimension: 'overworld' }, _mcaSeed: 's7' }), at: T0 - 180000 };
  const mates = [{ name: 'NethBot2', x: 0, z: 0, at: T0, dark: [zone] }];
  const s = scene({ mates });
  const far = () => s.run('deepDarkAvoid({ x: 269, y: -41, z: -22 })');
  s.bot._mcaWorkHome = { x: 230, y: -45, z: -20 };
  assert.strictEqual(homewarp.goHome(s.bot, 'work'), false, 'lue avant de partir, sans attendre le battement');
  assert.strictEqual(s.w.ev('dark_shared')[0].from, 'NethBot2');
  assert.deepStrictEqual(s.w.memo.darkZones, [zone]);
  assert.ok(!s.w.calls.includes('beat'));
  assert.strictEqual(far(), true, 'il l\'a notée il y a trois minutes');
  s.w.t += 61000;
  s.run('mateZonesNow()');
  assert.strictEqual(s.w.ev('dark_shared').length, 1);
  assert.strictEqual(far(), false, 'quatre minutes après SON signe');
  mates[0].dark = [Object.assign({}, zone, { at: s.w.t - 5000 })];
  s.w.t += 5000;
  s.run('mateZonesNow()');
  assert.strictEqual(far(), true, 'il l\'y a revu');
  assert.strictEqual(s.w.memo.darkZones[0].at, s.w.t - 10000);
});

test('siteD15, 32,56 : pas de /sethome work à côté d\'un crieur', () => {
  const s = scene();
  s.sb.deepDark.shared.why = (b, p) => (p.y < 0 ? 'shrieker' : null);
  assert.strictEqual(s.run('workNest("set").why'), 'deep_dark');
  s.me.position = new Vec3(94.5, 20, -112.5);
  assert.strictEqual(s.run('workNest("set")'), null);
});

test('à la mort, le lieu est noté avant le nid ordinaire, qui reste', () => {
  const h = grab(/^bot\.on\('death', \(\) => \{[\s\S]*?^\}\);$/m, 'bot.on(death)');
  const at = (re) => { const i = h.search(re); assert.ok(i >= 0, String(re)); return i; };
  assert.ok(at(/noteDeathLoot\(p\)/) < at(/noteDarkZone\('death'/) && at(/noteDarkZone\('death'/) < at(/noteNest\(p, 'death'\)/));
  assert.ok(at(/noteDarkZone\('death'/) < h.lastIndexOf('process.exit(2)'));
  assert.match(h, /wardenEnd\('died'\)/);
});

// ─── D. NE PAS Y ENTRER ────────────────────────────────────────────────────────────────────────

test('une cible en deep dark est refusée partout où il en choisit une', () => {
  const s = scene();
  s.sb.deepDark.shared.why = (b, p) => (p.x > 200 ? 'shrieker' : null);
  assert.strictEqual(s.run('deepDarkAvoid({ x: 231, y: -41, z: -26 }, "diamond")'), true);
  assert.strictEqual(s.run('deepDarkAvoid({ x: 100, y: -41, z: -26 }, "diamond")'), false);
  s.run('deepDarkAvoid({ x: 232, y: -41, z: -26 }, "diamond")');
  assert.deepStrictEqual(s.w.ev('deep_dark_skip').map((e) => [e.where, e.why, e.x]), [['diamond', 'shrieker', 231]], 'une trace par demi-minute');
  assert.match(SRC, /^bot\._mcaDarkAvoid = \(p, where\) => deepDarkAvoid\(p, where\);/m);
  assert.match(fnSrc('caveDiamondNearNow'), /deepDarkAvoid\(o, 'diamond_near'\)/);
  assert.match(fnSrc('ironCaveCtx'), /deepDarkAvoid\(c, 'iron_cave'\)/);
});

test('la marche vers une cible contourne le deep dark, sauf s\'il y est déjà ; hors chasse, rien ne change', async () => {
  const s = scene();
  s.sb.deepDark.shared.why = (b, p) => (p.x > 100 ? 'shrieker' : null);
  assert.strictEqual(s.run('darkStepCost({ x: 120, y: -40, z: 0 })'), 0, 'pas de chasse en cours');
  const r = await s.run('darkGuarded(async () => [darkStepCost({ x: 120, y: -40, z: 0 }), darkStepCost({ x: 90, y: -40, z: 0 })])');
  assert.deepStrictEqual([...r], [1000, 0]);
  s.me.position = new Vec3(130, -40, 0);
  const inside = await s.run('darkGuarded(async () => darkStepCost({ x: 120, y: -40, z: 0 }))');
  assert.ok(inside > 0 && inside <= 10, 'il peut en sortir : ' + inside);
  assert.strictEqual(s.run('_darkGuard'), 0);
  await assert.rejects(s.run('darkGuarded(async () => { throw new Error("x"); })'));
  assert.strictEqual(s.run('_darkGuard'), 0);
});

/** Descente et galerie : la glue qui se reloge. `dark(p)` dit où est le deep dark. */
function descent(o = {}) {
  const s = scene(Object.assign({ at: [0.5, o.y || 70, 0.5] }, o));
  s.sb.deepDark.shared.why = (b, p) => (o.dark(p) ? 'shrieker' : null);
  if (o.clear !== undefined) s.sb.deepDark.shared.nearestClear = () => o.clear;
  Object.assign(s.sb, { _descendWaterFails: 0, DEEP_HOME_Y: 45 });
  s.bot.pathfinder.goto = async (g) => { s.w.calls.push(`goto:${g.x},${g.z}`); s.me.position = new Vec3(g.x + 0.5, s.me.position.y, g.z + 0.5); };
  vm.runInContext(['clearOfDeepDark', 'leaveDeepDark'].map(fnSrc).join('\n'), s.sb);
  return s;
}
test('sous ses pieds, la cité : il marche jusqu\'à une colonne libre avant de creuser', async () => {
  const s = descent({ dark: (p) => p.x < 30 && p.y < 0, clear: { x: 40, z: 8, dist: 41 } });
  assert.strictEqual(await s.run('clearOfDeepDark(-54, { cancelled: false })'), null);
  assert.deepStrictEqual(s.w.calls.filter((c) => /^goto/.test(c)), ['goto:40,8']);
  const e = s.w.ev('deep_dark_relocate')[0];
  assert.deepStrictEqual([e.x, e.z, e.ok], [40, 8, true]);
  const free = descent({ dark: () => false });
  assert.strictEqual(await free.run('clearOfDeepDark(-54, { cancelled: false })'), null);
  assert.deepStrictEqual([free.w.events, free.w.calls], [[], []], 'ailleurs, rien ne change');
});

test('aucune colonne libre à portée : la descente rend la main et la suivante se reloge, au lieu de creuser là', async () => {
  const s = descent({ dark: (p) => p.y < 0, clear: null });
  const r = await s.run('clearOfDeepDark(-54, { cancelled: false })');
  assert.deepStrictEqual([r.ok, r.reason], [false, 'deep_dark']);
  assert.ok(s.sb._descendWaterFails > 0);
});

test('une galerie ne part pas dans la cité : cap repris vers le côté dégagé, refus quand il est dedans ; dehors, rien ne change', () => {
  const start = (dark, o = {}) => {
    const s = descent({ dark, y: -54 });
    s.sb.cardinalFromYaw = () => ({ dx: 1, dz: 0 });
    s.sb.deepDark.shared.clearRun = (b, q, d, n) => { for (let i = 1; i <= n; i++) if (dark({ x: q.x + d.dx * i, y: q.y, z: q.z + d.dz * i })) return i - 1; return n; };
    vm.runInContext(fnSrc('darkGalleryStart'), s.sb);
    s.sb.o = o;
    return { ok: s.run('darkGalleryStart(bot, o)'), h: o.heading && [o.heading.dx + 0, o.heading.dz + 0], turns: s.w.ev('gallery_dark_turn').length };
  };
  assert.deepStrictEqual(start((p) => p.x > 5), { ok: true, h: [0, 1], turns: 1 }, 'droit dessus : de côté');
  assert.deepStrictEqual(start((p) => p.x > 5 || p.z > 3), { ok: true, h: [0, -1], turns: 1 });
  assert.deepStrictEqual(start((p) => p.x > 40), { ok: true, h: undefined, turns: 0 }, 'assez de place : son cap');
  assert.deepStrictEqual(start(() => false, { heading: { dx: 0, dz: 1 } }), { ok: true, h: [0, 1], turns: 0 });
  assert.strictEqual(start(() => true).ok, false, 'dedans');
  assert.strictEqual(start((p) => Math.abs(p.x) > 5, { heading: { dx: -1, dz: 0 } }).h.join(), '0,-1');
  assert.match(SRC, /const inDark = typeof darkGalleryStart === 'function' && !darkGalleryStart\(b, o\);\n\s+const r = inDark \? \{ ok: false, reason: 'deep_dark', empty: true \}/);
});

// Les trajets visés demandent aussi : chaque essai rejoue la fonction sans sa ligne, pour vérifier qu'il mord.
const without = (src, bit) => { assert.ok(src.includes(bit), `ligne visée introuvable : ${bit}`); return src.replace(bit, ''); };

test('un équipier au fond, chez un warden ou près d\'un crieur, n\'est pas rejoint', () => {
  const s = scene();
  s.sb._fledAt = null;
  vm.runInContext(['nestAt', 'joinAvoid'].map(fnSrc).join('\n'), s.sb);
  const pick = () => require('./joinDeep').pickDeepMate({ selfName: 'NethBot1', now: s.w.t, avoid: s.sb.joinAvoid,
    mates: [{ name: 'NethBot2', x: 200, y: -50, z: 0, at: s.w.t }], self: { y: 108, hp: 20, worn: 4, food: 20, inv: { diamond_pickaxe: 1 } } });
  assert.strictEqual(pick().mate.name, 'NethBot2');
  s.sb.deepDark.shared.note({ x: 200, y: -50, z: 0 }, D.worldOf(s.bot), s.w.t);
  assert.strictEqual(pick().why, 'avoid', 'zone de warden');
  s.sb.deepDark.shared = D.createDeepDark({ now: () => s.w.t });
  s.sb.deepDark.shared.why = () => 'shrieker';                        // un crieur n'est pas un nid : seule la ligne du deep dark le voit
  assert.strictEqual(pick().why, 'avoid');
  vm.runInContext(without(fnSrc('joinAvoid'), " || (typeof deepDarkAvoid === 'function' && deepDarkAvoid(p, 'join'))"), s.sb);
  assert.strictEqual(pick().mate.name, 'NethBot2');
});

test('une grappe près d\'un crieur n\'est pas visée', () => {
  const s = scene();
  Object.assign(s.sb, { _teamClaims: null, caveHuntSkip: { keys: () => [] }, caveHuntStrikes: { banned: () => false } });
  s.sb.deepDark.shared.why = (b, p) => (p.x > 200 ? 'shrieker' : null);
  vm.runInContext(['nestAt', 'aimNot'].map(fnSrc).join('\n'), s.sb);
  const taken = () => [s.run('aimNot().taken({ x: 231, y: -50, z: 0 })'), s.run('aimNot().taken({ x: 100, y: -50, z: 0 })')].map(Boolean);
  assert.deepStrictEqual(taken(), [true, false]);
  vm.runInContext(without(fnSrc('aimNot'), " || (typeof deepDarkAvoid === 'function' && deepDarkAvoid(t, 'aim'))"), s.sb);
  assert.deepStrictEqual(taken(), [false, false]);
});

test('une colonne qui traverse un lieu interdit à mi-hauteur n\'est pas creusée ; une colonne libre, si', () => {
  const s = scene();
  Object.assign(s.sb, { _voidAnchors: () => [], voidGuard: require('./voidGuard'), stairInNests: require('./deathspots').stairInNests });
  s.sb.deepDark.shared.why = (b, p) => (p.x === 200 && p.y > -10 && p.y < 10 ? 'shrieker' : null);
  const ok = () => [s.run('diveColumnOk()(200, 0, 64, -54)'), s.run('diveColumnOk()(100, 0, 64, -54)')];
  vm.runInContext(fnSrc('diveColumnOk'), s.sb);
  assert.deepStrictEqual(ok(), [false, true]);
  vm.runInContext(without(fnSrc('diveColumnOk'), " && !(typeof deepDarkAvoid === 'function' && dark(x, z, top, toY))"), s.sb);
  assert.deepStrictEqual(ok(), [true, true]);
});

test('un /home work qui atterrit dans le deep dark : le chantier est oublié, retour à la maison', async () => {
  const s = descent({ dark: (p) => p.y < 0, y: -50 });
  const r = await s.run('leaveDeepDark("landed")');
  assert.deepStrictEqual([r.ok, r.reason, r.wait], [false, 'deep_dark', true]);
  assert.ok(s.w.calls.includes('forget:deep_dark') && s.sb._workSet === false && s.sb._descendWaterFails > 0);
  assert.strictEqual(s.w.home().length, 1);
  assert.ok(s.me.position.y > 100);
});

// ─── LE BUTIN : NI TOUT DE SUITE, NI JAMAIS ────────────────────────────────────────────────────

const KIT = ['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots', 'diamond_pickaxe'];
const DEATH = [94.5, -24, -112.5];
const LOOT_FNS = ['_lootItemsNow', '_groundItems', 'noteDeathLoot', '_deathInvKept', '_reachDeathLoot', '_sweepDeathLoot', '_mobsInSight', 'recoverDeathLoot', 'deferDeathLoot', 'persistDeathDebt', 'lootRetryStep'];

/** Une mort par warden, puis la réapparition à la base. */
function loot(o = {}) {
  const s = scene(Object.assign({ at: DEATH, back: DEATH }, o));
  const { w, sb, bot, me } = s;
  const pocket = [];
  KIT.forEach((name, i) => { bot.entities[100 + i] = { id: 100 + i, name: 'item', position: new Vec3(DEATH[0] + 1 + i * 0.3, DEATH[1], DEATH[2]), getDroppedItem: () => ({ name, count: 1 }) }; });
  bot.inventory = { items: () => pocket.map((name) => ({ name, count: 1 })), slots: [] };
  w.pocket = pocket;
  const step = sb.sleep;
  sb.sleep = async (ms) => {
    const g = bot.pathfinder.goal;
    const e = g && Object.values(bot.entities).find((x) => x.name === 'item' && x.position.distanceTo(me.position) < 20 && Math.hypot(x.position.x - g.x, x.position.z - g.z) < 0.01);
    if (e) { pocket.push(e.getDroppedItem().name); delete bot.entities[e.id]; bot.pathfinder.goal = null; }
    await step(ms);
  };
  Object.assign(sb, { DEATH_INV_SETTLE_MS: 3000, _aliveLoot: null, nightUndergroundNow: () => true, canBookmarkDeath: () => true, _blockNameAt: () => 'air', loadDeathDebt: () => w.memo.deathDebt || null,
    settleDeathDebt: (r) => { delete w.memo.deathDebt; sb._lootLater = null; w.settled = r; }, installPickupEquip() {}, ensureArmor: async () => {}, skeletonSees: () => true, gotoWithTimeout: async (b, g) => { me.position = new Vec3(g.x, g.y, g.z); } });
  sb.pfGoals.GoalNear = class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } };
  vm.runInContext(LOOT_FNS.map(fnSrc).join('\n'), sb);
  bot._mcaLastHome = null;
  /** Le cri, la mort, la réapparition (comptée comme un saut, tout de suite ou en retard). */
  w.die = async ({ late = 0, jump = true } = {}) => {
    sb._aliveLoot = KIT.map((name) => ({ name, count: 1 }));
    s.run('wardenAlert("hit")');
    w.warps = [];
    s.run('_lifeGen++; wardenEnd("died")');
    const debt = s.run('noteDeathLoot(bot.entity.position)');
    if (jump) w.warps.push({ at: w.t + 500 + late, fn: () => sb.onTeleport() });
    me.position = new Vec3(BASE.x, BASE.y, BASE.z);
    w.cmds.length = 0;
    await w.pass(500);
    return debt;
  };
  w.spawn = () => s.run('recoverDeathLoot()');
  w.loot = (phase) => w.events.filter((e) => e.type === 'death_loot' && e.phase === phase);
  return s;
}
const said = (s) => s.w.cmds.map((c) => c.c).filter((c) => !/^\/(?:sethome|delhome)/.test(c));

test('site8/NethBot1, 34,71 : tué par le cri (`mobs: []`) → pas de /back à la réapparition, ni une minute après ; le voyage part entre 75 et 90 s', async () => {
  for (const late of [0, 900]) {                                                    // le saut de réapparition, compté parfois après coup
    const s = loot();
    const debt = await s.w.die({ late });
    assert.ok(debt.warden === T0 && !debt.mobs.includes('warden'), JSON.stringify(debt));
    const r = await s.w.spawn();
    assert.deepStrictEqual([r.ok, r.arrived, r.reason], [false, false, 'warden_wait']);
    assert.deepStrictEqual(said(s), []);
    assert.ok(s.w.memo.deathDebt.held && !s.w.settled, 'le butin reste dû');
    while (s.w.t - T0 < 74000) { assert.strictEqual(await s.run('lootRetryStep()'), false, `${s.w.t - T0} ms`); await s.w.pass(2000, 1000); }
    let left = null;
    while (left === null && s.w.t - T0 < 100000) { const t = s.w.t; if (await s.run('lootRetryStep()')) left = t - T0; else await s.w.pass(1000, 500); }
    assert.ok(left >= 75000 && left <= 90000, `parti à ${left} ms`);
    assert.strictEqual(said(s)[0], '/back');
    assert.strictEqual(s.w.pocket.length, KIT.length, 'tout est repris');
    assert.strictEqual(said(s)[said(s).length - 1], '/home safe', 'et il ne reste pas là');
    assert.strictEqual(s.w.loot('done')[0].away, 'warden');
    assert.strictEqual(s.w.settled, 'recovered');
  }
});

test('un équipier a vu le Warden au même endroit 50 s après la mort : on repart de là pour compter', async () => {
  const mates = [{ name: 'NethBot3', x: 100, z: -110, at: T0, warden: null }];
  const s = loot({ mates });
  await s.w.die();
  await s.w.spawn();
  await s.w.pass(50000, 1000);
  mates[0].warden = { at: s.w.t, x: 100, y: -30, z: -110 };
  const seen = s.w.t;
  let left = null;
  while (left === null && s.w.t - T0 < 200000) { const t = s.w.t; if (await s.run('lootRetryStep()')) left = t; else await s.w.pass(1000, 500); }
  assert.ok(left - seen >= 75000 && left - seen <= 90000, String(left - seen));
});

test('à l\'arrivée le Warden est toujours là : il repart aussitôt, et ne retente qu\'une fois, 90 s plus tard', async () => {
  const s = loot();
  await s.w.die();
  await s.w.spawn();
  await s.w.pass(80000, 1000);
  s.w.mob(77, 'warden', DEATH[0] + 6, DEATH[1], DEATH[2]);
  assert.strictEqual(await s.run('lootRetryStep()'), true);
  assert.deepStrictEqual(said(s), ['/back', '/home safe']);
  assert.strictEqual(s.w.loot('aborted')[0].reason, 'warden');
  assert.ok(s.w.memo.deathDebt && s.w.memo.deathDebt.held && !s.w.settled, 'dû encore une fois');
  const gone = s.w.t;
  delete s.bot.entities[77];
  let left = null;
  while (left === null && s.w.t - gone < 200000) { const t = s.w.t; if (await s.run('lootRetryStep()')) left = t; else await s.w.pass(1000, 500); }
  assert.ok(left - gone >= 85000 && left - gone <= 100000, String(left - gone));
  assert.deepStrictEqual(said(s), ['/back', '/home safe', '/back', '/home safe']);
  // Toujours là la deuxième fois : fini.
  const b = loot();
  await b.w.die();
  await b.w.spawn();
  for (let i = 0; i < 400; i++) { b.w.mob(77, 'warden', DEATH[0] + 6, DEATH[1], DEATH[2]); await b.run('lootRetryStep()'); await b.w.pass(1000, 1000); }
  assert.strictEqual(said(b).filter((c) => c === '/back').length, 2, 'deux voyages en tout');
  assert.ok(!b.w.memo.deathDebt);
});

test('l\'obscurité revient pendant le ramassage : il part avec ce qu\'il a, le reste attend', async () => {
  const s = loot({ tick: (w, sb) => { if (w.pocket && w.pocket.length === 2 && !w.dark) { w.dark = true; vm.runInContext('wardenEffect(bot.entity, { id: 32, duration: 260 })', sb); } } });
  await s.w.die();
  await s.w.spawn();
  await s.w.pass(80000, 1000);
  assert.strictEqual(await s.run('lootRetryStep()'), true);
  assert.deepStrictEqual(said(s), ['/back', '/home safe']);
  const e = s.w.loot('aborted')[0];
  assert.ok(e.reason === 'warden' && e.got > 0 && e.later, JSON.stringify(e));
});

test('pendant l\'attente, aucun téléport de confort (le /back serait perdu) ; les urgences passent', async () => {
  const s = loot({ work: [18, -52, -38], mates: [{ name: 'NethBot3', x: 100, z: -110, at: T0 }] });
  await s.w.die();
  assert.strictEqual(s.run('lootKeepsBack()'), false, 'pas avant de savoir que le butin est dû');
  await s.w.spawn();
  s.bot._mcaWorkHome = { x: 18, y: -52, z: -38 };
  assert.strictEqual(s.run('lootKeepsBack()'), true);
  assert.strictEqual(homewarp.goHome(s.bot, 'work'), false);
  assert.strictEqual(homewarp.goHome(s.bot, 'safe', { ctx: 'iron_aid' }), false);
  assert.strictEqual(s.run('isAllowed("/tpa NethBot3", whitelist)'), false);
  assert.strictEqual(s.run('isAllowed("/tpa x", whitelist)'), true, 'la question « ai-je la commande ? » ne ment pas');
  for (const ctx of ['imminent', 'drowning', 'burn', 'warden']) assert.strictEqual(homewarp.goHome(s.bot, 'safe', { ctx }), 'safe', ctx);
  s.w.warps = [];
  // Un signet posé tout près : il y retournera par là, rien n'est retenu.
  s.sb._deathHomePos = { x: 95, y: -24, z: -112 };
  assert.strictEqual(s.run('lootKeepsBack()'), false);
  s.sb._deathHomePos = null;
  s.sb._tpCount += 2;
  assert.strictEqual(s.run('lootKeepsBack()'), false, 'le /back est déjà perdu : plus rien à garder');
});

test('le /back est perdu, `work` est resté à côté du butin : il y retourne par là ; la zone le ferme au travail, pas à ce voyage', async () => {
  const work = [DEATH[0] + 1, DEATH[1], DEATH[2]];
  const s = loot({ work });
  await s.w.die();
  await s.w.spawn();
  s.sb._tpCount += 2;                                                               // deux téléports depuis : /back mène ailleurs
  s.bot._mcaWorkHome = { x: work[0], y: work[1], z: work[2] };
  await s.w.pass(82000, 1000);
  assert.strictEqual(homewarp.goHome(s.bot, 'work'), false, 'pas pour y travailler');
  assert.strictEqual(await s.run('lootRetryStep()'), true);
  assert.deepStrictEqual(said(s), ['/home work', '/home safe']);
  assert.strictEqual(s.w.pocket.length, KIT.length);
  assert.strictEqual(s.w.settled, 'recovered');
});

test('l\'heure venue, l\'abri ou le but en cours rend la main, une fois par demi-minute au plus', async () => {
  const s = loot();
  await s.w.die();
  await s.w.spawn();
  s.skill.cancelled = false;                                                        // la vie suivante travaille
  s.run('wardenTick()');
  assert.strictEqual(s.skill.cancelled, false, 'trop tôt');
  await s.w.pass(82000, 1000);
  s.sb.taskToken = s.skill; s.skill.cancelled = false;
  s.run('wardenTick()');
  assert.strictEqual(s.skill.cancelled, true);
  assert.strictEqual(s.run('_wardenPreempted'), 'diamond_caves');
  s.skill.cancelled = false;
  s.run('wardenTick()');
  assert.strictEqual(s.skill.cancelled, false);
  assert.match(fnSrc('holdForNight'), /lootDueNow\(\)\) \{ reason = 'loot'; break; \}/);
});

test('une mort ordinaire se reprend tout de suite, comme avant ; un vieux signe ailleurs n\'y change rien', async () => {
  const s = loot();
  s.sb._aliveLoot = KIT.map((name) => ({ name, count: 1 }));
  s.run('_wardenSign = { at: Date.now() - 5000, x: 400, y: -24, z: 400 }; noteDeathLoot(bot.entity.position)');
  assert.strictEqual(s.w.memo.deathDebt.warden, undefined);
  s.me.position = new Vec3(BASE.x, BASE.y, BASE.z);
  const r = await s.w.spawn();
  assert.strictEqual(r.reason, 'recovered');
  assert.deepStrictEqual(said(s), ['/back']);
});

test('site8/NethBot2, 35,41 : tué d\'un coup de poing, le Warden au contact : même attente, plus d\'abandon d\'office', async () => {
  const s = loot();
  s.w.mob(77, 'warden', DEATH[0] + 1, DEATH[1], DEATH[2]);
  s.sb._aliveLoot = KIT.map((name) => ({ name, count: 1 }));
  const debt = s.run('noteDeathLoot(bot.entity.position)');
  assert.ok(debt.warden && !debt.mobs.includes('warden'));
  assert.strictEqual((await s.w.spawn()).reason, 'warden_wait');
});

// 25/12 : le même compte de téléports pour toutes les morts. L'ancien, pris à la mise en attente, déclarait /back perdu dès que le saut de réapparition arrivait après.
/** Une mort ordinaire puis la réapparition à la base, le butin gardé 0,8 s après ; `jump` : quand le saut de réapparition est compté (0 : jamais). */
async function ordinary(s, { jump = 1500 } = {}) {
  s.sb._aliveLoot = KIT.map((name) => ({ name, count: 1 }));
  s.run('noteDeathLoot(bot.entity.position)');
  s.me.position = new Vec3(BASE.x, BASE.y, BASE.z);
  if (jump) s.w.warps.push({ at: s.w.t + jump, fn: () => s.sb.onTeleport() });
  await s.w.pass(800, 100);
  s.run('deferDeathLoot("no_way")');
  await s.w.pass(50000, 1000);
}

test('carteE3/NethBot2 : butin gardé 0,8 s après une mort ordinaire, saut de la réapparition compté à 1,5 s : /back y mène encore', async () => {
  for (const jump of [1500, 300, 0]) {
    const s = loot();
    await ordinary(s, { jump });
    assert.strictEqual(await s.run('lootRetryStep()'), true);
    assert.strictEqual(said(s)[0], '/back', `saut à ${jump} ms`);
    assert.deepStrictEqual([s.w.pocket.length, s.w.settled], [KIT.length, 'recovered']);
  }
  const b = loot();
  await ordinary(b);
  b.sb._tpCount++;                                                                  // un vrai téléport depuis
  await b.run('lootRetryStep()');
  assert.deepStrictEqual(said(b), []);
});

test('un voyage a déplacé /back : le suivant ne s\'y fie plus', async () => {
  const s = loot({ back: [400, 70, 400] });
  s.sb._aliveLoot = KIT.map((name) => ({ name, count: 1 }));
  s.run('noteDeathLoot(bot.entity.position)');
  s.me.position = new Vec3(BASE.x, BASE.y, BASE.z);                                 // saut de réapparition jamais compté
  assert.strictEqual((await s.w.spawn()).reason, 'unreachable');
  await s.w.pass(50000, 1000);
  await s.run('lootRetryStep()');
  assert.deepStrictEqual(said(s), ['/back'], 'un seul');
});

test('re-mort, nu, au point de réapparition : /back mène à cette mort-ci, plus au vieux butin', async () => {
  const s = loot();
  await ordinary(s, { jump: 0 });
  s.sb._aliveLoot = [];
  s.run('_lifeGen++; noteDeathLoot(bot.entity.position); deferDeathLoot("camped")');
  assert.ok(s.w.memo.deathDebt.value > 20 && s.w.memo.deathDebt.x === DEATH[0], 'le vieux butin reste dû');
  await s.w.pass(50000, 1000);
  await s.run('lootRetryStep()');
  assert.deepStrictEqual(said(s), []);
});

test('programme relancé à la mort : son compte de téléports repart de zéro, /back y mène encore', async () => {
  const s = loot();
  s.sb._tpCount = 7;
  await s.w.die({ jump: false });
  s.sb._tpCount = 0;
  await s.w.spawn();
  await s.w.pass(82000, 1000);
  assert.strictEqual(await s.run('lootRetryStep()'), true);
  assert.strictEqual(said(s)[0], '/back');
  assert.strictEqual(s.w.settled, 'recovered');
});

// ─── L'ÉQUIPE ──────────────────────────────────────────────────────────────────────────────────

test('site8, 35,05 et 35,25 : aucun /tpa vers un équipier en alerte depuis moins de 90 s, quel que soit le motif', () => {
  const mates = [{ name: 'NethBot3', x: 20, z: -28, at: T0, warden: { at: T0 - 30000, x: 20, y: -52, z: -28 } }, { name: 'NethBot2', x: 0, z: 0, at: T0 }];
  const s = scene({ mates });
  assert.strictEqual(s.run('isAllowed("/tpa NethBot3", whitelist)'), false);
  assert.strictEqual(s.run('isAllowed("/tpa NethBot2", whitelist)'), true);
  assert.deepStrictEqual(s.w.ev('tpa_refused_warden').map((e) => [e.to, e.why]), [['NethBot3', 'mate']]);
  assert.deepStrictEqual([...s.run('matesToJoin(presence.list())')].map((m) => m.name), ['NethBot2']);
  s.w.t += 61000;
  assert.strictEqual(s.run('isAllowed("/tpa NethBot3", whitelist)'), true, 'à 91 s, si');
  assert.strictEqual(s.run('matesToJoin(presence.list()).length'), 2);
  const off = scene({ mates, commands: false });
  assert.strictEqual(off.run('isAllowed("/tpa NethBot2", whitelist)'), false, 'la liste du serveur commande toujours');
});

test('tous les /tpa du code passent par ce contrôle nommé ; ceux qui choisissent un équipier écartent d\'abord ceux en alerte', () => {
  const lines = SRC.split('\n');
  const sends = lines.map((l, i) => [l, i]).filter(([l]) => /bot\.chat\((?:'\/tpa ' \+|`\/tpa \$)/.test(l) || /\.chat\('\/tpa ' \+/.test(l));
  assert.ok(sends.length >= 10, String(sends.length));
  for (const [l, i] of sends) {
    const before = lines.slice(Math.max(0, i - 26), i + 1).join('\n');
    assert.match(before, /isAllowed\('\/tpa ' \+/, `ligne ${i + 1} : ${l.trim()}`);
  }
  for (const n of ['kitJobNow', 'feedJobNow', 'computeIronAid']) assert.match(fnSrc(n), /matesToJoin\(/, n);
  assert.strictEqual((fnSrc('respawnCampRescue').match(/mates: matesToJoin\(presence\.list\(\)\)/g) || []).length, 2);
  assert.match(fnSrc('aidMoot'), /mateInWarden\(to\)/);
  assert.match(SRC, /isAllowed\('\/tpaccept', whitelist\) && !\(typeof tpAcceptHeld === 'function' && tpAcceptHeld\(\)\)/, 'et on n\'accepte personne chez soi');
});

test('en alerte, ou tout juste sortie hors de la maison, on n\'accepte aucun /tpa', () => {
  const s = scene();
  vm.runInContext(fnSrc('tpAcceptHeld'), s.sb);
  assert.strictEqual(s.run('tpAcceptHeld()'), false);
  s.run('_wardenSign = { at: Date.now() - 20000, x: 94, y: -24, z: -112 }');
  assert.strictEqual(s.run('tpAcceptHeld()'), true, 'encore là-bas');
  s.me.position = new Vec3(BASE.x, BASE.y, BASE.z);
  assert.strictEqual(s.run('tpAcceptHeld()'), false, 'à la maison');
  s.me.position = new Vec3(...DEATH);
  s.w.t += 71000;
  assert.strictEqual(s.run('tpAcceptHeld()'), false);
});

// ─── BRANCHEMENTS ──────────────────────────────────────────────────────────────────────────────

test('les signes sont branchés : le coup avant tout le reste, l\'entité, l\'effet, la seconde ; la graine du monde', () => {
  assert.match(SRC, /onHit: \(why, by\) => \{ if \(deepDark\.isBoom\(why, by\)\) wardenAlert\('hit'\); wallHit\(why\)/);
  assert.match(SRC, /^bot\.on\('entitySpawn', wardenSpawned\);/m);
  assert.match(SRC, /^bot\.on\('entityEffect', wardenEffect\);/m);
  assert.match(SRC, /^setInterval\(wardenTick, 1000\);/m);
  assert.match(SRC, /bot\._client\.on\('login'[^\n]*_mcaSeed/);
  assert.match(grab(/onTeleport: \(\) => \{[^\n]*\}(?=,)/, 'onTeleport'), /if \(_wardenRun\) wardenEnd\('home'\);[\s\S]*stopMotion\(\)/);
  assert.match(SRC, /installStepGuard\(m, darkStepCost\)/);
});

test('pendant la sortie, les autres réflexes se taisent', () => {
  for (const n of ['escapeMaster', 'handBusy', 'duelBusy', 'auraTick', 'witchTick', 'fightGateDeps', 'maybeNightShelter']) assert.match(fnSrc(n), /_wardenRun/, n);
  assert.match(SRC, /_reflexHooks\[k\] = \(\.\.\.a\) => \(_respawnDash \|\| _wardenRun \? undefined : f\(\.\.\.a\)\);/);
});

test('l\'état lu par les minuteries est au niveau module, et déclaré avant ce qui le lit au chargement', () => {
  for (const n of STATE.filter((x) => x[0] === '_')) assert.match(SRC, new RegExp(`^(?:let|const) ${n} = `, 'm'), n);
  assert.ok(SRC.indexOf('let _wardenRun = ') < SRC.indexOf('function awaitWarp('));
});
