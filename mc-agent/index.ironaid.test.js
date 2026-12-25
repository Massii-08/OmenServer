'use strict';
// CÂBLAGE de l'entraide fer (22/12) : on EXÉCUTE le vrai bloc d'index.js dans un bac à sable strict
// (une variable oubliée = ReferenceError ici, pas en jeu).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildCtxInv, armorNeed } = require('./goals');
const { wornIronCount } = require('./lumberjack');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const BLOCK = SRC.slice(SRC.indexOf('const IRON_AID_CACHE_MS'), SRC.indexOf("// ─── BÛCHERON D'ÉQUIPE (Massii 20/10)"));
const SETTLE = SRC.match(/^async function _caveSettle\([\s\S]*?^}/m)[0];
const T0 = 1_800_000_000_000;
const FULL = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const V = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z); } });
const it = (name, count = 1) => ({ name, count });
// comb3 43.9 : NethBot2 attend UNE pièce.
const NEEDY = (o) => Object.assign({ name: 'NethBot2', role: 'worker', x: 61, y: 64, z: -9, at: T0 - 5000, armor: 3, worn: 3,
  missing: ['iron_chestplate'], need: 8, ingots: 0, iron: 0 }, o);

function sandbox(o = {}) {
  const sb = {
    events: [], calls: [], t: T0, items: (o.items || []).slice(), mates: o.mates || [NEEDY()],
    emit: (e) => sb.events.push(e), swallow: (c, e) => { throw new Error(c + ': ' + (e && e.stack)); },
    Object, Math, Number, Array, Promise, Set, Map,
    Date: { now: () => sb.t }, sleep: async (ms) => { sb.t += ms; },
    REGROUP: true, IS_MAPPER: false, whitelist: null, isAllowed: () => !!o.canTp,
    ironAidPure: require('./ironAid'), rescue: require('./rescue'), isSurfaceSample: require('./survey').isSurfaceSample, vec3Lib: V, foodPoints: require('./food').foodPoints, foodTossPlan: require('./hungerFirst').foodTossPlan,
    ASK_TTL_MS: 300000, FOOD_WANT_POINTS: 18, _foodGiven: new Map(), grazeStep: async () => { sb.calls.push('graze'); },
    boundedTask: async (f) => f({ cancelled: false }), tunnelTo: async (b, t) => { sb.calls.push('tunnel'); if (o.tunnels) { b.entity.position = V(t.x + 2, t.y, t.z); b.players.NethBot2 = { entity: { position: V(t.x, t.y, t.z) } }; return { ok: true }; } return { ok: false, reason: 'dig_failed' }; }, rdvPure: require('./rendezvous'), Infinity, String,
    GIFT_PIECES: FULL, _homeRefusedAt: {}, safeHomeVeto: () => null, _stillBusy: false, recoverLowHp: async () => { sb.calls.push('recover'); if (o.heals) sb.bot.health = 20; },
    _skelRushBusy: false, _shelterInFlight: null, _nightHold: 0, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false, _forgeWait: false, _migrating: false,
    _escaping: false, _deathDebtBusy: false, _foodTripBusy: false, _craftDepth: 0, _huntCookBusy: 0, _skillInFlight: 0, _curGoal: null, isInWater: () => !!o.water,
    criticalGesture: () => false, HOME_WORK: 'work', _workSet: !!o.workSet, _workPos: null, _noteWorkDepth() {}, _botXZ: () => ({ x: sb.bot.entity.position.x, z: sb.bot.entity.position.z }),
    homewarp: { bookmark: (b, n) => { sb.calls.push('bookmark:' + n); return true; } },
    buildCtxInv, wornIronCount, armorNeed, GIFT_SET_INGOTS: 24, _giftTarget: null,
    furnaceUnits: require('./furnaceJob').furnaceUnits, SMELT_ITEM_MS: 10000, ironWantedNow: (inv, worn) => require('./goals').ironWanted({ inv, worn, offhand: null }),
    world: { objective: { type: o.objective || 'iron_help', status: 'in_progress' } },
    _wornArmor: () => new Set(o.worn || FULL),
    _pocketCount: (l) => sb.items.filter((i) => l.includes(i.name)).reduce((n, i) => n + i.count, 0),
    _giftPocket: () => ({ good: sb.items.map((i) => i.name).filter((n) => FULL.includes(n)) }),
    _furnaceJob: null, _caveTripBusy: false, donorStaysUp: () => !!o.staysUp, rebuildPickHere: async (w) => { sb.calls.push('pick'); return !o.noPick; }, furnaceJobNear: () => false, _teamLatchActive: () => !!o.latched, _beatNow: () => sb.calls.push('beat'),
    withTimeout: (p) => p, craftSmart: async ({ name }) => { sb.calls.push('craft:' + name); sb.items.push(it(name)); return { ok: true }; },
    isLowHpSkip: () => false, _lifeGen: 1, lifeStale: () => false, taskToken: { cancelled: false }, _lastGoalAt: 0,
    markWorkBeforeTrip: () => sb.calls.push('mark'), returnToWork: async () => sb.calls.push('return'), stopMotion() {},
    awaitWarp: async () => ({ warped: !!o.warp }), safeWarpHome: async () => { sb.calls.push('safe'); sb.bot.entity.position = V(40, 70, 40); return { warped: true }; },
    HOME_SAFE: 'safe', _safeHomeSurface: true, _safeHomePos: { x: 40, y: 70, z: 40 },
    pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z }); } } }, stagePoint: require('./skills/hunt').stagePoint,
    gotoWithTimeout: async (b, g) => { sb.calls.push('walk'); if (o.stuck) return; b.entity.position = V(g.x, g.y, g.z); b.players.NethBot2 = { entity: { position: V(g.x, g.y, g.z) } }; },
    handOffPieces: async (to, p, c) => { sb.calls.push('hand:' + to + ':' + p.join() + (c ? '=' + c.iron_ingot : '')); return o.lost ? { given: 0, reason: 'unconfirmed' } : { given: p.length, by: 'collected' }; },
    receiveGiftFrom: async (d) => { sb.calls.push('receive:' + d); }, _giftRecvBusy: false, isGiftForMe: require('./handoff').isGiftForMe,
    ensureArmor: async () => { sb.calls.push('armor'); }, _sweepDeathLoot: async () => 'done', respawnThreatsNow: () => sb.threats || [], _nearestThreatDist: () => null, _seenThreatDist: () => null, foesInSight: () => sb.foes || [], kitPure: require('./rescueKit'), feedPure: require('./foodRescue'), dyingNow: () => !!o.dying, foodDark: () => !!o.night, caveIronPick: require('./caveIron'), holdsPick: () => sb.items.some((i) => /_pickaxe$/.test(i.name)), isNight: () => !!o.night, isLumberjackObjective: () => false, _recentDeathPositions: () => sb.deaths || [], nightLockdownNow: () => !!o.bareNight, nestAt: () => o.nest || null, escapeMaster: () => sb.escape || null,
    bestWeapon: () => it('iron_sword'), isFleeOnlyMob: (n) => n === 'witch', DEFENSIVE_HEALTH: 10, duelActive: () => false, canSeeEntityNow: () => false, handBusy: () => null, _teamSwitchAt: 0, TEAM_SWITCH_COOLDOWN_MS: 180000,
    switchObjective: async (to, why) => { sb.calls.push('switch:' + to + ':' + why); sb.world.objective.type = to; return true; },
    claim: null, alert: null, _caveAlert: () => sb.alert, CAVE_CALM_MS: 30000,
    holdsDeepPick: () => sb.items.some((i) => /^(iron|diamond|netherite)_pickaxe$/.test(i.name)),
  };
  sb.bot = { username: 'NethBot3', health: 20, entity: { position: V(159, 20, 20) }, players: o.players || {}, chat: (m) => sb.calls.push(m), blockAt: () => null, inventory: { items: () => sb.items } };
  sb.presence = { list: () => sb.mates };
  sb._teamClaims = { tryClaim: (k) => { sb.calls.push('claim:' + k); return true; }, refresh: () => true, release: (k) => sb.calls.push('release:' + k), peek: (k) => (k.startsWith('iron:') ? sb.claim : null) };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + BLOCK + '\n' + SETTLE + '\nglobalThis.G = (n) => eval(n);', sb);
  return sb;
}
const gifts = (sb) => sb.events.filter((e) => e.type === 'team_gift');

test('8 lingots → forge le plastron, remonte par /home safe, marche, remet, revient ; ne le refait pas', async () => {
  const sb = sandbox({ items: [it('iron_ingot', 8)] });
  assert.deepStrictEqual([sb.G('ironAidNow')().need, sb.G('ironAidNow')().ready], [8, false]);
  assert.ok((await sb.G('craftIronAidSkill')()).ok);
  sb.items.splice(0, 1);
  assert.strictEqual(sb.G('ironAidNow')().ready, true);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual(sb.calls.filter((c) => c !== 'beat'), ['craft:iron_chestplate', 'pick', 'mark', 'safe', 'walk',
    'claim:iron:NethBot2', 'hand:NethBot2:iron_chestplate', 'release:iron:NethBot2', 'return']);
  assert.strictEqual(gifts(sb)[0].ok, true);
  sb.items.length = 0;
  assert.strictEqual(sb.G('ironAidNow')(true), null);                       // pas de 2e plastron avant son battement
});

test('/tpa permis mais refusé → à pied ; accepté → direct', async () => {
  const no = sandbox({ canTp: true, items: [it('iron_chestplate')] });
  await no.G('deliverIronAidSkill')();
  assert.ok(no.calls.includes('/tpa NethBot2') && no.calls.includes('walk') && gifts(no)[0].ok);
  const yes = sandbox({ canTp: true, warp: true, items: [it('iron_chestplate')] });
  await yes.G('deliverIronAidSkill')();
  assert.ok(!yes.calls.includes('walk') && gifts(yes)[0].via === 'tpa');
});

test('remise ratée à côté de lui : le donneur ne renonce pas et ne repart pas, nouvel essai dans la minute (escp1 35.68)', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], lost: true });
  for (let i = 0; i < 4; i++) {
    sb.mates[0].at = sb.t;
    const t = sb.t;
    assert.strictEqual((await sb.G('deliverIronAidSkill')()).ok, false);
    assert.ok(sb.t - t <= 60000, `${sb.t - t} ms`);
  }
  assert.ok(!sb.events.some((e) => e.type === 'iron_aid_give_up') && !sb.calls.includes('return'), sb.calls.join());
  assert.ok(sb.events.some((e) => e.type === 'iron_aid_again' && e.fails === 3));
  sb.mates[0].at = sb.t;
  assert.ok(sb.G('ironAidNow')(true));
});

// escp1 35.4 : personne ne l'atteint → elle est à lui, et il le sait.
test('pièce restée au sol : publiée au receveur, pas reforgée tout de suite', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')] });
  sb.handOffPieces = async () => { sb.items.length = 0; return { given: 0, reason: 'on_ground', left: { pieces: ['iron_chestplate'], at: sb.t, x: 61, y: 64, z: -7 } }; };
  assert.strictEqual((await sb.G('deliverIronAidSkill')()).ok, false);
  const b = JSON.parse(JSON.stringify(sb.G('ironAidBeat')({}))).left;
  assert.deepStrictEqual([b.to, b.pieces, b.x, b.z], ['NethBot2', ['iron_chestplate'], 61, -7]);
  assert.ok(sb.calls.includes('beat'));
  sb.mates[0].at = sb.t;
  assert.strictEqual(sb.G('ironAidNow')(true), null, 'il va la chercher');
  sb.t += 120000; sb.mates[0].at = sb.t;
  assert.ok(sb.G('ironAidNow')(true), 'toujours pas prise : on en refait une');
  sb.t += 300000;
  assert.strictEqual(sb.G('ironAidBeat')({}).left, undefined, 'elle a disparu');
});

// dixp1, carteB12 : « en surface » (y 58 à 91), mais dans la montagne.
test('battement : je dis si je suis dans la roche ; dehors, ou monde pas encore chargé, rien', () => {
  const sb = sandbox();
  const at = (sky) => { sb.bot.blockAt = () => (sky == null ? null : { skyLight: sky }); return sb.G('ironAidBeat')({}).under; };
  sb.bot.entity.position = V(61, 91, 122);
  assert.deepStrictEqual([at(0), at(4), at(15), at(12), at(null)], [true, true, undefined, undefined, undefined]);
});

// carteB13 : NethBot2 s'équipe à 17.24, NethBot1 marche vers lui jusqu'à 17.78, l'appelle à sa base, lui lance trois lingots. dixp1 : idem.
test('il s est équipé pendant mon trajet : je m arrête là, sans appel ni remise, et la même pièce va au suivant', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY()] });
  let legs = 0;
  sb.gotoWithTimeout = async (b, g, ms, stop) => {
    legs += 1;
    for (let i = 0; i < 40; i++) {
      sb.t += 1000;
      b.entity.position = V(159 - i, 70, 20);
      if (i === 8) sb.mates = [NEEDY({ at: sb.t, missing: [], armor: 4, need: 0 }), NEEDY({ name: 'NethBot1', x: 90, at: sb.t })];
      if (stop && stop()) return;
    }
  };
  const t = sb.t;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await sb.G('deliverIronAidSkill')())), { ok: true });
  assert.ok(sb.t - t < 20000 && legs === 1, `${sb.t - t} ms, ${legs} marches`);
  assert.ok(!sb.calls.some((c) => c.startsWith('hand:')) && !sb.events.some((e) => e.type === 'team_gift' || (e.type === 'rdv' && e.phase === 'call')), sb.calls.join());
  const e = sb.events.find((x) => x.type === 'aid_served');
  assert.deepStrictEqual([e.to, e.pieces.join()], ['NethBot2', 'iron_chestplate']);
  const next = sb.G('ironAidNow')();
  assert.deepStrictEqual([next.to, next.ready], ['NethBot1', true]);
  assert.strictEqual(sb.G('_aidTrip'), null);
  assert.ok(!sb.calls.includes('return'), 'une pièce prête : je vais droit au suivant');
});

test('même équipé, un bot sans pioche reçoit sa trousse ; un autre trajet n est jamais concerné', () => {
  const sb = sandbox({ mates: [NEEDY({ missing: [], armor: 4, need: 0, noPick: T0 - 9000 })] });
  const trip = (kit) => { sb.kitTrip = { to: 'NethBot2', pieces: ['iron_chestplate'], ingots: 0, kit, at: 0, moot: false }; sb.G('_aidTrip = kitTrip'); };
  trip(true);
  assert.strictEqual(sb.G('aidMoot')('NethBot2'), false);
  trip(false);
  assert.deepStrictEqual([sb.G('aidMoot')('NethBot1'), sb.G('aidMoot')('NethBot2')], [false, true]);
});

test('receveur : la pièce au sol à ma base → je coupe le minage, /home safe, je la ramasse, /home work ; une seule fois', async () => {
  const left = { to: 'NethBot3', pieces: ['iron_helmet'], x: 44, y: 70, z: 44, at: T0 - 10000 };
  const sb = receiver({ mates: [{ name: 'NethBot1', at: T0, left }] });
  delete sb.table['rdv:NethBot3:NethBot1'];                       // pas de rendez-vous : le donneur est reparti
  const planner = { cancelled: false, skillParent: null };
  const skill = { cancelled: false, skillParent: planner };
  sb.taskToken = skill; sb._skillInFlight = 1; sb._curGoal = { name: 'iron_deep', skill: 'branchMine' };
  sb.G('giftLeftTick')();
  assert.deepStrictEqual([skill.cancelled, planner.cancelled, sb.G('_rdvPreempted')], [true, false, 'iron_deep']);
  sb.taskToken = planner; sb._skillInFlight = 0; sb._curGoal = null;
  sb._sweepDeathLoot = async (d) => { sb.calls.push('sweep:' + d.x + ',' + d.z); sb.worn = FULL; return 'done'; };
  assert.strictEqual(await sb.G('giftLeftStep')(1), true);
  assert.deepStrictEqual(sb.calls.filter((c) => c !== 'beat'), ['bookmark:work', 'safe:rdv', 'walk', 'sweep:44,44', 'armor', 'return:gift_left']);
  const e = sb.events.find((x) => x.type === 'gift_left_fetch' && x.phase === 'end');
  assert.deepStrictEqual([e.gained, e.why, sb.G('_rdvBusy')], [1, 'done', false]);
  sb.worn = FULL.slice(1);
  assert.strictEqual(await sb.G('giftLeftStep')(1), false, 'cette pièce-là ne le reprend plus');
});

test('receveur : la pièce au sol n est plus utile, trop loin, ou un combat en vue → il continue', async () => {
  const left = { to: 'NethBot3', pieces: ['iron_helmet'], x: 44, y: 70, z: 44, at: T0 - 10000 };
  for (const set of [(s) => { s.worn = FULL; }, (s) => { s._safeHomeSurface = false; }, (s) => { s._seenThreatDist = () => 5; }, (s) => { s.mates[0].left = { ...left, at: T0 - 280000 }; }]) {
    const sb = receiver({ mates: [{ name: 'NethBot1', at: T0, left }] });
    set(sb);
    assert.strictEqual(await sb.G('giftLeftStep')(1), false);
    assert.ok(!sb.calls.some((c) => c.startsWith('safe')));
  }
});

// 23/12, escp1/NethBot3 35,7 : troisième remise ratée → `iron_aid to:null` et diamant, avec les jambières en poche.
test('coéquipier inaccessible : 3 essais bornés, annoncés, et il reste au service du même, sur place', async () => {
  for (const o of [{ stuck: true }]) {
    const sb = sandbox(Object.assign({ items: [it('iron_chestplate')] }, o));
    for (let i = 0; i < 3; i++) { sb.mates[0].at = sb.t; assert.strictEqual((await sb.G('deliverIronAidSkill')()).ok, false); }
    assert.ok(sb.events.some((e) => e.type === 'iron_aid_give_up' && e.why === 'delivery_failed'));
    sb.mates[0].at = sb.t;
    const aid = sb.G('ironAidNow')(true);
    assert.deepStrictEqual([aid.to, aid.pieces.join(), aid.ready], ['NethBot2', 'iron_chestplate', true]);
    assert.strictEqual(await sb.G('ironAidPhaseStep')('iron_help', sb.mates, sb.t), true);
    assert.ok(!sb.calls.some((c) => c === 'return' || c.startsWith('switch:diamond')), sb.calls.join());
    assert.ok(sb.t - T0 < 10 * 60000);
  }
});

// carteC7/NethBot1 40,5 : reparti à 180 blocs par /home work, rappelé aussitôt pour la pièce suivante, déjà en poche.
test('une autre pièce prête : pas de retour au chantier entre deux remises ; plus rien à donner : retour', async () => {
  const sb = sandbox({ items: [it('iron_chestplate'), it('iron_boots')], mates: [NEEDY({ missing: ['iron_boots'], need: 4 }), NEEDY({ name: 'NethBot4' })] });
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(!sb.calls.includes('return'), sb.calls.join());
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'work_return_skipped').map((e) => [e.why, e.to]), [['aid_ready', 'NethBot4']]);
  const done = sandbox({ items: [it('iron_chestplate')] });
  done.handOffPieces = async (to, p) => { done.items.length = 0; return { given: p.length, by: 'collected' }; };
  assert.ok((await done.G('deliverIronAidSkill')()).ok);
  assert.ok(done.calls.includes('return'));
});

test('au diamant alors qu un coéquipier n a pas fini → iron_help ; plus personne → diamant', async () => {
  const sb = sandbox({ objective: 'diamond' });
  assert.strictEqual(await sb.G('ironAidPhaseStep')('diamond', sb.mates, T0), true);
  assert.ok(sb.calls.includes('switch:iron_help:iron_aid'));
  sb.mates = [];
  await sb.G('ironAidPhaseStep')('iron_help', [], T0 + 60000);
  await sb.G('ironAidPhaseStep')('iron_help', [], T0 + 120000);
  assert.ok(sb.calls.includes('switch:diamond:iron_aid_done'));
});

// carteE7/NethBot2 9,75 : rappelé du diamant, chaîne d'aide « finie » en 5 ms (plan effacé, cache gardé), cinq lingots jamais remis.
test('rappelé du diamant : la chaîne d aide voit son plan tout de suite', async () => {
  const sb = sandbox({ objective: 'diamond' });
  assert.strictEqual(sb.G('ironAidNow')().to, 'NethBot2');
  sb.t += 2000;
  assert.strictEqual(await sb.G('ironAidPhaseStep')('diamond', sb.mates, sb.t), true);
  assert.strictEqual((sb.G('ironAidNow')() || {}).to, 'NethBot2');
});

// dixu1/NethBot1 5,03 : complet, 51 s de moutons (`no_wool`), et son premier geste pour NethBot3 à 5,86.
test('mon armure est finie et un équipier attend son fer : le lit passe après (goals.BED_GOAL)', () => {
  const waits = (o) => { const sb = sandbox(o); return [sb.G('mateWaitsNow')(), sb.G('mateWaitsNow')(), sb.events.filter((e) => e.type === 'bed_later').map((e) => e.to).join()]; };
  assert.deepStrictEqual(waits({ objective: 'iron_armor' }), [true, true, 'NethBot2']);
  assert.deepStrictEqual(waits({ objective: 'iron_help' }), [true, true, 'NethBot2']);
  for (const o of [{ objective: 'iron_armor', worn: FULL.slice(1) }, { objective: 'iron_armor', mates: [] }, { objective: 'lumberjack' }, { objective: 'diamond_armor' }]) {
    assert.deepStrictEqual(waits(o), [false, false, ''], JSON.stringify(o));
  }
  assert.match(SRC, /mateWaits: typeof mateWaitsNow === 'function' && mateWaitsNow\(\)/);
});

test('plus personne à aider, mais un lit en cours : le tour de phase le laisse finir', async () => {
  const sb = sandbox({ mates: [] });
  sb._curGoal = { name: 'bed', skill: 'ensureBed' };
  for (let i = 1; i <= 3; i++) assert.strictEqual(await sb.G('ironAidPhaseStep')('iron_help', [], T0 + i * 60000), true);
  sb._curGoal = null;
  for (let i = 4; i <= 5; i++) await sb.G('ironAidPhaseStep')('iron_help', [], T0 + i * 60000);
  assert.ok(sb.calls.includes('switch:diamond:iron_aid_done'));
});

test('bot seul, bot pas fini : rien', async () => {
  for (const o of [{ mates: [], objective: 'diamond' }, { worn: FULL.slice(1), objective: 'diamond' }]) {
    const sb = sandbox(o);
    assert.strictEqual(await sb.G('ironAidPhaseStep')('diamond', sb.mates, T0), false);
    assert.strictEqual(sb.G('ironAidForChain')(), null);
    assert.ok(!sb.calls.some((c) => c.startsWith('switch')));
  }
});

test('heartbeat : mon fer et pour qui je travaille', () => {
  const sb = sandbox({ items: [it('raw_iron', 5), it('iron_ingot', 2)] });
  sb.G('ironAidNow')();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.G('ironAidBeat')(buildCtxInv(sb.bot)))), { iron: 7, aidTo: 'NethBot2', aidPieces: ['iron_chestplate'], aidIngots: 0,
    aidHeld: false, aidSupport: false, aidSpare: false, safe: { x: 40, y: 70, z: 40 } });
});

test('battement : depuis quand la pièce promise est au four, dit dans les deux secondes (un autre la double au bout de trois minutes)', () => {
  const sb = sandbox({ items: [it('raw_iron', 8)] });
  const since = () => sb.G('ironAidBeat')(buildCtxInv(sb.bot)).aidSince;
  sb.G('ironAidNow')();
  sb.G('ironAidReceiveTick')();
  assert.strictEqual(since(), undefined, 'du brut : rien n est sûr');
  sb.items.length = 0; sb._furnaceJob = { count: 8, readyAt: sb.t + 30000 }; sb.furnaceJobNear = () => true; sb.t += 20000;
  const at = sb.t; const beats = () => sb.calls.filter((c) => c === 'beat').length; const n = beats();
  sb.G('ironAidReceiveTick')(); sb.G('ironAidReceiveTick')();
  assert.deepStrictEqual([beats() - n, since()], [1, at]);
  sb.t += 40000; sb._furnaceJob = null; sb.items.push(it('iron_chestplate'));
  assert.strictEqual(since(), at, 'forgée à l instant, plan pas encore relu : le compte continue');
  sb.mates[0] = NEEDY({ missing: [], armor: 4, need: 0 });
  sb.G('ironAidNow')(true);
  assert.strictEqual(since(), undefined);
});

test('l équipier a tout son fer mais ne porte pas ses pièces : je reste à l aide, mon battement dit « pièce d avance »', async () => {
  const mates = [NEEDY({ need: 8, missing: ['iron_chestplate'], armor: 3, iron: 8, ingots: 8 })];
  const sb = sandbox({ mates, items: [it('raw_iron', 2)] });
  const aid = sb.G('ironAidForChain')();
  assert.deepStrictEqual([aid.to, aid.pieces.join(), aid.need, aid.spare], ['NethBot2', 'iron_chestplate', 8, true]);
  assert.strictEqual(sb.G('ironAidBeat')(buildCtxInv(sb.bot)).aidSpare, true);
  assert.strictEqual(sb.events.find((e) => e.type === 'iron_aid').spare, true);
  assert.strictEqual(await sb.G('ironAidPhaseStep')('iron_help', mates, T0 + 60000), true);
  sb.mates[0] = NEEDY({ missing: [], armor: 4, need: 0 });
  assert.strictEqual(sb.G('ironAidForChain')(), null, 'il porte tout : au diamant');
});

test('don de voisinage : quantité exacte, réservé puis libéré ; rien si l autre est hors de vue', async () => {
  const near = { NethBot2: { entity: { position: V(160, 20, 24) } } };
  const o = { objective: 'iron_armor', worn: FULL.slice(1), items: [it('iron_ingot', 20), it('iron_pickaxe')] };
  const sb = sandbox({ ...o, players: near });
  await sb.G('ironAidShareStep')(1);
  assert.ok(sb.calls.includes('hand:NethBot2:iron_ingot=8') && sb.calls.includes('release:iron:NethBot2'));
  const far = sandbox(o);
  await far.G('ironAidShareStep')(1);
  assert.strictEqual(far.calls.length, 0);
});

test('receveur : s arrête seulement si le donneur visible tient ma réservation et qu il me manque une pièce', () => {
  const players = { NethBot1: { entity: { position: V(160, 20, 24) } } };
  const run = (o, claim) => { const sb = sandbox({ players, ...o }); sb.claim = claim; sb.G('ironAidReceiveTick')(); return sb.calls.filter((c) => c !== 'beat').join(); };
  assert.strictEqual(run({ worn: FULL.slice(1) }, { by: 'NethBot1' }), 'receive:NethBot1');
  assert.strictEqual(run({ worn: FULL.slice(1) }, null), '');
  assert.strictEqual(run({}, { by: 'NethBot1' }), '');
});

test('index.js : l ancien don à l aveugle du minuteur a disparu, le receveur lit iron:<moi>', () => {
  assert.ok(!/pickDonation\(/.test(SRC));
  assert.match(SRC, /peek\('iron:' \+ bot\.username\)/);
  assert.match(SRC, /ironAid: ironAidForChain\(\)/);
});

// ─── RENDEZ-VOUS À LA BASE (23/12, partie integ4) ─────────────────────────────────────────────────
const DEEP = (o) => NEEDY(Object.assign({ x: 152, y: 15, z: 73, safe: { x: 46, y: 70, z: 46 } }, o));
const rdv = (sb, role) => sb.events.filter((e) => e.type === 'rdv' && e.role === role);
/** Horloge du bac + échéancier : `at` = [[ms, fn]…] joués pendant les sleep. */
function schedule(sb, at) {
  sb.sleep = async (ms) => { sb.t += ms; for (const s of at) if (!s.done && sb.t - T0 >= s[0]) { s.done = true; s[1](); } };
}
function claimsOf(sb, table) {
  sb._teamClaims = { tryClaim: (k) => { sb.calls.push('claim:' + k); if (table[k] && table[k] !== sb.bot.username) return false; table[k] = sb.bot.username; return true; },
    refresh: () => true, release: (k) => { sb.calls.push('release:' + k); if (table[k] === sb.bot.username) delete table[k]; }, peek: (k) => (table[k] ? { by: table[k] } : null) };
  return table;
}

test('donneur : receveur au fond → sa base, appel, il arrive, remise, retour ; jamais de marche vers le fond', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x + ',' + g.z); b.entity.position = V(g.x, g.y, g.z); };
  schedule(sb, [[4000, () => { assert.strictEqual(table['rdv:NethBot2:NethBot3'], 'NethBot3'); table['rdvok:NethBot2'] = 'NethBot2'; }],
    [12000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
  assert.ok(sb.calls.includes('safe') && sb.calls.includes('hand:NethBot2:iron_chestplate') && sb.calls.includes('return'));
  assert.ok(!sb.calls.includes('walk:152,73'));
  assert.deepStrictEqual(Object.keys(table).filter((k) => table[k] === 'NethBot3'), []);
});

// dixu3 6,39 : la base de NethBot1 était à trente blocs de celle de NethBot2 ; il a pris le chemin de la montagne.
test('donneur dehors sur son chantier : /home d abord quand c est plus court ; un serveur qui fait attendre se compte', async () => {
  const go = async (warmup) => {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP({ x: -10, y: 104, z: -68, safe: { x: 46, y: 70, z: 46 } })], players: { NethBot2: {} } });
    sb._tpWarmupAt = warmup;
    sb.bot.entity.position = V(46, 70, 62);
    claimsOf(sb, {});
    sb.gotoWithTimeout = atBaseOnly(sb);
    schedule(sb, [[4000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
    assert.ok((await sb.G('deliverIronAidSkill')()).ok);
    const t = sb.events.find((e) => e.type === 'aid_trip');
    return [t.mode, t.via_home, sb.calls.includes('safe')];
  };
  assert.deepStrictEqual(await go(0), ['rdv', true, true]);
  assert.deepStrictEqual(await go(T0), ['rdv', false, false]);
});

test('donneur : receveur muet, déconnecté ou qui répond sans venir → attente bornée, appel rendu, puis marche', async () => {
  for (const [why, players, plan] of [['no_answer', { NethBot2: {} }, []], ['gone', {}, []],
    ['no_show', { NethBot2: {} }, [[3000, (t) => { t['rdvok:NethBot2'] = 'NethBot2'; }]]]]) {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players });
    const table = claimsOf(sb, {});
    sb.gotoWithTimeout = async (b, g, ms) => { sb.calls.push('walk:' + g.x); if (g.x === 46) b.entity.position = V(46, 70, 46); else sb.t += ms; };
    schedule(sb, plan.map(([ms, f]) => [ms, () => f(table)]));
    assert.strictEqual((await sb.G('deliverIronAidSkill')()).ok, false);
    assert.strictEqual(rdv(sb, 'donor').find((e) => e.phase === 'missed').why, why);
    assert.ok(sb.calls.includes('walk:152'), 'repli : la marche');
    assert.ok(sb.calls.includes('release:rdv:NethBot2:NethBot3'));
    assert.ok(sb.t - T0 < 300000, why + ' ' + (sb.t - T0));
  }
});

test('donneur mort en attendant : l appel est rendu, rien n est compté', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g) => { b.entity.position = V(g.x, g.y, g.z); };
  sb.lifeStale = (g) => g !== sb._lifeGen;
  schedule(sb, [[5000, () => { sb._lifeGen = 2; }]]);
  assert.strictEqual((await sb.G('deliverIronAidSkill')()).reason, 'cancelled');
  assert.ok(sb.calls.includes('release:rdv:NethBot2:NethBot3') && !gifts(sb).length && !sb.calls.includes('return'));
});

test('donneur : n appelle pas un joueur nu au milieu des monstres', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  claimsOf(sb, {});
  sb.foes = [{ name: 'creeper', dist: 14, ent: {} }];
  sb.gotoWithTimeout = async (b, g, ms) => { if (g.x === 46) b.entity.position = V(46, 70, 46); else sb.t += ms; };
  await sb.G('deliverIronAidSkill')();
  assert.ok(!sb.calls.includes('claim:rdv:NethBot2:NethBot3'));
  assert.ok(!sb.events.some((e) => e.type === 'gift_cover'), 'un creeper ne s attaque pas');
});

/** Un monstre `name` à `dist` blocs, tué `ms` après le premier coup (Infinity = hors d'atteinte). */
function foeAt(sb, name, dist, ms = 3000) {
  const ent = { id: 7, name, isValid: true, position: V(46 + dist, 70, 46) };
  sb.foes = [{ name, dist, ent }];
  sb.bot.entities = { 7: ent };
  sb.bot.equip = async () => {};
  const at = { hit: null };
  sb.bot.pvp = { target: null, attack(e) { this.target = e; if (at.hit == null) { at.hit = sb.t; sb.calls.push('attack:' + e.name); } }, stop() { this.target = null; } };
  const sleep = sb.sleep;
  sb.sleep = async (d) => { await sleep(d); if (at.hit != null && sb.t - at.hit >= ms && ent.isValid) { ent.isValid = false; sb.foes = []; sb.bot.entities = {}; sb.bot.pvp.target = null; } };
  return ent;
}
const atBaseOnly = (sb) => async (b, g, ms) => { sb.calls.push('walk:' + g.x); if (g.x === 46) b.entity.position = V(46, 70, 46); else sb.t += ms; };

// Un creeper le retenait à deux pas de la base : abandon en 4,6 s (carteD1 13.26). Six secondes de creeper, puis araignée et zombie :
// `no_path` et `base_unreachable` (carteD4 11.28, 11.39) ; le plastron de NethBot3 n'est jamais arrivé.
const heldGoto = (sb, go) => async (b, g) => { sb.calls.push('walk'); if (sb.alert) { sb.t += 200; return; } go(b, g); };   // but refusé : pas un bloc de fait
test('un combat m arrête en route vers la base : j attends le calme et je repars', async () => {
  const run = async (endMs) => {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
    const table = claimsOf(sb, {});
    sb.bot.entity.position = V(47, 70, 40);
    sb.alert = 'creeper';
    sb.gotoWithTimeout = heldGoto(sb, (b, g) => { b.entity.position = V(g.x, 70, g.z); });
    schedule(sb, [[endMs, () => { sb.alert = null; }], [endMs + 6000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }],
      [endMs + 9000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
    const r = await sb.G('deliverIronAidSkill')();
    return [!!r.ok, rdv(sb, 'donor').map((e) => e.phase + ':' + (e.why || ''))[0], sb.events.filter((e) => e.type === 'aid_walk_held').map((e) => e.by + ':' + e.calm)[0]];
  };
  assert.deepStrictEqual(await run(6000), [true, 'call:', 'creeper:true']);
  assert.deepStrictEqual((await run(9e6)).slice(1), ['missed:base_unreachable', 'creeper:false'], 'sans fin : au planner de décider');
});
test('un combat m arrête en route vers lui, dehors : pareil, et un vrai chemin bouché reste un abandon', async () => {
  const run = async (alert) => {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 60, y: 70, z: 40 })] });
    sb.bot.entity.position = V(40, 70, 40);
    sb.alert = alert;
    sb.gotoWithTimeout = heldGoto(sb, (b, g) => { if (alert) { b.entity.position = V(g.x, 70, g.z); b.players.NethBot2 = { entity: { position: V(g.x, 70, g.z) } }; } });
    schedule(sb, [[6000, () => { sb.alert = null; }]]);
    await sb.G('deliverIronAidSkill')();
    return [gifts(sb)[0].ok, sb.events.filter((e) => e.type === 'aid_walk_stalled').map((e) => e.why).join()];
  };
  assert.deepStrictEqual(await run('duel'), [true, '']);
  assert.deepStrictEqual(await run(null), [false, 'no_path']);
});

test('il s équipe pendant que je l attends à la base : je cesse d appeler, sans repos sur les rendez-vous', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = atBaseOnly(sb);
  schedule(sb, [[9000, () => { sb.mates[0] = DEEP({ at: sb.t, missing: [], armor: 4, need: 0 }); }]]);
  const r = await sb.G('deliverIronAidSkill')();
  assert.ok(r.ok, JSON.stringify([r, sb.t - T0, sb.events.slice(-4)]));
  assert.ok(sb.t - T0 < 20000, String(sb.t - T0));
  assert.strictEqual(rdv(sb, 'donor').map((e) => e.phase + ':' + (e.why || '')).join(), 'call:,missed:served');
  assert.ok(!table['rdv:NethBot2:NethBot3'] && !sb.calls.some((c) => c.startsWith('hand:')) && sb.events.some((e) => e.type === 'aid_served'), sb.calls.join());
  assert.strictEqual(sb.G('_rdvFailAt').get('NethBot2'), undefined);
});

// Coordination 23/12 : « on se couvre l'un l'autre au lieu de se fuir ».
test('donneur en 4/4, un zombie ou un squelette en vue à la base : il le tue puis appelle, sans attendre 15 s', async () => {
  for (const [name, dist] of [['zombie', 9], ['skeleton', 15]]) {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
    const table = claimsOf(sb, {});
    sb.gotoWithTimeout = atBaseOnly(sb);
    schedule(sb, [[7000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }], [9000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
    foeAt(sb, name, dist);
    assert.ok((await sb.G('deliverIronAidSkill')()).ok, name);
    const c = sb.events.find((e) => e.type === 'gift_cover');
    assert.deepStrictEqual([c.mob, c.dist, c.killed, c.to], [name, dist, true, 'NethBot2']);
    const call = rdv(sb, 'donor').find((e) => e.phase === 'call');
    assert.ok(call.took_ms <= 5000, `${call.took_ms} ms`);
    assert.ok(sb.calls.indexOf('attack:' + name) < sb.calls.indexOf('claim:rdv:NethBot2:NethBot3'));
    assert.strictEqual(gifts(sb)[0].via, 'rdv');
  }
});

test('appel sans réponse et un monstre arrive : appel retiré, il le tue, il rappelle ; déjà en route : l appel reste, il le couvre', async () => {
  const mk = (answered) => {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
    const table = claimsOf(sb, {});
    sb.gotoWithTimeout = atBaseOnly(sb);
    const seen = { during: null };
    schedule(sb, [[3000, () => { if (answered) table['rdvok:NethBot2'] = 'NethBot2'; }],
      [5000, () => { foeAt(sb, 'zombie', 8); }], [7000, () => { seen.during = !!table['rdv:NethBot2:NethBot3']; }],
      [12000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }], [14000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
    return [sb, seen];
  };
  const [a, sa] = mk(false);
  assert.ok((await a.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([sa.during, rdv(a, 'donor').map((e) => e.phase).join()], [false, 'call,hold,call']);
  const [b, s] = mk(true);
  assert.ok((await b.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([s.during, rdv(b, 'donor').map((e) => e.phase).join(), b.calls.includes('attack:zombie')], [true, 'call', true]);
});

test('monstre hors d atteinte : 8 s de poursuite au plus, une fois, puis ailleurs (la marche) ; donneur trop faible : il n attaque pas', async () => {
  const mk = (o) => { const sb = sandbox(Object.assign({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } }, o)); claimsOf(sb, {}); sb.gotoWithTimeout = atBaseOnly(sb); foeAt(sb, 'skeleton', 12, Infinity); return sb; };
  const far = mk({});
  await far.G('deliverIronAidSkill')();
  const m = rdv(far, 'donor').find((e) => e.phase === 'missed');
  const c = far.events.slice(0, far.events.indexOf(m)).filter((e) => e.type === 'gift_cover');
  assert.deepStrictEqual([c.length, c[0].killed, c[0].took_ms <= 8500], [1, false, true]);
  assert.deepStrictEqual([m.why, m.took_ms <= 18000, far.calls.includes('walk:152')], ['not_calm', true, true]);
  const bare = mk({ worn: ['iron_helmet'] });
  await bare.G('deliverIronAidSkill')();
  assert.ok(!bare.events.some((e) => e.type === 'gift_cover') && !bare.calls.includes('attack:skeleton'));
  const flee = mk({});
  flee.escape = 'creeper';
  await flee.G('deliverIronAidSkill')();
  assert.ok(!flee.calls.includes('attack:skeleton'), 'une fuite tient déjà le but');
});

test('un équipier vient de mourir là : le premier monstre en vue compte, même à 20 blocs ; sinon non', async () => {
  const run = async (nest) => {
    const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} }, nest });
    claimsOf(sb, {});
    sb.gotoWithTimeout = atBaseOnly(sb);
    sb.foes = [{ name: 'creeper', dist: 20, ent: {} }];
    await sb.G('deliverIronAidSkill')();
    return rdv(sb, 'donor')[0].phase === 'call';
  };
  assert.deepStrictEqual([await run(null), await run({ why: 'death', at: T0 - 60000 }), await run({ why: 'death', at: T0 - 600000 }), await run({ why: 'crowd', at: T0 - 60000 })],
    [true, false, true, true]);
});

test('integ4 37.45 : un autre donneur remet déjà → j attends mon tour sur place, plus de `recovering`', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')] });
  const table = claimsOf(sb, { 'iron:NethBot2': 'NethBot1' });
  schedule(sb, [[6000, () => { delete table['iron:NethBot2']; }]]);
  const r = await sb.G('deliverIronAidSkill')();
  assert.ok(r.ok && gifts(sb)[0].ok);
  const never = sandbox({ items: [it('iron_chestplate')] });
  claimsOf(never, { 'iron:NethBot2': 'NethBot1' });
  const n = await never.G('deliverIronAidSkill')();
  assert.deepStrictEqual([n.ok, n.reason, !!n.wait], [false, 'iron_aid:receiver_busy', false]);
});

test('donneur blessé : il se soigne et livre dans la foulée ; pas soigné → attente', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], heals: true });
  sb.bot.health = 7;
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(sb.calls.includes('recover') && gifts(sb)[0].ok);
  const no = sandbox({ items: [it('iron_chestplate')] });
  no.bot.health = 7;
  assert.strictEqual((await no.G('deliverIronAidSkill')()).wait, true);
});

// 23/12, escp1 32.46 → 42.0 : NethBot2, armure complète, plastron de NethBot1 en poche, 8,35 PV, faim 4, rien à manger. 22 attentes.
test('donneur à 8,35 PV qui ne guérira pas, receveur à sa base : il part tout de suite', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 44, y: 70, z: 41, safe: { x: 42, y: 70, z: 42 } })] });
  sb.bot.health = 8.35; sb.bot.food = 4;
  sb.G('ironAidNow')(true);                                     // le planner vient de choisir help_deliver
  assert.strictEqual(sb.G('aidGoesNow')({ name: 'help_deliver', skill: 'deliverIronAid' }), true, 'ni la faim ni l abri ne passent devant');
  assert.strictEqual(sb.G('aidGoesNow')({ name: 'iron_deep', skill: 'branchMine' }), false);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(!sb.calls.includes('recover') && sb.calls.includes('safe') && gifts(sb)[0].ok, sb.calls.join());
  assert.ok(sb.t - T0 < 10000, `${sb.t - T0} ms`);
  const e = sb.events.find((x) => x.type === 'aid_hurt_go');
  assert.deepStrictEqual([e.hp, e.food, e.trip], [8.4, 4, 'any']);
});

test('donneur à 6,5 PV : par /home et le rendez-vous, jamais à pied vers le fond', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  sb.bot.health = 6.5; sb.bot.food = 4;
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x + ',' + g.z); b.entity.position = V(g.x, g.y, g.z); };
  schedule(sb, [[4000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }], [12000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
  const mute = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });   // il ne vient pas
  mute.bot.health = 6.5; mute.bot.food = 4;
  claimsOf(mute, {});
  mute.gotoWithTimeout = async (b, g) => { mute.calls.push('walk:' + g.x); b.entity.position = V(g.x, g.y, g.z); };
  assert.strictEqual((await mute.G('deliverIronAidSkill')()).ok, false);
  assert.ok(!mute.calls.includes('walk:152'), 'blessé, il ne descend pas');
});

// ─── LE DONNEUR MOURANT (23/12) : 15,6 min perdues dans six parties, une pièce ou le fer de l équipe en poche ───
// pausep1/NethBot3 12,57 : 4,4 PV, faim 9, rien à manger, nuit, plastron de NethBot1 en poche, 24 blocs de sa base.
const dyingDonor = (o = {}) => {
  const sb = sandbox(Object.assign({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 44, y: 70, z: 41, safe: { x: 42, y: 70, z: 42 } })] }, o));
  sb.bot.health = 4.4; sb.bot.food = 9;
  sb.night = true;
  sb.isNight = () => sb.night;
  sb.G('ironAidNow')(true);
  return sb;
};
test('pausep1/NethBot3 : 4,4 PV, à jeun, la nuit, pièce prête et base commune → il part la remettre, une fois par 3 min', async () => {
  const sb = dyingDonor();
  assert.strictEqual(sb.G('dyingAidStep')({ skill: 'branchMine' }), 'call', 'que le planner choisisse la livraison');
  assert.strictEqual(sb.G('dyingAidStep')({ skill: 'branchMine' }), null, 'sans insister');
  assert.strictEqual(sb.G('dyingAidStep')({ skill: 'deliverIronAid' }), 'go');
  const e = sb.events.find((x) => x.type === 'aid_dying_go');
  assert.deepStrictEqual([e.to, e.hp, e.food, e.night], ['NethBot2', 4.4, 9, true]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(sb.calls.includes('safe') && gifts(sb)[0].ok && !sb.calls.includes('recover'), sb.calls.join());
  sb.items.push(it('iron_chestplate')); sb.mates[0].at = sb.t + 1000; sb.t += 60000;
  assert.strictEqual(sb.G('dyingAidStep')({ skill: 'deliverIronAid' }), null, 'un départ par 3 min');
});
test('donneur mourant : 2 PV la nuit, un monstre en vue, base ailleurs, faim à 0, rien de prêt → il reste ; 2 PV de jour → il part', () => {
  const go = (f) => { const sb = dyingDonor(); f(sb); sb.G('ironAidNow')(true); return sb.G('dyingAidGo')(); };
  assert.strictEqual(go(() => {}), true);
  assert.strictEqual(go((sb) => { sb.bot.health = 2; }), false, 'une flèche coûte 4 PV');
  assert.strictEqual(go((sb) => { sb.bot.health = 2; sb.night = false; }), true, 'le jour : 15 rendez-vous, aucune mort');
  assert.strictEqual(go((sb) => { sb._seenThreatDist = () => 12; }), false);
  assert.strictEqual(go((sb) => { sb.mates[0].safe = { x: 300, y: 70, z: 300 }; }), false, 'il faudrait marcher');
  assert.strictEqual(go((sb) => { sb.bot.food = 0; }), false, 'il meurt de faim');
  assert.strictEqual(go((sb) => { sb.items.length = 0; }), false);
});
test('carteE1/NethBot2 19,72 : à l aube, à 2,4 PV, une pièce prête → la remise passe avant la chasse ; affamé, ou parti il y a peu, l inverse', () => {
  const sb = dyingDonor();
  sb.dyingNow = () => sb.bot.health < 6;
  sb.bot.health = 2.4; sb.bot.food = 17;
  const first = () => sb.G('aidFirstNow')();
  assert.strictEqual(first(), false, 'la nuit il reste');
  sb.night = false;
  assert.strictEqual(first(), true);
  sb.G('dyingAidStep')({ skill: 'deliverIronAid' });
  assert.strictEqual(first(), false, 'la remise vient d échouer : il mange');
  sb.t += 181000; sb.mates[0].at = sb.t;
  assert.strictEqual(first(), true);
  sb.bot.food = 6;
  assert.strictEqual(first(), false);
  assert.strictEqual(sb.G('aidFirstNow')(0), true, 'terré la nuit, il ne chasserait pas de toute façon');
  sb.bot.food = 17; sb.items.length = 0; sb.G('ironAidNow')(true);
  assert.strictEqual(first(), false, 'rien de prêt');
});
test('carteE1/NethBot1, 14,59 : 9 PV, faim 14, le casque d un équipier au four → on ne le coupe pas pour chasser ; affamé, si', () => {
  const sb = dyingDonor({ items: [it('raw_iron', 2)], mates: [NEEDY({ worn: 3, armor: 3, missing: ['iron_helmet'], need: 5 })] });
  sb.dyingNow = () => sb.bot.health < 6;
  Object.assign(sb.bot, { health: 9, food: 14 });
  const first = () => { sb.G('ironAidNow')(true); return sb.G('aidBeforeFood')(); };
  assert.strictEqual(first(), false, '2 fers : il manque le reste');
  sb._furnaceJob = { count: 5, pos: { x: 0, y: 0, z: 0 } };
  sb.furnaceJobNear = () => true;
  assert.strictEqual(first(), true);
  sb.bot.food = 6;
  assert.strictEqual(first(), false);
});
test('un équipier attend-il des pièces de moi ? un plan en cours, pas la phase diamant ni une équipe servie', () => {
  const sb = sandbox();
  sb.G('ironAidNow')(true);
  assert.strictEqual(sb.G('aidOwedNow')(), true);
  sb.world.objective.type = 'diamond';
  assert.strictEqual(sb.G('aidOwedNow')(), false);
  sb.world.objective.type = 'iron_help'; sb.mates[0] = NEEDY({ missing: [], armor: 4, need: 0 }); sb.G('ironAidNow')(true);
  assert.strictEqual(sb.G('aidOwedNow')(), false);
});
test('ma faim peut-elle attendre ? repu ou à demi, oui ; affamé, ou blessé à jeun sans rien à lui forger, non ; sans équipier, jamais', () => {
  const at = (food, health, items = [], f = () => {}) => {
    const sb = dyingDonor({ items });
    sb.dyingNow = () => sb.bot.health < 6;
    Object.assign(sb.bot, { food, health }); f(sb);
    sb.G('ironAidNow')(true);
    return sb.G('aidOverMeal')();
  };
  assert.deepStrictEqual([at(20, 20), at(14, 18), at(20, 9)], [true, true, true]);
  assert.deepStrictEqual([at(10, 20), at(14, 9)], [false, false]);
  assert.deepStrictEqual([at(8, 20, [it('raw_iron', 8)]), at(14, 9, [it('raw_iron', 8)]), at(6, 20, [it('raw_iron', 8)])], [true, true, false], 'de quoi forger : jusqu à 6 de faim');
  assert.strictEqual(at(20, 20, [], (sb) => { sb.mates.length = 0; }), false);
});
test('carteE1/NethBot2 : 18 fers bruts → plastron, puis jambières, puis plus rien que la poche paie', () => {
  const sb = dyingDonor({ items: [it('raw_iron', 18)], mates: [NEEDY({ worn: 2, armor: 2, missing: ['iron_chestplate', 'iron_leggings'], need: 15 })] });
  const next = () => { sb.G('ironAidNow')(true); return sb.G('donorHoleNow')(); };
  assert.deepStrictEqual({ ...next() }, { to: 'NethBot2', piece: 'iron_chestplate', cost: 8 });
  sb.items = [it('raw_iron', 10), it('iron_chestplate')];
  assert.deepStrictEqual({ ...next() }, { to: 'NethBot2', piece: 'iron_leggings', cost: 7 }, 'la suivante, en attendant de pouvoir sortir');
  sb.items = [it('raw_iron', 3), it('iron_chestplate'), it('iron_leggings')];
  assert.strictEqual(next(), null);
  sb.items = [it('raw_iron', 3)];
  assert.strictEqual(next(), null, 'il faudrait miner');
});
test('blessé, enfermé dans son trou à 10 blocs de sa base : il en sort par /home, il ne creuse pas', async () => {
  const sb = dyingDonor();
  sb.bot.entity.position = V(46, 67, 46);
  sb.cellSealedNow = () => true;
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(sb.calls.includes('safe'), sb.calls.join());
});

test('refus « je me soigne » : deux de suite au plus, au troisième il part ; un ennemi au contact, on finit d abord le combat', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')] });
  sb.bot.health = 5; sb.bot.food = 20;
  const r = [];
  for (let i = 0; i < 3; i++) { sb.mates[0].at = sb.t; r.push(await sb.G('deliverIronAidSkill')()); }
  assert.deepStrictEqual(r.map((x) => !!x.wait), [true, true, false]);
  assert.ok(gifts(sb)[0].ok);
  const foe = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 44, y: 70, z: 41, safe: { x: 42, y: 70, z: 42 } })] });
  foe.bot.health = 8.35; foe.bot.food = 4;
  foe._seenThreatDist = () => (foe.t - T0 < 4000 ? 3 : null);
  assert.ok((await foe.G('deliverIronAidSkill')()).ok);
  assert.ok(foe.t - T0 >= 4000 && foe.t - T0 < 14000, `${foe.t - T0} ms`);
});

test('integ4 32.8 : la marche qui n approche plus est abandonnée en ~30 s, pas en 4 min', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 90, y: 64, z: 60 })] });
  sb.gotoWithTimeout = async (b, g, ms, stop) => { for (let i = 0; i < ms; i += 500) { sb.t += 500; if (stop()) throw new Error('goto_danger'); } throw new Error('goto_timeout'); };
  sb.swallow = () => {};
  await sb.G('deliverIronAidSkill')();
  const e = sb.events.find((x) => x.type === 'aid_walk_stalled');
  assert.ok(e && e.took_ms <= 45000, JSON.stringify(e));
});

test('fenêtre du four restée ouverte : fermée avant la forge du don ; pas pendant une fonte', async () => {
  for (const busy of [false, true]) {
    const sb = sandbox({ items: [it('iron_ingot', 8)] });
    sb._stillBusy = busy;
    sb.bot.currentWindow = { type: 'minecraft:furnace', takeOutput() {} };
    sb.bot.closeWindow = () => { sb.calls.push('close'); sb.bot.currentWindow = null; };
    sb.G('ironAidNow')(true);
    await sb.G('craftIronAidSkill')();
    assert.strictEqual(sb.calls.includes('close'), !busy);
    if (!busy) assert.ok(sb.calls.indexOf('close') < sb.calls.indexOf('craft:iron_chestplate'));
  }
});

// carteB11/NethBot3 16,87 → 19,85 : un bloc de son abri posé contre le four de NethBot2 (72,85,1) en ouvre la fenêtre. Trois minutes
// aveugle : vivres, plastron et lingots ramassés sans qu'il les voie, à 0,7 PV.
test('fenêtre que personne n a demandée : refermée au bout d une seconde, même terré ; celle d une fonte ou d un craft reste', async () => {
  const run = async (win, set = () => {}) => {
    const sb = sandbox();
    sb._stillBusy = true;
    sb.bot.currentWindow = win;
    sb.bot.closeWindow = () => { sb.bot.currentWindow = null; };
    set(sb);
    await sb.G('strayWindowGuard')(win);
    assert.ok(sb.t - T0 <= 2000);
    return sb.bot.currentWindow === null ? sb.events.filter((e) => e.type === 'window_closed').map((e) => e.ctx + ' ' + e.win).join() : 'ouverte';
  };
  assert.strictEqual(await run({ type: 'minecraft:furnace' }), 'stray minecraft:furnace');
  assert.strictEqual(await run({ type: 'minecraft:crafting3x3' }), 'stray minecraft:crafting3x3');
  assert.strictEqual(await run({ type: 'minecraft:furnace', takeOutput() {} }), 'ouverte', 'openFurnace : une fonte s en sert');
  assert.strictEqual(await run({ type: 'minecraft:crafting3x3' }, (s) => { s._craftDepth = 1; }), 'ouverte');
  assert.strictEqual(await run({ type: 'minecraft:generic_9x3' }), 'ouverte', 'un coffre : on ne sait pas');
  assert.match(SRC, /bot\.on\('windowOpen', \(w\) => \{ strayWindowGuard\(w\)/);
});

test('surplus : la pièce remise, le fer en trop suit (rien réservé pour la pioche : elle passe après son armure)', async () => {
  const sb = sandbox({ items: [it('iron_boots'), it('raw_iron', 9)], mates: [NEEDY({ missing: ['iron_chestplate', 'iron_boots'], need: 12, worn: 2, armor: 2 })] });
  await sb.G('deliverIronAidSkill')();
  assert.ok(sb.calls.includes('hand:NethBot2:iron_boots') && sb.calls.includes('hand:NethBot2:raw_iron=undefined'), sb.calls.join());
  assert.strictEqual(gifts(sb)[0].extra.raw_iron, 8);
});

/** Receveur au fond, 3 pièces portées, donneur NethBot1 à sa base. */
function receiver(o = {}) {
  const sb = sandbox(Object.assign({ worn: FULL.slice(1), objective: 'iron_armor', players: { NethBot1: {} }, items: [it('stone_pickaxe')] }, o));
  sb.table = claimsOf(sb, { 'rdv:NethBot3:NethBot1': 'NethBot1' });
  sb.worn = FULL.slice(1);
  sb._wornArmor = () => new Set(sb.worn);
  sb.safeWarpHome = async (n, opt) => { sb.calls.push('safe:' + opt.ctx); sb.bot.entity.position = V(40, 70, 40); if (!o.absent) sb.bot.players.NethBot1.entity = { position: V(42, 70, 40) }; return { warped: !o.noHome }; };
  sb.returnToWork = async (w) => { sb.calls.push('return:' + w); return true; };
  return sb;
}

test('receveur : skill de minage coupé (jeton du SKILL seulement), signet, /home safe, pièce, /home work', async () => {
  const sb = receiver();
  const planner = { cancelled: false };
  const skill = { cancelled: false, skillParent: planner };
  planner.skillParent = null;
  sb.taskToken = skill; sb._skillInFlight = 1; sb._curGoal = { name: 'iron_deep', skill: 'branchMine' };
  sb.G('rdvReceiverTick')();
  assert.deepStrictEqual([skill.cancelled, planner.cancelled, sb.G('_rdvPreempted')], [true, false, 'iron_deep']);
  sb._skillInFlight = 0; sb._curGoal = null;
  schedule(sb, [[3000, () => { sb.worn = FULL; delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  const seq = sb.calls.filter((c) => c !== 'beat');
  assert.deepStrictEqual(seq, ['claim:rdvok:NethBot3', 'bookmark:work', 'claim:rdvok:NethBot3', 'safe:rdv', 'release:rdvok:NethBot3', 'return:rdv'], 'il répond dès la coupe');
  const end = rdv(sb, 'receiver').find((e) => e.phase === 'end');
  assert.deepStrictEqual([end.why, end.gained, sb.G('_rdvBusy'), sb._caveTripBusy], ['done', 1, false, false]);
});

// carteC13 20.64 : le plastron attendait à la base, NethBot1 restait devant un four qui ne s'ouvrait pas (« busy », 59 s de retard).
test('receveur debout devant son four (forge entre deux buts) : pas occupé, il y va ; un craft ou une fenêtre ouverte se finit', () => {
  const at = (o) => {
    const sb = receiver();
    const planner = { cancelled: false, skillParent: null };
    const forge = { cancelled: false, skillParent: planner };
    Object.assign(sb, { taskToken: forge, _skillInFlight: 1, _curGoal: null, _armorBusy: true, _forgeWait: true, stopMotion: () => sb.calls.push('stop') }, o);
    sb.G('_rdvGoalRuns = 1');
    if (o && o.win) sb.bot.currentWindow = { type: 'minecraft:furnace' };
    sb.G('rdvReceiverTick')();
    return [forge.cancelled, planner.cancelled, rdv(sb, 'receiver').map((e) => e.phase + ':' + (e.why || e.skill)).join(), sb.calls.includes('claim:rdvok:NethBot3')];
  };
  assert.deepStrictEqual(at(), [true, false, 'cut:forge', true]);
  assert.deepStrictEqual(at({ _forgeWait: false }), [false, false, 'not_now:busy', false]);
  assert.deepStrictEqual(at({ _craftDepth: 1 }), [false, false, 'not_now:busy', false]);
  assert.deepStrictEqual(at({ win: true }), [false, false, 'not_now:busy', false]);
});

// carteD6/NethBot1 8,02 : ses huit derniers fers dans trois fours, 30 s à attendre ; coupé pour un plastron reçu 80 s plus tard.
test('receveur dont les dernières pièces cuisent à côté : il ne vient pas ; four trop long, fer qui manque ou faim : il vient', () => {
  const at = (job, hungry) => {
    const sb = receiver();
    Object.assign(sb, { taskToken: { cancelled: false, skillParent: { cancelled: false, skillParent: null } }, _skillInFlight: 1, _curGoal: null, _armorBusy: true, _forgeWait: true,
      _furnaceJob: job && Object.assign({ pos: { x: 0, y: 0, z: 0 } }, job), furnaceJobNear: () => true });
    if (hungry) sb.G('_sos = { at: 0, level: 1 }');
    sb.G('rdvReceiverTick')();
    return rdv(sb, 'receiver').map((e) => e.phase + ':' + (e.why || e.skill)).join();
  };
  assert.strictEqual(at({ count: 8, readyAt: T0 + 30000 }), 'not_now:own_iron');
  assert.strictEqual(at({ count: 8, readyAt: T0 + 80000 }), 'cut:forge');
  assert.strictEqual(at({ count: 4, readyAt: T0 + 30000 }), 'cut:forge');
  assert.strictEqual(at({ count: 8, readyAt: T0 + 30000 }, true), 'cut:forge');
  assert.strictEqual(at(null), 'cut:forge');
});

// dixu3/NethBot2 7,42 → 8,0 : NethBot1 l'attendait à sa base avec le plastron, sa dernière pièce ; refusé quatre fois pour 30 s de fonte.
test('sa dernière pièce l attend à sa base, donneur sur place : il y va ; donneur ailleurs, mains vides ou une pièce sur deux : ses fours', () => {
  const at = ({ left = 30000, count = 8, worn = FULL.slice(1), items = [], ...beat } = {}) => {
    const sb = receiver({ items: [it('stone_pickaxe'), ...items], mates: [{ name: 'NethBot1', role: 'worker', at: T0 - 3000, x: 42, y: 70, z: 40, armor: 4, worn: 4, missing: [],
      aidTo: 'NethBot3', aidPieces: ['iron_helmet'], aidHeld: true, ...beat }] });
    sb.worn = worn;
    Object.assign(sb, { taskToken: { cancelled: false, skillParent: { cancelled: false, skillParent: null } }, _skillInFlight: 1, _curGoal: null, _armorBusy: true, _forgeWait: true,
      _furnaceJob: { pos: { x: 0, y: 0, z: 0 }, count, readyAt: T0 + left }, furnaceJobNear: () => true });
    sb.G('rdvReceiverTick')();
    return rdv(sb, 'receiver').map((e) => e.phase + ':' + (e.why || e.skill)).join();
  };
  assert.strictEqual(at(), 'cut:forge');
  assert.strictEqual(at({ left: 5000 }), 'not_now:own_iron', 'ses fours finissent avant');
  assert.strictEqual(at({ x: 77, z: 120 }), 'not_now:own_iron', 'il n est pas encore à ma base');
  assert.strictEqual(at({ at: T0 - 90000 }), 'not_now:own_iron', 'battement trop vieux : on ne sait pas');
  assert.strictEqual(at({ aidHeld: false }), 'not_now:own_iron');
  assert.strictEqual(at({ aidTo: 'NethBot2' }), 'not_now:own_iron');
  assert.strictEqual(at({ worn: FULL.slice(2), count: 13 }), 'not_now:own_iron', 'l autre pièce cuit ici : il devrait revenir');
  assert.strictEqual(at({ worn: FULL.slice(2), items: [it('iron_chestplate')] }), 'cut:forge', 'le plastron est déjà dans son sac');
  assert.strictEqual(at({ worn: FULL.slice(2), count: 13, aidPieces: ['iron_helmet', 'iron_chestplate'] }), 'cut:forge');
});

test('le donneur qui appelle publie aussitôt où il est : son battement de 60 s le disait encore à la mine', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  claimsOf(sb, {});
  sb.gotoWithTimeout = atBaseOnly(sb);
  schedule(sb, [[4000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  await sb.G('deliverIronAidSkill')();
  const k = sb.calls.indexOf('claim:rdv:NethBot2:NethBot3');
  assert.ok(k > 0 && sb.calls[k + 1] === 'beat', sb.calls.join());
});

test('receveur nu à la base, un squelette en vue et pas de donneur : il repart tout de suite, et répond au rappel suivant', async () => {
  const sb = receiver({ absent: true });
  sb.foes = [{ name: 'skeleton', dist: 14, ent: {} }];
  sb.G('_rdvPending = { at: Date.now(), cut: true }');
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  const end = rdv(sb, 'receiver').find((e) => e.phase === 'end');
  assert.deepStrictEqual([end.why, end.took_ms <= 2500], ['danger', true]);
  assert.strictEqual(sb.G('rdvOffers')().length, 0);
  sb.t += 10500;
  assert.deepStrictEqual([...sb.G('rdvOffers')()], ['NethBot1'], 'le donneur a eu le temps de nettoyer');
});

test('receveur : donneur absent (mort en route) → reparti en ~8 s, et cet appel ne le reprend plus', async () => {
  const sb = receiver({ absent: true });
  sb.G('rdvReceiverTick')();
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(rdv(sb, 'receiver').find((e) => e.phase === 'end').why, 'alone');
  assert.ok(sb.calls.includes('return:rdv') && sb.t - T0 <= 9000);
  sb.calls.length = 0;
  sb.G('rdvReceiverTick')();
  assert.ok(!sb.calls.some((c) => c.startsWith('safe')));
});

// carteD11 8,58 → 9,34 : le casque de NethBot1 à un bloc de NethBot2, 52 s debout. Un secouriste resté à 75 blocs tenait `iron:NethBot2`.
test('secouriste à pied : il n arrête pas les donneurs de pièces, et ne laisse aucune réservation derrière lui', async () => {
  const sb = feeder({ him: { x: 130, y: 70, z: 90, safe: null }, night: false, items: [it('stone_pickaxe'), it('iron_sword'), it('cooked_beef', 5)] });
  sb.bot.entity.position = V(100, 70, 90);
  let n = 0;
  sb.gotoWithTimeout = async (b, g, ms, stop) => {              // il passe à dix blocs de moi, puis repart après ses moutons
    sb.t += 3000; n += 1;
    b.players.NethBot1.entity = n === 1 ? { position: V(110, 70, 90) } : null;
    stop(); sb.t += ms;
  };
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.strictEqual(feeds(sb, 'done')[0].ok, false);
  assert.ok(!sb.calls.includes('claim:iron:NethBot1'), sb.calls.join());
  assert.deepStrictEqual(Object.keys(sb.table).filter((k) => sb.table[k] === 'NethBot3'), []);
});

test('un donneur de pièces dépassé par son receveur rend son tour : un autre, sur place, peut donner', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 130, y: 70, z: 20 })], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.bot.entity.position = V(100, 70, 20);
  const seen = [];
  sb.gotoWithTimeout = async (b, g, ms, stop) => {
    for (const x of [110, 140]) { sb.t += 3000; b.players.NethBot2.entity = { position: V(x, 70, 20) }; stop(); seen.push(table['iron:NethBot2'] || null); }
    sb.t += ms;
  };
  await sb.G('walkToMate')('NethBot2', { cancelled: false }, 1, 60000);
  assert.deepStrictEqual(seen.slice(0, 2), ['NethBot3', null]);
});

test('le donneur prend son tour dès que l autre répond, et lance dans la demi-seconde où il apparaît', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = atBaseOnly(sb);
  let handAt = null;
  let before = null;
  sb.handOffPieces = async (to, p) => { handAt = sb.t; return { given: p.length, by: 'collected' }; };
  const seenAt = 10600;
  schedule(sb, [[4000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }],
    [seenAt, () => { before = table['iron:NethBot2']; sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.strictEqual(before, 'NethBot3', 'mon tour est pris avant qu il arrive');
  assert.ok(handAt - T0 - seenAt <= 500, `${handAt - T0 - seenAt} ms`);
  assert.deepStrictEqual(Object.keys(table).filter((k) => table[k] === 'NethBot3'), []);
});

test('il a répondu sans venir : mon tour est rendu avec l appel', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = atBaseOnly(sb);
  sb.bot.entity.position = V(50, 70, 46);
  schedule(sb, [[3000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }]]);
  await sb.G('meetAtBase')('NethBot2', { viaHome: false }, { x: 46, y: 70, z: 46 }, { cancelled: false }, 1);
  assert.strictEqual(rdv(sb, 'donor').find((e) => e.phase === 'missed').why, 'no_show');
  assert.deepStrictEqual(Object.keys(table).filter((k) => table[k] === 'NethBot3'), []);
});

test('receveur arrivé : prêt à recevoir au premier tour, sans attendre celui de 2 s', async () => {
  const sb = receiver();
  sb.table['iron:NethBot3'] = 'NethBot1';
  let at = null;
  sb.receiveGiftFrom = async (d) => { if (at == null) at = [d, sb.t - T0]; sb._giftRecvBusy = true; };
  schedule(sb, [[3000, () => { sb.worn = FULL; sb._giftRecvBusy = false; delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  sb.G('_rdvPending = { at: Date.now(), cut: true }');
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  assert.deepStrictEqual(at, ['NethBot1', 0]);
});

// Même partie : 3 PV, empoisonné, à un bloc de NethBot1 en fer complet ; `reflex flee` à 8,603, 16 blocs plus loin avant le lancer.
test('blessé à côté d un équipier en armure complète pendant une remise : il ne fuit pas, sauf creeper ou tireur', () => {
  const at = (o = {}) => {
    const sb = receiver({ mates: [{ name: 'NethBot1', at: T0, armor: 4, worn: o.worn == null ? 4 : o.worn }] });
    sb.bot.entity.position = V(40, 70, 40);
    sb.bot.players.NethBot1.entity = { position: V(40 + (o.dist || 2), 70, 40) };
    sb.foes = o.foes || [{ name: 'zombie', dist: 9, ent: {} }];
    if (o.idle !== true) sb.G('_rdvBusy = true');
    return sb.G('mateGuardNow')();
  };
  assert.strictEqual(at(), true);
  assert.strictEqual(at({ foes: [] }), true);
  for (const name of ['creeper', 'skeleton', 'witch']) assert.strictEqual(at({ foes: [{ name, dist: 12, ent: {} }] }), false, name);
  assert.strictEqual(at({ dist: 9 }), false, 'trop loin pour me couvrir');
  assert.strictEqual(at({ worn: 3 }), false);
  assert.strictEqual(at({ idle: true }), false, 'hors remise, les réflexes restent les mêmes');
});

test('chassé de la base par une fuite, son donneur toujours là : il revient à la base, pas au chantier', async () => {
  const sb = receiver();
  schedule(sb, [[1000, () => { sb.bot.entity.position = V(40, 70, 70); }], [20000, () => { sb.worn = FULL; delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x + ',' + g.z); b.entity.position = V(g.x, g.y, g.z); };
  sb.G('_rdvPending = { at: Date.now(), cut: true }');
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  const end = rdv(sb, 'receiver').find((e) => e.phase === 'end');
  assert.deepStrictEqual([end.why, end.gained, sb.calls.indexOf('walk:40,40') > 0], ['done', 1, true], sb.calls.join());
  // Il n'y arrive pas : il reste de ce côté, le donneur l'appelle encore.
  const far = receiver();
  schedule(far, [[1000, () => { far.bot.entity.position = V(40, 70, 70); }]]);
  far.gotoWithTimeout = async (b, g, ms) => { far.t += ms; };
  far.G('_rdvPending = { at: Date.now(), cut: true }');
  await far.G('rdvReceiveStep')(1);
  assert.ok(!far.calls.includes('return:rdv'), far.calls.join());
  assert.strictEqual(far.events.find((e) => e.type === 'work_return_held').why, 'donor');
});

test('receveur nu, de nuit : il ne traverse pas 30 blocs pour une pièce au sol ; habillé, de jour ou à deux pas, il y va', async () => {
  const left = { to: 'NethBot3', pieces: ['iron_helmet'], x: 70, y: 70, z: 44, at: T0 - 10000 };
  const go = (o, l = {}) => { const sb = receiver({ mates: [{ name: 'NethBot1', at: T0, left: { ...left, ...l } }], ...o }); delete sb.table['rdv:NethBot3:NethBot1']; const g = sb.G('giftLeftNow')(); return g && g.via; };
  assert.deepStrictEqual([go({}), go({ bareNight: true }), go({ bareNight: true }, { x: 46 }), go({ bareNight: true }, { y: 20, x: 158, z: 22 })], ['home', null, 'home', 'walk']);
});

// carteC11/NethBot1 16,87 → 18,49 : signet refusé (il venait de mourir là), 24 appels abandonnés d'affilée, son minage coupé toutes les 2 s.
test('receveur : signet de retour refusé → il vient quand même, et /back le ramène d où il est parti', async () => {
  const sb = receiver();
  sb.homewarp.bookmark = () => { sb.calls.push('refused'); return false; };
  sb.awaitWarp = async () => ({ warped: true });
  sb.bot.chat = (m) => { sb.calls.push(m); if (m === '/back') sb.bot.entity.position = V(158, 20, 21); };
  schedule(sb, [[3000, () => { sb.worn = FULL; delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  sb.G('_rdvPending = { at: Date.now(), cut: true }');
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  assert.deepStrictEqual(sb.calls.filter((c) => c !== 'beat'), ['refused', 'claim:rdvok:NethBot3', 'safe:rdv', 'release:rdvok:NethBot3', '/back']);
  assert.strictEqual(rdv(sb, 'receiver').find((e) => e.phase === 'end').gained, 1);
  const back = sb.events.find((e) => e.type === 'work_return');
  assert.deepStrictEqual([back.why, back.warped, back.via, back.off], ['rdv', true, 'back', 1]);
});

test('receveur : une erreur en route ne le fait pas repartir toutes les 2 s pour le même appel', async () => {
  const sb = receiver();
  sb.swallow = () => {};
  sb.safeWarpHome = async () => { throw new Error('coupure'); };
  sb.G('_rdvPending = { at: Date.now(), cut: true }');
  await sb.G('rdvReceiveStep')(1);
  assert.strictEqual(rdv(sb, 'receiver').find((e) => e.phase === 'end').why, 'error');
  assert.deepStrictEqual([...sb.G('rdvOffers')()], []);
});

test('receveur : la pièce au sol à ma base, signet refusé → il y va aussi, /back le ramène', async () => {
  const left = { to: 'NethBot3', pieces: ['iron_helmet'], x: 44, y: 70, z: 44, at: T0 - 10000 };
  const sb = receiver({ mates: [{ name: 'NethBot1', at: T0, left }] });
  delete sb.table['rdv:NethBot3:NethBot1'];
  sb.homewarp.bookmark = () => false;
  sb.awaitWarp = async () => ({ warped: true });
  sb._sweepDeathLoot = async () => { sb.worn = FULL; return 'done'; };
  assert.strictEqual(await sb.G('giftLeftStep')(1), true);
  assert.deepStrictEqual(sb.calls.filter((c) => c !== 'beat'), ['safe:rdv', 'walk', 'armor', '/back']);
  assert.strictEqual(sb.events.find((x) => x.type === 'gift_left_fetch' && x.phase === 'end').gained, 1);
});

test('receveur : /home refusé, mort à la base, combat, abri, craft, donneur déconnecté → jamais bloqué', async () => {
  const no = receiver({ noHome: true });
  no.G('rdvReceiverTick')();
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
  assert.ok(!no.calls.some((c) => c.startsWith('return')) && no.G('_rdvBusy') === false);
  assert.strictEqual(no.G('rdvSafeNow')(), null, 'ma base n est plus proposée');

  const dead = receiver();
  dead.lifeStale = (g) => g !== dead._lifeGen;
  schedule(dead, [[2000, () => { dead._lifeGen = 2; }]]);
  dead.G('rdvReceiverTick')();
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(rdv(dead, 'receiver').find((e) => e.phase === 'end').why, 'died');
  assert.ok(!dead.calls.some((c) => c.startsWith('return')) && dead.G('_rdvBusy') === false);

  for (const set of [(s) => { s._seenThreatDist = () => 5; }, (s) => { s._craftDepth = 1; },
    (s) => { s._deathDebtBusy = true; }, (s) => { s._foodTripBusy = true; }, (s) => { delete s.bot.players.NethBot1; }]) {
    const sb = receiver();
    set(sb);
    sb.G('rdvReceiverTick')();
    await Promise.resolve();
    assert.ok(!sb.calls.some((c) => c.startsWith('safe') || c.startsWith('claim')));
  }
});

// carteE30/NethBot3 : parti vers ses fours à 114 blocs, ses deux équipiers l appelant à la base (quatre appels sans réponse).
test('receveur : appelé en route vers un four lointain → trajet coupé, « j arrive » ; près du four, il finit d abord', () => {
  const trip = (dist, busy = true) => {
    const sb = receiver();
    const planner = { cancelled: false };
    const tok = { cancelled: false, skillParent: planner };
    sb.taskToken = tok; sb._rdvGoalRuns = 0; sb.G('_rdvGoalRuns = 1'); sb.G(`_tripBusy = ${busy}`);
    sb._furnaceJob = { pos: { x: 0, y: 66, z: 0 }, count: 10 };
    sb._distToJob = () => dist;
    sb.G('rdvReceiverTick')();
    const cut = sb.events.filter((e) => e.type === 'rdv' && e.phase === 'cut');
    return { sb, tok, planner, cut };
  };
  const far = trip(100);
  assert.deepStrictEqual([far.tok.cancelled, far.planner.cancelled, far.cut.length, far.cut[0].skill], [true, false, 1, 'furnace_trip']);
  assert.ok(far.sb.calls.includes('claim:rdvok:NethBot3'), far.sb.calls.join());
  assert.strictEqual(far.sb.G('_rdvPreempted'), null, 'aucun but coupé : le prochain garde son résultat');
  far.sb.G('rdvReceiverTick')();
  assert.strictEqual(far.sb.events.filter((e) => e.phase === 'cut').length, 1, 'coupé une seule fois');
  const near = trip(10);
  assert.deepStrictEqual([near.tok.cancelled, near.cut.length, near.sb.G('_rdvPending') !== null], [false, 0, true]);
  const none = trip(100, false);
  assert.deepStrictEqual([none.tok.cancelled, none.cut.length, none.sb.calls.some((c) => c.startsWith('claim:'))], [false, 0, false]);
});

test('receveur : planner entre deux buts → le minuteur ne part pas tout seul, le planner prendra le relais', () => {
  const sb = receiver();
  sb.G('_rdvGoalRuns = 1');
  sb.G('rdvReceiverTick')();
  assert.ok(!sb.calls.some((c) => c.startsWith('safe')) && sb.G('_rdvPending') !== null);
});

test('DEUX vrais blocs face à face, claims et présence partagés : appel → réponse → rencontre → remise → chacun repart', async () => {
  const clock = { t: T0 };
  const table = {};
  const d = sandbox({ items: [it('iron_helmet')], mates: [] });
  const r = receiver({ worn: FULL.slice(1) });
  d.bot.username = 'NethBot1';
  const same = (sb) => { claimsOf(sb, table); sb.Date.now = () => clock.t; };
  same(d); same(r);
  r.bot.entity.position = V(152, 15, 73);
  const beat = () => { const m = r.G('ironAidBeat')({}); return Object.assign(DEEP({ name: 'NethBot3', missing: ['iron_helmet'], need: 5, at: clock.t }), { ...m }); };
  d.presence.list = () => [beat()];
  assert.deepStrictEqual({ ...beat().safe }, { x: 40, y: 70, z: 40 });
  const sync = () => {
    const near = Math.hypot(d.bot.entity.position.x - r.bot.entity.position.x, d.bot.entity.position.z - r.bot.entity.position.z) < 48;
    d.bot.players = { NethBot3: near ? { entity: r.bot.entity } : {} };
    r.bot.players = { NethBot1: near ? { entity: d.bot.entity } : {} };
  };
  sync();
  r.safeWarpHome = async () => { r.calls.push('safe'); r.bot.entity.position = V(40, 70, 40); sync(); return { warped: true }; };
  r.returnToWork = async () => { r.calls.push('return'); r.bot.entity.position = V(152, 15, 73); sync(); return true; };
  d.gotoWithTimeout = async (b, g) => { b.entity.position = V(g.x + 1, g.y, g.z); sync(); };
  d.handOffPieces = async () => { assert.strictEqual(table['iron:NethBot3'], 'NethBot1'); r.worn = FULL; d.items.length = 0; return { given: 1, by: 'collected' }; };
  // Temps partagé : chaque sleep avance l'horloge et laisse l'autre bot jouer (minuteur de 2 s du receveur).
  const nap = async (ms) => { clock.t += ms / 2; sync(); r.G('rdvReceiverTick')(); await new Promise((ok) => setImmediate(ok)); };
  d.sleep = nap;
  r.sleep = async (ms) => { clock.t += ms / 2; await new Promise((ok) => setImmediate(ok)); };
  assert.ok((await d.G('deliverIronAidSkill')()).ok);
  for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(gifts(d)[0].via, 'rdv');
  assert.deepStrictEqual(r.calls.filter((c) => c === 'safe' || c === 'return'), ['safe', 'return']);
  assert.ok(d.calls.includes('return'));
  assert.deepStrictEqual(Object.keys(table), [], 'aucune réservation oubliée');
});

test('retardataire : le plastron arrive → il forge d abord le casque ; plus que lui → il le forge aussi', () => {
  const mates = [{ name: 'NethBot1', at: T0, aidTo: 'NethBot3', aidPieces: ['iron_chestplate'] }];
  const sb = sandbox({ worn: ['iron_boots', 'iron_leggings'], mates });
  assert.deepStrictEqual([...sb.G('incomingLeave')(['iron_boots', 'iron_leggings'])], ['iron_chestplate']);
  assert.deepStrictEqual([...sb.G('incomingLeave')(['iron_boots', 'iron_leggings', 'iron_helmet'])], []);
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'aid_incoming').length, 1);
});

test('index.js : le receveur part AVANT le but suivant et après un skill coupé ; la nuit ne l abrite pas au rendez-vous', () => {
  assert.match(SRC, /await rdvReceiveStep\(_gen\)\) return[^\n]*held: 'rdv'/);
  assert.match(SRC, /_rdvPreempted === g\.name/);
  assert.match(SRC, /typeof _rdvBusy !== 'undefined' && _rdvBusy\) return true/);
  assert.match(SRC, /nextArmorCost\(\{ inv, worn: worn\.concat\(leave\) \}\)/);
});

// ─── ÉQUIPIER COINCÉ (23/12, rdvp1/NethBot3 : 0,99 PV, faim 16, poche vide, muré à y 45) ───────────
test('secours : il ne peut pas venir → droit vers lui, sans passer par la base ; à manger PUIS la pièce, au même endroit', async () => {
  const sb = sandbox({ items: [it('iron_helmet'), it('cooked_beef', 3)], tunnels: true, stuck: true, players: { NethBot2: {} },
    mates: [DEEP({ x: 170, y: 20, z: 30, missing: ['iron_helmet'], pinned: 'hurt', foodWant: 18, foodAt: T0 - 1000 })] });
  sb.bot.food = 20;
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(!sb.events.some((e) => e.type === 'rdv'), 'aucune attente à la base');
  assert.ok(sb.calls.includes('tunnel'), 'les derniers blocs se creusent');
  const hands = sb.calls.filter((c) => c.startsWith('hand:'));
  assert.ok(hands[0].startsWith('hand:NethBot2:cooked_beef') && hands[1] === 'hand:NethBot2:iron_helmet', hands.join());
  assert.ok(sb.calls.includes('release:food:NethBot2'));
});

test('secours : rien à lui donner → une bête à deux pas au départ, sinon la pièce seule', async () => {
  const sb = sandbox({ items: [it('iron_helmet')], mates: [NEEDY({ missing: ['iron_helmet'], foodWant: 18, foodAt: T0 - 1000 })] });
  sb.bot.food = 20;
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(sb.calls.includes('graze') && !sb.calls.some((c) => c.includes('claim:food')));
});

test('battement : 0,99 PV → « je ne peux pas venir » ; et la nuit dans son trou aussi', () => {
  const sb = sandbox();
  sb.bot.health = 0.99;
  assert.strictEqual(sb.G('ironAidBeat')({}).pinned, 'hurt');
  sb.bot.health = 20; sb._nightHold = 1;
  assert.strictEqual(sb.G('ironAidBeat')({}).pinned, 'sealed');
});

// 23/12, carteB1 27.7 et carteB5 28.1 : le trajet, puis « rien à lancer ».
test('la pièce a quitté le sac avant le départ : on ne part pas, le plan est refait, et ce n est pas un échec', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')] });
  sb.rebuildPickHere = async () => { sb.items.length = 0; return true; };      // enfilée, triée, volée : peu importe
  const r = await sb.G('deliverIronAidSkill')();
  assert.deepStrictEqual([r.ok, r.reason], [false, 'iron_aid:piece_missing']);
  assert.ok(!sb.calls.includes('walk') && !sb.calls.includes('safe') && !gifts(sb).length, sb.calls.join());
  assert.deepStrictEqual([...sb.events.find((e) => e.type === 'aid_piece_missing').pieces], ['iron_chestplate']);
  assert.ok(sb.t - T0 < 3000);
});

test('rendez-vous sans appel (monstres à la base) : 15 s et la vraie cause ; il se blesse pendant l attente → `pinned`', async () => {
  const mk = (o) => { const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } }); claimsOf(sb, {});
    sb.gotoWithTimeout = async (b, g, ms) => { if (g.x === 46) b.entity.position = V(46, 70, 46); else sb.t += ms; }; return Object.assign(sb, o); };
  const loud = mk({ foes: [{ name: 'creeper', dist: 6, ent: {} }] });
  await loud.G('deliverIronAidSkill')();
  const m = rdv(loud, 'donor').find((e) => e.phase === 'missed');
  assert.deepStrictEqual([m.why, m.took_ms <= 17000], ['not_calm', true]);
  const hurt = mk({});
  schedule(hurt, [[3000, () => { hurt.mates[0].pinned = 'hurt'; }]]);
  await hurt.G('deliverIronAidSkill')();
  const h = rdv(hurt, 'donor').find((e) => e.phase === 'missed');
  assert.deepStrictEqual([h.why, h.took_ms <= 20000], ['pinned', true]);
});

test('trou d une case : paroi ouverte puis 3 blocs de recul creusés AVANT le jet (rdvp1 : 4 jets repris par le donneur)', async () => {
  const open = new Set(['0,45,0', '0,46,0', '2,45,0', '2,46,0']);
  const sb = sandbox();
  Object.assign(sb, { vec3Lib: V, bestToolFor: () => ({ name: 'iron_pickaxe' }), withTimeout: (p) => p, retreatCell: require('./handoff').retreatCell,
    canSeeEntityNow: () => open.has('1,46,0') });
  sb.bot.blockAt = (p) => { const k = [p.x, p.y, p.z].map(Math.floor).join(); return { name: open.has(k) ? 'air' : 'stone', boundingBox: open.has(k) ? 'empty' : 'block', key: k }; };
  sb.bot.equip = async () => {}; sb.bot.stopDigging = () => {};
  sb.bot.dig = async (b) => { open.add(b.key); };
  sb.bot.entity.position = V(0.5, 45, 0.5);
  sb.bot.players.NethBot2 = { entity: { position: V(2.5, 45, 0.5) } };
  await sb.G('clearHandoffSpot')('NethBot2');
  assert.deepStrictEqual(sb.events.map((e) => e.type), ['rescue_open', 'rescue_room']);
  sb.events.length = 0;
  await sb.G('clearHandoffSpot')('NethBot2');
  assert.strictEqual(sb.events.length, 0, 'la place est faite : on ne creuse plus');
  open.delete('1,46,0'); sb._nearestThreatDist = () => 4;
  assert.strictEqual(await sb.G('openToMate')('NethBot2'), false, 'un monstre à côté : on n ouvre pas');
});

test('rdvp1/NethBot1 44,08 : mort ici il y a 40 s, cinq monstres → ni retour tout droit, ni longue attente ; partis → on livre', async () => {
  const mk = (o = {}) => { const sb = sandbox({ items: [it('iron_leggings')], heals: true, mates: [NEEDY({ x: 160, y: 20, z: 24, missing: ['iron_leggings'], ...o })], players: { NethBot2: {} } });
    claimsOf(sb, {}); sb.threats = [1, 2, 3, 4, 5].map((i) => ({ x: 158 + i, y: 20, z: 22 })); sb.G('_aidDeath = { x: 160, y: 20, z: 22, at: Date.now() - 40000 }'); sb.bot.health = 12; return sb; };
  const sb = mk();
  const r = await sb.G('deliverIronAidSkill')();
  assert.deepStrictEqual([r.ok, r.wait, !!gifts(sb).length], [false, true, false]);
  assert.ok(sb.calls.includes('safe') && sb.calls.includes('recover') && !sb.calls.includes('walk'), sb.calls.join());
  assert.strictEqual(sb.G('ironAidNow')(true), null, 'autre chose pendant 45 s');
  sb.t += 60000; sb.mates[0].at = sb.t; sb.threats = [];
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  const moved = mk({ x: 90 });                                   // il a bougé : rien ne retient la livraison
  assert.ok((await moved.G('deliverIronAidSkill')()).ok);
});

test('même lieu, mais il peut venir : rendez-vous à sa base, ailleurs', async () => {
  const sb = sandbox({ items: [it('iron_leggings')], mates: [NEEDY({ x: 160, y: 20, z: 24, missing: ['iron_leggings'], safe: { x: 46, y: 70, z: 46 } })], players: { NethBot2: {} } });
  claimsOf(sb, {}); sb.threats = [{ x: 160, y: 20, z: 22 }, { x: 161, y: 20, z: 22 }];
  sb.G('_aidDeath = { x: 160, y: 20, z: 22, at: Date.now() - 40000 }');
  sb.gotoWithTimeout = async (b, g) => { b.entity.position = V(g.x, g.y, g.z); };
  schedule(sb, [[4000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
});

// carteC2 38.3, 50.2, 63.6, 66.0 : bases à 110 blocs, « Took to long to decide path to goal! », `base_unreachable`, puis 2 min de marche ratée.
test('base du receveur loin de la mienne : on y va par étapes de 24 blocs', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP({ safe: { x: 150, y: 70, z: 40 } })], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.swallow = () => {};
  sb.gotoWithTimeout = async (b, g) => { sb.t += 3000; const p = b.entity.position; if (Math.hypot(g.x - p.x, g.z - p.z) > 40) throw new Error('Took to long to decide path to goal!'); b.entity.position = V(g.x, 70, g.z); };
  schedule(sb, [[25000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }], [30000, () => { sb.bot.players.NethBot2.entity = { position: V(150, 70, 41) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok, JSON.stringify(sb.events));
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
  assert.ok(!rdv(sb, 'donor').some((e) => e.phase === 'missed'));
});

test('il n a pas pu répondre (combat) : un second appel sur place avant de marcher vers le fond', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x); b.entity.position = V(g.x, g.y, g.z); };
  schedule(sb, [[55000, () => { table['rdvok:NethBot2'] = 'NethBot2'; }], [65000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([gifts(sb)[0].via, rdv(sb, 'donor').map((e) => e.phase).join(), sb.calls.includes('walk:152')], ['rdv', 'call,missed,call', false]);
});

test('escp1 32.5 : sous terre, une marche qui n avance plus et qu on ne peut pas percer change de moyen en 15 s', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP({ x: 100, y: 30, z: 20 })] });   // 59 blocs, plus haut que moi
  sb.gotoWithTimeout = async (b, g, ms, stop) => { for (let t = 0; t < ms; t += 250) { sb.t += 250; if (stop()) return; } };
  assert.strictEqual(await sb.G('walkToMate')('NethBot2', { cancelled: false }, 1), false);
  assert.ok(sb.t - T0 <= 17000, `${sb.t - T0} ms`);
});

test('en vue seulement à travers la roche, à plus de 15 blocs : la base, pas la marche (carteC7 39.3)', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP({ x: 175, y: 5, z: 25 })], players: { NethBot2: { entity: { position: V(175, 5, 25) } } } });
  const table = claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x); b.entity.position = V(g.x, g.y, g.z); };
  schedule(sb, [[3000, () => { table['rdvok:NethBot2'] = 'NethBot2'; sb.bot.players.NethBot2.entity.position = V(46, 70, 47); }]]);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
});

test('receveur muré pour la nuit, ou blessé, loin de sa base : l abri rend la main et il vient ; muré à sa base, il attend', async () => {
  const sb = receiver();
  sb._shelterInFlight = {}; sb._shelterTok = { cancelled: false }; sb._stillBusy = true; sb._nightHold = 1; sb.G('_rdvGoalRuns = 1');
  sb.bot._mcaShelterPending = { mode: 'pit' }; sb.bot.health = 4;
  sb.G('rdvReceiverTick')();
  assert.deepStrictEqual([sb._shelterTok.cancelled, sb.calls.join()], [true, 'claim:rdvok:NethBot3']);
  sb._shelterInFlight = null; sb._shelterTok = null; sb._stillBusy = false;
  schedule(sb, [[3000, () => { sb.worn = FULL; delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  assert.ok(sb.calls.includes('safe:rdv') && sb.bot._mcaShelterPending === null, 'sorti par /home : plus de trou à rouvrir');
  assert.strictEqual(rdv(sb, 'receiver').find((e) => e.phase === 'end').gained, 1);
  const home = receiver();
  home._shelterInFlight = {}; home._shelterTok = { cancelled: false }; home.bot.entity.position = V(44, 68, 41);
  home.G('rdvReceiverTick')();
  assert.deepStrictEqual([home._shelterTok.cancelled, rdv(home, 'receiver')[0].why], [false, 'sheltered']);
  assert.match(SRC.match(/^async function holdForNight\(g\) \{[\s\S]*?^\}$/m)[0], /rdvReceiveStep\(_lifeGen\)/);
});

test('secp1 34.3 : l A* s épuise sur le trajet entier → une étape à 24 blocs, et on arrive ; tout échoue → la raison est dite', async () => {
  const far = () => sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 100, y: 64, z: 40 })] });
  const go = (sb, steps) => { sb.swallow = () => {}; sb.legs = []; sb.gotoWithTimeout = async (b, g) => {
    sb.legs.push(g); sb.t += 5000;
    const stage = g.y === undefined;
    const d = Math.hypot(g.x - b.entity.position.x, g.z - b.entity.position.z);
    if ((stage && steps) || (!stage && d < 30)) { b.entity.position = V(g.x, 64, g.z); if (!stage) b.players.NethBot2 = { entity: { position: V(g.x, 64, g.z) } }; return; }
    throw new Error('Took to long to decide path to goal!');
  }; };
  const sb = far(); go(sb, true);
  await sb.G('deliverIronAidSkill')();
  assert.ok(gifts(sb)[0].ok, JSON.stringify(sb.events));
  const no = far(); go(no, false);
  await no.G('deliverIronAidSkill')();
  const e = no.events.find((x) => x.type === 'aid_walk_stalled');
  assert.ok(e && e.why === 'no_path' && e.dist > 24, JSON.stringify(no.events));
});

// carteE29/NethBot1 → NethBot3 : à sa base au départ, reparti par /home work trois secondes après ; 97 s de poursuite à pied et en tunnel.
/** Donneur loin, receveur à sa base ; `parti` = il se téléporte à 100 blocs dès la première marche, puis répond à l'appel. */
function atBaseTrip(parti) {
  const HIM = (x, at) => DEEP({ x, y: 70, z: 46, at });
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [HIM(46, T0 - 5000)], players: { NethBot2: {} } });
  sb.bot.entity.position = V(150, 70, 40);
  const table = claimsOf(sb, {});
  let gone = false;
  sb.gotoWithTimeout = async (b, g, ms, stop) => {
    sb.calls.push('walk:' + g.x);
    if (parti && !gone) {
      gone = true;
      sb.mates[0] = HIM(146, sb.t);
      for (let t = 0; t < ms; t += 250) { sb.t += 250; if (stop()) return; }
      return;
    }
    b.entity.position = V(g.x, g.y, g.z);
    if (!parti) b.players.NethBot2.entity = { position: V(g.x, g.y, g.z) };
  };
  sb.sleep = async (ms) => { sb.t += ms; if (table['rdv:NethBot2:NethBot3']) { table['rdvok:NethBot2'] = 'NethBot2'; sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; } };
  return sb;
}

test('receveur à sa base qui repart pendant la marche : on s arrête en quelques secondes et on l appelle', async () => {
  const sb = atBaseTrip(true);
  const r = await sb.G('deliverIronAidSkill')();
  assert.ok(r.ok, JSON.stringify([r, sb.events, sb.calls]));
  assert.strictEqual(sb.events.find((e) => e.type === 'aid_trip').why, 'at_base');
  const e = sb.events.find((x) => x.type === 'aid_walk_stalled');
  assert.ok(e && e.why === 'away' && e.took_ms <= 8000, JSON.stringify(e));
  assert.strictEqual(gifts(sb)[0].via, 'rdv');
  assert.strictEqual(sb.calls[sb.calls.indexOf('safe') - 1], 'beat', 'il est prévenu avant mon /home : ' + sb.calls.join());
});

test('receveur à sa base qui y reste : la marche et la remise comme avant', async () => {
  const sb = atBaseTrip(false);
  assert.ok((await sb.G('deliverIronAidSkill')()).ok, JSON.stringify(sb.events));
  assert.deepStrictEqual([gifts(sb)[0].via, rdv(sb, 'donor').length, sb.events.filter((e) => e.type === 'aid_walk_stalled').length], ['safe_walk', 0, 0]);
});

test('receveur blessé qu on rejoint à sa base, reparti pendant la marche : le rendez-vous', async () => {
  const sb = atBaseTrip(true);
  sb.G('_aidTrip = null');
  assert.strictEqual(await sb.G('reachMate')('NethBot2', { cancelled: false }, 1, true), 'rdv');
  assert.strictEqual(sb.events.find((x) => x.type === 'aid_walk_stalled').why, 'away');
});

test('marche « surface » : un receveur qui s éloigne n est pas lâché pour autant', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 60, y: 70, z: 20, safe: { x: 46, y: 70, z: -80 } })], players: { NethBot2: {} } });
  sb.bot.entity.position = V(90, 70, 20);
  claimsOf(sb, {});
  sb.gotoWithTimeout = async (b, g, ms, stop) => { sb.mates[0] = NEEDY({ x: -80, y: 70, z: 20, at: sb.t, safe: { x: 46, y: 70, z: -80 } }); for (let t = 0; t < ms; t += 250) { sb.t += 250; if (stop()) return; } };
  await sb.G('deliverIronAidSkill')();
  assert.strictEqual(sb.events.find((e) => e.type === 'aid_trip').why, 'surface', JSON.stringify(sb.events));
  assert.ok(!sb.events.some((e) => e.type === 'aid_walk_stalled' && e.why === 'away'));
});

// carteE29/NethBot3 7,126 : fini avec NethBot2, `done`, alors que NethBot1 était à 11 blocs, casque en poche, sans appel posé.
test('receveur : un second donneur en vue, sans appel, avec ma pièce → il l attend ; trop loin, pièce déjà portée ou mains vides → il repart', async () => {
  const go = async ({ x = 51, pieces = ['iron_helmet'], held = true } = {}) => {
    const sb = receiver({ players: { NethBot1: {}, NethBot4: { entity: { position: V(x, 70, 40) } } },
      mates: [{ name: 'NethBot4', role: 'worker', at: T0 - 3000, x, y: 70, z: 40, aidTo: 'NethBot3', aidPieces: pieces, aidHeld: held }] });
    sb.worn = FULL.slice(2);
    schedule(sb, [[3000, () => { sb.worn = [...sb.worn, 'iron_chestplate']; delete sb.table['rdv:NethBot3:NethBot1']; }],
      [8000, () => { if (sb.G('_rdvBusy')) sb.worn = FULL; }]]);
    sb.G('_rdvPending = { at: Date.now(), cut: true }');
    await sb.G('rdvReceiveStep')(1);
    const end = rdv(sb, 'receiver').find((e) => e.phase === 'end');
    return [end.why, end.gained];
  };
  assert.deepStrictEqual(await go(), ['done', 2]);
  for (const o of [{ x: 100 }, { pieces: ['iron_leggings'] }, { held: false }]) assert.deepStrictEqual(await go(o), ['done', 1], JSON.stringify(o));
});

test('le donneur part avec une pioche, et la refait avant de percer', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')] });
  await sb.G('deliverIronAidSkill')();
  assert.ok(sb.calls.indexOf('pick') >= 0 && sb.calls.indexOf('pick') < sb.calls.indexOf('safe'), sb.calls.join(' '));
  const st = sandbox({ items: [it('iron_chestplate')], stuck: true, tunnels: true, mates: [NEEDY({ x: 50, y: 64, z: 40 })] });
  await st.G('deliverIronAidSkill')();
  const i = st.calls.indexOf('tunnel');
  assert.ok(i > 0 && st.calls[i - 1] === 'pick', st.calls.join(' '));
  const no = sandbox({ items: [it('iron_chestplate')], noPick: true });
  assert.ok((await no.G('deliverIronAidSkill')()).ok, 'sans de quoi la faire, on livre quand même');
  assert.ok(no.events.some((e) => e.type === 'aid_no_pick'));
});

test('livré, et du fer de montagne en vue de jour : il reste en haut au lieu de redescendre', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], staysUp: true });
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(!sb.calls.includes('return'));
  assert.ok(sb.events.some((e) => e.type === 'work_return_skipped'));
});

// 23/12, carteB5/NethBot2 → NethBot3 : 61 s de marche calée à 49 blocs, 58 s à 25 blocs, don raté.
test('donneur calé loin d un receveur sous terre : il perce au bout de 15 s, et remet la pièce', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], tunnels: true, mates: [NEEDY({ x: 159, y: 30, z: 50 })] });
  sb.bot.entity.position = V(159, 55, 20);
  sb.gotoWithTimeout = async (b, g, ms, stop) => { for (let t = 0; t < ms; t += 250) { sb.t += 250; if (stop()) return; } };
  assert.strictEqual(await sb.G('walkToMate')('NethBot2', { cancelled: false }, 1), true);
  assert.ok(sb.t - T0 < 20000, `${sb.t - T0} ms`);
  assert.deepStrictEqual(sb.events.filter((e) => /^aid_/.test(e.type)).map((e) => e.type), ['aid_tunnel']);
});

test('percée ratée : la marche ne s éternise pas, une seule percée', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [NEEDY({ x: 159, y: 30, z: 50 })] });
  sb.bot.entity.position = V(159, 55, 20);
  sb.gotoWithTimeout = async (b, g, ms, stop) => { for (let t = 0; t < ms; t += 250) { sb.t += 250; if (stop()) return; } };
  assert.strictEqual(await sb.G('walkToMate')('NethBot2', { cancelled: false }, 1), false);
  assert.ok(sb.t - T0 <= 32000, `${sb.t - T0} ms`);
  assert.strictEqual(sb.calls.filter((c) => c === 'tunnel').length, 1);
});

test('receveur : un monstre derrière la roche ou une vieille cible ne vaut pas « combat » ; un duel ou un tireur en vue, si', () => {
  const gate = (set) => { const sb = receiver(); sb._skillInFlight = 1; sb._curGoal = { name: 'iron_cave', skill: 'caveIron' }; sb.taskToken = { cancelled: false, skillParent: { cancelled: false } };
    set(sb); sb.G('rdvReceiverTick')(); return (rdv(sb, 'receiver')[0] || {}).phase; };
  assert.strictEqual(gate((s) => { s._nearestThreatDist = () => 4; s.bot.pvp = { target: { name: 'zombie' } }; }), 'cut');
  assert.strictEqual(gate((s) => { s.duelActive = () => true; }), 'not_now');
  assert.strictEqual(gate((s) => { s._seenThreatDist = () => 6; }), 'not_now');
  assert.strictEqual(gate((s) => { s.bot.pvp = { target: { name: 'skeleton' } }; s.canSeeEntityNow = () => true; }), 'not_now');
});

test('_seenThreatDist : seuls les monstres en vue ou collés comptent', () => {
  const sb = { Object, Math, isThreatHostile: (e) => e.name !== 'cow', canSeeEntityNow: (e) => !!e.seen,
    bot: { entity: { position: V(0, 30, 0) }, entities: { 1: { name: 'zombie', position: V(5, 30, 0) }, 2: { name: 'zombie', seen: true, position: V(9, 30, 0) }, 3: { name: 'cow', seen: true, position: V(1, 30, 0) } } } };
  vm.createContext(sb);
  vm.runInContext(SRC.match(/^function _seenThreatDist\(\) \{[\s\S]*?^\}$/m)[0], sb);
  assert.strictEqual(vm.runInContext('_seenThreatDist()', sb), 9);
  sb.bot.entities[4] = { name: 'zombie', position: V(2, 30, 0) };
  assert.strictEqual(vm.runInContext('_seenThreatDist()', sb), 2);
  sb.bot.entities = {};
  assert.strictEqual(vm.runInContext('_seenThreatDist()', sb), null);
});

// ─── TROUSSE DE SECOURS (23/12, rescueKit.js) ───────────────────────────────────────────────────
// carteC10 18,49 : NethBot2 en surface, sans rien ; NethBot1 mine à y -16, son /home est à 20 blocs de lui.
const SPARE = () => [it('stone_pickaxe'), it('stone_pickaxe'), it('stone_pickaxe'), it('wooden_sword'), it('stone_sword'), it('stick', 14), it('oak_log', 10),
  it('cobblestone', 64), it('cobblestone', 40), it('crafting_table')];
function kitDonor(o = {}) {
  const sb = sandbox(Object.assign({ items: SPARE(), mates: [NEEDY({ x: 60, y: 67, z: 44, armor: 0, worn: 0, missing: FULL, need: 24, noPick: T0 - 9000 })] }, o));
  sb.table = claimsOf(sb, Object.assign({}, o.table));
  sb.bot.entity.position = V(100, -16, 90);
  sb.bot.food = 18;
  sb.handOffPieces = async (to, p, c, x) => { sb.calls.push('hand'); sb.given = JSON.parse(JSON.stringify({ to, p, c, x: x || null })); return o.lost ? { given: 0, reason: 'unconfirmed' } : { given: p.length, by: 'collected', extra: x || null }; };
  sb.planner = { cancelled: false, skillParent: null };
  sb.skill = { cancelled: false, skillParent: sb.planner };
  sb.work = (name, skill) => { sb.taskToken = sb.skill; sb._skillInFlight = 1; sb._curGoal = { name, skill, at: sb.t }; };
  sb.idle = () => { sb.taskToken = sb.planner; sb._skillInFlight = 0; sb._curGoal = null; };
  return sb;
}
const kits = (sb, phase) => sb.events.filter((e) => e.type === 'kit_gift' && (!phase || e.phase === phase));

test('équipier sans pioche : le mineur lâche sa galerie, lui porte la trousse par la base, et rentre ; une seule fois', async () => {
  const sb = kitDonor();
  sb.work('iron_deep', 'branchMine');
  sb.G('ironAidReceiveTick')();
  assert.deepStrictEqual([sb.skill.cancelled, sb.planner.cancelled, kits(sb, 'cut').length, sb.table['kit:NethBot2']], [true, false, 1, 'NethBot3']);
  sb.idle();
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
  assert.deepStrictEqual(sb.given, { to: 'NethBot2', p: ['stone_pickaxe'], c: { stone_pickaxe: 1 },
    x: { wooden_sword: 1, stick: 4, oak_log: 8, crafting_table: 1, cobblestone: 64 } });
  const order = ['safe', 'walk', 'hand', 'return'].map((c) => sb.calls.indexOf(c));
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), sb.calls.join());
  const done = kits(sb, 'done')[0];
  assert.deepStrictEqual([done.ok, done.via, done.to], [true, 'home', 'NethBot2']);
  assert.ok(!sb.table['kit:NethBot2'] && !sb.table['iron:NethBot2']);
  sb.mates[0].at = sb.t;
  assert.strictEqual(await sb.G('kitGiftStep')(1), false, 'déjà servi');
});

test('trousse : un autre donneur s en charge, une fonte en cours, un donneur blessé, à nu la nuit ou sans pioche de trop → il ne bouge pas', async () => {
  const still = async (o, set = () => {}) => {
    const sb = kitDonor(o); set(sb);
    if (!sb._curGoal) sb.work('iron_deep', 'branchMine');
    sb.G('ironAidReceiveTick')();
    const cut = sb.skill.cancelled;
    sb.idle();
    return !cut && !(await sb.G('kitGiftStep')(1)) && !sb.calls.includes('safe');
  };
  assert.ok(await still({ table: { 'kit:NethBot2': 'NethBot1' } }));
  assert.ok(await still({}, (sb) => { sb.bot.health = 10; }));
  assert.ok(await still({ night: true, worn: FULL.slice(2) }, (sb) => { sb.bot.time = { timeOfDay: 15000 }; }));
  assert.ok(await still({ items: [it('stone_pickaxe'), it('cobblestone', 2)] }));
  assert.ok(await still({ mates: [NEEDY({ x: 60, y: 67, z: 44 })] }), 'il a sa pioche');
  const sb = kitDonor();
  sb.work('iron_surplus', 'smeltIron');
  sb.G('ironAidReceiveTick')();
  assert.strictEqual(sb.skill.cancelled, false, 'la fonte se finit d abord');
});

test('trousse : pas de pioche de trop → il en taille une avant de partir', async () => {
  const sb = kitDonor({ items: [it('stone_pickaxe'), it('cobblestone', 30), it('stick', 6), it('crafting_table')] });
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
  assert.ok(sb.calls.indexOf('craft:stone_pickaxe') >= 0 && sb.calls.indexOf('craft:stone_pickaxe') < sb.calls.indexOf('safe'), sb.calls.join());
  assert.deepStrictEqual(sb.given.p, ['stone_pickaxe']);
});

test('trousse ratée : il rentre au chantier, et ne recommence pas tout de suite', async () => {
  const sb = kitDonor({ lost: true });
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
  assert.deepStrictEqual([kits(sb, 'done')[0].ok, kits(sb, 'done')[0].reason, sb.calls.includes('return')], [false, 'unconfirmed', true]);
  sb.t += 60000; sb.mates[0].at = sb.t;
  assert.strictEqual(await sb.G('kitGiftStep')(1), false);
  sb.t += 70000; sb.mates[0].at = sb.t;
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
});

test('une pièce d armure à lui porter : la trousse part avec elle, sauf si un autre l apporte déjà', async () => {
  const run = async (table) => {
    const sb = kitDonor({ items: [it('iron_chestplate'), ...SPARE()], table });
    assert.strictEqual(await sb.G('kitGiftStep')(1), false, 'pas de voyage pour la trousse seule');
    assert.ok((await sb.G('deliverIronAidSkill')()).ok);
    return sb;
  };
  const a = await run({});
  assert.deepStrictEqual([a.given.p, a.given.x.stone_pickaxe, a.given.x.oak_log], [['iron_chestplate'], 1, 8]);
  assert.ok(!a.table['kit:NethBot2'], 'rendue');
  a.mates[0].at = a.t; a.items.shift();
  assert.strictEqual(await a.G('kitGiftStep')(1), false, 'servi');
  const b = await run({ 'kit:NethBot2': 'NethBot1' });
  assert.ok(!(b.given.x && b.given.x.stone_pickaxe));
});

test('trousse : il s est débrouillé pendant le trajet → la pièce seule, et à manger s il en demande', async () => {
  const sb = kitDonor({ items: [it('iron_chestplate'), ...SPARE(), it('cooked_beef', 12)] });
  Object.assign(sb.mates[0], { foodWant: 18, foodAt: T0 - 1000 });
  const goto = sb.gotoWithTimeout;
  sb.gotoWithTimeout = async (...a) => { delete sb.mates[0].noPick; return goto(...a); };
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([sb.given.p, sb.given.x, sb.calls.filter((c) => c === 'hand').length], [['iron_chestplate'], null, 2]);
  assert.ok(!sb.table['kit:NethBot2']);
});

test('receveur sans pioche : après le rendez-vous il retourne à son bois (/back), pas à son ancien chantier du fond', async () => {
  const sb = receiver({ items: [], workSet: true });
  sb.bot.entity.position = V(120, 66, 20);
  sb.G('rdvReceiverTick')();
  sb._teamClaims.release('rdv:NethBot3:NethBot1'); sb.table['rdv:NethBot3:NethBot1'] = 'NethBot1';
  await sb.G('rdvReceiveStep')(1);
  assert.deepStrictEqual([sb.calls.includes('/back'), sb.calls.includes('return:rdv')], [true, false], sb.calls.join());
});

test('un plan de livraison périmé (je ne livre plus d armure) ne retient pas la trousse', async () => {
  const sb = kitDonor({ items: [it('iron_chestplate'), ...SPARE()] });
  assert.ok(sb.G('ironAidNow')(true).ready);
  sb.world.objective.type = 'diamond';
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
});

test('trousse et vivres : un seul lancer, jamais deux fois à manger', async () => {
  const sb = kitDonor({ items: [it('iron_chestplate'), ...SPARE(), it('cooked_beef', 12)] });
  Object.assign(sb.mates[0], { foodWant: 18, foodAt: T0 - 1000 });
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.ok(sb.given.x.cooked_beef > 0 && sb.given.x.cooked_beef < 12, JSON.stringify(sb.given));
  assert.deepStrictEqual([sb.calls.filter((c) => c === 'hand').length, sb._foodGiven.has('NethBot2')], [1, true]);
});

test('trousse : le trajet est un détour court, coupé net à l heure', async () => {
  const sb = kitDonor();
  sb.bot.entity.position = V(150, 67, 44);
  sb.gotoWithTimeout = async (b, g, ms, stop) => { for (let t = 0; t < ms; t += 250) { sb.t += 250; b.entity.position = V(b.entity.position.x - 0.25, 67, 44); if (stop()) return; } };
  assert.strictEqual(await sb.G('walkToMate')('NethBot2', { cancelled: false }, 1, 45000), false);
  assert.ok(sb.t - T0 <= 46000, `${sb.t - T0} ms`);
  assert.strictEqual(sb.events.find((e) => e.type === 'aid_walk_stalled').why, 'late');
});

test('déjà en 4/4 mais sans pioche (cassée au fond) : il le dit, et s arrête pour la trousse', () => {
  const sb = receiver({ items: [it('stone_pickaxe')], players: { NethBot1: { entity: { position: V(161, 20, 20) } } } });
  sb.worn = FULL;
  const tick = () => { sb.calls.length = 0; sb.G('ironAidReceiveTick')(); };
  tick();
  sb.table['iron:NethBot3'] = 'NethBot1';
  tick();
  assert.ok(!sb.calls.includes('receive:NethBot1'), 'rien ne lui manque');
  sb.items = [it('cobblestone', 30)];
  tick(); sb.t += 6000; tick();
  assert.deepStrictEqual([sb.calls.includes('beat'), sb.calls.includes('receive:NethBot1'), sb.events.filter((e) => e.type === 'no_pick').length], [true, true, 1]);
});

test('relancé après une mort (processus neuf) : pas de pioche, c est bien une perte', () => {
  const sb = receiver({ items: [] });
  sb.deaths = [{ x: 0, y: 60, z: 0, at: T0 - 20000 }];
  sb.G('ironAidReceiveTick')(); sb.t += 6000; sb.G('ironAidReceiveTick')();
  assert.strictEqual(sb.events.filter((e) => e.type === 'no_pick').length, 1);
});

test('dépouillé : je le dis dès que c est sûr, une fois ; au départ de la partie personne n a de pioche ; trois bûches et je me débrouille', () => {
  const sb = receiver({ items: [] });
  sb.t += 60000;
  assert.strictEqual(sb.G('ironAidBeat')({}).noPick, undefined, 'début de partie');
  sb.items = [it('stone_pickaxe')];
  sb.G('ironAidReceiveTick')();
  sb.items = []; sb._deathDebtBusy = true;
  sb.G('ironAidReceiveTick')(); sb.t += 20000;
  assert.strictEqual(sb.G('ironAidBeat')({}).noPick, undefined, 'il reprend son sac');
  sb._deathDebtBusy = false;
  sb.G('ironAidReceiveTick')();
  const since = sb.t;
  sb.t += 6000; sb.calls.length = 0;
  sb.G('ironAidReceiveTick')();
  assert.strictEqual(sb.G('ironAidBeat')({}).noPick, since);
  assert.ok(sb.calls.includes('beat'), 'battement tout de suite');
  sb.t += 2000; sb.G('ironAidReceiveTick')();
  assert.strictEqual(sb.events.filter((e) => e.type === 'no_pick').length, 1);
  sb.items = [it('oak_log', 3)];
  assert.strictEqual(sb.G('ironAidBeat')({}).noPick, undefined);
});

test('la trousse est là : il lâche le bois qu il cherchait ; un craft, lui, se finit', () => {
  const run = (skill) => { const sb = kitDonor(); sb.work('logs', skill); sb.G('kitLanded')('NethBot1'); return [sb.skill.cancelled, sb.events.filter((e) => e.type === 'kit_received').length]; };
  assert.deepStrictEqual([run('gatherLog'), run('craft')], [[true, 1], [false, 1]]);
});

test('la trousse passe avant le but suivant, juste avant l entraide bois', () => {
  assert.match(SRC.match(/^async function runSkillWithTelemetry\(g\) \{[\s\S]*?^\}$/m)[0], /await kitGiftStep\(_gen\)[\s\S]*?await peerWoodGiftStep\(_gen\)/);
});

// ─── TROUSSE DE FOND (25/12, rescueKit.js) ──────────────────────────────────────────────────────
const DEEP_SPARE = () => [it('diamond_pickaxe'), it('iron_pickaxe'), it('diamond_sword'), it('stone_sword'), it('cobbled_deepslate', 64), it('cobbled_deepslate', 40),
  it('torch', 40), it('stick', 8), it('crafting_table'), it('oak_log', 3)];
const BENCH = () => [it('cobblestone', 64), it('stick', 6), it('crafting_table')];
const STILL_KIT = (sb) => sb.table['kit:NethBot2'] === 'NethBot3';
const inOrder = (sb, names) => { const at = names.map((c) => sb.calls.indexOf(c)); return at.every((n, i) => n >= 0 && (!i || n > at[i - 1])); };
/** Des crafts qui consomment leurs matières, comme en jeu. `fail` : ceux qui ratent ; `ms` : leur durée. */
function forge(sb, { fail = [], ms = 3000 } = {}) {
  const cost = { diamond_pickaxe: { diamond: 3, stick: 2 }, iron_pickaxe: { iron_ingot: 3, stick: 2 }, stone_pickaxe: { cobblestone: 3, stick: 2 }, stick: {} };
  const make = async (name) => {
    sb.calls.push('craft:' + name);
    sb.t += ms;
    if (fail.includes(name)) return { ok: false, reason: 'no_table:no_space' };
    for (const [n, c] of Object.entries(cost[name])) sb.items.find((i) => i.name === n).count -= c;
    sb.items = sb.items.filter((i) => i.count > 0).concat(it(name, name === 'stick' ? 4 : 1));
    return { ok: true };
  };
  sb.craftSmart = (a) => make(a.name);
  sb.craftDiamondPick = (g) => make(g.args.name);
  return sb;
}
const crafts = (sb) => sb.calls.filter((c) => c.startsWith('craft:')).map((c) => c.slice(6));

test('trousse de fond : ma pioche en fer en trop, une pile de pierre des abysses, l épée, des torches, d un seul lancer ; la trace dit laquelle', async () => {
  const sb = kitDonor({ items: DEEP_SPARE() });
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
  assert.deepStrictEqual(sb.given, { to: 'NethBot2', p: ['iron_pickaxe'], c: { iron_pickaxe: 1 }, x: { cobbled_deepslate: 64, stone_sword: 1, torch: 16, stick: 4 } });
  const done = kits(sb, 'done')[0];
  assert.deepStrictEqual([done.ok, done.pick, done.items.cobbled_deepslate, JSON.stringify(done).includes('crafted')], [true, 'iron_pickaxe', 64, false]);
  assert.deepStrictEqual([crafts(sb).length, STILL_KIT(sb)], [0, false]);
});

test('trousse de fond : la mienne en diamant, ou la sienne, taillée avant de partir ; la trace dit ce que j ai taillé', async () => {
  const run = async (items, o = {}) => {
    const sb = forge(kitDonor(Object.assign({ items: [...items, ...(o.bench || BENCH())] }, o)));
    assert.strictEqual(await sb.G('kitGiftStep')(1), true);
    assert.ok(sb.calls.lastIndexOf('craft:' + crafts(sb).pop()) < sb.calls.indexOf('safe'), sb.calls.join());
    return [crafts(sb).join(), sb.given.p[0], kits(sb, 'done')[0].crafted];
  };
  assert.deepStrictEqual(await run([it('iron_pickaxe'), it('diamond', 5)]), ['diamond_pickaxe', 'iron_pickaxe', 'diamond_pickaxe']);
  assert.deepStrictEqual(await run([it('diamond_pickaxe'), it('iron_ingot', 3), it('diamond', 5)]), ['iron_pickaxe', 'iron_pickaxe', 'iron_pickaxe']);
  assert.deepStrictEqual(await run([it('diamond_pickaxe'), it('diamond', 3)]), ['diamond_pickaxe', 'diamond_pickaxe', 'diamond_pickaxe']);
  assert.deepStrictEqual(await run([it('iron_pickaxe'), it('diamond', 3)], { bench: [it('oak_log', 2), it('crafting_table')] }),
    ['stick,diamond_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'], 'les bâtons d abord');
  // Trois lingots pour mon casque ne sont pas à lui.
  assert.deepStrictEqual(await run([it('diamond_pickaxe'), it('iron_ingot', 3), it('diamond', 3)], { worn: FULL.slice(1) }), ['diamond_pickaxe', 'diamond_pickaxe', 'diamond_pickaxe']);
});

test('trousse de fond : une taille ratée → la suivante, puis la pierre, jamais rien ; vingt secondes en tout ; la réservation est rendue', async () => {
  const run = async (items, o) => {
    const sb = forge(kitDonor({ items }), o);
    sb.limits = [];
    sb.withTimeout = (p, ms) => { sb.limits.push(ms); return p; };
    const went = await sb.G('kitGiftStep')(1);
    assert.ok(!STILL_KIT(sb));
    return [went, crafts(sb).join(), sb.given ? sb.given.p[0] : null, (kits(sb, 'done')[0] || {}).crafted, sb.limits.join()];
  };
  const both = () => [it('diamond_pickaxe'), it('iron_ingot', 3), it('diamond', 3), ...BENCH()];
  assert.deepStrictEqual(await run(both(), { fail: ['iron_pickaxe'] }), [true, 'iron_pickaxe,diamond_pickaxe', 'diamond_pickaxe', 'diamond_pickaxe', '20000,17000']);
  const noDia = { fail: ['diamond_pickaxe'] };
  assert.deepStrictEqual(await run([it('iron_pickaxe'), it('stone_pickaxe'), it('diamond', 3), ...BENCH()], noDia), [true, 'diamond_pickaxe', 'stone_pickaxe', undefined, '20000']);
  assert.deepStrictEqual(await run([it('iron_pickaxe'), it('diamond', 3), it('stick', 2), it('crafting_table')], noDia),
    [false, 'diamond_pickaxe', null, undefined, '20000'], 'sa seule pioche');
  // Trop lent : la troisième taille ne commence pas.
  const all = { fail: ['iron_pickaxe', 'diamond_pickaxe', 'stone_pickaxe'], ms: 15000 };
  assert.deepStrictEqual(await run(both(), all), [false, 'iron_pickaxe,diamond_pickaxe', null, undefined, '20000,5000']);
});

test('trousse de fond : tâche annulée, ou mort, pendant une taille → ni la suivante, ni le voyage ; la réservation est rendue', async () => {
  for (const stop of [(sb) => { sb.taskToken.cancelled = true; }, (sb) => { sb.lifeStale = () => true; }]) {
    const sb = forge(kitDonor({ items: [it('diamond_pickaxe'), it('iron_ingot', 3), it('diamond', 3), ...BENCH()] }), { fail: ['iron_pickaxe'] });
    const make = sb.craftSmart;
    sb.craftSmart = async (a) => { stop(sb); return make(a); };
    assert.deepStrictEqual([await sb.G('kitGiftStep')(1), crafts(sb).join(), sb.calls.includes('safe'), STILL_KIT(sb)], [false, 'iron_pickaxe', false, false]);
  }
});

test('une panne en préparant la trousse : pas de voyage, rien ne reste réservé, et la partie continue', async () => {
  const sb = kitDonor({ items: DEEP_SPARE() });
  const claim = sb._teamClaims.tryClaim;
  const said = [];
  sb.swallow = (c) => said.push(c);
  sb._teamClaims.tryClaim = (k) => { if (k === 'kit:NethBot2') sb.bot.inventory.items = () => { throw new Error('poche illisible'); }; return claim(k); };
  await sb.G('kitGiftStep')(1);
  assert.deepStrictEqual([said, sb.calls.includes('safe'), sb.G('_ironAidBusy'), STILL_KIT(sb)], [['kit:gift'], false, false, false]);
});

test('trousse de fond : les lingots que je vais lui remettre ne paient pas sa pioche', async () => {
  const kit = async (promised) => {
    const sb = forge(kitDonor({ items: [it('diamond_pickaxe'), it('iron_ingot', 6), it('diamond', 3), ...BENCH()] }));
    return (await sb.G('kitReady')('NethBot2', promised)).pick;
  };
  assert.deepStrictEqual([await kit(3), await kit(4)], ['iron_pickaxe', 'diamond_pickaxe']);
  // Il lui en manque trois pour sa dernière pièce, j'en ai cinq : son compte y est, et la pioche est en pierre.
  const sb = forge(kitDonor({ items: [it('diamond_pickaxe'), it('stone_pickaxe'), it('iron_ingot', 5), ...BENCH()],
    mates: [NEEDY({ ingots: 5, iron: 5, noPick: T0 - 9000 })] }));
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([sb.given.p, sb.given.c, sb.given.x.stone_pickaxe, crafts(sb)], [['iron_ingot'], { iron_ingot: 3 }, 1, []]);
});

/** Je lui porte un plastron ; son battement « plus de pioche » n'arrive qu'en route, à pied ou par /tpa. */
async function lateBeat(items, o = {}, set = () => {}) {
  const sb = forge(kitDonor(Object.assign({}, o, { items: [it('iron_chestplate'), ...items] })), o);
  delete sb.mates[0].noPick;
  const late = (f) => async (...a) => { sb.t += 20000; Object.assign(sb.mates[0], { at: sb.t, noPick: sb.t - 9000 }); return f(...a); };
  sb.gotoWithTimeout = late(sb.gotoWithTimeout);
  sb.awaitWarp = late(sb.awaitWarp);
  set(sb);
  sb.out = await sb.G('deliverIronAidSkill')();
  return sb;
}

// site10 : NethBot3 mort à 18,57 min, NethBot1 parti à 18,76, armure remise à 18,87. Le battement n'était pas là au départ : pas de trousse, 4,6 min d'outils.
test('site10 : plus de pioche, mais je ne l apprends qu en route → la trousse se prépare près de lui et part avec la pièce', async () => {
  const a = await lateBeat(DEEP_SPARE());
  assert.ok(a.out.ok);
  assert.deepStrictEqual([a.given.p, a.given.x.iron_pickaxe, a.given.x.cobbled_deepslate], [['iron_chestplate'], 1, 64]);
  assert.ok(inOrder(a, ['walk', 'claim:kit:NethBot2', 'hand', 'release:kit:NethBot2']), a.calls.join());
  assert.deepStrictEqual([kits(a, 'done')[0].via, kits(a, 'done')[0].pick], ['iron_aid', 'iron_pickaxe']);
  // À tailler : il s'arrête d'abord, je taille à côté de lui.
  const b = await lateBeat([it('iron_pickaxe'), it('diamond', 3), ...BENCH()]);
  assert.ok(inOrder(b, ['walk', 'claim:iron:NethBot2', 'craft:diamond_pickaxe', 'hand']), b.calls.join());
  assert.deepStrictEqual([b.given.x.iron_pickaxe, kits(b, 'done')[0].crafted], [1, 'diamond_pickaxe']);
  // Arrivé par /tpa, rien ne l'a encore arrêté.
  const c = await lateBeat([it('iron_pickaxe'), it('diamond', 3), ...BENCH()], { canTp: true, warp: true });
  assert.ok(!c.calls.includes('walk') && inOrder(c, ['/tpa NethBot2', 'claim:iron:NethBot2', 'craft:diamond_pickaxe', 'hand']), c.calls.join());
});

test('trousse préparée près de lui : la réservation est rendue dans tous les cas, celle d un autre n est pas touchée', async () => {
  const alone = () => [it('iron_pickaxe'), it('diamond', 3), it('stick', 2), it('crafting_table')];
  const lost = await lateBeat(DEEP_SPARE(), {}, (sb) => { sb.handOffPieces = async () => ({ given: 0, reason: 'unconfirmed' }); });
  assert.deepStrictEqual([lost.out.ok, STILL_KIT(lost)], [false, false]);
  const dry = await lateBeat(alone(), { fail: ['diamond_pickaxe'] });
  assert.deepStrictEqual([dry.out.ok, dry.given.p, dry.given.x, STILL_KIT(dry)], [true, ['iron_chestplate'], null, false], 'taille ratée : la pièce seule');
  const busy = await lateBeat(DEEP_SPARE(), {}, (sb) => { sb.handOffPieces = async () => { throw new Error('x'); }; sb.swallow = () => {}; });
  assert.strictEqual(STILL_KIT(busy), false);
  const dead = await lateBeat(alone(), {}, (sb) => { const c = sb.craftDiamondPick; sb.craftDiamondPick = async (g) => { sb.lifeStale = () => true; return c(g); }; });
  assert.deepStrictEqual([dead.out.ok, dead.calls.includes('hand'), STILL_KIT(dead)], [false, false, false], 'mort en taillant');
  const other = await lateBeat(DEEP_SPARE(), { table: { 'kit:NethBot2': 'NethBot1' } });
  assert.deepStrictEqual([other.out.ok, other.given.x, other.table['kit:NethBot2']], [true, null, 'NethBot1']);
  const alone1 = await lateBeat(DEEP_SPARE(), {}, (sb) => { sb._teamClaims = null; });
  assert.deepStrictEqual([alone1.out.ok, alone1.given.x], [true, null], 'sans réservations : la pièce seule, comme avant');
});

test('trois bûches ramassées pendant mon trajet : la pioche en fer part quand même avec la pièce', async () => {
  const sb = kitDonor({ items: [it('iron_chestplate'), ...DEEP_SPARE()] });
  const goto = sb.gotoWithTimeout;
  sb.gotoWithTimeout = async (...a) => { delete sb.mates[0].noPick; return goto(...a); };
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([sb.given.p, sb.given.x.iron_pickaxe, STILL_KIT(sb)], [['iron_chestplate'], 1, false]);
});

test('la pièce est passée mais pas la pioche : la trousse n est pas donnée, il en reste une à lui porter', async () => {
  const sb = kitDonor({ items: [it('iron_chestplate'), ...DEEP_SPARE()] });
  const hand = sb.handOffPieces;
  sb.handOffPieces = async (...a) => { await hand(...a); return { given: 1, by: 'collected', extra: { cobbled_deepslate: 64 } }; };
  assert.ok((await sb.G('deliverIronAidSkill')()).ok);
  assert.deepStrictEqual([kits(sb, 'done')[0].ok, kits(sb, 'done')[0].pick], [false, 'iron_pickaxe']);
  sb.items.shift(); sb.mates[0].at = sb.t; sb.handOffPieces = hand;
  assert.strictEqual(await sb.G('kitGiftStep')(1), true);
});

test('je n ai que de la pierre et un équipier a des diamants : seize secondes pour lui ; avec ma pioche en fer, j y vais tout de suite', async () => {
  const RICH = () => ({ name: 'NethBot1', role: 'worker', x: 300, y: -50, z: 300, at: T0 - 5000, worn: 4, armor: 4, missing: [], need: 0, iron: 0, ingots: 0, diamonds: 20 });
  const donor = (items) => { const sb = kitDonor({ items }); sb.mates.push(RICH()); return sb; };
  const poor = donor(SPARE());
  assert.strictEqual(await poor.G('kitGiftStep')(1), false);
  poor.t += 8000; for (const m of poor.mates) m.at = poor.t;
  assert.strictEqual(await poor.G('kitGiftStep')(1), true, 'personne n est venu');
  assert.strictEqual(await donor(DEEP_SPARE()).G('kitGiftStep')(1), true);
  // Avec une pièce d'armure : la mienne au départ, sinon la question se repose près de lui.
  const aid = async (tripMs, items = [it('iron_chestplate'), ...SPARE()], him = {}) => {
    const sb = donor(items);
    Object.assign(sb.mates[0], him);
    const goto = sb.gotoWithTimeout;
    sb.gotoWithTimeout = async (...a) => { sb.t += tripMs; for (const m of sb.mates) m.at = sb.t; return goto(...a); };
    assert.ok((await sb.G('deliverIronAidSkill')()).ok);
    return [sb.given.p[0], !!(sb.given.x && sb.given.x.stone_pickaxe), STILL_KIT(sb)];
  };
  assert.deepStrictEqual([await aid(2000), await aid(10000)], [['iron_chestplate', false, false], ['iron_chestplate', true, false]]);
  // Mes lingots lui sont promis : ils ne font pas de moi celui qui a mieux.
  const lent = [it('diamond_pickaxe'), it('stone_pickaxe'), it('iron_ingot', 5), ...BENCH()];
  assert.deepStrictEqual(await aid(2000, lent, { missing: ['iron_chestplate'], armor: 3, worn: 3, need: 8, ingots: 5, iron: 5 }), ['iron_ingot', false, false]);
});

test('celui qui a une pioche en fer de trop chasse le diamant : il lâche sa grotte pour lui ; pas pour une pioche de pierre, ni devant un monstre', () => {
  const hunting = (items, set = () => {}) => {
    const sb = kitDonor({ items });
    set(sb);
    sb.work('diamond_caves', 'caveHunt');
    sb.G('ironAidReceiveTick')();
    return [sb.skill.cancelled, STILL_KIT(sb)];
  };
  assert.deepStrictEqual(hunting(DEEP_SPARE()), [true, true]);
  assert.deepStrictEqual(hunting(SPARE()), [false, false]);
  assert.deepStrictEqual(hunting(DEEP_SPARE(), (sb) => { sb.duelActive = () => true; }), [false, false]);
});

test('en 4/4, trois bûches ou une pioche de bois : il s arrête pour l équipier qui vient avec une trousse ; pas s il a déjà du fer', () => {
  const stops = (items, kit) => {
    const sb = receiver({ items, players: { NethBot1: { entity: { position: V(161, 20, 20) } } } });
    sb.worn = FULL;
    sb.table['iron:NethBot3'] = 'NethBot1';
    if (kit) sb.table['kit:NethBot3'] = kit;
    sb.G('ironAidReceiveTick')();
    return sb.calls.includes('receive:NethBot1');
  };
  assert.deepStrictEqual([stops([it('oak_log', 3)], 'NethBot1'), stops([it('wooden_pickaxe')], 'NethBot1')], [true, true]);
  assert.deepStrictEqual([stops([it('iron_pickaxe')], 'NethBot1'), stops([it('wooden_pickaxe')])], [false, false]);
});

test('je lâche ma galerie pour lui, puis je ne peux plus partir : ma réservation est rendue, un autre y va', async () => {
  const sb = kitDonor();
  sb.work('iron_deep', 'branchMine');
  sb.G('ironAidReceiveTick')();
  assert.ok(sb.skill.cancelled && STILL_KIT(sb));
  sb.idle(); sb.bot.health = 8;
  assert.deepStrictEqual([await sb.G('kitGiftStep')(1), STILL_KIT(sb)], [false, false]);
});

test('pioche en fer reçue en phase diamant : le fer et la fonte pour la pioche ne servent plus ; pour une armure ou un équipier, si', async () => {
  const run = async (skill, o = {}) => {
    const sb = kitDonor(Object.assign({ objective: 'diamond', items: [it('iron_pickaxe')] }, o));
    sb.work('but', skill);
    await sb.G('kitLanded')('NethBot1');
    assert.deepStrictEqual([sb.planner.cancelled, sb.events.filter((e) => e.type === 'kit_received').length], [false, 1], skill);
    return sb.skill.cancelled;
  };
  for (const s of ['gatherLog', 'gather', 'ensurePick', 'smeltIron', 'mountainIron', 'caveIron']) assert.strictEqual(await run(s), true, s);
  for (const s of ['craft', 'huntCook', 'ensureArmor', 'descendDiagonal', 'caveHunt']) assert.strictEqual(await run(s), false, s);
  assert.strictEqual(await run('smeltIron', { items: [it('stone_pickaxe')] }), false, 'avec celle de pierre, il en a encore besoin');
  for (const objective of ['iron_armor', 'iron_help']) for (const s of ['smeltIron', 'mountainIron', 'caveIron']) assert.strictEqual(await run(s, { objective }), false, objective + ' ' + s);
});

test('la trousse arrive en pleine fuite, combat ou repas : il finit, puis lâche son bois ; trente secondes au plus, jamais un autre but', async () => {
  const run = async (at) => {
    const sb = kitDonor({ objective: 'diamond', items: [it('iron_pickaxe')] });
    sb.work('logs', 'gatherLog');
    sb.alert = 'creeper';
    schedule(sb, at(sb));
    await sb.G('kitLanded')('NethBot1');
    assert.strictEqual(sb.events.filter((e) => e.type === 'kit_received').length, 1);
    return { cut: sb.skill.cancelled, ms: sb.t - T0 };
  };
  const calm = await run((sb) => [[5900, () => { assert.strictEqual(sb.skill.cancelled, false); sb.alert = null; }]]);
  assert.ok(calm.cut && calm.ms >= 5900 && calm.ms < 7000, JSON.stringify(calm));
  const long = await run(() => []);
  assert.ok(!long.cut && long.ms <= 31000, JSON.stringify(long));
  assert.strictEqual((await run((sb) => [[2000, () => { sb.alert = null; sb.work('descend_y54', 'descendDiagonal'); }]])).cut, false);
  assert.strictEqual((await run((sb) => [[2000, () => { sb.alert = null; sb.lifeStale = () => true; }]])).cut, false);
});

// ─── CHASSER POUR UN ÉQUIPIER QUI SE MEURT (23/12, foodRescue.js) ───────────────────────────────
// carteC14 : NethBot1 à 0,35 PV, muré à y -18, rien à manger ; NethBot3 complet et repu, à y 2, un troupeau à 34 blocs de sa base.
const HUNGRY = (o, sos) => Object.assign({ name: 'NethBot1', role: 'worker', x: 39, y: -18, z: 79, at: T0 - 2000, worn: 3, armor: 3, missing: ['iron_helmet'], need: 5, ingots: 0, iron: 0,
  safe: { x: 46, y: 70, z: 46 }, foodStock: 0, foodWant: 18, foodAt: T0 - 60000, sos: Object.assign({ at: T0 - 60000, level: 'dying', hp: 0.35, food: 11 }, sos) }, o);
function feeder(o = {}) {
  const sb = sandbox(Object.assign({ night: true, items: [it('stone_pickaxe'), it('iron_sword')], mates: [HUNGRY(o.him, o.sos)], players: { NethBot1: {} } }, o));
  sb.table = claimsOf(sb, Object.assign({}, o.table));
  Object.assign(sb, { HUNT_SIGHT_RADIUS: 96, DUSK_COST: 64, loadBaseState: () => ({}), triedCellsLoad: () => [], herdsLoad: () => (o.noHerd ? [] : [{ x: 70, z: 56, n: 6, at: T0 - 600000, species: ['cow'] }]),
    knownHerdNear: require('./huntReach').knownHerdNear, nightUndergroundNow: () => sb.bot.entity.position.y < 45, cheapestPrey: () => null, huntMakeRoom: async () => {}, huntBite: async () => {},
    noteHuntPrey: (e) => sb.events.push(Object.assign({ type: 'hunt_prey' }, e)), healDueNow: () => sb.bot.health <= 6,
    foodTripWalk: async ({ cell }) => { sb.calls.push('herd:' + cell.x); sb.t += 8000; sb.bot.entity.position = V(cell.x, 70, cell.z); return { moved: 34 }; },
    huntPassive: async (b, opt, tok, d) => {
      sb.calls.push('hunt');
      let kills = 0;
      while (kills < opt.count && !d.enough()) { kills += 1; sb.t += 10000; const m = sb.items.find((i) => i.name === 'beef'); if (m) m.count += o.meat == null ? 2 : o.meat; else if (o.meat !== 0) sb.items.push(it('beef', o.meat || 2)); if (o.onKill) o.onKill(sb, kills); }
      return { ok: kills > 0, kills };
    } });
  sb.bot.entity.position = V(100, 2, 90);
  sb.bot.food = 20;
  sb.bot.time = { timeOfDay: o.night === false ? 5000 : 14000 };
  sb.gotoWithTimeout = async (b, g) => { sb.calls.push('walk:' + g.x); sb.t += 15000; b.entity.position = V(g.x, 70, g.z); if (g.x === 46) { sb.table['rdvok:NethBot1'] = 'NethBot1'; sb.bot.players.NethBot1.entity = { position: V(47, 70, 47) }; } };
  sb.handOffPieces = async (to, p, c) => { sb.calls.push('hand:' + to + ':' + p.join()); if (o.lost) return { given: 0, reason: 'unconfirmed' }; for (const n of p) { const q = sb.items.find((i) => i.name === n); q.count -= c[n]; sb.gave = Object.assign(sb.gave || {}, { [n]: c[n] }); } sb.items = sb.items.filter((i) => i.count > 0); return { given: p.length, by: 'collected' }; };
  sb.planner = { cancelled: false, skillParent: null };
  sb.skill = { cancelled: false, skillParent: sb.planner };
  sb.work = (name, skill) => { sb.taskToken = sb.skill; sb._skillInFlight = 1; sb._curGoal = { name, skill, at: sb.t }; };
  sb.idle = () => { sb.taskToken = sb.planner; sb._skillInFlight = 0; sb._curGoal = null; };
  return sb;
}
const feeds = (sb, phase) => sb.events.filter((e) => e.type === 'food_rescue' && (!phase || e.phase === phase));

test('carteC14 : l équipier complet lâche sa galerie, chasse près de sa base, appelle le mourant à la sienne, lui donne tout, et rentre ; moins de deux minutes', async () => {
  const sb = feeder();
  // Un équipier attend ses pièces : la nuit, il ne chasse plus pour lui-même (c94c7aa0). Pour un mourant, si.
  Object.assign(sb, { foodNightBlocked: () => true, nightGateNote: (w) => sb.calls.push('gate:' + w) });
  sb.work('help_cave', 'caveIron');
  sb.G('ironAidReceiveTick')();
  assert.deepStrictEqual([sb.skill.cancelled, sb.planner.cancelled, feeds(sb, 'cut').length, sb.table['feed:NethBot1']], [true, false, 1, 'NethBot3']);
  sb.idle();
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  const order = ['bookmark:work', 'safe', 'herd:70', 'hunt', 'walk:46', 'claim:rdv:NethBot1:NethBot3', 'claim:food:NethBot1', 'hand:NethBot1:beef', 'return'].map((c) => sb.calls.indexOf(c));
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), order + ' ' + sb.calls.join());
  const done = feeds(sb, 'done')[0];
  assert.deepStrictEqual([done.ok, done.to, done.via, done.points >= 7], [true, 'NethBot1', 'rdv', true], JSON.stringify(done));
  assert.ok(sb.t - T0 < 100000, `${sb.t - T0} ms`);
  assert.deepStrictEqual(Object.keys(sb.table).filter((k) => sb.table[k] === 'NethBot3'), [], 'plus rien de réservé');
  assert.strictEqual(sb.events.filter((e) => e.type === 'food_gift' && e.via === 'rescue' && e.ok).length, 1);
  sb.mates[0].at = sb.t; sb.items.push(it('beef', 6));
  assert.strictEqual(await sb.G('foodRescueStep')(1), false, 'servi : il a une minute pour manger');
});

test('secours : un autre s en charge, je suis blessé, nu la nuit, sans troupeau connu, ou mourant moi-même → je ne bouge pas', async () => {
  const still = async (o, set = () => {}) => {
    const sb = feeder(o); set(sb);
    sb.work('iron_deep', 'branchMine');
    sb.G('ironAidReceiveTick')();
    const cut = sb.skill.cancelled && feeds(sb, 'cut').length > 0;
    sb.idle();
    return !cut && !(await sb.G('foodRescueStep')(1)) && !sb.calls.includes('safe');
  };
  assert.ok(await still({ table: { 'feed:NethBot1': 'NethBot2' } }));
  assert.ok(await still({}, (sb) => { sb.bot.health = 11; }));
  assert.ok(await still({ worn: FULL.slice(2) }));
  assert.ok(await still({ noHerd: true }));
  assert.ok(await still({ dying: true }, (sb) => { sb.bot.health = 4; sb.bot.food = 9; }));
  assert.ok(await still({ mates: [{ name: 'NethBot1', x: 0, y: 64, z: 0, at: T0 }] }), 'personne ne se meurt');
  const sb = feeder();
  sb.G('ironAidReceiveTick')();
  assert.strictEqual(await sb.G('foodRescueStep')(1), true, 'témoin');
});

// carteC15, 10,17 min : deux pièces, 16,5 PV, dehors, un troupeau à 30 blocs, la nuit dans trente secondes. Il s'est muré ; NethBot3 est resté à 2,2 PV.
test('au crépuscule, deux pièces et un troupeau à deux pas : il y va avant de se murer ; la nuit tombée, non', async () => {
  const dusk = async (tod, night) => {
    const sb = feeder({ worn: FULL.slice(2), objective: 'iron_armor', night });
    sb.bot.time.timeOfDay = tod; sb.bot.health = 16.47;
    sb.bot.entity.position = V(80, 70, 40);
    return [await sb.G('foodRescueStep')(1), (feeds(sb, 'go')[0] || {}).ground];
  };
  assert.deepStrictEqual([await dusk(12206, false), await dusk(12700, false), await dusk(14000, true)], [[true, 'here'], [false, undefined], [false, undefined]]);
});

test('trois pièces, en pleine forme : j y vais entre deux buts, je ne lâche ni un filon ni la montagne pour ça', () => {
  const cut = (skill) => { const sb = feeder({ worn: FULL.slice(1), objective: 'iron_armor' }); sb.work('x', skill); sb.G('ironAidReceiveTick')(); return feeds(sb, 'cut').length; };
  assert.deepStrictEqual(['branchMine', 'caveIron', 'mountainIron', 'smeltIron'].map(cut), [1, 0, 0, 0]);
});

test('il a mangé sans moi pendant ma chasse : je m arrête et je rentre, sans aller jusqu à lui', async () => {
  const sb = feeder({ onKill: (s, n) => { if (n === 1) { delete s.mates[0].sos; delete s.mates[0].foodWant; } } });
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.deepStrictEqual([feeds(sb, 'done')[0].ok, feeds(sb, 'done')[0].why, sb.calls.includes('walk:46'), sb.calls.includes('return')], [false, 'served', false, true]);
});

/** Secouriste avec de quoi en poche, dehors, à 30 blocs du mourant ; `step(sb, n, stop)` = ce qui arrive à chaque marche. */
function chaser(step, o = {}) {
  const sb = feeder({ him: Object.assign({ x: 130, y: 70, z: 90, safe: null }, o.him), night: false, items: [it('stone_pickaxe'), it('iron_sword'), it('cooked_beef', 5)] });
  sb.bot.entity.position = V(100, 70, 90);
  let n = 0;
  sb.gotoWithTimeout = async (b, g, ms, stop) => { sb.calls.push('walk:' + g.x); sb.t += 6000; sb.mates[0].at = sb.t; step(sb, ++n, g); if (!stop()) sb.t += ms; };
  return sb;
}

// carteD11 7,53 → 9,07 : 95 s de poursuite pour un repas ; NethBot2 avait mangé trois fois, sa demande de vivres courait encore.
test('il a mangé, il ne se meurt plus : je m arrête, même si sa demande de vivres court encore', async () => {
  const sb = chaser((s, n) => { if (n === 1) delete s.mates[0].sos; });
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.ok(sb.mates[0].foodWant > 0);
  assert.deepStrictEqual([feeds(sb, 'done')[0].why, sb.t - T0 <= 15000], ['served', true], `${sb.t - T0} ms`);
});

test('il court après des bêtes, plus vite que moi : je ne le poursuis pas, je l appelle à sa base', async () => {
  // Trop loin de chez lui pour que sa base paraisse plus courte au départ ; il s'éloigne de quarante blocs par marche.
  const sb = chaser((s, n, g) => { if (Math.abs(g.x - 46) <= 24) s.bot.entity.position = V(46, 70, 46); else s.mates[0].x += 40; }, { him: { safe: { x: 46, y: 70, z: 46 } } });
  await sb.G('foodRescueStep')(1);
  const stop = sb.events.find((e) => e.type === 'aid_walk_stalled');
  assert.deepStrictEqual([stop && stop.why, stop && stop.took_ms <= 40000], ['away', true], JSON.stringify(stop));
  assert.ok(sb.calls.includes('claim:rdv:NethBot1:NethBot3'), sb.calls.join());
});

test('je perce vers lui et il s en va, ou il a mangé : la percée s arrête tout de suite', async () => {
  for (const what of ['away', 'fed']) {
    const sb = chaser(() => {}, { him: { x: 112 } });
    let cut = null;
    sb.tunnelTo = async (b, t, opt, tk) => {
      for (let i = 0; i < 45 && !tk.cancelled; i++) { sb.t += 1000; sb.mates[0].at = sb.t; if (i === 2) { if (what === 'away') sb.mates[0].x = 160; else delete sb.mates[0].sos; } }
      cut = tk.cancelled; sb.dug = (sb.dug || 0) + 1; return { ok: false, reason: 'cancelled' };
    };
    sb.gotoWithTimeout = async (b, g, ms, stop) => { sb.t += 1000; stop(); };
    assert.strictEqual(await sb.G('foodRescueStep')(1), true);
    assert.deepStrictEqual([sb.dug, cut], [1, true], what);
  }
});

test('à sept blocs sous ma base : /home ne se verrait pas (moins de 16 blocs), j y vais à pied au lieu de neuf secondes d attente', () => {
  const plan = require('./rendezvous').tripPlan({ self: { x: 69, y: 73, z: 6 }, mate: { x: 111, y: 64, z: 76 }, safe: { x: 70, y: 80, z: 4 }, mateSafe: { x: 71, y: 80, z: 4 } });
  assert.deepStrictEqual([plan.mode, plan.viaHome], ['rdv', false]);
});

test('/home parti sans qu on le voie, ma base à quelques pas : je continue à pied, le rendez-vous n est pas manqué', async () => {
  const sb = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  claimsOf(sb, {});
  sb.bot.entity.position = V(50, 70, 46);
  sb.safeWarpHome = async () => ({ warped: false });
  sb.gotoWithTimeout = atBaseOnly(sb);
  schedule(sb, [[4000, () => { sb.bot.players.NethBot2.entity = { position: V(46, 70, 47) }; }]]);
  assert.strictEqual(await sb.G('meetAtBase')('NethBot2', { viaHome: true }, { x: 46, y: 70, z: 46 }, { cancelled: false }, 1), true);
  const far = sandbox({ items: [it('iron_chestplate')], mates: [DEEP()], players: { NethBot2: {} } });
  claimsOf(far, {});
  far.safeWarpHome = async () => ({ warped: false });
  assert.strictEqual(await far.G('meetAtBase')('NethBot2', { viaHome: true }, { x: 46, y: 70, z: 46 }, { cancelled: false }, 1), false);
  assert.strictEqual(rdv(far, 'donor')[0].why, 'no_home');
});

test('rien attrapé : je rends la main (un autre peut y aller) et je ne recommence pas tout de suite', async () => {
  const sb = feeder({ meat: 0 });
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.deepStrictEqual([feeds(sb, 'done')[0].why, sb.table['feed:NethBot1']], ['no_meat', undefined]);
  sb.t += 60000; sb.mates[0].at = sb.t;
  assert.strictEqual(await sb.G('foodRescueStep')(1), false);
});

test('un combat m arrête en pleine chasse : à la reprise la viande est en poche, je file chez lui', async () => {
  const sb = feeder({ onKill: (s, n) => { if (n === 1) s.planner.cancelled = true; }, meat: 4 });
  sb.idle();
  await sb.G('foodRescueStep')(1);
  assert.deepStrictEqual([feeds(sb, 'done')[0].why, sb.table['feed:NethBot1']], ['cut', undefined]);
  sb.planner = { cancelled: false, skillParent: null }; sb.idle();
  sb.calls.length = 0; sb.t += 7000; sb.mates[0].at = sb.t;
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.deepStrictEqual([sb.calls.includes('hunt'), sb.calls.includes('hand:NethBot1:beef'), feeds(sb, 'done')[1].ok], [false, true, true], sb.calls.join());
});

test('j ai déjà de quoi : aucune chasse, droit chez lui (carteC13 : quarante points de viande cuite à 112 blocs du mourant)', async () => {
  const sb = feeder({ items: [it('stone_pickaxe'), it('cooked_beef', 5)] });
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.ok(!sb.calls.includes('hunt') && sb.gave.cooked_beef >= 3, JSON.stringify(sb.gave));
});

test('un deuxième blessé attend aussi : je passe à lui avant de redescendre', async () => {
  const sb = feeder();
  sb.mates.push(HUNGRY({ name: 'NethBot2', x: 47, y: 70, z: 50 }, { level: 'hurt', hp: 10.42, food: 17 }));
  sb.bot.players.NethBot2 = { entity: { position: V(47, 70, 50) } };
  assert.strictEqual(await sb.G('foodRescueStep')(1), true);
  assert.ok(!sb.calls.includes('return'), sb.calls.join());
  delete sb.mates[0].sos; delete sb.mates[0].foodWant; sb.mates[1].at = sb.t; sb.mates[1].foodAt = sb.t;
  assert.strictEqual(await sb.G('foodRescueStep')(1), true, 'aussitôt');
  assert.ok(sb.calls.includes('hand:NethBot2:beef'));
});

test('ma détresse part dans le battement à la seconde où elle commence, et s efface de même', () => {
  const sb = sandbox({ night: true, worn: FULL.slice(1) });
  sb.bot.food = 11; sb.bot.health = 20;
  const tick = () => { sb.calls.length = 0; sb.t += 2000; sb.G('ironAidReceiveTick')(); return sb.calls.includes('beat'); };
  tick();
  assert.deepStrictEqual([tick(), sb.G('ironAidBeat')({}).sos], [false, undefined]);
  sb.bot.health = 10.42;
  assert.strictEqual(tick(), true);
  const sos = JSON.parse(JSON.stringify(sb.G('ironAidBeat')({}).sos));
  assert.deepStrictEqual(sos, { at: sb.t, level: 'hurt', hp: 10.4, food: 11 });
  sb.dyingNow = () => true; sb.bot.health = 0.35;
  tick();
  assert.deepStrictEqual([sb.G('ironAidBeat')({}).sos.level, sb.G('ironAidBeat')({}).sos.at], ['dying', sos.at], 'depuis le début');
  sb.items = [it('beef', 3)];
  assert.strictEqual(tick(), true);
  assert.strictEqual(sb.G('ironAidBeat')({}).sos, undefined);
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'food_sos').map((e) => e.level), ['hurt', 'dying', null]);
});

test('mourant en armure complète : il répond à l appel, attend de recevoir, et ne redescend pas à 1 PV', async () => {
  const sb = receiver({ night: true, dying: true, items: [it('stone_pickaxe')], workSet: true });
  sb.worn = FULL; sb.bot.health = 1; sb.bot.food = 11; sb.healDueNow = () => sb.bot.health <= 6;
  sb.G('_rdvGoalRuns = 1');
  sb.G('ironAidReceiveTick')();
  assert.ok(sb.G('_rdvPending'), 'l appel du donneur compte pour lui aussi');
  schedule(sb, [[5000, () => { sb.items.push(it('beef', 5)); sb.dyingNow = () => false; sb.G('ironAidReceiveTick')(); delete sb.table['rdv:NethBot3:NethBot1']; }]]);
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  const end = rdv(sb, 'receiver').find((e) => e.phase === 'end');
  assert.ok(end.took_ms >= 5000, JSON.stringify(end));
  assert.deepStrictEqual([sb.calls.includes('safe:rdv'), sb.calls.includes('return:rdv')], [true, false], sb.calls.join());
});

test('mourant, appelé pour rien (le donneur est mort en route) : /back le remet dans son trou fermé, pas au chantier du fond', async () => {
  const sb = receiver({ night: true, dying: true, absent: true, items: [it('stone_pickaxe')], workSet: true });
  sb.bot.health = 2.2; sb.bot.food = 16; sb.healDueNow = () => false;
  sb.bot.chat = (m) => sb.calls.push('chat:' + m);
  sb.G('_rdvGoalRuns = 1');
  sb.G('ironAidReceiveTick')();
  assert.strictEqual(await sb.G('rdvReceiveStep')(1), true);
  assert.deepStrictEqual([sb.calls.includes('chat:/back'), sb.calls.includes('return:rdv')], [true, false], sb.calls.join());
});

test('le secours passe avant l abri du soir, la trousse, l entraide et mon propre repas', () => {
  assert.match(SRC.match(/^async function runSkillWithTelemetry\(g\) \{[\s\S]*?^\}$/m)[0],
    /await foodRescueStep\(_gen\)[\s\S]*?await holdForNight\(g\)[\s\S]*?await maybeNightShelter\(\)[\s\S]*?await foodRescueStep\(_gen\)[\s\S]*?await kitGiftStep\(_gen\)[\s\S]*?await foodFirstStep\(g, _gen\)/);
});

// carteB37/NethBot1 7,44 : huit fers pour la dernière pièce, quatre fours en train de se poser, deux fers dans le premier ; coupé, 26 s perdues.
test('forge en cours : le fer brut en poche compte comme en train de cuire ; donneur sur place ou faim : il part', () => {
  const at = ({ job = { count: 2, readyAt: T0 + 20000 }, raw = 6, hungry, donor } = {}) => {
    const sb = receiver({ items: [it('stone_pickaxe'), it('raw_iron', raw), it('furnace', 3)],
      mates: donor ? [{ name: 'NethBot1', role: 'worker', at: T0 - 3000, x: 42, y: 70, z: 40, armor: 4, worn: 4, missing: [], aidTo: 'NethBot3', aidPieces: ['iron_helmet', 'iron_chestplate'], aidHeld: true }] : undefined });
    Object.assign(sb, { taskToken: { cancelled: false, skillParent: { cancelled: false, skillParent: null } }, _skillInFlight: 1, _curGoal: null, _armorBusy: true, _forgeWait: true,
      _furnaceJob: job && Object.assign({ pos: { x: 0, y: 0, z: 0 } }, job), furnaceJobNear: () => true });
    if (hungry) sb.G('_sos = { at: 0, level: 1 }');
    sb.worn = FULL.filter((p) => p !== 'iron_chestplate');
    sb.G('rdvReceiverTick')();
    return rdv(sb, 'receiver').map((e) => e.phase + ':' + (e.why || e.skill)).join();
  };
  assert.strictEqual(at(), 'not_now:own_iron');
  assert.strictEqual(at({ job: null, raw: 8 }), 'not_now:own_iron', 'les fours pas encore retenus');
  assert.strictEqual(at({ raw: 4 }), 'cut:forge', 'il manque deux fers');
  assert.strictEqual(at({ donor: true, raw: 30 }), 'cut:forge', 'le donneur a la pièce et la cuisson est longue');
  assert.strictEqual(at({ hungry: true }), 'cut:forge');
});

// L'ARMURE DU VOISIN PASSE AVANT MA PIOCHE EN FER (goals.js ironWanted : la pioche se fait avec le surplus).
test('donneur complet sans pioche en fer : ses trois derniers lingots vont au voisin incomplet', async () => {
  const sb = sandbox({ objective: 'iron_armor', items: [it('iron_ingot', 3)], players: { NethBot2: { entity: { position: V(160, 20, 24) } } } });
  await sb.G('ironAidShareStep')(1);
  assert.ok(sb.calls.includes('hand:NethBot2:iron_ingot=3'), sb.calls.join());
  const give = sandbox({ items: [it('iron_ingot', 3)] });
  assert.deepStrictEqual({ ...(await give.G('giveSpareIron')('NethBot2', [])) }, { iron_ingot: 3 });
});
