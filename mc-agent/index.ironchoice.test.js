'use strict';
// CÂBLAGE du choix de la grappe (23/12, ironWorth.js + oreRoute.js) : montagne et grotte comparées en secondes, juste avant de partir.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { routeToOre, routeSnags, kindOf } = require('./oreRoute');
const { shortlist, settle, lateOres } = require('./ironWorth');
const { sideTrip, SIDE_FAR } = require('./furnaceJob');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n); return m[0]; };
const BLOCK = SRC.slice(SRC.indexOf('const IRON_PICK_MS'), SRC.indexOf('// ─── FER DES MONTAGNES'));

const STONE = kindOf({ name: 'stone', boundingBox: 'block', hardness: 1.5, diggable: true, material: 'mineable/pickaxe', shapes: [[0, 0, 0, 1, 1, 1]] });
const FREE = kindOf({ name: 'air', boundingBox: 'empty' });
const flat = (x, y) => (y < 80 ? STONE : FREE);
/** `n` minerais posés au sol, à `x` blocs. */
const pile = (key, x, n, y = 80) => ({ key, x, y, z: 0, count: n, ores: Array.from({ length: n }, (_, i) => ({ x: x + (i % 3), y, z: Math.floor(i / 3) })) });

const CHAIN = [{ name: 'mountain_iron', skill: 'mountainIron', met: (c) => !c.mountainIron }, { name: 'iron_cave', skill: 'caveIron', met: (c) => !c.ironCave }, { name: 'descend_y16', skill: 'descendDiagonal', met: () => false }];
const HILL = CHAIN[0]; const CAVE = CHAIN[1]; const free = () => false;
function bench({ hills = [], caves = [], cell = flat, night = false, short = 27, home = null } = {}) {
  const ev = []; let t = 1e6; let calls = 0; let last = null;
  const sb = {
    Date: { now: () => t }, Math, Number, console, setImmediate, shortlist, settle, lateOres, sideTrip, SIDE_FAR, furnaceHome: () => home, _furnaceJob: null, furnaceJobNear: () => true,
    bot: { entity: { position: { x: 0.5, y: 80, z: 0.5 } }, inventory: { items: () => [{ name: 'cobblestone', count: 20 }] } },
    SCAFFOLD: ['cobblestone'], CAVE_ROUTE_BOX: { r: 80, down: 96, up: 24 }, mountainIronPick: { MOUNTAIN_MIN_Y: 65 },
    routeToOre: (...a) => { calls++; last = a; return routeToOre(...a); }, _routeCell: () => cell, _routeSnags: routeSnags(), ironShortNow: () => short,
    nightUndergroundNow: () => night, nightLockdownNow: () => night, nightTuckedNow: () => false,
    swallow: (c, e) => { throw e; }, emit: (e) => ev.push(e), _ironCaveCache: null, _mountainCache: null,
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + BLOCK + '\nthis.step = ironChoiceStep; this.waits = hillWaits; this.short = ironShortlist; this.taken = ironPickTaken; this.side = sideIron;', sb);
  sb.mountainIronForPlanner = () => (hills.length ? sb.short('hill', hills[0], hills) : null);
  sb.ironCaveForPlanner = () => (caves.length ? sb.short('cave', caves[0], caves) : null);
  return { sb, ev, calls: () => calls, last: () => last, wait: (ms) => { t += ms; } };
}

test('neuf minerais de grotte à la même distance que trois de montagne : le but montagne rend la main, la grotte part', async () => {
  const slope = (x, y) => (y < (x >= -3 ? 80 : Math.max(64, 83 + x)) ? STONE : FREE);          // à l'ouest le terrain descend jusqu'à 64
  const b = bench({ hills: [pile('h', 20, 3)], caves: [pile('c', -20, 9, 64)], cell: slope });
  const r = await b.sb.step(HILL);
  assert.deepStrictEqual({ ...r }, { held: 'iron_choice' });
  const e = b.ev[0];
  assert.strictEqual(e.type, 'iron_choice');
  assert.deepStrictEqual([e.goal, e.kind, e.ores, e.was.ores, e.same, e.of], ['mountain_iron', 'cave', 9, 3, false, 2]);
  assert.ok(e.est_s > 0 && e.est_s < 40);
  const ctx = { ironCave: b.sb.ironCaveForPlanner(), mountainIron: b.sb.mountainIronForPlanner() };
  assert.strictEqual(ctx.ironCave.key, 'c');
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, free), true, 'le planner passe au but suivant');
  assert.strictEqual(b.sb.waits(CAVE, ctx, CHAIN, free), false);
  assert.strictEqual(b.sb.waits(HILL, { ironCave: null, mountainIron: ctx.mountainIron }, CHAIN, free), false, 'grotte prise entre-temps : la montagne n attend plus');
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, (g) => g === CAVE), false, 'but grotte bloqué : attendre enverrait à la descente');
  const surface = [CHAIN[0], { name: 'help_surface', skill: 'surfaceIronTrip', met: () => false }, CHAIN[1]];
  assert.strictEqual(b.sb.waits(HILL, ctx, surface, free), false, 'un autre but passerait avant la grotte');
  assert.strictEqual(await b.sb.step(CAVE), null, 'relancé : il part, sans recalculer');
  assert.strictEqual(b.calls(), 1);
  b.sb.taken();
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, free), false, 'parti : le choix est consommé');
});

test('même genre : la grosse grappe un peu plus loin passe devant la petite, sans rendre la main', async () => {
  const b = bench({ hills: [pile('petite', 15, 3), pile('grosse', -30, 12)] });
  assert.strictEqual(await b.sb.step(HILL), null);
  assert.strictEqual(b.sb.mountainIronForPlanner().key, 'grosse');
  assert.strictEqual(b.ev[0].same, false);
  const c = bench({ hills: [pile('petite', 15, 3), pile('grosse', -30, 12)], short: 3 });
  assert.strictEqual(await c.sb.step(HILL), null);
  assert.strictEqual(c.sb.mountainIronForPlanner().key, 'petite', 'il ne lui manque que trois fers : la plus proche');
  assert.strictEqual(c.ev[0].same, true);
});

test('aucun trajet : la plus prometteuse ; une seule grappe, ou la nuit dans sa poche : rien ne change', async () => {
  const wall = bench({ hills: [pile('a', 20, 3), pile('b', 30, 9)], cell: (x, y, z) => (x === 0 && z === 0 && y >= 80 ? FREE : kindOf(null)) });
  assert.strictEqual(await wall.sb.step(HILL), null);
  assert.strictEqual(wall.ev[0].est_s, null);
  assert.strictEqual(wall.sb.mountainIronForPlanner().key, 'b');
  const one = bench({ hills: [pile('a', 20, 3)] });
  assert.strictEqual(await one.sb.step(HILL), null);
  assert.strictEqual(one.calls() + one.ev.length, 0);
  const dark = bench({ hills: [pile('a', 20, 3), pile('b', 30, 9)], night: true });
  assert.strictEqual(await dark.sb.step(HILL), null);
  assert.strictEqual(dark.calls(), 0);
  assert.strictEqual(await one.sb.step({ name: 'logs', skill: 'gatherLog' }), null);
});

test('un choix oublié dès que le bot s éloigne ou tarde ; le but grotte ne regarde que les grottes', async () => {
  const b = bench({ hills: [pile('h', 20, 2)], caves: [pile('c', -20, 9, 80)] });
  b.sb.mountainIronPick.MOUNTAIN_MIN_Y = 200;                                            // la grotte du banc est à la même hauteur
  assert.ok(await b.sb.step(HILL));
  const ctx = { ironCave: b.sb.ironCaveForPlanner(), mountainIron: {} };
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, free), true);
  b.sb.bot.entity.position.x += 9;
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, free), false);
  b.sb.bot.entity.position.x -= 9;
  b.wait(31000);
  assert.strictEqual(b.sb.waits(HILL, ctx, CHAIN, free), false);
  const d = bench({ hills: [pile('h', 12, 12)], caves: [pile('petite', 15, 3), pile('grosse', -30, 9)] });
  assert.strictEqual(await d.sb.step(CAVE), null, 'la montagne est passée avant lui : il ne lui renvoie pas la main');
  assert.strictEqual(d.sb.ironCaveForPlanner().key, 'grosse');
});

test('four en route à côté : la grappe à douze blocs se prend en attendant ; plus loin, on choisit', async () => {
  const b = bench({ hills: [pile('a', 12, 4), pile('b', -30, 12)] });
  b.sb._furnaceJob = { count: 6 };
  assert.strictEqual(await b.sb.step(HILL), null);
  assert.strictEqual(b.calls() + b.ev.length, 0);
  assert.strictEqual(b.sb.mountainIronForPlanner().key, 'a');
  b.sb.furnaceJobNear = () => false;
  await b.sb.step(HILL);
  assert.strictEqual(b.sb.mountainIronForPlanner().key, 'b');
});

// 24/12 : 17 corvées sur 48 pendant que la grappe suivante, connue, était à quinze secondes ; 14 fois en grotte, que la corvée ne regardait pas.
test('pendant la cuisson : colline et grotte dans la même balance, trajet calculé, et la meilleure qui laisse le temps de revenir', async () => {
  const slope = (x, y) => (y < (x >= -3 ? 80 : Math.max(64, 83 + x)) ? STONE : FREE);
  const oven = { pos: { x: 1, y: 80, z: 1 }, count: 9 };
  const ask = async (o, left = 50, hold = false) => { const b = bench({ cell: slope, ...o }); b.sb._furnaceJob = oven; b.trip = await b.sb.side(1e6 + 1000 * left, hold); return b; };
  const cave = await ask({ caves: [pile('c', -16, 3, 67)] });
  assert.deepStrictEqual([cave.trip.site.kind, cave.trip.site.key], ['cave', 'c']);
  const e = cave.ev[0];
  assert.deepStrictEqual([e.type, e.go, e.kind, e.ores, e.why, e.hold, e.left_s], ['furnace_side', true, 'cave', 3, null, false, 50]);
  assert.ok(e.est_s > 0 && e.est_s < 25 && e.back_s > 0, JSON.stringify(e));
  assert.strictEqual((await ask({ hills: [pile('h', 15, 1)] })).trip.site.key, 'h', 'un minerai isolé, tout près');
  // La plus grosse d'abord ; refusée, une autre est regardée.
  const two = [pile('grosse', 34, 12), pile('petite', 9, 3)];
  assert.strictEqual((await ask({ hills: two }, 70)).trip.site.key, 'grosse');
  const short = await ask({ hills: two }, 17, true);
  assert.deepStrictEqual([short.trip.site.key, short.calls(), short.ev[0].hold], ['petite', 2, true], 'des lingots attendus : il ne part pas si loin');
  assert.strictEqual((await ask({ hills: two, home: { x: 1, y: 80, z: 1 } }, 17.5, true)).trip.site.key, 'grosse', 'la maison est au four : cinq secondes de retour');
  // Rien : trop loin, plus le temps, ou la nuit dans sa poche.
  const none = await ask({ hills: [pile('loin', 60, 12)] });
  assert.deepStrictEqual([none.trip, none.calls(), none.ev[0].why], [null, 0, 'none']);
  const late = await ask({ hills: [pile('grosse', 34, 12)] }, 8);
  assert.deepStrictEqual([late.trip, late.ev[0].go, late.ev[0].why], [null, false, 'back']);
  assert.deepStrictEqual([(await ask({ hills: two, night: true })).trip, (await ask({ hills: two, night: true })).calls()], [null, 0]);
});

test('câblage : le choix se fait au moment de partir, les deux classements le suivent, les deux sorties le consomment', () => {
  const run = fnSrc('runSkillWithTelemetry');
  assert.ok(run.indexOf('await ironChoiceStep(g)') > run.indexOf('await forgeFrontier(g)'), 'après la forge, là où il est vraiment');
  assert.ok(run.indexOf('await ironChoiceStep(g)') < run.indexOf('runGoalSkill(g, _gen)'));
  assert.match(fnSrc('ironCaveCtx'), /ironShortlist\('cave', cave,/);
  assert.match(fnSrc('mountainIronForPlanner'), /ironShortlist\('hill', target, all\)/);
  for (const f of ['runCaveIron', 'runMountainIron']) assert.match(fnSrc(f), /ironPickTaken\(\)/);
  assert.match(SRC, /const skip = \(g, ctx\) => held\(g, ctx\) \|\| \(typeof hillWaits === 'function' && hillWaits\(g, ctx, chain, held\)\);/);
});

test('le choix voit le monde du trajet : l endroit qui en a arrêté deux, et là où le serveur refuse de poser', async () => {
  const b = bench({ hills: [pile('h', 20, 3)], caves: [pile('c', -20, 9, 64)] });
  b.sb.bot._mcaNoPlace = (x) => x === 7;
  for (let i = 0; i < 2; i++) b.sb._routeSnags.note({ x: 5.5, y: 80, z: 0.5 }, 'Stalled', 1e6);
  await b.sb.step(HILL);
  const [cell, , , o] = b.last();
  assert.notStrictEqual(cell(5, 80, 0), FREE);
  assert.strictEqual(cell(4, 80, 0), FREE);
  assert.deepStrictEqual([o.noPut(7, 80, 0), o.noPut(8, 80, 0)], [true, false]);
});
