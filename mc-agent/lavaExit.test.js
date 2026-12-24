'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { exitRoute, waterRoute, burnPlan } = require('./lavaExit');
const { lavaWithin } = require('./lavaGuard');

const B = (name, solid) => ({ name, boundingBox: solid ? 'block' : 'empty' });
const STONE = B('stone', true); const AIR = B('air'); const LAVA = B('lava'); const WATER = B('water');
/** Sol plein sous y 64 ; mare de lave x 0..3, z 0..2, un bloc de fond ; eau en x = -8. */
const pool = (x, y, z) => {
  if (y === 63 && x >= 0 && x <= 3 && z >= 0 && z <= 2) return LAVA;
  if (y === 63 && x === -8 && z === 1) return WATER;
  return y < 64 ? STONE : AIR;
};

test('exitRoute : dans la mare, la rive la plus proche, une case qui ne borde plus la lave si elle est à un pas', () => {
  const r = exitRoute({ blockAt: pool, self: { x: 0.5, y: 63.2, z: 1.5 } });
  assert.strictEqual(r.y, 64);
  assert.ok(r.steps <= 3, JSON.stringify(r));
  assert.deepStrictEqual(r.next, { x: -1, y: 64, z: 1 });
});

test('exitRoute : muré dans la lave → null ; déjà à l abri → soi-même', () => {
  assert.strictEqual(exitRoute({ blockAt: (x, y, z) => (x === 0 && z === 0 && (y === 63 || y === 64) ? LAVA : STONE), self: { x: 0.5, y: 63, z: 0.5 } }), null);
  assert.strictEqual(exitRoute({ blockAt: pool, self: { x: -4.5, y: 64, z: 1.5 } }).steps, 0);
  assert.strictEqual(exitRoute({ blockAt: () => null, self: { x: 0, y: 64, z: 0 } }), null);
});

test('exitRoute : une rive deux blocs trop haute n est pas une sortie ; compte les cases de lave à traverser', () => {
  // La fosse de carteC18/NethBot2 et carteC19/NethBot3 : un bloc de lave au fond, deux blocs de paroi au-dessus.
  const pit = (rim) => (x, y, z) => (y === 63 && x >= 0 && x <= 1 && z === 0 ? LAVA : x >= 0 && x <= 1 && z === 0 && y > 63 ? AIR : y < rim ? STONE : AIR);
  assert.strictEqual(exitRoute({ blockAt: pit(66), self: { x: 0.5, y: 63.3, z: 0.5 } }), null);
  assert.strictEqual(exitRoute({ blockAt: pit(65), self: { x: 0.5, y: 63.3, z: 0.5 } }), null);
  const swim = (o) => +exitRoute(o).lava.toFixed(2);
  assert.strictEqual(swim({ blockAt: pit(64), self: { x: 0.1, y: 63.3, z: 0.5 } }), 0.3);
  assert.strictEqual(swim({ blockAt: pool, self: { x: 1.5, y: 63.2, z: 1.5 } }), 1.7);
  assert.strictEqual(swim({ blockAt: pool, self: { x: -4.5, y: 64, z: 1.5 } }), 0);
});

test('burnPlan : l eau d abord s il en sort en forme, sinon la maison si elle épargne deux cœurs, sinon il attend', () => {
  const home = (steps, camped = false) => () => ({ steps, camped });
  const go = (o) => burnPlan(o).go;
  assert.strictEqual(go({ hp: 16, water: 20, home: home(5) }), 'water', 'il en sort à 11 PV : pas de voyage');
  assert.strictEqual(go({ hp: 12.6, water: null, home: home(20) }), 'home', 'carteC18/NethBot3 : 15 s de feu, 12,6 PV');
  assert.strictEqual(go({ hp: 20, water: null, home: home(20) }), 'home');
  assert.strictEqual(go({ hp: 8, water: 10, home: home(20) }), 'water', 'la maison ne serait pas plus près de l eau');
  assert.strictEqual(go({ hp: 8, water: 32, home: home(3) }), 'home');
  assert.strictEqual(go({ hp: 16, water: null, home: home(null) }), 'stay', 'aucune eau connue à la maison : rien à y gagner');
  assert.strictEqual(go({ hp: 9, water: null, home: home(null) }), 'home', 'il meurt de toute façon : que ce soit chez lui');
  assert.strictEqual(go({ hp: 16, water: null, home: home(5, true) }), 'stay', 'maison campée');
  assert.strictEqual(go({ hp: 9, water: null, home: home(5, true) }), 'home');
  assert.strictEqual(go({ hp: 9, left: 5, water: null, home: home(20) }), 'stay', 'une flèche : cinq secondes');
  assert.strictEqual(go({ hp: 20, lava: null, home: home(20) }), 'home', 'aucune sortie');
  assert.strictEqual(go({ hp: 16, lava: 0.3, water: 18, home: home(5) }), 'water', 'carteE7/NethBot1 : la rive à un pas, l eau à dix-huit');
  assert.strictEqual(go({ hp: 10, lava: 0.7, water: 2, home: home(20) }), 'home', 'carteC14/NethBot1 : une demi-seconde de lave de plus et il y reste');
  assert.strictEqual(go({ hp: 20, lava: null }), 'stay');
  assert.strictEqual(go({ hp: 9, lava: 0.3, bucket: true, home: home(1) }), 'water');
});

test('waterRoute : l eau à pied, bornée, sans traverser la lave', () => {
  assert.deepStrictEqual(waterRoute({ blockAt: pool, self: { x: -1.5, y: 64, z: 1.5 } }), { x: -8, y: 63, z: 1, steps: 6 });
  assert.strictEqual(waterRoute({ blockAt: pool, self: { x: -1.5, y: 64, z: 1.5 }, maxSteps: 3 }), null);
  const moat = (x, y, z) => (y === 63 && x === -4 ? LAVA : pool(x, y, z));
  assert.strictEqual(waterRoute({ blockAt: moat, self: { x: -1.5, y: 64, z: 1.5 } }), null);
});

test('lavaWithin : rayon', () => {
  const at = (p) => pool(p.x, p.y, p.z);
  assert.strictEqual(lavaWithin(at, new Vec3(-2, 64, 1), 2), true);
  assert.strictEqual(lavaWithin(at, new Vec3(-3, 64, 1), 2), false);
});

// ── La vraie physique du client (prismarine-physics) : les touches de lavaSteer sortent-elles le bot ? ──
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n); return m[0]; };

function physicsWorld(names) {
  const data = require('minecraft-data')('1.21.4');
  const Block = require('prismarine-block')('1.21.4');
  const { Physics, PlayerState } = require('prismarine-physics');
  const block = (p) => { const b = Block.fromStateId(data.blocksByName[names(p.x, p.y, p.z).name].defaultState, 0); b.position = p; return b; };
  const world = { getBlock: (p) => block(p.floored()) };
  return { physics: Physics(data, world), PlayerState, blockAt: (p) => block(p.floored()) };
}
function player(pos) {
  return { version: '1.21.4', entity: { position: pos, velocity: new Vec3(0, 0, 0), onGround: false, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, yaw: 0, pitch: 0, attributes: {}, effects: {}, metadata: [] },
    inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0 };
}

for (const [depth, max] of [[1, 60], [3, 100]]) {      // 3 blocs de fond : la remontée seule prend 4 s
  test(`sortie réelle d une mare de ${depth} bloc(s) de fond : hors de la lave en ${max} ticks`, () => {
    const names = (x, y, z) => (y < 64 && y >= 64 - depth && x >= 0 && x <= 3 && z >= 0 && z <= 2 ? LAVA : y < 64 ? STONE : AIR);
    const w = physicsWorld(names);
    const bot = player(new Vec3(1.5, 64 - depth, 1.5));
    const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    bot.setControlState = (k, v) => { control[k] = v; };
    bot.look = (yaw) => { bot.entity.yaw = yaw; return Promise.resolve(); };
    const sb = { bot, swallow: (c, e) => { throw e; } };
    vm.createContext(sb);
    vm.runInContext(fnSrc('lavaSteer'), sb);
    let t = 0; let out = null;
    for (; t < 160 && out === null; t++) {
      const p = bot.entity.position;
      const r = exitRoute({ blockAt: names, self: p });
      sb.r = r; sb.self = { x: p.x, y: p.y, z: p.z };
      vm.runInContext('lavaSteer(r, self)', sb);
      const st = new w.PlayerState(bot, control);
      w.physics.simulatePlayer(st, { getBlock: w.blockAt });
      st.apply(bot);
      if (!bot.entity.isInLava && bot.entity.onGround && bot.entity.position.y >= 64) out = t;
    }
    assert.ok(out !== null && out <= max, `sorti au tick ${out}, ${bot.entity.position}`);
  });
}
