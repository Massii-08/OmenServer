'use strict';
// Le VRAI mineflayer-pathfinder et la VRAIE physique, horloge virtuelle (comme stride.test.js) : un regard posé entre deux ticks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Vec3 } = require('vec3');
const { Physics, PlayerState } = require('prismarine-physics');
const PF = require('mineflayer-pathfinder');
const { installStride } = require('./stride');
const { installSteadyLegs } = require('./steadyLegs');
const { wrapLook } = require('./enderman');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);

// carteC15, l'endroit de la mort : une porte (112, 28, 47) au-dessus de la lave, et le chemin qui la quitte par un saut en
// biais vers (113, 29, 46). x 110 → 114 en colonne, z 45 → 48 en ligne.
const DOOR = {
  30: ['#####', '##..#', '##.##', '#####'],
  29: ['...##', '#... ', '##.##', '...##'],
  28: ['....#', '...##', '##.##', '...##'],
  27: ['....#', '...##', '#####', '#####'],
  26: ['LLLL#', 'LLL##', '#####', '#####'],
};
const door = (x, y, z) => {
  const row = DOOR[y] && DOOR[y][z - 45];
  const c = row ? row[x - 110] : y > 30 && x >= 112 && x <= 113 && z === 46 ? '.' : '#';
  return c === 'L' ? 'lava' : c === '#' ? 'stone' : 'air';
};

function makeBot(world, from, { canDig = false } = {}) {
  const bot = new EventEmitter(); bot.setMaxListeners(0);
  const ctl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const block = (p) => { const f = p.floored(); const b = Block.fromStateId(registry.blocksByName[world(f.x, f.y, f.z)].defaultState, 0); b.position = f; return b; };
  Object.assign(bot, {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, health: 20, food: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => [], slots: [] }, controlState: ctl, blockAt: block, stopDigging() {},
    setControlState: (k, v) => { ctl[k] = v; }, getControlState: (k) => ctl[k], clearControlStates: () => { for (const k in ctl) ctl[k] = false; },
    entity: { position: new Vec3(...from), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, attributes: {}, effects: {}, height: 1.8, width: 0.6, eyeHeight: 1.62 },
    look: async (y) => { bot.entity.yaw = y; }, lookAt: async () => {},
  });
  const real = { getBlock: block };
  bot.physics = Physics(registry, real);
  bot.physics.playerHalfWidth = require('./hitbox').VANILLA_HALF_WIDTH;
  bot.step = () => { bot.physics.simulatePlayer(new PlayerState(bot, ctl), real).apply(bot); bot.emit('physicsTick'); };
  PF.pathfinder(bot);
  installStride(bot, { onEvent: () => {} });
  const m = new PF.Movements(bot); m.canDig = canDig; m.allow1by1towers = false; m.scafoldingBlocks = [];
  bot.pathfinder.setMovements(m);
  return bot;
}

/** Un trajet, `glance(bot, i)` appelé entre deux ticks. */
async function walk(world, from, goal, { steady, glance = () => {}, ticks = 80, floor = 20, canDig, setup = () => {} }) {
  const realNow = performance.now; let t = 0;
  Object.defineProperty(performance, 'now', { value: () => (t += 0.002), configurable: true, writable: true });
  try {
    const bot = makeBot(world, from, { canDig }); setup(bot); const kept = []; let done = false;
    if (steady) assert.strictEqual(installSteadyLegs(bot, (off, air) => kept.push([off, air])), true);
    bot.on('goal_reached', () => { done = true; });
    bot.pathfinder.setGoal(goal);
    let i = 0;
    for (; i < ticks && !done && !bot.entity.isInLava && bot.entity.position.y > floor; i++) { t = Math.max(t, i * 50); bot.step(); await null; glance(bot, i); }
    return { bot, done, ticks: i, kept, lava: bot.entity.isInLava };
  } finally { Object.defineProperty(performance, 'now', { value: realNow, configurable: true, writable: true }); }
}

test('carteC15/NethBot3 4,47 : un regard rendu en plein saut faisait manquer le bloc, dans la lave ; les jambes gardent le chemin', async () => {
  const from = [111.52, 28, 48.41]; const goal = () => new PF.goals.GoalBlock(113, 29, 46);
  const calm = await walk(door, from, goal(), { steady: false });
  assert.ok(calm.done, 'sans personne pour tourner la tête, il passe');
  const burnt = [];
  for (let k = 8; k < 18; k++) {
    const glance = (bot, i) => { if (i >= k && i < k + 3) bot.look(Math.PI / 2); };
    if ((await walk(door, from, goal(), { steady: false, glance })).lava) burnt.push(k);
    const r = await walk(door, from, goal(), { steady: true, glance });
    assert.deepStrictEqual([r.done, r.lava, r.ticks], [true, false, calm.ticks], `regard au tick ${k} : le trajet est le même`);
    assert.ok(r.kept.length > 0 && r.kept.some(([off]) => off > 0.5));
  }
  assert.ok(burnt.length > 0, 'témoin : sans la règle, il tombe dans la lave');
});

test('en l air, case suivante à creuser : le pathfinder se tait jusqu au sol, le cap d avant tient tout le saut', () => {
  const flat = (x, y) => (y < 64 ? 'stone' : 'air');
  const jump = (steady, glance) => {
    const bot = makeBot(flat, [0.5, 64, 0.5]); let i = 0;
    bot.pathfinder.isMoving = () => true;
    bot.on('physicsTick', () => {
      if (i < 6) { bot.look(-Math.PI / 2); bot.setControlState('forward', true); bot.setControlState('sprint', true); }
      bot.setControlState('jump', i === 5);
    });
    if (steady) installSteadyLegs(bot);
    for (; i < 16; i++) { bot.step(); if (glance && i === 8) bot.look(Math.PI / 2); }
    return bot.entity.position;
  };
  const calm = jump(false, false);
  assert.ok(jump(false, true).x < calm.x - 0.3, 'témoin : le saut est coupé');
  assert.deepStrictEqual(jump(true, true), calm);
});

test('à la main, hors trajet : tourner la tête, c est changer de direction, tout de suite', () => {
  const flat = (x, y) => (y < 64 ? 'stone' : 'air');
  const go = (steady) => {
    const bot = makeBot(flat, [0.5, 64, 0.5]);
    if (steady) installSteadyLegs(bot, () => assert.fail('aucun trajet'));
    bot.look(0); bot.setControlState('forward', true);
    for (let i = 0; i < 10; i++) bot.step();
    bot.look(Math.PI / 2);
    for (let i = 0; i < 10; i++) bot.step();
    return bot.entity.position;
  };
  assert.deepStrictEqual(go(true), go(false));
  assert.ok(go(true).x < -0.5);
});

test('un trajet lâché ou une téléportation entre deux ticks : le nouveau cap vaut aussitôt', async () => {
  const flat = (x, y) => (y < 64 ? 'stone' : 'air');
  for (const cut of [(bot) => bot.pathfinder.setGoal(null), (bot) => bot.emit('forcedMove')]) {
    let x = null;
    const r = await walk(flat, [0.5, 64, 0.5], new PF.goals.GoalBlock(0, 64, 12), { steady: true, ticks: 16, glance: (bot, i) => {
      if (i === 14) { cut(bot); x = bot.entity.position.x; bot.look(-Math.PI / 2); bot.setControlState('forward', true); }
    } });
    assert.ok(r.bot.entity.position.x > x + 0.05, String(r.bot.entity.position));
  }
});

// siteC3, NethBot2 à 5,01 et 5,29 min : arrivé vers l'est sur une corniche d'un bloc (68, 17, 114), il creuse au nord.
// `gone` = les blocs déjà creusés.
const ledge = (gone) => (x, y, z) => {
  if (gone.has(`${x},${y},${z}`)) return 'air';
  const solid = y <= 2 || (z <= 113 && x <= 68 && y <= 40) || (z === 114 && x >= 60 && ((x <= 67 && y <= 15) || (x === 68 && y <= 16)));
  return solid ? 'stone' : 'air';
};

/** `bot.dig` comme mineflayer : la tête se tourne d'un coup vers le bloc (après la pioche en main, donc ENTRE deux ticks), */
/** quelques ticks passent, le bloc disparaît, `blockUpdate`. */
function addDig(bot, gone, onDug) {
  bot.dig = async (block) => {
    await null;
    const d = block.position.offset(0.5, 0.5, 0.5).minus(bot.entity.position.offset(0, bot.entity.eyeHeight, 0));
    await bot.look(Math.atan2(-d.x, -d.z), Math.atan2(d.y, Math.hypot(d.x, d.z)), true);
    await new Promise((resolve) => {
      let n = 4;
      const tick = () => { if (--n === 0) { bot.removeListener('physicsTick', tick); resolve(); } };
      bot.on('physicsTick', tick);
    });
    const { x, y, z } = block.position;
    gone.add(`${x},${y},${z}`);
    bot.emit('blockUpdate', block, bot.blockAt(block.position));
    onDug();
  };
}

test('siteC3/NethBot2 5,01 : après avoir creusé, la tête est déjà sur le cap du pas suivant ; le saut part bien au nord', async () => {
  const gone = new Set(); let digs = 0; let headAtEnd = null; let asked = null; let low = 99; const xs = [];
  const r = await walk(ledge(gone), [65.5, 16, 114.5], new PF.goals.GoalBlock(68, 18, 113), {
    steady: true, ticks: 200, floor: 12, canDig: true,
    setup: (bot) => {
      const look = bot.look;
      bot.look = (yaw, pitch, force) => { if (digs === 2 && asked === null && !force) asked = yaw; return look(yaw, pitch, force); };
      addDig(bot, gone, () => { digs++; headAtEnd = bot.entity.yaw; });
      const m = bot.pathfinder.movements;
      m.safeToBreak = (b) => b.position.x === 68 && (b.position.y === 18 || b.position.y === 19) && b.position.z === 113;
      bot.pathfinder.setMovements(m);
    },
    glance: (bot) => { low = Math.min(low, bot.entity.position.y); if (digs === 2) xs.push(bot.entity.position.x); },
  });
  assert.strictEqual(digs, 2, 'la scène : les deux blocs de la corniche sont creusés');
  assert.strictEqual(asked, headAtEnd, 'la scène : le pathfinder redemande exactement le cap que la tête a déjà');
  assert.ok(low >= 16, `jamais sous la corniche : y = ${low}`);
  assert.ok(r.done, String(r.bot.entity.position));
  assert.ok(xs.every((x) => x >= 68.2 && x <= 68.8), `droit au nord : x de ${Math.min(...xs)} à ${Math.max(...xs)}`);
});

test('enderman.js reconnaît encore son enveloppe sous celle-ci : pas de couche de plus à la réapparition', () => {
  const bot = makeBot(door, [111.5, 28, 48.5]);
  const orig = wrapLook(bot);
  assert.strictEqual(typeof orig, 'function');
  installSteadyLegs(bot);
  const look = bot.look;
  wrapLook(bot);
  assert.strictEqual(bot.look, look);
  installSteadyLegs(bot);
  assert.strictEqual(bot.look, look);
  const bare = { look };
  assert.strictEqual(installSteadyLegs(bare), false);
  assert.strictEqual(bare.look, look);
});

test('idempotent, et rien sans physique', () => {
  assert.strictEqual(installSteadyLegs({}), false);
  const bot = makeBot(door, [111.5, 28, 48.5]); installSteadyLegs(bot);
  const f = bot.physics.simulatePlayer;
  assert.strictEqual(installSteadyLegs(bot), true);
  assert.strictEqual(bot.physics.simulatePlayer, f);
});

test('index.js : branché après tout ce qui choisit un cap, et compté au plus une fois par minute', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const last = src.indexOf("bot.on('physicsTick', edgeGuardTick)");
  assert.ok(last > 0 && src.indexOf('installSteadyLegs(bot, legsKept)') > last);
  const body = src.match(/^let _legsKept = [^\n]+$/m)[0] + '\n' + src.match(/^function legsKept\([\s\S]*?^\}$/m)[0];
  const events = []; let now = 1e6;
  const sb = { emit: (e) => events.push(e), Date: { now: () => now }, Math };
  vm.createContext(sb); vm.runInContext(body, sb);
  for (let i = 0; i < 50; i++) { vm.runInContext(`legsKept(${i ? 0.1 : Math.PI}, ${i < 5})`, sb); now += 100; }
  now += 60000; vm.runInContext('legsKept(1, true)', sb);
  assert.deepStrictEqual(events.map((e) => [e.type, e.n, e.air, e.deg]), [['legs_kept', 1, 1, 180], ['legs_kept', 50, 5, 57]]);
});
