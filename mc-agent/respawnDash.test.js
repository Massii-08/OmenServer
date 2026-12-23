'use strict';
// Mort en chaîne à la réapparition (carteC12/NethBot2, 12,53 à 13,75 : huit morts en 70 s, un seul zombie à 0,7-2,1 blocs).
const test = require('node:test');
const assert = require('node:assert');
const dash = require('./respawnDash');
const { OPEN, FLOOR, WALL, WATER, LAVA, UNKNOWN } = dash.KIND;

/**
 * Terrain vu de dessus (z = ligne, x = colonne) : chiffre = altitude du sol (pieds à 10 + n), '#' mur de 4, '~' eau, 'L' lave,
 * 'o' gouffre, '|' clôture. Hors carte : `out` (inconnu par défaut).
 */
function land(rows, out = UNKNOWN) {
  return (x, y, z) => {
    const c = (rows[z] || '')[x];
    if (c === undefined) return out;
    const top = c === '#' ? 14 : /\d/.test(c) ? 10 + Number(c) : 10;
    if (c === 'o') return OPEN;
    if (c === '~') return y < 10 ? (y < 8 ? FLOOR : WATER) : OPEN;
    if (c === 'L') return y < 10 ? LAVA : OPEN;
    if (c === '|' && y === 10) return WALL;
    return y < top ? FLOOR : OPEN;
  };
}
const field = (w, h, ch = '0') => Array.from({ length: h }, () => ch.repeat(w));
const at = (x, z, y = 10) => ({ x: x + 0.5, y, z: z + 0.5 });
const zombie = (x, z, y = 10) => Object.assign(at(x, z, y), { pace: dash.paceOf({ name: 'zombie' }) });
const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const put = (rows, x, z, s) => { rows[z] = rows[z].slice(0, x) + s + rows[z].slice(x + s.length); };

test('terrain ouvert : dos au zombie, au moins 20 blocs', () => {
  const self = at(40, 40);
  const r = dash.dashRoute({ kindAt: land(field(81, 81)), self, threats: [zombie(41, 40)] });
  assert.ok(r, 'une direction');
  assert.ok(far(r, self) >= 20, 'dist ' + far(r, self));
  assert.ok(r.x < 40, 'à l opposé du zombie (est) : ' + JSON.stringify({ x: r.x, z: r.z }));
  for (const c of r.path) assert.ok(far(at(c.x, c.z), at(41, 40)) >= 1, 'le chemin ne passe pas par lui');
});

test('un mur dans le dos : on le contourne, jamais de case dans le mur', () => {
  const rows = field(81, 81);
  for (let z = 34; z <= 46; z++) put(rows, 37, z, '#');
  const self = at(40, 40);
  const r = dash.dashRoute({ kindAt: land(rows), self, threats: [zombie(42, 40)] });
  assert.ok(r && far(r, self) >= 15, JSON.stringify(r && { x: r.x, z: r.z }));
  assert.ok(r.path.every((c) => !(c.x === 37 && c.z >= 34 && c.z <= 46)));
});

test('eau, lave, gouffre et clôture ne sont pas un chemin', () => {
  for (const ch of ['~', 'L', 'o', '|']) {
    const rows = field(81, 81);
    for (let z = 0; z < 81; z++) if (z < 60) put(rows, 34, z, ch);
    const self = at(40, 40);
    const r = dash.dashRoute({ kindAt: land(rows), self, threats: [zombie(42, 40)] });
    assert.ok(r, ch);
    assert.ok(r.path.every((c) => !(c.x === 34 && c.z < 60)), ch + ' traversé');
  }
});

test('marches montées et descendues d un bloc, chute de 3 au plus', () => {
  const steps = '0123456789';
  const rows = Array.from({ length: 5 }, () => '#'.repeat(3) + steps + '9'.repeat(30));
  const r = dash.dashRoute({ kindAt: land(rows, FLOOR), self: at(5, 2, 12), threats: [zombie(3, 2, 10)] });
  assert.ok(r && r.x > 20 && r.y === 19, JSON.stringify(r && { x: r.x, y: r.y }));
  const cliff = Array.from({ length: 5 }, () => '9'.repeat(8) + '0'.repeat(30));
  assert.strictEqual(dash.dashRoute({ kindAt: land(cliff, FLOOR), self: at(5, 2, 19), threats: [zombie(0, 2, 19)] }), null, 'neuf blocs de vide');
});

test('trois zombies : la trouée, pas les bras de l un d eux', () => {
  const self = at(40, 40);
  const threats = [zombie(42, 40), zombie(39, 42), zombie(39, 38)];
  const r = dash.dashRoute({ kindAt: land(field(81, 81)), self, threats });
  assert.ok(r && far(r, self) >= 15);
  for (const t of threats) for (const c of r.path) assert.ok(far(at(c.x, c.z), t) > 1.2, JSON.stringify(c));
});

test('enfermé avec lui : aucune course → null ; monde inconnu ou positions absentes → null, sans lever', () => {
  const rows = field(9, 9, '#');
  for (let z = 3; z <= 5; z++) put(rows, 3, z, '000');
  assert.strictEqual(dash.dashRoute({ kindAt: land(rows, FLOOR), self: at(3, 4), threats: [zombie(5, 4)] }), null);
  assert.strictEqual(dash.dashRoute({ kindAt: () => UNKNOWN, self: at(3, 4), threats: [zombie(5, 4)] }), null);
  assert.strictEqual(dash.dashRoute({}), null);
  assert.strictEqual(dash.dashRoute({ kindAt: () => OPEN, self: { x: NaN, y: 1, z: 1 }, threats: [] }), null);
});

test('un cul-de-sac long ne vaut pas une sortie : on part du côté où le terrain continue', () => {
  const rows = field(81, 81, '#');
  put(rows, 14, 40, '0'.repeat(67));                                  // couloir est-ouest fermé à l'ouest en x=14, ouvert à l'est
  for (let z = 0; z < 81; z++) put(rows, 60, z, '0'.repeat(21));
  const self = at(35, 40);
  // Zombie au nord, dans une niche : les deux sens l'éloignent autant.
  put(rows, 35, 39, '0');
  const r = dash.dashRoute({ kindAt: land(rows, FLOOR), self, threats: [zombie(35, 39)] });
  assert.ok(r && r.x > 50, JSON.stringify(r && { x: r.x, z: r.z }));
});

test('un tireur : à éloignement voisin, la case qu il ne voit pas', () => {
  const rows = field(81, 81);
  for (let z = 20; z <= 38; z++) put(rows, 30, z, '#');               // un mur au nord-ouest : derrière, plus de flèche
  const self = at(33, 40);
  const shooter = Object.assign(at(41, 40), { pace: dash.paceOf({ name: 'skeleton' }), shooter: true });
  const kindAt = land(rows);
  const r = dash.dashRoute({ kindAt, self, threats: [shooter] });
  assert.ok(r, 'une direction');
  assert.ok(far(r, shooter) > 16 || !dash.clearLine(kindAt, shooter, r), 'hors de portée ou hors de vue : ' + JSON.stringify({ x: r.x, z: r.z }));
});

test('le point de départ repousse encore quand le zombie est loin derrière : la 2e jambe continue, elle ne revient pas', () => {
  const from = at(40, 40);
  const r = dash.dashRoute({ kindAt: land(field(121, 81)), self: at(66, 40), from, threats: [] });
  assert.ok(r && r.x > 80, JSON.stringify(r && { x: r.x, z: r.z }));
});

test('ralentisseurs : un bébé zombie court presque aussi vite, une araignée plus vite qu un zombie', () => {
  assert.ok(dash.paceOf({ name: 'zombie' }) < 0.5);
  assert.ok(dash.paceOf({ name: 'zombie', baby: true }) > 0.85);
  assert.ok(dash.paceOf({ name: 'spider' }) > dash.paceOf({ name: 'zombie' }));
  assert.ok(dash.paceOf({ name: 'inconnu' }) >= 0.5);
});

test('déclenchement : un monstre à moins de 12 blocs EN VUE, ou collé même caché ; jamais plus loin', () => {
  const self = at(0, 0);
  const t = (d, seen) => Object.assign(zombie(d, 0), { seen });
  assert.ok(dash.dashDanger({ self, threats: [t(11, true)] }));
  assert.strictEqual(dash.dashDanger({ self, threats: [t(6, false)] }), null, 'derrière la roche');
  assert.ok(dash.dashDanger({ self, threats: [t(2, false)] }), 'collé derrière une porte');
  assert.strictEqual(dash.dashDanger({ self, threats: [t(13, true)] }), null);
  assert.strictEqual(dash.dashDanger({ self, threats: [t(9, true), t(3, true)] }).x, 3.5, 'le plus proche');
  assert.strictEqual(dash.dashDanger({ self, threats: [] }), null);
});

test('un pas de course : on ne s arrête qu à 20 blocs ET sans hostile en vue à 12', () => {
  const d = { t0: 0, from: at(0, 0), dest: { x: 30, y: 10, z: 0 }, legAt: 0, mark: at(0, 0), markAt: 0, stuck: 0, minRun: 20 };
  const step = (o) => dash.dashNext(Object.assign({ now: 3000, dash: d, self: at(12, 0), seenDist: null }, o));
  assert.strictEqual(step({}), 'run', 'douze blocs ne suffisent pas');
  assert.strictEqual(step({ self: at(21, 0) }), 'calm');
  assert.strictEqual(step({ self: at(21, 0), seenDist: 9 }), 'run', 'un hostile en vue à 9');
  assert.strictEqual(step({ self: at(21, 0), seenDist: 15 }), 'run', 'il suit encore : on finit la jambe');
  assert.strictEqual(step({ self: at(21, 0), seenDist: 25 }), 'calm', 'semé');
  assert.strictEqual(step({ self: at(26, 0), seenDist: 15 }), 'calm', 'au bout, et loin de lui');
  assert.strictEqual(step({ self: at(26, 0), seenDist: 9 }), 'leg', 'bientôt arrivé et toujours suivi : on enchaîne');
  assert.strictEqual(step({ self: at(12, 0), dash: Object.assign({}, d, { mark: at(12, 0), markAt: 1900 }) }), 'stuck');
  assert.strictEqual(step({ now: dash.MAX_MS + 1 }), 'timeout');
  assert.strictEqual(step({ self: at(21, 0), dash: Object.assign({}, d, { minRun: 48 }) }), 'run', 'point de réapparition campé : plus loin');
  assert.strictEqual(step({ self: at(12, 0), dash: Object.assign({}, d, { dest: null }) }), 'leg');
});

test('barré : un hostile s est mis devant, entre le bot et sa case', () => {
  const d = { dest: { x: 30, y: 10, z: 0 } };
  assert.strictEqual(dash.dashBarred({ dash: d, self: at(5, 0), threats: [zombie(9, 0)] }), true);
  assert.strictEqual(dash.dashBarred({ dash: d, self: at(5, 0), threats: [zombie(2, 0)] }), false, 'derrière');
  assert.strictEqual(dash.dashBarred({ dash: d, self: at(5, 0), threats: [zombie(9, 8)] }), false, 'sur le côté');
  assert.strictEqual(dash.dashBarred({ dash: d, self: at(5, 0), threats: [zombie(25, 0)] }), false, 'encore loin');
});

test('le trajet de la bibliothèque : ni creuser, ni poser, ni frôler un monstre pendant la course ; rien le reste du temps', () => {
  const moves = { exclusionAreasStep: [], exclusionAreasBreak: [], exclusionAreasPlace: [] };
  let threats = null;
  assert.strictEqual(dash.installDashGuard(moves, () => threats), true);
  const b = (x, z) => ({ position: { x, y: 10, z } });
  const cost = (list, bl) => list.reduce((s, f) => s + f(bl), 0);
  assert.strictEqual(cost(moves.exclusionAreasBreak, b(3, 3)) + cost(moves.exclusionAreasPlace, b(3, 3)) + cost(moves.exclusionAreasStep, b(3, 3)), 0);
  threats = [zombie(4, 3)];
  assert.ok(cost(moves.exclusionAreasBreak, b(9, 9)) >= 100);
  assert.ok(cost(moves.exclusionAreasPlace, b(9, 9)) > 100);
  assert.ok(cost(moves.exclusionAreasStep, b(4, 4)) >= 20);
  assert.strictEqual(cost(moves.exclusionAreasStep, b(12, 3)), 0);
  assert.strictEqual(dash.installDashGuard(moves, () => threats), true);
  assert.strictEqual(moves.exclusionAreasStep.length, 1, 'une seule fois');
  assert.strictEqual(dash.installDashGuard(null, () => null), false);
});

test('lecteur du monde : état de bloc → nature, chunk absent → inconnu', () => {
  const byId = { 0: { name: 'air', boundingBox: 'empty' }, 1: { name: 'stone', boundingBox: 'block' }, 2: { name: 'oak_fence', boundingBox: 'block' },
    3: { name: 'water', boundingBox: 'empty' }, 4: { name: 'lava', boundingBox: 'empty' }, 5: { name: 'short_grass', boundingBox: 'empty' }, 6: { name: 'sweet_berry_bush', boundingBox: 'empty' } };
  const col = { getBlockStateId: (p) => p.x };
  const bot = { registry: { blocksByStateId: byId }, world: { getColumn: (cx) => (cx === 0 ? col : null) } };
  const k = dash.worldKinds(bot);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6].map((x) => k(x, 10, 2)), [OPEN, FLOOR, WALL, WATER, LAVA, OPEN, WALL]);
  assert.strictEqual(k(20, 10, 2), UNKNOWN);
  assert.strictEqual(k(-1, 10, 2), UNKNOWN);
});
