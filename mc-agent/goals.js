'use strict';
// Chaîne de buts MVP « zéro → pioche pierre ». Données + prédicats purs (testables sans serveur).

/** Map {itemName: countTotal} depuis bot.inventory.items(). */
function buildCtxInv(bot) {
  const inv = {};
  const items = (bot.inventory && bot.inventory.items()) || [];
  for (const it of items) { inv[it.name] = (inv[it.name] || 0) + it.count; }
  return inv;
}
function invCount(inv, name) { return inv[name] || 0; }

// "log"/"planks" génériques : on accepte n'importe quelle essence (oak par défaut côté skill).
function anyLog(inv) {
  return Object.keys(inv).filter((n) => n.endsWith('_log')).reduce((s, n) => s + inv[n], 0);
}
// BOUCLIER — il NÉGLIGE le coup (≠ armure qui le réduit) pour 1 lingot + 6 planches. ⚠️ un
// bouclier ÉQUIPÉ vit en main secondaire (slot 45), absente de `inventory.items()` tout comme
// l'armure (slots 5-8) : sans `ctx.offhand` le bot en re-crafterait un à l'infini après l'avoir
// équipé (même piège que `worn` pour armorNeed).
// Blocs POSABLES en poche (source unique : dirt.POSABLE + toutes les planches). C'est la MATIÈRE
// des deux protections livrées le 25/07 : se mettre à couvert d'un tireur, et se murer quand
// creuser échoue. Mesure live : sans elle, 12 abris avortés + 12 couverts en `placed:0`. La fonte
// d'amorçage brûlant les planches, la poche se vide pile quand la survie en a besoin.
const { POSABLE } = require('./dirt');
const { diamondArmorNext, diaWornCount } = require('./diaArmor');
const { swordPlan } = require('./sword');
const spare = require('./spareShield');
function posableCount(inv) {
  const o = inv || {};
  return Object.keys(o).reduce(
    (s, n) => s + ((POSABLE.has(n) || n.endsWith('_planks')) ? (o[n] || 0) : 0), 0);
}

// Une arme de mêlée correcte en poche (pierre ou mieux). Le bois est ignoré : 4 dégâts pour une
// durabilité de 59, ça ne vaut pas un détour — mais s'il en a une, on ne le force pas à re-crafter.
const AXES = ['stone_axe', 'iron_axe', 'golden_axe', 'diamond_axe', 'netherite_axe'];
function hasAxe(inv) {
  const i = inv || {};
  return AXES.some((n) => (i[n] || 0) > 0);
}

const SWORDS = ['stone_sword', 'iron_sword', 'golden_sword', 'diamond_sword', 'netherite_sword'];
function hasSword(inv) {
  const i = inv || {};
  return SWORDS.some((n) => (i[n] || 0) > 0);
}

function hasShield(c) {
  const o = c || {};
  return invCount(o.inv || {}, 'shield') >= 1 || o.offhand === 'shield';
}

function anyPlanks(inv) {
  return Object.keys(inv).filter((n) => n.endsWith('_planks')).reduce((s, n) => s + inv[n], 0);
}

// ⚠️ `anyPlanks` répond « combien de planches en tout », JAMAIS « ce craft est-il possible » :
// minecraft-data n'a aucune recette « n'importe quelles planches », elles sont concrètes PAR
// ESSENCE (bouclier 6, table 4, pioche bois 3, bâtons 2). Pour juger un craft, c'est `plankable`
// qu'il faut — il demande si UNE essence peut atteindre le compte, bûches convertibles comprises.
// Même décision que la skill (skills/craft.js) : les deux appellent planksPlan.
const { planksPlan, sticksLeftIn, tableAndSticks } = require('./planks');
const { logBase } = require('./craftPlan');
const plankable = (inv, n) => planksPlan(inv || {}, n).action !== 'impossible';

// Chaîne ordonnée. `met(ctx)` = ce but est-il déjà accompli ? `skill`+`args` = comment l'accomplir.
// Quantités : table 4 + pioche bois 3 + sticks (2 planks→4 sticks) ⇒ ≥9 planks ; 4 sticks ; 3 cobble.
// `met` MONOTONE : on OR avec les artefacts AVAL (table posée, pioche bois/pierre) pour qu'une
// étape déjà franchie ne redevienne pas "non satisfaite" quand une ressource est consommée plus loin.
const W = (c) => invCount(c.inv, 'wooden_pickaxe') >= 1; // pioche bois obtenue → tout l'amont est fait
const S = (c) => invCount(c.inv, 'stone_pickaxe') >= 1;  // objectif final
// Phase 3 (vécu V3Res4 en boucle no_table:unknown_item) : le raccourci « j'ai une pioche bois donc
// le bois est fait » est FAUX si la table est PERDUE (kick avant reclaim) et les planks épuisées —
// le craft 3×3 suivant exige une table → re-craft = 4 planks = 0 → échec éternel, le planner re-dérive
// toujours le même but car l'amont reste « met ». Le raccourci pioche n'est valable que si le bois
// aval est SÉCURISÉ : table en poche + sticks prêts.
// TABLE DISPONIBLE (23/12) : en poche, ou laissée DEBOUT par le planner entre deux crafts et encore là (`c.tableStanding`,
// index.js standingTableBlock). N'exiger que la poche la faisait casser après chaque outil : ~10 reprises, 45 s par bot
// (rdvp1). Pas `c.hasTable` : celui-là voit aussi une table abandonnée, que personne ne reprendra avant de partir.
const tableHeld = (c) => invCount(c.inv, 'crafting_table') >= 1 || !!c.tableStanding;
const woodSafe = (c) => tableHeld(c) && invCount(c.inv, 'stick') >= 2;
// Pioche PIERRE craftable DIRECT (3 cobble + 2 sticks + table en poche) → PAS besoin de repasser par
// la pioche bois ni le bois de SURFACE. Casse le churn `no_pickaxe` → remontée surface (vécu run
// homedeath : pioche casse à Y16 → planner re-dérive wooden_pickaxe → bois → forêt → re-descente).
// Une pioche pierre ne requiert JAMAIS de bois → si les matériaux sont en poche, on va droit au craft.
const canStonePick = (c) => invCount(c.inv, 'cobblestone') >= 3 && invCount(c.inv, 'stick') >= 2 && tableHeld(c);
// DÉJÀ OUTILLÉ (24/12) : pioche en pierre ou mieux en poche, le bois ne sert plus qu'à refaire la table et les bâtons qui manquent. Les
// cinq bûches du premier passage restaient exigées : sept sorties de 12 à 102 s avec trois ou quatre bûches en poche, dont deux depuis le
// fond. `logs` : bûches comprises (`planks` les débite ensuite) ; sinon en planches. Une table se fait d'une seule essence.
const toolWood = (c, logs) => {
  if (pickCount(c) < 1) return false;
  const table = tableHeld(c), sticks = invCount(c.inv, 'stick') >= 2;
  const one = (n) => { const a = planksPlan(c.inv, n, { logReserve: 0 }).action; return logs ? a !== 'impossible' : a === 'none'; };
  return anyPlanks(c.inv) + (logs ? anyLog(c.inv) * 4 : 0) >= (table ? 0 : 4) + (sticks ? 0 : 2) && (table || one(4)) && (sticks || one(2));
};
/**
 * PUR — ce but se fabrique-t-il avec le bois DÉJÀ en poche ? (23/12 : la moitié des remontées pour du bois partaient pour
 * des planches avec les bûches en poche.) Mêmes règles que les compétences (planks.js) ; un but qui coupe un arbre : jamais.
 */
function craftableFromPocket(goal, c) {
  const inv = (c && c.inv) || {};
  if (!goal) return false;
  if (goal.skill === 'craftPlanks') return Object.keys(inv).some((n) => inv[n] > 0 && logBase(n));
  if (goal.skill !== 'craft') return false;
  switch (goal.args && goal.args.name) {
    case 'crafting_table': return plankable(inv, 4);
    case 'stick': return plankable(inv, 2);
    case 'wooden_pickaxe': return plankable(inv, 3 + (invCount(inv, 'stick') >= 2 ? 0 : 2) + (tableHeld(c) ? 0 : 4));
    default: return false;
  }
}
const MVP_CHAIN = [
  // ⚠️ logs/planks NE dépendent PAS de hasTable seul : une table qui traîne (run précédent) ne veut
  // pas dire qu'on a du bois. Seuil planches bas (≥2) + monotone via S final / (W ∧ woodSafe).
  { name: 'logs',          met: (c) => anyLog(c.inv) >= 3 || anyPlanks(c.inv) >= 2 || S(c) || (W(c) && woodSafe(c)),
    skill: 'gatherLog',    args: { count: 3 } },
  { name: 'planks',        met: (c) => anyPlanks(c.inv) >= 2 || S(c) || (W(c) && woodSafe(c)),
    skill: 'craftPlanks',  args: { count: 3 } }, // 3×4 = 12 planks (couvre table 4 + sticks 2 + pioche bois 3)
  { name: 'crafting_table',met: (c) => tableHeld(c) || S(c),
    skill: 'craft',        args: { name: 'crafting_table', count: 1 } },
  { name: 'sticks',        met: (c) => invCount(c.inv, 'stick') >= 2 || S(c),
    skill: 'craft',        args: { name: 'stick', count: 1 } }, // 1×4 = 4 sticks (2 pioche bois + 2 pioche pierre)
  { name: 'wooden_pickaxe',met: (c) => W(c) || S(c),
    skill: 'craft',        args: { name: 'wooden_pickaxe', count: 1 } },
  { name: 'cobblestone',   met: (c) => invCount(c.inv, 'cobblestone') >= 3 || S(c),
    skill: 'gather',       args: { name: 'stone', count: 3 } },
  { name: 'stone_pickaxe', met: (c) => S(c),
    skill: 'craft',        args: { name: 'stone_pickaxe', count: 1 } },
];

// --- Chaîne FER « zéro → pioche fer » (étend la chaîne pierre : on a besoin d'une pioche pierre pour
// miner le minerai de fer, puis four+smelt). MONOTONE via W/S/F/I + cobble SCINDÉ (pick vs four) car
// le cobble est consommé en 2 fois (3 pour la pioche pierre, 8 pour le four) → 2 buts gatés chacun par
// son artefact aval, sinon ré-oscillation. Combustible smelt = bois (planches/bûches), pas de charbon.
const F = (c) => invCount(c.inv, 'furnace') >= 1 || !!c.furnaceNear;       // four obtenu (gardé en poche, posé/repris)
const I = (c) => invCount(c.inv, 'iron_pickaxe') >= 1;  // objectif final fer → tout l'amont est fait
const IRON_CHAIN = [
  // Raccourci pioche conditionné à woodSafe (table+sticks en poche) — cf. commentaire MVP_CHAIN
  // (boucle no_table:unknown_item quand la table est perdue ET les planks épuisées).
  // 16 bûches au PREMIER passage (22/12 : 12 avant ; le tronc entier coûte ~3 s par bûche, un 2e trajet
  // `plank_buffer` en coûte 60 à 120). Historique — 12 bûches au premier passage (Massii 21/10 : « fais comme un joueur normal ») : planches + table +
  // bâtons + pioches + buffer de descente (plank_buffer = 6 bûches) + combustible — tout le début de
  // partie en un trajet, au lieu de revenir couper 6 bûches de plus avant la descente. `met` inchangé
  // (≥ 5) : on n'y retourne pas pour autant.
  { name: 'logs',           met: (c) => anyLog(c.inv) >= 5 || anyPlanks(c.inv) >= 8 || I(c) || (W(c) && woodSafe(c)) || canStonePick(c) || toolWood(c, true),
    skill: 'gatherLog',     args: { count: 16 } },
  { name: 'planks',         met: (c) => anyPlanks(c.inv) >= 8 || I(c) || (W(c) && woodSafe(c)) || canStonePick(c) || toolWood(c),
    skill: 'craftPlanks',   args: { count: 6 } }, // ~24 planks : table 4 + sticks 4 + pioche bois 3 + combustible + marge
  { name: 'crafting_table', met: (c) => tableHeld(c) || I(c),
    skill: 'craft',         args: { name: 'crafting_table', count: 1 } },
  { name: 'sticks',         met: (c) => invCount(c.inv, 'stick') >= 2 || I(c),
    skill: 'craft',         args: { name: 'stick', count: 2 } }, // 2×4 = 8 sticks (3 pioches × 2, reste ≥2)
  // ÉPÉE DE BOIS (25/10, keepInventory OFF) : un bot réapparu nu se battait contre les zombies avec la
  // pioche — 4 combats sur 4 mortels. 2 planches + 1 bâton, juste après les bâtons ; sautée dès qu'une
  // épée est en poche ou que la matière manque (jamais bloquante). La pierre la remplace plus loin (t1_sword).
  // Une hache, même en bois, frappe aussi fort (23/12) : 4 s de moins au départ, elle vient d'être faite au premier arbre.
  { name: 'wood_sword',     met: (c) => hasSword(c.inv) || invCount(c.inv, 'wooden_sword') >= 1 || I(c)
                                         || hasAxe(c.inv) || invCount(c.inv, 'wooden_axe') >= 1
                                         || anyPlanks(c.inv) < 2 || invCount(c.inv, 'stick') < 1,
    skill: 'craft',         args: { name: 'wooden_sword', count: 1 } },
  // no_pickaxe churn-breaker : si cobble+sticks+table en poche → pioche pierre craftable direct, on
  // saute la pioche bois (et donc le bois de surface). Sinon comportement inchangé.
  { name: 'wooden_pickaxe', met: (c) => W(c) || I(c) || canStonePick(c) || pickCount(c) >= 1,
    skill: 'craft',         args: { name: 'wooden_pickaxe', count: 1 } },
  { name: 'cobble_pick',    met: (c) => invCount(c.inv, 'cobblestone') >= 3 || S(c) || I(c),
    skill: 'gather',        args: { name: 'stone', count: 3 } },
  { name: 'stone_pickaxe',  met: (c) => S(c) || I(c),
    skill: 'craft',         args: { name: 'stone_pickaxe', count: 1 } },
  { name: 'cobble_furnace', met: (c) => invCount(c.inv, 'cobblestone') >= 8 || F(c) || I(c),
    skill: 'gather',        args: { name: 'stone', count: 8 } },
  { name: 'furnace',        met: (c) => F(c) || I(c),
    skill: 'craft',         args: { name: 'furnace', count: 1 } },
  { name: 'iron_ore',       met: (c) => invCount(c.inv, 'raw_iron') >= 3 || invCount(c.inv, 'iron_ingot') >= 3 || I(c),
    skill: 'gather',        args: { name: ['iron_ore', 'deepslate_iron_ore'], count: 3 } }, // pioche pierre → raw_iron
  { name: 'iron_ingot',     met: (c) => invCount(c.inv, 'iron_ingot') >= 3 || I(c),
    skill: 'smeltIron',     args: { count: 3 } }, // four portable + combustible bois
  { name: 'iron_pickaxe',   met: (c) => I(c),
    skill: 'craft',         args: { name: 'iron_pickaxe', count: 1 } },
];

// --- Chaîne DIAMANT « zéro → ≥1 diamant ». Étend IRON_CHAIN (pioche fer requise pour drop diamant)
// puis ajoute 3 buts diamant : buffer cobble (anti-lave murage) → descente Y≤-45 (escalier 1×2
// diagonal) → branch mining à Y=-54. MONOTONIE via D : tous les buts amont héritent d'un `|| D(c)`
// pour ne pas redevenir "non satisfaits" quand le cobble/iron est consommé après obtention du diamant.
// CIBLE CONTINUE (Massii, live 26/07 : « il ne doivent pas s'arreter a seulement quelque diamant,
// ils doivent continuer a en prendre en continu »). Le predicat final valait `diamond >= 1` : le
// bot s'arretait au PREMIER diamant, objectif accompli.
// 3 PILES (Massii 24/10 : « après avoir tout donné, je veux que les bots s'entraînent à miner du
// diamant, beaucoup, comme si on leur donnait l'ordre d'en miner 3 stacks »). Défaut 192, surchargeable
// par l'objectif persisté (`world.objective.target`, cf. chainFor/diamondTargetOf).
const DIAMOND_TARGET = 192;
const D = (c) => invCount(c.inv, 'diamond') >= 1;           // gating AMONT : un diamant prouve que
                                                            // bois/outils/four sont derriere nous
function withFinal(goal, final) {
  return Object.assign({}, goal, { met: (c) => goal.met(c) || final(c) });
}
// Pioches capables de récolter le DIAMANT (fer ou mieux) en poche.
const DIAMOND_PICKS = ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'];
const diamondPickCount = (c) => DIAMOND_PICKS.reduce((s, n) => s + invCount(c.inv, n), 0);
// ⚠️ `withFinal(g, D)` NE S'APPLIQUE PAS aux buts d'OUTIL. Un diamant en poche prouve qu'on a su
// fabriquer une pioche — pas qu'on en a encore une : ça CASSE. Vécu live 26/07 (Massii : « 4 et 5
// il creuse sans pioche ») : le bot croyait son outillage complet, descendait, ne pouvait plus
// rien miner, et `caveHunt` sortait sur `no_pick` sans rien émettre — panne invisible.
// ⚠️ BIS (24/10, cible 192 = des heures au fond) : le raccourci amont `D` rendait aussi « faits » le
// minerai et les lingots de fer — une pioche fer cassée après le 1er diamant laissait `iron_pickaxe`
// seul non satisfait, craft impossible (no_iron) → stall, retry 90 s, stall… à vie. Le raccourci amont
// exige donc AUSSI une pioche fer+ en poche : sans elle la chaîne fer se rouvre (minerai → lingots →
// pioche). Les buts `dia_spare_*` ci-dessous évitent d'en arriver là (pioche de rechange).
// ⚠️ ARMURE DIAMANT (24/10 soir) : l'armure et la pioche diamant VIDENT la poche de ses diamants. Avec
// `D` seul, 0 diamant en poche rouvrait tout l'amont (bois de surface, four, minerai de fer) chez un
// mineur en pioche + armure diamant. Une pioche diamant ou une pièce diamant PORTÉE prouve l'amont autant
// qu'un diamant en poche.
const _diaProof = (c) => D(c) || invCount(c.inv, 'diamond_pickaxe') + invCount(c.inv, 'netherite_pickaxe') >= 1
  || diaWornCount(c.worn) >= 1;
const DI = (c) => _diaProof(c) && diamondPickCount(c) >= 1;
const _TOOL_GOALS = new Set(['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe']);
// PIOCHE EN DIAMANT (24/10 soir) — NethBot3, 18 💎 en poche, pioche fer cassée à y -53 : il repartait
// chercher du fer (`iron_ore not_found` ×21). Un joueur fait une pioche en diamant sur place (3 💎 +
// 2 bâtons) : 1561 coups au lieu de 250, plus rapide, et récolte tout ce que récolte le fer.
//  - sans pioche fer+ : dès 3 diamants, bâtons et table posable → pioche diamant, au lieu du fer ;
//  - avec une pioche fer valide : l'amélioration est rentable aussi, mais UNE fois (`c.diaPickUpgraded`,
//    mémo base) — on ne la rejoue pas à chaque casse tant qu'une pioche fer reste en poche.
// Les 3 diamants dépensés sont comptés à part (`diamond_progress.spent`) : l'objectif reste 192 EN POCHE.
const DIA_PICK_COST = 3;
// Quatre planches d'UNE essence, bûches comprises : le compte de index.withCraftingTable. Additionnées, deux de chêne et deux de bouleau passaient
// pour une table (25/12, siteE7/NethBot2 : `dia_pick` dû, 29 échecs `no_wood_for_table` en neuf minutes, trois remontées sans une bûche).
const tablePlaceable = (c) => tableHeld(c) || !!c.hasTable || planksPlan(c.inv, 4, { logReserve: 0 }).action !== 'impossible';
/** PUR — faut-il fabriquer une pioche en diamant maintenant ? */
function wantsDiamondPick(c) {
  if (!c || !c.inv) return false;
  if (invCount(c.inv, 'diamond_pickaxe') + invCount(c.inv, 'netherite_pickaxe') >= 1) return false;
  if (invCount(c.inv, 'diamond') < DIA_PICK_COST || invCount(c.inv, 'stick') < 2 || !tablePlaceable(c)) return false;
  if (invCount(c.inv, 'iron_pickaxe') < 1) return true;
  return !c.diaPickUpgraded;
}
// `here` : fait sur place, avec la poche ou l'arbre d'à côté. Jamais un retour en surface (index.woodTripWanted), jamais l'attente d'un bûcheron (lumberjack.isWoodGoal).
const DIA_PICK_GOAL = { name: 'dia_pick', here: true, met: (c) => !wantsDiamondPick(c),
  skill: 'craft', args: { name: 'diamond_pickaxe', count: 1 } };
/**
 * PUR — ne manque-t-il à la pioche en diamant que ses bâtons, et le bois en poche les donne-t-il ? (25/12) Exact comme le craft
 * (planks.sticksLeftIn) : dû à tort, il échoue `no_wood` et le but de bois suivant remonte en surface pour rien.
 */
function wantsPickSticks(c) {
  if (!c || !c.inv || invCount(c.inv, 'stick') >= 2 || sticksLeftIn(c.inv, tableHeld(c) || !!c.hasTable) < 1) return false;
  return wantsDiamondPick(Object.assign({}, c, { inv: Object.assign({}, c.inv, { stick: 2 }) }));
}
const DIA_PICK_STICKS_GOAL = { name: 'dia_pick_sticks', optional: true, here: true, met: (c) => !wantsPickSticks(c),
  skill: 'craft', args: { name: 'stick', count: 1 } };
// DU BOIS AVANT DE DESCENDRE (25/12). Carte 2, bot 1 : pioche en fer cassée à 23,7 min, 21 diamants, une planche ; deux minutes et demie de chasse
// au milieu des arbres, /home work, et du fond il est remonté au bois. `c.woodNear` (ctxExtra) : un arbre à quelques secondes de marche. Sans lui
// il descend : jamais une expédition.
/** PUR — sans pioche en diamant : pas de quoi faire une table (si aucune) et quatre bâtons, les siens et ceux de la rechange en fer. */
const pickWoodShort = (c) => invCount(c.inv, 'diamond_pickaxe') + invCount(c.inv, 'netherite_pickaxe') < 1 && !tableAndSticks(c.inv, tableHeld(c), 4);
const DIA_WOOD_GOAL = { name: 'dia_wood', optional: true, here: true, met: (c) => !c.woodNear || !pickWoodShort(c),
  need: (c) => Math.max(2, spare.logsShort(c)),             // le bouclier de rechange au même arbre : son compte met déjà la table et les bâtons de côté
  skill: 'gatherLog', args: { count: 2 } };
// ARMURE EN DIAMANT (Massii 24/10 soir : « qu'ils survivent le plus longtemps possible pour récupérer le
// plus de diamants possible ») — cf. diaArmor.js : plastron → jambières → casque → bottes, ordre strict,
// 3 diamants gardés pour la pioche, pièce usée refaite en diamant. `optional` : un échec (table, equip
// refusé en mouvement) met le but de côté 10 min, jamais un stall du minage.
// `c.pocketArmorGood` = pièces d'armure SAINES en poche (ctxExtra) ; absent → toute la poche.
function diamondArmorPlanOf(c) {
  if (!c || !c.inv) return null;
  return diamondArmorNext({ inv: c.inv, worn: c.worn, pocketGood: c.pocketArmorGood,
    pickCount: diamondPickCount(c), tableOk: tablePlaceable(c), cooldownSlots: c.armorCooldownSlots });
}
const DIA_ARMOR_GOAL = { name: 'dia_armor', optional: true, met: (c) => !diamondArmorPlanOf(c),
  skill: 'diaArmor', args: {} };
// ÉPÉE (Massii 24/10 : « NethBot3 a de la terre en main ») — cf. sword.js : diamant dès 2 diamants de
// marge après la réserve pioche, sinon fer, sinon pierre ; refaite quand elle casse ou s'use
// (`c.swordsGood` = épées SAINES, ctxExtra). `optional` + satisfaite quand rien n'est abordable : jamais
// un stall. Les diamants dépensés vont dans `diamond_progress.spent` (index.js, skill `sword`).
function swordPlanOf(c) {
  if (!c || !c.inv) return null;
  return swordPlan({ inv: c.inv, swordsGood: c.swordsGood, pickCount: diamondPickCount(c), tableOk: tablePlaceable(c), tableHeld: tableHeld(c) });
}
const SWORD_GOAL = { name: 'sword', optional: true, met: (c) => !swordPlanOf(c), skill: 'sword', args: {} };
// BOIS EN PHASE DIAMANT (24/10 : NethBot3 `logs not_found` ×28, coincé en surface). Le bois n'y sert qu'à
// un VRAI besoin : 2 bâtons + une table pour refaire une pioche. Si la poche le permet déjà (bâtons ou
// planches pour les faire, table en poche/posée ou planches pour la faire), le but est satisfait ; sinon
// il reste dû (pioche cassée sans bâtons = vrai besoin).
const _DIA_WOOD_GOALS = new Set(['logs', 'planks']);
function diaWoodEnough(c) {
  if (!c || !c.inv) return false;
  const sticks = invCount(c.inv, 'stick');
  // UNE seule essence compte (25/10) : minecraft-data n'a pas de recette « planches mélangées » —
  // 1 chêne + 1 bouleau passaient pour « 2 planches », bois sauté, puis `sticks` échouait en boucle.
  let planks = 0;
  for (const [k, v] of Object.entries(c.inv)) if (/_planks$/.test(k)) planks = Math.max(planks, Number(v) || 0);
  const planksForSticks = sticks >= 2 ? 0 : 2;
  // Table EN POCHE seulement (25/10, NethBot1 : 61 diamants, pioche cassée, `no_table:unknown_item`) :
  // une table POSÉE près du chantier (`c.hasTable`) ne suit pas le bot — au prochain craft elle est loin.
  // Celle que le planner a laissée debout, si : elle est reprise avant le premier but qui n'est pas un craft.
  const planksForTable = tableHeld(c) ? 0 : 4;
  return planks >= planksForSticks + planksForTable;
}
// LE BOIS D'APRÈS L'ARMURE (24/12) : `logs` redemandait seize bûches, la mesure du début de partie. site7/NethBot3, trois arbres et 68 s pour une table à
// refaire ; site6/NethBot1, quatre et 66 s. Table, bâtons de deux pioches et des torches, bouclier, un peu de feu s'il n'a pas de charbon : un arbre.
const DIA_STICKS = 8;
const DIA_FUEL_PLANKS = 6;           // neuf fontes : les fers de la pioche et un lot de viande
/** PUR — bûches à couper, l'armure de fer portée : ce qui manque, et une de marge. Sans pioche en pierre, `met` en veut cinq. */
function diaLogs(c) {
  const coal = invCount(c.inv, 'coal') + invCount(c.inv, 'charcoal');
  const need = (tableHeld(c) ? 0 : 4) + Math.ceil(Math.max(0, DIA_STICKS - invCount(c.inv, 'stick')) / 4) * 2
    + 6 * spare.missing(c) + (coal > 0 ? 0 : DIA_FUEL_PLANKS) + (pickCount(c) ? 0 : 3);
  return Math.max(1, Math.ceil((need - woodPlanks(c)) / 4) + 1, pickCount(c) ? 0 : 5 - anyLog(c.inv));
}
function diaWoodGoal(g) {
  // gaté par `_diaProof` : en début de partie (aucun diamant) la chaîne fer garde ses besoins de bois.
  const goal = Object.assign({}, g, { met: (c) => g.met(c) || DI(c) || (_diaProof(c) && diaWoodEnough(c)) });
  // Sans l'armure, le lot de la chaîne fer (16), sauf but déjà atteint : une bête qui l'a coupé ne le renvoie pas au bois (index.js, woodToFinish).
  return g.name === 'logs' ? Object.assign(goal, { need: (c) => (IA_WORN(c) ? diaLogs(c) : goal.met(c) ? 1 : g.args.count) }) : goal;
}
// LA PIOCHE EN FER, LÀ OÙ LE FER SE VOIT (24/12, siteD14) : armure finie à 5,1 / 5,5 / 5,7 min, pioche à 9,8 / 9,5 / 8,3. `iron_ore` cherchait
// ses trois fers au hasard (3,2 / 2,1 / 1,3 min), 41 minerais de montagne en vue ; pendant l'armure, les mêmes trois coûtent 25 s.
const PICK_IRON = 3;
/** PUR — fers qui manquent à la pioche en fer, four en route compris ; 0 avec une pioche fer ou mieux en poche. */
function pickIronShort(c) { return diamondPickCount(c) >= 1 ? 0 : Math.max(0, PICK_IRON - ironTotal(c)); }
const _PICK_IRON_GOALS = [
  { name: 'mountain_iron', met: (c) => pickIronShort(c) <= 0 || !S(c) || !c.mountainIron, skill: 'mountainIron', args: {} },
  { name: 'iron_cave',     met: (c) => pickIronShort(c) <= 0 || !S(c) || !c.ironCave, skill: 'caveIron', args: {} },
];
// Le fer en vue d'abord, `iron_ore` derrière quand rien ne se voit. Lui compte aussi brut et lingots ENSEMBLE : le chantier s'arrête à trois fers
// en tout, et un lingot resté de l'armure plus deux bruts relançaient la recherche au hasard pour un seul fer.
// De quoi la cuire : le charbon du fond, sinon des bûches (ingot_coal / ingot_fuel de l'armure, dont `ingotFuelOk` s'arrête une fois complète). 24/12,
// siteC10/NethBot1 : `no_fuel` huit fois avec cinq fers en poche, puis -43 sans pioche en fer, la dernière en pierre cassée, remonté pour du bois.
const _pickFuelOk = (c) => pickIronShort(c) > 0 || diamondPickCount(c) >= 1 || fuelUnits(c) >= PICK_IRON - invCount(c.inv, 'iron_ingot') - (Number(c.furnaceIron) || 0);
const _PICK_FUEL_GOALS = [
  { name: 'ingot_coal', optional: true, met: (c) => _pickFuelOk(c) || (c.y === undefined || c.y > 40), skill: 'gather', args: { name: ['coal_ore', 'deepslate_coal_ore'], count: 4 } },
  { name: 'ingot_fuel', met: _pickFuelOk, skill: 'gatherLog', args: { count: 4 } },
];
const _pickIronFirst = (g) => (g.name === 'iron_ore' ? [..._PICK_IRON_GOALS, withFinal(g, (c) => ironTotal(c) >= PICK_IRON)] : g.name === 'iron_ingot' ? [..._PICK_FUEL_GOALS, g] : [g]);
const CAVE_DIAMOND_BAND_Y = -16;   // au-dessous, on est dans la bande des grottes à diamant
// Assez bas pour chasser : la densité de diamant à -45 vaut 87 % de celle de -54. Sept marches d'escalier de plus, ou un refus, coûtent
// bien plus (24/12, siteD14/NethBot3 : `air_at_y_-50` au milieu d'une grotte à diamants, 3 min 36 à relancer la même descente).
const DEEP_ENOUGH_Y = -45;
/**
 * PUR — hauteur de la galerie de repli, quand il n'y a plus de grotte en vue. Assez bas mais plus de deux blocs au-dessus de `targetY`,
 * branchMine rendrait `wrong_depth` en boucle : elle se perce à la hauteur du bot. Sinon, `targetY`.
 */
function galleryY(y, targetY) {
  return Number.isFinite(y) && y > targetY + 2 && y <= DEEP_ENOUGH_Y ? Math.floor(y) : targetY;
}
/** Pierres à murer : celle des abysses vaut la claire. Ne compter que la claire faisait remonter de y -53 à y 0 (24/12 : 5 bots sur 12, 19 min). */
const wallStones = (c) => invCount(c.inv, 'cobblestone') + invCount(c.inv, 'cobbled_deepslate');
const _diamondChains = new Map();
/** Chaîne diamant pour une cible donnée (mémoïsée : la chaîne est un tableau stable par cible). */
function diamondChain(target) {
  const T = (Number.isFinite(Number(target)) && Number(target) >= 1) ? Math.floor(Number(target)) : DIAMOND_TARGET;
  if (_diamondChains.has(T)) return _diamondChains.get(T);
  const DT = (c) => invCount(c.inv, 'diamond') >= T;       // vraie fin de l'objectif
  const chain = [
    // Pioche diamant d'abord : avec 3 💎 en poche, le fer n'est plus un détour nécessaire.
    DIA_PICK_STICKS_GOAL,
    DIA_PICK_GOAL,
    // Puis l'armure diamant (dès qu'une pièce est abordable) : survivre = miner plus longtemps.
    DIA_ARMOR_GOAL,
    // Sous trois diamants, `logs` passe devant s'il est dû : plus de bûches, et la hache au premier arbre.
    Object.assign({}, DIA_WOOD_GOAL, { met: (c) => DT(c) || DIA_WOOD_GOAL.met(c)
      || (invCount(c.inv, 'diamond') < DIA_PICK_COST && !chain.find((g) => g.name === 'logs').met(c)) }),
    // Buts d'OUTIL : satisfaits aussi par une pioche diamant RÉELLEMENT en poche (sinon un bot à pioche
    // diamant seule re-crafterait pioche bois → pierre → fer).
    ...IRON_CHAIN.flatMap(_pickIronFirst).map((g) => (_TOOL_GOALS.has(g.name)
      ? Object.assign({}, g, { met: (c) => g.met(c) || invCount(c.inv, 'diamond_pickaxe') + invCount(c.inv, 'netherite_pickaxe') >= 1 })
      : (_DIA_WOOD_GOALS.has(g.name) ? diaWoodGoal(g) : withFinal(g, DI)))),
    // ÉPÉE (24/10) : une fois l'outillage assuré (pioche d'abord : sans elle on ne mine rien), l'arme —
    // diamant si la marge le permet. On ne se bat plus au poing (ou à la terre) au fond de la mine.
    SWORD_GOAL,
    // PIOCHE DE RECHANGE (24/10) : des heures à -54, une pioche fer dure ~250 blocs. On n'y consacre que
    // ce qui est DÉJÀ en poche (fer brut / lingots ramassés en route, bâtons, bois) : buts SAUTABLES
    // (`optional` : un échec les met de côté 10 min, cf. index.js), jamais une remontée.
    { name: 'dia_spare_sticks', optional: true,
      met: (c) => DT(c) || diamondPickCount(c) >= 2 || invCount(c.inv, 'stick') >= 2
        || sticksLeftIn(c.inv, tableHeld(c) || !!c.hasTable) < 1
        || (invCount(c.inv, 'iron_ingot') + invCount(c.inv, 'raw_iron')) < 3,
      skill: 'craft', args: { name: 'stick', count: 1 } },
    { name: 'dia_spare_smelt', optional: true,
      // Au fond, ce qui manque aux trois lingots suffit (25/12) : le bouclier refait en a pris un, la pioche n'attend pas trois fers bruts de plus.
      met: (c) => { const left = 3 - invCount(c.inv, 'iron_ingot'), lot = c.y < 50 ? left : 3;
        return DT(c) || diamondPickCount(c) >= 2 || left <= 0 || invCount(c.inv, 'raw_iron') < lot || !F(c) || fuelUnits(c) < lot; },
      skill: 'smeltIron', args: { count: 3 } },
    { name: 'dia_spare_pick', optional: true,
      met: (c) => DT(c) || diamondPickCount(c) >= 2 || invCount(c.inv, 'iron_ingot') < 3
        || invCount(c.inv, 'stick') < 2 || !tablePlaceable(c),
      skill: 'craft', args: { name: 'iron_pickaxe', count: 1 } },
    // 16 cobble = ~stack/2 : assez pour murer 2-3 nappes de lave + bridging. Monotone via DT.
    { name: 'cobble_buffer', met: (c) => wallStones(c) >= 16 || DT(c),
      skill: 'gather',       args: { name: 'stone', count: 16 } },
    // Y cible -54 : juste au-dessus de la nappe de lave (Y=-55→-63, cf. spec). Une descente lancée va jusque-là ;
    // refusée plus bas que DEEP_ENOUGH_Y, elle n'est pas relancée, la chasse commence.
    // GROTTES D'ABORD (Massii 24/10 : « pourquoi creuser des galeries au lieu d'aller dans les grottes ») :
    // déjà dans la bande des diamants (≤ -16) avec un diamant EXPOSÉ connu à ≤ 64 blocs (`c.caveDiamondNear`,
    // ctxExtra) → pas d'escalier, la grotte d'abord. Sans lui, chaque diamant de grotte au-dessus de -52
    // relançait un escalier jusqu'à -54 (19 relances en 106 min, NethBot1, sessions 582-584).
    { name: 'descend_y54',   met: (c) => (c.y !== undefined && c.y <= DEEP_ENOUGH_Y) || DT(c)
        || (!!c.caveDiamondNear && c.y !== undefined && c.y <= CAVE_DIAMOND_BAND_Y),
      skill: 'descendDiagonal', args: { targetY: -54 } },
    // CAVE-FIRST (Massii, live 26/07 : « les diamants il les allait chercher dans les cave = pas de
    // tunnel où ils creusent en continu, l'unique moment où ils creusent c'est quand ils passent
    // d'une cave a l'autre » + « cave first mais jamais celle inondée c'est important »).
    // `caveHunt` ne cible que des minerais MAPPÉS, EXPOSÉS et SECS ; quand il n'en reste plus, le
    // dispatch enchaîne un tunnel COURT (le trajet vers la grotte suivante), jamais un strip.
    { name: 'diamond_caves', met: (c) => DT(c),
      skill: 'caveHunt',     args: { material: 'diamond', count: 8, targetY: -54 } },
  ];
  // LE BOUCLIER DE RECHANGE (25/12, spareShield.js). Cette chaîne n'avait aucun but pour lui : cassé, il ne se refaisait jamais. Autour de la pioche en
  // fer, pour une seule pose de table. `optional` : jamais un blocage ; `here` : ni bûcheron, ni remontée, sauf dia_shield_trip (index.shieldTripNow).
  const shieldGoal = (name, met, skill, args, need) => Object.assign({ name, optional: true, here: true, met: (c) => DT(c) || met(c), skill, args }, need && { need });
  const shieldLogs = (c) => Math.max(1, spare.logsShort(c));
  const named = (name) => chain.find((g) => g.name === name);
  const pick = named('iron_pickaxe'), lot = named('dia_spare_smelt');
  chain.splice(chain.indexOf(pick), 1,
    shieldGoal('dia_shield_wood', (c) => !c.woodNear || spare.logsShort(c) < 1, 'gatherLog', { count: 2 }, shieldLogs),
    shieldGoal('dia_shield_trip', (c) => !c.shieldTrip, 'gatherLog', { count: 2 }, shieldLogs),
    pick,
    // Un four pour un seul fer : pas quand la pioche de rechange va en cuire un lot, sauf s'il n'a plus un bouclier.
    shieldGoal('dia_shield_smelt', (c) => !spare.smeltDue(c) || (spare.missing(c) < spare.WANT && !lot.met(c)), 'smeltIron', { count: 1 }),
    shieldGoal('dia_spare_shield', (c) => !spare.craftDue(c), 'craft', { name: 'shield', count: 1, _stay: true }));
  // Son fer cuit avec les trois d'une pioche : la première fois, si un quatrième four le prend sans une seconde de plus ; au fond, si son bois est là.
  const lotOf = (extra) => (c) => (spare.missing(c) > 0 && invCount(c.inv, 'iron_ingot') + invCount(c.inv, 'raw_iron') >= 4 && extra(c) ? 4 : 3);
  named('iron_ingot').need = lotOf((c) => invCount(c.inv, 'furnace') >= 4);
  lot.need = lotOf((c) => spare.woodFor(c, 1, true));
  _diamondChains.set(T, chain);
  return chain;
}
const DIAMOND_CHAIN = diamondChain(DIAMOND_TARGET);
/** PUR — cible diamant d'un objectif persisté ({type:'diamond', target?}) ; défaut DIAMOND_TARGET. */
function diamondTargetOf(objective) {
  const t = objective && Number(objective.target);
  return (Number.isFinite(t) && t >= 1) ? Math.floor(t) : DIAMOND_TARGET;
}

// --- Chaînes ARMURE (run nether 2026-07-13) : T1 = armure FER complète auto-craftée (24 lingots),
// T2 = armure DIAMANT complète (24💎). RÈGLE ABSOLUE du run : ZÉRO /give — tout est miné/fondu/crafté.
// c.worn = pièces PORTÉES (slots 5-8, hors bot.inventory.items()) injecté par ctxExtra (index.js).
const ARMOR_SLOT_SUFFIXES = ['helmet', 'chestplate', 'leggings', 'boots'];
const ARMOR_UNITS = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }; // lingots OU diamants
const ARMOR_MAT_RANK = { leather: 1, golden: 2, chainmail: 2, iron: 3, diamond: 4, netherite: 5 };
const _matRank = (name) => ARMOR_MAT_RANK[String(name).split('_')[0]] || 0;

/** Unités (lingots/diamants) encore à crafter pour couvrir les 4 slots au rang minRank —
 *  une pièce en POCHE ou PORTÉE de rang ≥ minRank couvre son slot (monotone : jamais négatif). */
function armorNeed(c, minRank) {
  const have = Object.keys(c.inv || {}).filter((n) => (c.inv[n] || 0) > 0)
    .concat(Array.from(c.worn || []));
  let need = 0;
  for (const slot of ARMOR_SLOT_SUFFIXES) if (!_slotIn(have, slot, minRank)) need += ARMOR_UNITS[slot];
  return need;
}
const _slotIn = (have, slot, minRank) => have.some((n) => String(n).endsWith('_' + slot) && _matRank(n) >= minRank);

/** Les 4 slots sont-ils PORTÉS au rang ≥ minRank ? (l'équipement final — la poche ne suffit pas) */
function armorWornOk(c, minRank) {
  const worn = Array.from(c.worn || []);
  return ARMOR_SLOT_SUFFIXES.every((slot) =>
    worn.some((n) => String(n).endsWith('_' + slot) && _matRank(n) >= minRank));
}

// T1 — armure FER : chaîne fer complète (pioche fer = pouvoir miner vite + survie), puis fer
// d'armure au besoin RESTANT réel (armorNeed recalcule sur les pièces manquantes), puis craft
// pièce-par-pièce (skill ensureArmor : fond le brut + craft la moins chère + équipe — 1 pièce/appel,
// le planner re-boucle), puis ÉQUIPEMENT vérifié (porter ≠ avoir en poche).
const IA = (c) => armorNeed(c, 3) === 0;          // 4 slots couverts fer-ou-mieux (poche ou porté)
const IA_WORN = (c) => armorWornOk(c, 3);         // 4 slots PORTÉS fer-ou-mieux (DoD T1)
// Fer TOTAL encore requis : le besoin d'armure RESTANT. La pioche en fer n'y est plus (24/12) : trois fers de plus à chercher,
// 35 à 77 s de colline ou de grotte alors que la poche payait tout le reste (carteD18/NethBot3, dixv10/NethBot3) ; le surplus la paie.
// `c.furnaceIron` (22/12) : fer DANS le four laissé à cuire à portée (ctxExtra) — il est à nous, on ne le re-mine pas.
const ironTotal = (c) => invCount(c.inv, 'iron_ingot') + invCount(c.inv, 'raw_iron') + (Number(c.furnaceIron) || 0);
const ironOK = (c) => ironTotal(c) >= armorNeed(c, 3);
/** PUR — fer utile, poche non déduite : l'armure qui manque et le lingot du bouclier. Complet : 0. */
function ironWanted(c) {
  const n = armorNeed(c, 3);
  return n > 0 && !hasShield(c) ? n + 1 : n;
}
// Préfixe bois/pierre/four d'IRON_CHAIN — SANS ses buts fer (gather de surface). Vécu run nether
// (24 sessions mortes en death_loop) : le fer de SURFACE est introuvable (anneaux explore 240
// stériles) → roaming → noyades + mobs → morts en boucle. Le fer vient du BRANCH-MINING à Y16
// (strate fer classique, sous terre = à l'abri des mobs de nuit), comme le mode resource (#42).
// Buffer bâtons ×4 lots (16 sticks ≈ 8 pioches pierre de rechange) : le churn bois↔profondeur
// (vécu live : chaque casse d'outil → remontée → zone déforestée → roaming mortel) est le frein #1.
const _IRON_PREFIX = IRON_CHAIN.slice(0, IRON_CHAIN.findIndex((g) => g.name === 'iron_ore'))
  .map((g) => (g.name === 'sticks' ? Object.assign({}, g, { args: { name: 'stick', count: 4 } }) : g))
  // `need` (23/12) : combien de bûches, poche comptée (index.js logsWanted) ; `args.count` reste le lot de repli.
  .map((g) => (g.name === 'logs' ? Object.assign({}, g, { need: (c) => logsToCut(c) }) : g));
// Pré-stock pioches (fix n°3 mur de l'eau) : 3 pioches pierre AVANT de descendre — une casse ne
// force plus l'arrêt du minage (vécu homedeath cycle 6 : la pioche cassait pendant la descente PUIS
// re-cassait en minant, avant les ~27 fer d'iron_deep → smelt:0). Exigé EN SURFACE seulement
// (y>30) : sous terre, 1 pioche suffit (exiger 3 avec 0 stick forcerait une remontée bois avec 2
// pioches valides en poche = le churn qu'on tue). Les remontées bois re-stockent au passage (y>30).
const stonePicks = (c) => invCount(c.inv, 'stone_pickaxe');
// Pioches « pierre ou mieux » en poche (la rechange d'avant-descente, cf. spare_pick).
const pickCount = (c) => ['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']
  .reduce((s, n) => s + invCount(c.inv, n), 0);
const SPARE_STICKS = 4;
const picksOK = (c) => stonePicks(c) >= 3 || invCount(c.inv, 'iron_pickaxe') >= 1 ||
  (c.y !== undefined && c.y <= 30 && stonePicks(c) >= 1);
// Combustible de fonte disponible, en « items fondables » (coal/charcoal = 8, planches/bûches = 1.5),
// vs lingots ENCORE à fondre pour l'armure (besoin restant - lingots déjà prêts). Fix n°4 water-wall.
const fuelUnits = (c) => (invCount(c.inv, 'coal') + invCount(c.inv, 'charcoal')) * 8 +
  (anyPlanks(c.inv) + anyLog(c.inv) * 4) * 1.5;      // une bûche est convertie en 4 planches avant de brûler
const smeltNeed = (c) => Math.max(0, armorNeed(c, 3) - invCount(c.inv, 'iron_ingot'));
/**
 * PUR — bois encore nécessaire d'ici l'armure de fer, en planches : table, hache et pioche de bois, bâtons, bouclier, fonte
 * du fer qui manque (charbon et four en cours déduits). Nu : 40 planches. Un joueur compte une fois et coupe une fois.
 */
function woodNeed(c) {
  const inv = (c && c.inv) || {};
  const tooled = pickCount(c) >= 1;                    // pioche en pierre ou mieux : les outils de bois sont derrière nous
  const has = (re) => tooled || Object.keys(inv).some((n) => inv[n] > 0 && re.test(n));
  const sticks = Math.max(0, (tooled ? SPARE_STICKS : 16) - invCount(inv, 'stick'));
  const melt = smeltNeed(c) - (Number(c.furnaceIron) || 0) - (invCount(inv, 'coal') + invCount(inv, 'charcoal')) * 8;
  return (tableHeld(c) ? 0 : 4) + (has(/_pickaxe$/) ? 0 : 3) + (has(/_axe$/) ? 0 : 3)
    + Math.ceil(sticks / 4) * 2 + (hasShield(c) ? 0 : 6) + Math.ceil(Math.max(0, melt) / 1.5);
}
const woodPlanks = (c) => anyPlanks(c.inv) + anyLog(c.inv) * 4;
/** PUR — bûches à couper maintenant : ce qui manque au besoin, et une de marge (un pont, un trou bouché). */
const logsToCut = (c) => Math.max(1, Math.ceil((woodNeed(c) - woodPlanks(c)) / 4) + 1);
/** Coût (lingots) de la pièce de fer la moins chère qui manque encore ; 0 = armure couverte. */
function nextArmorCost(c) {
  const have = Object.keys(c.inv || {}).filter((n) => c.inv[n] > 0).concat(Array.from(c.worn || []));
  const costs = ARMOR_SLOT_SUFFIXES
    .filter((slot) => !_slotIn(have, slot, 3)).map((slot) => ARMOR_UNITS[slot]);
  return costs.length ? Math.min(...costs) : 0;
}
// LE BOIS SUFFIT (22/12, le propriétaire : « ils peuvent aussi utiliser le bois dans les fours ») : planches et
// bûches en poche couvrent la PROCHAINE pièce → on forge tout de suite, sans aller chercher du charbon. La
// grosse réserve (FUEL_RESERVE) reste exigée d'un bot qui n'a que quelques charbons.
const nextPieceFuelOk = (c) => {
  const need = nextArmorCost(c) - invCount(c.inv, 'iron_ingot');
  if (need <= 0) return true;                                  // assez de lingots : rien à fondre pour elle
  const cooking = Number(c.furnaceIron) || 0;
  if (cooking >= need) return true;                            // elle cuit déjà
  return invCount(c.inv, 'raw_iron') >= need && (anyPlanks(c.inv) + anyLog(c.inv) * 4) * 1.5 >= need;
};
// But `iron_ingot` (4 lingots pour la pioche fer) : le combustible en poche couvre-t-il ce qui reste à
// fondre ? Vrai aussi quand il n'y a plus rien à fondre (lingots là, pioche fer là, armure complète, ou
// pas de fer brut — la fonte n'a alors rien à brûler). Cf. ingot_coal/ingot_fuel.
const ingotFuelOk = (c) => {
  if (invCount(c.inv, 'iron_pickaxe') >= 1 || IA(c)) return true;
  // Le fer déjà au four n'en demande plus (huit détours au charbon sur 273 bots, 30 à 131 s, 8 à 17 fers cuisant à côté).
  const left = Math.min(invCount(c.inv, 'raw_iron'), Math.max(0, 4 - invCount(c.inv, 'iron_ingot') - (Number(c.furnaceIron) || 0)));
  return left === 0 || fuelUnits(c) >= left;
};
// ⚠️ UNE VRAIE RÉSERVE, PAS LE STRICT NÉCESSAIRE (Massii, 28/07) : « ils doivent aller chercher
// BEAUCOUP de bois en surface, ou sinon récupérer BEAUCOUP de charbon, mais jamais se limiter à
// quelques morceaux — je veux une vraie réserve pour quand ils en ont besoin. »
// Mesure qui lui donne raison sur world_mn11 : 286 minerais bruts pour 4 lingots (1,4 % de
// conversion). `armor_fuel` était satisfait dès que `fuelUnits >= smeltNeed`, c'est-à-dire le
// besoin EXACT de l'instant, et n'allait chercher que 4 bûches. À la fonte suivante il repartait
// en surface : le churn bois↔profondeur à l'état pur — le frein n°1 du projet depuis des jours.
// 48 unités ≈ 6 charbons ≈ 32 bûches : de quoi enchaîner sans remonter.
const FUEL_RESERVE = 48;
// Charbon : 3 était dérisoire (1 charbon = 8 fontes, mais il faut aussi les torches). 16 charbons
// couvrent une armure complète, les outils et l'éclairage d'un tunnel entier.
const COAL_RESERVE = 16;
// LIT (20/10) : 17 morts sur 37 tombaient < 30 s après la réapparition, de nuit, au spawn du monde
// campé. Un lit posé à la base DÉPLACE la réapparition (les bots sont non-op : pas de /spawnpoint) et
// fait passer la nuit à dormir. Après les outils pierre + épée, AVANT la descente au fer (c'est la 1re
// nuit qui tue). SATISFIABLE-OU-SAUTABLE (bed.bedGoalMet) : aucun mouton connu → sauté, réessai plus
// tard. Pas de `withFinal(IA)` : une armure complète n'empêche pas de vouloir réapparaître chez soi.
// ctx : bedPlaced / bedRetryLater / sheepNear viennent de ctxExtra (index.js), planksOk se calcule ici.
const BED = require('./bed');
const BED_GOAL = {
  name: 'bed',
  // Le mouton, seulement armure complète (23/12) : 26 parties, 37,5 min de recherche pour 4 lits posés, et /home ou /back
  // ramènent un mort chez lui en 6 s. Laine ou lit déjà en poche : trois secondes, on le fait.
  // ET APRÈS L'AIDE (24/12, `mateWaits`) : 8 parties sur 8, 2 à 74 s de moutons pendant qu'un équipier attendait son fer.
  met: (c) => !!(c && c.mateWaits) || BED.bedGoalMet(Object.assign({}, c, { planksOk: plankable((c && c.inv) || {}, BED.BED_PLANKS), sheepNear: !!(c && c.sheepNear) && IA(c) })),
  skill: 'ensureBed',
};
// LE FER D'ABORD (23/12) : 24 départs, 36 à 42 s d'escalier vers le bas pour 30 pierres avant de partir, puis 10 à 30 blocs à
// remonter vers un fer déjà en vue, et 32 à 330 pierres en poche à la fin. Dès la pioche en pierre, une grappe connue : de quoi se
// hisser ou se murer (8 blocs), et on y va. Le four se taille là-bas, quand il y a de quoi faire une pièce ; deux si la pierre y est
// (8 fers : 40 s au lieu de 80). Rechange et réserve anti-lave attendent qu'il n'y ait plus rien en vue : l'escalier du fond les donne.
const ironSeen = (c) => !!(c.mountainIron || c.ironCave);
const CLIMB_BLOCKS = 8;
const FIRST_IRON = 4;
const FURNACE_COBBLE = 8;
const fillers = (c) => posableCount(c.inv) - anyPlanks(c.inv);          // le bois ne sert pas à grimper
const pieceIron = (c) => invCount(c.inv, 'raw_iron') >= FIRST_IRON;
const noOven = (c) => !F(c) && !I(c);                                  // début de partie, ou tout perdu
const goForIron = (c) => ironSeen(c) && noOven(c) && pickCount(c) >= 1 && invCount(c.inv, 'raw_iron') + invCount(c.inv, 'iron_ingot') < FIRST_IRON;
const stonesFor = (c) => (goForIron(c) ? CLIMB_BLOCKS - fillers(c) : FURNACE_COBBLE * (pieceIron(c) ? 2 : 1) - (ironSeen(c) ? invCount(c.inv, 'cobblestone') : 0));
const T1_SWORD = { name: 't1_sword', met: (c) => hasSword(c.inv) || invCount(c.inv, 'cobblestone') < 2 || invCount(c.inv, 'stick') < 1 || IA(c),
  skill: 'craft', args: { name: 'stone_sword', count: 1 } };
const _START = {
  cobble_furnace: (g) => [T1_SWORD,                                    // la table de la pioche est encore debout
    Object.assign({}, g, { need: (c) => Math.max(1, stonesFor(c)),
      met: (c) => (goForIron(c) ? stonesFor(c) <= 0 : g.met(c) && !(ironSeen(c) && noOven(c) && stonesFor(c) > 0)) }),
    { name: 'mountain_iron', met: (c) => ironOK(c) || !c.mountainIron || !goForIron(c), skill: 'mountainIron', args: {} },
    { name: 'iron_cave',     met: (c) => ironOK(c) || !c.ironCave || !goForIron(c), skill: 'caveIron', args: {} }],
  furnace: (g) => [Object.assign({}, g, { need: (c) => (pieceIron(c) && invCount(c.inv, 'cobblestone') >= 2 * FURNACE_COBBLE ? 2 : 1) })],
};
const IRON_ARMOR_CHAIN = [
  ..._IRON_PREFIX.flatMap((g) => (_START[g.name] ? _START[g.name](g) : [g])).map((g) => withFinal(g, IA)),
  { name: 'cobble_spare', met: (c) => invCount(c.inv, 'cobblestone') >= 6 || picksOK(c) || (ironSeen(c) && pickCount(c) >= 1) || ironOK(c) || IA(c),
    skill: 'gather',      args: { name: 'stone', count: 6 } },
  { name: 'spare_picks',  met: (c) => picksOK(c) || (ironSeen(c) && pickCount(c) >= 1) || ironOK(c) || IA(c),
    skill: 'craft',       args: { name: 'stone_pickaxe', count: 1 } },
  // NB : PAS de but food_stock BLOQUANT (vécu live : zone vidée de ses proies par les runs
  // précédents → no_prey ×16 → stall à vie en surface). La chasse est un HOOK best-effort borné
  // avant descendDiagonal (index.js) ; sous terre, une famine coûte une mort keepInventory
  // (respawn faim pleine, inventaire intact) — un stall coûte TOUT le run.
  // Réserve cobble pour murer la lave en branch-mine (le four a consommé les 8 du kit).
  { name: 'cobble_lava',  met: (c) => invCount(c.inv, 'cobblestone') >= 12 || ironSeen(c) || ironOK(c) || IA(c),
    skill: 'gather',      args: { name: 'stone', count: 12 } },
  // Cycle 2 water-wall — BUFFER PLANCHES pré-descente (churn bois↔profondeur, frein #1) : table
  // perdue SOUS TERRE avec 0 planche/0 bûche → no_table:unknown_item ×∞ → but logs sous terre →
  // not_found → roaming mortel (vécu live NethBot1). Le but `planks` du préfixe est court-circuité
  // par I(c)/canStonePick dès qu'une pioche existe → on exige un buffer EN SURFACE (y>30) seulement.
  // STOCK GÉNÉREUX (pattern AltoClef, 16/07) : 8 équiv = un aller-retour bois PAR descente = LE
  // churn n°1 (2 jours de stagnation). 24 équiv (6 bûches, 1 expédition woodExpeditionCount) ≈ 3
  // descentes sans remontée. ironOK : le fer est déjà là → on ne bloque pas la fonte.
  // ⚠️ SATISFIABLE-OU-SAUTABLE QUAND LE BOIS EST PROUVÉ ABSENT (deadlock world_mn12, 28/07) : un
  // ouvrier à 3/4 armure remonté en surface d'une zone SANS BOIS et à court de fer restait coincé
  // ICI (gatherLog → not_found en boucle) et ne DESCENDAIT jamais miner le fer du plastron — ce but
  // est AVANT descend_y16. Œuf-et-poule : le buffer exige du bois (indispo) OU du fer (qui exige de
  // descendre, ce que le buffer interdit). `c.noWood` (bois prouvé rare dans la zone, cf. ctxExtra
  // → _zoneLogsNotFound) le rend NON BLOQUANT — même nature que t1_sword/t1_axe/shield. Sous terre
  // (y≤30) le buffer reste satisfait de toute façon ; en surface avec du bois dispo, il bloque encore.
  // LE BESOIN RÉEL (23/12) : 24 planches forfaitaires renvoyaient au bois un bot qui en avait 20 et rien d'autre à faire que
  // son bouclier et sa fonte (8 sorties de 62 s sur quatre parties). On ne repart que s'il manque au moins deux bûches.
  { name: 'plank_buffer', met: (c) => (c.y !== undefined && c.y <= 30) ||
      woodPlanks(c) >= Math.min(24, Math.max(4, woodNeed(c) - 8)) || ironOK(c) || IA(c) || !!c.noWood,
    skill: 'gatherLog',   need: logsToCut, args: { count: 6 } },
  // ARME (analyse jeu humain 26/07) : la chaîne T1 n'en contenait AUCUNE — le bot menait ses
  // combats au POING (1 dégât, contre 5 pour une épée pierre) en difficulté hard. 2 cobble +
  // 1 bâton, c'est le meilleur rapport survie/coût du début de partie. `met` est
  // SATISFIABLE-OU-SAUTABLE (matière absente ⇒ considéré atteint) : jamais bloquant, et il se
  // déclenche seul dès que le cobble et les bâtons sont là.
  T1_SWORD,
  // HACHE (analyse jeu humain 26/07) : `logs` est le but le plus sollicité du run (2001 tentatives).
  // À la main une bûche prend ~3 s, à la hache pierre ~0,75 s — ×4 sur le poste n°1 du bot, pour
  // 3 cobble + 2 bâtons. Même patron non bloquant que l'épée.
  { name: 't1_axe',       met: (c) => hasAxe(c.inv) || invCount(c.inv, 'cobblestone') < 3
                                       || invCount(c.inv, 'stick') < 2 || IA(c),
    skill: 'craft',       args: { name: 'stone_axe', count: 1 } },
  BED_GOAL,
  // On ne descend pas les mains vides : sous terre, 8 blocs posables = un abri ou un couvert.
  // Cobble/stone d'abord (omniprésents en profondeur ET en surface rocheuse), terre ensuite
  // (drop sans outil). Re-vérifié à chaque tour du planner → le stock se recomplète tout seul
  // quand la fonte a brûlé les planches.
  { name: 'block_buffer', met: (c) => posableCount(c.inv) >= 8 || IA(c),
    skill: 'gather',      args: { name: ['cobblestone', 'stone', 'dirt', 'grass_block', 'gravel'], count: 8 } },
  // FER EN GROTTE (Massii 20/10 : « plus vite vers l'armure de fer, sans tricher, comme un humain »).
  // Un joueur ne strip-mine pas pour son premier fer : il va dans les grottes/ravins où il se VOIT
  // sur les parois. `c.ironCave` = la grappe de fer EXPOSÉ et SEC la plus rentable de la mémoire
  // partagée (caveIron.pickIronCave, calculée par ctxExtra). SATISFIABLE-OU-SAUTABLE : sans grappe
  // valable (aucune, trop loin, claimée, ratée < 30 min, noyée) le but est atteint d'office et la
  // chaîne retombe sur le branch-mine à Y16 juste en dessous — jamais de blocage.
  // RECHANGE AVANT DE DESCENDRE (Massii 21/10, NethBot2 : `iron_deep` 37 min dont 6 `no_pickaxe`). Une
  // pioche pierre fait 131 coups : en branch-mine elle casse toutes les 2-3 min. `spare_picks` n'en
  // exige qu'UNE sous terre (y ≤ 30, pour ne pas forcer de remontée bois) → à chaque casse, branchMine
  // s'arrêtait et la pioche était refaite par un timer, à côté. Un joueur descend avec une pioche de
  // rechange ET de quoi en refaire une en bas (4 bâtons ; le cobble, il le mine en route). Les deux
  // buts sont SATISFIABLES-OU-SAUTABLES : sans matière ils sont atteints d'office, jamais bloquants.
  { name: 'spare_sticks', met: (c) => ironOK(c) || IA(c) || invCount(c.inv, 'stick') >= SPARE_STICKS
                                       || (anyPlanks(c.inv) < 2 && anyLog(c.inv) < 1),
    skill: 'craft',       args: { name: 'stick', count: 1 } },
  { name: 'spare_pick',   met: (c) => ironOK(c) || IA(c) || pickCount(c) >= 2
                                       || invCount(c.inv, 'cobblestone') < 3 || invCount(c.inv, 'stick') < 2,
    skill: 'craft',       args: { name: 'stone_pickaxe', count: 1 } },
  // BOUCLIER AVANT DE QUITTER LA BASE (25/10, run Hard keepInventory OFF : squelettes = tueur n°2). Le but
  // `shield` de la chaîne vient APRÈS la pioche fer : un bot qui a déjà 1 lingot + 6 planches de la même
  // essence partait quand même en grotte/descente bouclier en poche… sans bouclier. Même prédicat que
  // `shield` (SATISFIABLE-OU-SAUTABLE : sans lingot ou sans planches, atteint d'office — jamais bloquant) ;
  // la skill craft l'enfile en main secondaire (runSkill, branche craft).
  { name: 'shield_early', met: (c) => hasShield(c) || invCount(c.inv, 'iron_ingot') < 1 || !plankable(c.inv, 6) || IA(c),
    skill: 'craft',       args: { name: 'shield', count: 1 } },
  // FER DES MONTAGNES (25/10). Anti-xray serveur `max-block-height: 64` : au-dessus de 64 le fer n'est pas
  // masqué — à flanc de colline, le bot le VOIT à travers la roche (mountainIron.js). Il creuse jusqu'à lui
  // de jour, sans descente ni grotte. `c.mountainIron` = la grappe visée (ctxExtra, cache 30 s) ; absente
  // (rien en vue, nuit d'un bot nu, sous terre, blessé, pas de pioche pierre) → but atteint d'office.
  { name: 'mountain_iron', met: (c) => ironOK(c) || IA(c) || !c.mountainIron,
    skill: 'mountainIron', args: {} },
  { name: 'iron_cave',    met: (c) => ironOK(c) || IA(c) || !c.ironCave,
    skill: 'caveIron',    args: {} },
  { name: 'descend_y16',  met: (c) => (c.y !== undefined && c.y <= 18) || ironOK(c) || IA(c),
    skill: 'descendDiagonal', args: { targetY: 16 } },
  // serpentine:true (fix n°2 water-wall) : le mode serpentin TOURNE au contact de l'eau (+ scelle
  // le front) au lieu du couloir droit qui longeait la nappe → c'est le profil anti-eau prouvé du
  // pipeline diamant (resource). Rétro-compat : IRON_CHAIN (objectif pioche) reste en couloir.
  // allowDeeper (cycle 2) : un bot ramené SOUS la fenêtre [10,18] (water_rescue → /home safe à y=4)
  // bouclait wrong_depth à vie — le serpentin mine au niveau courant, on l'admet jusqu'à y=-59.
  // lawn (22/10, lawnMine.js) : les virages du serpentin tracent des galeries PARALLÈLES espacées de 3
  // (le serpentin au hasard se recroisait : 8 fers en 29 min mesurés) ; reprise au front mémorisé.
  { name: 'iron_deep',    met: (c) => ironOK(c) || IA(c),
    skill: 'branchMine',  args: { targetY: 16, mainLength: 48, branchSpacing: 3, branchLength: 8, serpentine: true, allowDeeper: true, lawn: true } },
  // 4 lingots, pas 3 : la pioche en consomme exactement 3 → il ne restait JAMAIS de quoi forger
  // un bouclier. Le 4e lingot est l'investissement de survie le moins cher du jeu (preuve live
  // 25/07 : les squelettes sont le tueur n°1 des bots nus).
  // COMBUSTIBLE DE LA FONTE (world_oct23 24/10, NethBot1 : `iron_ingot no_fuel` ×13, chrono 81 min au lieu
  // de 62). Au fond avec du fer brut mais 0 charbon/planche/bûche, `iron_ingot` était le 1er but non
  // satisfait et AUCUN but combustible ne le précédait (t1_coal/armor_fuel viennent après la pioche fer) :
  // smelt → no_fuel → même but → retry 90 s, en boucle. Mirror de help_coal/help_fuel : le charbon de la
  // strate fer d'abord (`optional` : sans filon en vue, mis de côté 10 min → on passe au bois), puis des
  // bûches (gatherLog → trajet bois). SATISFIABLE-OU-SAUTABLE : combustible suffisant pour les lingots qui
  // manquent, rien à fondre, ou plus besoin de lingots → chemin nominal inchangé.
  { name: 'ingot_coal',   optional: true,
    met: (c) => ingotFuelOk(c) || (c.y === undefined || c.y > 40),
    skill: 'gather',      args: { name: ['coal_ore', 'deepslate_coal_ore'], count: 8 } },
  { name: 'ingot_fuel',   met: (c) => ingotFuelOk(c),
    skill: 'gatherLog',   args: { count: 4 } },
  { name: 'iron_ingot',   met: (c) => invCount(c.inv, 'iron_ingot') >= 4 || invCount(c.inv, 'iron_pickaxe') >= 1 || IA(c),
    skill: 'smeltIron',   args: { count: 4 } },
  // Avec le surplus seulement : elle a mangé trois lingots du plastron (carteE17/NethBot3 6,87 ; carteB30/NethBot3 12,05).
  { name: 'iron_pickaxe', met: (c) => invCount(c.inv, 'iron_pickaxe') >= 1 || IA(c) || ironTotal(c) < 3 + armorNeed(c, 3),
    skill: 'craft',       args: { name: 'iron_pickaxe', count: 1 } },
  // BOUCLIER — juste après la pioche, très loin AVANT l'armure (1 lingot contre 24). `met` est
  // volontairement SATISFIABLE-OU-SAUTABLE : sans lingot libre ou sans 6 planches CRAFTABLES le
  // but est considéré atteint → il ne peut jamais bloquer la chaîne, et il se déclenchera tout
  // seul dès que la matière sera là (le planner ré-évalue firstUnmet à chaque tour).
  // ⚠️ `anyPlanks(c.inv) >= 6` était FAUX et a coûté 3 h de boucle (world_mn14 : 235 échecs, 0
  // succès) : il additionne les essences, alors que les 12 recettes du bouclier en exigent 6 de
  // la MÊME. 3 oak + 3 birch ⇒ le but se déclarait faisable et le craft ne pouvait pas aboutir.
  // `plankable` pose exactement la question que la skill sait résoudre — bûches convertibles
  // comprises. Prédicat et skill lisent la MÊME décision (planks.planksPlan) : s'ils divergeaient,
  // la boucle reviendrait (le but réclamerait un craft que la skill refuse).
  { name: 'shield',       met: (c) => hasShield(c) || invCount(c.inv, 'iron_ingot') < 1 || !plankable(c.inv, 6),
    skill: 'craft',       args: { name: 'shield', count: 1 } },
  // Fix n°4 water-wall — le DERNIER MÈTRE de T1 (vécu live NethBot3 : 85× armor_no_progress).
  // Un bot qui REPREND avec pioche fer + fer brut banké a tous les buts amont « met » via I(c) →
  // jamais de bois/four cette session → le smelt d'ensureArmor échoue en silence (0 combustible,
  // 0 four) → boucle à vie. On exige de quoi FONDRE le besoin restant avant iron_armor :
  // combustible (coal 8 items, planches/bûches 1.5) ≥ lingots à fondre, puis four (8 cobble + craft).
  // CHARBON SOUS TERRE (capture réelle Massitom2008 × alexdon1837, 26/07) : dans la vraie partie,
  // 65 charbons minés dans les 10 premières minutes — AVANT le fer — et 131/97 torches posées en
  // 33 min. Le charbon est à la fois le combustible (8 fontes contre 1,5 pour une bûche) et la
  // lumière. Or `armor_fuel` envoyait le bot couper du BOIS même à Y16 : il remontait à la surface
  // pour fondre, alors qu'il avait du charbon tout autour. C'était le churn bois↔profondeur à
  // l'état pur. En surface le but est sauté : là-haut, le bois EST le combustible naturel.
  { name: 't1_coal',       met: (c) => invCount(c.inv, 'coal') + invCount(c.inv, 'charcoal') >= COAL_RESERVE
                                        || (c.y === undefined || c.y > 40)
                                        || smeltNeed(c) === 0
                                        || nextPieceFuelOk(c)
                                        || fuelUnits(c) >= smeltNeed(c) + FUEL_RESERVE || IA(c),
    skill: 'gather',       args: { name: ['coal_ore', 'deepslate_coal_ore'], count: 24 } },
  { name: 'armor_fuel',    met: (c) => smeltNeed(c) === 0
                                        || nextPieceFuelOk(c)
                                        || fuelUnits(c) >= smeltNeed(c) + FUEL_RESERVE || IA(c),
    skill: 'gatherLog',    args: { count: 24 } },
  { name: 'armor_cobble',  met: (c) => invCount(c.inv, 'cobblestone') >= 8 || F(c) || IA(c),
    skill: 'gather',       args: { name: 'stone', count: 8 } },
  { name: 'armor_furnace', met: (c) => F(c) || IA(c),
    skill: 'craft',        args: { name: 'furnace', count: 1 } },
  { name: 'iron_armor', met: IA, skill: 'ensureArmor', args: {} },
  { name: 'iron_armor_worn', met: IA_WORN, skill: 'ensureArmor', args: {} },
];

// T2 — armure DIAMANT : T1 d'abord (survie), puis descente/branch-mine jusqu'à avoir les 💎 du
// besoin RESTANT (les pièces déjà upgradées baissent le besoin), puis craft+équipe (jamais downgrade).
const diamondsOK = (c) => invCount(c.inv, 'diamond') >= armorNeed(c, 4);
const DA_WORN = (c) => armorWornOk(c, 4);
const DIAMOND_ARMOR_CHAIN = [
  ...IRON_ARMOR_CHAIN.map((g) => withFinal(g, DA_WORN)),
  { name: 'cobble_buffer',  met: (c) => wallStones(c) >= 16 || diamondsOK(c) || DA_WORN(c),
    skill: 'gather',        args: { name: 'stone', count: 16 } },
  { name: 'descend_y54',    met: (c) => (c.y !== undefined && c.y <= -52) || diamondsOK(c) || DA_WORN(c),
    skill: 'descendDiagonal', args: { targetY: -54 } },
  { name: 'diamonds_armor', met: (c) => diamondsOK(c) || DA_WORN(c),
    skill: 'branchMine',    args: { targetY: -54, mainLength: 48, branchSpacing: 3, branchLength: 8, serpentine: true } },
  { name: 'diamond_armor',  met: DA_WORN, skill: 'craftDiamondArmor', args: {} },
];

// --- Chaîne MAPPER_KIT = KIT DE SURVIE du cartographe (phase « bot parfait », 04/06) :
// outils pierre (pioche + épée + HACHE) + table & four portables + STOCK de nourriture cuite (≥4)
// + torches (≥8, charbon de bois via le four). L'upgrade fer reste best-effort côté index.js.
// MAINTENANCE : food/torches sont des CONSOMMABLES sans garde-artefact → quand le stock baisse,
// le but redevient unmet et la re-tentative périodique du kit (onPeriodic) RECONSTITUE le stock.
// ⚠️ DEADLOCK vécu live (MapT2) : jamais de garde W/S « dure » sur logs/planks — le bois reste
// requis tant que sticksNeed > 0 (woodOK recalculé sur le besoin RESTANT réel).
const SS = (c) => invCount(c.inv, 'stone_sword') >= 1;   // épée pierre obtenue
const A = (c) => invCount(c.inv, 'stone_axe') >= 1;      // hache pierre obtenue
const FN = (c) => invCount(c.inv, 'furnace') >= 1;       // four en poche
const TORCH = (c) => invCount(c.inv, 'torch') >= 8;      // stock de torches
const K = (c) => S(c) && SS(c);                          // outils de défense de base (héritage)

// La réserve de nourriture se compte en POINTS DE FAIM (food.js), cuit OU cru OU chair putréfiée :
// l'ancien compteur « viande cuite seulement » faisait repartir chasser un bot qui avait 10 chairs
// putréfiées en poche, alors que le réflexe de faim les mange déjà (19/10 : manger n'était pas le
// problème, COMPTER l'était). NB : l'ancien compteur « cuit seulement » n'existe plus — ne pas le recréer.
const { foodPoints, STOCK_POINTS } = require('./food');

// Besoin RESTANT en sticks selon les artefacts manquants (2 pioche bois, 2 pioche pierre, 1 épée,
// 2 hache, 2 torches). Cap à 8 (un craft de 2 lots en produit 8 — évite la double-itération inutile).
function sticksNeed(c) {
  const need = ((W(c) || S(c)) ? 0 : 2) + (S(c) ? 0 : 2) + (SS(c) ? 0 : 1) + (A(c) ? 0 : 2) + (TORCH(c) ? 0 : 2);
  return Math.min(need, 8);
}
const sticksOK = (c) => { const n = sticksNeed(c); return n === 0 || invCount(c.inv, 'stick') >= n; };
// Planches NÉCESSAIRES pour la suite : table (4 si manquante) + pioche bois (3 si manquante)
// + sticks manquants (1 lot de 4 sticks = 2 planches). ⚠️ vécu Surv3 : un seuil fixe « ≥2 » laissait
// le craft de table boucler à 3 planches (recette = 4) → comptabilité RÉELLE, pas de seuil arbitraire.
function planksNeed(c) {
  const stickShort = Math.max(0, sticksNeed(c) - invCount(c.inv, 'stick'));
  return (tableHeld(c) ? 0 : 4)
       + ((W(c) || S(c)) ? 0 : 3)
       + Math.ceil(stickShort / 4) * 2;
}
const planksOK = (c) => { const n = planksNeed(c); return n === 0 || anyPlanks(c.inv) >= n; };
const MAPPER_KIT = [
  { name: 'logs',           met: (c) => anyLog(c.inv) >= 3 || planksOK(c),
    skill: 'gatherLog',     args: { count: 6 } }, // 6 : planches + 2 bûches charbon + fuel (vécu Surv6 : re-gather long en plein kit)
  { name: 'planks',         met: (c) => planksOK(c),
    skill: 'craftPlanks',   args: { count: 4 } }, // 4×4 = 16 planks (table 4 + sticks 6 + pioche bois 3 + marge)
  { name: 'crafting_table', met: (c) => tableHeld(c) || K(c),
    skill: 'craft',         args: { name: 'crafting_table', count: 1 } },
  { name: 'sticks',         met: (c) => sticksOK(c),
    skill: 'craft',         args: { name: 'stick', count: 3 } }, // 3×4 = 12 sticks (besoin max 9, marge)
  { name: 'wooden_pickaxe', met: (c) => W(c) || S(c) || K(c),
    skill: 'craft',         args: { name: 'wooden_pickaxe', count: 1 } },
  { name: 'cobble_pick',    met: (c) => invCount(c.inv, 'cobblestone') >= 3 || S(c) || K(c),
    skill: 'gather',        args: { name: 'stone', count: 3 } },
  { name: 'stone_pickaxe',  met: (c) => S(c) || K(c),
    skill: 'craft',         args: { name: 'stone_pickaxe', count: 1 } },
  { name: 'cobble_sword',   met: (c) => invCount(c.inv, 'cobblestone') >= 2 || SS(c) || K(c),
    skill: 'gather',        args: { name: 'stone', count: 2 } },
  { name: 'stone_sword',    met: (c) => SS(c) || K(c),
    skill: 'craft',         args: { name: 'stone_sword', count: 1 } },
  // --- extension survie (hache, four, torches, nourriture) ---
  { name: 'cobble_axe',     met: (c) => invCount(c.inv, 'cobblestone') >= 3 || A(c),
    skill: 'gather',        args: { name: 'stone', count: 3 } },
  { name: 'stone_axe',      met: (c) => A(c),
    skill: 'craft',         args: { name: 'stone_axe', count: 1 } },
  { name: 'cobble_furnace', met: (c) => invCount(c.inv, 'cobblestone') >= 8 || FN(c),
    skill: 'gather',        args: { name: 'stone', count: 8 } },
  { name: 'furnace',        met: (c) => FN(c),
    skill: 'craft',         args: { name: 'furnace', count: 1 } },
  // stock de nourriture AVANT les torches (vécu Surv8 : le stall charbon bloquait la cuisson — la
  // viande restait crue en poche). Compté en POINTS (cru et chair putréfiée comprises). Consommable :
  // redevient unmet quand mangé → re-chasse.
  // ⚠️ NON BLOQUANT quand il n'y a RIEN À CHASSER (19/10, MapBot2 coincé sur `no_prey:no_rod` au lieu
  // d'aller cartographier) : `c.passiveNear` (ctxExtra : un passif à ≤ 32 blocs) à FALSE ⇒ satisfait,
  // le kit avance et la faim sera traitée plus tard (timer « food run », chair de zombie). Strictement
  // `=== false` : champ ABSENT (tests, ancien appelant) = inconnu = comportement d'avant (unmet).
  { name: 'food_stock',     met: (c) => foodPoints(c.inv) >= STOCK_POINTS || c.passiveNear === false,
    skill: 'huntCook',      args: { target: 4 } },
  // charbon : MINE du coal_ore si visible (commun), sinon charbon de BOIS (bûches fondues au four)
  { name: 'charcoal',       met: (c) => (invCount(c.inv, 'charcoal') + invCount(c.inv, 'coal')) >= 2 || TORCH(c),
    skill: 'smeltCharcoal', args: { count: 2 } },
  { name: 'torches',        met: (c) => TORCH(c),
    skill: 'craft',         args: { name: 'torch', count: 2 } }, // 2×4 = 8 torches
];

/** Sélectionne la chaîne de buts selon le type d'objectif (défaut : pioche pierre). */
// ─── ENTRAIDE (Massii, live 26/07) ──────────────────────────────────────────────────────────────
// « si ils ont finis il aident en priorité les autres bot et après il vont chercher les diamant ».
// Un bot qui a bouclé son armure faisait `clearObjective()` et restait INERTE (3 sur 5 à l'arrêt).
// Chaîne courte : descendre, miner, fondre jusqu'à un stock cédable. Quand il DONNE ses lingots,
// `iron_surplus` redevient non satisfait → il repart miner : la boucle produire-donner s'entretient
// toute seule, sans état supplémentaire à maintenir.
const HELP_STOCK = 8;   // 8 lingots ≈ une pièce d'armure entière pour le coéquipier

// Une pioche capable de MINER LE FER (stone+). Les chaînes d'entraide minent du fer : une pioche
// BOIS (tier 1) ne casse pas le minerai de fer → elle ne compte pas ici.
const canMineIron = (c) => invCount(c.inv, 'stone_pickaxe') >= 1 || invCount(c.inv, 'iron_pickaxe') >= 1
  || invCount(c.inv, 'diamond_pickaxe') >= 1 || invCount(c.inv, 'netherite_pickaxe') >= 1;

// ⚠️ PIÈGE (world_mn8, 27/07) — IRON_HELP_CHAIN et MAPPER_ARMOR_CHAIN démarraient sur
// descend_y16 → iron_deep (branchMine) SANS AUCUN but pioche (contrairement à IRON_ARMOR_CHAIN qui
// a spare_picks). Un bot 4/4 dont la pioche casse (ou qui respawn sans) n'avait donc AUCUN moyen,
// côté planner, de la reconstruire : il bouclait iron_deep → no_pickaxe à l'infini (mesuré : une
// session NethBot3 en iron_help = 96 no_pickaxe / 106 pickaxe_missing / 0 recraft) → 0 livraison
// d'entraide → armure de la flotte figée des heures. On préfixe donc une reconstitution ROBUSTE
// (skill `ensurePick` → recoverPickaxe : expédition bois + bootstrap bois→pierre, déjà éprouvée par
// mineForType). Le but est SATISFIABLE-OU-SAUTABLE : franchi dès qu'une pioche fer-capable est là
// OU que le fer déjà en poche suffit (plus rien à miner) → le chemin nominal reste inchangé.
//
// AIDE CIBLÉE (22/12, ironAid.js) : `c.ironAid` = le plan du moment { to, pieces, ingots, need, ready }.
//   undefined → pas de plan calculé (ancien appelant) : stock fixe de HELP_STOCK lingots, comme avant ;
//   null      → personne n'a besoin de moi : tous les buts sont atteints, la chaîne finit ;
//   objet     → réunir EXACTEMENT `need` lingots, forger la pièce, aller la remettre. La chaîne ne finit
//               qu'une fois livré : avant, elle finissait à 8 lingots EN POCHE et le bot partait au diamant
//               (chronos ref1, comb2, comb3 : rien n'était arrivé au coéquipier).
const HN = (c) => (c.ironAid && Number.isFinite(c.ironAid.need) && c.ironAid.need > 0) ? c.ironAid.need : HELP_STOCK;
const aidIdle = (c) => c.ironAid === null || !!(c.ironAid && c.ironAid.ready);   // rien à produire
const helpIron = (c) => invCount(c.inv, 'raw_iron') + invCount(c.inv, 'iron_ingot') + (Number(c.furnaceIron) || 0);
// Fer encore à trouver (0 = le compte y est). UN SEUL compte : index.js le lit pour arrêter un chantier ou une galerie
// (23/12 : il s'arrêtait sur un autre, le but restait ouvert et repartait quatre fois à vide).
const helpIronLeft = (c) => (aidIdle(c) ? 0 : Math.max(0, HN(c) - helpIron(c)));
const helpMined = (c) => helpIronLeft(c) === 0;
const helpSmelted = (c) => aidIdle(c) || invCount(c.inv, 'iron_ingot') >= HN(c);
const helpFuelOk = (c) => helpSmelted(c) || (Number(c.furnaceIron) || 0) + fuelUnits(c) >= HN(c) - invCount(c.inv, 'iron_ingot');
const IRON_HELP_CHAIN = [
  { name: 'help_pick',     met: (c) => canMineIron(c) || helpMined(c),
    skill: 'ensurePick' },
  // FER VISIBLE D'ABORD (24/10, montagne 22/12) : même but que gift_cave / iron_cave — la galerie n'est que le repli.
  { name: 'help_mountain', met: (c) => !c.mountainIron || helpMined(c),
    skill: 'mountainIron', args: {} },
  // Au fond, de jour, et la carte connaît du fer de montagne près de la base : on rentre le voir (23/12, mountainIron.js).
  { name: 'help_surface',  met: (c) => !c.surfaceIron || helpMined(c),
    skill: 'surfaceIronTrip', args: {} },
  { name: 'help_cave',     met: (c) => !c.ironCave || helpMined(c),
    skill: 'caveIron',     args: {} },
  // Le fer BRUT compte (22/12) : `descend_y16` ne regardait que les lingots — un bot équipé avec 8 fers bruts
  // en poche (comb2 25.7) redescendait 11 min à Y16 au lieu de les fondre sur place.
  { name: 'descend_y16',   met: (c) => (c.y !== undefined && c.y <= 18) || helpMined(c),
    skill: 'descendDiagonal', args: { targetY: 16 } },
  { name: 'iron_deep',     met: (c) => helpMined(c),
    skill: 'branchMine',   args: { targetY: 16, mainLength: 48, branchSpacing: 3, branchLength: 8, serpentine: true, allowDeeper: true } },
  // COMBUSTIBLE avant la fonte (fix veille 27/07) : la chaine d'entraide n'avait AUCUN but
  // combustible avant smeltIron → un bot 4/4 qui descend miner du surplus bouclait
  // `smeltIron → no_fuel` A L'INFINI (32 no_fuel/session mesures, 88 sur la flotte). Mirror
  // exact du main chain t1_coal/armor_fuel : charbon sous terre (le fer est a Y16, le charbon
  // aussi), repli buches. Satisfiable-ou-sautable : jamais bloquant, se declenche seul.
  { name: 'help_coal',     met: (c) => helpFuelOk(c) || (c.y === undefined || c.y > 40),
    skill: 'gather',       args: { name: ['coal_ore', 'deepslate_coal_ore'], count: 4 } },
  { name: 'help_fuel',     met: (c) => helpFuelOk(c),
    skill: 'gatherLog',    args: { count: 3 } },
  // FOUR avant la fonte (fix world_mn9 27/07, meme cause que help_pick/help_coal) : la chaine
  // d'entraide n'avait AUCUN but four avant smeltIron. Un bot 4/4 qui a laisse son four derriere
  // (reclaim_failed, ou branch-mine >24 blocs plus loin que le four pose) bouclait
  // `smeltIron → no_furnace` A L'INFINI (mesure world_mn9 : NethBot2 respawn-loop desync, 64
  // iron_surplus/no_furnace en 30min, 0 livraison d'entraide). Mirror exact de IRON_ARMOR_CHAIN
  // (armor_cobble/armor_furnace). Satisfiable-ou-sautable : four deja en poche OU fer deja fondu
  // suffisant (plus rien a fondre) → chemin nominal inchange.
  { name: 'help_cobble',   met: (c) => invCount(c.inv, 'cobblestone') >= 8 || F(c) || !!c.furnaceNear || helpSmelted(c),
    skill: 'gather',       args: { name: 'stone', count: 8 } },
  { name: 'help_furnace',  met: (c) => F(c) || !!c.furnaceNear || helpSmelted(c),
    skill: 'craft',        args: { name: 'furnace', count: 1 } },
  { name: 'iron_surplus',  met: (c) => helpSmelted(c),
    skill: 'smeltIron',    args: { count: HELP_STOCK } },
  { name: 'help_forge',    met: (c) => !c.ironAid || c.ironAid.ready || !(c.ironAid.pieces || []).length,
    skill: 'craftIronAid' },
  // Atteint seulement quand plus personne n'a besoin de moi : c'est la livraison qui l'obtient.
  { name: 'help_deliver',  met: (c) => !c.ironAid,
    skill: 'deliverIronAid' },
  BED_GOAL,                                                          // tout le monde est servi : le lit qu'on a laissé pour après
];

// ─── ARMURER LES CARTOGRAPHES (Massii, 26/07) ───────────────────────────────────────────────────
// « il faut que les bots ressources se coordonnent pour préparer une armure pour chacun et après
// il se tp au mappeur pour lui donner, comme ça les mappeurs continuent sans jamais s'arrêter ».
//
// Un mappeur ne mine pas : il meurt nu, donc il n'ose pas s'éloigner, donc il cartographie peu.
// L'habiller est le levier le plus rentable sur la portée de la carte — d'où sa place AVANT le
// diamant dans l'enchaînement.
//
// La chaîne est entièrement gouvernée par `c.mapperTarget` (le cartographe qu'on a RÉSERVÉ) :
// s'il n'y en a aucun à équiper, TOUS les buts sont satisfaits d'office et la chaîne se termine
// immédiatement — nextObjectiveAfter enchaîne alors sur le diamant. Pas d'état à maintenir.
// On livre des PIÈCES FORGÉES, pas des lingots : un mappeur n'a ni four ni table de craft.
const GIFT_SET_INGOTS = 24;   // 5 (casque) + 8 (plastron) + 7 (jambières) + 4 (bottes)

// LIVRAISON PAR LOTS (20/10, NethBot2 : 11 lingots, deux cartographes nus, redescendait miner pour un set
// complet de 24). `c.giftBatch` = un lot ABORDABLE avec la poche actuelle (pièces manquantes du cartographe
// réservé, la moins chère d'abord — lumberjack.giftBatchFor) : tous les buts de mine/fonte sont alors
// sautés, gift_craft forge le lot et gift_deliver le livre ; la chaîne repart ensuite pour la suite.
// Lingots à réunir pour le cartographe réservé (24/10) : `c.giftNeed` = coût de SES pièces manquantes
// (lumberjack.mapperGiftNeed, calculé par ctxExtra) ; inconnu → set complet. Un cartographe à qui il ne
// manque que les bottes ne fait plus miner 24 lingots.
const GN = (c) => (Number.isFinite(c.giftNeed) && c.giftNeed >= 0) ? c.giftNeed : GIFT_SET_INGOTS;
const MAPPER_ARMOR_CHAIN = [
  // Même garde pioche que IRON_HELP_CHAIN (piège world_mn8 27/07) : sans lui, un worker chargé
  // d'armer un cartographe bouclait iron_deep → no_pickaxe. Sautable si pas de cible, si une pioche
  // fer-capable est là, ou si le fer en poche suffit déjà pour le set (plus rien à miner).
  { name: 'gift_pick',    met: (c) => !c.mapperTarget || !!c.giftBatch || canMineIron(c)
      || (invCount(c.inv, 'raw_iron') + invCount(c.inv, 'iron_ingot')) >= GN(c),
    skill: 'ensurePick' },
  // BUFFER PLANCHES pré-descente (mirror EXACT de IRON_ARMOR_CHAIN.plank_buffer — le frein n°1
  // « churn bois↔profondeur »). La chaîne descendait AVANT de sécuriser du bois (contrairement à T1
  // qui, LUI, réussit) → sous terre gift_furnace/gift_craft bouclaient no_table:unknown_item : aucun
  // bois pour re-crafter la table exigée par le four ET par le forgeage des 4 pièces du set. Mesure
  // world_mn11 28/07 : gift_furnace 100% échec (no_table:unknown_item 53/30min), mappeurs jamais armés.
  // Comme T1 : on n'exige le buffer qu'EN SURFACE (y>30) ; sous terre (y<=30) le but est sauté pour ne
  // PAS déclencher un aller-retour bois. Satisfiable-ou-sautable → ne peut jamais bloquer la chaîne.
  // ⚠️ world_mn12 28/07 : le « mirror EXACT de plank_buffer » avait OUBLIÉ l'escape `!!c.noWood`
  // (884093e) → dans un wood-desert de SURFACE, gift_planks bouclait gatherLog→not_found à l'infini
  // et le worker n'armait JAMAIS son cartographe (mesuré : NethBot1 sur mapper_armor, 18× gift_planks
  // not_found, 0 livraison). Bois prouvé rare → on saute le buffer et on descend miner le fer du set
  // (table portable en poche + four = cobble → aucun bois requis en aval). Vraiment aligné sur plank_buffer.
  { name: 'gift_planks',  met: (c) => !c.mapperTarget || !!c.giftBatch
      || (c.y !== undefined && c.y <= 30)
      || (anyPlanks(c.inv) + anyLog(c.inv) * 4 >= 24)
      || invCount(c.inv, 'iron_ingot') >= GN(c)
      || !!c.noWood,
    skill: 'gatherLog',    args: { count: 6 } },
  // FER VISIBLE D'ABORD (24/10, NethBot3 session 590 : 34 min de `gift_iron` en galerie à -55, 0 fer ;
  // le propriétaire : « ils creusent des galeries au lieu d'aller dans les grottes »). `c.ironCave` = la
  // grappe EXPOSÉE la plus rentable, carte partagée OU vue par le bot lui-même (ironCaveCtx, ≤ 64 blocs).
  // SATISFIABLE-OU-SAUTABLE : sans grappe, le branch-mine (gift_descend / gift_iron) reste le repli.
  { name: 'gift_cave',    met: (c) => !c.mapperTarget || !!c.giftBatch || !c.ironCave
      || invCount(c.inv, 'raw_iron') + invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'caveIron',     args: {} },
  { name: 'gift_descend', met: (c) => !c.mapperTarget || !!c.giftBatch
      || (c.y !== undefined && c.y <= 18) || invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'descendDiagonal', args: { targetY: 16 } },
  { name: 'gift_iron',    met: (c) => !c.mapperTarget || !!c.giftBatch
      || invCount(c.inv, 'raw_iron') + invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'branchMine',   args: { targetY: 16, mainLength: 48, branchSpacing: 3, branchLength: 8, serpentine: true, allowDeeper: true } },
  // COMBUSTIBLE avant la fonte (fix veille 27/07, meme cause que iron_surplus) : sans but
  // combustible, gift_smelt bouclait no_fuel sous terre. On mine le charbon de la strate fer.
  { name: 'gift_coal',    met: (c) => !c.mapperTarget || !!c.giftBatch || fuelUnits(c) >= GN(c) - invCount(c.inv, 'iron_ingot')
                                       || invCount(c.inv, 'iron_ingot') >= GN(c)
                                       || (c.y === undefined || c.y > 40),
    skill: 'gather',       args: { name: ['coal_ore', 'deepslate_coal_ore'], count: 4 } },
  { name: 'gift_fuel',    met: (c) => !c.mapperTarget || !!c.giftBatch || fuelUnits(c) >= GN(c) - invCount(c.inv, 'iron_ingot')
                                       || invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'gatherLog',    args: { count: 4 } },
  // FOUR avant la fonte (fix world_mn9 27/07, meme cause que gift_pick/gift_coal) : sans but four,
  // gift_smelt bouclait no_furnace des qu'un worker avait laisse son four derriere. Mirror exact de
  // IRON_ARMOR_CHAIN. Sautable si pas de cible, four deja en poche, ou fer deja fondu suffisant.
  { name: 'gift_cobble',  met: (c) => !c.mapperTarget || !!c.giftBatch || invCount(c.inv, 'cobblestone') >= 8 || F(c)
                                       || invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'gather',       args: { name: 'stone', count: 8 } },
  { name: 'gift_furnace', met: (c) => !c.mapperTarget || !!c.giftBatch || F(c) || invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'craft',        args: { name: 'furnace', count: 1 } },
  { name: 'gift_smelt',   met: (c) => !c.mapperTarget || !!c.giftBatch || invCount(c.inv, 'iron_ingot') >= GN(c),
    skill: 'smeltIron',    args: { count: GIFT_SET_INGOTS } },
  // Forge les 4 pièces EN POCHE (le worker porte déjà les siennes : les slots d'armure ne sont
  // pas dans inventory.items(), une pièce en poche est donc bien du surplus livrable).
  { name: 'gift_craft',   met: (c) => !c.mapperTarget || !!c.giftReady,
    skill: 'craftGiftSet' },
  // /tpa VERS le mappeur (jamais l'inverse : il ne doit pas s'arrêter), puis remise en main propre.
  // Satisfait quand plus aucun mappeur n'attend — c'est la livraison elle-même qui l'obtient.
  { name: 'gift_deliver', met: (c) => !c.mapperTarget,
    skill: 'deliverMapperArmor' },
];

// ─── BÛCHERON D'ÉQUIPE (Massii 20/10) ─────────────────────────────────────────────────────────────
// « Un seul bot monte en surface faire le bois, puis il se /tpa vers les autres pour leur donner. »
// Pendant qu'il tient la claim `lumberjack`, c'est SA chaîne (cf. lumberjack.js pour l'élection et
// le protocole). Gouvernée par `c.woodRequest` (la demande réservée, calculée par ctxExtra) :
//   1. livrer si une demande attend ET que le stock permet un don utile (pickWoodRequest ⇒ sinon null) ;
//   2. sinon remplir le stock (48 bûches en poche) ;
//   3. sinon attendre une demande (`lj_wait` n'est JAMAIS satisfait : la chaîne ne « finit » pas, le
//      bûcheron reste bûcheron — même nature que la boucle continue du cartographe).
// La livraison passe AVANT le stock : un demandeur attend au fond d'un puits, le stock se refait après.
//
// ARMURE (20/10 soir — cartographes nus = 20 morts sur 36, bûcheron passé de 4 à 2 pièces) : entre la
// livraison et le stock, 1) SES pièces (une pièce saine en poche à enfiler, ou la moins chère qu'il peut
// forger — un bûcheron nu meurt et ne livre plus rien), 2) l'armure d'un cartographe avec les lingots qui
// restent. Les buts gift_craft / gift_deliver sont CEUX de MAPPER_ARMOR_CHAIN (mêmes objets) : ctxExtra
// leur donne `mapperTarget` / `giftReady` du plan bûcheron (pièces partielles, cf. lumberjack.js).
// `ljOwnArmor` / `ljForestTrip` sont calculés par ctxExtra (index.js) ; null/false hors rôle.
// FORÊT : au 2e échec `lj_stock` en 10 min, expédition vers la forêt connue la plus proche (lj_forest).
const { LUMBERJACK_STOCK, LUMBERJACK_MIN_WORN, wornIronCount } = require('./lumberjack');
const { mapperUnserved } = require('./teamwork');
const { latchedMinerObjective } = require('./diamondPhase');
const _giftGoal = (n) => MAPPER_ARMOR_CHAIN.find((g) => g.name === n);
const LUMBERJACK_CHAIN = [
  { name: 'lj_deliver', met: (c) => !c.woodRequest, skill: 'deliverWood' },
  { name: 'lj_own_armor', met: (c) => !c.ljOwnArmor, skill: 'lumberjackArmor' },
  BED_GOAL,
  _giftGoal('gift_craft'),
  _giftGoal('gift_deliver'),
  { name: 'lj_forest',  met: (c) => !c.ljForestTrip, skill: 'lumberjackForestTrip' },
  // collectTimeoutMs : mesure 20/10, le collect d'une bûche hors d'atteinte (haut d'un bouleau géant)
  // gelait 90 s, re-tenté 90 s = les 180 s du skill → `lj_stock` timeout ×6. Une bûche se coupe en < 5 s.
  { name: 'lj_stock',   met: (c) => anyLog(c.inv) >= LUMBERJACK_STOCK,
    skill: 'gatherLog',  args: { count: 16, collectTimeoutMs: 20000 } },
  { name: 'lj_wait',    met: () => false, skill: 'lumberjackIdle' },
];

/**
 * Objectif à enchaîner quand `objective` vient d'être atteint. (pur)
 * Ne renvoie JAMAIS l'inertie tant qu'il reste quelque chose d'utile à faire.
 * `mates` = presence.list() — on lit `status.need` (lingots manquants) de chaque coéquipier.
 */
function nextObjectiveAfter(objective, mates, opts = {}) {
  // ⚠️ presence.beat() APLATIT le statut dans l'entrée ({x,z,role,at,armor,ingots,need}) : il n'y
  // a pas de sous-objet `status`. On lisait `m.status.need`, donc TOUJOURS undefined — la branche
  // `iron_help` ne s'est jamais déclenchée depuis son ajout. On lit le champ plat, en tolérant
  // l'ancienne forme au cas où un bot d'une version antérieure alimente encore le fichier.
  const needOf = (m) => Number((m && (m.need !== undefined ? m.need : (m.status && m.status.need))) || 0);
  const needy = (mates || []).some((m) => m && m.role !== 'mapper' && needOf(m) > 0);
  // Cartographes encore nus : ils ne minent pas, donc ils ne s'équipent jamais seuls. Un mappeur
  // qui survit cartographie plus loin — d'où la priorité de Massii (26/07) : les habiller AVANT
  // de partir au diamant. Statut inconnu = considéré nu (on n'abandonne pas sur une supposition).
  // ⚠️ BOUCLE MESURÉE (EmberSMP, 48 cycles à ~1/1,5 s) : sur un serveur SANS /tpa, habiller un
  // cartographe est IMPOSSIBLE par construction — `deliverMapperArmor` est gaté par la whitelist,
  // et c'est le worker qui se téléporte VERS le mappeur (un mappeur ne s'arrête pas). Le gate de
  // `_giftContext` (index.js) empêchait bien d'ARMER une cible → chaîne satisfaite d'office →
  // `autonomous_done` immédiat ; mais le ROUTAGE ci-dessous voyait toujours des mappeurs nus (et
  // pour cause : personne ne peut les servir) et renvoyait `mapper_armor` → start → done → chain →
  // start… à l'infini, diamant jamais atteint. `canGift:false` neutralise donc `mappersNaked` : un
  // mappeur qu'on ne PEUT pas servir ne justifie plus le détour. DÉFAUT true = routage historique
  // byte-identique pour tous les appels existants (aucun n'a de 3e argument).
  // NB : `needy` n'est VOLONTAIREMENT pas gaté — l'entraide entre workers est livrée À PIED par le
  // périodique team_gift (pathfinder.goto vers le coéquipier), elle ne dépend d'aucune commande.
  const canGift = opts.canGift !== false;
  // « Servi » = 4 pièces PORTÉES (Massii 24/10) : teamwork.mapperUnserved (worn, repli armor).
  const mappersNaked = canGift
    && (mates || []).some((m) => m && m.role === 'mapper' && mapperUnserved(m));
  // CLIQUET PHASE DIAMANT (24/10, `opts.latched` = teamwork.latchedTeamPhase actif) : une fois l'équipe
  // passée au diamant, l'USURE d'un coéquipier (NethBot1 4 → 2 pièces, need 9) ne rappelle plus les
  // mineurs 4/4 en iron_help — chacun reforge SA pièce (timer d'armure) et le périodique team_gift livre
  // le surplus à pied. Vécu : NethBot3 (18 💎) et NethBot2 (28 💎) en iron_help → iron_deep, 30 min sans
  // un diamant. Seul un cartographe à servir (mappersNaked, cible réservée) détourne encore.
  // AIDE CIBLÉE (22/12) : l'appelant qui sait calculer un plan (index.js ironAidNow) passe `ironAid` — le plan ou
  // null. Il fait foi : `need > 0` ne dit ni si le fer du coéquipier suffit déjà, ni si un autre aidant s'en charge.
  const helpWanted = opts.ironAid !== undefined ? !!opts.ironAid : (needy && !opts.latched);
  // 1re passe : dès qu'un coéquipier est en manque, on va l'AIDER en priorité (intent Massii).
  if (objective === 'iron_armor') {
    if (helpWanted) return 'iron_help';
    return mappersNaked ? 'mapper_armor' : 'diamond';
  }
  // ⚠️ FLEET-DEADLOCK (world_mn12, 28/07) : `if (needy) return 'iron_help'` inconditionnel pinnait
  // TOUTE la flotte sur iron_help tant qu'un straggler restait en manque. Un straggler coincé dans
  // le soft-lock bois (#66g : pas de bois → pas de pioche/table → il ne peut JAMAIS forger le fer
  // qu'on lui livre) garde `need`>0 à vie → les mappeurs (need 20-24) n'étaient JAMAIS armés,
  // diamant jamais lancé, flotte figée des heures (mesuré : 4 workers done bloqués iron_help /
  // 3 mappeurs nus). Le surplus est de toute façon livré au straggler par le périodique team_gift
  // (INDÉPENDANT de l'objectif, cf. index.js) → avancer sur mapper_armor ne l'abandonne pas. On ne
  // pinne donc iron_help qu'UNE passe : un mappeur nu prime ensuite sur le re-pin ; sinon on
  // continue d'aider tant qu'un worker est en manque.
  if (objective === 'iron_help') {
    if (mappersNaked) return 'mapper_armor';
    return helpWanted ? 'iron_help' : 'diamond';
  }
  // Un set livré ne couvre qu'UN mappeur : tant qu'il en reste un nu, on en reforge un autre.
  if (objective === 'mapper_armor') return mappersNaked ? 'mapper_armor' : 'diamond';
  // Le diamant ne se « termine » plus : atteindre la cible relance la chasse (demande explicite
  // « en continu »). Un bot qui a fini son armure n'a de toute facon rien de mieux a faire.
  if (objective === 'diamond') return 'diamond';
  return null;
}

// ─── BOUCLE À VIDE APRÈS L'ARMURE (fix 18/08) ──────────────────────────────────────────────────
// Run 17-18/08 (serveur AVEC /tpa) : `autonomous_chain` mapper_armor→mapper_armor ×47 791 et
// iron_help→iron_help ×5 652, contre 18 iron_armor→diamond. 4 ouvriers sur 5 avaient fini leur
// armure fer, puis tournaient à vide : start → done < 1 s → chain → start toutes les 1,5 s.
// Deux trous, deux remèdes, une seule décision PURE (index.js ne fait qu'exécuter) :
//   1) ROUTAGE RÉALISTE — `nextObjectiveAfter` voyait « un mappeur nu » sans savoir si CE bot
//      pouvait le servir (déjà réservé par un coéquipier, livré il y a < 5 min, bot pas 4/4). Or
//      la chaîne mapper_armor est satisfaite d'office sans cible → boucle. `giftTarget` = la cible
//      RÉELLEMENT réservée par ce bot (index.js `_giftContext`, cache forcé) ; le fix 18099de4
//      (`canGift` = /tpa) ne couvrait que le serveur SANS /tpa.
//   2) FILET GÉNÉRIQUE — toute chaîne peut finir à vide (iron_help avec 8 lingots en poche, diamond
//      à 64…). Run à 0 skill ET suite proposée qui finirait pareil (même objectif, ou fini à vide il
//      y a < 5 min) → on saute au diamant ; si même lui finirait à vide → relance espacée (60 s).
const CHAIN_EMPTY_WINDOW_MS = 5 * 60 * 1000;   // « a fini à vide récemment »
const CHAIN_BASE_DELAY_MS = 1500;              // relance historique (pile d'appels neuve)
const CHAIN_BACKOFF_MS = 60000;                // tout finirait à vide : on espace au lieu de boucler
const CHAIN_FALLBACK = 'diamond';              // l'objectif d'après de toute la filière armure

/**
 * Que faire quand un run du planner finit sur `done` ? (PUR)
 * @param {object} o
 *   objective : l'objectif qui vient de finir ; steps : skills exécutés par ce run (runPlanner) ;
 *   mates : presence.list() ; canTp : /tpa autorisé ; giftTarget : cartographe RÉSERVÉ par ce bot
 *   (nom) ou null ; emptyDoneAt : { objectif → instant du dernier run à vide } (mémoire du caller,
 *   jamais mutée) ; now.
 * @returns {{ next:string|null, proposed:string|null, delayMs:number,
 *             skip:null|{from,proposed,to,why}, emptyDoneAt:object, releaseGift:boolean }}
 *   why ∈ same_empty | recently_empty | all_empty (backoff) ;
 *   releaseGift = la réservation de `giftTarget` doit être RELÂCHÉE (on ne part pas l'armer).
 */
function chainAfterDone({ objective, steps, mates, canTp = true, giftTarget = null, emptyDoneAt, now, latched = false, ironAid } = {}) {
  const t = Number.isFinite(now) ? now : Date.now();
  // Mémoire élaguée (copie) : rien d'expiré, rien du FUTUR — une date future gèlerait le saut à vie.
  const memo = {};
  for (const [k, v] of Object.entries(emptyDoneAt || {})) {
    if (Number.isFinite(v) && v <= t && t - v < CHAIN_EMPTY_WINDOW_MS) memo[k] = v;
  }
  // `steps === 0` STRICT : un résultat sans compte (vieux planner) ne déclenche jamais le saut.
  const empty = steps === 0;
  if (empty && objective) memo[objective] = t;
  const proposed = nextObjectiveAfter(objective, mates, { canGift: !!canTp && !!giftTarget, latched: !!latched, ironAid });
  let next = proposed;
  let delayMs = CHAIN_BASE_DELAY_MS;
  let skip = null;
  // `memo[objective]` vient d'être posé : « même objectif » est donc un cas de « fini à vide récemment ».
  if (proposed && empty && memo[proposed] !== undefined) {
    next = CHAIN_FALLBACK;
    if (memo[CHAIN_FALLBACK] !== undefined) {
      delayMs = CHAIN_BACKOFF_MS;
      skip = { from: objective, proposed, to: next, why: 'all_empty' };
    } else {
      skip = { from: objective, proposed, to: next, why: proposed === objective ? 'same_empty' : 'recently_empty' };
    }
  }
  return { next, proposed, delayMs, skip, emptyDoneAt: memo, releaseGift: !!giftTarget && next !== 'mapper_armor' };
}

// PIÈGE #61 — un Set d'objectifs incomplet tue une fonctionnalité en silence. Le TIMER ARMURE
// opportuniste (index.js, `_ARMOR_TIMER_OBJ`) forge/équipe une pièce manquante toutes les 90 s dès
// que le fer dépasse le buffer, INDÉPENDAMMENT du planner (le but `iron_armor` de la chaîne est
// gaté derrière ~27 fer via `ironOK` → un worker qui n'y arrive jamais ne forgeait sinon RIEN).
// Or ce Set ne listait que resource/diamond/mapper : l'objectif `iron_armor` (mode par défaut de la
// flotte) et `diamond_armor` en étaient ABSENTS → un worker accumulant 6-10 lingots sans jamais
// atteindre le but de chaîne ne forgeait JAMAIS la pièce qu'il pouvait pourtant s'offrir → armure
// figée des heures. Le timer de FONTE juste en dessous, lui, incluait bien iron_armor/diamond_armor
// (d'où des lingots qui s'accumulaient… et dormaient). Source unique, testée, importée par index.js.
// ⚠️ #61 BIS (world_mn12, 28/07) : mapper_armor/iron_help étaient ABSENTS → un worker qui perd une
// pièce d'armure (usure #54e) après être passé sur ces objectifs ne repasse jamais par iron_armor
// (nextObjectiveAfter ne route pas en arrière) et ne reforge donc JAMAIS sa pièce manquante, même
// avec du raw_iron plein (mesuré : NethBot2 3/4 + 64 raw_iron, spin mapper_armor à vide → straggler
// `manque` qui fige la porte mapper_armor pour toute la flotte). Le timer d'armure forge la pièce
// abordable ⇒ un mappeur-armurier / un aidant finit d'abord sa propre armure avant de donner.
const ARMOR_FORGE_OBJECTIVES = new Set(['resource', 'diamond', 'mapper', 'iron_armor', 'diamond_armor', 'mapper_armor', 'iron_help']);
function wantsOpportunisticArmor(objType) {
  return ARMOR_FORGE_OBJECTIVES.has(objType);
}

// ─── RETOUR EN ARRIÈRE QUAND L'ARMURE A DISPARU (21/10) ────────────────────────────────────────
// Mesure « zéro → armure » (NethBot3) : le bot avait FINI son armure juste avant le top départ
// (`autonomous_done_ctx` : 4 pièces fer portées → chain iron_armor → iron_help, objectif PERSISTÉ dans
// le world). Puis les inventaires sont vidés (RCON `clear`, armure portée comprise) : au respawn,
// `autonomous_resume` repart sur iron_help — dont le 1er but `help_pick` (« pioche capable de miner
// le fer ») lance l'expédition de récupération de pioche (demande de bois 4 min, trajet /home safe,
// explore…) au lieu de la chaîne normale bûches → planches → table → pioche bois. 15 min en boucle
// `pick_recovery:no_wood` → timeout → mort → re-help_pick. Cause : `nextObjectiveAfter` ne route
// QUE vers l'avant, aucun chemin ne ramenait un bot à iron_armor (même angle mort que #61 bis : une
// pièce d'armure perdue après le passage sur ces objectifs ne se reforgeait que par le timer).
// Règle : les objectifs qu'on n'atteint qu'APRÈS l'armure fer (aide, armure des cartographes) exigent
// l'armure fer couverte (portée ou en poche) ; sinon on repart sur iron_armor, dont la chaîne contient
// tout le démarrage. `diamond` n'en fait pas partie : il peut être lancé directement, sans armure.
const POST_IRON_ARMOR_OBJECTIVES = new Set(['iron_help', 'mapper_armor']);
/** PUR — objectif à lancer vraiment : `iron_armor` si l'objectif persisté suppose une armure qu'on n'a plus. */
// Bûcheron (22/10, NethBot1 session 239) : même angle mort — élu à 4/4, inventaire vidé, il repartait
// bûcheron au respawn. Sa règle d'éligibilité est l'armure PORTÉE (lumberjack.js), pas « couverte ».
// CLIQUET DIAMANT (24/10 soir, diamondPhase.latchedMinerObjective) : `ctx.latched` (cliquet d'équipe actif)
// prime — un mineur repart au diamant (ou en détour fer borné s'il est vraiment nu), quel que soit
// l'objectif que le backend a re-seedé au respawn (toujours celui du lancement, ex. iron_armor).
function objectiveForStart(objective, ctx) {
  if (ctx && ctx.latched) {
    const d = latchedMinerObjective({ objective, latched: true, isMapper: !!ctx.isMapper,
      worn: wornIronCount(ctx.worn || []), detourAt: ctx.detourAt, now: ctx.now, fromSpawn: !!ctx.fromSpawn });
    if (d) return d.objective;
  }
  if (objective === 'lumberjack' && ctx && ctx.inv) {
    return wornIronCount(ctx.worn || []) >= LUMBERJACK_MIN_WORN ? objective : 'iron_armor';
  }
  if (!POST_IRON_ARMOR_OBJECTIVES.has(objective) || !ctx || !ctx.inv) return objective;
  return IA(ctx) ? objective : 'iron_armor';
}

function chainFor(objective, opts) {
  if (objective === 'diamond') return (opts && opts.diamondTarget) ? diamondChain(opts.diamondTarget) : DIAMOND_CHAIN;
  if (objective === 'iron_help') return IRON_HELP_CHAIN;
  if (objective === 'mapper_armor') return MAPPER_ARMOR_CHAIN;
  if (objective === 'iron_pickaxe') return IRON_CHAIN;
  if (objective === 'iron_armor') return IRON_ARMOR_CHAIN;
  if (objective === 'diamond_armor') return DIAMOND_ARMOR_CHAIN;
  if (objective === 'mapper') return MAPPER_KIT;
  if (objective === 'lumberjack') return LUMBERJACK_CHAIN;
  return MVP_CHAIN;
}

/** Premier but non satisfait dans l'ordre, ou null si tout est fait. */
// `skip(goal)` (optionnel, NUIT AU TRAVAIL 21/10) : un but non satisfait mais DIFFÉRÉ (bois de surface
// la nuit sous terre…) est sauté au profit du suivant faisable. Si TOUS les buts restants sont différés,
// on rend le premier quand même : la chaîne n'est jamais déclarée finie parce qu'il fait nuit.
function firstUnmet(chain, ctx, skip) {
  let deferred = null;
  for (const g of chain) {
    if (g.met(ctx)) continue;
    if (typeof skip === 'function') {
      let s = false;
      try { s = !!skip(g, ctx); } catch (e) { s = false; }
      if (s) { if (!deferred) deferred = g; continue; }
    }
    return g;
  }
  return deferred;
}

module.exports = {
  BED_GOAL, SWORD_GOAL, swordPlanOf, nextObjectiveAfter, chainAfterDone, objectiveForStart, craftableFromPocket, plankable, POST_IRON_ARMOR_OBJECTIVES, CHAIN_EMPTY_WINDOW_MS, CHAIN_BASE_DELAY_MS, CHAIN_BACKOFF_MS, CHAIN_FALLBACK,
  IRON_HELP_CHAIN, HELP_STOCK, helpIronLeft, wantsDiamondPick, wantsPickSticks, pickWoodShort, diaWoodEnough, diamondArmorPlanOf, DIA_PICK_COST, MAPPER_ARMOR_CHAIN, LUMBERJACK_CHAIN, GIFT_SET_INGOTS, DIAMOND_TARGET, diamondChain, DEEP_ENOUGH_Y, galleryY, diamondTargetOf, diamondPickCount, pickIronShort, PICK_IRON, hasShield, posableCount, hasSword, hasAxe, buildCtxInv, invCount, anyLog, anyPlanks, MVP_CHAIN, IRON_CHAIN, DIAMOND_CHAIN, IRON_ARMOR_CHAIN, DIAMOND_ARMOR_CHAIN, MAPPER_KIT, chainFor, firstUnmet, armorNeed, ironWanted, woodNeed, nextArmorCost, armorWornOk, wantsOpportunisticArmor, ARMOR_FORGE_OBJECTIVES };
