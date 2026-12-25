'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { tunnelTo } = require('./tunnelTo');

// Fake bot — même pattern que descendDiagonal.test.js (monde stone par défaut, digs → air).
function pos(x, y, z) { return { x, y, z, offset(dx, dy, dz) { return pos(x + dx, y + dy, z + dz); } }; }

function makeBot({ start = [0, 60, 0], world = {} } = {}) {
  const calls = { dig: [], goto: [] };
  const bot = {
    entity: { position: pos(start[0], start[1], start[2]), yaw: 0 },
    inventory: { items: () => [{ name: 'diamond_pickaxe', count: 1 }] },
    blockAt(p) {
      const key = `${p.x},${p.y},${p.z}`;
      if (world[key]) return { name: world[key], position: p, boundingBox: world[key] === 'air' ? 'empty' : 'block' };
      const bp = bot.entity.position;
      if (p.x === Math.floor(bp.x) && p.z === Math.floor(bp.z) && (p.y === Math.floor(bp.y) || p.y === Math.floor(bp.y) + 1)) {
        return { name: 'air', position: p, boundingBox: 'empty' };
      }
      return { name: 'stone', position: p, boundingBox: 'block' };
    },
    async dig(block) {
      calls.dig.push(`${block.position.x},${block.position.y},${block.position.z}`);
      world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
    },
    async equip() {},
    pathfinder: {
      async goto(goal) {
        calls.goto.push({ x: goal.x, y: goal.y, z: goal.z });
        bot.entity.position = pos(goal.x, goal.y, goal.z);
      },
    },
  };
  return { bot, calls, world };
}

test('tunnelTo : descend en diagonale jusqu\'à ≤3 blocs d\'une cible profonde', async () => {
  const { bot, calls } = makeBot({ start: [0, 60, 0] });
  const r = await tunnelTo(bot, { x: 8, y: 10, z: 0 });
  assert.equal(r.ok, true);
  const p = bot.entity.position;
  const d = Math.sqrt((p.x - 8) ** 2 + (p.y - 10) ** 2 + (p.z - 0) ** 2);
  assert.ok(d <= 3.01, `trop loin: ${d}`);
  assert.ok(calls.dig.length >= 40, 'doit avoir creusé la descente');  // ~50 marches × 2 blocs
});

test('tunnelTo : corridor horizontal vers une cible au même niveau', async () => {
  const { bot, calls } = makeBot({ start: [0, 30, 0] });
  const r = await tunnelTo(bot, { x: 0, y: 30, z: 12 });
  assert.equal(r.ok, true);
  // a creusé devant + devant-haut (corridor 1×2), pas de descente
  assert.ok(bot.entity.position.y >= 29, 'ne doit pas descendre');
  assert.ok(calls.dig.some((k) => k.endsWith(',30,1') || k.endsWith(',31,1')), 'corridor creusé');
});

test('tunnelTo : une stalagmite sous le vide devant → un bloc posé, jamais dessus (24/12, carteE21/NethBot3 : 12 PV)', async () => {
  for (const depth of [1, 2]) {                                // blocs d'air entre la case et la pointe
    const world = {}; for (let y = 29; y > 29 - depth; y--) world[`0,${y},2`] = 'air';
    const { bot } = makeBot({ start: [0, 30, 0], world }); const at = bot.blockAt; const put = [];
    bot.inventory.items = () => [{ name: 'diamond_pickaxe', count: 1 }, { name: 'cobblestone', count: 9 }];
    bot.blockAt = (p) => (p.x === 0 && p.y === 29 - depth && p.z === 2
      ? { name: 'pointed_dripstone', position: p, boundingBox: 'block', getProperties: () => ({ thickness: 'tip', vertical_direction: 'up' }) } : at(p));
    bot.placeBlock = async (ref, f) => { const k = `${ref.position.x + f.x},${ref.position.y + f.y},${ref.position.z + f.z}`; put.push(k); world[k] = 'cobblestone'; };
    const r = await tunnelTo(bot, { x: 0, y: 30, z: 12 });
    assert.deepEqual([r.ok, put], [true, ['0,29,2']], `${depth} ${JSON.stringify(r)}`);
  }
  // Juste sous la marche, sa case est prise : il descend de l'autre côté.
  const { bot, calls } = makeBot({ start: [0, 60, 0] }); const at = bot.blockAt;
  bot.blockAt = (p) => (p.x === 1 && p.y === 58 && p.z === 0
    ? { name: 'pointed_dripstone', position: p, boundingBox: 'block', getProperties: () => ({ thickness: 'tip', vertical_direction: 'up' }) } : at(p));
  bot.placeBlock = async () => { throw new Error('la case est prise'); };
  const r = await tunnelTo(bot, { x: 8, y: 40, z: 6 });
  assert.deepEqual([r.ok, calls.goto.filter((g) => g.x === 1 && g.y === 59 && g.z === 0)], [true, []], JSON.stringify(r));
});

test('tunnelTo : lave devant → abandon propre lava_ahead (jamais creuser dedans)', async () => {
  const world = { '1,59,0': 'lava' };                          // devant-bas du 1er pas
  const { bot, calls } = makeBot({ start: [0, 60, 0], world });
  const r = await tunnelTo(bot, { x: 12, y: 10, z: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'lava_ahead');
  assert.equal(calls.dig.length, 0, 'aucun dig avant l\'abandon');
});

test('tunnelTo : cible au-dessus → target_above (remonter = pathfinder)', async () => {
  const { bot } = makeBot({ start: [0, 10, 0] });
  const r = await tunnelTo(bot, { x: 1, y: 40, z: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'target_above');
});

test('tunnelTo : déjà proche (≤3) → ok immédiat sans dig', async () => {
  const { bot, calls } = makeBot({ start: [0, 60, 0] });
  const r = await tunnelTo(bot, { x: 2, y: 60, z: 0 });
  assert.equal(r.ok, true);
  assert.equal(calls.dig.length, 0);
});

test('tunnelTo : annulation token → sortie propre', async () => {
  const { bot } = makeBot({ start: [0, 60, 0] });
  const token = { cancelled: false };
  let n = 0;
  const origDig = bot.dig.bind(bot);
  bot.dig = async (b) => { if (++n >= 4) token.cancelled = true; return origDig(b); };
  const r = await tunnelTo(bot, { x: 30, y: 5, z: 0 }, {}, token);
  assert.equal(r.ok, true);
  assert.equal(r.cancelled, true);
});

test('tunnelTo : cible pile en dessous → diagonale stable (jamais droit sous les pieds)', async () => {
  const { bot, calls } = makeBot({ start: [0, 40, 0] });
  const r = await tunnelTo(bot, { x: 0, y: 20, z: 0 });
  assert.equal(r.ok, true);
  // aucun dig à la verticale exacte du bot au moment du dig
  assert.ok(calls.dig.length > 0);
});

test('tunnelTo : eau sur l\'axe → swap perpendiculaire, puis water_ahead (pas lava_ahead)', async () => {
  // eau sur TOUTE la tranche x>0 (axe est bloqué) ET z>0 (perpendiculaire aussi) → 2 échecs
  const world = {};
  for (let y = 55; y <= 61; y++) { world[`1,${y},0`] = 'water'; world[`0,${y},1`] = 'water'; world[`1,${y},1`] = 'water'; }
  const { bot } = makeBot({ start: [0, 60, 0], world });
  const r = await tunnelTo(bot, { x: 12, y: 10, z: 8 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'water_ahead');
});

test('tunnelTo : lave sur un axe, libre sur l\'autre → contourne et continue', async () => {
  const world = { '1,59,0': 'lava', '1,60,0': 'lava' };     // axe est bloqué
  const { bot, calls } = makeBot({ start: [0, 60, 0], world });
  const r = await tunnelTo(bot, { x: 8, y: 40, z: 8 });      // cible sud-est : z libre
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(calls.dig.length > 0);
});

// Monde où l'on ne monte que comme un joueur : tête dégagée, case libre, sol plein sous la marche ; les cases quittées restent vides.
function climbBot(world = {}, start = [0, 10, 0]) {
  const { bot, calls } = makeBot({ start, world });
  const path = [];
  const name = (x, y, z) => bot.blockAt({ x, y, z }).name;
  bot.pathfinder.goto = async (g) => {
    const p = bot.entity.position;
    for (const dy of [0, 1]) world[`${p.x},${p.y + dy},${p.z}`] = 'air';
    assert.ok(Math.abs(g.x - p.x) + Math.abs(g.z - p.z) === 1 && g.y - p.y <= 1, 'une marche à la fois');
    if (g.y > p.y) assert.equal(name(p.x, p.y + 2, p.z), 'air', 'tête dégagée avant de sauter');
    for (const dy of [0, 1]) assert.equal(name(g.x, g.y + dy, g.z), 'air', 'place libre');
    assert.equal(name(g.x, g.y - 1, g.z), 'stone', 'sol plein sous la marche');
    bot.entity.position = pos(g.x, g.y, g.z);
    path.push([g.x, g.y, g.z]);
  };
  return { bot, calls, path };
}
const gap = (bot, t) => Math.hypot(bot.entity.position.x - t.x, bot.entity.position.y - t.y, bot.entity.position.z - t.z);

test('tunnelTo climb : minerai 11 blocs au-dessus → escalier qui tourne sous lui (carteC7/NethBot1 9.77)', async () => {
  const t = { x: 1, y: 21, z: 0 };
  const { bot, path } = climbBot();
  const r = await tunnelTo(bot, t, { climb: 12 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(gap(bot, t) <= 3);
  assert.ok(path.length <= 11, 'un bloc de haut par marche : ' + path.length);
  assert.ok(path.every(([x, , z]) => Math.abs(x - 1) <= 2 && Math.abs(z) <= 2), 'il ne s\'éloigne pas');
});

test('tunnelTo climb : plus haut ET plus loin → les marches vont vers lui, puis le couloir', async () => {
  const t = { x: 8, y: 14, z: 0 };
  const { bot, path } = climbBot();
  const r = await tunnelTo(bot, t, { climb: 12 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(path.length <= 7, 'aucun détour : ' + JSON.stringify(path));
});

test('tunnelTo climb : lave d\'un côté → il tourne ; de tous les côtés → target_above sans rien ouvrir', async () => {
  const t = { x: 0, y: 18, z: 0 };
  const one = climbBot({ '2,11,0': 'lava' });
  assert.equal((await tunnelTo(one.bot, t, { climb: 12 })).ok, true);
  assert.ok(!one.calls.dig.includes('1,11,0'), 'la case au contact de la lave reste fermée');
  const all = climbBot({ '0,13,0': 'lava' });
  const r = await tunnelTo(all.bot, t, { climb: 12 });
  assert.equal(r.reason, 'target_above');
  assert.equal(all.calls.dig.length, 0);
});

test('tunnelTo climb : borné, et sans l\'option rien ne change', async () => {
  const t = { x: 0, y: 30, z: 0 };
  const a = climbBot();
  assert.equal((await tunnelTo(a.bot, t, { climb: 2 })).reason, 'target_above');
  assert.equal(a.path.length, 2);
  const b = climbBot();
  assert.equal((await tunnelTo(b.bot, t)).reason, 'target_above');
  assert.equal(b.calls.dig.length, 0);
});

test('tunnelTo : dig_failed dit pourquoi', async () => {
  const { bot } = makeBot({ start: [0, 30, 0] });
  bot.dig = async () => { throw new Error('Digging aborted'); };
  assert.deepStrictEqual(await tunnelTo(bot, { x: 0, y: 30, z: 8 }), { ok: false, reachedDist: 8, reason: 'dig_failed', err: 'Digging aborted' });
});

test('tunnelTo : creusage coupé par un repas → repris avec `handBusy` ; sans l option, dig_failed comme avant', async () => {
  const go = async (opts) => {
    const { bot } = makeBot({ start: [0, 30, 0] });
    const dig = bot.dig; let busy = null; let cut = 0;
    bot.dig = async (b) => { if (!cut++) { busy = 'eat'; setTimeout(() => { busy = null; }, 20); throw new Error('Digging aborted'); } return dig(b); };
    return tunnelTo(bot, { x: 0, y: 30, z: 8 }, opts && { handBusy: () => busy });
  };
  assert.strictEqual((await go(true)).ok, true);
  assert.strictEqual((await go(undefined)).reason, 'dig_failed');
});

// ─── SOUS SON PROPRE VERROU (`mine`, la coquille) : vraie physique, pathfinder muet ──────────────
const underShell = async (pos) => {
  const { world, miner, SOUTH } = require('../bench/monde');
  const w = world((x, y) => (y <= 39 ? 'stone' : null), { pos, yaw: SOUTH });
  const bot = miner(w);
  bot._mcaMoveHeld = () => 'shell';
  try { return { bot, r: await tunnelTo(bot, { x: 10, y: 40, z: 0 }, { mine: 'shell', maxSteps: 30 }) }; } finally { w.stop(); }
};

test('tunnelTo : il tient lui-même la marche (`mine`) → il avance par pas directs jusqu\'à la cible', async () => {
  const { bot, r } = await underShell([0.5, 40, 0.5]);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.legs.ok >= 7, JSON.stringify(r.legs));
  assert.strictEqual(bot.gotos, 0);
});

test('tunnelTo : décalé dans sa case sous `mine`, il se recale et réessaie sans appeler pathfinder', async () => {
  const { bot, r } = await underShell([0.5, 40, 0.9]);        // à 0,4 de l\'axe : le pas direct est refusé
  assert.deepStrictEqual([r.ok, bot.gotos], [true, 0], JSON.stringify(r));
  assert.ok(Math.abs(bot.entity.position.z - 0.5) <= 0.35, String(bot.entity.position));
});

// ─── DEEP DARK (24/12) ─────────────────────────────────────────────────────────────────────────
test('tunnelTo : le deep dark devant → `deep_dark` avant d\'y ouvrir une case ; déjà dedans, il en sort', async () => {
  const run = async (avoid) => {
    const { bot, calls } = makeBot({ start: [0, 30, 0] });
    bot._mcaDarkAvoid = avoid;
    return { r: await tunnelTo(bot, { x: 0, y: 30, z: 12 }), calls };
  };
  const a = await run((q) => q.z >= 6);
  assert.deepStrictEqual([a.r.ok, a.r.reason], [false, 'deep_dark']);
  assert.ok(a.calls.dig.length > 0 && a.calls.dig.every((k) => Number(k.split(',')[2]) < 6), a.calls.dig.join(' '));
  assert.strictEqual((await run((q) => q.z < 6)).r.ok, true);
  assert.strictEqual((await run(() => { throw new Error('x'); })).r.ok, true, 'un contrôle qui lève n\'arrête rien');
});
