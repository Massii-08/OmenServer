'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { invCount, buildCtxInv, MVP_CHAIN, IRON_CHAIN, DIAMOND_CHAIN, chainFor, firstUnmet, nextObjectiveAfter, DIAMOND_TARGET, wantsOpportunisticArmor } = require('./goals');

// Faux bot : inventaire = liste d'items {name, count}
function fakeBot(items) {
  return { inventory: { items: () => items.map((i) => ({ name: i[0], count: i[1] })) } };
}

test('invCount somme les piles du meme item', () => {
  const bot = fakeBot([['oak_planks', 4], ['oak_planks', 3], ['stick', 2]]);
  const inv = buildCtxInv(bot);
  assert.strictEqual(invCount(inv, 'oak_planks'), 7);
  assert.strictEqual(invCount(inv, 'stick'), 2);
  assert.strictEqual(invCount(inv, 'cobblestone'), 0);
});

test('firstUnmet renvoie le 1er but non satisfait dans l\'ordre', () => {
  // inventaire vide -> 1er but = recolter du bois
  let ctx = { inv: {}, hasTable: false };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx).name, 'logs');

  // a deja 3 logs -> but suivant = planks
  ctx = { inv: { oak_log: 3 }, hasTable: false };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx).name, 'planks');

  // objectif atteint (a une pioche pierre) -> firstUnmet = null
  ctx = { inv: { stone_pickaxe: 1 }, hasTable: true };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx), null);
});

test('la chaine MVP ne contient plus de but place_table', () => {
  assert.ok(!MVP_CHAIN.some((g) => g.name === 'place_table'));
});

test('ordre exact de la chaine MVP (7 buts)', () => {
  assert.deepStrictEqual(
    MVP_CHAIN.map((g) => g.name),
    ['logs', 'planks', 'crafting_table', 'sticks', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe'],
  );
});

test('a une table en inventaire (pas posee) -> but suivant = sticks', () => {
  // crafting_table dans l\'inv suffit (portable) ; hasTable est ignore
  const ctx = { inv: { oak_planks: 12, crafting_table: 1 }, hasTable: false };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx).name, 'sticks');
});

test('a table + planks + sticks -> but suivant = wooden_pickaxe', () => {
  const ctx = { inv: { crafting_table: 1, oak_planks: 6, stick: 4 }, hasTable: false };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx).name, 'wooden_pickaxe');
});

// --- Chaîne FER ---

test('chainFor selectionne MVP (pierre) ou IRON selon l\'objectif', () => {
  assert.strictEqual(chainFor('iron_pickaxe'), IRON_CHAIN);
  assert.strictEqual(chainFor('stone_pickaxe'), MVP_CHAIN);
  assert.strictEqual(chainFor(undefined), MVP_CHAIN);  // défaut
});

test('ordre exact de la chaine FER (12 buts, cobble scindé pick/four)', () => {
  assert.deepStrictEqual(
    IRON_CHAIN.map((g) => g.name),
    ['logs', 'planks', 'crafting_table', 'sticks', 'wood_sword', 'wooden_pickaxe',
     'cobble_pick', 'stone_pickaxe', 'cobble_furnace', 'furnace',
     'iron_ore', 'iron_ingot', 'iron_pickaxe'],
  );
});

test('IRON firstUnmet : vide -> logs ; pioche fer -> null (tout fait)', () => {
  assert.strictEqual(firstUnmet(IRON_CHAIN, { inv: {} }).name, 'logs');
  assert.strictEqual(firstUnmet(IRON_CHAIN, { inv: { iron_pickaxe: 1 } }), null);
});

test('IRON firstUnmet : a four + 3 raw_iron (pioches+sticks) -> iron_ingot (smelt)', () => {
  // état réaliste mi-chaîne : pioches bois+pierre, four en poche, sticks restants, minerai miné
  const ctx = { inv: { wooden_pickaxe: 1, stone_pickaxe: 1, furnace: 1, stick: 4, raw_iron: 3, crafting_table: 1 } };
  assert.strictEqual(firstUnmet(IRON_CHAIN, ctx).name, 'iron_ingot');
});

test('IRON firstUnmet : lingots fondus -> iron_pickaxe (dernier but)', () => {
  const ctx = { inv: { wooden_pickaxe: 1, stone_pickaxe: 1, furnace: 1, stick: 4, iron_ingot: 3, crafting_table: 1 } };
  assert.strictEqual(firstUnmet(IRON_CHAIN, ctx).name, 'iron_pickaxe');
});

test('phase3 : table PERDUE + planks épuisées (pioche bois en poche) → la chaîne ré-ouvre le BOIS', () => {
  // vécu V3Res4 : kick avant reclaim → table envolée, 0 planks → le craft 3×3 suivant échouait
  // en boucle (no_table:unknown_item) car logs/planks restaient « met » via la pioche bois.
  const ctx = { inv: { wooden_pickaxe: 1, stick: 4, cobblestone: 3 } };
  assert.strictEqual(firstUnmet(IRON_CHAIN, ctx).name, 'logs');
  const ctx2 = { inv: { wooden_pickaxe: 1, stick: 4, cobblestone: 3 } };
  assert.strictEqual(firstUnmet(MVP_CHAIN, ctx2).name, 'logs');
  // table en poche + sticks → le raccourci pioche redevient valable (pas de re-récolte)
  const ctx3 = { inv: { wooden_pickaxe: 1, stick: 4, cobblestone: 3, crafting_table: 1 } };
  assert.notStrictEqual(firstUnmet(IRON_CHAIN, ctx3).name, 'logs');
});

test('IRON cobble scindé : 3 cobble + pioche pierre -> cobble_furnace (pas re-pick)', () => {
  // après la pioche pierre (S), cobble_pick est gaté par S ; il reste à gather les 8 du four
  const ctx = { inv: { wooden_pickaxe: 1, stone_pickaxe: 1, stick: 4, crafting_table: 1 } };
  assert.strictEqual(firstUnmet(IRON_CHAIN, ctx).name, 'cobble_furnace');
});

// --- Chaîne DIAMANT ---

test('chainFor("diamond") selectionne DIAMOND_CHAIN', () => {
  assert.strictEqual(chainFor('diamond'), DIAMOND_CHAIN);
});

test('DIAMOND_CHAIN contient les 12 buts IRON, le fer en vue avant iron_ore, + 3 buts diamant en queue', () => {
  const names = DIAMOND_CHAIN.map((g) => g.name);
  assert.deepStrictEqual(
    names,
    ['dia_pick_sticks', 'dia_pick', 'dia_armor', 'dia_wood', 'logs', 'planks', 'crafting_table', 'sticks', 'wood_sword', 'wooden_pickaxe',
     'cobble_pick', 'stone_pickaxe', 'cobble_furnace', 'furnace',
     'mountain_iron', 'iron_cave', 'iron_ore', 'ingot_coal', 'ingot_fuel', 'iron_ingot',
     'dia_shield_wood', 'dia_shield_trip', 'iron_pickaxe', 'dia_shield_smelt', 'dia_spare_shield', 'sword',
     'dia_spare_sticks', 'dia_spare_smelt', 'dia_spare_pick',
     'cobble_buffer', 'descend_y54', 'diamond_caves'],
  );
});

test('DIAMOND firstUnmet : inventaire vide -> logs (1er but)', () => {
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, { inv: {} }).name, 'logs');
});

test('DIAMOND firstUnmet : pioche fer obtenue -> cobble_buffer (16 cobble pour murage)', () => {
  const ctx = { inv: { iron_pickaxe: 1, stick: 4 }, y: 64 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'cobble_buffer');
});

test('DIAMOND firstUnmet : pioche fer + 16 cobble + Y=64 -> descend_y54', () => {
  const ctx = { inv: { iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: 64 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'descend_y54');
});

// Cave-first (Massii 26/07) : le dernier but du diamant n'est plus un strip-mine mais la
// chasse aux minerais MAPPES, EXPOSES et SECS ; le tunnel n'est plus qu'un trajet.
test('DIAMOND firstUnmet : Y atteint -54, pioche fer, cobble -> diamond_caves', () => {
  const ctx = { inv: { iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'diamond_caves');
});

test('DIAMOND firstUnmet : cible CONTINUE atteinte -> null (objectif fini)', () => {
  // Depuis le 26/07 la fin n'est plus « 1 diamant » mais DIAMOND_TARGET (demande « en continu »).
  // NB : la pioche fait partie de l'etat — un diamant en poche ne la remplace pas (elle casse).
  const ctx = { inv: { diamond: DIAMOND_TARGET, iron_pickaxe: 1 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx), null);
});

test('DIAMOND monotonie : diamond:1 satisfait tout l AMONT (outils/bois consommes)', () => {
  // Un diamant en poche PROUVE que bois, outils et four sont derriere nous : aucun but amont ne
  // doit se rouvrir. Seuls les 3 buts de queue (cobble/descente/chasse) restent ouverts, car la
  // cible est desormais CONTINUE — c'est precisement ce qui empeche le bot de s'arreter au 1er.
  // Les buts d'OUTIL sont exclus eux aussi : une pioche casse, un diamant ne la remplace pas.
  // 24/10 : le raccourci amont exige AUSSI une pioche fer+ en poche (sinon pioche cassée → stall à vie).
  const ctx = { inv: { diamond: 1, iron_pickaxe: 1 }, y: -54 };
  const queue = ['cobble_buffer', 'descend_y54', 'diamond_caves',
                 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe'];
  for (const goal of DIAMOND_CHAIN) {
    if (queue.includes(goal.name)) continue;
    assert.ok(goal.met(ctx), `but "${goal.name}" devrait etre satisfait quand diamond:1`);
  }
});

test('DIAMOND descend_y54 : met=false en surface, true en profondeur, true si cible atteinte', () => {
  const goal = DIAMOND_CHAIN.find((g) => g.name === 'descend_y54');
  assert.strictEqual(goal.met({ inv: {}, y: 64 }), false);
  assert.strictEqual(goal.met({ inv: {}, y: -52 }), true);
  // ⚠️ un bot REMONTE (fuite, faim) avec quelques diamants doit REDESCENDRE : l'ancien gating
  // `|| diamond>=1` le laissait en surface pour toujours.
  assert.strictEqual(goal.met({ inv: { diamond: 3 }, y: 70 }), false);
  assert.strictEqual(goal.met({ inv: { diamond: DIAMOND_TARGET }, y: 70 }), true);
});

// 24/12, siteD14/NethBot3 : au milieu d'une grotte à diamants, la descente refusée à -49, -51, -50 puis -53, et relancée 3 min 36.
const { DIAMOND_ARMOR_CHAIN, DEEP_ENOUGH_Y, galleryY } = require('./goals');
test('DIAMOND descend_y54 : atteint dès -45, la chasse commence ; l armure en diamant veut toujours -52 (sa galerie l exige)', () => {
  const dia = DIAMOND_CHAIN.find((g) => g.name === 'descend_y54');
  const arm = DIAMOND_ARMOR_CHAIN.find((g) => g.name === 'descend_y54');
  assert.deepStrictEqual([-44, -45, -49, -51, -52].map((y) => dia.met({ inv: {}, y })), [false, true, true, true, true]);
  assert.deepStrictEqual([-45, -49, -51, -52].map((y) => arm.met({ inv: {}, y })), [false, false, false, true]);
  assert.strictEqual(dia.met({ inv: {} }), false, 'hauteur inconnue');
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, { inv: { iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -49 }).name, 'diamond_caves');
  assert.strictEqual(dia.args.targetY, -54, 'une descente lancée va toujours au fond');
  assert.strictEqual(DEEP_ENOUGH_Y, -45);
});

test('galleryY : la galerie de repli se perce à sa hauteur de -51 à -45 ; branchMine ne la refuse nulle part au fond', () => {
  assert.deepStrictEqual([-54, -52, -51, -45, -44, undefined, null, NaN].map((y) => galleryY(y, -54)), [-54, -54, -51, -45, -54, -54, -54, -54]);
  assert.strictEqual(galleryY(-51.5, -54), -52, 'sur une dalle : un entier');
  for (let y = -60; y <= -45; y += 0.25) {
    const t = galleryY(y, -54);
    assert.ok(Number.isInteger(t) && y <= t + 2 && y >= t - 6, `${y} → ${t} : hors de la fenêtre de skills/branchMine.js`);
  }
});

// 24/12, quatre parties longues : le fond donne de la pierre des abysses par piles (il en jette), le but ne comptait que la claire. Cinq bots
// sur douze sont remontés de y -53 à y 0 pour 16 pierres : 19 min, puis la redescente.
test('DIAMOND cobble_buffer : la pierre des abysses fait la réserve, elle mure la lave aussi bien', () => {
  const { DIAMOND_ARMOR_CHAIN } = require('./goals');
  for (const chain of [DIAMOND_CHAIN, DIAMOND_ARMOR_CHAIN]) {
    const goal = chain.find((g) => g.name === 'cobble_buffer');
    assert.strictEqual(goal.met({ inv: { cobbled_deepslate: 32 }, y: -53 }), true);
    assert.strictEqual(goal.met({ inv: { cobbled_deepslate: 10, cobblestone: 6 }, y: -53 }), true, 'les deux ensemble');
    assert.strictEqual(goal.met({ inv: { cobbled_deepslate: 9, cobblestone: 6 }, y: -53 }), false);
  }
});

test('DIAMOND cobble_buffer : met=true si cobble>=16 OU cible continue atteinte', () => {
  const goal = DIAMOND_CHAIN.find((g) => g.name === 'cobble_buffer');
  assert.strictEqual(goal.met({ inv: { cobblestone: 16 } }), true);
  assert.strictEqual(goal.met({ inv: { diamond: 3 } }), false);
  assert.strictEqual(goal.met({ inv: { diamond: DIAMOND_TARGET } }), true);
});

test('DIAMOND : le but iron_pickaxe N\'est PLUS le dernier (le diamant l\'est)', () => {
  const names = DIAMOND_CHAIN.map((g) => g.name);
  assert.notStrictEqual(names[names.length - 1], 'iron_pickaxe');
  assert.strictEqual(names[names.length - 1], 'diamond_caves');
});

// --- Chaîne MAPPER_KIT (kit de survie du cartographe : outils pierre + four + torches + nourriture) ---

const { MAPPER_KIT } = require('./goals');

test('chainFor(mapper) renvoie MAPPER_KIT', () => {
  assert.strictEqual(chainFor('mapper'), MAPPER_KIT);
});

test('MAPPER_KIT : inventaire vide -> 1er but = logs', () => {
  assert.strictEqual(firstUnmet(MAPPER_KIT, { inv: {} }).name, 'logs');
});

test('MAPPER_KIT régression deadlock MapT2 : court en sticks ET en planches -> re-dérive vers logs (pas de stall)', () => {
  // état live exact du stall : pioche bois + 2 sticks + 1 planche + 1 bûche + table
  const ctx = { inv: { wooden_pickaxe: 1, stick: 2, jungle_planks: 1, jungle_log: 1, crafting_table: 1 } };
  const first = firstUnmet(MAPPER_KIT, ctx);
  assert.strictEqual(first.name, 'logs', 'le kit doit pouvoir RE-récolter du bois quand il en manque');
});

// --- Extension SURVIE du kit mapper (hache + four + nourriture cuite + torches) ---

test('MAPPER_KIT étendu : ordre complet — NOURRITURE avant torches (vécu Surv8 : le stall charbon bloquait la cuisson)', () => {
  assert.deepStrictEqual(
    MAPPER_KIT.map((g) => g.name),
    ['logs', 'planks', 'crafting_table', 'sticks', 'wooden_pickaxe',
     'cobble_pick', 'stone_pickaxe', 'cobble_sword', 'stone_sword',
     'cobble_axe', 'stone_axe', 'cobble_furnace', 'furnace',
     'food_stock', 'charcoal', 'torches'],
  );
});

test('MAPPER_KIT : kit pierre fait -> but suivant = cobble_axe (la hache vient après l\'épée)', () => {
  const ctx = { inv: { stone_pickaxe: 1, stone_sword: 1, crafting_table: 1, stick: 4 } };
  assert.strictEqual(firstUnmet(MAPPER_KIT, ctx).name, 'cobble_axe');
});

test('MAPPER_KIT : kit COMPLET (outils+four+torches+nourriture) -> firstUnmet null', () => {
  const ctx = { inv: {
    stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, crafting_table: 1, furnace: 1,
    torch: 8, cooked_beef: 4, stick: 2,
  } };
  assert.strictEqual(firstUnmet(MAPPER_KIT, ctx), null);
});

test('MAPPER_KIT MAINTENANCE : nourriture mangée -> food_stock redevient le but (re-chasse) tant qu on VOIT du gibier', () => {
  const full = { inv: { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, crafting_table: 1, furnace: 1, torch: 8, cooked_beef: 4, stick: 2 }, passiveNear: true };
  assert.strictEqual(firstUnmet(MAPPER_KIT, full), null);
  const hungry = { inv: { ...full.inv, cooked_beef: 1 }, passiveNear: true };       // 8 points < 12
  assert.strictEqual(firstUnmet(MAPPER_KIT, hungry).name, 'food_stock');
  // champ passiveNear ABSENT (inconnu) : comportement d avant, le but reste dû
  assert.strictEqual(firstUnmet(MAPPER_KIT, { inv: { ...full.inv, cooked_beef: 1 } }).name, 'food_stock');
});

// 19/10 — « COMPTER, pas manger, était le problème » : la réserve se mesure en POINTS DE FAIM.
test('MAPPER_KIT : food_stock compte en POINTS — le cuit, le cru ET la chair putréfiée', () => {
  const g = MAPPER_KIT.find((x) => x.name === 'food_stock');
  const base = { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, crafting_table: 1, furnace: 1, torch: 8, stick: 2 };
  assert.ok(g.met({ inv: { ...base, cooked_porkchop: 1, cooked_chicken: 1 } }));    // 8 + 6 = 14
  assert.ok(g.met({ inv: { ...base, bread: 3 } }));                                  // 15
  assert.ok(g.met({ inv: { ...base, beef: 4 } }), 'du cru qui fait 12 points : assez');
  assert.ok(g.met({ inv: { ...base, rotten_flesh: 6 } }), '6 chairs putréfiées = 12 points : assez (le bot les mange)');
  assert.ok(!g.met({ inv: { ...base, rotten_flesh: 5 } }), '10 points : pas encore');
  assert.ok(!g.met({ inv: { ...base, cooked_beef: 1 } }), '8 points : pas assez');
  assert.ok(g.met({ inv: { ...base, cooked_beef: 1, beef: 2 } }), '8 + 6 = 14');
});

test('MAPPER_KIT : food_stock NE BLOQUE PLUS quand il n y a rien à chasser (passiveNear === false)', () => {
  // MapBot2 tournait sur `no_prey:no_rod` au lieu d aller cartographier : la zone était vidée.
  const g = MAPPER_KIT.find((x) => x.name === 'food_stock');
  const base = { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, crafting_table: 1, furnace: 1, torch: 8, stick: 2 };
  assert.ok(g.met({ inv: { ...base }, passiveNear: false }), 'sac vide mais aucun gibier : le kit avance');
  assert.ok(!g.met({ inv: { ...base }, passiveNear: true }), 'sac vide ET du gibier en vue : on chasse');
  assert.ok(!g.met({ inv: { ...base } }), 'inconnu : on ne suppose pas qu il n y a rien');
  assert.ok(!g.met({ inv: { ...base }, passiveNear: undefined }));
  assert.ok(!g.met({ inv: { ...base }, passiveNear: null }), 'null n est PAS false : lecture ratée ≠ zone vide');
  assert.ok(!g.met({ inv: { ...base }, passiveNear: 0 }));
  // …et la suite du kit devient joignable
  const ctx = { inv: { ...base, torch: 0 }, passiveNear: false };
  assert.strictEqual(firstUnmet(MAPPER_KIT, ctx).name, 'charcoal', 'après food_stock vient le charbon');
  assert.strictEqual(firstUnmet(MAPPER_KIT, { inv: { ...base, torch: 0 }, passiveNear: true }).name, 'food_stock');
});

test('MAPPER_KIT : torches via charbon de bois — charcoal met si coal OU charcoal >= 2, torches >= 8', () => {
  const gc = MAPPER_KIT.find((x) => x.name === 'charcoal');
  assert.ok(gc.met({ inv: { charcoal: 2 } }));
  assert.ok(gc.met({ inv: { coal: 2 } }));
  assert.ok(gc.met({ inv: { torch: 8 } }));                      // torches déjà faites → étape passée
  assert.ok(!gc.met({ inv: { charcoal: 1 } }));
  const gt = MAPPER_KIT.find((x) => x.name === 'torches');
  assert.ok(gt.met({ inv: { torch: 8 } }));
  assert.ok(!gt.met({ inv: { torch: 7 } }));
});

test('MAPPER_KIT : sticks adaptatifs — la hache/torches comptent dans le besoin restant', () => {
  const g = MAPPER_KIT.find((x) => x.name === 'sticks');
  // pioche+épée faites, hache PAS faite, torches PAS faites → besoin 2 (hache) + 2 (torches) = 4
  assert.ok(!g.met({ inv: { stone_pickaxe: 1, stone_sword: 1, stick: 3 } }));
  assert.ok(g.met({ inv: { stone_pickaxe: 1, stone_sword: 1, stick: 4 } }));
  // tout fait sauf torches → besoin 2
  assert.ok(g.met({ inv: { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, stick: 2 } }));
  // TOUT fait → 0 stick requis
  assert.ok(g.met({ inv: { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, torch: 8, cooked_beef: 4, furnace: 1, crafting_table: 1 } }));
});

test('MAPPER_KIT régression Surv3 : 3 planches SANS table -> re-dérive vers le bois (pas crafting_table qui boucle)', () => {
  // vécu live : table = 4 planches ; avec 3 le craft échouait en boucle (no_recipe → no_table ×9).
  // attendu : le planner repart chercher du bois (logs car 0 bûche) au lieu de marteler le craft.
  const ctx = { inv: { wooden_pickaxe: 1, stick: 8, oak_planks: 3 } };
  assert.strictEqual(firstUnmet(MAPPER_KIT, ctx).name, 'logs');
  // avec des bûches en poche : logs met → c'est planks qui re-craft
  const ctx2 = { inv: { wooden_pickaxe: 1, stick: 8, oak_planks: 3, oak_log: 3 } };
  assert.strictEqual(firstUnmet(MAPPER_KIT, ctx2).name, 'planks');
});

test('MAPPER_KIT planksNeed : couvre table(4) + pioche bois(3) + sticks manquants (arrondi par lot de 4)', () => {
  const g = MAPPER_KIT.find((x) => x.name === 'planks');
  // rien : table 4 + pioche 3 + sticks 8 manquants → 2 lots × 2 planches = 4 → besoin 11 (>8 cap? non capé)
  assert.ok(!g.met({ inv: { oak_planks: 8 } }), '8 planches ne couvrent pas tout le départ');
  // table + pioche bois faites, sticks pleins → besoin 0 → met même sans planche
  assert.ok(g.met({ inv: { wooden_pickaxe: 1, crafting_table: 1, stick: 8 } }));
  // table faite, pioche faite, 0 stick (besoin 7 sticks → 2 lots → 4 planches)
  assert.ok(!g.met({ inv: { wooden_pickaxe: 1, crafting_table: 1, oak_planks: 3 } }));
  assert.ok(g.met({ inv: { wooden_pickaxe: 1, crafting_table: 1, oak_planks: 4 } }));
});

// ─── BOUCLIER (preuve live world_ax4 25/07) ───────────────────────────────────
// « NethBot2 was shot by Skeleton » ×8 en 4 min. Le bouclier NÉGLIGE le coup (≠ armure qui le
// réduit) pour 1 lingot + 6 planches — contre 24 lingots pour un set complet. Le code savait
// déjà l'équiper/le lever (onDefensive/onRanged) ; RIEN ne le craftait.

const { hasShield } = require('./goals');

function armorChain() { return chainFor('iron_armor'); }
function goalNamed(name) { return armorChain().find((g) => g.name === name); }

test('bouclier : la chaîne armure contient un but shield AVANT l\'armure', () => {
  const names = armorChain().map((g) => g.name);
  assert.ok(names.includes('shield'), 'but shield absent de la chaîne');
  assert.ok(names.indexOf('shield') < names.indexOf('iron_armor'),
    'le bouclier doit précéder l\'armure (1 lingot vs 24)');
});

test('bouclier : la fonte vise 4 lingots (3 pour la pioche + 1 pour le bouclier)', () => {
  const g = goalNamed('iron_ingot');
  assert.equal(g.args.count, 4, 'avec 3 la pioche consommait tout, jamais de lingot libre');
});

test('hasShield voit le bouclier EN POCHE', () => {
  assert.equal(hasShield({ inv: { shield: 1 } }), true);
});

test('hasShield voit le bouclier ÉQUIPÉ en main secondaire (piège slot 45)', () => {
  // inventory.items() n'expose NI l'armure (5-8) NI la main secondaire (45) → sans ce champ le
  // bot re-crafterait un bouclier à l'infini juste après l'avoir équipé.
  assert.equal(hasShield({ inv: {}, offhand: 'shield' }), true);
});

test('hasShield : rien en poche ni en main → false', () => {
  assert.equal(hasShield({ inv: { iron_ingot: 4 } }), false);
  assert.equal(hasShield({ inv: {}, offhand: 'torch' }), false);
  assert.equal(hasShield({}), false);
});

test('but shield : SATISFAIT quand on l\'a déjà (pas de re-craft)', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 4, oak_planks: 20 }, offhand: 'shield' }), true);
});

test('but shield : SATISFAIT (= sauté) si aucun lingot libre — jamais de blocage', () => {
  assert.equal(goalNamed('shield').met({ inv: { oak_planks: 20 } }), true);
});

test('but shield : SATISFAIT (= sauté) si moins de 6 planches — jamais de blocage', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 4, oak_planks: 5 } }), true);
});

test('but shield : NON satisfait quand lingot + planches sont là → on le craft', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, oak_planks: 6 } }), false);
});

// ─── PLANCHES PAR ESSENCE (blocage world_mn14 : 235 échecs, 0 succès en 3 h) ───
// Les 12 recettes du bouclier exigent 6 planches d'UNE MÊME essence. `anyPlanks` les additionnait
// toutes : 3 oak + 3 birch faisaient « 6 » et le but se déclarait faisable pour un craft
// structurellement impossible. Le prédicat doit poser la question que la skill sait résoudre.

test('but shield : 3 oak + 3 birch SANS bûches → SAUTÉ (le craft ne peut pas aboutir)', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, oak_planks: 3, birch_planks: 3 } }), true);
});

test('but shield : 3 oak + 3 birch AVEC des bûches → NON satisfait (la skill homogénéise)', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, oak_planks: 3, birch_planks: 3, oak_log: 30 } }), false);
});

// Cas réel des ouvriers : zéro planche mais des bûches plein les poches. Avant, `anyPlanks` = 0
// sautait le but et aucun bouclier ne sortait jamais d'un inventaire pourtant riche en bois.
test('but shield : zéro planche mais 240 bûches → NON satisfait (2 bûches suffisent)', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, oak_log: 240 } }), false);
});

test('but shield : bûches sous la réserve (input du charbon) → SAUTÉ, jamais de boucle', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, oak_planks: 3, birch_planks: 3, oak_log: 2 } }), true);
});

test('but shield : 6 planches d\'une SEULE essence, sans bûches → NON satisfait', () => {
  assert.equal(goalNamed('shield').met({ inv: { iron_ingot: 1, birch_planks: 6 } }), false);
});

// ─── BUFFER DE BLOCS POSABLES (mesure live world_ax4, 25/07) ──────────────────
// Les deux protections livrées ce soir — se mettre à COUVERT d'un tireur et se MURER quand
// creuser échoue — posent des blocs. Sans blocs, elles sont inopérantes : 12 abris avortés et
// 12 couverts en `placed:0`. Et la fonte d'amorçage BRÛLE les planches (combustible), donc la
// poche se vide précisément quand la survie en a besoin. Le buffer existait (dirt.js) mais
// n'était câblé que pour les cartographes.
const { posableCount } = require('./goals');

test('posableCount compte les blocs POSABLES (terre, cobble, gravier…)', () => {
  assert.strictEqual(posableCount({ cobblestone: 5, dirt: 3, diamond: 9 }), 8);
  assert.strictEqual(posableCount({ oak_planks: 20 }), 20, 'les planches se posent aussi');
  assert.strictEqual(posableCount({ iron_ingot: 4 }), 0, 'un lingot ne se pose pas');
  assert.strictEqual(posableCount({}), 0);
  assert.strictEqual(posableCount(null), 0);
});

test('chaîne armure : un but block_buffer existe AVANT la descente', () => {
  const names = chainFor('iron_armor').map((g) => g.name);
  assert.ok(names.includes('block_buffer'), 'but block_buffer absent');
  assert.ok(names.indexOf('block_buffer') < names.indexOf('descend_y16'),
    'il faut descendre AVEC de quoi se murer');
});

test('block_buffer : satisfait dès 8 blocs posables', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 'block_buffer');
  assert.strictEqual(g.met({ inv: { cobblestone: 8 } }), true);
  assert.strictEqual(g.met({ inv: { cobblestone: 7 } }), false);
  assert.strictEqual(g.met({ inv: { dirt: 4, oak_planks: 4 } }), true, 'toutes sources confondues');
});

// ─── ARME dans la chaîne T1 (analyse jeu humain, 26/07) ───────────────────────
// La chaîne armure ne contenait AUCUNE arme : le bot menait ses 235 combats au POING (1 dégât,
// contre 5 pour une épée pierre). L'épée existait… mais dans la chaîne du kit cartographe.
// 2 cobble + 1 bâton : c'est le meilleur rapport survie/coût de tout le début de partie.
test('chaîne armure : une épée pierre est prévue AVANT la descente', () => {
  const names = chainFor('iron_armor').map((g) => g.name);
  assert.ok(names.includes('t1_sword'), 'aucune arme dans la chaîne T1');
  assert.ok(names.indexOf('t1_sword') < names.indexOf('descend_y16'),
    'on ne descend pas se battre au poing');
});

test('but épée : satisfait si on en a déjà une (pierre ou mieux)', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_sword');
  assert.strictEqual(g.met({ inv: { stone_sword: 1 } }), true);
  assert.strictEqual(g.met({ inv: { iron_sword: 1 } }), true, 'mieux vaut que pierre → satisfait');
  // Inventaire vide = aucune matière = but SAUTÉ (design non-bloquant), pas "à faire".
  assert.strictEqual(g.met({ inv: {} }), true);
  assert.strictEqual(g.met({ inv: { wooden_sword: 1, cobblestone: 2, stick: 1 } }), false,
    'une épée en BOIS ne compte pas : 4 dégâts / 59 de durabilité, on forge la pierre');
});

test('but épée : SAUTÉ si la matière manque — jamais bloquant', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_sword');
  assert.strictEqual(g.met({ inv: { cobblestone: 1, stick: 1 } }), true, 'pas assez de cobble → on passe');
  assert.strictEqual(g.met({ inv: { cobblestone: 2 } }), true, 'pas de bâton → on passe');
  assert.strictEqual(g.met({ inv: { cobblestone: 2, stick: 1 } }), false, 'matière là → on forge');
});

// ─── HACHE (analyse jeu humain 26/07) ────────────────────────────────────────
// `logs` = 2001 tentatives sur le run, de loin le but le plus sollicité. À la main une bûche
// prend ~3 s, à la hache pierre ~0,75 s : ×4 sur le poste de travail n°1 du bot. 3 cobble +
// 2 bâtons, la même matière que l'épée.
test('chaîne armure : une hache est prévue (bois = le poste n°1 du run)', () => {
  const names = chainFor('iron_armor').map((g) => g.name);
  assert.ok(names.includes('t1_axe'), 'aucune hache dans la chaîne T1');
});

test('but hache : satisfait si on en a une, sauté si la matière manque', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_axe');
  assert.strictEqual(g.met({ inv: { stone_axe: 1 } }), true);
  assert.strictEqual(g.met({ inv: { iron_axe: 1 } }), true, 'mieux que pierre → satisfait');
  assert.strictEqual(g.met({ inv: { cobblestone: 2, stick: 2 } }), true, 'pas assez de cobble → sauté');
  assert.strictEqual(g.met({ inv: { cobblestone: 3, stick: 1 } }), true, 'pas assez de bâtons → sauté');
  assert.strictEqual(g.met({ inv: { cobblestone: 3, stick: 2 } }), false, 'matière là → on forge');
});

// ─── CHARBON sous terre (capture réelle Massitom2008 × alexdon1837, 26/07) ───
// Dans la vraie partie : alexdon a miné 65 charbons dans les 10 PREMIÈRES minutes, avant le fer,
// et les deux joueurs ont posé 131 et 97 torches en 33 min. Le charbon est à la fois le
// combustible (8 fontes, contre 1,5 pour une bûche) ET la lumière.
// Le bot, lui, exécutait `armor_fuel → gatherLog` MÊME à Y16 : il remontait couper du bois pour
// fondre, alors qu'il avait du charbon tout autour. C'est le churn bois↔profondeur à l'état pur.
test('chaîne armure : un but charbon existe AVANT le combustible-bois', () => {
  const names = chainFor('iron_armor').map((g) => g.name);
  assert.ok(names.includes('t1_coal'), 'aucun but charbon');
  assert.ok(names.indexOf('t1_coal') < names.indexOf('armor_fuel'),
    'le charbon doit être tenté avant de remonter couper du bois');
});

test('but charbon : SOUS TERRE et sans combustible → on mine du charbon', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_coal');
  assert.strictEqual(g.met({ inv: { raw_iron: 8 }, y: 16 }), false);
});

test('but charbon : EN SURFACE → sauté (le bois y est le combustible naturel)', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_coal');
  assert.strictEqual(g.met({ inv: { raw_iron: 8 }, y: 64 }), true);
});

// 28/07 : le seuil est passé de 3 à une VRAIE RÉSERVE (demande Massii — « jamais se limiter à
// quelques morceaux »). 5 charbons ne suffisent plus ; 16 oui. Le charbon de bois compte toujours.
test('but charbon : une VRAIE réserve en poche → satisfait', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_coal');
  assert.strictEqual(g.met({ inv: { coal: 5 }, y: 16 }), false, '5 charbons = « quelques morceaux »');
  assert.strictEqual(g.met({ inv: { coal: 16 }, y: 16 }), true);
  assert.strictEqual(g.met({ inv: { charcoal: 16 }, y: 16 }), true, 'le charbon de bois compte');
});

test('but charbon : le bois en poche suffit aussi (on ne détourne pas pour rien)', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 't1_coal');
  // Le bois compte comme combustible (1,5 unité la planche) — mais il en faut une VRAIE réserve :
  // couvrir la fonte de l'armure (24) PLUS le tampon (48) = 72 unités, soit ~48 planches.
  assert.strictEqual(g.met({ inv: { oak_planks: 80 }, y: 16 }), true);
  assert.strictEqual(g.met({ inv: { oak_planks: 4 }, y: 16 }), false, '4 planches = pas une réserve');
});

// ─── nextObjectiveAfter : ne JAMAIS rester inerte une fois l'objectif atteint ───────────────────
// Massii, live 26/07 : « Neth1, neth4 et neth5 ne bougent plus, si ils ont finis il aident en
// priorité les autres bot et après il vont chercher les diamant. » Le code faisait
// `clearObjective()` sans rien mettre derrière → 3 bots sur 5 à l'arrêt.
test('nextObjectiveAfter : iron_armor fini + un coéquipier en manque → on AIDE', () => {
  const mates = [{ name: 'B', status: { need: 15 } }, { name: 'C', status: { need: 0 } }];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'iron_help');
});

test('nextObjectiveAfter : iron_armor fini + personne en manque → diamant', () => {
  const mates = [{ name: 'B', status: { need: 0 } }, { name: 'C', status: {} }];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'diamond');
});

test('nextObjectiveAfter : aucun coéquipier connu → diamant (jamais inerte)', () => {
  assert.strictEqual(nextObjectiveAfter('iron_armor', []), 'diamond');
  assert.strictEqual(nextObjectiveAfter('iron_armor', null), 'diamond');
});

test('nextObjectiveAfter : diamant "fini" → on repart en chasser (demande « en continu »)', () => {
  assert.strictEqual(nextObjectiveAfter('diamond', [{ name: 'B', status: { need: 9 } }]), 'diamond');
});

test('nextObjectiveAfter : iron_help fini mais il reste des besoins → on continue d aider', () => {
  assert.strictEqual(nextObjectiveAfter('iron_help', [{ name: 'B', status: { need: 4 } }]), 'iron_help');
  assert.strictEqual(nextObjectiveAfter('iron_help', [{ name: 'B', status: { need: 0 } }]), 'diamond');
});

// ─── Diamant CONTINU (Massii, live 26/07) ──────────────────────────────────────────────────────
// « il ne doivent pas s'arreter a seulement quelque diamant, ils doivent continuer a en prendre
// en continu ». Le predicat final valait `diamond >= 1` : le bot s'arretait au PREMIER.
test('DIAMOND : un seul diamant NE termine PLUS l objectif', () => {
  const ctx = { inv: { diamond: 1, iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'diamond_caves');
});

test('DIAMOND : la cible continue est atteinte -> objectif fini', () => {
  const ctx = { inv: { diamond: DIAMOND_TARGET, iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx), null);
});

// Effet de bord a ne pas rater : avec l ancien gating `|| D(c)`, un bot REMONTE (fuite, faim)
// voyait `descend_y54` deja satisfait des le 1er diamant et ne redescendait jamais.
test('DIAMOND : remonte en surface avec des diamants -> il REDESCEND', () => {
  const ctx = { inv: { diamond: 3, iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: 70 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'descend_y54');
});

test('nextObjectiveAfter : diamant "fini" -> on repart au diamant (jamais inerte)', () => {
  assert.strictEqual(nextObjectiveAfter('diamond', []), 'diamond');
});

// ─── OUTILS : un diamant en poche ne remplace pas une pioche ───────────────────────────────────
// Massii, live 26/07 : « 4 et 5 il creuse sans pioche ». `withFinal(g, D)` gatait TOUS les buts de
// la chaine fer sur « j'ai >= 1 diamant » — y compris « avoir une pioche en fer ». Or une pioche
// CASSE : le bot croyait son outillage complet, descendait, et ne pouvait plus rien miner.
// `caveHunt` sortait alors sur `no_pick` sans rien emettre, ce qui rendait la panne invisible.
test('DIAMOND : pioche CASSEE avec un diamant en poche -> la chaine REFORGE (pierre d abord)', () => {
  // Elle repart au prerequis le MOINS CHER (pioche pierre), puis remonte vers la pioche fer :
  // c'est le comportement voulu. Le point du test est qu'elle ne considere PLUS l'outillage
  // comme acquis sous pretexte qu'un diamant traine en poche.
  const ctx = { inv: { diamond: 1, cobblestone: 16, stick: 4, crafting_table: 1, iron_ingot: 3 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'stone_pickaxe');
});

test('DIAMOND : pioche en poche -> on passe bien a la suite', () => {
  const ctx = { inv: { diamond: 1, iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -54 };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'diamond_caves');
});

// ── ENCHAINEMENT vers l'armure des cartographes (Massii 26/07) ──────────────────────────────────
const { MAPPER_ARMOR_CHAIN, GIFT_SET_INGOTS } = require('./goals');

const _mapper = (name, armor) => ({ name, role: 'mapper', armor, at: Date.now() });
const _worker = (name, need) => ({ name, role: 'worker', armor: 4, need, at: Date.now() });

test('nextObjectiveAfter: les workers en manque passent AVANT les cartographes', () => {
  const mates = [_worker('W2', 12), _mapper('M1', 0)];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'iron_help');
});

test('nextObjectiveAfter: plus personne en manque + un mappeur nu → mapper_armor', () => {
  const mates = [_worker('W2', 0), _mapper('M1', 0)];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'mapper_armor');
  assert.strictEqual(nextObjectiveAfter('iron_help', mates), 'mapper_armor');
});

test('nextObjectiveAfter: tous les mappeurs equipes → diamant', () => {
  const mates = [_worker('W2', 0), _mapper('M1', 4), _mapper('M2', 4)];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'diamond');
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates), 'diamond');
});

test('nextObjectiveAfter: un set ne couvre qu_UN mappeur → on reboucle tant qu_il en reste', () => {
  const mates = [_mapper('M1', 4), _mapper('M2', 0)];
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates), 'mapper_armor');
});

// ⚠️ BOUCLE MESURÉE EN LIVE (EmberSMP, 48 cycles à ~1/1,5 s) : sur un serveur SANS /tpa, la
// livraison d'armure aux cartographes est IMPOSSIBLE par construction (deliverMapperArmor est gaté
// par isAllowed, et le worker se téléporte VERS le mappeur — c'est le seul chemin, un mappeur ne
// s'arrête pas pour venir). Le gate de `_giftContext` empêchait bien d'ARMER une cible, donc la
// chaîne mapper_armor était satisfaite d'office → `autonomous_done` immédiat. Mais le ROUTAGE, lui,
// voyait toujours des mappeurs nus (personne ne peut les habiller) et renvoyait mapper_armor :
// start → done → chain(mapper_armor→mapper_armor) → start… à l'infini, diamant jamais atteint.
// `canGift:false` neutralise `mappersNaked` : un mappeur qu'on ne PEUT pas servir ne justifie plus
// le détour. NB : on ne touche PAS à `needy` — l'entraide entre workers est livrée À PIED par le
// périodique team_gift (pathfinder.goto), elle ne dépend d'aucune commande serveur.
test('nextObjectiveAfter: canGift:false → post mapper_armor on part au diamant (fin de la boucle)', () => {
  const mates = [_mapper('M1', 0), _mapper('M2', 0)];
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates, { canGift: false }), 'diamond');
});

test('nextObjectiveAfter: canGift:false → post iron_armor on part au diamant malgré des mappeurs nus', () => {
  const mates = [_worker('W2', 0), _mapper('M1', 0)];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates, { canGift: false }), 'diamond');
});

test('nextObjectiveAfter: canGift:false → post iron_help, JAMAIS mapper_armor', () => {
  const mates = [_worker('W5', 15), _mapper('M1', 0)];   // straggler en manque + mappeur nu
  // on continue d'aider le straggler (livraison à pied, possible sans /tpa)…
  assert.strictEqual(nextObjectiveAfter('iron_help', mates, { canGift: false }), 'iron_help');
  // …et une fois plus personne en manque, on va au diamant au lieu de boucler sur le mappeur.
  assert.strictEqual(nextObjectiveAfter('iron_help', [_mapper('M1', 0)], { canGift: false }), 'diamond');
});

test('nextObjectiveAfter: canGift par DÉFAUT true → les appels existants sont inchangés', () => {
  const mates = [_worker('W2', 0), _mapper('M1', 0)];
  // sans 3e argument (tous les appels historiques)
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'mapper_armor');
  assert.strictEqual(nextObjectiveAfter('iron_help', mates), 'mapper_armor');
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates), 'mapper_armor');
  // avec un opts vide, ou canGift:true explicite → strictement identique
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates, {}), 'mapper_armor');
  assert.strictEqual(nextObjectiveAfter('mapper_armor', mates, { canGift: true }), 'mapper_armor');
});

test('nextObjectiveAfter: canGift:false ne rend pas le bot inerte (jamais null hors diamond)', () => {
  // la sortie de secours DOIT rester un objectif utile, sinon on remplace une boucle par un arrêt
  for (const obj of ['iron_armor', 'iron_help', 'mapper_armor']) {
    const out = nextObjectiveAfter(obj, [_mapper('M1', 0)], { canGift: false });
    assert.strictEqual(out, 'diamond', obj + ' devrait router vers diamond');
  }
});

// ⚠️ FLEET-DEADLOCK (world_mn12, 28/07) : un straggler DÉFINITIVEMENT coincé (soft-lock bois #66g :
// pas de bois → pas de pioche/table → ne peut JAMAIS forger le fer qu'on lui livre) garde `need`>0
// à vie. Avec `if (needy) return 'iron_help'` inconditionnel, les 4 workers done restaient pinnés
// sur iron_help pendant que les 3 mappeurs restaient nus (need 20-24) — mapper_armor et diamond
// jamais atteints, flotte figée des heures. Le surplus est de toute façon livré au straggler par le
// périodique team_gift (INDÉPENDANT de l'objectif), donc avancer sur mapper_armor ne l'abandonne
// pas. On ne pinne donc iron_help qu'UNE passe : depuis iron_help, s'il reste un mappeur nu on
// l'arme ; sinon on continue d'aider tant qu'un worker est en manque.
test('nextObjectiveAfter: iron_help fini, straggler ENCORE en manque MAIS un mappeur nu → on arme le mappeur', () => {
  const mates = [_worker('W5', 15), _mapper('M1', 0)];   // W5 straggler coincé, M1 mappeur nu
  // La 1re passe (depuis iron_armor) AIDE toujours d'abord le straggler (intent Massii).
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates), 'iron_help');
  // Mais après une passe iron_help, un mappeur nu prime sur le re-pin (anti-deadlock).
  assert.strictEqual(nextObjectiveAfter('iron_help', mates), 'mapper_armor');
});

test('nextObjectiveAfter: iron_help fini, straggler en manque et AUCUN mappeur nu → on continue d aider', () => {
  assert.strictEqual(nextObjectiveAfter('iron_help', [_worker('W5', 15)]), 'iron_help');
});

test('nextObjectiveAfter: `need` est lu a PLAT (presence.beat aplatit le statut)', () => {
  // Le champ etait lu en `m.status.need` : toujours undefined, donc iron_help ne se declenchait
  // jamais. On accepte encore l'ancienne forme par tolerance.
  assert.strictEqual(nextObjectiveAfter('iron_armor', [_worker('W2', 8)]), 'iron_help');
  assert.strictEqual(
    nextObjectiveAfter('iron_armor', [{ name: 'W2', role: 'worker', armor: 4, status: { need: 8 }, at: Date.now() }]),
    'iron_help');
});

test('MAPPER_ARMOR_CHAIN: sans cible, TOUS les buts sont satisfaits (chaine inerte)', () => {
  const ctx = { inv: {}, y: 70, mapperTarget: null, giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx), null);
});

test('MAPPER_ARMOR_CHAIN: cible + rien en poche (PAS de pioche) → refaire une pioche d_abord', () => {
  // Miner les 24 fer du set exige une pioche fer-capable ; descendDiagonal aussi (no_pickaxe).
  // Sans ce garde, un bot 4/4 dont la pioche a cassé bouclait iron_deep → no_pickaxe (mesure
  // world_mn8 : 96 no_pickaxe / 0 recraft par session, entraide jamais livrée).
  const ctx = { inv: {}, y: 70, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_pick');
});

test('MAPPER_ARMOR_CHAIN: cible + pioche mais AUCUN bois EN SURFACE → sécuriser un buffer de bois AVANT de descendre (mirror T1 plank_buffer, fix churn bois↔profondeur)', () => {
  // La chaîne descendait AVANT de sécuriser du bois (contrairement à IRON_ARMOR_CHAIN.plank_buffer) →
  // sous terre gift_furnace/gift_craft échouaient no_table:unknown_item (aucun bois pour re-crafter la
  // table du set d'armure). Mesure world_mn11 28/07 : gift_furnace 100% échec (no_table:unknown_item 53).
  const ctx = { inv: { stone_pickaxe: 1 }, y: 70, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_planks');
});

test('MAPPER_ARMOR_CHAIN: cible + pioche + buffer de bois EN SURFACE → on descend (le buffer est constitué)', () => {
  const ctx = { inv: { stone_pickaxe: 1, oak_log: 6 }, y: 70, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_descend');
});

test('MAPPER_ARMOR_CHAIN: cible + pioche EN SURFACE sans bois MAIS zone prouvée wood-desert (noWood) → gift_planks SAUTÉ → on descend miner (mirror EXACT plank_buffer.noWood, fix world_mn12 28/07)', () => {
  // Le mirror de plank_buffer avait OUBLIÉ l'escape `!!c.noWood` (884093e) : dans un wood-desert de
  // SURFACE, gift_planks bouclait gatherLog→not_found à l'infini → le worker n'armait JAMAIS son
  // mappeur (mesuré : NethBot1 sur mapper_armor, 18× gift_planks not_found, 0 livraison). Comme le
  // main chain, quand le bois est prouvé rare on saute le buffer et on descend miner le fer du set.
  const ctx = { inv: { stone_pickaxe: 1 }, y: 70, mapperTarget: 'MapBot1', giftReady: false, noWood: true };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_descend');
});

test('MAPPER_ARMOR_CHAIN: cible + pioche SOUS TERRE sans bois → le buffer est SAUTÉ (déjà engagé, pas de churn) → on mine le fer', () => {
  // Comme T1 : le buffer ne force le bois qu'EN SURFACE (y>30). Sous terre (y<=30) il est sauté pour
  // ne pas déclencher un aller-retour bois — le churn qu'on cherche justement à éviter.
  const ctx = { inv: { stone_pickaxe: 1 }, y: 16, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_iron');
});

test('MAPPER_ARMOR_CHAIN: en profondeur avec fer brut, combustible ET four → il faut fondre', () => {
  // Avec du charbon en poche (assez pour fondre le set) ET un four en poche, la fonte est le but.
  const ctx = { inv: { raw_iron: GIFT_SET_INGOTS, coal: 4, furnace: 1 }, y: 16, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_smelt');
});

test('MAPPER_ARMOR_CHAIN: fer brut mais AUCUN combustible en profondeur → but combustible, PAS gift_smelt (fix boucle no_fuel)', () => {
  const ctx = { inv: { raw_iron: GIFT_SET_INGOTS }, y: 16, mapperTarget: 'MapBot1', giftReady: false };
  const g = firstUnmet(MAPPER_ARMOR_CHAIN, ctx);
  assert.notStrictEqual(g, null);
  assert.notStrictEqual(g.skill, 'smeltIron'); // ne DOIT PAS boucler sur la fonte sans combustible
});

test('MAPPER_ARMOR_CHAIN: fer + combustible mais AUCUN four → but four, PAS gift_smelt (fix boucle no_furnace)', () => {
  // Un worker qui a laissé son four derrière (reclaim_failed) bouclait gift_smelt → no_furnace à
  // l'infini (mesuré world_mn9 27/07 : NethBot2 respawn-loop, 64 iron_surplus/no_furnace). La
  // chaîne d'entraide n'avait AUCUN but four avant la fonte (contrairement à IRON_ARMOR_CHAIN).
  const ctx = { inv: { raw_iron: GIFT_SET_INGOTS, coal: 4 }, y: 16, mapperTarget: 'MapBot1', giftReady: false };
  const g = firstUnmet(MAPPER_ARMOR_CHAIN, ctx);
  assert.notStrictEqual(g, null);
  assert.notStrictEqual(g.skill, 'smeltIron'); // ne DOIT PAS boucler sur la fonte sans four
});

test('MAPPER_ARMOR_CHAIN: lingots fondus → forger le set', () => {
  const ctx = { inv: { iron_ingot: GIFT_SET_INGOTS }, y: 16, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_craft');
});

test('MAPPER_ARMOR_CHAIN: set pret → livrer', () => {
  const ctx = { inv: { iron_ingot: GIFT_SET_INGOTS }, y: 16, mapperTarget: 'MapBot1', giftReady: true };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, ctx).name, 'gift_deliver');
});

// ── ENTRAIDE : la chaine iron_help ne doit pas boucler sur la fonte sans combustible ────────────
const { IRON_HELP_CHAIN, HELP_STOCK } = require('./goals');

test('IRON_HELP_CHAIN: fer minoré mais AUCUN combustible → but combustible, PAS iron_surplus (fix boucle no_fuel)', () => {
  // Bot 4/4 descendu miner du surplus, 8 fer brut, 0 charbon/bois : le smelt echouerait no_fuel
  // a l'infini (32 no_fuel/session mesurés le 27/07). On exige du combustible d'abord.
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK } };
  const g = firstUnmet(IRON_HELP_CHAIN, ctx);
  assert.notStrictEqual(g, null);
  assert.notStrictEqual(g.skill, 'smeltIron');
});

test('IRON_HELP_CHAIN: fer + charbon + four suffisant → iron_surplus (la fonte peut avoir lieu)', () => {
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK, coal: 2, furnace: 1 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'iron_surplus');
});

test('IRON_HELP_CHAIN: fer + planches + four suffisants → iron_surplus (le bois est un combustible)', () => {
  // Le combustible n'est pas que le charbon : des planches en rab suffisent a debloquer la fonte.
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK, oak_planks: 24, furnace: 1 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'iron_surplus');
});

test('IRON_HELP_CHAIN: fer + combustible mais AUCUN four → but four, PAS iron_surplus (fix boucle no_furnace)', () => {
  // Bot 4/4 qui a laissé son four derrière : smeltIron → no_furnace à l'infini (mesuré world_mn9
  // 27/07, NethBot2 : 64 iron_surplus/no_furnace + respawn-loop desync). On exige un four d'abord.
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK, coal: 2 } };
  const g = firstUnmet(IRON_HELP_CHAIN, ctx);
  assert.notStrictEqual(g, null);
  assert.notStrictEqual(g.skill, 'smeltIron');
});

test('IRON_HELP_CHAIN: fer + combustible + four en poche → iron_surplus (le four débloque la fonte)', () => {
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK, coal: 2, furnace: 1 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'iron_surplus');
});

// PIÈGE (world_mn8, 27/07) — les chaînes d'entraide partaient sur descend→branchMine SANS aucun
// but pioche (contrairement à IRON_ARMOR_CHAIN qui a spare_picks). Un bot 4/4 dont la pioche casse
// bouclait iron_deep → no_pickaxe à l'infini → 0 livraison d'entraide, armure figée. On préfixe la
// reconstitution robuste (recoverPickaxe : expédition bois + bootstrap bois→pierre).
test('IRON_HELP_CHAIN: pas de pioche + fer insuffisant → refaire une pioche AVANT de miner', () => {
  const ctx = { y: 16, inv: {} };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'help_pick');
});

test('IRON_HELP_CHAIN: pioche pierre en poche → le garde pioche est franchi (on descend)', () => {
  const ctx = { y: 70, inv: { stone_pickaxe: 1 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'descend_y16');
});

test('IRON_HELP_CHAIN: pas de pioche MAIS fer brut déjà suffisant (+ four + combustible) → garde pioche sauté (on fond, pas de re-mine)', () => {
  // Le bot a déjà de quoi livrer : inutile de refaire une pioche → help_pick est franchi et le
  // planner passe directement à la fonte du surplus (four + combustible en poche).
  const ctx = { y: 16, inv: { raw_iron: HELP_STOCK, coal: 2, furnace: 1 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'iron_surplus');
});

// PIÈGE #61 — le timer armure opportuniste (index.js) doit couvrir l'objectif `iron_armor` (et
// `diamond_armor`), sinon un worker qui accumule des lingots sans jamais atteindre le but de chaîne
// (gaté ~27 fer) ne forge JAMAIS une pièce abordable → armure figée (mesuré : 2 h 20 le 27/07).
// Les objectifs de minage historiques doivent rester couverts (non-régression).
test('wantsOpportunisticArmor : couvre iron_armor ET diamond_armor (piège #61)', () => {
  assert.strictEqual(wantsOpportunisticArmor('iron_armor'), true);
  assert.strictEqual(wantsOpportunisticArmor('diamond_armor'), true);
});

test('wantsOpportunisticArmor : couvre toujours resource/diamond/mapper (non-régression)', () => {
  for (const o of ['resource', 'diamond', 'mapper']) assert.strictEqual(wantsOpportunisticArmor(o), true);
  assert.strictEqual(wantsOpportunisticArmor('mvp'), false);
});

// PIÈGE #61 bis (world_mn12, 28/07) — même classe de bug, autre trou du Set. Un worker qui passe à
// `mapper_armor` (ou `iron_help`) et PERD une pièce d'armure (usure #54e → _wornArmor la lâche →
// worn 3/4) ne repasse JAMAIS par `iron_armor` (nextObjectiveAfter ne route pas en arrière) ET le
// timer d'armure opportuniste ne tournait pas pour ces objectifs → la pièce n'était jamais reforgée
// même avec 64 raw_iron + four + table en poche. Mesuré live : NethBot2 3/4 armure, 64 raw_iron,
// objectif mapper_armor, spin 6547× autonomous_done sans rien produire → toute la flotte figée sur
// un straggler `manque=5` qui bloque la porte mapper_armor.
test('wantsOpportunisticArmor : couvre mapper_armor ET iron_help (piège #61 bis)', () => {
  assert.strictEqual(wantsOpportunisticArmor('mapper_armor'), true);
  assert.strictEqual(wantsOpportunisticArmor('iron_help'), true);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════
// BOUCLE À VIDE APRÈS L'ARMURE (run 17-18/08, serveur AVEC /tpa)
// ════════════════════════════════════════════════════════════════════════════════════════════════
// `autonomous_chain` mapper_armor→mapper_armor ×47 791 et iron_help→iron_help ×5 652, contre 18
// iron_armor→diamond : 4 ouvriers sur 5 avaient fini leur armure fer… puis tournaient à vide
// (start → done < 1 s → chain → start toutes les 1,5 s) au lieu d'aller au diamant.
//   1) le ROUTAGE voyait « un mappeur nu » sans savoir si CE bot pouvait le servir (déjà réservé
//      par un coéquipier, livré il y a < 5 min, ou bot lui-même pas 4/4) → `giftTarget` réel ;
//   2) toute chaîne peut être satisfaite d'office (iron_help avec ses 8 lingots en poche, diamond
//      à 64…) → si le run n'a exécuté AUCUN skill et que la suite finirait pareil, on la saute.

const {
  chainAfterDone, CHAIN_EMPTY_WINDOW_MS, CHAIN_BASE_DELAY_MS, CHAIN_BACKOFF_MS, CHAIN_FALLBACK,
} = require('./goals');

const T_CH = 70 * 3600 * 1000;
const NAKED_MAPPERS = [_mapper('M1', 0), _mapper('M2', 0)];

test('routage reel : mappeurs nus MAIS aucune cible pour CE bot => diamant, pas mapper_armor', () => {
  // Les 2 mappeurs nus sont deja reserves par 2 coequipiers : _giftContext ne rend rien.
  const d = chainAfterDone({ objective: 'mapper_armor', steps: 0, mates: NAKED_MAPPERS, canTp: true, giftTarget: null, now: T_CH });
  assert.strictEqual(d.proposed, 'diamond');
  assert.strictEqual(d.next, 'diamond');
  assert.strictEqual(d.skip, null, 'le routage suffit : le filet n a pas a agir');
  assert.strictEqual(d.delayMs, CHAIN_BASE_DELAY_MS);
});

test('routage reel : une cible reservee par CE bot => mapper_armor (on va l armer)', () => {
  const d = chainAfterDone({ objective: 'iron_armor', steps: 12, mates: NAKED_MAPPERS, canTp: true, giftTarget: 'M1', now: T_CH });
  assert.strictEqual(d.next, 'mapper_armor');
  assert.strictEqual(d.releaseGift, false, 'on part l armer : la reservation est gardee');
});

test('routage reel : sans /tpa la cible ne compte pas (livraison impossible)', () => {
  const d = chainAfterDone({ objective: 'mapper_armor', steps: 0, mates: NAKED_MAPPERS, canTp: false, giftTarget: 'M1', now: T_CH });
  assert.strictEqual(d.next, 'diamond');
  assert.strictEqual(d.releaseGift, true, 'reservation inutile : relachee');
});

test('routage reel : un coequipier en manque passe AVANT le mappeur => la reservation est relachee', () => {
  const mates = [_worker('W2', 12), _mapper('M1', 0)];
  const d = chainAfterDone({ objective: 'iron_armor', steps: 5, mates, canTp: true, giftTarget: 'M1', now: T_CH });
  assert.strictEqual(d.next, 'iron_help');
  assert.strictEqual(d.releaseGift, true, 'on ne part pas armer M1 : un autre ouvrier doit pouvoir le prendre');
});

test('filet : run A VIDE + meme objectif propose => on saute au diamant', () => {
  // iron_help satisfait d'office (8 lingots en poche) alors qu'un coequipier reste en manque.
  const mates = [_worker('W2', 12)];
  const d = chainAfterDone({ objective: 'iron_help', steps: 0, mates, canTp: true, giftTarget: null, now: T_CH });
  assert.strictEqual(d.proposed, 'iron_help');
  assert.strictEqual(d.next, CHAIN_FALLBACK);
  assert.deepStrictEqual(d.skip, { from: 'iron_help', proposed: 'iron_help', to: 'diamond', why: 'same_empty' });
  assert.strictEqual(d.delayMs, CHAIN_BASE_DELAY_MS);
});

test('filet : run qui a TRAVAILLE => le meme objectif est legitime (un set de plus a forger)', () => {
  const d = chainAfterDone({ objective: 'mapper_armor', steps: 30, mates: NAKED_MAPPERS, canTp: true, giftTarget: 'M2', now: T_CH });
  assert.strictEqual(d.next, 'mapper_armor');
  assert.strictEqual(d.skip, null);
});

test('filet : objectif propose fini A VIDE il y a < 5 min => saute', () => {
  const memo = { iron_help: T_CH - 2 * 60000 };
  const mates = [_worker('W2', 12)];
  const d = chainAfterDone({ objective: 'iron_armor', steps: 0, mates, canTp: true, giftTarget: null, emptyDoneAt: memo, now: T_CH });
  assert.strictEqual(d.proposed, 'iron_help');
  assert.strictEqual(d.next, 'diamond');
  assert.strictEqual(d.skip.why, 'recently_empty');
});

test('filet : un vide d il y a plus de 5 min est oublie (la situation a pu changer)', () => {
  const memo = { iron_help: T_CH - CHAIN_EMPTY_WINDOW_MS };
  const mates = [_worker('W2', 12)];
  const d = chainAfterDone({ objective: 'iron_armor', steps: 0, mates, canTp: true, giftTarget: null, emptyDoneAt: memo, now: T_CH });
  assert.strictEqual(d.next, 'iron_help');
  assert.strictEqual(d.skip, null);
  assert.strictEqual(d.emptyDoneAt.iron_help, undefined, 'entree expiree elaguee');
});

test('filet : diamond -> diamond A VIDE (64 diamants) => on ESPACE la relance au lieu de reboucler', () => {
  const d = chainAfterDone({ objective: 'diamond', steps: 0, mates: [], canTp: true, giftTarget: null, now: T_CH });
  assert.strictEqual(d.next, 'diamond', 'le diamant est continu par design : on ne l abandonne pas');
  assert.strictEqual(d.delayMs, CHAIN_BACKOFF_MS);
  assert.strictEqual(d.skip.why, 'all_empty');
});

test('filet : meme le diamant finirait a vide => backoff aussi depuis une autre chaine', () => {
  const memo = { diamond: T_CH - 30000 };
  const mates = [_worker('W2', 12)];
  const d = chainAfterDone({ objective: 'iron_help', steps: 0, mates, canTp: true, giftTarget: null, emptyDoneAt: memo, now: T_CH });
  assert.strictEqual(d.next, 'diamond');
  assert.strictEqual(d.delayMs, CHAIN_BACKOFF_MS);
  assert.deepStrictEqual(d.skip, { from: 'iron_help', proposed: 'iron_help', to: 'diamond', why: 'all_empty' });
});

test('filet : le diamant qui TRAVAILLE garde sa relance rapide', () => {
  const d = chainAfterDone({ objective: 'diamond', steps: 40, mates: [], canTp: true, giftTarget: null, now: T_CH });
  assert.strictEqual(d.next, 'diamond');
  assert.strictEqual(d.delayMs, CHAIN_BASE_DELAY_MS);
  assert.strictEqual(d.skip, null);
});

test('filet : un run a vide est MEMORISE, un run qui travaille ne l est pas', () => {
  const a = chainAfterDone({ objective: 'iron_help', steps: 0, mates: [], now: T_CH });
  assert.strictEqual(a.emptyDoneAt.iron_help, T_CH);
  const b = chainAfterDone({ objective: 'iron_help', steps: 3, mates: [], emptyDoneAt: {}, now: T_CH });
  assert.deepStrictEqual(b.emptyDoneAt, {});
});

test('filet : ne mute pas la memoire du caller (module pur) et jette les dates futures', () => {
  const memo = { iron_help: T_CH - 1000, mapper_armor: T_CH + 3600000 };
  const snap = JSON.parse(JSON.stringify(memo));
  const d = chainAfterDone({ objective: 'diamond', steps: 0, mates: [], emptyDoneAt: memo, now: T_CH });
  assert.deepStrictEqual(memo, snap);
  assert.strictEqual(d.emptyDoneAt.mapper_armor, undefined, 'une date future gelerait le saut a vie');
});

test('filet : steps inconnu (vieux planner) => jamais de saut (prudent)', () => {
  const d = chainAfterDone({ objective: 'iron_help', mates: [_worker('W2', 12)], now: T_CH });
  assert.strictEqual(d.next, 'iron_help');
  assert.strictEqual(d.skip, null);
});

test('fin de chaine sans suite (stone_pickaxe) => next null, rien a relancer', () => {
  const d = chainAfterDone({ objective: 'stone_pickaxe', steps: 0, mates: [], now: T_CH });
  assert.strictEqual(d.next, null);
  assert.strictEqual(d.skip, null);
});

test('LA BOUCLE MESUREE : 3 cycles a vide mapper_armor ne rebouclent plus jamais sur eux-memes', () => {
  // Reproduction : 2 mappeurs nus reserves par d'autres, ce bot 4/4 sans cible. Avant : la chaine
  // repartait sur mapper_armor toutes les 1,5 s. Maintenant chaque decision sort de la boucle.
  let memo = {};
  for (let i = 0; i < 3; i++) {
    const d = chainAfterDone({ objective: 'mapper_armor', steps: 0, mates: NAKED_MAPPERS, canTp: true,
      giftTarget: null, emptyDoneAt: memo, now: T_CH + i * 1500 });
    assert.notStrictEqual(d.next, 'mapper_armor', `cycle ${i}`);
    memo = d.emptyDoneAt;
  }
});

test('LUMBERJACK_CHAIN : livrer d\'abord, puis remplir le stock, puis attendre (jamais « done »)', () => {
  const { LUMBERJACK_CHAIN } = require('./goals');
  assert.strictEqual(chainFor('lumberjack'), LUMBERJACK_CHAIN);
  const g = (ctx) => firstUnmet(LUMBERJACK_CHAIN, ctx).name;
  assert.strictEqual(g({ inv: { oak_log: 20 }, woodRequest: { to: 'B', amount: 12 } }), 'lj_deliver');
  assert.strictEqual(g({ inv: { oak_log: 20 }, woodRequest: null }), 'lj_stock');
  assert.strictEqual(g({ inv: { oak_log: 30, birch_log: 18 }, woodRequest: null }), 'lj_wait');
  assert.strictEqual(firstUnmet(LUMBERJACK_CHAIN, { inv: { oak_log: 64 } }).skill, 'lumberjackIdle');
});

test('LUMBERJACK_CHAIN : bois en attente > SES pièces > armure cartographe > forêt > stock', () => {
  const { LUMBERJACK_CHAIN, MAPPER_ARMOR_CHAIN } = require('./goals');
  const g = (ctx) => firstUnmet(LUMBERJACK_CHAIN, Object.assign({ inv: { oak_log: 5 } }, ctx)).name;
  const own = { act: 'forge', piece: 'iron_leggings', ingots: 7 };
  const all = { woodRequest: { to: 'B', amount: 12 }, ljOwnArmor: own, mapperTarget: 'MapBot2', giftReady: false, ljForestTrip: true };
  assert.strictEqual(g(all), 'lj_deliver');
  assert.strictEqual(g(Object.assign({}, all, { woodRequest: null })), 'lj_own_armor');
  assert.strictEqual(g(Object.assign({}, all, { woodRequest: null, ljOwnArmor: null })), 'gift_craft');
  assert.strictEqual(g(Object.assign({}, all, { woodRequest: null, ljOwnArmor: null, giftReady: true })), 'gift_deliver');
  assert.strictEqual(g({ ljForestTrip: true }), 'lj_forest');
  assert.strictEqual(g({}), 'lj_stock');
  // les buts gift_* sont RÉUTILISÉS (mêmes objets que MAPPER_ARMOR_CHAIN), pas dupliqués
  for (const n of ['gift_craft', 'gift_deliver']) {
    assert.strictEqual(LUMBERJACK_CHAIN.find((x) => x.name === n), MAPPER_ARMOR_CHAIN.find((x) => x.name === n), n);
  }
  const ownGoal = LUMBERJACK_CHAIN.find((x) => x.name === 'lj_own_armor');
  assert.strictEqual(ownGoal.skill, 'lumberjackArmor');
  assert.strictEqual(LUMBERJACK_CHAIN.find((x) => x.name === 'lj_forest').skill, 'lumberjackForestTrip');
  // un collect qui gèle ne doit plus manger tout le budget du skill (2 × 90 s = les 180 s de gatherLog)
  assert.ok(LUMBERJACK_CHAIN.find((x) => x.name === 'lj_stock').args.collectTimeoutMs <= 30000);
});

test('MAPPER_ARMOR_CHAIN: lot abordable (NethBot2 20/10, 11 lingots, SANS pioche, y 13) → forger tout de suite, pas de mine', () => {
  const MAC = require('./goals').MAPPER_ARMOR_CHAIN;
  const ctx = { inv: { iron_ingot: 11 }, y: 13, mapperTarget: 'MapBot2', giftBatch: true, giftReady: false };
  assert.strictEqual(firstUnmet(MAC, ctx).name, 'gift_craft');
  // lot forgé en poche → livrer
  assert.strictEqual(firstUnmet(MAC, Object.assign({}, ctx, { giftReady: true })).name, 'gift_deliver');
  // sans lot (rien d'abordable) : chemin historique, on refait la pioche puis on mine
  assert.strictEqual(firstUnmet(MAC, Object.assign({}, ctx, { giftBatch: false })).name, 'gift_pick');
});

test('firstUnmet(skip) : saute les buts différés, rend le premier différé si rien d autre', () => {
  const chain = [
    { name: 'x', met: () => false },
    { name: 'y', met: () => true },
    { name: 'z', met: () => false },
  ];
  assert.strictEqual(firstUnmet(chain, {}, (g) => g.name === 'x').name, 'z');
  assert.strictEqual(firstUnmet(chain, {}, () => true).name, 'x');
  assert.strictEqual(firstUnmet(chain, {}, () => { throw new Error('x'); }).name, 'x', 'un skip qui lève = pas de saut');
  assert.strictEqual(firstUnmet([{ name: 'm', met: () => true }], {}, () => true), null);
});

test('IRON_CHAIN logs : 16 bûches au premier passage (tout le début de partie en un trajet)', () => {
  const g = IRON_CHAIN.find((x) => x.name === 'logs');
  assert.strictEqual(g.args.count, 16);
  assert.strictEqual(chainFor('iron_armor').find((x) => x.name === 'logs').args.count, 16);
});

test('T1 : pioche de rechange + 4 bâtons AVANT le fer (iron_cave/descend_y16/iron_deep), jamais bloquants', () => {
  const ch = chainFor('iron_armor');
  const names = ch.map((g) => g.name);
  for (const n of ['spare_sticks', 'spare_pick']) {
    assert.ok(names.indexOf(n) >= 0, n);
    assert.ok(names.indexOf(n) < names.lastIndexOf('iron_cave'), n + ' avant iron_cave');
    assert.ok(names.indexOf(n) < names.indexOf('descend_y16'), n + ' avant descend_y16');
  }
  const pick = ch.find((g) => g.name === 'spare_pick');
  const sticks = ch.find((g) => g.name === 'spare_sticks');
  const ctx = (inv) => ({ inv, y: 16, worn: [] });
  assert.strictEqual(pick.met(ctx({ stone_pickaxe: 1, cobblestone: 10, stick: 4 })), false, 'une seule pioche → en refaire une');
  assert.strictEqual(pick.met(ctx({ stone_pickaxe: 2, cobblestone: 10, stick: 4 })), true);
  assert.strictEqual(pick.met(ctx({ iron_pickaxe: 1, stone_pickaxe: 1 })), true, 'fer + pierre = rechange');
  assert.strictEqual(pick.met(ctx({ stone_pickaxe: 1, cobblestone: 2, stick: 4 })), true, 'pas de cobble → sauté');
  assert.strictEqual(pick.met(ctx({ stone_pickaxe: 1, cobblestone: 10, stick: 1 })), true, 'pas de bâtons → sauté');
  assert.strictEqual(sticks.met(ctx({ stick: 2, oak_planks: 4 })), false);
  assert.strictEqual(sticks.met(ctx({ stick: 4 })), true);
  assert.strictEqual(sticks.met(ctx({ stick: 0 })), true, 'ni planches ni bûches → sauté');
});

// ─── RÉGRESSION world_oct23 (24/10, NethBot1) : `iron_ingot no_fuel` ×13 en boucle ───────────────────
// Au fond (y 16) avec 2 lingots + du fer brut, 5 bâtons, 3 tables, AUCUN charbon/planche/bûche : le
// but `iron_ingot` (smeltIron) n'avait AUCUN but combustible avant lui — t1_coal/armor_fuel ne viennent
// qu'APRÈS la pioche fer et le bouclier. smelt rendait no_fuel, le planner re-dérivait le même but, puis
// retry 90 s… alors qu'un filon de charbon venait d'être cartographié à côté.
const OCT23_NETHBOT1 = () => ({
  inv: { stone_pickaxe: 1, stone_sword: 1, stone_axe: 1, furnace: 1, stick: 5, crafting_table: 3,
    cobblestone: 111, cobbled_deepslate: 3, iron_ingot: 2, raw_iron: 20, torch: 10, cooked_beef: 10 },
  worn: ['iron_boots', 'iron_helmet'], y: 16, hasTable: false,
});

test('iron_armor : sans combustible au fond, le charbon est cherché AVANT la fonte (plus de iron_ingot→no_fuel en boucle)', () => {
  const ch = chainFor('iron_armor');
  const names = ch.map((g) => g.name);
  assert.ok(names.indexOf('ingot_coal') >= 0 && names.indexOf('ingot_coal') < names.indexOf('iron_ingot'));
  assert.ok(names.indexOf('ingot_fuel') > names.indexOf('ingot_coal') && names.indexOf('ingot_fuel') < names.indexOf('iron_ingot'));
  const g = firstUnmet(ch, OCT23_NETHBOT1());
  assert.strictEqual(g.name, 'ingot_coal');
  assert.strictEqual(g.skill, 'gather');
  assert.deepStrictEqual(g.args.name, ['coal_ore', 'deepslate_coal_ore']);
  assert.strictEqual(g.optional, true, 'pas de charbon en vue → mis de côté, on passe au bois (jamais un stall)');
});

// Huit détours au charbon sur 273 bots (30 à 131 s), tous pendant que 8 à 17 fers cuisaient déjà à côté.
test('iron_armor : le fer déjà au four ne demande plus de combustible — la fonte ramasse, sans détour au charbon', () => {
  const ch = chainFor('iron_armor');
  const cooking = OCT23_NETHBOT1(); cooking.inv.stone_pickaxe = 2; cooking.inv.iron_ingot = 3; cooking.inv.raw_iron = 3; cooking.furnaceIron = 9;
  assert.strictEqual(firstUnmet(ch, cooking).name, 'iron_ingot');
  // (jambières portées : avec un lingot, le fer compte, il n'a pas à redescendre en miner)
  const short = OCT23_NETHBOT1(); short.inv.stone_pickaxe = 2; short.inv.raw_iron = 5; short.inv.iron_ingot = 1; short.furnaceIron = 2; short.worn.push('iron_leggings');
  assert.strictEqual(firstUnmet(ch, short).name, 'ingot_coal');   // 1 lingot et 2 au four sur 4 : il en reste à fondre
});

test('iron_armor : charbon sauté (en surface) → bûches ; combustible suffisant → la fonte part tout de suite', () => {
  const ch = chainFor('iron_armor');
  const surf = OCT23_NETHBOT1(); surf.y = 70;
  assert.strictEqual(firstUnmet(ch, surf).name, 'ingot_fuel');
  assert.strictEqual(firstUnmet(ch, surf).skill, 'gatherLog');
  // 1 charbon = 8 fontes ≥ les 2 lingots qui manquent → iron_ingot direct
  const coal = OCT23_NETHBOT1(); coal.inv.coal = 1;
  assert.strictEqual(firstUnmet(ch, coal).name, 'iron_ingot');
  // 2 planches = 3 fontes ≥ 2 → iron_ingot direct (bois en poche : jamais de détour)
  const planks = OCT23_NETHBOT1(); planks.inv.oak_planks = 2;
  assert.strictEqual(firstUnmet(ch, planks).name, 'iron_ingot');
  // déjà 4 lingots → ni charbon ni bois exigés
  const done = OCT23_NETHBOT1(); done.inv.iron_ingot = 4;
  assert.notStrictEqual(firstUnmet(ch, done).name, 'ingot_coal');
  assert.notStrictEqual(firstUnmet(ch, done).name, 'ingot_fuel');
});

// CLIQUET PHASE DIAMANT (24/10, positions-943e2c) : NethBot1 2/4 (need 9) ne doit plus rappeler
// NethBot3/NethBot2 (4/4, 18/28 💎) en iron_help une fois la phase diamant verrouillée.
test('nextObjectiveAfter : phase diamant verrouillée → un coéquipier usé ne rappelle pas en iron_help', () => {
  const { chainAfterDone } = require('./goals');
  const mates = [{ name: 'NethBot1', role: 'worker', need: 9, worn: 2 },
    { name: 'MapBot1', role: 'mapper', worn: 3, need: 4 }];
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates, { canGift: false }), 'iron_help', 'sans cliquet : inchangé');
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates, { canGift: false, latched: true }), 'diamond');
  assert.strictEqual(nextObjectiveAfter('iron_help', mates, { canGift: false, latched: true }), 'diamond');
  // un cartographe réellement servable (cible réservée) détourne encore
  assert.strictEqual(nextObjectiveAfter('iron_armor', mates, { canGift: true, latched: true }), 'mapper_armor');
  const d = chainAfterDone({ objective: 'iron_armor', steps: 0, mates, canTp: true, giftTarget: null,
    emptyDoneAt: {}, now: 1000, latched: true });
  assert.strictEqual(d.next, 'diamond');
});

// ─── GROTTES D'ABORD, PAS L'ESCALIER (Massii en jeu 24/10 : « pourquoi les bots creusent des galeries au
// lieu d'aller dans les grottes récupérer les diamants visibles ») ─────────────────────────────────────
// Mesuré sessions 582-584 (NethBot1-3, 106 min) : descend_y54 = 56/34/50 min, diamond_caves = 49/70/43 min,
// 19/14/14 relances de l'escalier, la plupart depuis y -16..-49 — RETOUR d'une grotte. Chaque diamant de
// grotte au-dessus de -52 renvoyait le bot creuser un escalier jusqu'à -54 avant la grotte suivante.
test('DIAMOND descend_y54 : déjà dans la bande des diamants (≤ -16) avec un diamant EXPOSÉ connu → pas d\'escalier', () => {
  const goal = DIAMOND_CHAIN.find((g) => g.name === 'descend_y54');
  assert.strictEqual(goal.met({ inv: {}, y: -38, caveDiamondNear: true }), true);
  assert.strictEqual(goal.met({ inv: {}, y: -38 }), false, 'rien de visible : on redescend à -54');
  assert.strictEqual(goal.met({ inv: {}, y: 30, caveDiamondNear: true }), false, 'trop haut : escalier');
  const ctx = { inv: { iron_pickaxe: 1, cobblestone: 16, stick: 4 }, y: -38, caveDiamondNear: true };
  assert.strictEqual(firstUnmet(DIAMOND_CHAIN, ctx).name, 'diamond_caves');
});

// ── FER VISIBLE D'ABORD dans les chaînes d'équipe (24/10, NethBot3 : 34 min de galerie à -55, 0 fer) ──
const _CAVE = { key: 'cave:1,1,1', x: 10, y: -54, z: 0, count: 2, src: 'live', ores: [] };
test('MAPPER_ARMOR_CHAIN: mineur à -54 + fer visible → gift_cave (la grotte) AVANT gift_iron (la galerie)', () => {
  const ctx = { inv: { diamond_pickaxe: 1 }, y: -54, mapperTarget: 'MapBot1', giftReady: false, ironCave: _CAVE };
  const g = firstUnmet(MAPPER_ARMOR_CHAIN, ctx);
  assert.strictEqual(g.name, 'gift_cave');
  assert.strictEqual(g.skill, 'caveIron');
  const names = MAPPER_ARMOR_CHAIN.map((x) => x.name);
  assert.ok(names.indexOf('gift_cave') < names.indexOf('gift_descend'), 'avant toute descente');
  assert.ok(names.indexOf('gift_cave') < names.indexOf('gift_iron'));
});
test('MAPPER_ARMOR_CHAIN: gift_cave SAUTABLE (sans grotte, sans cible, lot en poche, fer suffisant)', () => {
  const base = { inv: { diamond_pickaxe: 1 }, y: -54, mapperTarget: 'MapBot1', giftReady: false };
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, base).name, 'gift_iron', 'sans grotte → galerie (repli)');
  assert.strictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, { ...base, ironCave: _CAVE, mapperTarget: null }), null);
  assert.notStrictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, { ...base, ironCave: _CAVE, giftBatch: true }).name, 'gift_cave');
  assert.notStrictEqual(firstUnmet(MAPPER_ARMOR_CHAIN, { ...base, ironCave: _CAVE, giftNeed: 4, inv: { diamond_pickaxe: 1, raw_iron: 4 } }).name, 'gift_cave');
});
test('IRON_HELP_CHAIN: fer visible → help_cave AVANT descend_y16 / iron_deep ; sans grotte → inchangé', () => {
  const ctx = { inv: { iron_pickaxe: 1 }, y: 40, ironCave: _CAVE };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'help_cave');
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, { inv: { iron_pickaxe: 1 }, y: 40 }).name, 'descend_y16');
  assert.notStrictEqual(firstUnmet(IRON_HELP_CHAIN, { ...ctx, inv: { iron_pickaxe: 1, raw_iron: HELP_STOCK } }).name, 'help_cave');
});

test('T1 (25/10) : shield_early puis mountain_iron AVANT iron_cave / descend_y16 / iron_deep', () => {
  for (const obj of ['iron_armor', 'diamond_armor']) {
    const names = chainFor(obj).map((g) => g.name);
    const i = (n) => names.lastIndexOf(n);         // le premier `mountain_iron` est celui du départ (le fer d'abord)
    assert.ok(i('shield_early') >= 0 && i('mountain_iron') >= 0, obj);
    assert.ok(i('shield_early') < i('mountain_iron'), obj + ' bouclier avant le fer de montagne');
    assert.ok(i('mountain_iron') < i('iron_cave'), obj + ' montagne avant grotte');
    assert.ok(i('iron_cave') < i('descend_y16') && i('descend_y16') < i('iron_deep'), obj);
  }
});

test('shield_early : 1 lingot + 6 planches de même essence → craft ; sinon sautable', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 'shield_early');
  assert.deepStrictEqual(g.args, { name: 'shield', count: 1 });
  const ctx = (inv, extra) => Object.assign({ inv, y: 70, worn: [] }, extra || {});
  assert.strictEqual(g.met(ctx({ iron_ingot: 1, oak_planks: 6 })), false, 'de quoi faire → à faire');
  assert.strictEqual(g.met(ctx({ iron_ingot: 1, oak_log: 4 })), false, 'bûches convertibles comptent');
  assert.strictEqual(g.met(ctx({ oak_planks: 6 })), true, 'sans lingot : sauté');
  assert.strictEqual(g.met(ctx({ iron_ingot: 1, oak_planks: 3, birch_planks: 3 })), true, 'essences mêlées : sauté');
  assert.strictEqual(g.met(ctx({ iron_ingot: 1, oak_planks: 6, shield: 1 })), true);
  assert.strictEqual(g.met(ctx({ iron_ingot: 1, oak_planks: 6 }, { offhand: 'shield' })), true);
});

test('mountain_iron : sautable sans grappe en vue, à faire avec une grappe et du fer manquant', () => {
  const g = chainFor('iron_armor').find((x) => x.name === 'mountain_iron');
  assert.strictEqual(g.skill, 'mountainIron');
  const ctx = (extra) => Object.assign({ inv: { stone_pickaxe: 1 }, y: 80, worn: [] }, extra || {});
  assert.strictEqual(g.met(ctx({})), true);
  assert.strictEqual(g.met(ctx({ mountainIron: { x: 1, y: 80, z: 1, count: 3 } })), false);
});

// ─── COMBUSTIBLE AU BOIS + FER « DANS LE FOUR » (22/12) ──────────────────────────────────────────────
test('armor_fuel / t1_coal : planches ou bûches suffisantes pour la PROCHAINE pièce → aucun détour', () => {
  const by = (n) => chainFor('iron_armor').find((x) => x.name === n);
  for (const n of ['armor_fuel', 't1_coal']) {
    assert.strictEqual(by(n).met({ inv: { raw_iron: 24, oak_planks: 3 }, y: 16 }), true, n + ' : 3 planches = 4,5 ≥ bottes');
    assert.strictEqual(by(n).met({ inv: { raw_iron: 24, oak_log: 1 }, y: 16 }), true, n + ' : 1 bûche = 4 planches = 6');
    assert.strictEqual(by(n).met({ inv: { raw_iron: 24, oak_planks: 2 }, y: 16 }), false, n + ' : 3 < 4');
    assert.strictEqual(by(n).met({ inv: { raw_iron: 8, iron_ingot: 8 }, worn: ['iron_boots', 'iron_helmet', 'iron_leggings'], y: 16 }), true, 'lingots déjà là');
  }
});

test('fer dans le four : compté dans le total (pas de re-minage) et le four posé compte comme un four', () => {
  const by = (n) => chainFor('iron_armor').find((x) => x.name === n);
  const c = { inv: { iron_pickaxe: 1, raw_iron: 12 }, y: 70 };
  assert.strictEqual(by('iron_deep').met(c), false);
  assert.strictEqual(by('iron_deep').met({ ...c, furnaceIron: 12 }), true);
  assert.strictEqual(by('armor_furnace').met(c), false);
  assert.strictEqual(by('armor_furnace').met({ ...c, furnaceIron: 12, furnaceNear: true }), true);
});

// ── LA PIOCHE EN FER ATTEND (24/12) : carteD18/NethBot3 4,31, trois pièces portées, 9 fers, le plastron en vaut 8 : 77 s de colline pour les trois de la pioche ──
test('de quoi finir l armure : ni colline, ni grotte, ni galerie pour les trois fers de la pioche', () => {
  const by = (n) => chainFor('iron_armor').filter((g) => g.name === n).at(-1);
  const three = ['iron_boots', 'iron_helmet', 'iron_leggings'];
  const c = (iron) => ({ inv: { stone_pickaxe: 1, furnace: 1, raw_iron: iron }, worn: three, y: 75, mountainIron: { count: 8 }, ironCave: { count: 8 } });
  for (const n of ['mountain_iron', 'iron_cave', 'descend_y16', 'iron_deep']) {
    assert.deepStrictEqual([by(n).met(c(8)), by(n).met(c(7))], [true, false], n);
  }
  const pick = (iron_ingot, raw_iron = 0) => by('iron_pickaxe').met({ inv: { stone_pickaxe: 1, iron_ingot, raw_iron }, worn: three, y: 75 });
  assert.strictEqual(pick(5, 5), true, 'dix fers, huit pour le plastron : pas de pioche (carteE17/NethBot3 6,87)');
  assert.strictEqual(pick(11), false, 'trois de trop : une pioche');
});

test('ironWanted : ce qu une sortie rapporte, l armure et le lingot du bouclier', () => {
  const { ironWanted } = require('./goals');
  const four = ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate'];
  assert.deepStrictEqual([ironWanted({ inv: {} }), ironWanted({ inv: { shield: 1 } }), ironWanted({ inv: {}, offhand: 'shield' })], [25, 24, 24]);
  assert.deepStrictEqual([ironWanted({ inv: {}, worn: four.slice(1) }), ironWanted({ inv: {}, worn: four })], [5, 0], 'complet : rien, même sans bouclier');
});

// ── TABLE DEBOUT (23/12, rdvp1 : `crafting_table` relancé et `table_recycled` ~10 fois par bot, 4,3 s chacune) ──
test('table laissée debout : les crafts s enchaînent sans repasser par crafting_table ; disparue, le but redevient dû', () => {
  const chain = chainFor('iron_armor');
  const next = (inv, extra) => firstUnmet(chain, { inv, worn: [], y: 80, ...extra }).name;
  const inv = { oak_planks: 9, stick: 4 };
  assert.strictEqual(next(inv, { tableStanding: true, hasTable: true }), 'wood_sword');
  assert.strictEqual(next({ ...inv, wooden_sword: 1 }, { tableStanding: true, hasTable: true }), 'wooden_pickaxe');
  assert.strictEqual(next(inv, { tableStanding: false, hasTable: false }), 'crafting_table');
  assert.strictEqual(next(inv, { tableStanding: false, hasTable: true }), 'crafting_table', 'une table abandonnée ne suit pas le bot');
  // pioche de bois en poche, planches épuisées : pas de retour au bois ni aux planches tant que la table est là
  const late = { oak_planks: 1, stick: 3, cobblestone: 3, wooden_pickaxe: 1, wooden_sword: 1 };
  assert.strictEqual(next(late, { tableStanding: true }), 'stone_pickaxe');
  assert.strictEqual(next(late, {}), 'logs');
});

test('table laissée debout : même règle dans la chaîne pierre et le kit du cartographe', () => {
  for (const chain of [MVP_CHAIN, chainFor('mapper')]) {
    const g = chain.find((x) => x.name === 'crafting_table');
    assert.strictEqual(g.met({ inv: {}, tableStanding: true }), true);
    assert.strictEqual(g.met({ inv: {}, hasTable: true }), false);
  }
});

test('IRON_HELP_CHAIN : du fer de montagne connu à la base passe avant la grotte et la galerie, pas avant celui qu on voit', () => {
  const ctx = { inv: { stone_pickaxe: 1 }, y: 12, worn: [], ironAid: { to: 'NethBot1', pieces: ['iron_leggings'], need: 7 }, ironCave: { x: 1, y: 2, z: 3 }, surfaceIron: { x: 78, y: 99, z: 43 } };
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, ctx).name, 'help_surface');
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, { ...ctx, mountainIron: { x: 1, y: 80, z: 1 } }).name, 'help_mountain');
  assert.strictEqual(firstUnmet(IRON_HELP_CHAIN, { ...ctx, surfaceIron: null }).name, 'help_cave');
  assert.notStrictEqual(firstUnmet(IRON_HELP_CHAIN, { ...ctx, inv: { stone_pickaxe: 1, raw_iron: 7 } }).name, 'help_surface');
});

// BOIS DE TOUTE LA PARTIE (23/12) : compté une fois, coupé une fois.
test('woodNeed : ce qu il faut encore de bois d ici l armure, en planches', () => {
  const { woodNeed } = require('./goals');
  assert.strictEqual(woodNeed({ inv: {}, worn: [] }), 40, 'nu : table 4, hache 3, pioche 3, bâtons 8, bouclier 6, fonte 16');
  const tools = { stone_pickaxe: 1, crafting_table: 1, stick: 4 };
  assert.strictEqual(woodNeed({ inv: tools, worn: [] }), 22, 'outillé : bouclier et fonte');
  assert.strictEqual(woodNeed({ inv: { ...tools, coal: 3 }, worn: [], offhand: 'shield' }), 0, '3 charbons fondent les 24 fers');
  assert.strictEqual(woodNeed({ inv: { ...tools, iron_ingot: 5 }, worn: ['iron_boots', 'iron_helmet'], offhand: 'shield', furnaceIron: 4 }), 4, '15 fers manquent, 5 prêts, 4 au four : 6 à fondre');
  assert.strictEqual(woodNeed({ inv: { stone_pickaxe: 1, stick: 4 }, worn: [], offhand: 'shield', tableStanding: true }), 16);
});

test('wood_sword : une hache en poche en tient lieu (premier arbre, 23/12)', () => {
  const g = IRON_CHAIN.find((x) => x.name === 'wood_sword');
  assert.strictEqual(g.met({ inv: { oak_planks: 8, stick: 4 } }), false);
  assert.strictEqual(g.met({ inv: { oak_planks: 8, stick: 4, wooden_axe: 1 } }), true);
  assert.strictEqual(g.met({ inv: { oak_planks: 8, stick: 4, stone_axe: 1 } }), true);
});

// 24/12 : cinq bûches exigées d'un bot qui n'a plus qu'une table ou des bâtons à refaire, trois ou quatre déjà en poche : sept sorties de 12 à
// 102 s, dont deux depuis le fond (carteB18/NethBot1 5,65 à y 16 ; carteB16/NethBot3 9,35 à y 28, son plastron cuisait).
test('pioche en pierre en poche : le bois qui suffit à la table et aux bâtons suffit, on ne ressort pas en couper', () => {
  const chain = chainFor('iron_armor');
  const next = (inv, c = {}) => firstUnmet(chain, { inv, worn: [], y: 16, ...c }).name;
  assert.strictEqual(next({ stone_pickaxe: 1, spruce_log: 3, cobblestone: 40 }), 'planks', 'carteB18/NethBot1 : ni table ni bâtons');
  assert.strictEqual(next({ stone_pickaxe: 1, spruce_planks: 12, cobblestone: 40 }), 'crafting_table');
  assert.strictEqual(next({ stone_pickaxe: 2, oak_log: 3, crafting_table: 1, cobblestone: 9 }, { y: 80 }), 'planks', 'carteC18/NethBot1 : plus de bâtons');
  assert.strictEqual(next({ stone_pickaxe: 1, oak_planks: 3, crafting_table: 1, cobblestone: 9 }), 'sticks');
  assert.ok(!['logs', 'planks', 'wooden_pickaxe'].includes(next({ stone_pickaxe: 1, crafting_table: 1, stick: 4, cobblestone: 1 })), 'il ne manque que des pierres');
  // Ce qui manque vraiment se coupe toujours.
  assert.strictEqual(next({ stone_pickaxe: 1, spruce_log: 1, cobblestone: 40 }), 'logs', 'quatre planches pour six');
  assert.strictEqual(next({ stone_pickaxe: 1, oak_planks: 3, birch_planks: 3, cobblestone: 40 }), 'logs', 'aucune essence ne fait une table');
  assert.strictEqual(next({ stone_pickaxe: 1, oak_planks: 3, birch_planks: 3, oak_log: 1, cobblestone: 40 }), 'planks', 'la bûche fait le compte : on la débite avant la table');
  // Sans pioche en pierre, premier passage : rien ne change.
  assert.strictEqual(next({ spruce_log: 3 }), 'logs');
  assert.strictEqual(next({ wooden_pickaxe: 1, spruce_log: 3, stick: 4 }), 'logs');
});

test('logs et plank_buffer : la poche est comptée, une seule sortie au bois', () => {
  const chain = chainFor('iron_armor');
  const logs = chain.find((g) => g.name === 'logs'), buf = chain.find((g) => g.name === 'plank_buffer');
  assert.strictEqual(logs.need({ inv: {}, worn: [] }), 11, 'nu : 10 bûches et une de marge (16 avant)');
  // carteD3 : la chasse coupe le bois, puis le but repart de zéro (25 bûches pour NethBot2)
  assert.strictEqual(logs.need({ inv: { dark_oak_log: 3, dark_oak_planks: 3, stick: 2, wooden_axe: 1, crafting_table: 1 }, worn: [] }), 6);
  assert.strictEqual(logs.need({ inv: { oak_log: 30 }, worn: [] }), 1, 'jamais moins d une');
  const tools = { stone_pickaxe: 3, crafting_table: 1, furnace: 1, stick: 8 };
  const met = (o, c = {}) => buf.met({ inv: { ...tools, ...o }, worn: [], y: 70, ...c });
  assert.strictEqual(met({ oak_log: 5 }), true, '20 planches pour 22 dues : on ne repart pas pour deux planches');
  assert.strictEqual(met({ oak_log: 2 }), false);
  assert.strictEqual(buf.need({ inv: { ...tools, oak_log: 2 }, worn: [], y: 70 }), 5, '14 planches manquent, plus une bûche');
  assert.strictEqual(met({ oak_log: 1, coal: 3 }, { offhand: 'shield' }), true, 'charbon et bouclier : plus rien à couper');
  assert.strictEqual(met({}, { offhand: 'shield', worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'] }), false, 'toujours de quoi refaire une table');
});

// ── LE FER D'ABORD (23/12) : 24 départs, 36 s d'escalier pour 30 pierres, puis 10 à 30 blocs à remonter vers un fer déjà en vue ──
test('pioche en pierre et fer en vue : huit blocs pour grimper et on y va ; four, rechange et réserve là-bas', () => {
  const ch = chainFor('iron_armor');
  const kit = { stone_pickaxe: 1, wooden_pickaxe: 1, wooden_axe: 1, stone_sword: 1, crafting_table: 1, stick: 8, oak_log: 5 };
  const next = (o, c = {}) => (firstUnmet(ch, { inv: { ...kit, ...o }, worn: [], y: 75, ...c }) || {}).name;
  const mtn = { mountainIron: { count: 8 } }, cave = { ironCave: { count: 7 } };
  assert.strictEqual(next({}, mtn), 'cobble_furnace');
  assert.strictEqual(next({ dirt: 5, cobblestone: 3 }, mtn), 'mountain_iron');
  assert.strictEqual(next({ oak_planks: 12 }, mtn), 'cobble_furnace', 'les planches ne servent pas à grimper');
  assert.strictEqual(next({}, cave), 'cobble_furnace');
  assert.strictEqual(next({ cobblestone: 8 }, cave), 'iron_cave');
  assert.strictEqual(next({ raw_iron: 3, dirt: 8 }, mtn), 'mountain_iron', 'pas encore une pièce');
  // De quoi faire une pièce : deux fours (40 s au lieu de 80 pour 8 fers), taillés sur place.
  assert.strictEqual(next({ raw_iron: 8, cobblestone: 10 }, mtn), 'cobble_furnace');
  assert.strictEqual(next({ raw_iron: 8, cobblestone: 16 }, mtn), 'furnace');
  // Le four fait, une grappe encore en vue : une pioche de rechange, pas de lot de pierres.
  assert.strictEqual(next({ furnace: 2, stone_axe: 1, dirt: 8 }, mtn), 'mountain_iron');
  assert.strictEqual(next({ furnace: 2, stone_axe: 1, cobblestone: 8 }, mtn), 'spare_pick');
  // Rien en vue : l'escalier mène au fer du fond, tout se fait comme avant.
  assert.strictEqual(next({}), 'cobble_furnace');
  assert.strictEqual(next({ cobblestone: 8 }), 'furnace');
  assert.strictEqual(next({ cobblestone: 8, furnace: 1 }), 'spare_picks');
  assert.strictEqual(next({ furnace: 1, stone_pickaxe: 3, stone_axe: 1, dirt: 8 }), 'cobble_lava');
});

test('cobble_furnace et furnace comptent ce qu il faut : de quoi grimper, un four, ou deux quand le fer est là', () => {
  const ch = chainFor('iron_armor');
  const stones = ch.find((g) => g.name === 'cobble_furnace'), oven = ch.find((g) => g.name === 'furnace');
  const c = (inv, o = {}) => ({ inv: { stone_pickaxe: 1, ...inv }, worn: [], y: 75, ...o });
  const mtn = { mountainIron: { count: 8 } };
  assert.strictEqual(stones.need(c({ dirt: 3, cobblestone: 2 }, mtn)), 3);
  assert.strictEqual(stones.need(c({ cobblestone: 2 })), 8, 'rien en vue : le but de toujours (le lot fait le reste)');
  assert.strictEqual(stones.need(c({ raw_iron: 8, cobblestone: 5 }, mtn)), 11);
  assert.strictEqual(oven.need(c({ cobblestone: 20 })), 1);
  assert.strictEqual(oven.need(c({ raw_iron: 8, cobblestone: 20 })), 2);
  assert.strictEqual(oven.need(c({ raw_iron: 8, cobblestone: 9 })), 1, 'la pierre d un seul');
});

test('t1_sword juste après la pioche en pierre : la table est encore là, et rien ne bloque sans pierre', () => {
  const ch = chainFor('iron_armor');
  const kit = { stone_pickaxe: 1, wooden_pickaxe: 1, wooden_axe: 1, crafting_table: 1, stick: 4, oak_log: 5 };
  const next = (o) => firstUnmet(ch, { inv: { ...kit, ...o }, worn: [], y: 75 }).name;
  assert.strictEqual(next({ cobblestone: 2 }), 't1_sword');
  assert.strictEqual(next({ cobblestone: 1 }), 'cobble_furnace');
});

// ── LA PIOCHE EN FER, LÀ OÙ LE FER SE VOIT (24/12, siteD14) : armure finie à 5,1 / 5,5 / 5,7 min, pioche à 9,8 / 9,5 / 8,3. `iron_ore` explorait au hasard
// 3,2 / 2,1 / 1,3 min pour trois fers, 41 minerais de montagne en vue ; pendant l'armure, les mêmes trois coûtent 25 s.
const IRON4 = ['iron_boots', 'iron_helmet', 'iron_leggings', 'iron_chestplate'];
const KIT = { stone_pickaxe: 1, furnace: 1, crafting_table: 1, stick: 4, coal: 1 };
const inSight = { mountainIron: { count: 6 }, ironCave: { count: 4 } };
const armored = (inv, c = {}) => ({ inv: { ...KIT, ...inv }, worn: IRON4, y: 75, ...c });

// 24/12, siteC10/NethBot1 11,28 : cinq fers, armure faite, rien à brûler. `iron_ingot no_fuel` huit fois, descendu à -43 sans pioche en fer, la
// dernière en pierre cassée là-bas, remonté pour du bois : à 17 min, toujours pas de pioche. L'armure et l'entraide avaient ce but, pas le diamant.
test('DIAMOND combustible : du fer et rien à brûler, le charbon au fond ou des bûches en surface AVANT le four', () => {
  const at = (inv, more) => firstUnmet(DIAMOND_CHAIN, { inv: { stone_pickaxe: 1, stone_sword: 1, furnace: 1, stick: 4, crafting_table: 1, ...inv }, y: 12,
    worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], ...more }).name;
  assert.deepStrictEqual([at({ raw_iron: 5 }), at({ raw_iron: 5 }, { y: 59 })], ['ingot_coal', 'ingot_fuel']);
  assert.deepStrictEqual([at({ raw_iron: 5, coal: 1 }), at({ raw_iron: 5, oak_planks: 2 }), at({ raw_iron: 1, iron_ingot: 2, oak_planks: 1 })], ['iron_ingot', 'iron_ingot', 'iron_ingot']);
  assert.strictEqual(at({}, { furnaceIron: 3 }), 'iron_ingot', 'le fer déjà au four ne demande plus rien');
  assert.strictEqual(at({ iron_ingot: 3 }), 'iron_pickaxe');
  assert.strictEqual(DIAMOND_CHAIN.find((g) => g.name === 'ingot_coal').optional, true, 'pas de charbon en vue : mis de côté, on passe au bois');
});

test('pickIronShort : les fers qui manquent à la pioche, poche et four en route déduits', () => {
  const { pickIronShort } = require('./goals');
  const n = (inv, furnaceIron) => pickIronShort({ inv, furnaceIron });
  assert.deepStrictEqual([n({}), n({ raw_iron: 1 }), n({ raw_iron: 1, iron_ingot: 1 }), n({ iron_ingot: 3 })], [3, 2, 1, 0]);
  assert.deepStrictEqual([n({ raw_iron: 1 }, 1), n({}, 3)], [1, 0], 'ce qui cuit est à nous');
  assert.strictEqual(n({ raw_iron: 64 }), 0, 'jamais négatif');
  for (const p of ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']) assert.strictEqual(n({ [p]: 1 }), 0, p);
  assert.strictEqual(n({ stone_pickaxe: 3, golden_pickaxe: 1 }), 3, 'ni la pierre ni l or ne prennent le diamant');
});

test('diamant, armure finie : le fer en vue d abord, la montagne puis la grotte ; au hasard quand rien ne se voit', () => {
  const next = (inv, c) => firstUnmet(DIAMOND_CHAIN, armored(inv, c));
  const hill = next({}, inSight);
  assert.deepStrictEqual([hill.name, hill.skill, hill.args], ['mountain_iron', 'mountainIron', {}]);
  const cave = next({}, { ironCave: inSight.ironCave });
  assert.deepStrictEqual([cave.name, cave.skill, cave.args], ['iron_cave', 'caveIron', {}]);
  assert.strictEqual(next({}).name, 'iron_ore', 'rien en vue : comme avant');
  assert.strictEqual(next({ raw_iron: 2 }, inSight).name, 'mountain_iron', 'il en manque encore un');
  assert.strictEqual(next({ raw_iron: 3 }, inSight).name, 'iron_ingot');
  assert.strictEqual(next({ iron_ingot: 3 }, inSight).name, 'iron_pickaxe');
  assert.strictEqual(next({ iron_pickaxe: 1 }, inSight).name, 'cobble_buffer', 'la pioche faite, il ne repart jamais au fer');
  const chain = chainFor('diamond', { diamondTarget: 7 });
  assert.strictEqual(firstUnmet(chain, armored({}, inSight)).name, 'mountain_iron', 'quelle que soit la cible');
});

test('diamant : quand les deux buts du fer en vue sont atteints', () => {
  for (const name of ['mountain_iron', 'iron_cave']) {
    const g = DIAMOND_CHAIN.find((x) => x.name === name);
    const met = (inv, c = {}) => g.met({ ...armored(inv), ...inSight, ...c });
    assert.strictEqual(met({}), false, name);
    assert.strictEqual(met({ diamond: 2 }), false, name + ' : pioche cassée après deux diamants, il en faut une autre');
    for (const p of ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']) assert.strictEqual(met({ [p]: 1 }), true, name + ' ' + p);
    assert.deepStrictEqual([met({ raw_iron: 2 }), met({ raw_iron: 3 }), met({ raw_iron: 2, iron_ingot: 1 })], [false, true, true], name + ' : brut et lingots ensemble');
    assert.deepStrictEqual([met({ raw_iron: 1 }, { furnaceIron: 1 }), met({ raw_iron: 1 }, { furnaceIron: 2 })], [false, true], name + ' : four compris');
    assert.strictEqual(met({ stone_pickaxe: 0 }), true, name + ' : sans pioche en pierre, elle d abord');
    assert.strictEqual(met({}, { mountainIron: null, ironCave: null }), true, name + ' : rien en vue');
  }
  const only = (name, c) => DIAMOND_CHAIN.find((x) => x.name === name).met(armored({}, c));
  assert.deepStrictEqual([only('mountain_iron', { ironCave: {} }), only('iron_cave', { mountainIron: {} })], [true, true], 'chacun ne regarde que le sien');
});

test('diamant : trois fers en plusieurs tas se fondent, il n en cherche pas trois de plus au hasard', () => {
  const next = (inv, c) => firstUnmet(DIAMOND_CHAIN, armored(inv, { ...inSight, ...c })).name;
  assert.strictEqual(next({ raw_iron: 2, iron_ingot: 1 }), 'iron_ingot');
  assert.strictEqual(next({ raw_iron: 1 }, { furnaceIron: 2 }), 'iron_ingot');
  assert.strictEqual(next({ raw_iron: 1, iron_ingot: 1 }, { mountainIron: null, ironCave: null }), 'iron_ore', 'deux seulement, rien en vue');
});

test('le fer en vue avant la pioche : les autres chaînes gardent les buts qu elles avaient', () => {
  const seen = (objective) => chainFor(objective).map((g) => g.skill).filter((s) => s === 'mountainIron' || s === 'caveIron').length;
  const n = Object.fromEntries(['iron_pickaxe', 'iron_armor', 'diamond_armor', 'iron_help', 'mapper_armor', 'mapper', 'lumberjack'].map((o) => [o, seen(o)]));
  assert.deepStrictEqual(n, { iron_pickaxe: 0, iron_armor: 4, diamond_armor: 4, iron_help: 2, mapper_armor: 1, mapper: 0, lumberjack: 0 });
});
