'use strict';
const test = require('node:test');
const assert = require('node:assert');
const H = require('./handoff');

test('isGiftForMe : seul le TENEUR de marmor:<moi> déclenche la réception', () => {
  assert.strictEqual(H.isGiftForMe({ claim: { by: 'NethBot3', at: 1 }, me: 'MapBot1', requester: 'NethBot3' }), true);
  assert.strictEqual(H.isGiftForMe({ claim: { by: 'NethBot2', at: 1 }, me: 'MapBot1', requester: 'NethBot3' }), false);
  assert.strictEqual(H.isGiftForMe({ claim: null, me: 'MapBot1', requester: 'NethBot3' }), false);   // TP de regroupement
  assert.strictEqual(H.isGiftForMe({ claim: { by: 'MapBot1' }, me: 'MapBot1', requester: 'MapBot1' }), false);
});

test('slotsToFree : poche pleine (vécu MapBot1 empty:0) → libérer autant de cases que de pièces', () => {
  assert.strictEqual(H.slotsToFree({ emptySlots: 0, expected: 2 }), 2);
  assert.strictEqual(H.slotsToFree({ emptySlots: 1, expected: 2 }), 1);
  assert.strictEqual(H.slotsToFree({ emptySlots: 14, expected: 2 }), 0);
  assert.strictEqual(H.slotsToFree({ emptySlots: 0, expected: 0 }), 1);   // au moins une case
});

test('pickupTargets : cadeaux à ≤ 4 blocs, le plus proche d\'abord, jamais le reste', () => {
  const self = { x: 0, y: 64, z: 0 };
  const items = [
    { id: 1, name: 'iron_helmet', x: 3, y: 64, z: 0 },
    { id: 2, name: 'iron_leggings', x: 1, y: 64, z: 0 },
    { id: 3, name: 'dirt', x: 1, y: 64, z: 1 },
    { id: 4, name: 'iron_boots', x: 9, y: 64, z: 0 },
    { id: 5, name: null, x: 0, y: 63, z: 2 },
    { id: 6, name: 'shield', x: 0, y: 64, z: 3.5 },
  ];
  assert.deepStrictEqual(H.pickupTargets({ self, items }).map((i) => i.id), [2, 5, 1, 6]);
  assert.deepStrictEqual(H.pickupTargets({ self: null, items }), []);
});

test('tossReady : jamais à plus de 2 blocs', () => {
  assert.strictEqual(H.tossReady(1.4), true);
  assert.strictEqual(H.tossReady(2), true);
  assert.strictEqual(H.tossReady(2.5), false);
  assert.strictEqual(H.tossReady(NaN), false);
});

test('deliveryProof : ramassé par le receveur, ou heartbeat POSTÉRIEUR au jet qui ne liste plus la pièce', () => {
  const pieces = ['iron_leggings', 'iron_helmet'];
  assert.deepStrictEqual(H.deliveryProof({ pieces, collected: 2 }), { proven: true, by: 'collected', back: false });
  assert.strictEqual(H.deliveryProof({ pieces, collected: 1 }).proven, false);
  const tossAt = 1000;
  assert.strictEqual(H.deliveryProof({ pieces, tossAt, receiver: { at: 1500, missing: [] } }).by, 'heartbeat');
  // heartbeat ANTÉRIEUR au jet : il décrit l'état d'avant, ce n'est pas une preuve
  assert.strictEqual(H.deliveryProof({ pieces, tossAt, receiver: { at: 900, missing: [] } }).proven, false);
  // heartbeat frais qui liste encore une pièce : pas reçue
  assert.strictEqual(H.deliveryProof({ pieces, tossAt, receiver: { at: 1500, missing: ['iron_helmet'] } }).proven, false);
  // vieux heartbeat sans champ missing : pas de preuve
  assert.strictEqual(H.deliveryProof({ pieces, tossAt, receiver: { at: 1500 } }).proven, false);
});

test('deliveryProof : une pièce revenue chez le donneur annule toute preuve', () => {
  const pieces = ['iron_leggings', 'iron_helmet'];
  assert.deepStrictEqual(H.deliveryProof({ pieces, pocketBack: 2, collected: 0 }), { proven: false, by: null, back: true });
  assert.deepStrictEqual(H.deliveryProof({ pieces, pocketBack: 1, collected: 1 }), { proven: false, by: null, back: false });
  assert.strictEqual(H.deliveryProof({ pieces: [] }).proven, false);
});

test('handoffNext : delivered sur preuve, wait jusqu\'à 9 s (l objet se ramasse au bout de 2 s), puis retry, give_up au 4e lancer', () => {
  const ok = { proven: true, by: 'collected' };
  const no = { proven: false };
  assert.strictEqual(H.handoffNext({ proof: ok, elapsedMs: 300, tries: 1 }), 'delivered');
  assert.strictEqual(H.handoffNext({ proof: no, elapsedMs: 3000, tries: 1 }), 'wait');
  assert.strictEqual(H.handoffNext({ proof: no, elapsedMs: 9000, tries: 1 }), 'retry');
  assert.strictEqual(H.handoffNext({ proof: no, elapsedMs: 9000, tries: 3 }), 'retry');
  assert.strictEqual(H.handoffNext({ proof: no, elapsedMs: 9000, tries: 4 }), 'give_up');
  assert.strictEqual(H.handoffNext({ proof: { proven: false, back: true }, elapsedMs: 2500, tries: 1 }), 'retry');
});

test('receiverNext : ramasse ce qui est au sol, attend le donneur, s\'arrête quand il est parti ou au bout de 30 s', () => {
  assert.strictEqual(H.receiverNext({ elapsedMs: 1000, groundLeft: 2 }), 'collect');
  assert.strictEqual(H.receiverNext({ elapsedMs: 1000 }), 'wait');
  assert.strictEqual(H.receiverNext({ elapsedMs: 5000, gotAll: true }), 'done');
  assert.strictEqual(H.receiverNext({ elapsedMs: 5000, gotAll: true, groundLeft: 1 }), 'collect');
  assert.strictEqual(H.receiverNext({ elapsedMs: 9000, donorSeen: true, donorGoneMs: 3500 }), 'donor_left');
  assert.strictEqual(H.receiverNext({ elapsedMs: 9000, donorSeen: true, donorGoneMs: 3500, groundLeft: 1 }), 'collect');
  assert.strictEqual(H.receiverNext({ elapsedMs: 30000, groundLeft: 1 }), 'timeout');
});

// ─── LE LANCER (23/12, carteC7 40,1 à 40,5) ─────────────────────────────────────────────────────────
// Chutes relevées sur un vrai serveur Paper 1.21.4 (banc) : donneur en 2,5 regardant à plat vers +x → 5,6 à 5,9.
const cells = (open, extra = {}) => (x, y, z) => extra[`${x},${y},${z}`] || (open(x, y, z) ? 'open' : 'solid');
const PLAIN = cells((x, y) => y >= 64);
/** Fosse de 2 cases (x 1 et 2), 3 de profondeur, en pleine roche : carteC7 40,1. */
const PIT = cells((x, y, z) => y >= 64 || (z === 0 && (x === 1 || x === 2) && y >= 61));

test('tossLanding : regard à plat → l objet retombe à 3,1-3,4 blocs, comme sur le serveur', () => {
  const from = { x: 2.5, y: 64, z: 0.5 };
  const l = H.tossLanding({ from, aim: { x: 6.5, y: 64 + 1.62, z: 0.5 }, world: PLAIN });
  assert.ok(l.x - from.x > 3 && l.x - from.x < 3.5, JSON.stringify(l));
  assert.deepStrictEqual([l.y, l.z, !!l.wet, !!l.danger], [64, 0.5, false, false]);
});

test('tossLanding : un mur l arrête à ses pieds ; l eau le garde ; la lave le brûle', () => {
  const from = { x: 1.5, y: 61, z: 0.5 };
  const wall = H.tossLanding({ from, aim: { x: 2.5, y: 62, z: 0.5 }, world: PIT });
  assert.ok(wall.x > 2 && wall.x <= 2.875 + 1e-6 && wall.y === 61, JSON.stringify(wall));
  const wet = H.tossLanding({ from: { x: 0.5, y: 64, z: 0.5 }, aim: { x: 2.5, y: 65, z: 0.5 }, world: (x, y, z) => (x >= 2 && y <= 63 && y >= 62 ? 'water' : PLAIN(x, y, z)) });
  assert.strictEqual(wet.wet, true);
  const burnt = H.tossLanding({ from: { x: 0.5, y: 64, z: 0.5 }, aim: { x: 2.5, y: 65, z: 0.5 }, world: (x, y, z) => (x >= 2 && y === 63 ? 'danger' : PLAIN(x, y, z)) });
  assert.strictEqual(burnt.danger, true);
});

test('tossLanding : dans l eau il garde son élan et file (banc, eau de 2 : retrouvé 6 blocs plus loin)', () => {
  const pond = (deep) => (x, y, z) => (x >= 2 && y <= 63 && y > 63 - deep ? 'water' : PLAIN(x, y, z));
  for (const deep of [1, 2, 12]) {
    const l = H.tossLanding({ from: { x: 0.5, y: 64, z: 0.5 }, aim: { x: 2.5, y: 65.62, z: 0.5 }, world: pond(deep) });
    assert.ok(l.wet && l.x > 5.5, JSON.stringify(l));
  }
});

test('inPickupReach : la boîte du jeu (1 bloc autour du joueur en x ET en z) ; un bloc plus bas, hors de portée', () => {
  const feet = { x: 0.5, y: 64, z: 0.5 };
  assert.strictEqual(H.inPickupReach(feet, { x: 1.9, y: 64, z: 0.5 }), true);
  assert.strictEqual(H.inPickupReach(feet, { x: 1.8, y: 64, z: 1.8 }), true, 'en diagonale aussi : 1,8 bloc');
  assert.strictEqual(H.inPickupReach(feet, { x: 2.0, y: 64, z: 0.5 }), false);
  assert.strictEqual(H.inPickupReach(feet, { x: 1.2, y: 63, z: 0.5 }), false, 'au fond du trou d à côté : pas pour moi');
});

/** Le plan tient-il ce qu'il promet ? L'objet est pour le receveur, jamais pour le donneur (après son éventuel recul). */
function check(plan, donor, receiver, world) {
  assert.ok(plan, 'un plan');
  const c = plan.cell ? { x: plan.cell.x + 0.5, y: plan.cell.y, z: plan.cell.z + 0.5 } : donor;
  const l = H.tossLanding({ from: c, aim: plan.aim, world });
  assert.ok(!l.danger);
  assert.ok(Math.hypot(l.x - receiver.x, l.z - receiver.z) <= 3, `chute ${JSON.stringify(l)}`);
  if (!plan.retreat) assert.strictEqual(H.inPickupReach(c, l), false, 'le donneur ne peut pas la reprendre');
  return l;
}

test('giftTossPlan : côte à côte en plaine → par-dessus lui ou un pas de côté, jamais dans mes pieds', () => {
  const donor = { x: 0.5, y: 64, z: 0.5 }; const receiver = { x: 1.4, y: 64, z: 0.5 };
  const plan = H.giftTossPlan({ donor, receiver, world: PLAIN });
  check(plan, donor, receiver, PLAIN);
  assert.strictEqual(plan.retreat, false);
});

test('giftTossPlan : à 2,3 blocs, on ne bouge pas : droit sur lui', () => {
  const donor = { x: 0.5, y: 64, z: 0.5 }; const receiver = { x: 2.8, y: 64, z: 0.5 };
  const plan = H.giftTossPlan({ donor, receiver, world: PLAIN });
  const l = check(plan, donor, receiver, PLAIN);
  assert.strictEqual(plan.cell, null);
  assert.ok(H.inPickupReach(receiver, l));
});

test('giftTossPlan : lui au fond d un trou de 2, moi au bord → je lance dedans, je ne descends pas', () => {
  const world = cells((x, y, z) => y >= 64 || (x === 2 && z === 0 && y >= 62));
  const donor = { x: 1.3, y: 64, z: 0.5 }; const receiver = { x: 2.5, y: 62, z: 0.5 };
  const plan = H.giftTossPlan({ donor, receiver, world });
  const l = check(plan, donor, receiver, world);
  assert.strictEqual(l.y, 62);
  assert.ok(!plan.cell || plan.cell.y === 64);
});

test('giftTossPlan : deux au fond d une fosse de 2 cases → rien de sûr (il faut creuser) ; la galerie creusée → dedans, à 2-3 blocs', () => {
  const donor = { x: 1.5, y: 61, z: 0.5 }; const receiver = { x: 2.5, y: 61, z: 0.5 };
  assert.strictEqual(H.giftTossPlan({ donor, receiver, world: PIT }), null);
  const dug = (x, y, z) => (z === 0 && x <= 0 && x >= -2 && (y === 61 || y === 62) ? 'open' : PIT(x, y, z));
  const plan = H.giftTossPlan({ donor, receiver, world: dug });
  const l = check(plan, donor, receiver, dug);
  assert.ok(H.inPickupReach(receiver, l), JSON.stringify({ plan, l }));
  assert.ok(plan.cell && plan.cell.x <= 0, 'on lance depuis la galerie, plus dans l ancien regard');
});

test('giftTossPlan : eau derrière lui → chute au sec si possible', () => {
  const world = (x, y, z) => (x >= 3 && x <= 6 && y <= 63 && y >= 62 ? 'water' : PLAIN(x, y, z));
  const donor = { x: 0.5, y: 64, z: 0.5 }; const receiver = { x: 2.5, y: 64, z: 0.5 };
  const plan = H.giftTossPlan({ donor, receiver, world });
  assert.ok(!check(plan, donor, receiver, world).wet);
});

test('giftTossPlan : la paroi entre nous → aucun plan (on l ouvre d abord) ; sans monde lisible → null', () => {
  const world = cells((x, y, z) => z === 0 && (x === 0 || x === 2) && (y === 64 || y === 65));
  assert.strictEqual(H.giftTossPlan({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.5, y: 64, z: 0.5 }, world }), null);
  assert.strictEqual(H.giftTossPlan({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.5, y: 64, z: 0.5 } }), null);
});

test('tossCell : ce que le lancer rencontre', () => {
  const b = (name, boundingBox = 'empty') => ({ name, boundingBox });
  assert.deepStrictEqual([null, b('stone', 'block'), b('air'), b('short_grass'), b('water'), b('kelp_plant'), b('lava'), b('fire'), b('cactus', 'block')].map(H.tossCell),
    ['solid', 'solid', 'open', 'open', 'water', 'water', 'danger', 'danger', 'danger']);
});

test('lostAfter : objets lancés → qui les a, où ils sont (carteB1 27,4 : le plastron n est revenu à personne)', () => {
  assert.strictEqual(H.lostAfter({ pieces: ['iron_chestplate'], pocketBack: 0, onGround: 0 }), true);
  assert.strictEqual(H.lostAfter({ pieces: ['iron_chestplate'], pocketBack: 1, onGround: 0 }), false);
  assert.strictEqual(H.lostAfter({ pieces: ['iron_chestplate'], pocketBack: 0, onGround: 1 }), false);
});
