'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { Physics } = require('prismarine-physics');
const mcData = require('minecraft-data')('1.21.11');
const { VANILLA_HALF_WIDTH, installVanillaHitbox } = require('./hitbox');

// Sol sous y=64, mur à partir de z = wall : le bot marche 40 ticks vers +z. Rend sa position.
function walkIntoWall(wall, fix) {
  const world = {
    getBlock: (p) => {
      const solid = p.y < 64 || p.z >= wall;
      return {
        position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
        shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [], type: solid ? 1 : 0, name: solid ? 'stone' : 'air',
        boundingBox: solid ? 'block' : 'empty', metadata: 0, getProperties: () => ({}),
      };
    },
  };
  const bot = new EventEmitter();
  installVanillaHitbox(bot);
  bot.physics = Physics(mcData, world); // comme mineflayer : posé pendant l'injection
  if (fix) bot.emit('inject_allowed');
  const st = {
    pos: new Vec3(0.5, 64, wall - 2.5), vel: new Vec3(0, 0, 0), onGround: true, yaw: Math.PI, pitch: 0,
    isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false,
    elytraFlying: false, jumpTicks: 0, jumpQueued: false, attributes: {}, jumpBoost: 0, speed: 0, slowness: 0,
    dolphinsGrace: 0, slowFalling: 0, levitation: 0, depthStrider: 0, swiftSneak: 0, fireworkRocketDuration: 0,
    control: { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
  };
  for (let i = 0; i < 40; i++) bot.physics.simulatePlayer(st, world);
  assert.ok(st.isCollidedHorizontally, 'le bot doit être collé au mur');
  return st.pos;
}
// Le contrôle du serveur : la boîte du joueur (largeur en flottant) mord-elle dans le mur ?
const serverRefuses = (pos, wall) => pos.z + Math.fround(0.6) / 2 > wall;

test('collé au mur, le bot corrigé reste HORS du mur aux yeux du serveur (tolérance zéro)', () => {
  for (const wall of [5, 168, 191, 3005, -65, -29999]) {
    assert.strictEqual(serverRefuses(walkIntoWall(wall, true), wall), false, `mur ${wall}`);
  }
});

test('témoin : avec le 0,3 de prismarine-physics, la même marche finit DANS le mur', () => {
  assert.strictEqual(serverRefuses(walkIntoWall(168, false), 168), true);
});

test('la demi-largeur est exactement celle du jeu, et un bot sans physique ne plante pas', () => {
  assert.strictEqual(VANILLA_HALF_WIDTH, 0.30000001192092896);
  const bot = new EventEmitter();
  let ok = null;
  installVanillaHitbox(bot, (r) => { ok = r; });
  bot.emit('inject_allowed');
  assert.strictEqual(ok, false);
});

test('index.js pose la correction juste après createBot', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('const bot = mineflayer.createBot(botOpts);');
  const call = src.indexOf('installVanillaHitbox(bot', at);
  assert.ok(at > 0 && call > at && call - at < 600);
});
