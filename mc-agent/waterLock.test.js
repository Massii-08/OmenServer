'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createWaterLock, WATER_PRIO } = require('./waterLock');
const { escapeWater } = require('./unstuck');
const { installReflexes } = require('./reflexes');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => SRC.match(new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}$`, 'm'))[0];
const tick = () => new Promise((r) => setTimeout(r, 0));

test('verrou : exclusif à priorité égale, pris par plus prioritaire, rendu, expire tout seul', () => {
  let t = 0; const l = createWaterLock({ now: () => t });
  const a = l.acquire('nage', WATER_PRIO.SWIM, 1000);
  assert.ok(a && l.held(a)); assert.strictEqual(l.holder().owner, 'nage');
  assert.strictEqual(l.acquire('autre', WATER_PRIO.SWIM, 1000), null, 'le conflit se règle au profit du titulaire');
  const s = l.acquire('noyade', WATER_PRIO.SURVIVAL, 1000);
  assert.ok(s, 'la survie prend la main'); assert.strictEqual(l.held(a), false);
  assert.strictEqual(l.renew(a, 1000), false, 'un bail perdu ne se ranime pas');
  assert.strictEqual(l.release(a), false, 'l\'ancien titulaire ne rend pas le bail du nouveau');
  assert.ok(l.held(s));
  t = 900; assert.strictEqual(l.renew(s, 1000), true);
  t = 1800; assert.ok(l.held(s));
  t = 1901; assert.strictEqual(l.holder(), null, 'titulaire mort : le bail tombe');
  assert.ok(l.acquire('nage', WATER_PRIO.SWIM, 1000));
});

test('bail jamais infini : durée absente ou absurde → bornée', () => {
  let t = 0; const l = createWaterLock({ now: () => t });
  l.acquire('x', 1, Infinity); t = 61000; assert.strictEqual(l.holder(), null);
  l.acquire('x', 1); t += 61000; assert.strictEqual(l.holder(), null);
});

// ── unstuck.escapeWater : la boucle qui a perdu le bail ne touche plus aux commandes ──
function swimBot() {
  const bot = {
    entity: { position: { x: 0, y: 60, z: 0, distanceTo: () => 5 }, isInWater: true, yaw: 0 }, oxygenLevel: 20,
    controls: {}, sets: [], goals: [],
    setControlState(c, v) { bot.controls[c] = v; bot.sets.push([c, v]); },
    findBlocks: () => [], blockAt: () => null, look: async () => {},
    pathfinder: { setGoal(g) { bot.goals.push(g); } },
  };
  return bot;
}

test('escapeWater sans `hold` : déroulé historique (jump puis relâche en sortant)', async () => {
  const bot = swimBot(); let n = 0;
  const r = await escapeWater(bot, { sleep: async () => { if (++n > 2) bot.entity.isInWater = false; }, pillarUp: async () => ({ ok: false }) });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(bot.sets[0], ['jump', true]);
  assert.strictEqual(bot.controls.jump, false); assert.strictEqual(bot.controls.forward, false);
});

test('bail perdu en route → la boucle sort SANS relâcher jump/forward du nouveau titulaire', async () => {
  const bot = swimBot(); let held = true; let n = 0;
  const r = await escapeWater(bot, { hold: () => held, pillarUp: async () => ({ ok: false }),
    sleep: async () => { if (++n === 1) { held = false; bot.controls.jump = true; bot.controls.forward = true; bot.sets.length = 0; } } });
  assert.strictEqual(r.preempted, true);
  assert.deepStrictEqual(bot.sets, []);
  assert.strictEqual(bot.controls.jump, true); assert.strictEqual(bot.controls.forward, true);
});

test('bail perdu pendant un goto → son garde-temps ne coupe pas le but du nouveau titulaire', async () => {
  const bot = swimBot(); let held = true;
  const land = { x: 5, y: 60, z: 0, offset: (a, b) => ({ air: b }), distanceTo: () => 5 };
  bot.findBlocks = () => [land]; bot.blockAt = (p) => (p && p.air ? { name: 'air', boundingBox: 'empty' } : null);
  const own = [];
  await escapeWater(bot, { hold: () => held, onOwnGoal: (v) => own.push(v), gotoTimeoutMs: 10, sleep: async () => {},
    goto: () => { held = false; return new Promise(() => {}); } });
  assert.deepStrictEqual(bot.goals, []);
  assert.deepStrictEqual(own, [true, false]);
});

// ── index.js : le vrai texte de escapeWater / stopMotion ──
function sandbox(raw) {
  const sb = { calls: [], sets: [], goals: [], Promise, Date, Math, Object, setTimeout, clearTimeout, WATER_PRIO, Error,
    skeletonRushYield() {}, _skelRushBusy: false, _skelRushBlocked: { stops: 0 }, callerFromStack: () => null,
    emit() {}, swallow() {}, isInWater: () => true, eyeInWater: () => false,
    bot: { setControlState: (c, v) => sb.sets.push([c, v]), pathfinder: { setGoal: (g) => sb.goals.push(g) }, pvp: { stop() { sb.pvpStops = (sb.pvpStops || 0) + 1; } } },
    _waterLock: createWaterLock(), _escapeWaterRaw: raw };
  vm.createContext(sb);
  const consts = SRC.match(/^const WATER_LEASE_MS = [^\n]+$/m)[0];
  vm.runInContext(consts + '\nlet _waterEscape = null;\n' + ['escapeWater', 'stopMotion'].map(fnSrc).join('\n'), sb);
  return sb;
}

test('deux sauvetages simultanés → UNE seule nage, le second attend le premier', async () => {
  let end; let n = 0;
  const sb = sandbox((b, o) => { n++; return new Promise((r) => { end = () => r({ ok: true }); }); });
  const a = sb.escapeWater(sb.bot, {}); const b = sb.escapeWater(sb.bot, {});
  await tick(); assert.strictEqual(n, 1);
  end();
  assert.deepStrictEqual([(await a).ok, (await b).ok], [true, true]);
  assert.strictEqual(sb._waterLock.holder(), null, 'bail rendu');
  sb.escapeWater(sb.bot, {}); assert.strictEqual(n, 2, 'libre ensuite');
  end();
});

test('rejoindre est BORNÉ par le délai de l\'appelant', async () => {
  const sb = sandbox(() => new Promise(() => {}));
  sb.escapeWater(sb.bot, {});
  const r = await sb.escapeWater(sb.bot, { timeoutMs: 20 });
  assert.strictEqual(r.ok, false);
});

test('la survie (noyade) prend la main sur une nage de routine, qui l\'apprend par hold()', async () => {
  const opts = [];
  const sb = sandbox((b, o) => { opts.push(o); return new Promise(() => {}); });
  sb.escapeWater(sb.bot, {});
  assert.strictEqual(opts[0].hold(), true);
  sb.escapeWater(sb.bot, { vital: true });
  assert.strictEqual(opts.length, 2);
  assert.strictEqual(opts[0].hold(), false); assert.strictEqual(opts[1].hold(), true);
});

test('la nage plante → bail rendu tout de suite, l\'erreur remonte comme avant', async () => {
  const sb = sandbox(async () => { throw new Error('boum'); });
  await assert.rejects(sb.escapeWater(sb.bot, {}), /boum/);
  assert.strictEqual(sb._waterLock.holder(), null);
});

test('stopMotion : hors nage inchangé ; pendant la nage il ne relâche ni jump/forward ni le but de la nage ; `force` passe', () => {
  const opts = [];
  const sb = sandbox((b, o) => { opts.push(o); return new Promise(() => {}); });
  sb.stopMotion();
  assert.deepStrictEqual(sb.goals, [null]); assert.strictEqual(sb.sets.length, 7);
  sb.escapeWater(sb.bot, {}); sb.sets.length = 0; sb.goals.length = 0;
  sb.stopMotion();
  assert.ok(!sb.sets.some(([c]) => c === 'jump' || c === 'forward'), JSON.stringify(sb.sets));
  assert.deepStrictEqual(sb.goals, [null], 'le but d\'un AUTRE est bien coupé');
  opts[0].onOwnGoal(true); sb.goals.length = 0;
  sb.stopMotion(); assert.deepStrictEqual(sb.goals, []);
  sb.stopMotion({ force: true });
  assert.deepStrictEqual(sb.goals, [null]); assert.ok(sb.sets.some(([c, v]) => c === 'jump' && v === false));
  assert.strictEqual(sb.pvpStops, 4);
});

// ── reflexes : l'oxygène revenu ne coupe pas la nage d'un autre ──
function breatheBot() {
  const sets = [];
  return { sets, oxygenLevel: 3, health: 20, food: 20, on() {}, once() {}, setControlState: (c, v) => sets.push([c, v]), pathfinder: { setGoal() {} } };
}
for (const held of [true, false]) {
  test(`breathe : oxygène revenu, nage en cours=${held} → jump ${held ? 'gardé' : 'relâché (historique)'}`, () => {
    let t = 0; const bot = breatheBot();
    const { breathe } = installReflexes(bot, { now: () => t, swimHeld: () => held });
    breathe(); assert.deepStrictEqual(bot.sets, [['jump', true]]);
    t = 60000; bot.oxygenLevel = 20; breathe();
    assert.strictEqual(bot.sets.some(([c, v]) => c === 'jump' && v === false), !held);
  });
}

test('câblage : hook swimHeld fourni, appels vitaux marqués, état au niveau module', () => {
  assert.match(SRC, /^const _waterLock = createWaterLock\(\);/m);
  assert.match(SRC, /^let _waterEscape = null;/m);
  assert.match(SRC, /swimHeld: \(\) => !!_waterLock\.holder\(\)/);
  assert.match(SRC, /withTimeout\(escapeWater\(bot, \{ emit, vital: true \}\), 8000/);
  assert.match(SRC, /if \(s\.inWater\) \{ try \{ escapeWater\(bot, \{ emit, vital: true \}\)/);
});
