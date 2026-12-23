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
    return { name: open ? 'air' : 'stone', type: open ? 0 : 1, position: p, diggable: true, boundingBox: open ? 'empty' : 'block', shapes: [], digTime: (type) => (typeof digMs === 'function' ? digMs(type) : digMs) };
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

// L'OUTIL CHANGE PENDANT LE COUP (23/12) : 12 des 30 bots « floating » relevés l'étaient dans les 20 s après une pioche cassée.
const PICK = 1;
const byTool = (t) => (t === PICK ? 200 : 750);             // à la pioche, à la main
const inHand = (sb, it) => { sb.bot.heldItem = it; sb.bot.emit('heldItemChanged', it); };

test('pausep1/NethBot2 17,585 : la pioche casse pendant le coup → coupé, le bloc n est pas cru parti', async () => {
  const sb = world({ digMs: byTool });
  const b = sb.bot.blockAt(new Vec3(1, 40, 0));
  const p = sb.bot.dig(b);
  await wait(5);
  inHand(sb, null);
  await assert.rejects(p, /Digging aborted: tool/);
  assert.deepStrictEqual([sb.bot.blockAt(b.position).name, sb.bot.targetDigBlock], ['stone', null]);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.why]), [['dig_aborted', 'tool']]);
  clean(sb, b.position);
  assert.strictEqual(sb.bot.listenerCount('heldItemChanged'), 0);
});

test('l outil change pendant le regard, ou juste avant la fin : coupé aussi', async () => {
  const a = world({ digMs: byTool, lookMs: 40 });
  const p = a.bot.dig(a.bot.blockAt(new Vec3(1, 40, 0)));
  inHand(a, { name: 'furnace', type: 9, count: 1, enchants: [] });
  await assert.rejects(p, /Digging aborted: tool/);
  await wait(300);
  assert.strictEqual(a.bot.blockAt(new Vec3(1, 40, 0)).name, 'stone', 'le coup parti après le rejet est arrêté');
  const z = world({ digMs: byTool });
  const q = z.bot.dig(z.bot.blockAt(new Vec3(1, 40, 0)));
  setTimeout(() => inHand(z, null), 150);
  await assert.rejects(q, /Digging aborted: tool/);
});

test('un objet qui ne ralentit pas la casse, ou une case relue de travers un instant : le coup continue', async () => {
  const same = world({ digMs: () => 60 });                  // terre à la main, un caillou ramassé dans la main
  same.bot.heldItem = null;
  const p = same.bot.dig(same.bot.blockAt(new Vec3(1, 40, 0)));
  inHand(same, { name: 'cobblestone', type: 4, count: 1, enchants: [] });
  await p;
  const blink = world({ digMs: (t) => 2 * byTool(t) });
  const pick = blink.bot.heldItem;
  const q = blink.bot.dig(blink.bot.blockAt(new Vec3(1, 40, 0)));
  inHand(blink, null);
  setTimeout(() => inHand(blink, pick), 20);
  await q;
  assert.deepStrictEqual([same.events.length, blink.events.length], [0, 0]);
});

/** Le sac du bot : `n` pioches. La première casse au `k`-ième coup, comme sur le serveur : juste après le départ du suivant. */
function wearing(n, k) {
  const sb = world({ digMs: byTool });
  const bag = Array.from({ length: n }, () => ({ name: 'stone_pickaxe', type: PICK, count: 1, enchants: [] }));
  sb.bot.inventory.items = () => bag;
  sb.bot.heldItem = bag[0];
  sb.bot.equip = async (it) => { if (bag.includes(it)) inHand(sb, it); };
  sb.byHand = 0;
  const write = sb.bot._client.write, update = sb.bot._updateBlockState;
  let hits = 0;
  sb.bot._client.write = (name, d) => { write(name, d); if (name === 'block_dig' && d.status === 0 && ++hits === k) setTimeout(() => { bag.shift(); inHand(sb, null); }, 5); };
  sb.bot._updateBlockState = (q) => { if (!sb.bot.heldItem) sb.byHand++; update(q); };
  return sb;
}

test('escalier : la pioche casse en plein coup → la suivante prend le relais, aucun bloc fini à la main', async () => {
  const sb = wearing(2, 3);
  const r = await descendDiagonal(sb.bot, { targetY: 37, digRetryMs: 20 });
  assert.deepStrictEqual([r.ok, sb.byHand], [true, 0], JSON.stringify(r));
});

test('escalier : c était la dernière pioche → `no_pickaxe` aussitôt, pas un coup à la main', async () => {
  const sb = wearing(1, 3);
  const r = await descendDiagonal(sb.bot, { targetY: 30, digRetryMs: 20 });
  assert.deepStrictEqual([r.ok, r.reason, sb.byHand], [false, 'no_pickaxe', 0]);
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
