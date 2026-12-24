'use strict';
// Vider un filon comme un joueur (23/12). Mesuré sur 9 parties : 13 s par minerai de grotte avec collectBlock,
// contre 1,2 s de coup de pioche. Tout passe par la vraie entrée, floodFillVein.
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { RaycastIterator } = require('prismarine-world').iterators;
const { floodFillVein, setVeinHooks, veinBusy } = require('./branchMine');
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
    world: { raycast(from, dir, range) {
      const it = new RaycastIterator(from, dir, range);
      for (let q = from.floored(); q; q = it.next()) if (isSolid(q.x, q.y, q.z)) return { position: new Vec3(q.x, q.y, q.z) };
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
  return { bot, calls, m, inv, have, mine, time: () => t, advance, last: () => calls.emits.filter((e) => e.type === 'vein_mined').pop() };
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
