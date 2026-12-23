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

// ─── Le bord VU et pourtant passé (23/12, carteE3/NethBot2 11,88, carteC11/NethBot1 16,75, escp1/NethBot1 et 2) ───
/** Un corps dans la vraie physique : `world(x, y, z)` rend le bloc, `press` les touches à chaque tick. */
function body(world, { x, z, yaw = -Math.PI / 2, y = 64, hold = true, onHold }) {
  const data = require('minecraft-data')('1.21.4');
  const Block = require('prismarine-block')('1.21.4');
  const { Physics, PlayerState } = require('prismarine-physics');
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(data.blocksByName[world(f.x, f.y, f.z).name].defaultState, 0); b.position = f; return b; };
  const w = { getBlock: block };
  const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const handlers = { physicsTick: [], forcedMove: [] };
  const bot = { version: '1.21.4', health: 20, blockAt: block, physics: Physics(data, w), pathfinder: { isBuilding: () => false }, inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    on: (t, f) => handlers[t].push(f), prependListener: (t, f) => handlers[t].unshift(f),
    setControlState: (k, v) => { control[k] = v; }, getControlState: (k) => control[k],
    entity: { position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw, pitch: 0, attributes: {}, effects: {}, metadata: [] } };
  bot.physics.playerHalfWidth = require('./hitbox').VANILLA_HALF_WIDTH;
  if (hold) assert.strictEqual(E.installSneakHold(bot, onHold), true);
  const tick = (press = {}, after = () => {}) => {
    Object.assign(control, press);
    const st = new PlayerState(bot, control);
    bot.physics.simulatePlayer(st, w); st.apply(bot);
    for (const f of handlers.physicsTick) f();
    after(bot);
  };
  return { bot, control, tick, handlers, w, PlayerState, run: (n, press, after) => { for (let i = 0; i < n && bot.entity.position.y > 60; i++) tick(press, after); return bot.entity.position; } };
}
/** Le plateau de `cliff`, longé par un mur qui continue au-dessus du vide. */
const walled = (side, depth = 27) => (x, y, z) => ((side === '+z' ? z >= 1 : z <= -1) && y >= 60 ? STONE : cliff(depth)(x, y));

for (const side of ['+z', '-z']) {
  test(`accroupi au bord, en frottant le mur ${side} : la vraie physique tombait, il est retenu`, () => {
    const go = (hold) => body(walled(side), { x: 1.5, z: 0.5, hold }).run(200, { forward: true, sneak: true, [side === '+z' ? 'right' : 'left']: true });
    if (side === '+z') assert.ok(go(false).y < 64, 'le mur que touche le corps comptait pour appui');
    const p = go(true);
    assert.strictEqual(p.y, 64);
    assert.ok(p.x > 3 && p.x <= 3.3 + 1e-6, `au bord, comme un joueur : ${p}`);
  });
}

test('accroupi, il passe encore une demi-marche, longe le bord et monte sur une dalle', () => {
  const step = (x, y) => (x < 3 ? (y < 64 ? STONE : AIR) : y < 63 ? STONE : y === 63 ? B('smooth_stone_slab') : AIR);
  assert.ok(body(step, { x: 1.5, z: 0.5 }).run(120, { forward: true, sneak: true }).x > 5, 'la dalle est à une demi-marche plus bas');
  const p = body(cliff(27), { x: 2.5, z: 0.5, yaw: 0 }).run(120, { forward: true, right: false, left: true, sneak: true });
  assert.strictEqual(p.y, 64);
  assert.ok(Math.abs(p.z - 0.5) > 2, 'il glisse le long du bord');
  const up = (x, y) => (x < 3 ? (y < 64 ? STONE : AIR) : y < 64 ? STONE : y === 64 ? B('smooth_stone_slab') : AIR);
  assert.ok(body(up, { x: 1.5, z: 0.5 }).run(120, { forward: true, sneak: true }).y > 64.4);
});

test('debout, ou en l air, rien n est retenu : seul l accroupi au sol', () => {
  assert.ok(body(cliff(27), { x: 1.5, z: 0.5 }).run(200, { forward: true }).y < 64);
  assert.ok(body(cliff(27), { x: 1.5, z: 0.5 }).run(200, { forward: true, sneak: true, jump: true, sprint: true }).y < 64, 'un saut voulu part');
});

test('débordant du bord, recentré à la main dans la case du vide (fullStop du pathfinder) : il revient sur son appui', () => {
  const centre = (bot) => { const p = bot.entity.position; p.x = Math.floor(p.x) + 0.5; p.z = Math.floor(p.z) + 0.5; };
  for (const hold of [false, true]) {
    const b = body(cliff(27), { x: 1.5, z: 0.5, hold });
    b.run(120, { forward: true, sneak: true });
    assert.ok(b.bot.entity.position.x > 3, 'le centre est déjà au-dessus du vide');
    b.tick({ forward: false }, centre);
    const p = b.run(40, { sneak: true });
    assert.strictEqual(p.y === 64, hold, String(p));
  }
});

test('un bloc retiré sous lui, une téléportation : personne ne le ramène', () => {
  let gone = false;
  const b = body((x, y) => (gone && y === 63 ? AIR : cliff(27)(x, y)), { x: 1.5, z: 0.5 });
  b.run(5, { sneak: true });
  gone = true;
  assert.ok(b.run(5, { sneak: true }).y < 64, 'le sol est parti');
  const t = body(cliff(27), { x: 2.6, z: 0.5 });
  t.run(5, { sneak: true });
  t.bot.entity.position.x = 3.4; for (const f of t.handlers.forcedMove) f();
  assert.ok(t.run(10, { sneak: true }).y < 64, 'le serveur a dit où il est');
});

test('onHold : seulement quand il serait tombé, et seulement pour le vrai bot', () => {
  const held = [];
  const onHold = (why, p) => held.push([why, Math.floor(p.y)]);
  body(cliff(27), { x: 1.5, z: 0.5, onHold }).run(120, { forward: true, sneak: true });
  assert.deepStrictEqual(held, [], 'en terrain ouvert, la bibliothèque le retenait déjà');
  const b = body(walled('+z'), { x: 2.5, z: 0.5, onHold });
  b.run(20, { sneak: true, right: true });
  const st = new b.PlayerState(b.bot, { forward: true, back: false, left: false, right: true, jump: false, sprint: false, sneak: true });
  for (let i = 0; i < 60; i++) b.bot.physics.simulatePlayer(st, b.w);
  assert.ok(st.pos.y === 64 && st.pos.x > 3, 'un trajet simulé suit la même règle');
  assert.deepStrictEqual(held, [], 'sans compter');
  b.run(60, { forward: true, sneak: true, right: true });
  assert.ok(held.length > 0 && held.every((h) => h[0] === 'edge' && h[1] === 64), JSON.stringify(held.slice(0, 3)));
});

test('edgeGuardTick + vraie physique : en sprint dans une galerie qui débouche sur seize blocs de vide, il reste en haut', () => {
  const tunnel = (x, y, z) => (y >= 64 && y <= 65 && z === 0 && x < 3 ? AIR : x >= 3 && z <= 0 && y > 47 ? AIR : STONE);   // la paroi de +z continue
  const run = (hold, yaw) => {
    const b = body(tunnel, { x: -3.5, z: 0.5, yaw, hold });
    b.bot.health = 13.8;
    const sb = { bot: b.bot, edgeGuard: E, _lavaExit: null, _edgeSneak: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), _auraEmit: () => {}, swallow: (c, e) => { throw e; } };
    vm.createContext(sb);
    vm.runInContext(SRC.match(/^function edgeGuardTick\(\) \{[\s\S]*?^\}$/m)[0], sb);
    b.bot.on('physicsTick', () => { b.control.forward = true; b.control.sprint = true; });      // le pathfinder pousse à chaque tick
    b.bot.on('physicsTick', () => vm.runInContext('edgeGuardTick()', sb));
    return b.run(160).y;
  };
  const along = -Math.PI / 2 + 0.25;                       // le cap d'un trajet qui coupe : il frotte la paroi
  for (const yaw of [along, -Math.PI / 2 - 0.25, -Math.PI / 2]) assert.strictEqual(run(true, yaw), 64, String(yaw));
  assert.ok([along, -Math.PI / 2 - 0.25].some((yaw) => run(false, yaw) < 64), 'sans la règle du jeu, il tombait');
});

test('index.js pose la règle du jeu avec la garde des chutes, et la mesure', () => {
  assert.match(SRC, /hold: edgeGuard\.installSneakHold\(bot, edgeHeld\)/);
  assert.match(SRC, /_auraEmit\('edge_held'/);
});
