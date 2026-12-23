'use strict';
// TOUT `bot.dig` SE TERMINE (23/12) — le VRAI digging.js de mineflayer 4.37.1, un faux monde.
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const { Vec3 } = require('vec3');
const inject = require('mineflayer/lib/plugins/digging');
const { boundBotDig, isTeleportDigError } = require('./digBound');
const { descendDiagonal } = require('./skills/descendDiagonal');
const { gather } = require('./skills/gather');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** `loaded(pos)` faux = colonne déchargée : worldsync.setBlockStateId rend la main sans émettre. */
function world({ digMs = 30, y = 40, lookMs = 0 } = {}) {
  const bot = new EventEmitter();
  bot.setMaxListeners(50);
  const air = new Set();
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const sb = { bot, air, unloaded: false, digs: [], gotos: 0, events: [] };
  bot._client = { write: (n, d) => { if (n === 'block_dig' && d.status === 0) sb.digs.push(d.location); } };
  bot.entity = { position: new Vec3(0.5, y, 0.5), onGround: true, yaw: 0, eyeHeight: 1.62, effects: {} };
  const items = [{ name: 'stone_pickaxe', type: 1, count: 1, enchants: [] }];
  bot.heldItem = items[0];
  bot.inventory = { items: () => items, slots: [], emptySlotCount: () => 20 };
  bot.getEquipmentDestSlot = () => 5;
  bot.game = { gameMode: 'survival' };
  bot.registry = { blocksByName: { stone: { id: 1 } } };
  bot.swingArm = () => {};
  bot.equip = async () => {};
  bot.lookAt = async () => { if (lookMs) await wait(lookMs); };
  bot.blockAt = (q) => {
    if (sb.unloaded) return null;
    const p = new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z));
    const me = bot.entity.position.floored();
    const open = air.has(key(p)) || (p.x === me.x && p.z === me.z && (p.y === me.y || p.y === me.y + 1));
    return { name: open ? 'air' : 'stone', type: open ? 0 : 1, position: p, diggable: true, boundingBox: open ? 'empty' : 'block', shapes: [], digTime: () => (typeof digMs === 'function' ? digMs() : digMs) };
  };
  bot._updateBlockState = (p) => { if (sb.unloaded) return; air.add(key(p)); bot.emit(`blockUpdate:${p}`, null, { type: 0 }); };
  bot.pathfinder = { setGoal() {}, goto: async (g) => { sb.gotos++; await wait(1); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); bot.emit('move'); } };
  sb.warp = () => { bot.entity.position = new Vec3(86, 65, 16); sb.unloaded = true; bot.emit('forcedMove'); bot.emit('move'); };
  inject(bot);
  boundBotDig(bot, { marginMs: 60, emit: (e) => sb.events.push(e) });
  return sb;
}
const clean = (sb, pos) => {
  assert.strictEqual(sb.bot.listenerCount(`blockUpdate:${pos}`), 0, 'écouteur du bloc');
  assert.strictEqual(sb.bot.listenerCount('forcedMove'), 0);
  assert.strictEqual(sb.bot.listenerCount('move'), 0);
};

test('colonne déchargée pendant le coup : la vraie promesse reste suspendue, la nôtre rejette et ne laisse rien', async () => {
  const sb = world();
  const b = sb.bot.blockAt(new Vec3(1, 40, 0));
  const p = sb.bot.dig(b);
  sb.unloaded = true;
  await assert.rejects(p, /Digging aborted: no_answer/);
  clean(sb, b.position);
  assert.strictEqual(sb.events[0].why, 'no_answer');
});

test('téléporté loin : rejet immédiat ; un simple recul ne coupe rien', async () => {
  const sb = world({ digMs: 5000 });
  const b = sb.bot.blockAt(new Vec3(1, 40, 0));
  const p = sb.bot.dig(b);
  await wait(5);
  sb.bot.emit('forcedMove');
  const t0 = Date.now();
  setTimeout(sb.warp, 20);
  await assert.rejects(p, isTeleportDigError);
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(sb.bot.targetDigBlock, null);
  clean(sb, b.position);
});

test('téléporté pendant le regard : le coup qui part après le rejet est arrêté', async () => {
  const sb = world({ digMs: 30, lookMs: 40 });
  const b = sb.bot.blockAt(new Vec3(1, 40, 0));
  const p = sb.bot.dig(b);
  sb.warp();
  await assert.rejects(p, isTeleportDigError);
  await wait(400);
  assert.strictEqual(sb.bot.targetDigBlock, null);
  clean(sb, b.position);
});

test('creusage lent (obsidienne, main nue, sous l\'eau) : jamais coupé avant son temps de casse', async () => {
  const sb = world({ digMs: 400 });                         // marge du test 60 ms : bien plus court que la casse
  const b = sb.bot.blockAt(new Vec3(1, 40, 0));
  await sb.bot.dig(b);
  assert.strictEqual(sb.bot.blockAt(b.position).name, 'air');
  assert.strictEqual(sb.events.length, 0);
  clean(sb, b.position);
});

test('stopDigging et temps infini gardent leurs erreurs d\'origine', async () => {
  const sb = world({ digMs: 5000 });
  const p = sb.bot.dig(sb.bot.blockAt(new Vec3(1, 40, 0)));
  await wait(5);
  sb.bot.stopDigging();
  await assert.rejects(p, /^Error: Digging aborted$/);
  const inf = world({ digMs: Infinity });
  await assert.rejects(inf.bot.dig(inf.bot.blockAt(new Vec3(1, 40, 0))), /Infinity/);
  assert.strictEqual(boundBotDig(sb.bot), false, 'une seule enveloppe');
});

test('descente : /home pendant un coup → `teleported`, aucun bloc creusé à l\'arrivée', async () => {
  const sb = world({ digMs: 30 });
  setTimeout(() => { sb.warp(); sb.unloaded = false; }, 100);
  const r = await descendDiagonal(sb.bot, { targetY: 16, digRetryMs: 5 });
  assert.strictEqual(r.reason, 'teleported');
  assert.strictEqual(r.ok, false);
  await wait(50);
  assert.ok(sb.digs.length > 0 && sb.digs.every((p) => p.x < 20), 'rien autour de x 86');
  assert.strictEqual(sb.bot.listenerCount('move') + sb.bot.listenerCount('forcedMove'), 0);
});

test('descente normale : les marches ne sont pas des téléportations', async () => {
  const sb = world({ digMs: 2 });
  assert.strictEqual((await descendDiagonal(sb.bot, { targetY: 30, digRetryMs: 5 })).ok, true);
});

test('tâche expirée pendant un creusage suspendu : elle finit, et n\'agit plus', async () => {
  const sb = world({ digMs: 30 });
  const tok = { cancelled: false };
  setTimeout(() => { sb.unloaded = true; }, 45);
  const p = descendDiagonal(sb.bot, { targetY: 16, digRetryMs: 5 }, tok);
  await wait(70);
  tok.cancelled = true;
  sb.unloaded = false;
  const n = sb.digs.length, g = sb.gotos;
  const r = await p;
  assert.strictEqual(r.cancelled, true);
  await wait(100);
  assert.deepStrictEqual([sb.digs.length, sb.gotos], [n, g]);
});

test('gather : téléporté → raison nommée, bloc jamais noté mort, pas de second essai', async () => {
  const sb = world({ digMs: 5000 });
  let collects = 0;
  sb.bot.canDigBlock = () => true;
  sb.bot.findBlocks = () => [new Vec3(1, 40, 0)];
  sb.bot.findBlock = () => sb.bot.blockAt(new Vec3(1, 40, 0));
  sb.bot.entities = {};
  sb.bot.nearestEntity = () => null;
  sb.bot.collectBlock = { collect: (b) => { collects++; return sb.bot.dig(b); } };
  setTimeout(sb.warp, 40);
  const r = await gather(sb.bot, { name: 'stone', count: 3 });
  assert.deepStrictEqual([r.ok, r.reason, collects], [false, 'teleported', 1]);
});
