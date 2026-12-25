'use strict';
// LE BOUCLIER DE RECHANGE DANS LA CHAÎNE DU DIAMANT (25/12). Elle ne reprend qu'IRON_CHAIN, où il n'y a pas de bouclier ; et ensureArmor s'arrête à la
// quatrième pièce. Le bouclier cassé au fond ne se refaisait donc jamais : 264 minutes de jeu à découvert sur huit parties.
const test = require('node:test');
const assert = require('node:assert');
const G = require('./goals');

const chain = G.diamondChain(192);
const goal = (name) => chain.find((g) => g.name === name);
const WORN = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];
const SHIELD = ['dia_shield_wood', 'dia_shield_trip', 'dia_shield_smelt', 'dia_spare_shield'];
/** L'armure vient d'être finie : pas encore de pioche en fer, un bouclier au bras. */
const armed = (inv, more) => ({ inv: { stone_pickaxe: 1, stone_sword: 1, crafting_table: 1, stick: 6, furnace: 4, coal: 2, cobblestone: 32, ...inv }, y: 64, worn: WORN, offhand: 'shield', swordsGood: ['stone_sword'], ...more });
/** Au fond, la pioche en fer en main. */
const deep = (inv, more) => armed({ stone_pickaxe: 0, iron_pickaxe: 1, iron_sword: 1, stick: 4, furnace: 1, ...inv }, { y: -54, swordsGood: ['iron_sword'], ...more });
const first = (c) => { const g = G.firstUnmet(chain, c); return g && g.name; };

// ── A. Avant la première descente ────────────────────────────────────────────────────────────────
test('un seul arrêt à la table : la pioche en fer, puis le bouclier, puis la descente', () => {
  const wood = { oak_planks: 12 };
  assert.strictEqual(first(armed({ ...wood, iron_ingot: 4 })), 'iron_pickaxe');
  assert.strictEqual(first(armed({ ...wood, iron_ingot: 1, iron_pickaxe: 1, stick: 4 })), 'dia_spare_shield');
  assert.strictEqual(first(armed({ oak_planks: 6, iron_pickaxe: 1, stick: 4, shield: 1 })), 'descend_y54');
  assert.deepStrictEqual(goal('dia_spare_shield').args, { name: 'shield', count: 1, _stay: true });
  assert.deepStrictEqual(['iron_pickaxe', 'dia_spare_shield'].map((n) => goal(n).skill), ['craft', 'craft'], 'la table reste debout entre deux crafts (reclaimStandingTable)');
});

test('trois fers seulement : ils sont pour la pioche, on descend sans', () => {
  assert.strictEqual(first(armed({ oak_planks: 12, iron_ingot: 3 })), 'iron_pickaxe');
  assert.strictEqual(first(armed({ oak_planks: 12, iron_pickaxe: 1, stick: 4 })), 'descend_y54');
});

test('le quatrième fer cuit avec les trois de la pioche s il a son four, sans une seconde de plus', () => {
  const { need, args } = goal('iron_ingot');
  assert.deepStrictEqual([need(armed({ raw_iron: 6 })), need(armed({ raw_iron: 3, iron_ingot: 1 })), need(armed({ raw_iron: 6, furnace: 3 })), need(armed({ raw_iron: 3 })), need(armed({ raw_iron: 6, shield: 1 }))], [4, 4, 3, 3, 3]);
  assert.strictEqual(need({ inv: { raw_iron: 9, furnace: 9 }, y: 64 }), 3, 'bras inconnu : comme avant');
  assert.strictEqual(args.count, 3);
  assert.strictEqual(G.IRON_CHAIN.find((g) => g.name === 'iron_ingot').need, undefined, 'les autres chaînes n ont pas changé');
});

test('un arbre à deux pas et du bois qui manque : deux bûches, avant la pioche (la même table fera les deux)', () => {
  const c = armed({ iron_ingot: 4 }, { woodNear: true });
  assert.strictEqual(first(c), 'dia_shield_wood');
  assert.strictEqual(goal('dia_shield_wood').need(c), 2);
  assert.strictEqual(first({ ...c, woodNear: false }), 'iron_pickaxe', 'pas d arbre à côté : aucune expédition');
  assert.strictEqual(first({ ...c, inv: { ...c.inv, birch_log: 2 } }), 'iron_pickaxe', 'coupées, il n en redemande pas');
  assert.strictEqual(first(armed({ iron_pickaxe: 1, stick: 4 }, { woodNear: true })), 'dia_shield_wood', 'pas encore de fer : il viendra du fond, le bois non');
  assert.strictEqual(first(armed({ iron_pickaxe: 1, stick: 4, shield: 1 }, { woodNear: true })), 'descend_y54');
});

test('un seul arrêt à l arbre : les bûches de la pioche en diamant et celles du bouclier d un coup', () => {
  const wood = goal('dia_wood');
  const c = armed({ iron_pickaxe: 1, stick: 0, crafting_table: 0, iron_ingot: 1 }, { woodNear: true });
  const rich = { ...c, inv: { ...c.inv, diamond: 3 } };
  assert.strictEqual(first(rich), 'dia_wood');
  assert.strictEqual(wood.need(rich), 3, 'une table, quatre bâtons, un bouclier : douze planches');
  assert.strictEqual(first({ ...rich, inv: { ...rich.inv, oak_log: wood.need(rich) } }) === 'dia_shield_wood', false, 'coupées, le bouclier n en redemande pas');
  assert.strictEqual(wood.need({ ...rich, inv: { ...rich.inv, shield: 1 } }), 2, 'la rechange est là : comme avant');
});

test('les bûches de la chaîne fer comptent aussi la rechange', () => {
  const need = goal('logs').need;
  const c = armed({ iron_pickaxe: 1, stick: 8 });
  assert.strictEqual(need({ ...c, inv: { ...c.inv, shield: 1 } }) < need(c), true);
  assert.strictEqual(need({ ...c, offhand: null }) > need(c), true, 'aucun bouclier : deux à faire');
});

test('le lot de rechange cuit un fer de plus pour le bouclier, quand son bois est là', () => {
  const { need } = goal('dia_spare_smelt');
  assert.deepStrictEqual([need(deep({ raw_iron: 5, oak_planks: 6 })), need(deep({ raw_iron: 5, oak_planks: 5 })), need(deep({ raw_iron: 3, oak_planks: 6 })), need(deep({ raw_iron: 5, oak_planks: 6, shield: 1 }))], [4, 3, 3, 3]);
  assert.strictEqual(first(deep({ raw_iron: 4, oak_planks: 6 })), 'dia_spare_smelt', 'quatre d un coup, pas un tout seul avant');
  assert.strictEqual(first(deep({ iron_ingot: 4, oak_planks: 6 })), 'dia_spare_shield');
  assert.strictEqual(first(deep({ iron_ingot: 3, shield: 1 })), 'dia_spare_pick', 'la pioche de rechange garde ses trois');
});

// ── C. Refait au fond ────────────────────────────────────────────────────────────────────────────
test('cassé au fond, quatre bûches et un fer brut : cuit, refait, reparti (siteC10/NethBot2)', () => {
  const bare = { offhand: null };
  assert.strictEqual(first(deep({ oak_log: 4, raw_iron: 1 }, bare)), 'dia_shield_smelt');
  assert.strictEqual(goal('dia_shield_smelt').args.count, 1);
  assert.strictEqual(first(deep({ oak_log: 4, iron_ingot: 1 }, bare)), 'dia_spare_shield');
  assert.strictEqual(first(deep({ oak_log: 4, raw_iron: 5 }, bare)), 'dia_shield_smelt', 'plus de bouclier : un fer tout de suite, le lot après');
  assert.strictEqual(first(deep({ raw_iron: 1 }, bare)), 'diamond_caves', 'pas de bois : on mine');
});

test('la pioche de rechange n attend plus trois fers bruts au fond quand le bouclier lui en a pris un', () => {
  const c = deep({ iron_ingot: 2, raw_iron: 1, shield: 1 });
  assert.strictEqual(first(c), 'dia_spare_smelt');
  assert.strictEqual(first({ ...c, y: 64 }), 'descend_y54', 'en surface, rien de plus qu avant');
  assert.strictEqual(first(deep({ iron_ingot: 1, raw_iron: 1, shield: 1 })), 'diamond_caves', 'deux fers ne font pas une pioche');
  assert.strictEqual(first(deep({ iron_ingot: 2, raw_iron: 1, shield: 1, coal: 0 })), 'diamond_caves', 'rien à brûler');
});

test('la remontée : due quand index.js le dit, avant la chasse aux diamants', () => {
  const c = deep({ iron_ingot: 1 }, { offhand: null, shieldTrip: true });
  assert.strictEqual(first(c), 'dia_shield_trip');
  assert.strictEqual(goal('dia_shield_trip').need(c), 2);
  assert.strictEqual(first({ ...c, shieldTrip: false }), 'diamond_caves');
});

// ── Ce que ces buts ne font jamais ───────────────────────────────────────────────────────────────
test('jamais un blocage : les quatre sont optionnels, et le bois ne se demande à personne', () => {
  for (const name of SHIELD) assert.deepStrictEqual([goal(name).optional, goal(name).here], [true, true], name);
  assert.deepStrictEqual(SHIELD.map((n) => goal(n).skill), ['gatherLog', 'gatherLog', 'smeltIron', 'craft']);
  for (const n of SHIELD.slice(0, 2)) assert.ok(goal(n).args.count >= 1 && goal(n).need({ inv: {} }) >= 1, 'jamais zéro bûche');
});

test('main secondaire inconnue ou cible atteinte : aucun des quatre n est dû', () => {
  const rich = { oak_log: 8, iron_ingot: 5, raw_iron: 5 };
  const met = (c) => SHIELD.map((n) => goal(n).met(c));
  const c = deep(rich, { woodNear: true });
  delete c.offhand;
  assert.deepStrictEqual(met(c), [true, true, true, true]);
  assert.deepStrictEqual(met(deep({ ...rich, diamond: 192 }, { offhand: null, woodNear: true, shieldTrip: true })), [true, true, true, true]);
});

test('la chaîne de l armure n a pas bougé (point D) : le premier bouclier y reste seul', () => {
  const names = G.IRON_ARMOR_CHAIN.map((g) => g.name);
  assert.ok(names.includes('shield') && names.includes('shield_early'));
  assert.deepStrictEqual(names.filter((n) => SHIELD.includes(n)), []);
  assert.deepStrictEqual([G.IRON_CHAIN, G.IRON_ARMOR_CHAIN, G.DIAMOND_ARMOR_CHAIN].map((ch) => ch.filter((g) => g.here).length), [0, 0, 0]);
});
