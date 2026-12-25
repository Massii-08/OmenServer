'use strict';
// LE BOIS DE LA PIOCHE EN DIAMANT (25/12). 18 bots, parties de 45 min : 6 n'avaient pas leur pioche en diamant à temps, faute de bois au
// fond. Les poches sont celles des journaux.
const test = require('node:test');
const assert = require('node:assert');
const G = require('./goals');
const { runPlanner } = require('./planner');
const { zoneFailureKind } = require('./zone');
const { woodShortForFailure } = require('./lumberjack');

const chain = G.diamondChain(192);
const IRON = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const at = (inv, more) => ({ inv, worn: IRON, y: -54, swordsGood: Object.keys(inv).filter((n) => /_sword$/.test(n)), ...more });
const first = (c) => { const g = G.firstUnmet(chain, c); return g && g.name; };
const goal = (name) => { const g = chain.find((x) => x.name === name); assert.ok(g, name + ' absent de la chaîne'); return g; };

// ── Les bâtons d'abord ───────────────────────────────────────────────────────────────────────────
test('14 diamants, un bâton, une bûche, une table : les bâtons, puis la pioche en diamant', () => {
  const inv = { diamond: 14, stick: 1, oak_log: 1, crafting_table: 1, iron_pickaxe: 1 };
  assert.strictEqual(first(at(inv)), 'dia_pick_sticks');
  const g = goal('dia_pick_sticks');
  assert.deepStrictEqual([g.skill, g.args, g.optional], ['craft', { name: 'stick', count: 1 }, true]);
  assert.strictEqual(chain.indexOf(g) + 1, chain.indexOf(goal('dia_pick')), 'juste avant la pioche');
  assert.strictEqual(first(at({ ...inv, stick: 5, oak_log: 0, oak_planks: 2 })), 'dia_pick');
});

test('dia_pick_sticks : dû quand il ne manque QUE les bâtons', () => {
  const due = (inv, more) => !goal('dia_pick_sticks').met(at(inv, more));
  const base = { diamond: 3, oak_planks: 2, crafting_table: 1 };
  assert.strictEqual(due(base), true);
  assert.strictEqual(due({ ...base, stick: 2 }), false, 'ils y sont');
  assert.strictEqual(due({ ...base, diamond: 2 }), false);
  assert.strictEqual(due({ ...base, oak_planks: 1 }), false, 'une planche : carte 3, bot 3, cinq crafts refusés de 38 à 40 min');
  assert.strictEqual(due({ ...base, oak_planks: 1, birch_planks: 1 }), false, 'deux essences ne font pas un bâton');
  assert.strictEqual(due({ ...base, diamond_pickaxe: 1 }), false);
  assert.strictEqual(due({ ...base, iron_pickaxe: 1 }, { diaPickUpgraded: true }), false, 'la pioche en fer de rechange suffit');
});

test('dia_pick_sticks : jamais avec le bois de la table', () => {
  const due = (inv, more) => !goal('dia_pick_sticks').met(at({ diamond: 5, ...inv }, more));
  assert.strictEqual(due({ oak_log: 1 }), false, 'une bûche : la table ou les bâtons, pas les deux');
  assert.strictEqual(due({ oak_planks: 5 }), false);
  assert.strictEqual(due({ oak_log: 2 }), true);
  assert.strictEqual(due({ oak_planks: 2 }, { hasTable: true }), true, 'une table posée à côté');
  assert.strictEqual(due({ oak_planks: 2 }, { tableStanding: true }), true, 'la sienne, laissée debout');
  assert.strictEqual(due({ oak_planks: 2 }), false, 'ni table ni bois pour elle');
});

// ── L'épée d'amélioration ────────────────────────────────────────────────────────────────────────
test('épée d amélioration : elle ne prend pas un des deux derniers bâtons (carte 2, bot 1, 13,5 min)', () => {
  const inv = { diamond: 14, stick: 2, iron_sword: 1, crafting_table: 1 };
  assert.strictEqual(G.swordPlanOf(at(inv)), null);
  assert.strictEqual(G.swordPlanOf(at({ ...inv, stick: 3 })).name, 'diamond_sword', 'deux restent');
  assert.strictEqual(G.swordPlanOf(at({ ...inv, stick: 1, oak_planks: 2 })).name, 'diamond_sword', 'quatre de plus avec les planches');
  assert.strictEqual(G.swordPlanOf(at({ ...inv, stick: 1, crafting_table: 0, oak_log: 1 }, { tableStanding: true })).name, 'diamond_sword', 'table debout : la bûche est libre');
  assert.strictEqual(G.swordPlanOf(at({ ...inv, stick: 1, diamond_pickaxe: 1 })).name, 'diamond_sword', 'pioche faite');
});

test('la toute première épée passe avant, comme avant', () => {
  assert.strictEqual(G.swordPlanOf(at({ diamond: 14, stick: 1, crafting_table: 1 })).name, 'diamond_sword');
  assert.strictEqual(G.swordPlanOf(at({ diamond: 14, stick: 1, iron_sword: 1, crafting_table: 1 }, { swordsGood: [] })).name, 'diamond_sword', 'la sienne casse');
});

// ── Du bois avant de descendre ───────────────────────────────────────────────────────────────────
test('pioche cassée, 21 diamants, une planche, dehors au milieu des arbres : le bois tout de suite (carte 2, bot 1, 26,1 min)', () => {
  const inv = { iron_ingot: 3, oak_planks: 1, crafting_table: 1, diamond: 21 };
  assert.strictEqual(first(at(inv, { y: 64, woodNear: true })), 'dia_wood');
  assert.notStrictEqual(first(at(inv, { y: 64, woodNear: false })), 'dia_wood', 'pas d arbre proche : jamais une expédition');
  const g = goal('dia_wood');
  assert.deepStrictEqual([g.skill, g.args, g.optional], ['gatherLog', { count: 2 }, true]);
  assert.ok(chain.indexOf(g) < chain.indexOf(goal('cobble_buffer')));
  // deux bûches plus tard
  assert.strictEqual(first(at({ ...inv, oak_log: 2 }, { y: 64, woodNear: true })), 'dia_pick_sticks');
});

test('dia_wood : la première descente aussi, tant qu une table et quatre bâtons manquent', () => {
  const due = (inv, more) => !goal('dia_wood').met(at({ iron_pickaxe: 1, cobblestone: 32, ...inv }, { y: 70, woodNear: true, ...more }));
  assert.strictEqual(due({ crafting_table: 1, stick: 2 }), true, 'deux bâtons : la rechange en fer les prend');
  assert.strictEqual(due({ crafting_table: 1, stick: 4 }), false);
  assert.strictEqual(due({ crafting_table: 1, oak_log: 1 }), false);
  assert.strictEqual(due({ stick: 17 }), true, 'pas de table');
  assert.strictEqual(due({ stick: 17 }, { tableStanding: true }), false);
  assert.strictEqual(due({ oak_log: 2 }), false);
  assert.strictEqual(due({ diamond_pickaxe: 1 }), false);
  assert.strictEqual(due({}, { woodNear: undefined }), false, 'champ absent : rien');
});

test('dia_wood : sous trois diamants il cède aux bûches de la chaîne fer, quand elles sont dues ; objectif atteint, plus rien', () => {
  const up = (inv) => at(inv, { y: 64, woodNear: true });
  assert.strictEqual(first(up({})), 'logs', 'mort, réapparu nu : plus de bûches, et la hache au premier arbre');
  assert.strictEqual(first(up({ stone_pickaxe: 1, diamond: 2 })), 'logs');
  assert.strictEqual(first(up({ stone_pickaxe: 1, crafting_table: 1, stick: 2 })), 'dia_wood', 'les bûches ne sont pas dues');
  assert.strictEqual(first(up({ stone_pickaxe: 1, diamond: 3 })), 'dia_wood', 'trois diamants : deux bûches et la pioche est faite');
  assert.strictEqual(goal('dia_wood').met(up({ iron_pickaxe: 1, diamond: 192 })), true);
});

// ── Ni table, ni de quoi la faire ────────────────────────────────────────────────────────────────
// siteE7/NethBot2, de 21,24 à 29,8 min : deux planches de chêne et deux de bouleau comptées pour une table. `dia_pick` dû, 29 échecs
// `no_wood_for_table`, trois trajets en surface sans une bûche, deux migrations « faute de bois ».
const E7 = { stick: 5, iron_ingot: 5, oak_planks: 2, birch_planks: 2, cobbled_deepslate: 132, diamond: 27, iron_pickaxe: 1, iron_sword: 1 };

test('planches dépareillées : au fond, ni la pioche en diamant ni la rechange ne sont dues, il continue à miner', () => {
  assert.strictEqual(first(at(E7)), 'diamond_caves');
  for (const name of ['dia_pick', 'dia_pick_sticks', 'dia_armor', 'dia_spare_sticks', 'dia_spare_pick']) assert.strictEqual(goal(name).met(at(E7)), true, name);
  assert.strictEqual(goal('dia_spare_sticks').met(at({ ...E7, stick: 0, crafting_table: 1, oak_planks: 1, birch_planks: 1 })), true, 'une planche de chaque : pas un bâton');
  assert.strictEqual(goal('dia_spare_sticks').met(at({ ...E7, stick: 0, crafting_table: 1 })), false);
  for (const more of [{ oak_planks: 4 }, { crafting_table: 1 }, { spruce_log: 1 }]) assert.strictEqual(first(at({ ...E7, ...more })), 'dia_pick', JSON.stringify(more));
  assert.strictEqual(first(at({ ...E7, iron_pickaxe: 0 })), 'logs', 'la pioche en fer casse : le but qui remonte et coupe');
});

test('la même poche en surface, un arbre à côté : deux bûches, la pioche en diamant, et la suite, sans un échec', async () => {
  const up = { y: 65, woodNear: true };
  assert.strictEqual(first(at(E7, up)), 'dia_wood');
  assert.strictEqual(first(at({ ...E7, iron_pickaxe: 0 }, up)), 'dia_wood');
  for (const log of ['oak_log', 'birch_log', 'spruce_log']) {
    const inv = { ...E7 };
    const skills = {
      dia_wood: () => { inv[log] = 2; return { ok: true, got: 2 }; },
      dia_pick: () => { Object.assign(inv, { diamond: 24, stick: 3, crafting_table: 1, diamond_pickaxe: 1, [log]: 1 }); return { ok: true }; },
      dia_armor: () => ({ ok: true }),
    };
    const { calls } = await play(inv, (name) => skills[name](), 3, up);
    assert.deepStrictEqual(calls, ['dia_wood', 'dia_pick', 'dia_armor'], log);
  }
});

// ── Sans pioche qui récolte le diamant ───────────────────────────────────────────────────────────
/** Le vrai planificateur sur la vraie chaîne ; `act(but)` fait à la poche ce que la compétence y fait, et rend son résultat. `more` : le contexte. */
async function play(inv, act, turns, more) {
  const calls = [], token = { cancelled: false };
  let ms = 0;
  const bot = { entity: { position: { x: 0, y: -54, z: 0 } }, inventory: { items: () => Object.entries(inv).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) } };
  const r = await runPlanner(bot, {
    chain, ctxExtra: () => at(inv, more), now: () => ms, sleep: async (n) => { ms += n; calls.push('attente'); },
    runSkill: async (g) => { calls.push(g.name); ms += 1000; if (calls.length >= turns) token.cancelled = true; return act(g.name); },
  }, token);
  return { calls, r };
}

test('pioche en fer cassée en pleine quête : bâtons, pioche en diamant, et il y retourne sans une pause (carte 3, bot 1, 22,1 min)', async () => {
  for (const reason of ['no_pick', 'no_iron_pick']) {
    const inv = { iron_pickaxe: 1, stone_pickaxe: 1, diamond: 2, oak_log: 1, crafting_table: 1, furnace: 1, cobblestone: 40, iron_sword: 1 };
    const skills = {
      diamond_caves: () => { if (inv.diamond_pickaxe) return { ok: true }; inv.diamond = 4; inv.iron_pickaxe = 0; return { ok: false, reason, got: 2 }; },
      dia_pick_sticks: () => { Object.assign(inv, { oak_log: 0, oak_planks: 2, stick: 4 }); return { ok: true }; },
      dia_pick: () => { Object.assign(inv, { diamond: 1, stick: 2, diamond_pickaxe: 1 }); return { ok: true }; },
    };
    const { calls, r } = await play(inv, (name) => skills[name](), 4);
    assert.deepStrictEqual(calls, ['diamond_caves', 'dia_pick_sticks', 'dia_pick', 'diamond_caves'], reason);
    assert.strictEqual(r.cancelled, true, 'jamais calé');
    // Ni la zone ni le trajet au bois ne lisent cette raison comme un manque de bois.
    assert.strictEqual(zoneFailureKind('diamond_caves', reason), null);
    assert.strictEqual(woodShortForFailure({ reason, goalName: 'diamond_caves', inv: {}, hasTable: false }), false);
  }
});

test('dia_wood sans une bûche : ni la zone accusée, ni l attente d un bûcheron', () => {
  for (const reason of ['not_found', 'timeout']) {
    assert.strictEqual(zoneFailureKind('dia_wood', reason), null, reason);
    assert.strictEqual(woodShortForFailure({ reason, goalName: 'dia_wood', inv: {}, hasTable: false }), false, reason);
  }
});
