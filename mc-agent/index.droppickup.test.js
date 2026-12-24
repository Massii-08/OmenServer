'use strict';
// CE QUI TRAÎNE AU SOL (23/12). Le VRAI texte du minuteur de ramassage d'index.js, dans un monde de poche : le bot va
// chercher le fer tombé à quelques pas, une seule fois par objet, avant le filon suivant, et jamais le cadeau d'un autre.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { world, miner } = require('./bench/monde');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const cut = (from, to) => { const a = SRC.indexOf(from); assert.ok(a > 0, from + ' introuvable'); const b = SRC.indexOf(to, a); assert.ok(b > a, to + ' introuvable'); return SRC.slice(a, b); };
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };

/** Une plaine de pierre, un objet au sol en x = 5, un minerai à côté si `ore`. `goto` amène le bot sur le but et ramasse. */
function scene({ item = 'raw_iron', player = null, ore = null, full = false, reach = true } = {}) {
  const w = world((x, y, z) => (y <= 63 ? 'stone' : x === 2 && y === 64 && z === 1 ? ore : null), { pos: [0.5, 64, 0.5], yaw: 0 });
  const bot = miner(w);
  const events = [], goals = [];
  const pocket = [{ name: 'stone_pickaxe', count: 1 }];
  bot.inventory.items = () => pocket;
  bot.inventory.emptySlotCount = () => (full ? 0 : 20);
  const e = { id: 7, name: 'item', displayName: 'Item', type: 'other', height: 0.25, isValid: true, position: new Vec3(5.5, 64, 0.5), getDroppedItem: () => ({ name: item, count: 2 }) };
  bot.entities = { 7: e };
  if (player) bot.entities[9] = { id: 9, type: 'player', name: 'player', username: 'NethBot2', position: new Vec3(...player) };
  bot.nearestEntity = () => null;
  bot.findBlocks = ({ matching }) => { const b = w.at(2, 64, 1); return ore && [].concat(matching).includes(b.type) ? [b.position] : []; };
  bot.pathfinder.goto = async (g) => {
    goals.push(g);
    if (!reach) throw new Error('No path to the goal!');
    assert.ok(g.isEnd(new Vec3(5, 64, 0)), 'le but est la case de l objet');
    bot.entity.position = new Vec3(5.5, 64, 0.5); delete bot.entities[7]; e.isValid = false; pocket.push({ name: item, count: 2 });
  };
  let tick = null;
  const TG = require('./threatgate');
  const box = {
    bot, emit: (x) => events.push(x), setInterval: (f) => { tick = f; }, sleep: async () => {}, setTimeout, clearTimeout,
    oregrab: require('./oregrab'), dropGoal: require('./skills/veinMine').dropGoal, inPickup: require('./skills/veinMine').inPickup, lavaGuard: require('./lavaGuard'), hasLineOfSight: TG.hasLineOfSight, vec3Lib: require('vec3'),
    bestToolFor: () => null, furnaceAround: () => true, veinBusy: () => false, isInWater: () => false, _furnaceDist: () => null, stopMotion: () => {}, _craftDepth: 0, _huntCookBusy: 0, _stairDepth: 0, _oreDetourMemo: {},
    swallow: (c, err) => events.push({ type: 'swallow', c, e: String(err && err.stack) }), pfGoals: require('mineflayer-pathfinder').goals, require, Math, Date, Object, Promise, String, Set, Number, undefined,
  };
  const sandbox = new Proxy(box, { has: () => true, get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : false), set: (t, k, v) => { t[k] = v; return true; } });
  vm.runInNewContext(`(function (sb) { with (sb) { ${['withTimeout', '_groundItems', '_pocketCount', 'canSeeEntityNow'].map(fnSrc).join('\n')}\n${cut('let _oreGrabBusy = false;', '// ── FAIM : FILET INDÉPENDANT')} } })`)(sandbox);
  return { w, bot, events, goals, tick: () => tick() };
}
const picks = (s) => s.events.filter((e) => e.type === 'drop_pickup');

test('du fer brut traîne à 5 blocs → il va le chercher, et dit ce qu il a gagné', async () => {
  const s = scene();
  await s.tick(); await s.tick();
  assert.strictEqual(JSON.stringify(picks(s)), '[{"type":"drop_pickup","item":"raw_iron","d":5,"got":2}]', JSON.stringify(s.events));
  assert.strictEqual(s.goals.length, 1);
  s.w.stop();
});

test('avant le minerai suivant : l objet disparaît en 5 min, le filon non', async () => {
  const s = scene({ ore: 'iron_ore' });
  await s.tick();
  assert.deepStrictEqual([picks(s).length, s.bot.dug.length], [1, 0]);
  s.w.stop();
});

test('du remblai, un objet au pied d un autre joueur, la poche pleine → il ne se détourne pas', async () => {
  for (const o of [{ item: 'cobblestone' }, { player: [8.5, 64, 0.5] }, { full: true }]) {
    const s = scene(o);
    await s.tick();
    assert.deepStrictEqual([s.goals.length, picks(s).length], [0, 0], JSON.stringify(o));
    s.w.stop();
  }
});

test('inatteignable → un seul essai par objet, dit avec got 0', async () => {
  const s = scene({ reach: false });
  await s.tick(); await s.tick(); await s.tick();
  assert.deepStrictEqual([s.goals.length, picks(s).map((e) => e.got).join()], [1, '0'], JSON.stringify(s.events));
  s.w.stop();
});

// dixr1, dixs1 (23/12) : quatre premiers arbres sur six laissés à deux bûches. Sa marche vers un charbon coupée par le planner, le minuteur
// repartait aussitôt vers le charbon SUIVANT : le pathfinder creusait, la bûche en cours était lâchée et le bot emmené loin du tronc.
test('sa marche coupée par un autre, ou un autre qui creuse : il ne part pas vers le minerai suivant', async () => {
  const run = async (why, digs) => {
    const s = scene({ item: 'cobblestone' });
    const ores = [new Vec3(6, 64, 3), new Vec3(6, 64, -3)];
    for (const o of ores) s.w.set(o.x, o.y, o.z, 'coal_ore');
    s.bot.findBlocks = ({ matching }) => ores.filter((o) => matching.includes(s.w.at(o.x, o.y, o.z).type));
    s.bot.heldItem = { name: 'stone_pickaxe', type: s.bot.registry.itemsByName.stone_pickaxe.id };
    let asked = 0;
    s.bot.pathfinder.goto = async () => { asked++; if (digs) s.bot.targetDigBlock = s.w.at(0, 63, 0); throw new Error(why); };
    await s.tick();
    s.w.stop();
    assert.deepStrictEqual(s.events.filter((e) => e.type === 'swallow' && e.c === 'tick:timer'), []);
    return asked;
  };
  assert.strictEqual(await run('No path to the goal!', false), 2, 'pas de chemin : il essaie le suivant');
  assert.strictEqual(await run('The goal was changed before it could be completed!', false), 1);
  assert.strictEqual(await run('No path to the goal!', true), 1);
});
