'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('./rendezvous');
const { retreatCell } = require('./handoff');
const { createClaims } = require('./claims');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('integ4 32.8 : receveur à y 15, bases voisines → rendez-vous, à pied depuis la surface', () => {
  const p = R.tripPlan({ self: { x: 78, y: 70, z: 41 }, mate: { x: 152, y: 15, z: 73 }, safe: { x: 99, y: 65, z: 34 }, mateSafe: { x: 115, y: 63, z: 23 } });
  assert.strictEqual(p.mode, 'rdv');
  assert.ok(p.rdvS < 40 && p.walkS > 80, JSON.stringify(p));
});

test('donneur sous terre → son /home safe d abord ; sans home sûr à soi, sous terre → pas de rendez-vous', () => {
  const o = { self: { x: 300, y: 12, z: 0 }, mate: { x: 150, y: 15, z: 73 }, mateSafe: { x: 115, y: 63, z: 23 } };
  const p = R.tripPlan({ ...o, safe: { x: 99, y: 65, z: 34 } });
  assert.deepStrictEqual([p.mode, p.viaHome], ['rdv', true]);
  assert.strictEqual(R.tripPlan({ ...o, safe: null }).mode, 'walk');
});

// 38 remises : du départ à la pièce prise, 7 s en médiane, 3 sur 4 sous 15. dixu3/NethBot2 7,42 : 30 s de four et le plastron à deux pas.
test('mes fours ou ce qu on m apporte : le plus court des deux, et sans donneur sur place l ancienne borne', () => {
  const at = (leftMs, here) => R.ownForgeFirst({ leftMs, here });
  assert.deepStrictEqual([at(30000, true), at(15000, true), at(9000, true), at(-2000, true)], [false, false, true, true]);
  assert.deepStrictEqual([at(30000, false), at(45000, false), at(46000, false), at(NaN, false)], [true, true, false, false]);
});

// dixu3/NethBot1 6,39 : /home compté 8 s (0,3 s en vrai, 72 départs) → 40 s par sa base contre 38 à pied ; il a marché 61 s.
test('/home part tout de suite : mon home puis trente blocs, plutôt que tout le trajet depuis la mine', () => {
  const o = { self: { x: 77, y: 98, z: 42 }, mate: { x: -10, y: 104, z: -68, under: true }, safe: { x: 53, y: 108, z: 18 }, mateSafe: { x: 69, y: 66, z: -8 } };
  const p = R.tripPlan(o);
  assert.deepStrictEqual([p.mode, p.viaHome], ['rdv', true], JSON.stringify(p));
  assert.ok(p.rdvS >= 40 && p.rdvS <= 52 && p.homeS < p.footS, JSON.stringify(p));
  // À dix blocs de chez moi, un /home ne se verrait pas (carteD11 : neuf secondes d'attente, puis `no_home`) : je marche. À vingt, /home.
  const at = (z, warpS) => R.tripPlan({ ...o, self: { x: 69, y: 66, z }, safe: { x: 69, y: 66, z: -6 }, warpS }).viaHome;
  assert.deepStrictEqual([at(4), at(14), at(4, R.WARP_WAIT_S)], [false, true, false]);
  // Déjà chez moi : pas de /home pour rester sur place.
  assert.strictEqual(R.tripPlan({ ...o, self: { x: 54, y: 108, z: 19 } }).viaHome, false);
});

test('la marche garde la main : tout près, en surface à deux pas de sa base, home inconnu, rendez-vous manqué à l instant', () => {
  const self = { x: 0, y: 64, z: 0 };
  const mateSafe = { x: 40, y: 64, z: 0 };
  assert.strictEqual(R.tripPlan({ self, mate: { x: 30, y: 64, z: 0 }, mateSafe }).mode, 'walk');
  assert.strictEqual(R.tripPlan({ self, mate: { x: 45, y: 64, z: 5 }, mateSafe }).mode, 'walk');
  const deep = { x: 100, y: 12, z: 0 };
  assert.strictEqual(R.tripPlan({ self, mate: deep, mateSafe: null }).mode, 'walk');
  assert.strictEqual(R.tripPlan({ self, mate: deep, mateSafe, rested: false }).mode, 'walk');
  assert.strictEqual(R.tripPlan({ self, mate: deep, mateSafe }).mode, 'rdv');
  assert.strictEqual(R.tripPlan({ self, mate: null, mateSafe }).mode, 'rdv');      // marche déjà ratée
});

test('marche : abandon 30 s après le dernier progrès réel, jamais pendant qu on se rapproche', () => {
  const w = R.approachWatch({ now: 0 });
  for (let t = 0; t <= 60000; t += 1000) assert.strictEqual(w.note(100 - t / 5000 * 3, t), false);
  const best = w.best();
  for (let t = 61000; t < 88000; t += 1000) assert.strictEqual(w.note(best + 5 - (t % 2000) / 1000, t), false);
  assert.strictEqual(w.note(best - 1, 95000), true);                                // 1 bloc gagné n est pas un progrès
});

test('donneur : attente bornée — pas de réponse, réponse puis personne, déconnecté, arrivé', () => {
  assert.strictEqual(R.donorStep({ waitedMs: 39000 }), 'wait');
  assert.strictEqual(R.donorStep({ waitedMs: 40000 }), 'no_answer');
  assert.strictEqual(R.donorStep({ waitedMs: 50000, answeredMs: 20000 }), 'wait');
  assert.strictEqual(R.donorStep({ waitedMs: 80000, answeredMs: 45000 }), 'no_show');
  assert.strictEqual(R.donorStep({ waitedMs: 1000, online: false }), 'gone');
  assert.strictEqual(R.donorStep({ waitedMs: 1000, visibleDist: 6 }), 'meet');
  // Il avait répondu, il a rendu sa réponse sans être là (danger, mort, /home raté) : on ne l'attend pas 45 s.
  assert.strictEqual(R.donorStep({ waitedMs: 9000, answeredMs: 5000, dropped: true }), 'no_show');
  assert.strictEqual(R.donorStep({ waitedMs: 3000, answeredMs: 1000, dropped: true }), 'wait');
  // Appels retirés puis refaits à cause des monstres : borné tout compris.
  assert.strictEqual(R.donorStep({ waitedMs: 5000, totalMs: R.CALL_MAX_MS }), 'no_answer');
  assert.strictEqual(R.donorStep({ waitedMs: 5000, totalMs: R.CALL_MAX_MS, called: false }), 'not_calm');
  assert.strictEqual(R.donorStep({ waitedMs: 5000, totalMs: R.CALL_MAX_MS, answeredMs: 3000 }), 'wait');
});

// 23/12 : la menace se mesurait à travers la roche, et de la même distance pour tous.
test('spotFoe : le monstre EN VUE qui gêne une remise ; tireur et creeper de plus loin, tous là où l on vient de mourir', () => {
  const at = (name, dist, o) => (R.spotFoe([{ name, dist }], o) || {}).name || null;
  assert.deepStrictEqual([at('zombie', 11), at('zombie', 13), at('zombie', 13, { nest: true })], ['zombie', null, 'zombie']);
  assert.deepStrictEqual([at('skeleton', 15), at('creeper', 15), at('skeleton', 18), at('witch', 18, { nest: true })], ['skeleton', 'creeper', null, 'witch']);
  assert.strictEqual(R.spotFoe([]), null);
  assert.strictEqual(R.spotFoe([{ name: 'zombie', dist: 14 }, { name: 'skeleton', dist: 15 }]).name, 'skeleton');
});

test('coverable : le donneur armé et en forme va le tuer ; jamais un creeper ni ce qu on fuit', () => {
  const ok = { mob: 'zombie', hp: 18, worn: 4 };
  assert.strictEqual(R.coverable(ok), true);
  for (const o of [{ hp: 11 }, { worn: 2 }, { armed: false }, { mob: 'creeper' }, { fleeOnly: true }]) assert.strictEqual(R.coverable({ ...ok, ...o }), false, JSON.stringify(o));
});

test('receveur : ne part ni en combat, ni blessé, ni dans l eau, ni pendant un craft', () => {
  const ok = { hp: 18, hasSafe: true, skill: 'branchMine' };
  assert.strictEqual(R.receiverGate(ok), null);
  for (const [o, why] of [[{ hp: 5 }, 'low_hp'], [{ inWater: true }, 'water'], [{ threat: 6 }, 'fight'], [{ fighting: true }, 'fight'],
    [{ busy: true }, 'busy'], [{ sheltered: true }, 'sheltered'], [{ skill: 'ensureArmor' }, 'skill'], [{ hasSafe: false }, 'no_home']]) {
    assert.strictEqual(R.receiverGate({ ...ok, ...o }), why);
  }
});

test('receveur à la base : repart équipé, seul, en danger ou au bout du temps', () => {
  const b = { elapsedMs: 5000, worn: 3, offers: 1, donorDist: 5 };
  assert.strictEqual(R.receiverStep(b), 'stay');
  assert.strictEqual(R.receiverStep({ ...b, worn: 4 }), 'done');
  assert.strictEqual(R.receiverStep({ ...b, worn: 4, hungry: true }), 'stay');                       // complet, mais il attend à manger
  assert.strictEqual(R.receiverStep({ ...b, offers: 0 }), 'done');
  assert.strictEqual(R.receiverStep({ ...b, donorDist: null, elapsedMs: 8000 }), 'alone');
  assert.strictEqual(R.receiverStep({ ...b, donorDist: null, threat: 7 }), 'danger');
  assert.strictEqual(R.receiverStep({ ...b, donorDist: null, threat: 15 }), 'danger');               // spotFoe a déjà trié : un tireur, un creeper
  assert.strictEqual(R.receiverStep({ ...b, donorDist: null, threat: 9, elapsedMs: 500 }), 'stay');  // le temps de voir le donneur
  assert.strictEqual(R.receiverStep({ ...b, donorDist: null, threat: 4, elapsedMs: 500 }), 'danger');
  assert.strictEqual(R.receiverStep({ ...b, threat: 7 }), 'stay');                   // un joueur en armure est à côté
  assert.strictEqual(R.receiverStep({ ...b, elapsedMs: 90000 }), 'timeout');
  assert.strictEqual(R.receiverStep({ ...b, elapsedMs: 90000, receiving: true }), 'stay');
});

test('donneur en vue sans appel : pour moi, pièce en poche qui me manque, battement frais, à 24 blocs au plus', () => {
  const m = { name: 'B', at: 100000, aidTo: 'A', aidHeld: true, aidPieces: ['iron_helmet'] };
  const see = (o = {}, dists = { B: 11 }) => R.donorInSight({ me: 'A', mates: [{ ...m, ...o }], missing: ['iron_helmet', 'iron_boots'], dists, now: 100000 });
  assert.strictEqual(see(), 'B');
  for (const o of [{ aidTo: 'C' }, { aidHeld: false }, { aidPieces: ['iron_leggings'] }, { at: 1000 }]) assert.strictEqual(see(o), null, JSON.stringify(o));
  assert.strictEqual(see({}, { B: 60 }), null);
  assert.strictEqual(see({}, {}), null, 'pas en vue');
});

test('l appel passe par le vrai claims.js : lu par l autre, expire si le donneur meurt', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-')), 'claims.json');
  let t = 1000;
  const donor = createClaims(file, { username: 'NethBot2', now: () => t });
  const recv = createClaims(file, { username: 'NethBot3', now: () => t });
  assert.ok(donor.tryClaim(R.offerKey('NethBot3', 'NethBot2')));
  assert.strictEqual(recv.peek(R.offerKey('NethBot3', 'NethBot2')).by, 'NethBot2');
  assert.ok(recv.tryClaim(R.answerKey('NethBot3')));
  assert.strictEqual(donor.peek(R.answerKey('NethBot3')).by, 'NethBot3');
  t += 121000;
  assert.ok(!recv.peek(R.offerKey('NethBot3', 'NethBot2')));
});

test('recul après le jet : tourne au coude de la galerie, ne traverse pas le receveur, null en cul-de-sac', () => {
  const cells = (list) => { const s = new Set(list.map((c) => c.join())); return (x, y, z) => s.has([x, y, z].join()); };
  // Receveur en (0,0), donneur en (1,0) ; derrière lui la paroi, la galerie tourne vers +z.
  const bend = cells([[0, 15, 0], [1, 15, 0], [1, 15, 1], [1, 15, 2], [1, 15, 3], [1, 15, 4], [-1, 15, 0], [-2, 15, 0], [-3, 15, 0]]);
  const c = retreatCell({ from: { x: 1.5, y: 15, z: 0.5 }, away: { x: 0.5, y: 15, z: 0.5 }, walkable: bend });
  assert.ok(c && c.x === 1 && c.z >= 3 && c.dist >= 3, JSON.stringify(c));
  assert.strictEqual(retreatCell({ from: { x: 1.5, y: 15, z: 0.5 }, away: { x: 0.5, y: 15, z: 0.5 }, walkable: cells([[0, 15, 0], [1, 15, 0], [-3, 15, 0]]) }), null);
});

// 23/12, carteB5 : calés 55 à 61 s à 25, 39 et 49 blocs d un receveur sous terre, alors que percer marche 3 fois sur 4.
test('donneur bloqué : il perce après 15 s sans se rapprocher, jusqu à 50 blocs si l un des deux est sous terre', () => {
  const o = { dist: 39, selfY: 67, mateY: 40, idleMs: 15000, moved: 10, tries: 0 };
  const p = R.tunnelPlan(o);
  assert.ok(p.maxSteps >= 60 && p.ms > 60000 && p.ms <= 110000, JSON.stringify(p));
  assert.strictEqual(R.tunnelPlan({ ...o, idleMs: 14000 }), null, 'il avance encore');
  assert.strictEqual(R.tunnelPlan({ ...o, idleMs: 14000, moved: 0 }), null, 'de loin, une étape de côté d abord');
  assert.strictEqual(R.tunnelPlan({ ...o, dist: 51 }), null);
  assert.strictEqual(R.tunnelPlan({ ...o, mateY: 70 }), null, 'tous deux en surface');
  assert.strictEqual(R.tunnelPlan({ ...o, selfY: 20, mateY: 40 }), null, 'tunnelTo ne remonte pas');
  assert.strictEqual(R.tunnelPlan({ ...o, tries: 2 }), null);
  assert.deepStrictEqual(R.tunnelPlan({ ...o, dist: 8, idleMs: 0, moved: 0 }), { maxSteps: 40, ms: 45000 }, 'de près : comme avant');
});

test('suivi de marche : temps écoulé depuis le dernier progrès', () => {
  const w = R.approachWatch({ now: 0 });
  w.note(50, 1000); w.note(40, 5000); w.note(39, 9000);
  assert.strictEqual(w.idle(20000), 15000);
});

// 23/12 : 26 remises. Par la base 8 réussies sur 10, à pied 5 sur 10, et sous terre la marche dure le double du prévu.
test('receveur sous terre : la base, même quand la marche paraît aussi courte (carteB5 33.06, carteB2 43.05) ou qu il est muré', () => {
  const o = { self: { x: 0, y: 66, z: 0 }, safe: { x: 4, y: 66, z: 4 }, mateSafe: { x: 24, y: 67, z: 10 } };
  const mate = { x: 20, y: 40, z: 12 };
  assert.strictEqual(R.tripPlan({ ...o, mate }).mode, 'rdv');
  assert.ok(R.tripPlan({ ...o, mate }).walkS > 60, 'on creuse deux fois moins vite que prévu');
  for (const pinned of ['sealed', 'hurt']) assert.strictEqual(R.tripPlan({ ...o, mate: { ...mate, pinned } }).mode, 'rdv');
  const near = R.tripPlan({ ...o, self: { x: 12, y: 41, z: 8 }, mate });
  assert.deepStrictEqual([near.mode, near.viaHome, near.why], ['walk', false, 'near']);
  const up = R.tripPlan({ ...o, self: { x: 95, y: 66, z: 60 }, safe: null, mate: { x: 75, y: 66, z: 50 } });
  assert.deepStrictEqual([up.mode, up.why], ['walk', 'surface'], 'tous deux dehors, bien plus près que sa base : à pied');
  const there = R.tripPlan({ ...o, self: { x: 90, y: 14, z: 0 }, mate: { x: 26, y: 67, z: 12 } });
  assert.deepStrictEqual([there.mode, there.viaHome, there.why], ['walk', true, 'at_base'], 'du fond : mon /home, puis quelques pas');
  assert.deepStrictEqual([R.tripPlan({ ...o, mate, rested: false }).why, R.tripPlan({ ...o, mate, mateSafe: null }).why], ['missed', 'no_base']);
});

// 23/12, 472 tranches de marche en surface (24 parties) : plat / 2,0 + 0,34 s par bloc de dénivelé. On comptait 3 blocs/s.
test('marche : 2 blocs/s à vol d oiseau, et 0,4 s par bloc de dénivelé', () => {
  const a = { x: 0, y: 66, z: 0 };
  assert.strictEqual(R.walkSeconds(a, { x: 60, y: 66, z: 0 }), 30);
  assert.strictEqual(R.walkSeconds(a, { x: 60, y: 96, z: 0 }), 42);
});

test('durée égale ou proche : par la base ; « en surface » ne veut pas dire dehors (dixp1 10.59 mort, carteB12 12.40 65 s au lieu de 24)', () => {
  const dixp1 = { self: { x: 75, y: 98, z: 46 }, mate: { x: 61, y: 91, z: 114 }, safe: null, mateSafe: { x: 54, y: 109, z: 21 } };
  assert.strictEqual(R.tripPlan(dixp1).mode, 'rdv', JSON.stringify(R.tripPlan(dixp1)));
  const b12 = { self: { x: 74, y: 92, z: 15 }, mate: { x: 111, y: 58, z: 19 }, safe: null, mateSafe: { x: 72, y: 92, z: 0 } };
  assert.strictEqual(R.tripPlan(b12).mode, 'rdv', JSON.stringify(R.tripPlan(b12)));
  // Le même, dans la roche : il reste à percer jusqu'à lui.
  const out = R.tripPlan(b12).walkS;
  const under = R.tripPlan({ ...b12, mate: { ...b12.mate, under: true } }).walkS;
  assert.ok(out >= 30 && out <= 34 && under >= 60 && under <= 66, `${out} ${under}`);
  // Nettement plus court à pied (24 blocs, sa base à 90) : on y va ; s'il est dans la roche, non.
  const far = { self: { x: 0, y: 70, z: 0 }, mate: { x: 24, y: 70, z: 0 }, safe: null, mateSafe: { x: 90, y: 70, z: 0 } };
  assert.deepStrictEqual([R.tripPlan(far).mode, R.tripPlan(far).why], ['walk', 'surface']);
  assert.strictEqual(R.tripPlan({ ...far, mateSafe: { x: 0, y: 70, z: 2 } }).mode, 'rdv', 'je suis déjà chez lui : il se téléporte, je ne bouge pas');
});

test('appel : un receveur muré ou blessé a 15 s pour répondre ; un donneur en armure sur place lève ces deux refus', () => {
  assert.strictEqual(R.donorStep({ waitedMs: 14000, pinned: true }), 'wait');
  assert.strictEqual(R.donorStep({ waitedMs: 15000, pinned: true }), 'pinned');
  assert.strictEqual(R.donorStep({ waitedMs: 20000, answeredMs: 5000, pinned: true }), 'wait');
  const ok = { hp: 2, hasSafe: true, sheltered: true };
  assert.strictEqual(R.receiverGate({ ...ok, guarded: true }), null);
  assert.strictEqual(R.receiverGate({ ...ok, guarded: true, threat: 6 }), 'fight');
  assert.strictEqual(R.receiverStep({ elapsedMs: 1000, worn: 1, offers: 1, hp: 3 }), 'stay', 'le temps de voir le donneur');
  assert.strictEqual(R.receiverStep({ elapsedMs: 4000, worn: 1, offers: 1, hp: 3 }), 'danger');
});
