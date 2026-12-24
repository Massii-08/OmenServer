'use strict';
// CÂBLAGE du bouchage (plug.js, 23/12) : le vrai texte de index.js dans un bac à sable, sur un petit monde de blocs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { plugWanted, plugSpot } = require('./plug');
const { nightSealCells } = require('./nightWork');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) { const m = SRC.match(re); assert.ok(m, `${label} introuvable dans index.js`); return m[0]; }
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const key = (x, y, z) => [x, y, z].join(',');

/** Monde de pierre ; `air` = cases vides. Poser un bloc remplit la case. */
function monde(o = {}) {
  const air = new Set((o.air || []).map((c) => key(...c)));
  const pos = Object.assign({ x: 0.5, y: 40, z: 0.5 }, o.at);
  const cobble = { name: 'cobblestone', count: o.cobble === undefined ? 32 : o.cobble };
  const w = { events: [], t: 1_000_000, placed: [], stops: 0, brave: false };
  const bot = {
    entity: { position: pos }, health: o.hp || 17, inventory: { items: () => (cobble.count ? [cobble] : []) },
    entities: Object.fromEntries((o.foes || []).map(([name, x, y, z], i) => [i + 1, { name, isValid: true, kind: 'Hostile mobs', position: { x, y, z } }])),
    blockAt: (p) => (air.has(key(p.x, p.y, p.z)) ? { name: 'cave_air', boundingBox: 'empty', position: p } : { name: 'stone', boundingBox: 'block', position: p }),
    equip: async () => {},
    placeBlock: async (ref, f) => { const c = key(ref.position.x + f.x, ref.position.y + f.y, ref.position.z + f.z); assert.ok(air.has(c), 'pose dans du vide'); air.delete(c); cobble.count--; w.placed.push(c); },
    pathfinder: { goto: async (g) => { w.gone = g; Object.assign(pos, { x: g.x + 0.5, y: g.y, z: g.z + 0.5 }); } },
  };
  const sb = {
    bot, console, Object, Math, Set, Map, Number, Promise, JSON, String, Date: { now: () => w.t },
    emit: (e) => w.events.push(e), swallow: (c, e) => { throw e; }, taskToken: { cancelled: false },
    plugWanted, plugSpot, nightSealCells, NEUTRAL_NO_PROVOKE: new Set(['enderman']), isFleeHostile: (e) => e.kind === 'Hostile mobs',
    cellBlockCount: () => cobble.count, _nightCellItem: () => (cobble.count ? cobble : null), nestBrave: () => w.brave,
    vec3Lib: (x, y, z) => ({ x, y, z }), isInWater: () => !!o.water, _shelterInFlight: null, stopMotion: () => { w.stops++; },
    withTimeout: (p) => p, pfGoals: { GoalBlock: function (x, y, z) { this.x = x; this.y = y; this.z = z; } },
  };
  vm.createContext(sb);
  vm.runInContext(['PLUG_SKILLS', 'PLUG_RETRY_MS', 'PLUG_MAX_MS'].map(constSrc).concat(['_plugRetryAt', '_plugged'].map(letSrc),
    ['rockAbove', 'pluggedHere', '_nightFill', 'nightSealOpen', 'plugStep'].map(fnSrc)).join('\n'), sb);
  return { w, sb, bot, air, open: () => sb.nightSealOpen().length };
}
/** Bas d'un escalier qui monte vers l'ouest, 3 cases de haut. */
const ESCALIER = Array.from({ length: 8 }, (_, k) => [0, 1, 2].map((h) => [-k, 40 + k + h, 0])).flat();
const SQUELETTES = [['skeleton', 8, 39, 5], ['skeleton', 9, 40, -3]];   // 6,30 : cachés, à 9 blocs

test('carteC10 : deux squelettes cachés, un four à fabriquer → deux ou trois blocs, puis on travaille', async () => {
  const m = monde({ air: ESCALIER, foes: SQUELETTES });
  assert.strictEqual(await m.sb.plugStep('furnace'), true);
  assert.strictEqual(m.open(), 0);
  assert.ok(m.w.placed.length >= 1 && m.w.placed.length <= 3, m.w.placed.join(' '));
  const e = m.w.events.find((x) => x.type === 'passage_plugged');
  assert.deepStrictEqual([e.ok, e.goal, e.foes, e.open, e.moved], [true, 'furnace', 2, 0, 0]);
  assert.strictEqual(m.sb.pluggedHere(), true);
  assert.strictEqual(await m.sb.plugStep('spare_picks'), true);             // déjà fermé : ni pose, ni trace
  assert.strictEqual(m.w.events.length, 1);
});

// pillarPlace.js (24/12) : sous un arc bandé, une pose attend la flèche, 1,2 s au plus. Prise sur les 1,5 s du bloc, l'attente le ferait partir après coup.
test('un archer le vise : chaque bloc attend sa flèche avant que son délai parte', async () => {
  const m = monde({ air: ESCALIER, foes: SQUELETTES });
  const order = [];
  m.bot._mcaPlaceReady = async (c) => { order.push('attend ' + key(c.x, c.y, c.z)); };
  m.sb.withTimeout = (p) => { order.push('délai'); return p; };
  assert.strictEqual(await m.sb.plugStep('furnace'), true);
  assert.deepStrictEqual(order, m.w.placed.flatMap((c) => ['attend ' + c, 'délai']));
  assert.match(fnSrc('closeBehind'), /await bot\._mcaPlaceReady\(c\);\n\s+if \(await withTimeout\(_nightFill\(c\), 1500/);
});

test('au bord d une salle : quelques marches plus haut, puis il bouche', async () => {
  const salle = [];
  for (let x = 1; x <= 6; x++) for (let y = 39; y <= 43; y++) for (let z = -4; z <= 4; z++) salle.push([x, y, z]);
  const m = monde({ air: ESCALIER.concat(salle, [[0, 40, 1], [0, 41, 1], [0, 40, -1], [0, 41, -1]]), foes: SQUELETTES });
  assert.strictEqual(await m.sb.plugStep('spare_picks'), true);
  assert.ok(m.w.gone && m.w.gone.x < 0, 'il est remonté');
  assert.strictEqual(m.open(), 0);
});

test('on ne bouche pas : un seul monstre, un bot en armure, dehors, dans l eau, sans blocs', async () => {
  for (const o of [{ foes: [SQUELETTES[0]] }, { foes: SQUELETTES, brave: true }, { foes: SQUELETTES, water: true }]) {
    const m = monde(Object.assign({ air: ESCALIER }, o));
    m.w.brave = !!o.brave;
    assert.strictEqual(await m.sb.plugStep('furnace'), false);
    assert.strictEqual(m.w.events.length, 0);
  }
  const dehors = monde({ air: ESCALIER.concat(Array.from({ length: 40 }, (_, k) => [0, 40 + k, 0])), foes: SQUELETTES });
  assert.strictEqual(await dehors.sb.plugStep('furnace'), false);
  const vide = monde({ air: ESCALIER, foes: SQUELETTES, cobble: 0 });
  assert.strictEqual(await vide.sb.plugStep('furnace'), false);
  assert.strictEqual(vide.w.events[0].why, 'too_open');
  await vide.sb.plugStep('furnace');
  assert.strictEqual(vide.w.events.length, 1, 'pas de nouvel essai avant 20 s');
});

test('câblage : avant un but sur place, avant la forge, et à chaque attente devant le four', () => {
  assert.match(fnSrc('runSkillWithTelemetry'), /PLUG_SKILLS\.has\(g\.skill\)\) await plugStep\(g\.name\);[^\n]*\n  await settleSurvivalKit\(\);/);
  assert.match(fnSrc('_forgeRun'), /await plugStep\('forge'\)/);
  assert.match(fnSrc('workNearFurnace'), /await plugStep\('furnace_wait'\);[\s\S]{0,200}?await settleSurvivalKit/);
  assert.match(fnSrc('cellPlaceOpts'), /pluggedHere\(\)/);
  assert.match(fnSrc('placeFurnace'), /pluggedHere\(\)\) \? cellPlaceOpts\(\)/);
});
