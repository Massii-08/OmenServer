'use strict';
// Évasion d'un creeper : 5 des 7 morts de carteB1 (23/12) sont « blown up by Creeper » PENDANT la fuite.
const test = require('node:test');
const assert = require('node:assert');
const { escapeRoute, keepRoute, ESCAPE_MIN } = require('./creeperEscape');

/** Galerie vue de dessus (z = ligne, x = colonne) : '#' roche, '.' libre, 'L' lave au sol. Sol en y=9, pieds en y=10. */
function cave(rows, { ceil = 12 } = {}) {
  return (x, y, z) => {
    const c = (rows[z] || '')[x];
    if (c === undefined || c === '#') return { name: 'stone', boundingBox: 'block' };
    if (y < 10) return c === 'L' && y === 9 ? { name: 'lava', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' };
    return y >= ceil ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
  };
}
const at = (x, z) => ({ x: x + 0.5, y: 10, z: z + 0.5 });
const gap = (r, c) => Math.hypot(r.x + 0.5 - c.x, r.y - c.y, r.z + 0.5 - c.z);

test('couloir ouvert dans le dos : la case visée est praticable et hors d atteinte', () => {
  const c = at(1, 1); const r = escapeRoute({ blockAt: cave(['####################', '#..................#', '####################']), self: at(5, 1), creeper: c });
  assert.ok(r && r.z === 1 && gap(r, c) >= 9, JSON.stringify(r));
});

test('coude : le dos du bot est de la roche, on prend le couloir de côté au lieu de creuser', () => {
  const rows = ['############', '#......#####', '######.#####'].concat(Array(12).fill('######.#####'), ['############']);
  const c = at(2, 1); const r = escapeRoute({ blockAt: cave(rows), self: at(6, 1), creeper: c });
  assert.ok(r && r.x === 6 && gap(r, c) >= 9, JSON.stringify(r));
});

test('cul-de-sac : aucune fuite à pied (la seule sortie passe par le creeper) → null, au mur de jouer', () => {
  const b = cave(['####################', '#..................#', '####################']);
  assert.strictEqual(escapeRoute({ blockAt: b, self: at(3, 1), creeper: at(6, 1) }), null);
});

test('jamais à travers la lave, ni dans les bras d un autre monstre', () => {
  const c = at(1, 1);
  assert.strictEqual(escapeRoute({ blockAt: cave(['####################', '#......L...........#', '####################']), self: at(5, 1), creeper: c }), null);
  assert.strictEqual(escapeRoute({ blockAt: cave(['####################', '#..................#', '####################']), self: at(5, 1), creeper: c, foes: [at(7, 1)] }), null);
});

test('monde inconnu ou positions absentes → null, sans lever', () => {
  assert.strictEqual(escapeRoute({ blockAt: () => null, self: at(5, 1), creeper: at(1, 1) }), null);
  assert.strictEqual(escapeRoute({}), null);
});

test('keepRoute : on garde un trajet qui avance (reposer le but coupe le pathfinder), on le change s il cale ou si le creeper barre', () => {
  const dest = { x: 12, y: 10, z: 1 };
  assert.strictEqual(keepRoute({ dest, creeper: at(2, 1), self: at(6, 1), movedLast: 3 }), true);
  assert.strictEqual(keepRoute({ dest, creeper: at(2, 1), self: at(6, 1), movedLast: 0.1 }), false);
  assert.strictEqual(keepRoute({ dest, creeper: at(9, 1), self: at(6, 1), movedLast: 3 }), false);
  assert.strictEqual(keepRoute({ dest, creeper: at(4, 1), self: at(12, 1), movedLast: 3 }), false, 'arrivé');
  assert.strictEqual(keepRoute({ dest: null, creeper: at(2, 1), self: at(6, 1) }), false);
  assert.ok(ESCAPE_MIN > 7, 'la mèche ne s éteint qu au-delà de 7 blocs');
});

// 23/12 : la course se fait aux touches, sans attendre le pathfinder (pausep1 : 2,8 blocs en 3,6 s de « fuite »).
const { steer, lineOk } = require('./creeperEscape');
test('escapeRoute rend le trajet case par case ; steer vise la plus lointaine rejointe tout droit', () => {
  const b = cave(['####################', '#..................#', '####################']);
  const r = escapeRoute({ blockAt: b, self: at(5, 1), creeper: at(1, 1) });
  assert.strictEqual(r.path.length, r.steps);
  assert.deepStrictEqual(r.path[r.path.length - 1], { x: r.x, y: r.y, z: r.z });
  const s = steer({ blockAt: b, self: at(5, 1), path: r.path });
  assert.ok(s.x >= 9 && s.sprint && !s.jump, JSON.stringify(s));
  assert.strictEqual(steer({ blockAt: b, self: at(r.x, r.z), path: r.path }), null, 'arrivé');
});
test('steer : au coude, on ne coupe pas à travers la roche ; une marche se saute', () => {
  const rows = ['############', '#......#####', '######.#####'].concat(Array(12).fill('######.#####'), ['############']);
  const r = escapeRoute({ blockAt: cave(rows), self: at(4, 1), creeper: at(1, 1) });
  const s = steer({ blockAt: cave(rows), self: at(4, 1), path: r.path });
  assert.deepStrictEqual([s.x, s.z], [6.5, 1.5]);
  const step = (x, y, z) => ({ name: y < 10 || (x >= 6 && y < 11) ? 'stone' : 'air', boundingBox: y < 10 || (x >= 6 && y < 11) ? 'block' : 'empty' });
  const path = [{ x: 6, y: 11, z: 1 }, { x: 7, y: 11, z: 1 }];
  assert.strictEqual(steer({ blockAt: step, self: at(5, 1), path }).jump, true);
  assert.strictEqual(steer({ blockAt: step, self: { x: 6.5, y: 11, z: 1.5 }, path }).jump, false);
});
test('lineOk : un trou, de la lave ou un mur sur la ligne → non', () => {
  const flat = cave(['##########', '#...L....#', '#........#', '##########']);
  assert.strictEqual(lineOk(flat, at(2, 2), { x: 7, y: 10, z: 2 }), true);
  assert.strictEqual(lineOk(flat, at(2, 1), { x: 7, y: 10, z: 1 }), false);
  assert.strictEqual(lineOk(flat, at(2, 2), { x: 7, y: 11, z: 2 }), false);
});
