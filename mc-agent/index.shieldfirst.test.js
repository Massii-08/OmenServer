'use strict';
// BOUCLIER D'ABORD (24/12) : 25 parties, trois morts, toutes sans bouclier ; un bot sur trois l'avait des minutes après sa première pièce.
// Le VRAI ensureArmor d'index.js tourne sur une poche ; seules la table (craftSmart) et la main (bot.equip) sont simulées.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const GEAR = require('./gear');
const WEAR = require('./armorWear');
const { buildCtxInv, plankable } = require('./goals');
const { forgePlan, smeltBatch, batteryPlan, teamLoad } = require('./furnaceJob');
const { equipRetryPlan } = require('./caution');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, `${n} introuvable`); return m[0]; };
const COST = { iron_boots: 4, iron_helmet: 5, iron_leggings: 7, iron_chestplate: 8, shield: 1 };

function forge(bag, { wearing = [], inPlace = false, work, more = {} } = {}) {
  const worn = new Set(wearing);
  const slots = [];
  const sb = {
    made: [], stays: [], events: [], ...GEAR, buildCtxInv, plankable, forgePlan, smeltBatch, equipRetryPlan, _lastEquipRetryAt: 0,
    armorEquipPlan: WEAR.equipPlan, armorRecraftCooling: WEAR.recraftCooling, ironCraftBlocked: WEAR.ironCraftBlocked,
    ARMOR_SLOTS: { feet: 'feet', head: 'head', legs: 'legs', torso: 'torso' }, _beatNow: null, sleep: async () => {}, stopMotion() {},
    installPickupEquip() {}, _wornArmor: () => new Set(worn), _armorOccupants: () => [...worn].map((name) => ({ name, broken: false })),
    _armorCraftMap: () => ({}), _noteArmorCraft() {}, emit: (e) => sb.events.push(e), swallow: (c, e) => { throw e; },
    bot: {
      inventory: { slots, items: () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] })) },
      equip: async (it, dest) => { bag[it.name] -= 1; if (dest === 'off-hand') slots[45] = { name: it.name }; else worn.add(it.name); },
    },
    craftSmart: async ({ name, _stay }) => {
      if (!(bag.iron_ingot >= COST[name])) return { ok: false, reason: 'missing' };
      bag.iron_ingot -= COST[name]; bag[name] = (bag[name] || 0) + 1; sb.made.push(name); sb.stays.push(!!_stay);
      return { ok: true };
    },
  };
  Object.assign(sb, more);
  vm.createContext(sb);
  vm.runInContext(fnSrc('ensureArmor'), sb);
  return sb.ensureArmor({ ironKeep: 0, inPlace, work }).then((r) => Object.assign(sb, { r, bag, slots }));
}

// Le dernier lot de mon armure emporte aussi le fer que l'équipe attend (furnaceJob.teamLoad).
const smelt = async (bag, o) => {
  const cooks = [];
  const items = () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] }));
  const sb = await forge(bag, { ...o, more: {
    batteryPlan, teamLoad, batteryHere: () => ({ items: items(), canCraft: true }), teamIronNow: () => 5,
    cookIron: async (count, why, opts) => { cooks.push([count, why, opts.work, opts.need, opts.stand]); return { ok: true }; },
  } });
  return { cooks, loads: sb.events.filter((e) => e.type === 'team_load').map((e) => [e.own, e.extra, e.raw, e.team]) };
};

test('dernier lot et équipe qui attend : own + extra au feu, et le repli debout borné à la prochaine pièce', async () => {
  const last = ['iron_boots', 'iron_helmet', 'iron_leggings'];
  const bag = { raw_iron: 14, coal: 12, furnace: 5, crafting_table: 1, shield: 1 };
  const r = await smelt({ ...bag }, { wearing: last, work: true });
  assert.deepStrictEqual(r.cooks, [[13, 'armor', true, 8, 8]]);
  assert.deepStrictEqual(r.loads, [[8, 5, 14, 5]]);
});

test('pas le dernier lot, ou sans `work` : la fournée d avant', async () => {
  const early = await smelt({ raw_iron: 8, coal: 12, furnace: 5, crafting_table: 1, shield: 1 }, { work: true });
  assert.deepStrictEqual([early.cooks[0][0], early.loads], [8, []]);
  const idle = await smelt({ raw_iron: 14, coal: 12, furnace: 5, crafting_table: 1, shield: 1 }, { wearing: ['iron_boots', 'iron_helmet', 'iron_leggings'] });
  assert.deepStrictEqual([idle.cooks[0][0], idle.cooks[0][2], idle.loads], [8, false, []]);
});

test('première fournée de 4 ou 9 lingots : le bouclier part avant la pièce, le reste attend la fournée suivante', async () => {
  const four = await forge({ iron_ingot: 4, spruce_planks: 8 });
  assert.deepStrictEqual(four.made, ['shield']);
  assert.deepStrictEqual([four.bag.iron_ingot, four.slots[45].name, four.r.ok], [3, 'shield', true], 'au bras, et ce n est pas un échec');
  const nine = await forge({ iron_ingot: 9, oak_log: 4 });
  assert.deepStrictEqual(nine.made, ['shield', 'iron_boots'], 'les bûches comptent, au-delà des deux de réserve (planks.LOG_RESERVE)');
  assert.deepStrictEqual(nine.stays, [true, true], 'la table reste posée entre les deux');
});

test('les lingots qui finissent l armure passent d abord, et la dernière pièce n attend jamais un bouclier', async () => {
  assert.deepStrictEqual((await forge({ iron_ingot: 24, oak_planks: 8 })).made, ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate']);
  const last = ['iron_boots', 'iron_helmet', 'iron_leggings'];
  assert.deepStrictEqual((await forge({ iron_ingot: 8, oak_planks: 8 }, { wearing: last })).made, ['iron_chestplate']);
  assert.deepStrictEqual((await forge({ iron_ingot: 9, oak_planks: 8 }, { wearing: last })).made, ['iron_chestplate', 'shield'], 'le reste, comme avant');
});

test('sans bois, ou déjà un bouclier : la forge d avant', async () => {
  assert.deepStrictEqual((await forge({ iron_ingot: 9, oak_planks: 5 })).made, ['iron_boots', 'iron_helmet']);
  assert.deepStrictEqual((await forge({ iron_ingot: 9, oak_planks: 3, birch_planks: 3 })).made, ['iron_boots', 'iron_helmet'], 'six planches de la même essence');
  assert.deepStrictEqual((await forge({ iron_ingot: 9, oak_planks: 8, shield: 1 })).made, ['iron_boots', 'iron_helmet']);
});

test('une forge qui n a donné que le bouclier ne met pas la suivante au repos trois minutes', async () => {
  const run = async (gives) => {
    const sb = { taskToken: { cancelled: false }, _armorBusy: false, _skillInFlight: 0, _forgeWait: false, _rdvPending: null, _forgeRetryAt: 0, FORGE_RETRY_MS: 180000,
      bot: { inventory: { slots: [] } }, _wornArmor: () => new Set(), forgePlan: () => null, forgeSig: () => ({}), forgeBurns: () => true, events: [], emit: (e) => sb.events.push(e),
      boundedTask: (f) => f(), ensureArmor: async () => { if (gives) sb.bot.inventory.slots[45] = { name: 'shield' }; return { ok: true }; } };
    vm.createContext(sb);
    vm.runInContext(fnSrc('shieldOnArm') + '\n' + fnSrc('_forgeRun'), sb);
    await sb._forgeRun('frontier', { act: 'craft' }, {}, 1000, 'iron_cave');
    return [sb.events[0].ok, sb._forgeRetryAt > 0];
  };
  assert.deepStrictEqual(await run(true), [true, false]);
  assert.deepStrictEqual(await run(false), [false, true]);
});
