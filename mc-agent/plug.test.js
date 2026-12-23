'use strict';
// Boucher le passage avant de fabriquer (23/12, carteC10/NethBot2) : quand, et où.
const test = require('node:test');
const assert = require('node:assert/strict');
const { plugWanted, plugSpot, PLUG_MAX_HOLES } = require('./plug');
const { nightSealCells } = require('./nightWork');

test('plugWanted : deux monstres à moins de 12 blocs, même cachés ; un seul si blessé ; trois en armure', () => {
  assert.equal(plugWanted({ foes: [9.9, 11.2], hp: 17 }), true);           // 6,30 : deux squelettes, sans ligne de vue
  assert.equal(plugWanted({ foes: [9.9, 14], hp: 17 }), false);
  assert.equal(plugWanted({ foes: [9.9], hp: 17 }), false);
  assert.equal(plugWanted({ foes: [9.9], hp: 8 }), true);
  assert.equal(plugWanted({ foes: [9.9, 8], hp: 20, brave: true }), false);
  assert.equal(plugWanted({ foes: [9.9, 8, 5], hp: 20, brave: true }), true);
  assert.equal(plugWanted({}), false);
});

/** Monde plein ; `air` = cases vides. */
function terrain(air) {
  const vide = new Set(air.map((c) => c.join(',')));
  const open = (c) => vide.has([c.x, c.y, c.z].join(','));
  return {
    standAt: (c) => open(c) && open({ x: c.x, y: c.y + 1, z: c.z }) && !open({ x: c.x, y: c.y - 1, z: c.z }),
    holesAt: (c) => nightSealCells({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, open).length,
  };
}
/** Escalier de 3 cases de haut qui monte vers l'ouest depuis (0,0,0). */
const escalier = (n) => Array.from({ length: n }, (_, k) => [0, 1, 2].map((h) => [-k, k + h, 0])).flat();
/** Salle ouverte vers l'est, collée au bas de l'escalier. */
const salle = [];
for (let x = 1; x <= 6; x++) for (let y = -1; y <= 3; y++) for (let z = -4; z <= 4; z++) salle.push([x, y, z]);

test('plugSpot : au fond d un escalier, on se ferme sur place', () => {
  const r = plugSpot({ from: { x: 0.5, y: 0, z: 0.5 }, ...terrain(escalier(6)), blocks: 20 });
  assert.deepEqual([r.x, r.y, r.z, r.steps], [0, 0, 0, 0]);
  assert.ok(r.holes <= 3, String(r.holes));
});

test('plugSpot : au bord d une salle, on recule dans l escalier plutôt que de murer la salle', () => {
  const t = terrain(escalier(8).concat(salle, [[0, 1, 1], [0, 0, 1], [0, 1, -1], [0, 0, -1]]));
  const r = plugSpot({ from: { x: 0.5, y: 0, z: 0.5 }, ...t, foes: [{ x: 6, y: -1, z: 2 }], blocks: 20 });
  assert.ok(r.steps >= 1 && r.x < 0, JSON.stringify(r));
  assert.ok(r.holes <= PLUG_MAX_HOLES);
});

test('plugSpot : rien à fermer en pleine salle, ni sans assez de blocs, ni en allant vers le monstre', () => {
  const plein = terrain(salle);
  assert.equal(plugSpot({ from: { x: 3.5, y: -1, z: 0.5 }, ...plein, blocks: 64, maxSteps: 2 }), null);
  const bas = terrain(escalier(6));
  assert.equal(plugSpot({ from: { x: 0.5, y: 0, z: 0.5 }, ...bas, blocks: 1 }), null);
  // Le monstre descend l'escalier : la niche d'à côté, jamais les marches.
  const t = terrain(escalier(8).concat(salle, [[0, 1, 1], [0, 0, 1], [0, 1, -1], [0, 0, -1]]));
  const r = plugSpot({ from: { x: 0.5, y: 0, z: 0.5 }, ...t, foes: [{ x: -4, y: 5, z: 0.5 }], blocks: 20 });
  assert.deepEqual([r.x, r.y, r.steps], [0, 0, 1]);
});
