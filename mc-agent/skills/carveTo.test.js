'use strict';
// SE FRAYER UN PASSAGE jusqu'à un point proche (23/12). carteC9/NethBot2 : four 8 blocs au-dessus de lui, « sans chemin »
// pour le pathfinder, 7 fers laissés 13 min ; carteC7/NethBot3 : four à 6 blocs, 8 fers repris 5 min plus tard.
const { test } = require('node:test');
const assert = require('node:assert');
const { carveTo, carvePlan, pillarClear } = require('./carveTo');

function pos(x, y, z) { return { x, y, z, floored() { return pos(Math.floor(x), Math.floor(y), Math.floor(z)); }, offset(a, b, c) { return pos(x + a, y + b, z + c); } }; }
/** Monde : pierre pleine par défaut, `world` = exceptions. Le bot occupe ses deux cases. */
function make({ start = [0, 50, 0], world = {}, cobble = 32, pick = true } = {}) {
  const calls = { dig: [], pillar: 0, stairs: 0 };
  const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const items = () => [...(pick ? [{ name: 'stone_pickaxe', count: 1 }] : []), ...(cobble > 0 ? [{ name: 'cobblestone', count: cobble }] : [])];
  const bot = {
    health: 20, entity: { position: pos(start[0] + 0.5, start[1], start[2] + 0.5), yaw: 0 }, inventory: { items },
    blockAt(p) {
      const me = bot.entity.position;
      const own = Math.floor(p.x) === Math.floor(me.x) && Math.floor(p.z) === Math.floor(me.z) && (Math.floor(p.y) === Math.floor(me.y) || Math.floor(p.y) === Math.floor(me.y) + 1);
      const n = world[key(p)] || (own ? 'air' : 'stone');
      return { name: n, position: p, boundingBox: /^(air|water|lava)$/.test(n) ? 'empty' : 'block', diggable: n !== 'bedrock' };
    },
    async dig(b) { if (b.name === 'furnace') throw new Error('my_furnace'); calls.dig.push(key(b.position)); world[key(b.position)] = 'air'; },
    async equip() {},
    pathfinder: { async goto(g) { bot.entity.position = pos(g.x + 0.5, g.y, g.z + 0.5); } },
  };
  const opts = {
    sleep: async () => {},
    pillar: async (b, { height }) => {
      calls.pillar += height;
      for (let i = 0; i < height; i++) {
        const me = bot.entity.position;
        const head = { x: Math.floor(me.x), y: Math.floor(me.y) + 2, z: Math.floor(me.z) };
        if (world[key(head)] === 'furnace') return { ok: i > 0, placed: i, reason: 'place_failed' };
        world[key(head)] = 'air';
        world[key(me)] = 'cobblestone'; cobble--;
        bot.entity.position = me.offset(0, 1, 0);
      }
      return { ok: true, placed: height };
    },
    stepUp: async (b, to) => { calls.stairs++; bot.entity.position = pos(to.x + 0.5, to.y, to.z + 0.5); return true; },
  };
  const dist = (t) => { const p = bot.entity.position; return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z); };
  return { bot, calls, world, opts, dist };
}

test('carteC9 : four 8 blocs plus haut, presque à la verticale → pilier, rendu à portée', async () => {
  const f = { x: 1, y: 58, z: 0 };
  const m = make({ world: { '1,58,0': 'furnace' } });
  const r = await carveTo(m.bot, f, m.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(m.calls.pillar >= 5, 'monté sur sa pierre');
  assert.ok(m.dist(f) <= 3.5);
  assert.strictEqual(m.world['1,58,0'], 'furnace');
});

test('four pile au-dessus de la tête : le pilier s arrête dessous, sans casser le four', async () => {
  const f = { x: 0, y: 58, z: 0 };
  const m = make({ world: { '0,58,0': 'furnace' } });
  const r = await carveTo(m.bot, f, m.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(m.dist(f) <= 3.5 && Math.floor(m.bot.entity.position.y) <= 56);
});

test('sans pierre en poche, ou eau au-dessus : marches montantes au lieu du pilier', async () => {
  const f = { x: 1, y: 58, z: 0 };
  const dry = make({ cobble: 0, world: { '1,58,0': 'furnace' } });
  assert.strictEqual((await carveTo(dry.bot, f, dry.opts)).ok, true);
  assert.strictEqual(dry.calls.pillar, 0);
  assert.ok(dry.calls.stairs >= 5);
  const wet = make({ world: { '1,58,0': 'furnace', '0,55,0': 'water' } });
  assert.strictEqual(pillarClear((x, y, z) => wet.bot.blockAt({ x, y, z }), { x: 0, y: 50, z: 0 }, 7), false);
  const r = await carveTo(wet.bot, f, wet.opts);
  assert.ok(!wet.calls.dig.includes('0,55,0'), 'l eau n est jamais ouverte');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('même niveau ou plus bas : couloir ou marches descendantes vers le four', async () => {
  const flat = make({ world: { '9,50,0': 'furnace' } });
  assert.strictEqual((await carveTo(flat.bot, { x: 9, y: 50, z: 0 }, flat.opts)).ok, true);
  assert.strictEqual(flat.calls.pillar, 0);
  const low = make({ world: { '6,44,0': 'furnace' } });
  assert.strictEqual((await carveTo(low.bot, { x: 6, y: 44, z: 0 }, low.opts)).ok, true);
});

test('plus haut et sur le côté : on monte vers lui en marchant dans sa direction', async () => {
  const f = { x: 10, y: 57, z: 0 };
  const m = make({ world: { '10,57,0': 'furnace' } });
  assert.strictEqual((await carveTo(m.bot, f, m.opts)).ok, true);
  assert.ok(m.calls.stairs >= 4);
  assert.ok(m.calls.dig.length <= 40, `creusé ${m.calls.dig.length} blocs`);
});

test('danger, annulation, plus de pioche, roche qui ne cède pas : échec net et borné', async () => {
  const f = { x: 1, y: 58, z: 0 };
  const foe = make();
  assert.strictEqual((await carveTo(foe.bot, f, { ...foe.opts, danger: () => true })).reason, 'danger');
  assert.strictEqual(foe.calls.dig.length + foe.calls.pillar, 0);
  assert.strictEqual((await carveTo(foe.bot, f, foe.opts, { cancelled: true })).reason, 'cancelled');
  const bare = make({ pick: false });
  assert.strictEqual((await carveTo(bare.bot, f, bare.opts)).reason, 'no_pickaxe');
  const rock = make({ world: { '1,58,0': 'furnace' } });
  rock.opts.pillar = async () => ({ ok: false, placed: 0, reason: 'place_failed' });
  rock.opts.stepUp = async () => false;
  const r = await carveTo(rock.bot, f, rock.opts);
  assert.strictEqual(r.ok, false);
  assert.ok(rock.calls.dig.length < 40, 'pas de boucle');
  let t = 0;
  const slow = make({ world: { '1,58,0': 'furnace' } });
  const late = await carveTo(slow.bot, f, { ...slow.opts, ms: 1000, now: () => (t += 600) });
  assert.strictEqual(late.reason, 'timeout');
});

test('carvePlan : pilier seulement presque dessous, avec les blocs qu il faut', () => {
  const P = (o) => carvePlan({ pos: { x: 0, y: 50, z: 0 }, t: { x: 1, y: 58, z: 0 }, blocks: 20, clear: () => true, ...o });
  assert.deepStrictEqual(P(), { act: 'pillar', height: 7 });
  assert.deepStrictEqual(P({ t: { x: 0, y: 58, z: 0 } }), { act: 'pillar', height: 6 });
  assert.strictEqual(P({ blocks: 3 }).act, 'stair');
  assert.strictEqual(P({ clear: () => false }).act, 'stair');
  assert.strictEqual(P({ t: { x: 8, y: 58, z: 0 } }).act, 'stair');
  assert.strictEqual(P({ t: { x: 8, y: 51, z: 0 } }).act, 'tunnel');
  assert.strictEqual(P({ t: { x: 2, y: 40, z: 0 } }).act, 'tunnel');
});

test('25/12 : la roche à la pioche en pierre, au pilier comme aux marches ; le fer pour le minerai, la pelle pour la terre', async () => {
  const f = { x: 1, y: 58, z: 0 };
  for (const cobble of [0, 32]) {
    const m = make({ cobble, world: { '1,58,0': 'furnace' } });
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) Object.assign(m.world, { [`${x},53,${z}`]: 'dirt', [`${x},54,${z}`]: 'iron_ore' });
    const pocket = m.bot.inventory.items, used = {}, { pillar } = m.opts, dig = m.bot.dig;
    m.bot.inventory.items = () => ['iron_pickaxe', 'stone_pickaxe', 'iron_shovel'].map((name) => ({ name, count: 1 })).concat(pocket().slice(1));
    m.bot.equip = async (i) => { m.bot.heldItem = i; };
    m.bot.dig = async (b) => { (used[b.name] = used[b.name] || new Set()).add(m.bot.heldItem.name); return dig(b); };
    m.opts.pillar = (b, a, tok, deps) => { for (const name of ['stone', 'dirt', 'iron_ore']) (used[name] = used[name] || new Set()).add(deps.bestToolFor(b, { name }).name); return pillar(b, a); };
    assert.strictEqual((await carveTo(m.bot, f, m.opts)).ok, true);
    assert.strictEqual(m.calls.pillar > 0, cobble > 0);
    assert.deepStrictEqual(['stone', 'dirt', 'iron_ore'].map((k) => [...used[k]].join()), ['stone_pickaxe', 'iron_shovel', 'iron_pickaxe']);
  }
});
