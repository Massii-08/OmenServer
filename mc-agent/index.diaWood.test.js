'use strict';
// LE BOIS DE LA PIOCHE EN DIAMANT, CÂBLAGE (25/12). Carte 2, bot 1 : pioche en fer cassée à 23,7 min, 21 diamants et une planche en poche ; il chasse
// au milieu des arbres jusqu'à 26,1, redescend par /home work à y -47, et là seulement le but `logs` sort. Le vrai index.js dans un bac à sable vm.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const goals = require('./goals');
const { trunksOf, trunkCost, pickTrunk } = require('./skills/fellTree');
const { deadBlockIsLive } = require('./skills/gather');
const { isSurfaceSample } = require('./survey');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, what) => { const m = SRC.match(re); assert.ok(m, `${what} introuvable au niveau module`); return m[0]; };
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), name);
const lineSrc = (name) => grab(new RegExp(`^(?:const|let) ${name} = [^\\n]*$`, 'm'), name);
const goal = (name) => goals.DIAMOND_CHAIN.find((g) => g.name === name);
const V = (x, y, z) => ({ x, y, z, floored: () => V(Math.floor(x), Math.floor(y), Math.floor(z)) });
const NO_PICK = { iron_ingot: 3, oak_planks: 1, crafting_table: 1, diamond: 21, stone_pickaxe: 1, cobblestone: 32 };   // la poche du bot 1, à la pierre près

/** Un bot dehors et des arbres : `trees` = [x, y du pied, z]. */
function wood({ pos = [0.5, 64, 0.5], trees = [[10, 64, 0]], inv = NO_PICK, night = false, objective = 'diamond', skyLight = 15 } = {}) {
  const logs = new Set(), ground = new Set();
  const plant = ([x, y, z]) => { for (let k = 0; k < 5; k++) logs.add(`${x},${y + k},${z}`); ground.add(`${x},${y - 1},${z}`); };
  trees.forEach(plant);
  const sb = { Date: { now: () => sb.t }, Object, Math, Map, Number, t: 1e6, scans: 0, events: [], inv: { ...inv }, night, plant,
    world: { objective: { type: objective } }, isNight: () => sb.night, isSurfaceSample, trunksOf, trunkCost, pickTrunk, deadBlockIsLive, pickWoodShort: goals.pickWoodShort,
    buildCtxInv: goals.buildCtxInv, standingTableBlock: () => null, swallow: (c, e) => { throw e; }, emit: (e) => sb.events.push(e),
    bot: { entity: { position: V(...pos) }, inventory: { items: () => Object.entries(sb.inv).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) },
      registry: { blocksByName: { oak_log: { id: 17, name: 'oak_log' }, dirt: { id: 3, name: 'dirt' } } },
      findBlocks: ({ matching, maxDistance }) => { assert.deepStrictEqual([...matching], [17]); sb.scans++; const p = sb.bot.entity.position;
        return [...logs].map((k) => V(...k.split(',').map(Number))).filter((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= maxDistance); } } };
  sb.vec3Lib = V;
  sb.bot.blockAt = ({ x, y, z }) => { const k = `${x},${y},${z}`; return logs.has(k) ? { name: 'oak_log', boundingBox: 'block' } : ground.has(k) ? { name: 'grass_block', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty', skyLight }; };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [lineSrc('WOOD_NEAR'), lineSrc('_woodNear'), fnSrc('trunksNear'), fnSrc('woodNearNow')].join('\n'), sb);
  sb.near = () => vm.runInContext('woodNearNow()', sb);
  return sb;
}

// ── Un arbre à côté ──────────────────────────────────────────────────────────────────────────────
test('woodNear : douze secondes de marche le jour, cinq la nuit, dénivelé compris', () => {
  const near = (x, y, night) => wood({ trees: [[x, y, 0]], night }).near();
  assert.deepStrictEqual([near(23, 64), near(26, 64), near(8, 72), near(8, 69)], [true, false, false, true]);
  assert.deepStrictEqual([near(9, 64, true), near(12, 64, true)], [true, false]);
  assert.strictEqual(wood({ trees: [] }).near(), false);
});

test('woodNear : aucun relevé quand il ne servirait à rien', () => {
  const idle = { 'un bâton et une bûche': { inv: { ...NO_PICK, oak_log: 1 } }, 'la pioche en diamant': { inv: { diamond_pickaxe: 1 } }, 'au fond': { pos: [0.5, 40, 0.5] },
    'autre objectif': { objective: 'iron_armor' }, 'dans un tunnel de montagne': { pos: [0.5, 90, 0.5], trees: [[4, 90, 0]], skyLight: 0 } };
  for (const [why, o] of Object.entries(idle)) { const sb = wood(o); assert.deepStrictEqual([sb.near(), sb.scans], [false, 0], why); }
});

test('woodNear : un arbre raté à l instant ne compte pas', () => {
  const sb = wood();
  sb.bot._mcaDeadBlocks = new Map([['10,64,0', sb.t]]);
  assert.strictEqual(sb.near(), false);
});

test('woodNear : gardé dix secondes sur place, relu plus loin', () => {
  const sb = wood({ trees: [] });
  assert.deepStrictEqual([sb.near(), sb.near(), sb.scans], [false, false, 1]);
  sb.plant([6, 64, 0]);
  sb.t += 9000;
  assert.strictEqual(sb.near(), false);
  sb.t += 1500;
  assert.deepStrictEqual([sb.near(), sb.scans], [true, 2]);
  sb.bot.entity.position = V(5.5, 64, 0.5);
  assert.deepStrictEqual([sb.near(), sb.scans], [true, 3]);
});

test('woodNear : rendu par ctxExtra, là où goals.js le lit', () => {
  assert.match(fnSrc('ctxExtra'), /^ {4}woodNear: typeof woodNearNow === 'function' && woodNearNow\(\),/m);
});

// ── Le but, le chantier et la chasse ─────────────────────────────────────────────────────────────
/** Le vrai runGoalSkill. `hunt(sb)` : ce que la chasse d'avant la descente fait au bot. */
function dispatch({ inv = NO_PICK, near = false, hunt = null, y = 64 } = {}) {
  const sb = { Object, Math, Number, Date: { now: () => sb.t }, Promise, t: 1e9, inv: { ...inv }, near, events: [], sent: [], calls: [], args: {}, NO_GIVE: true, HOME_WORK: 'work',
    world: { objective: { type: 'diamond' } }, taskToken: { cancelled: false }, _lifeGen: 1, _workSet: true, _workPos: { x: 0, z: 0 }, _needsWoodTrip: false, _stairDepth: 0, _drySteerTries: 3,
    _descendWaterFails: 0, _diamondHuntBusy: false, _optionalFailAt: new Map(), OPTIONAL_GOAL_HOLD_MS: 600000, DONOR_FUEL: new Set(), FUEL_GOALS: new Set(), TORCH_EVERY: 12, STOCK_POINTS: 12,
    HUNT_COOK_TIMEOUT_MS: 0, FOOD_TRIP_MS: 0, FOOD_TRIP_LONG_EXTRA_MS: 0, COOK_LOT_HARD_MS: 0, caveHuntSkip: {}, caveHuntStrikes: {},
    emit: (e) => sb.events.push(e), swallow: (c, e) => { throw e; }, sleep: async () => {}, stopMotion() {}, isInWater: () => false, isNight: () => false, nightLockdownNow: () => false,
    nightSkipGoal: () => false, woodTripWanted: () => false, withTimeout: async (p) => p, armorUp: async () => {}, ensureTorches: async () => {}, applyDescendHeading: async () => {},
    boundedTask: async (f, ms, o) => { sb.calls.push([o.name, ms, !!o.own]); return f(sb.taskToken); }, gatherWoodSafely: async (a) => { sb.cut = a; return { ok: true, got: 2 }; },
    foodPoints: () => (sb.fed ? 20 : 0), huntSawNoPrey: () => false, descentFoodGateCheck: () => true, workNest: () => null,
    huntCookGoal: async () => { sb.calls.push(['hunt']); sb.fed = true; if (hunt) hunt(sb); return { ok: true }; },
    homewarp: { goHome: (b, h) => { sb.sent.push(h); sb.bot.entity.position = V(0.5, -47, 0.5); } }, awaitWarp: async () => {}, _loadDeepWork: () => null, _recentDeathPositions: () => [],
    deepWorkWarpPlan: () => ({ warp: false }), _noteWorkDepth() {}, descendDiagonal: async () => { sb.calls.push(['descend']); return { ok: true, cancelled: true }; },
    chainFor: goals.chainFor, diamondTargetOf: goals.diamondTargetOf, firstUnmet: goals.firstUnmet, buildCtxInv: goals.buildCtxInv, galleryY: goals.galleryY,
    ctxExtra: () => ({ y: sb.bot.entity.position.y, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], swordsGood: ['iron_sword'], woodNear: sb.near }),
    HOLD_HP: 6, healDueNow: () => false, returnToWork: async (why) => { sb.sent.push(why); return true; },
    woodCtx: () => ({ inv: goals.buildCtxInv(sb.bot) }), rebuildPickHere: async () => false, branchSurvivalTick: async () => {}, caveHunt: async () => ({ ok: false, reason: 'no_cave_target' }), branchMine: async (b, o) => { sb.gallery = o; return { ok: true }; },
    bot: { health: 20, food: 20, registry: { blocksByName: { oak_log: { id: 17 }, birch_log: { id: 18 }, dirt: { id: 3 } } }, findBlock: () => { throw new Error('pas de recherche d arbres au loin'); },
      entity: { position: V(0.5, y, 0.5) }, inventory: { items: () => Object.entries(sb.inv).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) } } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [lineSrc('WOOD_NEAR'), lineSrc('_woodAheadAt'), ...['woodAhead', 'logsWanted', 'returnFed', 'optionalGoalHeld', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', '_botXZ', '_caveInvTier', 'runGoalSkill'].map(fnSrc)].join('\n'), sb);
  sb.go = async (name) => { sb.g = goal(name); const r = await vm.runInContext('runGoalSkill(g, 1)', sb); return JSON.parse(JSON.stringify(r)); };
  return sb;
}

test('dia_wood : l arbre d à côté, une minute au plus, ni recherche au loin ni lot d expédition', async () => {
  const sb = dispatch({ near: true });
  assert.deepStrictEqual(await sb.go('dia_wood'), { ok: true, got: 2 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.cut)), { name: ['oak_log', 'birch_log'], count: 2, maxDistance: 28, explore: false, fell: true });
  assert.deepStrictEqual(sb.calls, [['dia_wood', 60000, true]], 'sous son propre jeton : la coupe s arrête avec lui');
  assert.deepStrictEqual([sb.sent, sb.events], [[], []]);
});

test('la chasse casse la pioche au milieu des arbres : la main au planificateur, pas de /home work (carte 2, bot 1)', async () => {
  const OK = { ...NO_PICK, iron_pickaxe: 1, stick: 4 };
  const broken = (sb) => { sb.inv.iron_pickaxe = 0; sb.inv.stick = 0; };
  const trees = dispatch({ inv: OK, hunt: (sb) => { broken(sb); sb.near = true; } });
  assert.deepStrictEqual(await trees.go('descend_y54'), { held: 'dia_wood' });
  assert.deepStrictEqual([trees.sent, trees.calls.filter((c) => c[0] === 'hunt').length], [[], 1]);
  const bare = dispatch({ inv: OK, hunt: broken });
  assert.deepStrictEqual(await bare.go('descend_y54'), { held: 'logs' }, 'sans arbre à côté, le but qui sortait au fond sort ici');
  const sticks = dispatch({ inv: { ...OK, oak_log: 1 }, hunt: broken });
  assert.strictEqual((await sticks.go('descend_y54')).viaHome, true, 'une bûche en poche : les bâtons se font aussi bien au fond');
});

test('rien d autre à faire en haut : il descend, et on ne le lui redemande pas avant deux minutes', async () => {
  const inv = { ...NO_PICK, iron_pickaxe: 1, diamond: 2, iron_ingot: 0 };
  const sb = dispatch({ inv: { ...inv, stick: 4 }, near: true });
  assert.strictEqual((await sb.go('descend_y54')).viaHome, true);
  assert.deepStrictEqual(sb.sent, ['work']);
  const again = dispatch({ inv, near: true });
  assert.deepStrictEqual(await again.go('descend_y54'), { held: 'dia_wood' });
  assert.strictEqual((await again.go('descend_y54')).viaHome, true, 'le but n a pas pu se faire : il descend');
  again.bot.entity.position = V(0.5, 64, 0.5); again.t += 121000;
  assert.deepStrictEqual(await again.go('descend_y54'), { held: 'dia_wood' });
  again.bot.entity.position = V(0.5, 64, 0.5); again.t += 121000; again._optionalFailAt.set('dia_wood', again.t - 1000);
  assert.strictEqual((await again.go('descend_y54')).viaHome, true, 'mis de côté : il ne remonte pas la main');
});

// Une faim du fond : /home safe, la chasse, /home work, sans passer par le planificateur. siteE7/NethBot2 est rentré ainsi à 21,23, et remonté
// « pour du bois » à 21,24.
test('monté manger du fond : le bois se prend avant de rentrer au chantier', async () => {
  const E7 = { stick: 5, iron_ingot: 5, oak_planks: 2, birch_planks: 2, cobbled_deepslate: 132, diamond: 27, iron_pickaxe: 1 };
  const back = async (o) => { const sb = dispatch({ inv: E7, ...o }); if (o.type) sb.world.objective.type = o.type; const r = await vm.runInContext('returnFed(false)', sb); return [r, sb.sent.join(), sb.events.map((e) => e.goal).join()]; };
  assert.deepStrictEqual(await back({ near: true }), [false, '', 'dia_wood']);
  assert.deepStrictEqual(await back({ near: false }), [true, 'food', ''], 'pas d arbre à côté : au travail');
  assert.deepStrictEqual(await back({ near: false, inv: NO_PICK }), [false, '', 'logs'], 'plus de pioche en fer : les bûches sont en haut');
  assert.deepStrictEqual(await back({ near: true, inv: { ...E7, oak_planks: 6, cobbled_deepslate: 0, iron_ingot: 0, diamond: 2 } }), [true, 'food', ''], 'plus de pierre : elle est au fond');
  assert.deepStrictEqual(await back({ near: true, type: 'iron_armor' }), [true, 'food', ''], 'un autre objectif : comme avant');
});

test('le bois d à côté ne passe ni par le bûcheron ni par la surface : drapeau `here`', () => {
  for (const name of ['dia_pick_sticks', 'dia_pick', 'dia_wood']) assert.strictEqual(goal(name).here, true, name);
});

// ── La table, planches dépareillées ──────────────────────────────────────────────────────────────
/** Le vrai withCraftingTable et le vrai craft de mineflayer : une pioche en diamant avec cette poche. */
async function craftPick(items) {
  const { craftItem, tablePlan } = require('./skills/craft');
  const { Vec3 } = require('vec3');
  const bot = require('./skills/craftRealBench').makeBot(Object.entries(items), { products: ['oak_planks', 'birch_planks', 'spruce_planks', 'crafting_table', 'diamond_pickaxe'] });
  const craft = (b, o) => craftItem(b, { ...o, _sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))) });
  let table = null;
  bot.findBlock = () => table;
  bot.blockAt = () => null;
  const sb = { Object, Date, bot, tablePlan, planksPlan: require('./planks').planksPlan, buildCtxInv: goals.buildCtxInv, craftItem: craft, craftHands: (f) => f(), blacklistBadTable() {}, _badTables: new Set(), TABLE_REACH: 6,
    tableSeekDist: () => 48, _nearestTable: () => null, waitForBlock: async () => true, sleep: async () => {}, makeRoomForTableReclaim: async () => {}, reclaimBlock: async () => {}, emit() {},
    placeBlockNear: async () => { table = { name: 'crafting_table', position: new Vec3(1, 0, 0) }; return { ok: true, pos: table.position }; } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + fnSrc('withCraftingTable'), sb);
  const r = await sb.withCraftingTable(() => craft(bot, { name: 'diamond_pickaxe', count: 1 }));
  return [r.ok ? 'ok' : r.reason, goals.buildCtxInv(bot).diamond_pickaxe || 0];
}

test('la table dit la même chose que le but : quatre planches d une essence, bûche comprise (siteE7/NethBot2, 29 refus en neuf minutes)', async () => {
  const no = ['no_table:no_wood_for_table', 0], yes = ['ok', 1];
  for (const [wood, want] of [[{ oak_planks: 2, birch_planks: 2 }, no], [{ oak_planks: 3 }, no], [{ oak_planks: 4 }, yes], [{ oak_planks: 2, birch_planks: 2, oak_log: 2 }, yes],
    [{ oak_planks: 2, birch_planks: 2, birch_log: 1 }, yes], [{ oak_planks: 3, birch_planks: 1, spruce_log: 1 }, yes]]) {
    const inv = { stick: 5, diamond: 27, ...wood };
    assert.strictEqual(goal('dia_pick').met({ inv, y: -51 }), want === no, 'but, ' + JSON.stringify(wood));
    assert.deepStrictEqual(await craftPick(inv), want, 'craft, ' + JSON.stringify(wood));
  }
});

// ── Sans pioche qui récolte le diamant ───────────────────────────────────────────────────────────
test('galerie à diamants de repli : elle demande la pioche à chaque pas', async () => {
  const sb = dispatch({ inv: { iron_pickaxe: 1, stone_pickaxe: 1 }, y: -54 });
  await sb.go('diamond_caves');
  assert.strictEqual(sb.gallery.canMine(), true);
  sb.inv.iron_pickaxe = 0;
  assert.strictEqual(sb.gallery.canMine(), false, 'la pioche en pierre ne récolte pas le diamant');
  sb.inv.diamond_pickaxe = 1;
  assert.strictEqual(sb.gallery.canMine(), true);
});

test('diaPickHere : la pioche en diamant est à portée de main, le bois n est pas pour une pioche en pierre', () => {
  const ask = (inv, objective = 'diamond') => {
    const sb = { inv, world: { objective: { type: objective } }, Object, buildCtxInv: () => inv, ctxExtra: () => ({ y: -54, worn: [] }), swallow: (c, e) => { throw e; },
      wantsDiamondPick: goals.wantsDiamondPick, wantsPickSticks: goals.wantsPickSticks, bot: {} };
    vm.createContext(sb);
    return vm.runInContext(fnSrc('diaPickHere') + '\ndiaPickHere()', sb);
  };
  assert.strictEqual(ask({ diamond: 4, stick: 2, crafting_table: 1 }), true);
  assert.strictEqual(ask({ diamond: 4, oak_log: 1, crafting_table: 1 }), true, 'les bâtons d abord');
  assert.strictEqual(ask({ diamond: 2, stick: 2, crafting_table: 1 }), false);
  assert.strictEqual(ask({ diamond: 4, stick: 2 }), false, 'pas de table : celle en pierre se refait comme avant');
  assert.strictEqual(ask({ diamond: 4, stick: 2, crafting_table: 1 }, 'iron_armor'), false, 'aucun but ne la ferait');
});

// ── Un but coupé n'est pas un but raté ───────────────────────────────────────────────────────────
test('but optionnel coupé ou en attente : pas mis de côté dix minutes (carte 3, bot 1 : un squelette)', () => {
  const sb = { Date, events: [], emit: (e) => sb.events.push(e), _optionalFailAt: new Map(), OPTIONAL_GOAL_HOLD_MS: 600000 };
  vm.createContext(sb);
  vm.runInContext(fnSrc('noteOptionalGoalResult') + fnSrc('optionalGoalHeld'), sb);
  const held = (r) => { sb._optionalFailAt.clear(); sb.noteOptionalGoalResult({ name: 'dia_pick_sticks', optional: true }, r); return sb.optionalGoalHeld({ name: 'dia_pick_sticks', optional: true }); };
  assert.strictEqual(held({ ok: false, reason: 'cancelled' }), false);
  assert.strictEqual(held({ ok: false, reason: 'recovering', wait: true }), false);
  assert.strictEqual(held({ ok: false, reason: 'no_wood:planks' }), true);
  assert.strictEqual(sb.events.length, 1);
});

test('du fer sous un lac : au premier sauvetage il le laisse et creuse au sec (siteC15/NethBot3, 25/12 : quatre plongeons, 8 min)', async () => {
  const P = require('./diamondPhase');
  const iron = (drowns) => {
    const sb = dispatch({ y: 63 });
    return Object.assign(sb, { isIronOreGather: P.isIronOreGather, ironGatherPlan: P.ironGatherPlan, noteIronGatherFail: P.noteIronGatherFail, _ironGatherFails: [], _exploreBusy: false, _lastDrownWarpAt: 5,
      ironCaveBeforeGather: async () => null, ironGatherBranch: async (g, plan) => { sb.calls.push([plan.action, sb._exploreBusy]); return { ok: true, got: 3 }; },
      gather: async (b, o, tok) => { sb.calls.push(['gather', tok.cancelled]); if (drowns) sb._lastDrownWarpAt = sb.t; return tok.cancelled ? { ok: true, got: 0, cancelled: true } : { ok: true, got: 3 }; } });
  };
  const dry = iron(false);
  assert.deepStrictEqual(await dry.go('iron_ore'), { ok: true, got: 3 });
  assert.deepStrictEqual([dry.calls, dry._ironGatherFails.length], [[['gather', false]], 0], 'au sec, rien ne change');
  const wet = iron(true);
  assert.deepStrictEqual(await wet.go('iron_ore'), { ok: true, got: 3 });
  assert.deepStrictEqual(wet.calls, [['gather', false], ['descend_then_branch', false]]);
  await wet.go('iron_ore');
  assert.deepStrictEqual(wet.calls[2], ['descend_then_branch', false], 'et il n y retourne pas');
  const cut = iron(true);
  cut.gather = async (b, o, tok) => { cut._lastDrownWarpAt = cut.t; cut.taskToken.cancelled = true; return { ok: true, got: 0, cancelled: tok.cancelled }; };
  assert.deepStrictEqual(await cut.go('iron_ore'), { ok: true, got: 0, cancelled: true });
  assert.deepStrictEqual(cut.calls, [], 'but coupé entre-temps : plus rien ne part');
});
