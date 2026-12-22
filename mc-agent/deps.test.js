'use strict';
// Versions réellement verrouillées (à commiter avec package.json + package-lock.json).
const { test } = require('node:test');
const assert = require('node:assert');
const lock = require('./package-lock.json');
const pkg = require('./package.json');

const v = (s) => String(s).replace(/^\^/, '').split('.').map(Number);
const gte = (a, b) => { const x = v(a), y = v(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return true; };

test('mineflayer ≥ 4.39.1 : demandé, verrouillé et installé (même version)', () => {
  const l = lock.packages['node_modules/mineflayer'].version;
  assert.ok(gte(pkg.dependencies.mineflayer, '4.39.1'));
  assert.ok(gte(l, '4.39.1') && l.startsWith('4.'), l);
  assert.strictEqual(require('mineflayer/package.json').version, l, 'relancer npm ci');
});
