'use strict';
// LA ROCHE SE CREUSE À LA PIERRE (25/12 ; huit parties longues, 24 bots) : 21 pioches en fer cassées en phase diamant, toutes après la
// dernière en pierre, jamais refaite tant qu'il restait du fer. siteE7/NethBot1 : 250 coups en 5 min, neuf bâtons et de l'ardoise plein le sac.
// Le vrai pathfinder avec de vrais objets, puis les lignes et les fonctions d'index.js dans un bac à sable vm.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { pathfinder, Movements } = require('mineflayer-pathfinder');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);
const Item = require('prismarine-item')(registry);

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re) => { const m = SRC.match(re); assert.ok(m, `${re} introuvable dans index.js`); return m[0]; };
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
const GEAR = grab(/^const \{ Y_OPT, .*\} = require\('\.\/gear'\);$/m);

// ── Le pathfinder ────────────────────────────────────────────────────────────────────────────────────
const item = (name, used = 0) => Item.fromNotch({ itemCount: 1, itemId: registry.itemsByName[name].id, components: used ? [{ type: 'damage', data: used }] : [], removeComponents: [] });
const block = (name) => Object.assign(Block.fromStateId(registry.blocksByName[name].defaultState, 0), { position: new Vec3(3, 64, 0) });

/** Un bot équipé par les lignes d'index.js, dans leur ordre, et par le vrai chargeur de plugins. */
function walker(items) {
  const bot = new EventEmitter();
  Object.assign(bot, { registry, entities: {}, entity: { position: new Vec3(0.5, 64, 0.5), effects: {} }, inventory: { items: () => items }, blockAt: () => block('stone') });
  require('mineflayer/lib/plugin_loader')(bot, {});
  const plugins = SRC.match(/^bot\.loadPlugin\((?:pathfinder|\(b\) => installPickRule\(b\))\);/mg);
  vm.runInNewContext([GEAR, ...plugins].join('\n'), { bot, pathfinder, require });
  bot.emit('inject_allowed');
  return bot;
}

test('le pathfinder prend la pierre pour la roche, le fer pour l ardoise et les minerais ; le reste ne change pas', () => {
  const [IRON, STONE, GOLD, DIAMOND] = ['iron', 'stone', 'golden', 'diamond'].map((k) => k + '_pickaxe');
  for (const [bag, name, want] of [
    [[[IRON], [STONE]], 'stone', STONE],
    [[[IRON], [STONE]], 'deepslate', IRON],
    [[[IRON, 200], [STONE]], 'deepslate', STONE],
    [[[IRON, 200], [STONE]], 'deepslate_diamond_ore', IRON],
    [[[IRON], [STONE], [DIAMOND]], 'stone', DIAMOND],
    [[[IRON], [STONE], [GOLD]], 'stone', GOLD],
    [[[IRON], [STONE], ['iron_axe']], 'oak_log', 'iron_axe'],
    [[[IRON], [STONE], ['iron_shovel']], 'dirt', 'iron_shovel'],
    [[[IRON, 240]], 'stone', IRON],
  ]) {
    const items = bag.map((a) => item(...a));
    assert.strictEqual(walker(items).pathfinder.bestHarvestTool(block(name)).name, want, `${name} avec ${bag.join(' + ')}`);
  }
});

test('le trajet se paie au prix de l outil qui creusera', () => {
  const cost = (...names) => new Movements(walker(names.map((n) => item(n)))).safeOrBreak(block('stone'), []);
  assert.ok(cost('iron_pickaxe') < cost('stone_pickaxe'));
  assert.strictEqual(cost('iron_pickaxe', 'stone_pickaxe'), cost('stone_pickaxe'));
});

// ── La pioche refaite sur place ──────────────────────────────────────────────────────────────────────
/** `bag` : [nom, nombre, coups restants]. Un craft prend sa matière comme en jeu, et poser la table tourne la tête. */
function sandbox(bag, o = {}) {
  const items = bag.map(([name, count = 1, left = 250]) => ({ name, count, maxDurability: 250, durabilityUsed: 250 - left }));
  const give = (name, count) => { const i = items.find((q) => q.name === name); if (i) i.count += count; else items.push({ name, count }); };
  const take = (re, count) => { const i = items.find((q) => re.test(q.name) && q.count >= count); if (!i) return false; i.count -= count; if (!i.count) items.splice(items.indexOf(i), 1); return true; };
  const sb = {
    require, clock: { t: 1_800_000_000_000 }, Date: { now: () => sb.clock.t }, events: [], crafted: [], take, hand: null, flee: null, foe: false, wet: false, hurt: false,
    count: (name) => items.reduce((s, i) => s + (i.name === name ? i.count : 0), 0),
    bot: { inventory: { items: () => items }, entity: { yaw: 1 }, look: async (yaw) => { sb.bot.entity.yaw = yaw; } }, emit: (e) => sb.events.push(Object.assign({}, e)), withTimeout: (p) => p,
    escapeMaster: () => sb.flee, handBusy: () => sb.hand, craftCombatNow: () => sb.foe, isInWater: () => sb.wet, craftLowHpBlocked: () => sb.hurt,
    tableAndSticks: require('./planks').tableAndSticks, standingTableBlock: () => o.table !== false, buildCtxInv: () => Object.fromEntries(items.map((i) => [i.name, sb.count(i.name)])),
    _skelRushBusy: false, _imminentBusy: false, _escaping: false, goalHeld: () => false, _creeperHold: {}, _waterLock: { holder: () => null },
    craftSmart: async (a) => {
      sb.crafted.push(a.name + (a._inPlace ? ' ici' : ''));
      if (a.name === 'stick') { if (take(/_planks$/, 2) || take(/_log$/, 1)) give('stick', 4); return { ok: true }; }
      if (o.noTable) return { ok: false, reason: 'no_table:no_wood_for_table' };
      sb.bot.entity.yaw = 3;
      if (take(/^cobble/, 3) && take(/^stick$/, 2)) give('stone_pickaxe', 1);
      return { ok: true };
    },
  };
  vm.createContext(sb);
  vm.runInContext(["'use strict';", GEAR, grab(/^let _lastPickRebuildWhy = [^;]+;/m), fnSrc('_caveAlert'), fnSrc('rebuildPickHere')].join('\n'), sb);
  return sb;
}
const LOW = (...more) => [['iron_pickaxe', 1, 50], ['cobbled_deepslate', 3], ...more];

test('fer à 50 coups, quatre bâtons, trois pierres : pioche en pierre faite ici, et deux bâtons gardés pour celle en diamant', async () => {
  const sb = sandbox(LOW(['stick', 4]));
  assert.strictEqual(await sb.rebuildPickHere('cave_next'), true);
  assert.deepStrictEqual([sb.crafted, sb.count('stone_pickaxe'), sb.count('stick')], [['stone_pickaxe ici'], 1, 2]);
  assert.strictEqual(await sb.rebuildPickHere('cave_next'), true);
  assert.deepStrictEqual(sb.events, [{ type: 'pick_rebuilt', where: 'cave_next', why: 'iron_low', left: 50 }], 'une fois faite, plus rien');
});

test('plus de 60 coups, ou un filon à prendre : rien', async () => {
  for (const [left, made] of [[200, 0], [61, 0], [60, 1]]) {
    const sb = sandbox([['iron_pickaxe', 1, left], ['cobblestone', 9], ['stick', 4]]);
    assert.strictEqual(await sb.rebuildPickHere('cave_legs'), true);
    assert.deepStrictEqual([sb.crafted.length, sb.events.length], [made, made], `${left} coups`);
  }
  const vein = sandbox(LOW(['stick', 4]));
  assert.strictEqual(await vein.rebuildPickHere('vein', { ore: true }), true);
  assert.deepStrictEqual([vein.crafted, vein.events], [[], []]);
});

test('deux bâtons seulement : gardés, `true` quand même, une ligne en vingt cibles ; le fer casse, ils servent aussitôt', async () => {
  const sb = sandbox(LOW(['stick', 2], ['oak_planks', 1], ['birch_planks', 1]));
  for (let k = 0; k < 20; k++) { assert.strictEqual(await sb.rebuildPickHere('cave_next', { calm: true }), true); sb.clock.t += k < 10 ? 60000 : 1000; }
  assert.deepStrictEqual([sb.crafted, sb.count('stick')], [[], 2]);
  assert.deepStrictEqual(sb.events.map((e) => [e.type, e.reason, e.why]), [['pick_rebuild_failed', 'no_matter', 'iron_low']]);
  sb.take(/^iron_pickaxe$/, 1);
  assert.strictEqual(await sb.rebuildPickHere('cave_legs'), true);
  assert.deepStrictEqual([sb.crafted, sb.count('stick')], [['stone_pickaxe'], 0]);
});

test('les bâtons qui manquent : deux planches de la même essence, ou une bûche', async () => {
  for (const wood of [['oak_planks', 2], ['birch_log', 1]]) {
    const sb = sandbox(LOW(['stick', 2], wood));
    assert.strictEqual(await sb.rebuildPickHere('gallery', { calm: true }), true);
    assert.deepStrictEqual([sb.crafted, sb.count('stick')], [['stick', 'stone_pickaxe ici'], 4], wood[0]);
  }
});

test('sans table, quatre planches et deux bâtons : le bois de la pioche en diamant reste entier', async () => {
  const sb = sandbox(LOW(['stick', 2], ['oak_planks', 4]), { table: false });
  assert.strictEqual(await sb.rebuildPickHere('cave_next', { calm: true }), true);
  assert.deepStrictEqual([sb.crafted, sb.count('stick'), sb.count('oak_planks')], [[], 2, 4]);
  const held = sandbox(LOW(['stick', 2], ['oak_planks', 4], ['crafting_table', 1]), { table: false });
  assert.strictEqual(await held.rebuildPickHere('cave_next', { calm: true }), true);
  assert.deepStrictEqual([held.crafted, held.count('stick')], [['stick', 'stone_pickaxe ici'], 4], 'la table en poche, deux planches suffisent');
});

test('repas, duel, fuite, monstre au contact, eau, PV bas : il attend sans une ligne, puis la fait dès qu il est libre', async () => {
  for (const busy of [{ hand: 'eat' }, { hand: 'duel' }, { flee: 'creeper' }, { foe: true }, { wet: true }, { hurt: true }]) {
    const sb = Object.assign(sandbox(LOW(['stick', 4])), busy), why = JSON.stringify(busy);
    assert.strictEqual(await sb.rebuildPickHere('cave_legs'), true, why);
    assert.deepStrictEqual([sb.crafted, sb.events], [[], []], why);
    Object.assign(sb, { hand: null, flee: null, foe: false, wet: false, hurt: false });
    await sb.rebuildPickHere('cave_legs');
    assert.strictEqual(sb.count('stone_pickaxe'), 1, why);
  }
  const bare = Object.assign(sandbox([['cobblestone', 3], ['stick', 2]]), { foe: true });
  assert.deepStrictEqual([await bare.rebuildPickHere('descend', { calm: true }), bare.crafted], [false, []]);
  assert.strictEqual(await bare.rebuildPickHere('descend'), true, 'sans aucune pioche, les appels d avant ne changent pas');
});

test('table impossible à poser : le fer continue, un essai par demi-minute', async () => {
  const sb = sandbox(LOW(['stick', 4]), { noTable: true });
  for (let k = 0; k < 7; k++) { assert.strictEqual(await sb.rebuildPickHere('cave_next', { calm: true }), true); sb.clock.t += 5000; }
  assert.deepStrictEqual([sb.crafted.length, sb.events.length, sb.events[0].reason], [2, 2, 'no_table:no_wood_for_table']);
});

test('câblage : elle se refait avant la galerie, qui part quand même devant lui ; rien sur un jeton annulé', async () => {
  for (const [cancelled, picks] of [[false, 1], [true, 0]]) {
    const sb = Object.assign(sandbox(LOW(['stick', 4])), { world: {}, _bmPhase: null, _bmCrashHits: 0, behindHook: () => null, _bmPersistMark() {}, _bmClearMark() {}, _bmCrashGuard: async () => ({ skip: false }),
      saySteps: (what, r) => r, bmBail: (r) => ({ bail: null, result: r }), _branchMineRaw: async (b) => [sb.count('stone_pickaxe'), b.entity.yaw] });
    vm.runInContext(fnSrc('branchMine'), sb);
    assert.deepStrictEqual(await sb.branchMine(sb.bot, { targetY: -54 }, { cancelled }), [picks, 1]);
  }
});

test('un duel ou une fuite commencé pendant la fabrication garde son regard', async () => {
  const sb = sandbox(LOW(['stick', 4])), craft = sb.craftSmart;
  sb.craftSmart = async (a) => { const r = await craft(a); sb.hand = 'duel'; return r; };
  assert.strictEqual(await sb.rebuildPickHere('descend', { calm: true }), true);
  assert.deepStrictEqual([sb.count('stone_pickaxe'), sb.bot.entity.yaw], [1, 3]);
});
