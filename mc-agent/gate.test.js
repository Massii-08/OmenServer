'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { gateSpot, gateFits, GATE_STEPS } = require('./gate');

// Un plan par étage, de bas en haut (y = 0, 1, 2…) : '.' vide, '#' roche. `@` = lui, `Z` = un marcheur (les deux : vide, à l'étage 0).
function world(...floors) {
  const free = new Set();
  const at = { me: null, foes: [] };
  floors.forEach((rows, y) => rows.trim().split('\n').forEach((row, z) => [...row.trim()].forEach((c, x) => {
    if (c === '#') return;
    free.add(`${x},${y},${z}`);
    if (c === '@') at.me = { x: x + 0.5, y, z: z + 0.5 };
    if (c === 'Z') at.foes.push({ x: x + 0.5, y, z: z + 0.5 });
  })));
  return Object.assign(at, { blockAt: (x, y, z) => (free.has(`${x},${y},${z}`) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' }) });
}
const up = (s) => s.replace(/[@Z]/g, '.');
const spot = (w, o = {}) => gateSpot(Object.assign({ blockAt: w.blockAt, self: w.me, foes: w.foes }, o));

// carteB19/NethBot1 7,25 : dans la galerie qu'il a creusée, cinq zombies, dont un à la pelle de fer ; `away`, `stuck`, mort.
test('au fond de sa galerie, un zombie à cinq pas : un bloc aux pieds suffit, et il frappe par-dessus', () => {
  const g = '##########\n#@....Z.Z.\n##########';
  const s = spot(world(g, up(g)));
  assert.deepStrictEqual(s, { stand: { x: 1, y: 0, z: 1 }, cells: [{ x: 2, y: 0, z: 1 }], steps: 0, slit: true });
});

test('un tireur ou un bébé dans le lot : les deux cases', () => {
  const g = '##########\n#@....Z.Z.\n##########';
  const s = spot(world(g, up(g)), { shut: true });
  assert.deepStrictEqual(s.cells, [{ x: 2, y: 0, z: 1 }, { x: 2, y: 1, z: 1 }]);
  assert.strictEqual(s.slit, false);
});

test('sorti dans la grotte, la galerie derrière lui : il y rentre et ferme derrière lui', () => {
  const g = '###########\n#####.....#\n#.....@..Z#\n#####....Z#\n###########';
  const s = spot(world(g, up(g)));
  assert.ok(s && s.slit && s.stand.x <= 4 && s.stand.z === 2, JSON.stringify(s));
  assert.deepStrictEqual(s.cells, [{ x: s.stand.x + 1, y: 0, z: 2 }]);
});

test('en pleine grotte : rien à fermer', () => {
  const g = '###########\n#.........#\n#....@...Z#\n#.........#\n#.........#\n###########';
  assert.strictEqual(spot(world(g, up(g))), null);
});

test('plafond à trois : par-dessus un bloc ils passeraient ; deux blocs', () => {
  const g = '##########\n#@....Z.Z.\n##########';
  const s = spot(world(g, up(g), up(g)));
  assert.strictEqual(s.cells.length, 2);
  assert.strictEqual(s.slit, false);
});

test('la galerie a une autre entrée toute proche : elle se ferme aussi', () => {
  const g = '###########\n#.........#\n#.#######.#\n#.#######.#\n#@......Z.#\n###########';
  assert.deepStrictEqual(spot(world(g, up(g)), { maxSteps: 0 }).cells, [{ x: 2, y: 0, z: 4 }, { x: 1, y: 0, z: 3 }]);
  assert.strictEqual(spot(world(g, up(g)), { maxSteps: 0, blocks: 1 }), null);
});

test('il en vient des deux côtés : on ferme devant et derrière', () => {
  const g = '############\n.Z..@....Z..\n############';
  const s = spot(world(g, up(g)));
  assert.ok(s && s.cells.length === 2 && s.slit, JSON.stringify(s));
  assert.deepStrictEqual(s.cells.map((c) => c.x).sort((a, b) => a - b), [s.stand.x - 1, s.stand.x + 1]);
  assert.strictEqual(spot(world(g, up(g)), { blocks: 1 }), null, 'un seul bloc en poche');
});

// Escalier creusé d'une case de large, trois de haut à chaque marche : carteB14/NethBot2 4,06, carteE6/NethBot1 1,62.
function stairs(n, foeStep, meStep) {
  const free = new Set();
  for (let i = 0; i < n; i++) for (let h = 0; h < 3; h++) free.add(`${i},${-i + h},0`);
  return { me: { x: meStep + 0.5, y: -meStep, z: 0.5 }, foes: [{ x: foeStep + 0.5, y: -foeStep, z: 0.5 }],
    blockAt: (x, y, z) => (free.has(`${x},${y},${z}`) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' }) };
}
test('dans un escalier, le poursuivant descend : fermé en deux blocs au plus', () => {
  const s = spot(stairs(12, 2, 8));
  assert.ok(s && s.cells.length <= 2 && s.stand.x >= 8, JSON.stringify(s));
  assert.ok(s.cells.every((c) => c.x === s.stand.x - 1));
});
test('dans un escalier, ils montent : fermé aussi', () => {
  const s = spot(stairs(12, 9, 4));
  assert.ok(s && s.cells.length <= 2 && s.cells.every((c) => c.x === s.stand.x + 1), JSON.stringify(s));
});

test('trop près pour poser : plus loin dans la galerie, là où il a le temps', () => {
  const g = '############\n#......@.Z.#\n############';
  const s = spot(world(g, up(g)));
  assert.ok(s && s.stand.x < 7, 'il recule d abord : ' + JSON.stringify(s));
  const stuck = '######\n#@Z..#\n######';
  assert.strictEqual(spot(world(stuck, up(stuck))), null, 'collé au fond : pas maintenant');
});

test('pas de lave ni d eau sous les pas, rien à accrocher : non', () => {
  const g = '##########\n#@....Z.Z.\n##########';
  const w = world(g, up(g));
  const lava = (x, y, z) => (x === 0 && y === 0 && z === 1 ? { name: 'lava', boundingBox: 'empty' } : w.blockAt(x, y, z));
  assert.ok(spot({ me: w.me, foes: w.foes, blockAt: lava }), 'la lave derrière ne gêne pas : il ne bouge pas');
  assert.strictEqual(spot(w, { blocks: 0 }), null);
  assert.ok(GATE_STEPS >= 6);
});

test('sa torche est dans la case d à côté : il recule d un pas et ferme plus loin', () => {
  const g = '############\n#...@....Z.#\n############';
  const w = world(g, up(g));
  const torch = (x, y, z) => (x === 5 && y === 0 && z === 1 ? { name: 'torch', boundingBox: 'empty' } : w.blockAt(x, y, z));
  const s = spot({ me: w.me, foes: w.foes, blockAt: torch });
  assert.deepStrictEqual([s.stand.x, s.cells], [3, [{ x: 4, y: 0, z: 1 }]]);
  const herbe = (x, y, z) => (x === 5 && y === 0 && z === 1 ? { name: 'short_grass', boundingBox: 'empty' } : w.blockAt(x, y, z));
  assert.strictEqual(spot({ me: w.me, foes: w.foes, blockAt: herbe }).stand.x, 4, 'l herbe se remplace');
});

test('trois pas à faire et le zombie sur les talons : le temps de se retourner compte', () => {
  const near = '############\n#...@.Z....#\n############';
  const s = spot(world(near, up(near)));
  assert.ok(!s || s.steps >= 2, 'pas à un pas de lui : ' + JSON.stringify(s));
});

// Le passage est-il encore bon ? Un bloc cassé, ou l'un d'eux de notre côté : non.
test('le créneau tient tant que ses blocs y sont et que personne n est de notre côté', () => {
  const g = '##########\n#@....Z.Z.\n##########';
  const w = world(g, up(g));
  const s = spot(w);
  const shut = (x, y, z) => (x === 2 && y === 0 && z === 1 ? { name: 'cobblestone', boundingBox: 'block' } : w.blockAt(x, y, z));
  assert.strictEqual(gateFits({ gate: s, self: w.me, blockAt: shut }), true);
  assert.strictEqual(gateFits({ gate: s, self: w.me, blockAt: w.blockAt }), false, 'le bloc n y est pas');
  assert.strictEqual(gateFits({ gate: s, self: { x: 3.5, y: 0, z: 1.5 }, blockAt: shut }), false, 'on est parti');
});
