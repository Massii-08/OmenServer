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

test('au fond d un cul-de-sac, le creeper à 9 blocs : un pas vers lui n est pas une fuite → null', () => {
  const b = cave(['####################', '#..................#', '####################']);
  assert.strictEqual(escapeRoute({ blockAt: b, self: at(1, 1), creeper: at(10, 1) }), null);
  assert.strictEqual(escapeRoute({ blockAt: b, self: at(3, 1), creeper: at(12, 1) }).x, 1, 'deux blocs de mieux : on les prend');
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

// 24/12, carteC21/NethBot1 et carteE11/NethBot3 : la fuite menait DANS un creeper. Rejoué sur leurs terrains : 47 soufflés sur 300
// contre un creeper (il court au fond d'une poche et l'y attend), 21 sur 300 contre deux en vallée ouverte (il fuit l'un vers l'autre).
const COULOIR = ['####################', '#..................#', '####################'];
test('deux creepers : fuir l un ne mène pas à l autre ; en terrain ouvert, loin des deux', () => {
  const a = at(3, 1), b = at(18, 1), self = at(8, 1);
  assert.strictEqual(escapeRoute({ blockAt: cave(COULOIR), self, creeper: a, creepers: [a, b] }), null, 'pris entre les deux');
  const champ = cave(['##############################'].concat(Array(28).fill('#............................#'), ['##############################']));
  const c = at(9, 14), d = at(21, 14); const r = escapeRoute({ blockAt: champ, self: at(14, 14), creeper: c, creepers: [c, d], keep: 13 });
  assert.ok(r && gap(r, c) >= ESCAPE_MIN && gap(r, d) >= ESCAPE_MIN, JSON.stringify(r));
  for (const [k, p] of r.path.entries()) assert.ok(Math.min(gap(p, c), gap(p, d)) - 0.6 * (k + 1) > 1.5, 'jamais dans les bras de l un ou de l autre');
});
test('une sortie près de lui n en est une que s il n a pas le temps d y être, lui aussi en marche', () => {
  const cote = (x) => cave(['####################', '#..................#'].concat(Array(14).fill('#'.repeat(x) + '.' + '#'.repeat(19 - x)), ['####################']));
  const c = at(8, 1);
  assert.strictEqual(escapeRoute({ blockAt: cote(4), self: at(2, 1), creeper: c, creepers: [c] }), null, 'deux pas vers lui : il en fait autant, on se croise à 2 blocs');
  const loin = at(14, 1); assert.ok(escapeRoute({ blockAt: cote(4), self: at(2, 1), creeper: loin, creepers: [loin] }), 'de plus loin, on a le temps');
});
test('au fond d une poche avec lui sur les talons, ce n est pas une sortie', () => {
  const poche = cave(['############', '#..........#', '############']); const c = { x: 3, y: 10, z: 1.5 };
  assert.strictEqual(escapeRoute({ blockAt: poche, self: at(6, 1), creeper: c, creepers: [c] }), null, 'quatre pas de poche : il gonfle derrière nous, encore à portée');
  const loin = at(2, 1); assert.ok(escapeRoute({ blockAt: cave(COULOIR), self: at(7, 1), creeper: loin, creepers: [loin] }), 'le couloir continue : on court');
});
test('un creeper derrière la roche, qui ne peut pas venir, ne ferme pas la sortie', () => {
  const b = cave(['####################', '#..................#', '####################', '####################', '########....########', '####################']);
  const c = at(1, 1), mure = at(10, 4);
  assert.ok(escapeRoute({ blockAt: b, self: at(5, 1), creeper: c, creepers: [c, mure] }));
});
test('déjà allumé et tout près : on ne part que si l on est hors du souffle à temps', () => {
  const c = { ...at(2, 1), litMs: 100 }, tard = { ...at(2, 1), litMs: 900 };
  assert.ok(escapeRoute({ blockAt: cave(COULOIR), self: at(4, 1), creeper: c, creepers: [c] }));
  assert.strictEqual(escapeRoute({ blockAt: cave(COULOIR), self: at(4, 1), creeper: tard, creepers: [tard] }), null);
});
test('keepRoute : un creeper venu en travers du trajet, ou un trajet dont le combat nous a éloignés → on le refait', () => {
  const u = cave(['##############', '#............#', '############.#', '############.#', '############.#', '#............#', '##############']);
  const path = []; for (let x = 3; x <= 12; x++) path.push({ x, y: 10, z: 1 }); for (let z = 2; z <= 5; z++) path.push({ x: 12, y: 10, z }); for (let x = 11; x >= 2; x--) path.push({ x, y: 10, z: 5 });
  const dest = { x: 2, y: 10, z: 5, path }; const o = { blockAt: u, dest, self: at(3, 1), movedLast: 3, at: 0 };
  const coude = at(12, 3); assert.strictEqual(keepRoute({ ...o, creeper: coude, creepers: [coude] }), false, 'il est dans le coude');
  const droit = { x: 16, y: 10, z: 1, path: Array.from({ length: 12 }, (_, i) => ({ x: 5 + i, y: 10, z: 1 })) }; const c = at(1, 1);
  assert.strictEqual(keepRoute({ blockAt: cave(COULOIR), dest: droit, creeper: c, creepers: [c], self: at(6, 1), movedLast: 3, at: 1 }), true, 'il suit derrière : on garde');
  assert.strictEqual(keepRoute({ blockAt: cave(['####################'].concat(Array(9).fill('#..................#'), ['####################'])), dest: droit, creeper: c, creepers: [c], self: at(9, 8), movedLast: Infinity, at: 0 }), false, 'à 7 blocs du trajet');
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

// carteC13/NethBot1, 5,52 : 6 s face à lui, pas un coup. On ne chargeait qu'au même niveau, tout droit.
const { approachPath } = require('./creeperEscape');
const reach3 = (foe) => (n) => Math.hypot(n.x + 0.5 - foe.x, n.y - foe.y, n.z + 0.5 - foe.z) <= 3;
/** Escalier vers +x : la marche k a son sol en y = 9 + k ; 3 de haut. */
const stairs = (n) => (x, y, z) => (z === 0 && x >= 0 && x <= n && y >= 10 + x && y <= 12 + x ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' });
test('approachPath : tout droit, par un coude ou dans un escalier → le chemin jusqu à portée ; déjà à portée → vide', () => {
  const droit = approachPath({ blockAt: cave(['####################', '#..................#', '####################']), self: at(5, 1), hits: reach3(at(11, 1)) });
  assert.deepStrictEqual([droit.length, droit[droit.length - 1].x], [3, 8]);
  const coude = approachPath({ blockAt: cave(['#######', '#....##', '####.##', '####.##', '#######']), self: at(1, 1), hits: reach3(at(4, 3)) });
  assert.ok(coude && coude.length >= 1);
  const up = approachPath({ blockAt: stairs(12), self: { x: 2.5, y: 12, z: 0.5 }, hits: reach3({ x: 7.5, y: 17, z: 0.5 }) });
  assert.deepStrictEqual(up.map((c) => c.y - c.x), up.map(() => 10), 'une marche à la fois');
  assert.ok(approachPath({ blockAt: stairs(12), self: { x: 9.5, y: 19, z: 0.5 }, hits: reach3({ x: 4.5, y: 14, z: 0.5 }) }), 'et en descendant');
  assert.deepStrictEqual(approachPath({ blockAt: stairs(12), self: { x: 2.5, y: 12, z: 0.5 }, hits: () => true }), []);
});
test('approachPath : perché sur un rebord, au fond d une fosse ou derrière la roche → null (jamais on ne saute dans le trou)', () => {
  const perche = (x, y, z) => (y < (x >= 6 ? 13 : 10) || y > 16 || z < 0 || z > 2 || x < 0 || x > 12 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  assert.strictEqual(approachPath({ blockAt: perche, self: { x: 2.5, y: 10, z: 1.5 }, hits: reach3({ x: 8.5, y: 13, z: 1.5 }) }), null);
  assert.strictEqual(approachPath({ blockAt: perche, self: { x: 10.5, y: 13, z: 1.5 }, hits: reach3({ x: 3.5, y: 10, z: 1.5 }) }), null);
  assert.ok(approachPath({ blockAt: perche, self: { x: 10.5, y: 13, z: 1.5 }, hits: reach3({ x: 3.5, y: 10, z: 1.5 }), drop: 3 }), 'lui, il saute du rebord');
  assert.strictEqual(approachPath({ blockAt: cave(['######', '#..#.#', '######']), self: at(1, 1), hits: reach3(at(8, 1)) }), null);
  assert.strictEqual(approachPath({ blockAt: () => null, self: at(5, 1), hits: () => false }), null);
  assert.strictEqual(approachPath({}), null);
});

// Main rendue près d'un creeper vivant : le trajet suivant repassait devant lui (81 fois sur 159, une nouvelle fuite dans les 10 s).
const { installFoeZone } = require('./creeperEscape');
test('installFoeZone : le trajet suivant contourne le creeper à 7 blocs, sans jamais devenir impossible ; idempotent, muet sans creeper', () => {
  const moves = { exclusionAreasStep: [], exclusionAreasBreak: [] }; let foes = null;
  assert.ok(installFoeZone(moves, () => foes) && installFoeZone(moves, () => foes));
  assert.deepStrictEqual([moves.exclusionAreasStep.length, moves.exclusionAreasBreak.length], [1, 1]);
  const [step] = moves.exclusionAreasStep; const [dig] = moves.exclusionAreasBreak;
  const block = (x, y = 10) => ({ position: { x, y, z: 0 } });
  assert.strictEqual(step(block(1)), 0);
  foes = [{ x: 0.5, y: 10, z: 0.5 }];
  const c = [1, 3, 5, 6, 8].map((x) => step(block(x)));
  assert.ok(c[0] === c[1] && c[1] > c[2] && c[2] === c[3] && c[3] > 0 && c[4] === 0, c.join());
  assert.ok(c[0] <= 40, 'cher, jamais interdit (> 100)');
  assert.strictEqual(step(block(1, 18)), 0, 'l étage du dessus ne compte pas');
  assert.ok(dig(block(2)) > 0 && dig(block(9)) === 0, 'on ne rouvre pas le mur');
  assert.strictEqual(installFoeZone(null, () => foes), false);
});
