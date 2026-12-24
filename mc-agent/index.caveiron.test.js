'use strict';
// CÂBLAGE du fer en grotte (20/10). La logique est dans caveIron.js / skills/caveIron.js ; ici on
// EXÉCUTE le vrai texte des fonctions de index.js dans un bac à sable `vm` strict : un identifiant lu
// hors niveau module (piège #56) → ReferenceError ici, pas en prod. Et on vérifie la FORME réelle de
// la mémoire lue (worlds.<w>.ores {material,x,y,z,exposed,wet}, cf. backend add_ore) — piège #61.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const caveIronPick = require('./caveIron');
const { resumeTrip, tripCut, placeHeld } = require('./skills/caveTravel');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const T0 = 1_800_000_000_000;
const ore = (x, y, z, o = {}) => Object.assign({ material: 'iron_ore', x, y, z, at: '2026-10-20T00:00:00Z', exposed: true, wet: false }, o);

function sandbox(o = {}) {
  const clock = { t: T0 };
  const claims = {};
  const sb = {
    events: [], clock, base: o.base || {}, captured: null,
    emit(e) { sb.events.push(e); },
    Date: { now: () => clock.t },
    Object, Math, Number, Array, JSON, Promise, Set, Map, String, RegExp,
    caveIronPick,
    args: { 'world-memory': '/tmp/wm.json' },
    // Forme EXACTE du fichier écrit par le backend (mc_agent_world_memory.add_ore).
    // + `caves` (mc_agent_world_memory.add_cave : {x,y,z,at,flooded}).
    loadMemory: () => ({ worlds: { overworld: { ores: o.ores || [], caves: o.caves || [] } } }),
    world: { objective: { type: o.objective || 'iron_armor', status: 'in_progress' } },
    CONFINE: o.confine || null, _confineDyn: null,
    items: o.items || [{ name: 'stone_pickaxe', count: 1 }],
    bot: {
      username: 'NethBot1', _worldKey: 'overworld',
      entity: { position: Object.assign({ x: 0, y: 64, z: 0 }, o.pos || {}) },
      inventory: { items: () => sb.items },
      blockAt: (v) => (o.blockAt ? o.blockAt(v) : { name: 'iron_ore' }),
      canSeeBlock: () => o.canSee !== false,
    },
    _diamondFaceVisible: (t) => !!sb.bot.blockAt(t) && sb.bot.canSeeBlock(),
    loadBaseState: () => sb.base,
    saveBaseState: (st) => { sb.base = st; return true; },
    _teamClaims: o.noClaims ? null : {
      peek: (k) => claims[k] || null,
      tryClaim: (k) => { if (claims[k] && claims[k].by !== 'NethBot1') return false; claims[k] = { by: 'NethBot1', at: clock.t }; return true; },
      refresh: () => true,
      release: (k) => { delete claims[k]; return true; },
    },
    claims,
    taskToken: { cancelled: false },
    vec3Lib: (x, y, z) => ({ x, y, z }),
    isInWater: () => false,
    isLumberjackObjective: () => false,
    homewarp: { bookmark: () => true },
    HOME_WORK: 'work', _workSet: false, _workPos: null, _botXZ: () => ({ x: 0, z: 0 }),
    placeHeld,
    caveIronSkill: async (opts) => { sb.captured = opts; return o.skillResult || { ok: true, mined: 4 }; },
    // Scan ciblé des chunks chargés (ores.scanExposedOres) : le fer que le bot VOIT (24/10).
    scans: [],
    oresScan: {
      scanExposedOres: (b, opts) => { sb.scans.push(opts); return o.live || []; },
      isWaterAdjacent: (b, p) => !!(o.liveWet && o.liveWet(p)),
    },
  };
  vm.createContext(sb);
  run(sb, [constSrc('IRON_CAVE_CACHE_MS'), letSrc('_ironCaveCache'), constSrc('IRON_CAVE_OBJECTIVES'),
    letSrc('_caveCooldownEmitted'), letSrc('_caveDisabledEmitted'),
    letSrc('_tpCount'), letSrc('_caveTripBusy'), letSrc('_caveWay'), letSrc('_caveInterrupts'), constSrc('CAVE_INTERRUPT_WINDOW_MS'),
    letSrc('_caveCutAt'), constSrc('CAVE_SAME_ALERT_MS'), letSrc('_caveDown'), fnSrc('_caveResumable'),
    constSrc('CAVE_PULLED_AWAY'), fnSrc('caveTravelVerdict'),
    letSrc('_caveLastRawIron'), letSrc('_caveTooFarEmitAt'),
    fnSrc('_caveRawIron'), fnSrc('_caveBudgetBlocks'), fnSrc('_caveBudgetRecord'),
    fnSrc('_caveInvTier'), fnSrc('_caveLiveIronScan'), fnSrc('_caveWorld'), fnSrc('_caveWorldOres'), fnSrc('loadCaveFails'), fnSrc('noteCaveTried'),
    fnSrc('ironCaveCtx'), fnSrc('caveIronEnough'), fnSrc('runCaveIron'), fnSrc('ironCaveBeforeGather'),
    'this.ironCaveBeforeGather = ironCaveBeforeGather;',
    'this.ironCaveCtx = ironCaveCtx; this.runCaveIron = runCaveIron; this.noteCaveTried = noteCaveTried;',
    'this.resetCache = () => { _ironCaveCache = { at: 0, cave: null }; };'].join('\n'));
  return sb;
}

const GRAPPE = [ore(20, 50, 0), ore(22, 50, 0), ore(24, 51, 1, { material: 'deepslate_iron_ore' })];

test('ctxExtra expose ironCave (sinon le but est mort-né)', () => {
  // 22/10 : via ironCaveForPlanner (garde PV, caveIron.caveHpOk), qui rend ironCaveCtx() au-dessus de 12 PV.
  assert.match(fnSrc('ctxExtra'), /ironCave: ironCaveForPlanner\(\)/);
  assert.match(fnSrc('ironCaveForPlanner'), /return ironCaveCtx\(\);/);
});

test('ironCaveCtx : lit worlds.<w>.ores du backend, rend la grappe', () => {
  const sb = sandbox({ ores: GRAPPE });
  const c = sb.ironCaveCtx();
  assert.ok(c);
  assert.strictEqual(c.count, 3);
  assert.ok(c.key.startsWith('cave:'));
});

test('ironCaveCtx : null hors chaîne armure, sans pioche pierre, minerais enterrés', () => {
  assert.strictEqual(sandbox({ ores: GRAPPE, objective: 'lumberjack' }).ironCaveCtx(), null);
  assert.strictEqual(sandbox({ ores: GRAPPE, objective: 'mapper' }).ironCaveCtx(), null);
  assert.ok(sandbox({ ores: GRAPPE, objective: 'diamond_armor' }).ironCaveCtx());
  assert.strictEqual(sandbox({ ores: GRAPPE, items: [{ name: 'wooden_pickaxe', count: 1 }] }).ironCaveCtx(), null);
  assert.strictEqual(sandbox({ ores: GRAPPE.map((g) => Object.assign({}, g, { exposed: false })) }).ironCaveCtx(), null);
});

test('ironCaveCtx : cache 30 s (on ne relit pas la carte à chaque pas du planner)', () => {
  let reads = 0;
  const sb = sandbox({ ores: GRAPPE });
  const lm = sb.loadMemory;
  sb.loadMemory = () => { reads++; return lm(); };
  sb.ironCaveCtx(); sb.ironCaveCtx();
  assert.strictEqual(reads, 1);
  sb.clock.t += 31000;
  sb.ironCaveCtx();
  assert.strictEqual(reads, 2);
});

test('ironCaveCtx : grappe claimée par un coéquipier → null', () => {
  const sb = sandbox({ ores: GRAPPE });
  const key = sb.ironCaveCtx().key;
  sb.claims[key] = { by: 'NethBot2', at: T0 };
  sb.resetCache();
  assert.strictEqual(sb.ironCaveCtx(), null);
});

test('runCaveIron : claim → skill → release, essai PERSISTÉ dans le mémo base (fusion)', async () => {
  const sb = sandbox({ ores: GRAPPE, base: { deathDebt: { x: 1 } } });
  const r = await sb.runCaveIron();
  assert.strictEqual(r.ok, true);
  assert.ok(sb.captured && sb.captured.cave.count === 3);
  assert.strictEqual(sb.captured.world, 'overworld');
  assert.deepStrictEqual(Object.keys(sb.claims), []);                 // relâchée
  assert.deepStrictEqual(sb.base.deathDebt, { x: 1 });                 // le reste du mémo intact
  assert.strictEqual(sb.base.caveFails.length, 1);
  assert.strictEqual(sb.base.caveFails[0].why, 'done');
  sb.resetCache();
  assert.strictEqual(sb.ironCaveCtx(), null);                          // pas re-ciblée avant 30 min
  sb.clock.t += caveIronPick.CAVE_FAIL_TTL_MS + 1000;
  sb.resetCache();
  assert.ok(sb.ironCaveCtx());
});

test('runCaveIron : échec persisté avec sa raison ; annulation NON persistée', async () => {
  const sb = sandbox({ ores: GRAPPE, skillResult: { ok: false, reason: 'unreachable' } });
  await sb.runCaveIron();
  assert.strictEqual(sb.base.caveFails[0].why, 'unreachable');
  const sb2 = sandbox({ ores: GRAPPE, skillResult: { ok: false, reason: 'cancelled' } });
  await sb2.runCaveIron();
  assert.strictEqual(sb2.base.caveFails, undefined);
});

test('runCaveIron : grappe ratée → réservation laissée (les autres l\'évitent) ; réussie ou annulée → rendue', async () => {
  for (const [res, kept] of [[{ ok: false, reason: 'hidden' }, 1], [{ ok: false, reason: 'stair_missed' }, 1],
    [{ ok: false, reason: 'cancelled' }, 0], [{ ok: true, mined: 3 }, 0]]) {
    const sb = sandbox({ ores: GRAPPE, skillResult: res });
    await sb.runCaveIron();
    assert.strictEqual(Object.keys(sb.claims).length, kept, String(res.reason));
  }
});

// 24/12 : plus de pioche pour le fer et rien pour en refaire. La grotte n'y est pour rien : ni mise de côté, ni budget, et on y revient.
test('runCaveIron : no_pick ne bannit pas la grappe ; le planner refait la pioche, puis la revise', async () => {
  const G = require('./goals');
  for (const res of [{ ok: false, reason: 'no_pick', iron_got: 0, took_s: 40 }, { ok: true, reason: 'no_pick', mined: 2, iron_got: 2, took_s: 60 }]) {
    const sb = sandbox({ ores: GRAPPE, skillResult: res });
    const next = () => { sb.resetCache(); return G.firstUnmet(G.IRON_ARMOR_CHAIN, { inv: G.buildCtxInv(sb.bot), y: 25, ironCave: sb.ironCaveCtx() }).name; };
    const r = await sb.runCaveIron();
    assert.strictEqual(r.reason, 'no_pick');
    assert.deepStrictEqual([sb.base.caveFails, Object.keys(sb.claims).length], [undefined, 0]);
    const tries = ((sb.base.caveBudget || {}).attempts || []).map((a) => a.iron);
    assert.deepStrictEqual(tries, res.ok ? [2] : [], 'le fer pris compte, l arrêt faute de pioche non');
    sb.items = [['wooden_pickaxe', 1], ['cobblestone', 20], ['stick', 4], ['crafting_table', 1], ['furnace', 1], ['coal', 4], ['stone_sword', 1], ['stone_axe', 1]].map(([name, count]) => ({ name, count }));
    assert.strictEqual(next(), 'stone_pickaxe');
    sb.items[0].name = 'stone_pickaxe';
    sb.items.push({ name: 'stone_pickaxe', count: 1 });
    assert.strictEqual(next(), 'iron_cave');
  }
});

test('runCaveIron : le skill sait s il tient de quoi récolter le fer, et refait sa pioche', async () => {
  const sb = sandbox({ ores: GRAPPE });
  const asked = [];
  sb.rebuildPickHere = async (...a) => { asked.push(a); return false; };
  await sb.runCaveIron();
  assert.strictEqual(sb.captured.canMine(), true);
  sb.items = [{ name: 'wooden_pickaxe', count: 1 }];
  assert.strictEqual(sb.captured.canMine(), false);
  assert.strictEqual(await sb.captured.repick(), false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(asked)), [['cave', { ore: true }]]);
});

// Partir à la grotte pendant une cuisson (24/12) : le jeton et l'heure sont ceux de la cuisson, la maison reste au four.
test('runCaveIron({ target, tok, deadline }) : cette grappe-là, à l heure dite, sans déplacer la maison ; coupée, elle reste bonne', async () => {
  const target = { key: 'cave:x', x: 20, y: 50, z: 0, count: 3, ores: GRAPPE };
  const go = async (skillResult) => {
    const sb = sandbox({ skillResult });
    sb.ironShortNow = () => sb.short; sb.short = 5; sb.ticks = [];
    sb.descentSurvivalTick = async () => sb.ticks.push('léger'); sb.branchSurvivalTick = async () => sb.ticks.push('complet');
    sb.r = await sb.runCaveIron({ target, tok: { cancelled: false }, deadline: T0 + 60000 });
    return sb;
  };
  const sb = await go({ ok: true, mined: 2, iron_got: 2, cut: true });
  const c = sb.captured;
  assert.deepStrictEqual([c.cave.key, c.deadline, c.markWork(), sb._workSet], ['cave:x', T0 + 60000, false, false]);
  await c.survivalTick();
  assert.deepStrictEqual(sb.ticks, ['léger'], 'ni charbon à chercher, ni four à surveiller');
  assert.strictEqual(c.stop(), false);
  sb.short = 0;
  assert.strictEqual(c.stop(), true, 'le compte de l équipe');
  assert.deepStrictEqual(sb.base.caveFails || [], [], 'arrêtée à l heure : ce qui reste est encore bon');
  assert.strictEqual((await go({ ok: false, reason: 'timeout', iron_got: 0 })).base.caveFails, undefined);
  assert.strictEqual((await go({ ok: true, mined: 3, iron_got: 3 })).base.caveFails.length, 1, 'finie : notée comme les autres');
  const plain = sandbox({ ores: GRAPPE });
  await plain.runCaveIron();
  assert.strictEqual(plain.captured.deadline, undefined);
});

// 24/12 (carteB28/NethBot1 9,0) : la montagne s'arrêtait au compte, la grotte finissait toujours sa grappe.
test('la sortie à la grotte s arrête quand la poche paie l armure ; ce qui reste est encore bon, et rien n est noté raté', async () => {
  const go = async (skillResult, o = {}) => {
    const sb = sandbox({ ores: GRAPPE, skillResult, ...o });
    sb._mountainStopNow = (night, ores) => { sb.asked = [night, ores.length]; return sb.full ? 'enough' : null; };
    sb.r = await sb.runCaveIron();
    return sb;
  };
  const sb = await go({ ok: true, reason: 'enough', mined: 2, iron_got: 2, cut: 'enough' });
  assert.strictEqual(sb.captured.stop(), false);
  sb.full = true;
  assert.strictEqual(sb.captured.stop(), true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.asked)), [true, 3], 'la nuit ne coupe pas une grotte');
  assert.deepStrictEqual([sb.r.ok, sb.base.caveFails], [true, undefined], 'on pourra y revenir');
  const gift = await go({ ok: false, reason: 'enough', iron_got: 0 });
  assert.deepStrictEqual([JSON.parse(JSON.stringify(gift.r)), gift.base.caveFails], [{ held: 'enough' }, undefined], 'un cadeau reçu en route : ni succès ni échec');
  const donor = await go({ ok: true, mined: 3, iron_got: 3 }, { objective: 'iron_help' });
  donor.full = true;
  assert.strictEqual(donor.captured.stop(), false, 'un donneur vide la grappe');
});

test('runCaveIron : claim refusée → cave_failed claimed, skill non lancé', async () => {
  const sb = sandbox({ ores: GRAPPE });
  const key = sb.ironCaveCtx().key;
  sb.resetCache();
  sb._teamClaims.peek = () => null;                                     // la lecture était en retard
  sb.claims[key] = { by: 'NethBot2', at: T0 };
  const r = await sb.runCaveIron();
  assert.strictEqual(r.reason, 'claimed');
  assert.strictEqual(sb.captured, null);
  assert.strictEqual(sb.events.at(-1).why, 'claimed');
});

test('runCaveIron : sans grappe → no_cave_target', async () => {
  const r = await sandbox({ ores: [] }).runCaveIron();
  assert.strictEqual(r.reason, 'no_cave_target');
});

test('runCaveIron : sondes passées au skill (état du minerai, vue, home work)', async () => {
  const sb = sandbox({ ores: GRAPPE, blockAt: (v) => (v.x === 20 ? { name: 'iron_ore' } : (v.x === 22 ? { name: 'stone' } : null)) });
  await sb.runCaveIron();
  const d = sb.captured;
  assert.strictEqual(d.oreState({ x: 20, y: 50, z: 0 }), 'ore');
  assert.strictEqual(d.oreState({ x: 22, y: 50, z: 0 }), 'gone');
  assert.strictEqual(d.oreState({ x: 99, y: 50, z: 0 }), 'unknown');
  assert.strictEqual(d.canSee({ x: 20, y: 50, z: 0 }), true);
  assert.strictEqual(d.canSee({ x: 99, y: 50, z: 0 }), false);
  assert.strictEqual(d.markWork(), true);
  assert.strictEqual(sb._workSet, true);
  assert.strictEqual(sb.events.find((e) => e.type === 'work_bookmarked').why, 'iron_cave');
  const sb2 = sandbox({ ores: GRAPPE, canSee: false });
  await sb2.runCaveIron();
  assert.strictEqual(sb2.captured.canSee({ x: 20, y: 50, z: 0 }), false);
});

// ── 21/10 : accès plausible + escalade du disjoncteur ──
// 44 blocs sous le bot (y 64). 23/10 : rapprochée de 10 blocs à plat (centre à ~46 blocs 3D) — à x≈22
// elle était à 49 blocs 3D, hors de la portée de 48 (caveIron.caveInReach), qui n'est pas l'objet de ce test.
const DEEP = [ore(10, 20, 0), ore(12, 20, 0), ore(14, 21, 1)];

test('ironCaveCtx : grappe PROFONDE ciblable sans entrée de grotte connue (22/10 : escalier dirigé ; 943e2c n\'a que 3 entrées)', () => {
  const c = sandbox({ ores: DEEP }).ironCaveCtx();
  assert.ok(c, 'plus de filtre « accès plausible »');
  assert.strictEqual(c.y, 20);
  assert.ok(sandbox({ ores: DEEP, caves: [{ x: 25, y: 60, z: 5, at: 'x', flooded: true }] }).ironCaveCtx(), 'une entrée inondée ne retire plus rien');
});

test('ironCaveCtx : 2e repos du disjoncteur en 2 h → iron_cave coupé 2 h, persisté (survit au respawn)', () => {
  const MIN = 60_000;
  const unreach = (ago, x) => ({ x, y: 64, z: 0, key: 'k' + x, why: 'unreachable', at: T0 - ago });
  // 1er déclenchement il y a 1 h, déjà persisté ; 3 nouveaux échecs maintenant → 2e déclenchement
  const base = { keep: 1, caveBreaks: [{ at: T0 - 60 * MIN, until: T0 - 40 * MIN }],
    caveFails: [unreach(4 * MIN, 500), unreach(2 * MIN, 550), unreach(MIN, 600)] };
  const sb = sandbox({ ores: GRAPPE, base });
  assert.strictEqual(sb.ironCaveCtx(), null);
  assert.strictEqual(sb.base.caveBreaks.length, 2);
  assert.strictEqual(sb.base.keep, 1, 'mémo fusionné');
  const ev = sb.events.find((e) => e.type === 'cave_disabled');
  assert.ok(ev && ev.until > T0 + 100 * MIN);
  // process neuf (respawn), échecs expirés : toujours coupé grâce au mémo
  const sb2 = sandbox({ ores: GRAPPE, base: { caveBreaks: sb.base.caveBreaks } });
  sb2.clock.t = T0 + 60 * MIN;
  assert.strictEqual(sb2.ironCaveCtx(), null);
  sb2.clock.t = T0 + caveIronPick.CAVE_DISABLE_MS + 1000;
  sb2.resetCache();
  assert.ok(sb2.ironCaveCtx(), 'au bout de 2 h, les grottes reviennent');
  // un seul déclenchement : repos simple, pas de coupure
  const sb3 = sandbox({ ores: GRAPPE, base: { caveFails: [unreach(4 * MIN, 500), unreach(2 * MIN, 550), unreach(MIN, 600)] } });
  assert.strictEqual(sb3.ironCaveCtx(), null);
  assert.strictEqual(sb3.base.caveBreaks.length, 1);
  assert.ok(!sb3.events.some((e) => e.type === 'cave_disabled'));
});

test('dispatch : runGoalSkill route caveIron, armure avant la grotte, timeout déclaré', () => {
  const rgs = fnSrc('runGoalSkill');
  assert.match(rgs, /goal\.skill === 'caveIron'\) return await runCaveIron\(\)/);
  assert.match(rgs, /goal\.skill === 'branchMine' \|\| goal\.skill === 'caveIron'/);
  assert.match(constSrc('SKILL_TIMEOUTS'), /caveIron: \d+/);
});


// ── BUDGET DE GROTTES + PORTÉE (23/10, chrono NethBot2 : 25 iron_cave, 20 ratés, 1 fer en 77 min) ──
test('ironCaveCtx : grappe à > 48 blocs 3D écartée → cave_too_far ; une plus proche passe devant', () => {
  const FAR = [ore(60, 64, 0), ore(62, 64, 0), ore(64, 64, 0)];             // 3 minerais à ~62 blocs
  const sb = sandbox({ ores: FAR });
  assert.strictEqual(sb.ironCaveCtx(), null);
  const ev = sb.events.find((e) => e.type === 'cave_too_far');
  assert.ok(ev);
  assert.deepStrictEqual([ev.ores, ev.dist3d, ev.fallback], [3, 62, false]);
  const BIG = [0, 2, 4, 6, 8, 10].map((d) => ore(52 + d, 64, 0));             // 6 minerais à ~57 blocs
  assert.ok(sandbox({ ores: BIG }).ironCaveCtx(), 'grosse grappe (≥ 6) : portée 64');
  const both = sandbox({ ores: FAR.concat([ore(30, 64, 0), ore(32, 64, 0), ore(34, 64, 0)]) });
  assert.strictEqual(both.ironCaveCtx().x, 32);
});

test('runCaveIron + ironCaveCtx : 3 essais ratés en 15 min → cave_budget_exhausted, coupé 12 min, PERSISTÉ (fusion)', async () => {
  const MIN = 60_000;
  // Trois grappes distinctes : une grappe ratée est mise de côté 30 min (caveFails), la suivante est visée.
  const ores = GRAPPE.concat([ore(0, 50, 20), ore(2, 50, 20), ore(4, 50, 20)], [ore(-20, 50, 0), ore(-22, 50, 0), ore(-24, 50, 0)]);
  const sb = sandbox({ ores, base: { keep: 1 } });
  for (const why of ['unreachable', 'hidden', 'stair_missed']) {
    sb.resetCache();
    sb.caveIronSkill = async () => ({ ok: false, reason: why, mined: 0, iron_got: 0, took_s: 100 });
    const r = await sb.runCaveIron();
    assert.strictEqual(r.reason, why, 'chaque essai a bien lancé le skill');
    sb.clock.t += 3 * MIN;
  }
  sb.resetCache();
  assert.strictEqual(sb.ironCaveCtx(), null, 'budget épuisé → pas de grotte, la chaîne passe au branch-mine');
  const ev = sb.events.find((e) => e.type === 'cave_budget_exhausted');
  assert.ok(ev);
  assert.strictEqual(ev.fails, 3);
  assert.strictEqual(ev.until, sb.clock.t + 12 * MIN);
  assert.strictEqual(sb.base.keep, 1, 'mémo base FUSIONNÉ');
  assert.strictEqual(sb.base.caveBudget.until, ev.until);
  // Survit au self-healing : un process neuf (nouveau bac à sable) relit le mémo base.
  const fresh = sandbox({ ores: [ore(-20, 64, 30), ore(-22, 64, 30), ore(-24, 64, 30)], base: sb.base });
  fresh.clock.t = sb.clock.t + 5 * MIN;
  assert.strictEqual(fresh.ironCaveCtx(), null);
  fresh.clock.t = sb.clock.t + 13 * MIN;
  fresh.resetCache();
  assert.ok(fresh.ironCaveCtx(), 'après 12 min, iron_cave revient');
});

test('ironCaveCtx : du raw_iron gagné ailleurs remet l\'horloge « sans fer » à zéro', () => {
  const MIN = 60_000;
  const att = (agoMin) => ({ at: T0 - agoMin * MIN, start: T0 - (agoMin + 2) * MIN, why: 'unreachable', iron: 0 });
  const base = { caveBudget: { attempts: [att(19), att(17)] } };              // 21 min sans fer, 2 trajets
  const sb = sandbox({ ores: GRAPPE, base });
  sb.ironCaveCtx();                                                            // 1re lecture = calibrage
  assert.ok(sb.events.some((e) => e.type === 'cave_budget_exhausted' && e.minutesNoIron >= 20));
  const sb2 = sandbox({ ores: GRAPPE, base: { caveBudget: { attempts: [att(19), att(17)] } } });
  sb2.clock.t -= 10 * MIN;                                                     // 11 min sans fer : OK
  run(sb2, 'this.resetCache();');
  assert.ok(sb2.ironCaveCtx());
  sb2.items = sb2.items.concat([{ name: 'raw_iron', count: 3 }]);              // branch-mine : du fer
  sb2.clock.t += 10 * MIN;
  sb2.resetCache();
  assert.ok(sb2.ironCaveCtx(), 'le fer gagné entre-temps annule le verdict « 20 min sans fer »');
  assert.ok(Number.isFinite(sb2.base.caveBudget.lastIronAt));
});

test('runCaveIron : claim refusée → cave_failed porte iron_got 0 (mesure)', async () => {
  const sb = sandbox({ ores: GRAPPE });
  const c = sb.ironCaveCtx();
  sb.resetCache();
  sb._teamClaims.peek = () => null;
  sb.claims[c.key] = { by: 'NethBot9', at: T0 };
  await sb.runCaveIron();
  const ev = sb.events.find((e) => e.type === 'cave_failed');
  assert.deepStrictEqual([ev.why, ev.iron_got], ['claimed', 0]);
  assert.ok(!sb.base.caveBudget, 'claimed n\'est pas un trajet : non compté');
});

// ── FER VISIBLE AUTOUR DU BOT (24/10) : scan ciblé fer + chaînes d'équipe ──
const LIVE = (x, y, z) => ({ material: 'deepslate_iron_ore', x, y, z });
test('ironCaveCtx : mineur à -54 sans rien sur la carte → le deepslate_iron_ore VU à 10 blocs (src live)', () => {
  const sb = sandbox({ ores: [], objective: 'mapper_armor', pos: { x: 0, y: -54, z: 0 },
    items: [{ name: 'diamond_pickaxe', count: 1 }], live: [LIVE(10, -54, 0)] });
  const c = sb.ironCaveCtx();
  assert.ok(c, 'la grappe vue');
  assert.strictEqual(c.src, 'live');
  assert.strictEqual(c.count, 1);
  assert.strictEqual(JSON.stringify(sb.scans[0].names.slice().sort()), JSON.stringify(['deepslate_iron_ore', 'iron_ore']));
  assert.strictEqual(sb.scans[0].maxDistance, 64);
});
test('ironCaveCtx : iron_help aussi ; diamond seulement en force ; fer vu noyé → écarté', () => {
  const o = { ores: [], pos: { x: 0, y: -54, z: 0 }, items: [{ name: 'iron_pickaxe', count: 1 }], live: [LIVE(8, -54, 0)] };
  assert.ok(sandbox(Object.assign({}, o, { objective: 'iron_help' })).ironCaveCtx());
  assert.strictEqual(sandbox(Object.assign({}, o, { objective: 'diamond' })).ironCaveCtx(), null);
  assert.ok(sandbox(Object.assign({}, o, { objective: 'diamond' })).ironCaveCtx({ force: true }));
  assert.strictEqual(sandbox(Object.assign({}, o, { objective: 'iron_help', liveWet: () => true })).ironCaveCtx(), null);
});
test('ironCaveCtx : carte ET vue → la plus rentable (une grappe vue tout près bat une grappe de carte lointaine)', () => {
  const far = [ore(40, -54, 0), ore(42, -54, 0), ore(44, -54, 0)];
  const sb = sandbox({ ores: far, objective: 'mapper_armor', pos: { x: 0, y: -54, z: 0 },
    items: [{ name: 'iron_pickaxe', count: 1 }], live: [LIVE(4, -54, 0), LIVE(5, -54, 1), LIVE(6, -54, 0)] });
  const c = sb.ironCaveCtx();
  assert.strictEqual(c.src, 'live');
  assert.ok(c.x < 10);
  const sb2 = sandbox({ ores: far, objective: 'mapper_armor', pos: { x: 0, y: -54, z: 0 }, items: [{ name: 'iron_pickaxe', count: 1 }] });
  assert.strictEqual(sb2.ironCaveCtx().src, 'map', 'sans rien en vue → la carte');
});
test('runCaveIron({force}) : objectif diamant → la grappe vue est minée (ironCaveCtx forcé)', async () => {
  const sb = sandbox({ ores: [], objective: 'diamond', pos: { x: 0, y: -54, z: 0 },
    items: [{ name: 'diamond_pickaxe', count: 1 }], live: [LIVE(6, -54, 0)] });
  assert.strictEqual((await sb.runCaveIron()).reason, 'no_cave_target');
  sb.resetCache();
  const r = await sb.runCaveIron({ force: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sb.captured.cave.src, 'live');
});

test('ironCaveBeforeGather : chaîne diamant à -54 → grotte VUE minée avant la récolte/galerie ; blessé ou rien en vue → null', async () => {
  const mk = (o) => sandbox(Object.assign({ ores: [], objective: 'diamond', pos: { x: 0, y: -54, z: 0 },
    items: [{ name: 'iron_pickaxe', count: 1 }], live: [LIVE(6, -54, 0)] }, o));
  const sb = mk();
  sb.bot.health = 20;
  const r = await sb.ironCaveBeforeGather({ name: 'iron_ore' });
  assert.strictEqual(r.ok, true);
  assert.ok(sb.events.some((e) => e.type === 'iron_cave_first' && e.src === 'live' && e.goal === 'iron_ore'));
  const hurt = mk();
  hurt.bot.health = 6;
  assert.strictEqual(await hurt.ironCaveBeforeGather({ name: 'iron_ore' }), null);
  assert.strictEqual(hurt.captured, null, 'pas de grotte à 6 PV');
  const none = mk({ live: [] });
  assert.strictEqual(await none.ironCaveBeforeGather({ name: 'iron_ore' }), null);
  const failed = mk({ skillResult: { ok: false, reason: 'hidden' } });
  assert.strictEqual(await failed.ironCaveBeforeGather({ name: 'iron_ore' }), null, 'essai raté → repli récolte/galerie');
});

test('runGoalSkill : la récolte de fer essaie la grotte AVANT ironGatherPlan (branch-mine de repli)', () => {
  const src = fnSrc('runGoalSkill');
  const i = src.indexOf('ironCaveBeforeGather(goal)');
  assert.ok(i > 0);
  assert.ok(i < src.indexOf('ironGatherPlan('));
});

test('runCaveIron : téléporté pendant le minage → la suite s\'arrête, `interrupted` et non un échec de la grappe', async () => {
  const sb = sandbox({ ores: GRAPPE });
  Object.assign(sb, { _caveRouteTo: async () => false, _caveStairTo: async () => ({ tried: false }), _caveGotoOre: async () => true,
    _caveAlert: () => null, setInterval: () => 0, clearInterval() {}, resumeTrip, tripCut });
  let cut = null;
  sb.caveIronSkill = async (o, tok) => {
    assert.strictEqual(await o.travel({ ores: [GRAPPE[0]] }), true);
    assert.strictEqual(tok.cancelled, false);
    run(sb, '_tpCount++');
    cut = tok.cancelled;
    return { ok: false, reason: 'cancelled' };
  };
  const r = await sb.runCaveIron();
  assert.strictEqual(cut, true);
  assert.strictEqual(r.reason, 'interrupted');
  assert.strictEqual(sb.base.caveFails, undefined);
});

// 23/12, carteC7/NethBot1 30,1 → 34,8 : budget épuisé (trois trajets coupés), 4,7 min de galerie avec ce fer nu à 11 blocs.
test('budget de grottes épuisé : le donneur garde le fer qu il VOIT à portée ; le lointain, et un bot qui s arme, attendent', () => {
  let b = null;
  for (const min of [8, 5, 2]) b = caveIronPick.caveBudgetRecord(b, { why: 'empty', iron: 0, took_s: 40 }, T0 - min * 60000);
  const seen = [LIVE(-38, 17, 194), LIVE(-38, 16, 195), LIVE(-38, 17, 195)];
  const o = (x) => Object.assign({ objective: 'iron_help', pos: { x: -27, y: 16, z: 189 }, base: { caveBudget: b }, live: seen, ores: [] }, x);
  const sb = sandbox(o({}));
  const c = sb.ironCaveCtx();
  assert.ok(sb.events.some((e) => e.type === 'cave_budget_exhausted'));
  assert.strictEqual(c && c.count, 3);
  assert.strictEqual(sandbox(o({ objective: 'iron_armor' })).ironCaveCtx(), null);
  assert.strictEqual(sandbox(o({ live: seen.map((q) => LIVE(q.position ? q.position.x - 40 : q.x - 40, 17, 194)) })).ironCaveCtx(), null, 'à 50 blocs');
  assert.strictEqual(sandbox(o({ live: [], ores: GRAPPE, pos: { x: 0, y: 50, z: 0 } })).ironCaveCtx(), null, 'une grappe de la carte n est pas vue');
});
