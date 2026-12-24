'use strict';
// LIRE LES BLOCS SANS LES FABRIQUER (24/12) : la même réponse que le VRAI plugin de mineflayer, sur un vrai monde 1.21.4, sans un seul `blockAt`.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { quickBlocks, stateReader, stateTable, wantedCells } = require('./quickFind');
const { installFindCorners } = require('./findCorners');
const ores = require('./ores');

const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const id = (n) => registry.blocksByName[n].id; const state = (n) => registry.blocksByName[n].defaultState;
const IRON = [id('iron_ore'), id('deepslate_iron_ore')];

let seed = 7;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };

/** Cinq tronçons sur cinq autour de l'origine, négatifs compris : de l'air, de la pierre pleine, du fer épars, du fer resté dans la palette
 *  sans un bloc (l'anti-xray), et une section à plus de 256 sortes de blocs (palette globale). */
function makeWorld() {
  const world = new World(null).sync;
  for (let cx = -3; cx <= 2; cx++) for (let cz = -2; cz <= 3; cz++) {
    if (cx === 2 && cz === 3) continue;                                            // un tronçon jamais reçu
    const c = new Chunk({ minY: -64, worldHeight: 384 }); const at = new Vec3(0, 0, 0);
    const put = (x, y, z, s) => { at.x = x; at.y = y; at.z = z; c.setBlockStateId(at, s); };
    for (let y = -64; y < 80; y += 16) {
      const kind = rnd(6);
      if (kind === 0) continue;                                                    // rien que de l'air
      for (let i = 0; i < 4096; i++) if (kind !== 5 || i % 3) put(i & 15, y + (i >> 8), (i >> 4) & 15, state('stone'));
      if (kind === 2) { put(1, y, 1, state('iron_ore')); put(1, y, 1, state('stone')); }
      if (kind >= 3) for (let k = 0; k < 30; k++) put(rnd(16), y + rnd(16), rnd(16), state(['iron_ore', 'deepslate_iron_ore', 'coal_ore', 'water', 'lava', 'cave_air', 'short_grass', 'kelp_plant'][rnd(8)]));
      if (kind === 4) for (let k = 0; k < 400; k++) put(rnd(16), y + rnd(16), rnd(16), 1000 + k * 7);
    }
    world.setColumn(cx, cz, c);
  }
  return world;
}
/** Un bot réduit au plugin `blocks` de mineflayer. */
function makeBot(world, at) {
  const bot = Object.assign(new EventEmitter(), { registry, _client: new EventEmitter(), game: { minY: -64, height: 384 }, supportFeature: () => false, entity: { position: at } });
  require('mineflayer/lib/plugins/blocks.js')(bot, { version: '1.21.4' });
  bot.world = world; return bot;
}
const WORLD = makeWorld();
const somewhere = () => new Vec3(rnd(80) - 45 + 0.5, rnd(150) - 66, rnd(80) - 30 + 0.5);

test('60 recherches au hasard : les mêmes blocs que mineflayer, dans le même ordre, égalités et coupure au nombre comprises', () => {
  const kinds = [IRON, [id('coal_ore')], id('water'), [id('air')], [id('cave_air'), id('lava'), id('iron_ore')], [id('diamond_ore')], [id('stone')]];
  let found = 0;
  for (let n = 0; n < 60; n++) {
    const bot = makeBot(WORLD, somewhere());
    const matching = kinds[rnd(kinds.length)];
    const ask = { matching, maxDistance: [undefined, 4, 8, 16, 24, 24, 40][rnd(7)], count: [undefined, 1, 5, 48, 5000][rnd(5)] };
    if (rnd(4) === 0) ask.point = somewhere();
    if (matching === kinds[3] || matching === kinds[6]) { ask.maxDistance = 12; ask.count = [1, 48][rnd(2)]; }
    const old = bot.findBlocks(ask); const now = quickBlocks(bot, ask); found += now.length;
    assert.deepStrictEqual(now.map(String), old.map(String), JSON.stringify([bot.entity.position, ask]));
    assert.ok(now.every((p) => p instanceof Vec3));
  }
  assert.ok(found > 500, `${found} blocs trouvés`);
});

test('la recherche posée sur le bot (coins compris) : même réponse, et plus aucun bloc fabriqué', () => {
  for (let n = 0; n < 10; n++) {
    const p = somewhere(); const ask = { matching: IRON, maxDistance: [24, 40, 64][rnd(3)], count: [48, 64][rnd(2)] };
    const bot = makeBot(WORLD, p); let made = 0; const at = bot.blockAt; bot.blockAt = (q, e) => { made++; return at(q, e); };
    installFindCorners(bot); const now = bot.findBlocks(ask);
    assert.strictEqual(made, 0, `${made} blocs fabriqués`);
    const near = makeBot(WORLD, p).findBlocks(ask); const here = now.map(String);
    for (const q of near) assert.ok(here.includes(String(q)) || now.length === ask.count, 'rien de ce que mineflayer voyait ne manque');
    assert.deepStrictEqual(here, [...new Set(here)], 'aucun doublon');
    for (let i = 1; i < now.length; i++) assert.ok(now[i - 1].distanceTo(p.floored()) <= now[i].distanceTo(p.floored()), 'du plus proche au plus loin');
  }
});

test('une section se déplie comme la bibliothèque la lit, quel que soit le nombre de sortes de blocs', () => {
  const at = new Vec3(0, 0, 0); const bits = new Set();
  for (const kinds of [1, 2, 17, 33, 65, 129, 300]) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    if (kinds > 1) for (let i = 0; i < 4096; i++) { at.x = i & 15; at.y = i >> 8; at.z = (i >> 4) & 15; c.setBlockStateId(at, i < kinds ? 1 + i * 11 : 1 + rnd(kinds) * 11); }
    const sec = c.sections[4]; if (sec.data.data) bits.add(sec.data.data.bitsPerValue);
    for (let n = 0; n < 6; n++) {
      const want = new Uint8Array(30000); for (let k = 0; k < 1 + n; k++) want[n % 2 ? 1 + rnd(kinds) * 11 : rnd(4000)] = 1;
      if (n === 5) want[0] = 1;                                                    // l'air : la section d'un seul bloc
      const old = Array.from({ length: 4096 }, (_, i) => want[sec.data.get(i)]); const now = wantedCells(sec, want);
      assert.deepStrictEqual(now ? [...now] : null, old.includes(1) ? old : null, `${kinds} sortes`);
      const odd = { data: { get: (i) => sec.data.get(i), palette: sec.data.palette } };   // rangée d'une façon que l'on ne connaît pas
      assert.deepStrictEqual((wantedCells(odd, want) || [null])[0], old.includes(1) ? old[0] : null);
    }
  }
  assert.ok(bits.size >= 5, `rangements essayés : ${[...bits]} bits par case`);
});

test('un test libre, des informations en plus, un bot sans monde : c est mineflayer qui répond', () => {
  const bot = makeBot(WORLD, new Vec3(0.5, 20, 0.5));
  assert.strictEqual(quickBlocks(bot, { matching: (b) => b.name === 'stone' }), null);
  assert.strictEqual(quickBlocks(bot, { matching: IRON, useExtraInfo: true }), null);
  assert.strictEqual(quickBlocks(bot, { matching: [] }), null);
  assert.strictEqual(quickBlocks({ blockAt: () => null, entity: bot.entity }, { matching: IRON }), null);
  assert.strictEqual(stateReader({ blockAt: () => null }), null);
});

test('à l air, près de l eau : mêmes verdicts qu avec les blocs entiers, aux bords des tronçons, hors du monde et là où rien n est chargé', () => {
  const bot = makeBot(WORLD, new Vec3(0.5, 20, 0.5)); const bare = { blockAt: bot.blockAt };      // sans `world` : l'ancien chemin
  const N = { open: 0, wet: 0 };
  for (let n = 0; n < 3000; n++) {
    const p = { x: rnd(100) - 50, y: [-64, -65, 319, 320][rnd(12)] || rnd(140) - 62, z: rnd(100) - 36 };
    const a = ores.isExposed(bot, p); const w = ores.isWaterAdjacent(bot, p);
    assert.deepStrictEqual([a, w], [ores.isExposed(bare, p), ores.isWaterAdjacent(bare, p)], JSON.stringify(p));
    N.open += a; N.wet += w;
  }
  assert.ok(N.open > 300 && N.open < 2900 && N.wet > 100 && N.wet < 2900, JSON.stringify(N));
});

test('scanExposedOres : la même liste, un bloc fabriqué par minerai et pas un de plus', () => {
  const p = new Vec3(2.5, 10, -3.5); const slow = makeBot(WORLD, p); const old = { registry, blockAt: slow.blockAt, findBlocks: slow.findBlocks, entity: slow.entity };
  const bot = makeBot(WORLD, p); let made = 0; const at = bot.blockAt; bot.blockAt = (q, e) => { made++; return at(q, e); };
  const quick = bot.findBlocks; bot.findBlocks = (o) => quickBlocks(bot, o) || quick(o);
  const opts = { maxDistance: 64, count: 48, names: ['iron_ore', 'deepslate_iron_ore'] };
  const a = ores.scanExposedOres(bot, opts);
  assert.deepStrictEqual(a, ores.scanExposedOres(old, opts));
  assert.ok(a.length > 5 && made <= 48, `${a.length} minerais, ${made} blocs`);
});

test('un bloc miné ou posé se voit à la lecture suivante', () => {
  const bot = makeBot(makeWorld(), new Vec3(0.5, 20, 0.5)); const ask = { matching: IRON, maxDistance: 40, count: 500 };
  const first = quickBlocks(bot, ask); const gone = first[0];
  bot.world.setBlockStateId(gone, state('air')); bot.world.setBlockStateId(new Vec3(0, 21, 0), state('iron_ore'));
  const next = quickBlocks(bot, ask).map(String);
  assert.ok(!next.includes(String(gone)) && next.includes('(0, 21, 0)'));
  assert.strictEqual(stateReader(bot)(0, 21, 0), state('iron_ore'));
  assert.strictEqual(stateReader(bot)(900, 21, 0), null, 'tronçon jamais reçu');
  assert.strictEqual(stateTable(registry, 'essai', (b) => b.name === 'iron_ore')[state('iron_ore')], 1);
});
