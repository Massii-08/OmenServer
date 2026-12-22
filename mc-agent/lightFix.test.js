'use strict';
// Vraie prismarine-chunk : la nappe est écrite comme le serveur l'envoie (2 cases par octet, petite x d'abord).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const newColumnClass = () => require('prismarine-chunk')('1.21.4');
const { fixColumn, installLightFix, mirrorX } = require('./lightFix');

/** Nappe vanilla d'une section : lum(x,y,z) → 0-15. */
function sheet(lum) {
  const d = new Array(2048).fill(0);
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    const i = (y << 8) | (z << 4) | x;
    d[i >> 1] |= lum(x, y, z) << ((i & 1) * 4);
  }
  return d;
}
/** Colonne -64..320 ; seule la section y 48-63 est envoyée : colline (noire) pour x ≥ 8, plein ciel sinon. */
function column(C) {
  const c = new C({ minY: -64, worldHeight: 384 });
  const bit = ((48 + 64) >> 4) + 1;
  const mask = [[0, (1 << bit) >>> 0]];
  c.loadParsedLight([sheet((x) => (x < 8 ? 15 : 0))], [sheet((x) => (x === 3 ? 14 : 0))], mask, mask, [[0, 0]], [[0, 0]]);
  return c;
}

test('la bibliothèque lit la lumière en miroir, la correction rend la vraie case (toutes les x)', () => {
  const c = column(newColumnClass());
  assert.strictEqual(c.getBlock(new Vec3(0, 63, 8)).skyLight, 0, 'si ceci tombe, la bibliothèque est réparée : retirer lightFix');
  assert.strictEqual(fixColumn(c), 'fixed');
  for (let x = 0; x < 16; x++) {
    const b = c.getBlock(new Vec3(x, 63, 8));
    assert.strictEqual(b.skyLight, x < 8 ? 15 : 0, 'ciel x=' + x);
    assert.strictEqual(b.light, x === 3 ? 14 : 0, 'torche x=' + x);
    assert.strictEqual(mirrorX(mirrorX(x)), x);
  }
  assert.strictEqual(fixColumn(c), 'done', 'jamais corrigé deux fois (deux miroirs = aucun)');
});

test('section non envoyée au-dessus du relief = plein ciel ; dessous = le bas de la section connue ; sans ciel = 0', () => {
  const C = newColumnClass();
  const c = column(C);
  fixColumn(c);
  assert.strictEqual(c.getSkyLight(new Vec3(12, 120, 0)), 15);
  assert.strictEqual(c.getSkyLight(new Vec3(12, 20, 0)), 0);
  assert.strictEqual(new C({ minY: -64, worldHeight: 384 }).getSkyLight(new Vec3(1, 70, 1)), 0);
});

test('installLightFix : posé à la première colonne chargée, annoncé une fois', () => {
  const bot = new EventEmitter();
  const c = column(newColumnClass());
  bot.world = { getColumnAt: () => c };
  const seen = [];
  installLightFix(bot, (r) => seen.push(r));
  bot.emit('chunkColumnLoad', new Vec3(0, 0, 0));
  bot.emit('chunkColumnLoad', new Vec3(16, 0, 0));
  assert.deepStrictEqual(seen, ['fixed']);
  assert.strictEqual(c.getBlock(new Vec3(0, 63, 8)).skyLight, 15);
});
