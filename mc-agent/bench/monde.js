'use strict';
// MONDE DE POCHE POUR LES TESTS : la vraie physique du jeu (prismarine-physics), sans serveur. Un tick vaut 50 ms d'une
// horloge simulée (setTimeout, setInterval, Date) : le résultat ne dépend pas de la charge de la machine.
const { mock } = require('node:test');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { Physics, PlayerState } = require('prismarine-physics');
const mcData = require('minecraft-data')('1.21.4');

const SOUTH = Math.PI, EAST = -Math.PI / 2;         // cap mineflayer : on avance vers (−sin, −cos)
const TICK_MS = 50;
const TICKS_MAX = 20000;                            // un test qui échoue ne laisse pas tourner son monde
let worlds = 0;

/** Un bot avec la vraie physique, un tick par tour de boucle. `solid(x, y, z)` → nom du bloc ; null = air ; undefined = colonne pas chargée. */
function world(solid, { pos = [0.5, 10, 0.5], yaw = 0 } = {}) {
  const changed = new Map();
  const at = (x, y, z) => {
    const k = `${x},${y},${z}`;
    const name = changed.has(k) ? changed.get(k) : solid(x, y, z);
    if (name === undefined) return null;
    const liquid = name === 'water' || name === 'lava';
    const full = !!name && !liquid && name !== 'torch';
    const def = (name && mcData.blocksByName[name]) || null;
    const tip = name === 'pointed_dripstone';                                        // la pointe d'une stalagmite, comme dans le jeu
    return { name: name || 'air', type: def ? def.id : 0, position: new Vec3(x, y, z), boundingBox: full ? 'block' : 'empty',
      shapes: tip ? [[0.1875, 0, 0.1875, 0.5625, 0.6875, 0.5625]] : full ? [[0, 0, 0, 1, 1, 1]] : [], harvestTools: def ? def.harvestTools : undefined, diggable: !!def && def.diggable,
      canHarvest: () => true, metadata: 0, getProperties: () => (tip ? { thickness: 'tip', vertical_direction: 'up', waterlogged: false } : {}), _properties: {} };
  };
  const bot = new EventEmitter();
  const keys = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  Object.assign(bot, {
    version: '1.21.4', registry: mcData, fireworkRocketDuration: 0, jumpTicks: 0, jumpQueued: false,
    entity: { position: new Vec3(...pos), velocity: new Vec3(0, -0.0784, 0), onGround: true, yaw, pitch: 0, isInWater: false, isInLava: false, isInWeb: false,
      isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, attributes: {}, effects: {} },
    inventory: { slots: [] }, game: { gameMode: 'survival' },
    getControlState: (k) => keys[k],
    setControlState: (k, v) => { keys[k] = v; bot.log.push([k, v]); },
    blockAt: (p) => at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    look: async (y) => { bot.entity.yaw = y; },
    log: [], keys, ticks: 0, pathfinder: { goal: null },
  });
  const w = { getBlock: (p) => at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) };
  const phys = Physics(mcData, w);
  if (!worlds++) mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  let on = true;
  const stop = () => { if (!on) return; on = false; if (!--worlds) mock.timers.reset(); };
  (async () => {
    while (on && bot.ticks < TICKS_MAX) {
      const st = new PlayerState(bot, Object.assign({}, keys));
      phys.simulatePlayer(st, w); st.apply(bot);
      bot.ticks++;
      bot.emit('physicsTick');
      mock.timers.tick(TICK_MS);
      await new Promise((r) => setImmediate(r));
    }
    stop();
  })();
  return { bot, set: (x, y, z, n) => changed.set(`${x},${y},${z}`, n), stop, at };
}
const waitTicks = async (bot, n) => { const t = bot.ticks + n; while (bot.ticks < t) await new Promise((r) => setImmediate(r)); };

/** Donne au bot une pioche (`digTicks` par bloc, 5 fois plus en l'air, comme le jeu), des yeux, et un pathfinder qui compte. */
function miner(w, { digTicks = 12 } = {}) {
  const { bot } = w;
  const eye = () => bot.entity.position.offset(0, 1.62, 0);
  bot.entity.eyeHeight = 1.62;
  bot.health = 20;
  bot.heldItem = { name: 'stone_pickaxe', type: mcData.itemsByName.stone_pickaxe.id, count: 1 };
  bot.inventory.items = () => [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 32 }];
  bot.equip = async () => {};
  bot.dug = []; bot.gotos = 0; bot.targetDigBlock = null;
  bot.canSeeBlock = (b) => {
    const to = b.position.offset(0.5, 0.5, 0.5).minus(eye()); const n = Math.ceil(to.norm() / 0.05);
    for (let i = 1; i <= n; i++) {
      const q = bot.blockAt(eye().plus(to.scaled(i / n)));
      if (q.position.equals(b.position)) return true;
      if (q.boundingBox === 'block') return false;
    }
    return false;
  };
  bot.canDigBlock = (b) => b.position.offset(0.5, 0.5, 0.5).distanceTo(eye()) <= 5.1;
  bot.digTime = () => digTicks * TICK_MS * (bot.entity.onGround ? 1 : 5);
  bot.stopDigging = () => {};
  bot.dig = (b) => new Promise((resolve, reject) => {
    if (bot.targetDigBlock) bot.stopDigging();                 // mineflayer : un seul coup de pioche à la fois
    const d = b.position.offset(0.5, 0.5, 0.5).minus(bot.entity.position);
    if (Math.hypot(d.x, d.z) > 0.3) bot.entity.yaw = Math.atan2(-d.x, -d.z);
    let left = bot.digTime(b) / TICK_MS;
    const off = () => { bot.removeListener('physicsTick', hit); bot.targetDigBlock = null; bot.stopDigging = () => {}; };
    const hit = () => {
      if (--left > 0) return;
      off();
      bot.dug.push([b.position.x, b.position.y, b.position.z]);
      w.set(b.position.x, b.position.y, b.position.z, null);
      resolve();
    };
    bot.targetDigBlock = b;
    bot.on('physicsTick', hit);
    bot.stopDigging = () => { off(); bot.emit('diggingAborted', b); reject(new Error('Digging aborted')); };
  });
  bot.pathfinder.setGoal = () => {};
  bot.pathfinder.goto = async () => { bot.gotos++; throw new Error('No path to the goal!'); };
  return bot;
}

module.exports = { world, miner, waitTicks, SOUTH, EAST, TICK_MS };
