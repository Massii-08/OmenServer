'use strict';
// LES MINUTEURS QUI CREUSENT PENDANT UN TRAJET : le VRAI texte d'index.js, dans un monde de poche.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { world, miner, waitTicks } = require('./bench/monde');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const cut = (from, to) => { const a = SRC.indexOf(from); assert.ok(a > 0, from + ' introuvable'); const b = SRC.indexOf(to, a); assert.ok(b > a, to + ' introuvable'); return SRC.slice(a, b); };
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };

/** Le minuteur découpé dans index.js. Ce que le test ne fournit pas vaut `false`, comme dans index.floorguard.test.js. */
function timer(text, bot, events, more) {
  let tick = null;
  const box = Object.assign({
    bot, emit: (e) => events.push(e), setInterval: (f) => { tick = f; }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), setTimeout, clearTimeout,
    oregrab: require('./oregrab'), lavaGuard: require('./lavaGuard'), lavaAvoided: () => {}, bestToolFor: () => null, furnaceAround: () => true, _craftDepth: 0, _huntCookBusy: 0, _stairDepth: 0,
    veinBusy: () => false, isInWater: () => false, _furnaceDist: () => null, swallow: (c, e) => { events.push({ type: 'swallow', c, e: String(e && e.stack) }); }, stopMotion: () => { events.push({ type: 'stop' }); },
    vec3Lib: require('vec3'), recordJam: require('./jamEscalate').recordJam, _floatSettleUntil: 0, _furnaceWaitUntil: 0, _jamSample: null,
    pfGoals: require('mineflayer-pathfinder').goals, require, _oreDetourMemo: {}, Math, Date, Object, Promise, String, Set, undefined,
  }, more);
  const sandbox = new Proxy(box, { has: () => true, get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : false), set: (t, k, v) => { t[k] = v; return true; } });
  vm.runInNewContext(`(function (sb) { with (sb) { ${fnSrc('withTimeout')}\n${text} } })`)(sandbox);
  return () => tick();
}

/** Au pied d'une paroi de pierre haute de 5, un minerai à deux cases, à portée de bras et en vue. */
function scene(ore) {
  const w = world((x, y, z) => (y <= 63 ? 'stone' : x === 2 && y === 64 && z === 0 ? ore : z === 1 && y < 69 ? 'stone' : null), { pos: [0.5, 64, 0.5], yaw: 0 });
  const bot = miner(w);
  const events = [];
  bot.findBlocks = ({ matching }) => { const b = w.at(2, 64, 0); return [].concat(matching).includes(b.type) ? [b.position] : []; };
  Object.assign(bot, { nearestEntity: () => null, entities: {}, players: {} });
  return { w, bot, events };
}
const unjam = (s, more) => timer(cut('let _jamEsc = null;', '// Anti-stuck FLOTTANT'), s.bot, s.events, more);

test('unjam : il casse DEVANT lui, où qu il regarde (au nord et au sud, il cassait derrière)', async () => {
  for (const [yaw, x, z] of [[0, 0, -1], [Math.PI, 0, 1], [Math.PI / 2, -1, 0], [-Math.PI / 2, 1, 0]]) {
    const s = scene(null);
    s.w.set(0, 65, 1, null); s.w.set(0, 64, 1, null);
    for (let y = 64; y < 69; y++) for (const [a, b] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) s.w.set(a, y, b, 'stone');   // un puits de pierre
    s.bot.pathfinder.goal = { trip: true };
    s.bot.entity.yaw = yaw;
    const tick = unjam(s);
    for (let i = 0; i < 3; i++) { await tick(); await waitTicks(s.bot, 120); }
    assert.deepStrictEqual(s.bot.dug.map(([a, , b]) => [a, b]), [[x, z], [x, z], [x, z]], `cap ${yaw}`);
    s.w.stop();
  }
});
