'use strict';
// Skill EXPIRÉ (audit 22/12) : withTimeout rendait la main mais le skill continuait derrière et pilotait le
// bot en même temps que le suivant. On exécute ici le VRAI texte d'index.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { deriveToken } = require('./plannerWatchdog');
const { awaitExit, tokenDescendsFrom } = require('./skillExpiry');
const { shelterToken } = require('./shelterToken');
const { createTaskController } = require('./tasks');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, name + ' introuvable');
  return m[0];
};

function sandbox(o = {}) {
  const sb = {
    events: [], stops: [], swallowed: [], Date, Promise, Object, Math, Number, String, setTimeout, clearTimeout,
    taskCtl: createTaskController(), deriveToken, tokenDescendsFrom,
    awaitExit: (p, opts) => awaitExit(p, Object.assign({}, opts, { graceMs: 60, lastMs: 20, criticalMs: 150, pollMs: 5 })),
    criticalGesture: o.criticalGesture || (() => false),
    stopMotion: (a) => { sb.stops.push(a || null); },
    swallow: (ctx, e) => { sb.swallowed.push([ctx, e && e.message]); },
    migrationOwnsBot: () => false, foodTripYield: async () => {}, settleSurvivalKit: async () => {},
    holdForNight: async () => ({ held: 0, cancelled: false }), maybeNightShelter: async () => false,
    woodWaitStep: async () => null, woodGoalRequestStep: async () => null, peerWoodGiftStep: async () => null, woodMateTpaStep: async () => null,
    runGoalSkill: o.runGoalSkill, timeoutFor: () => 30, MINING_GOALS: new Set(), _zoneMiningMs: 0,
    isLowHpSkip: () => false, noteZoneFailure() {}, noteLumberjackStockFail() {}, woodRequestOnShortage: async () => null,
    _skillInFlight: 0, _curGoal: null, _lifeGen: 0,
    _furnaceJob: null, FURNACE_JOB_KEEP_SKILLS: new Set(), finishFurnaceJob: async () => {}, cookBetweenGoals: async () => {},
  };
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  vm.runInContext("'use strict';\nconst _onLifeEnd = new Set();\n" + ['lifeStale', 'dropStaleTask', 'endLifeTasks', 'withTimeout', 'boundedTask', 'woodHeld', 'runSkillWithTelemetry'].map(fnSrc).join('\n'), sb);
  sb.taskToken = sb.taskCtl.begin('autonomous', () => {});
  sb.root = sb.taskToken;
  return sb;
}
const go = (sb) => vm.runInContext('runSkillWithTelemetry({ name: "logs", skill: "gatherLog" })', sb);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('à l\'expiration le jeton DU SKILL est annulé, le skill s\'arrête AVANT que la main soit rendue ; le planner vit', async () => {
  let seen; let exitedAt = 0;
  const sb = sandbox({ runGoalSkill: async () => {
    seen = sb.taskToken;
    while (!seen.cancelled) await wait(5);
    await wait(15); exitedAt = Date.now();
    return { ok: true };
  } });
  const r = await go(sb);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'timeout');
  assert.ok(exitedAt > 0 && exitedAt <= Date.now(), 'skill sorti avant le retour');
  assert.strictEqual(sb._skillInFlight, 0);
  assert.strictEqual(sb.root.cancelled, false, 'le jeton du planner est intact');
  assert.strictEqual(sb.taskToken, sb.root, 'le global est rendu au planner');
  const ev = sb.events.find((e) => e.type === 'skill_expired');
  assert.ok(ev && ev.skill === 'gatherLog' && ev.exited === true, JSON.stringify(ev));
});

test('skill sourd au jeton → borné, arrêt du bras, exited:false ; son jeton RESTE annulé après coup', async () => {
  let seen;
  const sb = sandbox({ runGoalSkill: () => { seen = sb.taskToken; return new Promise(() => {}); } });
  const t0 = Date.now();
  const r = await go(sb);
  assert.strictEqual(r.reason, 'timeout');
  assert.ok(Date.now() - t0 < 1500);
  assert.strictEqual(seen.cancelled, true);
  assert.ok(sb.stops.some((s) => s && s.arm === true));
  assert.strictEqual(sb.events.find((e) => e.type === 'skill_expired').exited, false);
  assert.strictEqual(sb.taskToken, sb.root);
});

test('geste critique (nage, bouchée, lave) → jeton annulé mais AUCUN stopMotion pendant le geste', async () => {
  let busy = true; let stopsDuring = null;
  const sb = sandbox({ criticalGesture: () => busy, runGoalSkill: async () => {
    const tok = sb.taskToken;
    while (!tok.cancelled) await wait(5);
    await wait(40); stopsDuring = sb.stops.length; busy = false;
    return { ok: true };
  } });
  await go(sb);
  assert.strictEqual(stopsDuring, 0);
});

test('tâche suspendue expirée → elle ne compte plus en vol ; si elle finit par sortir, pas de second décompte', async () => {
  let free;
  const sb = sandbox({ runGoalSkill: () => new Promise((r) => { free = r; }) });
  await go(sb);
  assert.deepStrictEqual([sb._skillInFlight, sb._curGoal], [0, null]);
  sb._skillInFlight = 1;                                     // le skill suivant est parti
  const next = sb._curGoal = { name: 'x' };
  free({ ok: true });
  await wait(10);
  assert.strictEqual(sb._skillInFlight, 1, 'le compteur du suivant est intact');
  assert.strictEqual(sb._curGoal, next);
});

test('mort pendant une tâche suspendue → main rendue sans attendre la limite, compteur à 0, bras de la nouvelle vie intact', async () => {
  let seen;
  const sb = sandbox({ runGoalSkill: () => { seen = sb.taskToken; return new Promise(() => {}); } });
  sb.timeoutFor = () => 400;
  const t0 = Date.now();
  const p = go(sb);
  await wait(20);
  vm.runInContext("endLifeTasks('death')", sb);
  const stops = sb.stops.length;
  const r = await p;
  assert.ok(Date.now() - t0 < 300, 'avant la limite de 400 ms');
  assert.strictEqual(r.reason, 'cancelled');
  assert.strictEqual(seen.cancelled, true);
  assert.strictEqual(sb._skillInFlight, 0);
  assert.strictEqual(sb.events.filter((e) => e.type === 'skill_abandoned').length, 1);
  await wait(450);
  assert.strictEqual(sb.stops.length, stops, 'la limite passée ne coupe pas la vie suivante');
});

test('un jeton dérivé DU skill resté dans le global (tranche de fer) ne survit pas à l\'expiration', async () => {
  const sb = sandbox({ runGoalSkill: () => { sb.taskToken = deriveToken(sb.taskToken); return new Promise(() => {}); } });
  await go(sb);
  assert.strictEqual(sb.taskToken, sb.root, 'sinon le planner lirait un jeton mort à vie');
});

test('préemption pendant le skill (migration) → le jeton du nouveau maître n\'est pas écrasé', async () => {
  let mine;
  const sb = sandbox({ runGoalSkill: async () => { mine = sb.taskToken = sb.taskCtl.begin('migrate', () => {}); return { ok: true }; } });
  await go(sb);
  assert.strictEqual(sb.taskToken, mine);
});

test('skill terminé à temps → résultat inchangé, pas d\'événement, pas de stopMotion', async () => {
  const sb = sandbox({ runGoalSkill: async () => ({ ok: true, got: 3 }) });
  const r = await go(sb);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, got: 3 });
  assert.strictEqual(sb.stops.length, 0);
  assert.ok(!sb.events.some((e) => e.type === 'skill_expired'));
  assert.strictEqual(sb.taskToken, sb.root);
});

test('descente coupée par une téléportation (`wait`) → ni goal_failed ni verdict de zone, le planner re-dérive', async () => {
  const sb = sandbox({ runGoalSkill: async () => ({ ok: false, reason: 'teleported', wait: true }) });
  let zone = 0;
  sb.noteZoneFailure = () => { zone++; };
  assert.strictEqual((await go(sb)).wait, true);
  assert.strictEqual(zone, 0);
  assert.ok(!sb.events.some((e) => e.type === 'goal_failed'));
  assert.match(fnSrc('runGoalSkill'), /r\.reason === 'teleported'\) \{[\s\S]{0,200}return \{ ok: false, reason: 'teleported', wait: true \}/);
});

test('un abri de nuit ouvert pendant un skill ne s\'ouvre PAS quand ce skill expire, mais suit le planner', async () => {
  let sh;
  const src = fnSrc('maybeNightShelter');
  const m = src.match(/shelterToken\((.+?), \(\) => taskCtl\.generation/);
  assert.ok(m, 'création du jeton d\'abri');
  const sb = sandbox({ runGoalSkill: () => {
    sb.shelterToken = shelterToken;
    sh = vm.runInContext(`shelterToken(${m[1]}, () => taskCtl.generation, {})`, sb);
    return new Promise(() => {});
  } });
  await go(sb);
  assert.strictEqual(sh.cancelled, false, 'le bot serait éjecté de son trou en pleine nuit');
  sb.taskCtl.cancel();
  assert.strictEqual(sh.cancelled, true);
});

// ── point 3 : l'erreur d'origine ──
test('un skill qui LÈVE garde sa cause : err dans le résultat et dans goal_failed, pile journalisée', async () => {
  const sb = sandbox({ runGoalSkill: async () => { throw new TypeError('x.foo is not a function'); } });
  const r = await go(sb);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'error');
  assert.strictEqual(r.err, 'x.foo is not a function');
  assert.strictEqual(sb.events.find((e) => e.type === 'goal_failed').err, 'x.foo is not a function');
  assert.ok(sb.swallowed.some(([, m]) => m === 'x.foo is not a function'));
});

test('câblage : les longs skills lancés HORS du planner ont leur jeton propre (boundedTask)', () => {
  const m = fnSrc('mineForType');
  assert.match(m, /boundedTask\(\(tok\) => descendDiagonal\(/);
  assert.match(m, /boundedTask\(\(tok\) => branchMine\(/);
  assert.doesNotMatch(m, /withTimeout\((descendDiagonal|branchMine)\(/);
  assert.match(fnSrc('gotoOreBounded'), /boundedTask\(\(tok\) => tunnelTo\(/);
  assert.doesNotMatch(fnSrc('runGoalSkill').replace(/const _tok = taskToken;.*/, ''), /[^.]\btaskToken\b/, 'le global relu tard rendrait un jeton vivant à un skill expiré');
});

// ── BOIS EXPIRÉ MAIS PROGRESSÉ (23/12, rdvp1 : `logs` à 180 s avec 4 à 9 bûches en poche = goal_failed) ──
const woodRun = async (skill, gain, dead = false) => {
  const zones = []; const pocket = [{ name: 'oak_log', count: 1 }];
  const sb = sandbox({ runGoalSkill: async () => {
    const tok = sb.taskToken;
    if (gain) pocket.push({ name: gain, count: 4 });
    if (dead) sb._lifeGen++;
    while (!tok.cancelled) await wait(5);
    return { ok: true };
  } });
  sb.bot = { inventory: { items: () => pocket } };
  sb.noteZoneFailure = (n) => zones.push(n);
  const r = await vm.runInContext(`runSkillWithTelemetry({ name: "logs", skill: "${skill}" })`, sb);
  return { r, zones, failed: sb.events.some((e) => e.type === 'goal_failed') };
};
test('gatherLog expiré avec du bois en plus → progrès partiel, ni goal_failed ni verdict de zone', async () => {
  const a = await woodRun('gatherLog', 'oak_log');
  assert.deepStrictEqual([a.r.ok, a.r.partial, a.r.got, a.failed, a.zones], [true, true, 4, false, []]);
});
test('gatherLog expiré les mains vides, ou un autre skill → échec comme avant', async () => {
  const b = await woodRun('gatherLog', null);
  assert.deepStrictEqual([b.r.ok, b.r.reason, b.failed, b.zones], [false, 'timeout', true, ['logs']]);
  const c = await woodRun('gather', 'oak_log');
  assert.deepStrictEqual([c.r.ok, c.failed], [false, true]);
});

// rdvp1/NethBot1 3.80 : `logs` relancé 0,6 s après la table (2,3 min de marche), planches bien là au retour sans avoir été refaites.
test('sortie bois : la poche est relue avant de partir ; les planches y sont → pas de trajet', async () => {
  let ran = 0; let planks = 0;
  const sb = sandbox({ runGoalSkill: async () => { ran++; return { ok: true }; } });
  sb.sleep = async () => { planks = 20; };                    // la mise à jour du serveur arrive
  sb.bot = {}; sb.buildCtxInv = () => ({ oak_planks: planks }); sb.ctxExtra = () => ({});
  sb.g = { name: 'logs', skill: 'gatherLog', met: (c) => c.inv.oak_planks >= 8 };
  const r = await vm.runInContext('runSkillWithTelemetry(g)', sb);
  assert.deepStrictEqual([r.ok, ran], [true, 0]);
  sb.sleep = async () => { planks = 2; };
  await vm.runInContext('runSkillWithTelemetry(g)', sb);
  assert.strictEqual(ran, 1);
});

// carteD3/NethBot3, 23/12 : la chasse coupe le bois à 6 bûches ; 5 suffisent au but pour se croire atteint, et le bot
// revient au bois une minute plus tard (69 s). Le lot se finit tout de suite, une fois, et jamais pour une bûche.
test('bois coupé par la chasse → la chasse, puis la fin du lot ; plus rien à couper, ou but sans besoin compté → le planner', async () => {
  const play = async ({ left, need = true, dies = false }) => {
    const runs = [];
    const sb = sandbox({ runGoalSkill: async (g) => { runs.push(!!g.again); sb._grazePreempted = 'logs'; return { ok: false, reason: 'cancelled' }; } });
    Object.assign(sb, { _grazePreempted: null, hunts: 0, grazeStep: async () => { if (runs.length) { sb.hunts++; if (dies) sb._lifeGen++; } }, logsWanted: () => left, cautionNightNow: () => false,
      sleep: async () => {}, buildCtxInv: () => ({ oak_log: 6 }), ctxExtra: () => ({}), bot: { inventory: { items: () => [] } } });
    vm.runInContext(fnSrc('woodToFinish'), sb);
    sb.g = { name: 'logs', skill: 'gatherLog', met: () => runs.length > 0, ...(need && { need: () => left }) };
    const r = await vm.runInContext('runSkillWithTelemetry(g)', sb);
    return [runs, r.held || r.reason, sb.hunts];
  };
  assert.deepStrictEqual(await play({ left: 6 }), [[false, true], 'graze', 3]);
  assert.deepStrictEqual(await play({ left: 2 }), [[false], 'graze', 1]);
  assert.deepStrictEqual(await play({ left: 6, need: false }), [[false], 'graze', 1]);
  assert.deepStrictEqual(await play({ left: 6, dies: true }), [[false], 'cancelled', 1]);
});
