'use strict';
// Abattre un arbre entier (22/12). Mesuré : 27 s par bûche (525 bûches, 234 min) avec collectBlock ;
// comb1/NethBot3 : 4 bûches de 0,9 à 4,4 min.
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const F = require('./fellTree');
const { gather } = require('./gather');

const LOG = 17;
/** Monde : sol plein à y 69, arbres = [{x,z,y=70,h}] ; le bot (pieds y 70) « marche » instantanément. */
function world({ trees = [], blocks = {}, players = {}, walls = false, drop = true } = {}) {
  const m = new Map(Object.entries(blocks));
  for (const t of trees) for (let i = 0; i < t.h; i++) m.set(`${t.x},${(t.y || 70) + i},${t.z}`, 'oak_log');
  const nameAt = (p) => m.get(`${p.x},${p.y},${p.z}`) || (p.y <= 69 ? 'grass_block' : 'air');
  const inv = [];
  const calls = { goto: [], dig: [], collect: 0, emits: [] };
  const mk = (p) => { const n = nameAt(p); return { name: n, type: n === 'oak_log' ? LOG : 1, position: p, boundingBox: /air|water/.test(n) ? 'empty' : 'block', diggable: true }; };
  const bot = {
    username: 'NethBot1', players, entities: {}, _worldKey: 'overworld', _emit: (e) => calls.emits.push(e),
    entity: { position: new Vec3(0.5, 70, 0.5) },
    registry: { blocksByName: { oak_log: { id: LOG } } },
    inventory: { items: () => (inv.length ? [{ name: 'oak_log', count: inv.length }] : []) },
    blockAt: (p) => mk(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    findBlocks: ({ maxDistance, count }) => [...m.entries()].filter(([, n]) => n === 'oak_log')
      .map(([k]) => new Vec3(...k.split(',').map(Number)))
      .filter((p) => p.distanceTo(bot.entity.position) <= maxDistance)
      .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count),
    findBlock: (o) => { const l = bot.findBlocks({ ...o, count: 1 }); return l[0] ? mk(l[0]) : null; },
    canDigBlock: (b) => b.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.65, 0)) <= 5.1,
    dig: async (b) => { calls.dig.push(b.position.y); m.delete(`${b.position.x},${b.position.y},${b.position.z}`); if (drop) inv.push(1); },
    equip: async () => {}, nearestEntity: () => null, pvp: { attack() {} },
    pathfinder: {
      setGoal() {},
      goto: async (g) => { calls.goto.push(g); if (walls) throw new Error('No path to the goal!'); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); },
    },
    collectBlock: { collect: async () => { calls.collect++; throw new Error('Took to long to decide path to goal!'); } },
  };
  return { bot, calls, m, inv };
}
const at = (m) => (x, y, z) => { const n = m[`${x},${y},${z}`] || (y <= 69 ? 'grass_block' : 'air'); return { name: n, solid: !/air|water/.test(n) }; };
const col = (x, z, h, y = 70) => Array.from({ length: h }, (_, i) => ({ x, y: y + i, z }));

test('trunksOf : une colonne posée au sol = un tronc ; branche, pied dans l eau = non', () => {
  const branch = { x: 6, y: 75, z: 5 };
  assert.deepStrictEqual(F.trunksOf([...col(5, 5, 5), branch], at({})).map((t) => [t.x, t.y, t.z, t.n]), [[5, 70, 5, 5]]);
  assert.deepStrictEqual(F.trunksOf(col(5, 5, 5), at({ '5,69,5': 'water', '5,68,5': 'water' })), []);
  assert.deepStrictEqual(F.trunksOf(col(5, 5, 5), at({ '4,70,5': 'water', '6,70,5': 'water' })), []);
  assert.strictEqual(F.trunksOf(col(5, 5, 12), at({}))[0].n, F.TRUNK_REACH, 'un grand épicéa ne compte que ce qui est à portée');
});

test('pickTrunk : au coût du trajet — un arbre perché à 9 blocs perd contre un arbre de plain-pied à 14', () => {
  const pos = { x: 0, y: 70, z: 0 };
  const high = { x: 9, y: 82, z: 0, n: 5 }, flat = { x: 14, y: 70, z: 0, n: 5 };
  assert.strictEqual(F.pickTrunk([high, flat], { pos, want: 12 }), flat);
  // souche d'une bûche à 3 blocs contre un vrai tronc à 8 : le tronc, si on veut 12 bûches
  const stump = { x: 3, y: 70, z: 0, n: 1 }, trunk = { x: 8, y: 70, z: 0, n: 5 };
  assert.strictEqual(F.pickTrunk([stump, trunk], { pos, want: 12 }), trunk);
  assert.strictEqual(F.pickTrunk([stump, trunk], { pos, want: 1 }), stump);
  assert.strictEqual(F.pickTrunk([stump, trunk], { pos, want: 12, skip: (t) => t === trunk }), stump);
});

test('pickTrunk : trois bots au même point de départ ne vont pas au même arbre', () => {
  const pos = { x: 0, y: 70, z: 0 };
  const a = { x: 6, y: 70, z: 0, n: 5 }, b = { x: -9, y: 70, z: 0, n: 5 };
  assert.strictEqual(F.pickTrunk([a, b], { pos, want: 12 }), a);
  assert.strictEqual(F.pickTrunk([a, b], { pos, want: 12, mates: [{ x: 5, z: 0 }] }), b);
});

test('gather fell : un seul trajet par arbre, toutes les bûches du tronc, collectBlock jamais appelé', async () => {
  const { bot, calls } = world({ trees: [{ x: 8, z: 0, h: 5 }, { x: 12, z: 3, h: 7 }, { x: 60, z: 0, h: 5 }] });
  const r = await gather(bot, { name: ['oak_log'], count: 12, fell: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.got, 12);
  assert.strictEqual(calls.dig.length, 12);
  assert.strictEqual(calls.collect, 0);
  assert.ok(calls.goto.length <= 4, 'approche + entrée dans le tronc, par arbre : ' + calls.goto.length);
  const ev = calls.emits.filter((e) => e.type === 'tree_felled');
  assert.strictEqual(ev.length, 2);
  assert.strictEqual(ev.reduce((s, e) => s + e.got, 0), 12);
});

test('gather fell : arbre inatteignable → pied noté mort, repli sur le chemin historique, borné', async () => {
  const { bot, calls } = world({ trees: [{ x: 8, z: 0, h: 5 }], walls: true });
  const r = await gather(bot, { name: ['oak_log'], count: 12, fell: true });
  assert.strictEqual(r.ok, false);
  assert.ok(bot._mcaDeadBlocks.has('8,70,0'));
  assert.ok(calls.collect >= 1 && calls.collect <= 4);
  assert.ok(calls.emits.some((e) => e.type === 'tree_failed' && e.reason === 'unreachable'));
});

test('gather fell : danger pendant la coupe → lot partiel rendu tout de suite ; jeton annulé → plus un geste', async () => {
  const a = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  const r = await gather(a.bot, { name: ['oak_log'], count: 12, fell: true, danger: () => a.calls.dig.length >= 2 });
  assert.deepStrictEqual([r.ok, r.got, r.reason], [true, 2, 'danger']);
  const b = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  const tok = { get cancelled() { return b.calls.dig.length >= 1; } };
  const r2 = await gather(b.bot, { name: ['oak_log'], count: 12, fell: true }, tok);
  assert.strictEqual(r2.cancelled, true);
  assert.strictEqual(b.calls.dig.length, 1);
});

test('gather fell : bûches cassées mais non ramassées → pas compté, pas de boucle infinie', async () => {
  const { bot, calls } = world({ trees: [{ x: 8, z: 0, h: 5 }], drop: false });
  const r = await gather(bot, { name: ['oak_log'], count: 12, fell: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(calls.dig.length, 5);
});

test('gather sans fell : chemin historique inchangé', async () => {
  const { bot, calls } = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  await gather(bot, { name: ['oak_log'], count: 1 });
  assert.strictEqual(calls.dig.length, 0);
  assert.ok(calls.collect >= 1);
});

test('départ : trois bots côte à côte prennent trois troncs différents ; seul ou trop peu d arbres → le meilleur restant', () => {
  const { pickSpread } = require('./fellTree');
  const trunks = [10, 14, 20].map((x) => ({ x, y: 64, z: 0, n: 5, name: 'oak_log' }));
  const at = (n) => ({ name: n, x: 0, z: 0 });
  const pick = (self, others, tr = trunks) => pickSpread(tr, { pos: { x: 0, y: 64, z: 0 }, want: 5, mates: others.map(at) }, self).x;
  assert.deepStrictEqual([pick('B1', ['B2', 'B3']), pick('B2', ['B1', 'B3']), pick('B3', ['B1', 'B2'])], [10, 14, 20]);
  assert.strictEqual(pick('B3', []), 10);
  assert.strictEqual(pick('B3', ['B1', 'B2'], trunks.slice(0, 1)), 10);
  assert.strictEqual(pickSpread([], { pos: { x: 0, y: 64, z: 0 }, mates: [] }, 'B1'), null);
});
