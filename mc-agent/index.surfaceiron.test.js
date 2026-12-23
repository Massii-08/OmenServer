'use strict';
// Le donneur remonte au fer connu (23/12) : les vraies fonctions d'index.js, avec le vrai mountainIron.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function fnSrc(name) {
  const m = SRC.match(new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}$', 'm'));
  assert.ok(m, name + ' introuvable');
  return m[0];
}
const ORES = [[78, 99, 43], [77, 99, 43], [78, 99, 44], [77, 99, 44]].map(([x, y, z]) => ({ material: 'iron_ore', x, y, z, wet: false }));

function world(o = {}) {
  const sb = { events: [], calls: [], t: 1e9, inv: { raw_iron: 1 }, Number, Math, Infinity,
    bot: { username: 'NethBot2', health: 20, food: 17, blockAt: () => (o.gone ? { name: 'air' } : null), entity: { position: { x: 214, y: 12, z: 100 } }, time: { timeOfDay: o.tod == null ? 1500 : o.tod } },
    world: { objective: { type: o.objective || 'iron_help' } }, _ironAid: { need: 7 }, _safeHomePos: { x: 86, y: 65, z: 21 }, MOUNTAIN_CACHE_MS: 30000,
    _surfaceIron: { at: 0, target: null, tripAt: -Infinity }, _mountainCache: {}, mountainIronPick: require('./mountainIron'),
    safeHomeVeto: () => (o.camped ? { veto: true } : null), _caveWorldOres: () => (o.noMap ? [] : ORES), _ownIron: new Map(), OWN_IRON_MAX: 600, vec3Lib: (x, y, z) => ({ x, y, z }), _caveInvTier: () => 2, loadBaseState: () => ({}), _teamClaims: null,
    swallow: (c, e) => { throw e; }, emit: (e) => sb.events.push(e), markWorkBeforeTrip: (w) => sb.calls.push('mark'), HOME_SAFE: 'safe', _lifeGen: 1,
    safeWarpHome: async (n, x) => { sb.calls.push('safe:' + x.ctx); if (o.dies) sb._lifeGen++; else sb.bot.entity.position = { x: 86, y: 65, z: 21 }; return { warped: !o.dies }; },
    lifeStale: (g) => g !== sb._lifeGen, sleep: async () => {}, mountainIronForPlanner: () => (o.blind ? null : { x: 1 }), buildCtxInv: () => sb.inv,
    _wornArmor: () => new Set(Array.from({ length: o.worn || 0 }, (_, i) => i)), _mountainNoteTried: (k, w) => sb.calls.push('tried:' + w),
    helpIronLeftNow: () => (sb.left == null ? 6 : sb.left), ironCaveWatch: () => () => !!sb.cave,
    isNight: (b) => b.time.timeOfDay >= 12800 && b.time.timeOfDay < 23200, Date: { now: () => sb.t } };
  vm.createContext(sb);
  vm.runInContext(['noteOwnIron', 'forgetGoneIron', 'surfaceIronForPlanner', 'surfaceIronTripSkill', 'donorStaysUp', 'helpDeepStop'].map(fnSrc).join('\n'), sb);
  return sb;
}

test('au fond, de jour : une cible ; il rentre une fois, puis se repose 6 min', async () => {
  const sb = world();
  assert.strictEqual(sb.surfaceIronForPlanner().count, 4);
  assert.strictEqual((await sb.surfaceIronTripSkill()).ok, true);
  assert.deepStrictEqual(sb.calls, ['mark', 'safe:surface_iron']);
  assert.strictEqual(sb.events[0].seen, true);
  sb.bot.entity.position = { x: 214, y: 12, z: 100 };
  sb.t += 60000;
  assert.strictEqual(sb.surfaceIronForPlanner(), null);
  sb.t += 6 * 60000;
  assert.ok(sb.surfaceIronForPlanner());
});

test('hors entraide, la nuit, base campée : rien ; mort en route : le skill rend la main', async () => {
  assert.strictEqual(world({ objective: 'iron_armor' }).surfaceIronForPlanner(), null);
  assert.strictEqual(world({ tod: 15000 }).surfaceIronForPlanner(), null);
  assert.strictEqual(world({ camped: true }).surfaceIronForPlanner(), null);
  assert.strictEqual((await world({ dies: true }).surfaceIronTripSkill()).reason, 'cancelled');
});

test('la galerie du donneur s arrête au compte, ou à l aube quand le fer de montagne redevient accessible', () => {
  const sb = world({ tod: 22000 });
  const stop = sb.helpDeepStop(6);
  assert.strictEqual(stop(), false);
  sb.inv = { raw_iron: 5, iron_ingot: 2 };
  assert.strictEqual(stop(), true);
  sb.inv = { raw_iron: 1 };
  sb.bot.time.timeOfDay = 23300;
  sb.t += 31000;
  assert.strictEqual(stop(), true);
});

// 23/12, carteC7/NethBot1 : 15,8 min de galerie, arrêt calculé au départ ; ni quatre fers en poche ni une grappe en vue ne la coupaient.
test('la galerie d un donneur suit le plan du moment : pièce payée, plus personne à aider, ou grappe apparue → il sort', () => {
  const sb = world({ tod: 15000 });
  const stop = sb.helpDeepStop(8);
  assert.strictEqual(stop(), false);
  sb.left = 0;
  assert.strictEqual(stop(), true);
  sb.left = 5; sb.cave = true;
  assert.strictEqual(stop(), true);
});

test('donorStaysUp : de jour avec du fer en vue seulement', () => {
  assert.strictEqual(world().donorStaysUp(), true);
  assert.strictEqual(world({ tod: 15000 }).donorStaysUp(), false);
  assert.strictEqual(world({ blind: true }).donorStaysUp(), false);
});

// 23/12 : la nuit prenait 11 minutes sur 20 au donneur, qui porte pourtant ses 4 pièces ; et deux remontées pour le même minerai jamais revu.
test('4 pièces portées : la nuit n arrête ni la remontée au fer connu ni la suite sur place ; rentré sans le revoir → mis de côté', async () => {
  assert.ok(world({ tod: 15000, worn: 4 }).surfaceIronForPlanner());
  assert.strictEqual(world({ tod: 15000, worn: 4 }).donorStaysUp(), true);
  const sb = world({ blind: true });
  assert.strictEqual((await sb.surfaceIronTripSkill()).ok, true);
  assert.deepStrictEqual(sb.calls, ['mark', 'safe:surface_iron', 'tried:unseen']);
  assert.strictEqual(sb.events[0].seen, false);
});

test('sans carte partagée (banc) : ce que le bot a vu lui-même suffit ; ce qui a été miné s oublie à l arrivée', async () => {
  const sb = world({ noMap: true, gone: true });
  assert.strictEqual(sb.surfaceIronForPlanner(), null);
  sb.noteOwnIron(ORES.concat([{ material: 'iron_ore', x: 1, y: 12, z: 1 }, { material: 'coal_ore', x: 1, y: 90, z: 1 }, { material: 'iron_ore', x: 80, y: 90, z: 20, wet: true }]));
  assert.strictEqual(sb._ownIron.size, 4);
  sb.t += 31000;
  assert.strictEqual(sb.surfaceIronForPlanner().count, 4);
  await sb.surfaceIronTripSkill();
  assert.strictEqual(sb._ownIron.size, 0);
  assert.match(SRC, /createSurvey\(\{[^\n]*noteOwnIron\(e\.ores\)/);
});

test('branchement : la galerie d un donneur reçoit helpDeepStop', () => {
  assert.match(fnSrc('runGoalSkill'), /'iron_help' && stopOre[\s\S]{0,80}helpDeepStop\(stopOre\.count\)/);
});
