'use strict';
const { swallow } = require('../swallow');
const { isTeleportDigError } = require('../digBound');
const lavaGuard = require('../lavaGuard');
// `take <bloc> [n]` : récolte n× le bloc le + proche avec le meilleur outil, en se défendant.
const { bestToolFor, bestWeapon } = require('../tools');
const { NEUTRAL_NO_PROVOKE } = require('../survival');   // bug #3 (Massii) : jamais l'enderman (neutre)
const { explore, findAliveBlock, gotoWithTimeout } = require('./explore');
const { fellNearestTree } = require('./fellTree');
const FELL_MAX_FAILS = 3;            // arbres ratés de suite dans un même appel → chemin historique
const FELL_MAX_SOFT = 3;             // trajets interrompus ou inachevés de suite (on s'est rapproché) avant de compter un échec
const FELL_COLLECT_MS = 30000;       // repli bûche par bûche : 2 essais de 90 s mangeaient les 180 s du but (integ4/NethBot3)

// BLOCS MORTS PERSISTANTS (25/10, NethBot1 session 679 : `logs not_found` ×21 en 10 min, 4 tours/s) : la
// liste des cibles ratées était LOCALE à l'appel de gather → chaque tour du planner re-tentait la même
// bûche inrécoltable, et explore la « re-trouvait » sur sa cible dirigée (donc jamais épuisée). Rangée
// sur le bot (survit aux tours et aux respawns du process), à OUBLI : le terrain change (un coéquipier
// coupe l'arbre, un pont s'ouvre). PUR côté décision : `deadBlockIsLive(map, key, now)`.
const DEAD_BLOCK_TTL_MS = 10 * 60 * 1000;
function deadBlockIsLive(map, key, now, ttlMs = DEAD_BLOCK_TTL_MS) {
  if (!map || !map.has(key)) return false;
  if (now - map.get(key) < ttlMs) return true;
  map.delete(key);
  return false;
}
function _deadMap(bot) {
  if (!(bot._mcaDeadBlocks instanceof Map)) bot._mcaDeadBlocks = new Map();
  return bot._mcaDeadBlocks;
}
const { materialFoundEvent, resolveBiome } = require('../worldMemory');

// Expédition bois (Massii 15/07) : quand le spawn est déboisé, revenir chercher 3 bûches à la fois
// = perdre un temps fou (chaque trajet = mort/noyade possible). Si aucun bois LOCAL (voyage requis),
// on fait le PLEIN (≥12 ≈ tout le bootstrap bois : table+pioche+sticks+four) en un seul trajet. Pur.
const WOOD_EXPEDITION = 12;
function woodExpeditionCount(baseCount, localWood) {
  if (localWood) return baseCount;
  return Math.max(baseCount, WOOD_EXPEDITION);
}

// FORME DE L'EXPLORATION BOIS d'un bot NU (run 10, 20/10). Mesuré : 197 morts pendant `logs` ; des 71
// vies mortes après avoir exploré, 43 avaient atteint le 3e anneau (r = 240 blocs), 17 le 2e, 11 le 1er
// — plus le bot s'éloigne de son point de départ, plus il meurt (zone inconnue, pas d'abri préparé, et
// la vieille forêt de bouleaux du spawn ne brûle pas ses monstres). Nu, on ratisse donc PRÈS et serré :
// anneaux de 48 jusqu'à 144 (3 anneaux, ≤ 144 blocs du départ) au lieu de 80 → 256. Sans bois à 144 blocs,
// l'échec `not_found` alimente la migration de zone (zone.js), qui déplace toute la base vers une forêt
// connue — un voyage organisé au lieu d'une errance à découvert. Armuré (≥ 2 pièces) : inchangé.
// La cible DIRIGÉE (mémoire de monde) reste permise : elle vise un bois CONNU, pas une errance.
const WOOD_NAKED_STEP = 48;
const WOOD_NAKED_MAX_RADIUS = 144;
const WOOD_MIN_WORN = 2;             // même « nu » que unstuck.SPAWN_DANGER_MIN_WORN / caution
function woodExploreShape({ worn = 0 } = {}) {
  const w = Number.isFinite(worn) && worn > 0 ? worn : 0;
  if (w >= WOOD_MIN_WORN) return null;   // null = forme par défaut d'explore (80 → 256)
  return { step: WOOD_NAKED_STEP, maxRadius: WOOD_NAKED_MAX_RADIUS };
}

function _ids(bot, name) {
  if (!bot.registry || !bot.registry.blocksByName) return null;
  if (Array.isArray(name)) {
    const ids = name
      .map((n) => bot.registry.blocksByName[n])
      .filter(Boolean)
      .map((def) => def.id);
    return ids.length > 0 ? ids : null;
  }
  const def = bot.registry.blocksByName[name];
  return def ? [def.id] : null;
}

/** Prédicat de danger injecté : un prédicat qui lève vaut « non » (jamais d'arrêt sur une erreur de lecture). */
function _dangerNow(fn) {
  if (typeof fn !== 'function') return false;
  try { return !!fn(); } catch (e) { return false; }
}

/** Mob hostile à portée (≤ radius) du bot, ou null. */
function nearbyHostile(bot, radius = 4) {
  const self = bot.entity && bot.entity.position;
  if (!self) return null;
  return bot.nearestEntity((e) => {
    if (!e || (e.type !== 'mob' && e.type !== 'hostile') || e.kind !== 'Hostile mobs' || !e.position) return false;
    if (NEUTRAL_NO_PROVOKE.has(e.name)) return false;   // bug #3 : jamais l'enderman (neutre)
    const d = e.position.distanceTo ? e.position.distanceTo(self) : 999;
    return d <= radius;
  });
}

// Coupe le mouvement résiduel après un échec de collect : collectBlock peut laisser son goal
// pathfinder actif → le bot continuerait de creuser/marcher vers une cible morte (vu live HarvT6 :
// creusage fantôme vers un diamant inatteignable, danger lave + anti-tell).
function stopResidual(bot) {
  try { bot.pathfinder && bot.pathfinder.setGoal && bot.pathfinder.setGoal(null); } catch (e) {}
  try {
    if (bot.setControlState) ['forward', 'back', 'left', 'right', 'sneak', 'jump'].forEach((c) => bot.setControlState(c, false));
  } catch (e) {}
}

// Mobs qu'on n'attaque JAMAIS au corps-à-corps pendant la récolte (analyse jeu humain, 26/07) :
// s'approcher d'un creeper l'amorce, et son explosion inflige jusqu'à ~64 dégâts à bout portant —
// soit trois fois les PV max d'un bot nu. Le réflexe de survie (`combatDecision`) sait déjà les
// FUIR ; ici il suffit de ne pas foncer dessus. Idem pour ce qu'on a décidé de fuir par ailleurs.
const NO_MELEE = new Set(['creeper', 'wither_skeleton', 'warden', 'ravager', 'evoker', 'ghast']);

/** Si un hostile est proche : équipe la meilleure arme et l'attaque. true si défense engagée. */
async function defendIfNeeded(bot) {
  const foe = nearbyHostile(bot);
  if (!foe) return false;
  if (foe.name && NO_MELEE.has(foe.name)) return false;   // on le laisse aux réflexes (fuite)
  const w = bestWeapon(bot);
  if (w) { try { await bot.equip(w, 'hand'); } catch (e) {} }
  try { bot.pvp.attack(foe); } catch (e) { swallow('gather:attack', e); }
  return true;
}

/** PUR — le collect a-t-il échoué faute de CHEMIN (et non au coup de pioche) ? */
function isPathFailure(e) {
  return /took to long to decide path|no path to the goal/i.test(String((e && e.message) || e || ''));
}

/** Récolte `count`× le bloc `name` le + proche. {ok, reason?/got}. `token` = annulation. */
// `maxPathFails` (carteC1/NethBot3, 23/12 : 37 pierres essayées en 8 min, chacune 2 × 5 s de recherche de chemin) :
// autant de blocs de SUITE sans chemin = c'est la place du bot qui est bouchée → `path_stuck`, à l'appelant de bouger.
// `danger` (optionnel, () => bool) : relu avant chaque bloc et pendant l'exploration ; vrai → on rend la
// main TOUT DE SUITE avec reason 'danger' (ok:true si on a déjà récolté quelque chose : le lot partiel
// compte). `fell` (bois, 22/12) : abattre l'arbre entier depuis son pied (fellTree) ; le chemin bûche par
// bûche ne sert plus que sans tronc abattable en vue. `exploreShape` ({step, maxRadius}) est passé tel quel à explore (cf. woodExploreShape).
async function gather(bot, { name, count = 1, maxDistance = 64, explore: doExplore = false, collectTimeoutMs = 90000, danger = null, exploreShape = null, fell = false, afterTree = null, maxPathFails = 0, lavaClear = 1, skip = null } = {}, token = null) {
  if (!name || (Array.isArray(name) && name.length === 0)) return { ok: false, reason: 'no_block' };
  // collectBlock.collect peut geler INDÉFINIMENT (cible inminable après approche : lave, désync — aucun
  // timeout interne) → branchMine (opportunisme) figé jusqu'à 900s, HORS de portée des watchdogs
  // (bug review #6, vécu ResBot1 25 min). Borne dure (miroir resource.js) : timeout → reject → le
  // catch existant gère exactement comme un collect rejeté (re-équipe/retry puis stopResidual+failed).
  const collectBounded = (block) => new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error('collect_timeout')); } }, collectTimeoutMs);
    bot.collectBlock.collect(block).then(
      (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } },
      (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
  // Bloc inconnu du registre (faute de frappe, version) → not_found NET. Jamais findBlock(matching:null)
  // (comportement indéfini mineflayer) ni exploration pour une cible qui n'existe pas.
  const ids = _ids(bot, name);
  if (!ids) return { ok: false, reason: 'not_found' };
  let got = 0;
  let explorations = 0;
  // Cibles dont le collect a échoué ×2 (enterrées/inatteignables, vu live HarvT6) : on ne s'y
  // racharne pas — findBlock les ignore → l'explore/directed peut chercher AILLEURS.
  const dead = _deadMap(bot);
  const keyOf = (p) => `${p.x},${p.y},${p.z}`;
  // `lavaClear` (23/12) : 1 = pas de lave contre le bloc (collectBlock refuse déjà de le casser, mais le bot y ALLAIT, et
  // ce refus muet comptait comme une récolte) ; 2 = pas de lave à ≤ 2 blocs (travail d'appoint, il y en a d'autre ailleurs).
  const nearLava = (p) => {
    if (typeof bot.blockAt !== 'function') return false;
    const at = (q) => bot.blockAt(q);
    return lavaClear > 1 ? lavaGuard.lavaWithin(at, p, lavaClear) : lavaGuard.lavaAdjacent(at, p);
  };
  // `skip(p)` : place refusée par l'appelant (travail d'appoint : trop loin du four).
  const isDead = (p) => !!p && (deadBlockIsLive(dead, keyOf(p), Date.now()) || (typeof skip === 'function' && skip(p)) || nearLava(p));
  let pathFails = 0;
  let fellFails = 0;
  let fellSoft = 0;
  let softKey = null;
  if (fell) collectTimeoutMs = Math.min(collectTimeoutMs, FELL_COLLECT_MS);
  for (let i = 0; i < count; i++) {
    if (token && token.cancelled) return { ok: true, got, cancelled: true };
    if (_dangerNow(danger)) return { ok: got > 0, got, reason: 'danger' };
    await defendIfNeeded(bot);
    if (fell && fellFails < FELL_MAX_FAILS) {
      const f = await fellNearestTree(bot, { ids, want: count - got, maxDistance, isDead, goto: gotoWithTimeout,
        claims: bot._teamClaims, cell: bot._treeCell, danger, defend: () => defendIfNeeded(bot),
        outfit: typeof afterTree === 'function' ? (n) => afterTree(count - got - n) : null }, token);
      if (f.tree) {
        got += f.got || 0;
        const ev = { x: f.tree.x, y: f.tree.y, z: f.tree.z, n: f.tree.n, got: f.got || 0, dug: f.dug || 0,
          dist: f.dist, est_s: f.est_s, walk_ms: f.walk_ms, took_ms: f.took_ms, left: f.left, dy: f.dy, why: f.why, err: f.err };
        if (bot._emit) bot._emit(Object.assign({ type: f.ok ? 'tree_felled' : 'tree_failed' }, ev, f.reason ? { reason: f.reason } : {}));
        if (f.got > 0 && bot._emit && bot._worldKey) {
          try {
            const b = bot.blockAt(bot.entity.position);
            const biome = b ? resolveBiome(bot, b).name : null;
            if (biome && f.tree.name) bot._emit(materialFoundEvent(bot._worldKey, f.tree.name, biome, { x: f.tree.x, y: f.tree.y, z: f.tree.z }));
          } catch (e) { swallow('gather:material_found', e); }
        }
      }
      if (token && token.cancelled) return { ok: true, got, cancelled: true };
      if (f.reason === 'danger') return { ok: got > 0, got, reason: 'danger' };
      if (f.ok) {
        fellSoft = 0;
        if (f.got > 0) fellFails = 0; else fellFails++;
        // Il en reste à couper : l'appelant peut s'outiller avec ce qu'il vient de ramasser (hache au premier arbre).
        if (f.got > 0 && got < count && typeof afterTree === 'function') { try { await afterTree(count - got); } catch (e) { swallow('gather:after_tree', e); } }
        i = got - 1;                                // `i` suit les bûches EN POCHE
        continue;
      }
      // Rapproché, ou but volé par un autre minuteur : l'arbre n'est pas condamné, on re-choisit d'où l'on est.
      // …mais une seule fois pour le même : la marche a déjà insisté tant qu'elle avançait (fellTree.walkToTree).
      if (f.tree && (f.reason === 'closer' || f.reason === 'interrupted') && fellSoft < FELL_MAX_SOFT && keyOf(f.tree) !== softKey) {
        fellSoft++;
        softKey = keyOf(f.tree);
        if (f.reason === 'interrupted') await new Promise((r) => setTimeout(r, 800));   // laisser l'autre finir son geste
        else stopResidual(bot);
        i = got - 1;
        continue;
      }
      if (f.tree) {
        fellSoft = 0;
        fellFails++;
        stopResidual(bot);
        dead.set(keyOf(f.tree), Date.now());        // ce pied-là : ni cet appel ni les suivants (DEAD_BLOCK_TTL_MS)
        i = got - 1;
        continue;
      }
    }
    // cible déjà ratée (ce tour OU un tour récent) = comme absente → la plus proche encore vivante
    let block = findAliveBlock(bot, ids, maxDistance, isDead);
    // Rien à portée → exploration de surface autonome (opt-in `explore`, borné). Le bot voyage en
    // anneaux et re-scanne jusqu'à trouver. Désactivé par défaut : les gather opportunistes (type
    // branchMine à maxDistance:6 sur un minerai entrevu) ne doivent PAS partir roamer 256 blocs.
    if (!block && doExplore && explorations <= count) {
      explorations++;
      // emit : les events explore (explore_directed/explore_waypoint) remontent dans le flux stdout
      // du bot → observables en live (run.log / manager). Sans ça le biais dirigé est invisible.
      const ex = await explore(bot, Object.assign({ name, matching: ids, scanRadius: maxDistance, token, emit: bot._emit || null, skipBlock: isDead },
        exploreShape || {}, typeof danger === 'function' ? { danger } : {}));
      if (token && token.cancelled) return { ok: true, got, cancelled: true };
      if (ex && ex.reason === 'danger') return { ok: got > 0, got, reason: 'danger' };
      if (ex && ex.ok) {
        if (fell && fellFails < FELL_MAX_FAILS) { i--; continue; }   // arrivé au bois : on abat l'arbre
        block = findAliveBlock(bot, ids, maxDistance, isDead);
      }
    }
    if (!block) {
      if (got === 0) return { ok: false, reason: 'not_found' };
      break;
    }
    const tool = bestToolFor(bot, block);
    if (tool) { try { await bot.equip(tool, 'hand'); } catch (e) {} }
    // resolveBiome : en 1.21.4 block.biome.name est '' → résolu via registry (sinon material_found muet)
    const biomeName = resolveBiome(bot, block).name;    // capturé avant collect (le bloc devient air)
    try { await collectBounded(block); got++; fellFails = 0; pathFails = 0; }   // on a bougé et ça marche : retour à l'arbre entier
    catch (e) {
      // Skill annulé/expiré : c'est l'arrêt du mouvement qui a rejeté — retenter piloterait le bot par-dessus le suivant.
      if (token && token.cancelled) return { ok: true, got, cancelled: true };
      // Emmené ailleurs pendant le coup (/home, /tpa) : retenter ferait revenir à pied ; le bloc, lui, n'a rien.
      if (isTeleportDigError(e)) { stopResidual(bot); return { ok: got > 0, got, reason: 'teleported' }; }
      // #2 retours live : un dig peut être interrompu (aggro/mouvement/désync) → re-équipe et retente UNE fois
      try {
        if (nearLava(block.position)) throw new Error('lava_near');   // découverte par le premier essai
        const tool2 = bestToolFor(bot, block);
        if (tool2) { try { await bot.equip(tool2, 'hand'); } catch (e2) {} }
        await collectBounded(block); got++; pathFails = 0;
      } catch (e2) {
        swallow('gather:collect', e2);
        if (isTeleportDigError(e2)) { stopResidual(bot); return { ok: got > 0, got, reason: 'teleported' }; }
        stopResidual(bot);                       // collectBlock laisse son goal actif → creusage fantôme
        // Plus de pioche (dep1/NethBot1 23/12 : 35 essais à mains nues, 2 min) : inutile d'essayer un autre bloc, le
        // planner refait l'outil. Ce bloc-ci n'est pas mort, il attend la pioche.
        if (/harvestable tool/i.test(String((e2 && e2.message) || e2))) return { ok: got > 0, got, reason: 'no_tool' };
        dead.set(keyOf(block.position), Date.now());   // ne plus viser cette cible morte (persiste DEAD_BLOCK_TTL_MS)
        pathFails = isPathFailure(e2) ? pathFails + 1 : 0;
        if (maxPathFails > 0 && pathFails >= maxPathFails) return { ok: got > 0, got, reason: 'path_stuck' };
        if (doExplore && explorations <= count) { i--; continue; } // l'explore du tour suivant cherche AILLEURS
        if (got === 0) return { ok: false, reason: 'collect_failed' };
        break;
      }
    }
    // Boucle d'apprentissage (1d) : note "ce matériau a été trouvé dans ce biome ici" → mémoire du
    // groupe (event material_found capté par le manager). Robuste datapacks (on n'apprend que l'observé).
    if (bot._emit && bot._worldKey && block.name && biomeName) {
      try { bot._emit(materialFoundEvent(bot._worldKey, block.name, biomeName, block.position)); } catch (e) {}
    }
  }
  return { ok: true, got };
}

module.exports = { gather, isPathFailure, deadBlockIsLive, DEAD_BLOCK_TTL_MS, nearbyHostile, defendIfNeeded, woodExpeditionCount, WOOD_EXPEDITION, NO_MELEE,
  woodExploreShape, WOOD_NAKED_STEP, WOOD_NAKED_MAX_RADIUS };
