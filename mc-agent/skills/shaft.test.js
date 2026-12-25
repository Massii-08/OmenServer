'use strict';
// LE PUITS, AVEC LA VRAIE PHYSIQUE (bench/monde.js) : un bloc par niveau, droit sous les pieds, et la tête couverte.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { world, miner, waitTicks, SOUTH, EAST } = require('../bench/monde');
const { descendDiagonal } = require('./descendDiagonal');
const { sinkCheck, LOOK, FALL_MAX, OPEN_MAX } = require('./shaft');
const { stairGains, stairDir } = require('../caveIron');

const rock = (x, y, z) => (y <= 59 || (y <= 65 && (x || z)) ? 'stone' : null);
const plain = (x, y, z) => (y <= 59 ? 'stone' : null);
const LIQUID = /water|lava/;
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];

/** Il sait aussi poser : la case est pleine deux ticks plus tard, si la paroi visée est pleine. */
function builder(w) {
  const { bot } = w;
  bot.put = [];
  bot.placeBlock = async (ref, face) => {
    const q = { x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z };
    await waitTicks(bot, 2);
    if (w.at(ref.position.x, ref.position.y, ref.position.z).boundingBox !== 'block') throw new Error('rien contre quoi poser');
    bot.put.push([q.x, q.y, q.z]);
    w.set(q.x, q.y, q.z, 'cobblestone');
  };
  return bot;
}

/** Suit le bot : ses appuis (une ligne par case où il s'est posé), sa plus grande chute, les blocs cassés sous ses pieds. */
function follow(w) {
  const { bot } = w;
  const f = { stands: [], fall: 0, under: [], wet: false };
  let y0 = bot.entity.position.y;
  const cell = () => [Math.floor(bot.entity.position.x), Math.round(bot.entity.position.y), Math.floor(bot.entity.position.z)];
  f.stands.push(cell());
  bot.on('physicsTick', () => {
    const e = bot.entity;
    if (e.isInWater || e.isInLava) f.wet = true;
    if (!e.onGround) return;
    f.fall = Math.max(f.fall, y0 - e.position.y); y0 = e.position.y;
    const c = cell(), l = f.stands[f.stands.length - 1];
    if (c[1] !== l[1]) f.stands.push(c);
  });
  const dig = bot.dig;
  bot.dig = function (b, look) {
    const p = bot.entity.position, q = b.position;
    if (q.x === Math.floor(p.x) && q.z === Math.floor(p.z) && q.y < p.y) {
      f.under.push({ q, look, near: SIDES.map(([x, y, z]) => w.at(q.x + x, q.y + y, q.z + z).name) });
    }
    return dig.apply(this, arguments);
  };
  return f;
}
/** De combien tomberait celui qui entre dans chaque colonne ? Du palier d'avant jusqu'au fond, ou jusqu'au bloc posé dedans. */
function deepest(stands, put = []) {
  let max = 0, i = 0;
  while (i < stands.length) {
    let j = i;
    while (j + 1 < stands.length && stands[j + 1][0] === stands[i][0] && stands[j + 1][2] === stands[i][2]) j++;
    const top = i ? stands[i - 1][1] : stands[0][1];
    const lids = put.filter((q) => q[0] === stands[i][0] && q[2] === stands[i][2] && q[1] < top).map((q) => q[1] + 1);
    max = Math.max(max, top - Math.max(stands[j][1], ...lids));
    i = j + 1;
  }
  return max;
}

test('vingt niveaux : un bloc par niveau, 20 ticks au plus, chutes d un bloc, une seule colonne, fermée au-dessus de lui', async () => {
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    for (const land of [rock, plain]) {
      const w = world(land, { pos: [0.5, 60, 0.5], yaw });
      miner(w); const bot = builder(w), f = follow(w), t0 = bot.ticks;
      const r = await descendDiagonal(bot, { targetY: 40, maxDepth: 40, maxTurns: 6, shaft: true });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.strictEqual(bot.entity.position.y, 40);
      assert.strictEqual(bot.dug.length, 20);
      assert.ok((bot.ticks - t0) / 20 <= 20, `ticks par niveau : ${(bot.ticks - t0) / 20}`);
      assert.strictEqual(Math.round(f.fall), 1);
      assert.strictEqual(new Set(f.stands.map(([x, , z]) => x + ',' + z)).size, 1);
      assert.strictEqual(bot.put.length, 1, JSON.stringify(bot.put));
      assert.ok(deepest(f.stands, bot.put) <= OPEN_MAX, JSON.stringify([f.stands, bot.put]));
      assert.strictEqual(r.shaft.levels, 20);
      assert.strictEqual(r.shaft.lids, 1);
      assert.ok(f.under.every((u) => u.look === 'ignore'), 'le regard est déjà baissé : mineflayer ne tourne pas la tête vers un cap au hasard');
      assert.strictEqual(bot.gotos, 0);
      assert.strictEqual(bot.keys.forward, false);
      w.stop();
    }
  }
});

test('rien pour se couvrir la tête : quatre niveaux par colonne, une marche, et ainsi de suite', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  const bot = miner(w), f = follow(w), t0 = bot.ticks;
  const r = await descendDiagonal(bot, { targetY: 40, maxDepth: 40, maxTurns: 6, shaft: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(deepest(f.stands) <= OPEN_MAX, JSON.stringify(f.stands));
  assert.ok(bot.dug.length <= 30, `blocs cassés : ${bot.dug.length}`);
  assert.ok((bot.ticks - t0) / 20 <= 27, `ticks par niveau : ${(bot.ticks - t0) / 20}`);
  assert.strictEqual(r.shaft.lids, 0);
  assert.strictEqual(bot.gotos, 0);
  w.stop();
});

test('sans `shaft` : l escalier d avant, jamais un coup sous ses pieds', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w), f = follow(w);
  const r = await descendDiagonal(bot, { targetY: 50, maxDepth: 40, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(f.under.length, 0);
  assert.strictEqual(bot.dug.length, 30);
  assert.strictEqual(bot.put.length, 0);
  assert.strictEqual(r.shaft, undefined);
  w.stop();
});

test('sinkCheck : quatre niveaux regardés, parois comprises ; il dit pourquoi non', () => {
  const at = (change) => (x, y, z) => {
    const k = `${x},${y},${z}`;
    const n = k in change ? change[k] : y <= 59 ? 'stone' : 'air';
    return n === null ? null : { name: n, boundingBox: /air|water|lava|torch/.test(n) ? 'empty' : 'block' };
  };
  const why = (change) => sinkCheck(at(change), 0, 60, 0).why;
  assert.deepStrictEqual([why({}), sinkCheck(at({}), 0, 60, 0).fall], [null, 1]);
  assert.strictEqual(sinkCheck(at({}), 0, 60, 0).block.name, 'stone');
  for (let k = 1; k <= LOOK; k++) {
    assert.strictEqual(why({ [`0,${60 - k},0`]: 'lava' }), 'lava', 'dessous ' + k);
    assert.strictEqual(why({ [`-1,${60 - k},0`]: 'lava' }), 'lava', 'à côté ' + k);
    assert.strictEqual(why({ [`0,${60 - k},1`]: 'water' }), 'water', 'à côté ' + k);
    assert.strictEqual(why({ [`0,${60 - k},0`]: null }), 'unknown');
  }
  assert.strictEqual(why({ [`0,${60 - LOOK - 1},1`]: 'lava' }), null, 'plus bas, il le verra en approchant');
  // Une grotte dessous : trois blocs de chute au plus, sur un sol qui porte, et rien de liquide au fond.
  const cave = (from, n, more = {}) => Object.assign(Object.fromEntries(Array.from({ length: n }, (_, i) => [`0,${from - i},0`, 'air'])), more);
  assert.deepStrictEqual([1, 2, 3].map((n) => why(cave(58, n))), [null, null, 'void']);
  assert.strictEqual(sinkCheck(at(cave(58, 2)), 0, 60, 0).fall, FALL_MAX);
  assert.strictEqual(sinkCheck(at(cave(57, 2)), 0, 60, 0).fall, 1, 'la grotte est un bloc plus bas : ce coup-ci, une chute d un bloc');
  assert.strictEqual(why(cave(57, 6)), 'void', 'un toit de grotte se quitte avant d être dessus');
  assert.strictEqual(why(cave(58, 2, { '1,57,0': 'lava' })), 'lava');
  assert.strictEqual(why(cave(56, 2, { '1,54,0': 'lava' })), 'lava', 'au fond de la grotte aussi');
  assert.strictEqual(why(cave(58, 2, { '0,56,0': 'magma_block' })), 'floor');
  assert.strictEqual(why({ '0,58,0': 'magma_block' }), 'floor');
  assert.strictEqual(why({ '0,58,0': 'gravel' }), null);
  assert.strictEqual(why({ '0,58,0': 'gravel', '0,57,0': 'air' }), 'floor', 'ce gravier ne tient à rien');
  assert.strictEqual(why({ '0,62,0': 'gravel' }), 'falling');
  for (const n of ['oak_planks', 'chest', 'bedrock', 'obsidian', 'spawner', 'furnace']) assert.strictEqual(why({ '0,59,0': n }), 'ground', n);
  // Au fond, la lave commence à -55 : depuis -51 il la voit encore, sous lui et dans les quatre parois. Plus bas, l'escalier et ses sondages.
  assert.deepStrictEqual([-45, -50, -51, -52, -53].map((y) => sinkCheck(at({}), 0, y, 0).why), [null, null, null, 'deep', 'deep']);
  for (const k of ['0,-55,0', '1,-55,0', '-1,-55,0', '0,-55,1', '0,-55,-1', '0,-53,1']) {
    assert.strictEqual(sinkCheck(at({ [k]: 'lava' }), 0, -51, 0).why, 'lava', k);
  }
});

// 24/12, siteD14 : de -45 à -54 en escalier, trois blocs par marche et 3,5 s chacune.
test('jusqu au fond : tout droit de -40 à -52, deux marches ; une mare à -55 sous lui, il la voit et ne s y mouille pas', async () => {
  const deep = (x, y, z) => rock(x, y + 100, z) && 'deepslate';
  const pool = (x, y, z) => (y <= -55 && Math.abs(x) <= 2 && Math.abs(z) <= 2 ? 'lava' : deep(x, y, z));
  for (const [land, levels, steps] of [[deep, 12, 2], [pool, 11, 3]]) {
    const w = world(land, { pos: [0.5, -40, 0.5], yaw: EAST });
    miner(w); const bot = builder(w), f = follow(w), t0 = bot.ticks;
    const r = await descendDiagonal(bot, { targetY: -54, maxDepth: 60, maxTurns: 6, shaft: true });
    const say = `${JSON.stringify(r)} ${bot.dug.length} blocs, ${bot.ticks - t0} ticks`;
    assert.strictEqual(r.ok, true, say);
    assert.deepStrictEqual([bot.entity.position.y, r.shaft.levels, bot.dug.length], [-54, levels, levels + 3 * steps], say);
    assert.ok(!f.wet && f.under.every((u) => !u.near.some((n) => LIQUID.test(n))), say);
    w.stop();
  }
});

test('sous les pieds : ni vide, ni lave, ni eau, ni sol qui brûle ou qui tombe ; il change de colonne et continue', async () => {
  for (const bad of ['air', 'lava', 'water', 'magma_block', 'gravel']) {
    const w = world((x, y, z) => {
      if (x === 0 && z === 0 && y <= 56 && y >= 52) return bad === 'air' ? null : y === 56 ? bad : bad === 'gravel' ? null : 'stone';
      return rock(x, y, z);
    }, { pos: [0.5, 60, 0.5], yaw: EAST });
    miner(w); const bot = builder(w), f = follow(w);
    const r = await descendDiagonal(bot, { targetY: 40, maxDepth: 60, maxTurns: 6, shaft: true });
    const say = `${bad} : ${JSON.stringify([r, f.stands])}`;
    assert.strictEqual(r.ok, true, say);
    assert.ok(f.under.length >= 15 && f.under.every((u) => u.q.x !== 0 || u.q.z !== 0 || u.q.y > 56), say);
    assert.ok(!f.wet && f.fall < 1.01, say);
    assert.ok(bot.dug.length <= (bad === 'lava' ? 26 : 24), `${say} ${bot.dug.length} blocs`);   // la lave : une colonne de plus à l'écart
    w.stop();
  }
  for (const bad of ['lava', 'water']) {
    const w = world((x, y, z) => (x === 0 && z === -1 && y === 57 ? bad : rock(x, y, z)), { pos: [0.5, 60, 0.5], yaw: EAST });
    miner(w); const bot = builder(w), f = follow(w);
    const r = await descendDiagonal(bot, { targetY: 40, maxDepth: 60, maxTurns: 6, shaft: true });
    assert.strictEqual(r.ok, true, bad + JSON.stringify(r));
    assert.ok(f.under.every((u) => !u.near.some((n) => LIQUID.test(n))), JSON.stringify(f.under));
    w.stop();
  }
});

test('une grotte à trois blocs sous lui : il s y laisse tomber, sans une égratignure', async () => {
  const w = world((x, y, z) => (y <= 52 && y >= 51 && Math.abs(x) < 5 && Math.abs(z) < 5 ? null : rock(x, y, z)), { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w), f = follow(w);
  const r = await descendDiagonal(bot, { targetY: 45, maxDepth: 60, maxTurns: 6, shaft: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(Math.round(f.fall), FALL_MAX);
  assert.strictEqual(bot.dug.length, 13, 'deux niveaux de moins à creuser');
  w.stop();
});

test('quarante mondes au hasard (grottes, lave, eau, gravier) : jamais mouillé, jamais blessé, aucun coup sous ses pieds vers un liquide', async () => {
  let done = 0, sunk = 0, plainDone = 0;
  for (let seed = 1; seed <= 40; seed++) {
    let s = seed * 7919;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const blobs = [];
    for (let i = 0; i < 26; i++) blobs.push({ x: Math.round(rnd() * 24 - 12), y: Math.round(20 + rnd() * 34), z: Math.round(rnd() * 24 - 12), r: 1 + rnd() * 2.2, n: [null, null, null, 'lava', 'water', 'gravel'][Math.floor(rnd() * 6)] });
    const land = (x, y, z) => {
      if (y > 56) return rock(x, y, z);
      for (const b of blobs) if ((x - b.x) ** 2 + (y - b.y) ** 2 + (z - b.z) ** 2 <= b.r * b.r) return b.n;
      return rock(x, y, z);
    };
    const go = async (opts) => {
      const w = world(land, { pos: [0.5, 60, 0.5], yaw: [0, Math.PI / 2, Math.PI, -Math.PI / 2][seed % 4] });
      miner(w); const bot = builder(w), f = follow(w);
      const r = await descendDiagonal(bot, Object.assign({ targetY: 25, maxDepth: 80, maxTurns: 6 }, opts));
      w.stop();
      return { r, f, bot };
    };
    const { r, f, bot } = await go({ shaft: true });
    const say = `graine ${seed} : ${JSON.stringify(r)}`;
    for (const u of f.under) assert.ok(!u.near.some((n) => LIQUID.test(n)), say);
    assert.strictEqual(f.wet, false, say);
    assert.ok(f.fall < 4.01, `${say} chute ${f.fall}`);
    assert.strictEqual(bot.keys.forward, false, say);
    assert.ok(deepest(f.stands, bot.put) <= OPEN_MAX + FALL_MAX, `${say} ${JSON.stringify([f.stands, bot.put])}`);
    if (r.ok) done++;
    sunk += (r.shaft && r.shaft.levels) || 0;
    if ((await go({})).r.ok) plainDone++;
  }
  assert.ok(done >= plainDone, `arrivés : ${done} au puits, ${plainDone} à l'escalier`);
  assert.ok(sunk >= 700, `niveaux tout droit : ${sunk}`);
});

test('décalé dans sa case : il se remet au milieu, sans tourner la tête, puis creuse', async () => {
  for (const [x, z] of [[0.74, 0.5], [0.5, 0.21], [0.76, 0.27], [0.24, 0.76]]) for (const yaw of [0, 0.7, EAST, 2.6]) {
    const w = world(plain, { pos: [x, 60, z], yaw });
    miner(w); const bot = builder(w), f = follow(w), t0 = bot.ticks;
    let turned = 0; const look = bot.look; bot.look = async (a, b) => { if (Math.abs(a - yaw) > 0.01) turned++; return look(a, b); };
    const r = await descendDiagonal(bot, { targetY: 50, maxDepth: 40, maxTurns: 6, shaft: true });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(bot.dug.length, 10, JSON.stringify(bot.dug));
    assert.strictEqual(turned, 0);
    assert.ok(bot.ticks - t0 <= 225, `${bot.ticks - t0} ticks`);
    assert.ok(Object.values(bot.keys).every((k) => !k), JSON.stringify(bot.keys));
    assert.strictEqual(f.under.length, 10);
    w.stop();
  }
});

test('vers une grappe : tout droit tant qu il reste plus à descendre qu à avancer, puis l escalier, sans un bloc de trop', async () => {
  for (const [h, drop] of [[5, 20], [2, 12], [12, 12], [0, 10], [3, 24], [10, 6]]) {
    const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
    miner(w); const bot = builder(w);
    const t = { x: h, y: 60 - drop, z: 0 };
    const r = await descendDiagonal(bot, { targetY: t.y, maxDepth: 60, maxTurns: 6, shaft: true,
      steer: (q, d) => stairDir(q, t, d), capOk: (q, d) => stairGains(q, t, d) });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(Math.floor(bot.entity.position.x), Math.min(h, drop), `${h}/${drop}`);
    assert.strictEqual(bot.dug.length, Math.max(0, drop - h) + 3 * Math.min(h, drop), `${h}/${drop}`);
    w.stop();
  }
});

test('stairGains : tout droit, il reste au moins un niveau de plus que de chemin à plat', () => {
  const t = { x: 5, y: 10, z: -3 };
  const down = (y) => stairGains({ x: 0, y, z: 0 }, t, { dx: 0, dz: 0 });
  assert.deepStrictEqual([17, 18, 19, 20].map(down), [false, false, true, true]);
});

test('un nid connu sous lui (`capOk`) : pas de puits, l escalier', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w), f = follow(w);
  const r = await descendDiagonal(bot, { targetY: 50, maxDepth: 40, maxTurns: 6, shaft: true, capOk: (p, d) => !!(d.dx || d.dz) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(f.under.length, 0);
  assert.strictEqual(bot.dug.length, 30);
  w.stop();
});

test('un coup coupé sous ses pieds se reprend, le regard déjà baissé ; un bloc refusé là se laisse, il prend une marche', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w), f = follow(w);
  let cuts = 0;
  bot.on('physicsTick', () => { if (cuts < 3 && bot.targetDigBlock && bot.ticks % 9 === 0) { cuts++; bot.stopDigging(); } });
  const r = await descendDiagonal(bot, { targetY: 50, maxDepth: 40, maxTurns: 6, shaft: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(cuts, 3);
  assert.ok(f.under.every((u) => u.look === 'ignore'));
  w.stop();

  const v = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(v); const b2 = builder(v);
  const dig = b2.dig;                                          // la garde du sol (floorGuard.js) refuse ce bloc-là
  b2.dig = function (b) { return b.position.x === 0 && b.position.z === 0 && b.position.y === 57 ? Promise.reject(new Error('void_below')) : dig.apply(this, arguments); };
  const r2 = await descendDiagonal(b2, { targetY: 50, maxDepth: 40, maxTurns: 6, shaft: true });
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(b2.dug.length, 12);
  v.stop();
});

test('la main prise (repas, duel) : ni coup ni bloc posé tant qu elle ne se libère pas', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w);
  let busy = null, during = 0;
  bot.on('physicsTick', () => { const y = bot.entity.position.y; if (y <= 57 && bot.ticks < 160) busy = 'combat'; else busy = null; if (busy && bot.ticks > 100) during += bot.targetDigBlock ? 1 : 0; });
  const r = await descendDiagonal(bot, { targetY: 50, maxDepth: 40, maxTurns: 6, shaft: true, handBusy: () => busy });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(during <= 1, `${during} ticks de pioche pendant le duel`);
  assert.strictEqual(bot.put.length, 1);
  w.stop();
});

test('index.js : le puits par défaut, sauf l escalier à pierre (il remonte à pied, il veut des blocs, pas de la profondeur)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /_descendDiagonalRaw\(b, Object\.assign\(\{ maxTurns: 6, shaft: true,/);
  assert.match(src, /stopWhen: \(\) => cobble\(\) - have0 >= want \|\| done\(\), shaft: false,/);
  assert.match(src, /emit\(Object\.assign\(\{ type: 'shaft',/);
});

// DEEP DARK (24/12) : un crieur ou un warden dessous ; à cent blocs des bases de la carte habituelle, 22 à 39 % du niveau -54 est à moins de 16 blocs d'un crieur.
test('puits : le deep dark sous ses pieds l arrête, il reprend à côté dès qu il peut', async () => {
  const w = world(rock, { pos: [0.5, 60, 0.5], yaw: EAST });
  miner(w); const bot = builder(w), f = follow(w);
  const dark = (q) => q.y < 52 && q.x < 4;
  bot._mcaDarkAvoid = dark;
  const r = await descendDiagonal(bot, { targetY: 40, maxDepth: 60, maxTurns: 6, shaft: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.shaft.why.dark > 0, JSON.stringify(r.shaft));
  assert.ok(f.stands.every(([x, y, z]) => !dark({ x, y, z })), JSON.stringify(f.stands));
  w.stop();
});
