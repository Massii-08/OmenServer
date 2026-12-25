'use strict';
// BUT CALÉ (23/12) : un autre but faisable tout de suite, sinon une pause courte puis longue.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createStallHold, HOLD_MS } = require('./stallHold');
const G = require('./goals');

const CHAIN = G.chainFor('iron_armor');
const goal = (name) => { const g = CHAIN.find((x) => x.name === name); assert.ok(g, name); return g; };
const ctx = (inv, o = {}) => Object.assign({ inv, y: 70, worn: [], bedRetryLater: true }, o);

test('rechange de pioche impossible (table introuvable) → la chaîne passe à la pierre, puis à la descente', () => {
  let t = 1000;
  const h = createStallHold({ chain: CHAIN, now: () => t });
  h.stalled(goal('spare_picks'));
  const inv = { stone_pickaxe: 1, cobblestone: 7, oak_planks: 24, stick: 4, furnace: 1, crafting_table: 1, stone_sword: 1, stone_axe: 1, wooden_sword: 1 };
  assert.strictEqual(G.firstUnmet(CHAIN, ctx(inv), h.skip).name, 'cobble_lava');
  const g = G.firstUnmet(CHAIN, ctx({ ...inv, cobblestone: 20 }), h.skip);
  assert.strictEqual(g.name, 'descend_y16');
  t += HOLD_MS;
  assert.strictEqual(h.skip(goal('spare_picks'), ctx(inv)), false, 'de nouveau tenté');
});

test('un but redevenu nécessaire avant le but calé passe ; sans moyen, rien', () => {
  const h = createStallHold({ chain: CHAIN, now: () => 0 });
  h.stalled(goal('descend_y16'));
  assert.strictEqual(h.skip(goal('planks'), ctx({})), false);
  assert.strictEqual(h.skip(goal('iron_deep'), ctx({ stone_pickaxe: 1 })), true, 'pas à la profondeur');
  assert.strictEqual(h.skip(goal('iron_deep'), ctx({ stone_pickaxe: 1 }, { y: 16 })), false);
  assert.strictEqual(h.skip(goal('armor_cobble'), ctx({})), true, 'pas de pioche');
});

test('but calé puis atteint autrement : la chaîne redevient normale (la fonte n\'attend pas)', () => {
  const h = createStallHold({ chain: CHAIN, now: () => 0 });
  h.stalled(goal('iron_deep'));
  const c = ctx({ stone_pickaxe: 1, cobblestone: 3 }, { y: 16 });
  assert.strictEqual(h.skip(goal('iron_ingot'), c), true);
  assert.strictEqual(h.skip(goal('iron_ingot'), { ...c, inv: { ...c.inv, raw_iron: 64 } }), false);
});

test('pioche en diamant infaisable : la chasse au diamant continue au lieu d\'attendre', () => {
  // siteE7/NethBot2 (25/12) : -50, pioche en fer, cinq bâtons, ni table ni bois ; cinq pauses, 3,9 min sur place.
  const D = G.chainFor('diamond');
  const g = (name) => { const x = D.find((o) => o.name === name); assert.ok(x, name); return x; };
  const h = createStallHold({ chain: D, now: () => 0 });
  h.stalled(g('dia_pick'));
  const c = (inv) => ({ inv, y: -50, worn: [] });
  const poche = { diamond: 7, stick: 5, iron_ingot: 5, oak_planks: 4, cobbled_deepslate: 132 };
  assert.strictEqual(h.skip(g('diamond_caves'), c({ ...poche, iron_pickaxe: 1 })), false);
  assert.strictEqual(h.skip(g('diamond_caves'), c({ ...poche, stone_pickaxe: 1 })), true, 'rien pour le miner');
  assert.strictEqual(h.skip(g('dia_pick'), c({ ...poche, iron_pickaxe: 1 })), true, 'le but calé attend');
  assert.ok(g('dia_pick').met(c({ ...poche, oak_planks: 2, birch_planks: 2, iron_pickaxe: 1 })), 'planches de deux essences, pas de table : il n est plus demandé');
});

test('pause : 30, 60, 90 s pour le même but, oubliée après 10 min', () => {
  let t = 0;
  const h = createStallHold({ chain: CHAIN, now: () => t });
  const g = goal('planks');
  assert.deepStrictEqual([1, 2, 3, 4].map(() => { t += 60000; return h.stalled(g); }), [30, 60, 90, 90]);
  t += 11 * 60 * 1000;
  assert.strictEqual(h.stalled(g), 30);
});

// Le VRAI corps d'index.js avec le vrai planner (piège #56 : un nom mal branché lève ici).
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const BODY = SRC.match(/^async function runAutonomousBody\([^)]*\) \{[\s\S]*?^\}$/m)[0];
async function play({ chain, act, maxSleeps = 200 }) {
  const tok = { cancelled: false };
  const sb = { events: [], ran: [], slept: 0, clock: 0, tok, inv: { stone_pickaxe: 1 },
    emit: (e) => sb.events.push(e), swallow: (c, e) => { throw e; }, Object, Math, Set, Map,
    Date: { now: () => sb.clock }, NO_GIVE: true, lastDeath: null, lastShelterT: 0, _lastGoalAt: 0, _plannerParked: false,
    _skelRushOwesPlanner: false, _plannerOrphanSince: 0, _rdvGoalRuns: 0, isNight: () => false, world: { objective: {} },
    chainFor: () => chain, diamondTargetOf: () => 0, optionalGoalHeld: () => false, nightSkipGoal: () => false,
    noteOptionalGoalResult() {}, stashKitIfReady: async () => {}, ctxExtra: () => ({ y: 70 }),
    buildCtxInv: () => ({ ...sb.inv }), firstUnmet: G.firstUnmet,
    createStallHold: (o) => createStallHold({ ...o, now: () => sb.clock }),
    runPlanner: (b, o, t) => require('./planner.js').runPlanner(b, { ...o, now: () => sb.clock, sleep: async () => {} }, t),
    runSkillWithTelemetry: async (g) => { sb.ran.push(g.name); sb.clock += 5000; if (sb.ran.length > 60) tok.cancelled = true; return act(g, sb); },
    runPlannedGoal: (g) => sb.runSkillWithTelemetry(g),
    sleep: async (ms) => { sb.clock += ms; if (++sb.slept >= maxSleeps) tok.cancelled = true; },
    bot: { entity: { position: { x: 0, y: 70, z: 0 } }, inventory: { items: () => Object.entries(sb.inv).map(([name, count]) => ({ name, count })) } } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + BODY + '\nthis.run = runAutonomousBody;', sb);
  await sb.run(null, 'iron_armor', tok);
  return sb;
}
const craft = { name: 'spare', met: (c) => c.inv.spare > 0, skill: 'craft' };
const stone = { name: 'stone', met: (c) => (c.inv.cobblestone || 0) >= 12, skill: 'gather', args: { name: 'stone' } };

test('runAutonomousBody : craft calé → la pierre tout de suite ; plus rien d\'autre → pause de 60 s, jamais de boucle', async () => {
  const sb = await play({ chain: [craft, stone], maxSleeps: 60,
    act: (g, s) => { if (g.name !== 'stone') return { ok: false, reason: 'no_table' }; s.inv.cobblestone = 12; return { ok: true }; } });
  assert.deepStrictEqual(sb.ran.slice(0, 5), ['spare', 'spare', 'spare', 'spare', 'stone']);
  assert.deepStrictEqual(sb.events.filter((e) => /^autonomous_(alt|retry)/.test(e.type)).map((e) => [e.type, e.in_s || e.goal]),
    [['autonomous_alt', 'stone'], ['autonomous_retry', 60]]);
});

test('runAutonomousBody : tout échoue → chaque but cale une fois puis pause', async () => {
  const sb = await play({ chain: [craft, stone], maxSleeps: 30, act: () => ({ ok: false, reason: 'x' }) });
  assert.ok(sb.ran.length <= 12, String(sb.ran.length));
  assert.ok(sb.events.some((e) => e.type === 'autonomous_retry'));
});
