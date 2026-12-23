'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const E = require('./edgeGuard');

const B = (name, solid) => ({ name, boundingBox: solid ? 'block' : 'empty' });
const STONE = B('stone', true); const AIR = B('air'); const LAVA = B('lava'); const WATER = B('water');
/** Plateau à y 64 pour x < 3 ; au-delà, un trou de `depth` blocs au fond `floor`. */
const cliff = (depth, floor = STONE) => (x, y) => (x < 3 ? (y < 64 ? STONE : AIR) : y < 64 - depth ? floor : AIR);

test('safeDrop : sans dégât sous 8 PV, sinon jamais moins de 4 PV restants', () => {
  assert.deepStrictEqual([1.7, 5.4, 8, 10, 20].map(E.safeDrop), [3, 3, 3, 9, 19]);
});

test('edgeHazard : la chute compte pour un blessé, la lave pour tous', () => {
  const at = (blockAt, hp, x = 2.7) => E.edgeHazard({ blockAt, pos: { x, y: 64, z: 0.5 }, vel: { x: 0.2, z: 0 }, hp });
  assert.strictEqual(at(cliff(27), 5.4), 'fall');
  assert.strictEqual(at(cliff(4), 1.7), 'fall');
  assert.strictEqual(at(cliff(3), 1.7), null, 'trois blocs ne font pas mal');
  assert.strictEqual(at(cliff(27), 20), 'fall', 'en forme non plus, on ne marche pas dans un trou de 27 blocs');
  assert.strictEqual(at(cliff(5), 20), null, 'en forme, une petite descente reste permise');
  assert.strictEqual(at(cliff(1, LAVA), 20), 'lava');
  assert.strictEqual(at(cliff(27), 5.4, 0.5), null, 'loin du bord');
});

const PF = require('mineflayer-pathfinder');
function moves(world, hp) {
  const data = require('minecraft-data')('1.21.4');
  const Block = require('prismarine-block')('1.21.4');
  const bot = { registry: data, version: '1.21.4', entities: {}, entity: { position: new Vec3(0, 64, 0), effects: {} }, inventory: { items: () => [], slots: [] }, game: { minY: -64, height: 384 },
    blockAt: (p) => { const b = Block.fromStateId(data.blocksByName[world(p.x, p.y, p.z).name].defaultState, 0); b.position = p.clone(); return b; },
    pathfinder: { bestHarvestTool: () => null } };
  const m = new PF.Movements(bot);
  m.maxDropDown = 4;
  if (hp != null) E.installFallGuard(m, world, () => hp);
  return m;
}
const node = { x: 2, y: 64, z: 0, remainingBlocks: 0 };
const falls = (m, x = node.x) => m.getNeighbors(Object.assign({}, node, { x })).filter((n) => n.x > 2);

test('le vrai pathfinder : 27 blocs dans l eau acceptés d origine, refusés à 5,4 PV (carteB3/NethBot1 23,71)', () => {
  assert.ok(falls(moves(cliff(27, WATER))).some((n) => n.y < 45), 'le trou d origine');
  assert.deepStrictEqual(falls(moves(cliff(27, WATER), 5.4)).filter((n) => n.y < 60), []);
  assert.ok(falls(moves(cliff(27, WATER), 20)).length === 0 || falls(moves(cliff(27, WATER), 20)).every((n) => n.y > 40));
});

test('le vrai pathfinder : une marche de 3 blocs, sans dégât, reste permise à 1,7 PV', () => {
  assert.deepStrictEqual(falls(moves(cliff(4))), [], 'la lib s arrêtait déjà là sur du dur');
  assert.ok(falls(moves(cliff(3), 1.7)).length > 0);
});

test('le vrai pathfinder : pas de saut par-dessus la lave ni un trou profond ; un petit trou, en forme', () => {
  const gap = (fill, deep) => (x, y) => (x === 3 ? (y < 64 - deep ? STONE : y < 64 ? fill : AIR) : y < 64 ? STONE : AIR);
  const jump = (w, hp) => falls(moves(w, hp)).some((n) => n.x === 4 && n.parkour);
  assert.strictEqual(jump(gap(LAVA, 2)), true, 'd origine');
  assert.strictEqual(jump(gap(LAVA, 2), 20), false);
  assert.strictEqual(jump(gap(AIR, 20), 20), false);
  assert.strictEqual(jump(gap(AIR, 5), 20), true);
  assert.strictEqual(jump(gap(AIR, 20), 5), false);
  assert.strictEqual(jump(gap(AIR, 2), 7), true);
  assert.strictEqual(jump(gap(AIR, 2), 5), false, 'sous 6 PV, aucun saut');
});

// La vraie physique : un sprint vers le vide s'arrête-t-il au bord ?
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
for (const [nom, world, hp, stays] of [['27 blocs de vide à 5,4 PV', cliff(27), 5.4, true], ['lave à 20 PV', cliff(0, LAVA), 20, true], ['27 blocs à 20 PV', cliff(27), 20, true], ['5 blocs à 20 PV', cliff(5), 20, false]]) {
  test(`edgeGuardTick, vraie physique : ${nom} → ${stays ? 'retenu' : 'libre'}`, () => {
    const data = require('minecraft-data')('1.21.4');
    const Block = require('prismarine-block')('1.21.4');
    const { Physics, PlayerState } = require('prismarine-physics');
    const block = (p) => { const f = p.floored(); const b = Block.fromStateId(data.blocksByName[world(f.x, f.y, f.z).name].defaultState, 0); b.position = f; return b; };
    const w = { getBlock: block };
    const phys = Physics(data, w);
    const control = { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false };
    const bot = { version: '1.21.4', health: hp, blockAt: block, pathfinder: { isBuilding: () => false }, inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
      setControlState: (k, v) => { control[k] = v; }, getControlState: (k) => control[k],
      entity: { position: new Vec3(-3.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: -Math.PI / 2, pitch: 0, attributes: {}, effects: {}, metadata: [] } };
    const events = [];
    const sb = { bot, edgeGuard: E, _lavaExit: null, _edgeSneak: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), _auraEmit: (t, o) => events.push(Object.assign({ type: t }, o)), swallow: (c, e) => { throw e; } };
    vm.createContext(sb);
    const m = SRC.match(/^function edgeGuardTick\(\) \{[\s\S]*?^\}$/m);
    assert.ok(m, 'edgeGuardTick introuvable');
    vm.runInContext(m[0], sb);
    for (let i = 0; i < 120; i++) {
      control.sprint = true;                               // le pathfinder le redemande à chaque tick
      const st = new PlayerState(bot, control);
      phys.simulatePlayer(st, w); st.apply(bot);
      vm.runInContext('edgeGuardTick()', sb);
    }
    assert.strictEqual(bot.entity.position.y >= 64, stays, String(bot.entity.position));
    assert.strictEqual(events.length > 0, stays);
  });
}
