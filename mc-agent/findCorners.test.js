'use strict';
// LES ARBRES INVISIBLES (23/12, carteC7/NethBot2) : le VRAI plugin de recherche de mineflayer, sur un vrai monde 1.21.4.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { installFindCorners, cornerSections } = require('./findCorners');

const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const LOG = registry.blocksByName.oak_log;

/** Un bot réduit à son plugin `blocks` ; colonnes d'air autour de la base, `blocks` = { "x,y,z": nom }. */
function makeBot(at, blocks) {
  const bot = Object.assign(new EventEmitter(), { registry, _client: new EventEmitter(), game: { minY: -64, height: 384 },
    supportFeature: () => false, entity: { position: at } });
  require('mineflayer/lib/plugins/blocks.js')(bot, { version: '1.21.4' });
  bot.world = new World(null).sync;
  for (let x = 0; x <= 12; x++) for (let z = 0; z <= 12; z++) bot.world.setColumn(x, z, new Chunk({ minY: -64, worldHeight: 384 }));
  for (const [k, name] of Object.entries(blocks)) {
    const [x, y, z] = k.split(',').map(Number);
    bot.world.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[name].defaultState);
  }
  return bot;
}
const BASE = new Vec3(98.5, 63, 79.5);
const tree = (x, y, z) => { const o = {}; for (let dy = 0; dy < 5; dy++) o[`${x},${y + dy},${z}`] = 'oak_log'; return o; };

test('arbre à 21 blocs dans une section de coin : mineflayer ne le voit pas, la recherche complétée oui', () => {
  const bot = makeBot(BASE, tree(81, 64, 91));
  const ask = { matching: [LOG.id], maxDistance: 24, count: 64 };
  assert.strictEqual(bot.findBlocks(ask).length, 0, 'témoin : le trou existe bien dans mineflayer');
  const events = [];
  assert.strictEqual(installFindCorners(bot, { emit: (e) => events.push(e), now: () => 0 }), true);
  const hits = bot.findBlocks(ask);
  assert.deepStrictEqual(hits.map(String), ['(81, 64, 91)', '(81, 65, 91)', '(81, 66, 91)', '(81, 67, 91)', '(81, 68, 91)']);
  assert.strictEqual(String(bot.findBlock({ matching: LOG.id, maxDistance: 24 }).position), '(81, 64, 91)', 'findBlock aussi');
  assert.deepStrictEqual(events, [{ type: 'find_corner', block: 'oak_log', dist: 21, n: 5, radius: 24 }], 'un event par minute');
  assert.strictEqual(installFindCorners(bot), false, 'une seule fois');
});

test('le rayon, le nombre et l’ordre restent ceux demandés ; aucun doublon', () => {
  const bot = makeBot(BASE, Object.assign(tree(81, 64, 91), tree(101, 63, 81), tree(77, 64, 66)));
  installFindCorners(bot);
  assert.strictEqual(bot.findBlocks({ matching: [LOG.id], maxDistance: 20, count: 64 }).length, 5, 'à 20 blocs : le proche seulement');
  const all = bot.findBlocks({ matching: [LOG.id], maxDistance: 32, count: 64 }).map(String);
  assert.strictEqual(all.length, 15);
  assert.strictEqual(new Set(all).size, 15);
  assert.strictEqual(all[0], '(101, 63, 81)');
  assert.strictEqual(bot.findBlocks({ matching: [LOG.id], maxDistance: 32, count: 7 }).length, 7);
});

test('une table à 3 blocs de l’autre côté d’un coin de section se voit à rayon 4', () => {
  const bot = makeBot(new Vec3(95.5, 63, 79.5), { '97,64,81': 'crafting_table' });
  const ask = { matching: [registry.blocksByName.crafting_table.id], maxDistance: 4 };
  assert.strictEqual(bot.findBlock(ask), null, 'témoin');
  installFindCorners(bot);
  assert.strictEqual(bot.findBlock(ask).name, 'crafting_table');
});

test('aucun chunk, prédicat libre, erreur interne → le résultat d’origine, jamais de throw', () => {
  const bot = makeBot(new Vec3(3000.5, 63, 3000.5), {});
  const errs = [];
  installFindCorners(bot, { onError: (e) => errs.push(e) });
  assert.deepStrictEqual(bot.findBlocks({ matching: LOG.id, maxDistance: 24 }), []);
  assert.deepStrictEqual(bot.findBlocks({ matching: (b) => !!b && b.name === 'oak_log', maxDistance: 24 }), []);
  assert.strictEqual(errs.length, 0);
  const near = makeBot(BASE, tree(81, 64, 91));
  installFindCorners(near, { emit: () => { throw new Error('boum'); }, onError: (e) => errs.push(e) });
  assert.deepStrictEqual(near.findBlocks({ matching: LOG.id, maxDistance: 24 }), []);
  assert.strictEqual(errs.length, 1);
});

test('cornerSections : rien que mineflayer lise déjà, rien hors de la boule', () => {
  const p = { x: 98, y: 63, z: 79 };
  for (const r of [4, 8, 16, 24, 32, 48]) {
    for (const s of cornerSections(p, r)) {
      assert.ok(Math.abs(s.x - 6) + Math.abs(s.y - 3) + Math.abs(s.z - 4) > Math.ceil((r + 8) / 16));
      assert.ok(s.d <= r);
    }
  }
  assert.ok(cornerSections(p, 24).some((s) => s.x === 5 && s.y === 4 && s.z === 5));
});

test('câblage : posé comme plugin, après ceux de mineflayer', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /bot\.loadPlugin\(\(b\) => installFindCorners\(b, \{ emit, onError: \(e\) => swallow\('find:corners', e\) \}\)\);/);
});
