'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { awaitExit, tokenDescendsFrom } = require('./skillExpiry');
const { deriveToken } = require('./plannerWatchdog');

/** Horloge factice : sleep avance le temps et laisse tourner les microtâches. */
function clock() {
  const c = { t: 0, on: null };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.t += ms; if (c.on) c.on(c.t); await null; };
  return c;
}

test('le skill rend la main pendant la grâce → exited, pas d\'arrêt du bras', async () => {
  const c = clock(); let end; const p = new Promise((r) => { end = r; });
  c.on = (t) => { if (t >= 1000) end(); };
  let hard = 0;
  const r = await awaitExit(p, { ...c, stop() {}, hardStop: () => { hard++; } });
  assert.strictEqual(r.exited, true);
  assert.ok(r.waitedMs >= 1000 && r.waitedMs < 2000, String(r.waitedMs));
  assert.strictEqual(hard, 0);
});

test('un skill qui REJETTE a rendu la main aussi', async () => {
  const r = await awaitExit(Promise.reject(new Error('x')), { ...clock(), stop() {}, hardStop() {} });
  assert.strictEqual(r.exited, true);
});

test('skill sourd → grâce 5 s, arrêt dur une seule fois, puis on rend la main (borné)', async () => {
  const c = clock(); let hard = 0;
  const r = await awaitExit(new Promise(() => {}), { ...c, stop() {}, hardStop: () => { hard++; } });
  assert.strictEqual(r.exited, false);
  assert.strictEqual(hard, 1);
  assert.ok(c.t >= 5000 && c.t <= 8000, String(c.t));
});

test('geste critique en cours → aucun arrêt tant qu\'il dure, puis arrêt, puis grâce normale', async () => {
  const c = clock(); const log = [];
  const r = await awaitExit(new Promise(() => {}), { ...c,
    critical: () => c.t < 9000, stop: () => log.push(['stop', c.t]), hardStop: () => log.push(['hard', c.t]) });
  assert.strictEqual(r.exited, false);
  assert.strictEqual(r.critical, true);
  assert.deepStrictEqual(log.map((x) => x[0]), ['stop', 'hard']);
  assert.ok(log[0][1] >= 9000 && log[1][1] >= 14000);
});

test('geste critique SANS FIN → plafonné, jamais d\'arrêt dur par-dessus', async () => {
  const c = clock(); let hard = 0;
  const r = await awaitExit(new Promise(() => {}), { ...c, critical: () => true, stop() {}, hardStop: () => { hard++; } });
  assert.strictEqual(r.exited, false);
  assert.strictEqual(hard, 0);
  assert.ok(c.t <= 21000, String(c.t));
});

test('préemption ou mort pendant l\'attente → on n\'attend plus', async () => {
  const c = clock();
  const r = await awaitExit(new Promise(() => {}), { ...c, stop() {}, hardStop() {}, aborted: () => c.t >= 600 });
  assert.strictEqual(r.aborted, true);
  assert.ok(c.t < 1000);
});

test('tokenDescendsFrom : le jeton, ses dérivés, pas un étranger', () => {
  const root = { cancelled: false }; const a = deriveToken(root); const b = deriveToken(a);
  assert.strictEqual(tokenDescendsFrom(a, a), true);
  assert.strictEqual(tokenDescendsFrom(b, a), true);
  assert.strictEqual(tokenDescendsFrom(root, a), false);
  assert.strictEqual(tokenDescendsFrom({ cancelled: false }, a), false);
  assert.strictEqual(tokenDescendsFrom(null, a), false);
});
