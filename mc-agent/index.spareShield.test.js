'use strict';
// LE BOUCLIER DE RECHANGE, CÂBLAGE (25/12). Le vrai texte d'index.js dans un bac à sable vm : la casse et l'échange dans le tick du garde, l'arbre à deux
// pas, les quatre buts dans runGoalSkill, la remontée, le bouclier refait entre deux cibles.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const goals = require('./goals');
const spareShield = require('./spareShield');
const shieldGuard = require('./shieldGuard');
const parry = require('./parry');
const duel = require('./duel');
const crowd = require('./crowd');
const creeperFight = require('./creeperFight');
const { isCreeperFusing } = require('./creeper');
const { auraTarget } = require('./aura');
const { shooterSees } = require('./skeletonResponse');
const { RANGED } = require('./reflexes');
const { trunksOf, trunkCost, pickTrunk } = require('./skills/fellTree');
const { deadBlockIsLive } = require('./skills/gather');
const { isNight, isDuskTime } = require('./skills/shelter');
const { isSurfaceSample } = require('./survey');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, what) => { const m = SRC.match(re); assert.ok(m, `${what} introuvable au niveau module`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:const|let) ${n} = [^\\n]*$`, 'm'), n);
const plain = (v) => JSON.parse(JSON.stringify(v));
const pocket = (inv) => Object.entries(inv).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count }));
const chain = goals.diamondChain(192);
const goal = (name) => chain.find((g) => g.name === name);
const V = (x, y, z) => ({ x, y, z, floored: () => V(Math.floor(x), Math.floor(y), Math.floor(z)) });

// ── B. La casse et l'échange, dans le tick du garde ──────────────────────────────────────────────
const GUARD_FNS = ['_skelBlockAt', 'skeletonSees', '_skelShield', 'shieldPulseRelease', 'wireShieldGuard', 'shieldOnArm', 'shieldFlight', 'arrowDue', 'underFire', 'shieldAim', 'noteArrow', 'noteBlow', 'blowDue',
  'parryTick', 'flightParryTick', 'shotComing', 'stillOnPurpose', 'spareShieldTick', 'shieldGuardTick'];
/** Le vrai garde au bouclier sur un faux bot dont `equip` déplace vraiment l'objet, juste après le tick comme les clics de mineflayer. */
function guard({ arm = true, bag = ['shield'], inv = { cobblestone: 9 }, skel = null } = {}) {
  const h = { equips: [], acts: [], events: [], refuse: false, eating: false, t: 1_700_000_000_000, slots: [], items: pocket(Object.assign(Object.fromEntries(bag.map((n) => [n, 1])), inv)) };
  h.slots[45] = arm ? { name: 'shield', count: 1 } : null;
  const ents = skel ? { 7: { id: 7, name: 'skeleton', type: 'hostile', metadata: { 8: 1 }, position: { ...skel, offset: (a, b, c) => ({ x: skel.x + a, y: skel.y + b, z: skel.z + c }) } } } : {};
  const bot = h.bot = {
    health: 20, entity: { id: 1, position: { x: 0, y: 64, z: 0 }, yaw: 0, onGround: true }, entities: ents, usingHeldItem: false, currentWindow: null, pvp: { target: null },
    inventory: { slots: h.slots, selectedItem: null, items: () => h.items }, pathfinder: { isMoving: () => false }, getControlState: () => false,
    blockAt: (v) => ({ boundingBox: v.y <= 63 ? 'block' : 'empty', shapes: [[0, 0, 0, 1, 1, 1]] }),
    activateItem() { h.acts.push('up'); this.usingHeldItem = true; }, deactivateItem() { h.acts.push('down'); this.usingHeldItem = false; },
    equip: async (it, dest) => { h.equips.push([it.name, dest]); await null; if (h.refuse) throw new Error('refusé'); h.items.splice(h.items.indexOf(it), 1); h.slots[45] = it; },
    lookAt: async () => {}, on() {}, _client: { on() {}, write() {} },
  };
  const sb = Object.assign({ bot, RANGED, shooterSees, Date: { now: () => h.t }, Math, Object, auraTarget, canSeeEntityNow: () => true, emit: (e) => h.events.push(e), swallow() {},
    vec3Lib: (x, y, z) => ({ x, y, z }), escapeMaster: () => null, _waterEscape: null, _respawnFlee: null, _creeperFlee: null, _crowd: null, creeperFight, isCreeperFusing, eatLockActive: () => h.eating,
    duel, crowd, duelBusy: () => false, duelActive: () => false, giftHoldsStill: () => false, skeletonRespond: () => ({}), bestWeapon: () => null, foeHeldName: () => null, _auraLastHitAt: 0,
    BLOW_COVER_MS: parry.COVER_MS, BLOW_STILL_MS: parry.STILL_MS, spareShield, buildCtxInv: goals.buildCtxInv }, shieldGuard, parry);
  vm.createContext(sb);
  vm.runInContext(`'use strict';
    ${constSrc('SKEL_RANGE')} ${constSrc('CREEPER_SCAN_RADIUS')}
    let _shieldRaised = false, _shieldGuardWant = false, _shieldWrappedBot = null, _shieldEquipAt = -Infinity, _shieldEmitAt = -Infinity, _shieldRaises = 0, _skelRushBusy = false;
    let _shieldThreats = [], _shieldReadAt = 0, _shieldRaisedAt = 0, _shieldBlows = [], _parry = null, _parryIdleMs = 0, _shieldLoweredAt = 0, _flightParry = null, _flightWhy = null, _pin = null;
    let _lifeGen = 1, _craftHands = 0;
    ${constSrc('_shieldWatch')} ${constSrc('_blowWatch')}
    ${['_armWatch', '_shieldBroken'].filter((n) => SRC.includes(` ${n} = `)).map(lineSrc).join('\n')}
    ${GUARD_FNS.filter((n) => SRC.includes(`function ${n}(`)).map(fnSrc).join('\n')}`, sb);
  h.set = (name, v) => vm.runInContext(`${name} = ${JSON.stringify(v)}`, sb);
  h.run = async (ms) => { for (let i = 0; i < ms; i += 50) { h.t += 50; vm.runInContext('shieldGuardTick()', sb); await new Promise(setImmediate); } };
  h.break = () => { h.slots[45] = null; bot.usingHeldItem = false; };
  h.broken = () => h.events.filter((e) => e.type === 'shield_broken').map(plain);
  return h;
}
const SWAP = ['shield', 'off-hand'];

test('cassé au bras, un autre dans le sac : enfilé au tick qui suit, sans attendre qu un tireur soit en vue', async () => {
  const h = guard({ inv: { oak_planks: 3, oak_log: 2, iron_ingot: 2, raw_iron: 5 } });
  await h.run(200);
  assert.deepStrictEqual([h.equips, h.events], [[], []]);
  h.break();
  await h.run(50);
  assert.deepStrictEqual([h.equips, h.broken()], [[SWAP], [{ type: 'shield_broken', y: 64, spare: 1, planks: 11, iron: 2, raw: 5 }]]);
  assert.strictEqual(h.slots[45].name, 'shield');
  await h.run(5000);
  assert.deepStrictEqual([h.equips.length, h.events.length], [1, 1], 'une trace par casse');
});

test('cassé levé, sous les flèches : le neuf est levé à son tour au tick d après', async () => {
  const h = guard({ skel: { x: 8, y: 64, z: 0 } });
  await h.run(50);
  assert.deepStrictEqual(h.acts, ['up']);
  h.break();
  await h.run(100);
  assert.deepStrictEqual([h.equips, h.acts], [[SWAP], ['up', 'down', 'up']], 'le serveur a lâché le bouclier cassé : il lui faut un nouvel ordre');
});

test('une bouchée, une fenêtre, des clics d établi, un objet au curseur : il finit, puis l enfile aussitôt', async () => {
  const hold = {
    'le verrou de repas': (h, on) => { h.eating = on; }, 'la bouchée': (h, on) => { h.bot.usingHeldItem = on; }, 'la fenêtre': (h, on) => { h.bot.currentWindow = on ? {} : null; },
    'l établi': (h, on) => h.set('_craftHands', on ? 1 : 0), 'le curseur': (h, on) => { h.bot.inventory.selectedItem = on ? { name: 'dirt' } : null; },
  };
  for (const [what, set] of Object.entries(hold)) {
    const h = guard();
    await h.run(100);
    h.break(); set(h, true);
    await h.run(2000);
    assert.deepStrictEqual([h.equips, h.broken().length], [[], 1], what);
    set(h, false);
    await h.run(50);
    assert.deepStrictEqual(h.equips, [SWAP], `${what}, fini`);
  }
});

test('en pleine charge sur un squelette aussi : l arme reste en main, seul le bras change', async () => {
  const h = guard();
  h.set('_skelRushBusy', true);
  await h.run(50); h.break(); await h.run(50);
  assert.deepStrictEqual(h.equips, [SWAP]);
});

test('une mort, un retrait dans le sac, un échange de mains : ni trace, ni échange', async () => {
  const dead = guard();
  await dead.run(50);
  dead.slots[45] = null; dead.items.length = 0; await dead.run(50);          // la poche se vide avant que les PV tombent
  dead.bot.health = 0; await dead.run(100);
  dead.set('_lifeGen', 2); dead.bot.health = 20; await dead.run(100);
  const off = guard({ bag: [] });
  await off.run(50); off.items.push(off.slots[45]); off.slots[45] = null; await off.run(100);
  const swap = guard({ bag: [] });
  await swap.run(50); swap.bot.inventory.selectedItem = swap.slots[45]; swap.slots[45] = null; await swap.run(50);
  swap.items.push(swap.bot.inventory.selectedItem); swap.bot.inventory.selectedItem = null; await swap.run(100);
  for (const [i, h] of [dead, off, swap].entries()) assert.deepStrictEqual([h.equips, h.events], [[], []], ['mort', 'retrait', 'échange'][i]);
});

test('pas de rechange : la trace le dit, et le prochain qui arrive dans le sac est enfilé aussitôt', async () => {
  const h = guard({ bag: [] });
  await h.run(50); h.break(); await h.run(3000);
  assert.deepStrictEqual([h.equips, h.broken().map((e) => e.spare)], [[], [0]]);
  h.items.push({ name: 'shield', count: 1 });
  await h.run(50);
  assert.deepStrictEqual(h.equips, [SWAP]);
});

test('échange refusé par le serveur : il recommence une seconde après', async () => {
  const h = guard();
  await h.run(50); h.refuse = true; h.break(); await h.run(1000);
  assert.strictEqual(h.equips.length, 1);
  h.refuse = false; await h.run(100);
  assert.deepStrictEqual([h.equips.length, h.slots[45] && h.slots[45].name], [2, 'shield']);
});

// ── C2. L'arbre à deux pas ───────────────────────────────────────────────────────────────────────
const NO_WOOD = { iron_pickaxe: 1, crafting_table: 1, stick: 4, iron_ingot: 1, cobblestone: 32 };
/** Un bot dehors et des arbres : `trees` = [x, y du pied, z]. */
function wood({ pos = [0.5, 64, 0.5], trees = [[10, 64, 0]], inv = NO_WOOD, arm = 'shield', night = false, objective = 'diamond', skyLight = 15 } = {}) {
  const logs = new Set(), ground = new Set(), slots = [];
  slots[45] = arm ? { name: arm } : null;
  for (const [x, y, z] of trees) { for (let k = 0; k < 5; k++) logs.add(`${x},${y + k},${z}`); ground.add(`${x},${y - 1},${z}`); }
  const sb = { Date: { now: () => sb.t }, Object, Math, Map, Number, t: 1e6, scans: 0, world: { objective: { type: objective } }, isNight: () => night, isSurfaceSample, trunksOf, trunkCost, pickTrunk, deadBlockIsLive,
    spareShield, pickWoodShort: goals.pickWoodShort, buildCtxInv: goals.buildCtxInv, standingTableBlock: () => null, swallow: (c, e) => { throw e; }, vec3Lib: V,
    bot: { entity: { position: V(...pos) }, inventory: { slots, items: () => pocket(inv) }, registry: { blocksByName: { oak_log: { id: 17, name: 'oak_log' }, dirt: { id: 3, name: 'dirt' } } },
      findBlocks: ({ maxDistance }) => { sb.scans++; const p = sb.bot.entity.position; return [...logs].map((k) => V(...k.split(',').map(Number))).filter((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= maxDistance); },
      blockAt: ({ x, y, z }) => { const k = `${x},${y},${z}`; return logs.has(k) ? { name: 'oak_log', boundingBox: 'block' } : ground.has(k) ? { name: 'grass_block', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty', skyLight }; } } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [lineSrc('WOOD_NEAR'), lineSrc('_woodNear'), fnSrc('shieldOnArm'), fnSrc('trunksNear'), fnSrc('woodNearNow')].join('\n'), sb);
  return [vm.runInContext('woodNearNow()', sb), sb.scans];
}

test('woodNear : le bois d un bouclier manque et un arbre est là, à douze secondes de marche le jour, cinq la nuit', () => {
  const near = (x, night) => wood({ trees: [[x, 64, 0]], night })[0];
  assert.deepStrictEqual([near(23), near(26), near(9, true), near(12, true)], [true, false, true, false]);
  assert.strictEqual(wood({ arm: null })[0], true, 'plus aucun bouclier');
});

test('woodNear : aucun relevé quand il ne servirait à rien', () => {
  const idle = { 'le bois est en poche': { inv: { ...NO_WOOD, oak_log: 2 } }, 'deux boucliers': { inv: { ...NO_WOOD, shield: 1 } }, 'au fond': { pos: [0.5, 40, 0.5] }, 'autre objectif': { objective: 'iron_armor' },
    'dans un tunnel de montagne': { pos: [0.5, 90, 0.5], trees: [[4, 90, 0]], skyLight: 0 } };
  for (const [why, o] of Object.entries(idle)) assert.deepStrictEqual(wood(o), [false, 0], why);
});

test('ctxExtra : l arbre à deux pas et la remontée due sont dans le contexte du planificateur', () => {
  const src = fnSrc('ctxExtra');
  assert.match(src, /^ {4}woodNear: typeof woodNearNow === 'function' && woodNearNow\(\),$/m);
  assert.match(src, /^ {4}shieldTrip: typeof shieldTripNow === 'function' && shieldTripNow\(\),$/m);
});

// ── Le vrai runGoalSkill ─────────────────────────────────────────────────────────────────────────
const DEEP = { iron_pickaxe: 1, crafting_table: 1, stick: 4, iron_ingot: 1, cobblestone: 32, furnace: 1, coal: 2 };
const DISPATCH_FNS = ['woodAhead', 'returnFed', 'optionalGoalHeld', 'lifeStale', 'dropStaleTask', 'lifeGuardOpts', '_botXZ', '_caveInvTier', 'woodTripWanted', 'shieldOnArm', 'shieldCtx', 'shieldTripNow', 'shieldWood',
  'woodCtx', 'woodHeld', 'logsWanted', 'goalCount', 'goalCtx', '_invTotal', 'cookIron', 'nightSkipGoal', 'runGoalSkill'];
/** Un bot en phase diamant, bouclier cassé depuis 40 s. `hunt(sb)` : ce que la chasse d'avant la descente fait au bot. */
function dispatch({ inv = DEEP, arm = null, y = -47, tod = 6000, near = false, hunt = null, mates = [], set = null } = {}) {
  const slots = [];
  slots[45] = arm ? { name: arm } : null;
  const sb = { Object, Math, Number, Array, Promise, Map, Date: { now: () => sb.t }, t: 1e9, inv: { ...inv }, slots, near, mates, veto: null, events: [], sent: [], calls: [], crafted: [], smelted: null, foes: [], args: {}, NO_GIVE: true, HOME_WORK: 'work',
    world: { objective: { type: 'diamond' } }, taskToken: { cancelled: false }, _lifeGen: 1, _workSet: true, _workPos: { x: 0, z: 0 }, _needsWoodTrip: false, _lastWoodTripAt: -1e9, _shieldBroken: { at: 1e9 - 40000, life: 1 }, _shieldTripAt: -Infinity,
    _stairDepth: 0, _drySteerTries: 3, _descendWaterFails: 0, _diamondHuntBusy: false, _optionalFailAt: new Map(), OPTIONAL_GOAL_HOLD_MS: 600000, DONOR_FUEL: new Set(), FUEL_GOALS: new Set(), TORCH_EVERY: 12, STOCK_POINTS: 12,
    HUNT_COOK_TIMEOUT_MS: 0, FOOD_TRIP_MS: 0, FOOD_TRIP_LONG_EXTRA_MS: 0, COOK_LOT_HARD_MS: 0, caveHuntSkip: {}, caveHuntStrikes: {}, _nightDeferAt: {}, HOLD_HP: 6,
    spareShield, isNight, isDuskTime, presence: { list: () => { sb.listed = (sb.listed || 0) + 1; return sb.mates; } }, safeHomeVeto: () => sb.veto, craftableFromPocket: () => false, standingTableBlock: () => null, _wornArmor: () => new Set(['iron_helmet']),
    _furnaceJob: null, _furnaceJobBusy: false, furnaceJobNear: () => false, batteryHere: () => ({}), batteryPlan: () => null, ironAidSmeltCount: () => 0, mountainIronForPlanner: () => null, ironCaveForPlanner: () => null,
    smeltWithFurnace: async (...a) => { sb.smelted = plain(a); return { ok: true }; }, craftSmart: async (a) => { sb.crafted.push(plain(a)); sb.inv.shield = (sb.inv.shield || 0) + 1; return { ok: true }; },
    safeWarpHome: async (h) => { sb.sent.push(h); sb.bot.entity.position = V(0.5, 64, 0.5); }, foesInSight: () => sb.foes, nightTuckedNow: () => false, nightUndergroundNow: () => false, nightGateNote() {},
    emit: (e) => sb.events.push(plain(e)), swallow: (c, e) => { throw e; }, sleep: async () => {}, stopMotion() {}, isInWater: () => false, nightLockdownNow: () => false,
    withTimeout: async (p) => p, armorUp: async () => {}, ensureTorches: async () => {}, applyDescendHeading: async () => {},
    boundedTask: async (f, ms, o) => { sb.calls.push([o.name, ms, !!o.own]); return f(sb.taskToken); }, gatherWoodSafely: async (a) => { sb.cut = plain(a); return { ok: true, got: 2 }; },
    foodPoints: () => (sb.fed ? 20 : 0), huntSawNoPrey: () => false, descentFoodGateCheck: () => true, workNest: () => null, healDueNow: () => false, returnToWork: async (why) => { sb.sent.push(why); return true; },
    huntCookGoal: async () => { sb.fed = true; if (hunt) hunt(sb); return { ok: true }; },
    homewarp: { bookmark: () => true, goHome: (b, h) => { sb.sent.push(h); sb.bot.entity.position = V(0.5, -47, 0.5); } }, awaitWarp: async () => {}, _loadDeepWork: () => null, _recentDeathPositions: () => [],
    deepWorkWarpPlan: () => ({ warp: false }), _noteWorkDepth() {}, descendDiagonal: async () => { sb.calls.push(['descend']); return { ok: true, cancelled: true }; },
    chainFor: goals.chainFor, diamondTargetOf: goals.diamondTargetOf, firstUnmet: goals.firstUnmet, buildCtxInv: goals.buildCtxInv, galleryY: goals.galleryY,
    ctxExtra: () => ({ y: sb.bot.entity.position.y, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], swordsGood: ['iron_sword'], offhand: slots[45] ? slots[45].name : null, woodNear: sb.near }),
    bot: { username: 'NethBot1', health: 20, food: 20, time: { timeOfDay: tod }, registry: { blocksByName: { oak_log: { id: 17 }, birch_log: { id: 18 }, dirt: { id: 3 } } }, findBlock: () => { throw new Error('pas de recherche d arbres au loin'); },
      equip: async (it) => { slots[45] = it; sb.inv.shield--; }, entity: { position: V(0.5, y, 0.5) }, inventory: { slots, items: () => pocket(sb.inv) } } };
  if (set) Object.assign(sb, set);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [constSrc('WOOD_GOALS'), constSrc('WOOD_TRIP_NEVER_SKILLS'), lineSrc('WOOD_NEAR'), lineSrc('_woodAheadAt'), ...DISPATCH_FNS.map(fnSrc)].join('\n'), sb);
  sb.call = (src) => vm.runInContext(src, sb);
  sb.go = async (name) => { sb.g = goal(name); return plain(await sb.call('runGoalSkill(g, 1)')); };
  sb.up = (name) => { sb.g = goal(name); return sb.call('woodTripWanted(g)'); };
  sb.trip = () => sb.call('shieldTripNow()');
  return sb;
}

// ── A. Les buts, un par un ───────────────────────────────────────────────────────────────────────
test('dia_spare_shield : la table reste debout ; enfilé si le bras est vide, sinon gardé dans le sac', async () => {
  const bare = dispatch({ y: 64 }), armed = dispatch({ y: 64, arm: 'shield' });
  for (const sb of [bare, armed]) assert.deepStrictEqual(await sb.go('dia_spare_shield'), { ok: true });
  assert.deepStrictEqual(bare.crafted, [{ name: 'shield', count: 1, _stay: true }]);
  assert.deepStrictEqual([bare.slots[45].name, bare.inv.shield, armed.inv.shield], ['shield', 0, 1]);
});

test('la fonte : un seul fer pour le bouclier, au charbon s il y en a (les planches sont les siennes) ; quatre dans le lot qui le paie', async () => {
  const smelt = async (name, inv, o) => { const sb = dispatch({ inv: { ...DEEP, iron_ingot: 0, ...inv }, ...o }); await sb.go(name); return sb.smelted.slice(2); };
  assert.deepStrictEqual(await smelt('dia_shield_smelt', { raw_iron: 5, oak_planks: 6 }), [1, ['coal', 'charcoal']]);
  assert.deepStrictEqual(await smelt('dia_shield_smelt', { raw_iron: 5, oak_planks: 7, coal: 0 }), [1, null], 'sans charbon : le combustible de toujours');
  assert.deepStrictEqual(await smelt('dia_spare_smelt', { raw_iron: 5, oak_planks: 6 }, { arm: 'shield' }), [4, null]);
  assert.deepStrictEqual(await smelt('dia_spare_smelt', { raw_iron: 5, oak_planks: 6, shield: 1 }, { arm: 'shield' }), [3, null]);
  const first = { iron_pickaxe: 0, raw_iron: 6, furnace: 4 };
  assert.deepStrictEqual(await smelt('iron_ingot', first, { arm: 'shield', y: 64 }), [4, null]);
  assert.deepStrictEqual(await smelt('iron_ingot', { ...first, iron_ingot: 1 }, { arm: 'shield', y: 64 }), [3, null], 'ce qui manque, pas un de plus');
  assert.deepStrictEqual(await smelt('iron_ingot', { ...first, shield: 1 }, { arm: 'shield', y: 64 }), [3, null]);
});

test('dia_shield_wood : l arbre d à côté, une minute au plus, jamais une expédition', async () => {
  const sb = dispatch({ y: 64, near: true });
  assert.deepStrictEqual(await sb.go('dia_shield_wood'), { ok: true, got: 2 });
  assert.deepStrictEqual(sb.cut, { name: ['oak_log', 'birch_log'], count: 2, maxDistance: 28, explore: false, fell: true });
  assert.deepStrictEqual([sb.calls, sb.sent], [[['dia_shield_wood', 60000, true]], []], 'sous son propre jeton : la coupe s arrête avec lui');
  const deep = dispatch({ y: -47 });
  assert.deepStrictEqual([await deep.go('dia_shield_wood'), deep.cut], [{ ok: false, reason: 'not_up' }, undefined], 'pas de recherche d arbre sous terre');
});

test('la nuit, l arbre d à côté seulement si rien n est en vue ; le jour, un monstre au loin ne l empêche pas', () => {
  const skip = (o, name) => { const sb = dispatch({ y: 64, ...o }); sb.foes = o.foes || []; sb.g = goal(name || 'dia_shield_wood'); return sb.call('nightSkipGoal(g, null)'); };
  const foes = [{ name: 'zombie', dist: 20 }];
  assert.deepStrictEqual([skip({ tod: 15000 }), skip({ tod: 15000, foes }), skip({ foes }), skip({ tod: 15000, foes }, 'dia_spare_shield')], [false, true, false, false]);
});

// ── C2. Avant de redescendre ─────────────────────────────────────────────────────────────────────
test('la chasse l a mené au milieu des arbres : la main au planificateur, le bois du bouclier avant la descente', async () => {
  const trees = dispatch({ y: 64, arm: 'shield', hunt: (sb) => { sb.near = true; } });
  assert.deepStrictEqual([await trees.go('descend_y54'), trees.sent], [{ held: 'dia_shield_wood' }, []]);
  const bare = dispatch({ y: 64, arm: 'shield' });
  assert.deepStrictEqual([(await bare.go('descend_y54')).viaHome, bare.sent], [true, ['work']], 'pas d arbre : il descend');
});

test('monté manger du fond : le bois du bouclier se prend avant /home work, une fois par deux minutes', async () => {
  const sb = dispatch({ y: 64, near: true });
  assert.deepStrictEqual([await sb.call('returnFed(false)'), sb.sent, sb.events.map((e) => [e.type, e.goal])], [false, [], [['wood_ahead', 'dia_shield_wood']]]);
  assert.deepStrictEqual([await sb.call('returnFed(false)'), sb.sent], [true, ['food']], 'le but n a pas pu se faire : au travail');
  const has = dispatch({ y: 64, near: true, inv: { ...DEEP, oak_log: 2, iron_ingot: 0 } });
  assert.deepStrictEqual([await has.call('returnFed(false)'), has.sent], [true, ['food']], 'le bois est en poche');
});

// ── C3. La remontée volontaire ───────────────────────────────────────────────────────────────────
test('la remontée : /home safe par la mécanique de wood_trip, puis l arbre ; rien rapporté, pas une autre avant dix minutes', async () => {
  const sb = dispatch();
  assert.strictEqual(sb.trip(), true);
  assert.deepStrictEqual(await sb.go('dia_shield_trip'), { ok: true, got: 2 });
  assert.deepStrictEqual([sb.sent, sb.events], [['safe'], [{ type: 'wood_trip', goal: 'dia_shield_trip', y: -47, why: 'wood_goal' }, { type: 'wood_batch', goal: 'dia_shield_trip', logs: 2, held: 0 }]]);
  assert.deepStrictEqual([sb.cut.maxDistance, sb.cut.explore, sb.calls], [48, false, [['dia_shield_trip', 60000, true]]]);
  const again = (ms) => { sb.bot.entity.position = V(0.5, -47, 0.5); sb.t += ms; return sb.trip(); };
  assert.deepStrictEqual([again(9 * 60000), again(2 * 60000)], [false, true]);
});

test('la remontée n est pas due : ni la nuit, ni sans signet, ni un équipier en détresse, ni la base campée', () => {
  const T = 1e9, mate = (o) => ({ mates: [{ name: 'NethBot2', role: 'worker', at: T - 5000, ...o }] });
  const no = { 'la nuit': { tod: 14000 }, 'au crépuscule': { tod: 12500 }, 'heure inconnue': { tod: null }, 'pas de signet': { set: { _workSet: false } }, 'cassé il y a vingt secondes': { set: { _shieldBroken: { at: T - 20000, life: 1 } } },
    'cassé dans une autre vie': { set: { _shieldBroken: { at: T - 40000, life: 0 } } }, 'jamais cassé': { set: { _shieldBroken: null } }, 'la base est campée': { set: { veto: { veto: true } } }, 'un autre objectif': { set: { world: { objective: { type: 'iron_armor' } } } },
    'avec les commandes d admin': { set: { NO_GIVE: false } }, 'un équipier se meurt de faim': mate({ sos: { at: T, level: 1 } }), 'un équipier sans pioche': mate({ noPick: T - 9000 }),
    'un bouclier au bras': { arm: 'shield' }, 'un bouclier dans le sac': { inv: { ...DEEP, shield: 1 } }, 'de quoi le refaire ici': { inv: { ...DEEP, oak_planks: 6 } }, 'pas un fer': { inv: { ...DEEP, iron_ingot: 0 } }, 'déjà en haut': { y: 66 } };
  for (const [why, o] of Object.entries(no)) assert.strictEqual(dispatch(o).trip(), false, why);
  for (const [why, o] of Object.entries({ 'un appel vieux de deux minutes': mate({ at: T - 120000, sos: {} }), 'un cartographe': mate({ role: 'mapper', sos: {} }), 'le mien': mate({ name: 'NethBot1', sos: {} }) })) assert.strictEqual(dispatch(o).trip(), true, why);
  const calm = dispatch({ set: { _shieldBroken: null } });
  calm.trip();
  assert.strictEqual(calm.listed, undefined, 'la liste des équipiers prend un verrou : jamais lue pour rien');
});

test('les trois autres buts ne remontent jamais, même quand un bois refusé a armé le trajet', () => {
  const sb = dispatch({ set: { _needsWoodTrip: true } });
  assert.deepStrictEqual(['dia_shield_wood', 'dia_shield_smelt', 'dia_spare_shield', 'dia_shield_trip', 'logs'].map(sb.up), [false, false, false, true, true]);
});

// ── C1. Refait sur place, entre deux cibles ──────────────────────────────────────────────────────
/** Le vrai shieldCraftTick ; `runGoalSkill` cuit et fabrique dans la poche. */
function remake({ inv = { ...DEEP, oak_log: 4 }, arm = null, y = -47, set = null } = {}) {
  const slots = [];
  slots[45] = arm ? { name: arm } : null;
  const sb = { Object, Math, Number, Date: { now: () => sb.t }, t: 1e9, inv: { ...inv }, ran: [], events: [], during: [], tok: { cancelled: false }, foes: [], busy: null, lowHp: false, wet: false, fail: null,
    world: { objective: { type: 'diamond' } }, _lifeGen: 1, _armorBusy: false, _skillInFlight: 1, FORGE_FOE_DIST: 12, spareShield, buildCtxInv: goals.buildCtxInv, _wornArmor: () => new Set(), standingTableBlock: () => null, _furnaceJob: null, furnaceJobNear: () => false,
    foesInSight: () => sb.foes, handBusy: () => sb.busy, craftLowHpBlocked: () => sb.lowHp, isInWater: () => sb.wet, plugStep: async (g) => { sb.during.push('plug:' + g); }, swallow: (c, e) => { throw e; }, emit: (e) => sb.events.push(plain(e)),
    boundedTask: async (f, ms, o) => { sb.during.push([o.name, ms, !!o.own, sb._armorBusy, sb._skillInFlight]); return f({ cancelled: false }); },
    runGoalSkill: async (g) => {
      sb.ran.push(plain(g)); sb.t += 5000;
      if (sb.fail) return { ok: false, reason: sb.fail };
      if (g.skill === 'smeltIron') { sb.inv.raw_iron--; sb.inv.iron_ingot = (sb.inv.iron_ingot || 0) + 1; } else { sb.inv.iron_ingot--; slots[45] = { name: 'shield' }; }
      return { ok: true };
    },
    bot: { currentWindow: null, entity: { position: V(0.5, y, 0.5), onGround: true }, inventory: { slots, items: () => pocket(sb.inv) } } };
  if (set) set(sb);
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [lineSrc('_shieldCraftAt'), ...['shieldOnArm', 'woodCtx', 'shieldCtx', 'shieldStepNow', 'shieldCraftTick'].map(fnSrc)].join('\n'), sb);
  sb.tick = () => vm.runInContext('shieldCraftTick(tok)', sb);
  return sb;
}

test('siteC10/NethBot2, 15,9 min : quatre bûches et un fer brut ; cuit puis refait sur place, sans attendre la fin de la chasse', async () => {
  const sb = remake({ inv: { ...DEEP, iron_ingot: 0, raw_iron: 1, oak_log: 4 } });
  await sb.tick();
  assert.deepStrictEqual(sb.ran, [{ name: 'dia_shield_smelt', skill: 'smeltIron', here: true, args: { count: 1 } }, { name: 'dia_spare_shield', skill: 'craft', here: true, args: { name: 'shield', count: 1, _inPlace: true } }]);
  assert.deepStrictEqual(sb.events, [{ type: 'shield_remade', ok: true, y: -47, steps: 2, took_ms: 10000 }]);
  assert.deepStrictEqual(sb.during, ['plug:shield', ['shield', 60000, true, true, 2], ['shield', 60000, true, true, 2]], 'fermé d abord ; ni forge ni /tpa d équipe pendant ce temps');
  assert.deepStrictEqual([sb._armorBusy, sb._skillInFlight], [false, 1]);
  for (const s of ['dia_shield_smelt', 'dia_spare_shield']) assert.strictEqual(goal(s).skill, sb.ran.find((g) => g.name === s).skill);
  await sb.tick();
  assert.strictEqual(sb.ran.length, 2, 'refait : plus rien à faire');
});

test('jamais avec un monstre au contact, les mains prises, dans l eau, en l air, blessé ; ni pour une simple rechange', async () => {
  const no = { 'un monstre en vue à dix blocs': (sb) => { sb.foes = [{ dist: 10 }]; }, 'un duel': (sb) => { sb.busy = 'duel'; }, 'une fenêtre': (sb) => { sb.bot.currentWindow = {}; }, 'dans l eau': (sb) => { sb.wet = true; }, 'en l air': (sb) => { sb.bot.entity.onGround = false; },
    'trop blessé': (sb) => { sb.lowHp = true; }, 'sa tâche est coupée': (sb) => { sb.tok.cancelled = true; }, 'un autre objectif': (sb) => { sb.world.objective.type = 'iron_armor'; }, 'pas de bois': (sb) => { sb.inv.oak_log = 0; }, 'un bouclier dans le sac': (sb) => { sb.inv.shield = 1; } };
  for (const [why, set] of Object.entries(no)) { const sb = remake({ set }); await sb.tick(); assert.deepStrictEqual([sb.ran, sb.events, sb.during], [[], [], []], why); }
  const spare = remake({ arm: 'shield' });
  await spare.tick();
  assert.deepStrictEqual(spare.ran, [], 'il en a un au bras : le planificateur fera l autre');
  const far = remake({ set: (sb) => { sb.foes = [{ dist: 13 }]; } });
  await far.tick();
  assert.strictEqual(far.ran.length, 1);
});

test('raté : trois minutes avant de recommencer, la raison dans la trace', async () => {
  const sb = remake({ set: (s) => { s.fail = 'no_table:no_space'; } });
  await sb.tick(); await sb.tick();
  assert.deepStrictEqual([sb.ran.length, sb.events], [1, [{ type: 'shield_remade', ok: false, y: -47, steps: 1, reason: 'no_table:no_space', took_ms: 5000 }]]);
  sb.t += 175000; await sb.tick();
  assert.strictEqual(sb.ran.length, 1);
  sb.t += 6000; await sb.tick();
  assert.strictEqual(sb.ran.length, 2);
  const cut = remake({ set: (s) => { s.fail = 'cancelled'; } });
  await cut.tick(); await cut.tick();
  assert.strictEqual(cut.ran.length, 2, 'coupé : pas raté');
});

test('entre deux diamants et en galerie : le four, le bouclier, puis la forge', async () => {
  const seen = [];
  const sb = { tok: { cancelled: false }, furnaceJobTick: async () => seen.push('four'), shieldCraftTick: async (t) => seen.push(t === sb.tok ? 'bouclier' : '?'), mineForgeTick: async () => seen.push('forge'), swallow: (c, e) => { throw e; } };
  vm.createContext(sb);
  await vm.runInContext(fnSrc('caveGearTick') + '\ncaveGearTick(tok)', sb);
  assert.deepStrictEqual(seen, ['four', 'bouclier', 'forge']);
  const src = fnSrc('branchSurvivalTick');
  assert.ok(src.indexOf('await shieldCraftTick(') > 0 && src.indexOf('await shieldCraftTick(') < src.indexOf('await mineForgeTick('));
});

// ── Le vrai craft ────────────────────────────────────────────────────────────────────────────────
/** Un bouclier avec cette poche, par le vrai plan d'intermédiaires, le vrai withCraftingTable et le vrai craft de mineflayer. → [boucliers, poche] */
async function craftShield(items) {
  const { craftItem, tablePlan } = require('./skills/craft');
  const { Vec3 } = require('vec3');
  const products = ['oak', 'birch', 'spruce'].map((e) => e + '_planks').concat('crafting_table', 'shield');
  const bot = require('./skills/craftRealBench').makeBot(Object.entries(items).filter(([, n]) => n > 0), { products });
  let table = null;
  bot.findBlock = () => table;
  bot.blockAt = () => null;
  const sb = { Object, Date, Number, bot, tablePlan, planksPlan: require('./planks').planksPlan, planIntermediates: require('./craftPlan').planIntermediates, woodCountFallback: require('./craftPlan').woodCountFallback, buildCtxInv: goals.buildCtxInv,
    craftItem: (b, o) => craftItem(b, { ...o, _sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))) }), craftHands: (f) => f(), blacklistBadTable() {}, _badTables: new Set(), TABLE_REACH: 6, tableSeekDist: () => 6, _nearestTable: () => null,
    waitForBlock: async () => true, sleep: async () => {}, makeRoomForTableReclaim: async () => {}, reclaimBlock: async () => {}, recycleNearbyTable: async () => null, emit() {}, _standingTable: null,
    placeBlockNear: async () => { table = { name: 'crafting_table', position: new Vec3(1, 0, 0) }; return { ok: true, pos: table.position }; } };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [constSrc('CRAFT_PLAN_MAX_STEPS'), ...['withCraftingTable', '_craftPrereqs', '_craftSmartRaw'].map(fnSrc)].join('\n'), sb);
  await vm.runInContext("_craftSmartRaw({ name: 'shield', count: 1, _stay: true })", sb);
  const left = goals.buildCtxInv(bot);
  return [left.shield || 0, left];
}

test('ce que la règle dit possible l est : le bouclier sort, la table et les quatre bâtons restent', async () => {
  const base = { iron_pickaxe: 1, iron_ingot: 1, crafting_table: 1, stick: 4 };
  const good = [{ oak_log: 2 }, { oak_planks: 2, oak_log: 1 }, { oak_planks: 5, birch_log: 2 }, { crafting_table: 0, oak_planks: 10 }, { crafting_table: 0, oak_log: 3 }, { stick: 0, oak_planks: 8 }, { stick: 1, oak_planks: 6, birch_planks: 2 }];
  for (const o of good) {
    const inv = { ...base, ...o }, why = JSON.stringify(o);
    assert.strictEqual(spareShield.craftDue({ inv, offhand: 'shield', y: 64 }), true, 'règle, ' + why);
    const [made, left] = await craftShield(inv);
    const planks = Object.entries(left).filter(([n]) => n.endsWith('_planks')).map(([, n]) => 4 * Math.floor(n / 2)).concat(0);
    assert.deepStrictEqual([made, left.crafting_table || 0, (left.stick || 0) + Math.max(...planks) >= 4], [1, 1, true], 'craft, ' + why);
  }
});

test('six planches de bouleau et quatre de chêne sans table : la table prend le bouleau, la règle le sait', async () => {
  const inv = { iron_pickaxe: 1, iron_ingot: 1, stick: 4, birch_planks: 6, oak_planks: 4 };
  assert.strictEqual(spareShield.craftDue({ inv, offhand: 'shield', y: 64 }), false);
  assert.strictEqual((await craftShield(inv))[0], 0);
});

// ── Un but coupé n'est pas un but raté ───────────────────────────────────────────────────────────
test('but optionnel coupé ou en attente : pas mis de côté dix minutes', () => {
  const sb = { Date, events: [], emit: (e) => sb.events.push(e), _optionalFailAt: new Map(), OPTIONAL_GOAL_HOLD_MS: 600000 };
  vm.createContext(sb);
  vm.runInContext(fnSrc('noteOptionalGoalResult') + fnSrc('optionalGoalHeld'), sb);
  const held = (r) => { sb._optionalFailAt.clear(); sb.noteOptionalGoalResult(goal('dia_spare_shield'), r); return sb.optionalGoalHeld(goal('dia_spare_shield')); };
  assert.deepStrictEqual([held({ ok: false, reason: 'cancelled' }), held({ ok: false, reason: 'recovering', wait: true }), held({ ok: false, reason: 'no_wood:planks' })], [false, false, true]);
});
