'use strict';
// LE DONNEUR (23/12) : un bot complet sert ses coéquipiers jusqu'au bout. Le vrai code d'index.js, chargé dans un bac à
// sable strict, et des situations relevées dans les parties carteC7, carteC9, carteC1, escp1 et aprp1.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const T0 = 1_800_000_000_000;
const FULL = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `function ${name} introuvable dans index.js`);
  return m[0];
};
const between = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return SRC.slice(i, j); };
const V = (x, y, z) => ({ x, y, z });

// ─── LA LIMITE DE DISTANCE À LA BASE ────────────────────────────────────────────────────────────
// carteC9/NethBot1 : base (98,78), four chargé de 8 fers à (-35,64,195) à 40,61 min ; ramené à la base 12 s plus tard.
function leash(o = {}) {
  const sb = {
    events: [], warps: [], Date: { now: () => T0 }, Math, Set, Number,
    emit: (e) => sb.events.push(e), swallow: (c, e) => { throw e; },
    CONFINE: null, _confineDyn: { x: 98, z: 78, radius: 140 }, _anchorSet: true, NO_GIVE: true, IS_MAPPER: false,
    world: { objective: { type: o.objective || 'iron_help', status: 'in_progress' } },
    bot: { username: 'NethBot1', health: 20, entity: { position: V(-35, 64, 195) } },
    diamondFreeNow: () => false, _campEstablished: true, tryEstablishCamp: async () => {}, confineWithSquad: () => false,
    _stillBusy: false, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false, _nightHold: 0, _migrating: false, _escaping: false,
    _deathDebtBusy: false, _foodTripBusy: false, _exploreBusy: false, _skelRushBusy: false, _huntCookBusy: 0, _confineGraceUntil: 0,
    _lastConfineEnforceAt: 0, _lastConfineSquadHoldAt: 0, shouldEnforceConfine: require('./confine').shouldEnforceConfine, CONFINE_HOME: 'safe',
    _furnaceJob: null, _furnaceJobBusy: false, _ironAidBusy: false, _rdvBusy: false, _caveTripBusy: false, _mountainBusy: false, atWorkSite: () => false, _workSet: false, _workPos: null,
    furnaceJobNear: () => o.near !== false, _wornArmor: () => new Set(o.worn || FULL),
    safeWarpHome: async (n, x) => { sb.warps.push(n + ':' + x.ctx); return { warped: true }; },
    setInterval: (f) => { sb.tick = f; },
  };
  Object.assign(sb, o.set || {});
  vm.createContext(sb);
  const hold = SRC.includes('function confineHoldWhy()') ? fnSrc('confineHoldWhy') : '';
  vm.runInContext("'use strict';\n" + hold + '\n' + between('setInterval(() => {\n  try {\n    const conf = CONFINE', '// VERDICT DE ZONE (Massii 27/07)'), sb);
  return sb;
}

test('carteC9/NethBot1 40,6 : 8 fers cuisent à 177 blocs de la base → aucun rappel', () => {
  const job = { pos: V(-35, 64, 195), count: 8, at: T0 - 12000, readyAt: T0 + 70000 };
  for (const worn of [FULL, FULL.slice(1)]) {
    const sb = leash({ worn, set: { _furnaceJob: job } });
    sb.tick();
    assert.deepStrictEqual([sb.warps, sb.events], [[], []], worn.length + ' pièces');
  }
});

test('une remise, un ramassage de four, un rendez-vous ou un filon en cours : jamais coupés', () => {
  for (const k of ['_ironAidBusy', '_furnaceJobBusy', '_rdvBusy', '_caveTripBusy', '_mountainBusy']) {
    const sb = leash({ objective: 'iron_armor', worn: FULL.slice(2), set: { [k]: true } });
    sb.tick();
    assert.deepStrictEqual(sb.warps, [], k);
  }
});

test('un donneur en 4/4 choisit où il mine ; un bot qui s arme, sans rien en cours, est toujours ramené', () => {
  const donor = leash();
  donor.tick();
  assert.deepStrictEqual(donor.warps, []);
  for (const o of [{ objective: 'iron_armor', worn: FULL.slice(2) },
    { objective: 'iron_armor', worn: FULL.slice(2), near: false, set: { _furnaceJob: { pos: V(90, 60, 70), count: 4 } } }]) {
    const sb = leash(o);
    sb.tick();
    assert.deepStrictEqual(sb.warps, ['safe:confine_enforce']);
    assert.deepStrictEqual(sb.events.map((e) => [e.type, e.dist]), [['confine_enforce', 177]]);
  }
});

test('le retour forcé passe par le four avant le /home', () => {
  assert.match(fnSrc('safeWarpHome'), /confine_enforce[^\n]*\.test\(opts\.ctx[^\n]*furnaceBeforeLeaving/);
});

// ─── LA NUIT D'UN DONNEUR BLESSÉ ──────────────────────────────────────────────────────────────
// carteC2/NethBot1, 31,23 min : 4 pièces, 8,1 PV, de nuit à la base, deux coéquipiers à équiper. Un trou jusqu'à l'aube :
// 8,2 min. Le même bot nu serait redescendu à la mine.
function nuit(o = {}) {
  const sb = {
    events: [], warps: [], stairs: 0, swallow: (c, e) => { throw e; }, Date: { now: () => T0 }, Math, Object,
    emit: (e) => sb.events.push(e), taskToken: { cancelled: false }, IS_MAPPER: false, HOME_WORK: 'work',
    bot: { health: o.hp == null ? 8.1 : o.hp, inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] }, entity: { position: V(105, 62, 83) } },
    _wornArmor: () => new Set(FULL.slice(0, o.worn == null ? 4 : o.worn)), _recentDeathPositions: () => [],
    loadBaseState: () => ({ workDepth: o.noWork ? null : { x: 105, y: 9, z: 108, at: T0 - 60000 } }), _nightId: () => 1,
    isInWater: () => false, isLumberjackObjective: () => false, nightDeep: require('./nightDeep'),
    _duskDeepTriedNight: null, _workSet: true, _workPos: null, _nightWork: null, _stairDepth: 0, _botXZ: () => ({ x: 105, z: 108 }),
    furnaceBeforeLeaving: async () => { sb.warps.push('four'); }, awaitWarp: async () => {}, sleep: async () => {}, nightTorch: async () => true,
    homewarp: { goHome: (b, n) => { sb.warps.push(n); b.entity.position = V(105, 9, 108); return true; } },
    tryNightWork: async () => { sb.stairs++; return true; },
  };
  vm.createContext(sb);
  vm.runInContext(`'use strict';\n${fnSrc('_duskDeepStep')}\nthis.step = _duskDeepStep;`, sb);
  return sb;
}

test('donneur blessé dehors la nuit : son four repris, puis la mine par /home work, pas un trou jusqu à l aube', async () => {
  const sb = nuit();
  assert.strictEqual(await sb.step({ night: true, dusk: false, underground: false, lowHp: true }), true);
  assert.deepStrictEqual(sb.warps, ['four', 'work']);
  assert.strictEqual(sb.events[0].type, 'night_go_deep');
  assert.strictEqual(sb.events[0].who, 'hurt');
  assert.strictEqual(sb.events[1].type, 'deep_work_landed');
  const stairs = nuit({ noWork: true });
  assert.strictEqual(await stairs.step({ night: true, lowHp: true }), true);
  assert.strictEqual(stairs.stairs, 1, 'sans chantier connu : l escalier');
  const naked = nuit({ worn: 0 });
  await naked.step({ night: true, lowHp: true });
  assert.strictEqual(naked.events[0].who, 'naked', 'le bot nu garde son étiquette');
  assert.strictEqual(await nuit({ worn: 3 }).step({ night: true, lowHp: true }), false, '2 ou 3 pièces : rien ne change ici');
});
