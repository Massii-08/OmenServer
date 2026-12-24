'use strict';
// LA PIOCHE EN FER, LÀ OÙ LE FER SE VOIT (24/12, siteD14) : armure finie à 5,1 / 5,5 / 5,7 min, pioche à 9,8 / 9,5 / 8,3 ; trois fers cherchés au
// hasard, 41 minerais de montagne en vue. Les portes du fer visible ne regardaient que l'objectif, et armure complète un chantier n'avait plus de compte.
// Le vrai texte d'index.js tourne dans un bac à sable `vm` strict : un identifiant lu hors niveau module → ReferenceError ici (piège #56).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const G = require('./goals');
const { mountainMine } = require('./skills/mountainMine');
const { caveIron } = require('./skills/caveIron');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable dans index.js`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${n}`);
const lineSrc = (n) => grab(new RegExp(`^(?:const|let) ${n} = .+$`, 'm'), n);
const NEW = ['pickIronCount', 'pickIronNow'].filter((n) => SRC.includes(`\nfunction ${n}(`));

const V = (x, y, z) => ({ x, y, z });
const at = (q) => [q.x, q.y, q.z].join(',');
const ores = (cells) => cells.map(([x, y, z]) => ({ material: 'iron_ore', x, y, z }));
const row = (n) => Array.from({ length: n }, (_, i) => [10 + 2 * i, 70, 0]);        // une seule grappe, un minerai tous les deux blocs
const HOLE = (n) => Array.from({ length: n }, (_, i) => [i, 58, 10]);
const FAR = ores([[40, 70, 0]]);
const FULL = ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate'];
const NAKED = { name: 'NethBot2', role: 'miner', at: 1e12, armor: 0, missing: FULL, iron: 0 };

/** Un mineur en objectif diamant, armure de fer portée, pioche en pierre, sept minerais de montagne et trois de grotte en vue. `before` : sans les
 *  fonctions nouvelles, il décide comme avant. */
function bench(o = {}) {
  const inv = { stone_pickaxe: 1, ...o.inv };
  const blocks = new Set([...(o.hill || row(7)), ...(o.cave || HOLE(3))].map((q) => q.join(',')));
  const cells = () => [...blocks].map((k) => k.split(',').map(Number));
  const sb = {
    Math, Number, Object, Array, Set, Map, String, JSON, t: 1e12, scans: 0, base: {}, inv, blocks, worn: o.worn || FULL,
    Date: { now: () => sb.t }, emit() {}, swallow: (c, e) => { throw e; }, vec3Lib: V,
    world: { objective: o.objective === null ? null : { type: o.objective || 'diamond' } },
    bot: {
      username: 'NethBot1', _worldKey: 'overworld', _worldMemory: { worlds: { overworld: { ores: [], caves: [] } } }, health: 20,
      time: { timeOfDay: 3000 }, entity: { position: V(0, 70, 0) }, registry: { blocksByName: { iron_ore: { id: 1 }, deepslate_iron_ore: { id: 2 } } },
      inventory: { items: () => Object.keys(inv).filter((n) => inv[n] > 0).map((name) => ({ name, count: inv[name] })) },
      findBlocks: () => { sb.scans++; return cells().map((q) => V(...q)); }, blockAt: (q) => ({ name: blocks.has(at(q)) ? 'iron_ore' : 'air' }),
    },
    caveIronPick: require('./caveIron'), mountainIronPick: require('./mountainIron'), ironAidPure: require('./ironAid'),
    oresScan: { scanExposedOres: () => ores(cells().filter((q) => q[1] < 65)), isWaterAdjacent: () => false },
    loadBaseState: () => sb.base, saveBaseState: (st) => { sb.base = st; }, args: {}, CONFINE: null, _confineDyn: null, _teamClaims: null,
    presence: { list: () => o.mates || [] }, ironAidNow: () => o.aid || null, shieldOnArm: () => o.shield !== false, isInWater: () => false, isNight: () => false,
    _wornArmor: () => new Set(sb.worn), _furnaceJob: o.oven ? { count: o.oven } : null, furnaceJobNear: () => !o.ovenFar,
    armorNeed: G.armorNeed, buildCtxInv: G.buildCtxInv, ironWanted: G.ironWanted, helpIronLeft: G.helpIronLeft,
    diamondPickCount: G.diamondPickCount, pickIronShort: G.pickIronShort, PICK_IRON: G.PICK_IRON,
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [
    ...['IRON_CAVE_CACHE_MS', '_ironCaveCache', '_caveCooldownEmitted', '_caveDisabledEmitted', '_caveLastRawIron', '_caveTooFarEmitAt', '_teamIron',
      '_mountainExtra', 'MOUNTAIN_CACHE_MS', '_mountainCache', '_mountainGateEmitAt'].map(lineSrc),
    ...['_caveInvTier', '_caveRawIron', '_caveBudgetBlocks', '_caveLiveIronScan', '_caveWorld', 'loadCaveFails', 'ironCaveCtx', 'caveIronEnough', 'teamIronNow',
      'mountainExtraOk', 'helpIronLeftNow', 'ironWantedNow', 'ironShortNow', '_mountainStopNow', '_mountainScan', 'mountainIronForPlanner',
      ...(o.before ? [] : NEW)].map(fnSrc),
    'this.hill = mountainIronForPlanner; this.cave = ironCaveCtx; this.stop = _mountainStopNow; this.caveDone = caveIronEnough; this.short = ironShortNow;',
    "this.pick = typeof pickIronNow === 'function' ? pickIronNow : () => 0;"].join('\n'), sb);
  return sb;
}

/** Le but que le planificateur lancerait, avec ce que les deux portes lui montrent. */
function next(b) {
  const kit = { furnace: 1, crafting_table: 1, stick: 4, stone_sword: 1, coal: 1 };
  const g = G.firstUnmet(G.chainFor('diamond'), { inv: { ...kit, ...G.buildCtxInv(b.bot) }, worn: [...b.worn], y: 70, mountainIron: b.hill(), ironCave: b.cave(),
    furnaceIron: b._furnaceJob && b.furnaceJobNear() ? b._furnaceJob.count : 0 });
  return g && g.name;
}

/** Le vrai chantier de montagne (skills/mountainMine.js) sur `n` minerais, avec le vrai arrêt → « fers cassés, issue ». */
async function yard(o = {}, n = 7) {
  const b = bench({ hill: row(n), ...o });
  const list = ores(row(n));
  const r = await mountainMine({
    ores: list, tok: { cancelled: false }, deadline: b.t + 240000, now: () => b.t, pos: () => b.bot.entity.position, stop: () => b.stop(false, list),
    stateOf: (q) => (b.blocks.has(at(q)) ? 'ore' : 'gone'), moved: () => false, canMine: () => true,
    survival: async () => {}, settle: async () => {}, wet: async () => false, vein: async () => 0,
    goto: async (q) => { b.t += 2000; b.bot.entity.position = V(q.x - 1, q.y, q.z); return { reached: true }; },
    dig: async (q) => { b.t += 1500; b.blocks.delete(at(q)); b.inv.raw_iron = (b.inv.raw_iron || 0) + 1; return [q]; },
  });
  return `${r.mined} ${r.outcome}`;
}

/** La vraie sortie en grotte (skills/caveIron.js) sur huit minerais, avec le vrai arrêt → « fers cassés, pourquoi elle s'arrête ». */
async function trip(o = {}) {
  const b = bench({ cave: HOLE(8), ...o });
  const list = ores(HOLE(8));
  const r = await caveIron({
    cave: { key: 'c', x: 0, y: 58, z: 10, count: 8, ores: list }, now: () => b.t, stop: () => b.caveDone(list), travel: async () => true,
    oreState: (q) => (b.blocks.has(at(q)) ? 'ore' : 'gone'), canSee: () => true,
    approach: async (q) => { b.t += 2000; b.bot.entity.position = V(q.x, q.y, q.z - 1); return true; },
    mineVein: async (q) => { b.blocks.delete(at(q)); b.inv.raw_iron = (b.inv.raw_iron || 0) + 1; return 1; },
  });
  return `${r.mined} ${r.cut || r.reason || 'vide'}`;
}

test('pickIronNow : trois fers, poche et four déduits ; en diamant une fois l armure finie, ou pour l objectif pioche ; zéro partout ailleurs', () => {
  const n = (o) => bench(o).pick();
  assert.strictEqual([{}, { raw_iron: 1 }, { raw_iron: 1, iron_ingot: 1 }, { iron_ingot: 3 }, { raw_iron: 9 }].map((inv) => n({ inv })).join(), '3,2,1,0,0');
  assert.deepStrictEqual([n({ oven: 2 }), n({ oven: 2, ovenFar: true })], [1, 3], 'le four tout près est à nous, celui resté loin non');
  assert.deepStrictEqual([n({ worn: FULL.slice(1) }), n({ worn: FULL.slice(1), inv: { iron_boots: 1 } })], [0, 3], 'l armure d abord ; une pièce en poche est faite');
  for (const p of ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']) assert.strictEqual(n({ inv: { [p]: 1 } }), 0, p);
  assert.deepStrictEqual([n({ objective: 'iron_pickaxe', worn: [] }), n({ objective: 'iron_pickaxe', worn: [], inv: { iron_pickaxe: 1 } })], [3, 0]);
  for (const objective of [null, 'iron_armor', 'iron_help', 'mapper_armor', 'diamond_armor', 'mapper', 'lumberjack', 'resource']) {
    assert.strictEqual(n({ objective }), 0, String(objective));
  }
});

test('armure finie, pas de pioche en fer : les deux portes s ouvrent et le planificateur part vers le fer qu il voit', () => {
  const b = bench();
  assert.strictEqual(next(b), 'mountain_iron');
  assert.deepStrictEqual([b.hill().count, b.cave().count], [7, 3]);
  assert.strictEqual(next(bench({ hill: [] })), 'iron_cave');
  assert.strictEqual(next(bench({ hill: [], cave: [] })), 'iron_ore', 'rien en vue : comme avant');
  const naked = bench({ objective: 'iron_pickaxe', worn: [] });
  assert.ok(naked.hill() && naked.cave(), 'l objectif pioche les ouvre aussi');
});

test('les portes restent fermées sans ce besoin : pioche faite, trois fers en poche ou au four, armure à finir', () => {
  for (const o of [{ inv: { iron_pickaxe: 1 } }, { inv: { diamond_pickaxe: 1, raw_iron: 1 } }, { inv: { raw_iron: 3 } }, { inv: { raw_iron: 1 }, oven: 2 },
    { worn: FULL.slice(1) }]) {
    const b = bench(o);
    assert.deepStrictEqual([b.hill(), b.cave()], [null, null], JSON.stringify(o));
    assert.ok(!/^(mountain_iron|iron_cave)$/.test(next(b)), JSON.stringify(o));
  }
  assert.ok(bench({ inv: { iron_pickaxe: 1 } }).cave({ force: true }), '`force` ouvre comme avant');
});

test('le « rien » gardé 30 s ne cache pas le fer quand le besoin naît : pioche cassée, quatrième pièce enfilée', () => {
  const broke = bench({ inv: { iron_pickaxe: 1 } });
  const dressed = bench({ worn: FULL.slice(1) });
  for (const b of [broke, dressed]) { assert.deepStrictEqual([b.hill(), b.cave()], [null, null]); b.t += 1000; }
  broke.inv.iron_pickaxe = 0;                                  // le rang de la pioche BAISSE : il ne réveille pas le cache, lui
  dressed.worn = FULL;
  for (const b of [broke, dressed]) assert.strictEqual([!!b.hill(), !!b.cave()].join(), 'true,true');
});

test('le cache sert tant que le besoin tient, et la porte se referme avec lui', () => {
  const b = bench();
  assert.ok(b.hill());
  b.t += 1000; b.inv.raw_iron = 1;
  assert.ok(b.hill());
  assert.strictEqual(b.scans, 1, 'un fer de pris, il en manque encore : pas de nouveau balayage');
  b.t += 1000; b.inv.raw_iron = 3;
  assert.strictEqual(b.hill(), null, 'les trois en poche : tout de suite, pas 30 s plus tard');
  b.t += 1000; b.inv.raw_iron = 0; b.inv.iron_pickaxe = 1;
  assert.deepStrictEqual([b.hill(), b.scans], [null, 1], 'pioche faite');
});

test('le compte est celui du DÉPART : trois fers en poche, il n en manque plus et le chantier s arrête quand même', () => {
  for (const o of [{ inv: { raw_iron: 3 } }, { inv: { raw_iron: 2, iron_ingot: 1 } }, { inv: { raw_iron: 1 }, oven: 2 }]) {
    const b = bench(o);
    assert.strictEqual([b.pick(), b.stop(false, FAR), b.caveDone(FAR)].join(), '0,enough,true', JSON.stringify(o));
  }
  for (const o of [{ inv: { raw_iron: 2 } }, { inv: { raw_iron: 1 }, oven: 2, ovenFar: true }]) {
    const b = bench(o);
    assert.deepStrictEqual([b.stop(false, FAR), b.caveDone(FAR)], [null, false], JSON.stringify(o));
  }
});

test('à la montagne : six fers s ils sont sous la main (une pioche de rechange), trois si le reste est loin, jamais toute la colline', async () => {
  assert.strictEqual(await yard(), '6 enough');
  assert.strictEqual(await yard({ inv: { iron_ingot: 1 } }), '5 enough', 'le lingot qui restait de l armure compte');
  const taken = row(7).filter((q, i) => i < 3 || i > 5);
  assert.strictEqual(await yard({ hill: taken }), '3 enough', 'un équipier a pris le milieu : le dernier est à 9 blocs');
  assert.strictEqual(await yard({ mates: [NAKED] }, 14), '11 enough', 'un équipier nu : un plastron de plus, la règle de l armure');
});

test('en grotte : le même compte ; pioche en poche, une grappe se vide comme avant', async () => {
  assert.strictEqual(await trip(), '6 enough');
  assert.strictEqual(await trip({ inv: { iron_ingot: 2 } }), '4 enough');
  assert.strictEqual(await trip({ inv: { iron_pickaxe: 1 } }), '8 vide');
});

test('but ouvert ⇔ chantier qui mine, pour chaque poche ; à trois fers, fondre ou forger, plus rien à chercher', () => {
  for (const raw_iron of [0, 1, 2, 3, 4]) for (const iron_ingot of [0, 1, 2, 3]) for (const oven of [0, 1, 2, 3]) {
    const label = JSON.stringify({ raw_iron, iron_ingot, oven });
    const b = bench({ inv: { raw_iron, iron_ingot }, oven });
    const goal = next(b);
    assert.strictEqual(goal, raw_iron + iron_ingot + oven < 3 ? 'mountain_iron' : iron_ingot < 3 ? 'iron_ingot' : 'iron_pickaxe', label);
    assert.strictEqual(b.stop(false, FAR), goal === 'mountain_iron' ? null : 'enough', label);
  }
});

test('ironShortNow compte la pioche : prix des grappes, détours pendant une cuisson', () => {
  const n = (o) => bench(o).short();
  assert.strictEqual([n(), n({ inv: { raw_iron: 2 } }), n({ inv: { raw_iron: 1 }, oven: 2 }), n({ inv: { iron_pickaxe: 1 } })].join(), '3,1,0,0');
  assert.strictEqual(n({ mates: [NAKED] }), 27, 'puis celui de l équipe');
  assert.strictEqual(n({ objective: 'iron_pickaxe', worn: [] }), 3, 'la pioche seulement, pas une armure');
});

test('les autres objectifs, et un mineur qui a sa pioche, décident exactement comme avant', () => {
  const aid = { to: 'NethBot2', pieces: ['iron_chestplate'], ingots: 0, need: 8, ready: false, deficit: 8 };
  const near = ores(row(7));
  const see = (o) => {
    const b = bench(o);
    return JSON.stringify([b.hill(), b.cave(), b.cave({ force: true }), b.short(), b.stop(false, near), b.stop(true, FAR), b.caveDone(near), b.caveDone(FAR), b.scans]);
  };
  const pockets = [{}, { raw_iron: 2, iron_ingot: 1 }, { raw_iron: 5 }, { iron_ingot: 25 }, { iron_pickaxe: 1 }, { iron_pickaxe: 1, raw_iron: 8 }];
  let seen = 0;
  for (const objective of ['iron_armor', 'iron_help', 'mapper_armor', 'diamond_armor', 'mapper', 'lumberjack', 'resource', 'diamond']) for (const inv of pockets)
    for (const worn of [[], FULL.slice(2), FULL]) for (const shield of [true, false]) for (const mates of [[], [NAKED]]) {
      if (objective === 'diamond' && worn === FULL && !inv.iron_pickaxe) continue;                          // le seul cas qui change
      const o = { objective, inv, worn, shield, mates, aid: objective === 'iron_help' ? aid : null };
      assert.strictEqual(see(o), see({ ...o, before: true }), JSON.stringify(o));
      seen++;
    }
  assert.strictEqual(seen, 8 * 6 * 3 * 4 - 4 * 4);
});
