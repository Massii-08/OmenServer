'use strict';
const { swallow } = require('./swallow');
// Réflexes déterministes (ZÉRO appel LLM) : survie de base. Manger quand faim basse,
// fuir quand PV bas ou creeper proche, RIPOSTER quand attaqué au corps-à-corps (phase B).
// Pilotés par les events natifs de Mineflayer.

const { creeperPlan } = require('./creeper');
const { DUEL_MIN_HP } = require('./fightBreaker');
const { healEatWanted, EAT_LOCK_MS } = require('./eatSafe');

const HUNGER_THRESHOLD = 6;   // sur 20
const HEALTH_THRESHOLD = 6;   // sur 20
const CREEPER_RADIUS = 7;     // blocs — rayon de RECHERCHE ; la décision vient de creeper.creeperPlan
// Phase B (régen) : blessé, on mange dès que la faim ne permet plus la régen naturelle (≥18).
const HURT_HEALTH = 14;       // en dessous : on veut régénérer
const REGEN_FOOD = 17;        // en dessous de 18 la régen s'arrête → on remange
// FAIM ET FUITE (hard, Massii : 167 morts/3h dont beaucoup « starved to death while fighting » —
// un bot affamé fuyait au même seuil qu'un bot qui pouvait encore régénérer). Sous REGEN_FOOD
// chaque PV perdu en combat est DÉFINITIF tant qu'on n'a pas mangé → shouldFlee doit décrocher
// plus tôt. Partagé avec combatDecision (survival.js, même pattern que FLEE_ONLY_* plus bas :
// source canonique ici pour éviter la duplication / l'import circulaire).
const NO_REGEN_HP_MARGIN = 2; // PV de marge ajoutés au seuil de fuite quand food <= REGEN_FOOD

const FOODS = new Set([
  'bread', 'apple', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton',
  'cooked_cod', 'cooked_salmon', 'baked_potato', 'carrot', 'golden_carrot', 'melon_slice',
  'cooked_rabbit', 'beetroot', 'sweet_berries', 'mushroom_stew',
]);

// Hostiles au corps-à-corps qu'on RIPOSTE (phase B). PAS le creeper (fuite, il explose) ;
// le squelette tire à distance → riposte seulement s'il est déjà au contact (≤ MELEE_RADIUS).
const MELEE_HOSTILES = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'wither_skeleton',
  'spider', 'cave_spider', 'silverfish', 'slime', 'magma_cube', 'pillager', 'vindicator',
  'vex', 'witch', 'endermite', 'zombified_piglin', 'piglin', 'hoglin', 'bogged', 'breeze',
]);
const MELEE_RADIUS = 5;       // blocs — un assaillant au contact

// FLEE-ONLY (AltoClef getUniversallyDangerousMob) : hostiles trop dangereux pour le contact — on
// FUIT même en riposte (jamais de mêlée). wither_skeleton (effet Wither continu inannulable) TOUJOURS ;
// hoglin/zoglin (repousse impossible, te « mangent ») seulement si déjà bas en PV (<10). Riposter ces
// mobs pendant le branch-mine = cause documentée des morts Nether (T1 jamais bouclé). Source canonique
// (survival.js l'importe pour combatDecision) pour éviter la duplication / l'import circulaire.
// Sorcière (23/12) : elle garde ses distances, boit pour se soigner et chaque potion ignore l'armure.
// Warden (24/12) : 500 PV, 45 au contact, un cri qui traverse armure et bouclier. `survival fight warden` ×2 sur site7, ×16 sur site8, jamais un survivant.
// Cette liste-ci décide pour tous : le tick de survie, la riposte, le secours d'un équipier et sa couverture (index.js, isFleeOnlyMob).
const FLEE_ONLY_ALWAYS = new Set(['wither_skeleton', 'witch', 'warden']);
const FLEE_ONLY_LOWHP = new Set(['hoglin', 'zoglin']);
const FLEE_ONLY_LOWHP_THRESHOLD = 10;   // PV en dessous desquels hoglin/zoglin deviennent flee-only
/** Ce mob doit-il être fui plutôt que combattu au contact ? (pur, testable) */
function isFleeOnlyMob(name, health) {
  if (FLEE_ONLY_ALWAYS.has(name)) return true;
  return FLEE_ONLY_LOWHP.has(name) && health != null && health < FLEE_ONLY_LOWHP_THRESHOLD;
}

// Palier DÉFENSIF (hole C) : entre le seuil de fuite (6) et 10 PV — « avant le critique », on lève
// le bouclier / se repositionne au lieu de continuer à miner. La fuite possède la bande ≤ 6.
const DEFENSIVE_HEALTH = 10;  // sur 20 — plafond de la bande défensive (6,10]

// Tireurs à distance (hole D) : on RIPOSTE à distance (charger, viser) quand l'un nous canarde et
// qu'aucun assaillant mêlée n'est au contact. Bande [MELEE_RADIUS, 16] : au-delà du contact, dans
// la portée d'arc. (Au contact, c'est meleeAssailant qui les gère.)
const RANGED = new Set(['skeleton', 'stray', 'bogged']);
const RANGED_MIN = 6;         // blocs — au-delà du contact mêlée
const RANGED_MAX = 16;        // blocs — portée d'arc utile

// NOURRITURE DE DÉTRESSE (Massii 2026-07-26 : « j'ai l'impression qu'ils vont dans les cavernes
// sans bouffe » — 7 morts de faim mesurées sur les 20 premières minutes du run world_ax5, 2ᵉ cause
// de mort devant les chutes). Le bot tuait 13 zombies en 20 min et mourait de faim à côté du butin :
// `FOODS` ne contenait QUE du cuit, donc ni la chair putréfiée ni la viande crue.
// Un vrai joueur qui a faim mange sa viande crue et, à défaut, la chair putréfiée — quitte à
// encaisser la fringale. Mangée seulement en DERNIER RECOURS (le cuit passe toujours d'abord),
// et jamais rien de toxique (spider_eye/poisonous_potato/pufferfish exclus volontairement).
const EMERGENCY_FOODS = new Set([
  'rotten_flesh',
  'beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cod', 'salmon', 'tropical_fish',
  'potato', 'dried_kelp', 'glow_berries', 'cookie', 'pumpkin_pie', 'honey_bottle',
  'suspicious_stew', 'beetroot_soup', 'rabbit_stew',
]);

// Dernier recours PARMI la détresse (22/10) : le poulet cru (30 % de chance de Faim) et la chair
// putréfiée (80 %) affament en partie ce qu'ils nourrissent — on mange d'abord le bœuf / porc /
// mouton crus, puis le poulet, puis la chair. Jamais l'inverse : un bot qui avale son poulet cru avec
// un steak cru en poche perd des points de faim pour rien.
const LAST_RESORT_FOODS = ['chicken', 'rotten_flesh'];

/** Ce qu'on mange, dans l'ordre : cuit → détresse sûre → poulet cru → chair putréfiée. (pur) */
function pickFood(items) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  return list.find((it) => FOODS.has(it.name))
    || list.find((it) => EMERGENCY_FOODS.has(it.name) && !LAST_RESORT_FOODS.includes(it.name))
    || LAST_RESORT_FOODS.map((n) => list.find((it) => it.name === n)).find(Boolean)
    || null;
}

/**
 * Faut-il manger MAINTENANT ? Faim basse — OU blessé (≤ 14 PV) et la faim ne permet plus la régen
 * (< 18). Le second cas est celui qui tuait au chrono du 22/10 : PV bas, faim 13-17, nourriture en
 * poche, et le filet de index.js ne regardait que la faim ≤ 8. (pur)
 */
function eatWanted({ food, health } = {}) {
  if (typeof food !== 'number' || Number.isNaN(food)) return false;
  if (food <= HUNGER_THRESHOLD) return true;
  // 24/10 : « blessé » = sous 16 PV (eatSafe.HEAL_HP) — à 15 PV et faim 17 le bot ne régénérait pas.
  return healEatWanted({ health, food });
}

/** Mange si faim basse — OU si blessé et que la faim ne permet plus la régen (phase B). */
async function tryEat(bot) {
  if (bot.food == null) return false;
  if (!eatWanted({ food: bot.food, health: bot.health })) return false;
  const items = (bot.inventory && bot.inventory.items()) || [];
  // Le CUIT d'abord, la détresse ensuite : on ne gâche pas un steak cuit pour de la chair putréfiée,
  // mais on ne meurt pas de faim avec de la viande crue en poche.
  const food = pickFood(items);
  if (!food) return false;
  // Verrou de bouchée (24/10, eatSafe) : un equip/dig étranger pendant la consommation fait finir
  // `consume()` SANS manger (heldItemChanged). Les wrappers d'index.js (wireEatLock) le respectent.
  bot._eatLockUntil = Date.now() + EAT_LOCK_MS;
  try {
    await bot.equip(food, 'hand');
    await bot.consume();
  } finally { bot._eatLockUntil = 0; }
  return true;
}

/** Vrai s'il faut fuir : PV bas (relevé si affamé, cf. NO_REGEN_HP_MARGIN) OU creeper à fuir / à
 *  s'écarter (creeper.creeperPlan : gonfle à ≤ 7, ou calme à ≤ 4 — un creeper calme plus loin n'est
 *  pas une raison de fuir, AltoClef 20/10). */
function shouldFlee(bot, { duel = false, lastStand = false } = {}) {
  // DUEL CONTRE UN ZOMBIE (23/10, fightBreaker.isZombieDuel) : on riposte jusqu'à DUEL_MIN_HP, sans la
  // marge de faim — fuir un zombie collé finissait en mort (7/7 à 6-12 PV sous terre). Le creeper reste
  // évalué plus bas (un duel n'en compte aucun dans les parages, mais la vérification ne coûte rien).
  // food absent/undefined → seuil INCHANGÉ (rétro-compat totale). Sous REGEN_FOOD (régén coupée)
  // chaque PV perdu est définitif tant qu'on n'a pas mangé → on décroche NO_REGEN_HP_MARGIN PV plus tôt.
  const lowHealth = (bot.food != null && bot.food <= REGEN_FOOD) ? HEALTH_THRESHOLD + NO_REGEN_HP_MARGIN : HEALTH_THRESHOLD;
  // DERNIER CARRÉ (25/10, fightBreaker.isLoneZombieContact) : zombie seul et collé → fuir sur PV bas, c'est
  // lui tendre le dos (6 abandons sur 7 → mort en ≤ 20 s). Le creeper, lui, reste évalué ci-dessous.
  const tooLow = lastStand ? false
    : duel ? (bot.health != null && bot.health < DUEL_MIN_HP) : (bot.health != null && bot.health <= lowHealth);
  if (tooLow) return true;
  const self = (bot.entity && bot.entity.position) || { x: 0, y: 0, z: 0 };
  const creeper = bot.nearestEntity((e) => {
    if (!e || (e.type !== 'mob' && e.type !== 'hostile') || e.name !== 'creeper' || !e.position) return false;
    if (typeof e.position.distanceTo === 'function' && e.position.distanceTo(self) > CREEPER_RADIUS) return false;
    const plan = creeperPlan(e, self);
    return plan === 'flee' || plan === 'step_away';
  });
  return !!creeper;
}

/** Hostile mêlée au contact (≤ radius, défaut MELEE_RADIUS) — la cible de riposte. null sinon.
 *  radius configurable : le MAPPEUR ne riposte qu'à portée de coup (3) — sinon il fuit. */
function meleeAssailant(bot, radius = MELEE_RADIUS) {
  const self = (bot.entity && bot.entity.position) || null;
  if (!self || typeof bot.nearestEntity !== 'function') return null;
  return bot.nearestEntity((e) => {
    if (!e || (e.type !== 'mob' && e.type !== 'hostile') || !MELEE_HOSTILES.has(e.name) || !e.position) return false;
    if (typeof e.position.distanceTo === 'function') return e.position.distanceTo(self) <= radius;
    const d = Math.sqrt((e.position.x - self.x) ** 2 + (e.position.y - self.y) ** 2 + (e.position.z - self.z) ** 2);
    return d <= radius;
  });
}

/** Hostile (non creeper) À PORTÉE DE COUP — la cible d'une frappe sur place (abri tenu). null sinon. */
const HOLD_STRIKE_RADIUS = 3.5;
const HOLD_STRIKE_EVERY_MS = 1000;
function contactFoe(bot, radius = HOLD_STRIKE_RADIUS) {
  const self = (bot.entity && bot.entity.position) || null;
  if (!self || typeof bot.nearestEntity !== 'function') return null;
  return bot.nearestEntity((e) => {
    if (!e || (e.type !== 'mob' && e.type !== 'hostile') || e.name === 'creeper' || e.name === 'warden' || !e.position) return false;
    if (typeof e.position.distanceTo === 'function') return e.position.distanceTo(self) <= radius;
    return Math.hypot(e.position.x - self.x, e.position.y - self.y, e.position.z - self.z) <= radius;
  });
}

/** Tireur à distance (squelette/stray/bogged) dans la bande [RANGED_MIN, RANGED_MAX] blocs — la
 *  cible d'une riposte à distance. null sinon. Au contact (< RANGED_MIN) → géré par meleeAssailant. */
function rangedThreat(bot) {
  const self = (bot.entity && bot.entity.position) || null;
  if (!self || typeof bot.nearestEntity !== 'function') return null;
  return bot.nearestEntity((e) => {
    if (!e || (e.type !== 'mob' && e.type !== 'hostile') || !RANGED.has(e.name) || !e.position) return false;
    const d = (typeof e.position.distanceTo === 'function')
      ? e.position.distanceTo(self)
      : Math.sqrt((e.position.x - self.x) ** 2 + (e.position.y - self.y) ** 2 + (e.position.z - self.z) ** 2);
    return d >= RANGED_MIN && d <= RANGED_MAX;
  });
}

/**
 * Squelette (tireur) qui DICTE la réponse (skeletonResponse.js, 22/10) : le tireur le plus proche à
 * ≤ RANGED_MAX blocs, contact compris — à condition qu'aucun hostile de MÊLÉE (zombie, araignée…) ne
 * soit collé (≤ radius) ni qu'un creeper soit à ≤ CREEPER_RADIUS (ces cas gardent la logique
 * historique : décrocher / s'écarter). null sinon.
 */
function skeletonThreat(bot, radius = MELEE_RADIUS) {
  const self = (bot && bot.entity && bot.entity.position) || null;
  if (!self || typeof bot.nearestEntity !== 'function') return null;
  const dist = (e) => (typeof e.position.distanceTo === 'function')
    ? e.position.distanceTo(self)
    : Math.sqrt((e.position.x - self.x) ** 2 + (e.position.y - self.y) ** 2 + (e.position.z - self.z) ** 2);
  const isHostile = (e) => e && (e.type === 'mob' || e.type === 'hostile') && e.position;
  const blocker = bot.nearestEntity((e) => {
    if (!isHostile(e)) return false;
    if (e.name === 'creeper') return dist(e) <= CREEPER_RADIUS;
    return MELEE_HOSTILES.has(e.name) && !RANGED.has(e.name) && dist(e) <= radius;
  });
  if (blocker) return null;
  return bot.nearestEntity((e) => isHostile(e) && RANGED.has(e.name) && dist(e) <= RANGED_MAX) || null;
}

const OXYGEN_THRESHOLD = 5;   // sur 20 — en dessous : urgence remonter
const SURFACE_RELEASE_O2 = 15;   // hystérésis : air franchement revenu
const SURFACE_MAX_MS = 8000;     // au-delà, on relâche QUOI QU'IL ARRIVE (cf. shouldReleaseSurfacing)

/**
 * Faut-il désarmer le verrou de remontée (saut maintenu + pathfinder annulé) ? (pur)
 *
 * Le relâchement ne pouvait venir QUE de l'event `breath`, et seulement au-dessus de 15 d'oxygène.
 * Entre le seuil d'alerte (5) et 15 aucune branche ne s'exécutait : `surfacing` restait vrai, le
 * saut restait armé et le pathfinder restait à `setGoal(null)` — le bot sautait sur place à vie
 * (vécu live 26/07, NethBot3 : « il saute en continu sans rien faire d'autre »).
 *
 * Deux sorties : l'air est franchement revenu, OU le verrou est trop vieux. Ce second filet rend
 * le blocage IMPOSSIBLE : s'il se noie encore, le prochain `breath` le ré-arme aussitôt.
 */
function shouldReleaseSurfacing({ o2, sinceMs, releaseO2 = SURFACE_RELEASE_O2, maxMs = SURFACE_MAX_MS } = {}) {
  if (o2 == null) return true;                       // état inconnu → jamais de verrou aveugle
  if (o2 >= releaseO2) return true;
  return (sinceMs || 0) >= maxMs;
}
const DROWN_CRITICAL = 2;     // sur 20 — quasi-noyade : rescue IMMÉDIAT (bypass le gate 2-épisodes), bug #4

/** Branche les réflexes sur le bot. opts: { emit, fleeFrom, attack, onWaterStuck, now } injectables.
 *  attack(target) : riposte (phase B) — fourni par index.js (équipe la meilleure arme + pvp).
 *  onWaterStuck() : appelé quand le bot BARBOTE (≥4 épisodes de surfacing en 90 s) — le réflexe
 *  oxygène le fait flotter mais rien ne le SORT de l'eau (vécu V3Res1/4 : 199 épisodes en 30 min
 *  pendant le kit, et une noyade sous plafond d'aquifère). Cooldown 60 s entre invocations. */
function installReflexes(bot, opts = {}) {
  const emit = opts.emit || (() => {});
  const flee = opts.fleeFrom || (() => {});
  const attack = opts.attack || null;
  const onWaterStuck = opts.onWaterStuck || null;
  // swimHeld() : une nage de sortie (escapeWater) tient les commandes → l'oxygène revenu ne relâche pas SON jump.
  const swimHeld = () => { try { return typeof opts.swimHeld === 'function' && !!opts.swimHeld(); } catch (e) { return false; } };
  // onCover(shooter) : se masquer d'un TIREUR au lieu de fuir à découvert (cf. le bloc shouldFlee).
  // Optionnel — non fourni ⇒ ancien comportement (fuite) intact.
  const onCover = opts.onCover || null;
  const now = opts.now || Date.now;
  // DÉLAI DE RÉACTION humain (anti-tell #3 : 0 ms = aimbot/ban). reactionMs() → ms avant
  // l'ACTION physique (manger/fuir/riposter/murer) ; schedule(fn,ms) = minuterie (injectables).
  // Défaut 0 → exécution SYNCHRONE (rétro-compat tests) ; index.js passe un vrai délai humain.
  const schedule = opts.schedule || ((fn, ms) => setTimeout(fn, ms));
  const reactionMs = opts.reactionMs || (() => 0);
  const act = (fn) => { const ms = reactionMs() || 0; if (ms > 0) schedule(fn, ms); else fn(); };
  let fleeing = false;
  let surfacing = false;
  let surfacingAt = 0;      // quand le verrou de remontée a été armé (cf. shouldReleaseSurfacing)
  let lastHealth = null;
  let fighting = false;
  let surfaceEpisodes = [];     // timestamps des débuts d'épisode de surfacing
  let lastRescue = -Infinity;   // -∞ : le 1er rescue n'est jamais bloqué par le cooldown

  const onPanic = opts.onPanic || null;
  const onDefensive = opts.onDefensive || null;
  const onRanged = opts.onRanged || null;
  // Mode MAPPEUR (Massii live 2026-07-15) : riposte mêlée seulement À PORTÉE DE COUP (meleeRadius 3)
  // et, canardé à distance, FUIT au lieu de riposter (preferFlee).
  const meleeRadius = opts.meleeRadius != null ? opts.meleeRadius : MELEE_RADIUS;
  const preferFlee = !!opts.preferFlee;
  // TENIR SA CASE (live 22/10, NethBot1 session 206) : `holdPosition()` vrai = le bot est enterré dans son
  // abri (index.js : shelterHold). Fuir, se couvrir à découvert ou poursuivre un mob (pvp) l'en sortirait —
  // vécu : `dig_in → reflex fight → teleported dist:6 → reflex flee → teleported dist:8 → mort`. On frappe
  // SUR PLACE (`strikeInPlace`, sans poursuite) ce qui est au contact ; manger / murer / bouclier restent.
  const holdPosition = typeof opts.holdPosition === 'function' ? opts.holdPosition : null;
  // DISJONCTEUR (22/10, fightBreaker.js) : `canEngage({foe, health})` → {ok, reason}. Refus (abandon de
  // combat récent, PV trop bas pour le nombre) → on FUIT au lieu de riposter. `onFlee({ok, refused})`
  // rend le résultat de cette fuite au disjoncteur (test « acculé »). Absents → comportement inchangé.
  const canEngage = typeof opts.canEngage === 'function' ? opts.canEngage : null;
  const onFlee = typeof opts.onFlee === 'function' ? opts.onFlee : null;
  // RÉPONSE AU SQUELETTE (22/10, skeletonResponse.js) : `onSkeleton(shooter, from)` — from ∈ flee |
  // riposte | ranged. Fourni ⇒ face à un tireur sans mêlée collée, les réflexes ne fuient plus à
  // découvert : index.js décide rush / cover / block / flee. Absent ⇒ comportement inchangé.
  const onSkeleton = typeof opts.onSkeleton === 'function' ? opts.onSkeleton : null;
  const skel = () => (onSkeleton ? skeletonThreat(bot, meleeRadius) : null);
  const strikeInPlace = typeof opts.strikeInPlace === 'function' ? opts.strikeInPlace : null;
  // DUEL CONTRE UN ZOMBIE (23/10) : `isDuel()` vrai = un seul hostile proche, de la famille zombie, et une
  // arme ≥ épée de pierre (index.js : _fightSituation). Absent / erreur → pas de duel (comportement inchangé).
  const isDuel = typeof opts.isDuel === 'function' ? opts.isDuel : null;
  // DERNIER CARRÉ (25/10) : `isLastStand()` vrai = un seul hostile, zombie, à portée de coup. Absent → inchangé.
  const isLastStand = typeof opts.isLastStand === 'function' ? opts.isLastStand : null;
  // PAS DE BOUCHÉE AU CONTACT (26/10) : `eatBlocked()` vrai = on se bat au contact (index.js). Absent → inchangé.
  const eatBlocked = typeof opts.eatBlocked === 'function' ? opts.eatBlocked : null;
  const panicCooldownMs = opts.panicCooldownMs != null ? opts.panicCooldownMs : 8000;
  const defensiveCooldownMs = opts.defensiveCooldownMs != null ? opts.defensiveCooldownMs : 6000;
  let lastPanic = -Infinity;    // -∞ : le 1er panic n'est jamais bloqué par le cooldown
  let lastPanicHealth = null;   // PV au dernier panic — re-tire plus vite si ça rebaisse (attaque soutenue)
  let lastDefensive = -Infinity; // idem : 1er palier défensif jamais bloqué
  const react = () => {
    // manger : décision synchrone, ACTION après le délai de réaction humain.
    // PAS DE BOUCHÉE AU CONTACT (26/10, eatSafe.combatEatBlocked via `eatBlocked()`) : 1,6 s sans frapper face
    // à un zombie collé l'achevait (NethBot3, fer complet). Évalué APRÈS le délai de réaction (situation fraîche).
    act(() => {
      let blocked = false;
      try { blocked = !!(eatBlocked && eatBlocked()); } catch (e) { blocked = false; }
      if (blocked) return;
      tryEat(bot).then((ate) => { if (ate) emit({ type: 'reflex', action: 'eat' }); }).catch((e) => { swallow('reflex:eat', e); });
    });
    // PANIC WALL (Massii survie mobs) : PV critiques → en plus de fuir, se MURER (poser des
    // blocs autour) pour casser le contact mêlée et manger à l'abri. Cooldown panicCooldownMs (8 s
    // par défaut). Sous ATTAQUE SOUTENUE (les PV ont rebaissé depuis le dernier mur) on re-mure
    // deux fois plus vite (panicCooldownMs/2) : le mur précédent a percé, faut re-colmater.
    if (onPanic && bot.health != null && bot.health <= HEALTH_THRESHOLD) {
      const t = now();
      // Cooldown configurable (hole C : 8 s vs 20 s d'origine) ; sous attaque soutenue (PV rebaissés
      // depuis le dernier mur) on re-mure 2× plus vite. act() = délai de réaction humain (anti-tell
      // paquet 1 ; 0 ms en test → synchrone).
      const sustained = lastPanicHealth != null && bot.health < lastPanicHealth;
      const cd = sustained ? panicCooldownMs / 2 : panicCooldownMs;
      if (t - lastPanic >= cd) {
        lastPanic = t; lastPanicHealth = bot.health;
        act(() => { try { onPanic(); } catch (e) { swallow('reflex:panic', e); } });
      }
    }
    // PALIER DÉFENSIF (hole C) : bande (HEALTH_THRESHOLD, DEFENSIVE_HEALTH] PV — avant le critique,
    // lever le bouclier / se repositionner. Au-dessus du seuil de fuite (la fuite possède ≤ seuil),
    // en dessous de DEFENSIVE_HEALTH. Cooldown defensiveCooldownMs (6 s). Cible = assaillant mêlée
    // OU tireur à distance le plus pressant. act() = délai de réaction humain (anti-tell paquet 1).
    if (onDefensive && bot.health != null && bot.health <= DEFENSIVE_HEALTH && bot.health > HEALTH_THRESHOLD) {
      const t = now();
      if (t - lastDefensive >= defensiveCooldownMs) {
        lastDefensive = t;
        const threat = meleeAssailant(bot) || rangedThreat(bot) || null;
        act(() => { try { onDefensive(threat); } catch (e) { swallow('reflex:defensive', e); } });
      }
    }
    let hold = false;
    try { hold = !!(holdPosition && holdPosition()); } catch (e) { hold = false; }
    if (hold) {
      fleeing = false;
      const foe = contactFoe(bot);
      if (foe && strikeInPlace && !fighting) {
        fighting = true;
        emit({ type: 'reflex', action: 'hold_strike', mob: foe.name });
        act(() => { try { strikeInPlace(foe); } catch (e) { swallow('reflex:strike', e); } });
        setTimeout(() => { fighting = false; }, HOLD_STRIKE_EVERY_MS);
      }
      lastHealth = bot.health;
      return;
    }
    let duel = false;
    try { duel = !!(isDuel && isDuel()); } catch (e) { duel = false; }
    let lastStand = false;
    try { lastStand = !!(isLastStand && isLastStand()); } catch (e) { lastStand = false; }
    if (shouldFlee(bot, { duel, lastStand })) {
      // COUVERT PLUTÔT QUE FUITE face à un TIREUR (autopsie live world_ax4 25/07 : CHAQUE mort
      // était précédée d'un `reflex: flee` — ils fuyaient et mouraient quand même, le squelette
      // pesant 52 des 103 morts). Fuir un archer à découvert, c'est courir dans sa ligne de tir
      // (portée d'arc 16 blocs) : on encaisse tout le trajet. Un tireur qui ne voit plus sa cible
      // CESSE de tirer → se masquer domine strictement la fuite. Condition : aucun assaillant au
      // CONTACT (contre un zombie collé, un muret ne protège de rien — là il faut décrocher).
      const shooterOnly = onCover && !meleeAssailant(bot, meleeRadius) ? rangedThreat(bot) : null;
      const sk = skel();
      if (!fleeing) {
        fleeing = true;
        if (sk) {
          emit({ type: 'reflex', action: 'skeleton', from: 'flee', mob: sk.name });
          act(() => { try { onSkeleton(sk, 'flee'); } catch (e) { swallow('reflex:skeleton', e); } });
        } else if (shooterOnly) {
          emit({ type: 'reflex', action: 'cover', mob: shooterOnly.name });
          act(() => { try { onCover(shooterOnly); } catch (e) { swallow('reflex:cover', e); } });
        } else {
          emit({ type: 'reflex', action: 'flee' });
          act(() => { try { flee(bot); } catch (e) { swallow('reflex:flee', e); } });
        }
      }
      lastHealth = bot.health;
      return;
    }
    fleeing = false;
    // RIPOSTE (phase B) : PV en baisse (on vient d'être frappé), pas en zone de fuite, et un
    // hostile mêlée au contact → on se défend au lieu d'encaisser en minant. Creeper exclu
    // (shouldFlee le gère). Un seul déclenchement par assaut (anti-spam : fighting).
    const hurting = bot.health != null && lastHealth != null && bot.health < lastHealth;
    if (attack && hurting) {
      const foe = meleeAssailant(bot, meleeRadius);
      const skFoe = foe && RANGED.has(foe.name) ? skel() : null;
      if (skFoe) {
        // Squelette au contact : ni la porte d'engagement (refus → fuite dans son dos) ni la riposte
        // aveugle — skeletonResponse tranche (le plus souvent : rush, il est déjà à portée de coup).
        if (!fighting) {
          fighting = true;
          emit({ type: 'reflex', action: 'skeleton', from: 'riposte', mob: skFoe.name });
          act(() => { try { onSkeleton(skFoe, 'riposte'); } catch (e) { swallow('reflex:skeleton', e); } });
          setTimeout(() => { fighting = false; }, 2000);
        }
      } else if (foe && isFleeOnlyMob(foe.name, bot.health)) {
        // FLEE-ONLY : assaillant trop dangereux au contact (wither_skeleton / hoglin bas-PV) → FUIR
        // au lieu de riposter (riposter = mort à petit feu / se faire manger, cause morts Nether).
        if (!fleeing) { fleeing = true; emit({ type: 'reflex', action: 'flee', reason: 'flee_only', mob: foe.name }); act(() => { try { flee(bot); } catch (e) { swallow('reflex:flee', e); } }); }
      } else if (foe && !fighting && canEngage && (() => {
        let g = null;
        try { g = canEngage({ foe, health: bot.health }); } catch (e) { g = null; }
        if (!g || g.ok !== false) return false;
        // Refusé : fuir (une fois par épisode, comme les autres fuites du réflexe).
        if (!fleeing) {
          fleeing = true;
          emit({ type: 'reflex', action: 'flee', reason: g.reason || 'refused', mob: foe.name });
          act(() => {
            let ok = null;
            try { ok = flee(bot); } catch (e) { ok = false; }
            if (onFlee) { try { onFlee({ ok: ok !== false, refused: g.reason || 'refused' }); } catch (e) {} }
          });
        }
        return true;
      })()) {
        // refus traité ci-dessus
      } else if (foe && !fighting) {
        fighting = true;
        emit(duel ? { type: 'reflex', action: 'fight', mob: foe.name, duel: true } : { type: 'reflex', action: 'fight', mob: foe.name });
        act(() => { try { attack(foe); } catch (e) { swallow('reflex:attack', e); } });   // riposte après le temps de réaction
        // re-autorise une riposte après 5 s (le pvp plugin poursuit la cible entre-temps)
        setTimeout(() => { fighting = false; }, 5000);
      } else if (!foe && !fighting && preferFlee) {
        // MAPPEUR canardé sans assaillant au contact → il S'ÉCHAPPE (pas de riposte ranged).
        if (!fleeing) { fleeing = true; emit({ type: 'reflex', action: 'flee' }); act(() => { try { flee(bot); } catch (e) { swallow('reflex:flee', e); } }); }
      } else if (onRanged && !foe && !fighting) {
        // RIPOSTE À DISTANCE (hole D) : on encaisse mais AUCUN assaillant mêlée au contact → un
        // tireur nous canarde. La riposte mêlée est PRIORITAIRE ; le ranged n'est traité que sans
        // contact (foe == null).
        const shooter = rangedThreat(bot);
        const sk = shooter ? skel() : null;
        if (sk) {
          fighting = true;
          emit({ type: 'reflex', action: 'skeleton', from: 'ranged', mob: sk.name });
          act(() => { try { onSkeleton(sk, 'ranged'); } catch (e) { swallow('reflex:skeleton', e); } });
          setTimeout(() => { fighting = false; }, 2000);
        } else if (shooter) {
          fighting = true;
          try { onRanged(shooter); emit({ type: 'reflex', action: 'fight_ranged', mob: shooter.name }); } catch (e) { swallow('reflex:ranged', e); }
          setTimeout(() => { fighting = false; }, 5000);
        }
      }
    } else if (onRanged && hurting && !preferFlee) {
      // Pas de skill mêlée fourni mais une riposte ranged l'est : on encaisse → on riposte au tireur.
      const shooter = rangedThreat(bot);
      if (shooter && !fighting) {
        fighting = true;
        try { onRanged(shooter); emit({ type: 'reflex', action: 'fight_ranged', mob: shooter.name }); } catch (e) { swallow('reflex:ranged', e); }
        setTimeout(() => { fighting = false; }, 5000);
      }
    }
    lastHealth = bot.health;
  };

  // Anti-noyade (vu live HarvT7 : drowned ×3 — pathfinder traverse l'eau, flee sous l'eau → air
  // épuisé). Air bas → on coupe TOUT goal (la traversée/le flee) et on remonte (jump). PRIORITAIRE
  // sur les autres réflexes : un mort ne fuit plus.
  const breathe = () => {
    const o2 = bot.oxygenLevel;
    if (o2 == null) return;
    if (o2 <= OXYGEN_THRESHOLD) {
      if (!surfacing) {
        surfacing = true;
        surfacingAt = now();
        try { bot.pathfinder && bot.pathfinder.setGoal && bot.pathfinder.setGoal(null); } catch (e) {}
        try { bot.setControlState && bot.setControlState('jump', true); } catch (e) {}
        emit({ type: 'reflex', action: 'surface' });
        // BARBOTAGE : épisodes répétés = le bot flotte sans sortir → évasion d'eau musclée.
        // Seuil 2 (vécu V3Res1 : noyade ×3 en 7 min — chaque épisode est une quasi-noyade,
        // attendre le 4e laissait mourir sous les plafonds d'aquifère).
        const t = now();
        surfaceEpisodes.push(t);
        surfaceEpisodes = surfaceEpisodes.filter((x) => t - x <= 90000);
        if (onWaterStuck && surfaceEpisodes.length >= 2 && t - lastRescue >= 20000) {
          lastRescue = t;
          surfaceEpisodes = [];
          emit({ type: 'reflex', action: 'water_rescue' });
          try { onWaterStuck(); } catch (e) { swallow('reflex:water', e); }
        }
      }
      // EMERGENCY (bug #4, aquifère COUVERT, vécu ResBot3 keepInv=false) : oxygène CRITIQUE → rescue
      // IMMÉDIAT, bypass le gate 2-épisodes/20s (l'index.js onWaterStuck warpe de suite à cet O2).
      // Cooldown court (3 s) anti-spam. Sans ça : noyade avant le warp 3-strikes → perte pioche → starve.
      if (onWaterStuck && o2 <= DROWN_CRITICAL && now() - lastRescue >= 3000) {
        lastRescue = now();
        emit({ type: 'reflex', action: 'water_rescue', emergency: true });
        try { onWaterStuck(); } catch (e) { swallow('reflex:water', e); }
      }
    } else if (surfacing && shouldReleaseSurfacing({ o2, sinceMs: now() - surfacingAt })) {
      surfacing = false;
      if (!swimHeld()) { try { bot.setControlState && bot.setControlState('jump', false); } catch (e) {} }
    }
  };

  bot.on('health', react);
  bot.on('breath', breathe);
  // FILET INDÉPENDANT DE L'EVENT : une fois l'oxygène stable, plus aucun `breath` n'arrive — le
  // verrou ne pouvait donc pas se défaire tout seul (bot sautant sur place à vie, vécu 26/07).
  const _surfaceGuard = setInterval(() => {
    try {
      if (!surfacing) return;
      if (!shouldReleaseSurfacing({ o2: bot.oxygenLevel, sinceMs: now() - surfacingAt })) return;
      surfacing = false;
      if (bot.setControlState && !swimHeld()) bot.setControlState('jump', false);
      emit({ type: 'reflex', action: 'surface_released' });
    } catch (e) { /* filet : ne crash jamais */ }
  }, 1000);
  // unref : ce filet ne doit JAMAIS maintenir le processus en vie (sinon `node --test` ne
  // rend jamais la main — le faux bot des tests n'emet pas 'end').
  try { if (_surfaceGuard.unref) _surfaceGuard.unref(); } catch (e) {}
  try { bot.once('end', () => clearInterval(_surfaceGuard)); } catch (e) {}
  return { react, breathe };
}

module.exports = { skeletonThreat, pickFood, eatWanted, LAST_RESORT_FOODS, HURT_HEALTH, contactFoe, HOLD_STRIKE_RADIUS, shouldReleaseSurfacing, SURFACE_RELEASE_O2, SURFACE_MAX_MS, tryEat, shouldFlee, meleeAssailant, rangedThreat, installReflexes, isFleeOnlyMob, HUNGER_THRESHOLD, HEALTH_THRESHOLD, DEFENSIVE_HEALTH, OXYGEN_THRESHOLD, DROWN_CRITICAL, FOODS, EMERGENCY_FOODS, MELEE_HOSTILES, RANGED, FLEE_ONLY_ALWAYS, FLEE_ONLY_LOWHP, FLEE_ONLY_LOWHP_THRESHOLD, REGEN_FOOD, NO_REGEN_HP_MARGIN };
