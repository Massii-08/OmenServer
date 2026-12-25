'use strict';
// Vider un filon comme un joueur (23/12). Mesuré sur 9 parties : 13 s par minerai de grotte avec collectBlock,
// contre 1,2 s de coup de pioche. Tout passe par la vraie entrée, floodFillVein.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { RaycastIterator } = require('prismarine-world').iterators;
const { floodFillVein, mineVeinAt, setVeinHooks, veinBusy } = require('./branchMine');
const { digVisibleOre } = require('./diamondDig');
const V = require('./veinMine');

const DIG_MS = 1150;               // fer, pioche de pierre
const TICK = 50;
const PICK = { name: 'stone_pickaxe', type: 820, count: 1 };
const key = (x, y, z) => `${x},${y},${z}`;

/**
 * Monde en temps virtuel : vrai lancer de rayon, objets qui tombent et se ramassent comme en jeu (boîte du joueur
 * élargie de 1 ; 0,5 ; 1, délai de 10 ticks). `solid` = la roche ; `blocks` par-dessus ; pieds du bot en `feet`.
 * Le fer retombe à `scatter` du minerai ; pendant `stale` ms, le client le croit encore là où il est né.
 */
function world({ blocks = {}, solid = (x, y) => y < 64, feet = [0.5, 64, 0.5], items = [PICK], full = false,
  hidden = null, refuse = null, onTick = null, scatter = [0, 0], late = 0, stale = 0 } = {}) {
  const m = new Map(Object.entries(blocks));
  const calls = { dig: [], goto: [], tunnel: [], log: [], equip: [], emits: [] };
  const inv = items.map((i) => ({ ...i }));
  let t = 0, nextId = 1, yaw = null;
  const keys = {};
  const nameAt = (x, y, z) => { const n = m.get(key(x, y, z)); return n || (solid(x, y, z) ? 'stone' : 'air'); };
  const isSolid = (x, y, z) => !/air|water|lava/.test(nameAt(x, y, z));
  const seen = (x, y, z) => { const n = nameAt(x, y, z); return hidden && hidden(x, y, z, t) ? 'stone' : n; };
  const mk = (x, y, z) => { const n = seen(x, y, z); return { name: n, position: new Vec3(x, y, z), boundingBox: /air|water|lava/.test(n) ? 'empty' : 'block' }; };
  const bot = {
    username: 'NethBot1', health: 20, heldItem: null, entities: {}, targetDigBlock: null,
    entity: { position: new Vec3(...feet), eyeHeight: 1.62, onGround: true },
    inventory: { items: () => inv.slice(), emptySlotCount: () => (full ? 0 : 20) },
    registry: { blocksByName: {} },
    blockAt: (p) => mk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    // Comme le vrai (WorldSync) : `matcher` juge CHAQUE bloc traversé, air compris, et celui qu'il accepte est rendu tel quel.
    world: { raycast(from, dir, range, matcher = null) {
      const it = new RaycastIterator(from, dir, range);
      for (let q = from.floored(); q; q = it.next()) {
        const b = mk(q.x, q.y, q.z);
        if (matcher ? matcher(b, it) : isSolid(q.x, q.y, q.z)) return b;
      }
      return null;
    } },
    async equip(it) { bot.heldItem = it; calls.equip.push(it.name); },
    async unequip() { bot.heldItem = null; },
    async placeBlock(ref, f) { m.set(key(ref.position.x + f.x, ref.position.y + f.y, ref.position.z + f.z), 'cobblestone'); },
    async dig(b) {
      const k = key(b.position.x, b.position.y, b.position.z);
      calls.dig.push(k); calls.log.push('dig');
      bot.targetDigBlock = b;
      advance(bot.entity.onGround ? DIG_MS : DIG_MS * 5);
      if (!bot.targetDigBlock) throw new Error('Digging aborted');
      bot.targetDigBlock = null;
      if (refuse && refuse(k)) return;
      const ore = nameAt(b.position.x, b.position.y, b.position.z);
      m.set(k, 'air');
      if (/iron_ore/.test(ore)) drop('raw_iron', b.position, scatter);
      if (/coal_ore/.test(ore)) drop('coal', b.position, [0, 0]);
      if (/diamond_ore/.test(ore)) drop('diamond', b.position, scatter);
    },
    stopDigging() { bot.targetDigBlock = null; },
    async lookAt(p) { const q = bot.entity.position; yaw = Math.atan2(p.z - q.z, p.x - q.x); },
    setControlState(k, on) { keys[k] = on; },
    collectBlock: { async collect() { calls.log.push('collect'); throw new Error('ancien geste'); } },
    pathfinder: {
      goal: null,
      setGoal(g) { bot.pathfinder.goal = g; },
      // Au moins cher, comme l'A* avec canDig : 250 ms par pas, 600 ms par bloc de pierre à ouvrir ; `isEnd` reçoit des cases.
      async goto(goal) {
        calls.goto.push(goal); calls.log.push('goto');
        const p = bot.entity.position, done = new Set();
        const open = [{ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), ms: 0, dug: [] }];
        while (open.length && done.size < 3000) {
          open.sort((a, b) => a.ms - b.ms);
          const c = open.shift();
          if (done.has(key(c.x, c.y, c.z))) continue;
          done.add(key(c.x, c.y, c.z));
          if (goal.isEnd(new Vec3(c.x, c.y, c.z))) {
            for (const k of c.dug) m.set(k, 'air');
            calls.tunnel.push(...c.dug);
            advance(c.ms); bot.entity.position = new Vec3(c.x + 0.5, c.y, c.z + 0.5); advance(TICK);
            return;
          }
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            for (const dy of [0, 1, -1, -2]) {
              const X = c.x + dx, Y = c.y + dy, Z = c.z + dz;
              if (!isSolid(X, Y - 1, Z)) continue;
              const body = [];
              for (let h = Math.max(Y, c.y) + 1; h >= Y; h--) body.push([X, h, Z]);
              if (dy > 0) body.push([c.x, c.y + 2, c.z]);
              const dug = body.filter((q) => isSolid(...q)).map((q) => key(...q));
              if (dug.some((k) => (m.get(k) || 'stone') !== 'stone')) continue;
              open.push({ x: X, y: Y, z: Z, ms: c.ms + 250 + 600 * dug.length, dug: c.dug.concat(dug) });
            }
          }
        }
        advance(1000);
        throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });
      },
    },
  };
  function drop(name, c, [dx, dz]) {
    const born = new Vec3(c.x + 0.5, c.y, c.z + 0.5), real = born.offset(dx, 0, dz);
    while (!isSolid(Math.floor(real.x), real.y - 1, Math.floor(real.z)) && real.y > c.y - 20) real.y--;
    const id = nextId++;
    bot.entities[id] = { id, name: 'item', position: stale > 0 ? born : real.clone(), real, isValid: true, at: t, name0: name,
      getDroppedItem() { return t - this.at < late ? null : { name, count: 1 }; } };   // `late` : le serveur l'annonce en retard
  }
  function advance(ms) {
    for (let k = 0; k < ms; k += TICK) {
      t += TICK;
      if (onTick) onTick(t, bot, m);
      const p = bot.entity.position;
      if (keys.forward && yaw !== null) {
        const nx = p.x + Math.cos(yaw) * 0.065, nz = p.z + Math.sin(yaw) * 0.065;
        const free = [[-0.3, -0.3], [-0.3, 0.3], [0.3, -0.3], [0.3, 0.3]].every(([a, b]) => [0, 1].every((h) => !isSolid(Math.floor(nx + a), Math.floor(p.y) + h, Math.floor(nz + b))));
        if (free) { p.x = nx; p.z = nz; }
      }
      if (!isSolid(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z))) p.y -= 1;
      for (const e of Object.values(bot.entities)) {
        if (stale > 0 && t - e.at >= stale) e.position.update(e.real);   // le serveur corrige sa place
        if (full || t - e.at < 500 || Math.abs(e.real.x - p.x) >= 1.425 || Math.abs(e.real.z - p.z) >= 1.425
          || e.real.y - p.y <= -0.75 || e.real.y - p.y >= 2.3) continue;
        e.isValid = false; delete bot.entities[e.id];
        const it = inv.find((i) => i.name === e.name0);
        if (it) it.count++; else inv.push({ name: e.name0, count: 1 });
      }
    }
  }
  const have = (n) => inv.filter((i) => i.name === n).reduce((s, i) => s + i.count, 0);
  const opts = { now: () => t, sleep: async (ms) => { advance(ms); await null; }, emit: (e) => calls.emits.push(e) };
  const mine = (at, token = null, more = {}) => floodFillVein(bot, { x: at[0], y: at[1], z: at[2] }, token, 64, { ...opts, ...more });
  return { bot, calls, m, inv, have, mine, opts, time: () => t, advance, last: () => calls.emits.filter((e) => e.type === 'vein_mined').pop() };
}
const ores = (list, name = 'iron_ore') => Object.fromEntries(list.map((c) => [key(...c), name]));
/** Paroi de roche à partir de x = 3, sol à y 63. */
const wall = (x, y) => y < 64 || x >= 3;

test.afterEach(() => setVeinHooks(null));

test('quatre minerais à portée et en vue : cassés de la même place, puis un seul passage de ramassage', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1], [3, 66, 1], [3, 64, 0]]) });
  assert.strictEqual(await w.mine([3, 65, 0]), 4);
  assert.deepStrictEqual(w.calls.log.slice(0, 4), ['dig', 'dig', 'dig', 'dig'], 'aucun trajet entre deux coups de pioche');
  assert.strictEqual(w.have('raw_iron'), 4, 'tout est en poche');
  assert.ok(!w.calls.log.includes('collect'), 'collectBlock n’est plus appelé');
  assert.ok(w.time() < 4 * 3000, `moins de 3 s par minerai (${w.time()} ms)`);
  const e = w.last();
  assert.deepStrictEqual([e.ore, e.dug, e.got, e.stands, e.left, e.why], ['iron', 4, 4, 0, 0, 'done']);
});

test('minerai au plafond (pieds + 3) : cassé d’ici, sans grimper', async () => {
  const w = world({ solid: (x, y) => y < 64 || y >= 67, blocks: ores([[1, 67, 0]]) });
  assert.strictEqual(await w.mine([1, 67, 0]), 1);
  assert.strictEqual(w.calls.log[0], 'dig', 'GoalLookAtBlock (hauteur à l’envers) le croyait hors de portée');
  assert.strictEqual(w.have('raw_iron'), 1);
});

test('filon plus long que le bras : on se décale, tout est cassé et ramassé', async () => {
  const w = world({ solid: wall, blocks: ores([0, 1, 2, 3, 4, 5, 6, 7, 8].map((z) => [3, 65, z])) });
  assert.strictEqual(await w.mine([3, 65, 0]), 9);
  assert.strictEqual(w.have('raw_iron'), 9);
  assert.ok(w.time() < 9 * 3000, `${w.time()} ms`);
});

test('le minerai de départ est trop loin : une place d’où il est à portée ET en vue, puis le filon', async () => {
  const w = world({ solid: wall, feet: [-7.5, 64, 0.5], blocks: ores([[3, 66, 0], [3, 66, 1]]) });
  assert.strictEqual(await w.mine([3, 66, 0]), 2);
  assert.deepStrictEqual(w.calls.log.slice(0, 3), ['goto', 'dig', 'dig']);
  assert.strictEqual(w.last().stands, 1);
  assert.strictEqual(w.have('raw_iron'), 2);
});

test('voisin masqué par l’anti-xray : révélé après le coup de pioche, il est pris aussi', async () => {
  // (4,65,0) est derrière (3,65,0) : le serveur ne l'annonce qu'une fois à l'air, avec un léger retard.
  let openAt = null;
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [4, 65, 0]]),
    hidden: (x, y, z, t) => x === 4 && y === 65 && (openAt === null || t < openAt + 150),
    onTick: (t, bot, m) => { if (openAt === null && m.get('3,65,0') === 'air') openAt = t; } });
  assert.strictEqual(await w.mine([3, 65, 0]), 2);
  assert.strictEqual(w.have('raw_iron'), 2);
});

test('relié par un coin seulement : laissé (pas de rayon X)', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 66, 1]]) });
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.strictEqual(w.m.get('3,66,1'), 'iron_ore');
});

test('objet au bord de la boîte de ramassage : le bot se penche, il finit en poche', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0]]), scatter: [0.38, 0] });   // au fond de l'alcôve
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.strictEqual(w.have('raw_iron'), 1);
});

test('l’objet du dernier minerai arrive en retard (serveur chargé) : on l’attend un instant, il finit en poche', async () => {
  const w = world({ solid: wall, blocks: ores([[4, 65, 0]]), feet: [0.5, 64, 0.5], late: 450 });
  w.m.set('3,65,0', 'air'); w.m.set('3,64,0', 'air');           // une alcôve : il tombe hors de la boîte de ramassage
  assert.strictEqual(await w.mine([4, 65, 0]), 1);
  assert.strictEqual(w.have('raw_iron'), 1);
});

// 47 parties (24/12) : un fer sur quatre cassé seul et laissé, après 900 ms debout là où l'objet est NÉ. Il avait roulé plus loin, et le
// client ne l'apprend qu'une fois par seconde. Repassé deux secondes après, le bot l'avait vingt fois sur vingt-deux.
const oneOre = (o) => world({ blocks: ores([[1, 64, 0]]), ...o });   // contre lui : l'objet naît dans la boîte de ramassage
const mineOne = async (w, token, more) => { assert.strictEqual(await w.mine([1, 64, 0], token, more), 1); return w.last(); };

test('objet roulé hors de portée pendant que le client le croit là où il est né : un second passage, à sa vraie place', async () => {
  for (const stale of [600, 1000, 1500]) {                     // corrigé pendant l'attente, à la fin, ou pendant le second passage
    const e = await mineOne(oneOre({ scatter: [1.4, 0], stale }));
    assert.deepStrictEqual([e.dug, e.got], [1, 1], `corrigé après ${stale} ms`);
    assert.ok(e.pick_ms <= 2000, `corrigé après ${stale} ms : ${e.pick_ms} ms`);
  }
  // Même chose au bout d'un trajet, et en contrebas.
  const far = world({ blocks: ores([[2, 64, 0]]), scatter: [1, 0], stale: 1300 });
  assert.strictEqual(await far.mine([2, 64, 0]), 1);
  assert.strictEqual(far.last().got, 1);
  const low = await mineOne(oneOre({ solid: (x, y) => y < (x < 1 ? 64 : 62), stale: 1000 }));
  assert.strictEqual(low.got, 1, 'tombé dans le trou, à côté de lui');
  assert.ok(low.pick_ms <= 1200, `sans se pencher au-dessus du trou : ${low.pick_ms} ms`);
});

test('objet annoncé dans la boîte et jamais pris : on s’en rapproche vraiment, au lieu d’attendre encore au même endroit', async () => {
  const w = oneOre({ scatter: [0.6, 0], stale: Infinity });     // le serveur ne corrige pas : il est à 1,6 bloc, le client dit 1
  const e = await mineOne(w);
  assert.strictEqual(e.got, 1);
  assert.ok(e.pick_ms <= 900 + 300, `${e.pick_ms} ms`);
  assert.deepStrictEqual(w.calls.goto, [], 'un pas suffit, aucun trajet');
});

test('objet vraiment inatteignable : deux passages au plus, un seul s’il n’y a pas de chemin et qu’il n’a pas bougé', async () => {
  const ghost = await mineOne(oneOre({ scatter: [6, 0], stale: Infinity }));   // annoncé à ses pieds, il n'y est pas
  assert.strictEqual(ghost.got, 0);
  assert.ok(ghost.pick_ms <= 900 + 600 + 400, `${ghost.pick_ms} ms`);
  // En cage, une fenêtre à hauteur des yeux : le fer tombe derrière la grille.
  const cage = [[1, 64, 0], [-1, 64, 0], [0, 64, 1], [0, 64, -1], [-1, 65, 0], [0, 65, 1], [0, 65, -1], [0, 66, 0], [1, 66, 0], [0, 63, 0]];
  const w = world({ blocks: { ...ores(cage, 'bedrock'), '3,65,0': 'iron_ore' } });
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.strictEqual(w.last().got, 0);
  assert.strictEqual(w.calls.goto.length, 1, 'pas de second trajet');
  // Il a roulé contre de la lave : un seul passage, comme avant.
  const hot = oneOre({ scatter: [1.4, 0], stale: 1000 });
  hot.m.set('3,64,0', 'lava');
  assert.strictEqual((await mineOne(hot)).got, 0);
  assert.deepStrictEqual([hot.calls.goto, hot.bot.entity.position.x], [[], 0.5]);
});

test('trajet vers l’objet coupé par un combat : le second passage le reprend', async () => {
  const w = world({ blocks: ores([[3, 64, 0]]) });
  const real = w.bot.pathfinder.goto;
  let n = 0;
  w.bot.pathfinder.goto = async (g) => { if (n++) return real(g); w.advance(300); throw Object.assign(new Error('The goal was changed before it could be completed!'), { name: 'GoalChanged' }); };
  assert.strictEqual(await w.mine([3, 64, 0]), 1);
  assert.deepStrictEqual([n, w.last().got], [2, 1]);
});

test('second passage : jamais dans le cas normal, ni après l’heure de repartir, ni jeton annulé, ni sac plein', async () => {
  const plain = oneOre({});
  assert.strictEqual((await mineOne(plain)).pick_ms, 250, 'pris dès que le jeu le permet, comme avant');
  assert.deepStrictEqual([plain.calls.goto, plain.bot.entity.position.x], [[], 0.5], 'sans un pas');
  const late = oneOre({ scatter: [1.4, 0], stale: 1000 });
  assert.strictEqual((await mineOne(late, null, { deadline: 2700 })).got, 0);
  assert.ok(late.time() <= 2700, `fini à ${late.time()} ms`);
  assert.strictEqual((await mineOne(oneOre({ scatter: [1.4, 0], stale: 1000 }), null, { deadline: 4000 })).got, 1, 'il a le temps');
  const token = { cancelled: false };
  const cut = oneOre({ scatter: [6, 0], stale: Infinity, onTick: (t) => { if (t >= 2500) token.cancelled = true; } });
  await mineOne(cut, token);
  assert.ok(cut.time() <= 2550, `annulé en se rapprochant : ${cut.time()} ms`);
  const x = cut.bot.entity.position.x;
  cut.advance(500);
  assert.strictEqual(cut.bot.entity.position.x, x, 'plus aucune touche enfoncée');
  let picked = 0;
  const bag = oneOre({ scatter: [1.4, 0], stale: 1000 });
  bag.bot.inventory.emptySlotCount = () => (picked++ ? 0 : 20);  // le sac se remplit pendant l'attente
  assert.strictEqual((await mineOne(bag)).got, 0);
  assert.deepStrictEqual([bag.calls.goto, bag.bot.entity.position.x], [[], 0.5]);
});

test('sac plein : l’objet reste au sol et le bot n’attend pas (collectBlock attendait 30 s par minerai)', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1]]), full: true });
  assert.strictEqual(await w.mine([3, 65, 0]), 2);
  assert.ok(w.time() < 6000, `${w.time()} ms`);
  assert.strictEqual(w.last().got, 0);
});

test('jeton annulé pendant le filon : plus un coup de pioche', async () => {
  const token = { cancelled: false };
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1], [3, 66, 1]]), onTick: (t) => { if (t >= 1300) token.cancelled = true; } });
  await w.mine([3, 65, 0], token);
  assert.strictEqual(w.calls.dig.length, 1);
  assert.strictEqual(w.last().why, 'cancelled');
});

// dixp1/NethBot1 14,29 : 6 minerais cassés, « enough » en plein ramassage, 5 fers laissés à ses pieds.
test('compte atteint en plein filon : plus un coup de pioche, mais ce qui est tombé finit en poche', async () => {
  const token = { cancelled: false, grab: { cancelled: false } };
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1], [3, 66, 1]]), onTick: (t) => { if (t >= 2300) token.cancelled = true; } });
  assert.strictEqual(await w.mine([3, 65, 0], token), 2);
  assert.deepStrictEqual([w.calls.dig.length, w.have('raw_iron'), w.last().why], [2, 2, 'enough']);
});

test('téléporté en plein filon : on ne revient pas à pied', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1]]), onTick: (t, bot) => { if (t === 1200) bot.entity.position = new Vec3(300.5, 64, 0.5); } });
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.strictEqual(w.last().why, 'displaced');
  assert.strictEqual(w.calls.goto.length, 0);
});

test('repas, duel ou fuite : la pioche attend, puis le filon reprend', async () => {
  let busy = 'eat';
  const w = world({ solid: wall, blocks: ores([[3, 65, 0]]) });
  setVeinHooks({ busy: () => busy });
  const p = w.mine([3, 65, 0]);
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(w.calls.dig.length, 0, 'pas de coup de pioche la bouche pleine');
  assert.strictEqual(veinBusy(), true, 'le ramassage opportuniste se tait pendant le filon');
  busy = null;
  assert.strictEqual(await p, 1);
  assert.strictEqual(veinBusy(), false);
});

test('coup coupé par un autre : le même bloc est repris', async () => {
  let cut = true;
  const w = world({ solid: wall, blocks: ores([[3, 65, 0]]), onTick: (t, bot) => { if (cut && bot.targetDigBlock) { cut = false; bot.stopDigging(); } } });
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.deepStrictEqual(w.calls.dig, ['3,65,0', '3,65,0']);
});

test('le serveur refuse la casse : trois essais, le minerai est laissé et n’est pas compté ; son voisin est pris', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1]]), refuse: (k) => k === '3,65,0' });
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.strictEqual(w.calls.dig.filter((k) => k === '3,65,0').length, 3);
  assert.deepStrictEqual([w.last().left, w.have('raw_iron')], [1, 1]);
});

test('sous les pieds : cassé en dernier si le dessous est plein, jamais au-dessus d’un trou ou de la lave', async () => {
  const flat = world({ blocks: ores([[0, 63, 0], [1, 63, 0]]) });
  assert.strictEqual(await flat.mine([0, 63, 0]), 2);
  assert.deepStrictEqual(flat.calls.dig, ['1,63,0', '0,63,0']);
  // Creux sous le minerai : pris d'à côté, sans se tenir dessus.
  const pit = world({ solid: (x, y, z) => y < 64 && !(x === 0 && z === 0 && y < 63 && y > 50), blocks: ores([[0, 63, 0]]) });
  let on = false;
  const dig = pit.bot.dig;
  pit.bot.dig = async (b) => { const p = pit.bot.entity.position; on = on || (Math.floor(p.x) === 0 && Math.floor(p.z) === 0); return dig(b); };
  await pit.mine([0, 63, 0]);
  assert.strictEqual(on, false, 'le bot ne s’ouvre pas le trou sous les pieds');
  // Son objet tomberait dans la lave : le minerai reste.
  const lava = world({ solid: (x, y, z) => y < 64 && !(x === 3 && z === 0 && y < 63 && y > 59), blocks: { ...ores([[3, 63, 0]]), '3,59,0': 'lava' } });
  assert.strictEqual(await lava.mine([3, 63, 0]), 0);
});

test('en l’air (fin d’une marche) : on attend le sol, casser en l’air est cinq fois plus long', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0]]), onTick: (t, bot) => { if (t >= 200) bot.entity.onGround = true; } });
  w.bot.entity.onGround = false;
  assert.strictEqual(await w.mine([3, 65, 0]), 1);
  assert.ok(w.time() < 4000, `${w.time()} ms`);
});

test('lave contre le minerai : murée puis miné ; sans bloc pour murer, laissé', async () => {
  const blocks = { ...ores([[3, 65, 0]]), '3,66,0': 'lava' };
  const dry = world({ solid: wall, blocks });
  assert.strictEqual(await dry.mine([3, 65, 0]), 0);
  assert.strictEqual(dry.m.get('3,65,0'), 'iron_ore');
  const cob = world({ solid: wall, blocks, items: [PICK, { name: 'cobblestone', type: 4, count: 20 }] });
  assert.strictEqual(await cob.mine([3, 65, 0]), 1);
  assert.strictEqual(cob.m.get('3,66,0'), 'cobblestone');
  assert.strictEqual(cob.bot.heldItem.name, 'stone_pickaxe', 'la pioche est reprise après le murage');
});

test('outil insuffisant : aucun coup de pioche (OOM du 23/10), le filon attend', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0]]), items: [{ name: 'wooden_pickaxe', type: 800, count: 1 }] });
  assert.strictEqual(await w.mine([3, 65, 0]), 0);
  assert.strictEqual(w.calls.dig.length, 0);
  assert.strictEqual(w.last().why, 'no_tool');
});

test('pioche cassée en arrivant (dixs1/NethBot3) : refaite sur place et le filon est vidé ; de quoi en refaire aucune : un seul essai', async () => {
  const go = async (makes) => {
    const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 66, 0]]), items: [{ name: 'cobblestone', type: 4, count: 20 }] });
    let asked = 0;
    setVeinHooks({ repick: async () => { asked++; if (makes) w.inv.push({ ...PICK }); return makes; } });
    return [await w.mine([3, 65, 0]), asked, w.last().why];
  };
  assert.deepStrictEqual(await go(true), [2, 1, 'done']);
  assert.deepStrictEqual(await go(false), [0, 1, 'no_tool']);
});

// 24/12 (carteD14/NethBot3 : 13 minerais visités en 69 s, zéro fer) : tout un filon demande le même outil.
test('rien pour récolter ce filon : arrêt au premier minerai, les autres ne sont ni essayés ni dégagés de leur lave', async () => {
  const w = world({ solid: wall, blocks: { ...ores([[3, 65, 0], [3, 65, 1], [3, 65, 2]]), '3,66,2': 'lava' },
    items: [{ name: 'wooden_pickaxe', type: 800, count: 1 }, { name: 'cobblestone', type: 4, count: 20 }] });
  let asked = 0;
  setVeinHooks({ repick: async () => { asked++; return false; } });
  assert.strictEqual(await w.mine([3, 65, 0]), 0);
  assert.deepStrictEqual([asked, w.calls.dig.length, w.last().why, w.last().left, w.m.get('3,66,2')], [1, 0, 'no_tool', 3, 'lava']);
});

test('jamais plus long que son échéance : rien ne continue après l’appelant', async () => {
  const line = Array.from({ length: 60 }, (_, z) => [3, 65, z]);
  const w = world({ solid: wall, blocks: ores(line) });
  await w.mine([3, 65, 0]);
  assert.ok(w.time() <= V.VEIN_MS + 1500, `${w.time()} ms`);
  assert.ok(V.VEIN_MS < 45000, 'sous l’échéance de la montagne (45 s)');
  assert.strictEqual(w.last().why, 'timeout');
  assert.strictEqual(w.have('raw_iron'), w.last().dug, 'le dernier passage de ramassage a sa part du temps');
});

// dixv1/NethBot1 5,28 (24/12), parti pendant une cuisson : huit fers cassés en 12,7 s, l'heure tombe, /home, les huit par terre à 27 blocs.
test('heure de repartir : il ne casse que ce qu’il a le temps de ramasser, et rien ne reste par terre', async () => {
  const eight = ores([[3, 64, 0], [3, 65, 0], [3, 66, 0], [3, 64, 1], [3, 65, 1], [3, 66, 1], [3, 64, -1], [3, 65, -1]]);
  for (const s of [3, 5, 8, 11, 14]) {
    const w = world({ solid: wall, blocks: eight });
    const dug = await w.mine([3, 65, 0], null, { deadline: s * 1000 });
    assert.ok(dug >= 1 && w.time() <= s * 1000, `${s} s : ${dug} cassés, fini à ${w.time()} ms`);
    assert.strictEqual(w.have('raw_iron'), dug, `${s} s : tout ce qui est cassé est en poche`);
    if (dug < 8) assert.strictEqual(w.last().why, 'timeout');
  }
  const none = world({ solid: wall, blocks: eight });
  assert.strictEqual(await none.mine([3, 65, 0], null, { deadline: 1500 }), 0, 'pas le temps d’un seul : il n’y touche pas');
  const free = world({ solid: wall, blocks: eight });
  assert.strictEqual(await free.mine([3, 65, 0]), 8, 'sans heure, rien ne change');
});

test('un coup de pioche de plus tient-il avant l’heure ? Il compte le coup, et ce qui est déjà par terre', () => {
  assert.deepStrictEqual([V.digFits(0, 2500, 0), V.digFits(0, 2400, 0), V.digFits(0, 2500, 1), V.digFits(0, 5300, 7), V.digFits(0, 5200, 7)], [true, false, false, true, false]);
  assert.strictEqual(V.digFits(0, undefined, 30), true);
});

test('minerai hors d’atteinte : un essai, puis on rend la main', async () => {
  const w = world({ solid: (x, y) => y < 64 && x < 6 && x > -6 && Math.abs(y - 60) < 6, blocks: ores([[12, 80, 0]]) });
  assert.strictEqual(await w.mine([12, 80, 0]), 0);
  assert.strictEqual(w.last().why, 'no_path');
  assert.ok(w.time() < 5000, `${w.time()} ms`);
});

test('un nouvel appel arrête l’ancien (l’appelant a expiré et recommence)', async () => {
  let busy = 'duel';
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1]]) });
  setVeinHooks({ busy: () => busy });
  const old = w.mine([3, 65, 0]);
  await new Promise((r) => setTimeout(r, 120));
  const fresh = w.mine([3, 65, 0]);
  busy = null;
  assert.deepStrictEqual([await old, await fresh], [0, 2]);
});

test('tireur traité avant chaque coup de pioche', async () => {
  const w = world({ solid: wall, blocks: ores([[3, 65, 0], [3, 65, 1]]) });
  let n = 0;
  setVeinHooks({ guard: async () => { n++; w.calls.log.push('guard'); return n === 1; } });
  assert.strictEqual(await w.mine([3, 65, 0]), 2);
  assert.deepStrictEqual(w.calls.log.slice(0, 4), ['guard', 'guard', 'dig', 'guard'], 'vrai = il s’est passé quelque chose, on relit avant de creuser');
});

// ─── Le bloc qui cache (24/12, 31 parties : 44 filons abandonnés, 189 s de marche pour rien) ───
// Le trajet amène le bot en diagonale au-dessus du minerai, caché par un seul bloc. Ni la pioche ni le trajet n'acceptaient cette place : il
// repartait creuser 15 à 20 blocs ailleurs, coupé au bout de 10 s. Un joueur casse le bloc qui gêne, d'où il est.
const bank = (x, y) => y < 64 || x >= 1;                        // paroi contre le bot : le fer (1,63,0) est caché par (1,64,0)
const buried = (o) => world({ solid: bank, blocks: ores([[1, 63, 0]]), ...o });
/** La même paroi, avec `n` cases vides sous le minerai. */
const shaft = (n) => (x, y, z) => bank(x, y) && !(x === 1 && z === 0 && y < 63 && y >= 63 - n);
const walks = (w, go) => { w.bot.pathfinder.goto = async (g) => { w.calls.goto.push(g); w.calls.log.push('goto'); return go(); }; return w; };
/** La recherche de chemin expire, comme en jeu : rien n'est ouvert en route. */
const searchFails = (w, ms = 5000) => walks(w, () => { w.advance(ms); throw Object.assign(new Error('Took to long to decide path to goal!'), { name: 'Timeout' }); });
/** Déjà à la place choisie : le trajet aboutit sans un pas. */
const staysPut = (w) => walks(w, () => w.advance(TICK));

test('un seul bloc cache le minerai en diagonale au-dessous : ouvert d’ici, sans trajet', async () => {
  const w = buried();
  w.bot.pathfinder.goal = { reste: 'd’une approche' };
  const dig = w.bot.dig;
  let goal = null;
  w.bot.dig = async (b) => { goal = goal || w.bot.pathfinder.goal; return dig(b); };
  assert.strictEqual(await w.mine([1, 63, 0]), 1);
  assert.deepStrictEqual(w.calls.dig, ['1,64,0', '1,63,0']);
  assert.deepStrictEqual(w.calls.log.slice(0, 2), ['dig', 'dig'], 'aucun trajet avant');
  assert.strictEqual(goal, null, 'il creuse sur place');
  const e = w.last();
  assert.deepStrictEqual([e.stands, e.opened, e.dug, e.got, e.left, e.why], [0, 1, 1, 1, 0, 'done']);
  assert.deepStrictEqual([e.dig_ms, e.walk_ms], [2 * (DIG_MS + V.BREAK_GAP_MS), 0], 'l’ouverture compte comme du creusage');
});

test('l’objet serait perdu (gouffre, ou plus de 4 blocs sous les pieds) : on n’ouvre rien', async () => {
  for (const [n, digs] of [[0, 2], [3, 2], [4, 0], [40, 0]]) {
    const w = searchFails(buried({ solid: shaft(n) }));
    await w.mine([1, 63, 0]);
    assert.strictEqual(w.calls.dig.length, digs, `${n} cases vides sous le minerai`);
  }
});

test('minerai au plafond, caché par un bloc : ouvert si l’objet retombe à ses pieds, pas au-dessus d’un gouffre', async () => {
  const low = (x, y) => y < 64 || y >= 66;                      // galerie de deux de haut, le fer juste au-dessus du plafond
  const feet = [0.85, 64, 0.5];                                 // du milieu de la case, le plafond au-dessus de sa tête le cacherait aussi
  const w = world({ solid: low, feet, blocks: ores([[1, 67, 0]]) });
  assert.strictEqual(await w.mine([1, 67, 0]), 1);
  assert.deepStrictEqual([w.calls.dig, w.have('raw_iron'), w.last().stands], [['1,66,0', '1,67,0'], 1, 0]);
  const pit = searchFails(world({ solid: (x, y, z) => low(x, y) && !(x === 1 && z === 0 && y < 64 && y > 40), feet, blocks: ores([[1, 67, 0]]) }));
  await pit.mine([1, 67, 0]);
  assert.ok(!pit.calls.dig.includes('1,66,0'), 'le bloc ouvert ne retiendra plus l’objet');
});

test('la garde des trajets refuse le bloc, ou de la lave est contre lui : on n’ouvre pas', async () => {
  const guarded = (ok) => {
    const w = searchFails(buried()), asked = [];
    w.bot.pathfinder.movements = { ok, safeToBreak(b) { asked.push(key(b.position.x, b.position.y, b.position.z)); return this.ok; } };
    return { w, asked };
  };
  const no = guarded(false), yes = guarded(true);
  await no.w.mine([1, 63, 0]);
  assert.deepStrictEqual([no.w.calls.dig, no.asked.includes('1,64,0'), no.w.last().opened], [[], true, 0]);
  await yes.w.mine([1, 63, 0]);
  assert.deepStrictEqual(yes.w.calls.dig, ['1,64,0', '1,63,0']);
  const hot = searchFails(buried({ blocks: { ...ores([[1, 63, 0]]), '2,64,0': 'lava' } }));
  await hot.mine([1, 63, 0]);
  assert.deepStrictEqual(hot.calls.dig, []);
});

test('sans pioche : le bloc qui cache n’est pas ouvert à mains nues', async () => {
  const w = searchFails(buried({ items: [{ name: 'cobblestone', type: 4, count: 3 }] }));
  await w.mine([1, 63, 0]);
  assert.deepStrictEqual([w.calls.dig, w.last().opened], [[], 0]);
});

test('minerai sous le sol qui porte le bot : ce sol n’est jamais ouvert ; d’une case à côté, si', async () => {
  const w = staysPut(world({ blocks: ores([[0, 62, 0]]) }));
  assert.strictEqual(await w.mine([0, 62, 0]), 0);
  assert.deepStrictEqual([w.calls.dig, w.last().why, w.last().stands], [[], 'hidden', 2]);
  const side = staysPut(world({ feet: [1.5, 64, 0.5], blocks: ores([[0, 62, 0]]) }));
  assert.strictEqual(await side.mine([0, 62, 0]), 1);
  assert.deepStrictEqual([side.calls.dig, side.last().stands], [['0,63,0', '0,62,0'], 1], 'à plus de 3 blocs de l’œil : une place d’abord');
});

test('deux blocs cachent : jamais avant une marche, ouverts après une marche qui n’a rien montré ; trois, jamais', async () => {
  const deep = (x) => staysPut(world({ solid: bank, blocks: ores([[x, 65, 0]]) }));
  const two = deep(3);
  assert.strictEqual(await two.mine([3, 65, 0]), 1);
  assert.deepStrictEqual(two.calls.log.slice(0, 4), ['goto', 'dig', 'dig', 'dig']);
  assert.deepStrictEqual([two.calls.dig, two.last().opened], [['1,65,0', '2,65,0', '3,65,0'], 2]);
  const three = deep(4);
  assert.strictEqual(await three.mine([4, 65, 0]), 0);
  assert.deepStrictEqual([three.calls.dig, three.last().why], [[], 'hidden']);
});

test('derrière le bloc qui cache, un autre fer du filon : la pierre s’ouvre, puis les deux fers sont pris', async () => {
  const w = staysPut(world({ solid: bank, blocks: ores([[2, 65, 0], [3, 65, 0]]) }));
  assert.strictEqual(await w.mine([3, 65, 0]), 2);
  assert.deepStrictEqual([w.calls.dig, w.last().opened], [['1,65,0', '2,65,0', '3,65,0'], 1]);
  // Un fer DEVANT, relié à rien de connu : ce n'est pas un bloc à ouvrir, son objet resterait par terre.
  const front = staysPut(world({ solid: bank, blocks: ores([[1, 65, 0], [3, 65, 0]]) }));
  await front.mine([3, 65, 0]);
  assert.deepStrictEqual([front.calls.dig, front.last().why], [[], 'hidden']);
});

test('le bloc qui cache ne montre le centre d’aucune face : la pioche le refuserait, on n’y touche pas', async () => {
  const dug = async (...open) => {
    const w = staysPut(world({ solid: () => true, blocks: { ...ores([[0, 64, 0], [0, 65, 0], [0, 64, 1], ...open], 'air'), ...ores([[1, 63, 2]]) } }));
    await w.mine([1, 63, 2]);
    return w.calls.dig;
  };
  assert.deepStrictEqual(await dug(), []);
  assert.strictEqual((await dug([0, 65, 1]))[0], '1,64,1', 'le même bloc, dès qu’on le voit de face');
});

test('par quelle face : celle qui a le moins de blocs devant, puis la plus proche', async () => {
  const near = buried({ feet: [0.5, 64, 1.5] });                // un bloc devant le dessus, un bloc devant le côté, plus loin
  await near.mine([1, 63, 0]);
  assert.strictEqual(near.calls.dig[0], '1,64,0');
  const few = staysPut(world({ solid: bank, blocks: ores([[1, 63, 2]]) }));     // deux devant le dessus, un seul devant le côté, plus loin
  await few.mine([1, 63, 2]);
  assert.strictEqual(few.calls.dig[0], '0,63,2');
});

test('ce qui est tombé est ramassé avant d’ouvrir la suite', async () => {
  const w = world({ solid: bank, blocks: ores([[1, 64, 0], [2, 64, 0]]) });
  const dig = w.bot.dig, bag = [];
  w.bot.dig = async (b) => { bag.push(w.have('raw_iron')); return dig(b); };
  assert.strictEqual(await w.mine([1, 64, 0]), 2);
  assert.deepStrictEqual([w.calls.dig, bag], [['1,64,0', '1,65,0', '2,64,0'], [0, 1, 1]]);
});

test('arrivé au bord de la case : la face la moins bouchée est derrière le sol qui le porte, il ouvre par l’autre', async () => {
  // D'ici le dessus du fer est derrière deux blocs, son côté derrière un seul : celui sur lequel le bot se tient.
  const w = staysPut(buried({ feet: [0.85, 64, 0.5] }));
  assert.strictEqual(await w.mine([1, 63, 0]), 1);
  assert.deepStrictEqual(w.calls.dig, ['1,65,0', '1,64,0', '1,63,0']);
});

test('le minerai est loin : la marche s’arrête en diagonale au-dessus, rien n’est creusé en route, puis il ouvre', async () => {
  const w = buried({ feet: [-5.5, 64, 0.5] });
  const dig = w.bot.dig;
  let from = null;
  w.bot.dig = async (b) => { from = from || [w.bot.entity.position.clone(), w.calls.tunnel.length]; return dig(b); };
  assert.strictEqual(await w.mine([1, 63, 0]), 1);
  assert.deepStrictEqual(w.calls.log.slice(0, 3), ['goto', 'dig', 'dig']);
  assert.deepStrictEqual([from[0].floored(), from[1]], [new Vec3(0, 64, 0), 0]);
  assert.deepStrictEqual([w.last().stands, w.last().opened, w.last().got], [1, 1, 1]);
});

test('but de trajet : en diagonale au-dessus, si le bloc qui couvre s’ouvre et que l’objet se ramasse', () => {
  const end = (w, opens) => V.standGoal(w.bot, [{ x: 1, y: 63, z: 0 }], opens).isEnd(new Vec3(0, 64, 0));
  const asked = [];
  assert.strictEqual(end(buried(), (b) => asked.push(key(b.position.x, b.position.y, b.position.z)) > 0), true);
  assert.deepStrictEqual(asked, ['1,64,0'], 'la garde juge le bloc qui couvre');
  assert.strictEqual(end(buried(), () => false), false, 'la garde refuse');
  assert.deepStrictEqual([3, 4, 40].map((n) => end(buried({ solid: shaft(n) }), () => true)), [true, false, false], 'l’objet tomberait trop bas');
  const rock = world({ solid: () => true, blocks: { ...ores([[1, 63, 0]]), '1,64,0': 'air' } });
  assert.strictEqual(end(rock, () => false), true, 'case vide au-dessus : en vue une fois la sienne ouverte');
  rock.m.set('0,65,0', 'water');
  assert.strictEqual(end(rock, () => true), false, 'jamais la tête sous l’eau');
});

test('le bloc à ouvrir résiste (casse refusée par le serveur) : un seul essai, et le minerai est pris d’ailleurs', async () => {
  const w = buried({ refuse: (k) => k === '1,64,0' });
  assert.strictEqual(await w.mine([1, 63, 0]), 1);
  assert.strictEqual(w.calls.dig.filter((k) => k === '1,64,0').length, 1);
  assert.deepStrictEqual([w.last().opened, w.last().stands, w.have('raw_iron')], [0, 1, 1]);
  const stuck = staysPut(buried({ refuse: (k) => k === '1,64,0' }));
  await stuck.mine([1, 63, 0]);
  assert.deepStrictEqual([stuck.calls.dig, stuck.last().why], [['1,64,0'], 'hidden']);
});

test('ouverture coupée par un combat : reprise après, ce n’était pas un essai', async () => {
  let busy = null, once = true;
  const w = buried({ onTick: (t, bot) => {
    if (!once || !bot.targetDigBlock) return;
    once = false; busy = 'duel'; bot.stopDigging();
    setTimeout(() => { busy = null; }, 50);
  } });
  setVeinHooks({ busy: () => busy });
  assert.strictEqual(await w.mine([1, 63, 0]), 1);
  assert.deepStrictEqual(w.calls.dig, ['1,64,0', '1,64,0', '1,63,0']);
});

test('six blocs ouverts au plus par filon', async () => {
  const line = Array.from({ length: 30 }, (_, z) => [2, 65, z]);
  const w = world({ solid: bank, blocks: ores(line) });
  await w.mine([2, 65, 0], null, { maxMs: 300000 });
  assert.strictEqual(w.last().opened, 6);
  assert.strictEqual(w.calls.dig.filter((k) => k.startsWith('1,')).length, 6);
  assert.ok(w.last().dug > 12, `les suivants, cachés de même, se prennent en marchant comme avant (${w.last().dug})`);
});

test('jeton annulé après l’ouverture : plus un coup de pioche', async () => {
  const token = { cancelled: false };
  const w = buried({ onTick: (t) => { if (t >= DIG_MS) token.cancelled = true; } });
  await w.mine([1, 63, 0], token);
  assert.deepStrictEqual([w.calls.dig, w.last().why], [['1,64,0'], 'cancelled']);
});

// Le bouchon est de nous : la même scène avec le vrai lancer de rayon, les vrais blocs et la vraie garde des trajets.
test('sur les vraies bibliothèques : le bloc qui cache est ouvert, sauf sous du gravier, contre de l’eau, ou si c’est un coffre', async () => {
  const registry = require('prismarine-registry')('1.21.4');
  const World = require('prismarine-world')(registry), Chunk = require('prismarine-chunk')(registry);
  const { Movements } = require('mineflayer-pathfinder');
  const run = async (more = {}) => {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 }), real = new World(null).sync, dug = [];
    const put = (x, y, z, n) => chunk.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[n].defaultState);
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 48; y < 72; y++) if (bank(x - 4, y)) put(x, y, z, 'stone');
    put(5, 63, 4, 'iron_ore');
    for (const [k, n] of Object.entries(more)) put(...k.split(',').map(Number), n);
    real.setColumn(0, 0, chunk);
    const w = searchFails(world({ feet: [4.5, 64, 4.5] }));
    Object.assign(w.bot, { registry, world: real, blockAt: (p) => real.getBlock(p), dig: async (b) => { dug.push(b.name); real.setBlockStateId(b.position, 0); } });
    w.bot.pathfinder.movements = new Movements(w.bot);
    await w.mine([5, 63, 4]);
    return [dug, w.last().opened];
  };
  assert.deepStrictEqual(await run(), [['stone', 'iron_ore'], 1]);
  assert.deepStrictEqual(await run({ '4,64,4': 'torch' }), [['stone', 'iron_ore'], 1], 'une torche ne cache rien');
  for (const [at, n] of [['5,65,4', 'gravel'], ['6,64,4', 'water'], ['5,64,4', 'chest']]) assert.deepStrictEqual(await run({ [at]: n }), [[], 0], n);
});

// 14 des 44 abandons refaisaient, à moins de 4 blocs et de 90 s, une recherche qui venait d'expirer (65 s).
const far = (o) => searchFails(world({ solid: wall, blocks: ores([[6, 65, 0], [6, 65, 2], [6, 67, 2], [6, 65, 3]]), ...o }));
const seen = (w) => [w.last().why, w.last().stands, w.last().again];

test('recherche qui vient d’expirer : le filon voisin s’arrête aussitôt, avec la même raison', async () => {
  const w = far();
  await w.mine([6, 65, 0]);
  assert.deepStrictEqual(seen(w), ['unreachable', 1, undefined]);
  const t = w.time();
  await w.mine([6, 65, 2]);
  await w.mine([6, 67, 2]);
  assert.deepStrictEqual([seen(w), w.calls.goto.length, w.time() - t], [['unreachable', 0, 1], 1, 0]);
  await w.mine([6, 65, 3]);
  assert.deepStrictEqual([seen(w), w.calls.goto.length], [['unreachable', 1, undefined], 2], 'à trois blocs, c’est une autre place');
  const none = walks(far(), () => { w.advance(1000); throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }); });
  await none.mine([6, 65, 0]);
  await none.mine([6, 65, 2]);
  assert.deepStrictEqual([seen(none), none.calls.goto.length], [['no_path', 0, 1], 1]);
});

test('une minute plus tard, ou parti à plus de 6 blocs : la marche est de nouveau tentée', async () => {
  const w = far();
  await w.mine([6, 65, 0]);
  w.advance(40000);
  await w.mine([6, 65, 2]);
  assert.strictEqual(w.last().again, 1);
  w.advance(21000);
  await w.mine([6, 65, 2]);
  assert.deepStrictEqual([seen(w), w.calls.goto.length], [['unreachable', 1, undefined], 2], 'un arrêt immédiat ne prolonge pas la mémoire');
  for (const [x, n] of [[-4.5, 1], [-6.5, 2]]) {
    const v = far();
    await v.mine([6, 65, 0]);
    v.bot.entity.position.x = x;                                // mineflayer déplace le même objet
    await v.mine([6, 65, 2]);
    assert.strictEqual(v.calls.goto.length, n, `parti en x ${x}`);
  }
});

test('place retenue : ce qui est en vue ou s’ouvre d’ici est pris quand même, sans marcher vers le reste', async () => {
  const w = searchFails(world({ solid: bank, blocks: ores([[1, 61, 0], [1, 63, 0], [2, 63, 0], [3, 63, 0]]) }));
  await w.mine([1, 61, 0]);
  assert.deepStrictEqual([seen(w), w.calls.dig], [['unreachable', 1, undefined], []]);
  assert.strictEqual(await w.mine([1, 63, 0]), 2);
  assert.deepStrictEqual([seen(w), w.last().opened, w.calls.dig], [['unreachable', 0, 1], 1, ['1,64,0', '1,63,0', '2,63,0']]);
});

test('un minerai cassé avant l’échec : la place n’est pas retenue ; et la liste reste courte', async () => {
  const w = searchFails(world({ solid: wall, blocks: ores([0, 1, 2, 3, 4, 5, 6, 7, 8].map((z) => [3, 65, z])) }));
  assert.ok(await w.mine([3, 65, 0]) >= 3);
  assert.deepStrictEqual(seen(w), ['unreachable', 1, undefined]);
  await w.mine([3, 65, 8]);
  assert.deepStrictEqual(seen(w), ['unreachable', 1, undefined]);
  const zs = [0, 3, 6, 9, 12, 15, 18, 21, 24];
  const many = searchFails(world({ solid: wall, blocks: ores(zs.map((z) => [6, 65, z])) }), 1000);
  for (const z of zs) await many.mine([6, 65, z]);
  assert.deepStrictEqual([many.calls.goto.length, many.bot._mcaBlind.length], [9, 8]);
  await many.mine([6, 65, 24]);
  assert.strictEqual(many.last().again, 1, 'la dernière est connue');
  await many.mine([6, 65, 0]);
  assert.strictEqual(many.last().again, undefined, 'la plus ancienne est oubliée');
});

test('se placer : coupé au bout de 6 s (98 % des marches réussies durent moins de 4,4 s)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const settle = async () => { for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r)); };
  const w = walks(world({ solid: wall, blocks: ores([[6, 65, 0]]) }), () => new Promise(() => {}));
  let done = false;
  w.mine([6, 65, 0]).then(() => { done = true; });
  await settle();
  t.mock.timers.tick(5900);
  await settle();
  assert.deepStrictEqual([w.calls.goto.length, done], [1, false]);
  t.mock.timers.tick(200);
  await settle();
  assert.strictEqual(done, true);
  assert.strictEqual(w.last().why, 'unreachable');
});

test('trace : la case des pieds au début du filon', async () => {
  const w = world({ solid: wall, feet: [-7.5, 64, 0.5], blocks: ores([[3, 66, 0]]) });
  await w.mine([3, 66, 0]);
  assert.deepStrictEqual([w.last().from, w.last().opened], [[-8, 64, 0], 0]);
  assert.notStrictEqual(Math.floor(w.bot.entity.position.x), -8);
});

// ─── Le premier diamant (25/12, 18 robots, 631 cibles : 131 atteintes puis laissées, 39 min) ───
// Le vrai texte de _digDiamondAt (index.js) jusqu'au vrai minage, dans ce monde-ci : le câblage est essayé avec le geste.
const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const fnSrc = (n) => SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'))[0];
const gems = (...list) => ores(list, 'deepslate_diamond_ore');
const cave = (o) => world({ items: [{ name: 'iron_pickaxe', type: 830, count: 1 }], ...o });
/** → [verdict, raison, diamants gagnés, bloc visé cassé, coupé par la survie] */
async function digDiamond(w, at, tok = { cancelled: false }) {
  const sb = { bot: w.bot, vec3Lib: (x, y, z) => new Vec3(x, y, z), setTimeout, clearTimeout, swallow() {}, sleep: w.opts.sleep, stopMotion() { w.bot.pathfinder.setGoal(null); },
    digVisibleOre, mineVeinAt: (b, t, k, n, o) => mineVeinAt(b, t, k, n, { ...w.opts, ...o }) };
  const dig = vm.runInNewContext(`'use strict'; ${fnSrc('withTimeout')} ${fnSrc('_digDiamondAt')} _digDiamondAt`, sb);
  const r = await dig({ x: at[0], y: at[1], z: at[2] }, tok);
  return [r.outcome, r.why, r.mined, r.broken, !!r.interrupted];
}
const MINED = (n) => ['mined', null, n, true, false];
/** Les `n` premiers trajets pour se placer échouent ainsi ; l'objet, lui, est à deux pas : ce trajet-là aboutit. */
const fails = (w, n, ms, name, message) => {
  const real = w.bot.pathfinder.goto;
  let k = 0;
  w.bot.pathfinder.goto = async (g) => { if (w.calls.dig.length || k++ >= n) return real(g); w.calls.goto.push(g); w.advance(ms); throw Object.assign(new Error(message), { name }); };
  return w;
};
const expires = (w, n) => fails(w, n, 5000, 'Timeout', 'Took to long to decide path to goal!');
const stolen = (w, n) => fails(w, n, 300, 'GoalChanged', 'The goal was changed before it could be completed!');

test('diamant caché par un seul bloc, à deux pas : ouvert d’ici, sans trajet avant', async () => {
  const w = expires(cave({ solid: bank, blocks: gems([1, 63, 0]) }), 9);
  assert.deepStrictEqual(await digDiamond(w, [1, 63, 0]), MINED(1));
  assert.deepStrictEqual([w.calls.dig, w.calls.log.slice(0, 2)], [['1,64,0', '1,63,0'], ['dig', 'dig']]);
});

test('à portée de bras, caché, et la recherche de place expire : ce qui le cache s’ouvre d’ici, deux blocs au plus', async () => {
  for (const [x, feet, digs] of [[3, -0.5, ['2,65,0', '3,65,0']], [4, 0.5, ['2,65,0', '3,65,0', '4,65,0']]]) {
    const w = expires(cave({ solid: (a, y) => y < 64 || a >= 2, feet: [feet, 64, 0.5], blocks: gems([x, 65, 0]) }), 1);
    assert.deepStrictEqual(await digDiamond(w, [x, 65, 0]), MINED(1), `x ${x}`);
    assert.deepStrictEqual(w.calls.dig, digs);
  }
  const deep = expires(cave({ solid: (a, y) => y < 64 || a >= 1, blocks: gems([4, 65, 0]) }), 9);
  assert.deepStrictEqual(await digDiamond(deep, [4, 65, 0]), ['blocked', 'unreachable', 0, false, false], 'trois blocs : laissé');
  assert.deepStrictEqual([deep.calls.dig, deep.calls.goto.length], [[], 1]);
});

test('diamant à 5,5 blocs : il s’approche, puis casse tout le filon de la même place', async () => {
  const w = cave({ solid: wall, feet: [-2.5, 64, 0.5], blocks: gems([3, 65, 0], [3, 65, 1]) });
  assert.deepStrictEqual(await digDiamond(w, [3, 65, 0]), MINED(2));
  assert.deepStrictEqual(w.calls.log.slice(0, 3), ['goto', 'dig', 'dig']);
});

test('coup de pioche coupé par un duel : repris dès que la main est libre', async () => {
  let busy = null, once = true;
  const w = cave({ solid: wall, blocks: gems([3, 65, 0]), onTick: (t, bot) => {
    if (!once || !bot.targetDigBlock) return;
    once = false; busy = 'duel'; bot.stopDigging();
    setTimeout(() => { busy = null; }, 50);
  } });
  setVeinHooks({ busy: () => busy });
  assert.deepStrictEqual(await digDiamond(w, [3, 65, 0]), MINED(1));
  assert.strictEqual(w.calls.dig.length, 2);
});

test('duel qui ne finit pas : « coupé », pas un échec de ce diamant, et jamais plus de 60 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let busy = null;
  const w = cave({ solid: wall, blocks: gems([3, 65, 0]), onTick: (s, bot) => { if (bot.targetDigBlock) { busy = 'duel'; bot.stopDigging(); } } });
  setVeinHooks({ busy: () => busy });
  let r = null;
  digDiamond(w, [3, 65, 0]).then((v) => { r = v; });
  for (let k = 0; k < 200 && !r; k++) { w.advance(500); t.mock.timers.tick(500); for (let j = 0; j < 5; j++) await new Promise((q) => setImmediate(q)); }
  assert.deepStrictEqual(r, ['blocked', 'timeout', 0, false, true]);
  assert.ok(w.time() <= 60000, `${w.time()} ms`);
});

test('trajet volé par une fuite : il repart ; volé trois fois : « coupé », pas un échec', async () => {
  const go = (n) => stolen(cave({ solid: wall, feet: [-2.5, 64, 0.5], blocks: gems([3, 65, 0]) }), n);
  assert.deepStrictEqual(await digDiamond(go(2), [3, 65, 0]), MINED(1));
  const w = go(99);
  assert.deepStrictEqual(await digDiamond(w, [3, 65, 0]), ['blocked', 'interrupted', 0, false, true]);
  assert.strictEqual(w.calls.goto.length, 3);
});

test('diamant au plafond, tombé cinq blocs plus bas, à deux blocs de lui : ramassé ; au fond d’un puits : laissé', async () => {
  const w = cave({ blocks: gems([2, 69, 0]) });
  assert.deepStrictEqual(await digDiamond(w, [2, 69, 0]), MINED(1));
  const pit = cave({ solid: (x, y, z) => y < 64 && !(x === 2 && z === 0 && y > 57), blocks: gems([2, 64, 0]) });
  assert.deepStrictEqual(await digDiamond(pit, [2, 64, 0]), ['blocked', 'drop_lost', 0, true, false]);
  assert.strictEqual(pit.calls.goto.length, 0, 'six blocs sous ses pieds : il n’y descend pas');
});

test('déjà pris en arrivant : rien à creuser ; pioche de pierre : pas un coup ; jeton annulé : rendu tel quel', async () => {
  const none = cave();
  assert.deepStrictEqual([await digDiamond(none, [3, 65, 0]), none.calls.log], [['gone', 'gone', 0, false, false], []]);
  const soft = cave({ solid: wall, blocks: gems([3, 65, 0]), items: [PICK] });
  assert.deepStrictEqual([await digDiamond(soft, [3, 65, 0]), soft.calls.dig], [['blocked', 'no_tool', 0, false, false], []]);
  const off = cave({ solid: wall, blocks: gems([3, 65, 0]) });
  assert.deepStrictEqual([await digDiamond(off, [3, 65, 0], { cancelled: true }), off.calls.dig], [['cancelled', 'cancelled', 0, false, false], []]);
});

test('laissé : la vraie raison remonte (lave, message exact de la pioche, casse sans effet)', async () => {
  const why = async (o, more = {}) => { const w = cave({ solid: wall, blocks: gems([3, 65, 0]), ...o }); Object.assign(w.bot, more); return digDiamond(w, [3, 65, 0]); };
  const left = (r) => ['blocked', r, 0, false, false];
  assert.deepStrictEqual(await why({ blocks: { ...gems([3, 65, 0]), '3,66,0': 'lava' } }), left('lava'));
  assert.deepStrictEqual(await why({}, { dig: async () => { throw new Error('Block not in view'); } }), left('Block not in view'));
  assert.deepStrictEqual(await why({ refuse: () => true }), left('dig_no_effect'));
});
