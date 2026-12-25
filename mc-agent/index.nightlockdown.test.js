'use strict';
// CÂBLAGE de la DISCIPLINE DE NUIT (19/10 soir, run « de zéro » world_oct9 : 33 morts en 35 min, l'essentiel
// la nuit, flotte partie de zéro donc nue).
//
// La LOGIQUE est testée ailleurs : les décisions pures dans caution.test.js (nightLockdown,
// nightPlannerStep, lockdownShelterNote), l'abri quitté dans skills/shelter.test.js + test/shelter.test.js.
// Ici, la GLUE de index.js — exactement l'endroit où ce projet a déjà perdu des fonctionnalités sans une
// seule erreur (pièges #56/#61 : une garde ajoutée à un seul chemin, un `let` dans onSpawn lu par un timer).
// Technique (cf. index.spawnflee.test.js) : on EXTRAIT le texte réel des fonctions de index.js et on
// l'EXÉCUTE dans un bac à sable `vm` strict dont le seul contenu est ce que le module fournit vraiment au
// niveau module — un identifiant oublié lève une ReferenceError ici, pas en prod.
//
// Ce que ce fichier PROUVE, chemin par chemin, pour un bot NU de NUIT :
//   - squad / regroupement : aucun /tpa ne part ;
//   - entraide de combat : n'engage pas (et le DIT, 1×/min) ;
//   - planner : lance l'abri AU LIEU du skill, le reprend après une interruption, n'en creuse pas un 2e ;
//   - abri : l'écart de 10 min est levé (20 s), un 2e appelant rejoint l'abri en cours ;
//   - quête de nourriture, trajet bois, /tpa vers un cartographe : retenus.
// …et que RIEN ne change pour un bot armé (≥ 2 pièces) ou de jour.

const NW = require('./nightWork');
const FR = require('./freeRoam');   // diamant complet = libre la nuit (24/10)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const C = require('./caution');
const FG = require('./foodGate');
const HF = require('./hungerFirst');
const SH = require('./skills/shelter');
const R = require('./regroup');
const TW = require('./teamwork');
const { DEFENSIVE_HEALTH, isFleeOnlyMob } = require('./reflexes');

function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
/** Une fonction déclarée au niveau MODULE (colonne 0) — `^}` ferme la fonction, jamais un bloc interne. */
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);
const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = () => new Promise((r) => setImmediate(r));

const T0 = 1_700_000_000_000;
const NIGHT = 18000;
const DAY = 6000;
const PIECES = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];

/**
 * Bac à sable = le niveau MODULE de index.js, réduit à ce que la discipline de nuit lit : le bot (heure,
 * position, pièces portées), la vraie décision pure (caution) et les deux helpers communs RÉELS
 * (nightLockdownNow, nightGateNote). `extra` complète par chemin testé.
 */
function sandbox({ worn = 0, timeOfDay = NIGHT, day = 4, pos = { x: 0, y: 70, z: 0 }, clock = { t: T0 }, bot: botOver = {}, ...extra } = {}) {
  const chat = [];
  const bot = Object.assign({
    username: 'NethBot3',
    time: timeOfDay == null ? undefined : { timeOfDay, day },
    entity: pos && { position: pos },
    health: 20,
    food: 20,
    players: {},
    chat: (m) => chat.push(m),
    nearestEntity: () => null,
  }, botOver);
  const sb = {
    events: [], chat, clock, bot, calls: [],
    _lifeGen: 0, lifeStale: (g) => g != null && g !== sb._lifeGen, dropStaleTask: () => ({ ok: false, reason: 'cancelled', stale: true }),   // génération de vie (index.lifegen.test.js)
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t },
    setTimeout: () => 0,
    _wornN: worn,
    _wornArmor: () => new Set(PIECES.slice(0, sb._wornN)),
    isNight: SH.isNight, diamondFree: FR.diamondFree, cautionNight: FR.cautionNight,
    nightLockdown: C.nightLockdown, nightPlannerStep: C.nightPlannerStep, lockdownShelterNote: C.lockdownShelterNote,
    NIGHT_SHELTER_GAP_MS: C.NIGHT_SHELTER_GAP_MS, NIGHT_UNDERGROUND_Y: C.NIGHT_UNDERGROUND_Y,
    regroupCaution: C.regroupCaution,
    _nightGateAt: {},
    // NUIT AU TRAVAIL (21/10) : le VRAI relevé « sous terre » ; la descente elle-même est testée dans
    // index.nightwork.test.js — ici elle échoue (false) pour garder le comportement historique de l'abri.
    nightUnderground: NW.nightUnderground, nightDeferGoal: NW.nightDeferGoal, _nightWork: null,
    _nightDeferReturnAt: {}, NIGHT_DEFER_RETURN_MS: 30000,
    tryNightWork: async () => false,
    _furnaceJob: null, FURNACE_JOB_KEEP_SKILLS: new Set(), finishFurnaceJob: async () => {}, cookBetweenGoals: async () => {},
    ...extra,
  };
  sb.swallow = sb.swallow || (() => {}); sb.boundedTask = sb.boundedTask || (async (start) => start(sb.taskToken));   // audit 22/12
  vm.createContext(sb);
  run(sb, fnSrc('_nightId'));
  run(sb, fnSrc('nightUndergroundNow'));
  run(sb, fnSrc('diamondFreeNow'));
  run(sb, fnSrc('cautionNightNow'));
  run(sb, fnSrc('nightLockdownNow'));
  run(sb, fnSrc('nightGateNote'));
  return sb;
}
const ofType = (sb, type) => sb.events.filter((e) => e.type === type);

// ═════════════════════ 0. niveau MODULE : tout ce qu'un timer lit (piège #56) ═══════════════════════
test('index.js : l état de la discipline de nuit est déclaré au NIVEAU MODULE (lu par des timers ET le planner)', () => {
  for (const decl of [/^let _shelterInFlight = null;/m, /^let _nightHold = 0;/m, /^let _lockdownShelters = null;/m,
    /^const _nightGateAt = \{\};/m, /^let _assistBusy = false;/m, /^let _lastAssistAt = 0;/m,
    /^const NIGHT_HOLD_POLL_MS = /m, /^const NIGHT_HOLD_MAX_MS = /m]) {
    assert.match(SRC, decl);
  }
  for (const name of ['nightLockdownNow', 'nightGateNote', 'holdForNight', 'teamAssistTick', 'foodRunTick', 'woodTripWanted']) {
    assert.ok(fnSrc(name), name);
  }
  // l'ancien état de l'entraide DANS onSpawn a disparu (sinon deux compteurs, dont un mort)
  assert.strictEqual((SRC.match(/let _assistBusy = false;/g) || []).length, 1);
});

// ═════════════════════ 1. le prédicat commun, sur l'état réel ══════════════════════════════════════
test('nightLockdownNow : nu (0-1 pièce) + nuit CONNUE → vrai ; 2 pièces, jour, heure inconnue → faux', () => {
  assert.strictEqual(sandbox({ worn: 0 }).nightLockdownNow(), true);
  assert.strictEqual(sandbox({ worn: 1 }).nightLockdownNow(), true);
  assert.strictEqual(sandbox({ worn: 2 }).nightLockdownNow(), false, 'armé : comportement inchangé');
  assert.strictEqual(sandbox({ worn: 0, timeOfDay: DAY }).nightLockdownNow(), false);
  assert.strictEqual(sandbox({ worn: 0, timeOfDay: null }).nightLockdownNow(), false, 'bot.time pas encore livré');
  const sb = sandbox({ worn: 0 });
  sb.bot.time.timeOfDay = null;
  assert.strictEqual(sb.nightLockdownNow(), false);
});

test('nightLockdownNow : inventaire illisible → 0 pièce = prudent (lockdown la nuit)', () => {
  const sb = sandbox();
  sb._wornArmor = () => { throw new Error('slots'); };
  assert.strictEqual(sb.nightLockdownNow(), true);
});

test('nightGateNote : 1 event `night_gate` par routine et par minute (un gate muet = une fonctionnalité morte)', () => {
  const sb = sandbox();
  assert.strictEqual(sb.nightGateNote('team_assist', { mob: 'zombie' }), true);
  assert.strictEqual(sb.nightGateNote('team_assist'), false);
  assert.strictEqual(sb.nightGateNote('food_run'), true, 'chaque routine a son propre compteur');
  sb.clock.t += 60000;
  assert.strictEqual(sb.nightGateNote('team_assist'), true);
  assert.deepStrictEqual(plain(sb.events.map((e) => [e.what, e.mob || null])),
    [['team_assist', 'zombie'], ['food_run', null], ['team_assist', null]]);
});

// ═════════════════════ 2. squad / regroupement : aucun /tpa (regroupCaution, étendu) ═══════════════
function squadSandbox(opts = {}) {
  const shelters = [];
  const sb = sandbox(Object.assign({
    REGROUP: true,
    presence: { list: () => [{ name: 'NethBot1', role: 'worker', x: 300, y: 70, z: 0, at: T0 }] },
    armorNeed: () => 1, buildCtxInv: () => ({}),
    _stillBusy: false, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false,
    _migrating: false, _escaping: false, _deathDebtBusy: false, _foodTripBusy: false, _exploreBusy: false, _skelRushBusy: false, _zoneIronMined: 0, _craftDepth: 0, _huntCookBusy: 0,
    _caveTripBusy: false, isMiningGoal: R.isMiningGoal,
    _lastSquadAt: 0, _lastRegroupAt: 0, _curGoal: null, _squadSkipWhy: null, _squadSkipAt: 0,
    isLumberjackObjective: () => false,   // bûcheron d'équipe (20/10) : hors sujet ici
    squadTarget: R.squadTarget, pickRegroupTarget: R.pickRegroupTarget,
    isAllowed: () => true, whitelist: null,
    stopMotion() {}, awaitWarp: async () => ({ warped: true }),
    isInWater: () => false,
    maybeNightShelter: async (proactive, o) => { shelters.push({ proactive, opts: o }); return true; },
    shelters,
  }, opts));
  run(sb, fnSrc('regroupNightGuard'));
  run(sb, fnSrc('noteSquadSkip'));
  run(sb, fnSrc('trySquad'));
  run(sb, fnSrc('tryRegroup'));
  return sb;
}

test('SQUAD : nu de nuit → AUCUN /tpa vers le chef ; on s abrite (forcé) à la place', async () => {
  const sb = squadSandbox({ worn: 0 });
  assert.deepStrictEqual(plain(await sb.trySquad()), { ok: false, reason: 'night_shelter' });
  assert.deepStrictEqual(sb.chat, [], 'pas un seul /tpa');
  assert.strictEqual(ofType(sb, 'squad_join').length, 0);
  assert.deepStrictEqual(plain(sb.shelters), [{ proactive: true, opts: { force: true } }]);
  assert.strictEqual(ofType(sb, 'regroup_caution').length, 1);
});

test('REGROUPEMENT : nu de nuit → AUCUN /tpa non plus (même garde, regroupNightGuard)', async () => {
  const sb = squadSandbox({ worn: 1 });
  assert.deepStrictEqual(plain(await sb.tryRegroup()), { ok: false, reason: 'night_shelter' });
  assert.deepStrictEqual(sb.chat, []);
  assert.strictEqual(ofType(sb, 'regroup_tpa').length, 0);
});

test('SQUAD : nu de nuit DANS L EAU → toujours pas de /tpa, et l abri n est pas forcé (le sauvetage garde la main)', async () => {
  const sb = squadSandbox({ worn: 0, isInWater: () => true });
  await sb.trySquad();
  assert.deepStrictEqual(sb.chat, []);
  assert.deepStrictEqual(plain(sb.shelters), [{ proactive: true, opts: {} }]);
});

test('SQUAD / REGROUPEMENT : armé (2 pièces) de nuit, ou nu de JOUR → le /tpa part comme avant', async () => {
  const armed = squadSandbox({ worn: 2 });
  assert.deepStrictEqual(plain(await armed.trySquad()), { ok: true });
  assert.deepStrictEqual(armed.chat, ['/tpa NethBot1']);
  const dayNude = squadSandbox({ worn: 0, timeOfDay: DAY });
  await dayNude.tryRegroup();
  assert.deepStrictEqual(dayNude.chat, ['/tpa NethBot1']);
  assert.strictEqual(dayNude.shelters.length, 0);
});

// 22/10 (chrono world_oct22) : le regroupement PÉRIODIQUE (timer d'équipe) arrachait les bots en plein
// trajet de grotte (→ faux `unreachable` → disjoncteur iron_cave 2 h) et en pleine migration.
test('REGROUPEMENT périodique : trajet de grotte / migration / but de minage → aucun /tpa ; après mort : seul le trajet de grotte bloque', async () => {
  const cave = squadSandbox({ worn: 0, timeOfDay: DAY, _caveTripBusy: true });
  assert.deepStrictEqual(plain(await cave.tryRegroup({ periodic: true })), { ok: false, reason: 'busy' });
  const mig = squadSandbox({ worn: 0, timeOfDay: DAY, _migrating: true });
  assert.deepStrictEqual(plain(await mig.tryRegroup({ periodic: true })), { ok: false, reason: 'busy' });
  const mine = squadSandbox({ worn: 0, timeOfDay: DAY });
  run(mine, "_curGoal = { name: 'iron_cave', skill: 'caveIron', at: 0 }");
  assert.deepStrictEqual(plain(await mine.tryRegroup({ periodic: true })), { ok: false, reason: 'busy' });
  assert.deepStrictEqual(cave.chat.concat(mig.chat, mine.chat), []);
  // Après mort (handler spawn, sans opts) : le /tpa part toujours… sauf si un trajet de grotte a déjà
  // repris (NethBot1 22/10 : téléporté à 593 blocs en plein escalier).
  const dead = squadSandbox({ worn: 0, timeOfDay: DAY, _migrating: true });
  await dead.tryRegroup();
  assert.deepStrictEqual(dead.chat, ['/tpa NethBot1']);
  const deadCave = squadSandbox({ worn: 0, timeOfDay: DAY, _caveTripBusy: true });
  assert.deepStrictEqual(plain(await deadCave.tryRegroup()), { ok: false, reason: 'busy' });
  assert.deepStrictEqual(deadCave.chat, []);
  // Libre, de jour, but hors minage → le /tpa périodique part comme avant.
  const free = squadSandbox({ worn: 0, timeOfDay: DAY });
  await free.tryRegroup({ periodic: true });
  assert.deepStrictEqual(free.chat, ['/tpa NethBot1']);
});

test('SQUAD : trajet de grotte en cours → aucun /tpa (même garde que les autres tâches longues)', async () => {
  const sb = squadSandbox({ worn: 2, timeOfDay: DAY, _caveTripBusy: true });
  await sb.trySquad();
  assert.deepStrictEqual(sb.chat, []);
});

// 25/12 : le verrou d'urgence est rendu dès l'arrivée au /home ; ce qui emmènerait le blessé ailleurs garde ses douze secondes.
test('SQUAD / REGROUPEMENT / ENTRAIDE : rentré par une fuite il y a moins de 12 s → il reste chez lui ; ensuite, ou dans une autre vie, il repart', async () => {
  const rentre = () => {
    const sb = squadSandbox({ worn: 2, timeOfDay: DAY, homewarp: require('./homewarp'), _homeRest: { at: T0, life: 0 } });
    run(sb, fnSrc('justFled'));
    return sb;
  };
  const sb = rentre();
  sb.clock.t = T0 + 11999;
  assert.deepStrictEqual(plain(await sb.trySquad()), { ok: false, reason: 'no_need' });
  assert.deepStrictEqual(plain(await sb.tryRegroup({ periodic: true })), { ok: false, reason: 'busy' });
  assert.deepStrictEqual(sb.chat, []);
  sb.clock.t = T0 + 12000;
  await sb.trySquad();
  assert.deepStrictEqual(sb.chat, ['/tpa NethBot1']);
  const mort = rentre();
  mort._lifeGen = 1;
  await mort.trySquad();
  assert.deepStrictEqual(mort.chat, ['/tpa NethBot1'], 'cette fuite était celle d une autre vie');
  assert.match(fnSrc('teamAssistTick'), /justFled\(\)/, 'ni au secours d un autre');
});

test('timer d\'équipe : appelle tryRegroup en mode périodique', () => {
  assert.match(SRC, /await tryRegroup\(\{ periodic: true \}\);/);
});

// 21/10 : le mineur au fond n'est jamais arraché (regroup.squadHold), et le refus est TRACÉ (squad_skip).
test('SQUAD : mineur à y=15 en iron_deep, de jour → aucun /tpa, squad_skip{why:underground} (1 seul event)', async () => {
  const sb = squadSandbox({ worn: 2, timeOfDay: DAY, pos: { x: 4, y: 15, z: 33 } });
  run(sb, "_curGoal = { name: 'iron_deep', skill: 'branchMine', at: 0 }");
  assert.deepStrictEqual(plain(await sb.trySquad()), { ok: false, reason: 'no_need' });
  sb.clock.t += 60000;
  await sb.trySquad();
  assert.deepStrictEqual(sb.chat, []);
  const sk = ofType(sb, 'squad_skip');
  assert.strictEqual(sk.length, 1, 'dédup au changement de raison');
  assert.strictEqual(sk[0].why, 'underground');
  assert.strictEqual(sk[0].goal, 'iron_deep');
  assert.strictEqual(sk[0].y, 15);
});

test('SQUAD : en surface en descente vers le fond, chef de surface → mining_goal, aucun /tpa', async () => {
  const sb = squadSandbox({ worn: 2, timeOfDay: DAY });
  run(sb, "_curGoal = { name: 'descend_y16', skill: 'descendDiagonal', at: 0 }");
  await sb.trySquad();
  assert.deepStrictEqual(sb.chat, []);
  assert.strictEqual(ofType(sb, 'squad_skip')[0].why, 'mining_goal');
});

test('runSkillWithTelemetry : pose _curGoal pendant le skill et le retire après', () => {
  const body = fnSrc('runSkillWithTelemetry');
  assert.match(body, /_curGoal = _cg;/);
  assert.match(body, /if \(_curGoal === _cg\) _curGoal = null;/);
});

// ═════════════════════ 3. entraide de combat : n'engage pas ════════════════════════════════════════
function assistSandbox(opts = {}) {
  const attacks = [];
  const zombie = { name: 'zombie', kind: 'Hostile mobs', position: { x: 6, y: 70, z: 0 } };
  const sb = sandbox(Object.assign({
    _assistBusy: false, _lastAssistAt: 0, _stillBusy: false, _imminentBusy: false,
    presence: { list: () => [{ name: 'NethBot2', role: 'worker' }] },
    DEFENSIVE_HEALTH, isFleeOnlyMob, pickMobAssist: TW.pickMobAssist,
    nearbyHostiles: () => [zombie], canSeeEntityNow: () => true,
    bestWeapon: () => null,
    attacks,
  }, opts));
  sb.bot.players = { NethBot2: { entity: { position: { x: 5, y: 70, z: 0 } } } };   // coéquipier collé au zombie
  sb.bot.pvp = { attack: (e) => attacks.push(e && e.name) };
  run(sb, fnSrc('teamAssistTick'));
  return sb;
}

test('ENTRAIDE : nu de nuit, un coéquipier attaqué → on NE rejoint PAS la bagarre (et on le dit, 1×/min)', async () => {
  const sb = assistSandbox({ worn: 0 });
  assert.strictEqual(sb.teamAssistTick(), null);
  await tick();
  assert.deepStrictEqual(sb.attacks, [], 'aucun pvp.attack');
  assert.strictEqual(ofType(sb, 'team_assist').length, 0);
  assert.deepStrictEqual(plain(ofType(sb, 'night_gate')), [{ type: 'night_gate', what: 'team_assist', mob: 'zombie', mate: 'NethBot2' }]);
  assert.strictEqual(sb._assistBusy, false, 'rien n est verrouillé : le tick suivant re-décide');
  sb.clock.t += 8000;
  assert.strictEqual(sb.teamAssistTick(), null);
  assert.strictEqual(ofType(sb, 'night_gate').length, 1, 'pas de spam toutes les 4 s');
});

test('ENTRAIDE pendant une remise : le squelette en vue à 12 blocs du receveur, le donneur y va ; caché derrière la roche ou hors remise, non', async () => {
  const run = (o) => {
    const sk = { name: 'skeleton', kind: 'Hostile mobs', position: { x: 14, y: 70, z: 8 } };
    const sb = assistSandbox(Object.assign({ worn: 4, timeOfDay: DAY, nearbyHostiles: () => [sk], RANGED: new Set(['skeleton']), _ironAidBusy: true, canSeeEntityNow: () => true }, o));
    sb.teamAssistTick();
    return sb;
  };
  for (const [o, n] of [[{}, 1], [{ canSeeEntityNow: () => false }, 0], [{ _ironAidBusy: false }, 0]]) {
    const sb = run(o);
    await tick();
    assert.strictEqual(sb.attacks.length, n, JSON.stringify(Object.keys(o)));
  }
});

// siteB12/NethBot2, de 11,53 à 13,07 : 11 secours, 10 trajets coupés, aucun coup porté ; l'araignée était à 20-29 blocs, derrière la roche.
test('ENTRAIDE : un monstre caché par la roche, ou vingt blocs sous l équipier, ne coupe pas le travail ; en vue à côté de lui, si', async () => {
  const cases = {
    'en vue': [{}, 70, 1],
    'caché': [{ canSeeEntityNow: () => false }, 70, 0],
    'équipier vingt blocs plus haut': [{}, 90, 0],
  };
  for (const [why, [o, mateY, n]] of Object.entries(cases)) {
    const sb = assistSandbox({ worn: 4, timeOfDay: DAY, ...o });
    sb.bot.players.NethBot2.entity.position.y = mateY;
    sb.teamAssistTick();
    await tick();
    assert.deepStrictEqual([sb.attacks.length, ofType(sb, 'team_assist').length, sb._lastAssistAt > 0], [n, n, n > 0], why);
  }
});

// siteB12, NethBot1 et NethBot2 côte à côte à y -49, de 11,4 à 13,1 min : onze secours pour la même araignée, 19 à 30 blocs plus haut.
test('ENTRAIDE : côte à côte au fond, une araignée 26 blocs plus haut, cachée : aucun secours, la cible de diamant reste', async () => {
  let looks = 0;
  const spider = { name: 'spider', kind: 'Hostile mobs', position: { x: 1, y: -23, z: 1 } };
  const sb = assistSandbox({ worn: 4, timeOfDay: DAY, pos: { x: 0, y: -49, z: 0 }, nearbyHostiles: () => [spider], canSeeEntityNow: () => { looks++; return false; } });
  const diamond = {}; sb.bot.pathfinder = { goal: diamond };
  sb.bot.pvp.attack = (e) => { sb.bot.pathfinder.goal = { follow: e.name }; };          // comme mineflayer-pvp : son but remplace celui du trajet
  for (const mate of [{ x: 1, y: -49, z: 0 }, { x: 2, y: -49, z: 1 }, { x: 0, y: -49, z: 3 }]) for (const up of [19, 26, 30]) {
    sb.bot.players.NethBot2.entity.position = mate; spider.position.y = -49 + up;
    sb.teamAssistTick(); await tick(); sb._assistBusy = false; sb.clock.t += 8000;
  }
  assert.deepStrictEqual([sb.bot.pathfinder.goal === diamond, ofType(sb, 'team_assist').length, looks], [true, 0, 0]);
});

test('ENTRAIDE : le monstre caché est passé pour celui qu on voit ; la trace dit la distance à l équipier', async () => {
  const seen = { name: 'spider', kind: 'Hostile mobs', position: { x: 5, y: 73, z: 4 } };
  const near = { name: 'zombie', kind: 'Hostile mobs', position: { x: 4, y: 70, z: 0 } };
  const sb = assistSandbox({ worn: 4, timeOfDay: DAY, nearbyHostiles: () => [near, seen], canSeeEntityNow: (e) => e === seen });
  sb.teamAssistTick();
  await tick();
  assert.deepStrictEqual(sb.attacks, ['spider']);
  assert.deepStrictEqual(plain(ofType(sb, 'team_assist')), [{ type: 'team_assist', mob: 'spider', mate: 'NethBot2', dist: 7, mate_d: 5 }]);
});

test('ENTRAIDE : rien à secourir → aucun `night_gate` (le gate ne parle que s il a retenu quelque chose)', () => {
  const sb = assistSandbox({ worn: 0, nearbyHostiles: () => [] });
  assert.strictEqual(sb.teamAssistTick(), null);
  assert.strictEqual(sb.events.length, 0);
});

test('ENTRAIDE : armé (2 pièces) de nuit, ou nu de JOUR → secours comme avant (team_assist + pvp.attack)', async () => {
  for (const sb of [assistSandbox({ worn: 2 }), assistSandbox({ worn: 0, timeOfDay: DAY })]) {
    const pick = sb.teamAssistTick();
    await tick();
    assert.ok(pick && pick.mate === 'NethBot2');
    assert.deepStrictEqual(sb.attacks, ['zombie']);
    assert.strictEqual(ofType(sb, 'team_assist').length, 1);
    assert.strictEqual(ofType(sb, 'night_gate').length, 0);
  }
});

test('index.js : le timer d entraide appelle teamAssistTick, et c est le SEUL chemin qui émet team_assist', () => {
  assert.match(SRC, /if \(REGROUP && !IS_MAPPER\) setInterval\(\(\) => \{ teamAssistTick\(\); \}, 4000\);/);
  assert.strictEqual((SRC.match(/type: 'team_assist'/g) || []).length, 1);
  const body = fnSrc('teamAssistTick');
  assert.ok(body.indexOf('nightLockdownNow()') < body.indexOf("type: 'team_assist'"), 'le gate passe AVANT l engagement');
});

// ═════════════════════ 4. le PLANNER : l'abri AU LIEU du skill ═════════════════════════════════════
/**
 * Planner : runSkillWithTelemetry + holdForNight RÉELS. `shelterStub` joue maybeNightShelter (comme le
 * vrai, il date le DÉBUT de l'abri dans lastShelterT) ; `sleep` fait avancer l'horloge et appelle onSleep.
 */
function plannerSandbox({ shelterStub, onSleep, ...opts } = {}) {
  const log = { skills: [], shelters: [], settles: 0, sleeps: [] };
  const sb = sandbox(Object.assign({
    taskToken: { cancelled: false },
    migrationOwnsBot: () => false,
    foodTripYield: async () => {},
    settleSurvivalKit: async () => { log.settles++; },
    runGoalSkill: async (g) => { log.skills.push(g.name); return { ok: true, ran: g.name }; },
    withTimeout: (p) => p, timeoutFor: () => 60000, stopMotion() {},
    MINING_GOALS: new Set(), _zoneMiningMs: 0, noteZoneFailure() {}, _skillInFlight: 0, _curGoal: null,
    woodWaitStep: async () => null,        // bûcheron d'équipe (20/10) : aucun bûcheron → comportement historique
    woodGoalRequestStep: async () => null, peerWoodGiftStep: async () => null, woodMateTpaStep: async () => null,
    isInWater: () => false,
    lastShelterT: 0, _shelterInFlight: null, _shelterTok: null, _shelterStartedAt: 0, deriveToken: require('./plannerWatchdog').deriveToken, shelterToken: require('./shelterToken').shelterToken, shelterCancelLoopNote: require('./shelterToken').shelterCancelLoopNote, taskCtl: require('./tasks').createTaskController(), _shelterCancelLoop: null, _shelterFreshNext: false, SHELTER_HARD_MAX_MS: 13 * 60 * 1000 + Math.max(require('./skills/shelter').DAWN_WAIT_MAX_MS, require('./skills/shelter').DAWN_SAFE_EXIT_MAX_MS), _nightHold: 0,
    NIGHT_HOLD_POLL_MS: 2000, NIGHT_HOLD_MAX_MS: 15 * 60 * 1000,
    log,
  }, opts));
  sb.sleep = async (ms) => { log.sleeps.push(ms); sb.clock.t += ms; if (onSleep) onSleep(sb, log); };
  sb.maybeNightShelter = async (proactive, o) => {
    log.shelters.push({ proactive: proactive === undefined ? null : proactive, opts: o === undefined ? null : o });
    if (proactive === undefined) return false;                // l'appel historique (non proactif) d'après la nuit
    sb.lastShelterT = sb.clock.t;                             // comme le vrai : l'écart part du DÉBUT de l'abri
    return shelterStub ? shelterStub(sb, log) : (sb.bot.time.timeOfDay = DAY, true);   // défaut : terré jusqu'à l'aube
  };
  run(sb, fnSrc('holdForNight'));
  run(sb, fnSrc('runSkillWithTelemetry'));
  return sb;
}
const forced = (log) => log.shelters.filter((s) => s.proactive === true);

test('PLANNER : nu de nuit en surface → l ABRI au lieu du skill, puis la main rendue à l aube SANS lancer le skill', async () => {
  const sb = plannerSandbox({ worn: 0 });
  const r = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(plain(r), { held: 'night' }, 'ni ok:false (failStreak) ni ok:true : une nuit n est pas un verdict sur le but');
  assert.deepStrictEqual(sb.log.skills, [], 'le skill ne part PAS');
  assert.deepStrictEqual(plain(forced(sb.log)), [{ proactive: true, opts: { force: true } }]);
  assert.deepStrictEqual(plain(ofType(sb, 'night_hold')), [{ type: 'night_hold', goal: 'logs', skill: 'gatherLog', y: 70, step: 'shelter' }]);
  const end = ofType(sb, 'night_hold_end');
  assert.strictEqual(end.length, 1);
  assert.strictEqual(end[0].reason, 'dawn');
  assert.strictEqual(sb._nightHold, 0, 'plus retenu une fois la main rendue');
  // à l'aube, le planner re-dérive : le but est relancé au tour suivant, normalement
  const r2 = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(sb.log.skills, ['logs']);
  assert.strictEqual(r2.ok, true);
});

test('PLANNER : armé (2 pièces) de nuit → aucun changement, le skill part (après l appel historique)', async () => {
  const sb = plannerSandbox({ worn: 2 });
  const r = await sb.runSkillWithTelemetry({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.log.skills, ['iron_deep']);
  assert.deepStrictEqual(plain(sb.log.shelters), [{ proactive: null, opts: null }], 'seul maybeNightShelter() d origine');
  assert.strictEqual(ofType(sb, 'night_hold').length, 0);
});

test('PLANNER : nu de JOUR → aucun changement non plus', async () => {
  const sb = plannerSandbox({ worn: 0, timeOfDay: DAY });
  await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(sb.log.skills, ['logs']);
  assert.strictEqual(forced(sb.log).length, 0);
});

test('PLANNER : SOUS TERRE la nuit ne change rien — un but de minage part', async () => {
  const sb = plannerSandbox({ worn: 0, pos: { x: 0, y: 16, z: 0 } });
  const r = await sb.runSkillWithTelemetry({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.log.skills, ['iron_deep']);
  assert.strictEqual(forced(sb.log).length, 0, 'pas d abri sous terre (shouldShelter le refuse)');
});

test('PLANNER : sous terre, un but qui REMONTE (bois) rend d abord la main (différé, 21/10), puis attend l aube sur place — ni skill, ni abri, ni sortie', async () => {
  const sb = plannerSandbox({
    worn: 0, pos: { x: 0, y: 16, z: 0 },
    onSleep: (s, log) => { if (log.sleeps.length === 5) s.bot.time.timeOfDay = DAY; },
  });
  // 1er passage : main rendue tout de suite → le planner passe à un but faisable sous terre (nightSkipGoal).
  const r0 = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(plain(r0), { held: 'night' });
  assert.strictEqual(sb.log.sleeps.length, 0);
  // Revenu dans les 30 s (tout le reste est différé aussi) : on attend l'aube sur place, comme avant.
  const r = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(plain(r), { held: 'night' });
  assert.deepStrictEqual(sb.log.skills, []);
  assert.strictEqual(forced(sb.log).length, 0);
  assert.strictEqual(sb.log.sleeps.length, 5);
  assert.strictEqual(sb.log.settles, 2 + 5, 'la survie du kit tourne pendant l attente (1 avant chaque skill, 1 par pas)');
});

test('PLANNER : un abri DÉJÀ en cours (lancé par le timer de squad) → le planner l ATTEND, il ne repart pas couper du bois à côté (NethBot3)', async () => {
  const sb = plannerSandbox({
    worn: 0,
    onSleep: (s, log) => { if (log.sleeps.length === 3) { s._shelterInFlight = null; s.bot.time.timeOfDay = DAY; } },
  });
  sb._shelterInFlight = new Promise(() => {});        // l'abri du timer, en cours
  const r = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(plain(r), { held: 'night' });
  assert.deepStrictEqual(sb.log.skills, []);
  assert.strictEqual(forced(sb.log).length, 0, 'pas de 2e trou');
  assert.strictEqual(sb.log.settles, 1, 'et pas de survie active qui le tirerait hors du trou de l autre');
  assert.strictEqual(sb._nightHold, 0);
});

test('PLANNER : abri INTERROMPU (délogé après 5 min) → ré-abri immédiat, sans attendre 10 min', async () => {
  let n = 0;
  const sb = plannerSandbox({
    worn: 0,
    shelterStub: (s) => { n++; if (n === 1) { s.clock.t += 5 * 60000; return true; } s.bot.time.timeOfDay = DAY; return true; },
  });
  await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(forced(sb.log).length, 2, 'le 2e abri suit le 1er');
  assert.deepStrictEqual(sb.log.sleeps, [], 'aucune attente : 5 min > l écart de 20 s');
  assert.deepStrictEqual(sb.log.skills, []);
});

test('PLANNER : abri raté À L INSTANT (void_below au respawn) → mini-écart de 20 s, survie active, puis on réessaie', async () => {
  let n = 0;
  const sb = plannerSandbox({
    worn: 0,
    shelterStub: (s) => { n++; if (n === 1) return true; s.bot.time.timeOfDay = DAY; return true; },
  });
  await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(forced(sb.log).length, 2);
  const waited = sb.log.sleeps.reduce((a, b) => a + b, 0);
  assert.ok(waited >= C.NIGHT_SHELTER_GAP_MS && waited < C.NIGHT_SHELTER_GAP_MS + 2000, `attendu ~20 s, pas 10 min (${waited} ms)`);
  assert.ok(sb.log.settles >= 2, 'à découvert entre deux abris, la survie du kit tourne');
});

test('PLANNER : dans l EAU → pas d abri creusé, on attend que le sauvetage l en sorte, PUIS on s abrite', async () => {
  let wet = true;
  const sb = plannerSandbox({
    worn: 0, isInWater: () => wet,
    onSleep: (s, log) => { if (log.sleeps.length === 3) wet = false; },
  });
  await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(sb.log.sleeps.length, 3);
  assert.strictEqual(forced(sb.log).length, 1, 'un seul abri, une fois sorti de l eau');
  assert.strictEqual(sb.log.settles, 1, 'pas de survie du kit pendant le sauvetage d eau');
});

test('PLANNER : tâche annulée pendant la nuit (mort → respawn, migration) → cancelled, le skill ne part pas', async () => {
  const sb = plannerSandbox({ worn: 0, shelterStub: (s) => { s.taskToken.cancelled = true; return true; } });
  assert.deepStrictEqual(plain(await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' })), { ok: false, reason: 'cancelled' });
  assert.deepStrictEqual(sb.log.skills, []);
  assert.strictEqual(ofType(sb, 'night_hold_end')[0].reason, 'cancelled');
  assert.strictEqual(sb._nightHold, 0);
});

test('PLANNER : garde-fou — une heure FIGÉE (nuit sans fin) ne retient jamais le planner plus de 15 min', async () => {
  const sb = plannerSandbox({ worn: 0, shelterStub: (s) => { s.clock.t += 60000; return true; } });
  const r = await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.deepStrictEqual(plain(r), { held: 'night' });
  assert.strictEqual(ofType(sb, 'night_hold_end')[0].reason, 'max');
  assert.ok(forced(sb.log).length <= 17);
});

test('PLANNER : l armure arrive pendant la nuit → on rend la main tout de suite (raison armored)', async () => {
  const sb = plannerSandbox({ worn: 0, shelterStub: (s) => { s._wornN = 2; return true; } });
  await sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' });
  assert.strictEqual(ofType(sb, 'night_hold_end')[0].reason, 'armored');
});

test('PLANNER : retenue COMPTÉE — un vieux planner qui sort (jeton annulé au respawn) ne libère pas le nouveau', async () => {
  // deux holdForNight concurrents (vieille startAutonomous qui finit de se dérouler + la nouvelle) :
  // un booléen remis à false par le premier laisserait le 2e « non retenu » → desync/rappel confine.
  let release1;
  let n = 0;
  const sb = plannerSandbox({
    worn: 0,
    shelterStub: () => { n++; if (n === 1) return new Promise((r) => { release1 = r; }); return new Promise(() => {}); },
  });
  const tokOld = sb.taskToken;
  const a = sb.holdForNight({ name: 'logs', skill: 'gatherLog' });
  await tick();
  sb.taskToken = { cancelled: false };       // respawn : un nouveau planner, un nouveau jeton
  sb.lastShelterT = 0;
  const b = sb.holdForNight({ name: 'logs', skill: 'gatherLog' });
  await tick();
  assert.strictEqual(sb._nightHold, 2);
  tokOld.cancelled = true;                    // l'ancien est préempté…
  sb.taskToken = tokOld;                      // (il relit le global : on le lui rend le temps de sortir)
  release1(true);
  await a;
  assert.strictEqual(sb._nightHold, 1, '…et le nouveau reste retenu');
  void b;
});

test('ABRI : en lockdown, l abri se TERMINE si le bot en est délogé (endWhenDisplaced) ; armé, comportement d origine', async () => {
  const deps = [];
  const nude = shelterSandbox({ worn: 0 });
  nude.shelterUntilDawn = async (b, tok, d) => { deps.push(d); return { ok: true }; };
  await nude.maybeNightShelter(true, { force: true });
  const armed = shelterSandbox({ worn: 2 });
  armed.shelterUntilDawn = async (b, tok, d) => { deps.push(d); return { ok: true }; };
  await armed.maybeNightShelter(true);
  assert.deepStrictEqual(deps.map((d) => d.endWhenDisplaced()), [true, false]);
  // RELU au délogement, pas figé à l'ouverture : un abri ouvert au crépuscule (avant que isNight ne
  // bascule) se termine aussi si le bot en est délogé une fois la nuit tombée.
  const dusk = shelterSandbox({ worn: 0, timeOfDay: 12500 });
  dusk.bot.blockAt = () => ({ light: 3 });                            // sombre (canopée) : abri même avant la nuit
  dusk.shelterUntilDawn = async (b, tok, d) => { deps.push(d); return { ok: true }; };
  await dusk.maybeNightShelter();
  const d = deps[deps.length - 1];
  assert.strictEqual(d.endWhenDisplaced(), false, 'crépuscule : pas encore de lockdown');
  dusk.bot.time.timeOfDay = NIGHT;
  assert.strictEqual(d.endWhenDisplaced(), true, 'la nuit tombe : délogé = fin de l abri');
  assert.match(fnSrc('maybeNightShelter'), /endWhenDisplaced: \(\) => nightLockdownNow\(\),/);
});

test('index.js : runSkillWithTelemetry passe par holdForNight AVANT le skill, et rend { held } sans lancer runGoalSkill', () => {
  const body = fnSrc('runSkillWithTelemetry');
  const iHold = body.indexOf('await holdForNight(g)');
  assert.ok(iHold > 0);
  assert.ok(iHold < body.indexOf('runGoalSkill(g, _gen)'));
  assert.ok(iHold > body.indexOf('await settleSurvivalKit()'), 'la survie immédiate d abord, l abri ensuite');
  assert.match(body, /if \(_night\.held\) return \{ held: 'night' \};/);
});

// ═════════════════════ 5. l'abri lui-même : écart levé, un seul trou, ré-abris comptés ═════════════
function shelterSandbox({ inWater = false, ...opts } = {}) {
  const log = { calls: 0, pending: [] };
  const sb = sandbox(Object.assign({
    deathTimes: [], lastShelterT: 0, _stillBusy: false, taskToken: { cancelled: false },
    FORCED_SHELTER_MIN_GAP_MS: 60000, IS_MAPPER: false, _safeHomeSet: false,
    homewarp: { goHome() { return false; } }, sleep: async () => {}, stopMotion() {},
    shouldShelter: SH.shouldShelter, DAWN_WAIT_MAX_MS: SH.DAWN_WAIT_MAX_MS,
    DAWN_SAFE_EXIT_MAX_MS: SH.DAWN_SAFE_EXIT_MAX_MS,
    dawnExitThreatsNow: () => ({ hostiles: 0, creepers: 0 }), exitAwayFromThreats: () => {},
    hostilesNearNow: () => 0,
    _shelterInFlight: null, _shelterTok: null, _shelterStartedAt: 0, deriveToken: require('./plannerWatchdog').deriveToken, shelterToken: require('./shelterToken').shelterToken, shelterCancelLoopNote: require('./shelterToken').shelterCancelLoopNote, taskCtl: require('./tasks').createTaskController(), _shelterCancelLoop: null, _shelterFreshNext: false, SHELTER_HARD_MAX_MS: 13 * 60 * 1000 + Math.max(require('./skills/shelter').DAWN_WAIT_MAX_MS, require('./skills/shelter').DAWN_SAFE_EXIT_MAX_MS), _lockdownShelters: null,
    // LIT (20/10) : sans lit à portée, trySleepInBedTonight rend false → l'abri historique (testé dans index.bed.test.js)
    trySleepInBedTonight: async () => false,
    shelterWhileSealed: async () => null,           // crafts dans le trou (22/10) : testés dans index.nightwork.test.js
    tryNightWork: async () => false,
    isInWater: () => inWater,
    withTimeout: (p) => p,
    log,
  }, opts));
  sb.bot.blockAt = () => ({ light: 0 });
  sb.bot.entity.position.floored = () => sb.bot.entity.position;
  sb.shelterUntilDawn = async () => { log.calls++; return { ok: true }; };
  run(sb, fnSrc('maybeNightShelter'));
  return sb;
}
const MIN = 60000;

test('ABRI : en lockdown l écart de 10 min est LEVÉ — 30 s après un abri interrompu, on s y remet (même appel non forcé)', async () => {
  const sb = shelterSandbox({ worn: 0 });
  sb.lastShelterT = T0 - 30000;
  assert.strictEqual(await sb.maybeNightShelter(), true);
  assert.strictEqual(sb.log.calls, 1);
  assert.strictEqual(sb.lastShelterT, T0);
  const forcedCall = shelterSandbox({ worn: 0 });
  forcedCall.lastShelterT = T0 - 30000;
  assert.strictEqual(await forcedCall.maybeNightShelter(true, { force: true }), true, 'et le forcé (60 s) aussi');
});

test('ABRI : en lockdown, le mini-écart anti-boucle de 20 s reste (abri raté à l instant → pas de boucle chaude)', async () => {
  const sb = shelterSandbox({ worn: 0 });
  sb.lastShelterT = T0 - 10000;
  assert.strictEqual(await sb.maybeNightShelter(true, { force: true }), false);
  assert.strictEqual(sb.log.calls, 0);
});

test('ABRI : hors lockdown (armé, ou dans l eau) → les écarts historiques intacts (10 min ; 60 s forcé)', async () => {
  const armed = shelterSandbox({ worn: 2 });
  armed.lastShelterT = T0 - 30000;
  assert.strictEqual(await armed.maybeNightShelter(true), false, '10 min');
  assert.strictEqual(await armed.maybeNightShelter(true, { force: true }), false, '60 s');
  armed.lastShelterT = T0 - 61000;
  assert.strictEqual(await armed.maybeNightShelter(true, { force: true }), true);
  const wet = shelterSandbox({ worn: 0, inWater: true });
  wet.lastShelterT = T0 - 30000;
  assert.strictEqual(await wet.maybeNightShelter(true, { force: true }), false, 'dans l eau : pas de trou toutes les 20 s');
  wet.lastShelterT = T0 - 61000;
  assert.strictEqual(await wet.maybeNightShelter(true, { force: true }), true);
});

test('ABRI : UN SEUL trou à la fois — un 2e appelant REJOINT l abri en cours (attend sa fin, rend true)', async () => {
  const sb = shelterSandbox({ worn: 0 });
  let release;
  sb.shelterUntilDawn = () => { sb.log.calls++; return new Promise((r) => { release = () => r({ ok: true }); }); };
  const first = sb.maybeNightShelter(true, { force: true });          // le timer de squad
  await tick();
  assert.ok(sb._shelterInFlight, 'l abri en cours est visible des autres appelants');
  let secondDone = false;
  const second = sb.maybeNightShelter().then((v) => { secondDone = true; return v; });   // le planner
  await tick();
  assert.strictEqual(secondDone, false, 'le 2e appelant ATTEND (il ne repart pas travailler à côté du trou)');
  assert.strictEqual(sb.log.calls, 1, 'pas de 2e trou');
  release();
  assert.deepStrictEqual([await first, await second], [true, true]);
  assert.strictEqual(sb._shelterInFlight, null, 'libéré à la fin');
  assert.strictEqual(sb._stillBusy, false);
});

test('ABRI : les ré-abris d une nuit sont comptés et tracés (`shelter_reenter`, 1×/min max, cumul de la nuit)', async () => {
  const sb = shelterSandbox({ worn: 0 });
  const go = async (dt) => { sb.clock.t += dt; return sb.maybeNightShelter(true, { force: true }); };
  await go(0);                                   // 1er abri de la nuit : pas un ré-abri
  assert.strictEqual(ofType(sb, 'shelter_reenter').length, 0);
  await go(30000);                               // délogé, repris 30 s plus tard
  assert.deepStrictEqual(plain(ofType(sb, 'shelter_reenter')), [{ type: 'shelter_reenter', count: 1 }]);
  await go(30000);                               // encore — compté, pas re-tracé dans la minute
  assert.strictEqual(ofType(sb, 'shelter_reenter').length, 1);
  await go(31000);
  assert.deepStrictEqual(plain(ofType(sb, 'shelter_reenter')).pop(), { type: 'shelter_reenter', count: 3 });
  assert.strictEqual(sb.log.calls, 4);
  // la nuit suivante repart de zéro
  sb.bot.time.day += 1;
  await go(MIN);
  assert.strictEqual(ofType(sb, 'shelter_reenter').length, 2, 'le 1er abri de la nuit suivante n est pas un ré-abri');
});

// ═════════════════════ 6. quête de nourriture, trajet bois, /tpa vers un cartographe ═══════════════
function foodSandbox(opts = {}) {
  const log = { ensure: 0 };
  const sb = sandbox(Object.assign({
    _foodRunBusy: false, _imminentBusy: false, _imminentRescue: false, panicInFlight: false, _armorBusy: false, _baseBusy: false,
    _huntCookBusy: 0, foodRunTakeover: async () => null, foodRunRelease: () => false,
    foodStock: () => 0, foodRunNeeded: C.foodRunNeeded, foodRunCooldownAfter: C.foodRunCooldownAfter,
    _foodRunSterile: 0, _lastFoodRunAt: 0, _foodRunCooldownMs: C.FOOD_RUN_COOLDOWN_MS,
    withTimeout: (p) => p, FOOD_RUN_TIMEOUT_MS: 70000, FOOD_TRIP_MS: 75000, FOOD_TRIP_LONG_EXTRA_MS: require('./foodTrip').FOOD_TRIP_LONG_EXTRA_MS, stopMotion() {},
    ensureFood: async () => { log.ensure++; },
    foodPoints: () => 0, buildCtxInv: () => ({}),
    loadBaseState: () => ({}), saveBaseState: () => true, returnToWork: async () => false,
    undergroundFoodTripDue: FG.undergroundFoodTripDue, foodGateLoad: FG.foodGateLoad, _foodSurfaceTripAt: 0,
    log,
  }, opts));
  sb.bot.food = 10;
  sb.bot.inventory = { items: () => [] };
  run(sb, fnSrc('foodRunTick'));
  return sb;
}

test('NOURRITURE : nu de nuit, affamé et à sec → PAS de quête (chasse, warp, marche), et le rationnement n est pas consommé', async () => {
  const sb = foodSandbox({ worn: 0 });
  await sb.foodRunTick();
  assert.strictEqual(sb.log.ensure, 0);
  assert.strictEqual(ofType(sb, 'food_run').length, 0);
  assert.strictEqual(sb._lastFoodRunAt, 0, 'à l aube la quête part au 1er tick');
  assert.deepStrictEqual(plain(ofType(sb, 'night_gate')), [{ type: 'night_gate', what: 'food_run', food: 10 }]);
  assert.strictEqual(sb._foodRunBusy, false);
});

test('NOURRITURE : de nuit sans armure complète → chasse en vraie famine seulement, vers une bête proche', async () => {
  const go = async (worn, food, cost) => {
    const sb = foodSandbox({ worn, cheapestPrey: () => (cost == null ? null : { cost }), nightHuntOk: HF.nightHuntOk, hurtDawn: HF.hurtDawn });
    run(sb, fnSrc('foodDark') + '\n' + fnSrc('foodNightBlocked'));
    sb.bot.food = food;
    await sb.foodRunTick();
    return sb.log.ensure;
  };
  assert.deepStrictEqual([await go(2, 10, 5), await go(2, 4, 60), await go(0, 4, 20), await go(0, 1, null)], [0, 0, 1, 1]);
  // Armure complète : quatorze sorties de nuit relevées, dix entre 7 et 17 de faim : aucune viande, deux morts (carteE1/NethBot1 15,4 ; carteB2/NethBot3 33,6).
  assert.deepStrictEqual([await go(4, 13, 20), await go(4, 7, null), await go(4, 6, null)], [0, 0, 1]);
});

// carteC14/NethBot3 : complet à 11,7, sorti chasser seul à 13,4 (faim 6), mort à 14,5, quatre pièces perdues ; les deux autres à 24,4 et 26,6.
test('NOURRITURE : complet et un équipier attend ses pièces → la nuit, il ne chasse qu en vraie famine, comme les autres', async () => {
  const go = async (owed, food, cost) => {
    const sb = foodSandbox({ worn: 4, aidOwedNow: () => owed, cheapestPrey: () => (cost == null ? null : { cost }), nightHuntOk: HF.nightHuntOk, hurtDawn: HF.hurtDawn });
    run(sb, fnSrc('foodDark') + '\n' + fnSrc('foodNightBlocked'));
    sb.bot.food = food;
    await sb.foodRunTick();
    return sb.log.ensure + ':' + ofType(sb, 'night_gate').map((e) => e.what).join();
  };
  assert.deepStrictEqual([await go(true, 6, 20), await go(true, 5, null), await go(true, 4, 60)], ['0:aid_fast,food_run', '0:aid_fast,food_run', '0:aid_fast,food_run']);
  assert.deepStrictEqual([await go(true, 4, 20), await go(true, 1, null)], ['1:', '1:'], 'affamé : il y va');
  assert.deepStrictEqual([await go(false, 6, 20), await go(true, 10, 5)], ['1:', '0:food_run'], 'personne à servir ; repu, c était déjà non');
});

// site11/NethBot3 12,44 : complet, 6 de faim, monté de nuit du fond ; pas une bête là-haut, la marche de nuit refusée, deux noyés à trident, 20 → 2,4 PV.
test('NOURRITURE : du fond, la nuit, il ne remonte que si une bête se voit près de la base, comptée depuis la base et pas à travers la roche', async () => {
  const HR = require('./huntReach');
  const cow = (x, z, y = 66) => ({ 7: { id: 7, name: 'cow', position: { x, y, z } } });
  const go = async (o = {}) => {
    let saved = 0;
    const sb = foodSandbox({ worn: 4, timeOfDay: o.tod, pos: { x: 34, y: o.y || -38, z: -14 }, bot: { entities: o.see || {} }, nightHuntOk: HF.nightHuntOk, hurtDawn: HF.hurtDawn,
      cheapestPrey: require('./skills/hunt').cheapestPrey, FOOD_SURFACE_Y: C.FOOD_SURFACE_Y, HUNT_RUN_RADIUS: HR.HUNT_RUN_RADIUS, HUNT_RUN_COST: HR.HUNT_RUN_COST,
      _safeHomeSurface: o.base !== false, _safeHomePos: { x: 68, y: 65, z: -7 }, saveBaseState: () => { saved++; return true; } });
    if (o.dia) sb._wornArmor = () => new Set(['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots']);
    run(sb, ['foodDark', 'foodNightBlocked', 'nightTripVain'].map(fnSrc).join('\n'));
    sb.bot.food = o.food || 6;
    await sb.foodRunTick();
    return `${sb.log.ensure} ${saved}${sb._lastFoodRunAt ? ' consommé' : ''} ${ofType(sb, 'night_gate').map((e) => e.what + ':' + e.why + ':' + e.food)}`;
  };
  const held = '0 0 food_run:no_prey_up:6', gone = '1 1 consommé ';
  assert.strictEqual(await go(), held, 'rien en vue : retenu, l essai n est pas consommé');
  assert.strictEqual(await go({ see: cow(90, -7) }), gone, 'une vache à 22 blocs de la base');
  assert.strictEqual(await go({ see: cow(-20, -14) }), held, 'à 54 blocs de lui, mais à 88 de la base');
  assert.strictEqual(await go({ see: cow(128, -7, 75) }), held, 'sur une butte : plus chère que ce que la chasse accepte');
  // Comme avant : pas de base en surface, vraie famine, de jour, diamant complet (il marche la nuit), déjà en haut.
  assert.deepStrictEqual([await go({ base: false }), await go({ food: 1 }), await go({ tod: DAY }), await go({ dia: true }), await go({ y: 64 })], [gone, gone, gone, gone, '1 0 consommé ']);
});

test('NOURRITURE : petit matin, blessé → la sortie attend le soleil levé ; indemne, ou à 1 de faim, elle part', async () => {
  const go = async (hp, food, tod) => {
    const sb = foodSandbox({ worn: 2, timeOfDay: tod, cheapestPrey: () => null, nightHuntOk: HF.nightHuntOk, hurtDawn: HF.hurtDawn });
    run(sb, fnSrc('foodDark') + '\n' + fnSrc('foodNightBlocked'));
    Object.assign(sb.bot, { food, health: hp });
    await sb.foodRunTick();
    return sb.log.ensure;
  };
  assert.deepStrictEqual([await go(2.4, 17, 23690), await go(8, 6, 23300), await go(18, 6, 23690), await go(2.4, 1, 23690), await go(2.4, 17, 100)], [0, 0, 1, 1, 1]);
});

test('NOURRITURE : blessé et terré, l abri décide de sa sortie (11 abris quittés pour chasser, 4 morts en moins de deux minutes)', async () => {
  const go = async (hp, food) => {
    const sb = foodSandbox({ worn: 0, timeOfDay: DAY, _shelterInFlight: Promise.resolve() });
    Object.assign(sb.bot, { food, health: hp });
    await sb.foodRunTick();
    return sb.log.ensure + '/' + sb._lastFoodRunAt;
  };
  assert.strictEqual(await go(8, 10), '0/0', 'essai non consommé');
  for (const a of [[18, 10], [8, 1]]) assert.match(await go(...a), /^1\//);
});

test('NOURRITURE : armé de nuit, ou nu de JOUR → la quête part comme avant', async () => {
  for (const sb of [foodSandbox({ worn: 2 }), foodSandbox({ worn: 0, timeOfDay: DAY })]) {
    await sb.foodRunTick();
    assert.strictEqual(sb.log.ensure, 1);
    assert.strictEqual(ofType(sb, 'food_run').length, 1);
  }
});

test('index.js : le timer de nourriture appelle foodRunTick (le corps testé est bien celui qui tourne)', () => {
  assert.match(SRC, /^setInterval\(\(\) => \{ foodRunTick\(\)\.catch\(\(e\) => \{ swallow\('tick:foodRunTick', e\); \}\); \}, 30000\);$/m);
  assert.strictEqual((SRC.match(/type: 'food_run', food/g) || []).length, 1);
});

function woodSandbox(opts = {}) {
  const sb = sandbox(Object.assign({
    NO_GIVE: true,
    WOOD_GOALS: new Set(['logs', 'planks', 'plank_buffer', 'crafting_table', 'sticks', 'wooden_pickaxe']),
    WOOD_TRIP_NEVER_SKILLS: new Set(['branchMine', 'caveIron', 'caveHunt', 'descendDiagonal']),
    _needsWoodTrip: false, _lastWoodTripAt: 0,
    buildCtxInv: () => opts.inv || {}, standingTableBlock: () => opts.table || null, craftableFromPocket: require('./goals').craftableFromPocket,
  }, opts));
  run(sb, fnSrc('woodTripWanted'));
  return sb;
}

test('TRAJET BOIS : nu de nuit sous terre → pas de /home safe vers la surface (le skill est tenté sur place)', () => {
  const sb = woodSandbox({ worn: 0, pos: { x: 0, y: 30, z: 0 } });
  assert.strictEqual(sb.woodTripWanted({ name: 'planks' }), false);
  assert.deepStrictEqual(plain(ofType(sb, 'night_gate')), [{ type: 'night_gate', what: 'wood_trip', goal: 'planks' }]);
  assert.strictEqual(sb._lastWoodTripAt, 0, 'cooldown NON consommé');
});

test('TRAJET BOIS : conditions d origine inchangées hors lockdown (jour / armé → oui ; surface, cooldown, sans-give OFF, but non-bois → non)', () => {
  assert.strictEqual(woodSandbox({ worn: 0, timeOfDay: DAY, pos: { x: 0, y: 30, z: 0 } }).woodTripWanted({ name: 'logs' }), true);
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 30, z: 0 } }).woodTripWanted({ name: 'logs' }), true);
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 62, z: 0 } }).woodTripWanted({ name: 'logs' }), false, 'déjà en surface');
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 30, z: 0 }, _lastWoodTripAt: T0 - 60000 }).woodTripWanted({ name: 'logs' }), false);
  assert.strictEqual(woodSandbox({ worn: 2, NO_GIVE: false, pos: { x: 0, y: 30, z: 0 } }).woodTripWanted({ name: 'logs' }), false);
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 30, z: 0 } }).woodTripWanted({ name: 'iron_deep' }), false);
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 30, z: 0 }, _needsWoodTrip: true }).woodTripWanted({ name: 'help_pick' }), true);
});

// RÉGRESSION world_oct23 (24/10, NethBot2 à y 5) : un échec bois ANCIEN (`logs timeout` 16 min plus tôt)
// laissait `_needsWoodTrip` armé ; au but suivant — `iron_deep` (branchMine Y16) — le trajet partait :
// /home safe en SURFACE, puis branchMine y lançait sa galerie → `wrong_depth` (startY 67, targetY 16),
// le latch effacé sans une seule bûche ramassée (8 en poche !), puis /home work pour redescendre.
test('index.js : WOOD_TRIP_NEVER_SKILLS est déclaré au niveau module avec les skills de minage', () => {
  assert.match(SRC, /^const WOOD_TRIP_NEVER_SKILLS = new Set\(\['branchMine', 'caveIron', 'caveHunt', 'descendDiagonal'\]\);$/m);
});

test('TRAJET BOIS : le latch « bois prouvé absent » ne remonte JAMAIS un bot pour un but de MINAGE', () => {
  for (const skill of ['branchMine', 'caveIron', 'caveHunt', 'descendDiagonal']) {
    const sb = woodSandbox({ worn: 2, pos: { x: 0, y: 5, z: 0 }, _needsWoodTrip: true });
    assert.strictEqual(sb.woodTripWanted({ name: 'iron_deep', skill }), false, skill);
    assert.strictEqual(sb._needsWoodTrip, true, 'le besoin reste armé pour le prochain but bois');
  }
  // les buts qui exigent du bois partent toujours, latch ou pas
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 5, z: 0 }, _needsWoodTrip: true })
    .woodTripWanted({ name: 'help_pick', skill: 'ensurePick' }), true);
  assert.strictEqual(woodSandbox({ worn: 2, pos: { x: 0, y: 5, z: 0 } })
    .woodTripWanted({ name: 'logs', skill: 'gatherLog' }), true);
});

// POCHE SUFFISANTE (23/12) : 9 des 19 `wood_trip` relevés partaient pour `planks`, les bûches en poche. carteC7/NethBot2 à
// 4.5 min : /home safe depuis sa grotte (y 44), planches faites 1,6 s plus tard sans couper un arbre, puis tout à refaire.
test('TRAJET BOIS : la poche suffit pour fabriquer → on fabrique sur place, latch ou pas', () => {
  const deep = (o) => woodSandbox({ worn: 2, pos: { x: 0, y: 44, z: 0 }, ...o });
  const planks = { name: 'planks', skill: 'craftPlanks', args: { count: 6 } };
  const table = { name: 'crafting_table', skill: 'craft', args: { name: 'crafting_table', count: 1 } };
  const sticks = { name: 'sticks', skill: 'craft', args: { name: 'stick', count: 2 } };
  const pick = { name: 'wooden_pickaxe', skill: 'craft', args: { name: 'wooden_pickaxe', count: 1 } };
  assert.strictEqual(deep({ inv: { oak_log: 5 } }).woodTripWanted(planks), false);
  assert.strictEqual(deep({ inv: { oak_planks: 4 } }).woodTripWanted(table), false);
  assert.strictEqual(deep({ inv: { oak_planks: 2 } }).woodTripWanted(sticks), false);
  assert.strictEqual(deep({ inv: { oak_planks: 3, stick: 2, crafting_table: 1 } }).woodTripWanted(pick), false);
  assert.strictEqual(deep({ inv: { oak_planks: 3, stick: 2 }, table: { name: 'crafting_table' } }).woodTripWanted(pick), false, 'table laissée debout');
  const sb = deep({ inv: { oak_log: 5 }, _needsWoodTrip: true });
  assert.strictEqual(sb.woodTripWanted(planks), false);
  assert.strictEqual(sb._needsWoodTrip, true, 'le besoin reste armé pour un but qui coupe un arbre');
});

test('TRAJET BOIS : poche insuffisante, ou but qui coupe un arbre → on remonte comme avant', () => {
  const deep = (o) => woodSandbox({ worn: 2, pos: { x: 0, y: 44, z: 0 }, ...o });
  const planks = { name: 'planks', skill: 'craftPlanks', args: { count: 6 } };
  assert.strictEqual(deep({ inv: { cobblestone: 30 } }).woodTripWanted(planks), true);
  assert.strictEqual(deep({ inv: { stripped_oak_log: 3 } }).woodTripWanted(planks), true, 'écorcée : la compétence ne sait pas la convertir');
  // trois essences dépareillées : aucune recette ne passe (planks.js), la table n'est pas faisable ici
  assert.strictEqual(deep({ inv: { oak_planks: 2, birch_planks: 2 } }).woodTripWanted({ name: 'crafting_table', skill: 'craft', args: { name: 'crafting_table', count: 1 } }), true);
  assert.strictEqual(deep({ inv: { oak_planks: 3 } }).woodTripWanted({ name: 'wooden_pickaxe', skill: 'craft', args: { name: 'wooden_pickaxe', count: 1 } }), true, 'ni bâtons ni table');
  assert.strictEqual(deep({ inv: { oak_log: 4 } }).woodTripWanted({ name: 'logs', skill: 'gatherLog', args: { count: 16 } }), true);
  assert.strictEqual(deep({ inv: { oak_log: 4 } }).woodTripWanted({ name: 'plank_buffer', skill: 'gatherLog', args: { count: 6 } }), true);
});

// La pioche en diamant se fait sur place, avec la poche (25/12) : le latch d'un vieil échec de bois ne la remonte pas en surface.
test('TRAJET BOIS : jamais pour un but `here`', () => {
  for (const name of ['dia_pick_sticks', 'dia_pick', 'dia_wood']) {
    const g = require('./goals').DIAMOND_CHAIN.find((x) => x.name === name);
    assert.strictEqual(woodSandbox({ worn: 4, pos: { x: 0, y: -47, z: 0 }, _needsWoodTrip: true, inv: { diamond: 14, oak_log: 1, crafting_table: 1 } }).woodTripWanted(g), false, name);
  }
});

// siteE7/NethBot2 : /home safe à 21,24, 26,56 et 29,55 pour `dia_pick`, pas une bûche. En phase diamant, seul un but qui coupe remonte ; les
// autres se font avec la poche ou attendent. Six trajets de `logs` relevés dans cette phase : la pioche en diamant 24 à 115 s après le départ.
test('TRAJET BOIS : en phase diamant, un vieil échec de bois ne remonte que pour couper', () => {
  const G = require('./goals');
  const up = (name, type = 'diamond') => woodSandbox({ worn: 4, pos: { x: 0, y: -51, z: 0 }, _needsWoodTrip: true, inv: { stick: 5, oak_planks: 2, birch_planks: 2, diamond: 27 }, world: { objective: { type } } })
    .woodTripWanted(G.DIAMOND_CHAIN.find((g) => g.name === name) || { name, skill: 'ensurePick' });
  for (const name of ['dia_pick', 'dia_spare_sticks', 'dia_spare_smelt', 'dia_spare_pick', 'dia_armor', 'sword', 'cobble_buffer']) assert.strictEqual(up(name), false, name);
  assert.strictEqual(up('logs'), true, 'la pioche en fer a cassé : monter et couper, le même but');
  assert.strictEqual(up('help_pick', 'iron_armor'), true, 'ailleurs, comme avant');
});

test('index.js : runGoalSkill déclenche le trajet bois via woodTripWanted (et consomme le cooldown juste après)', () => {
  const body = fnSrc('runGoalSkill');
  assert.match(body, /if \(woodTripWanted\(goal\)\) \{\n\s+_lastWoodTripAt = Date\.now\(\);/);
  assert.ok(!/bot\.entity\.position\.y < 62 && \(Date\.now\(\) - _lastWoodTripAt\) > 120000/.test(body), 'plus de copie inline de la condition');
});

function mapperTpSandbox(opts = {}) {
  const sb = sandbox(Object.assign({
    presence: { list: () => [] }, _lastMapperTpAt: 0,
    pickMapperTp: () => ({ name: 'MapBot1', gain: 400 }),
    isAllowed: () => true, whitelist: null, stopMotion() {}, awaitWarp: async () => ({ warped: true }),
  }, opts));
  run(sb, fnSrc('tryTpToMapper'));
  return sb;
}

test('/TPA VERS UN CARTOGRAPHE : nu de nuit → retenu (il est dehors, lui) ; armé ou de jour → part comme avant', async () => {
  const nude = mapperTpSandbox({ worn: 0 });
  assert.deepStrictEqual(plain(await nude.tryTpToMapper({ x: 900, z: 0 })), { ok: false, reason: 'night_lockdown' });
  assert.deepStrictEqual(nude.chat, []);
  assert.strictEqual(nude._lastMapperTpAt, 0, 'cooldown non consommé');
  const armed = mapperTpSandbox({ worn: 2 });
  await armed.tryTpToMapper({ x: 900, z: 0 });
  assert.deepStrictEqual(armed.chat, ['/tpa MapBot1']);
});

// ═════════════════════ 7. les autres chemins qui bougent un bot terré ══════════════════════════════
test('index.js : la chasse au démarrage du cartographe est retenue en lockdown', () => {
  const body = fnSrc('startMapper');
  assert.match(body, /if \(nightLockdownNow\(\)\) nightGateNote\('mapper_start_hunt'\);\n\s+else \{ try \{ await withTimeout\(huntCookGoal\(6\)/);
});

test('index.js : desync / rappel confine respectent la retenue de nuit ; ramassage de minerai et pioche respectent l abri en cours', () => {
  assert.match(SRC, /if \(_stillBusy \|\| _smeltOppBusy \|\| _armorBusy \|\| _nightHold\) \{ _posSamples = \[\]; return; \}/);
  const confine = SRC.split('\n').filter((l) => /const busy = !!bot\.targetDigBlock/.test(l));
  assert.strictEqual(confine.length, 2);
  assert.ok(confine.some((l) => /_nightHold/.test(l)), 'le rappel confine (/home) ne tire pas un bot retenu par la nuit');
  assert.match(SRC, /busy: _imminentBusy \|\| panicInFlight \|\| _armorBusy \|\| _smeltOppBusy \|\| _baseBusy \|\| !!_shelterInFlight( \|\| _huntCookBusy > 0 \|\| _foodTripBusy)?( \|\| _skelRushBusy)?( \|\| _craftDepth > 0)?,/);
  assert.match(SRC, /if \(_imminentBusy \|\| panicInFlight \|\| _armorBusy \|\| _baseBusy \|\| _migrating \|\| _shelterInFlight\) return;/);
});

test('index.js : tous les appelants de maybeNightShelter passent par le MÊME abri (aucune copie de shelterUntilDawn ailleurs)', () => {
  // DEUX points d'entrée vers le trou : l'abri de nuit (maybeNightShelter) et le repli face à une menace
  // (hideFromThreat, run 10 20/10 : respawn campé, bois sous les flèches). Les deux REJOIGNENT l'abri en
  // cours avant de creuser et publient le leur dans `_shelterInFlight` : un seul trou à la fois.
  assert.strictEqual((SRC.match(/shelterUntilDawn\(bot,/g) || []).length, 2, 'deux points d entrée, pas plus');
  const hide = fnSrc('hideFromThreat');
  assert.ok(hide.indexOf('if (_shelterInFlight)') >= 0 && hide.indexOf('if (_shelterInFlight)') < hide.indexOf('shelterUntilDawn(bot,'),
    'hideFromThreat rallie l abri en cours AVANT de creuser');
  assert.match(hide, /_shelterInFlight = run;/);
  const body = fnSrc('maybeNightShelter');
  assert.ok(body.indexOf('if (_shelterInFlight)') < body.indexOf('shouldShelter(sig)'), 'le ralliement passe avant toute décision');
  assert.match(body, /const _shelterGap = lockdown \? NIGHT_SHELTER_GAP_MS : \(opts\.force \? FORCED_SHELTER_MIN_GAP_MS : 10 \* 60 \* 1000\);/);
});

// ═════════════════════ freeRoam (Massii 24/10) : diamant complet = libre la nuit ════════════════════
test('nightLockdownNow / cautionNightNow : armure DIAMANT complète → jamais de lockdown, la nuit n existe pas', () => {
  const sb = sandbox({ worn: 0 });
  assert.strictEqual(sb.nightLockdownNow(), true, 'nu de nuit : lockdown');
  assert.strictEqual(sb.cautionNightNow(), true);
  sb._wornArmor = () => new Set(['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots']);
  assert.strictEqual(sb.diamondFreeNow(), true);
  assert.strictEqual(sb.nightLockdownNow(), false);
  assert.strictEqual(sb.cautionNightNow(), false, 'bois / nourriture / migration : la nuit ne les retient plus');
  sb._wornArmor = () => new Set(['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'iron_boots']);
  assert.strictEqual(sb.cautionNightNow(), true, '3 pièces diamant : prudence intacte');
});

test('câblage freeRoam : les gardes de nuit bois / nourriture / migration lisent cautionNightNow', () => {
  assert.match(fnSrc('foodTripState'), /isDay: \(bot\.time && bot\.time\.timeOfDay != null\) \? !cautionNightNow\(\) : null/);
  assert.match(fnSrc('maybeResumeMigration'), /cautionNightNow\(\)/);
  assert.match(fnSrc('_ljForestNeeded'), /cautionNightNow\(\)/);
  assert.match(fnSrc('maybeNightShelter'), /if \(diamondFreeNow\(\)\) \{/);
  assert.match(SRC, /isNight: \(bot\.time && bot\.time\.timeOfDay != null\) \? cautionNightNow\(\) : null,   \/\/ diamant complet : migre de nuit/);
});

test('PLANNER : blessé, descente ratée depuis l abri, encore dehors → il se remet à l abri au lieu de partir travailler', async () => {
  const sb = plannerSandbox({ worn: 2, shelterStub: (s) => { s.lastShelterT = 0; return true; } });
  sb.IS_MAPPER = false;
  run(sb, fnSrc('hurtOutsideAtNight'));
  sb.bot.health = 6;
  assert.deepStrictEqual(plain(await sb.runSkillWithTelemetry({ name: 'iron_deep', skill: 'branchMine' })), { held: 'night' });
  assert.deepStrictEqual(sb.log.skills, []);
  sb.bot.health = 18;
  await sb.runSkillWithTelemetry({ name: 'iron_deep', skill: 'branchMine' });
  assert.strictEqual(sb.log.skills.length, 1, 'en forme : rien de changé');
});
