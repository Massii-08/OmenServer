'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { shieldItem, shieldStance, shieldAction, createShooterWatch, arrowMisses, aimBearing, guardSteer } = require('./shieldGuard');

test('bouclier en MAIN SECONDAIRE trouvé (session 744 : items() ne couvre pas le slot 45)', () => {
  const off = { name: 'shield', slot: 45 };
  assert.equal(shieldItem({ offhand: off, items: [{ name: 'stone_sword' }] }), off);
});

test('bouclier dans le sac trouvé ; absent → null', () => {
  const sh = { name: 'shield', slot: 20 };
  assert.equal(shieldItem({ offhand: { name: 'torch' }, items: [{ name: 'dirt' }, sh] }), sh);
  assert.equal(shieldItem({ offhand: null, items: [{ name: 'dirt' }] }), null);
  assert.equal(shieldItem({}), null);
});

test('squelette qui VOIT le bot à 10 blocs → bouclier levé', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 10, los: true }] }), 'up');
});

test('squelette caché (pas de ligne de vue) ou hors de portée → baissé', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 10, los: false }] }), 'down');
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 22, los: true }] }), 'down');
  assert.equal(shieldStance({ hasShield: true, threats: [] }), 'down');
});

test('cible à portée de coup → baissé pour frapper (on ne peut pas frapper bouclier levé)', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 2.5, los: true }], strikeDist: 2.5 }), 'down');
});

test('approche d\'une charge (cible à 6 blocs) → levé pendant l\'approche', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 6, los: true }], strikeDist: 6 }), 'up');
});

test('repas en cours → on ne touche à rien ; sans bouclier → baissé', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 8, los: true }], eating: true }), 'hold');
  assert.equal(shieldStance({ hasShield: false, threats: [{ dist: 8, los: true }] }), 'down');
});

test('plusieurs tireurs : un seul qui voit suffit à lever', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 9, los: false }, { dist: 14, los: true }] }), 'up');
});

test('shieldAction : relève SEULEMENT sur transition (relancer use_item remet le délai de 5 ticks à zéro)', () => {
  assert.equal(shieldAction({ stance: 'up', raised: false }), 'raise');
  assert.equal(shieldAction({ stance: 'up', raised: true }), null);
  assert.equal(shieldAction({ stance: 'down', raised: true }), 'lower');
  assert.equal(shieldAction({ stance: 'down', raised: false }), null);
  assert.equal(shieldAction({ stance: 'hold', raised: true }), null);
});

// ─── AU RYTHME DE L'ARC (23/12) ──────────────────────────────────────────────────────────────────────────────────────
// Mesuré en arène (Paper 1.21.4, Hard) : arc bandé 0,9 à 0,95 s avant la flèche, visible de chez le client, puis 1 s de repos.
const bow = (id, x, drawn, z = 0) => ({ id, name: 'skeleton', position: { x, y: 64, z }, metadata: { 8: drawn ? 1 : 0 } });
const ME = { x: 0, y: 64, z: 0 };
const watch = (sees = () => true) => createShooterWatch({ sees });

test('arc au repos ou à peine bandé : aucune flèche avant le temps de lever le bouclier', () => {
  const w = watch();
  assert.equal(w.scan([bow(1, 8, false)], ME, 1000)[0].due, false);
  assert.equal(w.scan([bow(1, 8, true)], ME, 1050)[0].due, false);
  assert.equal(w.scan([bow(1, 8, true)], ME, 1300)[0].due, false, '0,25 s d arc : il reste 0,65 s');
  assert.equal(w.scan([bow(1, 8, true)], ME, 1500)[0].due, true, '0,45 s d arc : le bouclier met 0,25 s à couvrir');
});

test('la flèche lâchée compte jusqu à son arrivée, puis une seconde libre', () => {
  const w = watch();
  w.scan([bow(1, 10, false)], ME, -50); w.scan([bow(1, 10, true)], ME, 0);
  assert.equal(w.scan([bow(1, 10, true)], ME, 950)[0].due, true);
  assert.equal(w.scan([bow(1, 10, false)], ME, 1000)[0].due, true, 'elle vole');
  assert.equal(w.scan([bow(1, 10, false)], ME, 1400)[0].due, true);
  assert.equal(w.scan([bow(1, 10, false)], ME, 1600)[0].due, false, 'arrivée : on peut frapper ou courir');
});

test('une flèche partie d un arc qu on croyait au repos : on ne se fie plus au rythme', () => {
  const w = watch();
  w.scan([bow(1, 8, false)], ME, 1000);
  w.shot(1, 1050);
  assert.equal(w.scan([bow(1, 8, false)], ME, 9000)[0].due, true);
  const v = watch();
  v.scan([bow(1, 8, true)], ME, 0); v.scan([bow(1, 8, false)], ME, 1000); v.shot(1, 950);
  assert.equal(v.scan([bow(1, 8, false)], ME, 3000)[0].due, false, 'flèche normale');
});

test('un seul raté : ce tireur-là seulement ; deux, sans flèche lue à temps : plus aucun (serveur qui cache les arcs)', () => {
  const two = (t) => [bow(1, 8, false), bow(2, 9, false), bow(3, 10, false)].map((e) => e && t && e);
  const w = watch();
  w.scan(two(1), ME, 1000); w.shot(1, 1050);
  assert.deepEqual(w.scan(two(1), ME, 9000).map((t) => t.due), [true, false, false]);
  w.shot(2, 9050);
  assert.deepEqual(w.scan(two(1), ME, 19000).map((t) => t.due), [true, true, true]);
});

test('un tireur qui apparaît l arc déjà bandé peut lâcher tout de suite', () => {
  assert.equal(watch().scan([bow(1, 8, true)], ME, 5000)[0].due, true);
});

test('lancé en travers du tir, à bonne distance, la flèche tombe derrière : on continue de courir', () => {
  const at = (d, vx, vz) => arrowMisses({ me: ME, foe: { x: 0, y: 64, z: d }, v: { x: vx, z: vz } });
  assert.equal(at(10, 5.6, 0), true, 'sprint en travers');
  assert.equal(at(14, 4.3, 0), true, 'marche en travers, de loin');
  assert.equal(at(10, 0, 5.6), false, 'droit sur lui');
  assert.equal(at(10, 0, -5.6), false, 'droit devant lui, de dos');
  assert.equal(at(5, 5.6, 0), false, 'trop près');
  assert.equal(at(10, 0.9, 0), false, 'au pas du bouclier');
  assert.equal(arrowMisses({ me: ME, foe: { x: 0, y: 64, z: 10 }, v: null }), false);
});

test('fuite (creeper, lave, nage…) : bouclier baissé, on court', () => {
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 8, los: true, due: true }], flight: true }), 'down');
});

test('la vue est relue au plus toutes les 150 ms ; caché l arc bandé, il compte encore 3 s (il tire dès qu il nous revoit)', () => {
  let n = 0, seen = true;
  const w = createShooterWatch({ sees: () => { n++; return seen; } });
  for (let t = 0; t < 1000; t += 50) w.scan([bow(1, 8, true)], ME, t);
  assert.ok(n <= 8, `${n} lectures`);
  seen = false;
  let r = w.scan([bow(1, 8, true)], ME, 1200)[0];
  assert.equal(r.los, false); assert.equal(r.hot, true);
  r = w.scan([bow(1, 8, true)], ME, 4400)[0];
  assert.equal(r.hot, false);
  assert.equal(w.scan([bow(1, 8, false)], ME, 4500)[0].hot, false);
});

test('caché, la flèche déjà partie compte encore (arène : bouclier baissé au moment où l arc se relâchait, à 3,3 blocs)', () => {
  let seen = true;
  const w = createShooterWatch({ sees: () => seen });
  w.scan([bow(1, 4, false)], ME, -50); w.scan([bow(1, 4, true)], ME, 0);
  seen = false;
  w.scan([bow(1, 4, true)], ME, 900);
  const r = w.scan([bow(1, 4, false)], ME, 1000)[0];
  assert.deepEqual([r.los, r.hot, r.due], [false, true, true]);
  const later = w.scan([bow(1, 4, false)], ME, 1400)[0];
  assert.deepEqual([later.hot, later.due], [false, false]);
});

test('hors de portée ou disparu : oublié ; trié du plus proche au plus loin', () => {
  const w = watch();
  assert.deepEqual(w.scan([bow(1, 20, true), bow(2, 12, false), bow(3, 5, false)], ME, 0).map((t) => t.id), [3, 2]);
});

test('une flèche peut arriver : bouclier levé, même au contact, même en mangeant', () => {
  const due = [{ dist: 2.5, los: true, due: true }];
  assert.equal(shieldStance({ hasShield: true, threats: due, strikeDist: 2.5 }), 'up');
  assert.equal(shieldStance({ hasShield: true, threats: due, eating: true }), 'up');
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 9, los: false, hot: true, due: true }] }), 'up', 'arc bandé derrière le coin');
  assert.equal(shieldStance({ hasShield: true, threats: [{ dist: 9, los: false, hot: false, due: true }] }), 'down');
});

test('entre deux flèches : baissé pour frapper ou pour courir, gardé levé à l arrêt', () => {
  const rest = [{ dist: 6, los: true, due: false }];
  assert.equal(shieldStance({ hasShield: true, threats: rest, strikeDist: 3 }), 'down');
  assert.equal(shieldStance({ hasShield: true, threats: rest, moving: true }), 'down');
  assert.equal(shieldStance({ hasShield: true, threats: rest, moving: false }), 'up');
  assert.equal(shieldStance({ hasShield: true, threats: rest, eating: true }), 'hold');
});

const deg = (r) => r * 180 / Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const bearingOf = (x, z) => Math.atan2(-x, -z);
const T = (id, x, z, o = {}) => Object.assign({ id, los: true, due: false, dist: Math.hypot(x, z), e: { position: { x, y: 64, z } } }, o);

test('aimBearing : le tireur ; entre les deux dans un même quart ; sinon celui dont la flèche arrive', () => {
  assert.equal(aimBearing([], ME), null);
  assert.equal(aimBearing([T(1, 9, 0, { los: false })], ME), null);
  assert.ok(Math.abs(wrap(aimBearing([T(1, 9, 0)], ME).yaw - bearingOf(1, 0))) < 1e-9);
  const mid = aimBearing([T(1, 10, -4), T(2, 10, 6)], ME);
  assert.ok(Math.abs(deg(wrap(mid.yaw - bearingOf(1, 0)))) < 8, 'entre les deux');
  const far = [T(1, 6, 0), T(2, -9, 0, { due: true })];
  assert.ok(Math.abs(wrap(aimBearing(far, ME).yaw - bearingOf(-1, 0))) < 1e-9, 'la flèche vient de derrière');
  assert.ok(Math.abs(wrap(aimBearing([T(1, 6, 0), T(2, -9, 0)], ME).yaw - bearingOf(1, 0))) < 1e-9, 'aucune flèche : le plus proche');
});

test('guardSteer : on va où l on allait, le regard à moins de 36° du tireur, du côté où la flèche tape', () => {
  for (let h = -180; h < 180; h += 7) {
    for (let b = -180; b < 180; b += 13) {
      const heading = h * Math.PI / 180, bearing = b * Math.PI / 180;
      const s = guardSteer({ heading, bearing });
      const k = Math.atan2((s.left ? 1 : 0) - (s.right ? 1 : 0), (s.forward ? 1 : 0) - (s.back ? 1 : 0));
      assert.ok(Math.abs(wrap(s.yaw + k - heading)) < 1e-6, `cap ${h} tireur ${b} : la marche est déviée`);
      const dev = deg(wrap(s.yaw - bearing));
      assert.ok(Math.abs(dev) <= 36, `cap ${h} tireur ${b} : regard à ${Math.round(dev)}°`);
      // Flèche visée où l'on était : elle tape l'arrière du mouvement, jusqu'à ~60° du tireur.
      const across = Math.sin(wrap(heading - bearing));
      if (Math.abs(across) > 0.3) {
        const hit = bearing - Math.sign(across) * 60 * Math.PI / 180;
        assert.ok(Math.abs(deg(wrap(hit - s.yaw))) <= 75, `cap ${h} tireur ${b} : touché dans le dos du bouclier`);
      }
    }
  }
  const still = guardSteer({ heading: null, bearing: 1 });
  assert.equal(still.yaw, 1);
  assert.ok(!still.forward && !still.back && !still.left && !still.right);
});

// 24/12 : pendant toute fuite de creeper le bouclier restait baissé, même coincé contre un creeper qui gonfle.
test('shieldStance : baissé pendant une fuite, sauf face au creeper qui va sauter', () => {
  const t = { dist: 3, los: true, due: true };
  assert.strictEqual(shieldStance({ hasShield: true, threats: [t], flight: true }), 'down');
  assert.strictEqual(shieldStance({ hasShield: true, threats: [{ ...t, blast: true }], flight: true, eating: true, strikeDist: 2 }), 'up');
  assert.strictEqual(shieldStance({ hasShield: false, threats: [{ ...t, blast: true }], flight: true }), 'down');
});

test('guardSteer : un cap qui tremble ne fait pas changer de touches à chaque tick', () => {
  let prev = null, flips = 0;
  for (let i = 0; i < 60; i++) {
    const s = guardSteer({ heading: (100 + (i % 2 ? 4 : -4)) * Math.PI / 180, bearing: 0.4, prev });
    if (prev != null && s.k !== prev) flips++;
    prev = s.k;
  }
  assert.ok(flips <= 1, `${flips} changements`);
});
