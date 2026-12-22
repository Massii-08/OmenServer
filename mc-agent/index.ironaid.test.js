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
    Object, Math, Number, Array, Promise, Set, Map, String,
    Date: { now: () => sb.t }, sleep: async (ms) => { sb.t += ms; },
    REGROUP: true, IS_MAPPER: false, whitelist: null, isAllowed: () => !!o.canTp,
    ironAidPure: require('./ironAid'), buildCtxInv, wornIronCount, armorNeed, GIFT_SET_INGOTS: 24, _giftTarget: null,
    world: { objective: { type: o.objective || 'iron_help', status: 'in_progress' } },
    _wornArmor: () => new Set(o.worn || FULL),
    _pocketCount: (l) => sb.items.filter((i) => l.includes(i.name)).reduce((n, i) => n + i.count, 0),
    _giftPocket: () => ({ good: sb.items.map((i) => i.name).filter((n) => FULL.includes(n)) }),
    _furnaceJob: null, _caveTripBusy: false, furnaceJobNear: () => false, _teamLatchActive: () => !!o.latched, _beatNow: () => sb.calls.push('beat'),
    craftSmart: async ({ name }) => { sb.calls.push('craft:' + name); sb.items.push(it(name)); return { ok: true }; },
    isLowHpSkip: () => false, _lifeGen: 1, lifeStale: () => false, taskToken: { cancelled: false }, _lastGoalAt: 0,
    markWorkBeforeTrip: () => sb.calls.push('mark'), returnToWork: async () => sb.calls.push('return'), stopMotion() {},
    awaitWarp: async () => ({ warped: !!o.warp }), safeWarpHome: async () => { sb.calls.push('safe'); sb.bot.entity.position = V(40, 70, 40); return { warped: true }; },
    HOME_SAFE: 'safe', _safeHomeSurface: true, _safeHomePos: { x: 40, y: 70, z: 40 },
    pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class {} },
    gotoWithTimeout: async (b, g) => { sb.calls.push('walk'); if (o.stuck) return; b.entity.position = V(g.x, g.y, g.z); b.players.NethBot2 = { entity: { position: V(g.x, g.y, g.z) } }; },
    handOffPieces: async (to, p, c) => { sb.calls.push('hand:' + to + ':' + p.join() + (c ? '=' + c.iron_ingot : '')); return o.lost ? { given: 0, reason: 'unconfirmed' } : { given: p.length, by: 'collected' }; },
    receiveGiftFrom: async (d) => { sb.calls.push('receive:' + d); }, _giftRecvBusy: false, isGiftForMe: require('./handoff').isGiftForMe,
    _nearestThreatDist: () => null, _teamSwitchAt: 0, TEAM_SWITCH_COOLDOWN_MS: 180000,
    switchObjective: async (to, why) => { sb.calls.push('switch:' + to + ':' + why); sb.world.objective.type = to; return true; },
    claim: null,
  };
  sb.bot = { username: 'NethBot3', health: 20, entity: { position: V(159, 20, 20) }, players: o.players || {}, chat: (m) => sb.calls.push(m), inventory: { items: () => sb.items } };
  sb.presence = { list: () => sb.mates };
  sb._teamClaims = { tryClaim: (k) => { sb.calls.push('claim:' + k); return true; }, refresh: () => true, release: (k) => sb.calls.push('release:' + k), peek: () => sb.claim };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + BLOCK + '\nglobalThis.G = (n) => eval(n);', sb);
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
  assert.deepStrictEqual(sb.calls.filter((c) => c !== 'beat'), ['craft:iron_chestplate', 'claim:iron:NethBot2', 'mark', 'safe', 'walk',
    'hand:NethBot2:iron_chestplate', 'release:iron:NethBot2', 'return']);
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

test('coéquipier inaccessible ou don perdu : 3 essais bornés puis abandon annoncé, plus de plan', async () => {
  for (const o of [{ stuck: true }, { lost: true }]) {
    const sb = sandbox(Object.assign({ items: [it('iron_chestplate')] }, o));
    for (let i = 0; i < 3; i++) { sb.mates[0].at = sb.t; assert.strictEqual((await sb.G('deliverIronAidSkill')()).ok, false); }
    assert.ok(sb.events.some((e) => e.type === 'iron_aid_give_up' && e.why === 'delivery_failed'));
    sb.mates[0].at = sb.t;
    assert.strictEqual(sb.G('ironAidNow')(true), null);
    assert.ok(sb.t - T0 < 10 * 60000);
  }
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
  assert.deepStrictEqual({ ...sb.G('ironAidBeat')(buildCtxInv(sb.bot)) }, { iron: 7, aidTo: 'NethBot2', aidPieces: ['iron_chestplate'], aidIngots: 0 });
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
  const run = (o, claim) => { const sb = sandbox({ players, ...o }); sb.claim = claim; sb.G('ironAidReceiveTick')(); return sb.calls.join(); };
  assert.strictEqual(run({ worn: FULL.slice(1) }, { by: 'NethBot1' }), 'receive:NethBot1');
  assert.strictEqual(run({ worn: FULL.slice(1) }, null), '');
  assert.strictEqual(run({}, { by: 'NethBot1' }), '');
});

test('index.js : l ancien don à l aveugle du minuteur a disparu, le receveur lit iron:<moi>', () => {
  assert.ok(!/pickDonation\(/.test(SRC));
  assert.match(SRC, /peek\('iron:' \+ bot\.username\)/);
  assert.match(SRC, /ironAid: ironAidForChain\(\)/);
});
