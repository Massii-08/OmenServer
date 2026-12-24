'use strict';
// Le VRAI mineflayer-pathfinder et la VRAIE physique sur de petits terrains, avec et sans la foulée. L'horloge est
// virtuelle (50 ms par tick, un peu plus à chaque lecture) : le calcul par tranches et les délais sont reproductibles.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Vec3 } = require('vec3');
const { Physics, PlayerState } = require('prismarine-physics');
const PF = require('mineflayer-pathfinder');
const { installStride, glides, stillAhead } = require('./stride');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);
const KIND = {};
const make = (name) => KIND[name] || (KIND[name] = registry.blocksByName[name].defaultState);

/** `world(x,y,z)` → nom de bloc. `ghost(x,y,z)` : mur que seule la physique connaît (désync, rive trop haute…). */
function makeBot(world, from, ghost = null) {
  const bot = new EventEmitter(); bot.setMaxListeners(0);
  const ctl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const block = (p, name) => { const f = p.floored(); const b = Block.fromStateId(make(name || world(f.x, f.y, f.z)), 0); b.position = f; return b; };
  Object.assign(bot, {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, health: 20, food: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => [], slots: [] }, controlState: ctl, blockAt: (p) => block(p), stopDigging() {},
    setControlState: (k, v) => { ctl[k] = v; }, getControlState: (k) => ctl[k], clearControlStates: () => { for (const k in ctl) ctl[k] = false; },
    entity: { position: new Vec3(from[0], from[1], from[2]), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, height: 1.8, width: 0.6, attributes: {}, effects: {}, metadata: [] },
    look: async (y) => { bot.entity.yaw = y; }, lookAt: async () => {},
  });
  const real = { getBlock: (p) => { const f = p.floored(); return ghost && ghost(f.x, f.y, f.z) ? block(p, 'stone') : block(p); } };
  bot.physics = Physics(registry, real);
  bot.step = () => { bot.physics.simulatePlayer(new PlayerState(bot, ctl), real).apply(bot); bot.emit('physicsTick'); };
  PF.pathfinder(bot);
  const m = new PF.Movements(bot); m.canDig = false; m.allow1by1towers = false;
  bot.pathfinder.setMovements(m);
  return bot;
}

async function walk(world, from, goal, { stride = false, ticks = 600, ghost = null, perRead = 0.002, stop = () => false, setup = () => {} } = {}) {
  const realNow = performance.now; let t = 0;
  Object.defineProperty(performance, 'now', { value: () => (t += perRead), configurable: true, writable: true });
  try {
    const bot = makeBot(world, from, ghost); const ev = [], resets = {}; let done = false, hits = 0;
    setup(bot);
    if (stride) installStride(bot, { onEvent: (type, o) => ev.push(Object.assign({ type }, o)) });
    bot.on('path_reset', (why) => { resets[why] = (resets[why] || 0) + 1; });
    bot.on('goal_reached', () => { done = true; });
    bot.pathfinder.setGoal(goal);
    let i = 0;
    for (; i < ticks && !done && !stop(bot); i++) {
      t = Math.max(t, i * 50); bot.step(); await null;
      if (bot.entity.isCollidedHorizontally) hits++;
    }
    return { done, ticks: i, hits, resets, ev, bot };
  } finally { Object.defineProperty(performance, 'now', { value: realNow, configurable: true, writable: true }); }
}
const flat = (top = 64) => (x, y) => (y < top ? 'stone' : 'air');
const node = (x, y, z) => Object.assign(new Vec3(x, y, z), { toBreak: [], toPlace: [] });

test('des marches espacées : sautées en courant, sans percuter la face', async () => {
  const steps = (x, y) => (y < 64 + Math.floor(x / 7) ? 'stone' : 'air');
  const goal = () => new PF.goals.GoalNearXZ(40, 0, 1);
  const old = await walk(steps, [0.5, 64, 0.5], goal());
  const neu = await walk(steps, [0.5, 64, 0.5], goal(), { stride: true });
  assert.ok(old.done && neu.done);
  assert.ok(old.hits >= 5, `témoin : la bibliothèque percute (${old.hits})`);
  assert.strictEqual(neu.hits, 0);
  assert.ok(neu.ticks <= old.ticks - 20, `${old.ticks} → ${neu.ticks} ticks`);
});

test('un angle : coupé là où c\'est libre, sans frotter le mur', async () => {
  const wall = (x, y, z) => (y < 64 || (y < 67 && x >= 3 && x <= 12 && z >= 2 && z <= 9) ? 'stone' : 'air');
  const goal = () => new PF.goals.GoalNearXZ(14, 12, 1);
  const old = await walk(wall, [0.5, 64, 0.5], goal());
  const neu = await walk(wall, [0.5, 64, 0.5], goal(), { stride: true });
  assert.ok(old.done && neu.done && neu.ticks <= old.ticks && neu.hits <= old.hits, `${old.ticks}/${old.hits} → ${neu.ticks}/${neu.hits}`);
});

test('glides : jamais à travers un trou, l\'eau, une case pénalisée (lave voisine) ou un bloc à éviter', () => {
  const at = (over) => {
    const world = (x, y, z) => over(x, y, z) || flat()(x, y, z);
    const bot = makeBot(world, [0.5, 64, 0.5]);
    return { bot, ok: (areas = []) => { const m = bot.pathfinder.movements; m.exclusionAreasStep = areas; return glides(bot, { getBlock: bot.blockAt }, m, new Map(), node(6.5, 64, 0.5), false); } };
  };
  assert.strictEqual(at(() => null).ok(), true, 'témoin : terrain nu');
  assert.strictEqual(at((x, y) => (x === 3 && y < 64 ? 'air' : null)).ok(), false, 'trou');
  assert.strictEqual(at((x, y) => (x === 3 && y === 63 ? 'water' : null)).ok(), false, 'eau');
  assert.strictEqual(at((x, y) => (x === 3 && y === 63 ? 'lava' : null)).ok(), false, 'lave');
  assert.strictEqual(at((x, y) => (x === 3 && y === 64 ? 'fire' : null)).ok(), false, 'feu');
  assert.strictEqual(at(() => null).ok([(b) => (b.position.x === 3 ? 40 : 0)]), false, 'case pénalisée par une garde');
});

test('un long calcul pendant qu\'on avance n\'est plus pris pour un blocage', async () => {
  // Grand plateau troué : l'A* cherche plusieurs secondes. Témoin : `stuck` toutes les 3,5 s alors que le bot court.
  const field = (x, y, z) => (y < 64 ? 'stone' : y < 66 && x > 6 && ((x * 7 + z * 13) % 5 === 0) ? 'stone' : 'air');
  const goal = () => ({ heuristic: (n) => Math.abs(n.x - 300) * 0.2, isEnd: () => false, isValid: () => true, hasChanged: () => false });
  const o = { ticks: 160, perRead: 0.4 };
  const old = await walk(field, [0.5, 64, 0.5], goal(), o);
  const neu = await walk(field, [0.5, 64, 0.5], goal(), Object.assign({ stride: true }, o));
  assert.ok((old.resets.stuck || 0) >= 1, 'témoin : ' + JSON.stringify(old.resets));
  assert.strictEqual(neu.resets.stuck || 0, 0, JSON.stringify(neu.resets));
  assert.ok(neu.bot.entity.position.x > 10, 'il avance : ' + neu.bot.entity.position);
});

test('une case qu\'il n\'atteint pas est évitée au 2e essai, au lieu du même chemin sans fin', async () => {
  const ghost = (x, y, z) => x === 5 && y >= 64 && y < 67 && z >= -1 && z <= 1;   // la bibliothèque ne voit pas ce mur
  const goal = () => new PF.goals.GoalNearXZ(12, 0, 1);
  const old = await walk(flat(), [0.5, 64, 0.5], goal(), { ghost, ticks: 500 });
  const neu = await walk(flat(), [0.5, 64, 0.5], goal(), { ghost, ticks: 500, stride: true });
  assert.strictEqual(old.done, false, 'témoin : 25 s contre le mur');
  assert.strictEqual(neu.done, true, JSON.stringify(neu.ev));
  assert.ok(neu.ev.some((e) => e.type === 'stride_avoid' && e.x === 5));
});

// dixu2/NethBot2 4,48 à 5,27 (24/12) : 12 de faim, sprint coupé, une marche sur un pré : 130 blocs d'aller-retour en 33 s, le record perdu.
test('sprint coupé par la faim : il monte la marche au pas, sans revenir sur ses pas', async () => {
  const step = (x, y) => (y < (x >= 14 ? 65 : 64) ? 'stone' : 'air');
  const slow = (bot) => { bot.pathfinder.movements.allowSprinting = false; };
  const all = [];
  for (let x = 0; x < 6; x++) {
    const goal = () => new PF.goals.GoalBlock(24, 65, 0);
    let back = 0, best = -Infinity;
    const track = (bot) => { slow(bot); bot.on('physicsTick', () => { const q = bot.entity.position.x; best = Math.max(best, q); back = Math.max(back, best - q); }); };
    const old = await walk(step, [x + 0.5, 64, 0.5], goal(), { ticks: 400, setup: slow });
    const neu = await walk(step, [x + 0.5, 64, 0.5], goal(), { ticks: 400, setup: track, stride: true });
    assert.ok(old.done, 'témoin : la bibliothèque seule y va');
    all.push(`${x}: ${neu.done ? 'arrivé' : 'PERDU'} ${neu.ticks} ticks (sans foulée ${old.ticks}), recul ${back.toFixed(1)}`);
    if (!neu.done || neu.ticks > old.ticks + 10 || back > 1) all.bad = true;
  }
  assert.ok(!all.bad, all.join(' | '));
});

// ─── LE PONT (24/12, carteE20/NethBot2 5,88 : 17 s pour 7 blocs, dont deux par bloc à pousser en avant ET en arrière) ───
/** Un vide de trois blocs, des pavés en main. Dès qu'il recule vers le bord pour poser, le pont apparaît : le chemin est refait, il n'a plus qu'à marcher. */
async function bridged(stride) {
  let filled = false, both = 0, alone = 0, n = 0;
  const world = (x, y) => (y < 64 && (x < 3 || x > 5 || (filled && y === 63)) ? 'stone' : 'air');
  const setup = (bot) => {
    const it = { type: registry.itemsByName.cobblestone.id, name: 'cobblestone', count: 32 }, c = bot.controlState;
    bot.inventory.items = () => [it]; bot.pathfinder.movements.scafoldingBlocks = [it.type]; bot.pathfinder.movements.allowParkour = false;
    bot.equip = async () => {}; bot.placeBlock = () => new Promise(() => {});
    bot.on('physicsTick', () => {                          // après la bibliothèque, avant la foulée
      if (filled) { if (c.forward && c.back) both++; else if (c.back) alone++; return; }
      if (!bot.pathfinder.isBuilding() || !c.back || ++n < 4) return;       // l'aller-retour du serveur
      const was = [3, 4, 5].map((x) => bot.blockAt(new Vec3(x, 63, 0)));
      filled = true;
      for (const b of was) bot.emit('blockUpdate', b, bot.blockAt(b.position));
    });
  };
  const r = await walk(world, [0.5, 64, 0.5], new PF.goals.GoalBlock(9, 64, 0), { stride, setup, ticks: 300 });
  return { done: r.done, ticks: r.ticks, filled, both, alone, sneak: r.bot.controlState.sneak };
}

test('la pose finie, « reculer » est relâché : il marche sur le pont tout de suite', async () => {
  const old = await bridged(false), neu = await bridged(true);
  assert.ok(old.filled && old.both + old.alone >= 30, 'témoin : ' + JSON.stringify(old));
  assert.deepStrictEqual([neu.done, neu.both, neu.alone, neu.sneak], [true, 0, 0, false], JSON.stringify(neu));
  assert.ok(neu.ticks <= old.ticks - 30, `sans attendre : ${old.ticks} → ${neu.ticks} ticks`);
});

test('« reculer » tenu par un autre (combat, esquive) n\'est pas touché ; en avant et en arrière ensemble, il avance', async () => {
  const bot = makeBot(flat(), [0.5, 64, 0.5]); installStride(bot);
  bot.setControlState('back', true); bot.setControlState('sneak', true);
  for (let i = 0; i < 20; i++) bot.step();
  assert.deepStrictEqual([bot.controlState.back, bot.controlState.sneak], [true, true]);
  const push = (b) => { let n = 0; b.on('physicsTick', () => { if (++n === 10) b.setControlState('back', true); }); };   // une touche restée pressée en pleine marche
  const r = await walk(flat(), [0.5, 64, 0.5], new PF.goals.GoalBlock(9, 64, 0), { stride: true, setup: push, ticks: 120 });
  assert.ok(r.done && r.ticks <= 60, `${r.done} ${r.ticks}`);
});

// labo, carte E, -57,25,-27 (24/12) : arrêté au bord, son centre dépasse déjà au-dessus du vide. Le chemin partait de cette case-là : le premier
// bloc du pont se posait contre de l'air, cinq secondes d'attente, ou il fallait d'abord creuser celui qui le portait.
test('le corps dépasse du bord : le chemin part du bloc qui le porte, et la première pose s\'appuie sur lui', () => {
  const ravine = (x, y, z) => (y < 64 && (x < 3 || x > 5) && z < 2 ? 'stone' : 'air');
  const it = { type: registry.itemsByName.cobblestone.id, name: 'cobblestone', count: 32 };
  const first = (from, { stride = true, world = ravine, onGround = true } = {}) => {
    const bot = makeBot(world, from); bot.entity.onGround = onGround; if (stride) installStride(bot);
    bot.inventory.items = () => [it]; const m = bot.pathfinder.movements; m.scafoldingBlocks = [it.type]; m.allowParkour = false;
    const put = bot.pathfinder.getPathTo(m, new PF.goals.GoalBlock(9, 64, 0)).path.flatMap((n) => n.toPlace)[0];
    return put && `${put.x},${put.y},${put.z} ${bot.blockAt(new Vec3(put.x, put.y, put.z)).name}`;
  };
  assert.strictEqual(first([3.2, 64, 0.5], { stride: false }), '3,63,0 air', 'témoin');
  assert.strictEqual(first([3.2, 64, 0.5]), '2,63,0 stone');
  assert.strictEqual(first([2.8, 64, 0.5]), '2,63,0 stone', 'son centre sur le bloc : comme avant');
  assert.strictEqual(first([3.29, 64, 1.9]), '2,63,1 stone', 'au coin, le plus proche des deux');
  assert.strictEqual(first([3.2, 64.4, 0.5], { onGround: false }), '3,63,0 air', 'en l\'air, rien ne le porte : la bibliothèque décide');
  const wall = (x, y, z) => (x === 3 && z === 1 && y < 70 ? 'stone' : ravine(x, y, z));   // un mur contre son flanc ne le porte pas
  assert.strictEqual(first([3.2, 64, 0.7], { world: wall }), '2,63,0 stone');
});

test('stillAhead : de derrière, rien ; entre deux cases, la suivante', () => {
  const cut = [1, 2, 3, 4, 5].map((x) => node(x + 0.5, 64, 0.5)), aim = node(9.5, 64, 0.5);
  const left = (x) => stillAhead(cut, aim, new Vec3(x, 64, 0.5)).map((n) => n.x);
  assert.deepStrictEqual(left(0.5), [1.5, 2.5, 3.5, 4.5, 5.5], 'encore au départ');
  assert.deepStrictEqual(left(3.4), [3.5, 4.5, 5.5]);
  assert.deepStrictEqual(left(3.7), [4.5, 5.5]);
  assert.deepStrictEqual(left(6.2), [], 'toutes passées');
});

// carte B, 67,73,16 → 85,37,17 (23/12) : 15 s sans bouger, à une case en diagonale du but, puis trajet abandonné.
test('le bloc du haut cassé en descendant une marche : il suit le milieu des cases jusqu\'au but', async () => {
  const dug = new Set();
  const gallery = (x, y, z) => (dug.has(x + ',' + y + ',' + z) || (z === 0 && (x === 0 ? y === 64 || y === 65 : x >= 1 && x <= 12 && (y === 63 || y === 64))) ? 'air' : 'stone');
  const digs = (bot) => {
    bot.pathfinder.movements.canDig = true;
    bot.dig = async (b) => { const was = bot.blockAt(b.position); dug.add(b.position.x + ',' + b.position.y + ',' + b.position.z); bot.emit('blockUpdate', was, bot.blockAt(b.position)); };
  };
  const goal = () => new PF.goals.GoalBlock(12, 63, 0);
  const old = await walk(gallery, [0.5, 64, 0.5], goal(), { ticks: 200, setup: digs });
  assert.ok(dug.has('1,65,0') && !old.done, 'témoin : arrêté à côté du but, ' + old.bot.entity.position);
  dug.clear();
  const neu = await walk(gallery, [0.5, 64, 0.5], goal(), { ticks: 200, setup: digs, stride: true });
  assert.ok(neu.done, 'au but : ' + neu.bot.entity.position);
  assert.ok(neu.hits <= 5 && old.hits >= 20, `sans longer la paroi : ${old.hits} → ${neu.hits} ticks de contact`);
});

test('un trajet simple finit comme avant : même arrivée, aucune case écartée', async () => {
  const goal = () => new PF.goals.GoalBlock(9, 64, 4);
  const old = await walk(flat(), [0.5, 64, 0.5], goal());
  const neu = await walk(flat(), [0.5, 64, 0.5], goal(), { stride: true });
  assert.ok(old.done && neu.done && neu.ticks <= old.ticks);
  assert.ok(neu.bot.entity.position.floored().equals(new Vec3(9, 64, 4)));
  assert.deepStrictEqual(neu.ev.filter((e) => e.type === 'stride_avoid'), []);
});

// carteE24/NethBot3 (24/12), carte n°1 (64,43,-38) : pour un saut, la bibliothèque n'interroge que la case de la TÊTE à l'arrivée.
test('un saut raté deux fois : la case du dessus de l\'arrivée coûte aussi, le temps que dure l\'interdiction', () => {
  for (const parkour of [true, false]) {
    const bot = makeBot(flat(), [0.5, 64, 0.5]); let t = 1000;
    installStride(bot, { now: () => t });
    for (let i = 0; i < 2; i++) {
      bot.emit('path_update', { status: 'success', path: [Object.assign(node(4, 64, 0), { parkour })] });
      bot.emit('path_reset', 'stuck');
    }
    const cost = (y) => bot.pathfinder.movements.exclusionStep(bot.blockAt(new Vec3(4, y, 0)));
    assert.ok(cost(64) > 100, 'la case elle-même');
    assert.strictEqual(cost(65) > 100, parkour, parkour ? 'saut : la tête aussi' : 'marche ordinaire : rien au-dessus');
    t += 45000;
    assert.deepStrictEqual([cost(64), cost(65)], [0, 0]);
  }
});

// Carte n°2, fer (77,22,120) : `jump` tenu dans l'eau, il flotte au-dessus d'une case plus basse, jamais atteinte (|dy| < 1).
test('dans l\'eau, une case dépassée par le dessus est retirée ; jamais la dernière', () => {
  const after = ({ wet = true, at = [0.5, 65.2, 0.5], mining = false, alone = false } = {}) => {
    const bot = makeBot(flat(), [0.5, 64, 0.5]);
    installStride(bot);
    // La case suivante est à creuser : cut() ne raccourcit jamais ce chemin, seule la règle de l'eau peut le faire.
    const live = [node(0, 64, 0), Object.assign(node(6, 64, 0), { toBreak: [{}] })].slice(0, alone ? 1 : 2);
    bot.emit('path_update', { status: 'success', path: live });
    bot.pathfinder.isMining = () => mining;
    Object.assign(bot.entity, { isInWater: wet, onGround: false, position: new Vec3(...at) });
    bot.emit('physicsTick');
    return live.map((n) => [n.x, +n.y.toFixed(1)]);
  };
  const kept = [[0.5, 64], [6.5, 64]];
  assert.deepStrictEqual(after(), [[0.5, 65.2], [6.5, 64]], '1,2 bloc au-dessus, pile dessus : retirée, `here()` à sa place');
  assert.deepStrictEqual(after({ wet: false }), kept, 'hors de l\'eau');
  assert.deepStrictEqual(after({ at: [1.5, 65.2, 0.5] }), kept, 'trop loin');
  assert.deepStrictEqual(after({ at: [0.5, 64.8, 0.5] }), kept, 'à moins d\'un bloc : elle la compte elle-même');
  assert.deepStrictEqual(after({ mining: true }), kept, 'il creuse');
  assert.deepStrictEqual(after({ alone: true }), [[0.5, 64]], 'la dernière');
});

test('index.js charge la foulée derrière le pathfinder', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const at = src.indexOf('bot.loadPlugin(pathfinder);');
  const call = src.indexOf('installStride(', at);
  assert.ok(at > 0 && call > at && call < src.indexOf('bot.loadPlugin(pvp);', at));   // l'ordre compte, pas le nombre de lignes entre les deux
});
