'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('./diamondDig');

const T = { x: 10, y: -14, z: 20 };

/** Un bloc à T, un sac, et un minage de filon joué par `o.mine(s)` ; le geste lui-même a ses essais dans veinMine.test.js. → [verdict, raison, gagnés, cassé, coupé] */
async function verdict(o = {}) {
  const s = Object.assign({ name: 'deepslate_diamond_ore', gems: 2, cancelled: false, slept: 0, lateMs: Infinity }, o);
  const r = await D.digVisibleOre(T, {
    blockAt: () => (s.name ? { name: s.name } : null),
    count: () => s.gems + (s.slept >= s.lateMs ? 1 : 0),
    mine: async (t) => { assert.strictEqual(t, T); return o.mine ? o.mine(s) : assert.fail('rien à miner'); },
    cancelled: () => s.cancelled,
    sleep: async (ms) => { s.slept += ms; },
  });
  assert.ok(s.slept <= 300, `${s.slept} ms d’attente`);
  return [r.outcome, r.why, r.mined, r.broken, !!r.interrupted];
}
/** Le bloc visé n'est plus là, `gems` diamants sont en poche, `dug` minerais ont été cassés par nous. */
const broke = (gems, dug = 1) => (s) => { s.name = 'air'; s.gems += gems; return { dug, why: 'done' }; };
const left = (r) => ({ mine: () => r });

test('oreStateOf : diamant, autre chose, chunk non chargé', () => {
  assert.deepStrictEqual([null, { name: 'air' }, { name: 'diamond_ore' }].map((b) => D.oreStateOf(b)), ['unknown', 'gone', 'ore']);
});

test('filon miné : tout ce qui est entré en poche ; la case du sac peut se remplir un instant après', async () => {
  assert.deepStrictEqual(await verdict({ mine: broke(3, 3) }), ['mined', null, 3, true, false]);
  assert.deepStrictEqual(await verdict({ mine: broke(0), lateMs: 100 }), ['mined', null, 1, true, false]);
  // Un voisin pris, le bloc visé toujours là : des diamants, mais lui n'est pas cassé.
  assert.deepStrictEqual(await verdict({ mine: (s) => { s.gems++; return { dug: 1, why: 'lava' }; } }), ['mined', null, 1, false, false]);
});

test('cible périmée ou chunk non chargé : dit sans un geste', async () => {
  assert.deepStrictEqual(await verdict({ name: 'air' }), ['gone', 'gone', 0, false, false]);
  assert.deepStrictEqual(await verdict({ name: null }), ['blocked', 'unloaded', 0, false, false]);
});

test('disparu pendant la mise en place (un coéquipier) → gone ; cassé mais objet perdu → drop_lost, la carte l’oublie', async () => {
  assert.deepStrictEqual(await verdict({ mine: broke(0, 0) }), ['gone', 'gone', 0, false, false]);
  assert.deepStrictEqual(await verdict({ mine: broke(0) }), ['blocked', 'drop_lost', 0, true, false]);
});

test('jeton annulé : `cancelled`, sauf si des diamants sont déjà en poche', async () => {
  const stop = (then) => (s) => { s.cancelled = true; return then(s); };
  assert.deepStrictEqual(await verdict({ mine: stop(() => ({ dug: 0, why: 'cancelled' })) }), ['cancelled', 'cancelled', 0, false, false]);
  assert.deepStrictEqual(await verdict({ mine: stop(broke(1)) }), ['mined', null, 1, true, false]);
});

test('laissé : la raison du minage, telle quelle', async () => {
  for (const why of ['hidden', 'no_path', 'unreachable', 'no_tool', 'lava', 'Block not in view', 'Digging aborted: no_answer', 'dig_timeout']) {
    assert.deepStrictEqual(await verdict(left({ dug: 0, why })), ['blocked', why, 0, false, false]);
  }
  assert.deepStrictEqual(await verdict(left({ dug: 0, why: 'done' })), ['blocked', 'dig_no_effect', 0, false, false]);
  // Ce que rend withTimeout (index.js) à l'échéance, puis sur une erreur.
  assert.deepStrictEqual(await verdict(left({ ok: false, reason: 'timeout' })), ['blocked', 'timeout', 0, false, false]);
  assert.deepStrictEqual(await verdict(left({ ok: false, reason: 'error', err: 'bot.dig is not a function' })), ['blocked', 'bot.dig is not a function', 0, false, false]);
});

test('coupé par la survie : `interrupted`, ce bloc n’y est pour rien', async () => {
  for (const why of ['interrupted', 'displaced', 'dead', 'superseded', 'Digging aborted', 'Digging aborted: teleported', 'Digging aborted: tool', 'dig_displaced', 'dig_teleported']) {
    assert.deepStrictEqual(await verdict(left({ dug: 0, why })), ['blocked', why, 0, false, true]);
  }
  assert.deepStrictEqual(await verdict(left({ dug: 0, why: 'timeout', wait_ms: 36000 })), ['blocked', 'timeout', 0, false, true], 'main prise tout du long');
  assert.deepStrictEqual(await verdict(left({ dug: 0, why: 'timeout', wait_ms: 200 })), ['blocked', 'timeout', 0, false, false]);
});

test('createStrikeStore : banni au 2e échec du même bloc, levé après 10 min', () => {
  let now = 0;
  const s = D.createStrikeStore({ now: () => now });
  assert.strictEqual(s.fail('1,2,3'), 1);
  assert.strictEqual(s.banned('1,2,3'), false);
  assert.strictEqual(s.fail('1,2,3'), 2);
  assert.strictEqual(s.banned('1,2,3'), true);
  assert.deepStrictEqual(s.bannedKeys(), ['1,2,3']);
  assert.strictEqual(s.banned('1,2,4'), false);
  now = 10 * 60 * 1000;
  assert.strictEqual(s.banned('1,2,3'), false);
  assert.strictEqual(s.count('1,2,3'), 0);
});
