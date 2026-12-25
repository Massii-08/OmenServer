'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { caveHunt, pickTierOf } = require('./caveHunt');

const botWith = (items, pos = { x: 0, y: -50, z: 0 }) => ({
  inventory: { items: () => items.map(([name, count]) => ({ name, count })) },
  entity: { position: pos },
});

test('pickTierOf : retient le MEILLEUR palier en poche', () => {
  assert.strictEqual(pickTierOf({ wooden_pickaxe: 1, iron_pickaxe: 1 }), 3);
  assert.strictEqual(pickTierOf({ stone_pickaxe: 2 }), 2);
  assert.strictEqual(pickTierOf({}), 0);
});

test('caveHunt : sans pioche fer, on ne part pas chasser le diamant', async () => {
  const r = await caveHunt(botWith([['stone_pickaxe', 1]]), {
    material: 'diamond', count: 1, nextOreTarget: () => { throw new Error('ne doit pas cibler'); },
  });
  assert.strictEqual(r.reason, 'no_pick');
});

// Le coeur de la demande : on ne cible QUE de l'exposé et JAMAIS du noye.
test('caveHunt : exige exposedOnly ET excludeWet a chaque selection', async () => {
  const seen = [];
  await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1,
    nextOreTarget: (mem, w, from, o) => { seen.push(o); return null; },
  });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].exposedOnly, true, 'jamais un minerai enterre');
  assert.strictEqual(seen[0].excludeWet, true, 'jamais une grotte inondee');
  assert.deepStrictEqual(seen[0].allowTypes, ['diamond']);
});

test('caveHunt : aucune cible cave → no_cave_target (signal de trajet, pas une erreur)', async () => {
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 2, nextOreTarget: () => null,
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(r.got, 0);
});

test('caveHunt : enchaine les cibles jusqu au compte demande', async () => {
  let n = 0;
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 3,
    nextOreTarget: () => (n < 3 ? { x: n, y: -50, z: 0, material: 'diamond_ore' } : null),
    goTo: async () => true,
    mineAt: async () => { n++; return 1; },
  });
  assert.deepStrictEqual({ ok: r.ok, got: r.got }, { ok: true, got: 3 });
});

test('caveHunt : cible inatteignable → on la met de cote au lieu de s y acharner', async () => {
  const asked = [];
  let calls = 0;
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1,
    nextOreTarget: (mem, w, from, o) => {
      asked.push(new Set(o.skip));
      calls++;
      return calls === 1 ? { x: 7, y: -50, z: 7 } : null;
    },
    goTo: async () => false,          // jamais atteignable
    mineAt: async () => 0,
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.ok(asked[1].has('7,-50,7'), 'la cible ratee doit etre exclue au tour suivant');
});

test('caveHunt : annulation respectee', async () => {
  const token = { cancelled: true };
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, nextOreTarget: () => ({ x: 0, y: 0, z: 0 }),
  }, token);
  assert.strictEqual(r.reason, 'cancelled');
});

// ─── Yeux locaux : voir les grottes AUTOUR, pas seulement celles de la carte ────────────────────
// Massii, live 26/07 : « ils ont plein de cave autour mais je ne vois aucun qui va vers ». La 1re
// version ne consultait que la memoire de monde : sans minerai cartographie a proximite elle
// rendait no_cave_target et le bot creusait, alors qu'une grotte pleine de minerai etait visible.
test('caveHunt : aucune cible mappee mais une VISIBLE → on y va au lieu de creuser', async () => {
  let mined = 0;
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1,
    nextOreTarget: () => null,                                   // la carte ne sait rien
    scanLocal: () => (mined ? null : { x: 5, y: -50, z: 5, material: 'diamond_ore' }),
    goTo: async () => true,
    mineAt: async () => { mined = 1; return 1; },
  });
  assert.deepStrictEqual({ ok: r.ok, got: r.got }, { ok: true, got: 1 });
});

test('caveHunt : ni carte ni vue → no_cave_target (le trajet reste le dernier recours)', async () => {
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1,
    nextOreTarget: () => null,
    scanLocal: () => null,
  });
  assert.strictEqual(r.reason, 'no_cave_target');
});

// ─── DIAMANT VISIBLE DANS LA GROTTE (Massii en jeu 24/10 : « pourquoi NethBot1 creuse sans viser les
// diamants visibles dans les cavernes ? ») ──────────────────────────────────────────────────────────
// Le scan local demandait à findBlocks les 40 minerais LES PLUS PROCHES, tous types confondus, puis gardait
// les diamants : à -54 le charbon / redstone / fer d'à côté remplissait les 40 places et le diamant de la
// grotte, à 25 blocs, n'était jamais dans la liste.
function caveWorld({ diamond = { x: 25, y: -54, z: 0 }, others = 60 } = {}) {
  const ids = { coal_ore: 1, deepslate_coal_ore: 2, deepslate_redstone_ore: 3, deepslate_diamond_ore: 4, diamond_ore: 5 };
  const blocks = new Map();
  for (let i = 0; i < others; i++) blocks.set(`${2 + (i % 10)},-54,${Math.floor(i / 10) - 3}`, 'deepslate_redstone_ore');
  if (diamond) blocks.set(`${diamond.x},${diamond.y},${diamond.z}`, 'deepslate_diamond_ore');
  const me = { x: 0, y: -54, z: 0 };
  const bot = {
    entity: { position: me },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
    registry: { blocksByName: Object.fromEntries(Object.entries(ids).map(([n, id]) => [n, { id }])) },
    findBlocks({ matching, maxDistance, count }) {
      const want = new Set(matching);
      return [...blocks.entries()]
        .map(([k, n]) => { const [x, y, z] = k.split(',').map(Number); return { x, y, z, n }; })
        .filter((b) => want.has(ids[b.n]) && Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z) <= maxDistance)
        .sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))
        .slice(0, count);
    },
    blockAt(q) {
      const k = `${Math.floor(q.x)},${Math.floor(q.y)},${Math.floor(q.z)}`;
      if (blocks.has(k)) return { name: blocks.get(k), boundingBox: 'block' };
      return { name: 'cave_air', boundingBox: 'empty' };       // grotte : tout est ouvert autour
    },
  };
  return bot;
}

test('caveHunt : le diamant VISIBLE à 25 blocs est visé même si 60 autres minerais sont plus près', async () => {
  const bot = caveWorld();
  const events = [];
  const targets = [];
  await caveHunt(bot, {
    material: 'diamond', count: 1, emit: (e) => events.push(e), nextOreTarget: () => null,
    goTo: async (t) => { targets.push(t); return true; }, mineAt: async () => 1,
  });
  assert.deepStrictEqual(targets.map((t) => [t.x, t.y, t.z]), [[25, -54, 0]]);
  const ev = events.find((e) => e.type === 'diamond_cave_target');
  assert.ok(ev, 'event diamond_cave_target');
  assert.deepStrictEqual([ev.x, ev.y, ev.z, ev.dist, ev.ores, ev.src], [25, -54, 0, 25, 1, 'local']);
});

test('caveHunt : cible de la carte limitée à 64 blocs (3D) ; inatteignable mémorisée ENTRE deux appels (skipStore)', async () => {
  const { createSkipStore } = require('./caveHunt');
  const store = createSkipStore(20 * 60 * 1000);
  const asked = [];
  const pick = (mem, w, from, o) => { asked.push(o); return o.skip.has('5,-50,0') ? null : { x: 5, y: -50, z: 0, material: 'diamond_ore' }; };
  const run = () => caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, nextOreTarget: pick, skipStore: store, scanLocal: () => null,
    goTo: async () => false, mineAt: async () => 0,
  });
  await run();
  assert.strictEqual(asked[0].maxDist, 64);
  assert.strictEqual(store.has('5,-50,0'), true);
  asked.length = 0;
  const r = await run();
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(asked.length, 1, 'la cible ratée au 1er appel n\'est plus retentée');
});

// ─── REJEU NethBot1 24/10 (session-602) : grappe retentée bloc par bloc + coupures comptées comme
// « inatteignable ». Vraies coordonnées : bot à (121,-39,105) (relevé imminent_bookmark_death), cibles
// visibles successives (120,-9,108) (119,-9,109) (120,-8,108) puis (129,-32,137) (130,-31,137). ──────
const NB1_ORES = [
  { x: 120, y: -9, z: 108 }, { x: 119, y: -9, z: 109 }, { x: 120, y: -8, z: 108 },
  { x: 129, y: -32, z: 137 }, { x: 130, y: -31, z: 137 },
].map((o) => Object.assign({ material: 'deepslate_diamond_ore' }, o));
function nb1Scan(order = NB1_ORES) {
  // Comme _defaultScanLocal : premier minerai non exclu (l'ordre = celui du log).
  const { nearSkipped } = require('./caveHunt');
  return (bot, material, skip) => order.find((o) => !nearSkipped(skip, o)) || null;
}

test('rejeu NethBot1 : une grappe inatteignable est mise de côté EN ENTIER (2 essais au lieu de 5)', async () => {
  const tried = [];
  const events = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), nextOreTarget: () => null,
    scanLocal: nb1Scan(), goTo: async (t) => { tried.push([t.x, t.y, t.z]); return false; }, mineAt: async () => 0,
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.deepStrictEqual(tried, [[120, -9, 108], [129, -32, 137]],
    'avant : (120,-9,108) (119,-9,109) (120,-8,108) (129,-32,137) (130,-31,137) — même grappe retentée bloc par bloc');
  const res = events.filter((e) => e.type === 'diamond_cave_result');
  assert.deepStrictEqual(res.map((e) => e.outcome), ['unreachable', 'unreachable']);
});

test('rejeu NethBot1 : une COUPURE (réflexe, détour, TP) n\'est pas un verdict — la même cible est retentée après settle', async () => {
  const tried = [];
  let settles = 0;
  const replies = [{ reached: false, interrupted: true, why: 'goal_changed' }, 'interrupted', true];
  const events = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), nextOreTarget: () => null,
    scanLocal: nb1Scan(), settle: async () => { settles++; },
    goTo: async (t) => { tried.push([t.x, t.y, t.z]); return replies.shift(); }, mineAt: async () => 2,
  });
  assert.deepStrictEqual({ ok: r.ok, got: r.got }, { ok: true, got: 2 });
  assert.deepStrictEqual(tried, [[120, -9, 108], [120, -9, 108], [120, -9, 108]]);
  assert.strictEqual(settles, 2);
  assert.deepStrictEqual(events.filter((e) => e.type === 'cave_unreachable'), [], 'une coupure ne produit plus cave_unreachable');
  const res = events.filter((e) => e.type === 'diamond_cave_result');
  assert.deepStrictEqual(res.map((e) => [e.outcome, e.why, e.mined]),
    [['interrupted', 'goal_changed', 0], ['interrupted', 'interrupted', 0], ['mined', null, 2]]);
  assert.ok(res.every((e) => typeof e.took_s === 'number'));
});

test('caveHunt : coupée MAX_INTERRUPTS fois → grappe laissée pour CET appel seulement (pas dans le store)', async () => {
  const { createSkipStore, MAX_INTERRUPTS } = require('./caveHunt');
  const store = createSkipStore();
  const tried = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
    material: 'diamond', count: 1, nextOreTarget: () => null, skipStore: store, scanLocal: nb1Scan(),
    goTo: async (t) => { tried.push(t.y); return 'interrupted'; }, mineAt: async () => 0,
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(tried.filter((y) => y > -10).length, MAX_INTERRUPTS, 'grappe haute : 3 coupures puis la suivante');
  assert.strictEqual(store.size(), 0, 'une coupure ne condamne pas la grappe 20 min');
});

test('caveHunt : PV bas (hpOk faux) → on sort tout de suite (low_hp), sans cibler', async () => {
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, hpOk: () => false,
    scanLocal: () => { throw new Error('ne doit pas scanner'); }, nextOreTarget: () => null,
  });
  assert.strictEqual(r.reason, 'low_hp');
});

test('caveHunt : grappe de la CARTE voisine d\'une grappe mise de côté → ignorée aussi', async () => {
  const { createSkipStore } = require('./caveHunt');
  const store = createSkipStore();
  store.add('120,-9,108');
  const asked = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
    material: 'diamond', count: 1, skipStore: store, scanLocal: () => null,
    nextOreTarget: (m, w, f, o) => { asked.push(new Set(o.skip)); return o.skip.has('119,-9,109') ? null : { x: 119, y: -9, z: 109 }; },
    goTo: async () => { throw new Error('ne doit pas y aller'); }, mineAt: async () => 0,
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(asked.length, 2);
});

test('helpers purs : nearSkipped rayon 4 · approachBudgetMs [45 s, 90 s] · legWaypoint monte/descend en jambes', () => {
  const H = require('./caveHunt');
  assert.strictEqual(H.nearSkipped(new Set(['120,-9,108']), { x: 120, y: -8, z: 108 }), true);
  assert.strictEqual(H.nearSkipped(new Set(['120,-9,108']), { x: 129, y: -32, z: 137 }), false);
  assert.strictEqual(H.approachBudgetMs(0), 45000);
  assert.strictEqual(H.approachBudgetMs(26), 69000);
  assert.strictEqual(H.approachBudgetMs(64), 90000);
  const up = H.legWaypoint({ x: 121, y: -39, z: 105 }, { x: 120, y: -9, z: 108 }, 8);
  assert.strictEqual(up.last, false);
  assert.ok(up.y > -39 && up.y <= -31, `jambe montante : ${up.y}`);
  assert.ok(Math.hypot(up.x - 121, up.y + 39, up.z - 105) <= 8.6);
  assert.deepStrictEqual(H.legWaypoint({ x: 0, y: 0, z: 0 }, { x: 5, y: 3, z: 0 }, 8), { x: 5, y: 3, z: 0, last: true });
  assert.deepStrictEqual(H.normalizeTravel(true), { reached: true, interrupted: false, why: null });
  assert.strictEqual(H.normalizeTravel(false).why, 'unreachable');
});

// ─── 25/10 : minage VÉRIFIÉ, cibles périmées, échecs par bloc ─────────────────────────────────────
const { createStrikeStore } = require('./diamondDig');
const oneTarget = (t) => { let given = 0; return () => (given++ < 10 ? t : null); };

test('REJEU 25/10 : cible périmée (air) relue AVANT le départ → ore_gone, aucun trajet, aucun échec', async () => {
  const events = [];
  const t = { x: -313, y: -34, z: 315 };
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), scanLocal: () => null,
    nextOreTarget: (m, w, f, o) => (o.skip.has('-313,-34,315') ? null : t),
    oreState: () => 'gone',
    goTo: async () => { throw new Error('ne doit pas partir vers une cible disparue'); },
    mineTarget: async () => { throw new Error('ne doit pas miner'); },
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  const gone = events.find((e) => e.type === 'ore_gone');
  assert.deepStrictEqual([gone.x, gone.y, gone.z, gone.world], [-313, -34, 315, 'overworld']);
  const res = events.filter((e) => e.type === 'diamond_cave_result');
  assert.deepStrictEqual(res.map((e) => [e.outcome, e.why]), [['gone', 'stale_target']]);
  assert.strictEqual(events.some((e) => e.type === 'cave_target'), false);
});

test('mineTarget mined → ore_mined (la carte oublie le bloc) et cave_mined', async () => {
  const events = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), scanLocal: () => null,
    nextOreTarget: oneTarget({ x: 1, y: -50, z: 1 }), oreState: () => 'ore', goTo: async () => true,
    mineTarget: async () => ({ outcome: 'mined', mined: 2, broken: true }),
  });
  assert.deepStrictEqual({ ok: r.ok, got: r.got }, { ok: true, got: 2 });
  assert.ok(events.some((e) => e.type === 'ore_mined' && e.x === 1 && e.material === 'diamond'));
  assert.deepStrictEqual(events.filter((e) => e.type === 'diamond_cave_result').map((e) => [e.outcome, e.mined]), [['mined', 2]]);
});

test('blocked : la RAISON est dans le résultat, retenté une fois puis écarté (2 échecs = banni 10 min)', async () => {
  const events = [];
  const strikes = createStrikeStore();
  const t = { x: -311, y: -14, z: 321 };
  let tries = 0;
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), strikeStore: strikes,
    scanLocal: (bot, m, ex) => (ex.has('-311,-14,321') ? null : t), nextOreTarget: () => null,
    oreState: () => 'ore', goTo: async () => true,
    mineTarget: async () => { tries++; return { outcome: 'blocked', why: 'not_visible', mined: 0 }; },
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(tries, 2);
  const res = events.filter((e) => e.type === 'diamond_cave_result');
  assert.deepStrictEqual(res.map((e) => [e.outcome, e.why, e.strikes]), [['blocked', 'not_visible', 1], ['blocked', 'not_visible', 2]]);
  assert.strictEqual(strikes.banned('-311,-14,321'), true);
  assert.strictEqual(strikes.banned('-311,-14,322'), false, 'clé exacte : le voisin de la grappe reste visable');
});

test('blocked sans strikeStore : pas de seconde tentative dans le même appel', async () => {
  let tries = 0;
  const t = { x: 5, y: -50, z: 5 };
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, scanLocal: (b, m, ex) => (ex.has('5,-50,5') ? null : t), nextOreTarget: () => null,
    goTo: async () => true, mineTarget: async () => { tries++; return { outcome: 'blocked', why: 'out_of_reach' }; },
  });
  assert.strictEqual(r.reason, 'no_cave_target');
  assert.strictEqual(tries, 1);
});

// 25/12 : deux coups de pioche coupés par un combat écartaient le diamant 10 min.
test('minage coupé par la survie : pas un échec du bloc ; il attend le calme et y revient, six fois au plus (il est au pied du diamant)', async () => {
  const t = { x: 5, y: -50, z: 5 };
  const hunt = async (replies) => {
    const events = [], strikes = createStrikeStore();
    let calm = 0;
    const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
      material: 'diamond', count: 1, emit: (e) => events.push(e), strikeStore: strikes, nextOreTarget: () => null,
      scanLocal: (b, m, ex) => (ex.has('5,-50,5') ? null : t), goTo: async () => true, settle: async () => { calm++; },
      mineTarget: async () => replies.shift() || { outcome: 'blocked', why: 'timeout', mined: 0, interrupted: true },
    });
    return [r.got, calm, strikes.count('5,-50,5'), events.filter((e) => e.type === 'diamond_cave_result').map((e) => [e.outcome, e.why, e.tries])];
  };
  const cut = { outcome: 'blocked', why: 'displaced', mined: 0, interrupted: true };
  assert.deepStrictEqual(await hunt([cut, cut, { outcome: 'mined', mined: 2, broken: true }]),
    [2, 2, 0, [['interrupted', 'displaced', 1], ['interrupted', 'displaced', 2], ['mined', null, undefined]]]);
  assert.deepStrictEqual((await hunt([])).slice(0, 3), [0, 6, 0], 'laissé pour cet appel, sans être écarté 10 min');
});

test('mineTarget gone (disparu à l\'arrivée) → ore_gone, sans strike', async () => {
  const events = [];
  const strikes = createStrikeStore();
  const t = { x: -318, y: -36, z: 315 };
  await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), strikeStore: strikes,
    scanLocal: (b, m, ex) => (ex.has('-318,-36,315') ? null : t), nextOreTarget: () => null,
    oreState: () => 'ore', goTo: async () => true, mineTarget: async () => ({ outcome: 'gone', why: 'gone' }),
  });
  assert.ok(events.some((e) => e.type === 'ore_gone' && e.x === -318));
  assert.strictEqual(strikes.count('-318,-36,315'), 0);
});

test('coupure : QUI a coupé (by) remonte dans diamond_cave_result', async () => {
  const events = [];
  const replies = [{ reached: false, interrupted: true, why: 'goal_changed', by: 'fleeFrom@fleeFrom.js:12' }, true];
  await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), scanLocal: () => null,
    nextOreTarget: oneTarget({ x: 2, y: -50, z: 2 }), goTo: async () => replies.shift(),
    mineTarget: async () => ({ outcome: 'mined', mined: 1, broken: true }),
  });
  const res = events.filter((e) => e.type === 'diamond_cave_result');
  assert.deepStrictEqual([res[0].outcome, res[0].why, res[0].by], ['interrupted', 'goal_changed', 'fleeFrom@fleeFrom.js:12']);
});

test('caveHunt : une coupure qui rapproche ne compte pas, et à deux pas du diamant on insiste (25/12)', async () => {
  const { MAX_INTERRUPTS } = require('./caveHunt');
  const D = { x: 0, y: -50, z: 0 };
  // Coupé à 46, 36, 26 puis 16 blocs : il y arrive, on ne le laisse pas là (siteC10/NethBot2 : 60, 30, 17, abandonné).
  const bot = botWith([['iron_pickaxe', 1]], { x: 56, y: -50, z: 0 });
  let trips = 0;
  const near = await caveHunt(bot, {
    material: 'diamond', count: 1, nextOreTarget: () => null, scanLocal: (b, m, ex) => (ex.has('0,-50,0') ? null : D),
    goTo: async () => { trips++; bot.entity.position.x -= 10; return bot.entity.position.x <= 6 ? true : 'interrupted'; }, mineAt: async () => 2,
  });
  assert.deepStrictEqual([near.ok, near.got, trips], [true, 2, 5]);
  // Coupé sans avancer : trois fois de loin, six fois à huit blocs (siteD14/NethBot1 : 39, 8, 7 blocs, puis reparti ailleurs).
  const tries = async (x) => {
    let n = 0;
    await caveHunt(botWith([['iron_pickaxe', 1]], { x, y: -50, z: 0 }), {
      material: 'diamond', count: 1, nextOreTarget: () => null, scanLocal: (b, m, ex) => (ex.has('0,-50,0') ? null : D),
      goTo: async () => { n++; return 'interrupted'; }, mineAt: async () => 0,
    });
    return n;
  };
  assert.deepStrictEqual([await tries(30), await tries(8)], [MAX_INTERRUPTS, 2 * MAX_INTERRUPTS]);
});

// ─── DEUX ROBOTS DANS LA MÊME GROTTE (25/12) : `taken` saute ce qu'un équipier a réservé, `claim` réserve la cible et se rend à sa fin ───
const { createSkipStore } = require('./caveHunt');
const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 4;
const D1 = { x: 5, y: -50, z: 5 }, D2 = { x: 30, y: -50, z: 5 };
/** Une grotte à diamants : le premier de `left` que rien n'écarte ; `mineTarget` le retire. */
function twoOres(opts) {
  const left = [D1, D2]; const gone = []; const events = [];
  const store = createSkipStore(), strikes = createStrikeStore();
  const run = (more) => caveHunt(botWith([['iron_pickaxe', 1]]), Object.assign({
    material: 'diamond', count: 2, emit: (e) => events.push(e), skipStore: store, strikeStore: strikes, nextOreTarget: () => null,
    scanLocal: (b, m, ex) => left.find((t) => !ex.has(`${t.x},${t.y},${t.z}`)) || null, goTo: async () => true,
    mineTarget: async (t) => { gone.push(t); left.splice(left.indexOf(t), 1); return { outcome: 'mined', mined: 1, broken: true }; },
  }, opts, more));
  return { run, left, gone, events, store, strikes };
}
const clean = (w) => assert.deepStrictEqual([w.store.keys(), w.strikes.count('5,-50,5')], [[], 0], 'ni pénalité ni mise à l écart');

test('taken : le filon réservé par un équipier est sauté, le suivant est pris ; libéré, il redevient une cible', async () => {
  let mate = { x: 7, y: -51, z: 5 };                       // sa cible, à deux blocs de D1 : le même filon
  const w = twoOres({ taken: (t) => !!mate && near(t, mate) });
  const r = await w.run();
  assert.deepStrictEqual([r.reason, r.got, w.gone], [undefined, 1, [D2]]);
  clean(w);
  assert.ok(!w.events.some((e) => e.type === 'cave_target' && e.x === D1.x), 'jamais visé');
  mate = null;
  assert.deepStrictEqual([(await w.run({ count: 1 })).got, w.gone], [1, [D2, D1]]);
});

test('taken : la carte aussi, et le vrai regard dans la grotte ; aucun trajet vers le filon réservé', async () => {
  const went = []; const goTo = async (t) => { went.push(t.x); return true; };
  const r = await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, scanLocal: () => null, taken: (t) => near(t, D1), goTo,
    nextOreTarget: (m, w, f, o) => [D1, D2].find((t) => !o.skip.has(`${t.x},${t.y},${t.z}`)) || null,
    mineTarget: async () => ({ outcome: 'mined', mined: 1, broken: true }),
  });
  assert.deepStrictEqual([r.got, went], [1, [30]]);
  const seen = await caveHunt(caveWorld(), { material: 'diamond', count: 1, nextOreTarget: () => null, taken: (t) => near(t, { x: 25, y: -54, z: 0 }), goTo });
  assert.deepStrictEqual([seen.reason, went], ['no_cave_target', [30]]);
});

test('claim : réservée avant le trajet, rendue à la fin de chaque cible', async () => {
  const log = [];
  const w = twoOres({ claim: (t) => { log.push('+' + t.x); return () => log.push('-' + t.x); } });
  const goTo = async (t) => { log.push('>' + t.x); return true; };
  assert.strictEqual((await w.run({ goTo })).got, 2);
  assert.deepStrictEqual(log, ['+5', '>5', '-5', '+30', '>30', '-30']);
});

test('claim : rendue aussi quand la cible rate, quand on annule et quand tout casse', async () => {
  const cases = {
    unreachable: { goTo: async () => false },
    interrupted: { goTo: async () => 'interrupted' },
    blocked: { mineTarget: async () => ({ outcome: 'blocked', why: 'lava' }) },
    gone: { mineTarget: async () => ({ outcome: 'gone' }) },
    cancelled: { mineTarget: async () => ({ outcome: 'cancelled' }) },
    boom: { emit: (e) => { if (e.type === 'cave_target') throw new Error('boom'); } },
  };
  for (const [why, more] of Object.entries(cases)) {
    let held = 0, taken = 0;
    const w = twoOres({ claim: () => { held++; taken++; return () => { held--; }; } });
    await w.run(more).catch((e) => assert.match(String(e), /boom/));
    assert.ok(taken > 0, why);
    assert.strictEqual(held, 0, why);
  }
});

test('claim null : un équipier vient de la prendre → la suivante, sans pénalité ni trajet', async () => {
  const went = [];
  const w = twoOres({ claim: (t) => (t === D1 ? null : () => {}), goTo: async (t) => { went.push(t.x); return true; } });
  const r = await w.run();
  assert.deepStrictEqual([r.got, went, w.gone], [1, [30], [D2]]);
  clean(w);
});

test('un crochet de réservation en panne n arrête pas la chasse', async () => {
  const boom = () => { throw new Error('disque plein'); };
  const w = twoOres({ taken: boom, claim: boom });
  assert.strictEqual((await w.run()).got, 2);
  const v = twoOres({ claim: () => boom });
  assert.strictEqual((await v.run()).got, 2);
});

// ═══ LA PIOCHE RELUE ENTRE DEUX CIBLES (25/12, siteD15/NethBot1) ═══ perdue à 22,13 min, juste après deux diamants : il a pris trois cibles de suite
// avec une pioche en pierre, dont un escalier de 50 s ; ses quatre diamants, son bois et sa table n'ont fait la pioche en diamant qu'à 24,02.
test('pioche en fer perdue après la première cible : pas de deuxième, no_pick, le diamant déjà pris compte', async () => {
  const items = [['iron_pickaxe', 1], ['stone_pickaxe', 1]], events = [];
  let n = 0;
  const r = await caveHunt(botWith(items), {
    material: 'diamond', count: 8, emit: (e) => events.push(e), scanLocal: () => null, nextOreTarget: () => ({ x: ++n * 9, y: -50, z: 0 }), goTo: async () => true,
    mineTarget: async () => { items.shift(); return { outcome: 'mined', mined: 2, broken: true }; },
  });
  assert.deepStrictEqual(r, { ok: true, reason: 'no_pick', got: 2 });
  assert.strictEqual(events.filter((e) => e.type === 'diamond_cave_target').length, 1);
});

test('pioche perdue pendant l approche : on n y mine pas, et la grappe reste bonne pour la pioche suivante', async () => {
  for (const arrive of [true, { reached: false, interrupted: true, why: 'goal_changed' }, false]) {
    const items = [['iron_pickaxe', 1], ['stone_pickaxe', 1]], events = [], skipStore = require('./caveHunt').createSkipStore(), strikeStore = createStrikeStore();
    const r = await caveHunt(botWith(items), {
      material: 'diamond', count: 8, emit: (e) => events.push(e), skipStore, strikeStore, scanLocal: () => null, nextOreTarget: () => ({ x: 9, y: -50, z: 0 }),
      goTo: async () => { items.shift(); return arrive; }, mineTarget: async () => { throw new Error('rien à miner'); },
    });
    assert.deepStrictEqual(r, { ok: false, reason: 'no_pick', got: 0 });
    assert.deepStrictEqual(events.filter((e) => e.type === 'diamond_cave_result').map((e) => [e.outcome, e.why]), [['cancelled', 'no_pick']]);
    assert.deepStrictEqual([skipStore.keys().length, strikeStore.count('9,-50,0')], [0, 0]);
  }
});

// ─── 25/12 : diamants entourés de tireurs ─────────────────────────────────────────────────────────────────────────────────────
test('createSkipStore : une durée par clé (3 min pour un diamant entouré de tireurs, 20 min pour un inatteignable)', () => {
  const { createSkipStore } = require('./caveHunt');
  let t = 1000;
  const s = createSkipStore(20 * 60000, () => t);
  s.add('1,2,3'); s.add('4,5,6', 180000);
  t += 179000;
  assert.deepStrictEqual(s.keys(), ['1,2,3', '4,5,6']);
  t += 2000;
  assert.deepStrictEqual([s.has('4,5,6'), s.has('1,2,3'), s.size()], [false, true, 1]);
});

test('une grappe mise de côté PENDANT le trajet (coquille, index.js) n est pas reprise, et rien ne la pénalise', async () => {
  const { createSkipStore } = require('./caveHunt');
  const store = createSkipStore();
  const tried = [], events = [];
  const r = await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
    material: 'diamond', count: 1, emit: (e) => events.push(e), nextOreTarget: () => null, skipStore: store, scanLocal: nb1Scan(),
    goTo: async (t) => { tried.push([t.x, t.y, t.z]); if (tried.length > 1) return true; store.add(`${t.x},${t.y},${t.z}`, 180000); return 'interrupted'; }, mineAt: async () => 1,
  });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(tried, [[120, -9, 108], [129, -32, 137]]);
  assert.deepStrictEqual(events.filter((e) => e.type === 'cave_unreachable'), []);
});

test('la même mise de côté vaut pour la CARTE', async () => {
  const { createSkipStore } = require('./caveHunt');
  const store = createSkipStore();
  const all = [{ x: 5, y: -50, z: 0 }, { x: 30, y: -50, z: 0 }];
  const tried = [];
  await caveHunt(botWith([['iron_pickaxe', 1]]), {
    material: 'diamond', count: 1, skipStore: store, scanLocal: () => null,
    nextOreTarget: (m, w, f, o) => all.find((t) => !o.skip.has(`${t.x},${t.y},${t.z}`)) || null,
    goTo: async (t) => { tried.push(t.x); if (tried.length > 1) return true; store.add('5,-50,0', 180000); return 'interrupted'; }, mineAt: async () => 1,
  });
  assert.deepStrictEqual(tried, [5, 30]);
});

test('crowded : un diamant entouré de tireurs passe derrière les autres ; s il n y a que lui, on y va', async () => {
  const { createSkipStore } = require('./caveHunt');
  const tried = [], asked = [];
  const left = NB1_ORES.slice();
  const run = (o) => caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), Object.assign({
    material: 'diamond', count: 2, nextOreTarget: () => null, lateStore: createSkipStore(120000),
    scanLocal: (b, m, skip) => nb1Scan(left)(b, m, skip),
    crowded: (t) => { asked.push(t.y); return t.y > -10; },
    goTo: async (t) => { tried.push([t.x, t.y, t.z]); return true; },
    mineAt: async (t) => { for (let i = left.length - 1; i >= 0; i--) if (Math.abs(left[i].y - t.y) <= 1) left.splice(i, 1); return 1; },
  }, o));
  const r = await run();
  assert.deepStrictEqual({ ok: r.ok, got: r.got }, { ok: true, got: 2 });
  assert.deepStrictEqual(tried, [[129, -32, 137], [120, -9, 108]]);
  assert.ok(asked.length >= 2);
});

test('crowded : derrière les autres pendant 2 min, même quand on ne voit plus les tireurs ; un crochet qui lève ne casse rien', async () => {
  const { createSkipStore } = require('./caveHunt');
  let t = 0, crowd = true;
  const late = createSkipStore(120000, () => t);
  const go = async (crowded) => {
    const tried = [];
    await caveHunt(botWith([['iron_pickaxe', 1]], { x: 121, y: -39, z: 105 }), {
      material: 'diamond', count: 1, nextOreTarget: () => null, lateStore: late, scanLocal: nb1Scan(), crowded,
      goTo: async (q) => { tried.push(q.y); return true; }, mineAt: async () => 1,
    });
    return tried;
  };
  assert.deepStrictEqual(await go((q) => crowd && q.y > -10), [-32]);
  crowd = false; t = 60000;
  assert.deepStrictEqual(await go((q) => crowd && q.y > -10), [-32], 'une minute après');
  t = 121000;
  assert.deepStrictEqual(await go((q) => crowd && q.y > -10), [-9], 'deux minutes : oublié');
  assert.deepStrictEqual(await go(() => { throw new Error('entité partie'); }), [-9]);
});

// DEEP DARK (24/12) : site7/NethBot3 est parti vers un diamant de sa mémoire, à 59 blocs, de l'autre côté d'une cité ancienne.
test('caveHunt : la carte est lue avec le veto du deep dark', async () => {
  let ask = null;
  const bot = botWith([['iron_pickaxe', 1]]);
  bot._mcaDarkAvoid = (q, where) => where === 'diamond' && q.x < -50;
  await caveHunt(bot, { material: 'diamond', count: 1, nextOreTarget: (mem, w, from, o) => { ask = o; return null; } });
  assert.deepStrictEqual([ask.avoid({ x: -100, y: -24, z: 3 }), ask.avoid({ x: 20, y: -24, z: 3 })], [true, false]);
  await caveHunt(botWith([['iron_pickaxe', 1]]), { material: 'diamond', count: 1, nextOreTarget: (mem, w, from, o) => { ask = o; return null; } });
  assert.strictEqual(ask.avoid, undefined);
});
