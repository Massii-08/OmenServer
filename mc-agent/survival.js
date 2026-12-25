'use strict';
const { swallow } = require('./swallow');
// Survie « basique + » du cartographe (spec §5.2). Décisions PURES (testables) + tick orchestrateur.
//  - mange dès que la faim baisse (cuit OU cru — la chasse rapporte de la viande crue) ;
//  - se nourrit : si faim et rien à manger → tue opportunément un mob passif proche (sinon n'engage pas) ;
//  - se défend un minimum : combat 1-2 hostiles à l'épée ; FUIT si submergé (≥3) ou PV bas ;
//  - ne plonge pas en grotte : c'est le mapper qui note l'entrée (caves.js), pas ce module.
// Le tick fait UNE action courte et rend son label — la boucle mapper re-tick tant que ce n'est pas calme.
const { Vec3 } = require('vec3');
const { FOODS, FLEE_ONLY_ALWAYS, FLEE_ONLY_LOWHP, FLEE_ONLY_LOWHP_THRESHOLD, isFleeOnlyMob, REGEN_FOOD, NO_REGEN_HP_MARGIN } = require('./reflexes');
const { bestWeapon } = require('./tools');
const { creeperPlan, isCreeperFusing } = require('./creeper');
const { maxDyAt } = require('./huntReach');
const { engageAllowedByHp, isZombieDuel, isLoneZombieContact, isArmoredLoneZombie, DUEL_MIN_HP } = require('./fightBreaker');

const SWARM_COUNT = 3;   // ≥3 hostiles = submergé → fuite (AVEC armure)
const LOW_HEALTH = 8;    // PV ≤ 8 (4 cœurs) → fuite (AVEC armure)
// SANS armure : plus prudent (anti « mort par combo » — un coup dur de 9 PV pouvait tuer avant
// même de croiser le seuil de fuite). L'armure = levier de survie #1 (Massii) → on se bat
// bravement AVEC, on bat en retraite plus tôt SANS.
const SWARM_UNARMORED = 2;      // ≥2 hostiles sans armure = on décroche
// bug #4 (keepInv=false) : 12→16. Live, TOUTES les morts restantes = fight→flee→dead (la fuite arrivait
// trop tard, le bot mourait PENDANT). Sans armure (cas keepInv=false post-mort) on décroche à 8 cœurs
// → plus de marge pour s'échapper avant le combo mortel. La survie prime sur quelques coups d'épée.
const LOW_HEALTH_UNARMORED = 16; // PV ≤ 16 (8 cœurs) sans armure = on décroche TÔT
// FAIM (hard, Massii : 167 morts/3h dont beaucoup « starved to death while fighting » — un bot
// affamé se battait comme s'il allait régénérer). Deux mécaniques vanilla exploitées par
// combatDecision : sous CRITICAL_HUNGER le sprint est coupé (on ne peut plus fuir vite) → `armored`
// est traité comme false MÊME en armure complète (prudence maximale). Sous REGEN_FOOD (reflexes.js,
// la régén naturelle s'arrête sous 18) chaque PV perdu est DÉFINITIF tant qu'on n'a pas mangé → le
// seuil de fuite basse-santé est relevé de NO_REGEN_HP_MARGIN (on décroche plus tôt).
const CRITICAL_HUNGER = 6;   // faim ≤ 6 (sur 20) : plus de sprint (mécanique vanilla) → prudence max
const HUNT_HUNGER = 12;  // faim ≤ 12 et rien à manger → chasse un passif
const EAT_HUNGER = 14;   // faim ≤ 14 et nourriture en poche → mange (plus tôt que les réflexes)
// bug #3 (Massii) : mobs NEUTRES à NE JAMAIS attaquer/cibler. L'enderman est classé 'Hostile mobs' par
// mineflayer mais reste NEUTRE (passif sauf si on le frappe OU le regarde en face) → l'attaquer l'aggro
// → mort (téléporte + tape fort). Exclu de nearbyHostiles → jamais riposté/ciblé.
const NEUTRAL_NO_PROVOKE = new Set(['enderman']);

// FLEE-ONLY (AltoClef getUniversallyDangerousMob) : hostiles qu'on ne doit JAMAIS engager en mêlée
// (wither_skeleton toujours ; hoglin/zoglin si PV<10). Set canonique + prédicat isFleeOnlyMob définis
// dans reflexes.js (partagés avec la riposte réactive, pas de duplication / import circulaire).

/** Un hostile « trop dangereux pour le contact » est-il présent parmi la liste ? (pur, testable) */
function hasFleeOnly(hostiles, health) {
  return (hostiles || []).some((h) => h && h.name && isFleeOnlyMob(h.name, health));
}

// Viandes crues OK à manger (la chasse en rapporte ; pas d'effet négatif sauf chicken 30% hunger, acceptable).
const RAW_FOODS = new Set(['beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cod', 'salmon']);
// Mobs passifs chassables pour se nourrir (drop de la viande).
const PASSIVE_FOOD_MOBS = new Set(['cow', 'pig', 'chicken', 'sheep', 'rabbit', 'mooshroom']);

/**
 * Décision de combat PURE : 'flee' (submergé ou PV bas), 'fight' (1-2 hostiles), null (calme).
 * `armored` (optionnel) : SANS armure (false) → seuils prudents (fuit dès 2 hostiles ou PV ≤ 12),
 * anti « mort par combo ». Avec armure OU inconnu → seuils historiques courageux (rétro-compat).
 * `food` (optionnel, 0-20) : hard = pas de régén sous 18 (REGEN_FOOD) ni de sprint sous 7
 * (CRITICAL_HUNGER). Absent/undefined → comportement STRICTEMENT inchangé (rétro-compat).
 */
function combatDecision({ health, hostileCount, armored, hasCreeper, lavaNear, preferFlee, nearestDist, fleeOnly, capability, food, canDealWith, fightCount, night, duel, lastStand }) {
  if (!hostileCount) return null;
  // CREEPER : JAMAIS de mêlée (il explose au contact → mort instantanée même en armure diamant, vécu
  // live R3 22/06 : fight creeper ×2 → dead en deep mining). On FUIT pour casser la ligne d'explosion ;
  // le bot reprend le minage une fois à distance. Prime sur tout (santé/armure/count).
  if (hasCreeper) return 'flee';
  // LAVE proche : mêlée au bord de la lave = mort par knockback (vécu fable1 : ResBot3 « tried to
  // swim in lava » pendant fight zombie en deep-serpentine). On décroche pour se battre au sec.
  if (lavaNear) return 'flee';
  // FLEE-ONLY : mob trop dangereux pour le contact (wither_skeleton / hoglin bas-PV) → fuite forcée
  // AVANT toute logique de combat (proactif : le mode minage tourne SANS preferFlee et engageait
  // tout hostile ≤10 blocs, d'où les morts Nether documentées).
  if (fleeOnly) return 'flee';
  // Mode MAPPEUR (preferFlee, demande Massii live 2026-07-15) : FUIR par défaut — se défendre
  // UNIQUEMENT si l'assaillant est à portée de coup (risque de hit imminent, ≤3 blocs).
  if (preferFlee) return (nearestDist != null && nearestDist <= 3) ? 'fight' : 'flee';
  // DUEL CONTRE UN ZOMBIE (23/10, fightBreaker.isZombieDuel) : seul, armé (≥ épée de pierre) → on se bat
  // jusqu'à DUEL_MIN_HP (6) au lieu de fuir sous 12 / 16 — fuir un zombie finissait en mort 55 % du temps,
  // le combattre 22 %. Jamais devant creeper / lave / flee-only / mappeur (traités au-dessus).
  // DERNIER CARRÉ (25/10, fightBreaker.isLoneZombieContact) : zombie seul et COLLÉ → on finit le combat à
  // tout PV (fuir = 6 morts sur 7 abandons, en ≤ 20 s). Toujours après creeper / lave / flee-only / mappeur.
  if (lastStand) return 'fight';
  if (duel && health != null) return health >= DUEL_MIN_HP ? 'fight' : 'flee';
  // RÈGLE D'ENGAGEMENT (22/10, fightBreaker.js) : 6 morts sur 10 suivaient un engagement à ≤ 16,8 PV,
  // dont `fight_chosen {hostiles:2, health:14.12}` → mort 3 s plus tard. ≥ 2 hostiles exige 18 PV,
  // 1 hostile est refusé sous 12 PV — quelle que soit l'heure, l'armure ou canDealWith.
  if (!engageAllowedByHp({ health, hostiles: hostileCount })) return 'flee';
  // COMBATTRE QUAND ON GÈRE LE NOMBRE (AltoClef MobDefenseChain, 20/10) : canDealWith > hostiles proches
  // ET PV > 8 → on se bat au lieu de fuir — y compris NU (une fuite à pied ratée tuait 93 % du temps,
  // run 10). Passe devant les seuils prudents ci-dessous, jamais devant creeper/lave/fleeOnly/mappeur.
  // `canDealWith` absent → rien ne change (rétro-compat).
  if (boldFightAdvised({ health, fightCount: fightCount != null ? fightCount : hostileCount, canDealWith, food, night })) return 'fight';
  // FAIM (hard, cf. CRITICAL_HUNGER ci-dessus) : ≤6 → sprint coupé, on ne peut plus fuir vite →
  // `armored` forcé à false (seuils prudents) MÊME en armure complète. ≤REGEN_FOOD (régén coupée,
  // reflexes.js) → chaque PV perdu est définitif tant qu'on n'a pas mangé → seuil de fuite basse-
  // santé relevé de NO_REGEN_HP_MARGIN. food absent/undefined → aucun des deux ne s'applique (rétro-compat).
  const critical = food != null && food <= CRITICAL_HUNGER;
  const effectiveArmored = critical ? false : armored;
  const swarm = effectiveArmored === false ? SWARM_UNARMORED : SWARM_COUNT;
  let lowHp = effectiveArmored === false ? LOW_HEALTH_UNARMORED : LOW_HEALTH;
  if (food != null && food <= REGEN_FOOD) lowHp += NO_REGEN_HP_MARGIN;
  if (hostileCount >= swarm) return 'flee';
  if (health != null && health <= lowHp) return 'flee';
  // canDealWith (AltoClef) : CAUTIOUS-ONLY + multi-mob-only — si on ne peut pas « gérer » le nombre
  // d'hostiles (capacité ≤ count), on fuit. Le gate hostileCount>=2 laisse le cas 1-mob aux seuils
  // ci-dessus (pas de sur-prudence qui ferait fuir un unique mob faible). N'AJOUTE que de la prudence
  // (jamais de témérité) → 0 régression sur les bots bien équipés, fixe « une botte en cuir = courageux ».
  if (capability != null && hostileCount >= 2 && capability <= hostileCount) return 'flee';
  return 'fight';
}

/** Lave à ≤radius blocs du bot (boîte horizontale, y-1..+2) ? Un combat engagé là = risque de
 *  knockback dans la lave. Scan borné (≤ (2r+1)²×4 blockAt) — appelé UNIQUEMENT si hostiles. */
function lavaNearby(bot, radius = 3) {
  const self = bot.entity && bot.entity.position;
  if (!self || typeof bot.blockAt !== 'function') return false;
  const bx = Math.floor(self.x); const by = Math.floor(self.y); const bz = Math.floor(self.z);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        try {
          const b = bot.blockAt(new Vec3(bx + dx, by + dy, bz + dz));
          if (b && (b.name === 'lava' || b.name === 'flowing_lava')) return true;
        } catch (e) { /* bord de chunk → on continue */ }
      }
    }
  }
  return false;
}

/** A-t-on au moins une pièce d'armure portée (slots inventaire 5-8) ? Proxy de robustesse combat. */
function isArmored(bot) {
  try {
    const slots = bot.inventory && bot.inventory.slots;
    if (!slots) return false;
    return slots.slice(5, 9).some((it) => it && it.name);
  } catch (e) { return false; }
}

// Points d'armure (défense) par pièce (valeurs MC Java). Sert à graduer la capacité de combat
// (une seule botte en cuir ≠ pleine armure fer — le booléen isArmored ne le distinguait pas).
const ARMOR_POINTS = {
  leather_helmet: 1, leather_chestplate: 3, leather_leggings: 2, leather_boots: 1,
  golden_helmet: 2, golden_chestplate: 5, golden_leggings: 3, golden_boots: 1,
  chainmail_helmet: 2, chainmail_chestplate: 5, chainmail_leggings: 4, chainmail_boots: 1,
  iron_helmet: 2, iron_chestplate: 6, iron_leggings: 5, iron_boots: 2,
  diamond_helmet: 3, diamond_chestplate: 8, diamond_leggings: 6, diamond_boots: 3,
  netherite_helmet: 3, netherite_chestplate: 8, netherite_leggings: 6, netherite_boots: 3,
  turtle_helmet: 2,
};
// Dégât d'arme au sens AltoClef (1 + bonus matériau ; 0 sans épée).
const SWORD_DAMAGE = { wooden_sword: 1, golden_sword: 1, stone_sword: 2, iron_sword: 3, diamond_sword: 4, netherite_sword: 5 };

/** Somme des points d'armure PORTÉE (slots 5-8), 0-20. (pur, testable) */
function armorPoints(bot) {
  try {
    const slots = bot.inventory && bot.inventory.slots;
    if (!slots) return 0;
    return slots.slice(5, 9).reduce((s, it) => s + (it && ARMOR_POINTS[it.name] ? ARMOR_POINTS[it.name] : 0), 0);
  } catch (e) { return 0; }
}
/** Meilleur dégât d'épée en inventaire (0 sans épée). (pur, testable) */
function weaponDamage(bot) {
  const items = (bot.inventory && bot.inventory.items()) || [];
  let best = 0;
  for (const it of items) { const d = SWORD_DAMAGE[it && it.name]; if (d && d > best) best = d; }
  return best;
}
/** Capacité de combat continue (AltoClef canDealWith) = nb de mobs « gérables ». (pur, testable) */
function combatCapability(armorPts, weaponDmg) {
  return Math.ceil((armorPts || 0) * 3.6 / 20 + (weaponDmg || 0) * 0.8) + 1;
}

// canDealWith AltoClef (MobDefenseChain) : dégât PLEIN de l'arme (épée bois 4 … netherite 8 ; haches
// comptées comme l'épée du même matériau — plus fortes mais plus lentes) ; sans arme 0.
const ATTACK_DAMAGE = {
  wooden_sword: 4, golden_sword: 4, stone_sword: 5, iron_sword: 6, diamond_sword: 7, netherite_sword: 8,
  wooden_axe: 4, golden_axe: 4, stone_axe: 5, iron_axe: 6, diamond_axe: 7, netherite_axe: 8,
};
const BOLD_MIN_HEALTH = 8;     // PV ≤ 8 → la règle « on gère le nombre » ne s'applique plus
const FIGHT_COUNT_RADIUS = 8;  // hostiles comptés pour canDealWith : non-creeper, ≤ 8 blocs, visibles

/** Dégât plein de la meilleure arme en poche (0 sans arme). (pur, testable) */
// DIVERGENCE `duel` (26/10) : bot.equip(nourriture) déplace l'épée par clics de fenêtre — un instant elle
// est sur le CURSEUR (inventory.selectedItem), hors de items() ; un event `health` à cet instant lisait 0
// (duel:false, dernier carré:false → disjoncteur « drop »). On compte aussi le curseur et la main.
function attackDamage(bot) {
  const inv = bot && bot.inventory;
  const items = (inv && typeof inv.items === 'function') ? (inv.items() || []).slice() : [];
  try { if (inv && inv.selectedItem) items.push(inv.selectedItem); } catch (e) {}
  try { if (bot && bot.heldItem) items.push(bot.heldItem); } catch (e) {}
  let best = 0;
  for (const it of items) { const d = ATTACK_DAMAGE[it && it.name]; if (d && d > best) best = d; }
  return best;
}
/** Nombre de pièces d'armure portées (slots 5-8). (pur, testable) */
function armorPieces(bot) {
  try {
    const slots = bot.inventory && bot.inventory.slots;
    if (!slots) return 0;
    return slots.slice(5, 9).filter((it) => it && it.name).length;
  } catch (e) { return 0; }
}
/** canDealWith = ceil(armure*3.6/20 + (1+dégât)*0.8) + 1 — nb de mobs qu'on « gère ». (pur) */
function canDealWith(armorPts, attackDmg) {
  // −1e-9 : 5 × 0.8 vaut 4.000000000000001 en flottant (ceil → 5 au lieu de 4).
  return Math.ceil((armorPts || 0) * 3.6 / 20 + (1 + (attackDmg || 0)) * 0.8 - 1e-9) + 1;
}
/**
 * PUR — combattre plutôt que fuir ? canDealWith > fightCount ≥ 1 ET PV > 8. Jamais en faim critique
 * (≤ CRITICAL_HUNGER : pas de régén, chaque coup encaissé est définitif — on garde la prudence).
 */
const BOLD_MAX_WEAK = 2;
const BOLD_STRONG_CDW = 7;
// NUIT (fix 20/10) : 24/37 morts récentes par zombie. Un combat « gérable » à 20 PV contre 1 zombie se
// poursuivait pendant que d'autres arrivaient (NethBot1, 18:27 UTC). La nuit, au-delà d'1 mob et sous
// 14 PV, plus de témérité : les seuils prudents de combatDecision reprennent la main.
const BOLD_NIGHT_MIN_HEALTH = 14;

/** PUR — nuit d'après bot.time.timeOfDay (même fenêtre que skills/shelter.isNightTime). */
function _isNightTod(tod) {
  if (tod == null || !Number.isFinite(tod)) return false;
  const t = ((tod % 24000) + 24000) % 24000;
  return t >= 12800 && t <= 23200;
}

function boldFightAdvised({ health, fightCount, canDealWith: cdw, food, night } = {}) {
  if (cdw == null || !Number.isFinite(cdw)) return false;
  if (!fightCount || fightCount < 1) return false;
  if (health == null || !(health > BOLD_MIN_HEALTH)) return false;
  if (food != null && food <= CRITICAL_HUNGER) return false;
  // Hard : la formule AltoClef est calibrée pour une difficulté normale. Sans armure (capacité < 7,
  // soit l'épée seule), on n'affronte jamais plus de 2 mobs à la fois.
  if (fightCount > BOLD_MAX_WEAK && cdw < BOLD_STRONG_CDW) return false;
  if (night === true && fightCount > 1 && health < BOLD_NIGHT_MIN_HEALTH) return false;
  return cdw > fightCount;
}

function _d3(a, b) {
  try {
    if (a && typeof a.distanceTo === 'function') return a.distanceTo(b);
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
  } catch (e) { return Infinity; }
}

/** Hostiles (kind mineflayer 'Hostile mobs') dans le rayon. */
function nearbyHostiles(bot, radius = 10) {
  const self = bot.entity && bot.entity.position;
  if (!self) return [];
  return Object.values(bot.entities || {}).filter((e) =>
    e && e.kind === 'Hostile mobs' && !NEUTRAL_NO_PROVOKE.has(e.name) && e.position &&   // bug #3 : jamais l'enderman
    (e.position.distanceTo ? e.position.distanceTo(self) <= radius : false));
}

function _edible(name) { return FOODS.has(name) || RAW_FOODS.has(name); }

/** A-t-on quelque chose à manger (cuit OU cru) ? */
function hasFood(bot) {
  return ((bot.inventory && bot.inventory.items()) || []).some((it) => _edible(it.name));
}

/** Faim + rien à manger → il faut chasser. */
function needHunt(bot) {
  return bot.food != null && bot.food <= HUNT_HUNGER && !hasFood(bot);
}

/** Mob passif chassable le plus proche dans le rayon (null si aucun). Ignore les entités mortes. */
// `maxDyAt` (huntReach.js) : une bête sur une falaise ou au fond d'une grotte n'est pas une proie —
// filtrée DANS le prédicat, sinon la plus proche en 3D masquerait une bête atteignable un peu plus loin.
function nearestPassive(bot, radius = 24) {
  const self = bot.entity && bot.entity.position;
  if (!self) return null;
  const e = bot.nearestEntity((x) => x && PASSIVE_FOOD_MOBS.has(x.name) && x.position && x.isValid !== false
    && !(Number.isFinite(x.position.y) && Number.isFinite(self.y) && Math.abs(x.position.y - self.y) > maxDyAt(Math.hypot(x.position.x - self.x, x.position.z - self.z))));
  if (!e) return null;
  const d = e.position.distanceTo ? e.position.distanceTo(self) : Infinity;
  return d <= radius ? e : null;
}

/** Mange (cuit OU cru) si faim ≤ EAT_HUNGER. true si une consommation a eu lieu. */
async function eatAny(bot) {
  if (bot.food == null || bot.food > EAT_HUNGER) return false;
  const food = ((bot.inventory && bot.inventory.items()) || []).find((it) => _edible(it.name));
  if (!food) return false;
  try {
    await bot.equip(food, 'hand');
    await bot.consume();
    return true;
  } catch (e) { return false; }
}

/**
 * Un tick de survie : exécute AU PLUS une action courte, rend son label ('flee'|'fight'|'eat'|'hunt')
 * ou null si tout est calme. La boucle mapper re-tick tant que non-null (avec un cap anti-blocage).
 * deps : { fleeFrom, emit? } injectables.
 */
const FIGHT_CHOSEN_EVERY_MS = 10000;   // event `fight_chosen` : au plus 1 / 10 s
let _lastFightChosenAt = -Infinity;
// Anti-thrash fuite (mesuré en prod 22/10, NethBot1 : goal_trace 15 appels/60s dont 14 interrompus) :
// le tick de survie tourne toutes les ~1,5 s, et rappelait fleeFrom à CHAQUE fois que la décision
// restait 'flee' — annulant le but de fuite posé au tick précédent avant qu'il n'ait eu le temps
// d'aboutir (bot immobile sous le tir d'un squelette). On ne recalcule que si le trajet précédent est
// terminé (`!isMoving`) ou si FLEE_RECALL_MS s'est écoulé (la menace a eu le temps de se déplacer).
const FLEE_RECALL_MS = 5000;
let _lastFleeAt = -Infinity;
const CONTACT_DIST = 2.5;        // collé : on frappe même si un coin de bloc cache sa tête
const HOLD_STRIKE_REACH = 3.5;   // frappe sur place : portée de coup d'un joueur (≈ 3)
const NEVER_HIT = new Set(['creeper', 'warden']);   // même si la décision est « combattre » : la cible est un autre, ou personne

async function survivalTick(bot, deps = {}) {
  // Une fuite tient déjà les jambes et les mains (creeper) : ici on ne ferait que les lui disputer.
  if (typeof deps.held === 'function' && deps.held()) return null;
  const emit = deps.emit || (() => {});
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const self = bot.entity && bot.entity.position;
  // CREEPER (AltoClef, 20/10) : un creeper CALME à > 4 blocs n'est ni une raison de fuir ni une cible —
  // il sort de la liste ; gonfle à ≤ 7 ou calme à ≤ 4 → `hasCreeper` (fuite / s'écarter, jamais de mêlée).
  const all = nearbyHostiles(bot, 10);
  // canDealWith « audacieux » : hostiles non-creeper à ≤ 8 blocs ET visibles (deps.canSee injecté ;
  // absent = visible ; qui lève = invisible).
  const canSee = typeof deps.canSee === 'function' ? deps.canSee : null;
  const inSight = (h) => { if (!canSee) return true; try { return !!canSee(h); } catch (e) { return false; } };
  let hasCreeper = false;
  const hostiles = [];
  for (const h of all) {
    // `seenOnly` : caché et pas au contact, il n'est ni une cible ni une raison de fuir. Sous terre il y en a toujours un
    // derrière la roche (23/12, 15 parties : 93 attentes sur place devant du vide, 22,6 min, 16 morts dans la minute).
    if (deps.seenOnly && !isCreeperFusing(h) &&!(self && _d3(h.position, self) <= CONTACT_DIST) && !inSight(h)) continue;
    if (h && h.name === 'creeper') {
      const plan = creeperPlan(h, self);
      if (plan === 'flee' || plan === 'step_away') { hasCreeper = true; hostiles.push(h); }
      continue;
    }
    hostiles.push(h);
  }
  // Lave évaluée seulement s'il y a des hostiles (le scan a un coût) ; injectable pour les tests.
  const lavaNear = hostiles.length ? (deps.lavaNear ? !!deps.lavaNear(bot) : lavaNearby(bot)) : false;
  // distance du plus proche hostile (mode mappeur preferFlee : fight seulement à portée de coup)
  const nearestDist = (hostiles.length && self) ? Math.min(...hostiles.map((h) => _d3(h.position, self))) : null;
  const fleeOnly = hasFleeOnly(hostiles, bot.health);   // wither_skeleton / hoglin bas-PV → jamais de mêlée
  const capability = combatCapability(armorPoints(bot), weaponDamage(bot));   // canDealWith (cautious-only)
  const fighters = hostiles.filter((h) => !NEVER_HIT.has(h.name) && self && _d3(h.position, self) <= FIGHT_COUNT_RADIUS && inSight(h));
  const cdw = canDealWith(armorPoints(bot), attackDamage(bot));
  const night = _isNightTod(bot.time && bot.time.timeOfDay);
  // Duel : TOUS les hostiles proches (creeper calme compris — un creeper dans les parages n'est pas un duel).
  const duel = isZombieDuel({ names: all.filter(Boolean).map((h) => h.name), attackDamage: attackDamage(bot) });
  // Dernier carré (25/10) : zombie seul, creeper calme compris dans le décompte, déjà à portée de coup.
  // ARMURÉ (26/10, fightBreaker.isArmoredLoneZombie) : ≥ 3 pièces + arme contre UN zombie → même régime, sans
  // exiger le contact. Un creeper calme et loin (hors `hasCreeper`) ne l'exclut pas ; un creeper qui menace oui.
  const _names = all.filter(Boolean).map((h) => h.name);
  const lastStand = isLoneZombieContact({ names: _names, nearestDist, attackDamage: attackDamage(bot) }) ||
    isArmoredLoneZombie({ names: _names, armorPieces: armorPieces(bot), attackDamage: attackDamage(bot), creeperNear: hasCreeper });
  const decision = combatDecision({ health: bot.health, hostileCount: hostiles.length, armored: isArmored(bot), hasCreeper, lavaNear, preferFlee: !!deps.preferFlee, nearestDist, fleeOnly, capability, food: bot.food, canDealWith: cdw, fightCount: fighters.length, night, duel, lastStand });
  // ABRI TENU (live 22/10, NethBot1 session 206) : enterré dans sa case, ni fuite ni poursuite pvp — elles
  // le sortaient du trou en pleine nuit. On frappe SUR PLACE ce qui est à portée de coup (deps.strikeInPlace).
  let hold = false;
  try { hold = typeof deps.holdPosition === 'function' && !!deps.holdPosition(); } catch (e) { hold = false; }
  if (hold && (decision === 'flee' || decision === 'fight')) {
    const reach = self ? hostiles.filter((h) => !NEVER_HIT.has(h.name) && _d3(h.position, self) <= HOLD_STRIKE_REACH)
      .sort((a, b) => _d3(a.position, self) - _d3(b.position, self)) : [];
    if (reach.length && typeof deps.strikeInPlace === 'function') {
      try { await deps.strikeInPlace(reach[0]); } catch (e) { swallow('combat:strike', e); }
      emit({ type: 'survival', action: 'hold_strike', target: reach[0].name });
      return 'hold_strike';
    }
    return null;   // rien à portée : on reste dans le trou, sans boucler
  }
  // DISJONCTEUR (fightBreaker.js) : un abandon récent (8 s) ou la règle des PV, lus par `deps.canEngage`,
  // transforment le combat en fuite — y compris quand combatDecision l'aurait accepté (cas « acculé »
  // exclu : canEngage le laisse passer). Absent → comportement inchangé.
  let decided = decision;
  let refusedWhy = null;
  if (decided === 'fight' && typeof deps.canEngage === 'function') {
    let g = null;
    try { g = deps.canEngage({ hostiles: hostiles.length, nearestDist, health: bot.health, duel, lastStand }); } catch (e) { g = null; }
    if (g && g.ok === false) { decided = 'flee'; refusedWhy = g.reason || 'refused'; }
  }
  if (decided === 'flee') {
    const t = now();
    const stillFleeing = !!(bot.pathfinder && bot.pathfinder.isMoving && bot.pathfinder.isMoving());
    const ready = t < _lastFleeAt || (t - _lastFleeAt) >= FLEE_RECALL_MS || !stillFleeing;   // horloge reculée → prêt
    if (ready) {
      _lastFleeAt = t;
      let fleeOk = null;
      try { fleeOk = deps.fleeFrom ? deps.fleeFrom(bot) : null; } catch (e) { fleeOk = false; }
      // Résultat de la fuite rendu au disjoncteur (test « acculé ») ; jamais bloquant.
      if (typeof deps.onFlee === 'function') { try { deps.onFlee({ ok: fleeOk !== false, refused: refusedWhy }); } catch (e) {} }
    }
    const ev = { type: 'survival', action: 'flee', hostiles: hostiles.length };
    if (lavaNear) ev.reason = 'lava_near';
    else if (fleeOnly) ev.reason = 'flee_only';
    else if (refusedWhy) ev.reason = refusedWhy;
    emit(ev);
    return 'flee';
  }
  // `seenOnly` : personne en vue ni au contact → pas de combat à travers la roche (escalier, 23/12).
  const blind = !!deps.seenOnly && !fighters.length && !(nearestDist <= CONTACT_DIST);
  if (decided === 'fight' && !blind) {
    // Jamais le creeper (il n'arrive ici que si `hasCreeper` est faux, mais on ne frappe pas un creeper).
    const target = fighters[0] || hostiles.find((h) => !NEVER_HIT.has(h.name));
    if (!target) return null;
    if (!deps.preferFlee && boldFightAdvised({ health: bot.health, fightCount: fighters.length, canDealWith: cdw, food: bot.food, night })) {
      const t = now();
      if (t < _lastFightChosenAt || t - _lastFightChosenAt >= FIGHT_CHOSEN_EVERY_MS) {   // horloge reculée → prêt
        _lastFightChosenAt = t;
        emit({ type: 'fight_chosen', canDealWith: cdw, hostiles: fighters.length, health: bot.health });
      }
    }
    const w = bestWeapon(bot);
    if (w) { try { await bot.equip(w, 'hand'); } catch (e) {} }
    try { bot.pvp.attack(target); } catch (e) { swallow('combat:attack', e); }
    emit(duel ? { type: 'survival', action: 'fight', target: target.name, duel: true } : { type: 'survival', action: 'fight', target: target.name });
    return 'fight';
  }
  // `eatHeld` (24/12) : blessé, son cru attend le four (index.js, healRawUse).
  if (!(typeof deps.eatHeld === 'function' && deps.eatHeld()) && await eatAny(bot)) { emit({ type: 'survival', action: 'eat' }); return 'eat'; }
  if (hold) return null;   // pas de chasse hors du trou
  // `hunt: false` (23/12) : un minage ou un escalier tient le pathfinder. `pvp.attack` n'attend rien et lui vole chaque but
  // (rdvp1/NethBot3 : 22 trajets coupés sur 25). La bête toute proche passe par la coupure propre (grazeCutTick).
  if (deps.hunt !== false && needHunt(bot)) {
    const prey = nearestPassive(bot, 24);
    if (prey) {
      const w = bestWeapon(bot);
      if (w) { try { await bot.equip(w, 'hand'); } catch (e) {} }
      try { bot.pvp.attack(prey); } catch (e) { swallow('survival:hunt', e); }
      emit({ type: 'survival', action: 'hunt', target: prey.name });
      return 'hunt';
    }
  }
  return null;
}

module.exports = {
  combatDecision, isArmored, nearbyHostiles, hasFood, needHunt, nearestPassive, eatAny, survivalTick, lavaNearby,
  hasFleeOnly, armorPoints, weaponDamage, combatCapability,
  canDealWith, attackDamage, armorPieces, boldFightAdvised, BOLD_MIN_HEALTH, BOLD_NIGHT_MIN_HEALTH, FIGHT_COUNT_RADIUS, ATTACK_DAMAGE,
  SWARM_COUNT, LOW_HEALTH, SWARM_UNARMORED, LOW_HEALTH_UNARMORED, HUNT_HUNGER, EAT_HUNGER, CRITICAL_HUNGER,
  RAW_FOODS, PASSIVE_FOOD_MOBS, NEUTRAL_NO_PROVOKE,
  FLEE_ONLY_ALWAYS, FLEE_ONLY_LOWHP, FLEE_ONLY_LOWHP_THRESHOLD, REGEN_FOOD, NO_REGEN_HP_MARGIN,
};
