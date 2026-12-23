'use strict';
// 4,55 s par minerai de fer au lieu de 1,15 s (23/12) : la vitesse de la pioche était ignorée sur tous les minerais durs.
const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);
const { fixDigSpeed } = require('./digSpeed');

const ms = (block, tool) => Block.fromStateId(registry.blocksByName[block].defaultState, 0)
  .digTime(tool ? registry.itemsByName[tool].id : null, false, false, false, [], {});

test('fixDigSpeed : les temps de casse des minerais sont ceux du jeu', () => {
  const stone = ms('stone', 'stone_pickaxe');
  assert.ok(fixDigSpeed(registry) >= 20);
  assert.strictEqual(ms('iron_ore', 'stone_pickaxe'), 1150);
  assert.strictEqual(ms('deepslate_iron_ore', 'stone_pickaxe'), 1700);
  assert.strictEqual(ms('iron_ore', 'iron_pickaxe'), 750);
  assert.strictEqual(ms('deepslate_diamond_ore', 'iron_pickaxe'), 1150);
  assert.strictEqual(ms('stone', 'stone_pickaxe'), stone, 'le reste ne bouge pas');
  assert.strictEqual(ms('iron_ore', null), 15000, 'à la main : toujours aussi long');
});

test('fixDigSpeed : registre absent ou d’une version sans ce défaut → rien', () => {
  assert.strictEqual(fixDigSpeed(null), 0);
  assert.strictEqual(fixDigSpeed({ materials: { 'mineable/pickaxe': { 1: 4 } }, blocksByName: { stone: { material: 'mineable/pickaxe' } } }), 0);
});

test('index.js corrige la vitesse avant tout creusage', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /fixDigSpeed\(bot\.registry\)[^\n]*\n\s*boundBotDig\(bot, \{ emit \}\)/);
});
