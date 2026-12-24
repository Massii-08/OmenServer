'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { routeToOre, routeGoal, routeMoves, routeSnags, refusedSteps, kindOf, sliced, AIR, ROCK, LEAF, HARD, BAD, WATER } = require('./oreRoute');

const STONE = { k: ROCK, s: 0.9 };
const FREE = { k: AIR, s: 0 };
const LAVA = { k: BAD, s: Infinity };
const POOL = { k: WATER, s: Infinity };
/** Terrain : sol à `top(x, z)` (première case libre), modifié par `set` ('x,y,z' → bloc). */
function land(top, set = {}) {
  return (x, y, z) => set[x + ',' + y + ',' + z] || (y < top(x, z) ? STONE : FREE);
}
const carve = (set, x, y, z, h = 2) => { for (let i = 0; i < h; i++) set[x + ',' + (y + i) + ',' + z] = FREE; };
const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const total = (r) => r.rest[0];
const last = (r) => r.path[r.path.length - 1];

/** Le trou du bot : un escalier vers -x depuis l'herbe (y 80), 12 marches. Le bot est au fond, le filon est de l'autre côté (+x). */
function hole() {
  const set = {};
  for (let i = 0; i <= 12; i++) carve(set, -i, 80 - i, 0, 3);
  return set;
}
/**
 * Chaque pas du trajet est un pas de joueur : une case de côté, un bloc de haut, trois de bas. Et un pas que la bibliothèque sait
 * prévoir : elle ne saute pas depuis un bloc qu'elle n'a pas encore posé (elle voit de l'air dessous).
 */
function walkable(path) {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]; const b = path[i]; const o = path[i - 2];
    assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) <= 1 && b.y - a.y <= 1 && a.y - b.y <= 3 && near(a, b) > 0, JSON.stringify([a, b]));
    if (o && o.x === a.x && o.z === a.z && o.y < a.y) assert.ok(b.y <= a.y || (b.x === a.x && b.z === a.z), 'saut depuis un bloc posé ' + JSON.stringify([o, a, b]));
  }
}

test('du fond de son trou, il ressort par son escalier, court dehors et n ouvre que les derniers blocs', async () => {
  const ore = { x: 30, y: 74, z: 0 };                                   // 6 blocs sous l'herbe, 42 devant le bot
  const r = await routeToOre(land(() => 80, hole()), { x: -11.5, y: 68, z: 0.5 }, ore);
  assert.ok(r, 'un trajet existe');
  assert.ok(r.path.filter((p) => p.y === 80).length >= 18, 'il court dehors');
  assert.ok(total(r) > 10 && total(r) < 30, 'contre 90 s en perçant tout droit : ' + total(r));
  assert.deepStrictEqual([r.path[0].x, r.path[0].y, r.path[0].z], [-12, 68, 0]);
  assert.ok(near(last(r), ore) <= 2, 'le trajet va jusqu au minerai');
  assert.ok(r.opens >= 4 && r.opens <= 16 && r.places === 0, r.opens + ' blocs à ouvrir');
  assert.ok(r.rest.every((s, i) => !i || s < r.rest[i - 1]) && r.rest[r.rest.length - 1] === 0, 'le compte à rebours descend à zéro');
  assert.ok(r.cells < 12000, r.cells + ' cases');
  walkable(r.path);
});

test('trou à sens unique (tombé de deux blocs) : un bloc posé ou ouvert, puis dehors', async () => {
  const set = hole(); for (let y = 74; y <= 83; y++) for (let x = -6; x <= -4; x++) delete set[x + ',' + y + ',0'];
  carve(set, -4, 76, 0, 3); carve(set, -5, 76, 0, 3); carve(set, -6, 74, 0, 5);   // à x -6, la marche fait deux blocs
  const from = { x: -11.5, y: 68, z: 0.5 }; const ore = { x: 30, y: 74, z: 0 };
  const cell = land(() => 80, set);
  const r = await routeToOre(cell, from, ore, { blocks: 12 });
  assert.ok(r && r.path.some((p) => p.y === 80) && total(r) < 35, String(r && total(r)));
  walkable(r.path);
  const bare = await routeToOre(cell, from, ore, { blocks: 0 });
  assert.ok(bare && bare.places === 0 && bare.path.some((p) => p.y === 80), 'sans bloc à poser, il taille une marche');
});

test('enfermé sous la roche : la sortie la plus courte est comptée, et un filon voisin se creuse d ici', async () => {
  const set = {}; carve(set, 0, 70, 0);
  const cell = land(() => 80, set); const from = { x: 0.5, y: 70, z: 0.5 };
  const far = await routeToOre(cell, from, { x: 50, y: 78, z: 0 }, { blocks: 20 });
  assert.ok(far.places >= 8, 'il se hisse : ' + far.places);
  assert.ok(total(far) < 45, 'contre 100 s tout droit : ' + total(far));
  walkable(far.path);
  const close = await routeToOre(cell, from, { x: 6, y: 70, z: 0 }, { blocks: 20 });
  assert.ok(close.path.every((p) => p.y <= 72) && close.path.length <= 7, 'tout droit');
});

test('le minerai est à quelques blocs derrière la paroi : on creuse d ici', async () => {
  const r = await routeToOre(land(() => 80, hole()), { x: -11.5, y: 68, z: 0.5 }, { x: -12, y: 69, z: 5 });
  assert.ok(r.path.length <= 5 && r.path.every((p) => p.x === -12), JSON.stringify(r.path));
  assert.ok(total(r) < 8);
});

test('un minerai à découvert à portée de pioche : rien à ouvrir', async () => {
  const cell = land((x) => (x >= 20 ? 90 : 80));                        // dans la falaise de x 20, deux blocs au-dessus du sol
  const r = await routeToOre(cell, { x: 0.5, y: 80, z: 0.5 }, { x: 20, y: 82, z: 0 });
  assert.strictEqual(r.opens, 0);
  assert.ok(total(r) < 5);
  assert.ok(Math.hypot(last(r).x - 20, last(r).y + 1.62 - 82.5, last(r).z) <= 4.2);
});

test('la lave barre la marche, et on n ouvre ni une case qui touche un liquide ni sous du gravier', async () => {
  const river = (x, y, z) => (x === 10 && y === 79 && Math.abs(z) <= 30 ? LAVA : y < 80 ? STONE : FREE);
  const r = await routeToOre(river, { x: 0.5, y: 80, z: 0.5 }, { x: 20, y: 76, z: 0 });
  assert.ok(r && !r.path.some((p) => p.x === 10 && p.y === 80 && Math.abs(p.z) <= 30), 'jamais dans la rivière');
  const lava = (x, y, z) => (y === 78 && Math.abs(x - 20) + Math.abs(z) === 1 ? LAVA : y < 80 ? STONE : FREE);
  const s = await routeToOre(lava, { x: 0.5, y: 80, z: 0.5 }, { x: 20, y: 75, z: 0 });
  assert.ok(!s || !s.path.some((p) => p.x === 20 && p.z === 0 && p.y >= 76 && p.y < 80), 'pas par la colonne entourée de lave');
  const set = {}; carve(set, 0, 70, 0); set['0,72,0'] = STONE; set['0,73,0'] = { k: ROCK, s: 1.25, fall: true };
  const g = await routeToOre(land(() => 80, set), { x: 0.5, y: 70, z: 0.5 }, { x: 40, y: 78, z: 0 }, { blocks: 20 });
  assert.ok(g && !g.path.some((p) => p.x === 0 && p.z === 0 && p.y >= 71), 'il ne se hisse pas sous le gravier');
});

test('un filon profond sous l herbe : il court au-dessus et descend par un puits, un bloc ouvert par niveau', async () => {
  const r = await routeToOre(land(() => 80), { x: 0.5, y: 80, z: 0.5 }, { x: 20, y: 66, z: 0 });
  assert.ok(r.opens <= 16, r.opens + ' blocs (en escalier : 36)');
  assert.ok(total(r) < 20, String(total(r)));
  walkable(r.path);
});

/** Une galerie vers +x, sol à y 70 puis `up` blocs plus haut à partir de x 20 (loin du départ), sous 60 blocs de roche. */
function gallery(up) {
  const set = {};
  for (let x = 0; x <= 40; x++) carve(set, x, x < 20 ? 70 : 70 + up, 0, x < 20 ? 3 + up : 3);
  return land(() => 130, set);
}
test('une marche de deux blocs dans une grotte : un bloc ouvert ou deux posés, pas un escalier', async () => {
  const r = await routeToOre(gallery(2), { x: 0.5, y: 70, z: 0.5 }, { x: 41, y: 73, z: 0 }, { blocks: 5 });
  assert.ok(r.places + r.opens >= 1 && r.places + r.opens <= 2, JSON.stringify([r.places, r.opens]));
  assert.ok(total(r) < 11, String(total(r)));
  walkable(r.path);
  const bare = await routeToOre(gallery(2), { x: 0.5, y: 70, z: 0.5 }, { x: 41, y: 73, z: 0 }, { blocks: 0 });
  assert.ok(bare.places === 0 && bare.opens >= 1 && bare.opens <= 6, 'sans bloc, il taille une marche');
});

test('il nage : au départ, et pour traverser ce qui ne se contourne pas', async () => {
  const river = (x, y, z) => (x >= 8 && x <= 12 && y <= 79 && y >= (x === 8 || x === 12 ? 79 : 76) ? POOL : y < 80 ? STONE : FREE);   // un bloc d'eau au bord, quatre au milieu
  const r = await routeToOre(river, { x: 0.5, y: 80, z: 0.5 }, { x: 25, y: 78, z: 0 });
  assert.ok(r && r.path.some((p) => p.x === 10 && p.y === 79), 'à la surface');
  assert.ok(!r.path.some((p) => p.x >= 8 && p.x <= 12 && p.y < 79), 'jamais dessous');
  const pit = (x, y, z) => (x >= 8 && x <= 12 && y <= 79 && y >= 76 ? POOL : y < 80 ? STONE : FREE);
  assert.strictEqual(await routeToOre(pit, { x: 10.5, y: 79, z: 0.5 }, { x: 25, y: 78, z: 0 }), null, 'bord trop haut : la bibliothèque ne sait pas en sortir');
  const wet = await routeToOre(river, { x: 10.5, y: 78.6, z: 0.5 }, { x: 25, y: 78, z: 0 });
  assert.ok(wet && wet.path[0].x === 10 && total(wet) < 10, String(wet && total(wet)));
});

test('du haut d une falaise de trois blocs, il saute', async () => {
  const r = await routeToOre(land((x) => (x < 10 ? 83 : 80)), { x: 0.5, y: 83, z: 0.5 }, { x: 24, y: 80, z: 0 });
  assert.strictEqual(r.opens, 0);
  assert.ok(total(r) < 6, String(total(r)));
  walkable(r.path);
});

test('le pathfinder est tenu au trajet : il n ouvre et ne pose que là où c était prévu, et garde ses propres interdits', async () => {
  const set = {}; carve(set, 0, 70, 0);
  const r = await routeToOre(land(() => 80, set), { x: 0.5, y: 70, z: 0.5 }, { x: 50, y: 78, z: 0 }, { blocks: 20 });
  assert.ok(r.places >= 8 && r.opens >= 8);
  const mine = () => 7; const m = routeMoves(r, { exclusionAreasBreak: [mine], exclusionAreasPlace: [] });
  const at = (x, y, z) => ({ position: { x, y, z } });
  const cost = (list, b) => list.reduce((n, f) => n + f(b), 0);
  assert.strictEqual(m.exclusionAreasBreak[0], mine);
  assert.strictEqual(cost(m.exclusionAreasBreak, at(0, 72, 0)), 7, 'son plafond : prévu');
  assert.ok(cost(m.exclusionAreasBreak, at(1, 70, 0)) >= 100, 'la paroi vers le filon : non');
  assert.strictEqual(cost(m.exclusionAreasPlace, at(0, 70, 0)), 0, 'le bloc sous ses pieds');
  assert.strictEqual(cost(m.exclusionAreasBreak, at(0, 70, 0)), 7, 'et l herbe qui serait là');
  assert.ok(cost(m.exclusionAreasPlace, at(5, 80, 0)) >= 100);
  assert.strictEqual(routeMoves(r, null).exclusionAreasBreak.length, 1);
});

test('au bord d un bloc (case des pieds vide dessous), le trajet part quand même', async () => {
  const cell = land((x) => (x < 0 ? 80 : 76));                          // une marche de 4 : trop haut pour s'y laisser tomber
  const r = await routeToOre(cell, { x: 0.2, y: 80, z: 0.5 }, { x: -20, y: 74, z: 0 });
  assert.ok(r && r.path.length > 5 && r.path[0].x === -1);
});

test('en grotte (`box`) : le bot ouvre lui-même jusqu à la salle d en dessous ; tenu au départ, la recherche s y perd', async () => {
  const room = (x, y, z) => x >= 6 && x <= 46 && Math.abs(z) <= 20 && y >= 58 && y < 61;    // une grande salle 12 blocs plus bas, à 6 blocs de là
  const cell = (x, y, z) => ((x === 0 && z === 0 && (y === 70 || y === 71)) || room(x, y, z) ? FREE : STONE);
  const from = { x: 0.5, y: 70, z: 0.5 }; const ore = { x: 48, y: 59, z: 0 }; const o = { blocks: 20, maxCells: 4000 };
  assert.strictEqual(await routeToOre(cell, from, ore, o), null, 'seul le bout du minerai peut creuser : il remplit la salle avant de remonter');
  const r = await routeToOre(cell, from, ore, { ...o, box: { r: 80, down: 96, up: 24 } });
  assert.ok(r && r.path.filter((p) => p.y === 58).length >= 25, 'il descend jusqu à la salle et la traverse');
  assert.ok(r.opens < 40, r.opens + ' blocs à ouvrir');
  walkable(r.path);
});

test('une grappe : le trajet va au minerai le plus vite atteint, pas au plus proche à vol d oiseau', async () => {
  const set = {}; for (let x = 0; x <= 20; x++) carve(set, x, 70, 0);                // couloir ; l'un des minerais est au bout, l'autre dans la roche
  const near1 = { x: 9, y: 70, z: 9 }; const far = { x: 21, y: 70, z: 0 };
  const from = { x: 0.5, y: 70, z: 0.5 }; const cell = land(() => 200, set);
  const both = await routeToOre(cell, from, [near1, far]);
  assert.ok(both && both.opens === 0 && near(last(both), far) <= 4.5, JSON.stringify(both && last(both)));
  const one = await routeToOre(cell, from, [near1]);
  assert.ok(total(both) < total(one) && one.opens > 0);
  assert.deepStrictEqual(await routeToOre(cell, from, near1), one, 'un seul minerai, en liste ou non : le même trajet');
});

// carteD5/NethBot3 (23/12, 4,25 → 6,2) : le même trajet, dont la première pose était refusée, relancé sept fois.
test('une case où le serveur a refusé de poser n est plus prévue : il se hisse à côté', async () => {
  const cell = land((x) => (x >= 3 ? 74 : 70));                          // une falaise de quatre blocs, tout droit devant
  const ore = { x: 12, y: 74, z: 0 }; const from = { x: 0.5, y: 70, z: 0.5 };
  const puts = (r) => { const s = []; r.path.forEach((p, i) => { const q = r.path[i + 1]; if (q && q.x === p.x && q.z === p.z && q.y > p.y) s.push(p.x + ',' + p.y + ',' + p.z); }); return s; };
  const first = await routeToOre(cell, from, ore, { blocks: 12 });
  const [spot] = puts(first);
  assert.ok(spot, 'il se hisse');
  const next = await routeToOre(cell, from, ore, { blocks: 12, noPut: (x, y, z) => x + ',' + y + ',' + z === spot });
  assert.ok(next && !puts(next).includes(spot), spot);
  walkable(next.path);
});

test('deux trajets arrêtés au même endroit pour la même raison : le suivant passe ailleurs, pendant cinq minutes', async () => {
  const set = {}; for (let z = -9; z <= 9; z++) for (let y = 70; y <= 78; y++) if (z !== 0 && z !== 6) set['5,' + y + ',' + z] = { k: HARD, s: Infinity };
  const cell = land(() => 70, set);                                      // un mur intouchable, deux passages : z 0 et z 6
  const from = { x: 0.5, y: 70, z: 0.5 }; const ore = { x: 14, y: 70, z: 0 };
  const via = async (c) => (await routeToOre(c, from, ore)).path.find((p) => p.x === 5).z;
  const s = routeSnags();
  assert.strictEqual(await via(s.past(cell, 0)), 0);
  s.note({ x: 5.4, y: 70, z: 0.5 }, 'Stalled', 1000);
  assert.strictEqual(await via(s.past(cell, 1000)), 0, 'une fois : on réessaie');
  s.note({ x: 4.8, y: 70.42, z: 0.6 }, 'NoPath', 2000);
  assert.strictEqual(await via(s.past(cell, 2000)), 0, 'une autre raison : ce n est pas le même échec');
  s.note({ x: 5.6, y: 70, z: 0.4 }, 'Stalled', 3000);
  assert.strictEqual(await via(s.past(cell, 3000)), 6);
  assert.strictEqual(await via(s.past(cell, 3000 + 5 * 60000)), 0, 'plus tard, le terrain a pu changer');
  const own = routeSnags(); for (const t of [1, 2]) own.note(from, 'NoPath', t);
  assert.ok(await routeToOre(own.past(cell, 3), from, ore), 'bloqué au départ : il part de la case d à côté');
});

const pillars = (r) => { const s = []; r.path.forEach((p, i) => { const q = r.path[i + 1]; if (q && q.x === p.x && q.z === p.z && q.y > p.y) s.push(p.x + ',' + p.y + ',' + p.z); }); return s; };

test('un pas que le pathfinder refuse est fermé tout de suite, pour une minute ; se hisser refusé ici ne ferme pas la case', async () => {
  const cell = land((x) => (x >= 3 ? 74 : 70));                          // une falaise de quatre blocs, tout droit devant
  const from = { x: 0.5, y: 70, z: 0.5 }; const ore = { x: 12, y: 74, z: 0 };
  const go = (s, t) => routeToOre(s.past(cell, t), from, ore, { blocks: 12, noPut: s.noPut(null, t) });
  const s = routeSnags();
  const [spot] = pillars(await go(s, 0));
  const [x, y, z] = spot.split(',').map(Number);
  s.refuse({ x, y, z }, { x, y: y + 1, z }, 0);
  assert.ok(!pillars(await go(s, 1)).includes(spot));
  assert.strictEqual(s.past(cell, 1)(x, y, z), FREE, 'on y passe toujours');
  assert.deepStrictEqual(pillars(await go(s, 60001))[0], spot, 'une minute après : la bête est partie');
  s.refuse({ x: 0, y: 70, z: 0 }, { x: 1, y: 70, z: 0 }, 70000);         // de côté : la case et celle de la tête
  const shut = s.past(cell, 70001);
  assert.deepStrictEqual([shut(1, 70, 0).s, shut(1, 71, 0).s, shut(1, 72, 0)], [Infinity, Infinity, FREE]);
  const down = routeSnags(); down.refuse({ x: 0, y: 70, z: 0 }, { x: 0, y: 69, z: 0 }, 0);
  assert.deepStrictEqual([down.past(cell, 1)(0, 69, 0).s, down.past(cell, 1)(0, 70, 0)], [Infinity, FREE], 'creuser sous soi refusé : la case où il est reste libre');
  const both = routeSnags().noPut((a) => a === 7, 0);
  assert.deepStrictEqual([both(7, 0, 0), both(6, 0, 0)], [true, false], 'et ce que le serveur refuse déjà');
});

/** Le VRAI mineflayer-pathfinder sur ce terrain : ses réglages de trajet, et le chemin qu'il trouve. */
function library(cell, position, entities) {
  const { Vec3 } = require('vec3');
  const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
  const registry = require('prismarine-registry')('1.21.4'); const Block = require('prismarine-block')(registry);
  const bot = new (require('node:events').EventEmitter)();
  Object.assign(bot, {
    registry, entities, game: { minY: -64 }, clearControlStates() {}, setControlState() {}, stopDigging() {},
    inventory: { items: () => [{ type: registry.itemsByName.cobblestone.id, count: 30 }] },
    entity: { position: new Vec3(position.x, position.y, position.z), onGround: true, effects: {}, velocity: new Vec3(0, 0, 0) },
    blockAt: (q) => { const p = q.floored(); const b = Block.fromStateId(registry.blocksByName[cell(p.x, p.y, p.z).k === AIR ? 'air' : 'stone'].defaultState, 0); b.position = p; return b; },
  });
  pathfinder(bot);
  const held = (r) => { const m = new Movements(bot); Object.assign(m, routeMoves(r, m)); bot.pathfinder.setMovements(m); m.updateCollisionIndex(); return m; };
  return {
    status: (r) => bot.pathfinder.getPathFromTo(held(r), bot.entity.position, routeGoal(goals.Goal, r), { timeout: Infinity, tickTimeout: Infinity, searchRadius: 256 }).next().value.result.status,
    refused: (r) => { const m = held(r); return refusedSteps(r.path, (p) => m.getNeighbors({ x: p.x, y: p.y, z: p.z, remainingBlocks: 30 })); },
  };
}

test('« No path » : une vache dans la colonne où se hisser. Le pas refusé est trouvé, fermé, et le trajet recalculé passe', async () => {
  const cell = land((x) => (x >= 3 ? 74 : 70)); const from = { x: 0.5, y: 70, z: 0.5 }; const ore = { x: 12, y: 74, z: 0 };
  const s = routeSnags(); const go = (t) => routeToOre(s.past(cell, t), from, ore, { blocks: 12, noPut: s.noPut(null, t) });
  const first = await go(0);
  const free = library(cell, from, {});
  assert.deepStrictEqual([free.status(first), await free.refused(first)], ['success', []], 'sans elle, chaque pas est faisable');
  const [x, y, z] = pillars(first)[0].split(',').map(Number);
  const busy = library(cell, from, { 5: { name: 'cow', position: { x: x + 0.5, y, z: z + 0.5 }, width: 0.9, height: 1.4 } });
  assert.strictEqual(busy.status(first), 'noPath');
  const bad = await busy.refused(first);
  assert.ok(bad.length && bad.some(([a, b]) => a.x === x && a.z === z && b.y === a.y + 1), JSON.stringify(bad));
  for (const [a, b] of bad) s.refuse(a, b, 0);
  const next = await go(1);
  walkable(next.path);
  assert.deepStrictEqual([await busy.refused(next), busy.status(next)], [[], 'success']);
});

test('aucun trajet sous la limite de temps, ou bot dans une case inconnue : null', async () => {
  const set = {}; carve(set, 0, 0, 0);
  assert.strictEqual(await routeToOre(land(() => 80, set), { x: 0.5, y: 0, z: 0.5 }, { x: 60, y: 74, z: 0 }), null);
  assert.strictEqual(await routeToOre(() => LAVA, { x: 0.5, y: 80, z: 0.5 }, { x: 6, y: 74, z: 0 }), null);
});

test('le calcul rend la main entre deux tranches', async () => {
  let t = 0; let pauses = 0;
  const gen = (function* () { for (let i = 0; i < 50; i++) { t += 4; yield i; } return 'fini'; })();
  assert.strictEqual(await sliced(gen, { sliceMs: 10, now: () => t, pause: async () => { pauses++; } }), 'fini');
  assert.ok(pauses >= 15, pauses + ' pauses');
});

test('le calcul entier tient en tranches de moins de 10 ms, mise en place comprise, et dit ce qu il a pris', async () => {
  let reads = 0; const ground = land((x) => 80 + (x > 6 ? 1 : 0));
  const cell = (x, y, z) => { reads++; return ground(x, y, z); };                       // 5 µs par case lue (en jeu 34 µs par case explorée, une dizaine de lectures)
  const ores = Array.from({ length: 15 }, (_, i) => ({ x: 40 + 9 * (i % 5), y: 80, z: -20 + 15 * Math.floor(i / 5) }));
  const spent = {}; let pauses = 0;
  const r = await routeToOre(cell, { x: 0.5, y: 80, z: 0.5 }, ores, { now: () => reads / 200, spent, pause: async () => { pauses++; } });
  assert.ok(r && pauses >= 5, pauses + ' pauses');
  assert.ok(spent.worst < 10, 'la pire tranche : ' + spent.worst + ' ms');
  assert.ok(Math.abs(spent.own - reads / 200) < 1, 'tout le calcul est compté : ' + spent.own + ' ms');
});

test('le but suit le chemin : la case qui touche le filon à travers le mur ne vaut pas mieux que la marche suivante', () => {
  class Goal { heuristic() { return 0; } isEnd() { return true; } hasChanged() { return false; } isValid() { return true; } }
  const path = []; for (let i = 0; i <= 10; i++) path.push({ x: -10 + i, y: 70 + i, z: 0 }); for (let i = 1; i <= 20; i++) path.push({ x: i, y: 80, z: 0 });
  const rest = path.map((p, i) => (path.length - 1 - i) * 0.3);
  const g = routeGoal(Goal, { path, rest });
  assert.ok(g.heuristic({ x: -9, y: 71, z: 0 }) < g.heuristic({ x: -10, y: 70, z: 0 }));
  assert.ok(g.heuristic({ x: -9, y: 71, z: 0 }) < g.heuristic({ x: -9, y: 70, z: 0 }));
  assert.strictEqual(g.heuristic(path[path.length - 1]), 0);
  assert.strictEqual(g.isEnd({ x: 20, y: 80, z: 0 }), true);
  assert.strictEqual(g.isEnd({ x: 19, y: 80, z: 0 }), false);
  assert.ok(g.isValid() && !g.hasChanged());
});

test('ce qu est un bloc pour le trajet', () => {
  const b = (name, boundingBox, hardness, material, diggable = true) => ({ name, boundingBox, hardness, material, diggable });
  assert.strictEqual(kindOf(b('short_grass', 'empty', 0, 'plant')).k, AIR);
  assert.strictEqual(kindOf(b('water', 'empty', 100, 'default')).k, WATER);
  assert.strictEqual(kindOf(b('lava', 'empty', 100, 'default')).k, BAD);
  assert.strictEqual(kindOf(b('cactus', 'block', 0.4, 'default')).k, BAD);
  assert.strictEqual(kindOf(b('oak_leaves', 'block', 0.2, 'leaves')).k, LEAF);
  assert.strictEqual(kindOf(b('bedrock', 'block', -1, 'default', false)).k, HARD);
  assert.strictEqual(kindOf(b('furnace', 'block', 3.5, 'mineable/pickaxe')).k, HARD);
  assert.strictEqual(kindOf(b('gravel', 'block', 0.6, 'mineable/shovel')).fall, true);
  const s = kindOf(b('stone', 'block', 1.5, 'mineable/pickaxe'), 4);
  assert.ok(s.k === ROCK && !s.fall && Math.abs(s.s - 0.9125) < 0.01);
  assert.ok(kindOf(b('stone', 'block', 1.5, 'mineable/pickaxe'), 6).s < s.s);
  assert.strictEqual(kindOf(null).k, BAD);
  const h = (name, top) => Object.assign(b(name, 'block', 0.1, 'default'), { shapes: top ? [[0, 0, 0, 1, top, 1]] : [] });
  assert.strictEqual(kindOf(h('moss_carpet', 0.0625)).k, AIR, 'un tapis : on marche au travers');
  assert.strictEqual(kindOf(h('snow', 0)).k, AIR);
  assert.strictEqual(kindOf(h('stone_slab', 0.5)).k, LEAF, 'une demi-dalle : ni sol ni passage');
  assert.strictEqual(kindOf(h('oak_fence', 1.5)).k, LEAF);
  assert.strictEqual(kindOf(h('dirt_path', 0.9375)).k, ROCK);
});

test('plusieurs grappes, chacune son retard (`late`) : le trajet va à celle qui coûte le moins au total, et dit laquelle', async () => {
  const cell = land(() => 80); const from = { x: 0.5, y: 80, z: 0.5 };
  const a = { x: 12, y: 80, z: 0, of: 0 }; const b = { x: -30, y: 80, z: 0, of: 1 };       // 12 blocs contre 30, à plat
  const r0 = await routeToOre(cell, from, [a, b]);
  assert.strictEqual(r0.ore, a);
  const r1 = await routeToOre(cell, from, [{ ...a, late: 20 }, b]);
  assert.strictEqual(r1.ore.of, 1, 'vingt secondes de retard : la plus loin rapporte plus');
  assert.ok(total(r1) < 8, 'le prix rendu est celui du trajet, sans le retard : ' + total(r1));
  const r2 = await routeToOre(cell, from, [{ ...a, late: 2 }, b]);
  assert.strictEqual(r2.ore.of, 0);
  assert.strictEqual(await routeToOre(cell, from, [{ ...a, late: 95 }]), null, 'le retard compte dans la limite de temps');
});
