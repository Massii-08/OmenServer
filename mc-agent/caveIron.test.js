'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('./caveIron');

const ore = (x, y, z, o = {}) => Object.assign({ material: 'iron_ore', x, y, z, exposed: true, wet: false, at: 't' }, o);
// Grappe de n minerais alignés tous les 2 blocs à partir de (x,y,z).
const wall = (x, y, z, n, o = {}) => Array.from({ length: n }, (_, i) => ore(x + 2 * i, y, z, o));
const FROM = { x: 0, y: 64, z: 0 };

test('exposedIronOres : fer exposé seulement (deepslate compris), dédupliqué, wet conservé', () => {
  const r = C.exposedIronOres([
    ore(1, 2, 3), ore(1, 2, 3), ore(4, 5, 6, { material: 'deepslate_iron_ore', wet: true }),
    ore(7, 8, 9, { exposed: false }), ore(7, 8, 9, { material: 'coal_ore' }), { material: 'iron_ore', x: 'a' }, null,
    ore(9, 9, 9, { exposed: undefined }),
  ]);
  assert.deepStrictEqual(r.map((o) => [o.x, o.wet]), [[1, false], [4, true]]);
});

test('clusterOres : chaînage transitif à ≤ 6 blocs, séparation au-delà', () => {
  const g = C.clusterOres([{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }]);
  const sizes = g.map((a) => a.length).sort();
  assert.deepStrictEqual(sizes, [1, 3]);
  // 3D : 4,4,4 → 6.93 > 6 → séparés
  assert.strictEqual(C.clusterOres([{ x: 0, y: 0, z: 0 }, { x: 4, y: 4, z: 4 }]).length, 2);
  assert.deepStrictEqual(C.clusterOres([]), []);
});

test('pickIronCave : une grappe de 3 est choisie, un minerai isolé jamais', () => {
  assert.strictEqual(C.pickIronCave([ore(10, 40, 10), ore(60, 40, 60)], FROM), null);
  const c = C.pickIronCave(wall(20, 40, 0, 3), FROM);
  assert.ok(c);
  assert.strictEqual(c.count, 3);
  assert.strictEqual(c.key, C.caveKey({ x: c.x, y: c.y, z: c.z }));
  assert.ok(c.key.startsWith('cave:'));
  assert.strictEqual(c.ores.length, 3);
});

test('pickIronCave : rentabilité = minerais / (distance + profondeur)', () => {
  const near3 = wall(30, 60, 0, 3);           // ~33 blocs, peu profond
  const far10 = wall(60, 60, 0, 10);           // ~69 blocs, 10 minerais : 10/74 ≈ 0.135 > 3/38 ≈ 0.079
  const c = C.pickIronCave([...near3, ...far10], FROM);
  assert.strictEqual(c.count, 10);
  const tooFar = wall(160, 60, 0, 10);         // 10/174 ≈ 0.057 < 0.079 → la petite proche gagne
  assert.strictEqual(C.pickIronCave([...near3, ...tooFar], FROM).count, 3);
  // recalcul explicite pour verrouiller la formule
  const r = C.rankIronCaves([...near3, ...far10], FROM);
  for (const x of r) {
    const d = Math.hypot(x.x - FROM.x, x.y - FROM.y, x.z - FROM.z);
    assert.ok(Math.abs(x.score - x.count / (d + Math.max(0, FROM.y - x.y) + 1)) < 1e-9);
  }
  assert.ok(r[0].score >= r[1].score);
});

test('pickIronCave : la profondeur pénalise (même distance, grappe en dessous moins rentable)', () => {
  const above = wall(0, 64, 40, 3);            // même altitude
  const below = wall(0, 24, 0, 3);             // 40 blocs plus bas
  const c = C.pickIronCave([...above, ...below], FROM);
  assert.strictEqual(c.y, 64);
});

test('pickIronCave : > 80 blocs exclu', () => {
  assert.strictEqual(C.pickIronCave(wall(100, 64, 0, 5), FROM), null);
  assert.ok(C.pickIronCave(wall(70, 64, 0, 3), FROM));
  assert.strictEqual(C.pickIronCave(wall(100, 64, 0, 5), FROM, { maxDist: 50 }), null);
});

test('pickIronCave : grappe claimée par un coéquipier exclue → la suivante', () => {
  const a = wall(20, 64, 0, 4), b = wall(-80, 64, 0, 3);
  const first = C.pickIronCave([...a, ...b], FROM);
  const second = C.pickIronCave([...a, ...b], FROM, { isClaimed: (k) => k === first.key });
  assert.notStrictEqual(second.key, first.key);
  assert.strictEqual(C.pickIronCave([...a], FROM, { isClaimed: () => true }), null);
  // un isClaimed qui jette ne casse rien
  assert.ok(C.pickIronCave([...a], FROM, { isClaimed: () => { throw new Error('x'); } }));
});

test('pickIronCave : échec < 30 min exclu, au-delà la grappe revient', () => {
  const now = 10_000_000;
  const a = wall(20, 64, 0, 4);
  const c = C.pickIronCave(a, FROM, { now });
  const fails = C.caveFailsAdd([], c, 'unreachable', now - 60_000);
  assert.strictEqual(C.pickIronCave(a, FROM, { now, fails }), null);
  const old = C.caveFailsAdd([], c, 'unreachable', now - C.CAVE_FAIL_TTL_MS - 1);
  assert.ok(C.pickIronCave(a, FROM, { now, fails: old }));
  // le centre a bougé de quelques blocs (une partie minée) : c'est toujours la même grotte
  const shifted = wall(24, 64, 0, 3);
  assert.strictEqual(C.pickIronCave(shifted, FROM, { now, fails }), null);
});

test('pickIronCave : grotte noyée (≥ 1/3 wet) exclue, wet jamais compté ni visité', () => {
  const g = [...wall(20, 64, 0, 3), ore(21, 64, 1, { wet: true }), ore(23, 64, 1, { wet: true })];
  assert.strictEqual(C.pickIronCave(g, FROM), null);                   // 2/5 wet
  const g2 = [...wall(20, 64, 0, 4), ore(21, 64, 1, { wet: true })];   // 1/5
  const c = C.pickIronCave(g2, FROM);
  assert.strictEqual(c.count, 4);
  assert.ok(c.ores.every((o) => !o.wet));
  // 2 secs + 1 wet : pas assez de secs
  assert.strictEqual(C.pickIronCave([...wall(20, 64, 0, 2), ore(22, 64, 2, { wet: true })], FROM), null);
});

test('pickIronCave : hors confinement exclu', () => {
  const a = wall(70, 64, 0, 5);
  assert.ok(C.pickIronCave(a, FROM));
  assert.strictEqual(C.pickIronCave(a, FROM, { confine: { x: 0, z: 0, radius: 60 } }), null);
  assert.ok(C.pickIronCave(a, FROM, { confine: { x: 70, z: 0, radius: 60 } }));
});

test('pickIronCave : entrées absurdes → null, jamais de throw', () => {
  assert.strictEqual(C.pickIronCave(null, FROM), null);
  assert.strictEqual(C.pickIronCave(wall(20, 64, 0, 3), null), null);
  assert.strictEqual(C.pickIronCave('x', { x: NaN }), null);
});

test('orderOres : plus proche voisin depuis le bot', () => {
  const r = C.orderOres([{ x: 10, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], { x: 0, y: 0, z: 0 });
  assert.deepStrictEqual(r.map((o) => o.x), [2, 6, 10]);
});

test('caveFailsPrune/Add : TTL, futur rejeté, plafond', () => {
  const now = 50_000_000;
  let f = [];
  for (let i = 0; i < 60; i++) f = C.caveFailsAdd(f, { x: i * 100, y: 0, z: 0 }, 'x', now);
  assert.strictEqual(f.length, C.CAVE_FAILS_CAP);
  assert.strictEqual(f[f.length - 1].x, 5900);                         // les plus récents gardés
  const mixed = [{ x: 0, y: 0, z: 0, at: now + 1000 }, { x: 0, y: 0, z: 0, at: now - 10 }, { bad: 1 }, null];
  assert.strictEqual(C.caveFailsPrune(mixed, now).length, 1);
  assert.deepStrictEqual(C.caveFailsAdd(null, null, 'x', now), []);
});

test('caveKey : cellule 16³ du centre', () => {
  assert.strictEqual(C.caveKey({ x: 17, y: -3, z: 31 }), 'cave:1,-1,1');
});

test('disjoncteur unreachable : 2 échecs → cible, 3 → null, repos écoulé → cible, autre motif ignoré', () => {
  const now = 50_000_000;
  const far = (x) => ({ x, y: 64, z: 0, key: 'k' + x });
  const mk = (whys, ages) => whys.reduce((f, w, i) => C.caveFailsAdd(f, far(500 + i * 50), w, now - ages[i]), []);
  const target = wall(20, 64, 0, 4);
  const MIN = 60_000;
  assert.ok(C.pickIronCave(target, FROM, { now, fails: mk(['unreachable', 'unreachable'], [3 * MIN, 2 * MIN]) }));
  const three = mk(['unreachable', 'unreachable', 'unreachable'], [5 * MIN, 3 * MIN, MIN]);
  assert.strictEqual(C.pickIronCave(target, FROM, { now, fails: three }), null);
  assert.ok(C.caveCooldownUntil(three, now) > now);
  // 3e échec il y a > 20 min (mais < 30 min, TTL) : repos fini
  const old = mk(['unreachable', 'unreachable', 'unreachable'], [28 * MIN, 26 * MIN, 24 * MIN]);
  assert.ok(C.pickIronCave(target, FROM, { now, fails: old }));
  // autres motifs ne comptent pas
  assert.ok(C.pickIronCave(target, FROM, { now, fails: mk(['unreachable', 'timeout', 'unreachable'], [5 * MIN, 3 * MIN, MIN]) }));
  // 3 échecs étalés sur plus de 15 min ne déclenchent pas
  assert.ok(C.pickIronCave(target, FROM, { now, fails: mk(['unreachable', 'unreachable', 'unreachable'], [25 * MIN, 12 * MIN, MIN]) }));
  assert.strictEqual(C.CAVE_MAX_DIST, 80);
});

// ── ACCÈS PLAUSIBLE + ESCALADE (21/10, mesure 3 h : 25 `unreachable` sur 32 cibles, 11 à > 24 blocs
// en vertical du bot ; mêmes grappes reprises toutes les 30 min — (79,11,-44) ×4).
test('grappe PROFONDE ciblable sans entrée de grotte connue (22/10 : l\'escalier dirigé y mène)', () => {
  const deep = wall(20, 30, 0, 4);                       // 34 blocs sous le bot (y 64)
  assert.ok(C.pickIronCave(deep, FROM), 'plus de filtre « accès plausible »');
  assert.ok(C.pickIronCave(wall(20, 90, 0, 4), FROM), 'au-dessus : idem');
  // la profondeur reste payée : à nombre égal, la grappe la moins profonde passe devant
  const both = wall(20, 30, 0, 4).concat(wall(-20, 60, 0, 4));
  assert.strictEqual(C.pickIronCave(both, FROM).y, 60);
  // une grappe noyée reste exclue
  const wet = wall(20, 30, 0, 4).map((o, i) => (i < 2 ? Object.assign({}, o, { wet: true }) : o));
  assert.strictEqual(C.pickIronCave(wet, FROM), null);
});

test('stairPlan : départ `drop` blocs avant la grappe sur l\'axe principal, cap tourné vers elle', () => {
  const pl = C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 50, y: 20, z: 10 });
  assert.deepStrictEqual(pl.dir, { dx: 1, dz: 0 });
  assert.strictEqual(pl.drop, 50);
  assert.deepStrictEqual(pl.start, { x: 0, z: 10 });
  assert.strictEqual(pl.targetY, 20);
  const pz = C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 3, y: 40, z: -60 });
  assert.deepStrictEqual(pz.dir, { dx: 0, dz: -1 });
  assert.deepStrictEqual(pz.start, { x: 3, z: -30 });
  assert.strictEqual(C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 10, y: 67, z: 0 }), null, 'à ≤ 4 blocs : pas d\'escalier');
  assert.strictEqual(C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 10, y: 90, z: 0 }), null, 'au-dessus : pas d\'escalier');
  assert.strictEqual(C.stairPlan(null, { x: 0, y: 0, z: 0 }), null);
});

// 23/12 : l'escalier gardait son cap de départ et sortait une douzaine de blocs à côté de la grappe dans 8 descentes sur 13
// (carteB11/NethBot3 15,33 : 54 blocs restants pour 24 possibles), finies au pathfinder à 3 s le bloc.
test('stairDir : une marche par bloc de dénivelé, l\'escalier finit sur la grappe quel que soit le départ, sans demi-tour', () => {
  const t = { x: 0, y: 20, z: 0 };
  for (let dx = -14; dx <= 14; dx++) for (let dz = -14; dz <= 14; dz++) for (const drop of [5, 9, 16, 30, 41]) {
    const p = { x: dx, y: 20 + drop, z: dz };
    const flat = Math.abs(dx) + Math.abs(dz);
    let dir = C.stairPlan(p, t).dir;
    while (p.y > t.y) {
      const next = C.stairDir(p, t, dir);
      assert.strictEqual(Math.abs(next.dx) + Math.abs(next.dz), 1);
      assert.ok(next.dx * dir.dx + next.dz * dir.dz >= 0, `demi-tour en ${JSON.stringify(p)}`);
      dir = next; p.x += dir.dx; p.z += dir.dz; p.y--;
    }
    const left = Math.abs(p.x) + Math.abs(p.z);
    assert.ok(left <= Math.max(3, flat - drop), `départ ${dx},${dz} dénivelé ${drop} : ${left} blocs à côté`);
  }
});

test('stairDir : poussé de côté par l\'eau ou le vide, il revient vers la grappe ; sans position, il garde son cap', () => {
  const t = { x: 30, y: 10, z: 0 };
  const east = { dx: 1, dz: 0 }, south = { dx: 0, dz: 1 };
  assert.deepStrictEqual(C.stairDir({ x: 10, y: 30, z: 4 }, t, south), east, 'le détour passé, il reprend l\'axe le plus long');
  assert.deepStrictEqual(C.stairDir({ x: 30, y: 14, z: 4 }, t, east), { dx: 0, dz: -1 }, 'à l\'aplomb sur un axe : l\'autre');
  assert.deepStrictEqual(C.stairDir(null, t, south), south);
  assert.strictEqual(C.stairDir(null, t), null);
});

test('stairPlan : `flat` = ce qui resterait à plat sans marcher d\'abord vers le départ', () => {
  assert.strictEqual(C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 50, y: 20, z: 10 }).flat, 10);
  assert.strictEqual(C.stairPlan({ x: 0, y: 70, z: 0 }, { x: 6, y: 33, z: 25 }).flat, 0, '37 de dénivelé pour 31 à plat : rien');
});

test('portée : 80 à plat ET 80 de dénivelé (pas 80 en 3D — le fer profond sous la surface restait hors de portée)', () => {
  assert.ok(C.pickIronCave(wall(60, -6, 0, 4), FROM), '63 à plat, 70 de dénivelé (3D ≈ 95) : ciblable');
  assert.strictEqual(C.pickIronCave(wall(84, 60, 0, 4), FROM), null, '> 80 à plat');
  assert.strictEqual(C.pickIronCave(wall(10, -20, 0, 4), FROM), null, '84 de dénivelé');
  assert.strictEqual(C.CAVE_MAX_DROP, 80);
});

test('stairArrived / stairOvershot : couche ± 1 ou ≤ 4 blocs ; plus bas que la couche = dépassé', () => {
  const t = { x: 150, y: 32, z: -135 };
  assert.strictEqual(C.stairArrived({ x: 130, y: 33, z: -135 }, t), true, 'couche + 1, même loin à plat');
  assert.strictEqual(C.stairArrived({ x: 130, y: 31.2, z: -135 }, t), true);
  assert.strictEqual(C.stairArrived({ x: 150.5, y: 35, z: -134.5 }, t), true, '3 blocs au-dessus, à l\'aplomb');
  assert.strictEqual(C.stairArrived({ x: 130, y: 40, z: -135 }, t), false);
  assert.strictEqual(C.stairArrived({ x: 130, y: 15, z: -135 }, t), false, '17 blocs trop bas : PAS arrivé');
  assert.strictEqual(C.stairOvershot({ x: 130, y: 15, z: -135 }, t), true);
  assert.strictEqual(C.stairOvershot({ x: 130, y: 31, z: -135 }, t), false);
  assert.strictEqual(C.stairArrived(null, t), false);
});

test('yawOf : inverse exact de descendDiagonal.cardinalFromYaw', () => {
  const { cardinalFromYaw } = require('./skills/descendDiagonal');
  for (const d of [{ dx: 1, dz: 0 }, { dx: -1, dz: 0 }, { dx: 0, dz: 1 }, { dx: 0, dz: -1 }]) {
    assert.deepStrictEqual(cardinalFromYaw(C.yawOf(d)), d);
  }
});

test('caveAccessible : PUR, entrées absurdes → false', () => {
  assert.strictEqual(C.caveAccessible({ x: 0, y: 30, z: 0 }, { x: 0, y: 64, z: 0 }, null), false);
  assert.strictEqual(C.caveAccessible({ x: 0, y: 50, z: 0 }, { x: 0, y: 64, z: 0 }, null), true);
  assert.strictEqual(C.caveAccessible(null, { x: 0, y: 64, z: 0 }, []), false);
});

test('escalade : 2e déclenchement du disjoncteur en 2 h → grottes désactivées 2 h', () => {
  const H = 3600_000, MIN = 60_000;
  const t0 = 100 * H;
  // 1er déclenchement (repos jusqu'à t0+20min)
  let trips = C.caveBreakerNote([], t0 + C.CAVE_COOLDOWN_MS, t0);
  assert.strictEqual(trips.length, 1);
  assert.strictEqual(C.caveDisabledUntil(trips, t0), 0, 'un seul déclenchement : repos simple');
  // le même repos revu à chaque pas du planner : pas un nouveau déclenchement
  trips = C.caveBreakerNote(trips, t0 + C.CAVE_COOLDOWN_MS, t0 + 5 * MIN);
  trips = C.caveBreakerNote(trips, t0 + C.CAVE_COOLDOWN_MS + 3 * MIN, t0 + 6 * MIN);   // until prolongé = même repos
  assert.strictEqual(trips.length, 1);
  // 2e déclenchement 1 h plus tard → désactivé 2 h à compter de lui
  const t1 = t0 + H;
  trips = C.caveBreakerNote(trips, t1 + C.CAVE_COOLDOWN_MS, t1);
  assert.strictEqual(trips.length, 2);
  assert.strictEqual(C.caveDisabledUntil(trips, t1), t1 + C.CAVE_DISABLE_MS);
  assert.ok(C.caveDisabledUntil(trips, t1 + C.CAVE_DISABLE_MS - 1) > 0);
  assert.strictEqual(C.caveDisabledUntil(trips, t1 + C.CAVE_DISABLE_MS + 1), 0, 'au bout de 2 h : retour');
  // deux déclenchements espacés de plus de 2 h : pas d'escalade
  let far = C.caveBreakerNote([], t0 + C.CAVE_COOLDOWN_MS, t0);
  far = C.caveBreakerNote(far, t0 + 3 * H + C.CAVE_COOLDOWN_MS, t0 + 3 * H);
  assert.strictEqual(C.caveDisabledUntil(far, t0 + 3 * H), 0);
  // entrées absurdes / futur
  assert.deepStrictEqual(C.caveBreakerNote(null, 0, t0), []);
  assert.strictEqual(C.caveDisabledUntil([{ at: t0 + H, until: 0 }, { at: 'x' }], t0), 0);
});

// ─── PV : NE PAS ENTRER EN GROTTE BLESSÉ (chrono 22/10 12:10-14:36) ──────────────────────────────
// 12 morts de mineurs pendant `iron_cave` (contre 5 en branch-mine pour plus de temps passé) ; 4
// d'entre elles avaient lancé l'escalier vers la grappe à ≤ 6 PV (NethBot3 13:47 à 4,95, NethBot1
// 13:25 à 5,8, 14:11 à ~5, 12:29 PENDANT une fuite à 5,8). Blessé, on mine en galerie.
test('caveHpOk : grotte seulement à ≥ 12 PV ; PV inconnus → on ne bloque pas', () => {
  assert.strictEqual(C.CAVE_MIN_HP, 12);
  assert.strictEqual(C.caveHpOk(20), true);
  assert.strictEqual(C.caveHpOk(12), true);
  assert.strictEqual(C.caveHpOk(11.9), false);
  assert.strictEqual(C.caveHpOk(4.95), false);
  assert.strictEqual(C.caveHpOk(0), false);
  assert.strictEqual(C.caveHpOk(undefined), true);
  assert.strictEqual(C.caveHpOk(null), true);
  assert.strictEqual(C.caveHpOk(NaN), true);
});

// 23/12 : 25 minutes de galerie de donneurs entre 8 et 12 PV, du fer visible à côté. Quatre pièces de fer arrêtent la moitié d'un coup.
test('caveHpOk : à 4 pièces portées, 8 PV suffisent ; à 3 pièces, toujours 12', () => {
  assert.strictEqual(C.caveHpOk(8, 4), true);
  assert.strictEqual(C.caveHpOk(7.9, 4), false);
  assert.strictEqual(C.caveHpOk(11.9, 3), false);
  assert.strictEqual(C.caveHpOk(12, 0), true);
});

// ── BUDGET DE GROTTES (23/10, chrono NethBot2 : 25 iron_cave, 20 ratés, 1 seul fer en 77 min) ──
const MIN = 60000;
const T = 10_000_000;

// carteC9/NethBot2, 23/12 : (39, 9, 79) coupée à 26.4 et 29.0, (51, -20, 62) à 26.9, toutes en route → 12 min sans grotte pour
// trois trajets qui n'avaient touché aucun minerai.
test('caveBudget : trois trajets COUPÉS ne disent rien des grottes, aucune pause', () => {
  let b = null;
  for (const m of [26.4, 26.9, 29]) b = C.caveBudgetRecord(b, { why: 'interrupted', took_s: 20 }, T + m * MIN);
  assert.deepStrictEqual(b.attempts, []);
  assert.strictEqual(C.caveBudgetCheck(b, T + 29 * MIN), null);
  assert.strictEqual(C.caveBudgetCheck(b, T + 60 * MIN), null, 'ni par l\'horloge « sans fer »');
});

test('caveBudgetRecord : ignore cancelled / claimed / no_cave_target, garde le reste avec start et iron', () => {
  let b = C.caveBudgetRecord(null, { why: 'cancelled', took_s: 50 }, T);
  b = C.caveBudgetRecord(b, { why: 'claimed' }, T);
  b = C.caveBudgetRecord(b, { why: 'no_cave_target' }, T);
  assert.strictEqual(b.attempts.length, 0);
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 120, iron: 0 }, T);
  assert.deepStrictEqual(b.attempts, [{ at: T, start: T - 120000, why: 'unreachable', iron: 0 }]);
});

test('caveBudgetCheck : 3 ratés en 15 min (toute raison) → coupure 12 min', () => {
  let b = null;
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 100 }, T);
  b = C.caveBudgetRecord(b, { why: 'stair_missed', took_s: 60 }, T + 4 * MIN);
  assert.strictEqual(C.caveBudgetCheck(b, T + 5 * MIN), null);
  b = C.caveBudgetRecord(b, { why: 'hidden', took_s: 164 }, T + 9 * MIN);
  const v = C.caveBudgetCheck(b, T + 9 * MIN);
  assert.ok(v);
  assert.strictEqual(v.fails, 3);
  assert.strictEqual(v.until, T + 9 * MIN + C.CAVE_BUDGET_OFF_MS);
  assert.strictEqual(C.CAVE_BUDGET_OFF_MS, 12 * MIN);
});

test('caveBudgetCheck : 3 ratés étalés sur plus de 15 min → pas de coupure par les échecs', () => {
  let b = null;
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10, iron: 0 }, T);
  b = C.caveBudgetRecord(b, { why: 'done', took_s: 10, iron: 3 }, T + 1 * MIN);       // du fer : remet l'horloge
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T + 8 * MIN);
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T + 17 * MIN);
  assert.strictEqual(C.caveBudgetCheck(b, T + 17 * MIN), null);
});

test('caveBudgetCheck : un essai qui RAPPORTE du fer ne compte pas comme raté', () => {
  let b = null;
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T);
  b = C.caveBudgetRecord(b, { why: 'done', took_s: 10, iron: 2 }, T + MIN);
  b = C.caveBudgetRecord(b, { why: 'timeout', took_s: 10, iron: 1 }, T + 2 * MIN);   // timeout mais fer obtenu
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T + 3 * MIN);
  assert.strictEqual(C.caveBudgetCheck(b, T + 3 * MIN), null);
});

test('caveBudgetCheck : aucun fer depuis 20 min avec ≥ 2 trajets tentés → coupure (minutesNoIron)', () => {
  let b = null;
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 175 }, T);                 // start = T - 175 s
  b = C.caveBudgetRecord(b, { why: 'done', took_s: 300, iron: 0 }, T + 16 * MIN);   // « fini » sans fer
  assert.strictEqual(C.caveBudgetCheck(b, T + 16 * MIN), null);
  const v = C.caveBudgetCheck(b, T + 18 * MIN);
  assert.ok(v, 'premier départ à T-175 s → 20 min passées à T+18 min');
  assert.ok(v.minutesNoIron >= 20);
  assert.strictEqual(v.fails, 1);
});

test('caveBudgetCheck : un seul trajet sans fer ne suffit pas à couper', () => {
  const b = C.caveBudgetRecord(null, { why: 'unreachable', took_s: 100 }, T);
  assert.strictEqual(C.caveBudgetCheck(b, T + 40 * MIN), null);
});

test('caveBudgetNoteIron : du fer obtenu ailleurs (branch-mine) remet l\'horloge « sans fer » à zéro', () => {
  let b = null;
  b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T);
  b = C.caveBudgetRecord(b, { why: 'hidden', took_s: 10 }, T + 2 * MIN);
  b = C.caveBudgetNoteIron(b, T + 10 * MIN);
  assert.strictEqual(C.caveBudgetCheck(b, T + 25 * MIN), null);
  assert.strictEqual(b.lastIronAt, T + 10 * MIN);
});

test('caveBudgetTrip / caveBudgetUntil : coupure active puis expirée, compteurs remis à zéro', () => {
  let b = null;
  for (let i = 0; i < 3; i++) b = C.caveBudgetRecord(b, { why: 'unreachable', took_s: 10 }, T + i * MIN);
  const v = C.caveBudgetCheck(b, T + 2 * MIN);
  b = C.caveBudgetTrip(b, v);
  assert.strictEqual(C.caveBudgetUntil(b, T + 5 * MIN), v.until);
  assert.strictEqual(b.attempts.length, 0, 'sinon les 3 mêmes échecs re-couperaient dès la fin du repos');
  assert.strictEqual(C.caveBudgetCheck(b, T + 5 * MIN), null, 'pendant la coupure : pas de nouveau verdict');
  assert.strictEqual(C.caveBudgetUntil(b, v.until + 1), 0);
  assert.strictEqual(C.caveBudgetCheck(b, v.until + 1), null);
});

test('caveBudget : état corrompu / futur toléré, élagage à 60 min, plafond', () => {
  assert.strictEqual(C.caveBudgetUntil({ until: 'x' }, T), 0);
  assert.strictEqual(C.caveBudgetUntil({ until: T + 99 * 60 * MIN }, T), 0, 'une coupure absurde (> 12 min) est ignorée');
  let b = { attempts: [null, { at: 'a' }, { at: T + MIN, start: T, why: 'x', iron: 0 }, { at: T - 61 * MIN, start: T - 62 * MIN, why: 'x', iron: 0 }] };
  b = C.caveBudgetPrune(b, T);
  assert.strictEqual(b.attempts.length, 0);
  for (let i = 0; i < 100; i++) b = C.caveBudgetRecord(b, { why: 'x', took_s: 0 }, T + i);
  assert.ok(b.attempts.length <= C.CAVE_BUDGET_CAP);
});

// ── PORTÉE (23/10) : au-delà, le branch-mine local rapporte plus qu'un trajet de 100-175 s ──
test('caveInReach : ≤ 48 blocs 3D, ou ≤ 64 avec ≥ 6 minerais', () => {
  const from = { x: 0, y: 64, z: 0 };
  assert.strictEqual(C.caveInReach({ x: 48, y: 64, z: 0, count: 3 }, from), true);
  assert.strictEqual(C.caveInReach({ x: 49, y: 64, z: 0, count: 5 }, from), false);
  assert.strictEqual(C.caveInReach({ x: 40, y: 30, z: 0, count: 5 }, from), false, '3D : 40 à plat + 34 de dénivelé');
  assert.strictEqual(C.caveInReach({ x: 60, y: 64, z: 0, count: 6 }, from), true);
  assert.strictEqual(C.caveInReach({ x: 65, y: 64, z: 0, count: 9 }, from), false);
  assert.strictEqual(C.caveInReach(null, from), false);
  assert.strictEqual(C.caveInReach({ x: 1, y: 1, z: 1, count: 3 }, null), false);
});

test('pickReachableCave : première grappe à portée du classement, sinon tooFar = la meilleure', () => {
  const from = { x: 0, y: 64, z: 0 };
  const far = { key: 'a', x: 90, y: 64, z: 0, count: 12 };
  const near = { key: 'b', x: 20, y: 64, z: 0, count: 3 };
  assert.deepStrictEqual(C.pickReachableCave([far, near], from), { cave: near, tooFar: far });
  assert.deepStrictEqual(C.pickReachableCave([near, far], from), { cave: near, tooFar: null });
  assert.deepStrictEqual(C.pickReachableCave([far], from), { cave: null, tooFar: far });
  assert.deepStrictEqual(C.pickReachableCave([], from), { cave: null, tooFar: null });
});

// ── FER VISIBLE AUTOUR DU BOT (24/10, chaînes d'équipe + mineur à -54) ──
test('ironCaveObjectiveOk : chaînes armure ET chaînes d\'équipe (mapper_armor, iron_help) ; force pour le reste', () => {
  for (const o of ['iron_armor', 'diamond_armor', 'mapper_armor', 'iron_help']) assert.strictEqual(C.ironCaveObjectiveOk(o), true, o);
  for (const o of ['diamond', 'lumberjack', 'mapper', undefined]) assert.strictEqual(C.ironCaveObjectiveOk(o), false, String(o));
  assert.strictEqual(C.ironCaveObjectiveOk('diamond', { force: true }), true);
});

test('liveIronOres : scan → forme mémoire (exposed:true, wet), fer seulement, dédoublonné', () => {
  const out = C.liveIronOres([
    { material: 'deepslate_iron_ore', x: 1.2, y: -54, z: 3 },
    { material: 'deepslate_iron_ore', x: 1, y: -54, z: 3 },
    { material: 'deepslate_diamond_ore', x: 5, y: -54, z: 3 },
    null, { material: 'iron_ore', x: 'a', y: 0, z: 0 },
    { material: 'iron_ore', x: 9, y: -50, z: 9 },
  ], (o) => o.x === 9);
  assert.deepStrictEqual(out, [
    { material: 'deepslate_iron_ore', x: 1, y: -54, z: 3, exposed: true, wet: false },
    { material: 'iron_ore', x: 9, y: -50, z: 9, exposed: true, wet: true },
  ]);
  assert.deepStrictEqual(C.liveIronOres(null), []);
  // isWet qui lève → considéré sec (on ne jette pas un minerai sur une erreur de lecture)
  assert.strictEqual(C.liveIronOres([{ material: 'iron_ore', x: 0, y: 0, z: 0 }], () => { throw new Error('x'); })[0].wet, false);
});

test('pickLiveIronCave : 1-2 minerais vus PRÈS (≤ 24) suffisent ; au-delà il faut une grappe ; ≤ 64 blocs 3D', () => {
  const from = { x: 0, y: -54, z: 0 };
  const L = (x, y, z, wet = false) => ({ material: 'deepslate_iron_ore', x, y, z, exposed: true, wet });
  const near1 = C.pickLiveIronCave([L(10, -54, 0)], from, { now: T });
  assert.ok(near1 && near1.count === 1 && near1.src === 'live', 'un minerai visible à 10 blocs');
  assert.strictEqual(C.pickLiveIronCave([L(40, -54, 0)], from, { now: T }), null, 'isolé à 40 blocs : pas le détour');
  const g = C.pickLiveIronCave([L(40, -54, 0), L(42, -54, 0), L(44, -53, 1)], from, { now: T });
  assert.ok(g && g.count === 3, 'une grappe à 42 blocs');
  assert.strictEqual(C.pickLiveIronCave([L(70, -54, 0), L(71, -54, 0), L(72, -54, 0)], from, { now: T }), null, '> 64 blocs');
  assert.strictEqual(C.pickLiveIronCave([L(5, -54, 0, true)], from, { now: T }), null, 'noyé');
  // un essai raté récent écarte la grappe (même mémo que la carte)
  const fails = [{ x: 10, y: -54, z: 0, at: T - 60000, why: 'unreachable' }];
  assert.strictEqual(C.pickLiveIronCave([L(10, -54, 0)], from, { now: T, fails }), null);
  assert.strictEqual(C.pickLiveIronCave([], from), null);
  assert.strictEqual(C.pickLiveIronCave([L(1, 1, 1)], null), null);
});

// 23/12, carteC7/NethBot2 25,87 : tué deux fois dans la grotte, `cave_target (32,-46,74)` choisi depuis le nid même.
test('nid de monstres : une grappe à portée d un nid est écartée (carte et vue), un prédicat qui lève ne casse rien', () => {
  const from = { x: 0, y: -54, z: 0 };
  const L = (x, z) => ({ material: 'deepslate_iron_ore', x, y: -54, z, exposed: true, wet: false });
  const isNest = (c) => Math.hypot(c.x - 12, c.z) <= 24;
  assert.strictEqual(C.pickLiveIronCave([L(10, 0)], from, { now: T, isNest }), null);
  const near = [L(10, 0), L(11, 0), L(12, 0)]; const far = [L(-40, 0), L(-41, 0), L(-42, 0)];
  assert.ok(C.pickIronCave([...near, ...far], from, { now: T, minOres: 1 }).x > 0);
  assert.ok(C.pickIronCave([...near, ...far], from, { now: T, minOres: 1, isNest }).x < 0);
  assert.ok(C.pickLiveIronCave([L(10, 0)], from, { now: T, isNest: () => { throw new Error('x'); } }));
});

test('chooseIronCave : la plus rentable des deux (carte / vue) ; à score égal, celle qu\'on VOIT', () => {
  const map = { key: 'm', score: 0.2, src: 'map' };
  const live = { key: 'l', score: 0.3, src: 'live' };
  assert.strictEqual(C.chooseIronCave(map, live), live);
  assert.strictEqual(C.chooseIronCave({ ...map, score: 0.5 }, live).key, 'm');
  assert.strictEqual(C.chooseIronCave({ ...map, score: 0.3 }, live), live);
  assert.strictEqual(C.chooseIronCave(null, live), live);
  assert.strictEqual(C.chooseIronCave(map, null), map);
  assert.strictEqual(C.chooseIronCave(null, null), null);
});

test('stairGains : un cap qui rapproche, ou n\'importe lequel s\'il reste de la profondeur à revendre', () => {
  const t = { x: 14, y: 4, z: 0 };
  const p = { x: 0, y: 10, z: 0 };
  assert.deepStrictEqual([[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => C.stairGains(p, t, { dx, dz })), [true, false, false, false]);
  assert.strictEqual(C.stairGains({ x: 0, y: 20, z: 0 }, t, { dx: 0, dz: 1 }), true, 'deux marches de trop : autant descendre à côté');
  assert.strictEqual(C.stairGains({ x: 0, y: 19, z: 0 }, t, { dx: 0, dz: 1 }), false);
  assert.strictEqual(C.stairGains(null, t, { dx: 0, dz: 1 }), true, 'position inconnue : aucun avis');
});

test('grappe tenue par des monstres : 10 min de côté et non 30, partagée une fois, sans écho', () => {
  const now = 1_800_000_000_000, MIN = 60_000;
  const held = C.caveFailsAdd([], { x: 39, y: 9, z: 79 }, 'interrupted', now);
  const other = C.caveFailsAdd(held, { x: 0, y: 40, z: 0 }, 'unreachable', now);
  assert.strictEqual(C.caveFailsPrune(other, now + 9 * MIN).length, 2);
  assert.deepStrictEqual(C.caveFailsPrune(other, now + 11 * MIN).map((f) => f.why), ['unreachable']);
  assert.deepStrictEqual(C.caveCuts(other, now + MIN), [{ x: 39, y: 9, z: 79, at: now }], 'un échec de terrain reste à moi');
  const got = C.caveCutsMerge([], C.caveCuts(other, now + MIN), 'NethBot2', now + MIN);
  assert.strictEqual(got.fresh, 1);
  assert.strictEqual(C.caveCutsMerge(got.fails, C.caveCuts(other, now + 2 * MIN), 'NethBot2', now + 2 * MIN).fresh, 0);
  assert.deepStrictEqual(C.caveCuts(got.fails, now + 2 * MIN), [], 'ce qu on m a dit n est pas redit');
  assert.strictEqual(C.caveCutsMerge([], [{ x: 1 }, null, { x: 1, y: 2, z: 3, at: now + 5 * MIN }], 'NethBot2', now).fresh, 0);
  const ores = [0, 2, 4].map((i) => ({ material: 'iron_ore', x: 38 + i, y: 9, z: 79, exposed: true }));
  const from = { x: 40, y: 12, z: 60 };
  assert.strictEqual(C.rankIronCaves(ores, from, { now: now + MIN }).length, 1);
  assert.strictEqual(C.rankIronCaves(ores, from, { now: now + MIN, fails: got.fails }).length, 0);
  assert.strictEqual(C.rankIronCaves(ores, from, { now: now + 11 * MIN, fails: got.fails }).length, 1);
});

test('liveIronCaves : toutes les grappes à viser, la plus rentable d abord ; pickLiveIronCave en est la première', () => {
  const from = { x: 0, y: 20, z: 0 };
  const L = (x, n) => Array.from({ length: n }, (_, i) => ({ material: 'iron_ore', x: x + i, y: 20, z: 0, exposed: true, wet: false }));
  const all = [...L(12, 3), ...L(-30, 5), ...L(50, 1)];
  const r = C.liveIronCaves(all, from, { now: 1 });
  assert.deepStrictEqual(r.map((c) => c.count), [3, 5], 'le minerai seul à 50 blocs n en est pas');
  assert.deepStrictEqual(C.pickLiveIronCave(all, from, { now: 1 }), r[0]);
  assert.ok(r.every((c) => c.src === 'live'));
  assert.deepStrictEqual(C.liveIronCaves(all, null), []);
});
