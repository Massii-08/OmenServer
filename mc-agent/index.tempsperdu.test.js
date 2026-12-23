'use strict';
// TEMPS PERDU (23/12, 3 mineurs de zéro à l'armure de fer) : le VRAI texte d'index.js dans un bac à sable vm strict.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DA = require('./dropAhead');
const TS = require('./tableSpot');
const CI = require('./caveIron');
const NW = require('./nightWork');
const CT = require('./skills/caveTravel');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `function ${name} introuvable au niveau module`);
  return m[0];
};
const load = (sb, ...names) => {
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + names.map(fnSrc).join('\n') + '\n' + names.map((n) => `this.${n} = ${n};`).join(''), sb);
  return sb;
};
const base = (o) => Object.assign({ Math, Date, Number, Promise, String, RegExp, events: [], swallow() {}, stopMotion() {},
  boundedTask: async (start, ms, opts) => start(opts.parent) }, o);

// ── 1. relogement sous terre ─────────────────────────────────────────────────────────────────────
function aside(y, open) {
  const sb = base({ TUNNEL_ASIDE_Y: DA.TUNNEL_ASIDE_Y, TUNNEL_ASIDE_MIN: DA.TUNNEL_ASIDE_MIN, tunnelAsideTargets: DA.tunnelAsideTargets, tries: [],
    bot: { entity: { position: { x: 97.5, y, z: 93.5 } } } });
  sb.emit = (e) => sb.events.push(e);
  sb.tunnelTo = async (b, t) => {
    sb.tries.push([t.x, t.z]);
    if (!open(t)) return { ok: false, reason: 'water_ahead' };
    b.entity.position = { x: t.x, y, z: t.z };
    return { ok: true };
  };
  return load(sb, 'tunnelAside');
}

test('tunnelAside : côté voulu noyé → le suivant, et le bot a VRAIMENT bougé', async () => {
  const sb = aside(43, (t) => t.x > 100);
  assert.strictEqual(await sb.tunnelAside({ x: 97, z: 50 }, { cancelled: false }), true);
  assert.ok(sb.tries.length >= 2);
  assert.ok(sb.events[0].ok && sb.events[0].moved >= 8);
});

test('tunnelAside : tout noyé → false après 4 côtés ; en surface ou annulé → aucune galerie', async () => {
  const ko = aside(43, () => false);
  assert.strictEqual(await ko.tunnelAside({ x: 0, z: 0 }, { cancelled: false }), false);
  assert.strictEqual(ko.tries.length, 4);
  const top = aside(64, () => true);
  assert.strictEqual(await top.tunnelAside({ x: 0, z: 0 }, { cancelled: false }), false);
  assert.strictEqual(top.tries.length, 0);
  const cut = aside(43, () => true);
  await cut.tunnelAside({ x: 0, z: 0 }, { cancelled: true });
  assert.strictEqual(cut.tries.length, 0);
});

test('câblage : la galerie est essayée AVANT la marche de 30-50 blocs', () => {
  const b = fnSrc('runGoalSkill');
  assert.match(b, /if \(!\(await tunnelAside\(\{ x: _tx, z: _tz \}, _tok\)\)\) \{\s*try \{ await withTimeout\(bot\.pathfinder\.goto\(new pfGoals\.GoalNearXZ\(_tx, _tz, 3\)\)/);
});

// ── 2. grappes de fer la nuit ────────────────────────────────────────────────────────────────────
const ore = (x, y, z) => ({ material: 'iron_ore', x, y, z, exposed: true, wet: false });
test('de nuit sous terre : la grappe du dessous est élue, pas celle que la nuit refuse', () => {
  const from = { x: 97, y: 42, z: 93 };
  const live = [ore(98, 52, 92), ore(98, 52, 93), ore(98, 53, 93), ore(98, 52, 94), ore(80, 36, 99), ore(81, 36, 99), ore(82, 36, 99)];
  assert.strictEqual(CI.pickLiveIronCave(live, from, {}).y, 52, 'de jour : la plus rentable');
  const c = CI.pickLiveIronCave(live, from, { maxY: from.y + NW.NIGHT_POCKET_CLIMB });
  assert.strictEqual(c.y, 36);
  assert.strictEqual(NW.nightDeferGoal({ lockdown: true, underground: true, skill: 'caveIron', targetY: c.y, y: from.y }), false);
  assert.strictEqual(CI.pickLiveIronCave(live.slice(0, 4), from, { maxY: 45 }), null, 'rien en dessous : la descente continue');
  assert.ok(CI.pickLiveIronCave(live, from, { maxY: null }), 'null = pas de plafond');
});

test('caveNightMaxY : plafond la nuit sous terre seulement ; lu par les deux sources de ironCaveCtx', () => {
  const mk = (lock, under) => load(base({ NIGHT_POCKET_CLIMB: 3, nightLockdownNow: () => lock, nightTuckedNow: () => false, nightUndergroundNow: () => under }), 'caveNightMaxY');
  assert.strictEqual(mk(true, true).caveNightMaxY(42), 45);
  assert.strictEqual(mk(true, false).caveNightMaxY(42), null);
  assert.strictEqual(mk(false, true).caveNightMaxY(42), null);
  assert.strictEqual((fnSrc('ironCaveCtx').match(/confine: CONFINE \|\| _confineDyn, maxY,/g) || []).length, 2);
  assert.match(SRC, /nightDeferGoal, NIGHT_POCKET_CLIMB[^;]*require\('\.\/nightWork'\)/);
});

// ── 3. charbon d'appoint ─────────────────────────────────────────────────────────────────────────
test('charbon d\'appoint borné à 15 s par essai (2 × 90 s figé avant la grotte)', () => {
  assert.match(SRC, /^const COAL_COLLECT_MS = 15000;$/m);
  assert.match(fnSrc('ensureTorches'), /collectTimeoutMs: COAL_COLLECT_MS/);
  assert.match(fnSrc('smeltCharcoalGoal'), /collectTimeoutMs: COAL_COLLECT_MS/);
});

// ── 4. le minerai derrière la paroi ──────────────────────────────────────────────────────────────
function ironGoto(o = {}) {
  const sb = base({ limits: [], tunnels: 0, rebuildPickHere: async (w) => { sb.rebuilt = w; return true; }, openNeighborOf: () => null, Movements: function () {},
    pfGoals: { GoalNear: function () {} }, withTempMovements: async (b, M, c, fn) => fn(),
    withTimeout: async (p, ms) => { sb.limits.push(ms); try { return await p; } catch (e) { return { ok: false }; } },
    handBusy: () => o.busy || null, _caveAlert: () => o.busy || null, _caveSettle: async () => false, _caveLegsTo: async () => false,
    CAVE_WALK_IDLE_MS: 10000, CAVE_DIG_IDLE_MS: 15000, CAVE_LEG_IDLE_MS: 8000, CAVE_CALM_MS: 30000, setInterval: () => 0, clearInterval() {},
    progressClock: CT.progressClock, tripCut: CT.tripCut,
    bot: { inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] }, entity: { position: { x: o.x == null ? 26 : o.x, y: 35, z: 25 } }, pathfinder: { goto: async () => { const e = new Error('x'); e.name = o.err || 'NoPath'; throw e; } } } });
  sb.emit = (e) => sb.events.push(e);
  sb.tunnelTo = async (b, t) => { sb.tunnels++; b.entity.position = { x: t.x, y: t.y, z: t.z + 2 }; return { ok: true }; };
  return load(sb, '_caveGo', '_caveGotoOre');
}
const T = { x: 25, y: 36, z: 30 };

test('_caveGotoOre : pathfinder calé à 5 blocs → on perce, marche écourtée après un escalier arrivé', async () => {
  const sb = ironGoto();
  assert.strictEqual(await sb._caveGotoOre(T, { cancelled: false }, [], 60000, { tunnel: true, walkMs: 8000 }), true);
  assert.deepStrictEqual(sb.limits, [8000, 60000]);
  assert.strictEqual(sb.tunnels, 1);
  assert.strictEqual(sb.rebuilt, 'cave_tunnel', 'une pioche avant de percer');
});

test('_caveGotoOre : jamais de galerie si un réflexe tient le bot, a pris le but, si c\'est loin, ou sans l\'option', async () => {
  for (const [o, opts] of [[{ busy: 'duel' }, { tunnel: true }], [{ err: 'GoalChanged' }, { tunnel: true }], [{ x: 60 }, { tunnel: true }], [{}, undefined]]) {
    const sb = ironGoto(o);
    assert.strictEqual(await sb._caveGotoOre(T, { cancelled: false }, [], 60000, opts), false);
    assert.strictEqual(sb.tunnels, 0);
  }
  assert.match(fnSrc('runCaveIron'), /\{ tunnel: true, walkMs: stair && stair\.reached \? 8000 : 0 \}/);
});

// ── 5. table et four dans l'eau ──────────────────────────────────────────────────────────────────
const V = (x, y, z) => ({ x, y, z, offset: (a, b, c) => V(x + a, y + b, z + c) });
function lake(reach) {
  const sb = base({ wet: true, gotos: [], taskToken: { cancelled: false }, pickShores: TS.pickShores, withTimeout: async (p) => { try { return await p; } catch (e) { return null; } },
    pfGoals: { GoalBlock: function (x, y, z) { Object.assign(this, { x, y, z }); } } });
  sb.emit = (e) => sb.events.push(e);
  sb.isInWater = () => sb.wet;
  sb.bot = { entity: { position: { x: 0.5, y: 62, z: 0.5 } }, findBlocks: () => [V(5, 62, 0), V(-9, 62, 0), V(0, 62, 14)],
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    pathfinder: { goto: async (g) => { sb.gotos.push(g.x); if (reach(g)) sb.wet = false; else throw new Error('No path to the goal!'); } } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\nlet _badShores = [];\n" + fnSrc('goToShoreForPlace') + '\nthis.go = goToShoreForPlace;', sb);
  return sb;
}

test('goToShoreForPlace : rive sans chemin → la suivante ; au 2e appel la rive ratée n\'est pas reprise', async () => {
  const sb = lake((g) => g.x === -9);
  assert.strictEqual(await sb.go(null), true);
  assert.deepStrictEqual(sb.gotos, [5, -9]);
  sb.wet = true;
  assert.strictEqual(await sb.go(null), true);
  assert.deepStrictEqual(sb.gotos, [5, -9, -9]);
  const dry = lake(() => true); dry.wet = false;
  assert.strictEqual(await dry.go(null), false);
  assert.strictEqual(dry.gotos.length, 0, 'au sec : rien à faire');
});

test('câblage : table et four passent par la rive', () => {
  assert.match(fnSrc('withCraftingTable'), /!inPlace && typeof goToShoreForPlace === 'function' && await goToShoreForPlace\(taskToken\)/);
  assert.match(fnSrc('placeFurnace'), /await goToShoreForPlace\(tok\)/);
});
