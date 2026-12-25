'use strict';
// TROUSSE DE SECOURS (23/12) — décisions pures : quand la demander, quoi donner, à qui et par où.
const test = require('node:test');
const assert = require('node:assert');
const K = require('./rescueKit');
const { IRON_ARMOR_CHAIN, diamondChain, firstUnmet } = require('./goals');

const T0 = 1_800_000_000_000;
/** { nom: nombre } → piles de 64, comme dans un sac. */
const bag = (o) => Object.entries(o).flatMap(([name, n]) => {
  const max = /_(pickaxe|sword|axe)$|^shield$/.test(name) ? 1 : 64;
  const out = [];
  for (let left = n; left > 0; left -= max) out.push({ name, count: Math.min(max, left) });
  return out;
});

test('plus de pioche ni de quoi en refaire une : je le dis ; avec trois bûches, je me débrouille', () => {
  const s = (o) => K.stripped(bag(o));
  assert.strictEqual(s({}), true, 'réapparu sans rien');
  assert.strictEqual(s({ cobblestone: 60, crafting_table: 1 }), true, 'pioche cassée au fond, plus un bâton');
  assert.strictEqual(s({ oak_log: 1 }), true);
  assert.strictEqual(s({ oak_log: 3 }), false, 'table, bâtons et pioche de bois');
  assert.strictEqual(s({ cobblestone: 3, stick: 2, crafting_table: 1 }), false);
  assert.strictEqual(s({ cobblestone: 3, stick: 2 }), true);
  for (const p of ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe']) assert.strictEqual(s({ [p]: 1 }), false, p);
});

test('donneur complet (aprp1/NethBot2) : une pioche de pierre, l épée de bois, la table, des bâtons, du bois, une pile de pierre', () => {
  const k = K.kitPlan(bag({ oak_planks: 9, wooden_sword: 1, stone_sword: 1, stick: 14, cobblestone: 153, oak_log: 10, stone_pickaxe: 3,
    crafting_table: 1, stone_axe: 1, iron_pickaxe: 1, wooden_pickaxe: 1 }), { worn: 4 });
  assert.deepStrictEqual(k, { pick: 'stone_pickaxe', craft: false, items: { wooden_sword: 1, stick: 4, oak_log: 8, crafting_table: 1, cobblestone: 64 } });
});

test('la trousse suffit : le bot dépouillé n a plus que des crafts à faire avant de redescendre', () => {
  const wood = /^(logs|planks_|plank_buffer|cobble_|wooden_pickaxe|block_buffer)/;
  for (const [who, worn, o] of [
    ['aprp1 NB2', 4, { oak_planks: 9, wooden_sword: 1, stone_sword: 1, stick: 14, cobblestone: 153, oak_log: 10, stone_pickaxe: 3, crafting_table: 1, iron_pickaxe: 1 }],
    ['carteC10 NB1, au début', 0, { stick: 1, cobblestone: 90, birch_planks: 7, birch_log: 16, crafting_table: 1, stone_pickaxe: 3, stone_sword: 1 }],
  ]) {
    const k = K.kitPlan(bag(o), { worn });
    const inv = Object.assign({ [k.pick]: 1 }, k.items);
    const g = firstUnmet(IRON_ARMOR_CHAIN, { inv, worn: [], y: 66 });
    assert.ok(g && !wood.test(g.name), `${who} → ${g && g.name}`);
  }
});

test('le donneur garde de quoi travailler : une pioche, de quoi en refaire une, du bois, de la pierre', () => {
  const plan = (o, worn = 2) => K.kitPlan(bag(o), { worn });
  assert.strictEqual(plan({ stone_pickaxe: 1, cobblestone: 2 }), null, 'sa seule pioche');
  assert.strictEqual(plan({ stone_pickaxe: 2, cobblestone: 40 }), null, 'deux pioches, plus un bout de bois');
  assert.strictEqual(plan({ stone_pickaxe: 2, cobblestone: 40, oak_log: 2 }).pick, 'stone_pickaxe');
  assert.strictEqual(plan({ stone_pickaxe: 1, iron_pickaxe: 1 }).pick, 'stone_pickaxe', 'il a celle de fer');
  assert.deepStrictEqual(plan({ stone_pickaxe: 1, cobblestone: 30, stick: 6, crafting_table: 1 }),
    { pick: 'stone_pickaxe', craft: 'stone_pickaxe', items: { stick: 2 } }, 'il en taille une avant de partir');
  assert.strictEqual(plan({ stone_pickaxe: 1, wooden_pickaxe: 1 }).pick, 'wooden_pickaxe', 'faute de mieux');
  assert.strictEqual(plan({ wooden_pickaxe: 1 }), null);
  const k = plan({ stone_pickaxe: 3, stone_sword: 1, stick: 5, oak_log: 4, cobblestone: 30, crafting_table: 1 });
  assert.deepStrictEqual(k.items, {}, 'ni sa seule épée, ni sa table, ni ses dernières bûches');
});

test('deux épées : la moins bonne ; un bouclier en poche alors qu il en porte un : donné', () => {
  const k = K.kitPlan(bag({ stone_pickaxe: 3, stone_sword: 2, iron_sword: 1, shield: 1 }), { worn: 4, shieldOn: true });
  assert.deepStrictEqual([k.items.stone_sword, k.items.iron_sword, k.items.shield], [1, undefined, 1]);
  assert.strictEqual(K.kitPlan(bag({ stone_pickaxe: 3, shield: 1 }), { worn: 4 }).items.shield, undefined, 'le sien');
});

test('le trajet : à pied s il est tout près, par la base depuis le fond ; plus de 40 s, non', () => {
  const mate = { x: 60, y: 67, z: 0 };
  // carteC10 18,49 : NethBot1 à y -16, NethBot2 en surface à 58 blocs : la marche creuse deux minutes, la base est à 20 blocs de lui.
  assert.deepStrictEqual([K.kitTrip({ self: { x: 2, y: -16, z: 0 }, mate, safe: { x: 42, y: 70, z: 0 } }).via, K.kitTrip({ self: { x: 2, y: -16, z: 0 }, mate })], ['home', undefined].map((v) => v || null));
  assert.strictEqual(K.kitTrip({ self: { x: 40, y: 66, z: 0 }, mate, safe: { x: 42, y: 70, z: 0 } }).via, 'walk');
  assert.strictEqual(K.kitTrip({ self: { x: 400, y: 66, z: 0 }, mate, safe: { x: 260, y: 70, z: 0 } }), null, 'trop loin');
  assert.strictEqual(K.kitTrip({ self: { x: 400, y: 66, z: 0 }, mate, canTp: true }).via, 'tpa');
});

test('à qui : celui qui n a plus de pioche, battement frais, pas deux fois ; un équipier complet passe d abord', () => {
  const m = (o) => Object.assign({ name: 'NethBot2', role: 'worker', x: 30, y: 66, z: 0, at: T0 - 5000, noPick: T0 - 9000 }, o);
  const pick = (o, x) => { const j = K.pickKitMate(Object.assign({ mates: [m(o)], selfName: 'NethBot1', now: T0, self: { x: 0, y: 66, z: 0 }, worn: 4 }, x)); return j && j.to; };
  assert.strictEqual(pick(), 'NethBot2');
  assert.strictEqual(pick({ noPick: undefined }), null);
  assert.strictEqual(pick({ at: T0 - 90000 }), null, 'plus de nouvelles');
  assert.strictEqual(pick({}, { rest: new Map([['NethBot2', T0 + 1000]]) }), null, 'déjà servi');
  assert.strictEqual(pick({ noPick: T0 - 3000 }, { worn: 2 }), null, 'je laisse passer un équipier complet');
  assert.strictEqual(pick({ noPick: T0 - 9000 }, { worn: 2 }), 'NethBot2');
  assert.strictEqual(pick({ name: 'NethBot1' }), null);
  // Il est là où l'un de nous vient de mourir : seulement un donneur complet et en forme.
  const nest = () => true;
  assert.deepStrictEqual([pick({}, { nest, worn: 3, hp: 20 }), pick({}, { nest, worn: 4, hp: 15 }), pick({}, { nest, worn: 4, hp: 20 })], [null, null, 'NethBot2']);
});

test('le donneur part en forme ; de nuit, en armure', () => {
  const f = (o) => K.donorFit(Object.assign({ hp: 20, food: 15, worn: 1 }, o));
  assert.deepStrictEqual([f(), f({ hp: 12 }), f({ food: 4 }), f({ threat: 9 }), f({ night: true }), f({ night: true, worn: 3 })], [true, false, false, false, false, true]);
});

// ─── TROUSSE DE FOND (25/12) ────────────────────────────────────────────────────────────────────
// Dix morts sans reprise en sept parties : l'armure revient en 0,3 à 2,3 min, les outils en 3,7 à 6,1, et chaque fois un équipier avait une
// pioche en fer de trop ou 3 diamants. Les vraies trousses : `stone_sword + cobblestone 16`, `wooden_pickaxe + stone_sword`.
const USES = { stone_pickaxe: 131, iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };
/** Une pioche à qui il reste `left` coups, comme mineflayer la décrit. */
const left = (name, n) => ({ name, count: 1, maxDurability: USES[name], durabilityUsed: USES[name] - n });
const BENCH = { stick: 4, crafting_table: 1 };
const IRON4 = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];

test('fond : la meilleure pioche que je peux céder en gardant la mienne, dans l ordre ; sinon, pierre ou bois comme avant', () => {
  const plan = (o, opt) => { const k = K.kitPlan(bag(o), Object.assign({ worn: 4 }, opt)); return k && [k.pick, k.craft, !!k.deep]; };
  assert.deepStrictEqual(plan({ diamond_pickaxe: 1, iron_pickaxe: 1, stone_pickaxe: 3, diamond: 9, ...BENCH }), ['iron_pickaxe', false, true], 'la mienne est en diamant');
  assert.deepStrictEqual(plan({ netherite_pickaxe: 1, iron_pickaxe: 1 }), ['iron_pickaxe', false, true]);
  assert.deepStrictEqual(plan({ iron_pickaxe: 2, stone_pickaxe: 3, diamond: 9, ...BENCH }), ['iron_pickaxe', false, true], 'j en ai deux');
  assert.deepStrictEqual(plan({ iron_pickaxe: 1, stone_pickaxe: 3, diamond: 3, ...BENCH }), ['iron_pickaxe', 'diamond_pickaxe', true], 'je me taille la mienne en diamant');
  assert.deepStrictEqual(plan({ iron_pickaxe: 1, diamond: 3, oak_log: 2 }), ['iron_pickaxe', 'diamond_pickaxe', true], 'deux bûches : la table et les bâtons');
  assert.deepStrictEqual(plan({ diamond_pickaxe: 1, iron_ingot: 3, diamond: 9, ...BENCH }), ['iron_pickaxe', 'iron_pickaxe', true], 'trois lingots avant trois diamants');
  assert.deepStrictEqual(plan({ diamond_pickaxe: 1, iron_ingot: 2, diamond: 3, ...BENCH }), ['diamond_pickaxe', 'diamond_pickaxe', true]);
  assert.deepStrictEqual(plan({ diamond_pickaxe: 2, stone_pickaxe: 3 }), ['diamond_pickaxe', false, true], 'celle que je viens de lui tailler');
  // Pas de quoi en garder une : comme avant.
  assert.deepStrictEqual(plan({ iron_pickaxe: 1, stone_pickaxe: 1, diamond: 2, ...BENCH }), ['stone_pickaxe', false, false], 'deux diamants');
  assert.deepStrictEqual(plan({ iron_pickaxe: 1, stone_pickaxe: 1, diamond: 3, stick: 1, crafting_table: 1 }), ['stone_pickaxe', false, false], 'un bâton, pas de bois');
  assert.deepStrictEqual(plan({ iron_pickaxe: 1, stone_pickaxe: 1, diamond: 3, stick: 4, oak_planks: 3 }), ['stone_pickaxe', false, false], 'pas de table');
  assert.strictEqual(plan({ iron_pickaxe: 1, iron_ingot: 2, diamond: 2, ...BENCH }), null, 'ma seule pioche');
  assert.strictEqual(plan({ diamond_pickaxe: 1, iron_ingot: 2, diamond: 2, ...BENCH }), null);
});

test('fond : mes lingots promis ou dus à mon armure n y passent pas ; une taille ratée → la trousse suivante, jamais rien', () => {
  const plan = (o, opt) => { const k = K.kitPlan(bag(o), Object.assign({ worn: 4 }, opt)); return k && [k.pick, k.craft]; };
  const me = { diamond_pickaxe: 1, iron_ingot: 7, diamond: 3, stone_pickaxe: 1, ...BENCH };
  assert.deepStrictEqual(plan(me, { reserve: 4 }), ['iron_pickaxe', 'iron_pickaxe']);
  assert.deepStrictEqual(plan(me, { reserve: 5 }), ['diamond_pickaxe', 'diamond_pickaxe']);
  assert.deepStrictEqual(plan(me, { no: ['iron_pickaxe'] }), ['diamond_pickaxe', 'diamond_pickaxe']);
  assert.deepStrictEqual(plan(me, { no: ['iron_pickaxe', 'diamond_pickaxe'] }), ['stone_pickaxe', false]);
  assert.deepStrictEqual(plan({ stone_pickaxe: 1, wooden_pickaxe: 1, cobblestone: 30, stick: 6, crafting_table: 1 }, { no: ['stone_pickaxe'] }), ['wooden_pickaxe', false]);
  assert.strictEqual(plan({ stone_pickaxe: 1, cobblestone: 30, stick: 6, crafting_table: 1 }, { no: ['stone_pickaxe'] }), null);
});

test('fond : une pioche presque usée n est ni un cadeau, ni ce qui me reste pour travailler (80 coups)', () => {
  const plan = (items) => { const k = K.kitPlan(items, { worn: 4 }); return k && [k.pick, k.craft]; };
  const dia = left('diamond_pickaxe', 900);
  assert.deepStrictEqual(plan([dia, left('iron_pickaxe', 80)]), ['iron_pickaxe', false]);
  assert.strictEqual(plan([dia, left('iron_pickaxe', 79)]), null);
  assert.deepStrictEqual(plan([left('iron_pickaxe', 80), { name: 'iron_pickaxe', count: 1 }]), ['iron_pickaxe', false], 'usure absente : neuve');
  assert.strictEqual(plan([left('iron_pickaxe', 250), left('iron_pickaxe', 40)]), null, 'il me resterait 40 coups');
  assert.strictEqual(plan([left('diamond_pickaxe', 79), left('iron_pickaxe', 250)]), null, 'la mienne en diamant va casser');
  const bench = [{ name: 'diamond', count: 3 }, { name: 'stick', count: 4 }, { name: 'crafting_table', count: 1 }];
  assert.deepStrictEqual(plan([left('diamond_pickaxe', 20), left('iron_pickaxe', 250), ...bench]), ['iron_pickaxe', 'diamond_pickaxe'], 'elle va casser, trois diamants : la suivante');
  assert.deepStrictEqual(plan([dia, left('iron_pickaxe', 30), { name: 'iron_ingot', count: 3 }, ...bench]), ['iron_pickaxe', 'iron_pickaxe'], 'la sienne sera neuve');
});

test('fond : laquelle part ? Avec deux en fer je garde la meilleure ; la mienne en diamant, il a la meilleure ; jamais ma dernière', () => {
  const a = left('iron_pickaxe', 90), b = left('iron_pickaxe', 240), c = left('iron_pickaxe', 30), d = left('diamond_pickaxe', 900), e = left('diamond_pickaxe', 1561);
  const gift = (items, name = 'iron_pickaxe') => K.giftPick(items, name);
  assert.strictEqual(gift([b, a]), a);
  assert.strictEqual(gift([a, b, c]), a);
  assert.strictEqual(gift([a, b, d]), b);
  assert.strictEqual(gift([a, b, left('diamond_pickaxe', 40)]), a, 'je retravaille bientôt en fer');
  assert.deepStrictEqual([gift([b]), gift([b, c]), gift([d, c]), gift([])], [null, null, null, null]);
  assert.strictEqual(gift([e, d], 'diamond_pickaxe'), d);
  assert.strictEqual(gift([d, left('netherite_pickaxe', 2000)], 'diamond_pickaxe'), d);
  assert.strictEqual(gift([d], 'diamond_pickaxe'), null);
  // Pierre, bois, épée : la moins usée, comme avant.
  const s = left('stone_pickaxe', 127);
  assert.strictEqual(gift([left('stone_pickaxe', 11), s], 'stone_pickaxe'), s);
  assert.strictEqual(gift([s], 'stone_pickaxe'), s);
});

test('fond : ce qui part avec, en peu de lancers ; la pierre des abysses vaut l autre', () => {
  const kit = (o, opt) => K.kitPlan(bag(Object.assign({ diamond_pickaxe: 1, iron_pickaxe: 1 }, o)), Object.assign({ worn: 4 }, opt)).items;
  assert.deepStrictEqual(kit({ cobbled_deepslate: 100, cobblestone: 5, torch: 40, stick: 9, stone_sword: 1, diamond_sword: 1, crafting_table: 1, oak_log: 12, oak_planks: 20 }),
    { cobbled_deepslate: 64, stone_sword: 1, torch: 16, stick: 4 }, 'ni bûches, ni planches, ni ma table');
  // La pierre : une pile entière d'un geste ; sinon seize, et il m'en reste huit.
  assert.deepStrictEqual(kit({ cobbled_deepslate: 36 }), { cobbled_deepslate: 16 });
  assert.deepStrictEqual(kit({ cobblestone: 10, cobbled_deepslate: 14 }), { cobbled_deepslate: 14, cobblestone: 2 });
  assert.deepStrictEqual(kit({ cobblestone: 20 }), { cobblestone: 12 });
  assert.deepStrictEqual(kit({ cobblestone: 15 }), {});
  assert.deepStrictEqual(kit({ cobblestone: 84 }), { cobblestone: 64 });
  assert.deepStrictEqual(kit({ cobblestone: 84 }, { worn: 3 }), { cobblestone: 20 }, 'pas encore équipé : j en garde 24 au moins, donc la petite pile');
  // Les torches : la moitié, seize au plus.
  assert.deepStrictEqual([15, 16, 25, 90].map((n) => kit({ torch: n }).torch), [undefined, 8, 12, 16]);
  // Les bâtons : deux me restent, pour ma prochaine pioche.
  assert.deepStrictEqual([3, 4, 5, 6, 20].map((n) => kit({ stick: n }).stick), [undefined, 2, 3, 4, 4]);
  assert.deepStrictEqual(kit({ shield: 1 }, { shieldOn: true }), { shield: 1 });
  assert.deepStrictEqual(kit({ shield: 1, iron_sword: 1 }), {}, 'les miens');
  // Deux tables : une pour lui. Avec une épée de bois il s'arrêterait en tailler une de pierre avant de descendre : pas de table.
  assert.strictEqual(kit({ crafting_table: 2, stone_sword: 1, iron_sword: 1 }).crafting_table, 1);
  assert.strictEqual(kit({ crafting_table: 2, wooden_sword: 1, iron_sword: 1 }).crafting_table, undefined);
  assert.strictEqual(kit({ crafting_table: 2, iron_sword: 1 }).crafting_table, undefined);
});

test('fond, acceptation : dépouillé en surface, 3 ou 4 pièces portées, chaque trousse de fond le fait redescendre tout de suite', () => {
  const deepBag = { cobbled_deepslate: 100, torch: 40, stick: 9, crafting_table: 1, oak_log: 3 };
  for (const [who, o, pick] of [
    ['fer en trop, mine en diamant', { diamond_pickaxe: 1, iron_pickaxe: 1, stone_sword: 1, diamond_sword: 1, ...deepBag }, 'iron_pickaxe'],
    ['deux en fer', { iron_pickaxe: 2, ...deepBag }, 'iron_pickaxe'],
    ['deux en diamant', { diamond_pickaxe: 2, ...deepBag }, 'diamond_pickaxe'],
    ['deux tables, deux épées', { diamond_pickaxe: 1, iron_pickaxe: 1, stone_sword: 1, iron_sword: 1, ...deepBag, crafting_table: 2 }, 'iron_pickaxe'],
    ['deux tables, une épée de bois', { diamond_pickaxe: 1, iron_pickaxe: 1, wooden_sword: 1, iron_sword: 1, ...deepBag, crafting_table: 2 }, 'iron_pickaxe'],
    ['juste assez de pierre', { diamond_pickaxe: 1, iron_pickaxe: 1, cobblestone: 24 }, 'iron_pickaxe'],
  ]) {
    for (const worn of [IRON4.slice(1), IRON4]) {
      const k = K.kitPlan(bag(o), { worn: 4 });
      assert.strictEqual(k.pick, pick, who);
      const g = firstUnmet(diamondChain(192), { inv: Object.assign({ [k.pick]: 1 }, k.items), worn, y: 109 });
      assert.strictEqual(g && g.name, 'descend_y54', `${who}, ${worn.length} pièces`);
    }
  }
  // Le témoin : la trousse relevée en jeu (épée de pierre, seize pierres) le laisse au bois.
  assert.notStrictEqual(firstUnmet(diamondChain(192), { inv: { wooden_pickaxe: 1, stone_sword: 1, cobblestone: 16 }, worn: IRON4, y: 109 }).name, 'descend_y54');
});

test('je n ai que de la pierre : seize secondes à celui qui a des diamants, sinon la première trousse arrivée est la moins bonne', () => {
  const him = (o) => Object.assign({ name: 'NethBot2', role: 'worker', x: 30, y: 66, z: 0, at: T0 - 2000, noPick: T0 - 9000 }, o);
  const rich = (o) => Object.assign({ name: 'NethBot3', role: 'worker', x: 90, y: -50, z: 0, at: T0 - 20000, diamonds: 14 }, o);
  const go = (mates, o) => !!K.pickKitMate(Object.assign({ mates, selfName: 'NethBot1', now: T0, self: { x: 0, y: 66, z: 0 }, worn: 4, poor: true }, o));
  assert.deepStrictEqual([go([him(), rich()]), go([him(), rich()], { poor: false })], [false, true]);
  assert.strictEqual(go([him(), rich({ diamonds: 0, diaWorn: 1 })]), false, 'ses diamants sont sur lui');
  assert.strictEqual(go([him({ noPick: T0 - 16000 }), rich()]), true, 'personne n est venu : j y vais');
  // Personne d'autre ne peut lui en donner une : tout de suite.
  assert.strictEqual(go([him({ diamonds: 3 })]), true, 'nous ne sommes que deux');
  for (const o of [{ diamonds: 0 }, { at: T0 - 90000 }, { noPick: T0 - 9000 }, { role: 'mapper' }, { name: 'NethBot1' }]) assert.strictEqual(go([him(), rich(o)]), true, JSON.stringify(o));
  assert.strictEqual(go([him({ noPick: T0 - 6000 }), rich({ diamonds: 0 })], { worn: 2 }), false, 'huit secondes à un équipier complet, comme avant');
  // La même règle quand la trousse part avec une pièce d'armure (index.js, aidKit).
  const y = (o) => K.yieldMs(Object.assign({ mates: [him(), rich()], selfName: 'NethBot1', to: 'NethBot2', now: T0 }, o));
  assert.deepStrictEqual([y({ poor: true }), y(), y({ worn: 2 }), y({ poor: true, mates: [him()] })], [K.POOR_YIELD_MS, 0, K.YIELD_MS, 0]);
});
