'use strict';
// PRUDENCE ET FIABILITÉ D'ÉQUIPEMENT DU CARTOGRAPHE — décisions PURES (aucune dépendance
// mineflayer), consommées par index.js. Nées d'une mesure live (world_mn14, stats vanilla du
// serveur = source canonique) : les 3 cartographes concentrent LA MOITIÉ des morts de la flotte.
//   MapBot1  92 morts (squelette ×25, zombie ×15, creeper ×8)   MapBot2 79   MapBot3 70
//   les 5 ouvriers BLINDÉS meurent 2 à 4 fois moins.
// Et MapBot1 a `picked_up: iron_chestplate 1, iron_helmet 1` dans ses stats (pièces reçues d'un
// coéquipier) pendant que la présence le donne `armor:0` : il ne PORTE pas ce qu'il a en poche.
// Trois causes, trois décisions ici :
//   1. l'équipement rate en silence et n'est jamais re-tenté     → equipRetryPlan
//   2. une pièce fraîchement RAMASSÉE n'est portée qu'au prochain cycle → isEquipPickup
//   3. un cartographe NU voyage quand même la nuit               → mapperCaution
// (+ la raison d'échec de fonte, maillon du même pipeline d'armure : `armor_smelt reason:"?"`
//  vu en session vivante = un échec dont la cause est PERDUE → normalizeSmeltResult.)
//
// La section 6 (famine / ficelle, 18/08) élargit le module au-delà du cartographe : c'est la même
// famille de questions — « ai-je le droit de prendre ce risque, et à partir de quand ? ».
// `rodPlan` en est le SEUL import : une décision pure d'un module pur (skills/fish.js), consommée
// en LECTURE SEULE pour ne pas recopier ici la recette de la canne à pêche.
const { rodPlan } = require('./skills/fish');
const { tripFloorY } = require('./foodTrip');

// ─── 1) Prudence nocturne du cartographe ────────────────────────────────────────────────────────

// Sous 2 pièces portées, un cartographe de nuit est un cadavre en sursis (difficulté hard :
// un squelette le descend en quelques flèches). 2 pièces = le minimum pour encaisser le temps
// de fuir. Au-delà, il travaille : se terrer trop souvent mène à zéro carte.
const CAUTION_MIN_WORN = 2;

/**
 * PUR — que doit faire le cartographe MAINTENANT ?
 * sig = { worn: nb de pièces d'armure PORTÉES, isNight: bool|null (null = inconnu),
 *         hostilesNear: bool }
 * → 'shelter' (se terrer et attendre l'aube) | 'map' (cartographier).
 *
 * `isNight === null` (bot.time pas encore livré : juste après un spawn/une reconnexion, soit
 * exactement le moment où le bot est nu) → on retombe sur la présence d'hostiles, même patron
 * que `shouldShelter` (skills/shelter.js) face à un niveau de lumière inconnu. Un hostile proche
 * EN PLEIN JOUR ne justifie pas de se terrer : fuir/riposter est le rôle de survivalTick, et un
 * cartographe qui se terre de jour ne cartographie jamais.
 */
function mapperCaution(sig = {}) {
  const n = Number(sig && sig.worn);
  const worn = Number.isFinite(n) ? n : 0;
  if (worn >= CAUTION_MIN_WORN) return 'map';
  const night = (sig && sig.isNight) == null ? !!(sig && sig.hostilesNear) : !!sig.isNight;
  return night ? 'shelter' : 'map';
}

// ─── 1bis) Prudence nocturne du REGROUPEMENT post-mort (18/08, suite directe) ───────────────────
// Flagrant délit world_mn15 ~02:30 : 6 morts en 2 min AU MÊME POINT. Chaque mort → respawn →
// `/tpa` immédiat vers le groupe (--regroup) → bot téléporté NU, DE NUIT, dans le camp où les
// hostiles ont convergé → re-mort → re-tpa. Le regroupement (pensé pour la logistique de jour :
// entraide de lingots, cohésion de squad) devient un aimant à morts la nuit — il CONCENTRE les
// bots sans armure là où les hostiles convergent et COURT-CIRCUITE l'abri-si-nu (le bot se
// téléporte au lieu de s'abriter). Exactement le mécanisme de mapperCaution ; seul le vocabulaire
// de sortie change ('regroup' au lieu de 'map', puisque index.js appelle tryRegroup/trySquad, pas
// une boucle de cartographie). Délègue plutôt que de dupliquer : le seuil (CAUTION_MIN_WORN) et le
// traitement d'un signal isNight/hostilesNear inconnu ne doivent vivre qu'à UN endroit.
function regroupCaution(sig = {}) {
  return mapperCaution(sig) === 'shelter' ? 'shelter' : 'regroup';
}

// ─── 1ter) Marche de MIGRATION de nuit (18/08) ──────────────────────────────────────────────────
// Le verdict de zone ne LANCE plus de migration la nuit, mais un trek de 600-1200 blocs commencé au
// crépuscule finit en pleine nuit : un ouvrier à < 2 pièces qui continue de marcher en hard meurt,
// et sa mort fait échouer la migration (une des 5 causes du 917 départs → 72 arrivées). Même seuil
// que l'abri du cartographe (CAUTION_MIN_WORN, une seule source), mais la nuit doit être CONNUE :
// on ne coupe pas un trek en cours sur une supposition (`isNight` null = bot.time pas encore livré),
// à l'inverse de l'abri qu'on prend dès qu'un hostile rôde.
// → 'stop' (arrêter la marche proprement, juger l'arrivée telle quelle) | 'walk'.
function migrationCaution(sig = {}) {
  const n = Number(sig && sig.worn);
  const worn = Number.isFinite(n) ? n : 0;
  if (worn >= CAUTION_MIN_WORN) return 'walk';
  return (sig && sig.isNight === true) ? 'stop' : 'walk';
}

// ─── 1quater) DISCIPLINE DE NUIT (19/10 soir, run « de zéro » world_oct9) ───────────────────────
// 33 morts en 35 min, l'essentiel LA NUIT (13 squelettes, 11 zombies, 6 creepers, 3 araignées), flotte
// partie de zéro : personne n'a d'armure. Un joueur nu en hard passe la nuit dans un trou couvert, et le
// code avait ce trou (maybeNightShelter → shelterUntilDawn)… mais PLUSIEURS routines en tiraient le bot :
// le planner repartait couper du bois à côté de l'abri qu'un timer (squad) venait de creuser ; l'entraide
// de combat l'envoyait dans la bagarre d'un coéquipier ; la quête de nourriture et le trajet bois le
// promenaient ; et un abri raté ou interrompu armait l'écart « 1 abri / 10 min » → retour au travail en
// pleine nuit (NethBot1 : 4 morts d'affilée en reprenant `logs` après un abri `void_below` au respawn).
// `nightLockdown` est LE prédicat que toutes ces routines consultent : une seule définition, le seuil de
// l'abri du cartographe (CAUTION_MIN_WORN). À la différence de mapperCaution/regroupCaution, la nuit doit
// être CONNUE (`isNight === true`) — `null` (bot.time pas encore livré) → false, convention de
// migrationCaution : on ne fige pas un bot sur une supposition. Le cas « heure inconnue + hostiles »
// reste couvert là où il l'était (regroupCaution, plus large : tout lockdown y est un abri, test-pinné).
function nightLockdown(sig = {}) {
  if (!sig || sig.isNight !== true) return false;
  const n = _wornCount(sig.worn);
  const worn = Number.isFinite(n) ? n : 0;   // illisible = nu (prudent), comme mapperCaution
  return worn < CAUTION_MIN_WORN;
}

// Sous terre, la nuit ne change rien (il y fait noir jour et nuit) et shouldShelter y refuse l'abri par
// conception (Massii 16/07 : un mineur nu s'enterrait 10-13 min en boucle dans sa propre mine). Même
// seuil que maybeNightShelter (`y < 45`) : une seule frontière surface/sous-sol pour les deux.
const NIGHT_UNDERGROUND_Y = 45;
// …sauf pour les buts qui RAMÈNENT le bot à la surface ou le téléportent : bois (gatherLog → explore de
// surface ; il couvre logs/plank_buffer/armor_fuel/gift_planks), chasse (huntCook), récupération de
// pioche (ensurePick = /home safe + expédition bois), livraison d'armure (/tpa vers un cartographe).
// Sous terre la nuit, ceux-là attendent l'aube ; tout le reste (minage, craft, fonte) continue.
const NIGHT_SURFACE_SKILLS = new Set(['gatherLog', 'huntCook', 'ensurePick', 'deliverMapperArmor']);
// Mini-écart anti-boucle entre deux abris en lockdown (l'écart historique est de 10 min, 60 s forcé).
// Il protège d'une boucle chaude (abri qui échoue à l'instant : chunks pas encore chargés au respawn →
// `void_below`, rien à poser) sans interdire la REPRISE d'un abri interrompu (fuite, sauvetage, combat).
const NIGHT_SHELTER_GAP_MS = 20000;

/**
 * PUR — le planner, juste avant de lancer un skill, face à la discipline de nuit.
 * sig = { lockdown: bool (nightLockdown), y: altitude du bot, skill: nom du skill du but,
 *         shelterBusy: bool (un abri est déjà en cours, lancé par un autre appelant),
 *         inWater: bool, sinceShelterMs: ms depuis le DÉBUT du dernier abri, gapMs? }
 * → 'run'     : lancer le skill (hors lockdown — comportement inchangé —, ou sous terre hors surface) ;
 *   'shelter' : s'abriter AU LIEU du skill ;
 *   'wait'    : ne rien lancer, re-décider un peu plus tard (abri en cours, eau, mini-écart, but de
 *               surface sous terre, altitude inconnue).
 * Ordre des tests : en surface, l'abri en cours puis l'eau passent AVANT l'écart — on ne creuse ni un
 * 2e trou ni dans l'eau, quel que soit le temps écoulé. Dernier abri inconnu (NaN) → abri permis.
 */
function nightPlannerStep(sig = {}) {
  if (!sig || !sig.lockdown) return 'run';
  // `underground: true` (NUIT AU TRAVAIL, 21/10, nightWork.nightUnderground) : descendu en escalier et
  // scellé à ≥ 8 blocs sous la surface, même au-dessus de y 45 — même règle que le sous-sol historique.
  if (sig.underground === true) return NIGHT_SURFACE_SKILLS.has(sig.skill) ? 'wait' : 'run';
  const y = sig.y;
  if (!(typeof y === 'number' && Number.isFinite(y))) return 'wait';
  if (y < NIGHT_UNDERGROUND_Y) return NIGHT_SURFACE_SKILLS.has(sig.skill) ? 'wait' : 'run';
  if (sig.shelterBusy) return 'wait';
  if (sig.inWater) return 'wait';
  const gap = Number.isFinite(Number(sig.gapMs)) && sig.gapMs != null ? Number(sig.gapMs) : NIGHT_SHELTER_GAP_MS;
  const since = Number(sig.sinceShelterMs);
  if (sig.sinceShelterMs != null && Number.isFinite(since) && since < gap) return 'wait';
  return 'shelter';
}

// Un ré-abri (2e abri ou plus de la même nuit) est l'indice d'un abri INTERROMPU — c'est le compteur à
// lire en live. Tracé au plus une fois par minute, avec le cumul de la nuit.
const SHELTER_REENTER_EVENT_MS = 60000;

/**
 * PUR — comptabilité des abris d'une nuit de discipline (event `shelter_reenter`).
 * state = { night, shelters, lastEmitAt } | null (rendu par l'appel précédent, jamais muté)
 * sig = { night: identifiant de la nuit (bot.time.day — une nuit MC tient dans un même `day`), now }
 * → { state, reenter: ce nouvel abri est-il un ré-abri, count: ré-abris de la nuit, emit: tracer maintenant }
 */
function lockdownShelterNote(state, sig = {}) {
  const night = (sig && sig.night != null) ? sig.night : null;
  const now = Number(sig && sig.now) || 0;
  const fresh = !state || state.night !== night;
  const shelters = (fresh ? 0 : (Number(state.shelters) || 0)) + 1;
  const last = fresh ? 0 : (Number(state.lastEmitAt) || 0);
  const count = shelters - 1;
  const reenter = count > 0;
  const emit = reenter && (last === 0 || now - last >= SHELTER_REENTER_EVENT_MS);
  return { state: { night, shelters, lastEmitAt: emit ? now : last }, reenter, count, emit };
}

// ─── 2) Ré-essai d'équipement ───────────────────────────────────────────────────────────────────

// `bot.equip` échoue surtout EN MOUVEMENT (le serveur refuse le changement de slot pendant un
// déplacement ou un dig). D'où le protocole : couper le mouvement, souffler, re-tenter UNE fois.
const EQUIP_RETRY_WAIT_MS = 1500;
const EQUIP_MAX_ATTEMPTS = 2;      // 1 passe normale + 1 ré-essai à l'arrêt. Jamais plus :
                                   // s'acharner sur un équipement impossible fige le bot.
// `ensureArmor` est appelé très souvent (planner, timers, onPeriodic). Un équipement qui échoue
// DURABLEMENT (et pas juste parce que le bot marchait) transformerait le ré-essai en péage
// permanent : 1,5 s d'arrêt à CHAQUE appel. Deux ré-essais forcés ne sont donc jamais espacés de
// moins de ça — les échecs restent tous tracés, seule l'immobilisation est rationnée.
const EQUIP_RETRY_COOLDOWN_MS = 20000;

function _normEntry(f) {
  if (typeof f === 'string') return f ? { piece: f, dest: null, reason: null } : null;
  if (!f || !f.piece) return null;
  return { piece: f.piece, dest: f.dest != null ? f.dest : null, reason: f.reason != null ? f.reason : null };
}

/**
 * PUR — faut-il re-tenter les équipements ratés, et comment ?
 * failed = [{piece, dest?, reason?}] ou [nom]
 * opts = { attempt (1-based), maxAttempts, waitMs, now, lastRetryAt, cooldownMs }
 *   `now`+`lastRetryAt` (les DEUX, sinon pas de rationnement — rétro-compat) : espacement minimal
 *   entre deux ré-essais forcés, cf. EQUIP_RETRY_COOLDOWN_MS.
 * → { retry, pieces: [{piece,dest,reason}], waitMs, stopFirst, reason? }
 */
function equipRetryPlan(failed, opts = {}) {
  const attempt = Number(opts.attempt) || 1;
  const maxAttempts = Number(opts.maxAttempts) || EQUIP_MAX_ATTEMPTS;
  const no = (reason) => ({ retry: false, pieces: [], waitMs: 0, stopFirst: false, reason });
  const seen = new Set();
  const pieces = [];
  for (const f of (failed || [])) {
    const e = _normEntry(f);
    if (!e) continue;
    const k = e.piece + '|' + (e.dest || '');
    if (seen.has(k)) continue;
    seen.add(k);
    pieces.push(e);
  }
  if (!pieces.length) return no('nothing_failed');
  if (attempt >= maxAttempts) return no('max_attempts');
  const now = Number(opts.now);
  const last = Number(opts.lastRetryAt);
  const cooldownMs = opts.cooldownMs != null ? Number(opts.cooldownMs) : EQUIP_RETRY_COOLDOWN_MS;
  if (Number.isFinite(now) && Number.isFinite(last) && now - last < cooldownMs) return no('cooldown');
  return {
    retry: true,
    pieces,
    waitMs: opts.waitMs != null ? opts.waitMs : EQUIP_RETRY_WAIT_MS,
    stopFirst: true,
  };
}

// ─── 3) Ramassage → équipement éclair ───────────────────────────────────────────────────────────

// Débounce : un mineur ramasse des centaines d'items ; une rafale de ramassages ne doit déclencher
// QU'UNE passe d'équipement. Court quand même — la pièce doit être portée dans la foulée, pas au
// prochain onPeriodic (1 arrivée sur 10, MapBot1 mourait avant).
const PICKUP_EQUIP_DELAY_MS = 1000;
const _ARMOR_SUFFIX = /_(helmet|chestplate|leggings|boots)$/;

/** PUR — l'item ramassé vaut-il un équipement immédiat ? (pièce d'armure ou bouclier) */
function isEquipPickup(name) {
  if (typeof name !== 'string' || !name) return false;
  if (name === 'shield') return true;
  return _ARMOR_SUFFIX.test(name);
}

// ─── 4) Raison d'échec de fonte ─────────────────────────────────────────────────────────────────

/**
 * PUR — garantit une RAISON sur tout échec de fonte.
 * `smelt` (skills/smelt.js) rend `{ok: got >= want, got}` : SANS `reason` dès qu'il fond moins que
 * demandé. L'appelant émettait donc `armor_smelt ok:false reason:"?"` — un échec à la cause perdue,
 * sur le chemin qui fabrique l'armure. On distingue au moins « rien n'est sorti » (combustible
 * épuisé, input volé, four repris trop tôt) de « fonte partielle » (le four a produit, mais moins),
 * et on joint la quantité DEMANDÉE : « partial 2/3 » et « partial 2/8 » n'appellent pas la même
 * conclusion. Ne mute jamais l'entrée et n'écrase jamais une raison déjà posée par un chemin amont.
 */
function normalizeSmeltResult(r, want = 0) {
  if (r && r.ok) return r;
  if (!r) return { ok: false, reason: 'no_result', got: 0, want: Number(want) || 0 };
  if (r.reason) return r;
  const got = Number(r.got) || 0;
  return Object.assign({}, r, { ok: false, reason: got > 0 ? 'partial' : 'no_output', want: Number(want) || 0 });
}

// ─── 5) Réserve de faim pour le sprint (18/08, suite directe) ───────────────────────────────────

// Mesure live world_mn15 (stats vanilla, même source canonique que la section 1) : `sprint_one_cm`
// = 2,2 à 2,5 MILLIONS de cm (22-25 km) par bot en quelques heures, contre `walk_one_cm` ~10× moindre
// — un bot sprinte QUASI EN PERMANENCE, affamé ou pas. Le sprint augmente l'épuisement de faim ~4×
// (mécanique vanilla) ; sous faim ≤6 le SERVEUR coupe le sprint de force (movement.js
// SPRINT_MIN_FOOD/SPRINT_RESUME_FOOD — mécanique du sprint EN COURS, pas une décision de prudence)
// — mais le mal est fait AVANT d'atteindre ce plancher : la régénération de PV (hard) exige faim
// ≥18 (reflexes.js REGEN_FOOD=17), donc un bot qui sprinte jusqu'à 7 puis marche jusqu'à 6 n'a plus
// JAMAIS de réserve suffisante pour régénérer tant qu'il continue de bouger → morts « starved to
// death » en série (3 dans les 25 dernières minutes du run). Un vrai joueur affamé ARRÊTE de courir
// bien avant le plancher dur du serveur, pour garder une marge de manœuvre. `sprintAllowed` pose ce
// plancher PROACTIF, nettement au-dessus du plancher vanilla (12 contre 6/7), avec la même
// hystérésis « +2 » que movement.js pour éviter le clignotement. Vit ICI (pas dans movement.js)
// parce que c'est une question de PRUDENCE (garder une réserve pour plus tard), pas de mécanique de
// déplacement — même famille que mapperCaution/regroupCaution ci-dessus, pas que la mécanique pure
// de shouldSprint.
const SPRINT_HUNGER_FLOOR = 12;
const SPRINT_HUNGER_RESUME = SPRINT_HUNGER_FLOOR + 2;   // hystérésis : ne reprend qu'à 14, jamais pile 12

/**
 * PUR — le sprint reste-t-il autorisé du point de vue de la RÉSERVE de faim ? Orthogonal à
 * `shouldSprint` de movement.js (qui décide de la mécanique EN COURS : déplacement/sol/eau/dig/
 * sneak/plancher dur 6-7) — les deux se combinent en ET côté appelant, celui-ci coupe plus tôt.
 * sig = { food: 0-20|inconnu, curbed: bool (le sprint est déjà coupé par CETTE garde en ce moment,
 *         pour l'hystérésis — même rôle que `sprinting` dans shouldSprint) }
 * → false SEULEMENT si la faim est au plancher ou en dessous (et, si déjà coupé, tant qu'elle n'a
 *   pas atteint le seuil de reprise) ; true sinon, et TOUJOURS true si food est inconnu (rétro-
 *   compat : bot.food peut ne pas être livré juste après une connexion — ne jamais bloquer le
 *   sprint sur une donnée absente).
 * ⚠️ `typeof === 'number'` et PAS `Number(...)` : `Number(null) === 0` (piège JS classique) ferait
 * lire un `food` absent comme « 0, affamé » au lieu de « inconnu » — même idiome que shouldSprint
 * (movement.js : `typeof s.food === 'number' ? s.food : 20`).
 */
function sprintAllowed(sig = {}) {
  const hasFood = !!sig && typeof sig.food === 'number' && Number.isFinite(sig.food);
  if (!hasFood) return true;
  const food = sig.food;
  if (sig.urgent) return food > 6;                       // un creeper ou une horde aux trousses : on court (plancher du jeu)
  if (sig.curbed) return food >= SPRINT_HUNGER_RESUME;   // déjà coupé : ne reprend qu'à 14
  return food > SPRINT_HUNGER_FLOOR;                     // pas encore coupé : coupe dès 12
}

// ─── 6) FAMINE : aller chercher la FICELLE, et partir plus tôt (18/08, run world_mn15) ──────────
//
// La faim est devenue la cause de mort DOMINANTE : 5 « starved to death » en 10 minutes sur des
// bots pourtant BLINDÉS (4/5 en armure fer complète, épées) — ce n'est donc plus un problème de
// combat, c'est un problème d'ACQUISITION. La chaîne était rompue en bout de course :
//     faim → chasse (`no_prey` : la zone est chassée à mort depuis des heures)
//          → pêche  (`no_rod` ×444 : la canne coûte 3 bâtons + 2 FICELLES, il n'y a pas de ficelle)
//          → RIEN.
// La ficelle n'a qu'une source : l'ARAIGNÉE — qui, elle, pullule autour du camp (les bots la
// tuaient déjà quand ils étaient nus). D'où les deux décisions ci-dessous : la PORTE (qui a le
// droit d'aller la chercher) et le DÉCLENCHEUR (à partir de quand on part chercher à manger).

// On ne va chatouiller une araignée que BLINDÉ — et le plancher est le même que celui de la
// prudence nocturne (section 1) : sous 2 pièces portées, tout contact est un pari.
const STRING_HUNT_MIN_WORN = CAUTION_MIN_WORN;

/** Nombre de pièces portées, quelle que soit la forme reçue (nombre, Set, tableau) — NaN si
 *  indéchiffrable. index.js manipule `_wornArmor()` tantôt en Set, tantôt en `.size`, tantôt en
 *  tableau : `Number(new Set([...]))` vaut NaN et se lirait « 0, nu », rendant la porte
 *  définitivement fermée sans qu'aucune erreur ne le signale (piège #61). */
function _wornCount(worn) {
  if (worn == null) return NaN;
  if (typeof worn === 'number') return Number.isFinite(worn) ? worn : NaN;
  if (Array.isArray(worn)) return worn.length;
  if (typeof worn.size === 'number') return worn.size;
  return NaN;
}

/** Inventaire en LISTE `[{name,count}]`, qu'on l'ait reçu ainsi ou en carte `{nom: nombre}`
 *  (la forme que rend `buildCtxInv`). `rodPlan` n'itère que la liste — lui passer une carte lève
 *  un TypeError (objet nu non itérable), c'est-à-dire un crash au pire moment. */
function _asItemList(inventory) {
  if (!inventory) return [];
  if (Array.isArray(inventory)) return inventory;
  if (typeof inventory !== 'object') return [];
  if (typeof inventory[Symbol.iterator] === 'function') return [...inventory];
  return Object.keys(inventory).map((name) => ({ name, count: inventory[name] }));
}

/**
 * PUR — faut-il partir chasser l'araignée pour sa FICELLE ?
 * sig = { inventory: [{name,count}] | {nom: nombre}, worn: nb|Set|tableau de pièces PORTÉES,
 *         hasWeapon: bool }
 * → true SEULEMENT si les quatre conditions tiennent ensemble :
 *   1. pas de canne en poche              (sinon la pêche marche déjà)
 *   2. la canne n'est pas fabricable      (déficit de FICELLE, pas de bâtons — s'il manque des
 *      bâtons c'est du BOIS qu'il faut, une araignée n'en donne pas : `no_rod` ne veut pas dire
 *      « chasse l'araignée »)
 *   3. au moins 2 pièces d'armure PORTÉES
 *   4. une arme en poche                  (à mains nues : 1 dégât contre 5)
 * Le déficit est lu par `rodPlan` (skills/fish.js) et JAMAIS recalculé ici : la recette de la
 * canne ne doit vivre qu'à un seul endroit.
 */
function stringHuntNeeded(sig = {}) {
  if (!sig) return false;
  const plan = rodPlan(_asItemList(sig.inventory));
  if (!plan || !plan.missing || !(plan.missing.string > 0)) return false;
  const worn = _wornCount(sig.worn);
  if (!Number.isFinite(worn) || worn < STRING_HUNT_MIN_WORN) return false;
  return !!sig.hasWeapon;
}

// Partir chercher à manger AVANT le point de non-retour. Les filets existants ne se déclenchent
// qu'en urgence (faim ≤ 8 pour « mange ce que tu as », ≤ 6 pour la prudence de combat) — beaucoup
// trop tard pour une EXPÉDITION : à ce niveau la régénération est déjà coupée (< 18) et le bot
// meurt en route.
// 14 → 10 (23/12, integ4 : 4 quêtes dans les 9 premières minutes, 534 s pour presque rien, le bois et la pierre
// coupés à 14 et 12 de faim avec tous les PV). Entre 14 et 10, un bot indemne ne chasse qu'AU PASSAGE, entre deux
// buts (hungerFirst.grazeNow) ; la quête, qui coupe le but en cours, attend que la faim gêne vraiment.
const FOOD_RUN_HUNGER = 10;
const FOOD_RUN_HURT_HP = 10;                 // blessé (même seuil que hungerFirst.HURT_HP) : il faut régénérer
// Rationnement (même patron que le cooldown d'`equipRetryPlan`) : une quête de nourriture
// mobilise le bot plusieurs minutes ; la relancer en boucle le ferait tourner en rond au lieu de
// travailler — et une zone vidée de gibier ne se repeuple pas en trente secondes.
const FOOD_RUN_COOLDOWN_MS = 180000;
const FOOD_RUN_STARVING = 4;                 // famine (même seuil que foodGate.FAMINE_HUNGER)
const FOOD_RUN_STARVING_COOLDOWN_MS = 60000;
const FOOD_RUN_DYING_HP = 6;                 // = hungerFirst.DYING_HP

/**
 * PUR — faut-il lancer MAINTENANT une quête de nourriture (chasse/pêche/butin) ?
 * sig = { food: 0-20|inconnu, health (optionnel : blessé ≤ 10 → seuil relevé à 17), foodItems: nb d'items comestibles en poche (FOODS ∪ EMERGENCY_FOODS),
 *         now, lastRunAt, cooldownMs? }
 * → false si la faim est inconnue (`bot.food` n'est pas livré juste après une connexion : le lire
 *   via `Number(null) === 0` enverrait le bot chasser à chaque spawn), si elle est confortable, s'il
 *   reste quelque chose à manger (c'est alors au filet « manger » d'agir, pas à une chasse), ou si
 *   la dernière tentative est trop récente.
 * Un stock INCONNU est traité comme VIDE : une chasse de trop coûte quelques minutes, une mort de
 * faim coûte la session.
 */
function foodRunNeeded(sig = {}) {
  if (!sig) return false;
  if (!(typeof sig.food === 'number' && Number.isFinite(sig.food))) return false;
  // Blessé (≤ 10 PV ; < 16 jusqu'au 23/12 : une chute de 5 PV coupait le bois) sous 18 de faim (24/10) : la régénération est coupée DÈS 17, pas à 14 — un bot à
  // 2 PV et faim 17 sans rien en poche ne remonte jamais. La quête part (cooldown inchangé).
  const hurtNoRegen = typeof sig.health === 'number' && sig.health > 0 && sig.health <= FOOD_RUN_HURT_HP && sig.food < 18;
  if (sig.food > FOOD_RUN_HUNGER && !hurtNoRegen) return false;
  const stock = Number(sig.foodItems);
  if (Number.isFinite(stock) && stock > 0) return false;
  const now = Number(sig.now);
  const last = Number(sig.lastRunAt);
  let cooldownMs = sig.cooldownMs != null ? Number(sig.cooldownMs) : FOOD_RUN_COOLDOWN_MS;
  // AFFAMÉ (22/12) : quête ratée à faim 5, sourdine de 15 min, mort de faim 2 min plus tard en coupant du bois.
  // Et sous 6 PV sans régénération : il n'a plus que ça à faire (escp1/NethBot2, 1 PV, un but de montagne de 3 min).
  const dying = hurtNoRegen && sig.health < FOOD_RUN_DYING_HP;
  if (sig.food <= FOOD_RUN_STARVING || dying) cooldownMs = Math.min(cooldownMs, FOOD_RUN_STARVING_COOLDOWN_MS);
  if (Number.isFinite(now) && Number.isFinite(last) && last > 0 && now - last < cooldownMs) return false;
  return true;
}

// LE FILON ET LA CUISSON D'ABORD (24/12). 64 parties : 38 sorties sur 103 lâchaient un filon ou un four allumé avec plus de 8 PV et plus de
// 6 de faim ; 23 min, 21 fois sans rien rapporter. dixu3/NethBot2 4,71 : 20 PV, 9 de faim, coupé au premier bloc d'une grappe de dix.
const MEAL_HP = 8;
const MEAL_FIT_HP = 12;                      // au-dessus il se bat ; en dessous, sans régénération, un combat probable l'envoie manger
const MEAL_PREY_COST = 43;                   // dix secondes de marche, dénivelé compris (hunt.preyCost)
// Une minute par épisode de faim (25/12) : à 9 de faim il attendait sans fin, filon après filon (site9/NethBot3, onze fois en cinq minutes et demie,
// mort de faim avec 101 diamants). Relu toutes les trente secondes : cinq de marge pour le minuteur.
const MEAL_WAIT_MS = 55000;

/**
 * PUR — la sortie nourriture due attend-elle la fin du travail en cours ? `work` = 'vein' | 'furnace' | null, `preyCost` = la bête la plus
 * proche, `fight` = combat probable, `heldMs` = depuis quand il attend, 10 de faim ou moins et la poche vide (Infinity : le filon entamé est fini).
 */
function mealWaits({ food, hp, work, preyCost = null, fight = false, heldMs = 0 } = {}) {
  if (!work || !(hp > MEAL_HP) || (fight && !(hp > MEAL_FIT_HP))) return false;
  if (preyCost !== null && preyCost <= MEAL_PREY_COST) return false;
  return food > FOOD_RUN_HUNGER || (food > 2 && heldMs < MEAL_WAIT_MS);
}

// ─── 7) v7 : ALLER LÀ OÙ LA NOURRITURE EST (run world_mn15, ~5 h de flotte v6) ──────────────────
//
// La section 6 avait branché la chaîne ; les compteurs du run montrent qu'elle tournait À VIDE :
//   `string_hunt` 385 tentatives → 0 ficelle, dont **`no_spider` ×376** ;
//   `fish` 737 appels → 0 poisson ;
//   `food_run` 392 départs quasi tous stériles, relancés toutes les 3 min.
// Les mécanismes marchaient : ce qu'ils visaient n'était pas là. Trois décisions de plus, qui
// répondent toutes à la même question neuve — « y a-t-il seulement quelque chose à aller chercher,
// et est-ce le bon moment ? ».

// La chasse à la ficelle n'a de sens que dans la FENÊTRE où l'araignée existe. Deux repères :
const SPIDER_NO_SPIDER_MAX = 3;         // 3 zones vides d'affilée = la zone est vide, point
const SPIDER_BACKOFF_MS = 900000;       // …et on n'y revient pas avant 15 min (elle se repeuple la nuit)
// L'araignée, contrairement au zombie et au squelette, NE BRÛLE PAS au lever du jour : celles de la
// nuit traînent encore au petit matin. La fenêtre déborde donc sur le début du jour — c'est même le
// cas le plus utile (un bot qui a faim à l'aube). 2000 ticks ≈ les 100 premières secondes du jour.
const SPIDER_DAWN_END = 2000;

/**
 * PUR — la FENÊTRE est-elle ouverte pour partir chasser l'araignée ?
 *
 * Volontairement SÉPARÉE de `stringHuntNeeded`, qui répond à une autre question : celle-là dit
 * « ai-je le DROIT » (blindé, armé, déficit de ficelle), celle-ci dit « y a-t-il une PROIE ».
 * L'appelant les combine en ET. Les garder distinctes, c'est pouvoir tracer LAQUELLE a fermé la
 * porte — et les 376 `no_spider` prouvent qu'on ne se posait que la première.
 *
 * sig = { spiderVisible: bool (une araignée réellement vue par bot.nearestEntity),
 *         isNight: bool|null (null = `bot.time` pas encore livré), timeOfDay: nb|null,
 *         noSpiderStreak, lastNoSpiderAt, now, backoffMs? }
 * → { go: bool, reason: 'visible'|'night'|'dawn'|'backoff'|'no_target' }
 *
 * Le back-off passe AVANT la vue : voir une araignée juste après trois zones vides, c'est
 * typiquement le mob qui vient d'apparaître sur le bot — repartir, c'est re-échouer. Pendant ces
 * 15 minutes la faim garde tous ses autres filets ; ce qu'on veut, c'est qu'il RETOURNE TRAVAILLER.
 */
function spiderHuntWindow(sig = {}) {
  if (!sig) return { go: false, reason: 'no_target' };
  const streak = Number(sig.noSpiderStreak) || 0;
  const now = Number(sig.now);
  const last = Number(sig.lastNoSpiderAt);
  const backoffMs = sig.backoffMs != null ? Number(sig.backoffMs) : SPIDER_BACKOFF_MS;
  // Rationnement seulement si l'horloge est exploitable (les DEUX bornes) — sans elle on ne bloque
  // jamais : un bot gelé par une donnée absente coûte plus cher que quelques chasses de trop.
  if (streak >= SPIDER_NO_SPIDER_MAX && Number.isFinite(now) && Number.isFinite(last) && last > 0
      && now - last < backoffMs) {
    return { go: false, reason: 'backoff' };
  }
  if (sig.spiderVisible) return { go: true, reason: 'visible' };
  if (sig.isNight === true) return { go: true, reason: 'night' };
  const t = Number(sig.timeOfDay);
  if (Number.isFinite(t) && (((t % 24000) + 24000) % 24000) < SPIDER_DAWN_END) {
    return { go: true, reason: 'dawn' };
  }
  return { go: false, reason: 'no_target' };
}

/**
 * PUR — le compteur de zones vides après une chasse. `result` = le retour de `huntSpiders`
 * ({reason, strings, kills}) ou celui de `withTimeout` ({reason:'timeout'}).
 *
 * Seul `no_spider` incrémente : c'est le SEUL retour qui prouve une absence. Une fuite, un délai de
 * mise à mort ou une annulation disent quelque chose du bot, pas de la faune — les compter
 * mettrait la chasse en sourdine pour de mauvaises raisons. À l'inverse, toute preuve de présence
 * (de la ficelle, ou même une simple mise à mort sans butin) remet le compteur à zéro.
 */
function spiderHuntStreak(result, streak = 0) {
  const s = Number(streak) || 0;
  if (!result) return s;
  if (Number(result.strings) > 0 || Number(result.kills) > 0) return 0;
  return result.reason === 'no_spider' ? s + 1 : s;
}

// Une quête de nourriture qui ne rapporte RIEN dit quelque chose de la ZONE, pas de l'instant : y
// retourner trois minutes plus tard, c'est refaire le même tour à vide (392 fois, mesuré). On passe
// donc en sourdine — sans jamais renoncer : la zone se repeuple, et le premier gain rétablit le
// régime nerveux.
const FOOD_RUN_STERILE_COOLDOWN_MS = 900000;   // 15 min
// …SAUF si un troupeau est connu ou en vue (22/12, perte1/NethBot3 : chasse ratée de 45 s à 4,6 PV, « prochaine
// sortie dans 15 min », et la sortie d'après a tué 4 bêtes au même endroit). L'échec dit alors quelque chose de
// l'INSTANT, pas de la zone : on y retourne vite, de moins en moins vite, puis on reprend les 15 min.
const FOOD_RUN_HERD_RETRY_MS = Object.freeze([45000, 90000, 180000]);

/**
 * PUR — combien attendre avant la PROCHAINE quête, au vu de ce que celle-ci a rapporté ?
 * sig = { before, after, herdKnown?, streak? } : le stock de comestibles (FOODS ∪ EMERGENCY_FOODS) avant et
 * après, un troupeau connu ou en vue, le nombre de sorties stériles d'affilée (celle-ci comprise).
 * → FOOD_RUN_COOLDOWN_MS (3 min) si la passe a rapporté, FOOD_RUN_STERILE_COOLDOWN_MS (15 min) sinon.
 * Mesure impossible (donnée absente/NaN) → régime NORMAL : on ne met jamais un bot en sourdine sur
 * une donnée qu'on n'a pas su lire.
 */
const FOOD_RUN_STUCK_MS = 60000;
function foodRunCooldownAfter(sig = {}) {
  if (!sig) return FOOD_RUN_COOLDOWN_MS;
  const before = sig.before, after = sig.after;
  const ok = typeof before === 'number' && Number.isFinite(before)
    && typeof after === 'number' && Number.isFinite(after);
  if (!ok) return FOOD_RUN_COOLDOWN_MS;
  if (after > before) return FOOD_RUN_COOLDOWN_MS;
  // Le trajet n'est pas parti (coincé, dans l'eau) : ça ne dit rien du gibier. Et tant qu'un troupeau est connu, 3 min au plus.
  if (sig.stuck === true) return FOOD_RUN_STUCK_MS;
  const n = Math.max(1, Math.floor(Number(sig.streak) || 1));
  if (sig.herdKnown === true) return FOOD_RUN_HERD_RETRY_MS[Math.min(n, FOOD_RUN_HERD_RETRY_MS.length) - 1];
  return FOOD_RUN_STERILE_COOLDOWN_MS;
}

// Le point BORGNE de la v6 : le seul plan de `ensureFood` (la chasse) est gated `y >= 45` — « la
// chasse est impossible sous terre », ce qui est vrai ; mais la conclusion tirée était « alors on ne
// fait rien ». Un bot affamé à y=12 restait donc à y=12 jusqu'à mourir. Le home `safe` est EN
// SURFACE : remonter est un warp, pas une expédition — et une fois là-haut toute la quête normale
// (butin → chasse → pêche → eau connue) redevient disponible.
const FOOD_SURFACE_Y = 45;          // le MÊME plancher que le gate existant d'ensureFood
const FOOD_SURFACE_HUNGER = 10;     // sous 10 la régénération est coupée depuis longtemps (<18)
// AU-DESSUS DE 45 AUSSI (23/12) : escp1/NethBot2, faim 4 puis 0 dans un flanc de montagne creux (y 69 à 74), quatre escaliers
// `no_floor` de 4 à 31 s, mort de faim, un /home à la base jamais utilisé. Enfermé → la base d'abord : trois secondes.
const FOOD_HOME_HUNGER = 6;
const FOOD_HOME_NEAR = 12;          // déjà à la base : le /home n'y changerait rien

/**
 * PUR — faut-il REMONTER avant de chercher à manger ?
 * sig = { y, food: 0-20|inconnu, foodItems: nb de comestibles en poche }
 * → true seulement si les trois tiennent : sous terre, affamé, et le sac vide. Avec de la
 *   nourriture en poche ou une faim confortable, on ne coupe pas un minage pour du confort.
 * `enclosed` : sous un toit, muré, au fond d'un trou, ou une marche vient d'échouer ici sans un pas ; `homeDist` : blocs jusqu'au home.
 * `openSky` : rien au-dessus de lui ; une marche vers un troupeau peut alors partir de plus bas (foodTrip.tripFloorY).
 * Faim ou altitude inconnues → false (`Number(null) === 0` ferait remonter un bot à chaque spawn).
 * Stock inconnu → traité comme VIDE, même arbitrage que `foodRunNeeded` : un warp de trop coûte une
 * minute, une mort de faim coûte la session.
 */
function surfaceTripNeeded(sig = {}) {
  if (!sig) return false;
  const y = sig.y;
  if (!(typeof y === 'number' && Number.isFinite(y))) return false;
  if (y >= FOOD_SURFACE_Y) {
    if (sig.enclosed !== true) return false;
    if (typeof sig.homeDist === 'number' && sig.homeDist <= FOOD_HOME_NEAR) return false;
  }
  if (!(typeof sig.food === 'number' && Number.isFinite(sig.food))) return false;
  // `hurt` (22/12) : blessé, la régénération est coupée dès 17 — à 4 PV et faim 12 il ne remontera jamais au fond.
  if (sig.food > (sig.hurt === true ? 17 : y < tripFloorY(sig.openSky) ? FOOD_SURFACE_HUNGER : FOOD_HOME_HUNGER)) return false;
  const stock = Number(sig.foodItems);
  if (Number.isFinite(stock) && stock > 0) return false;
  return true;
}

module.exports = {
  mapperCaution, CAUTION_MIN_WORN, regroupCaution, migrationCaution,
  nightLockdown, nightPlannerStep, lockdownShelterNote,
  NIGHT_SHELTER_GAP_MS, NIGHT_UNDERGROUND_Y, NIGHT_SURFACE_SKILLS, SHELTER_REENTER_EVENT_MS,
  equipRetryPlan, EQUIP_RETRY_WAIT_MS, EQUIP_MAX_ATTEMPTS, EQUIP_RETRY_COOLDOWN_MS,
  isEquipPickup, PICKUP_EQUIP_DELAY_MS,
  normalizeSmeltResult,
  sprintAllowed, SPRINT_HUNGER_FLOOR, SPRINT_HUNGER_RESUME,
  stringHuntNeeded, STRING_HUNT_MIN_WORN,
  foodRunNeeded, FOOD_RUN_HUNGER, FOOD_RUN_COOLDOWN_MS, mealWaits,
  spiderHuntWindow, spiderHuntStreak, SPIDER_NO_SPIDER_MAX, SPIDER_BACKOFF_MS, SPIDER_DAWN_END,
  foodRunCooldownAfter, FOOD_RUN_STERILE_COOLDOWN_MS, FOOD_RUN_HERD_RETRY_MS,
  surfaceTripNeeded, FOOD_SURFACE_Y, FOOD_SURFACE_HUNGER, FOOD_HOME_HUNGER, FOOD_HOME_NEAR, FOOD_RUN_STUCK_MS,
};
