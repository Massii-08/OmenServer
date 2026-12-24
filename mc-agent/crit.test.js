'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { Physics } = require('prismarine-physics');
const C = require('./crit');

const data = require('minecraft-data')('1.21.4');
const Block = require('prismarine-block')('1.21.4');
/** Un corps debout en (x, 64, 0.5) dans la vraie physique ; `solid(x, y, z)` : la roche. */
function body(solid, { x = 0.5, vx = 0 } = {}) {
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(data.blocksByName[solid(f.x, f.y, f.z) ? 'stone' : 'air'].defaultState, 0); b.position = f; return b; };
  const bot = { version: '1.21.4', health: 20, blockAt: block, physics: Physics(data, { getBlock: block }), inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    entity: { position: new Vec3(x, 64, 0.5), velocity: new Vec3(vx, -0.0784, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: -Math.PI / 2, pitch: 0, attributes: {}, effects: {}, metadata: [] } };
  bot.physics.playerHalfWidth = require('./hitbox').VANILLA_HALF_WIDTH;
  return bot;
}
const flat = (x, y) => y < 64;
const roof = (n) => (x, y) => y < 64 || y >= 64 + n;

// Arène (24/12), un creeper immobile, 6 coups par case : 9 PV jusqu'au sixième tick, 13,5 ensuite, sauf au dernier tick en l'air.
test('critTick : le coup part au septième tick, ou quand l arme est prête ; trop tard, pas de saut', () => {
  const at = (ready, solid = flat) => C.critTick(body(solid), { can: (p, ms) => ms >= ready });
  assert.deepStrictEqual([at(0), at(350), at(430), at(500)], [7, 7, 9, 10]);
  assert.strictEqual(at(550), null, 'posé au tick suivant : le serveur le croit déjà au sol');
});
test('critTick : sous un plafond de deux blocs, jamais ; sous trois, le sommet est coupé, et la descente commence et finit un tick plus tôt', () => {
  const at = (n, ready = 0) => C.critTick(body(roof(n)), { can: (p, ms) => ms >= ready });
  assert.deepStrictEqual([at(2), at(3), at(4)], [null, 6, 7]);
  assert.deepStrictEqual([at(3, 450), at(3, 500)], [9, null], 'au dixième tick, 0 critique sur 6');
});
test('critTick : la portée se juge là où l élan et les touches le mettent ; une marche devant lui coupe le saut', () => {
  const seen = [];
  C.critTick(body(flat, { vx: -0.2 }), { can: (p, ms) => { seen.push([ms, Math.round(p.x * 10) / 10, Math.round(p.y * 100) / 100]); return false; } });
  assert.strictEqual(seen[0][0], 350); assert.strictEqual(seen[0][2], 65.18, 'la hauteur du septième tick');
  assert.strictEqual(seen[0][1], -0.2, 'il reculait : il glisse encore de 0,7 bloc');
  assert.strictEqual(seen.length, 4);
  assert.strictEqual(C.critTick(body((x, y) => y < 64 || (x >= 1 && y < 65), { x: 0.6, vx: 0.2 }), { keys: { forward: true }, can: (p, ms) => ms >= 450 }), null, 'posé sur la marche');
});

test('falling : en montant et au sommet, le serveur ne voit pas de chute', () => {
  assert.deepStrictEqual([0.2, -0.0754, -0.1524].map((vy) => C.falling({ onGround: false, vy })), [false, false, true]);
  assert.strictEqual(C.falling({ onGround: true, vy: -0.4 }), false);
});
test('headroom : une dalle de roche au-dessus de la tête, même au bord du corps, interdit le saut', () => {
  const at = (x, solid) => C.headroom((a, y, z) => ({ boundingBox: solid(a, y, z) ? 'block' : 'empty' }), { x, y: 64, z: 0.5 });
  assert.deepStrictEqual([at(0.5, flat), at(0.5, roof(2)), at(0.5, roof(3))], [true, false, true]);
  const lip = (x, y) => y < 64 || (x >= 1 && y >= 66);
  assert.deepStrictEqual([at(0.5, lip), at(0.8, lip)], [true, false]);
});
// Arène (24/12) : lue sur une fenêtre fixe, la vitesse montait à 4 blocs/s ; le saut partait à 4,6 blocs et retombait trop court.
test('createTrack : la vitesse d une position reçue à l autre ; arrêté, ou un autre monstre : zéro', () => {
  const t = C.createTrack(), at = (i) => ({ id: 1, position: { x: 10 - Math.floor(i / 3) * 0.405, y: 64, z: 0 } });
  let v; const seen = [];
  for (let i = 0; i <= 24; i++) { v = t.see(at(i), i * 50); if (i >= 6) seen.push(v.x); }
  assert.ok(seen.every((x) => Math.abs(x + 2.7) < 0.01), 'un creeper fait 2,7 blocs par seconde : ' + seen.map((x) => x.toFixed(2)));
  assert.strictEqual(t.see(at(24), 25 * 50).age, 50, 'la position a 50 ms');
  assert.deepStrictEqual(t.see(at(24), 24 * 50 + 300), { x: 0, z: 0, age: 0 });
  assert.deepStrictEqual(t.see({ id: 2, position: { x: 3, y: 64, z: 0 } }, 1600), { x: 0, z: 0, age: 0 });
});
