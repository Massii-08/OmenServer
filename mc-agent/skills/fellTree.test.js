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
      goto: async (g) => { calls.goto.push(g); if (walls) throw new Error('No path to the goal!'); bot.entity.position = new Vec3(g.x + 0.5, g.y === undefined ? 70 : g.y, g.z + 0.5); },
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

test('gather fell : après chaque arbre l appelant sait combien il en reste (hache au premier arbre) ; un raté ne coupe pas la récolte', async () => {
  const { bot } = world({ trees: [{ x: 8, z: 0, h: 5 }, { x: 12, z: 3, h: 7 }] });
  const left = [];
  const r = await gather(bot, { name: ['oak_log'], count: 12, fell: true, afterTree: async (n) => { left.push(n); throw new Error('craft raté'); } });
  assert.strictEqual(r.got, 12);
  assert.deepStrictEqual(left, [9, 5, 2], 'à la 3e bûche du tronc de 7, après lui, à la 3e du second ; plus rien à couper ensuite');
});

// 23/12 : premier arbre coupé en entier à la main (7 bûches, 23 à 27 s), puis la hache. Un joueur s'arrête à la 3e bûche.
test('gather fell : trois bûches en poche → l appelant s outille au milieu de l arbre, une fois, et les bûches dépensées restent comptées', async () => {
  const { bot, calls, inv } = world({ trees: [{ x: 8, z: 0, h: 7 }, { x: 14, z: 0, h: 7 }] });
  const items = bot.inventory.items; let axe = false;
  bot.inventory.items = () => items().concat(axe ? [{ name: 'wooden_axe', count: 1 }] : []);
  const seen = [];
  const r = await gather(bot, { name: ['oak_log'], count: 11, fell: true, afterTree: async (left) => {
    seen.push([left, calls.dig.length]);
    if (axe) return false;
    axe = true; inv.splice(0, 3); bot.entity.position = new Vec3(9.5, 70, 0.5);       // sorti du tronc pour reprendre la table
    return true;
  } });
  assert.deepStrictEqual(seen[0], [8, 3], 'à la 3e bûche, 8 encore à couper');
  assert.strictEqual(seen.filter(([, d]) => d < 7).length, 1, JSON.stringify(seen));
  assert.ok(r.got >= 11, 'les 3 bûches de la hache comptent : ' + r.got);
  assert.ok(inv.length >= 8, 'reste en poche ' + inv.length);
  const own = world({ trees: [{ x: 8, z: 0, h: 7 }] });
  const mine = own.bot.inventory.items;
  own.bot.inventory.items = () => mine().concat([{ name: 'stone_axe', count: 1 }]);
  const s2 = [];
  await gather(own.bot, { name: ['oak_log'], count: 7, fell: true, afterTree: async (l) => { s2.push(own.calls.dig.length); } });
  assert.deepStrictEqual(s2, [], 'hache en poche : rien à faire au milieu');
});

// carteD6/NethBot2, dixt1/NethBot3 (23/12) : une bûche restée au sol, deux en poche à la troisième coupée. L'appelant refuse, et tout le tronc
// partait à la main : l'essai était dépensé.
test('gather fell : une bûche restée au sol → la hache se fait à la quatrième, pas après tout l arbre', async () => {
  const { bot, calls, inv } = world({ trees: [{ x: 8, z: 0, h: 7 }] });
  const dig = bot.dig, seen = [];
  bot.dig = async (b) => { await dig(b); if (calls.dig.length === 1) inv.pop(); };
  let axe = false;
  await gather(bot, { name: ['oak_log'], count: 6, fell: true, afterTree: async () => {
    if (axe || inv.length < 3) return false;
    seen.push(calls.dig.length); axe = true;
    return true;
  } });
  assert.deepStrictEqual(seen, [4]);
});

test('gather fell : le compte y est → il laisse la cime quand il en reste plus de deux', async () => {
  const a = world({ trees: [{ x: 8, z: 0, h: 7 }] });
  assert.strictEqual((await gather(a.bot, { name: ['oak_log'], count: 3, fell: true })).got, 3);
  const b = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  assert.strictEqual((await gather(b.bot, { name: ['oak_log'], count: 3, fell: true })).got, 5, 'deux de plus : il finit le tronc');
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

/** Marche qui échoue `fails` fois après avoir avancé de `step` blocs vers l'arbre, puis aboutit. */
function stumbling(bot, { fails, step, message = 'goto_timeout' }) {
  const real = bot.pathfinder.goto;
  let n = 0;
  bot.pathfinder.goto = async (g) => {
    if (n++ >= fails) return real(g);
    const p = bot.entity.position;
    const d = Math.hypot(g.x - p.x, g.z - p.z) || 1;
    p.x += ((g.x - p.x) / d) * step; p.z += ((g.z - p.z) / d) * step;   // muté en place, comme mineflayer
    throw new Error(message);
  };
}

test('gather fell : trajet inachevé mais qui avance → la marche continue vers CET arbre, sans échec compté', async () => {
  const { bot, calls } = world({ trees: [{ x: 26, z: 0, h: 5 }] });
  stumbling(bot, { fails: 2, step: 8 });
  const r = await gather(bot, { name: ['oak_log'], count: 5, fell: true });
  assert.deepStrictEqual([r.ok, r.got, calls.collect], [true, 5, 0]);
  assert.deepStrictEqual(calls.emits.filter((e) => /^tree_/.test(e.type)).map((e) => e.type), ['tree_felled']);
});

test('gather fell : but volé par un autre minuteur → même arbre retenté ; sans fin → borné et condamné', async () => {
  const a = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  stumbling(a.bot, { fails: 1, step: 0, message: 'The goal was changed before it could be completed!' });
  assert.strictEqual((await gather(a.bot, { name: ['oak_log'], count: 5, fell: true })).got, 5);
  assert.strictEqual(a.calls.collect, 0);
  const b = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  stumbling(b.bot, { fails: 1e9, step: 0, message: 'The goal was changed before it could be completed!' });
  assert.strictEqual((await gather(b.bot, { name: ['oak_log'], count: 5, fell: true })).ok, false);
  assert.ok(b.bot._mcaDeadBlocks.has('8,70,0'));
  assert.strictEqual(b.calls.emits.filter((e) => e.type === 'tree_failed').length, 2);
});

// ── CHACUN SON ARBRE (23/12, rdvp1 à 1,4 min : trois bots sur le tronc (68,66,-8), got 5, 0 et 0) ──
const os = require('os'); const fs = require('fs'); const path = require('path');
const { createClaims } = require('../claims');
const claimsFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-')), 'claims.json');

test('claimTree : partis l un après l autre, trois bots prennent trois troncs ; tous pris → le meilleur, sans attendre', () => {
  const file = claimsFile();
  const trunks = [10, 14, 20].map((x) => ({ x, y: 64, z: 0, n: 5 }));
  const ctx = { pos: { x: 0, y: 64, z: 0 }, want: 5, mates: [] };                // personne à ≤ 10 blocs : pickSpread ne voyait rien
  const pick = (u, tr = trunks) => F.claimTree(createClaims(file, { username: u }), tr, ctx, u);
  assert.deepStrictEqual(['B1', 'B2', 'B3'].map((u) => pick(u).tree.x), [10, 14, 20]);
  assert.deepStrictEqual([pick('B4').tree.x, pick('B4').key], [10, null]);
  assert.strictEqual(pick('B1').tree.x, 10, 'le sien lui reste');
  assert.deepStrictEqual(F.claimTree(null, [], ctx, 'B1'), { tree: null, key: null });
});

// 24/12 : 19 arbres sur 239 n'avaient aucun chemin à pied, et prenaient 60 % de la marche. Carte n°1 : l'un d'eux, « à 17 blocs, de plain-pied »,
// passait devant ceux du bas de la pente (12 à 30 s, dix parties de suite, trois chutes de 19 blocs).
const { sliced } = require('../oreRoute');
const AIR = { k: 0, s: 0 }, ROCK = { k: 1, s: 1 }, LEAVES = { k: 2, s: 0.65 };
/** Relief : `h(x, z)` = hauteur des pieds ; `over` = cases particulières. */
const relief = (h, over = {}) => (x, y, z) => over[`${x},${y},${z}`] || (y < h(x, z) ? ROCK : AIR);
const flood = (cell, trunks, ctx) => sliced(F.walkTimes(cell, trunks, { pos: { x: 0.5, y: 70, z: 0.5 }, want: 11, ...ctx }));
const RAVINE = (x) => (x >= 8 && x <= 10 ? 50 : 70);

test('walkTimes : la marche par le sol, pas la ligne droite ; ravin, falaise ou mur : pas de chemin', async () => {
  const one = async (cell, t, ctx) => (await flood(cell, [t], ctx)).get(F.treeKey(t));
  const flat = await one(relief(() => 70), { x: 14, y: 70, z: 0, n: 7 });
  assert.ok(flat > 2 && flat < 2.8, 'quatorze blocs à plat : ' + flat);
  const slope = await one(relief((x) => 70 - Math.max(0, Math.min(8, x >> 1))), { x: 18, y: 62, z: 0, n: 7 });
  assert.ok(slope > 3 && slope < 5, 'huit blocs plus bas par la pente : ' + slope);
  const up = await one(relief((x) => 70 + Math.max(0, Math.min(8, x >> 1))), { x: 18, y: 78, z: 0, n: 7 });
  assert.ok(up > slope && up < 7, 'la remontée coûte un peu plus : ' + up);
  assert.strictEqual(await one(relief(RAVINE), { x: 14, y: 70, z: 0, n: 7 }), undefined, 'ravin sans fin');
  const bridge = await one(relief((x, z) => (z === 20 ? 70 : RAVINE(x))), { x: 14, y: 70, z: 0, n: 7 });
  assert.ok(bridge > 7, 'un passage à vingt blocs de là : le détour compte, ' + bridge);
  assert.strictEqual(await one(relief((x) => (x >= 8 ? 74 : 70)), { x: 14, y: 74, z: 0, n: 7 }), undefined, 'falaise de quatre blocs');
  assert.strictEqual(await one((x, y, z) => (x === 9 && y >= 70 ? { k: 4, s: Infinity } : relief(() => 70)(x, y, z)), { x: 14, y: 70, z: 0, n: 7 }), undefined, 'lave ou inconnu');
  const wall = {}; for (let z = -127; z <= 127; z++) for (let y = 70; y < 80; y++) wall[`6,${y},${z}`] = LEAVES;
  const leaves = await one(relief(() => 70, wall), { x: 14, y: 70, z: 0, n: 7 });
  assert.ok(leaves > flat + 1.2 && leaves < flat + 1.5, 'deux feuilles à ouvrir : ' + leaves);
  // Au départ, il est souvent posé sur un arbre : il en descend à travers les feuilles (carteB14/NethBot3, carteB20/NethBot2).
  const top = {}; for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 72; y <= 74; y++) top[`${x},${y},${z}`] = LEAVES;
  const perched = await one(relief(() => 70, top), { x: 14, y: 70, z: 0, n: 7 }, { pos: { x: 0.5, y: 75, z: 0.5 } });
  assert.ok(perched > flat + 0.6 && perched < flat + 3, 'du haut d un arbre : ' + perched);
});

test('treeSeconds : les secondes à pied depuis n importe où, la base comprise ; muré = null, pas chargé = undefined', async () => {
  const { bot } = world({ trees: [{ x: 10, z: 0, h: 5 }] });
  const seen = [];
  const find = bot.findBlocks;
  bot.findBlocks = (q) => { seen.push([q.point.x, q.maxDistance]); return find.call(bot, q); };
  const from = (x) => new Vec3(x, 70, 0.5), flat = relief(() => 70);
  const s = await F.treeSeconds(bot, from(0.5), { ids: [LOG], cell: flat, maxDistance: 32 });
  assert.ok(s > 0.5 && s < 3, 'dix blocs à plat : ' + s);
  assert.ok(await F.treeSeconds(bot, from(6.5), { ids: [LOG], cell: flat }) < s, 'mesuré depuis l endroit demandé');
  assert.deepStrictEqual(seen, [[0.5, 32], [6.5, 48]]);
  assert.strictEqual(await F.treeSeconds(bot, from(0.5), { ids: [LOG], cell: relief((x) => (x >= 4 && x <= 6 ? 90 : 70)) }), null, 'un mur de vingt blocs');
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => (p.x > 100 ? null : blockAt.call(bot, p));
  assert.strictEqual(await F.treeSeconds(bot, from(150.5), { ids: [LOG], cell: flat }), undefined);
});

test('walkTimes : il s arrête dès que le reste ne peut plus gagner, avec un second choix', async () => {
  let n = 0;
  const cell = (x, y, z) => { n++; return relief(() => 70)(x, y, z); };
  const t = [{ x: 5, y: 70, z: 0, n: 7 }, { x: -7, y: 70, z: 0, n: 7 }, { x: 40, y: 70, z: 0, n: 7 }];
  const walk = await flood(cell, t);
  assert.deepStrictEqual([...walk.keys()], [F.treeKey(t[0]), F.treeKey(t[1])]);
  assert.ok(n < 8000, 'lectures : ' + n);
});

test('claimTree : l arbre d en face, sans chemin, passe après tous ceux qu on atteint', async () => {
  const across = { x: 14, y: 70, z: 0, n: 7 }, near = { x: -3, y: 70, z: 0, n: 5 }, far = { x: -20, y: 70, z: 5, n: 6 };
  const ctx = { pos: { x: 0.5, y: 70, z: 0.5 }, want: 11 };
  const trunks = [across, near, far];
  assert.strictEqual(F.pickTrunk([across, far], ctx), across, 'à vol d oiseau');
  const claims = createClaims({ file: claimsFile(), owner: 'NethBot2' });
  claims.tryClaim(F.treeKey(near));                             // le sien est pris : c'est là qu'il partait en face
  const free = trunks.filter((t) => t !== near);
  const walk = await flood(relief(RAVINE), free, ctx);
  assert.strictEqual(F.claimTree(createClaims({ file: claimsFile(), owner: 'NethBot3' }), free, { ...ctx, walk }, 'NethBot3').tree, far);
  assert.strictEqual(F.pickTrunk([across], { ...ctx, walk }), across, 'rien d autre : il essaie quand même');
});

test('gather fell : il prend l arbre qu il peut rejoindre à pied et le dit ; monde illisible ou aucun chemin → comme avant', async () => {
  const cut = async (cellOf) => {
    const blocks = {}; for (let x = 8; x <= 10; x++) for (let z = -90; z <= 90; z++) for (let y = 45; y <= 69; y++) blocks[`${x},${y},${z}`] = 'air';
    const w = world({ trees: [{ x: 14, z: 0, h: 5 }, { x: -18, z: 0, h: 5 }], blocks });
    w.bot._treeCell = cellOf(w.bot);
    const r = await gather(w.bot, { name: ['oak_log'], count: 5, fell: true });
    assert.strictEqual(r.got, 5);
    return { tree: w.calls.emits.find((e) => e.type === 'tree_felled'), choice: w.calls.emits.find((e) => e.type === 'tree_choice') };
  };
  const real = (bot) => () => (x, y, z) => (bot.blockAt({ x, y, z }).boundingBox === 'block' ? ROCK : AIR);
  const a = await cut(real);
  assert.strictEqual(a.tree.x, -18);
  assert.ok(a.tree.est_s > 2.8 && a.tree.est_s < 3.6, 'temps prévu : ' + a.tree.est_s);
  assert.deepStrictEqual([a.choice.x, a.choice.est_s, a.choice.was], [-18, a.tree.est_s, { x: 14, y: 70, z: 0, est_s: null }]);
  for (const other of [() => undefined, () => () => { throw new Error('colonne absente'); }, () => () => () => ({ k: 4, s: Infinity })]) {
    const b = await cut(other);
    assert.strictEqual(b.tree.x, 14);
    assert.strictEqual(b.choice, undefined);
  }
});

test('gather fell : l arbre est réservé pendant la coupe, rendu après, et rendu aussi quand la marche échoue ou que le bot est coupé', async () => {
  const file = claimsFile();
  const seen = createClaims(file, { username: 'NethBot2' });
  const a = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  a.bot._teamClaims = createClaims(file, { username: 'NethBot1' });
  const during = [];
  const dig = a.bot.dig;
  a.bot.dig = async (b) => { during.push((seen.peek('tree:8,0') || {}).by); return dig(b); };
  await gather(a.bot, { name: ['oak_log'], count: 5, fell: true });
  assert.deepStrictEqual([...new Set(during)], ['NethBot1']);
  assert.strictEqual(seen.peek('tree:8,0'), null);
  const b = world({ trees: [{ x: 8, z: 0, h: 5 }], walls: true });
  b.bot._teamClaims = createClaims(file, { username: 'NethBot1' });
  await gather(b.bot, { name: ['oak_log'], count: 5, fell: true });
  assert.strictEqual(seen.peek('tree:8,0'), null, 'échec');
  const c = world({ trees: [{ x: 8, z: 0, h: 5 }] });
  c.bot._teamClaims = createClaims(file, { username: 'NethBot1' });
  await gather(c.bot, { name: ['oak_log'], count: 5, fell: true }, { get cancelled() { return c.calls.dig.length >= 1; } });
  assert.strictEqual(seen.peek('tree:8,0'), null, 'mort ou annulation');
});

// ── LA MARCHE (23/12, rdvp1 : trajets coupés à 15, 10, 7 et 3 blocs du tronc par un délai fixe) ──
const { gotoWithTimeout } = require('./explore');
const quick = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 15)));
const T30 = { x: 30, y: 70, z: 0, n: 5 };
const walk = (bot, tree, o = {}) => F.walkToTree(bot, tree, { goto: gotoWithTimeout, stop: () => false, arrived: () => false, sleep: quick, ...o });

test('marche : un arbre à 60 blocs se rejoint par bonds de 24, le dernier vise le tronc', async () => {
  const { bot, calls } = world();
  assert.strictEqual(await walk(bot, { x: 60, y: 70, z: 0, n: 5 }), null);
  assert.deepStrictEqual(calls.goto.map((g) => [g.constructor.name, g.x]), [['GoalNearXZ', 24], ['GoalNearXZ', 48], ['GoalNear', 60]]);
});

test('marche : A* expiré → le chemin partiel est suivi jusqu au bout avant de reposer un but', async () => {
  const { bot, calls } = world();
  const real = bot.pathfinder.goto;
  let nulls = 0;
  bot.pathfinder.setGoal = (g) => { if (!g) nulls++; };
  bot.pathfinder.goto = async (g) => {
    if (calls.goto.length) return real(g);
    calls.goto.push(g);
    let n = 0;
    const iv = setInterval(() => { bot.entity.position.x += 1; if (++n >= 12) clearInterval(iv); }, 20);
    throw Object.assign(new Error('Took to long to decide path to goal!'), { name: 'Timeout' });
  };
  assert.strictEqual(await walk(bot, { ...T30, x: 20 }), null);
  assert.strictEqual(nulls, 0, 'chemin partiel jamais jeté');
  assert.strictEqual(calls.goto.length, 2);
});

test('marche : bûche du bas à portée et en vue → on s arrête là', async () => {
  const { bot } = world({ trees: [{ x: 3, z: 0, h: 5 }] });
  bot.entity.position = new Vec3(0.5, 70, 0.5);
  bot.canSeeBlock = () => true;
  let walked = 0;
  bot.pathfinder.goto = async (g) => { walked++; bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); };
  const r = await F.fellNearestTree(bot, { ids: [LOG], want: 5, goto: gotoWithTimeout, sleep: quick });
  assert.deepStrictEqual([r.ok, r.got, walked], [true, 5, 1], 'un seul trajet : entrer dans le tronc');
});

test('marche : pas de chemin → vite rendu ; sur place → stuck ; annulé → stopped ; but volé sans fin → stolen', async () => {
  const a = world({ walls: true });
  assert.strictEqual((await walk(a.bot, { ...T30, x: 20 })).why, 'no_path');
  assert.strictEqual(a.calls.goto.length, 1);
  const b = world();
  b.bot.pathfinder.goto = () => new Promise(() => {});
  assert.strictEqual((await walk(b.bot, { ...T30, x: 20 }, { stallMs: 100 })).why, 'stuck');
  assert.strictEqual((await walk(b.bot, { ...T30, x: 20 }, { stop: () => true })).why, 'stopped');
  const c = world();
  c.bot.pathfinder.goto = async () => { throw Object.assign(new Error('The goal was changed before it could be completed!'), { name: 'GoalChanged' }); };
  assert.strictEqual((await walk(c.bot, { ...T30, x: 20 })).why, 'stolen');
});

// 417 arbres coupés à la main (23/12) : 45 coûtaient 12 s de trop, toujours 12. Une bûche commencée en plein saut, à la fin de la marche.
test('arrivé au pied en plein saut : il retombe avant de frapper ; jamais au sol, il coupe quand même', async () => {
  for (const lands of [true, false]) {
    const { bot } = world({ trees: [{ x: 3, z: 0, h: 5 }] });
    const go = bot.pathfinder.goto, dig = bot.dig, up = [];
    let t = 0;
    bot.pathfinder.goto = async (g) => { await go(g); bot.entity.onGround = false; t = 0; };
    bot.dig = async (b) => { up.push(!bot.entity.onGround); return dig(b); };
    const sleep = async (ms) => { t += ms; if (lands && t >= 300) bot.entity.onGround = true; };
    const r = await F.fellNearestTree(bot, { ids: [LOG], want: 5, goto: gotoWithTimeout, sleep });
    assert.deepStrictEqual([r.got, [...new Set(up)]], [5, [!lands]]);
    assert.ok(t < 6000, 'attente bornée : ' + t);
  }
});

test('ramassage : une bûche hors d atteinte ne fait pas abandonner les suivantes', async () => {
  const { bot, inv } = world({ trees: [{ x: 3, z: 0, h: 4 }], drop: false });
  const item = (x) => ({ name: 'item', position: new Vec3(x, 70, 2), getDroppedItem: () => ({ name: 'oak_log' }) });
  const items = [item(3), item(4), item(5), item(2), item(1)];
  const dig = bot.dig;
  bot.dig = async (b) => { await dig(b); items.forEach((e, i) => { bot.entities[i] = e; }); };
  const go = bot.pathfinder.goto;
  bot.pathfinder.goto = async (g) => {
    if (g.z === 2 && g.x === 3) throw new Error('No path to the goal!');
    await go(g);
    items.forEach((e, i) => { if (bot.entities[i] && e.position.x === g.x && g.z === 2) { delete bot.entities[i]; inv.push(1); } });
  };
  const r = await F.fellNearestTree(bot, { ids: [LOG], want: 5, goto: gotoWithTimeout, sleep: quick });
  assert.strictEqual(r.got, 4);
});
