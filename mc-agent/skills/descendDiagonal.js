'use strict';
// Escalier diagonal 1×2 : à chaque palier, mine devant-bas (la marche) + devant (la tête)
// puis AVANCE physiquement via pathfinder.goto(GoalNear(footStepPos, 1)) — sinon le bot reste
// sur place et le dig du palier suivant tombe hors range (~6 blocs max, mineflayer).
// Anti-lave codé en dur : scan 5 voisins (devant, devant-bas, devant-haut, devant×2, devant-bas×2)
// avant CHAQUE dig. Vise Y target (-54 par défaut, juste au-dessus de la nappe de lave Y=-55→-63).
const { assessDrop, safeToDrop, isSpike, WATER } = require('./fallCheck');     // saut « joueur réel » vs pont
const { swallow } = require('../swallow');
const { createTeleportWatcher } = require('../teleport');
const { DANGER, VOID } = require('./mineDown');                // mêmes ensembles → 1 source de vérité
// Vrai Vec3 pour bot.blockAt (leçon dcd874d, déjà appliquée à branchMine/tunnelTo — PAS ici :
// un POJO nu throw .floored en vrai mineflayer → mineFor 'error' en boucle, vécu phase 2).
let vec3; try { vec3 = require('vec3'); } catch (e) { vec3 = null; }
function _at(q) { return vec3 ? vec3(q.x, q.y, q.z) : q; }

// Pathfinder est requis ici uniquement pour le DÉPLACEMENT (digs faits à la main). Pas de canDig
// custom pour ne pas que pathfinder mine autre chose que les blocs déjà ouverts par notre dig.
let goals;
try { goals = require('mineflayer-pathfinder').goals; } catch (e) { goals = null; }

const { ahead: cardinalFromYaw } = require('../heading');      // le cap du regard : on descend devant soi

const NO_PROGRESS_STEPS = 8;
// COINCÉ : TOURNER TOUT DE SUITE (23/12, rdvp1/NethBot1 : 24 trajets refusés d'affilée sur le même cap, puis un abri).
// Deux paliers sans descendre = cette marche-là ne se prendra pas ; un joueur essaie à côté. Seulement avec `maxTurns`.
const STUCK_TURN_STEPS = 2;
// Ce que pathfinder accepte de descendre d'un coup (Movements.maxDropDown, 4 chez nous) : au-delà il répond « No path ».
// Sauter un trou plus profond était jugé « sûr » ici et refusé là-bas : huit paliers sur place, `no_progress`.
const DEFAULT_MAX_DROP = 4;

// DIG INTERROMPU (23/10, NethBot1 session 408 : `descend_y16 dig_failed` ×8 en 10 min, 4 d'affilée au
// MÊME chantier y39, chacun ~0,3 s après le /home work). mineflayer n'a qu'UN dig à la fois : tout autre
// `bot.dig` (ramassage opportuniste du minerai à portée), une fuite de creeper ou un repas appelle
// `stopDigging` → le dig de l'escalier rejette « Digging aborted ». Ce n'est pas une impasse du terrain :
// on attend que la main soit libre et on retente le MÊME bloc, borné. Une erreur non transitoire
// (bloc incassable → « dig time … is Infinity ») échoue tout de suite. L'échec porte `err`.
// La reprise elle-même vit dans digRetry.js (partagée avec branchMine).
const { digPersist, waitHandFree, isTransientDigError, toolFor, hasPick, DIG_ATTEMPTS } = require('./digRetry');
const { createStepper } = require('./stepTo');                // le pas direct, pathfinder en repli
const { sinkCheck, lidFaces, OPEN_MAX, LID_MS, OFF, DOWN, PLUMB } = require('./shaft');   // droit sous ses pieds, un bloc par niveau
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOVED_MAX = 6;                // emporté loin de sa marche (fuite, recul) : on repart d'où l'on est, borné

// NE JAMAIS CREUSER AVEC LE MAUVAIS OBJET (23/12, butp1/NethBot3 : 8 marches en 180 s au lieu de 30 s). `equip` ratait
// en silence (fenêtre de craft restée ouverte, charge sur squelette) et la roche partait à la main, 7,5 s le bloc.
// En l'air, mineflayer compte aussi 5 fois le temps : on attend d'être posé. Et une marche dure 2-4 s : deux de suite
// au-delà de SLOW_STEP_MS = quelque chose cloche, on le dit au lieu d'attendre la limite de l'appelant.
const HOLD_TRIES = 6;
const GROUND_WAIT_MS = 1000;
const GOTO_MS = 8000;
const SLOW_STEP_MS = 10000;
const SLOW_STEPS = 2;
// PLUS UN BLOC DE GAGNÉ (23/12, carteB5/NethBot3 : 217 s pour 4 blocs) : la garde ci-dessus ne compte ni la survie ni
// l'attente de la main. Celle-ci part du dernier bloc gagné : STALL_WORK_MS de creusage et de marche, ou STALL_MS en tout
// (un vrai duel dure 15 s au plus, un repas 2 s), et l'escalier rend la main.
const STALL_WORK_MS = 25000;
const STALL_MS = 45000;
const BRIDGE_MS = 1200;             // un pont se pose en 0,3 s ; au-delà on passe à autre chose
const FLAT_MAX = 8;                 // pas à plat d'affilée pour contourner un trou (~1,3 s le pas)

/** Met `name` en main et le vérifie. false = la main ne suit pas (borné : HOLD_TRIES × 2 × retryMs). */
async function holdTool(bot, name, token, retryMs) {
  for (let i = 0; i < HOLD_TRIES; i++) {
    if (bot.heldItem && bot.heldItem.name === name) return true;
    if (token && token.cancelled) return true;             // l'appelant voit l'annulation juste après
    if (i > 0) await _sleep(retryMs * 2);
    const it = ((bot.inventory && bot.inventory.items()) || []).find((x) => x.name === name);
    if (!it) return true;                                  // cassé ou perdu : relu à la marche suivante
    try { await bot.equip(it, 'hand'); } catch (e) { swallow('descend:equip', e); }
    if (!('heldItem' in bot)) return true;
    if (!(bot.heldItem && bot.heldItem.name === name) && bot.currentWindow && typeof bot.closeWindow === 'function') bot.closeWindow(bot.currentWindow);
  }
  return !!(bot.heldItem && bot.heldItem.name === name);
}

/** L'état qui explique une descente lente, en une ligne. */
function whySlow(bot) {
  const e = bot.entity || {};
  const win = bot.currentWindow ? (bot.currentWindow.type || 'open') : 'none';
  return `held=${bot.heldItem ? bot.heldItem.name : 'none'} ground=${e.onGround !== false} water=${!!e.isInWater} win=${win}`;
}

/** `goto` borné : à l'échéance on coupe SON but (jamais celui d'un autre) et la boucle re-décide. */
async function gotoBounded(bot, goal, ms) {
  let timer = null;
  const late = new Promise((r) => { timer = setTimeout(() => r('late'), ms); });
  const job = bot.pathfinder.goto(goal);
  try {
    if (await Promise.race([job, late]) !== 'late') return;
    Promise.resolve(job).catch((e) => swallow('descend:goto_late', e));
    if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null);
  } finally { clearTimeout(timer); }
}

/** Creuse `t`, repris sur place après une coupure. `aim` : sous ses pieds, le regard déjà baissé. → { ok:true } | { ok:false, err, cancelled?, fluid?, moved? } */
function digStep(bot, t, token, retryMs, busy, hold, expired, aim = null) {
  return digPersist(bot, t, { token, busy, retryMs, prepare: hold, expired, aim,
    // Relu à chaque reprise : un autre a pu miner le bloc, ou de l'eau/lave a coulé dedans.
    reread: () => {
      const cur = bot.blockAt(_at(t.position));
      const p = bot.entity.position;
      if (aim && (Math.floor(p.x) !== t.position.x || Math.floor(p.z) !== t.position.z)) return { stop: { moved: true } };   // il n'est plus dessus
      if (!cur || VOID.has(cur.name)) return { done: true };
      if (isWater(cur.name) || DANGER.has(cur.name)) return { stop: { fluid: cur.name } };
      if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(cur)) return { stop: { moved: true } };
      return { block: cur };
    } });
}

function isLava(name) { return name === 'lava' || name === 'flowing_lava'; }
// Algues, herbiers et bulles SONT de l'eau : un fond d'herbier passait pour de la roche à creuser.
function isWater(name) { return WATER.has(name); }

// Blocs de remblai pour ponter un vide (mêmes matériaux que le murage anti-lave de branchMine).
const BRIDGE_BLOCKS = ['cobblestone', 'cobbled_deepslate', 'dirt', 'andesite', 'diorite', 'granite', 'tuff'];
const BRIDGE_FACES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];

/** Les pieds ou la tête du bot sont-ils dans l'eau ? */
function inWater(bot, x, y, z) {
  return [y, y + 1].some((k) => { const b = bot.blockAt(_at({ x, y: k, z })); return !!b && isWater(b.name); });
}

/**
 * Pose un bloc de remblai à `where` contre une paroi du trou. true si posé. Borné à `ms` en tout : `placeBlock` attend
 * 5 s par face refusée. Jamais contre la marche elle-même (la face d'au-dessus) : on clique à travers la roche, et
 * au-dessus d'une grande grotte l'escalier finit perché sur ce bloc (carteC9, 23/12).
 */
async function bridgeGap(bot, where, ms = BRIDGE_MS, faces = BRIDGE_FACES) {
  const items = (bot.inventory && bot.inventory.items()) || [];
  const mat = items.find((i) => BRIDGE_BLOCKS.includes(i.name));
  if (!mat || typeof bot.placeBlock !== 'function') return false;
  if (bot._mcaPlaceReady) await bot._mcaPlaceReady(where);   // sous un arc bandé : hors du délai (pillarPlace.js)
  const t0 = Date.now();
  for (const [dx, dy, dz] of faces) {
    const ref = bot.blockAt(_at({ x: where.x - dx, y: where.y - dy, z: where.z - dz }));
    if (!ref || ref.boundingBox !== 'block') continue;
    const left = ms - (Date.now() - t0);
    if (left <= 0) return false;
    let timer = null;
    const job = (async () => { await bot.equip(mat, 'hand'); await bot.placeBlock(ref, { x: dx, y: dy, z: dz }); return true; })();
    try {
      if (await Promise.race([job, new Promise((r) => { timer = setTimeout(() => r(false), left); })])) return true;
      job.catch((e) => swallow('descend:bridge_late', e));
    } catch (e) { /* autre face */ } finally { clearTimeout(timer); }
  }
  return false;
}

// Construit un GoalNear si pathfinder dispo (range=1 = arrive sur le bloc exact ou un voisin).
// Fallback : objet POJO accepté par notre fake-bot (tests).
// ⚠️ PUITS VERTICAL (live 22/10, NethBot3) : GoalNear(marche, 1) acceptait AUSSI le nœud « creuser
// sous ses pieds » — la case sous le bot est à distance 1 de la marche — et l'A* le préférait dès que le
// pas en avant coûtait un bloc de plus (marche non dégagée). Résultat mesuré : 30 paliers à x/z
// IDENTIQUES (y74→y44), un puits sous la base qui a tué 17 respawns. La fin exige donc la COLONNE de la
// marche (même x/z), à sa hauteur ou plus bas (saut survivable autorisé plus haut), jamais à côté.
function buildGoal(x, y, z) {
  if (goals && goals.GoalNear) {
    const g = new goals.GoalNear(x, y, z, 1);
    g.isEnd = (n) => !!n && n.x === x && n.z === z && n.y <= y && n.y >= y - 24;
    return g;
  }
  return { x, y, z };
}

const CAPS = [{ dx: 1, dz: 0 }, { dx: -1, dz: 0 }, { dx: 0, dz: 1 }, { dx: 0, dz: -1 }];

// LAVE À DEUX BLOCS (24/12, carteE6/NethBot3, carteE7 et carteE8/NethBot1 : quatre contacts en trois parties). Les sondages ne
// regardent que devant ; la mare longeait l'escalier, et la marche ouverte s'est remplie par le côté, ou derrière lui, par où il était
// passé. Aucune case ouverte à LAVA_R blocs, sauf s'il en est déjà là et que ce pas l'en éloigne. Au fond, elle est partout : comme avant.
const LAVA_R = 2;
const LAVA_DEEP_Y = -45;
/** À combien de blocs (cube) la lave est-elle de la colonne de cases (x, y0..y1, z) ? LAVA_R + 1 = rien de si près. */
function lavaGap(bot, x, y0, y1, z) {
  let gap = LAVA_R + 1;
  for (let a = -LAVA_R; a <= LAVA_R; a++) {
    for (let b = -LAVA_R; b <= LAVA_R; b++) {
      for (let h = y0 - LAVA_R; h <= y1 + LAVA_R; h++) {
        const g = Math.max(Math.abs(a), Math.abs(b), y0 - h, h - y1);
        if (g >= gap) continue;
        const q = bot.blockAt(_at({ x: x + a, y: h, z: z + b }));
        if (q && isLava(q.name)) gap = g;
      }
    }
  }
  return gap;
}
/** Debout en `p`, peut-il ouvrir la colonne de cases (x, y0..y1, z) ? `free` : elle l'est déjà, il y marche seulement ; jamais plus près. */
function lavaOk(bot, p, x, y0, y1, z, free = false) {
  if (p.y <= LAVA_DEEP_Y) return true;
  const gap = lavaGap(bot, x, y0, y1, z);
  if (gap > LAVA_R) return true;
  const here = lavaGap(bot, p.x, p.y, p.y + 1, p.z);
  if (free) return gap > here || (gap === LAVA_R && here === LAVA_R);
  if (gap <= here) return false;
  // Contre ses propres cases, à côté ou au-dessus, elle entrerait et descendrait l'escalier derrière lui : pas de marche d'ici.
  const hot = (a, h, b) => { const q = bot.blockAt(_at({ x: p.x + a, y: p.y + h, z: p.z + b })); return !!q && isLava(q.name); };
  return !hot(0, 2, 0) && !CAPS.some((d) => hot(d.dx, 0, d.dz) || hot(d.dx, 1, d.dz));
}

// L'ESCALIER TOURNE (22/12, `maxTurns`) : l'eau ou le vide devant n'occupe souvent qu'un côté. Rendre
// `water_ahead` faisait marcher le bot 30-50 blocs puis rejouer toute la préparation (ref1 B1 : 5 fois en 7 min).
// Un joueur tourne sur sa marche. Seulement AVANT d'avoir creusé, vers un côté dont les cases à ouvrir ne
// touchent aucun liquide, et loin de toute lave.
function dryAhead(bot, p, d) {
  const at = (x, y, z) => bot.blockAt(_at({ x, y, z }));
  const ax = p.x + d.dx, az = p.z + d.dz;
  // Cases à ouvrir (pieds, marche), dessus, dessous, celles d'après et les voisines de part et d'autre.
  const cells = [[ax, p.y + 1, az], [ax, p.y, az], [ax, p.y - 1, az], [ax, p.y - 2, az],
    [ax + d.dx, p.y, az + d.dz], [ax + d.dx, p.y - 1, az + d.dz]];
  for (const y of [p.y, p.y - 1]) cells.push([ax + d.dz, y, az + d.dx], [ax - d.dz, y, az - d.dx]);
  for (const [x, y, z] of cells) {
    const b = at(x, y, z);
    if (!b || isWater(b.name) || isLava(b.name) || DANGER.has(b.name)) return false;
  }
  return lavaOk(bot, p, ax, p.y - 1, p.y + 1, az);
}
/** … et un sol sous la marche (l'eau est déjà écartée), pas la pointe d'une stalagmite. */
function sideClear(bot, p, d) {
  if (!dryAhead(bot, p, d)) return false;
  const under = bot.blockAt(_at({ x: p.x + d.dx, y: p.y - 2, z: p.z + d.dz }));
  return !VOID.has(under.name) && !isSpike(under);
}
// `capOk(p, d)` : l'appelant préfère ce côté (pas de nid de monstres sur sa route) ; sans lui, n'importe quel côté libre.
// `bar(x, y, z)` : case interdite (deep dark, 24/12), et là pas de repli.
function sideTurn(bot, p, dir, fresh, dead = null, capOk = null, bar = () => false) {
  const sides = [{ dx: -dir.dz, dz: dir.dx }, { dx: dir.dz, dz: -dir.dx }];
  if (fresh) sides.push({ dx: -dir.dx, dz: -dir.dz });   // demi-tour : seulement avant la 1re marche
  if (dead) dead.add(dir.dx + ',' + dir.dz);
  const free = sides.filter((d) => !(dead && dead.has(d.dx + ',' + d.dz)) && !bar(p.x + d.dx, p.y - 1, p.z + d.dz) && sideClear(bot, p, d));
  const liked = (d) => { try { return !capOk || !!capOk(p, d); } catch (e) { return true; } };
  return free.find(liked) || free[0] || null;
}

// UN TROU N'ARRÊTE PAS UN JOUEUR (23/12, carteC9/NethBot2 : quatre `drop_ahead` au même endroit, 5 min perdues à y 43-45).
// L'escalier arrivait sur le TOIT d'une grande grotte : vide sous la marche des quatre côtés, rien contre quoi poser. Un
// joueur longe la grotte de niveau jusqu'à la roche, puis reprend sa descente. Ordre : tourner, poser un bloc contre une
// paroi, aller à plat, et seulement alors rendre la main.
const FALLING = new Set(['gravel', 'sand', 'red_sand', 'suspicious_gravel', 'suspicious_sand']);
const isBad = (b) => !b || isWater(b.name) || isLava(b.name) || DANGER.has(b.name);

/** Un pas à plat de `p` vers `d` : sol plein (qui ne tombera pas), aucun liquide autour des deux cases à ouvrir. */
function flatClear(bot, p, d) {
  const at = (x, y, z) => bot.blockAt(_at({ x, y, z }));
  const ax = p.x + d.dx, az = p.z + d.dz;
  const floor = at(ax, p.y - 1, az), under = at(ax, p.y - 2, az);
  if (isBad(floor) || floor.boundingBox !== 'block' || isSpike(floor) || (FALLING.has(floor.name) && (!under || VOID.has(under.name)))) return false;
  const cells = [[ax, p.y + 2, az]];
  for (const y of [p.y, p.y + 1]) cells.push([ax, y, az], [ax + d.dx, y, az + d.dz], [ax + d.dz, y, az + d.dx], [ax - d.dz, y, az - d.dx]);
  if (!cells.every(([x, y, z]) => !isBad(at(x, y, z)))) return false;
  return lavaOk(bot, p, ax, p.y, p.y + 1, az, VOID.has(at(ax, p.y, az).name) && VOID.has(at(ax, p.y + 1, az).name));
}

/** Par où reprendre la descente : le cap qui demande le moins de pas à plat avant une marche au sol ferme. `strict` : jamais hors de capOk. → { dir, left } | null */
function findWay(bot, p, dir, max, capOk = null, strict = false, bar = () => false) {
  const caps = [dir, { dx: -dir.dz, dz: dir.dx }, { dx: dir.dz, dz: -dir.dx }, { dx: -dir.dx, dz: -dir.dz }];
  const scan = (dirs) => {
    let best = null;
    for (const d of dirs) {
      for (let k = 0; k <= max && (!best || k < best.left); k++) {
        const c = { x: p.x + k * d.dx, y: p.y, z: p.z + k * d.dz };
        if (sideClear(bot, c, d) && !bar(c.x + d.dx, c.y - 1, c.z + d.dz)) { best = { dir: d, left: k }; break; }
        if (!flatClear(bot, c, d) || bar(c.x + d.dx, c.y, c.z + d.dz)) break;
      }
    }
    return best;
  };
  const liked = capOk ? caps.filter((d) => { try { return !!capOk(p, d); } catch (e) { return true; } }) : caps;   // pas vers un nid, sauf s'il n'y a que ça
  return scan(liked) || (liked.length < caps.length && !strict ? scan(caps) : null);
}

// `stopWhen` (optionnel, () => bool, 21/10) : relu avant CHAQUE palier ; vrai → on s'arrête net avec
// {ok:true, stopped:true}. Sert à l'escalier « pierre » (stoneDig.js) : un joueur qui veut 30 cobble
// creuse un escalier jusqu'à les avoir, il ne descend pas jusqu'à Y16. Un prédicat qui lève = « non ».
// `steer` (optionnel, (pieds, cap) => cap | null, 23/12) : le cap voulu par l'appelant, relu avant chaque marche
// (caveIron.stairDir : finir sur la grappe). Jamais vers un liquide, ni vers un cap déjà refusé à ce palier ; null = on garde le sien.
// TÉLÉPORTÉ PENDANT LA DESCENTE (23/12, butp1/NethBot3 : /home safe sur un tireur à y 33 → l'escalier repartait
// depuis la base). Un échantillon de position qui saute de plus de TP_JUMP blocs (la marche et la chute font moins
// d'un bloc à 4 blocs par tick) : ce chantier est ailleurs, on rend la main avec `teleported`.
// `shaft` (23/12) : droit sous ses pieds partout où c'est sûr (shaft.js), la marche sinon. `capOk(pieds, PLUMB)` dit non près d'un
// nid, ou quand il faut encore avancer vers la cible. Bilan `shaft` { levels, ms, lids, why } : niveaux, temps, têtes couvertes, refus.
const TP_JUMP = 8;
// `avoid(case)` (24/12, défaut `bot._mcaDarkAvoid`) : à moins de 16 blocs d'un crieur, ou dans la zone d'un warden (deepDark.js), on ne creuse pas. Il tourne,
// longe à plat, puis rend `deep_dark`. Déjà dedans, il rend la main aussi : c'est à l'appelant de partir.
// `spent` (23/12) : où est passé le temps (ms) — survie, attente de la main, creusage (outil compris), marche — et
// `forced`, les positions imposées par le serveur (piège #82 : 5 par seconde = chaque pas refusé).
async function descendDiagonal(bot, opts = {}, token = null) {
  const spent = { survival: 0, hand: 0, dig: 0, walk: 0, forced: 0 };
  const holes = { n: 0, turn: 0, flat: 0, bridge: 0, ms: 0 };  // trous rencontrés, ce qui les a passés, temps jusqu'au bloc suivant
  const run = async (tp) => {
    const tok = { get cancelled() { return !!(token && token.cancelled) || tp(); } };
    const legs = createStepper(bot, { token: tok, busy: opts.handBusy });
    let r;
    const sunk = { levels: 0, ms: 0, lids: 0, why: {} };
    try { r = await _descend(bot, opts, token, tp, spent, holes, legs, sunk); } finally { legs.end(); }
    return Object.assign(r, { spent }, holes.n ? { holes } : null, legs.stats.n ? { legs: legs.stats } : null, opts.shaft ? { shaft: sunk } : null);
  };
  if (typeof bot.on !== 'function' || typeof bot.removeListener !== 'function') return run(() => false);
  const watch = createTeleportWatcher({ threshold: TP_JUMP });
  const see = () => watch.update(bot.entity && bot.entity.position);
  see();
  bot.on('move', see);
  const seeForced = () => { spent.forced++; see(); };
  bot.on('forcedMove', seeForced);
  try { return await run(() => !!watch.peek()); }
  finally { bot.removeListener('move', see); bot.removeListener('forcedMove', seeForced); }
}

async function _descend(bot, { targetY = -54, maxDepth = 200, onSurvivalTick = null, survivalEvery = 4, stopWhen = null, digRetryMs = 400, maxTurns = 0, slowStepMs = SLOW_STEP_MS, gotoMs = GOTO_MS, handBusy = null, stallWorkMs = STALL_WORK_MS, stallMs = STALL_MS, bridgeMs = BRIDGE_MS, capOk = null, steer = null, shaft = false, behind = null, avoid = null } = {}, outer, teleported, spent, holes, legs, sunk) {
  const token = { get cancelled() { return !!(outer && outer.cancelled) || teleported(); } };
  const out = () => (outer && outer.cancelled) || !teleported() ? { ok: true, reachedY, cancelled: true }
    : { ok: false, reachedY: bot.entity.position.y, reason: 'teleported' };
  let reachedY = bot.entity && bot.entity.position ? bot.entity.position.y : 0;
  if (reachedY <= targetY) return { ok: true, reachedY };

  // Cap arrondi UNE FOIS au début — on garde l'alignement à la grille pour toute la descente.
  // `maxTurns` > 0 : l'eau ou le vide devant le fait tourner (sideTurn).
  let dir = cardinalFromYaw(bot.entity.yaw || 0);
  let turns = 0;
  let steps = 0;
  // SURPLACE (21/10, NethBot3 : `descend_y16` → `max_depth` ×19, chacun en 10-20 s) : 200 « paliers »
  // en 10 s = AUCUN palier réel — les cibles étaient air / invisibles (canSeeBlock) et le goto vers la
  // marche échouait aussitôt, donc `steps++` tournait à vide jusqu'à maxDepth. Un escalier descend d'un
  // bloc par palier : NO_PROGRESS_STEPS paliers sans gagner un bloc de profondeur = on est coincé ici,
  // échec NOMMÉ `no_progress` (positionnel → l'appelant tourne/se décale, cf. dropAhead.js).
  let bestY = Infinity;
  let stagnant = 0;
  let slow = 0;
  let lastTurnAt = -1;
  let moved = 0;
  const clock = async (k, fn) => { const t0 = Date.now(); try { return await fn(); } finally { spent[k] += Date.now() - t0; } };
  let gainAt = Date.now();                                   // dernier bloc gagné, et le temps de travail à cet instant
  let gainWork = 0;
  const work = () => spent.dig + spent.walk;
  const stalled = () => work() - gainWork >= stallWorkMs || Date.now() - gainAt >= stallMs;
  const giveUp = () => ({ ok: false, reachedY, reason: 'too_slow', steps,
    err: `${whySlow(bot)} stall=${Math.round((Date.now() - gainAt) / 1000)}s work=${Math.round((work() - gainWork) / 1000)}s` });
  let deadCaps = new Set();                                  // caps déjà essayés sans succès depuis la dernière marche
  let levelTurns = 0;                                        // virages et pas à plat depuis le dernier bloc gagné : un colimaçon en fait un par marche
  let levelFlats = 0;
  let way = null;                                            // { dir, left } : pas à plat qui restent avant la prochaine marche
  let holeAt = 0;
  let noBridge = false;
  let stepT0 = 0;
  let col = null;                                            // { x, z, top, lid, tried, shut } : sa colonne, le palier d'où il y est entré
  let lastY = -Infinity;
  let sinkAt = 0;

  // SANS PIOCHE : on ne creuse JAMAIS la roche à la main (~9 s/bloc deepslate, absurde —
  // vécu V3Res4). L'appelant déclenche la récupération de pioche. Relu avant CHAQUE bloc : elle casse en pleine marche.
  const noPick = () => !hasPick(bot);
  // Pioche : diamant s'il y en a, fer dans l'ardoise au-delà de 60 coups, sinon pierre (gear.js), rechoisie à chaque reprise.
  const hold = async (b) => { const tool = toolFor(bot, b); return !tool || holdTool(bot, tool.name, token, digRetryMs); };
  /** Casse `t`, outil en main et posé au sol. null = c'est fait, 'carried' = emporté loin de lui, sinon le résultat à rendre. */
  const cut = async (t, { start = null, aim = null } = {}) => {
    if (noPick()) return { ok: false, reachedY, reason: 'no_pickaxe' };
    if (stalled()) return giveUp();
    if (!(await clock('dig', () => hold(t)))) return { ok: false, reachedY, reason: 'tool_refused', err: whySlow(bot) };
    const g0 = Date.now();
    while (bot.entity.onGround === false && !bot.entity.isInWater && Date.now() - g0 < GROUND_WAIT_MS) await _sleep(50);
    if (start) start();
    const d = await clock('dig', () => digStep(bot, t, token, digRetryMs, handBusy, async (b) => !noPick() && hold(b), stalled, aim));
    stepT0 += d.waited || 0;
    spent.dig -= d.waited || 0; spent.hand += d.waited || 0;
    if (d.cancelled || token.cancelled) return out();
    if (d.fluid) return { ok: false, reachedY, reason: isWater(d.fluid) ? 'water_ahead' : 'lava_ahead' };
    if (d.expired) return giveUp();
    if (d.noTool) return { ok: false, reachedY, reason: noPick() ? 'no_pickaxe' : 'tool_refused', err: whySlow(bot) };
    if (d.moved && ++moved <= MOVED_MAX) return 'carried';
    return d.ok ? null : { ok: false, reachedY, reason: 'dig_failed', err: d.err || 'unknown' };
  };
  const barred = avoid || (typeof bot._mcaDarkAvoid === 'function' ? (q) => bot._mcaDarkAvoid(q, 'stair') : null);
  const dark = (x, y, z) => { try { return !!barred && !!barred({ x, y, z }); } catch (e) { return false; } };
  const at = (x, y, z) => bot.blockAt(_at({ x, y, z }));
  const liked = (p, d) => { try { return !capOk || !!capOk(p, d); } catch (e) { return true; } };
  /** Un niveau droit sous ses pieds. 'sunk' = le bloc est parti, null = pas ici (une marche), sinon ce que rend `cut`. */
  const sink = async (x, y, z) => {
    const no = (why) => { sunk.why[why] = (sunk.why[why] || 0) + 1; return null; };
    const p = { x, y, z };
    const s = sinkCheck(at, x, y, z);
    if (s.why) return no(s.why);
    // Pas vers un nid, sauf s'il y en a de tous les côtés ; dirigé, c'est la profondeur à garder pour avancer, et elle ne se discute pas.
    if (!liked(p, PLUMB) && (steer || CAPS.some((d) => liked(p, d)))) return no('way');
    if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(s.block)) return no('reach');
    if (!lavaOk(bot, p, x, y - 1, y - 1, z)) return no('lava');
    if (dark(x, y - 1, z)) return no('dark');
    if (col.top - y >= OPEN_MAX && !col.lid) {
      if (col.tried) return no('open');
      col.tried = true;
      const roof = at(x, y + 2, z);
      if (!(roof && roof.boundingBox === 'block')) {
        if (!(await clock('dig', () => bridgeGap(bot, { x, y: y + 2, z }, LID_MS, lidFaces(bot.entity.yaw || 0))))) return no('open');
        sunk.lids++;
      }
      col.lid = true;
    }
    const e = bot.entity.position;
    if (Math.max(Math.abs(e.x - x - 0.5), Math.abs(e.z - z - 0.5)) > OFF && !(await clock('walk', () => legs.center()))) return token.cancelled ? out() : no('edge');
    const r = await cut(s.block, { aim: () => bot.look(bot.entity.yaw || 0, DOWN) });
    if (r && r.err === 'void_below') { col.shut = true; return no('guard'); }   // la garde du sol (floorGuard.js) en sait plus que lui
    if (r) return r;
    legs.fell();
    return 'sunk';
  };
  const late = () => { slow = Date.now() - stepT0 >= slowStepMs ? slow + 1 : 0; return slow >= SLOW_STEPS; };
  const tooSlow = () => ({ ok: false, reachedY, reason: 'too_slow', err: whySlow(bot), steps });
  const carriedOff = () => { bestY = Infinity; stagnant = 0; deadCaps = new Set(); way = null; };

  while (steps < maxDepth) {
    if (token.cancelled) return out();
    if (typeof stopWhen === 'function') {
      let stop = false;
      try { stop = !!stopWhen(); } catch (e) { stop = false; }
      if (stop) return { ok: true, reachedY: bot.entity.position.y, stopped: true };
    }
    // SURVIE PENDANT LA DESCENTE (hole E / bug review #7) : la descente Y64→-58 dure plusieurs minutes,
    // pendant lesquelles AUCUNE survie ne tournait (réflexes event-driven seuls). Hook LÉGER tous les
    // survivalEvery paliers : combat/fuite/manger UNIQUEMENT (l'appelant n'y met PAS ensureTorches —
    // miner du charbon déplacerait le bot et désalignerait l'escalier). Best-effort, jamais bloquant.
    if (onSurvivalTick && steps % survivalEvery === 0) {
      try { await clock('survival', () => onSurvivalTick(steps)); } catch (e) { /* survie best-effort */ }
      if (token.cancelled) return out();
    }

    // Une bouchée, un duel ou une fuite tient le bot : ni coup de pioche ni but par-dessus, on reprend après.
    if (handBusy) { await clock('hand', () => waitHandFree(bot, { token, busy: handBusy, stepMs: Math.min(100, digRetryMs) })); if (token.cancelled) return out(); }
    stepT0 = Date.now();                                   // après la survie : un combat n'est pas une marche lente
    // POSÉ D'ABORD (23/12) : `goal_reached` et la fin du pas tombent au début de la chute. Lu en l'air, aucun bloc n'est « en
    // vue » : l'escalier n'en creusait aucun et pathfinder faisait tout, dans le temps compté comme de la marche.
    await clock('walk', () => legs.land());
    const landed = Date.now();
    if (sinkAt) { sunk.ms += landed - sinkAt; sinkAt = 0; }
    if (token.cancelled) return out();
    const p = bot.entity.position;
    const fx = Math.floor(p.x);
    const fy = Math.floor(p.y);
    const fz = Math.floor(p.z);
    reachedY = p.y;
    if (p.y <= targetY) return turns ? { ok: true, reachedY, turns } : { ok: true, reachedY };
    if (fy < bestY) {
      bestY = fy; stagnant = 0; deadCaps = new Set(); gainAt = Date.now(); gainWork = work();
      levelTurns = 0; levelFlats = 0; way = null; noBridge = false;
      if (holeAt) { holes.ms += Date.now() - holeAt; holeAt = 0; }
    }
    else if (stalled()) return giveUp();
    else if (++stagnant >= NO_PROGRESS_STEPS) return { ok: false, reachedY, reason: 'no_progress', steps };
    // DANS L'EAU et ça n'avance plus : pathfinder ne descend jamais dans un liquide, aucun cap n'y changera rien.
    if (stagnant >= STUCK_TURN_STEPS && inWater(bot, fx, fy, fz)) return { ok: false, reachedY, reason: 'water_ahead', err: 'in_water', steps };

    // PAS À PLAT en cours (contourner un trou) : relu à chaque pas, le terrain a pu changer.
    if (way && way.left > 0 && (!flatClear(bot, { x: fx, y: fy, z: fz }, way.dir) || dark(fx + way.dir.dx, fy, fz + way.dir.dz))) way = null;
    const flat = !!(way && way.left > 0);
    if (flat) dir = way.dir;
    else if (!way && typeof steer === 'function') {
      let d = null;
      try { d = steer({ x: fx, y: fy, z: fz }, dir); } catch (e) { swallow('descend:steer', e); }
      if (d && (d.dx !== dir.dx || d.dz !== dir.dz) && !deadCaps.has(d.dx + ',' + d.dz) && dryAhead(bot, { x: fx, y: fy, z: fz }, d) && !dark(fx + d.dx, fy - 1, fz + d.dz)) dir = d;
    }

    // TOUT DROIT D'ABORD : un bloc au lieu de trois.
    if (!col || col.x !== fx || col.z !== fz) col = { x: fx, z: fz, top: Math.max(fy, lastY) };
    lastY = fy;
    // POURSUIVI (24/12) : ce qui est ouvert dans son dos se bouche dès que la marche s'y prête, puis il continue (index.js, closeBehind).
    if (behind && behind.due(dir)) {
      const b0 = Date.now();
      if (await clock('survival', () => behind.close(dir))) col.lid = true;
      stepT0 += Date.now() - b0;
      if (token.cancelled) return out();
    }
    if (shaft && !flat && !col.shut && legs.able && bot.entity.onGround === true) {
      const r = await sink(fx, fy, fz);
      if (r === 'sunk') { sunk.levels++; sinkAt = landed; steps++; if (late()) return tooSlow(); continue; }
      if (r === 'carried') { carriedOff(); continue; }
      if (r) return r;
      // Pas ici : la marche part, sans cible à rejoindre, du côté où il pourra reprendre tout droit.
      const p0 = { x: fx, y: fy, z: fz };
      const d = steer || way ? null : [dir, { dx: -dir.dz, dz: dir.dx }, { dx: dir.dz, dz: -dir.dx }].find((c) => !deadCaps.has(c.dx + ',' + c.dz)
        && liked(p0, c) && !dark(fx + c.dx, fy - 1, fz + c.dz) && sideClear(bot, p0, c) && !sinkCheck(at, fx + c.dx, fy - 1, fz + c.dz).why);
      if (d) dir = d;
    }

    // 5 sondages anti-lave/anti-cave : devant-bas (cible escalier), devant (yeux), devant-haut,
    // devant×2 (à voir si grotte plus loin), devant-bas×2 (idem niveau pied).
    const ahead = { x: fx + dir.dx, y: fy, z: fz + dir.dz };
    const aheadLow = { x: ahead.x, y: fy - 1, z: ahead.z };
    const aheadHigh = { x: ahead.x, y: fy + 1, z: ahead.z };
    const ahead2 = { x: fx + 2 * dir.dx, y: fy, z: fz + 2 * dir.dz };
    const ahead2Low = { x: ahead2.x, y: fy - 1, z: ahead2.z };

    const turn = (stuck = false) => {
      if (levelTurns >= maxTurns || fy <= -45) return false;
      const d = sideTurn(bot, { x: fx, y: fy, z: fz }, dir, steps === 0 || stuck, stuck ? deadCaps : null, capOk, dark);
      if (!d) return false;
      dir = d; turns++; levelTurns++; way = null;
      return true;
    };
    /** Une autre voie que la marche d'avant : un virage (max = 0), ou des pas à plat puis une marche. */
    const detour = (max, strict = false) => {
      if (maxTurns <= 0 || levelTurns >= maxTurns || levelFlats >= FLAT_MAX * 2 || fy <= -45) return false;
      const w = findWay(bot, { x: fx, y: fy, z: fz }, dir, max, capOk, strict, dark);
      if (!w) return false;
      if (!holeAt) { holeAt = Date.now(); holes.n++; }
      if (w.dir.dx !== dir.dx || w.dir.dz !== dir.dz) { turns++; levelTurns++; holes.turn++; }
      way = w; dir = w.dir; stagnant = 0;
      return true;
    };

    if (stagnant >= STUCK_TURN_STEPS && stagnant % STUCK_TURN_STEPS === 0 && lastTurnAt !== steps && turn(true)) { lastTurnAt = steps; continue; }

    if (!flat && dark(aheadLow.x, aheadLow.y, aheadLow.z)) {
      if (turn() || detour(FLAT_MAX)) continue;
      return { ok: false, reachedY, reason: 'deep_dark', steps };
    }
    // La lave d'abord : un autre côté s'il y en a un, sinon il rend la main avant d'ouvrir. À plat, `flatClear` a déjà tout regardé.
    if (!flat && !lavaOk(bot, { x: fx, y: fy, z: fz }, ahead.x, fy - 1, fy + 1, ahead.z)) {
      if (turn() || detour(FLAT_MAX)) continue;
      return { ok: false, reachedY, reason: 'lava_ahead' };
    }
    const probes = flat ? [] : [ahead, aheadLow, aheadHigh, ahead2, ahead2Low].map((q) => bot.blockAt(_at(q)));
    if (maxTurns > 0 && probes.some((b) => b && isWater(b.name)) && !probes.some((b) => b && isLava(b.name)) && (turn() || detour(FLAT_MAX))) continue;
    for (const b of probes) {
      if (b && isLava(b.name)) return { ok: false, reachedY, reason: 'lava_ahead' };
      // EAU devant (anti-noyade descente, BUG live 16/06) : une poche d'aquifère localisée → on
      // TOURNE (l'appelant longe 8 blocs dans une nouvelle direction), jamais creuser/avancer dedans.
      if (b && isWater(b.name)) return { ok: false, reachedY, reason: 'water_ahead' };
    }
    // À Y≤-50, l'air devant signale grotte/lave/chute → on s'arrête (cf. spec §3 anti-lave).
    if (p.y <= -49) {
      for (const b of probes) {
        if (b && VOID.has(b.name)) return { ok: false, reachedY, reason: 'air_at_y_-50' };
      }
    }

    // ANTI-CHUTE « joueur réel » (affinage Massii 07/06) : vide ≥2 sous la marche → on évalue
    // la chute. Survivable (dégâts ≤ ½ PV, ou EAU en bas) ET pas d'overshoot sous targetY →
    // on SAUTE (la chute est un raccourci de descente, bien plus rapide qu'un pont). Sinon
    // on tourne, on pose un bloc contre une paroi ou on va à plat ; rien de tout ça → drop_ahead.
    let down = flat ? 0 : 1;                                 // de combien ce pas fait descendre (2 ou 3 : un trou sans dégât)
    if (!flat) {
      const under1 = bot.blockAt(_at({ x: aheadLow.x, y: aheadLow.y - 1, z: aheadLow.z }));
      const under2 = bot.blockAt(_at({ x: aheadLow.x, y: aheadLow.y - 2, z: aheadLow.z }));
      // De l'eau JUSTE sous la marche, ou un seul bloc d'air plus bas : la marche donne dans la mare (23/12, rdvp1/NethBot1,
      // deux fois : 7 blocs de descente, puis sous l'eau jusqu'au réflexe de noyade). Seuls les vides ≥ 2 étaient regardés.
      const wetFloor = !!((under1 && isWater(under1.name)) || (under1 && VOID.has(under1.name) && under2 && isWater(under2.name)));
      // La pointe d'une stalagmite aux mêmes endroits (24/12, carteE21/NethBot3 3,3) : un sol pour nous, 1 à 3 PV pour lui.
      const spiky = isSpike(under1) || !!(under1 && VOID.has(under1.name) && isSpike(under2));
      if (wetFloor || spiky || (under1 && VOID.has(under1.name) && under2 && VOID.has(under2.name))) {
        const a = assessDrop(bot, { x: aheadLow.x, y: aheadLow.y - 1, z: aheadLow.z },
          { blockAt: (q) => bot.blockAt(_at(q)) });
        const noOvershoot = (aheadLow.y - 1 - a.depth) >= targetY - 6;
        // EAU en bas (anti-noyade descente, BUG live 16/06) : safeToDrop la croit sûre (anti dégâts de
        // chute) MAIS une nappe profonde NOIE. On ne SAUTE JAMAIS dans l'eau en descente → pont ; sans
        // pont possible → water_ahead (l'appelant tourne), jamais le saut noyade.
        const landingWater = wetFloor || (a.surface === 'water');
        const mv = bot.pathfinder && bot.pathfinder.movements;
        const maxDrop = mv && Number.isFinite(mv.maxDropDown) ? mv.maxDropDown : DEFAULT_MAX_DROP;
        const tooDeep = a.depth + 2 > maxDrop;               // sol à (fy − 2 − depth) : pathfinder refuse, on ponte ou on tourne
        if (landingWater || tooDeep || !(safeToDrop(a, bot.health) && noOvershoot)) {
          if (!holeAt) { holeAt = Date.now(); holes.n++; }
          if (detour(0, !!steer)) continue;                  // dirigé : poser un bloc ou aller à plat vers la cible avant de s'en éloigner
          const taken = isSpike(under1);                     // la case du pont est déjà prise, par la pointe : rien à y poser
          const bridged = !noBridge && !taken && await clock('dig', () => bridgeGap(bot, { x: aheadLow.x, y: aheadLow.y - 1, z: aheadLow.z }, bridgeMs));
          if (bridged) holes.bridge++;
          else {
            if (!taken) noBridge = true;                     // une pose refusée le reste : pas une seconde de plus par pas à plat
            if (detour(FLAT_MAX)) continue;
            return { ok: false, reachedY, reason: landingWater ? 'water_ahead' : 'drop_ahead' };
          }
        } else down = Math.min(3, a.depth + 1);
        // sinon : on laisse le pas se faire — le bot tombe, la boucle reprend du nouveau y
      } else if (under1 && VOID.has(under1.name)) down = 2;
    }

    if (noPick()) return { ok: false, reachedY, reason: 'no_pickaxe' };
    // DEVANT-HAUT D'ABORD (23/12) : passer la marche demande trois cases, la troisième était laissée au pathfinder, qui
    // recalculait un chemin et creusait lui-même à chaque marche ; son dig et le nôtre se coupaient l'un l'autre.
    // Cibles à miner : DEVANT (les yeux, face adjacente visible) PUIS devant-bas — l'ordre
    // inverse minait la marche À TRAVERS LE COIN (irréaliste, vécu V3Res3). Chaque dig est
    // gaté reachability (ligne de vue + portée) quand mineflayer expose les checks.
    const targets = (flat ? [aheadHigh, ahead] : [aheadHigh, ahead, aheadLow]).map((q) => bot.blockAt(_at(q)));
    let carried = false;
    for (const t of targets) {
      if (!t) continue;                                       // unloaded → skip
      if (VOID.has(t.name)) continue;                         // déjà air → rien à faire
      if (isWater(t.name)) return { ok: false, reachedY, reason: 'water_ahead' };  // ne JAMAIS creuser dans l'eau
      if (DANGER.has(t.name)) return { ok: false, reachedY, reason: 'lava_ahead' };
      // Reachability « vrai joueur » : pas de minage en diagonale à travers un coin.
      if (typeof bot.canSeeBlock === 'function' && !bot.canSeeBlock(t)) continue; // re-tenté après le bloc visible
      if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(t)) continue;
      // Tête et pieds ouverts : il s'avance sur sa marche pendant qu'il la creuse, comme un joueur.
      const r = await cut(t, { start: t.position.y === aheadLow.y ? () => legs.start(ahead, { down }) : null });
      if (r === 'carried') { carried = true; break; }
      if (r) return r;
    }
    if (carried) { carriedOff(); continue; }

    // AVANCE : pathfinder.goto vers la marche (devant-bas) — c'est le seul moyen FIABLE de
    // déplacer le bot horizontalement en prod (mineflayer écrase toute mutation directe de
    // bot.entity.position au tick suivant). En tests, le fake-bot simule le téléport.
    if (token.cancelled) return out();                      // annulé pendant le dernier dig
    // Le pas direct (commencé pendant le creusage, ou maintenant) ; pathfinder seulement s'il n'aboutit pas.
    const low = flat ? null : bot.blockAt(_at(aheadLow));
    const stepped = (flat || (low && VOID.has(low.name))) && await clock('walk', async () => { if (!legs.cell) legs.start(ahead, { down }); return legs.arrive(); });
    if (!stepped) legs.stop();
    if (!stepped && !token.cancelled && bot.pathfinder && bot.pathfinder.goto) {
      const _g0 = Date.now();
      try {
        const to = flat ? ahead : aheadLow;
        await clock('walk', () => gotoBounded(bot, buildGoal(to.x, to.y, to.z), gotoMs));
      } catch (e) {
        // Inaccessible ponctuellement : on retente au tour suivant. Rejeté AUSSITÔT = un autre vient de changer le
        // but : souffler, sinon les paliers sans progrès brûlent tous en moins d'une seconde (22/12, comb1 B1).
        if (Date.now() - _g0 < 50) await _sleep(digRetryMs);
      }
    }

    if (late()) return tooSlow();
    if (flat) {
      // Un pas à plat réussi est un progrès : ni surplace, ni marche de comptée (l'appelant borne la profondeur, pas le détour).
      const q = bot.entity.position;
      if (Math.floor(q.x) === ahead.x && Math.floor(q.z) === ahead.z) {
        way.left--; levelFlats++; holes.flat++; stagnant = 0; gainAt = Date.now(); gainWork = work();
      }
      continue;
    }
    steps++;
  }

  return { ok: false, reachedY, reason: 'max_depth' };
}

module.exports = { descendDiagonal, cardinalFromYaw, NO_PROGRESS_STEPS, STUCK_TURN_STEPS, buildGoal, DIG_ATTEMPTS, isTransientDigError };
