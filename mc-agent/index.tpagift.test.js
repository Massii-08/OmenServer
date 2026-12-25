'use strict';
// DONS PAR /tpa (24/12, parties siteC2) : le VRAI texte d'index.js exécuté dans un bac à sable `vm`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; }
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const mateSrc = () => [grab(/^let _mateIn = [^;]+;/m, '_mateIn'), grab(/^const MATE_IN_MS = [^;]+;/m, 'MATE_IN_MS'), fnSrc('mateArriving')].join('\n');

function warpBox() {
  const listeners = {};
  const sb = {
    clock: 1000, Math, Date: { now: () => sb.clock }, _tpCancelledAt: 0, listeners,
    bot: {
      entity: { position: new Vec3(0, 64, 0) },
      players: { B: { entity: { position: new Vec3(5, 64, 0) } } },
      on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
    },
    sleep: async (ms) => { sb.clock += ms; if (sb.onTick) sb.onTick(); },
    place: (x) => { sb.bot.entity.position = new Vec3(x, 64, 0); for (const f of (listeners.forcedMove || [])) f(); },
  };
  vm.createContext(sb);
  vm.runInContext(fnSrc('awaitWarp'), sb);
  return sb;
}

test('awaitWarp({ to }) : posé par le serveur à côté de l\'équipier, même à 5 blocs → warpé, écouteur retiré', async () => {
  const sb = warpBox();
  sb.onTick = () => { if (sb.clock === 1600) sb.place(4.5); };
  const r = await sb.awaitWarp({ maxMs: 20000, to: 'B' });
  assert.strictEqual(r.warped, true);
  assert.ok(sb.clock - 1000 < 1000, `${sb.clock - 1000} ms`);
  assert.strictEqual(sb.listeners.forcedMove.length, 0);
});

test('awaitWarp({ to }) : l\'équipier passe à 1 bloc sans que le serveur m\'ait posé → pas reconnu', async () => {
  const sb = warpBox();
  sb.onTick = () => { sb.bot.players.B.entity.position = new Vec3(1, 64, 0); };
  assert.strictEqual((await sb.awaitWarp({ maxMs: 3000, to: 'B' })).warped, false);
  assert.strictEqual(sb.listeners.forcedMove.length, 0);
});

test('awaitWarp sans `to` : inchangé, un saut de 5 blocs n\'est pas un warp et rien n\'est écouté', async () => {
  const sb = warpBox();
  sb.onTick = () => { if (sb.clock === 1600) sb.place(5); };
  assert.strictEqual((await sb.awaitWarp({ maxMs: 3000 })).warped, false);
  assert.strictEqual(sb.listeners.forcedMove, undefined);
});

test('awaitWarp({ to }) : écouteur retiré aussi sur annulation', async () => {
  const sb = warpBox();
  sb.onTick = () => { sb._tpCancelledAt = sb.clock; };
  assert.strictEqual((await sb.awaitWarp({ maxMs: 3000, to: 'B' })).cancelled, true);
  assert.strictEqual(sb.listeners.forcedMove.length, 0);
});

function squadBox(fn) {
  const sb = {
    clock: 100000, said: [], Math, Date: { now: () => sb.clock },
    REGROUP: true, presence: { list: () => [] }, isLumberjackObjective: () => false, regroupNightGuard: async () => false,
    armorNeed: () => 1, buildCtxInv: () => ({}), _wornArmor: () => new Set(), _zoneIronMined: 0, _curGoal: null, noteSquadSkip: () => {},
    _stillBusy: false, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false, _migrating: false, _escaping: false, _deathDebtBusy: false,
    _foodTripBusy: false, _exploreBusy: false, _caveTripBusy: false, _craftDepth: 0, _skelRushBusy: false, _huntCookBusy: 0,
    _lastSquadAt: 0, _squadSkipWhy: null, _lastRegroupAt: 0,
    squadTarget: ({ busy }) => (busy ? null : { name: 'B', dist: 100 }), pickRegroupTarget: () => ({ name: 'B', dist: 100 }),
    isAllowed: () => true, whitelist: [], emit: () => {}, stopMotion: () => {}, awaitWarp: async () => ({ warped: true }),
    bot: { username: 'moi', entity: { position: new Vec3(0, 64, 0) }, chat: (m) => sb.said.push(m) },
  };
  vm.createContext(sb);
  vm.runInContext([mateSrc(), fnSrc(fn)].join('\n'), sb);
  return sb;
}

test('trySquad : un équipier arrive → aucun /tpa pendant 10 s, puis il repart', async () => {
  const sb = squadBox('trySquad');
  vm.runInContext("_mateIn = { who: 'C', at: Date.now() }", sb);
  await sb.trySquad();
  sb.clock += 9000; await sb.trySquad();
  assert.deepStrictEqual(sb.said, []);
  sb.clock += 1001; await sb.trySquad();
  assert.deepStrictEqual(sb.said, ['/tpa B']);
});

test('tryRegroup : un équipier arrive → busy, puis il repart', async () => {
  const sb = squadBox('tryRegroup');
  sb.REGROUP = true;
  vm.runInContext("_mateIn = { who: 'C', at: Date.now() }", sb);
  assert.strictEqual((await sb.tryRegroup()).reason, 'busy');
  sb.clock += 10001;
  assert.strictEqual((await sb.tryRegroup()).ok, true);
  assert.deepStrictEqual(sb.said, ['/tpa B']);
});

test('peerWoodGiftStep : un équipier arrive → rien, et le délai de 15 s n\'est pas consommé', async () => {
  const sb = {
    Date, IS_MAPPER: false, isLumberjackObjective: () => false, presence: {}, _teamClaims: {},
    _peerGiftCheckAt: 0, PEER_GIFT_CHECK_MS: 15000, _migrating: false, swallow: () => {}, mateArriving: () => 'C',
  };
  vm.createContext(sb);
  vm.runInContext(fnSrc('peerWoodGiftStep'), sb);
  assert.strictEqual(await sb.peerWoodGiftStep(0), null);
  assert.strictEqual(sb._peerGiftCheckAt, 0);
});

test('source : /tpaccept d\'un demandeur de confiance pose `_mateIn`', () => {
  assert.match(SRC, /bot\.chat\('\/tpaccept'\);[^\n]*\n(?:[^\n]*\n){0,2}[^\n]*_mateIn = \{ who: tpWho, at: Date\.now\(\) \}/);
});

test('source : les six envois de dons et la descente rejointe (joinDeepStep) passent `to` à awaitWarp, et eux seuls', () => {
  const calls = SRC.match(/awaitWarp\(\{ maxMs: \d+, to[^}]*\}\)/g) || [];
  assert.deepStrictEqual(calls.map((c) => c.replace(/.*, (to[^}]*?) \}\)/, '$1')).sort(),
    ['to', 'to', 'to', 'to', 'to', 'to: pick.to', 'to: pick.to'].sort());
});

// Entre le choix d'un but et son lancement (faim, four, forge, remises), `_curGoal` est encore vide (24/12).
const prepSrc = () => [grab(/^let _goalRuns = [^;]+;/m, '_goalRuns'), grab(/^async function runPlannedGoal\([^\n]*$/m, 'runPlannedGoal'), fnSrc('goalPrepNow')].join('\n');
function prepBox(fn) {
  const sb = squadBox(fn);
  Object.assign(sb, { _curGoal: null, isMiningGoal: () => false });
  vm.runInContext(prepSrc(), sb);
  return sb;
}

test('trySquad : but choisi mais pas lancé → aucun /tpa ; lancé ou aucun but → /tpa', async () => {
  const sb = prepBox('trySquad');
  vm.runInContext('_goalRuns = 1', sb);
  await sb.trySquad();
  assert.deepStrictEqual(sb.said, []);
  sb._curGoal = { name: 'logs' };
  await sb.trySquad();
  assert.deepStrictEqual(sb.said, ['/tpa B']);
  const idle = prepBox('trySquad');
  await idle.trySquad();
  assert.deepStrictEqual(idle.said, ['/tpa B']);
});

test('tryRegroup : but choisi mais pas lancé → busy en périodique ; après une mort, inchangé', async () => {
  const sb = prepBox('tryRegroup');
  vm.runInContext('_goalRuns = 1', sb);
  assert.strictEqual((await sb.tryRegroup({ periodic: true })).reason, 'busy');
  assert.strictEqual((await sb.tryRegroup()).ok, true);
  assert.deepStrictEqual(sb.said, ['/tpa B']);
});

test('runPlannedGoal : `_goalRuns` revient à 0 après un succès et après une exception', async () => {
  let seen = null;
  const sb = { runSkillWithTelemetry: async (g) => { seen = vm.runInContext('_goalRuns', sb); if (g.boom) throw new Error('boom'); return 'ok'; }, _curGoal: null };
  vm.createContext(sb);
  vm.runInContext(prepSrc(), sb);
  assert.strictEqual(await sb.runPlannedGoal({}), 'ok');
  assert.deepStrictEqual([seen, vm.runInContext('_goalRuns', sb)], [1, 0]);
  await assert.rejects(sb.runPlannedGoal({ boom: true }), /boom/);
  assert.strictEqual(vm.runInContext('_goalRuns', sb), 0);
});

test('source : les trois lancements du planner passent par runPlannedGoal', () => {
  assert.doesNotMatch(SRC, /runSkill: \(g\) => runSkillWithTelemetry\(g\)/);
  assert.strictEqual((SRC.match(/runSkill: \(g\) => runPlannedGoal\(g\)/g) || []).length, 2);
  assert.match(SRC, /const r = await runPlannedGoal\(g\);/);
});
