'use strict';
// LES DIAMANTS QU'ON VOIT DÉJÀ (25/12) : sur un vrai monde 1.21.4 lu par sections, sans un seul `blockAt`.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const ores = require('./ores');
const { sinkCheck, LOOK } = require('./skills/shaft');
const { listDiamonds, usable, landing, pickDive, mapDiamonds, pickFar } = require('./farDiamonds');

const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const state = (n) => registry.blocksByName[n].defaultState;
const TOP = 64;                                     // le dernier bloc plein : de l'herbe
const ORE = 'deepslate_diamond_ore';

/** De la roche pleine jusqu'à y 64, de l'air au-dessus. `x`, `z` : les tronçons chargés. Le bot est debout en (0, 65, 0). */
function field({ x = [-2, 6], z = [-2, 1] } = {}) {
  const world = new World(null).sync;
  for (let cx = x[0]; cx <= x[1]; cx++) for (let cz = z[0]; cz <= z[1]; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 }); const at = new Vec3(0, 0, 0);
    for (let y = -64; y <= TOP; y++) {
      const s = state(y === TOP ? 'grass_block' : y < 0 ? 'deepslate' : 'stone'); at.y = y;
      for (let i = 0; i < 256; i++) { at.x = i & 15; at.z = i >> 4; c.setBlockStateId(at, s); }
    }
    world.setColumn(cx, cz, c);
  }
  const bot = Object.assign(new EventEmitter(), { registry, _client: new EventEmitter(), game: { minY: -64, height: 384 }, supportFeature: () => false,
    entity: { position: new Vec3(0.5, TOP + 1, 0.5) } });
  require('mineflayer/lib/plugins/blocks.js')(bot, { version: '1.21.4' });
  bot.world = world;
  const w = { bot, at: bot.blockAt };
  w.put = (x, y, z, name) => bot.world.setBlockStateId(new Vec3(x, y, z), state(name));
  w.fill = ([x0, x1], [y0, y1], [z0, z1], name, skip = () => false) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) if (!skip(x, y, z)) w.put(x, y, z, name);
  };
  /** Un diamant et la case d'air qui le montre. */
  w.dia = (x, y, z, ore = ORE) => { w.put(x, y, z, ore); w.put(x, y - 1, z, 'cave_air'); return { x, y, z }; };
  w.quiet = () => { bot.blockAt = () => { throw new Error('blockAt'); }; bot.findBlocks = () => { throw new Error('findBlocks'); }; return bot; };
  return w;
}
const keys = (l) => l.map((t) => `${t.x},${t.y},${t.z}`).sort();
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ── listDiamonds ─────────────────────────────────────────────────────────────────────────────────────
test('exposé et sec, de -60 à -17, à 96 blocs à plat : gardé, 120 blocs sous les pieds du bot ; le reste est écarté', () => {
  const w = field();
  const kept = [w.dia(10, -54, 3), w.dia(-20, -60, -5), w.dia(40, -17, 5, 'diamond_ore'), w.dia(96, -30, 0), w.dia(50, -39, 20)];
  w.put(20, -54, 3, ORE);                                                             // enterré
  w.dia(30, -54, 3); w.put(32, -54, 3, 'water');                                      // l'eau à deux blocs
  w.dia(50, -54, 3); w.put(50, -52, 5, 'kelp_plant');                                 // la même, en coin et sous une algue
  w.dia(12, -16, 8, 'diamond_ore');                                                   // trop haut
  w.dia(60, -61, 8);                                                                  // trop bas
  w.dia(97, -54, 0);                                                                  // trop loin
  w.put(70, -54, 3, 'deepslate_gold_ore'); w.put(70, -55, 3, 'cave_air');
  w.bot.entity.position = new Vec3(0.5, 120, 0.5);
  assert.deepStrictEqual(keys(listDiamonds(w.quiet())), keys(kept));
  assert.deepStrictEqual(keys(listDiamonds(w.bot, { maxFlat: 30 })), keys(kept.slice(0, 2)));
  assert.deepStrictEqual(keys(listDiamonds(w.bot, { top: -40 })), keys(kept.slice(0, 2)));
});

test('la même réponse qu en lisant chaque case une par une ; un bot illisible n a rien vu', () => {
  const w = field({ x: [-1, 1], z: [-1, 1] });
  let seed = 11; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const some = [ORE, 'diamond_ore', 'cave_air', 'cave_air', 'cave_air', 'water', 'lava', 'gravel'];
  for (let k = 0; k < 5000; k++) w.put(rnd(48) - 16, -62 + rnd(50), rnd(48) - 16, some[k % 40 ? rnd(5) : 5 + rnd(3)]);
  const slow = [];
  for (let x = -16; x < 32; x++) for (let y = -60; y <= -17; y++) for (let z = -16; z < 32; z++) {
    const p = new Vec3(x, y, z);
    if (Math.hypot(x, z) <= 30 && /diamond_ore$/.test(w.at(p).name) && ores.isExposed(w.bot, p) && !ores.isWaterAdjacent(w.bot, p)) slow.push({ x, y, z });
  }
  assert.ok(slow.length > 100, `${slow.length} diamants`);
  assert.deepStrictEqual(keys(listDiamonds(w.bot, { maxFlat: 30 })), keys(slow));
  assert.deepStrictEqual(listDiamonds({ entity: { position: new Vec3(0, 65, 0) } }), []);
  assert.deepStrictEqual(listDiamonds({}), []);
});

// ── landing ──────────────────────────────────────────────────────────────────────────────────────────
const T = { x: 8, y: -54, z: 8 };
const BOX = [T.x - 5, T.x + 5];

test('de la roche partout : une colonne à 1..4 blocs du diamant, sans trou, du dernier bloc plein', () => {
  const w = field({ x: [0, 0], z: [0, 0] }); w.dia(T.x, T.y, T.z);
  const c = landing(w.quiet(), T);
  const d = Math.hypot(c.x - T.x, c.z - T.z);
  assert.ok(d >= 1 && d <= 4, JSON.stringify(c));
  assert.deepStrictEqual([c.top, c.holes], [TOP, 0]);
});

test('une poche de trois cases vides, ou de l eau contre la colonne : il prend la colonne pleine à côté', () => {
  const only = (x, z) => x === 10 && z === 8;                                          // la seule colonne qu'on lui laisse
  const beside = (x, z) => Math.abs(x - 10) + Math.abs(z - 8) <= 1;                    // elle et ses quatre côtés
  for (const [why, dig] of Object.entries({
    'une salle de trois': (w) => w.fill(BOX, [10, 12], BOX, 'cave_air', (x, y, z) => only(x, z)),
    'une nappe d eau': (w) => w.fill(BOX, [20, 20], BOX, 'water', (x, y, z) => beside(x, z)),
    'une nappe de lave': (w) => w.fill(BOX, [-50, -50], BOX, 'lava', (x, y, z) => beside(x, z)),
  })) {
    const w = field({ x: [0, 0], z: [0, 0] }); dig(w);
    assert.deepStrictEqual(landing(w.quiet(), T), { x: 10, z: 8, top: TOP, holes: 0 }, why);
  }
});

test('deux cases vides se sautent, trois non ; deux passages comptent deux fois, sauf s ils se touchent', () => {
  const holes = (...rooms) => { const w = field({ x: [0, 0], z: [0, 0] }); for (const [a, b] of rooms) w.fill(BOX, [a, b], BOX, 'cave_air'); return landing(w.quiet(), T).holes; };
  assert.strictEqual(holes([10, 11]), 0);
  assert.strictEqual(holes([10, 12]), 1);
  assert.strictEqual(holes([10, 30]), 1, 'une grande salle : un seul passage');
  assert.strictEqual(holes([10, 12], [40, 42]), 2);
  assert.strictEqual(holes([10, 12], [17, 19]), 2, 'quatre blocs entre deux salles : le puits reprend, d un niveau');
  assert.strictEqual(holes([10, 12], [16, 18]), 1, 'trois blocs : du sol de la première il voit déjà la seconde');
  assert.strictEqual(holes([T.y - 3, T.y]), 0, 'sous le diamant : ce n est plus sur sa route');
});

test('le sommet : l herbe et la neige se traversent ; l eau, la lave, le feuillage, un tronc ou un toit refusent la colonne', () => {
  const cover = (name, h = [TOP + 1, TOP + 1], skip) => { const w = field({ x: [0, 0], z: [0, 0] }); w.fill(BOX, h, BOX, name, skip); return landing(w.quiet(), T); };
  for (const name of ['short_grass', 'snow', 'poppy', 'torch']) assert.strictEqual(cover(name).top, TOP, name);
  for (const name of ['water', 'lava', 'oak_leaves', 'oak_log', 'oak_planks', 'ice', 'kelp_plant', 'powder_snow', 'cobweb']) assert.strictEqual(cover(name), null, name);
  assert.strictEqual(cover('oak_leaves', [TOP + 6, TOP + 6]), null, 'la cime, six blocs au-dessus du sol');
  assert.deepStrictEqual(cover('water', undefined, (x, y, z) => x === 8 && z === 4), { x: 8, z: 4, top: TOP, holes: 0 }, 'une seule colonne à l air');
});

test('à trous égaux, le sol le plus bas ; un tronçon absent ne se juge pas ; l appelant peut refuser une colonne', () => {
  const w = field({ x: [0, 0], z: [0, 0] });
  w.fill([10, 10], [40, TOP], [10, 10], 'air');                                        // un puits naturel : 25 niveaux de moins à creuser
  assert.deepStrictEqual(landing(w.bot, T), { x: 10, z: 10, top: 39, holes: 0 });
  const seen = [];
  const c = landing(w.bot, T, { ok: (x, z, top, low) => { seen.push([top, low]); return !(x === 10 && z === 10); } });
  assert.deepStrictEqual([c.top, c.holes, seen[0][1]], [TOP, 0, T.y]);
  assert.strictEqual(landing(w.bot, T, { ok: () => false }), null);
  assert.strictEqual(landing(w.bot, { x: 200, y: -54, z: 8 }), null);
  assert.ok(landing(field({ x: [0, 0], z: [0, 0] }).bot, { x: 1, y: -54, z: 8 }).x >= 1, 'au bord du monde chargé : une colonne dont les côtés se lisent');
});

test('holes à zéro = le vrai sinkCheck ne refuse nulle part ; sinon il refuse quelque part', () => {
  let seed = 3; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const count = { clean: 0, dirty: 0 };
  for (let k = 0; k < 12; k++) {
    const w = field({ x: [0, 0], z: [0, 0] });
    for (let i = 0; i < 9; i++) {
      const x = 2 + rnd(10), z = 2 + rnd(10), y = -30 + rnd(85), h = 1 + rnd(4);
      w.fill([x, x + 1 + rnd(3)], [y, y + h - 1], [z, z + 1 + rnd(3)], ['cave_air', 'cave_air', 'cave_air', 'water', 'lava'][rnd(5)]);
    }
    const at = (x, y, z) => w.at(new Vec3(x, y, z));
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      const c = landing(w.bot, T, { ok: (x, z) => x === T.x + dx && z === T.z + dz });   // cette colonne-là, si elle est la meilleure de son rang
      if (!c) continue;
      const no = [];
      for (let y = c.top + 1; y > T.y + 1 + LOOK; y--) { const s = sinkCheck(at, c.x, y, c.z).why; if (/^(void|water|lava)$/.test(String(s))) no.push(y); }
      assert.strictEqual(c.holes > 0, no.length > 0, `${JSON.stringify(c)} : sinkCheck refuse en ${no}`);
      count[c.holes ? 'dirty' : 'clean']++;
    }
  }
  assert.ok(count.clean >= 20 && count.dirty >= 20, JSON.stringify(count));
});

// ── pickDive ─────────────────────────────────────────────────────────────────────────────────────────
/** Un diamant seul à 20 blocs, une grappe de quatre à 40. */
function twoSites() {
  const w = field(); const one = w.dia(20, -50, 0);
  const four = [w.dia(40, -50, 0), w.dia(42, -50, 3), w.dia(41, -52, -2), w.dia(44, -51, 1)];
  return Object.assign(w, { one, four, list: listDiamonds(w.bot) });
}

test('quatre diamants à 40 blocs battent un diamant seul à 20 ; le prix est celui de la marche, du puits et des trous', () => {
  const w = twoSites(); assert.strictEqual(w.list.length, 5);
  const d = pickDive(w.quiet(), w.list, { from: w.bot.entity.position });
  assert.deepStrictEqual([d.t, d.n, d.holes, d.col.top], [w.four[0], 4, 0, TOP], 'le diamant le moins cher de la grappe');
  assert.ok(Math.hypot(d.col.x - d.t.x, d.col.z - d.t.z) <= 4);
  assert.ok(near(d.flat, Math.hypot(d.col.x + 0.5 - 0.5, d.col.z + 0.5 - 0.5)));
  assert.ok(near(d.cost, d.flat / 3.5 + (TOP + 50) * 1.15), String(d.cost));
});

test('de jour à 72 blocs au plus, la nuit à 24', () => {
  const w = twoSites(); const from = w.bot.entity.position;
  assert.deepStrictEqual(pickDive(w.bot, w.list, { from, night: true }).t, w.one, 'la grappe est trop loin pour la nuit');
  assert.strictEqual(pickDive(w.bot, w.list.filter((t) => t.x >= 40), { from, night: true }), null);
  const far = w.dia(80, -50, 0);
  assert.strictEqual(pickDive(w.bot, [far], { from }), null);
  assert.ok(pickDive(w.bot, [w.dia(70, -50, 0)], { from }));
  assert.strictEqual(pickDive(w.bot, [], { from }), null);
});

test('grappe réservée par un équipier, mise de côté ou bannie : la suivante', () => {
  const w = twoSites(); const from = w.bot.entity.position; const k = keys(w.four);
  const pick = (o) => pickDive(w.bot, w.list, Object.assign({ from }, o)).t;
  assert.deepStrictEqual(pick({ taken: (t) => Math.hypot(t.x - 41, t.y + 50, t.z) <= 16 }), w.one);
  assert.deepStrictEqual(pick({ skip: k }), w.one);
  assert.deepStrictEqual(pick({ banned: (q) => k.includes(q) }), w.one);
  assert.strictEqual(pickDive(w.bot, w.list, { from, taken: () => true }), null);
  assert.deepStrictEqual(usable(w.list), w.list);
  assert.deepStrictEqual(keys(usable(w.list, { skip: new Set(['39,-50,-1']) })), keys([w.one, w.four[1], w.four[3]]), 'à quatre blocs d une clé de côté : écartés aussi');
});

test('une salle sur la route coûte 15 s ; une grappe trop haute coûte la redescente', () => {
  const w = field(); const a = w.dia(20, -50, 0); const b = w.dia(60, -50, 0);
  const from = w.bot.entity.position;
  assert.deepStrictEqual(pickDive(w.bot, [a, b], { from }).t, a);
  w.fill([14, 26], [10, 12], [-6, 6], 'cave_air');
  const d = pickDive(w.bot, [a, b], { from });
  assert.deepStrictEqual([d.t, d.holes], [b, 0], '40 blocs de marche : 11 s, contre 15');
  const over = pickDive(w.bot, [a], { from });
  assert.ok(over.holes === 1 && near(over.cost, over.flat / 3.5 + 114 * 1.15 + 15), JSON.stringify(over));
  const high = w.dia(30, -20, -20, 'diamond_ore'); const h = pickDive(w.bot, [high], { from });
  assert.ok(near(h.cost, h.flat / 3.5 + 84 * 1.15 + 25 * 1.15), JSON.stringify(h));
});

test('trente diamants éparpillés : huit cibles jugées, de 24 colonnes chacune, jamais plus', () => {
  const w = field({ x: [-3, 3], z: [-3, 3] }); const list = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) list.push(w.dia(-40 + i * 14, -50, -36 + j * 14));
  const asked = new Set();
  assert.strictEqual(pickDive(w.bot, list, { from: w.bot.entity.position, ok: (x, z) => { asked.add(`${x},${z}`); return false; } }), null);
  assert.ok(asked.size > 24 && asked.size <= 8 * 24, `${asked.size} colonnes`);
});

// ── mapDiamonds ─────────────────────────────────────────────────────────────────────────────
test('la carte de l équipe : ce que la lecture n a pas, s il est encore vrai ou dans un tronçon absent', () => {
  const w = field(); w.bot.entity.position = new Vec3(0.5, -50, 0.5);
  const map = { worlds: { overworld: { ores: [] } } };
  const note = (t, o) => { map.worlds.overworld.ores.push(Object.assign({ material: 'diamond_ore', exposed: true, wet: false }, t, o)); return t; };
  const low = note(w.dia(50, -50, 3)), high = note(w.dia(40, -9, 8, 'diamond_ore'));
  const absent = [note({ x: -45, y: -50, z: 0 }), note({ x: -46, y: -20, z: 3 }, { material: 'deepslate_diamond_ore' })];   // tronçons à l'ouest : pas chargés
  note(high, { material: 'diamond' });                                                // noté deux fois
  note(w.dia(42, -8, 5)); w.put(42, -8, 5, 'cave_air');                               // miné depuis : de l'air, au bord de la grotte
  note({ x: 44, y: -12, z: 5 }); w.put(44, -12, 5, 'diamond_ore');                    // rebouché : enterré
  note(w.dia(30, -10, 8, 'diamond_ore')); w.put(32, -10, 8, 'water');                 // l'eau y est venue
  note(w.dia(70, -9, 3, 'diamond_ore'));                                              // à 81 blocs
  note({ x: -46, y: -50, z: 5 }, { wet: true }); note({ x: -46, y: -50, z: 9 }, { exposed: false }); note({ x: -46, y: -50, z: 12 }, { material: 'iron_ore' });
  const seen = listDiamonds(w.bot); assert.deepStrictEqual(seen, [low]);
  const got = mapDiamonds(w.quiet(), map, 'overworld', seen);
  assert.deepStrictEqual(keys(got), keys([high, ...absent]));
  assert.deepStrictEqual(got.map((t) => t.src), ['memory', 'memory', 'memory']);
  assert.deepStrictEqual(keys(mapDiamonds(w.bot, map, 'overworld', seen, { maxDist: 50 })), keys([absent[0]]), 'à portée, en 3D');
  assert.deepStrictEqual([mapDiamonds(w.bot, map, 'the_nether', []), mapDiamonds(w.bot, null, 'overworld', [])], [[], []]);
});

// ── pickFar ──────────────────────────────────────────────────────────────────────────────────────────
test('le tunnel vise plus loin que 40 blocs, la grappe plutôt que le diamant seul, à 1,5 s le bloc', () => {
  const from = { x: 0, y: -54, z: 0 };
  const close = { x: 39, y: -54, z: 0 }, one = { x: 0, y: -54, z: 50 };
  const four = [{ x: -60, y: -54, z: 0 }, { x: -62, y: -54, z: 2 }, { x: -61, y: -56, z: 0 }, { x: -64, y: -54, z: 1 }];
  assert.deepStrictEqual(pickFar(null, [close, one, ...four], { from }), { t: four[0], n: 4, dist: 60, cost: 90 });
  assert.deepStrictEqual(pickFar(null, [close, one], { from }), { t: one, n: 1, dist: 50, cost: 75 });
  assert.strictEqual(pickFar(null, [close], { from }), null, 'à caveHunt');
  assert.strictEqual(pickFar(null, [], { from }), null);
  assert.deepStrictEqual(pickFar(null, [{ x: 30, y: -24, z: 0 }], { from }).t, { x: 30, y: -24, z: 0 }, 'la distance se compte en 3D');
  const high = { x: 45, y: -15, z: 0, src: 'memory' }, deep = { x: 0, y: -45, z: -70 };
  assert.deepStrictEqual(pickFar(null, [high, deep], { from }).t, deep, 'plus loin, mais après celui du haut il faudrait redescendre');
  assert.ok(near(pickFar(null, [high], { from }).cost, Math.hypot(45, 39) * 1.5 + 30 * 1.15));
  assert.deepStrictEqual(pickFar(null, [one, ...four], { from, taken: (t) => t.x < 0 }).t, one);
  assert.deepStrictEqual(pickFar(null, [one, ...four], { from, skip: ['-61,-54,1'] }).t, one);
  assert.strictEqual(pickFar(null, [one], { from, banned: (k) => k === '0,-54,50' }), null);
  assert.strictEqual(pickFar({ entity: { position: from } }, [one]).t, one, 'd où il est');
});
