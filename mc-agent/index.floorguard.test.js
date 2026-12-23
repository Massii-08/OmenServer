'use strict';
// LE BLOC QUI NOUS PORTE AU-DESSUS D'UN GOUFFRE (23/12, carteD2 : deux chutes mortelles en 4 min). Le VRAI texte
// d'index.js (gardes posées au spawn, minuteur du ramassage), le vrai `gather` et le vrai plugin collectBlock, dans un monde
// qui a la vraie physique.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { world, miner, waitTicks } = require('./bench/monde');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const cut = (from, to) => { const a = SRC.indexOf(from); assert.ok(a > 0, from + ' introuvable'); const b = SRC.indexOf(to, a); assert.ok(b > a, to + ' introuvable'); return SRC.slice(a, b); };
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };

/** Les enveloppes de `bot.dig` telles que `onSpawn` les pose, dans leur ordre. */
function wireDig(bot, events) {
  const text = cut('  boundBotDig(bot, { emit });', '  watchPickLoss(bot');
  const names = { bot, emit: (e) => events.push(e), isMyFurnace: () => false, ...require('./digBound'), ...require('./furnaceJob'), ...(() => { try { return require('./floorGuard'); } catch (e) { return {}; } })() };
  vm.runInNewContext(text, names);
}

/** Le vrai minuteur du ramassage. Tout ce que le test ne fournit pas vaut `false`, comme dans index.veinmine.test.js. */
function pickupTimer(bot, events) {
  const text = cut('let _oreGrabBusy = false;', '// ── FAIM : FILET INDÉPENDANT');
  let tick = null;
  const box = {
    bot, emit: (e) => events.push(e), setInterval: (f) => { tick = f; }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), setTimeout, clearTimeout,
    oregrab: require('./oregrab'), lavaGuard: require('./lavaGuard'), lavaAvoided: () => {}, bestToolFor: () => null, furnaceAround: () => true, _craftDepth: 0, _huntCookBusy: 0, _stairDepth: 0,
    veinBusy: () => false, isInWater: () => false, _furnaceDist: () => null, _groundItems: () => [], swallow: (c, e) => { events.push({ type: 'swallow', c, e: String(e && e.stack) }); }, stopMotion: () => {},
    pfGoals: require('mineflayer-pathfinder').goals, require, _oreDetourMemo: {}, Math, Date, Object, Promise, String, Set, undefined,
  };
  const sandbox = new Proxy(box, { has: () => true, get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : false), set: (t, k, v) => { t[k] = v; return true; } });
  vm.runInNewContext(`(function (sb) { with (sb) { ${fnSrc('withTimeout')}\n${text} } })`)(sandbox);
  return () => tick();
}

/** Grotte sous un plafond d'un bloc : le minerai porte le bot, 55 blocs de vide dessous. */
const ceiling = (ore, more = {}) => (x, y, z) => { const k = `${x},${y},${z}`; if (k in more) return more[k]; return y === 63 ? (x === 0 && z === 0 ? ore : 'stone') : y <= 8 ? 'stone' : null; };
function scene(ore, more) {
  const w = world(ceiling(ore, more), { pos: [0.5, 64, 0.5] });
  const bot = miner(w);
  const events = [];
  const near = ({ matching, maxDistance = 16, count = 1 }) => {
    const ids = [].concat(matching); const p = bot.entity.position.floored(); const r = Math.min(8, Math.ceil(maxDistance)); const out = [];
    for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) { const q = p.offset(x, y, z); if (ids.includes(bot.blockAt(q).type)) out.push(q); }
    return out.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count);
  };
  Object.assign(bot, { findBlocks: near, findBlock: (o) => { const l = near(o); return l.length ? bot.blockAt(l[0]) : null; }, nearestEntity: () => null, entities: {}, players: {} });
  wireDig(bot, events);
  return { w, bot, events, stop: w.stop, refused: () => events.filter((e) => e.type === 'dig_refused_void') };
}

test('carteD2/NethBot3 13,626 : le ramassage ne casse plus le minerai de fer qui le porte, il se décale et le prend de côté', async () => {
  const s = scene('iron_ore');
  const tick = pickupTimer(s.bot, s.events);
  await tick();
  await waitTicks(s.bot, 80);
  assert.strictEqual(s.bot.entity.position.y, 64, `il est tombé : ${s.bot.entity.position} ${JSON.stringify(s.events)}`);
  assert.strictEqual(s.w.at(0, 63, 0).name, 'air', 'le minerai est pris quand même');
  assert.deepStrictEqual(s.refused(), [{ type: 'dig_refused_void', block: 'iron_ore', depth: 24, on: 'void', aside: true }]);
  assert.strictEqual(s.events.filter((e) => e.type === 'ore_grabbed').length, 1);
  s.stop();
});

test('minerai seul au-dessus du vide (aucun sol à côté) : laissé, dit une fois, et la passe suivante prend le minerai d à côté', async () => {
  // Pilier d'un bloc : pas un sol plein à une case. Un charbon à deux cases, à portée de bras.
  const hole = {}; for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) if (x || z) hole[`${x},63,${z}`] = null;
  const s = scene('iron_ore', Object.assign(hole, { '2,64,0': 'coal_ore' }));
  const tick = pickupTimer(s.bot, s.events);
  for (let i = 0; i < 6; i++) { await tick(); await waitTicks(s.bot, 16); }
  assert.strictEqual(s.bot.entity.position.y, 64);
  assert.strictEqual(s.w.at(0, 63, 0).name, 'iron_ore');
  assert.deepStrictEqual(s.refused().map((e) => e.aside), [false]);
  assert.deepStrictEqual(s.bot.dug, [[2, 64, 0]]);
  s.stop();
});

test('carteD2/NethBot1 9,61 : `gather` d un charbon qui le porte, par le vrai collectBlock → il ne tombe pas', async () => {
  const { CollectBlock } = require('mineflayer-collectblock/lib/CollectBlock');
  const { gather } = require('./skills/gather');
  const s = scene('coal_ore', { '3,63,0': 'coal_ore' });
  s.bot.pathfinder = { goal: null, movements: { safeToBreak: () => true }, setMovements() {}, stop() {}, setGoal() {}, goto: async () => {} };
  s.bot.tool = { equipForBlock: async () => {} };
  s.bot.inventory.emptySlotCount = () => 20;
  // Le plugin reconnaît ses cibles au nom de leur classe.
  const at = s.bot.blockAt; class Block {} s.bot.blockAt = (p) => Object.assign(new Block(), at(p));
  s.bot.collectBlock = new CollectBlock(s.bot);
  s.bot.collectBlock.movements = null;
  const r = await gather(s.bot, { name: ['coal_ore'], count: 1, maxDistance: 6 });
  await waitTicks(s.bot, 80);
  assert.strictEqual(s.bot.entity.position.y, 64, `il est tombé : ${s.bot.entity.position} ${JSON.stringify(s.events)}`);
  assert.deepStrictEqual([r.ok, r.got], [true, 1]);
  assert.strictEqual(s.w.at(0, 63, 0).name, 'air');
  assert.deepStrictEqual(s.refused().map((e) => [e.block, e.aside]), [['coal_ore', true]]);
  s.stop();
});

test('câblage : une garde par bot, les trois Movements, et le ramassage saute le minerai refusé', () => {
  assert.match(SRC, /guardFurnaceDig\(bot, isMyFurnace\);\s*guardFloorDig\(bot, \{ emit \}\);/);
  assert.match(SRC, /guardFurnaces\(m, isMyFurnace\); guardFloorMoves\(m, bot\);/);
  assert.match(SRC, /if \(bot\._mcaFloor && bot\._mcaFloor\.left\(blk\)\) continue;/);
  const s = scene('iron_ore');
  const once = s.bot.dig;
  wireDig(s.bot, s.events);
  assert.strictEqual(s.bot.dig, once, 'réapparition : pas de deuxième enveloppe');
  s.stop();
});
