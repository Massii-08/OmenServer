'use strict';
// LE BOUCLIER DE RECHANGE, RÈGLES PURES (25/12). Huit parties de 45 min : 15 bots sur 24 cassent le leur entre 11 et 40 min, aucun ne le refait,
// et 453 des 614 points de vie perdus sous les flèches et les coups le sont sans bouclier au bras.
const test = require('node:test');
const assert = require('node:assert');
const S = require('./spareShield');

/** Un bot en phase diamant, la table et quatre bâtons en poche, un bouclier au bras. */
const ctx = (inv = {}, more = {}) => ({ inv: { iron_pickaxe: 1, crafting_table: 1, stick: 4, ...inv }, offhand: 'shield', y: 64, ...more });
const none = (inv = {}, more = {}) => ctx(inv, { offhand: null, ...more });

// ── Combien il en manque ─────────────────────────────────────────────────────────────────────────
test('missing : deux voulus, celui du bras compte', () => {
  assert.deepStrictEqual([none(), ctx(), ctx({ shield: 1 }), none({ shield: 1 }), none({ shield: 2 }), ctx({ shield: 3 })].map(S.missing), [2, 1, 0, 1, 0, 0]);
  assert.strictEqual(S.missing({ inv: {}, offhand: 'torch' }), 2);
});

test('missing : bras inconnu, rien n est dû (les contextes d avant n en parlent pas)', () => {
  assert.deepStrictEqual([S.missing({ inv: {} }), S.missing({}), S.missing(null)], [0, 0, 0]);
});

// ── Le fabriquer ─────────────────────────────────────────────────────────────────────────────────
test('craftDue : un lingot EN PLUS des trois de la pioche en fer, tant qu elle n est pas faite', () => {
  const wood = { oak_planks: 12 };
  assert.deepStrictEqual([3, 4].map((iron_ingot) => S.craftDue(ctx({ ...wood, iron_pickaxe: 0, iron_ingot }))), [false, true]);
  assert.deepStrictEqual([0, 1].map((iron_ingot) => S.craftDue(ctx({ ...wood, iron_ingot }))), [false, true]);
  assert.strictEqual(S.craftDue(ctx({ ...wood, iron_pickaxe: 0, diamond_pickaxe: 1, iron_ingot: 1 })), true, 'la pioche en diamant n attend plus le fer');
  assert.strictEqual(S.craftDue(ctx({ ...wood, iron_ingot: 1, shield: 1 })), false, 'deux boucliers déjà');
});

test('craftDue : six planches d UNE essence, bûches comprises', () => {
  const due = (wood) => S.craftDue(ctx({ iron_ingot: 1, ...wood }));
  assert.deepStrictEqual([{ oak_planks: 5 }, { oak_planks: 6 }, { oak_planks: 3, birch_planks: 3 }, { oak_planks: 2, oak_log: 1 }, { oak_planks: 2, birch_log: 1 }, { birch_log: 2 }].map(due),
    [false, true, false, true, false, true]);
  assert.deepStrictEqual([{ stripped_oak_log: 4 }, { crimson_stem: 2 }, { mushroom_stem: 9 }].map(due), [false, true, false], 'aucune recette : écorcée, champignon');
});

test('craftDue : la table et les bâtons de la pioche en diamant restent en poche', () => {
  const due = (inv, more) => S.craftDue(ctx({ iron_ingot: 1, ...inv }, more));
  assert.deepStrictEqual([due({ crafting_table: 0, oak_planks: 9 }), due({ crafting_table: 0, oak_planks: 10 })], [false, true]);
  assert.deepStrictEqual([due({ crafting_table: 0, birch_planks: 6, oak_log: 1 }), due({ crafting_table: 0, birch_planks: 10, oak_log: 1 })], [false, true], 'la table prend l essence que sa recette cite d abord');
  assert.strictEqual(due({ crafting_table: 0, oak_planks: 6 }, { tableStanding: true }), true, 'celle que le planificateur a laissée debout compte');
  assert.deepStrictEqual([due({ stick: 3, oak_planks: 6 }), due({ stick: 3, oak_planks: 8 }), due({ stick: 3, oak_planks: 6, birch_planks: 2 })], [false, true, true]);
  assert.strictEqual(due({ stick: 0, iron_pickaxe: 0, diamond_pickaxe: 1, oak_planks: 6 }), true, 'pioche en diamant faite : plus rien à réserver');
});

test('craftDue : la pioche en fer pas encore faite prendra deux bâtons', () => {
  const due = (inv) => S.craftDue(ctx({ iron_pickaxe: 0, iron_ingot: 4, ...inv }));
  assert.deepStrictEqual([due({ stick: 4, oak_planks: 6 }), due({ stick: 4, oak_planks: 8 }), due({ stick: 6, oak_planks: 6 })], [false, true, true]);
});

test('craftDue : plus aucun bouclier, deux bâtons gardés suffisent (la pioche en diamant en prend deux)', () => {
  const inv = { iron_ingot: 1, stick: 2, oak_planks: 6 };
  assert.deepStrictEqual([S.craftDue(ctx(inv)), S.craftDue(none(inv)), S.craftDue(none({ ...inv, stick: 1 }))], [false, true, false]);
});

// ── Cuire son fer ────────────────────────────────────────────────────────────────────────────────
test('smeltDue : au fond, ou plus aucun bouclier ; jamais pour une rechange en surface', () => {
  const inv = { raw_iron: 1, furnace: 3, coal: 2, oak_planks: 6 };
  assert.deepStrictEqual([S.smeltDue(ctx(inv)), S.smeltDue(ctx(inv, { y: -54 })), S.smeltDue(none(inv))], [false, true, true]);
});

test('smeltDue : un four, un fer brut, le bois du bouclier ; avec un lingot il n y a rien à cuire', () => {
  const inv = { raw_iron: 1, furnace: 1, coal: 1, oak_planks: 6 };
  const due = (o, more) => S.smeltDue(none({ ...inv, ...o }, more));
  assert.deepStrictEqual([due({}), due({ iron_ingot: 1 }), due({ raw_iron: 0 }), due({ furnace: 0 }), due({ oak_planks: 5 }), due({ shield: 2 })], [true, false, false, false, false, false]);
  assert.strictEqual(due({ furnace: 0 }, { furnaceNear: true }), true, 'le four laissé à deux pas');
  assert.strictEqual(due({ iron_pickaxe: 0 }), false, 'sans pioche en fer, ses trois fers passent d abord');
});

test('smeltDue : sans charbon une planche brûle, n importe laquelle', () => {
  const due = (wood) => S.smeltDue(none({ raw_iron: 1, furnace: 1, ...wood }));
  assert.deepStrictEqual([{ oak_planks: 6 }, { oak_planks: 7 }, { oak_planks: 6, birch_planks: 4 }, { oak_log: 4 }].map(due), [false, true, false, true]);
});

test('siteC10/NethBot2 : casse à 15,9 min, quatre bûches et un fer brut en poche ; il se refaisait sur place', () => {
  const c = none({ oak_log: 4, raw_iron: 1, furnace: 3 }, { y: -40 });
  assert.deepStrictEqual([S.craftDue(c), S.smeltDue(c), S.logsShort(c)], [false, true, 0]);
  assert.strictEqual(S.craftDue(none({ oak_planks: 3, oak_log: 3, iron_ingot: 1, furnace: 3 })), true, 'le fer cuit, une bûche fendue pour le feu');
});

// ── Le bois qui manque ───────────────────────────────────────────────────────────────────────────
test('logsShort : ce qu il faut couper, d une essence inconnue', () => {
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1 })), 2);
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1, oak_planks: 3, birch_planks: 3 })), 2);
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1, crafting_table: 0 })), 3, 'la table avec');
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1, crafting_table: 0, oak_planks: 4 })), 3, 'elle peut se faire du bois neuf et laisser les quatre planches');
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1, oak_planks: 6 })), 0);
  assert.strictEqual(S.logsShort(ctx({ iron_ingot: 1, shield: 1 })), 0);
  assert.strictEqual(S.logsShort({ inv: {} }), 0, 'bras inconnu');
});

test('logsShort : plus aucun bouclier et du fer pour deux, le bois des deux d un coup', () => {
  assert.deepStrictEqual([1, 2, 9].map((iron_ingot) => S.logsShort(none({ iron_ingot }))), [2, 3, 3]);
  assert.strictEqual(S.logsShort(none({ iron_ingot: 1, raw_iron: 1 })), 3, 'le fer brut compte');
  assert.strictEqual(S.logsShort(none({ iron_ingot: 2, crafting_table: 0, stick: 0 })), 5, 'nu : dix-huit planches');
  assert.strictEqual(S.logsShort(none({ iron_ingot: 2, oak_planks: 6 })), 0, 'de quoi en faire un : pas d arbre pour l autre');
});

test('logsShort : sans fer le bois se prend quand même (le fer est au fond, pas les arbres), feu compris sans charbon', () => {
  assert.deepStrictEqual([S.logsShort(ctx({ oak_planks: 4 })), S.logsShort(ctx({ oak_planks: 6 })), S.logsShort(ctx({ oak_planks: 6, coal: 1 }))], [2, 2, 0]);
});

// ── La remontée volontaire ───────────────────────────────────────────────────────────────────────
const TRIP = { c: none({ iron_ingot: 1 }, { y: -40 }), y: -40, brokenMs: 31000, sinceTripMs: Infinity, day: true, work: true };
test('tripDue : au fond, sans bouclier ni bois, casse de plus de trente secondes, le jour, un signet pour revenir', () => {
  assert.strictEqual(S.tripDue(TRIP), true);
  const no = { 'casse toute fraîche': { brokenMs: 29000 }, 'jamais cassé': { brokenMs: null }, 'déjà en haut': { y: 63 }, 'la nuit': { day: false }, 'pas de signet': { work: false },
    'un voyage il y a neuf minutes': { sinceTripMs: 9 * 60000 }, 'un bouclier au bras': { c: ctx({ iron_ingot: 1 }) }, 'un bouclier dans le sac': { c: none({ iron_ingot: 1, shield: 1 }) },
    'le bois est en poche': { c: none({ iron_ingot: 1, oak_planks: 6 }) }, 'pas un fer': { c: none() }, 'du fer brut sans four': { c: none({ raw_iron: 2 }) }, 'les trois fers de la pioche': { c: none({ iron_pickaxe: 0, iron_ingot: 3 }) } };
  for (const [why, o] of Object.entries(no)) assert.strictEqual(S.tripDue({ ...TRIP, ...o }), false, why);
  assert.strictEqual(S.tripDue({ ...TRIP, sinceTripMs: 10 * 60000 }), true, 'dix minutes après');
  assert.strictEqual(S.tripDue({ ...TRIP, c: none({ raw_iron: 1, furnace: 1 }) }), true, 'du fer brut et un four');
});

// ── La casse ─────────────────────────────────────────────────────────────────────────────────────
/** Une suite de ticks [au bras, dans le sac, autre] → ceux où une casse est vue. */
const broke = (ticks) => { const w = S.createArmWatch(); return ticks.map(([arm, bag, more]) => w.see({ arm, bag, life: 1, alive: true, ...more })).map((v, i) => (v ? i : -1)).filter((i) => i >= 0); };
test('createArmWatch : la casse est vue une fois, avec ou sans rechange', () => {
  assert.deepStrictEqual(broke([[true, 0], [true, 0], [false, 0], [false, 0], [false, 0]]), [2]);
  assert.deepStrictEqual(broke([[true, 1], [false, 1], [true, 0], [false, 0], [false, 0]]), [1, 3], 'puis la rechange, plus tard');
  assert.deepStrictEqual(broke([[false, 0], [false, 1], [false, 0]]), [], 'jamais au bras');
});

test('createArmWatch : retiré, échangé, donné du sac ou au curseur, ce n est pas une casse', () => {
  assert.deepStrictEqual(broke([[true, 0], [false, 1], [false, 1]]), [], 'dans le sac');
  assert.deepStrictEqual(broke([[true, 1], [true, 0], [true, 0]]), [], 'le bras garde le sien');
  assert.deepStrictEqual(broke([[true, 0], [false, 0, { cursor: true }], [false, 0, { cursor: true }], [false, 1]]), [], 'au curseur, puis dans le sac');
  assert.deepStrictEqual(broke([[true, 0], [false, 0, { cursor: true }], [true, 0], [false, 0]]), [3], 'revenu au bras, puis cassé');
});

test('createArmWatch : une mort ne compte pas, ni la vie d après', () => {
  assert.deepStrictEqual(broke([[true, 0], [false, 0, { alive: false }], [false, 0]]), [], 'la poche se vide avant que les PV tombent à zéro');
  assert.deepStrictEqual(broke([[true, 0], [false, 0, { life: 2 }], [false, 0, { life: 2 }]]), []);
  assert.deepStrictEqual(broke([[true, 0], [true, 0, { life: 2 }], [false, 0, { life: 2 }]]), [2], 'celui de la nouvelle vie, si');
});

test('le plus gros tas, bûches comprises : la trace de la casse', () => {
  assert.deepStrictEqual([{}, { oak_planks: 3, birch_planks: 5 }, { oak_planks: 3, oak_log: 2, birch_planks: 5 }].map(S.planksOfOne), [0, 5, 11]);
});
