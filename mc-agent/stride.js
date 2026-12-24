'use strict';
// FOULÉE (23/12/2026). mineflayer-pathfinder passe par le centre de chaque case et ne regarde que la suivante. Mesuré sur
// le terrain des parties (vraie bibliothèque, vraie physique) : 2,6 blocs/s en montagne contre 5,6 au sprint. Le temps part :
//   1. au pied des marches : il saute trop tard, percute la face, repart de zéro (~0,45 s par marche) ;
//   2. dans les angles, frottés un par un ;
//   3. dans de faux `stuck` : tant que l'A* cherche, elle ne sait plus que le bot avance → calcul jeté toutes les 3,5 s ;
//   4. sur une case qu'il n'atteindra pas (rive trop haute, bord gardé) : même chemin redonné sans fin, 3,5 s par essai.
//   5. sur l'arête des cases : elle ne centre le chemin que jusqu'au premier bloc à ouvrir, et compte sur un nouveau calcul après
//      chaque coup. Le bloc du haut d'une marche descendante (deux crans au-dessus de la case) n'en déclenche pas : il longeait la
//      paroi jusqu'à la case d'à côté du but, et y restait (15 s, carte B) ;
//   6. au bord d'un vide, d'où le corps dépasse d'un tiers de bloc : le chemin partait de la case de son centre, celle du vide. Le premier
//      bloc d'un pont se posait contre de l'air (cinq secondes d'attente), ou restait hors d'atteinte pour de bon.
// Rien n'est changé dans node_modules : `path_update` donne le tableau VIVANT du chemin (même astuce que placeReturn.js).
//
// Couper court n'est permis que si la VRAIE physique, simulée d'ici, y va d'une traite : sans toucher un mur, sans eau, sans
// trou, sans case pénalisée par nos gardes (lave, blocs à éviter). Sinon la bibliothèque garde sa case suivante.
const { performance } = require('perf_hooks');
const vec3 = require('vec3');
const { PlayerState } = require('prismarine-physics');
const { footing } = require('./edgeGuard');

const REACH = 0.35;             // tolérance d'arrivée de la bibliothèque
const HALF = 0.3;               // demi-largeur du joueur
const LOOK = 9;                 // blocs visés d'avance, au plus
const RUN_TICKS = 45;
const JUMP_TICKS = 20;          // horizon de son propre canSprintJump : au-delà elle refuserait le saut
const CUTS_PER_TICK = 4;
const REST_MS = 700;            // chemin rendu case par case : on n'y retouche pas tout de suite
const THINK_MS = 3300;          // calcul long alors qu'on avance : on le relance d'ici, sans lâcher les touches
const THINK_MOVED = 4;
const HALT_TICKS = 10;          // à l'arrêt au sol : elle ne sait plus avancer
const PUSH_TICKS = 40;          // elle pousse (mur, rive) sans avancer de PUSH_MOVED
const PUSH_MOVED = 0.7;
const BAD_TRIES = 2;
const BAD_MS = 45000;
const BAD_COST = 101;           // > 100 : la bibliothèque écarte la case
const SAFE_FALL = 3.05;         // au-delà une chute blesse, 1 PV par bloc, et chaque PV repris coûte 1,5 de faim

const free = (n) => !!n && n.toBreak.length === 0 && n.toPlace.length === 0;
const cellKey = (n) => Math.floor(n.x) + ',' + Math.floor(n.y + 0.01) + ',' + Math.floor(n.z);
const center = (n) => { if (Number.isInteger(n.x) && Number.isInteger(n.z)) { n.x += 0.5; n.z += 0.5; } };

/** Une colonne où passer le corps : rien d'évité ni de liquide aux pieds et à la tête, un sol sec à 4 blocs au plus. */
function columnSafe(moves, cache, x, y, z) {
  const k = x + ',' + y + ',' + z;
  if (cache.has(k)) return cache.get(k);
  const at = (dy) => moves.getBlock({ x, y, z }, 0, dy, 0);
  const bad = (b) => !b || !b.position || b.liquid || moves.blocksToAvoid.has(b.type);
  let ok = [1, 0].every((dy) => { const b = at(dy); return !bad(b) && moves.exclusionStep(b) <= 0; });
  if (ok) {
    ok = false;
    for (let dy = -1; dy >= -4; dy--) { const b = at(dy); if (bad(b)) break; if (b.physical) { ok = true; break; } }
  }
  cache.set(k, ok);
  return ok;
}

/**
 * En courant (ou en sautant tout de suite) droit vers `node`, y arrive-t-on d'une traite ? Vraie physique, état réel, et l'allure permise :
 * sprint coupé par la faim, le saut jugé en courant n'était jamais tenté par la bibliothèque, qui le juge au pas.
 * `top` : hauteur du dernier appui. Dans une pente raide il survolait les paliers, 4 à 6 blocs de chute à chaque fois (dixv1/NethBot1,
 * dixu3/NethBot2 : 6 points de faim partis à reprendre les PV avant même d'arriver à la base).
 */
function glides(bot, world, moves, cache, node, jump, top = bot.entity.position.y) {
  const st = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump, sprint: moves.allowSprinting !== false, sneak: false });
  const low = Math.min(st.pos.y, node.y) - 0.6;
  for (let i = 0; i < (jump ? JUMP_TICKS : RUN_TICKS); i++) {
    st.yaw = Math.atan2(st.pos.x - node.x, st.pos.z - node.z);
    bot.physics.simulatePlayer(st, world);
    if (st.isCollidedHorizontally || st.isInWater || st.isInLava || st.isInWeb || st.pos.y < low || top - st.pos.y > SAFE_FALL) return false;
    top = st.onGround ? st.pos.y : Math.max(top, st.pos.y);
    const y = Math.floor(st.pos.y + 0.01);
    for (let x = Math.floor(st.pos.x - HALF); x <= Math.floor(st.pos.x + HALF); x++) {
      for (let z = Math.floor(st.pos.z - HALF); z <= Math.floor(st.pos.z + HALF); z++) if (!columnSafe(moves, cache, x, y, z)) return false;
    }
    if (Math.abs(node.x - st.pos.x) <= REACH && Math.abs(node.z - st.pos.z) <= REACH && Math.abs(node.y - st.pos.y) < 1) return top - node.y <= SAFE_FALL;
  }
  return false;
}

/** Des cases coupées avant `aim`, celles qui sont encore devant `p` : rendues toutes, elles ramenaient le bot à la première, sans fin (dixu2/NethBot2, 33 s). */
function stillAhead(cut, aim, p) {
  const all = cut.concat(aim);
  let i = 0;
  for (let j = 1; j < all.length; j++) if (p.distanceTo(all[j]) < p.distanceTo(all[i])) i = j;
  if (i + 1 < all.length && p.distanceTo(all[i + 1]) < all[i].distanceTo(all[i + 1])) i++;   // déjà entre les deux
  return all.slice(i, -1);
}

/**
 * Pose la foulée. À charger APRÈS le pathfinder (bot.loadPlugin) : on lit sa décision juste derrière lui.
 * `onEvent(type, champs)` : `stride` (bilan par minute de marche) et `stride_avoid` (case écartée).
 */
function installStride(bot, { onEvent = () => {}, now = () => performance.now(), reportMs = 60000 } = {}) {
  const world = { getBlock: (p) => bot.blockAt(p, false) };
  const pf = () => bot.pathfinder;
  const busy = () => pf().isMining() || pf().isBuilding();
  const here = () => Object.assign(bot.entity.position.clone(), { toBreak: [], toPlace: [] });
  const bad = new Map();        // case → { n, until }
  const guarded = new WeakSet();
  let cache = new Map();
  let path = null, partial = false, aim = null, skipped = [], restUntil = 0;
  let startAt = null, wanted = null, halt = 0, push = 0, pushFrom = null;
  const zero = () => ({ t: now(), ticks: 0, blocks: 0, cut: 0, jumps: 0, soft: 0, dead: 0 });
  let sum = zero(), last = null, top = null;     // top : le dernier appui, ou le sommet du saut en cours
  const calm = () => { halt = 0; push = 0; pushFrom = null; };

  // Un chemin part du bloc qui le porte, pas du vide où son corps dépasse.
  const pathFrom = pf().getPathFromTo;
  pf().getPathFromTo = function footed(moves, start, goal, opts) {
    const e = bot.entity;
    return pathFrom.call(this, moves, e && start === e.position && e.onGround ? footing((x, y, z) => bot.blockAt(vec3(x, y, z), false), start) : start, goal, opts);
  };

  /** Relance le calcul d'ici sans lâcher les touches (`goal_moved`), sans passer par setGoal ni ses verrous. */
  function restart() {
    const g = pf().goal;
    if (!g || typeof g.hasChanged !== 'function') return;
    const own = Object.prototype.hasOwnProperty.call(g, 'hasChanged') ? g.hasChanged : null;
    g.hasChanged = () => { if (own) g.hasChanged = own; else delete g.hasChanged; return true; };
  }

  /** La case qui bloque : la première devant le bot, pas la case visée 9 blocs plus loin. */
  function culprit() {
    const goal = path && path[0]; if (!goal) return aim;
    const p = bot.entity.position, dx = goal.x - p.x, dz = goal.z - p.z;
    return skipped.find((n) => (n.x - p.x) * dx + (n.z - p.z) * dz > 0 && Math.hypot(n.x - p.x, n.z - p.z) > 0.5) || goal;
  }

  /** Le même blocage deux fois sur la même case : on passe ailleurs un moment. */
  function deadEnd(why) {
    const node = culprit();
    calm(); sum.dead++;
    if (!node) return;
    const k = cellKey(node), t = now(), q = bad.get(k) || { n: 0, until: 0 };
    q.n++;
    if (q.n >= BAD_TRIES) {
      q.until = t + BAD_MS;
      // Pour un saut, la bibliothèque n'interroge que la case de la TÊTE à l'arrivée : sans elle, le même saut reprenait sans fin.
      if (node.parkour) bad.set(cellKey({ x: node.x, y: node.y + 1, z: node.z }), q);
      const areas = pf().movements && pf().movements.exclusionAreasStep;
      if (areas && !guarded.has(areas)) {
        guarded.add(areas);
        areas.push((b) => { if (!bad.size || !b || !b.position) return 0; const e = bad.get(cellKey(b.position)); return e && e.until > now() ? BAD_COST : 0; });
      }
      onEvent('stride_avoid', { x: Math.floor(node.x), y: Math.floor(node.y + 0.01), z: Math.floor(node.z), why });
    }
    bad.set(k, q);
    if (bad.size > 200) for (const [key, e] of bad) if (e.until < t) bad.delete(key);
  }

  function cut() {
    const moves = pf().movements, e = bot.entity;
    if (path[0] !== aim) skipped = [];
    aim = path[0];
    if (!moves || busy() || e.isInWater || e.isInLava || now() < restUntil) return false;
    let n = 0;
    while (path.length > 1 && n < CUTS_PER_TICK && free(path[0]) && free(path[1])) {
      const next = path[1];
      if (Math.hypot(next.x - e.position.x, next.z - e.position.z) > LOOK) break;
      const from = top == null ? e.position.y : top;
      if (!glides(bot, world, moves, cache, next, false, from)) {
        if (!e.onGround || next.y - e.position.y <= 0.6 || !glides(bot, world, moves, cache, next, true, from)) break;
        sum.jumps++;
      }
      skipped.push(path.shift()); n++;
    }
    aim = path[0]; sum.cut += n;
    return n > 0;
  }

  /** Dans l'eau `jump` reste tenu : monté au-dessus d'une case plus basse, qu'elle ne compte qu'à moins d'un bloc, il tournait là jusqu'au `stuck`. */
  function sunk() {
    const p = bot.entity.position, n = path[0];
    if (!bot.entity.isInWater || partial || path.length < 2 || !free(n) || busy()) return false;
    if (Math.abs(n.x - p.x) > REACH || Math.abs(n.z - p.z) > REACH || p.y - n.y < 1) return false;
    path.shift(); aim = path[0]; skipped = [];
    return true;
  }

  bot.on('path_update', (r) => {
    if (!r || !Array.isArray(r.path)) return;
    const was = partial;
    path = r.path; partial = r.status === 'partial'; cache = new Map();
    if (!partial) path.forEach(center);           // calcul en cours : ces cases sont encore les siennes
    if (!path.length) return;
    if (!partial) { cut(); return; }
    if (!was || !startAt) startAt = bot.entity.position.clone();
    // Chemin refait à chaque tick de calcul : on retrouve la case déjà visée, puis on coupe à nouveau.
    const k = aim && cellKey(aim), i = k ? path.findIndex((n, j) => j <= 14 && cellKey(n) === k) : -1;
    skipped = i > 0 && path.slice(0, i).every(free) ? path.splice(0, i) : [];
    aim = path[0];
    cut();
    const p = bot.entity.position, moved = Math.hypot(p.x - startAt.x, p.z - startAt.z);
    if (r.time > THINK_MS && moved >= THINK_MOVED) { sum.soft++; startAt = null; restart(); }
    // Elle se croit arrivée à une case : le calcul en cours n'est plus pris pour un blocage.
    if (free(path[0]) && push < PUSH_TICKS / 2) path.unshift(here());
  });
  const drop = () => { path = null; aim = null; skipped = []; partial = false; startAt = null; posing = false; };
  bot.on('goal_updated', () => { drop(); calm(); });
  bot.on('path_stop', drop);
  bot.on('path_reset', (why) => { if (why === 'stuck') deadEnd('stuck'); drop(); });

  /**
   * Pour poser un pont elle recule, accroupie, jusqu'au bord. Le bloc apparaît, elle refait son chemin et oublie ces deux touches : il poussait
   * en avant ET en arrière, deux secondes sur place, ou repartait seul à reculons, debout, jusqu'au vide (labo, carte E, −54,15,−30).
   * Accroupi ET à reculons pendant une pose : ce sont les siennes. Un combat ou une esquive reculent sans poser, on n'y touche pas.
   */
  let backing = false;
  function letGo() {
    if (pf().isBuilding()) { backing = bot.getControlState('back') && bot.getControlState('sneak'); return; }
    if (!backing) return;
    backing = false;
    bot.setControlState('back', false); bot.setControlState('sneak', false);   // la garde du bord le reprend dans le même tick s'il le faut
  }

  /**
   * Une pose qui ne donnera rien : le chemin est refait d'ici. Un bloc posé le fait toujours refaire (`path_reset`). Une pose finie sans cela, c'est la
   * fin d'une autre qui l'a effacée : la bibliothèque croit le bloc là et avance au-dessus du vide. Et à reculons, arrêté au bord, il n'atteindra
   * plus le bloc visé : elle l'attendait sans fin.
   */
  let posing = false, hung = 0;
  function vainPose(moved) {
    const going = pf().isBuilding(), lost = posing && !going;
    posing = going;
    hung = going && backing && moved < 0.001 ? hung + 1 : 0;
    if (!lost && hung < HALT_TICKS) return;
    if (hung) deadEnd('pose');
    hung = 0;
    restart();
  }

  // Avant elle : couper court d'ici. `here()` lui fait noter que le bot avance.
  bot.prependListener('physicsTick', () => {
    letGo();
    const e = bot.entity;
    top = top == null || e.onGround || e.isInWater ? e.position.y : Math.max(top, e.position.y);
    if (wanted !== null && bot.getControlState('forward') !== wanted) calm();   // un autre tient les touches
    if (path && sunk()) path.unshift(here());
    if (path && path.length && !partial && cut()) path.unshift(here());
  });
  // Après elle : la case visée ne passe plus → on lui rend le chemin, puis on cherche ailleurs.
  bot.on('physicsTick', () => {
    letGo();
    const e = bot.entity, p = e.position, on = !!path && path.length > 0;
    if (last && on && !busy() && !e.isInWater) { sum.ticks++; sum.blocks += Math.hypot(p.x - last.x, p.z - last.z); }
    vainPose(last ? p.distanceTo(last) : 1);
    last = p.clone();
    if (now() - sum.t >= reportMs) {
      const s = sum.ticks / 20;
      if (s >= 5) onEvent('stride', { s: Math.round(s), blocks: Math.round(sum.blocks), bps: +(sum.blocks / s).toFixed(1), cut: sum.cut, jumps: sum.jumps, soft: sum.soft, dead: sum.dead });
      sum = zero();
    }
    wanted = null;
    if (!on || busy() || !free(path[0]) || bot.usingHeldItem) { calm(); return; }
    wanted = !!bot.getControlState('forward');
    if (wanted && bot.getControlState('back')) bot.setControlState('back', false);   // elle marche : les deux ensemble, il ne bougerait plus
    if (!wanted && skipped.length && path[0] === aim) {
      const left = stillAhead(skipped, aim, p);
      skipped = [];
      if (left.length) { path.unshift(...left); aim = path[0]; restUntil = now() + REST_MS; return; }
    }
    halt = !wanted && e.onGround ? halt + 1 : 0;
    if (!pushFrom || p.distanceTo(pushFrom) >= PUSH_MOVED) { pushFrom = p.clone(); push = 0; } else push++;
    if (halt >= HALT_TICKS || push >= PUSH_TICKS) { deadEnd(halt >= HALT_TICKS ? 'halt' : 'push'); restart(); }
  });
  return { bad };
}

module.exports = { installStride, glides, stillAhead, columnSafe, cellKey };
