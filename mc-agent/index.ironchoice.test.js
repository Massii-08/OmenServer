'use strict';
// CÂBLAGE du choix de la grappe (23/12, ironWorth.js + oreRoute.js) : montagne et grotte comparées en secondes, juste avant de partir.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { routeToOre, routeSnags, kindOf } = require('./oreRoute');
const { shortlist, settle, lateOres } = require('./ironWorth');
const { looseIron } = require('./looseIron');
const { sideTrip, sideLate, SIDE_FAR } = require('./furnaceJob');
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
  const ev = []; let t = 1e6; let calls = 0; let last = null; const eyes = {}; const did = [];
  const sb = {
    Date: { now: () => t }, Math, Number, console, setImmediate, shortlist, settle, lateOres, sideTrip, sideLate, SIDE_FAR, shieldOnArm: () => false, furnaceHome: () => home, _furnaceJob: null, furnaceJobNear: () => true,
    bot: { entity: { position: { x: 0.5, y: 80, z: 0.5 } }, inventory: { items: () => [{ name: 'cobblestone', count: 20 }] }, entities: {}, health: 20, on: (n, f) => { eyes[n] = f; } },
    SCAFFOLD: ['cobblestone'], CAVE_ROUTE_BOX: { r: 80, down: 96, up: 24 }, mountainIronPick: { MOUNTAIN_MIN_Y: 65, MOUNTAIN_MIN_HP: 10, MOUNTAIN_NIGHT_MAX_DIST: 24, MOUNTAIN_NIGHT_MAX_CLIMB: 3 },
    looseIron, caveIronPick: { isIronOre: (n) => /iron_ore$/.test(n) }, isInWater: () => false, isNight: () => night, _wornArmor: () => new Set(), nestAt: () => null, raw: 0,
    runCaveIron: null, runMountainIron: null, handBusy: () => null, bmNeighborsHaveLava: () => false, _caveDown: 'reste', _caveRouteTo: async (ores) => { did.push(['route', ores.length]); Object.assign(sb.bot.entity.position, { x: ores[0].x + 1.5, y: ores[0].y, z: ores[0].z + 0.5 }); return true; },
    collectDrops: async (b, cells) => { did.push(['ramasse', cells.length]); sb.raw += 8; },
    routeToOre: (...a) => { calls++; last = a; return routeToOre(...a); }, _routeCell: () => cell, _routeSnags: routeSnags(), ironShortNow: () => short,
    nightUndergroundNow: () => night, nightLockdownNow: () => night, nightTuckedNow: () => false,
    swallow: (c, e) => { throw e; }, emit: (e) => ev.push(e), _ironCaveCache: null, _mountainCache: null,
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\nconst _rawIron = () => raw;\n" + BLOCK + '\nthis.step = ironChoiceStep; this.waits = hillWaits; this.short = ironShortlist; this.taken = ironPickTaken; this.side = sideIron; this.watch = watchLooseIron; this.loose = runLooseIron; this.waiting = () => _routeWait;', sb);
  sb.mountainIronForPlanner = () => (hills.length ? sb.short('hill', hills[0], hills) : null);
  sb.ironCaveForPlanner = () => (caves.length ? sb.short('cave', caves[0], caves) : null);
  sb.watch();
  /** Le fer cassé à `x`, ses objets tombés, puis le bot parti (ils sortent de sa vue). */
  const left = (x, n, y = 80) => {
    const me = sb.bot.entity.position; const was = { ...me }; Object.assign(me, { x: x + 1.5, y, z: 0.5 });
    const list = Array.from({ length: n }, (_, i) => ({ id: 100 * x + i, position: { x: x + 0.5, y, z: 0.5 + i % 2 }, getDroppedItem: () => ({ name: 'raw_iron', count: 1 }) }));
    for (const e of list) { eyes.blockUpdate({ name: 'iron_ore' }, { name: 'air', position: { x, y, z: Math.floor(e.position.z) } }); sb.bot.entities[e.id] = e; eyes.itemDrop(e); }
    Object.assign(me, was);
    for (const e of list) { eyes.entityGone(e); delete sb.bot.entities[e.id]; }
  };
  return { sb, ev, did, eyes, left, calls: () => calls, last: () => last, wait: (ms) => { t += ms; } };
}

test('pendant le calcul qu il attend, le ramassage au passage lâche son but ; une fuite garde le sien ; ce que le calcul a pris est dans la trace', async () => {
  for (const [whose, stops] of [['pickup', 1], ['escape', 0]]) {
    const b = bench({ hills: [pile('petite', 15, 3), pile('grosse', -30, 12)] });
    const mine = { pickup: true }; const seen = []; let stopped = 0;
    b.sb._oreGrabBusy = true; b.sb._oreGrabGoal = mine;
    b.sb.bot.targetDigBlock = { name: 'coal_ore' }; b.sb.bot.pathfinder = { goal: whose === 'pickup' ? mine : { flee: true } };
    b.sb.stopMotion = () => { stopped++; assert.ok(!b.sb.bot.targetDigBlock, 'il finit d abord son coup de pioche'); b.sb.bot.pathfinder.goal = null; };
    b.sb.sleep = async (ms) => { b.wait(ms); if (b.sb.Date.now() >= 1e6 + 300) b.sb.bot.targetDigBlock = null; };
    const route = b.sb.routeToOre; b.sb.routeToOre = (...a) => { seen.push(b.sb.waiting()); return route(...a); };
    assert.strictEqual(await b.sb.step(HILL), null);
    assert.deepStrictEqual([stopped, seen, b.sb.waiting()], [stops, [1], 0], whose);
    assert.ok(Number.isFinite(b.ev[0].own_ms) && Number.isFinite(b.ev[0].worst_ms), JSON.stringify(b.ev[0]));
  }
});

test('un calcul qui échoue ne laisse pas le ramassage au passage bloqué', async () => {
  const b = bench({ hills: [pile('petite', 15, 3), pile('grosse', -30, 12)] });
  b.sb.swallow = () => {}; b.sb.routeToOre = async () => { throw new Error('monde déchargé'); };
  await b.sb.step(HILL);
  assert.strictEqual(b.sb.waiting(), 0);
});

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

// 24/12, douze parties : 24 s debout devant le premier lot, 29 fois, puis la même grappe. La règle est dans furnaceJob.sideTrip.
test('première pièce : il part quand même s il revient à peine trop tard ; blessé, ou en grotte sans bouclier, il reste', async () => {
  const oven = { pos: { x: 1, y: 80, z: 1 }, count: 9 };
  const ask = async (o, left, hold, { hp = 20, shield = false } = {}) => {
    const b = bench({ home: { x: 1, y: 80, z: 1 }, ...o }); b.sb._furnaceJob = oven; b.sb.bot.health = hp; b.sb.shieldOnArm = () => shield;
    b.trip = await b.sb.side(1e6 + 1000 * left, hold); return b;
  };
  const hills = [pile('h', 34, 9)];
  const cell = (x, y) => (y < 80 || (x >= 8 && x < 12 && y < 100) ? STONE : FREE);          // quatre blocs de roche à percer : 13 s
  const strict = await ask({ hills, cell }, 20, 'last');
  assert.deepStrictEqual([strict.trip, strict.ev[0].why, strict.ev[0].hold, strict.ev[0].late_s], [null, 'late', true, 4], 'le lot qui finit l armure : comme avant');
  const first = await ask({ hills, cell }, 20, 'first');
  const e = first.ev[0];
  assert.deepStrictEqual([e.go, e.hold, e.est_s, e.back_s, e.late_s, e.guess], [true, true, 13, 5, 16, undefined], 'neuf fers, seize secondes de retard');
  assert.ok(first.trip.until > 13 + 18 + 7 && first.trip.rush, 'la grappe entière, tout de suite');
  const hurt = await ask({ hills, cell }, 20, 'first', { hp: 13 });
  assert.deepStrictEqual([hurt.trip, hurt.ev[0].why], [null, 'late'], 'treize points de vie');
  const caves = [pile('c', 34, 4)];
  assert.strictEqual((await ask({ caves, cell }, 20, 'first')).trip, null, 'une grotte, sans bouclier');
  assert.strictEqual((await ask({ caves, cell }, 20, 'first', { shield: true })).trip.site.key, 'c');
  // Aucun trajet calculé : une colline tout près se compte au plus large ; une grotte, jamais.
  const wall = (x, y, z) => (x === 0 && z === 0 && y >= 80 ? FREE : kindOf(null));
  const near = [pile('h', 20, 4)];
  const blind = await ask({ hills: near, cell: wall }, 60, 'first');
  assert.deepStrictEqual([blind.trip.site.key, blind.ev[0].go, blind.ev[0].guess], ['h', true, true]);
  assert.ok(blind.ev[0].est_s >= 50 && blind.trip.est >= 50, 'le trajet deviné sert aussi à la suite');
  assert.strictEqual((await ask({ hills: near, cell: wall }, 20, 'first')).ev[0].why, 'late');
  assert.strictEqual((await ask({ caves: [pile('c', 20, 4)], cell: wall }, 60, 'first', { shield: true })).ev[0].why, 'no_route');
});

// 24/12, dixv1/NethBot1 : huit fers cassés, rappelé au four avant de les ramasser ; à 5,76 il part en miner dix autres à 33 blocs.
test('huit fers restés au sol : la grappe la moins chère ; il y va dans le but même, les ramasse, et ne les voit plus', async () => {
  const b = bench({ hills: [pile('h', -30, 10)] });
  b.left(24, 8);
  const r = await b.sb.step(HILL);
  assert.deepStrictEqual([r.loose.kind, r.loose.count, b.ev[0].kind, b.ev[0].ores, b.ev[0].same, b.ev[0].was.ores], ['drop', 8, 'drop', 8, false, 10]);
  assert.ok(b.ev[0].est_s > 0);
  assert.strictEqual(b.sb.waits(HILL, { ironCave: null }, CHAIN, free), false, 'le but garde la main');
  const tok = { cancelled: false };
  assert.deepStrictEqual({ ...(await b.sb.loose({ target: r.loose, tok })) }, { ok: true, got: 8 });
  assert.deepStrictEqual([b.did.map((d) => d[0]), b.sb._caveDown], [['route', 'ramasse'], null]);
  const { type, n, got, why } = b.ev[1];
  assert.deepStrictEqual([type, n, got, why], ['iron_loose', 8, 8, null]);
  for (let i = 0; i < 8; i++) b.eyes.playerCollect(null, { id: 2400 + i });
  Object.assign(b.sb.bot.entity.position, { x: 0.5, y: 80, z: 0.5 });
  assert.strictEqual(await b.sb.step(HILL), null, 'une seule grappe reste');
});

test('fer au sol : plus rien en vue, il y va avant de descendre s il vaut le trajet ; un seul fer au loin, ou rien qui manque : non', async () => {
  const descend = CHAIN[2];
  const b = bench(); b.left(24, 8);
  assert.strictEqual((await b.sb.step(descend)).loose.count, 8);
  assert.strictEqual(await b.sb.step({ name: 'logs', skill: 'gatherLog' }), null);
  const one = bench(); one.left(65, 1);
  assert.strictEqual(await one.sb.step(descend), null);
  const full = bench({ short: 0 }); full.left(24, 8);
  assert.deepStrictEqual([await full.sb.step(descend), full.calls()], [null, 0]);
  const hurt = bench(); hurt.left(24, 8); hurt.sb.bot.health = 7;
  assert.deepStrictEqual([await hurt.sb.step(descend), hurt.calls()], [null, 0]);
  const dark = bench(); dark.left(24, 8); dark.sb.isNight = () => true;
  assert.strictEqual(await dark.sb.step(descend), null, 'nu, de nuit, en surface');
  const wall = bench({ cell: (x, y, z) => (x === 0 && z === 0 && y >= 80 ? FREE : kindOf(null)) }); wall.left(24, 8);
  assert.strictEqual(await wall.sb.step(descend), null, 'aucun trajet : on n y va pas deviné');
  assert.strictEqual(await bench().sb.step(descend), null);
});

test('fer au sol : jamais deviné, une montagne prend sa place ; deux passages pour rien et c est oublié ; coupé en route n est pas un passage', async () => {
  const wall = bench({ hills: [pile('a', -20, 3), pile('b', -30, 9)], cell: (x, y, z) => (x === 0 && z === 0 && y >= 80 ? FREE : kindOf(null)) }); wall.left(24, 12);
  assert.strictEqual(await wall.sb.step(HILL), null);
  assert.deepStrictEqual([wall.ev[0].kind, wall.ev[0].est_s], ['hill', null]);
  const b = bench(); b.left(24, 8); b.sb.collectDrops = async () => 0;
  const go = async (tok = { cancelled: false }) => { const r = await b.sb.step(CHAIN[2]); if (r) await b.sb.loose({ target: r.loose, tok }); Object.assign(b.sb.bot.entity.position, { x: 0.5, y: 80, z: 0.5 }); return !!r; };
  const route = b.sb._caveRouteTo;
  b.sb._caveRouteTo = async (o, tok, errs) => { errs.push({ name: 'GoalChanged' }); return false; };
  assert.deepStrictEqual([await go(), await go(), await go()], [true, true, true]);
  assert.strictEqual(b.ev[0].why, 'GoalChanged');
  b.sb._caveRouteTo = route; b.wait(45000);                              // trois coupures de suite : il l'a laissé quarante-cinq secondes
  assert.deepStrictEqual([await go(), await go(), await go()], [true, true, false]);
  const near = bench(); near.left(3, 1); near.sb.collectDrops = async () => 0;
  Object.assign(near.sb.bot.entities, { 300: { id: 300, position: { x: 3.5, y: 80, z: 0.5 }, getDroppedItem: () => ({ name: 'raw_iron', count: 1 }) } });
  near.eyes.blockUpdate({ name: 'iron_ore' }, { name: 'air', position: { x: 3, y: 80, z: 0 } }); near.eyes.itemDrop(near.sb.bot.entities[300]);
  const r = await near.sb.step(CHAIN[2]);
  await near.sb.loose({ target: r.loose, tok: { cancelled: false } });
  assert.deepStrictEqual([near.did.length, await near.sb.step(CHAIN[2])], [0, null], 'à ses pieds et raté une fois de plus : il s en va');
});

// 24/12, siteC11/NethBot3 : dix-sept départs vers les deux mêmes fers, chacun coupé en 1,4 s par la fuite du même creeper, qui le ramène d'où il vient : 99 s.
test('la même fuite coupe trois fois le trajet vers le tas : il part à la grappe d à côté ; quarante-cinq secondes après, le tas est de nouveau là', async () => {
  for (const [name, x] of [['GoalChanged', 5.5], ['PathStopped', 5.5], ['GoalChanged', -4.5]]) {                 // il avance, ou il fait d'abord le tour
    const b = bench({ hills: [pile('h', -30, 10)] }); b.left(24, 8); const me = b.sb.bot.entity.position;
    b.sb._caveRouteTo = async (o, tok, errs) => { me.x = x; errs.push({ name }); return false; };
    const go = async () => { const r = await b.sb.step(HILL); b.sb.taken(); if (r) { await b.sb.loose({ target: r.loose, tok: { cancelled: false } }); me.x = 0.5; } return !!r; };
    assert.deepStrictEqual([await go(), await go(), await go(), await go()], [true, true, true, false], name + ' ' + x);
    const cut = b.ev.filter((e) => e.type === 'iron_loose').pop();
    assert.deepStrictEqual([cut.why, cut.dist, cut.end], [name, 24, Math.round(24.5 - x)], 'la trace dit d où il part et où il est coupé');
    b.wait(44000); assert.strictEqual(await go(), false);
    b.wait(1000); assert.strictEqual(await go(), true);
  }
});

test('un ordre du joueur ou une mort en route ne compte pas contre le tas', async () => {
  const b = bench(); b.left(24, 8);
  b.sb._caveRouteTo = async (o, tok, errs) => { tok.cancelled = true; errs.push({ name: 'GoalChanged' }); return false; };
  for (let i = 0; i < 5; i++) {
    const r = await b.sb.step(CHAIN[2]);
    assert.ok(r, 'toujours là, essai ' + i);
    assert.deepStrictEqual({ ...(await b.sb.loose({ target: r.loose, tok: { cancelled: false } })) }, { ok: false, reason: 'cancelled' });
  }
});

test('pendant la cuisson aussi : le tas à dix-sept secondes passe devant la grappe, et c est ce geste-là qui part', async () => {
  const b = bench({ hills: [pile('h', -30, 9)] }); b.left(24, 8);
  b.sb._furnaceJob = { pos: { x: 1, y: 80, z: 1 }, count: 9 };
  const trip = await b.sb.side(1e6 + 40000, true);
  assert.deepStrictEqual([trip.site.kind, b.ev[0].type, b.ev[0].kind, b.ev[0].go], ['drop', 'furnace_side', 'drop', true]);
  let ran = null; let leave = null; const pick = b.sb.collectDrops;
  b.sb.collectDrops = (x, cells, fam, o) => { leave = o.leave; return pick(x, cells); };
  b.sb.boundedTask = async (fn, ms) => { ran = ms; return fn({ cancelled: false }); }; b.sb._sideTrip = false;
  const r = await vm.runInContext('runSideIron', b.sb)(trip, 1e6, null);
  assert.deepStrictEqual([{ ...r }, ran > 5000, b.did.map((d) => d[0])], [{ ok: true, got: 8 }, true, ['route', 'ramasse']]);
  assert.strictEqual(leave, 1e6 + 1000 * trip.until, 'l heure de repartir va jusqu au ramassage');
});

test('le minerai ouvert par un autre, plus près que lui, n est pas le sien', async () => {
  const b = bench(); const at = { x: 24, y: 80, z: 0 };
  Object.assign(b.sb.bot.entity.position, { x: 27.5, y: 80, z: 0.5 });
  b.sb.bot.entities.mate = { id: 7, type: 'player', position: { x: 25.5, y: 80, z: 0.5 } };
  const e = { id: 1, position: { x: 24.5, y: 80, z: 0.5 }, getDroppedItem: () => ({ name: 'raw_iron', count: 1 }) };
  b.eyes.blockUpdate({ name: 'iron_ore' }, { name: 'air', position: at }); b.sb.bot.entities[1] = e; b.eyes.itemDrop(e);
  Object.assign(b.sb.bot.entity.position, { x: 0.5, y: 80, z: 0.5 }); b.eyes.entityGone(e);
  assert.strictEqual(await b.sb.step(CHAIN[2]), null);
});

test('câblage : le choix se fait au moment de partir, les deux classements le suivent, les deux sorties le consomment', () => {
  const run = fnSrc('runSkillWithTelemetry');
  assert.match(run, /if \(_iron && !_iron\.loose\) return _iron;/);
  assert.match(run, /_iron \? runLooseIron\(\{ target: _iron\.loose, tok: taskToken \}\) : runGoalSkill\(g, _gen\)/);
  assert.match(SRC, /^    watchLooseIron\(\);/m);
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
