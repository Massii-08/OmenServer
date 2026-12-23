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
