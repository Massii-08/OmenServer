'use strict';
// CÂBLAGE du 22/10 (NethBot3 : `crafting_table` timeout ×4, `spare_picks` `no_table:no_space` ×4) — on
// exécute le VRAI texte de index.js dans un bac à sable `vm` strict (piège #56).
//   reclaimBlock        : skills/reclaim.js (borné), échec toujours dit
//   recycleNearbyTable  : table d'un autre étage ignorée ; goto raté → liste noire, pas de reprise
//   withCraftingTable   : 2 échecs no_space au même endroit → se décaler (stepAsideForTable) puis re-tenter
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TS = require('./tableSpot');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

function v(x, y, z) {
  return { x, y, z,
    distanceTo(o) { return Math.hypot(o.x - this.x, o.y - this.y, o.z - this.z); },
    floored() { return v(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)); } };
}

function sandbox(o = {}) {
  const sb = {
    events: [], gotos: [], blacklisted: [], collects: 0,
    emit(e) { sb.events.push(e); },
    recycleWorthIt: TS.recycleWorthIt, createNoSpaceMemo: TS.createNoSpaceMemo, stepAsideCells: TS.stepAsideCells,
    TABLE_SEEK: 48, TABLE_REACH: 6,
    _badTables: { has: () => false },
    _nearestTable: o.nearestTable || (() => null),
    stopMotion: () => { sb.stopped = (sb.stopped || 0) + 1; },
    sleep: async () => {},
    taskToken: { cancelled: false }, tableKey: require('./skills/craft').tableKey,
    vec3Lib: (x, y, z) => ({ x, y, z }),
    Math, Date, Promise, setTimeout, clearTimeout,
    reclaimPlaced: async () => { sb.collects++; return { ok: true, got: true }; },
    makeRoomForTableReclaim: async () => {},
    pfGoals: {
      GoalNear: function (x, y, z) { this.x = x; this.y = y; this.z = z; },
      GoalBlock: function (x, y, z) { this.x = x; this.y = y; this.z = z; this.block = true; },
    },
    bot: {
      entity: { position: o.pos || v(0.5, 15, 0.5) },
      registry: { blocksByName: { crafting_table: { id: 58 } } },
      findBlock: () => null,
      blockAt: o.blockAt || (() => null),
      equip: async () => {},
      inventory: { items: () => (o.items || []) },
      pathfinder: { goto: async (g) => { sb.gotos.push(g); if (o.onGoto) o.onGoto(g, sb); } },
    },
  };
  sb.swallow = sb.swallow || (() => {}); sb.boundedTask = sb.boundedTask || (async (start) => start(sb.taskToken));   // audit 22/12
  vm.createContext(sb);
  run(sb, [fnSrc('withTimeout'), 'let _standingTable = null;', constSrc('STANDING_MAX_DIST'), constSrc('TABLE_WALK_CHEAP'), fnSrc('tableSeekDist'), fnSrc('standingTableBlock'), fnSrc('reclaimStandingTable'),
    fnSrc('reclaimBlock'), fnSrc('recycleNearbyTable'),
    'const _noSpaceMemo = createNoSpaceMemo();', constSrc('STEP_ASIDE_GOTO_MS'), fnSrc('stepAsideForTable'),
    'this.reclaimBlock = reclaimBlock; this.recycleNearbyTable = recycleNearbyTable; this.stepAsideForTable = stepAsideForTable;',
    'this.memo = _noSpaceMemo; this.reclaimStandingTable = reclaimStandingTable; this.standingTableBlock = standingTableBlock; this.tableSeekDist = tableSeekDist;'].join('\n'));
  return sb;
}

test('reclaimBlock : le résultat de skills/reclaim est rendu, l\'échec est dit avec sa raison', async () => {
  const sb = sandbox({ blockAt: (p) => ({ name: 'crafting_table', boundingBox: 'block', position: p }) });
  assert.strictEqual(await sb.reclaimBlock(v(0, 53, 0)), true);
  sb.reclaimPlaced = async () => ({ ok: false, reason: 'not_picked' });
  assert.strictEqual(await sb.reclaimBlock(v(0, 53, 0)), false);
  assert.ok(sb.events.some((e) => e.type === 'reclaim_failed' && e.reason === 'not_picked' && e.block === 'crafting_table'));
  sb.reclaimPlaced = async () => { throw new Error('boum'); };
  assert.strictEqual(await sb.reclaimBlock(v(0, 53, 0)), false, 'jamais de throw');
});

test('table debout : gardée pour un craft, reprise avant tout autre but, laissée si le bot est loin', async () => {
  const sb = sandbox({ pos: v(0.5, 15, 0.5), blockAt: (p) => ({ name: 'crafting_table', boundingBox: 'block', position: p }) });
  const stand = (t) => run(sb, `_standingTable = ${JSON.stringify(t)}`);
  stand({ x: 1, y: 15, z: 0 });
  await sb.reclaimStandingTable({ skill: 'craft' });
  assert.strictEqual(sb.collects, 0);
  await sb.reclaimStandingTable({ skill: 'gather' });
  assert.strictEqual(sb.collects, 1);
  await sb.reclaimStandingTable({ skill: 'gather' });
  assert.strictEqual(sb.collects, 1, 'une seule fois');
  stand({ x: 40, y: 15, z: 0 });
  await sb.reclaimStandingTable({ skill: 'gather' });
  assert.strictEqual(sb.collects, 1);
  assert.ok(sb.events.some((e) => e.type === 'table_left'));
});

test('table debout : disponible tant qu\'elle est là, à deux pas et utilisable ; sinon le but redevient dû', () => {
  let name = 'crafting_table';
  const sb = sandbox({ pos: v(0.5, 15, 0.5), blockAt: (p) => ({ name, position: p }) });
  const stand = (t) => run(sb, `_standingTable = ${JSON.stringify(t)}`);
  assert.strictEqual(sb.standingTableBlock(), null, 'aucune table laissée debout');
  stand({ x: 1, y: 15, z: 0 });
  assert.ok(sb.standingTableBlock());
  name = 'air';
  assert.strictEqual(sb.standingTableBlock(), null, 'cassée par quelqu\'un');
  name = 'crafting_table';
  stand({ x: 40, y: 15, z: 0 });
  assert.strictEqual(sb.standingTableBlock(), null, 'emmené au loin');
});

test('table debout : planches à refaire entre deux crafts → elle reste', async () => {
  const sb = sandbox({ blockAt: (p) => ({ name: 'crafting_table', position: p }) });
  run(sb, '_standingTable = { x: 1, y: 15, z: 0 }');
  await sb.reclaimStandingTable({ skill: 'craftPlanks' });
  assert.strictEqual(sb.collects, 0);
});

test('withCraftingTable({stay}) : posée une fois pour deux crafts ; un craft raté la reprend', async () => {
  let table = null;
  const sb = sandbox({ nearestTable: () => (table ? { position: table } : null), items: [{ name: 'crafting_table', count: 1 }] });
  sb.places = 0; sb.findLandTarget = () => null; sb.craftItem = async () => ({ ok: true }); sb.craftHands = (f) => f(); sb.blacklistBadTable = () => {};
  sb.tablePlan = require('./skills/craft').tablePlan;
  sb.placeBlockNear = async () => { sb.places++; table = v(1, 15, 0); return { ok: true, pos: table }; };
  sb.waitForBlock = async () => true;
  run(sb, fnSrc('withCraftingTable') + '\nthis.withCraftingTable = withCraftingTable;');
  let at = 0;
  const fn = async () => { at++; return table ? { ok: true } : { ok: false, reason: 'no_recipe' }; };
  assert.strictEqual((await sb.withCraftingTable(fn, { stay: true })).ok, true);
  assert.strictEqual((await sb.withCraftingTable(fn, { stay: true })).ok, true);
  assert.strictEqual(sb.places, 1);
  assert.strictEqual(sb.collects, 0);
  assert.strictEqual(at, 2);
  table = null;
  await sb.withCraftingTable(async () => ({ ok: false, reason: 'craft_failed' }), { stay: true });
  assert.strictEqual(sb.collects, 1);
});

test('tableSeekDist : loin seulement quand en refaire une est impossible', () => {
  const d = (items) => sandbox({ items }).tableSeekDist();
  assert.strictEqual(d([{ name: 'crafting_table', count: 1 }]), 12);
  assert.strictEqual(d([{ name: 'oak_log', count: 3 }]), 12);
  assert.strictEqual(d([{ name: 'oak_planks', count: 5 }]), 48);
  assert.strictEqual(d([]), 48);
});

test('recycleNearbyTable : table abandonnée 38 blocs plus haut (cas NethBot3) → liste noire, AUCUN trajet', async () => {
  const table = { position: v(-309, 53, 342) };
  const sb = sandbox({ pos: v(-304.5, 15, 331.5), nearestTable: () => table });
  const r = await sb.recycleNearbyTable((p, why) => sb.blacklisted.push(why));
  assert.strictEqual(r, null, 'aucune candidate → l\'appelant fabrique sur place');
  assert.deepStrictEqual(sb.blacklisted, ['other_level']);
  assert.strictEqual(sb.gotos.length, 0);
  assert.strictEqual(sb.collects, 0);
});

test('recycleNearbyTable : même étage mais goto raté → liste noire unreachable, pas de reprise', async () => {
  const table = { position: v(20, 16, 0) };
  const sb = sandbox({ nearestTable: () => table });        // goto ne bouge pas le bot
  const r = await sb.recycleNearbyTable((p, why) => sb.blacklisted.push(why));
  assert.strictEqual(r, false);
  assert.deepStrictEqual(sb.blacklisted, ['unreachable']);
  assert.strictEqual(sb.collects, 0, 'pas de collectBlock vers une table qu\'on n\'a pas atteinte');
  assert.ok(sb.events.some((e) => e.type === 'table_recycled' && e.ok === false && e.why === 'unreachable'));
});

test('stepAsideForTable : tunnel vers l\'est → GoalBlock à 2 blocs, déplacé, event ok', async () => {
  const world = {};
  for (let x = -1; x <= 5; x++) { world[`${x},14,0`] = 'stone'; world[`${x},15,0`] = 'air'; world[`${x},16,0`] = 'air'; }
  world['-2,15,0'] = 'stone';
  const sb = sandbox({
    blockAt: (p) => { const n = world[`${p.x},${p.y},${p.z}`]; return n ? { name: n, boundingBox: n === 'air' ? 'empty' : 'block' } : null; },
    onGoto: (g, s) => { s.bot.entity.position = v(g.x + 0.5, g.y, g.z + 0.5); },
  });
  assert.strictEqual(await sb.stepAsideForTable(), true);
  assert.ok(sb.gotos[0].block && sb.gotos[0].x === 2 && sb.gotos[0].z === 0, JSON.stringify(sb.gotos[0]));
  assert.ok(sb.events.some((e) => e.type === 'table_step_aside' && e.ok === true && e.dist === 2));
});

test('stepAsideForTable : aucune case praticable → false, event ok:false (jamais de boucle muette)', async () => {
  const sb = sandbox({});
  assert.strictEqual(await sb.stepAsideForTable(), false);
  assert.ok(sb.events.some((e) => e.type === 'table_step_aside' && e.ok === false));
});

test('withCraftingTable (source) : no_space noté par endroit, décalage AVANT le repli findLandTarget, jamais en inPlace ni sur unloaded', () => {
  const body = fnSrc('withCraftingTable');
  const i = body.indexOf('_noSpaceMemo.note(');
  const j = body.indexOf('stepAsideForTable()');
  const k = body.indexOf('findLandTarget(bot, 24)');
  assert.ok(i > 0 && j > i && k > j, 'note → décalage → repli');
  assert.match(body, /place\.reason === 'no_space' && !place\.unloaded/);
  assert.match(body, /!inPlace && _noSpaceMemo\.shouldShift\(/);
  assert.match(SRC, /^const _noSpaceMemo = createNoSpaceMemo\(\);/m, 'mémoire au NIVEAU MODULE (#56)');
});
