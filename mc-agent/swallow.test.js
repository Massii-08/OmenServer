'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createSwallow, swallow, setSwallowEmit, errText } = require('./swallow');

test('première erreur émise avec message + pile courte ; répétitions comptées, pas ré-émises', () => {
  const ev = []; let t = 0;
  const s = createSwallow({ emit: (e) => ev.push(e), now: () => t });
  for (let i = 0; i < 50; i++) s('combat:flee', new Error('boum'));
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].type, 'swallowed'); assert.strictEqual(ev[0].ctx, 'combat:flee');
  assert.strictEqual(ev[0].err, 'boum'); assert.match(ev[0].stack, /swallow\.test\.js/);
  t = 61000; s('combat:flee', new Error('boum'));
  assert.strictEqual(ev.length, 2);
  assert.strictEqual(ev[1].count, 51); assert.strictEqual(ev[1].skipped, 49);
  assert.strictEqual(s.counts()['combat:flee'], 51);
});

test('deux causes distinctes au même endroit sont dites toutes les deux ; les nombres ne créent pas de clés', () => {
  const ev = []; const s = createSwallow({ emit: (e) => ev.push(e), now: () => 0 });
  s('a', new Error('NoPath')); s('a', new TypeError('x is undefined'));
  for (let i = 0; i < 100; i++) s('a', new Error('timeout at ' + i));
  assert.strictEqual(ev.length, 3);
  assert.strictEqual(ev[0].defect, undefined);
  assert.strictEqual(ev[1].defect, true, 'TypeError/ReferenceError = vrai défaut de code');
});

test('plafond GLOBAL par minute et mémoire bornée', () => {
  const ev = []; const s = createSwallow({ emit: (e) => ev.push(e), now: () => 0 });
  for (let i = 0; i < 2000; i++) s('ctx' + 'abcdefghij'[i % 10] + 'klmnopqrst'[(i / 10 | 0) % 10] + 'uvwxyzABCD'[(i / 100 | 0) % 10], new Error('e'));
  assert.ok(ev.length <= 20, String(ev.length));
  assert.ok(s.size() <= 500);
});

test('ne lève JAMAIS : emit cassé, erreur nulle, objet hostile', () => {
  const s = createSwallow({ emit: () => { throw new Error('x'); }, now: () => 0 });
  s('a', null); s('a'); s(null, 'texte'); s('b', { get message() { throw new Error('piège'); } });
  assert.strictEqual(errText('texte'), 'texte');
  assert.strictEqual(typeof errText(undefined), 'string');
});

test('instance partagée : muette avant branchement, branchée ensuite', () => {
  swallow('avant', new Error('x'));
  const ev = []; setSwallowEmit((e) => ev.push(e));
  swallow('apres', new Error('y')); setSwallowEmit(null);
  assert.deepStrictEqual(ev.map((e) => e.ctx), ['apres']);
});
