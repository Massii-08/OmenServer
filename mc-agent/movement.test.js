'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { shouldSprint, applyPathfinderBounds, PATHFINDER_SEARCH_RADIUS } = require('./movement');

// État de base : le bot avance sur la terre ferme, rassasié, ne mine pas.
const BASE = { moving: true, onGround: true, inWater: false, digging: false, sneaking: false, food: 20, sprinting: false };

test('sprint ON par défaut : avance sur terre ferme + rassasié → true (vrai joueur)', () => {
  assert.equal(shouldSprint(BASE), true);
});

test('à l\'arrêt → pas de sprint', () => {
  assert.equal(shouldSprint({ ...BASE, moving: false }), false);
});

test('en l\'air (chute/saut) → pas de sprint', () => {
  assert.equal(shouldSprint({ ...BASE, onGround: false }), false);
});

test('en l\'air, un sprint déjà lancé continue (comme dans le jeu) : jamais coupé à chaque bond', () => {
  const air = { ...BASE, onGround: false, sprinting: true };
  assert.equal(shouldSprint(air), true);
  assert.equal(shouldSprint({ ...air, moving: false }), false);
  assert.equal(shouldSprint({ ...air, inWater: true }), false);
  assert.equal(shouldSprint({ ...air, sneaking: true }), false);
  assert.equal(shouldSprint({ ...air, food: 6 }), false);
});

test('dans l\'eau → pas de sprint (et on évite l\'eau)', () => {
  assert.equal(shouldSprint({ ...BASE, inWater: true }), false);
});

test('en train de miner → pas de sprint', () => {
  assert.equal(shouldSprint({ ...BASE, digging: true }), false);
});

test('accroupi (pose de bloc / bord) → pas de sprint', () => {
  assert.equal(shouldSprint({ ...BASE, sneaking: true }), false);
});

test('faim ≤ 6 : le serveur refuse le sprint même si on sprintait', () => {
  assert.equal(shouldSprint({ ...BASE, food: 6, sprinting: true }), false);
  assert.equal(shouldSprint({ ...BASE, food: 5, sprinting: true }), false);
});

test('hystérésis faim : sprinte déjà → continue tant que faim > 6 (à 7 OK)', () => {
  assert.equal(shouldSprint({ ...BASE, food: 7, sprinting: true }), true);
});

test('hystérésis faim : ne sprintait PAS → démarre seulement à faim ≥ 7 (pas à 6)', () => {
  assert.equal(shouldSprint({ ...BASE, food: 7, sprinting: false }), true);
  assert.equal(shouldSprint({ ...BASE, food: 6, sprinting: false }), false);
});

test('food inconnu → traité comme rassasié (20)', () => {
  const s = { ...BASE }; delete s.food;
  assert.equal(shouldSprint(s), true);
});

test('état nul/indéfini → false (jamais de crash)', () => {
  assert.equal(shouldSprint(undefined), false);
  assert.equal(shouldSprint(null), false);
  assert.equal(shouldSprint({}), false);
});

// ─── Bornage du pathfinder (OOM live 2026-07-25) ──────────────────────────────
// NethBot2 a mangé 2 Go de heap en 38 s puis FATAL ERROR (heap out of memory), juste après
// `survival:flee`. Cause : mineflayer-pathfinder a `searchRadius = -1` (ILLIMITÉ) par défaut et
// on ne l'avait jamais borné ; `fleeFrom` pose un GoalInvert (heuristique NÉGATIVE) → quand le
// but est insatisfiable (bot acculé), l'A* explore sans fin. Dans astar.js :
//   maxCost = searchRadius < 0 ? -1 : startNode.h + searchRadius
// → c'est un BUDGET DE DÉTOUR relatif à l'estimation directe, pas un rayon absolu : borner ne
// casse donc PAS les longs trajets (mappeurs à 1500 blocs), ça coupe juste l'errance.

test('applyPathfinderBounds : pose un searchRadius fini (jamais -1 = illimité)', () => {
  const pf = { searchRadius: -1 };
  applyPathfinderBounds(pf);
  assert.equal(pf.searchRadius, PATHFINDER_SEARCH_RADIUS);
  assert.ok(pf.searchRadius > 0, 'doit être borné');
});

test('applyPathfinderBounds : budget assez large pour un vrai détour (≥128)', () => {
  assert.ok(PATHFINDER_SEARCH_RADIUS >= 128, 'sinon on casse le contournement de lac/montagne');
});

test('applyPathfinderBounds : best-effort — ne jette pas sur null/undefined', () => {
  assert.doesNotThrow(() => applyPathfinderBounds(null));
  assert.doesNotThrow(() => applyPathfinderBounds(undefined));
});

test('applyPathfinderBounds : retourne true si appliqué, false sinon', () => {
  assert.equal(applyPathfinderBounds({ searchRadius: -1 }), true);
  assert.equal(applyPathfinderBounds(null), false);
});

// ─── Creuser en surface (23/12) ───────────────────────────────────────────────────────────────────
test('surfaceWalk : creuser coûte plus cher pendant le trajet, le réglage nominal revient ensuite, même après un échec', async () => {
  const { surfaceWalk, SURFACE_DIG_COST } = require('./movement');
  const moves = { digCost: 1, canDig: true }; const posed = [];
  const bot = { _mcaMoves: moves, pathfinder: { setMovements: (m) => posed.push(m) } };
  const out = await surfaceWalk(bot, class { constructor() { this.digCost = 1; } }, async () => {
    assert.strictEqual(bot._mcaMoves.digCost, SURFACE_DIG_COST);
    assert.strictEqual(bot._mcaMoves.canDig, true, 'il peut toujours creuser');
    return 'arrivé';
  });
  assert.strictEqual(out, 'arrivé');
  assert.strictEqual(bot._mcaMoves, moves); assert.strictEqual(moves.digCost, 1); assert.strictEqual(posed[1], moves);
  await assert.rejects(surfaceWalk(bot, class {}, async () => { throw new Error('NoPath'); }), /NoPath/);
  assert.strictEqual(bot._mcaMoves, moves);
});

// ─── Plafond de recherche levé pendant un trajet calculé (24/12) ──────────────────────────────────
test('withSearchRadius : le plafond vaut la valeur demandée pendant le trajet, l’ancien revient après succès, rejet et erreur immédiate', async () => {
  const { withSearchRadius, ROUTE_SEARCH_RADIUS } = require('./movement');
  assert.strictEqual(ROUTE_SEARCH_RADIUS, 1200);
  const bot = { pathfinder: { searchRadius: 256 } };
  const out = await withSearchRadius(bot, 1200, async () => { assert.strictEqual(bot.pathfinder.searchRadius, 1200); return 'arrivé'; });
  assert.deepStrictEqual([out, bot.pathfinder.searchRadius], ['arrivé', 256]);
  await assert.rejects(withSearchRadius(bot, 1200, async () => { throw new Error('NoPath'); }), /NoPath/);
  assert.strictEqual(bot.pathfinder.searchRadius, 256);
  await assert.rejects(withSearchRadius(bot, 1200, () => { throw new Error('tout de suite'); }), /tout de suite/);
  assert.strictEqual(bot.pathfinder.searchRadius, 256);
});

test('withSearchRadius : sans pathfinder, le trajet s’exécute tel quel', async () => {
  const { withSearchRadius } = require('./movement');
  for (const bot of [null, {}]) assert.strictEqual(await withSearchRadius(bot, 1200, async () => 'fait'), 'fait');
});

test('surfaceWalk : devant un talus de terre, il le contourne au lieu de le creuser à la main (vrai pathfinder)', () => {
  const PF = require('mineflayer-pathfinder'); const { Vec3 } = require('vec3');
  const registry = require('prismarine-registry')('1.21.4'); const Block = require('prismarine-block')(registry);
  const { SURFACE_DIG_COST } = require('./movement');
  const name = (x, y, z) => (y < 64 ? 'stone' : y < 67 && x === 4 && Math.abs(z) <= 8 ? 'dirt' : 'air');
  const bot = Object.assign(new (require('node:events').EventEmitter)(), {
    registry, version: '1.21.4', game: { minY: -64, height: 384 }, entities: {}, inventory: { items: () => [], slots: [] },
    blockAt: (p) => { const f = p.floored(); const b = Block.fromStateId(registry.blocksByName[name(f.x, f.y, f.z)].defaultState, 0); b.position = f; return b; },
    entity: { position: new Vec3(0.5, 64, 0.5), effects: {}, onGround: true },
  });
  PF.pathfinder(bot);
  const dug = (digCost) => { const m = new PF.Movements(bot); m.digCost = digCost; let r = null; for (const s of bot.pathfinder.getPathFromTo(m, bot.entity.position, new PF.goals.GoalBlock(8, 64, 0), { timeout: Infinity })) { r = s.result; if (r.status !== 'partial') break; } assert.strictEqual(r.status, 'success'); return r.path.reduce((n, q) => n + q.toBreak.length, 0); };
  assert.ok(dug(1) >= 2, 'témoin : au tarif de la bibliothèque il creuse');
  assert.strictEqual(dug(SURFACE_DIG_COST), 0);
});

test('index.js, fellTree.js : le trajet de la base et la marche vers un arbre passent par surfaceWalk', () => {
  const fs = require('node:fs'), path = require('node:path');
  assert.match(fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8'), /surfaceWalk\(bot, Movements, \(\) => bot\.pathfinder\.goto\(new pfGoals\.GoalNearXZ\(spot\.x, spot\.z, 12\)\)\)/);
  assert.match(fs.readFileSync(path.join(__dirname, 'skills/fellTree.js'), 'utf8'), /surfaceWalk\(bot, Movements, \(\) => walkToTree\(/);
});
