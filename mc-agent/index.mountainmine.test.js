'use strict';
// CÂBLAGE du chantier de fer de montagne (23/12) : le VRAI texte de index.js dans un bac à sable strict.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const G = require('./goals');
const grab = (re, l) => { const m = SRC.match(re); assert.ok(m, l + ' introuvable'); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);

function V(x, y, z) { return { x, y, z, distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z); } }; }
function sandbox(o = {}) {
  const ores = new Set((o.ores || [[3, 70, 0], [3, 71, 0], [3, 72, 0], [30, 80, 0]]).map((q) => q.join(',')));
  const items = [{ name: 'stone_pickaxe', count: 1 }].concat(o.items || []);
  const add = (n, k) => { const i = items.find((x) => x.name === n); if (i) i.count += k; else items.push({ name: n, count: k }); };
  const sb = {
    events: [], notes: [], goals: [], items, ores, t: 1e12, forced: 0,
    emit(e) { sb.events.push(e); }, swallow(c, e) { throw e; },
    Math, Number, Object, Array, Set, Map, String, Promise, Error, JSON, setInterval, clearInterval,
    Date: { now: () => sb.t }, sleep: async (ms) => { sb.t += ms; },
    vec3Lib: V, taskToken: { cancelled: false }, _tpCount: 0, _teamClaims: null, _caveTripBusy: false, _mountainBusy: false, _furnaceJob: null, furnaceJobNear: () => true,
    _mountainCache: {}, mountainIronPick: require('./mountainIron'), caveIronPick: require('./caveIron'),
    mountainMine: require('./skills/mountainMine').mountainMine, armorNeed: require('./goals').armorNeed, buildCtxInv: require('./goals').buildCtxInv,
    ironWanted: G.ironWanted, shieldOnArm: () => o.shield !== false,
    helpIronLeft: G.helpIronLeft, world: { objective: { type: o.aid === undefined ? 'iron_armor' : 'iron_help' } }, ironAidNow: () => (typeof o.aid === 'function' ? o.aid(sb) : o.aid),
    ironAidPure: require('./ironAid'), presence: { list: () => { sb.reads = (sb.reads || 0) + 1; return o.mates || []; } },
    PASSIVE_FOOD_MOBS: require('./survival').PASSIVE_FOOD_MOBS, caveApproachBudgetMs: require('./skills/caveHunt').approachBudgetMs,
    caveTravelVerdict: () => (sb.verdict || false), _wornArmor: () => new Set(o.worn || []), _caveInvTier: () => 2,
    mountainIronForPlanner: () => ({ key: 'k', x: 4, y: 70, z: 0, count: ores.size, dist: 4, visible: ores.size, ores: [...ores].map((k) => { const [x, y, z] = k.split(',').map(Number); return { x, y, z }; }) }),
    _mountainNoteTried: (k, w) => sb.notes.push(w), descentSurvivalTick: async () => {}, branchSurvivalTick: async () => { throw new Error('de nuit seulement'); },
    tossJunkBehind: async () => {}, isInWater: () => false, escapeWater: async () => {}, stopMotion() {}, _caveSettle: async () => true,
    ground: 0, picks: [], handBusy: () => null, _oreGrabBusy: false, digFits: require('./skills/veinMine').digFits,
    collectDrops: async (b, cells, fam, op) => { sb.picks.push({ cells: cells.length, fam }); while (sb.ground && !op.token.cancelled && !op.stop()) { sb.ground--; add('raw_iron', 1); sb.t += 400; } },
    floodFillVein: async () => 0, _diamondFaceVisible: () => true, bmNeighborsHaveLava: () => null, bestToolFor: () => items[0],
    withSearchRadius: require('./movement').withSearchRadius, ROUTE_SEARCH_RADIUS: require('./movement').ROUTE_SEARCH_RADIUS, creeperZoneNow: () => null,
    Movements: function () {}, withTempMovements: async (b, M, t, fn) => { (sb.moves = sb.moves || []).push(t); return fn(); },
    withTimeout: (p) => Promise.resolve(p).catch(() => ({ ok: false })),
    pfGoals: { GoalNear: function (x, y, z) { Object.assign(this, { x, y, z }); } },
    routeToOre: async (cell, from, ore, q) => { sb.routed = q.blocks; return o.route ? o.route(ore) : null; }, _routeCell: () => null, SCAFFOLD: ['cobblestone'],
    routeGoal: (Goal, r) => Object.assign({ route: true }, r.path[r.path.length - 1]), routeMoves: (r, moves) => ({ held: r.opens, over: moves }), routeSnags: require('./oreRoute').routeSnags, refusedSteps: require('./oreRoute').refusedSteps,
    _caveLegsTo: async (t) => { sb.legs = (sb.legs || 0) + 1; sb.bot.entity.position = V(t.x - 3, t.y, t.z); return true; },
    bot: {
      username: 'NethBot1', _mcaMoves: { tag: 'du moment' },
      time: { timeOfDay: o.tod == null ? 3000 : o.tod }, entity: { position: V(0, 70, 0) }, entities: {}, heldItem: null,
      inventory: { items: () => items, emptySlotCount: () => 20 },
      pvp: { target: o.prey ? { name: o.prey } : null, forceStop() { sb.forced++; } },
      equip: async (it) => { sb.bot.heldItem = it; }, stopDigging() {},
      registry: { blocksByName: { iron_ore: { id: 1 }, deepslate_iron_ore: { id: 2 } } },
      findBlocks: () => [...ores].map((k) => { const [x, y, z] = k.split(',').map(Number); return V(x, y, z); }),
      blockAt: (q) => ({ name: ores.has([q.x, q.y, q.z].join(',')) ? 'iron_ore' : 'air', position: q }),
      dig: async (b) => { sb.t += 1500; ores.delete([b.position.x, b.position.y, b.position.z].join(',')); if (o.fall) sb.ground++; else add('raw_iron', 1); if (sb.onDig) sb.onDig(); },
      pathfinder: { goal: null, setGoal(g) { this.goal = g; }, goto: async (g) => { sb.goals.push(g); sb.t += 3000; if (o.noPath && sb.goals.length <= o.noPath) throw Object.assign(new Error('Took to long to decide path to goal!'), { name: 'Timeout' }); sb.bot.entity.position = V(g.x - 2, g.y, g.z); } },
    },
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [grab(/^const _rawIron = .+$/m, '_rawIron'), grab(/^let _mountainIron0 = .+$/m, '_mountainIron0'),
    grab(/^let _teamIron = .+$/m, '_teamIron'), grab(/^let _mountainExtra = .+$/m, '_mountainExtra'), grab(/^const MOUNTAIN_ROUTE_MIN = .+$/m, 'MOUNTAIN_ROUTE_MIN'),
    grab(/^const ROUTE_STALL_MS = .+$/m, 'ROUTE_STALL_MS'), grab(/^let _routeBusy = .+$/m, '_routeBusy'), grab(/^const _routeSnags = .+$/m, '_routeSnags'),
    ...['teamIronNow', 'mountainExtraOk', 'helpIronLeftNow', 'ironWantedNow', 'ironShortNow', '_mountainStopNow', '_mountainGo', '_mountainReach', '_ironAtHand', '_routePlan', '_routeRadius', '_routeMissed', '_mountainRoute', '_mountainGoto', '_mountainPickup', '_mountainDig', 'skillExpiredGain', 'runMountainIron'].map(fnSrc),
    'this.busy = () => _routeBusy; this.go = runMountainIron; this.gain = skillExpiredGain; this.short = ironShortNow;'].join('\n'), sb);
  return sb;
}
const done = (sb) => sb.events.find((e) => e.type === 'mountain_iron' && e.phase === 'done');

test('trois minerais cassés d un seul arrêt, le quatrième au trajet suivant ; la poursuite d une bête est lâchée', async () => {
  const sb = sandbox({ prey: 'rabbit' });
  const r = await sb.go();
  assert.deepStrictEqual([r.ok, r.iron_got], [true, 4]);
  assert.strictEqual(sb.goals.length, 1, 'le 1er groupe est à portée de bras, un seul trajet');
  assert.strictEqual(sb.forced, 1);
  const e = done(sb);
  assert.deepStrictEqual([e.outcome, e.reached, e.gone, e.iron_got, e.left], ['done', 2, 0, 4, 0]);
  assert.deepStrictEqual(sb.notes, ['done']);
  assert.strictEqual(sb._mountainBusy, false);
});

test('A* à bout de temps vers un filon lointain → jambes de 8 blocs, puis minage', async () => {
  const sb = sandbox({ ores: [[30, 80, 0]], noPath: 1 });
  assert.strictEqual((await sb.go()).ok, true);
  assert.strictEqual(sb.legs, 1);
});

test('le compte y est → arrêt, filon gardé pour plus tard, but réussi', async () => {
  const sb = sandbox({ items: [{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_ingot', count: 3 }], worn: ['iron_helmet', 'iron_leggings', 'iron_chestplate'] });
  const r = await sb.go();                                     // bottes : 4 fers, 3 en poche
  assert.deepStrictEqual([r.ok, r.iron_got, done(sb).outcome], [true, 1, 'enough']);
  assert.deepStrictEqual(sb.notes, []);
});

// 14 chantiers « enough » sur 32 rendaient moins de fer que cassé (carteD1/NethBot2 : 11 cassés, 3 en poche).
test('le compte est atteint pendant le ramassage → tout ce qui est tombé finit quand même en poche', async () => {
  const sb = sandbox({ fall: true, items: [{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_ingot', count: 3 }], worn: ['iron_helmet', 'iron_leggings', 'iron_chestplate'], ores: [[3, 70, 0], [3, 71, 0], [3, 72, 0]] });
  const r = await sb.go();                                     // bottes : 4 fers, 3 en poche
  assert.deepStrictEqual([r.ok, r.iron_got, sb.ground], [true, 3, 0]);
  assert.deepStrictEqual(sb.picks, [{ cells: 3, fam: 'iron' }]);
});

test('le soir : avec du fer → ok ; les mains vides → ni échec ni succès', async () => {
  const a = sandbox({ tod: 11000 });
  a.onDig = () => { a.bot.time.timeOfDay = 12100; };
  assert.deepStrictEqual([(await a.go()).ok, done(a).outcome], [true, 'dusk']);
  const b = sandbox({ tod: 12100 });
  const r = await b.go();
  assert.strictEqual(r.held, 'dusk');
  assert.ok(!('ok' in r));
});

test('la grappe prise pendant une cuisson : arrêtée au compte de l équipe, et le soir comme les autres', async () => {
  const target = { key: 'k', x: 3, y: 70, z: 0, count: 5, ores: VEIN(5).map(([x, y, z]) => ({ material: 'iron_ore', x, y, z })) };
  const go = async (o, more) => { const sb = sandbox({ ores: VEIN(5), ...o }); Object.assign(sb, more); const r = await sb.go({ target, tok: { cancelled: false }, deadline: sb.Date.now() + 90000 }); return [r.iron_got || 0, done(sb).outcome]; };
  assert.deepStrictEqual(await go({}), [5, 'done']);
  assert.deepStrictEqual(await go({ tod: 12100 }), [0, 'dusk']);
  assert.deepStrictEqual(await go({ items: [{ name: 'iron_pickaxe', count: 1 }], worn: FULL4 }), [0, 'enough']);
});

// 24/12 (carteB23/NethBot1 : 81 s de trajet devant 20 minerais, pioche en bois) : la colline n'y est pour rien, on y reviendra.
test('pioche en pierre cassée, rien pour en refaire : no_pick tout de suite, et la grappe n est pas mise de côté', async () => {
  for (const [breaksAt, iron] of [[0, 0], [2, 2]]) {
    const sb = sandbox();
    const asked = [];
    let tier = breaksAt ? 2 : 0, dug = 0;
    sb._caveInvTier = () => tier;
    sb.rebuildPickHere = async (...a) => { asked.push(a); return false; };
    sb.onDig = () => { if (++dug === breaksAt) { tier = 0; sb.items[0].name = 'wooden_pickaxe'; } };
    const r = await sb.go();
    assert.deepStrictEqual([done(sb).outcome, done(sb).iron_got, r.ok, r.reason], ['no_pick', iron, iron > 0, iron ? undefined : 'no_pick']);
    assert.deepStrictEqual(sb.notes, [], 'on peut y revenir');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(asked.at(-1))), ['mountain', { ore: true }]);
  }
});

// 24/12 (carteD18/NethBot3 4,31 ; dixv10/NethBot3 4,19) : trois fers de plus pour une pioche que l'armure n'attend pas, 35 à 77 s de colline.
test('le compte : l armure et le lingot du bouclier, pas la pioche en fer', async () => {
  const at = async (o) => { const sb = sandbox({ worn: ['iron_helmet', 'iron_leggings', 'iron_chestplate'], items: [{ name: 'raw_iron', count: 2 }], ores: VEIN(8), ...o });
    return [sb.short(), (await sb.go()).iron_got, done(sb).outcome]; };
  assert.deepStrictEqual(await at({}), [2, 2, 'enough'], 'bottes : quatre fers');
  assert.deepStrictEqual(await at({ shield: false }), [3, 3, 'enough'], 'et un pour le bouclier');
  assert.deepStrictEqual(await at({ shield: false, ores: VEIN(2).concat([[30, 80, 0]]) }), [3, 2, 'enough'], 'mais on ne va pas le chercher');
});

test('il ne lui manque pas ce qu un aidant lui apporte', () => {
  const sb = sandbox({ items: [{ name: 'iron_pickaxe', count: 1 }], worn: ['iron_helmet', 'iron_leggings', 'iron_chestplate'] });
  assert.strictEqual(sb.short(), 4);
  sb.incomingLeave = () => ['iron_boots'];
  assert.strictEqual(sb.short(), 0);
});

test('expiration avec du fer gagné → succès ; sans fer, ou pour un autre but → inchangé', async () => {
  const sb = sandbox();
  await sb.go();
  const late = { ok: false, reason: 'timeout' };
  assert.strictEqual(sb.gain({ skill: 'mountainIron' }, late).ok, true);
  assert.strictEqual(sb.gain({ skill: 'branchMine' }, late), late);
  sb.items.splice(1);
  assert.strictEqual(sb.gain({ skill: 'mountainIron' }, late), late);
});

test('un seul maître : ni chasse ni marche opportuniste pendant un minage ou un escalier', () => {
  for (const n of ['branchSurvivalTick', 'descentSurvivalTick']) assert.match(fnSrc(n), /survivalTick\(bot, \{[^}]*hunt: false/);
  assert.match(SRC, /rareHunt: _diamondHuntBusy \|\| _mountainBusy,/);
  assert.match(SRC, /r = skillExpiredGain\(g, r\);/);
  assert.match(SRC, /^let _mountainBusy = false;/m);
});

// ─── LE DONNEUR (23/12) : 6 parties sur 9, `enough` à 3 fers (sa pioche) puis quatre fois `enough` sans rien miner ───────
const FULL4 = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const PLAN = (o) => Object.assign({ to: 'NethBot2', pieces: ['iron_chestplate'], ingots: 0, need: 8, ready: false, deficit: 8 }, o);
const VEIN = (n) => Array.from({ length: n }, (_, i) => [3 + (i % 3), 70 + Math.floor(i / 3), 0]);
const nextGoal = (sb, aid) => { const g = G.firstUnmet(G.IRON_HELP_CHAIN, { inv: G.buildCtxInv(sb.bot), y: 70, mountainIron: { key: 'k' }, ironAid: aid }); return g && g.name; };

test('carteC7/NethBot1 25,5 : 4 pièces, 3 fers, un plastron à faire → il mine ce qui manque au PLAN, pas à lui', async () => {
  const sb = sandbox({ worn: FULL4, items: [{ name: 'raw_iron', count: 3 }], ores: VEIN(5), aid: PLAN() });
  assert.strictEqual(nextGoal(sb, PLAN()), 'help_mountain');
  const r = await sb.go();
  assert.deepStrictEqual([r.ok, r.iron_got], [true, 5]);
  assert.notStrictEqual(nextGoal(sb, PLAN()), 'help_mountain');
});

test('donneur : quand le chantier dit `enough`, le but est atteint ; tant que le but est ouvert, il mine (tous les plans)', async () => {
  for (const need of [4, 5, 7, 8, 15]) for (const have of [0, 3, 4, 7, 8]) for (const aid of [PLAN({ need }), PLAN({ need: 0, ready: true }), null]) {
    const sb = sandbox({ worn: FULL4, items: have ? [{ name: 'raw_iron', count: have }] : [], ores: VEIN(6), aid });
    const open = nextGoal(sb, aid) === 'help_mountain';
    const r = await sb.go();
    const label = JSON.stringify({ need, have, aid: aid && aid.ready });
    if (open) assert.ok(r.ok && r.iron_got > 0, label); else assert.strictEqual(r.held, 'enough', label);
    if (done(sb).outcome === 'enough') assert.notStrictEqual(nextGoal(sb, aid), 'help_mountain', label);
  }
});

test('donneur : le fer au four, tout près, compte aussi', async () => {
  const sb = sandbox({ worn: FULL4, ores: VEIN(3), aid: PLAN() });
  sb._furnaceJob = { count: 8 };
  assert.strictEqual((await sb.go()).held, 'enough');
  sb.furnaceJobNear = () => false;
  assert.strictEqual((await sb.go()).iron_got, 3);
});

// ─── PRENDRE DE L'AVANCE (23/12) : 11 chantiers arrêtés au compte, au moins 42 minerais laissés, l'équipe incomplète ───────
const MATE = (name, o) => Object.assign({ name, role: 'miner', at: 1e12, armor: 0, missing: FULL4.slice(), iron: 0 }, o);
const NAKED = [MATE('NethBot2'), MATE('NethBot3')];
// ─── LA GRAPPE D'À CÔTÉ PENDANT LA CUISSON (23/12) ────────────────────────────────────────────────────────────────────────
test('fer qui manque au-delà de la poche et du four : le mien, puis celui de l équipe', () => {
  const at = (o, job) => { const sb = sandbox({ mates: NAKED, ...o }); sb._furnaceJob = job || null; return sb.short(); };
  assert.strictEqual(at({ worn: FULL4, aid: PLAN() }), 48);
  assert.strictEqual(at({ worn: FULL4, aid: PLAN(), items: [{ name: 'raw_iron', count: 10 }] }, { count: 8 }), 30);
  assert.strictEqual(at({ worn: FULL4, aid: PLAN(), mates: [MATE('NethBot2', { missing: ['iron_helmet'], iron: 0 })] }, { count: 5 }), 0);
  assert.strictEqual(at({ worn: FULL4.slice(1), mates: [], items: [{ name: 'iron_pickaxe', count: 1 }] }), 5, 'mon casque');
  const paid = [MATE('NethBot2', { missing: ['iron_chestplate'], iron: 8 })];
  assert.strictEqual(at({ worn: FULL4, aid: PLAN({ spare: true }), mates: paid }, { count: 5 }), 3, 'pièce d avance : ce qui manque à la mienne');
});
test('chantier d à côté : cible et échéance données, arrêt au compte de l équipe, jamais mis de côté faute de temps', async () => {
  const target = { key: 'cote', x: 4, y: 70, z: 0, count: 12, dist: 4, ores: VEIN(12).map(([x, y, z]) => ({ x, y, z })) };
  const run = async (o, a = {}) => {
    const sb = sandbox({ worn: FULL4, ores: VEIN(12), aid: PLAN(), ...o });
    sb._furnaceJob = { count: 8 };
    sb.mountainIronForPlanner = () => { throw new Error('la cible est déjà choisie'); };
    const r = await sb.go({ target, tok: { cancelled: false }, deadline: sb.t + 60000, ...a });
    return [r.iron_got || 0, done(sb).outcome, sb.notes.length];
  };
  assert.deepStrictEqual(await run({ mates: NAKED }), [12, 'done', 1], 'le plan est au four, l équipe en attend 40 de plus');
  assert.deepStrictEqual(await run({ mates: [MATE('NethBot2', { missing: ['iron_leggings', 'iron_boots'] })] }), [3, 'enough', 0]);
  assert.deepStrictEqual(await run({ mates: NAKED }, { deadline: 1e12 + 5000 }), [0, 'timeout', 0]);
  assert.deepStrictEqual(await run({ mates: NAKED }, { tok: { cancelled: true } }), [0, 'cancelled', 0]);
});

// Un fer caché, sans place d'où le prendre (veinMine le note) : la sortie bornée finissait « timeout », et la même grappe était reprise à la cuisson suivante.
test('chantier borné, filon sans accès : la grappe est mise de côté ; sans cette note, ou avec du fer pris, elle reste bonne', async () => {
  const run = async (blind, got = 0) => {
    const sb = sandbox({ ores: [[4, 70, 0]], aid: PLAN(), worn: FULL4, mates: NAKED });
    sb._diamondFaceVisible = () => false;
    sb.bot._mcaBlind = [{ x: 4, y: 70, z: 0, t: sb.t - 5000, why: 'unreachable' }];              // d'avant ce chantier : ne compte pas
    sb.floodFillVein = async () => {
      if (blind) sb.bot._mcaBlind = sb.bot._mcaBlind.concat({ x: 4, y: 70, z: 0, t: sb.t, why: 'unreachable' });
      if (got) sb.items.push({ name: 'raw_iron', count: got });
      sb.t += 40000;
      return got;
    };
    await sb.go({ target: { key: 'cote', x: 4, y: 70, z: 0, count: 2, ores: [{ x: 4, y: 70, z: 0 }, { x: 4, y: 71, z: 0 }] }, tok: { cancelled: false }, deadline: sb.t + 30000 });
    return [done(sb).outcome, sb.notes.length];
  };
  assert.deepStrictEqual([await run(true), await run(false), await run(true, 2)], [['timeout', 1], ['timeout', 0], ['timeout', 0]]);
});

// dixv1/NethBot1 5,52 (24/12) : huit fers cassés, l'heure tombe, /home. Et sur 50 parties, 4,2 fers laissés par terre par partie.
test('sortie bornée : il casse ce qu il a le temps de ramasser ; tout est en poche à l heure', async () => {
  const target = { key: 'cote', x: 3, y: 70, z: 0, count: 12, dist: 4, ores: VEIN(12).map(([x, y, z]) => ({ x, y, z })) };
  for (const s of [10, 14, 20, 30]) {
    const sb = sandbox({ worn: FULL4, ores: VEIN(12), aid: PLAN(), mates: NAKED, fall: true });
    const t0 = sb.t;
    const r = await sb.go({ target, tok: { cancelled: false }, deadline: t0 + 1000 * s });
    const e = done(sb);
    assert.deepStrictEqual([e.mined, sb.ground], [r.iron_got, 0], `${s} s : ${e.mined} cassés, ${sb.ground} par terre`);
    assert.ok(e.mined >= 1 && sb.t <= t0 + 1000 * s, `${s} s : fini ${sb.t - t0} ms après`);
  }
});

test('le filon vidé de près connaît l heure lui aussi, et le ramassage (pas de second passage après elle)', async () => {
  for (const near of [true, false]) {
    const seen = [];
    const sb = sandbox({ ores: [[3, 70, 0]], aid: PLAN(), worn: FULL4, mates: NAKED });
    sb._diamondFaceVisible = () => !near;
    sb.floodFillVein = async (b, ore, tok, max, o) => { seen.push(o.deadline); return 0; };
    sb.collectDrops = async (b, cells, fam, o) => { seen.push(o.leave); };
    await sb.go({ target: { key: 'cote', x: 3, y: 70, z: 0, count: 1, ores: [{ x: 3, y: 70, z: 0 }] }, tok: { cancelled: false }, deadline: sb.t + 30000 });
    assert.deepStrictEqual(seen, [1e12 + 30000]);
  }
});

test('jourp1/NethBot1 15,3 : 3 minerais pris sur 15, l équipe incomplète → il finit la grappe sous sa main, un plastron d avance', async () => {
  const me = (o) => Object.assign({ worn: FULL4.filter((p) => p !== 'iron_chestplate'), ores: VEIN(14),
    items: [{ name: 'iron_pickaxe', count: 1 }, { name: 'raw_iron', count: 5 }] }, o);
  const run = async (o) => { const sb = sandbox(me(o)); const r = await sb.go(); return [r.iron_got, done(sb).outcome, sb.events.filter((e) => e.type === 'mountain_extra').length]; };
  assert.deepStrictEqual(await run({ mates: NAKED }), [11, 'enough', 1]);
  assert.deepStrictEqual(await run({ mates: [] }), [3, 'enough', 0]);
  assert.deepStrictEqual(await run({ mates: [MATE('NethBot2', { missing: [] }), MATE('NethBot3', { missing: ['iron_boots'], iron: 4 })] }), [3, 'enough', 0], 'plus rien à trouver');
  assert.deepStrictEqual(await run({ mates: [MATE('NethBot2', { missing: ['iron_boots'], iron: 1 })] }), [6, 'enough', 1], 'il lui manque 3 fers');
  assert.deepStrictEqual(await run({ mates: NAKED, ores: VEIN(3).concat([[30, 80, 0]]) }), [3, 'enough', 0], 'le reste est loin : non');
});

test('donneur : pièce payée, minerai sous la main, équipe nue → 16 fers au plus ; le soir coupe toujours celui qui est nu', async () => {
  const aid = (sb) => PLAN({ need: Math.min(8, Math.max(4, sb.items.reduce((n, i) => n + (i.name === 'raw_iron' ? i.count : 0), 0))) });
  const d = sandbox({ worn: FULL4, items: [{ name: 'raw_iron', count: 3 }], ores: VEIN(24), aid, mates: NAKED });
  assert.strictEqual((await d.go()).iron_got, 13);
  assert.ok(d.reads <= 12, 'la présence prend un verrou : relue toutes les 8 s, pas à chaque geste (' + d.reads + ')');
  const n = sandbox({ worn: [], items: [{ name: 'iron_pickaxe', count: 1 }, { name: 'raw_iron', count: 24 }], ores: VEIN(6), mates: NAKED, tod: 9000 });
  n.onDig = () => { n.bot.time.timeOfDay = 12100; };
  await n.go();
  assert.strictEqual(done(n).outcome, 'dusk');
});

// ─── SORTIR, COURIR, PUIS CREUSER (23/12) : 13 trajets sur 57 perçaient 30 à 50 blocs tout droit depuis le fond d'un trou ───
const trip = (x, y, over) => () => Object.assign({ opens: 7, places: 2, cells: 900, rest: [11],
  path: Array.from({ length: x - 1 }, (_, i) => ({ x: i, y, z: 0 })) }, over);

test('filon lointain : il suit le trajet calculé jusqu au minerai, d un seul but', async () => {
  const sb = sandbox({ ores: [[30, 74, 0]], items: [{ name: 'cobblestone', count: 20 }], route: trip(32, 74) });
  assert.strictEqual((await sb.go()).ok, true);
  assert.strictEqual(sb.routed, 20, 'les blocs en poche sont comptés');
  assert.deepStrictEqual([sb.goals.length, sb.goals[0].route], [1, true]);
  assert.deepStrictEqual([sb.moves[0].canDig, sb.moves[0].held], [true, 7], 'et n ouvre que ce qui est prévu');
  assert.strictEqual(sb.moves[0].over.tag, 'du moment', 'en gardant les interdits en vigueur (coffres, four de l équipe)');
  const e = sb.events.find((q) => q.type === 'mountain_route');
  assert.deepStrictEqual([e.est_s, e.steps, e.opens, e.places, e.ok], [11, 31, 7, 2, true]);
});

test('minerai tout près, aucun trajet, ou pas assez de blocs pour se hisser : on creuse d ici, comme avant', async () => {
  const near = sandbox({ ores: [[7, 70, 0]] });
  await near.go();
  assert.strictEqual(near.routed, undefined, 'à 7 blocs, pas de calcul');
  for (const route of [() => null, trip(32, 70)]) {
    const sb = sandbox({ ores: [[30, 70, 0]], route });                  // rien à poser, le trajet demande 2 blocs
    assert.strictEqual((await sb.go()).ok, true);
    assert.ok(sb.goals.every((g) => !g.route));
    assert.strictEqual(sb.events.find((q) => q.type === 'mountain_route').ok, null);
  }
});

test('le trajet rate → l ancienne approche prend le relais ; un calcul qui casse ne coûte rien', async () => {
  const sb = sandbox({ ores: [[30, 74, 0]], noPath: 1, route: trip(32, 74, { places: 0 }) });
  assert.strictEqual((await sb.go()).ok, true);
  assert.deepStrictEqual([sb.goals.length, sb.goals[1].route], [2, undefined]);
  assert.strictEqual(sb.events.find((q) => q.type === 'mountain_route').ok, false);
  const boom = sandbox({ ores: [[30, 74, 0]], route: () => { throw new Error('monde illisible'); } });
  boom.swallow = () => { boom.caught = true; };
  assert.strictEqual((await boom.go()).ok, true);
  assert.strictEqual(boom.caught, true);
});

// carteD5/NethBot3 (23/12, 4,25 → 6,2) : sept fois le même trajet, le même échec, 17 s chaque fois.
test('raté deux fois au même endroit pour la même raison : le troisième calcul évite cette case, et celles où poser est refusé', async () => {
  const sb = sandbox({ ores: [[30, 74, 0]], route: trip(32, 74, { places: 0 }) });
  const calc = sb.routeToOre; const cells = []; const free = { k: 0, s: 0 };
  sb._routeCell = () => () => free;
  sb.routeToOre = async (cell, from, ore, q) => { cells.push(cell); sb.noPut = q.noPut; return calc(cell, from, ore, q); };
  sb.bot._mcaNoPlace = (x) => x === 7;
  const name = ['Stalled', 'Stalled', 'Stalled', 'GoalChanged', 'GoalChanged', 'GoalChanged'];
  sb.bot.pathfinder.goto = async (g) => { sb.t += 100; if (g.route) throw Object.assign(new Error('raté'), { name: name[cells.length - 1] }); };
  const run = async (x) => { sb.bot.entity.position = V(x, 70, 0); sb.ores.add('30,74,0'); await sb.go(); return cells[cells.length - 1](x, 70, 0) !== free; };
  assert.deepStrictEqual([await run(0), await run(0), await run(0)], [false, false, true]);
  assert.strictEqual(cells[2](4, 70, 0), free, 'cette case-là seulement');
  assert.deepStrictEqual([await run(-9), await run(-9), await run(-9)], [false, false, false], 'coupé par un autre : le trajet n y est pour rien');
  assert.deepStrictEqual([sb.noPut(7, 0, 0), sb.noPut(6, 0, 0)], [true, false]);
});

// carteB15/NethBot2 5,868 : « No path » en route, l'ancienne approche prend la suite, 90 s et une pioche ; carteD5/NethBot2 3,468 : avant le premier pas.
test('« No path » : recalculé UNE fois d où il est, sans les pas que le pathfinder refuse, avant l ancienne approche', async () => {
  const start = (fails, next, over) => {
    const sb = sandbox(Object.assign({ ores: [[30, 74, 0]], items: [{ name: 'cobblestone', count: 20 }], route: trip(32, 74, { places: 0 }) }, over));
    const calc = sb.routeToOre; const goto = sb.bot.pathfinder.goto;
    sb.from = []; sb.cells = [];
    sb._routeCell = () => () => 'libre';
    sb.routeToOre = async (cell, from, ore, q) => { sb.from.push(from.x); sb.cells.push(cell); return calc(cell, from, ore, q); };
    sb.bot._mcaMoves.getNeighbors = next || ((p) => [{ x: p.x + 1, y: p.y, z: p.z }]);
    sb.bot.pathfinder.goto = async function (g) {
      if (!g.route || !fails.length) return goto.call(this, g);
      sb.goals.push(g); sb.t += 9000; sb.bot.entity.position = V(6, 70, 0);        // il a fait six blocs
      throw Object.assign(new Error('raté'), { name: fails.shift() });
    };
    return sb;
  };
  const kinds = (sb) => sb.goals.map((g) => !!g.route);
  const routes = (sb) => sb.events.filter((e) => e.type === 'mountain_route');

  const once = start(['NoPath']);
  assert.strictEqual((await once.go()).ok, true);
  assert.deepStrictEqual([once.from, kinds(once)], [[0, 6], [true, true]], 'le second trajet part de sa vraie position et suffit');
  assert.deepStrictEqual(routes(once).map((e) => [e.ok, e.why, e.again]), [[false, 'NoPath', undefined], [true, undefined, true]]);

  const twice = start(['NoPath', 'NoPath']);
  assert.strictEqual((await twice.go()).ok, true);
  assert.deepStrictEqual(kinds(twice), [true, true, false], 'une seule fois');

  const other = start(['Timeout']);
  assert.strictEqual((await other.go()).ok, true);
  assert.deepStrictEqual(kinds(other), [true, false], 'une autre raison : comme avant');

  const shut = start(['NoPath'], (p) => (p.x === 9 && shut.cells.length < 3 ? [] : [{ x: p.x + 1, y: p.y, z: p.z }]));   // 9 → 10 refusé
  assert.strictEqual((await shut.go()).ok, true);
  assert.deepStrictEqual([shut.from, shut.cells[1](10, 74, 0), shut.cells[2](10, 74, 0) === 'libre'], [[0, 6, 6], 'libre', false]);
  const e = routes(shut)[1];
  assert.deepStrictEqual([e.ok, e.refused, ...e.at, e.on], [true, 1, 10, 74, 0, 'air/air/air'], 'et l événement dit quel pas');

  const never = start(['NoPath'], () => []);
  assert.strictEqual((await never.go()).ok, true);
  assert.deepStrictEqual([kinds(never), never.from.length, routes(never)[1].ok], [[true, false], 4, null], 'trois calculs au plus, et il ne part pas pour rien');
});

test('de nuit sous la roche : pas de trajet par dehors', async () => {
  const sb = sandbox({ ores: [[20, 70, 0]], route: trip(22, 70, { places: 0 }) });
  const pick = sb.mountainIronForPlanner;
  sb.mountainIronForPlanner = () => Object.assign(pick(), { night: true });
  sb.branchSurvivalTick = async () => {};
  await sb.go();
  assert.strictEqual(sb.routed, undefined);
});

// ─── LA MAIN ET LE SOL SONT AU TRAJET CALCULÉ (23/12, carteD4 : 13 trajets ratés sur 21, tous parmi ceux qui posent) ───
test('en route, le ramassage et `unjam` se taisent ; à l arrivée comme en cas d échec, ils reprennent', async () => {
  for (const noPath of [0, 1]) {
    const sb = sandbox({ ores: [[30, 74, 0]], items: [{ name: 'cobblestone', count: 20 }], route: trip(32, 74), noPath });
    const seen = [];
    const goto = sb.bot.pathfinder.goto;
    sb.bot.pathfinder.goto = async function (g) { seen.push(sb.busy()); return goto.call(this, g); };
    await sb.go();
    assert.deepStrictEqual(seen, noPath ? [true, false] : [true]);
    assert.strictEqual(sb.busy(), false);
    const e = sb.events.find((q) => q.type === 'mountain_route');
    assert.deepStrictEqual([e.ok, e.why], noPath ? [false, 'Timeout'] : [true, undefined], 'un raté dit pourquoi');
  }
});

test('carteD4/NethBot2 2,57 : le fer à portée de bras se prend avant de partir, le trajet se calcule ensuite', async () => {
  const sb = sandbox({ ores: [[30, 74, 0], [2, 70, 0]], items: [{ name: 'cobblestone', count: 20 }], route: (ore) => { sb.left = sb.ores.size; return trip(32, 74)(ore); } });
  const all = sb.mountainIronForPlanner;
  sb.mountainIronForPlanner = () => { const t = all(); return Object.assign(t, { ores: t.ores.filter((q) => q.x === 30) }); };
  sb._oreGrabBusy = true;                                      // le ramassage au passage est en plein coup : on le laisse finir
  sb.sleep = async (ms) => { sb.t += ms; sb.waited = (sb.waited || 0) + ms; if (sb.waited >= 300) sb._oreGrabBusy = false; };
  assert.strictEqual((await sb.go()).iron_got, 2);
  assert.strictEqual(sb.left, 1, 'déjà en poche au moment du calcul');
  assert.strictEqual(sb.waited, 300);
});

test('trajet calculé : ni pas ni coup de pioche pendant 8 s → il rend la main à l ancienne approche', async () => {
  const sb = sandbox({ ores: [[30, 74, 0]], items: [{ name: 'cobblestone', count: 20 }], route: trip(32, 74) });
  const beats = [];
  sb.setInterval = (f) => { beats.push(f); return f; }; sb.clearInterval = (f) => { beats.splice(beats.indexOf(f), 1); };
  const goto = sb.bot.pathfinder.goto;
  let stuck = 0;
  sb.bot.pathfinder.goto = async function (g) {
    if (!g.route) return goto.call(this, g);
    this.goal = g;
    for (let i = 0; i < 60 && this.goal === g; i++) {
      sb.t += 500; stuck = i;
      if (i === 5) sb.bot.targetDigBlock = {};                 // il creuse : ce n'est pas un arrêt
      if (i === 25) sb.bot.targetDigBlock = null;
      for (const f of beats) f();
    }
    throw Object.assign(new Error('The goal was changed before it could be completed!'), { name: 'GoalChanged' });
  };
  assert.strictEqual((await sb.go()).ok, true);
  assert.ok(stuck >= 40 && stuck <= 42, `rendu au bout de ${stuck} demi-secondes`);
  const e = sb.events.find((q) => q.type === 'mountain_route');
  assert.deepStrictEqual([e.ok, e.why], [false, 'Stalled'], 'pas `interrupted` : la suite est essayée tout de suite');
});
