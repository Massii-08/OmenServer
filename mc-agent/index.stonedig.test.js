'use strict';
// CÂBLAGE de la pierre « comme un joueur » (21/10) : on exécute le VRAI texte de gatherStone (index.js)
// dans un bac à sable vm strict — un identifiant hors niveau module → ReferenceError ici, pas en prod.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('./stoneDig');
const { cardinalFromYaw } = require('./skills/descendDiagonal');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `function ${name} introuvable au niveau module`);
  return m[0];
};

function sandbox(o = {}) {
  const sb = {
    events: [], calls: [],
    emit(e) { sb.events.push(e); },
    Date, Object, Math, Number, Promise,
    items: (o.items || []).map((i) => Object.assign({}, i)),
    IS_MAPPER: !!o.isMapper,
    taskToken: { cancelled: false },
    pickTier: S.pickTier, stoneBatchWant: S.stoneBatchWant, stoneStairPlan: S.stoneStairPlan, stoneStairRetry: S.stoneStairRetry,
    turnYaw: (y) => y + 1, swallow() {}, caveIronPick: require('./caveIron'),
    mountainIronForPlanner: () => o.iron || null, ironCaveForPlanner: () => o.cave || null, woodCtx: () => ({ inv: Object.fromEntries(sb.items.map((i) => [i.name, i.count])) }),
    survivalTick: async () => {}, eat: async () => {}, fleeFrom: () => {},
    stoneStart: async (tier) => { sb.sites = (sb.sites || []).concat(tier); return o.site || null; },
    addCobble(n) {
      const c = sb.items.find((i) => i.name === 'cobblestone');
      if (c) c.count += n; else sb.items.push({ name: 'cobblestone', count: n });
    },
    descendDiagonal: async (bot, a, tok) => {
      sb.calls.push(['descend', a.targetY, a.maxDepth]);
      const n = sb.calls.filter((c) => c[0] === 'descend').length;
      const steps = o.stairStepsBy ? o.stairStepsBy[n - 1] : o.stairSteps;
      for (let k = 0; k < (steps == null ? 99 : steps); k++) {
        if (a.stopWhen()) return { ok: true, stopped: true, reachedY: 50 };
        sb.addCobble(2);
      }
      return { ok: false, reason: o.stairReason || 'water_ahead', reachedY: 60, err: o.stairErr };
    },
    mineDown: async () => { sb.calls.push('mineDown'); return { ok: true }; },
    gather: async (bot, a) => { sb.calls.push(['gather', a.name, a.count, a.explore]); return o.gatherResult || { ok: true, got: a.count }; },
    bot: {
      look: async (yaw) => { sb.calls.push(['look', yaw]); },
      entity: { yaw: 0, position: { x: 0, y: o.y == null ? 70 : o.y, z: 0 } },
      inventory: { items: () => sb.items },
      registry: { blocksByName: { stone: { id: 1 } } },
      findBlock: () => (o.stoneNear ? { position: {} } : null),
    },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + fnSrc('ironInSight') + fnSrc('goalCtx') + fnSrc('goalCount') + fnSrc('gatherStone'), sb);
  return sb;
}
const G = (count, name = 'cobble_furnace') => ({ name, skill: 'gather', args: { name: 'stone', count } });

test('pioche pierre : escalier jusqu\'au LOT (32), aucun collect/explore', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', sb);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.got, 32);
  assert.deepStrictEqual(sb.calls, [['descend', 20, 40]]);
  const ev = sb.events.find((e) => e.type === 'stone_stair');
  assert.ok(ev && ev.want === 32 && ev.got === 32 && ev.stopped === true);
});

test('pioche en bois : escalier mais seulement le besoin du but (pioche fragile)', async () => {
  const sb = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }] });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(3, 'cobble_pick')) + ')', sb);
  assert.strictEqual(r.ok, true);
  assert.ok(r.got >= 3 && r.got <= 4);
});

test('escalier arrêté par l\'eau avant le but → repli historique pour le RESTE seulement', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairSteps: 2 });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', sb);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.calls.slice(1), ['mineDown', ['gather', 'stone', 4, true]]);
});

test('escalier partiel mais but atteint (eau après 8 cobble) → ok sans repli', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairSteps: 4 });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', sb);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sb.calls.length, 1);
});

// carteE12/NethBot3 (24/12) : écarté de sa base, l'escalier tombe sur la lave ; le repli l'envoyait explorer à 80 blocs, 2 min 20 perdues.
test('lave ou eau devant : la pierre d à côté d abord, ni au même endroit ni en exploration ; pas d autre place → le repli', async () => {
  const run = async (sites, stairReason) => {
    const sb = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }], stairStepsBy: [0, 99], stairReason });
    const asked = [];
    sb.stoneStart = async (tier, tok, shun) => { asked.push(Array.from(shun || [], (q) => q.x + ',' + q.z).join(' ')); return sites[asked.length - 1] || null; };
    sb.r = await vm.runInContext('gatherStone(' + JSON.stringify(G(3, 'cobble_pick')) + ')', sb);
    return { sb, asked, n: (k) => sb.calls.filter((c) => c[0] === k).length };
  };
  const a = { x: 5, y: 70, z: 5, dx: 1, dz: 0 };
  const b = { x: 12, y: 70, z: 5, dx: 0, dz: 1 };
  for (const why of ['lava_ahead', 'water_ahead']) {
    const t = await run([a, b], why);
    assert.strictEqual(t.sb.r.ok, true);
    assert.deepStrictEqual(t.asked, ['', '5,5 0,0'], 'ni l endroit choisi, ni celui où il se tient');
    assert.deepStrictEqual([t.n('descend'), t.n('gather')], [2, 0]);
    assert.strictEqual(t.sb.calls.filter((c) => c[0] === 'look')[1][1], require('./caveIron').yawOf(b), 'l escalier part dans le cap de la nouvelle place');
  }
  const seul = await run([a], 'lava_ahead');
  assert.deepStrictEqual([seul.n('descend'), seul.n('gather')], [1, 1]);
});

test('sans pioche : chemin historique inchangé (mineDown si pas de pierre à 32, puis gather explore)', async () => {
  const sb = sandbox({ items: [] });
  await vm.runInContext('gatherStone(' + JSON.stringify(G(3)) + ')', sb);
  assert.deepStrictEqual(sb.calls, ['mineDown', ['gather', 'stone', 3, true]]);
  const sb2 = sandbox({ items: [], stoneNear: true });
  await vm.runInContext('gatherStone(' + JSON.stringify(G(3)) + ')', sb2);
  assert.deepStrictEqual(sb2.calls, [['gather', 'stone', 3, true]]);
});

test('repli en échec mais lot partiel de l\'escalier en poche → ok (le partiel compte)', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairSteps: 1, gatherResult: { ok: false, reason: 'not_found' } });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', sb);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, got: 2 });
});

// carteE30/NethBot1 et carteE12/NethBot3, même rivière : le repli prenait la pierre la plus proche, au fond de l'eau (80 et 45 s).
test('repli : jamais la pierre du fond de l eau — dessus et côtés au sec ; rien de sec → un seul essai sans le filtre', async () => {
  const run = async (results) => {
    const sb = sandbox({ items: [], stoneNear: true });
    const asked = [];
    sb.dryGround = require('./dryGround');
    sb.vec3Lib = (x, y, z) => ({ x, y, z });
    // Rivière en x < 0 : eau au-dessus de la pierre du lit, et contre la berge (x = 0).
    sb.bot.blockAt = (q) => ({ name: q.x < 0 && q.y === 64 ? 'water' : 'stone' });
    sb.gather = async (bot, a) => { asked.push(a); return results[asked.length - 1]; };
    const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(3)) + ')', sb);
    return { r, asked };
  };
  const dry = await run([{ ok: true, got: 3 }]);
  assert.strictEqual(dry.asked.length, 1);
  const { skip } = dry.asked[0];
  assert.strictEqual(skip({ x: -3, y: 63, z: 0 }), true, 'sous l eau');
  assert.strictEqual(skip({ x: 0, y: 64, z: 0 }), true, 'eau sur un côté');
  assert.strictEqual(skip({ x: 4, y: 63, z: 0 }), false, 'sèche');
  const none = await run([{ ok: false, reason: 'not_found' }, { ok: false, reason: 'not_found' }]);
  assert.strictEqual(none.asked.length, 2);
  assert.ok(!none.asked[1].skip);
  assert.strictEqual(none.r.ok, false);
  const some = await run([{ ok: true, got: 1, reason: 'not_found' }]);
  assert.strictEqual(some.asked.length, 1, 'quelque chose ramassé : on ne recommence pas');
});

test('câblage : le but gather pierre passe par gatherStone', () => {
  assert.match(SRC, /if \(goal\.args\.name === 'stone'\) return gatherStone\(goal\);/);
});

// carteC1/NethBot3 (23/12) : escalier coupé par un combat (`dig_failed`), puis 8 min de pierres sans chemin.
test('escalier raté par le geste → un second, tourné, avant tout collect', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairStepsBy: [1, 99], stairReason: 'dig_failed', stairErr: 'Digging aborted' });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', sb);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.calls, [['descend', 20, 40], ['look', 1], ['descend', 20, 40]]);
  assert.strictEqual(sb.events[0].err, 'Digging aborted', 'la cause est dans le journal');
});

test('gather `path_stuck` → un escalier neuf, puis on rend la main (jamais de boucle)', async () => {
  const ok = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairStepsBy: [0, 99], gatherResult: { ok: false, got: 0, reason: 'path_stuck' }, stoneNear: true });
  assert.strictEqual((await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', ok)).ok, true);
  const ko = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], stairSteps: 0, stairReason: 'dig_failed', gatherResult: { ok: false, got: 0, reason: 'path_stuck' }, stoneNear: true });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', ko);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(ko.calls.filter((c) => c[0] === 'descend').length, 3);
  assert.strictEqual(ko.calls.filter((c) => c[0] === 'gather').length, 1);
  assert.match(fnSrc('gatherStone'), /maxPathFails: 3/);
});

// carteB13/NethBot1, dixq1/NethBot2 (23/12) : 30 pierres vers le bas, dans le sens du regard, puis 58 et 97 s pour remonter au fer.
test('fer en vue : le compte du but seulement, et l escalier part vers le fer', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], iron: { x: 30, y: 85, z: -12 } });
  sb.goal = { ...G(8), need: () => 6 };
  const r = await vm.runInContext('gatherStone(goal)', sb);
  assert.deepStrictEqual([r.ok, r.got], [true, 6]);
  assert.deepStrictEqual(sb.calls.map((c) => c[0]), ['look', 'descend']);
  assert.deepStrictEqual(cardinalFromYaw(sb.calls[0][1]), { dx: 1, dz: 0 }, 'le cap que prend vraiment l escalier');
  const cave = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], cave: { x: -5, y: 25, z: 40 } });
  await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', cave);
  assert.deepStrictEqual(cardinalFromYaw(cave.calls[0][1]), { dx: 0, dz: 1 });
});

// 57 départs (23/12) : 22 s pour trois pierres, l'escalier partait dans le sens du regard à travers quatre blocs de terre.
test('rien en vue : on commence là où la terre est mince, et dans ce sens-là', async () => {
  const sb = sandbox({ items: [{ name: 'wooden_pickaxe', count: 1 }], site: { dx: 0, dz: -1, walk_s: 1.6 } });
  const r = await vm.runInContext('gatherStone(' + JSON.stringify(G(3, 'cobble_pick')) + ')', sb);
  assert.ok(r.ok && r.got >= 3);
  assert.deepStrictEqual(sb.sites, ['wood']);
  assert.deepStrictEqual(sb.calls.map((c) => c[0]), ['look', 'descend']);
  assert.deepStrictEqual(cardinalFromYaw(sb.calls[0][1]), { dx: 0, dz: -1 });
  const seen = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], iron: { x: 30, y: 85, z: 0 }, site: { dx: 0, dz: -1 } });
  await vm.runInContext('gatherStone(' + JSON.stringify(G(8)) + ')', seen);
  assert.strictEqual(seen.sites, undefined, 'le fer en vue décide du cap');
});

test('fer en vue : la terre compte aussi pour grimper, on s arrête dès que le but est atteint', async () => {
  const sb = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }], iron: { x: 30, y: 85, z: -12 } });
  sb.goal = { ...G(8), need: () => 8, met: (c) => (c.inv.cobblestone || 0) >= 4 };
  const r = await vm.runInContext('gatherStone(goal)', sb);
  assert.deepStrictEqual([r.ok, r.got], [true, 4]);
  assert.strictEqual(sb.calls.filter((c) => c[0] === 'gather').length, 0, 'pas de repli');
});

// 21 parties : 26 réserves de pierre au fond, 33 min. siteC11/NethBot2 39,64 : 272 s à remonter de y -21 à y 3 en jetant des piles de deepslate.
const RESERVE = { ...G(16, 'cobble_buffer'), need: () => 16, met: (c) => (c.inv.cobblestone || 0) + (c.inv.cobbled_deepslate || 0) >= 16 };
const deepRock = (sb, n) => { const c = sb.items.find((i) => i.name === 'cobbled_deepslate'); if (c) c.count += n; else sb.items.push({ name: 'cobbled_deepslate', count: n }); };

test('réserve de pierre au fond : un couloir à plat, la roche profonde compte', async () => {
  const sb = sandbox({ items: [{ name: 'iron_pickaxe', count: 1 }], y: -22 });
  sb.goal = RESERVE;
  sb.stoneFlat = async (a) => {
    sb.calls.push(['flat', a.count]);
    for (let k = 0; k < 40; k++) { if (a.stop()) return null; deepRock(sb, 2); }
    return 'max_steps';
  };
  const r = await vm.runInContext('gatherStone(goal)', sb);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(sb.calls, [['flat', 16]], 'ni remontée, ni exploration');
  assert.strictEqual(sb.items.find((i) => i.name === 'cobbled_deepslate').count, 16);
});

test('réserve de pierre au fond, pas de paroi : la récolte s arrête dès que la réserve est faite', async () => {
  const sb = sandbox({ items: [{ name: 'iron_pickaxe', count: 1 }], y: -22 });
  sb.goal = RESERVE;
  sb.stoneFlat = async () => 'no_rock';
  sb.gather = async (bot, a, tok) => {
    for (let k = 0; k < 200; k++) { if (tok.cancelled) return { ok: false, got: 0, reason: 'cancelled' }; deepRock(sb, 1); }
    return { ok: true, got: 16 };
  };
  const r = await vm.runInContext('gatherStone(goal)', sb);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sb.items.find((i) => i.name === 'cobbled_deepslate').count, 16);
});

test('réserve de pierre : à mains nues au fond, ou en surface, rien ne change', async () => {
  const bare = sandbox({ y: -22 });
  bare.goal = RESERVE;
  bare.stoneFlat = async () => { bare.calls.push(['flat']); return null; };
  await vm.runInContext('gatherStone(goal)', bare);
  assert.ok(!bare.calls.some((c) => c[0] === 'flat'));
  const top = sandbox({ items: [{ name: 'stone_pickaxe', count: 1 }] });
  top.goal = RESERVE;
  top.stoneFlat = async () => { top.calls.push(['flat']); return null; };
  await vm.runInContext('gatherStone(goal)', top);
  assert.deepStrictEqual(top.calls.map((c) => c[0]), ['descend']);
});

test('stoneStart : y aller s il le faut, borné, et le dire', async () => {
  const run = async (at, boom, cut) => {
    const sb = { events: [], gone: [], Date, Object, taskToken: { cancelled: false }, tok: { cancelled: false }, emit(e) { sb.events.push(e); }, swallow(w) { sb.events.push({ swallowed: w }); },
      routeKind: () => ({ k: 0, s: 0 }), _routeCell: (speed) => { sb.speed = speed; return () => null; }, stoneSite: (cell, from, o) => { sb.avoid = o.avoid; sb.asked = (sb.asked || []).concat([[Math.floor(from.x), o.maxWalkS]]); return typeof at === 'function' ? at(from) : at; }, sliced: async (g) => g,
      withTimeout: async (p, ms) => { sb.ms = ms; try { return await p; } catch (e) { return { ok: false, reason: 'error' }; } }, surfaceWalk: (b, M, fn) => fn(), Movements: null, stopMotion() {}, pfGoals: { GoalBlock: function (x, y, z) { Object.assign(this, { x, y, z }); } },
      bot: { username: 'A', entity: { position: { x: 0.5, y: 64, z: 0.5 } }, players: { A: { username: 'A', entity: { position: { x: 0, y: 64, z: 0 } } }, B: { username: 'B', entity: { position: { x: 5, y: 64, z: 5 } } }, C: { username: 'C' } },
        pathfinder: { goto: async (g) => { if (boom) throw new Error('NoPath'); sb.gone.push([g.x, g.y, g.z]);
          const q = cut && sb.gone.length === 1 ? cut : g; Object.assign(sb.bot.entity.position, { x: q.x + 0.5, y: q.y, z: q.z + 0.5 }); } } } };
    vm.createContext(sb);
    vm.runInContext("'use strict';\n" + fnSrc('stoneStart'), sb);
    sb.r = await vm.runInContext("stoneStart('wood', tok)", sb);
    return sb;
  };
  const far = await run({ x: 8, y: 63, z: 0, dx: 1, dz: 0, walk_s: 2, s: 9.44, here_s: 20 });
  assert.deepStrictEqual([far.gone, far.speed, far.avoid.length, far.ms <= 8000], [[[8, 63, 0]], 2, 1, true]);
  const ev = far.events.find((e) => e.type === 'stone_site');
  assert.deepStrictEqual([ev.x, ev.walk_s, ev.est_s, ev.here_s], [8, 2, 9.4, 20]);
  const near = await run({ x: 0, y: 64, z: 0, dx: 0, dz: 1, walk_s: 0, s: 17, here_s: 17 });
  assert.deepStrictEqual([near.gone, near.r.dz], [[], 1]);
  const ko = await run({ x: 8, y: 63, z: 0, dx: 1, dz: 0, walk_s: 2, s: 9, here_s: Infinity }, true);
  assert.deepStrictEqual([ko.r.dx, ko.asked.length, ko.asked[2][1]], [1, 3, 0], 'deux chemins ratés : le meilleur cap de là où il est');
  // carteE5/NethBot3 (23/12) : arraché à sa marche par une araignée, il a creusé où il était avec le cap de l'autre endroit (32 s au lieu de 9).
  const cut = await run((from) => (from.x < 3 ? { x: 8, y: 63, z: 0, dx: 1, dz: 0, walk_s: 2, s: 9, here_s: 20 } : { x: 5, y: 64, z: 3, dx: 0, dz: -1, walk_s: 0, s: 11, here_s: 11 }), false, { x: 5, y: 64, z: 3 });
  assert.deepStrictEqual([cut.r.dz, cut.gone.length, cut.asked.map((a) => a[0])], [-1, 1, [0, 5]]);
  assert.strictEqual(cut.events.find((e) => e.type === 'stone_site').again, 1);
  assert.strictEqual((await run(null)).r, null);
});
