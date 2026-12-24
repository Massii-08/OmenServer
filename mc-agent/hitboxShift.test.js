'use strict';
// STALAGMITES ET BAMBOUS (24/12) : le jeu décale leur boîte de collision selon la case, mineflayer applique partout celle de la case 0, 0.
// L'oracle recopie le calcul du serveur 1.21.4 (Mth.getSeed, BlockBehaviour$Properties.offsetType, lus dans le jar), en entiers de Java.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Vec3 } = require('vec3');
const { Physics, PlayerState } = require('prismarine-physics');
const PF = require('mineflayer-pathfinder');
const { VANILLA_HALF_WIDTH, boxShift, installShiftedBoxes } = require('./hitbox');
const { installStride } = require('./stride');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);
const MAX = { pointed_dripstone: 0.125, bamboo: 0.25 };

/** Mth.getSeed(x, 0, z) puis l'OffsetFunction XZ : `long` de 64 bits, `int` pour x * 3129871. */
function javaShift(x, z, max) {
  const L = (n) => BigInt.asIntN(64, n);
  let i = L(BigInt.asIntN(32, BigInt(x) * 3129871n) ^ L(BigInt(z) * 116129781n));
  i = L(L(L(i * i) * 42317861n) + L(i * 11n));
  const seed = i >> 16n;
  const one = (n) => Math.min(max, Math.max(-max, (Math.fround(Number(n) / 15) - 0.5) * 0.5));
  return [one(seed & 15n), one((seed >> 8n) & 15n)];
}
/** La boîte que voit le serveur : le bloc centré de la classe Java, décalé. */
const real = (name, state, x, z) => {
  const [a, , , d] = Block.fromStateId(state, 0).shapes[0]; const half = (d - a) / 2; const [sx, sz] = javaShift(x, z, MAX[name]);
  return { x0: x + 0.5 - half + sx, x1: x + 0.5 + half + sx, z0: z + 0.5 - half + sz, z1: z + 0.5 + half + sz };
};
const stateOf = (name, props = {}) => {
  const b = registry.blocksByName[name];
  for (let s = b.minStateId; s <= b.maxStateId; s++) { const q = Block.fromStateId(s, 0).getProperties(); if (Object.keys(props).every((k) => q[k] === props[k])) return s; }
  return b.defaultState;
};
const TIP = stateOf('pointed_dripstone', { thickness: 'base', vertical_direction: 'up' });
const STALK = stateOf('bamboo');

test('le décalage est celui du serveur, case par case, loin du départ et en négatif compris', () => {
  const at = [[0, 0], [71, -15], [-8, -10], [-7, -11], [687, 3], [-688, -900], [29999, -29999], [12345678, -7654321]];
  for (let i = 0; i < 400; i++) at.push([(i * 7919) % 4001 - 2000, (i * 104729) % 4001 - 2000]);
  for (const [x, z] of at) for (const max of [0.125, 0.25]) assert.deepStrictEqual(boxShift(x, z, max), javaShift(x, z, max), x + ', ' + z);
  assert.deepStrictEqual(boxShift(0, 0, 0.125), [-0.125, -0.125], 'la case 0, 0 : la boîte que mineflayer applique partout');
  const seen = new Set(at.map(([x, z]) => boxShift(x, z, 0.25).join())); assert.ok(seen.size > 100, 'il change d une case à l autre');
});

/** Un monde jouet : `world(x, y, z)` → numéro d'état. */
function makeBot(world, from, fix) {
  const bot = new EventEmitter(); bot.setMaxListeners(0);
  const ctl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const block = (p) => { const f = p.floored(); const s = world(f.x, f.y, f.z); if (s == null) return null; const b = Block.fromStateId(s, 0); b.position = f; return b; };
  Object.assign(bot, {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, health: 20, food: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => [], slots: [] }, controlState: ctl, blockAt: block, stopDigging() {},
    setControlState: (k, v) => { ctl[k] = v; }, getControlState: (k) => ctl[k], clearControlStates: () => { for (const k in ctl) ctl[k] = false; },
    entity: { position: new Vec3(...from), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, attributes: {}, effects: {} },
    look: async (y) => { bot.entity.yaw = y; }, lookAt: async () => {},
  });
  let ok = null;
  if (fix) { installShiftedBoxes(bot, (n) => { ok = n; }); bot.emit('inject_allowed'); assert.strictEqual(ok, 2, 'deux sortes de blocs'); }
  bot.physWorld = { getBlock: (p) => bot.blockAt(p, false) };                // comme mineflayer/lib/plugins/physics.js
  bot.physics = Physics(registry, bot.physWorld);
  bot.physics.playerHalfWidth = VANILLA_HALF_WIDTH;
  return bot;
}

test('bot.blockAt rend la boîte du serveur ; les autres blocs, le vide et les formes partagées ne bougent pas', () => {
  const stone = registry.blocksByName.stone.defaultState;
  const world = (x, y) => (y > 200 ? null : [TIP, STALK, stone][((x % 3) + 3) % 3]);
  const bot = makeBot(world, [0.5, 64, 0.5], true);
  for (const [x, z] of [[72, -15], [73, 40], [-9, 11], [-8, 12], [72, -15]]) {
    const name = world(x, 64) === TIP ? 'pointed_dripstone' : 'bamboo';
    const b = bot.blockAt(new Vec3(x, 64, z), false); const q = real(name, b.stateId, x, z);
    assert.strictEqual(b.name, name);
    assert.deepStrictEqual([x + b.shapes[0][0], z + b.shapes[0][2], x + b.shapes[0][3], z + b.shapes[0][5]].map((v) => +v.toFixed(9)), [q.x0, q.z0, q.x1, q.z1].map((v) => +v.toFixed(9)), `${name} en ${x}, ${z}`);
    assert.deepStrictEqual([b.shapes.length, b.shapes[0][1], b.shapes[0][4]], [1, 0, 1], 'la hauteur ne change pas');
  }
  assert.strictEqual(bot.blockAt(new Vec3(2, 64, 0)).shapes, Block.fromStateId(stone, 0).shapes, 'la pierre : ses propres formes, sans copie');
  assert.strictEqual(bot.blockAt(new Vec3(0, 250, 0)), null);
  assert.deepStrictEqual(Block.fromStateId(TIP, 0).shapes, [[0, 0, 0, 0.75, 1, 0.75]], 'le registre est intact');
});

/** Ce que fait le serveur (stalagmites d'un bloc, posées en y 64) : un pas qui fait entrer le corps dans une boîte où il n'était pas est refusé, le bot revient d'où il vient. */
function server(bot, boxes) {
  const hits = (p) => boxes.filter((b) => p.y < 65 && p.x + VANILLA_HALF_WIDTH > b.x0 + 1e-7 && p.x - VANILLA_HALF_WIDTH < b.x1 - 1e-7 && p.z + VANILLA_HALF_WIDTH > b.z0 + 1e-7 && p.z - VANILLA_HALF_WIDTH < b.z1 - 1e-7);
  let last = bot.entity.position.clone(); let refused = 0;
  return { step() { const p = bot.entity.position; const was = hits(last); if (hits(p).some((b) => !was.includes(b))) { refused++; p.update(last); bot.entity.velocity.set(0, 0, 0); } else last = p.clone(); }, refused: () => refused };
}

/** Le vrai pathfinder, la vraie foulée, la vraie physique, de `from` à `goal` ; horloge virtuelle. */
async function walk(world, boxes, from, goal, fix, ticks) {
  const was = performance.now; let t = 0;
  Object.defineProperty(performance, 'now', { value: () => (t += 0.002), configurable: true, writable: true });
  try {
    const bot = makeBot(world, from, fix); PF.pathfinder(bot); installStride(bot, {});
    const m = new PF.Movements(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false;
    m.blocksToAvoid.add(registry.blocksByName.pointed_dripstone.id);             // comme index.js
    bot.pathfinder.setMovements(m);
    const srv = server(bot, boxes); let done = false; bot.on('goal_reached', () => { done = true; });
    bot.pathfinder.setGoal(goal);
    let i = 0;
    for (; i < ticks && !done; i++) {
      t = Math.max(t, i * 50);
      bot.physics.simulatePlayer(new PlayerState(bot, bot.controlState), bot.physWorld).apply(bot); srv.step();
      bot.emit('physicsTick'); await null;
    }
    return { done, ticks: i, refused: srv.refused(), pos: bot.entity.position };
  } finally { Object.defineProperty(performance, 'now', { value: was, configurable: true, writable: true }); }
}

// carteE7/NethBot1 10,44 et 11,62, carteE8/NethBot2 7,18 : il pousse 15 s contre une stalagmite que le serveur met ailleurs que lui.
test('un champ de stalagmites : le serveur ne refuse plus un seul pas, et le bot passe', async () => {
  const stone = registry.blocksByName.stone.defaultState; const air = registry.blocksByName.air.defaultState;
  let before = 0; let lost = 0;
  for (const [ox, oz] of [[64, -24], [-24, -24], [100, 40], [-120, 72], [300, -300]]) {
    const spike = (x, z) => x > ox + 1 && x < ox + 15 && (x + z) % 2 === 0 && z !== oz + 8 && ((x * 31 + z * 17) & 3) !== 0;
    const inside = (x, z) => x >= ox && x <= ox + 16 && z >= oz && z <= oz + 16;
    const world = (x, y, z) => (y < 64 || !inside(x, z) ? stone : y === 64 && spike(x, z) ? TIP : air);
    const boxes = []; for (let x = ox; x <= ox + 16; x++) for (let z = oz; z <= oz + 16; z++) if (spike(x, z)) boxes.push(real('pointed_dripstone', TIP, x, z));
    const go = (fix) => walk(world, boxes, [ox + 0.5, 64, oz + 3.5], new PF.goals.GoalBlock(ox + 16, 64, oz + 12), fix, 500);
    const old = await go(false); before += old.refused; lost += old.done ? 0 : 1;
    const now = await go(true);
    assert.deepStrictEqual([now.done, now.refused], [true, 0], `${ox}, ${oz} : ${now.ticks} ticks, arrêté en ${now.pos}, avant ${old.refused} refus`);
  }
  assert.ok(before > 20, `témoin, sans la correction : ${before} pas refusés, ${lost} trajets perdus`);
});

test('un bot sans bloc lisible ne plante pas', () => {
  const bot = new EventEmitter(); let ok = null;
  installShiftedBoxes(bot, (n) => { ok = n; }); bot.emit('inject_allowed');
  assert.strictEqual(ok, 0);
});
