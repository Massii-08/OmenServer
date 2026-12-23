'use strict';
// carteC1/NethBot3 (23/12) : 37 pierres essayées l'une après l'autre en 8 min, chacune « Took to long to decide path ».
const { test } = require('node:test');
const assert = require('node:assert');
const { gather, isPathFailure } = require('./gather');

const P = (x, y, z) => ({ x, y, z, distanceTo: (o) => Math.hypot(x - o.x, y - o.y, z - o.z), offset: (a, b, c) => P(x + a, y + b, z + c), floored: () => P(x, y, z) });
function bot(collect) {
  const stones = Array.from({ length: 12 }, (_, i) => ({ name: 'stone', type: 1, position: P(2 + i, 60, 0) }));
  const b = {
    collects: 0, stones, entity: { position: P(0, 60, 0), yaw: 0 }, registry: { blocksByName: { stone: { id: 1 } } },
    inventory: { items: () => [] }, nearestEntity: () => null, equip: async () => {}, blockAt: () => null,
    findBlocks: () => stones.map((s) => s.position), findBlock: () => stones[0],
    collectBlock: { collect: async (bl) => { b.collects++; await collect(bl, b.collects); } },
  };
  b.blockAt = (p) => stones.find((s) => s.position.x === p.x && s.position.z === p.z) || null;
  return b;
}
const slow = () => { throw new Error('Took to long to decide path to goal!'); };

test('trois blocs de suite sans chemin : path_stuck, pas les douze', async () => {
  const b = bot(slow);
  const r = await gather(b, { name: 'stone', count: 3, explore: true, maxPathFails: 3 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'path_stuck');
  assert.strictEqual(b.collects, 6, '2 essais par bloc');
});

test('un bloc qui réussit remet le compte à zéro ; un coup de pioche raté ne compte pas', async () => {
  const b = bot((bl, n) => { if (n <= 4 || (n >= 6 && n <= 9)) slow(); });
  assert.deepStrictEqual(await gather(b, { name: 'stone', count: 2, explore: true, maxPathFails: 3 }), { ok: true, got: 2 });
  assert.strictEqual(isPathFailure(new Error('No path to the goal!')), true);
  assert.strictEqual(isPathFailure(new Error('Digging aborted')), false);
});
