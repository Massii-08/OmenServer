'use strict';
// NUIT AU TRAVAIL (Massii 21/10 : « ils mettent trop de temps pour faire l'armure : analyse ce que font
// les joueurs normaux et fais qu'ils fassent la même chose »).
//
// Mesure (run de zéro du 21/10, NethBot3 : zéro → 4 pièces de fer en 53 min) : `logs` 17,4 min dont
// l'essentiel en abri de nuit (38 events `shelter`, night_hold, dawn_hold). Le bot nu creusait un trou
// de 3, posait un toit et ATTENDAIT l'aube. Un joueur ne fait pas ça : la nuit il descend en escalier,
// rebouche derrière lui, pose une torche et mine — la nuit ne change rien sous terre, il y fait noir de
// toute façon. Le planner savait déjà travailler sous y < 45 (caution.nightPlannerStep) ; il manquait
// la DESCENTE et le SCEAU. Ici, les décisions PURES ; le câblage vit dans index.js (holdForNight).

const { NIGHT_UNDERGROUND_Y, NIGHT_SURFACE_SKILLS } = require('./caution');

// Profondeur visée sous la surface : 12 blocs de roche au-dessus de la tête = aucun mob de surface ne
// vous entend, et c'est ~12 paliers d'escalier (≈ 30 s). Atteindre y < 45 suffit aussi (même frontière
// que tout le code de nuit) : on s'arrête au PREMIER des deux.
const NIGHT_COVERED_Y = 50;        // sous roche au-dessous : sous terre même au-dessus de NIGHT_UNDERGROUND_Y
const NIGHT_WORK_DEPTH = 12;
// Une fois descendu, le bot reste « sous terre » tant qu'il ne remonte pas à moins de 8 blocs de la
// surface relevée (le minage le fait bouger de quelques blocs en hauteur).
const NIGHT_WORK_SLACK = 8;
// Garde-fou : un état de nuit plus vieux que ça ne compte plus (une nuit MC ≈ 8,7 min + aube).
const NIGHT_WORK_TTL_MS = 15 * 60 * 1000;
// Un hostile plus près que ça au moment de descendre → on fuit d'abord (fleeBeforeHide).
const NIGHT_WORK_FLEE_DIST = 8;
const NIGHT_WALLED_CLEAR_DIST = 16;   // quitter une cellule murée : personne à moins que ça
const NIGHT_WALLED_FOE_FLOOR = -5;    // …mais un monstre plus bas que ça est dans une grotte, sous nos pieds (23/12)
const SHELTER_LEAK_TRIES = 3;         // abri qui ne ferme pas : trois essais, puis on en sort
// Buts DIFFÉRÉS jusqu'à l'aube quand le bot travaille sous terre de nuit : ceux qui le ramènent à la
// surface (bois, chasse, pioche par expédition, livraison) + le lit (il faut un mouton et sa base).
const NIGHT_DEFER_SKILLS = new Set([...NIGHT_SURFACE_SKILLS, 'ensureBed']);

// PLUSIEURS DESCENTES PAR NUIT (22/12, 10 parties : ≈ 205 min-bot à attendre l'aube). L'essai unique était brûlé
// en une seconde (deux boucles sur le même pathfinder), ou consommé par une descente RÉUSSIE dont le bot remontait.
const NIGHT_TRY_MAX = 4;
const NIGHT_TRY_GAP_MS = 40000;
const NIGHT_DESCENT_TURNS = 3;            // caps essayés dans une même descente
const NIGHT_RETRY_RE = /^(no_progress|dig_failed|water_ahead|drop_ahead|lava_ahead|too_slow|tool_refused)$/;

/** PUR — note un essai de descente cette nuit. state = { night, n, at } | null. */
function nightTryNote(state, night, now) {
  const same = !!state && state.night === night;
  return { night, n: (same ? state.n : 0) + 1, at: now };
}

/** PUR — plus d'essai possible pour l'instant (nuit épuisée, ou dernier essai trop récent) ? */
function nightTried(state, night, now) {
  if (night == null || !state || state.night !== night) return false;
  return state.n >= NIGHT_TRY_MAX || now - state.at < NIGHT_TRY_GAP_MS;
}

/** PUR — cet échec de descente mérite-t-il un autre cap tout de suite ? */
function nightRetryable(reason) { return NIGHT_RETRY_RE.test(String(reason || '')); }

/** PUR — altitude visée par la descente de nuit, depuis la surface relevée. */
function nightWorkTargetY(surfaceY) {
  const s = Math.floor(Number(surfaceY));
  return Math.max(NIGHT_UNDERGROUND_Y - 1, s - NIGHT_WORK_DEPTH);
}

/**
 * PUR — que faire, à la tombée de la nuit, d'un bot nu en surface ?
 * sig = { y, hasPick, inWater, hostileDist (null = aucun), isMapper, isLumberjack, triedThisNight, triedFromShelter }
 * → { action: 'descend', targetY, surfaceY } : descendre en escalier, sceller, reprendre la chaîne ;
 *   { action: 'flee' }                       : un hostile tout près — fuir d'abord, puis re-décider ;
 *   { action: 'shelter', why }               : le comportement historique (trou couvert + attente).
 */
function nightWorkPlan(sig = {}) {
  const s = sig || {};
  if (s.isMapper) return { action: 'shelter', why: 'mapper' };            // il ne mine pas
  if (s.isLumberjack) return { action: 'shelter', why: 'lumberjack' };    // tout son travail est en surface
  if (!s.hasPick) return { action: 'shelter', why: 'no_pick' };           // tout début : trou + attente
  // Essais comptés (nightTried) par nuit ET PAR POINT DE DÉPART (26/10) : l'échec de surface (no_progress, water_ahead,
  // dig_failed) est positionnel — le fond du puits, 3 blocs plus bas, est un départ neuf (`triedFromShelter`).
  if (s.fromShelter ? s.triedFromShelter : s.triedThisNight) return { action: 'shelter', why: 'tried' };
  if (s.inWater) return { action: 'shelter', why: 'water' };
  // DEPUIS L'ABRI (22/10, `fromShelter`) : le bot est au fond de son puits, toit posé. Seul un PUITS
  // creusé ('pit') se quitte par le bas sans rien ouvrir ; une cellule MURÉE au sol (l'escalier
  // percerait la paroi posée, en pleine nuit) garde l'abri. Les hostiles de surface ne comptent plus :
  // ils sont au-dessus du toit, l'escalier s'en ÉLOIGNE (fuir = ressortir dehors, le contraire du but).
  // MURÉ mais SEUL (23/12, dig1/NethBot2 : 8 min d'attente, pioche en main) : `hostileDist` CONNU et personne à moins de
  // NIGHT_WALLED_CLEAR_DIST → il ouvre et descend, comme de la surface. Non renseigné = on ne sait pas = on reste.
  const alone = s.hostileDist === null || Number(s.hostileDist) > NIGHT_WALLED_CLEAR_DIST;
  if (s.fromShelter && s.cellMode !== 'pit' && !alone) return { action: 'shelter', why: 'walled' };
  const y = s.y;
  if (!(typeof y === 'number' && Number.isFinite(y))) return { action: 'shelter', why: 'no_y' };
  const d = Number(s.hostileDist);
  if (!s.fromShelter && s.hostileDist != null && Number.isFinite(d) && d <= NIGHT_WORK_FLEE_DIST) return { action: 'flee' };
  // La SURFACE de référence : relevée au-dessus du puits (`surfaceY`) quand on part du fond de l'abri,
  // sinon l'altitude du bot (il est en surface).
  const sy = Number(s.surfaceY);
  const surface = (s.surfaceY != null && Number.isFinite(sy)) ? sy : y;
  const targetY = nightWorkTargetY(surface);
  if (y < NIGHT_UNDERGROUND_Y || !(targetY < y - 1)) return { action: 'shelter', why: 'already_low' };
  return { action: 'descend', targetY, surfaceY: Math.floor(surface) };
}

// ─── BUTS IMPOSSIBLES SOUS TERRE LA NUIT (22/12) ─────────────────────────────────────────────────
// `logs` différé à l'aube → la chaîne passait à `planks`, sans une seule bûche : 4 `not_found` dans la même
// seconde, `autonomous_retry` 90 s, en boucle (56 échecs, 20 pauses sur 3 parties). Même sort pour les buts de
// minage sans pioche. PUR : ce but n'a-t-il AUCUNE chance avec ce qu'il y a en poche ?
//   woodShort : le but lui-même est un craft bois sans la matière (lumberjack.woodGoalShortage) ;
//   noPickPath : pas de quoi fabriquer une pioche de bois (même fonction, but `wooden_pickaxe`).
// Sans pioche ni de quoi en refaire une, seuls restent la fonte et la forge du fer déjà en poche.
const POCKET_IRON_SKILLS = new Set(['smeltIron', 'ensureArmor']);
function nightImpossibleGoal({ lockdown, underground, skill, inv, woodShort, noPickPath } = {}) {
  if (!lockdown || !underground) return false;
  if (woodShort) return true;
  if (!inv || !noPickPath) return false;
  const n = (re) => Object.keys(inv).reduce((t, k) => t + (re.test(k) ? inv[k] || 0 : 0), 0);
  if (n(/_pickaxe$/) > 0) return false;
  if (n(/^cobblestone$/) >= 3 && n(/^stick$/) >= 2) return false;         // pioche de pierre à portée de main
  return !(POCKET_IRON_SKILLS.has(skill) && n(/^(raw_iron|iron_ingot)$/) > 0);
}

// ─── COURTE COUPE DE NUIT (22/12) ────────────────────────────────────────────────────────────────
// Sans pioche ni bois, un bot surpris par la nuit attendait l'aube muré (~8,5 min). Un joueur qui n'a rien à
// perdre coupe l'arbre d'à côté, s'enterre, fabrique sa pioche dans le trou (shelterCraftNext) et descend.
// Seulement : arbre tout proche, personne autour, PV corrects, 2 essais par nuit.
const NIGHT_DASH_TREE_DIST = 20;
const NIGHT_DASH_MIN_HP = 12;
const NIGHT_DASH_TRIES = 2;
const NIGHT_DASH_THREAT_DIST = 16;
const NIGHT_DASH_PLANKS = 9;           // table 4 + bâtons 2 + pioche 3
// NU, RIEN À PERDRE (23/12, carteC7/NethBot2 : 20 PV, poche vide, 5 min 30 à attendre l'aube, des arbres à 21-25 blocs) :
// mourir ne lui coûte que le trajet. Il va plus loin, plus souvent, et ne compte que les monstres qu'il VOIT.
const NIGHT_BARE_TREE_DIST = 40;
const NIGHT_BARE_TRIES = 5;
const NIGHT_BARE_MIN_FOOD = 7;         // de quoi courir
const NIGHT_BARE_MELEE_DIST = 8;       // en pleine coupe, un zombie plus loin que ça ne l'arrête pas (un tireur : 16)
/**
 * PUR — sig = { hasPick, planksEq, treeDist, hp, food, threatDist, seenDist (en vue), inWater, underground, isMapper, isLumberjack,
 * tries, bare } → { go:false, why } | { go:true, why, bare, reach }.
 */
function nightWoodDash(sig = {}) {
  const s = sig || {};
  const bare = s.bare === true && Number(s.food) >= NIGHT_BARE_MIN_FOOD;
  const reach = bare ? NIGHT_BARE_TREE_DIST : NIGHT_DASH_TREE_DIST;
  const threat = bare ? s.seenDist : s.threatDist;
  if (s.isMapper || s.isLumberjack) return { go: false, why: 'role' };
  if (s.hasPick) return { go: false, why: 'has_pick' };
  if ((Number(s.planksEq) || 0) >= NIGHT_DASH_PLANKS) return { go: false, why: 'has_wood' };
  if (s.underground || s.inWater) return { go: false, why: 'place' };
  if ((Number(s.tries) || 0) >= (bare ? NIGHT_BARE_TRIES : NIGHT_DASH_TRIES)) return { go: false, why: 'tried' };
  if (!(Number(s.hp) >= NIGHT_DASH_MIN_HP)) return { go: false, why: 'low_hp' };
  if (threat != null && Number(threat) <= NIGHT_DASH_THREAT_DIST) return { go: false, why: 'threat' };
  if (s.treeDist == null || !(Number(s.treeDist) <= reach)) return { go: false, why: 'no_tree' };
  return { go: true, why: 'ok', bare, reach };
}

// ─── CRAFTER DANS LE TROU (22/10) ────────────────────────────────────────────────────────────────
// Chrono « zéro → armure de fer » (3 ouvriers) : la nuit tombe ~5 min après le départ, les bots ont des
// bûches mais pas encore de pioche → `night_hold` de la minute 5 à 14, puis les outils en 5 min. Un
// joueur, dans son trou fermé, FABRIQUE avec ce qu'il a : planches, bâtons, table (posée dans la paroi),
// pioche en bois — puis il creuse vers le bas. Ici : le prochain craft, une étape à la fois.
// Recettes 3×3 (table posée nécessaire) : seulement dans un PUITS creusé — la table s'y pose dans la
// paroi de terre (placeBlockNear pass 2) ; dans une cellule murée au sol, creuser la paroi l'ouvrirait.
const SHELTER_CRAFT_3X3 = new Set(['wooden_pickaxe', 'stone_pickaxe', 'stone_sword', 'furnace']);
const SHELTER_TORCH_TARGET = 16;
const SHELTER_FILL_KEEP = 8;           // pierres gardées pour reboucher

function _cnt(inv, re) {
  let n = 0;
  for (const i of inv || []) if (i && typeof i.name === 'string' && re.test(i.name)) n += Number(i.count) || 0;
  return n;
}

/**
 * PUR — le prochain craft à faire DANS l'abri, avec la seule poche. → { name, count } | null.
 * inv = [{name,count}] ; ctx = { cellMode: 'pit'|'walled', skip: Set|Array des noms ratés cet abri }.
 * Ordre : (sans pioche) planches → table → bâtons → pioche en bois ; (avec pioche) pioche pierre si la
 * meilleure est en bois, épée pierre, four, torches — chacun seulement si la matière est EN POCHE.
 * Rien qui demande de sortir : pas de bûche à couper, pas de cobble à miner.
 */
function shelterCraftNext(inv, ctx = {}) {
  const c = ctx || {};
  const skip = c.skip instanceof Set ? c.skip : new Set(Array.isArray(c.skip) ? c.skip : []);
  const big = c.cellMode === 'pit';
  const ok = (name) => !skip.has(name) && (big || !SHELTER_CRAFT_3X3.has(name));
  const planks = _cnt(inv, /_planks$/);
  const logs = _cnt(inv, /_log$/);
  const sticks = _cnt(inv, /^stick$/);
  const hasTable = _cnt(inv, /^crafting_table$/) > 0;
  const picks = (inv || []).filter((i) => i && /_pickaxe$/.test(i.name) && (Number(i.count) || 0) > 0);
  const cobble = _cnt(inv, /^(cobblestone|cobbled_deepslate|blackstone)$/);
  const logItem = () => {
    let best = null;
    for (const i of inv || []) if (i && /_log$/.test(i.name) && (!best || (i.count || 0) > (best.count || 0))) best = i;
    return best;
  };
  // Planches à fabriquer pour couvrir `need` (en crafts de 4), si des bûches sont en poche.
  const planksFor = (need) => {
    if (planks >= need || logs <= 0) return null;
    const lg = logItem();
    if (!lg) return null;
    const name = lg.name.replace(/_log$/, '_planks');
    if (!ok(name)) return null;
    return { name, count: Math.min(logs, Math.ceil((need - planks) / 4)) };
  };

  if (!picks.length) {
    if (!ok('wooden_pickaxe')) return null;
    const needTable = !hasTable;
    const needSticks = sticks < 2;
    const need = (needTable ? 4 : 0) + 3 + (needSticks ? 2 : 0);
    if (planks + 4 * logs < need) return null;                 // pas de quoi aller au bout : rien d'inutile
    if (planks < need) return planksFor(need);                 // planches d'abord (null : bûches ratées)
    if (needTable && ok('crafting_table')) return { name: 'crafting_table', count: 1 };
    if (needTable) return null;
    if (needSticks && ok('stick')) return { name: 'stick', count: 1 };
    if (needSticks) return null;
    return { name: 'wooden_pickaxe', count: 1 };
  }

  // Avec une pioche : ce que la poche permet encore, sans rien aller chercher.
  const onlyWood = picks.every((i) => i.name === 'wooden_pickaxe');
  const hasSword = (inv || []).some((i) => i && /_sword$/.test(i.name));
  const hasFurnace = _cnt(inv, /^furnace$/) > 0;
  const coal = _cnt(inv, /^(coal|charcoal)$/);
  const torches = _cnt(inv, /^torch$/);
  const wood = planks + 4 * logs;
  // `full` (23/12) : la nuit entière devant soi — la table se refait si le bois le permet, et une pioche de rechange.
  const full = c.full === true && big;
  const tableOk = hasTable || (full && wood >= 4 && ok('crafting_table'));
  const stickStep = (n) => {
    if (sticks >= n) return null;
    if (!ok('stick')) return 'stop';
    if (planks >= 2) return { name: 'stick', count: 1 };
    const pl = planksFor(2);
    return pl || 'stop';
  };
  const wants = [];
  if (onlyWood && cobble >= 3 && tableOk) wants.push({ name: 'stone_pickaxe', sticks: 2, wood: 2 });
  if (!hasSword && cobble >= (onlyWood && wants.length ? 5 : 2) && tableOk) wants.push({ name: 'stone_sword', sticks: 1, wood: 2 });
  if (!hasFurnace && cobble >= 8 && tableOk) wants.push({ name: 'furnace', sticks: 0, wood: 0 });
  if (coal >= 1 && torches < SHELTER_TORCH_TARGET) wants.push({ name: 'torch', sticks: 1, wood: 2 });
  if (full && !onlyWood && tableOk && _cnt(inv, /_pickaxe$/) === 1 && cobble >= 3 + SHELTER_FILL_KEEP) wants.push({ name: 'stone_pickaxe', sticks: 2, wood: 2 });
  for (const w of wants) {
    if (!ok(w.name)) continue;
    const needTable = !hasTable && SHELTER_CRAFT_3X3.has(w.name);
    if (w.sticks > 0 && sticks < w.sticks && wood < w.wood + (needTable ? 4 : 0)) continue;   // pas de bois pour les bâtons
    if (needTable) {
      if (planks >= 4) return { name: 'crafting_table', count: 1 };
      const pl = planksFor(4);
      if (pl) return pl;
      continue;
    }
    const st = stickStep(w.sticks);
    if (st === 'stop') continue;
    if (st) return st;
    return { name: w.name, count: 1 };
  }
  return null;
}

// ─── LA NUIT À L'ABRI SERT (23/12, 19 parties : 211 min-bot murées sans rien faire) ───────────────
const SHELTER_SMELT_BATCH = 12;        // comme furnaceJob.SMELT_BATCH : la première pièce tôt
const SHELTER_SMELT_MIN = 3;
const SHELTER_DAWN_TICK = 23200;       // fin de nuit de shelter.isNightTime

/**
 * PUR — combien de fer brut mettre au four dans l'abri ? need = fer de tout ce qui manque (pièces, pioche),
 * nextCost = la prochaine pièce (null = rien à forger), timeOfDay : ce qui sera cuit avant l'aube, 10 s le lingot,
 * pour ne pas laisser un four plein au fond du trou. 0 = pas la peine de poser le four.
 */
function shelterSmeltCount({ raw = 0, ingots = 0, need = 0, nextCost = null, timeOfDay = null } = {}) {
  if (!(nextCost > 0)) return 0;
  const left = timeOfDay == null ? Infinity : Math.floor((SHELTER_DAWN_TICK - timeOfDay) / 200) - 1;
  const n = Math.min(raw, need - ingots, SHELTER_SMELT_BATCH, left);
  if (n < 1) return 0;
  return n >= SHELTER_SMELT_MIN || (ingots < nextCost && ingots + n >= nextCost) ? n : 0;
}

/**
 * PUR — parmi les cases ouvertes autour du bot (nightSealCells), celles qui OUVRENT l'abri : le toit, ou une niche
 * dont une autre paroi est vide. Une niche aux parois pleines (four ou table repris) agrandit l'abri d'un bloc.
 */
function shelterLeaks(cells, feet, isSolid) {
  if (!Array.isArray(cells) || !feet || typeof isSolid !== 'function') return [];
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z);
  const inside = (x, y, z) => (x === fx && z === fz && (y === fy || y === fy + 1)) || cells.some((c) => c.x === x && c.y === y && c.z === z);
  return cells.filter((c) => {
    if (c.x === fx && c.z === fz) return true;
    return [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]].some(([dx, dy, dz]) => {
      const x = c.x + dx, y = c.y + dy, z = c.z + dz;
      return !inside(x, y, z) && !isSolid({ x, y, z });
    });
  });
}

/**
 * PUR — le bot travaille-t-il « sous terre » cette nuit ? y < 45 (règle historique), OU descendu par la
 * nuit au travail (même nuit, état frais) et encore à NIGHT_WORK_SLACK blocs ou plus sous la surface.
 * state = { surfaceY, night, at } | null ; sig = { y, night, now }.
 */
function nightUnderground(state, sig = {}) {
  const y = sig && sig.y;
  if (!(typeof y === 'number' && Number.isFinite(y))) return false;
  if (y < NIGHT_UNDERGROUND_Y) return true;
  // SOUS ROCHE (Massii 24/10 : « les bots sous terre n'ont pas besoin de se murer pendant la nuit ») : entre
  // 45 et 50, un bot sans ciel au-dessus (`covered`, relevé par l'appelant) est dans une grotte — la nuit n'y
  // change rien. À ciel ouvert, même à 47, il reste en surface (vallée, plage).
  if (sig.covered === true && y < NIGHT_COVERED_Y) return true;
  if (!state || state.surfaceY == null) return false;
  if (state.night !== (sig.night != null ? sig.night : null)) return false;
  const now = Number(sig.now) || 0;
  if (now - (Number(state.at) || 0) > NIGHT_WORK_TTL_MS) return false;
  // Descendu en montagne, mort, réapparu à la base 20 blocs plus bas (23/12, carteC10/NethBot2) : la surface relevée là-bas
  // ne dit rien d'ici. À ciel ouvert, il est dehors — sinon ni abri, ni bois, tous les buts reportés à l'aube.
  if (sig.covered === false) return false;
  return y <= Number(state.surfaceY) - NIGHT_WORK_SLACK;
}

// Une grappe de grotte plus haut que ça au-dessus du bot = sortir de la poche de nuit (26/10).
const NIGHT_POCKET_CLIMB = 3;

/**
 * PUR — ce but est-il différé à l'aube (nuit au travail, sous terre, but de surface) ?
 * `caveIron` aussi (26/10, NethBot3 : sorti de sa poche à 85 pour une grappe à 100, puis 8,4 min d'abri)
 * quand la grappe visée (`targetY`) est à plus de NIGHT_POCKET_CLIMB au-dessus du bot (`y`).
 */
function nightDeferGoal({ lockdown, underground, skill, targetY, y } = {}) {
  if (!(lockdown && underground)) return false;
  if (NIGHT_DEFER_SKILLS.has(skill)) return true;
  if (skill === 'caveIron' && typeof targetY === 'number' && Number.isFinite(targetY)
      && typeof y === 'number' && Number.isFinite(y)) return targetY > y + NIGHT_POCKET_CLIMB;
  return false;
}

/**
 * PUR — cases à BOUCHER autour du bot une fois en bas : toute case vide à hauteur des pieds et de la
 * tête dans les 4 directions, plus celle au-dessus de la tête. Après un escalier, c'est la marche
 * d'où l'on vient (et sa tête) ; dans une grotte, c'est un mur de fortune. `isOpen(cell)` → bool.
 * Les cases sous les pieds ne sont jamais bouchées (on y est debout).
 */
function nightSealCells(feet, isOpen) {
  if (!feet || typeof isOpen !== 'function') return [];
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z);
  const out = [];
  const add = (x, y, z) => { try { if (isOpen({ x, y, z })) out.push({ x, y, z }); } catch (e) { /* illisible → laissé */ } };
  for (const dy of [1, 0]) {                       // la tête d'abord : c'est par là qu'on est arrivé
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) add(fx + dx, fy + dy, fz + dz);
  }
  add(fx, fy + 2, fz);
  return out;
}

// ─── ATTENDRE L'AUBE SEULEMENT SI ÇA SOIGNE (23/12) ──────────────────────────────────────────────
// carteB3 : deux bots à 6 et 7,6 PV, poche vide, faim < 18, 5 à 9 min dans leur trou sans reprendre un seul PV.
// Un joueur blessé sans nourriture creuse : il mine galerie fermée, il ne regarde pas le mur.
const SHELTER_REGEN_STALL_MS = 30000;   // faim ≥ 18 : un PV toutes les 4 s ; rien en 30 s = ça ne remonte pas
const SHELTER_EAT_MS = 60000;           // de quoi manger mais le repas ne part pas
const SHELTER_DONOR_MS = 45000;         // = hungerFirst.WAIT_GIFT_MS
const SHELTER_HURT_HP = 10;

/**
 * Blessé dans son abri : pourquoi rester ? 'regen' | 'eat' | 'donor' | null (rien ne reviendra : descendre). (pur)
 * s = { hp, food, points, stuckMs (depuis le dernier PV repris), donor, waitedMs (depuis l'entrée dans CET abri) }
 */
function shelterWaitWhy(s = {}) {
  const hp = Number(s.hp);
  if (s.hp == null || !Number.isFinite(hp)) return 'unknown';           // PV pas encore livrés : on ne bouge pas
  if (hp > SHELTER_HURT_HP) return null;
  const waited = Number(s.waitedMs) || 0;
  if (Number(s.food) >= 18 && (Number(s.stuckMs) || 0) < SHELTER_REGEN_STALL_MS) return 'regen';
  if (Number(s.points) > 0 && waited < SHELTER_EAT_MS) return 'eat';
  if (s.donor && waited < SHELTER_DONOR_MS) return 'donor';
  return null;
}

/**
 * La case (1×1×2) est-elle CLOSE ? Côtés (pieds et tête) et toit pleins. Case illisible, eau, trou → false. (pur)
 * `isAir` : une niche laissée par un four ou une table repris, pleine tout autour, ne l'ouvre pas (cf. shelterLeaks).
 */
function cellSealed(feet, isSolid, isAir) {
  if (!feet || typeof isSolid !== 'function') return false;
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z);
  try {
    if (!isSolid({ x, y: y + 2, z })) return false;
    const open = [];
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const c = { x: x + dx, y: y + dy, z: z + dz }; if (!isSolid(c)) open.push(c); }
    return !open.length || (typeof isAir === 'function' && open.every(isAir) && !shelterLeaks(open, feet, isSolid).length);
  } catch (e) { return false; }
}

// ─── DU BOIS EN POCHE, PERSONNE AUTOUR : LA PIOCHE ICI ET MAINTENANT (23/12, carteC3/NethBot1) ───
// 7 bûches coupées à la nuit tombée, puis cinq abris ratés de suite, nu en surface. Table + pioche = 5 secondes.
const OPEN_CRAFT_THREAT_DIST = 16;
const OPEN_CRAFT_TRIES = 3;             // par nuit
const OPEN_CRAFT_STEPS = 6;             // planches ×2, table, bâtons, pioche, et un de rab
const OPEN_CRAFT_MS = 30000;

/** Fabriquer sa pioche à découvert ? s = { hasPick, next (shelterCraftNext), hp, threatDist, inWater, underground, tries } (pur) */
function nightOpenCraft(s = {}) {
  if (s.hasPick) return { go: false, why: 'has_pick' };
  if (!s.next) return { go: false, why: 'no_wood' };
  if (s.inWater || s.underground) return { go: false, why: 'place' };
  if ((Number(s.tries) || 0) >= OPEN_CRAFT_TRIES) return { go: false, why: 'tried' };
  if (!(Number(s.hp) > 6)) return { go: false, why: 'low_hp' };          // = la garde de craft
  if (s.threatDist != null && Number(s.threatDist) <= OPEN_CRAFT_THREAT_DIST) return { go: false, why: 'threat' };
  return { go: true, why: 'ok' };
}

module.exports = {
  nightOpenCraft, OPEN_CRAFT_STEPS, OPEN_CRAFT_MS, OPEN_CRAFT_TRIES,
  shelterWaitWhy, cellSealed, SHELTER_REGEN_STALL_MS, SHELTER_EAT_MS, SHELTER_DONOR_MS,
  NIGHT_COVERED_Y, NIGHT_POCKET_CLIMB, NIGHT_WORK_DEPTH, NIGHT_WORK_SLACK, NIGHT_WORK_TTL_MS, NIGHT_WORK_FLEE_DIST, NIGHT_DEFER_SKILLS,
  nightImpossibleGoal, nightWoodDash, NIGHT_DASH_TREE_DIST, NIGHT_DASH_TRIES, NIGHT_DASH_THREAT_DIST, NIGHT_BARE_MELEE_DIST,
  NIGHT_TRY_MAX, NIGHT_TRY_GAP_MS, NIGHT_DESCENT_TURNS, nightTryNote, nightTried, nightRetryable,
  nightWorkTargetY, nightWorkPlan, nightUnderground, nightDeferGoal, nightSealCells,
  shelterCraftNext, SHELTER_CRAFT_3X3, SHELTER_TORCH_TARGET, shelterSmeltCount, shelterLeaks, NIGHT_WALLED_CLEAR_DIST, NIGHT_WALLED_FOE_FLOOR, SHELTER_LEAK_TRIES,
};
