'use strict';
// ─── NE PAS TOMBER QUAND ON N'EN A PLUS LES MOYENS, NI DANS LA LAVE (23/12) ─────────────────────
// carteB3/NethBot1 23,71 : 5,4 PV, chute libre de y 62 à y 35 pendant la chasse. carteC2/NethBot3 80,01 : 1,7 PV, y 85 → 69.
// Sur du dur, `maxDropDown` = 4 s'arrête à 3 blocs de chute, sans dégât ; mais une chute dans l'EAU n'a aucune limite
// chez mineflayer-pathfinder (`infiniteLiquidDropdownDistance`) — un pas à côté, et c'est
// le fond du ravin. S'y ajoute l'élan : un sprint déborde du chemin. Un joueur blessé s'accroupit au bord ; le jeu
// interdit alors de tomber. Même geste au bord d'une mare de lave, quels que soient les PV.
// PUR : `blockAt(x, y, z)` et les PV sont injectés. Câblage : index.js (Movements d'onSpawn, physicsTick).

const vec3 = require('vec3');
const { PlayerState } = require('prismarine-physics');
const { isSpike, spikeFall, SPIKE_TOP } = require('./skills/fallCheck');

const CAREFUL_HP = 8;
const HP_MARGIN = 4;                // une chute ne doit jamais laisser moins que ça
const FRAIL_HP = 6;                 // en dessous (escp1/NethBot1 et 2 : 1,7 et 1 PV, tués par 5 et 7 blocs) : aucun saut par-dessus un trou
const WALK_DROP = 6;                // en pleine forme : au-delà, on ne marche pas dans le vide
const SCAN_DOWN = 24;
const LOOK_AHEAD_TICKS = 2.5;
const HANG = 0.6;                   // accroupi, le jeu laisse descendre une demi-marche, pas plus
const BACK = 0.05;                  // et il recule de ça jusqu'à l'appui
const NUDGE = 0.75;                 // une position écrite à la main ; plus loin, c'est une téléportation
const LEAP_TICKS = 40;              // un saut puis six blocs de chute en prennent 27
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
const STILL = 0.005;                // blocs par tick : il ne glissera plus
const press = (...on) => Object.fromEntries(KEYS.map((k) => [k, on.includes(k)]));
/** Les touches de `c`, sauf `over`. Une à une : celles de `bot.controlState` sont des accesseurs, Object.assign n'en copie aucune (position NaN). */
const but = (c, over) => Object.fromEntries(KEYS.map((k) => [k, !!(k in over ? over : c)[k]]));
const BRAKE = press('sneak');
// Freiner d'abord ; si cela ne suffit plus (un coup, une flèche), la touche qui l'écarte.
const WAYS = [BRAKE, press('back'), press('left'), press('right'), press('back', 'left'), press('back', 'right'), press('forward'), press('forward', 'left'), press('forward', 'right')];
const GUARDED = Symbol.for('mca.edgeGuard.guarded');
const HELD = Symbol.for('mca.edgeGuard.sneakHold');

const isLava = (b) => !!b && (b.name === 'lava' || b.name === 'flowing_lava');
const isFull = (b) => !!b && b.boundingBox === 'block';
const isWater = (b) => !!b && (b.name === 'water' || b.name === 'flowing_water');

/** PUR — hauteur de chute permise avec ces PV (3 blocs = sans dégât). PV inconnus : pas de limite de plus. */
function safeDrop(hp) {
  if (!Number.isFinite(hp)) return Infinity;
  return hp <= CAREFUL_HP ? 3 : 3 + Math.floor(hp - HP_MARGIN);
}

/** PUR — sous la case (x, y, z) des pieds : { depth, on: 'floor' | 'spike' (stalagmite) | 'water' | 'lava' | 'void' | 'unknown' }. */
function below(blockAt, x, y, z, max = SCAN_DOWN) {
  for (let d = 0; d <= max; d++) {
    const b = blockAt(x, y - d, z);
    if (!b) return { depth: d, on: 'unknown' };
    if (isLava(b)) return { depth: d, on: 'lava' };
    if (isWater(b)) return { depth: d, on: 'water' };
    if (isFull(b)) return { depth: Math.max(0, d - 1), on: isSpike(b) ? 'spike' : 'floor' };
  }
  return { depth: max, on: 'void' };
}

/**
 * PUR — un trou où l'on ne va pas. En forme aussi (carteC3/NethBot3 24,27 : y 8 → −18 après un filon), l'eau exceptée.
 * Même règle pour le bord et pour les sauts : freiné au bord d'un trou qu'il voulait sauter, le bot tomberait dedans.
 * Une stalagmite au fond compte pour la chute sur la pierre qui ferait aussi mal : trois blocs en valent plus de sept.
 */
function tooDeep(b, hp) {
  if (b.on === 'unknown' || !Number.isFinite(hp)) return false;
  const fall = b.on === 'spike' ? spikeFall(b.depth + 1 - SPIKE_TOP) : b.depth;
  return hp <= CAREFUL_HP ? fall > safeDrop(hp) : b.on !== 'water' && fall > WALK_DROP;
}

/**
 * PUR — l'élan du bot (`vel`, blocs par tick) l'emmène-t-il au-dessus de la lave ou d'une chute trop chère ?
 * → null | 'lava' | 'fall'. En pleine forme, seule une vraie chute compte (les sauts ne passent pas par ici).
 */
function edgeHazard({ blockAt, pos, vel, hp } = {}) {
  if (typeof blockAt !== 'function' || !pos || !vel) return null;
  const n = Math.hypot(vel.x, vel.z);
  // Au moins un demi-bloc devant : au pas accroupi, l'élan retombe et le geste se relâcherait au bord même. À l'arrêt, la
  // case sous le corps : accroupi, il déborde du bord d'un tiers de bloc, et tomberait en se relevant.
  const k = n > 0.03 ? Math.max(0.5, n * LOOK_AHEAD_TICKS) / n : 0;
  const x = Math.floor(pos.x + vel.x * k); const z = Math.floor(pos.z + vel.z * k); const y = Math.floor(pos.y + 0.01);
  if (isFull(blockAt(x, y, z))) return null;               // un mur : on n'y tombera pas
  const b = below(blockAt, x, y, z);
  if (b.on === 'lava') return 'lava';
  return tooDeep(b, hp) ? 'fall' : null;
}

/** PUR — la touche saut va-t-elle décoller au prochain tick ? (`jumpTicks` : le délai du jeu entre deux sauts.) */
const leaves = (s, jump) => !!(jump || s.jumpQueued) && !(s.jumpTicks > 1);

/** PUR — un corps en `p` brûle-t-il ? Règle du serveur : toute sa boîte. La bibliothèque n'en regarde que le cœur, un dixième de bloc trop tard. */
function burns(blockAt, p, half = 0.3) {
  const e = 0.001;
  for (let x = Math.floor(p.x - half + e); x <= Math.floor(p.x + half - e); x++) {
    for (let z = Math.floor(p.z - half + e); z <= Math.floor(p.z + half - e); z++) {
      for (let y = Math.floor(p.y + e); y <= Math.floor(p.y + 1.8 - e); y++) if (isLava(blockAt(x, y, z))) return true;
    }
  }
  return false;
}

/** PUR — de la lave contre la case où il se tient, aux pieds ou à la tête, coins compris : plus loin, un sprint s'arrête avant. */
function lavaBeside(blockAt, p) {
  const x = Math.floor(p.x); const y = Math.floor(p.y + 0.01); const z = Math.floor(p.z);
  for (let a = x - 1; a <= x + 1; a++) for (let c = z - 1; c <= z + 1; c++) if (isLava(blockAt(a, y, c)) || isLava(blockAt(a, y + 1, c))) return true;
  return false;
}

/** PUR — un corps posé en `p` l'est-il sur la pointe d'une stalagmite ? */
function onSpike(blockAt, p, half = 0.3) {
  const e = 0.001; const y = Math.floor(p.y);
  if (Math.abs(p.y - y - SPIKE_TOP) > 0.01) return false;
  for (let x = Math.floor(p.x - half + e); x <= Math.floor(p.x + half - e); x++) {
    for (let z = Math.floor(p.z - half + e); z <= Math.floor(p.z + half - e); z++) if (isSpike(blockAt(x, y, z))) return true;
  }
  return false;
}

const copy = (st) => Object.assign(Object.create(Object.getPrototypeOf(st)), st, { pos: st.pos.clone(), vel: st.vel.clone() });

/**
 * LA SUITE, JOUÉE D'AVANCE dans la vraie physique depuis l'état `from` : les touches `keys` tenues jusqu'à ce qu'il soit posé (null : lâchées
 * tout de suite), puis il freine, accroupi, jusqu'à l'arrêt. `y0` : la hauteur d'où il part. → null | 'lava' | 'fall' | 'high' (`leap` : le creux
 * ne coûte rien à un marcheur, mais la chute se compte du sommet du saut, et il lui resterait moins de quatre PV).
 */
function playOut(from, keys, { run, blockAt, hp, y0 = from.pos.y, leap = false }) {
  const st = copy(from); st.control = keys || BRAKE;
  const deepest = hp <= CAREFUL_HP ? safeDrop(hp) : WALK_DROP;
  let peak = y0;
  for (let i = 0; i < LEAP_TICKS; i++) {
    if (burns(blockAt, st.pos)) return 'lava';
    peak = Math.max(peak, st.pos.y);
    const fell = y0 - st.pos.y;
    const on = st.isInWater ? 'water' : !st.onGround ? null : onSpike(blockAt, st.pos) ? 'spike' : 'floor';
    if (on || fell > deepest) {
      const b = on ? { depth: 0, on } : below(blockAt, Math.floor(st.pos.x), Math.floor(st.pos.y), Math.floor(st.pos.z));
      if (b.on === 'lava') return 'lava';
      // Sur une pointe, la hauteur du saut compte double aussi : depuis son sommet, au quart de bloc près.
      if (tooDeep({ depth: on === 'spike' ? peak - st.pos.y - 1 + SPIKE_TOP : Math.round(fell) + b.depth, on: b.on }, hp)) return 'fall';
      const hurt = leap && on === 'floor' ? Math.ceil(peak - st.pos.y - 3 - 0.001) : 0;
      if (hurt > 0 && hp - hurt < HP_MARGIN) return 'high';
      if (on !== 'floor' || (Math.abs(st.vel.x) < STILL && Math.abs(st.vel.z) < STILL)) return null;
      st.control = BRAKE;
    }
    run(st);
  }
  return null;
}

/**
 * UN SAUT AU BORD (24/12, carteB16/NethBot1 1,00, carteB17/NethBot1 0,81, carteB18/NethBot3 1,09 : 19 blocs, 20 PV → 4). La garde se
 * taisait dès la touche saut enfoncée. Accroupi par elle au coin du vide, le pathfinder n'avançait plus et essayait de sauter ; elle le
 * relevait, et il partait sans élan. On joue donc ce saut d'avance dans la vraie physique, touches et cap tenus : où retombe-t-il ?
 * → null (sur du sûr, ou rien de chargé) | 'lava' | 'fall' | 'high' (ne pas sauter, on peut descendre en marchant). `keys` : les touches à changer.
 */
function leapHazard(bot, keys = {}, { yaw = bot.entity.yaw, run = (st, w) => bot.physics.simulatePlayer(st, w) } = {}) {
  const control = {}; for (const k of KEYS) control[k] = k in keys ? !!keys[k] : bot.getControlState(k);
  control.jump = true; control.sprint = control.sprint && control.forward;
  const world = { getBlock: (p) => bot.blockAt(p, false) };
  const st = new PlayerState(bot, control); st.yaw = yaw;
  const y0 = st.pos.y;
  run(st, world);
  return playOut(st, Object.assign(control, { jump: false }), { run: (q) => run(q, world), blockAt: (x, y, z) => world.getBlock(vec3(x, y, z)), hp: bot.health, y0, leap: true });
}

/**
 * Refuse dans une Movements les descentes trop chères pour les PV du moment, eau comprise, les sauts par-dessus la
 * lave ou d'un trou profond, et tout ce qui retombe sur une stalagmite. Lu à chaque calcul, donc aucun réglage à rendre.
 * Idempotent ; les copies `Object.assign` (withTempMovements) en héritent. `blockAt` reçoit x, y, z.
 */
function installFallGuard(moves, blockAt, hp) {
  if (!moves || typeof blockAt !== 'function' || typeof hp !== 'function') return false;
  if (moves[GUARDED]) return true;
  const wrap = (meth, keep) => {
    const base = moves[meth];
    if (typeof base !== 'function') return;
    moves[meth] = function fallGuarded(...args) {
      const list = args[args.length - 1];
      const before = Array.isArray(list) ? list.length : 0;
      const out = base.apply(this, args);
      if (Array.isArray(list)) {
        for (let i = list.length - 1; i >= before; i--) if (!keep(args[0], list[i])) list.splice(i, 1);
      }
      return out;
    };
  };
  const spiked = (mv) => isSpike(blockAt(mv.x, mv.y - 1, mv.z));          // il s'y poserait : un joueur fait un pas de côté
  const dropOk = (node, mv) => node.y - mv.y <= safeDrop(hp()) && !spiked(mv);
  wrap('getMoveDropDown', dropOk);
  wrap('getMoveDown', dropOk);
  wrap('getMoveParkourForward', (node, mv) => {
    if (hp() < FRAIL_HP || spiked(mv)) return false;
    const n = Math.max(Math.abs(mv.x - node.x), Math.abs(mv.z - node.z));
    const dx = Math.sign(mv.x - node.x); const dz = Math.sign(mv.z - node.z);
    for (let i = 1; i < n; i++) {
      const b = below(blockAt, node.x + dx * i, node.y, node.z + dz * i);
      if (b.on === 'lava') return false;
      if (tooDeep(b, hp())) return false;
    }
    return true;
  });
  // Une diagonale au coin d'un mur : le corps, repoussé d'un tiers de bloc, passe l'autre coin sans aucun appui. Au-dessus d'un
  // vide, c'est là que la garde l'arrête : on ne prévoit pas un pas qu'elle refusera.
  wrap('getMoveDiagonal', (node, mv) => {
    if (mv.y < node.y && spiked(mv)) return false;
    const y = Math.max(node.y, mv.y);
    const wall = (x, z) => isFull(blockAt(x, y, z)) || isFull(blockAt(x, y + 1, z));
    const hole = (x, z) => {
      const dug = (mv.toBreak || []).some((p) => p.x === x && p.z === z);
      const b = below(blockAt, x, dug ? node.y - 1 : node.y, z);
      return b.on === 'lava' || tooDeep(b, hp());
    };
    return !((hole(node.x, mv.z) && wall(mv.x, node.z)) || (hole(mv.x, node.z) && wall(node.x, mv.z)));
  });
  moves[GUARDED] = true;
  return true;
}

/** PUR — un corps posé en (x, y, z) a-t-il de quoi le porter à moins d'une demi-marche sous lui ? Un mur qu'il touche ne porte pas. */
function carried(blockAt, x, y, z, half = 0.3) {
  const e = 1e-6;
  const x0 = x - half + e; const x1 = x + half - e; const z0 = z - half + e; const z1 = z + half - e; const low = y - HANG - e;
  for (let bx = Math.floor(x0); bx <= Math.floor(x1); bx++) {
    for (let bz = Math.floor(z0); bz <= Math.floor(z1); bz++) {
      for (let by = Math.floor(low) - 1; by <= Math.floor(y); by++) {
        const b = blockAt(bx, by, bz);
        if (!b) return true;                               // pas chargé : on ne retient rien
        if ((b.shapes || []).some((s) => bx + s[3] > x0 && bx + s[0] < x1 && bz + s[5] > z0 && bz + s[2] < z1 && by + s[4] > low && by + s[1] < y)) return true;
      }
    }
  }
  return false;
}

/** PUR — au milieu de quelle case est-il porté ? La sienne ; sinon, le corps dépassant d'un bord, la plus proche de celles qui le tiennent. → p si aucune. */
function footing(blockAt, p, half = 0.3) {
  const under = (x, z) => carried(blockAt, x + 0.5, p.y, z + 0.5, 0.2);
  const cx = Math.floor(p.x); const cz = Math.floor(p.z); const r = half - 0.001;
  if (under(cx, cz)) return p;
  let best = null;
  for (let x = Math.floor(p.x - r); x <= Math.floor(p.x + r); x++) {
    for (let z = Math.floor(p.z - r); z <= Math.floor(p.z + r); z++) {
      const d = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
      if ((!best || d < best.d) && under(x, z)) best = { x, z, d };
    }
  }
  return best ? vec3(best.x + 0.5, p.y, best.z + 0.5) : p;
}

/**
 * Accroupi, un joueur ne tombe pas d'un bord. La physique de mineflayer compte pour appui le MUR que touche le corps : dans une
 * galerie, un bot que la garde accroupissait passait le bord quand même. On refait ici la règle du jeu, par-dessus la sienne.
 * Pareil quand une main écrit sa position : en fin de trajet, mineflayer-pathfinder recentre le bot dans la case de son CENTRE,
 * or un accroupi déborde du bord d'un tiers de bloc : il le posait au-dessus du vide.
 * Un saut qui retomberait trop bas ne part pas non plus (leapHazard) : jugé ici, au moment de décoller, car un déblocage appuie
 * entre deux ticks. `free()` : une fuite en cours, on ne retient rien. Une pose, si : c'est au bord du vide que l'on pose un pont.
 *
 * LONGER LA LAVE, COURIR SUR UNE PENTE (24/12, carteC20/NethBot3 2,87, carteC18/NethBot2 3,63, carteC19/NethBot3 4,14 : dans la lave en pleine
 * course, une marche plus bas ou au bout d'un saut). Regarder la case d'après ne suffit pas : au sprint il faut deux tiers de bloc pour
 * s'arrêter, et en l'air rien n'arrête. Donc, à chaque tick : s'il le joue, pourra-t-il encore s'arrêter avant ? Sinon il freine
 * maintenant, et repart au tick suivant : il passe au pas là où un joueur ralentit, et court partout ailleurs.
 *
 * `onHold(pourquoi, pos)` : il serait tombé ('edge' : le bord, 'centre' : recentré, 'jump' : un saut) ou n'aurait plus pu s'arrêter ('lava',
 * 'fall'). Rend false si la physique n'est pas encore là. Idempotent.
 */
function installSneakHold(bot, onHold = () => {}, free = () => false) {
  const ph = bot && bot.physics;
  if (!ph || typeof ph.simulatePlayer !== 'function') return false;
  if (ph[HELD]) return true;
  const base = ph.simulatePlayer;
  let last = null;                   // où il était posé à la fin du dernier tick, avant que les autres y touchent
  let keys = null; let mine = null;  // les touches du vrai bot : mineflayer-pathfinder et stride.js simulent aussi des trajets
  bot.prependListener('physicsTick', () => {
    const e = bot.entity; mine = keys;
    last = e && e.onGround ? { x: e.position.x, y: e.position.y, z: e.position.z } : null;
  });
  bot.on('forcedMove', () => { last = null; });
  /** Sa position a été écrite à la main, au-dessus du vide, à moins d'un pas de là où il tenait : il y revient. Le vrai bot seul : un trajet joué d'avance s'y croyait ramené, et le frein ne voyait plus la chute. */
  const putBack = (st, world) => {
    const p = st.pos;
    if (!last || !st.onGround || st.isInWater || st.isInLava || last.y !== p.y || (last.x === p.x && last.z === p.z) || Math.hypot(last.x - p.x, last.z - p.z) >= NUDGE) return false;
    const holds = (x, z) => carried((a, b, d) => world.getBlock(vec3(a, b, d)), x, p.y, z, ph.playerHalfWidth);
    if (holds(p.x, p.z) || !holds(last.x, last.z)) return false;
    p.x = last.x; p.z = last.z;
    return true;
  };
  const sneakHeld = function sneakHeld(st, world) {
    const c = st.control; keys = c;
    const hz = c && c === mine && st.onGround && !st.isInWater && !st.isInLava && leaves(st, c.jump) && !free()
      ? leapHazard(bot, c, { yaw: st.yaw, run: (s, w) => base.call(this, s, w) }) : null;
    if (hz) {
      onHold('jump', st.pos);
      st.jumpQueued = false; st.control = but(c, hz === 'high' ? { jump: false } : { jump: false, sprint: false, sneak: true });
      try { return sneakHeld.call(this, st, world); } finally { st.control = c; keys = c; }
    }
    if (!c || !c.sneak || leaves(st, c.jump) || !st.onGround || st.isInWater || st.isInLava) return base.call(this, st, world);
    const p = st.pos;
    const y = p.y;
    const holds = (x, z) => carried((a, b, d) => world.getBlock(vec3(a, b, d)), x, y, z, ph.playerHalfWidth);
    const x0 = p.x; const z0 = p.z;
    const out = base.call(this, st, world);
    if (p.y > y || holds(p.x, p.z) || !holds(x0, z0)) return out;
    const cut = (d) => (Math.abs(d) <= BACK ? 0 : d - Math.sign(d) * BACK);
    let dx = p.x - x0; let dz = p.z - z0;
    while (dx && !holds(x0 + dx, z0)) dx = cut(dx);
    while (dz && !holds(x0, z0 + dz)) dz = cut(dz);
    while (dx && dz && !holds(x0 + dx, z0 + dz)) { dx = cut(dx); dz = cut(dz); }
    if (x0 + dx !== p.x) { p.x = x0 + dx; st.vel.x = 0; }
    if (z0 + dz !== p.z) { p.z = z0 + dz; st.vel.z = 0; }
    if (c === mine) onHold('edge', p);
    return out;
  };
  let ground = null;                 // la hauteur de son dernier appui
  bot.on('forcedMove', () => { ground = null; });
  ph.simulatePlayer = function braked(st, world) {
    const c = st.control;
    // On ne court qu'en avant. La bibliothèque donne l'élan du sprint à tout saut, même sur place : en posant un bloc sous ses pieds, sprint
    // encore tenu, il partait d'un cinquième de bloc par tick hors de sa tour (labo, carte E, −52,21,−30 : 25 blocs).
    if (c && c === mine && c.sprint && !c.forward && leaves(st, c.jump)) {
      st.control = mine = but(c, { sprint: false });
      try { return braked.call(this, st, world); } finally { st.control = c; mine = keys = c; }
    }
    // Avant tout le reste, et debout aussi : `fullStop` (mineflayer-pathfinder) relâche l'accroupi, PUIS recentre. En posant un pont, le
    // chemin refait juste après la pose le mettait ainsi debout au-dessus du vide (carteE20/NethBot2 6,00 : 26 blocs).
    if (c && c === mine && putBack(st, world)) onHold('centre', st.pos);
    if (st.onGround) ground = st.pos.y;
    if (!c || c !== mine || st.isInWater || st.isInLava || free()) return sneakHeld.call(this, st, world);
    const was = copy(st);
    const at = (x, y, z) => world.getBlock(vec3(x, y, z));
    const o = { run: (s) => sneakHeld.call(this, s, world), blockAt: at, hp: bot.health, y0: ground === null ? st.pos.y : ground };
    const risk = (k) => (st.onGround && !lavaBeside(at, st.pos) && carried(at, st.pos.x, st.pos.y, st.pos.z, ph.playerHalfWidth) ? null : playOut(st, null, o) && playOut(st, k, o));
    try {
      const out = sneakHeld.call(this, st, world);
      const why = risk(c);
      if (!why) return out;
      const near = ground !== null && was.pos.y > ground - 1;   // un coup l'a soulevé : à hauteur de son appui, il peut encore revenir dessus
      for (const k of why === 'fall' && !was.onGround && !near ? [BRAKE] : WAYS) {   // une chute déjà partie : lâcher les touches, rien d'autre n'y peut
        Object.assign(st, copy(was)); st.jumpQueued = false; st.control = k;
        sneakHeld.call(this, st, world);
        if (!risk(k)) { onHold(why, was.pos); return out; }
      }
      Object.assign(st, was); st.control = c;       // rien n'y fait : ses touches à lui
      return sneakHeld.call(this, st, world);
    } finally { st.control = c; keys = c; }
  };
  ph[HELD] = true;
  return true;
}

module.exports = { safeDrop, below, edgeHazard, leaves, burns, leapHazard, installFallGuard, carried, footing, installSneakHold, CAREFUL_HP };
