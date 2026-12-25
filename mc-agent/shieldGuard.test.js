'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { shieldItem, shieldStance, shieldAction, createShooterWatch, arrowMisses, aimBearing, covered, flightParry, guardSteer, pinnedDown } = require('./shieldGuard');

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

// ─── DEUX MENACES, UN SEUL BOUCLIER (24/12) ──────────────────────────────────────────────────────────────────────────
// 26 parties : 4 flèches reçues de côté ou de dos, bouclier levé (127 à 144°), un second archer ou un zombie devant. Le regard ne
// réunissait deux menaces que dans un quart de tour ; un bouclier en couvre presque un demi.
/** Une menace à `a` degrés du nord, `d` blocs. */
const at = (id, a, d, o = {}) => T(id, -Math.sin(a * Math.PI / 180) * d, -Math.cos(a * Math.PI / 180) * d, o);
const offs = (r, ...angles) => angles.map((a) => Math.abs(deg(wrap(r.yaw - a * Math.PI / 180))));

test('covered : ce que le bouclier arrête selon l écart et la distance (tirage exact : 96 % à 70° et 10 blocs, 84 à 16 ; 80 % à 80°)', () => {
  const p = (a, d) => covered(a * Math.PI / 180, d);
  for (const [a, d, want] of [[45, 10, 1], [70, 10, 0.96], [70, 16, 0.84], [80, 10, 0.80], [80, 7, 0.89], [60, 13, 0.97], [90, 10, 0.5], [110, 10, 0.04]]) {
    assert.ok(Math.abs(p(a, d) - want) < 0.04, `${a}° à ${d} blocs : ${p(a, d).toFixed(3)} au lieu de ${want}`);
  }
  assert.equal(p(-70, 10), p(70, 10));
});

test('deux flèches ensemble, 100 à 150° d écart : le regard au milieu, les deux sur le bouclier, sans marcher', () => {
  for (const s of [100, 128, 144, 150]) {
    const r = aimBearing([at(1, 0, 8, { due: true, inMs: 300 }), at(2, s, 9, { due: true, inMs: 340 })], ME);
    const [a, b] = offs(r, 0, s);
    assert.ok(a <= s / 2 + 1 && b <= s / 2 + 1, `${s}° : à ${a.toFixed(0)}° et ${b.toFixed(0)}°`);
    assert.equal(r.still, true, `${s}° : marcher découvrirait un côté`);
  }
  const near = aimBearing([at(1, 0, 8, { due: true, inMs: 300 }), at(2, 80, 9, { due: true, inMs: 340 })], ME);
  assert.ok(Math.max(...offs(near, 0, 80)) <= 41);
  assert.ok(!near.still, 'dans un quart de tour, on avance');
});

test('un zombie collé devant et un archer à 128° (carteD20/NethBot2, 3,77) : les deux', () => {
  const r = aimBearing([at(8, 0, 0.5, { due: true, inMs: 200, hp: 4.5 }), at(7, 128, 5.7, { due: true, inMs: 150 })], ME);
  assert.ok(Math.max(...offs(r, 0, 128)) <= 75, offs(r, 0, 128).join(' '));
});

test('dos à dos : la première qui arrive, puis l autre', () => {
  const a = at(1, 0, 8, { due: true, inMs: 100 }), b = at(2, 178, 8, { due: true, inMs: 600 });
  assert.ok(offs(aimBearing([b, a], ME), 0)[0] < 1, 'on a le temps de se retourner');
  assert.ok(offs(aimBearing([{ ...a, inMs: -120 }, { ...b, inMs: 380 }], ME), 178)[0] < 1, 'elle est passée');
  assert.ok(offs(aimBearing([{ ...a, due: false, inMs: Infinity }, { ...b, inMs: 380 }], ME), 178)[0] < 1);
});

test('dos à dos et en même temps : la plus chère', () => {
  const shot = at(1, 0, 8, { due: true, inMs: 150 });
  assert.ok(offs(aimBearing([at(8, 179, 1.3, { due: true, inMs: 100, hp: 9.8 }), shot], ME), 179)[0] < 1, 'la pelle de fer');
  assert.ok(offs(aimBearing([at(8, 179, 1.3, { due: true, inMs: 100, hp: 3 }), shot], ME), 0)[0] < 1, 'un zombie aux mains nues attendra');
});

test('un creeper qui va sauter garde son bouclier ; un archer dans le même demi-tour en profite', () => {
  const blast = (a) => at(9, a, 3, { due: true, blast: true, inMs: 0, hp: 20 });
  assert.ok(offs(aimBearing([blast(0), at(1, 176, 9, { due: true, inMs: 0 })], ME), 0)[0] < 1);
  const both = offs(aimBearing([blast(0), at(1, 120, 9, { due: true, inMs: 100 })], ME), 0, 120);
  assert.ok(Math.max(...both) <= 61, both.join(' '));
});

test('rien n arrive de lui : il ne détourne pas le bouclier au-delà du quart, il ne fait pas s arrêter', () => {
  const r = aimBearing([at(1, 0, 9, { due: true, inMs: 200 }), at(2, 100, 5)], ME);
  assert.deepEqual([offs(r, 0)[0] < 1, !!r.still, r.id], [true, false, 1]);
  const q = aimBearing([at(1, 0, 9, { due: true, inMs: 200 }), at(2, 80, 5)], ME);
  assert.ok(Math.max(...offs(q, 0, 80)) <= 41 && !q.still);
});

test('quand arrive la flèche : 0,93 s après l arc bandé, plus son vol ; partie, on compte depuis son apparition', () => {
  const w = watch(), is = (r, ms) => assert.ok(Math.abs(r[0].inMs - ms) <= 30, `${r[0].inMs} au lieu de ${ms}`);
  assert.equal(w.scan([bow(1, 10, false)], ME, -50)[0].inMs, Infinity);
  is(w.scan([bow(1, 10, true)], ME, 0), 1235);
  is(w.scan([bow(1, 10, true)], ME, 800), 435);
  w.shot(1, 960);
  is(w.scan([bow(1, 10, true)], ME, 970), 300);
  is(w.scan([bow(1, 10, false)], ME, 1020), 250);
  assert.equal(w.scan([bow(1, 10, false)], ME, 2000)[0].inMs, Infinity, 'passée depuis longtemps');
  const v = watch();                                          // le paquet de la flèche s'est perdu : l'arc relâché le dit, 70 ms après
  v.scan([bow(1, 10, false)], ME, -50); v.scan([bow(1, 10, true)], ME, 0);
  is(v.scan([bow(1, 10, false)], ME, 1000), 240);
  const z = watch().scan([bow(1, 8, true)], ME, 5000)[0];     // vu l'arc déjà bandé : entre tout de suite et une seconde
  assert.ok(z.inMs <= 260 && z.maxMs >= 1100, `${z.inMs} ${z.maxMs}`);
});

test('parée ou reçue : elle n arrive plus, même si l arc a l air encore bandé (à deux blocs, elle touche avant qu il se relâche)', () => {
  const w = watch();
  w.scan([bow(1, 2, false)], ME, -50); w.scan([bow(1, 2, true)], ME, 0);
  assert.equal(w.scan([bow(1, 2, true)], ME, 950)[0].due, true);
  w.landed(1, 990);
  assert.equal(w.scan([bow(1, 2, true)], ME, 1000)[0].due, false);
  assert.equal(w.scan([bow(1, 2, false)], ME, 1040)[0].due, false);
  assert.equal(w.scan([bow(1, 2, true)], ME, 2040)[0].due, false);
  assert.equal(w.scan([bow(1, 2, true)], ME, 2500)[0].due, true, 'la suivante compte');
});

// ─── EN PLEINE FUITE, LA FLÈCHE D'ABORD (24/12) ──────────────────────────────────────────────────────────────────────
// 26 parties : 14 des 24 flèches reçues bouclier au bras l'ont été en fuyant un creeper à 5-10 blocs, mèche éteinte, ou un groupe.
const comes = (a, d, ms, o = {}) => at(1, a, d, Object.assign({ due: true, drawn: ms > d * 31, inMs: ms, maxMs: ms }, o));
const creeper = (a, d, fusing = false) => at(50, a, d, { fusing });
const zombie = (a, d, inMs, hp = 4.5) => at(60, a, d, { inMs, hp });
const flee = (o = {}) => flightParry(Object.assign({ me: ME, v: { x: 0, z: 5.6 }, shots: [comes(0, 10, 400)], creepers: [creeper(0, 6)] }, o));
const verdict = (o) => { const r = flee(o); return r.up ? 'up' : r.why; };

test('fuite, creeper à 6 blocs mèche éteinte : il court jusqu au dernier moment, pare la flèche, et repart', () => {
  assert.equal(verdict(), 'up');
  assert.equal(verdict({ shots: [comes(0, 10, 700)] }), 'wait', 'une demi-seconde suffit pour couvrir');
  assert.equal(verdict({ shots: [comes(0, 10, 150)] }), 'late', 'il ne couvrirait plus à temps');
  assert.equal(verdict({ shots: [comes(0, 10, 150)], up: true }), 'up');
  assert.equal(verdict({ shots: [comes(0, 10, -150)], up: true }), null, 'passée à côté');
  assert.equal(verdict({ shots: [], up: true }), null);
});

// Arène, 24/12 : bouclier levé contre un zombie quand le repli commence, il restait planté 0,85 s pour une flèche lointaine et prenait le coup suivant.
test('bouclier déjà levé quand la fuite commence : une flèche encore loin ne le retient pas sur place', () => {
  assert.equal(verdict({ shots: [comes(0, 10, 850)], up: true }), 'wait');
  assert.equal(verdict({ shots: [comes(0, 10, 550)], up: true }), 'up', 'le baisser pour 0,1 s le laisserait découvert');
});

test('jamais devant une mèche, ni si le creeper est sur nous quand la flèche arrive', () => {
  assert.equal(verdict({ creepers: [creeper(0, 5, true)] }), 'fuse');
  assert.equal(verdict({ creepers: [creeper(0, 9, true)] }), 'up', 'trop loin : elle s éteint');
  assert.equal(verdict({ creepers: [creeper(180, 4.2)] }), 'near', 'dans le dos, il allumerait');
  assert.equal(verdict({ creepers: [creeper(180, 5)] }), 'up');
  assert.equal(verdict({ creepers: [creeper(0, 3.8)] }), 'up', 'devant, son souffle aussi est sur le bouclier');
  assert.equal(verdict({ creepers: [creeper(0, 3.2)] }), 'near');
  assert.equal(verdict({ creepers: [creeper(0, 7), creeper(170, 4)] }), 'near', 'le deuxième');
  assert.equal(verdict({ creepers: [creeper(180, 3.6)], shots: [comes(0, 10, 150)], up: true }), 'up', 'à deux ticks de la flèche, on ne se découvre pas');
});

// Arène, 24/12, flèches encore reçues en fuite : une mèche à 6,5 blocs retardait la parade ; deux fois il se découvrait 0,2 à 0,3 s avant la flèche.
test('le souffle porte à 6 blocs : une mèche plus loin n empêche pas de parer', () => {
  assert.equal(verdict({ creepers: [creeper(180, 6.5, true)] }), 'up');
  assert.equal(verdict({ creepers: [creeper(180, 5.9, true)] }), 'fuse');
});

test('déjà derrière son bouclier, la flèche à moins d une demi-seconde : un creeper sans mèche ne le découvre plus', () => {
  const shots = [comes(0, 10, 400)];
  assert.equal(verdict({ shots, creepers: [creeper(180, 3.6)], up: true }), 'up');
  assert.equal(verdict({ shots, creepers: [creeper(180, 3.6)] }), 'near', 'mais il ne s arrête pas pour elle');
  assert.equal(verdict({ shots, creepers: [creeper(180, 3.6, true)], up: true }), 'fuse');
});

test('il court, l archer passe à 17 blocs : sa flèche déjà partie compte encore ; un autre aussi loin, non', () => {
  const w = watch();
  w.scan([bow(1, 15, false)], ME, 0);
  w.scan([bow(1, 15.5, true)], ME, 50);
  w.scan([bow(1, 16.5, true)], ME, 900);
  w.shot(1, 980);
  const seen = w.scan([bow(1, 17, false), bow(2, 17, true)], ME, 1050);
  assert.deepEqual(seen.map((t) => [t.id, t.due, Math.round(t.inMs)]), [[1, true, 457]]);
  assert.equal(shieldStance({ hasShield: true, threats: seen, moving: true }), 'up');
  w.landed(1, 1500);
  assert.deepEqual(w.scan([bow(1, 17, false)], ME, 1550), [], 'rien en route : trop loin pour nous');
  assert.deepEqual(w.scan([bow(1, 21, true)], ME, 1600), []);
});

test('un archer qui apparaît l arc déjà bandé : il peut lâcher dans une seconde, le creeper doit être assez loin pour ça', () => {
  const s = [comes(0, 8, 250, { drawn: true, maxMs: 1170 })];
  assert.equal(verdict({ shots: s, creepers: [creeper(180, 5)] }), 'near');
  assert.equal(verdict({ shots: s, creepers: [creeper(180, 8)] }), 'up');
});

test('un zombie qui peut frapper avant qu on reparte : seulement si le bouclier les tient tous les deux', () => {
  assert.equal(verdict({ creepers: [], foes: [zombie(180, 2, 100)] }), 'melee');
  assert.equal(verdict({ creepers: [], foes: [zombie(180, 4.5, 1200)] }), 'up', 'il est trop loin pour ça');
  const r = flee({ creepers: [], foes: [zombie(110, 2, 100)] });
  assert.equal(r.up, true);
  const yaw = aimBearing(r.face.concat([comes(0, 10, 400)]), ME);
  assert.ok(Math.max(...offs(yaw, 0, 110)) <= 56, 'entre les deux');
  assert.equal(verdict({ creepers: [], foes: [zombie(180, 1.5, 0, 9.8)] }), 'melee', 'pas question de lui tourner le dos');
});

test('le creeper et l archer du même côté : le regard entre les deux', () => {
  const r = flee({ creepers: [creeper(70, 5)] });
  assert.ok(Math.max(...offs(aimBearing(r.face.concat([comes(0, 10, 400)]), ME), 0, 70)) <= 36);
});

test('il court en travers du tir : la flèche tombe derrière, il continue ; déjà derrière son bouclier, il y reste', () => {
  assert.equal(verdict({ v: { x: 5.6, z: 0 } }), 'cross');
  assert.equal(verdict({ v: { x: 0.8, z: 0 }, up: true }), 'up');
});

test('archer caché qui attend l arc bandé, ou dont on ne voit jamais l arc : on court', () => {
  assert.equal(verdict({ shots: [comes(0, 10, 400, { los: false, hot: true })] }), null);
  assert.equal(verdict({ shots: [comes(0, 10, 200, { los: false, hot: true, drawn: false })] }), 'up', 'mais la flèche déjà partie compte');
  assert.equal(verdict({ shots: [comes(0, 10, Infinity)] }), null);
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

// ─── ÉPINGLÉ DERRIÈRE SON BOUCLIER (24/12) ───────────────────────────────────────────────────────────────────────────
// siteD15/NethBot3, 10,92 à 11,47 min : 33 s sur la même case, bouclier levé, un seul squelette à 10 blocs, seize flèches parées.
test('épinglé : levé depuis 4 s, un tireur en vue, pas un bloc et demi de fait depuis', () => {
  const stuck = (o = {}) => pinnedDown(Object.assign({ me: ME, since: { x: 0, y: 64, z: 0, at: 0 }, now: 4000, seen: true }, o));
  assert.equal(stuck(), true);
  assert.equal(stuck({ now: 3950 }), false, 'pas encore');
  assert.equal(stuck({ seen: false }), false, 'personne en vue');
  assert.equal(stuck({ since: null }), false, 'bouclier baissé');
  assert.equal(stuck({ me: { x: 1, y: 64, z: 1 } }), true, 'un pas de côté n est pas avancer');
  assert.equal(stuck({ me: { x: 1.6, y: 64, z: 0 } }), false, 'il avance');
  assert.equal(stuck({ me: { x: 0, y: 62, z: 0 } }), false, 'il descend');
});
