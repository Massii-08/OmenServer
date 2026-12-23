'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('./crowd');
const f = (name, x, z, held) => ({ name, x, y: 64, z, held });
const me = { x: 0.5, y: 64, z: 0.5 };

test('mobHit : retrouve les coups mesurés (dig1/NethBot3 9,6 ; zombie nu 4,5)', () => {
  assert.strictEqual(C.mobHit('zombie', 'iron_shovel', 2), 9.6);
  assert.strictEqual(C.mobHit('zombie', null, 0), 4.5);
});

test('crowdPlan : on compte tous ceux qui peuvent frapper, pas seulement la cible (rdvp1/NethBot1 43,33)', () => {
  const four = [f('zombie', 2, 0), f('zombie', 0, 3), f('spider', -2, 0), f('spider', 3, 3)];
  assert.strictEqual(C.crowdPlan({ foes: four, self: me, hp: 15.5, armorPieces: 4, armorPts: 15 }).act, 'retreat');
  assert.strictEqual(C.crowdPlan({ foes: four, self: me, hp: 20, armorPieces: 4, armorPts: 15 }).act, 'hold');
  assert.strictEqual(C.crowdPlan({ foes: four, self: me, hp: 20, armorPieces: 1 }).act, 'retreat');
  assert.strictEqual(C.crowdPlan({ foes: [f('zombie', 2, 0), f('zombie', 0, 2)], self: me, hp: 15, armorPieces: 1 }).act, 'retreat');
});

test('crowdPlan : un zombie seul se combat ; armé, à distance et sous 14 PV, on recule ; collé, jamais', () => {
  assert.strictEqual(C.crowdPlan({ foes: [f('zombie', 5, 0)], self: me, hp: 8 }).act, 'hold');
  assert.strictEqual(C.crowdPlan({ foes: [f('zombie', 5, 0, 'iron_shovel')], self: me, hp: 13 }).act, 'retreat');
  assert.strictEqual(C.crowdPlan({ foes: [f('zombie', 1.5, 0, 'iron_shovel')], self: me, hp: 5 }).act, 'hold');
  assert.strictEqual(C.crowdPlan({ foes: [], self: me, hp: 5 }).act, 'hold');
});

const STONE = { name: 'stone', boundingBox: 'block' }; const AIR = { name: 'air', boundingBox: 'empty' };
// Plaine à y 64 ; un cul-de-sac creusé dans un mur à x ≤ -3, couloir en z = 0.
const world = (x, y, z) => {
  if (y < 64) return STONE;
  if (x <= -3 && y <= 66) return z === 0 && x >= -5 && y <= 65 ? AIR : STONE;
  return AIR;
};

test('chokeSpot : le fond du couloir, jamais une case où ils arrivent avant moi', () => {
  assert.deepStrictEqual(C.chokeSpot(world, me, [f('zombie', 4, 0), f('zombie', 3, 3)]), { x: -5, y: 64, z: 0 });
  assert.strictEqual(C.chokeSpot(world, me, [f('zombie', -3, 0)]), null);
  assert.strictEqual(C.chokeSpot((x, y) => (y < 64 ? STONE : AIR), me, [f('zombie', 4, 0)]), null);
  assert.strictEqual(C.chokeSpot(() => null, me, []), null);
});

test('awayPoint : loin de tous, pas dans les bras du second', () => {
  const p = C.awayPoint(me, [f('zombie', 3, 0), f('zombie', -3, 0)]);
  assert.ok(Math.abs(p.z) > Math.abs(p.x), JSON.stringify(p));
});

test('retreatTarget : sans sprint ou devant des araignées seules, on ne court pas en plaine', () => {
  const flat = (x, y) => (y < 64 ? STONE : AIR);
  assert.strictEqual(C.retreatTarget({ blockAt: flat, self: me, foes: [f('zombie', 3, 0)], food: 5 }), null);
  assert.strictEqual(C.retreatTarget({ blockAt: flat, self: me, foes: [f('spider', 3, 0), f('spider', 0, 3)] }), null);
  assert.strictEqual(C.retreatTarget({ blockAt: flat, self: me, foes: [f('zombie', 3, 0)] }).kind, 'away');
  assert.strictEqual(C.retreatTarget({ blockAt: world, self: me, foes: [f('zombie', 4, 0)], food: 3 }).kind, 'choke');
});

test('retreatDone : arrivé, semés, coincé, borné', () => {
  const t = { kind: 'choke', x: -5, y: 64, z: 0 };
  assert.strictEqual(C.retreatDone({ target: t, self: { x: -4.5, z: 0.5 }, foesNear: 2, elapsedMs: 900 }), 'arrived');
  assert.strictEqual(C.retreatDone({ target: t, self: me, foesNear: 0, elapsedMs: 900 }), 'clear');
  assert.strictEqual(C.retreatDone({ target: t, self: me, foesNear: 2, elapsedMs: 1300, movedLast: 0.2 }), 'stuck');
  assert.strictEqual(C.retreatDone({ target: t, self: me, foesNear: 2, elapsedMs: 900, movedLast: 3 }), null);
  assert.strictEqual(C.retreatDone({ target: t, self: me, foesNear: 2, elapsedMs: 5000, movedLast: 3 }), 'max');
});
