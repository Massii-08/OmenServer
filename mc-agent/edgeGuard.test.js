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
/** Un corps dans la vraie physique : `world(x, y, z)` rend le bloc, `press` les touches à chaque tick. `live` : des touches comme `bot.controlState`, des accesseurs. */
function body(world, { x, z, yaw = -Math.PI / 2, y = 64, hold = true, onHold, free, live = false }) {
  const data = require('minecraft-data')('1.21.4');
  const Block = require('prismarine-block')('1.21.4');
  const { Physics, PlayerState } = require('prismarine-physics');
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(data.blocksByName[world(f.x, f.y, f.z).name].defaultState, 0); b.position = f; return b; };
  const w = { getBlock: block };
  const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const face = {}; for (const k of Object.keys(control)) Object.defineProperty(face, k, { get: () => control[k] });
  const handlers = { physicsTick: [], forcedMove: [] };
  const bot = { version: '1.21.4', health: 20, blockAt: block, physics: Physics(data, w), pathfinder: { isBuilding: () => false }, inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    on: (t, f) => handlers[t].push(f), prependListener: (t, f) => handlers[t].unshift(f),
    setControlState: (k, v) => { control[k] = v; }, getControlState: (k) => control[k],
    entity: { position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw, pitch: 0, attributes: {}, effects: {}, metadata: [] } };
  bot.physics.playerHalfWidth = require('./hitbox').VANILLA_HALF_WIDTH;
  if (hold) assert.strictEqual(E.installSneakHold(bot, onHold, free), true);
  const tick = (press = {}, after = () => {}) => {
    Object.assign(control, press);
    const st = new PlayerState(bot, live ? face : control);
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

test('debout, ou en l air, la règle du bord ne joue pas : une chute permise se fait, une chute trop haute est freinée avant', () => {
  assert.ok(body(cliff(5), { x: 1.5, z: 0.5 }).run(200, { forward: true }).y < 64);
  assert.ok(body(cliff(5), { x: 1.5, z: 0.5 }).run(200, { forward: true, sneak: true, jump: true, sprint: true }).y < 64, 'un saut voulu part, quand la chute est permise');
  // Joué d'avance, le trajet se croyait ramené sur son appui (« centre ») : le frein annonçait « rien à craindre » au pas même où il tombait.
  for (const keys of [{ forward: true }, { forward: true, sprint: true }]) assert.strictEqual(body(cliff(27), { x: 1.5, z: 0.5 }).run(200, keys).y, 64);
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

// ─── POSER UN PONT (24/12, carteE20/NethBot2 6,00, carteC15/NethBot2 7,79, carteC11/NethBot1 16,75 : 26, 23 et 15 blocs de chute) ───
/** Le `fullStop` du pathfinder : il relâche tout, l'accroupi compris, PUIS recentre le bot dans la case de son centre. */
const fullStop = (b) => (bot) => { for (const k in b.control) b.control[k] = false; const { position: p, velocity: v } = bot.entity; v.x = 0; v.z = 0; p.x = Math.floor(p.x) + 0.5; p.z = Math.floor(p.z) + 0.5; };

test('fullStop au bord, en posant un pont : relâché debout au-dessus du vide, il revient sur son appui', () => {
  for (const hold of [false, true]) {
    const held = [];
    const b = body(cliff(27), { x: 1.5, z: 0.5, hold, free: () => true, onHold: (why) => held.push(why) });   // `free` : une pose est en cours
    b.run(120, { forward: true, sneak: true });
    const x = b.bot.entity.position.x;
    assert.ok(x > 3, 'le centre est déjà au-dessus du vide');
    b.tick({}, fullStop(b));
    assert.strictEqual(b.bot.entity.position.x, 3.5, 'recentré dans la case du vide');
    const p = b.run(40);
    assert.deepStrictEqual([p.y === 64, held], [hold, hold ? ['centre'] : []], String(p));
    if (hold) assert.strictEqual(p.x, x, 'là où il tenait');
  }
});

test('une pose commence au bord : l accroupi que la bibliothèque vient de prendre n est pas relâché par la garde', () => {
  const b = body(cliff(27), { x: 1.5, z: 0.5 });
  let building = false; b.bot.pathfinder.isBuilding = () => building;
  const sb = { bot: b.bot, edgeGuard: E, _lavaExit: null, _edgeSneak: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), _auraEmit: () => {}, edgeHeld: () => {}, swallow: (c, e) => { throw e; } };
  vm.createContext(sb); vm.runInContext(SRC.match(/^function edgeGuardTick\(\) \{[\s\S]*?^\}$/m)[0], sb);
  b.bot.on('physicsTick', () => { if (building) Object.assign(b.control, { sneak: true, back: true }); });      // moveToEdge : à reculons, accroupi
  b.bot.on('physicsTick', () => vm.runInContext('edgeGuardTick()', sb));
  b.run(60, { forward: true });
  assert.deepStrictEqual([sb._edgeSneak, b.control.sneak], [true, true], 'la garde le tient au bord');
  building = true; b.bot.entity.yaw = Math.PI / 2; fullStop(b)(b.bot);                                           // le dos au vide
  b.tick();
  assert.strictEqual(b.control.sneak, true, 'elle est à la bibliothèque maintenant');
  assert.strictEqual(b.run(60).y, 64);
});

test('pendant une pose, debout, une touche tenue ne le fait pas sortir du bord', () => {
  const b = body(cliff(27), { x: 2.6, z: 0.5, yaw: Math.PI / 2 });
  b.bot.pathfinder.isBuilding = () => true;
  b.run(3);
  assert.strictEqual(b.run(60, { back: true, sprint: true }).y, 64);
});

test('sauter sur place pour poser un bloc sous ses pieds, sprint encore tenu : il retombe sur sa tour', () => {
  const tower = (x, y, z) => (x === 2 && z === 0 && y < 64 ? STONE : y < 37 ? STONE : AIR);                 // un bloc de large, vingt-sept de haut
  // `live` : des touches qu'Object.assign ne copie pas. Le labo les donne ainsi : la position devenait NaN (carte E, -54,21,-29).
  for (const [hold, stays, live] of [[false, false], [true, true], [true, true, true]]) {
    const held = []; const b = body(tower, { x: 2.5, z: 0.5, hold, live, onHold: (why) => held.push(why) });
    b.bot.pathfinder.isBuilding = () => true;
    b.run(3); let top = 64;
    const p = b.run(40, { jump: true, sprint: true }, (bot) => { top = Math.max(top, bot.entity.position.y); });
    assert.strictEqual(p.y >= 64, stays, 'la bibliothèque le lançait d un cinquième de bloc par tick vers l avant : ' + p);
    if (hold) assert.deepStrictEqual([top > 65, held, p.x, p.z], [true, [], 2.5, 0.5], 'il monte bien, et n en bouge pas');
  }
  const far = (hold) => { const b = body(cliff(27), { x: -3.5, z: 0.5, hold }); b.run(3); return b.run(12, { forward: true, sprint: true, jump: true }).x; };
  assert.strictEqual(far(true), far(false), 'en avant, le saut lancé garde tout son élan');
});

test('recentré par fullStop : une marche se descend toujours, et un trajet simulé la descend aussi', () => {
  const step = cliff(1);
  const b = body(step, { x: 2.9, z: 0.5 });
  b.run(5, { forward: true });
  b.tick({}, fullStop(b));
  assert.ok(b.run(30, { forward: true }).y === 63, 'il repart et descend');
  const s = body(step, { x: 2.9, z: 0.5 }); s.run(3);
  const st = new s.PlayerState(s.bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
  st.pos.x = 3.5;                                          // un trajet essayé d'avance part d'où il veut
  s.bot.physics.simulatePlayer(st, s.w);
  assert.ok(st.pos.y < 64 && st.pos.x >= 3.5, String(st.pos));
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
  assert.match(SRC, /hold: edgeGuard\.installSneakHold\(bot, edgeHeld, \(\) => !!_lavaExit\)/);
  assert.match(SRC, /_auraEmit\('edge_held'/);
});

// ─── LE SAUT AU COIN DU VIDE (24/12, carte B, (72, 82, 29) : carteB16/NethBot1 1,00, carteB17/NethBot1 0,81, carteB18/NethBot3 1,09, 20 PV → 4) ───
const LEAVES = B('oak_leaves', true);
/**
 * Le coin : on vient de (0, 64, 0), on va en (1, 64, -1) en diagonale. (1, ·, 0) est un mur de `wall` blocs, (0, ·, -1) un vide de `depth`
 * blocs : le corps, repoussé par le mur, passe au-dessus. `roof` : des feuilles deux blocs plus haut, un saut n'y prend aucune hauteur.
 */
const corner = (depth, { wall = 1, roof = true, fill = STONE } = {}) => (x, y, z) => {
  if (roof && y === 66) return LEAVES;
  if (z >= 0) return y < 64 + (x >= 1 ? wall : 0) ? STONE : AIR;
  return x >= 1 ? (y < 64 ? STONE : AIR) : y < 64 - depth ? fill : AIR;
};

test('le vrai pathfinder : pas de diagonale qui frôle un mur au-dessus d un vide profond ou de la lave', () => {
  const cuts = (w, hp) => moves(w, hp).getNeighbors({ x: 0, y: 64, z: 0, remainingBlocks: 0 }).filter((n) => n.x === 1 && n.z === -1 && !n.parkour).length > 0;
  assert.strictEqual(cuts(corner(19)), true, 'd origine : la bibliothèque ne regarde pas ce qu il y a sous le coin');
  assert.strictEqual(cuts(corner(19), 20), false);
  assert.strictEqual(cuts(corner(1, { fill: LAVA }), 20), false);
  assert.strictEqual(cuts(corner(4), 5), false, 'blessé, quatre blocs suffisent');
  assert.strictEqual(cuts(corner(4), 20), true, 'en forme, une petite marche ne compte pas');
  assert.strictEqual(cuts(corner(19, { wall: 0 }), 20), true, 'sans mur, le corps garde toujours un appui');
  const beam = (x, y, z) => (x === 0 && z === -1 && y === 64 ? STONE : corner(19, { wall: 2 })(x, y, z));
  assert.strictEqual(cuts(beam, 20), false, 'un coin à creuser au-dessus du vide : une fois creusé, c est le même');
});

/** Le VRAI pathfinder, la foulée, la garde et la vraie physique, horloge virtuelle. `filter` : la garde des chutes sur ses Movements. */
async function trek(terrain, from, goal, { filter = true, ticks = 160, hp = 20, blocks = 0, lag = 2, hand = 0, bend = null, think = 0.002 } = {}) {
  const { EventEmitter } = require('node:events'); const { performance } = require('node:perf_hooks');
  const { Physics, PlayerState } = require('prismarine-physics');
  const registry = require('prismarine-registry')('1.21.4'); const Block = require('prismarine-block')(registry);
  const bot = new EventEmitter(); bot.setMaxListeners(0);
  const ctl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const put = new Map(); const world = (x, y, z) => put.get(`${x},${y},${z}`) || terrain(x, y, z);   // les blocs posés, par-dessus le terrain
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(registry.blocksByName[world(f.x, f.y, f.z).name].defaultState, 0); b.position = f; return b; };
  const stack = { type: registry.itemsByName.cobblestone.id, name: 'cobblestone', count: blocks }; const jobs = []; let i = 0;
  Object.assign(bot, {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, health: hp, food: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => (stack.count > 0 ? [stack] : []), slots: [] }, controlState: ctl, blockAt: block, stopDigging() {},
    equip: () => new Promise((r) => (hand ? jobs.push({ at: i + hand, run: r }) : r())),
    // La pose revient `lag` ticks plus tard. Un clic contre de l'air remplit CET air : règle du serveur, et mineflayer attend cinq secondes l'autre case.
    placeBlock: (ref, face) => new Promise((resolve, reject) => jobs.push({ at: i + lag, run: () => {
      const held = block(ref.position).boundingBox === 'block'; const at = held ? ref.position.plus(face) : ref.position; const was = block(at);
      put.set(`${at.x},${at.y},${at.z}`, STONE); stack.count--; bot.emit('blockUpdate', was, block(at));
      if (held) resolve(); else jobs.push({ at: i + 100, run: () => reject(new Error('timeout')) });
    } })),
    setControlState: (k, v) => { if (ctl[k] === v) return; ctl[k] = v; if (k === 'jump' && v) bot.jumpQueued = true; },   // comme mineflayer : le saut demandé reste en file
    getControlState: (k) => ctl[k], clearControlStates: () => { for (const k in ctl) bot.setControlState(k, false); },
    entity: { position: new Vec3(...from), velocity: new Vec3(0, -0.0784, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, attributes: {}, effects: {}, height: 1.8, width: 0.6, eyeHeight: 1.62, metadata: [] },   // −0,0784 : la vitesse d'un corps posé
    look: async (y) => { bot.entity.yaw = y; }, lookAt: async (q) => { const d = q.minus(bot.entity.position); bot.entity.yaw = Math.atan2(-d.x, -d.z); },
  });
  const real = { getBlock: block };
  bot.physics = Physics(registry, real); bot.physics.playerHalfWidth = require('./hitbox').VANILLA_HALF_WIDTH;
  const realNow = performance.now; let t = 0; const held = [];
  Object.defineProperty(performance, 'now', { value: () => (t += think), configurable: true, writable: true });
  try {
    PF.pathfinder(bot); require('./stride').installStride(bot, { onEvent: () => {} });
    const m = new PF.Movements(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = blocks ? [stack.type] : [];
    if (filter) E.installFallGuard(m, world, () => bot.health);
    bot.pathfinder.setMovements(m);
    const sb = { bot, edgeGuard: E, _lavaExit: null, _edgeSneak: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), _auraEmit: () => {}, edgeHeld: (why) => held.push(why), swallow: (c, e) => { throw e; } };
    vm.createContext(sb); vm.runInContext(SRC.match(/^function edgeGuardTick\(\) \{[\s\S]*?^\}$/m)[0], sb);
    E.installSneakHold(bot, (why) => held.push(why));
    bot.on('physicsTick', () => vm.runInContext('edgeGuardTick()', sb));
    let done = false; bot.on('goal_reached', () => { done = true; });
    if (bend) bot.once('path_update', (r) => bend(r.path));   // le premier chemin, faussé
    bot.pathfinder.setGoal(goal);
    for (; i < ticks && !done && bot.entity.position.y > 60; i++) {
      t = Math.max(t, i * 50);
      for (const j of jobs.filter((q) => q.at <= i)) { jobs.splice(jobs.indexOf(j), 1); j.run(); }
      await null; await null; await null; await null;        // les suites de la pose, avant le tick
      bot.physics.simulatePlayer(new PlayerState(bot, ctl), real).apply(bot); bot.emit('physicsTick'); await null; await null; await null;
    }
    return { done, i, y: bot.entity.position.y, held, put: put.size };
  } finally { Object.defineProperty(performance, 'now', { value: realNow, configurable: true, writable: true }); }
}
const near = (x, y, z) => new PF.goals.GoalBlock(x, y, z);

test('accroupi au coin par la garde, le pathfinder essaie de sauter : le saut ne part pas, il reste en haut', async () => {
  const fell = [];
  for (const x of [0.3, 0.4, 0.5, 0.6, 0.7]) for (const z of [0.3, 0.5, 0.7]) if ((await trek(corner(19), [x, 64, z], near(2, 64, -2), { filter: false })).y < 64) fell.push([x, z]);
  assert.deepStrictEqual(fell, []);
});

test('accroupi, touche saut tenue entre deux sauts (plafond bas) : au sol, la règle du bord vaut toujours', () => {
  const low = (x, y, z) => (y === 66 ? STONE : walled('+z')(x, y, z));
  const b = body(low, { x: 2.5, z: 0.5 });
  b.run(20, { sneak: true, right: true });
  b.bot.jumpTicks = 1000;                                  // le délai du jeu, étiré : la touche est tenue, aucun saut ne part
  assert.strictEqual(b.run(200, { forward: true, sneak: true, right: true, jump: true }).y, 64);
});

test('les sauts qui retombent sur du sûr partent toujours : une marche au bord du vide, un petit trou, sur place', async () => {
  const ledge = (x, y, z) => (z !== 0 ? AIR : y < (x >= 3 ? 65 : 64) ? STONE : AIR);                    // une crête d'un bloc de large, une marche à monter
  const up = await trek(ledge, [0.5, 64, 0.5], near(6, 65, 0));
  assert.deepStrictEqual([up.done, up.y, up.held.filter((w) => w === 'jump')], [true, 65, []]);
  const gap = (x, y, z) => (z !== 0 ? AIR : (x === 3 || x === 4) && y > 59 ? AIR : y < 64 ? STONE : AIR);   // deux blocs de vide, quatre de profondeur
  const over = await trek(gap, [0.5, 64, 0.5], near(7, 64, 0));
  assert.deepStrictEqual([over.done, over.y, over.held.filter((w) => w === 'jump')], [true, 64, []]);
  const b = body(cliff(27), { x: 2.9, z: 0.5 }); let top = 64;
  b.run(3); b.run(14, { jump: true }, (bot) => { top = Math.max(top, bot.entity.position.y); });
  assert.ok(top > 65, 'sauter sur place au bord ne fait tomber personne');
});

test('un saut posé entre deux ticks (déblocage) : retenu au-dessus de 27 blocs, libre au-dessus de trois ou vers l autre bord', () => {
  const leap = (world, free, live) => {
    const held = []; const b = body(world, { x: 2.2, z: 0.5, onHold: (why) => held.push(why), free, live });
    b.run(3); b.run(40, { forward: true, sprint: true, jump: true });
    return [b.bot.entity.position.y >= 64 && b.bot.entity.position.x > 2, held.includes('jump')];
  };
  assert.deepStrictEqual(leap(cliff(27)), [true, true]);
  assert.deepStrictEqual(leap(cliff(27), undefined, true), [true, true], 'les touches de bot.controlState');
  assert.deepStrictEqual(leap(cliff(1, LAVA)), [true, true], 'la lave aussi');
  assert.deepStrictEqual(leap(cliff(3)), [false, false]);
  assert.deepStrictEqual(leap((x, y) => (x >= 3 && x <= 4 ? (y < 40 ? STONE : AIR) : y < 64 ? STONE : AIR)).slice(1), [false], 'il atteint l autre bord');
  assert.deepStrictEqual(leap(cliff(27), () => true), [false, false], 'une fuite en cours : on ne retient pas');
  const pool = (d) => (x, y) => (x >= 3 && y === 64 - d ? WATER : cliff(d)(x, y));
  for (let d = 8; d <= 20; d++) assert.deepStrictEqual(leap(pool(d)), [false, false], `en forme, un bassin à ${d} blocs : l eau amortit, il peut y sauter`);
});

// ─── UN PONT EN ENTIER (24/12, carteE20/NethBot2 6,00, carteC15/NethBot2 7,79, carteC11/NethBot1 16,75) ───
test('un pont de six blocs au-dessus de 27 blocs de vide : il arrive, sans tomber ni poser contre l air, en moins de 1,3 s par bloc', async () => {
  const ravine = (x, y) => (x >= 3 && x <= 8 ? (y < 37 ? STONE : AIR) : y < 64 ? STONE : AIR);
  const bad = [];
  for (const x of [0.5, 2.3, 2.7, 3.1, 3.25]) for (const z of [0.3, 0.5, 0.8]) for (const lag of [1, 3]) {
    const r = await trek(ravine, [x, 64, z], near(11, 64, 0), { blocks: 32, lag, ticks: 600 });
    if (!r.done || r.y !== 64 || r.put !== 6 || r.i > 40 + 6 * 26) bad.push(JSON.stringify({ x, z, lag, done: r.done, y: r.y, put: r.put, s: r.i / 20 }));
  }
  assert.deepStrictEqual(bad, []);
});

// labo, carte E, -57,25,-27 (24/12) : la prise en main dure un tick. Une de trop refait la pose finie, et sa fin efface la pose suivante : la bibliothèque
// croit le bloc posé, avance, et la pose d'après s'appuie sur du vide. Accroupi au bord, à reculons, il l'attendait sans fin.
test('une pose qui s appuie sur du vide : il ne reste pas au bord, il refait son chemin et finit le pont', async () => {
  const ravine = (x, y) => (x >= 3 && x <= 8 ? (y < 37 ? STONE : AIR) : y < 64 ? STONE : AIR);
  const bad = [];
  for (const x of [0.5, 2.3, 2.7, 3.25]) for (const z of [0.3, 0.5, 0.8]) for (const lag of [1, 2, 3]) {
    const r = await trek(ravine, [x, 64, z], near(11, 64, 0), { blocks: 32, lag, hand: 1, ticks: 600 });
    if (!r.done || r.y !== 64) bad.push(JSON.stringify({ x, z, lag, done: r.done, y: r.y, put: r.put, s: r.i / 20 }));
  }
  assert.deepStrictEqual(bad, []);
});

test('à reculons, arrêté au bord, devant un bloc hors d atteinte : une demi-seconde, puis un nouveau chemin', async () => {
  const ravine = (x, y) => (x >= 3 && x <= 8 ? (y < 37 ? STONE : AIR) : y < 64 ? STONE : AIR);
  // L'appui de la première pose un bloc trop loin, dans le vide : comme si le bloc posé juste avant avait disparu.
  const far = (path) => { path.find((n) => n.toPlace.length).toPlace[0].x++; };
  for (const x of [0.5, 2.3, 2.7]) {
    const r = await trek(ravine, [x, 64, 0.5], near(11, 64, 0), { blocks: 32, ticks: 600, bend: far });
    assert.deepStrictEqual([r.done, r.y, r.put], [true, 64, 6], `départ ${x}`);
    assert.ok(r.i <= 40 + 6 * 26 + 30, `départ ${x} : ${r.i / 20} s`);
  }
});

// ─── UNE STALAGMITE EN BAS (24/12, grotte de la carte E : carteE16/NethBot1 4,81, carteE21/NethBot3 3,3 : 16 et 12 PV d un coup) ───
const SPIKE = Object.assign(B('pointed_dripstone', true), { getProperties: () => ({ thickness: 'tip', vertical_direction: 'up', waterlogged: false }) });
/** Le plateau de `cliff`, une pointe au fond du trou, sur sa pierre. */
const spiked = (depth) => (x, y) => (x >= 3 && y === 63 - depth ? SPIKE : cliff(depth)(x, y));

test('au-dessus d une stalagmite, la garde compte la chute doublée, comme le jeu', () => {
  assert.deepStrictEqual(E.below((x, y) => spiked(5)(x, y), 3, 64, 0), { depth: 5, on: 'spike' });
  const at = (world, hp) => E.edgeHazard({ blockAt: world, pos: { x: 2.7, y: 64, z: 0.5 }, vel: { x: 0.2, z: 0 }, hp });
  assert.deepStrictEqual([at(cliff(5), 20), at(spiked(5), 20), at(spiked(3), 20)], [null, 'fall', 'fall'], 'cinq blocs : 2 PV sur la pierre, 9 sur la pointe');
  assert.deepStrictEqual([at(spiked(2), 20), at(spiked(2), 6), at(spiked(1), 6), at(cliff(3), 6)], [null, 'fall', 'fall', null], 'blessé : rien qui coûte');
  assert.strictEqual(at(spiked(0), 6), null, 'de plain-pied, elle ne fait rien');
});

test('le vrai pathfinder : il ne se pose sur une stalagmite ni en descendant, ni en diagonale, ni en creusant, ni d un saut', () => {
  for (const depth of [1, 2, 3]) {
    assert.strictEqual(falls(moves(spiked(depth))).length, falls(moves(cliff(depth), 20)).length, 'd origine, c est un sol comme un autre');
    assert.deepStrictEqual(falls(moves(spiked(depth), 20)), [], `${depth} blocs plus bas`);
  }
  assert.ok(falls(moves(spiked(0), 20)).some((n) => n.y === 64), 'de plain-pied, il passe');
  const thin = (x, y) => (y === 63 ? STONE : y > 63 ? AIR : y === 60 ? SPIKE : y < 60 ? STONE : AIR);              // une dalle, la pointe dessous
  const down = (m) => m.getNeighbors(Object.assign({}, node)).filter((n) => n.x === 2 && n.z === 0 && n.y < 64);
  assert.deepStrictEqual([down(moves(thin)).length, down(moves(thin, 20)).length], [1, 0]);
  const gap = (x, y) => (x === 3 ? (y < 60 ? STONE : AIR) : x === 4 && y === 63 ? SPIKE : y < 64 ? STONE : AIR);
  const jump = (m) => falls(m).some((n) => n.x === 4 && n.parkour);
  assert.deepStrictEqual([jump(moves(gap)), jump(moves(gap, 20))], [true, false], 'un saut retombe toujours de plus haut');
});

test('vraie physique : en marchant, en courant, en sautant, il ne tombe pas de trois blocs sur une stalagmite', () => {
  const out = (world, keys, hold) => {
    const held = []; const b = body(world, { x: 1.5, z: 0.5, hold, onHold: (why) => held.push(why) });
    b.run(3); return [b.run(60, keys).y < 64, held.length > 0];
  };
  for (const keys of [{ forward: true }, { forward: true, sprint: true }, { forward: true, sprint: true, jump: true }]) {
    const say = JSON.stringify(keys);
    assert.deepStrictEqual(out(spiked(3), keys, false), [true, false], say);
    assert.deepStrictEqual(out(spiked(3), keys, true), [false, true], say);
    assert.deepStrictEqual(out(cliff(3), keys, true), [true, false], 'sur la pierre, trois blocs ne coûtent rien : ' + say);
  }
});

// ─── SAUTER D'UN REBORD DE TROIS BLOCS, C'EST TOMBER DE 4,25 (25/12) ───
// siteB14/NethBot3 40,38 : 1 PV, en route vers un troupeau, un rebord de trois blocs et la touche saut tenue : mort, 306 points de butin par terre.
// site11/NethBot3 20,67 : 2,4 PV, il lui en reste 0,4, et il meurt douze secondes plus tard.
/** Il va vers le vide, touches tenues. → [le plus bas qu'il touche, la pire chute : un PV par bloc au-delà de trois, depuis le sommet du saut]. */
const dropOff = (hp, keys, depth) => {
  const b = body(cliff(depth), { x: 1.5, z: 0.5 }); b.bot.health = hp; let low = 64, top = 64, hurt = 0;
  b.run(3); b.run(60, keys, (bot) => {
    const { position: { y }, onGround } = bot.entity;
    top = Math.max(top, y);
    if (onGround) { low = Math.min(low, y); hurt = Math.max(hurt, Math.ceil(top - y - 3 - 1e-6)); top = y; }   // en bas, la touche saut tenue, il rebondit
  });
  return [low, hurt];
};
test('presque mort, il descend d un rebord en marchant : en sautant, la chute fait mal', () => {
  const hop = { forward: true, sprint: true, jump: true };
  for (const hp of [1, 2.4, 4]) assert.deepStrictEqual(dropOff(hp, hop, 3), [61, 0], hp + ' PV');
  assert.deepStrictEqual(dropOff(2, hop, 2), [62, 0], 'deux blocs aussi : 3,25 de chute');
  assert.deepStrictEqual(dropOff(2, { forward: true, sprint: true }, 3), [61, 0], 'en courant, comme avant');
  assert.deepStrictEqual(dropOff(8, hop, 3), [61, 2], 'à 8 PV, il lui en reste 6 : comme avant');
  const up = body((x, y) => (y < (x >= 3 ? 65 : 64) ? STONE : AIR), { x: 1.5, z: 0.5 }); up.bot.health = 1; let high = 64;
  up.run(3); up.run(40, hop, (bot) => { if (bot.entity.onGround) high = Math.max(high, bot.entity.position.y); });
  assert.strictEqual(high, 65, 'une marche se monte toujours');
});

test('edgeGuardTick : ce saut-là est lâché, sans s accroupir au bord', () => {
  const b = body(cliff(3), { x: 2.6, z: 0.5 }); b.bot.health = 1; b.run(3);
  Object.assign(b.control, { forward: true, sprint: true, jump: true });
  const held = [];
  const sb = { bot: b.bot, edgeGuard: E, _lavaExit: null, _edgeSneak: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), _auraEmit: (t, o) => held.push(o.hazard), edgeHeld: (why) => held.push(why), swallow: (c, e) => { throw e; } };
  vm.createContext(sb); vm.runInContext(SRC.match(/^function edgeGuardTick\(\) \{[\s\S]*?^\}$/m)[0], sb);
  vm.runInContext('edgeGuardTick()', sb);
  assert.deepStrictEqual([b.control.jump, b.control.sneak, b.control.forward, held], [false, false, true, ['jump']]);
});

// ─── LONGER LA LAVE (24/12, carte C : carteC20/NethBot3 2,87, carteC18/NethBot2 3,63, carteC19/NethBot3 4,14) ───
const burning = (b) => E.burns((x, y, z) => b.w.getBlock(new Vec3(x, y, z)), b.bot.entity.position);
/** Il court vers −x depuis (6.5, 64). → { burnt, x, y, t } */
const dash = (world, { keys = { forward: true, sprint: true }, ticks = 80, hold = true, z = 0.5, x = 6.5 } = {}) => {
  const held = []; const b = body(world, { x, z, yaw: Math.PI / 2, hold, onHold: (why) => held.push(why) }); let burnt = false;
  b.run(3); b.run(ticks, keys, () => { burnt = burnt || burning(b); });
  const p = b.bot.entity.position; return { burnt, x: p.x, y: p.y, held };
};

test('au sprint droit sur la lave, de plain-pied ou une marche plus bas : il s arrête avant de la toucher', () => {
  const flat = (x, y) => (y < 64 ? STONE : x < 0 && y === 64 ? LAVA : AIR);
  const step = (x, y) => (x >= 1 ? (y < 64 ? STONE : AIR) : y < 63 ? STONE : x < 0 && y === 63 ? LAVA : AIR);   // carteC20 : la marche d un bloc, la coulée contre elle
  for (const world of [flat, step]) {
    assert.strictEqual(dash(world, { hold: false }).burnt, true, 'd origine, il y entrait');
    const r = dash(world);
    assert.deepStrictEqual([r.burnt, r.held.includes('lava')], [false, true], JSON.stringify(r));
    assert.ok(r.x < 1.4, 'il va jusqu au bord : ' + r.x);
  }
  const down = dash(step, { keys: { forward: true }, ticks: 200 });
  assert.deepStrictEqual([down.burnt, down.y], [false, 63], 'au pas, il descend la marche sans la toucher');
});

// ─── TOUCHÉ AU BORD (24/12, siteC5/NethBot2 8,05 : une flèche le soulève au bout de sa corniche, 16,6 blocs, 14,1 PV → 1,1) ───
test('soulevé par un coup au bord du vide : tant que ses pieds sont à hauteur de son appui, il revient dessus en l air', () => {
  for (const [x, a] of [[2.1, 0], [2.4, 0.6], [2.4, -0.6], [2.65, 0], [2.65, 0.6]]) {
    const end = (hold, held = []) => {
      const b = body(cliff(27), { x, z: 0.5, hold, onHold: (why) => held.push(why) }); b.run(3);
      b.bot.entity.velocity = new Vec3(0.4 * Math.cos(a), 0.4, 0.4 * Math.sin(a));       // le recul du jeu : 0,4 bloc par tick, et autant vers le haut
      const p = b.run(44); return [p.y === 64, held.includes('fall')];
    };
    assert.deepStrictEqual([end(false), end(true)], [[false, false], [true, true]], `x ${x}, angle ${a}`);
  }
});

test('courir le long de la lave ne ralentit pas, et une pente raide se descend sans chute de plus de six blocs', () => {
  const beside = (x, y, z) => (y < 64 ? STONE : z < 0 && y === 64 ? LAVA : AIR);
  const dry = (x, y) => (y < 64 ? STONE : AIR);
  const [a, b] = [dash(beside, { ticks: 30 }), dash(dry, { ticks: 30 })];
  assert.deepStrictEqual([a.burnt, a.held], [false, []]); assert.strictEqual(a.x, b.x);
  const slope = (x, y) => (y < (x >= 3 ? 90 : 90 - 3 * Math.min(3 - x, 7)) ? STONE : AIR);                // trois blocs par bloc : la case d après n est jamais trop basse
  const worst = (hold) => {
    const p = body(slope, { x: 6.5, y: 90, z: 0.5, yaw: Math.PI / 2, hold }); let from = 90; let most = 0;
    p.run(3); p.run(120, { forward: true, sprint: true }, (bot) => { const e = bot.entity; if (e.onGround) { most = Math.max(most, from - e.position.y); from = e.position.y; } });
    return { most, y: p.bot.entity.position.y };
  };
  assert.ok(worst(false).most > 6, 'd origine, l élan l emportait : ' + JSON.stringify(worst(false)));
  const r = worst(true); assert.ok(r.most <= 6 && r.y < 90, JSON.stringify(r));
});
