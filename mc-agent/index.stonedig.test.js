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
  vm.runInContext("'use strict';\n" + fnSrc('ironInSight') + fnSrc('goalCount') + fnSrc('gatherStone'), sb);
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
