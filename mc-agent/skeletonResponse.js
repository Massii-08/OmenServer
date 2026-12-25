'use strict';
// ─── RÉPONSE AU SQUELETTE (22/10, chrono « de zéro » en Hard) ─────────────────────────────────────
// Mesure live (12 min, mineurs NethBot1-3 peu armés) : 4 morts de mineurs sur 6 = « was shot by
// Skeleton », y compris de jour. Séquences : `aura_hit {mob:skeleton, dist:2.8}` → `fight_refused
// low_hp` → `reflex flee` → mort ; ou `take_cover ok` → `reflex flee` → mort ; ou `death_camp_flee
// via:foot` à 1,5 PV. Un squelette tire à ~15 blocs et vise la position courante : FUIR À DÉCOUVERT
// dans son champ = se faire tuer dans le dos. Ce que fait un joueur :
//   - il est proche (≤ 8 blocs) et on a de quoi frapper → on FONCE dessus en zigzag et on le tue ;
//   - sinon on CASSE LA LIGNE DE VUE : un pas derrière un coin / un arbre (cover), à défaut on pose
//     1-2 blocs entre lui et soi (block) — et on RESTE derrière, on ne repart pas en courant ;
//   - on ne fuit (ranged-aware, cf. fleeFrom) qu'en dernier recours ou face à une mêlée mixte.
// Décisions PURES ici (aucun accès au bot) ; l'exécution vit dans index.js (skeletonRespond).
const { hasLineOfSight } = require('./threatgate');

const RUSH_DIST = 8;
const RUSH_DIST_SHIELD = 14;   // bouclier levé : la course n'expose plus (presque) rien de face          // blocs : au-delà, la course sous les flèches coûte plus qu'elle ne rapporte
const CONTACT_DIST = 3.5;     // blocs : déjà au corps-à-corps — reculer = offrir des tirs gratuits
const RUSH_MIN_HP_CONTACT = 6;
const RUSH_MIN_HP_CLOSE = 10;
// COURSE À DÉCOUVERT, ARMURE INCOMPLÈTE (23/12, perte1/perte2/refp1) : 5 charges parties de > 5 blocs à 12-15 PV
// = 1 squelette tué et ~10 PV perdus à chaque fois, bouclier compris. Un couvert à portée vaut mieux.
const FAR_RUSH_DIST = 5;
const FAR_RUSH_MIN_HP = 16;
const FAR_RUSH_ARMOR = 12;     // points : trois grosses pièces de fer ou plus, l'ancienne règle suffit
const RUSH_DESPERATE_HP = 4;  // sans couvert possible : courir dessus vaut mieux que courir devant lui
const RUSH_FLOOR_HP = 4;
const FINISH_MIN_HP = 8;       // un seul coup porté : il en reste trois à donner
const MIN_WEAPON_DMG = 4;     // épée/hache de bois et mieux (attackDamage AltoClef) ; poing = 1
const COVER_RADIUS = 3;       // cases cherchées autour du bot pour tourner un coin
// LA MEUTE (25/12, 6 parties, 18 robots en fer) : plusieurs tireurs, le muret de deux blocs coûtait 9,2 PV en 20 s, la charge 6,2, le coin 4,1.
const PACK_HOLES = 6;         // ouvertures à fermer au plus : au-delà, trop long sous les flèches
const EXIT_ROCK = 3;          // pas de roche au moins pour sortir par là : en dessous, c'est déjà la grotte
const SHOOTER_EYE = 1.5;
const BOT_EYE = 1.62;
const BOT_CHEST = 1.0;

function _num(x) { return typeof x === 'number' && Number.isFinite(x); }

/** PUR — PV minimum pour foncer sur un squelette à `dist` blocs (bouclier/armure abaissent le seuil). */
function rushMinHp({ dist, hasShield, armorPoints } = {}) {
  let hp = _num(dist) && dist <= CONTACT_DIST ? RUSH_MIN_HP_CONTACT : RUSH_MIN_HP_CLOSE;
  if (hasShield) hp -= 2;
  if (_num(armorPoints) && armorPoints >= 8) hp -= 2;
  return Math.max(RUSH_FLOOR_HP, hp);
}

/**
 * PUR — sous le feu de plusieurs archers ? Deux me voient (`seen`), ou deux flèches (`arrows`) en 4 s et deux tireurs à portée.
 * Au contact d'un seul que personne n'aide : non, on le frappe.
 */
function isPack({ seen, arrows, shooters, dist, los } = {}) {
  return (seen >= 2 || (arrows >= 2 && shooters >= 2)) && !(dist <= CONTACT_DIST && seen - (los ? 1 : 0) <= 0);
}

/**
 * PUR — que faire face à un squelette ? Rend { action, reason } avec action ∈ rush | cover | block | flee.
 * @param {{dist:number, los:boolean, health:number, armorPoints:number, attackDamage:number,
 *          hasShield:boolean, hasBlock:boolean, meleeOthers:number, shooters:number,
 *          inWater:boolean, coverCell:boolean}} s ; sous une meute, en plus : seen, arrows, coverAll, holes, blocks (index.js, packPlan)
 */
function decideSkeletonResponse(s = {}) {
  if (s.inWater) return { action: 'flee', reason: 'water' };
  if (_num(s.meleeOthers) && s.meleeOthers > 0) return { action: 'flee', reason: 'melee_mix' };
  const dist = _num(s.dist) ? s.dist : 99;
  const hp = _num(s.health) ? s.health : 20;
  const armed = _num(s.attackDamage) && s.attackDamage >= MIN_WEAPON_DMG;
  // ENTAMÉ (23/12) : lâcher un squelette qui n'a plus qu'un ou deux coups à prendre, c'est lui offrir la seconde qu'il
  // lui faut (carteC1/NethBot2 18,42 : 3 coups portés, muret à 9 PV, mort). Un seul tireur, à portée d'un pas : on finit.
  const lone = !_num(s.shooters) || s.shooters <= 1;
  if (lone && armed && dist <= RUSH_HOLD_DIST && ((s.struck >= 2 && hp >= RUSH_FLOOR_HP) || (s.struck === 1 && hp >= FINISH_MIN_HP))) {
    return { action: 'rush', reason: 'finish' };
  }
  // PLUSIEURS ARCHERS : derrière un coin où aucun ne voit, sinon on se ferme. Un muret ne couvre qu'un angle.
  if (isPack(s)) {
    if (s.coverAll) return { action: 'cover', reason: 'corner_all' };
    if (_num(s.holes) && s.holes <= PACK_HOLES && s.blocks >= s.holes) return { action: 'shell', reason: 'pack' };
  }
  // AU CONTACT (live 23/10 : `cover no_los` à 2 blocs pendant 6 s, puis mort) : un squelette à portée
  // de coup fait le tour d'un muret d'un pas ; rester planté = attendre la flèche. On frappe — à l'épée,
  // et sans arme au poing / à la pioche plutôt que rien. Ligne de vue et PV ne changent rien ici.
  if (dist <= CONTACT_DIST) {
    // …SAUF (live 25/10 : 7 morts sur 22 juste après une charge à PV bas ou au poing — 13:01 2 PV
    // `contact_unarmed`, 15:40 1,9 PV, 18:09 1,5 PV) : VU, sans bouclier, et PV sous le seuil de charge ou
    // sans arme → on tourne un coin si on le peut. Avec un bouclier on charge (levé à l'approche,
    // baissé pour frapper — shieldGuard). Rien pour se couvrir : on frappe quand même (dernier recours).
    const seen = s.los !== false || !!s.hurt;
    const weak = !armed || hp < rushMinHp({ dist, hasShield: s.hasShield, armorPoints: s.armorPoints });
    // Seulement un COIN (un pas hors de sa vue) : un muret posé au contact, il le contourne d'un pas
    // (leçon live du 23/10) — dans ce cas on frappe, comme avant.
    if (seen && weak && !s.hasShield && s.coverCell) return { action: 'cover', reason: 'contact_low' };
    return { action: 'rush', reason: armed ? 'contact' : 'contact_unarmed' };
  }
  // « caché » démenti par une flèche reçue : on raisonne comme s'il nous voyait.
  if (s.los === false && !s.hurt) return { action: 'cover', reason: 'no_los' };
  const solo = !_num(s.shooters) || s.shooters <= 1;
  const close = dist <= RUSH_DIST;
  if (dist > FAR_RUSH_DIST && hp < FAR_RUSH_MIN_HP && !(_num(s.armorPoints) && s.armorPoints >= FAR_RUSH_ARMOR)) {
    if (s.coverCell) return { action: 'cover', reason: 'far_low' };
    if (s.hasBlock) return { action: 'block', reason: 'far_low' };
  }
  if (solo && armed && close && hp >= rushMinHp({ dist, hasShield: s.hasShield, armorPoints: s.armorPoints })) {
    return { action: 'rush', reason: dist <= CONTACT_DIST ? 'contact' : 'close' };
  }
  // BOUCLIER (25/10) : un squelette isolé ne perce pas un bouclier levé de face → on approche couvert et
  // on le tue (une flèche par seconde évitée vaut mieux qu'un muret qu'il contourne). Plusieurs tireurs :
  // le bouclier ne couvre qu'un angle → couvert, comme avant.
  if (solo && armed && s.hasShield && dist <= RUSH_DIST_SHIELD
      && hp >= rushMinHp({ dist, hasShield: true, armorPoints: s.armorPoints })) {
    return { action: 'rush', reason: 'shielded' };
  }
  if (s.coverCell) return { action: 'cover', reason: 'corner' };
  if (s.hasBlock) return { action: 'block', reason: 'wall' };
  if (solo && armed && close && hp >= RUSH_DESPERATE_HP) return { action: 'rush', reason: 'no_cover' };
  return { action: 'flee', reason: 'no_option' };
}

/**
 * PUR — la case la plus proche (≤ radius) où le bot, debout, est HORS de la vue du tireur : yeux ET
 * poitrine masqués par un bloc plein. Case debout = pieds et tête libres, sol plein dessous (jamais
 * au-dessus du vide). La case actuelle du bot est exclue. `isSolid(x,y,z)` injecté. Rend
 * {x,y,z,dist} (coordonnées entières de la case) ou null.
 * `shooters` : une liste. À plusieurs, la case est cachée de TOUS, et on y va en marchant (≤ radius pas) : creuser sous leurs flèches, non.
 */
function findCoverCell({ from, shooter, shooters, isSolid, blockAt: preciseBlockAt, radius = COVER_RADIUS } = {}) {
  const all = shooters || (shooter ? [shooter] : []);
  if (!from || !all.length || typeof isSolid !== 'function') return null;
  if (![from, ...all].every((p) => [p.x, p.y, p.z].every(Number.isFinite))) return null;
  const solid = (x, y, z) => { try { return !!isSolid(x, y, z); } catch (e) { return false; } };
  const blockAt = (q) => (solid(q.x, q.y, q.z) ? { boundingBox: 'block' } : null);
  const bx = Math.floor(from.x), by = Math.floor(from.y), bz = Math.floor(from.z);
  const cands = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      const hd = Math.hypot(dx, dz);
      if (hd > radius + 1e-9) continue;
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dz === 0 && dy === 0) continue;
        const x = bx + dx, y = by + dy, z = bz + dz;
        if (solid(x, y, z) || solid(x, y + 1, z) || !solid(x, y - 1, z)) continue;
        cands.push({ x, y, z, dist: Math.hypot(dx, dy, dz),
          away: Math.min(...all.map((s) => Math.hypot(x + 0.5 - s.x, z + 0.5 - s.z))) });
      }
    }
  }
  cands.sort((a, b) => (a.dist - b.dist) || (b.away - a.away));
  const near = all.length > 1 ? _walkable({ x: bx, y: by, z: bz }, cands, radius, solid) : null;
  // `blockAt` précis fourni (index.js) : même modèle que shooterSees (collider réel, yeux/poitrine/
  // jambes) — une case « cachée » par une dalle n'en est pas une. Sinon : modèle cases pleines.
  const sees = typeof preciseBlockAt === 'function'
    ? (s, t) => shooterSees({ shooter: s, target: t, blockAt: preciseBlockAt })
    : (s, t) => [BOT_EYE, BOT_CHEST].some((h) => hasLineOfSight({ x: s.x, y: s.y + SHOOTER_EYE, z: s.z }, { x: t.x, y: t.y + h, z: t.z }, blockAt));
  for (const c of cands) {
    if (near && !near.has(c)) continue;
    if (!all.some((s) => sees(s, { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }))) return { x: c.x, y: c.y, z: c.z, dist: c.dist };
  }
  return null;
}

/** Les cases de `cands` où l'on arrive en `steps` pas au plus, sans rien casser : une marche monte ou descend d'un bloc. */
function _walkable(from, cands, steps, solid) {
  const near = new Set();
  let edge = [from];
  for (let n = 0; n < steps && edge.length; n++) {
    edge = edge.flatMap((c) => cands.filter((t) => !near.has(t) && Math.abs(t.x - c.x) + Math.abs(t.z - c.z) === 1 && Math.abs(t.y - c.y) <= 1
      && !(t.y > c.y && solid(c.x, c.y + 2, c.z)) && !(t.y < c.y && solid(t.x, t.y + 2, t.z)) && near.add(t)));
  }
  return near;
}

/**
 * PUR — par où sortir de la coquille en creusant : vers `target` si elle n'est pas du côté des tireurs, sinon dos à eux, jamais vers eux.
 * `rock(dx, dz)` : pas de roche d'affilée de ce côté. → { dx, dz } ou null.
 */
function exitWay({ self, shooters = [], target = null, rock } = {}) {
  const n = shooters.length;
  const off = n ? { x: self.x - shooters.reduce((a, s) => a + s.x, 0) / n, z: self.z - shooters.reduce((a, s) => a + s.z, 0) / n } : { x: 0, z: 0 };
  const dot = (a, b) => a.x * b.x + a.z * b.z;
  const to = target && { x: target.x + 0.5 - self.x, z: target.z + 0.5 - self.z };
  const want = to && Math.hypot(to.x, to.z) > 1 && dot(to, off) >= 0 ? to : off;
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => ({ x, z }))
    .filter((d) => dot(d, off) >= -0.3 * Math.hypot(off.x, off.z) && rock(d.x, d.z) >= EXIT_ROCK)
    .sort((a, b) => dot(b, want) - dot(a, want)).map((d) => ({ dx: d.x, dz: d.z }))[0] || null;
}

// Points visés sur le bot (hauteur au-dessus des pieds) : yeux, poitrine, jambes — un squelette vanilla
// tire vers le tiers bas du corps ; vu par UN SEUL de ces points = vu.
const TARGET_POINTS = [1.62, 1.0, 0.3];
const SKELETON_EYE = 1.74;

/** Un bloc arrête-t-il le point (x,y,z) ? Collider PRÉCIS : une dalle, un escalier, une barrière, un
 *  stalactite ne masquent que leur forme, pas la case entière (l'ancien test « case pleine » prenait
 *  toute case `boundingBox:block` pour un mur). Sans formes connues : case pleine. */
function _blocksPoint(b, x, y, z) {
  if (!b || b.boundingBox !== 'block') return false;
  const shapes = Array.isArray(b.shapes) ? b.shapes : null;
  if (!shapes || !shapes.length) return true;
  const lx = x - Math.floor(x), ly = y - Math.floor(y), lz = z - Math.floor(z);
  return shapes.some((s) => Array.isArray(s) && s.length >= 6
    && lx >= s[0] && lx <= s[3] && ly >= s[1] && ly <= s[4] && lz >= s[2] && lz <= s[5]);
}

function _segmentClear(a, b, blockAt, skip) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return true;
  const n = Math.ceil(len / 0.1);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = a.x + dx * t, y = a.y + dy * t, z = a.z + dz * t;
    const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z);
    if (skip.has(cx + ',' + cy + ',' + cz)) continue;
    if (_blocksPoint(blockAt({ x: cx, y: cy, z: cz }), x, y, z)) return false;
  }
  return true;
}

/**
 * PUR — le tireur (pieds en `shooter`) VOIT-il le bot (pieds en `target`) ? Rayons depuis l'ŒIL du
 * squelette (+1,74) vers les yeux, la poitrine et les jambes du bot ; collider précis des blocs ; les
 * cases occupées par les deux corps sont ignorées. En cas de doute (donnée manquante, erreur de
 * lecture) → true : on ne se croit JAMAIS caché par défaut (l'ancien canSeeEntityNow rendait false sur
 * erreur, et un faux « caché » laisse le bot planté sous les flèches).
 */
function shooterSees({ shooter, target, blockAt, shooterEye = SKELETON_EYE } = {}) {
  try {
    if (!shooter || !target || typeof blockAt !== 'function') return true;
    if (![shooter.x, shooter.y, shooter.z, target.x, target.y, target.z].every(Number.isFinite)) return true;
    const eye = { x: shooter.x, y: shooter.y + shooterEye, z: shooter.z };
    const skip = new Set();
    for (const p of [shooter, target]) {
      for (const h of [0, 1]) skip.add(Math.floor(p.x) + ',' + (Math.floor(p.y) + h) + ',' + Math.floor(p.z));
    }
    return TARGET_POINTS.some((h) => _segmentClear(eye, { x: target.x, y: target.y + h, z: target.z }, blockAt, skip));
  } catch (e) { return true; }
}

// ─── CHARGE PROTÉGÉE (23/10) ───────────────────────────────────────────────────────────────────────
// Live : les 7 charges du run finissent `killed:false` ; NethBot1 perd 9 PV en 3,5 s de rush pendant
// que le planner relance `iron_deep` (qui coupe pvp) et que le réflexe « manger » rengaine l'épée 3 fois.
const RUSH_ABORT_HP = 3;      // PV sous lesquels on lâche une charge qui n'a pas encore atteint la cible
const RUSH_EAT_FOOD = 6;      // faim au-delà de laquelle on ne mange pas pendant une charge

const RUSH_HOLD_DIST = 4.5;   // un coup repousse le squelette à ~4 blocs
/** PUR — pourquoi la charge s'arrête maintenant (killed | preempted | target_lost | timeout | hp_floor) ou null. */
function rushStopReason({ elapsedMs, maxMs, alive, targetOurs, cancelled, hp, dist } = {}) {
  if (alive === false) return 'killed';
  if (cancelled) return 'preempted';
  if (targetOurs === false) return 'target_lost';
  // Au contact, le chrono ne coupe pas : la cible est entamée, la lâcher = reprendre ses flèches (borné à 2×).
  const holding = _num(dist) && dist <= RUSH_HOLD_DIST && elapsedMs < 2 * maxMs;
  if (_num(elapsedMs) && _num(maxMs) && elapsedMs >= maxMs && !holding) return 'timeout';
  if (_num(hp) && hp <= RUSH_ABORT_HP && _num(dist) && dist > CONTACT_DIST) return 'hp_floor';
  return null;
}

/** PUR — manger est-il permis ? Hors charge : oui. En charge : seulement faim ≤ 6 ET PV qui ne baissent pas. */
function eatDuringRush({ rushing, food, hpFalling } = {}) {
  if (!rushing) return true;
  return _num(food) && food <= RUSH_EAT_FOOD && !hpFalling;
}

/** PUR — nom de la 1re fonction d'une pile qui ne correspond à aucun motif `skip` (diagnostic `by`). */
function callerFromStack(stack, skip = []) {
  if (typeof stack !== 'string' || !stack) return null;
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(/^\s*at (?:async )?([^\s(]+)/);
    if (!m) continue;
    const name = m[1];
    if (skip.some((k) => name.includes(k))) continue;
    if (name === 'new' || name === '<anonymous>') continue;
    return name;
  }
  return null;
}

// ─── RÉARMEMENT PENDANT LA CHARGE (24/10, NethBot3 session 590 : `skeleton_rush_done` timeout, 6 s,
// `rearmed: 13`, squelette au contact, 0 coup porté, PV 12 → 7). La boucle (250 ms) rééquipait l'épée
// avec l'objet Item capturé AU DÉPART de la charge. mineflayer `equip(item)` part de `item.slot` : après
// le 1er equip qui a déplacé l'épée de l'inventaire vers la barre rapide, ce slot est PÉRIMÉ — le rééquipement
// suivant déplace donc ce qui occupe l'ANCIEN slot (outil, torche…) dans la main, la main n'est toujours pas
// l'épée, on rééquipe encore… : ping-pong, et chaque changement d'objet en main remet le délai d'attaque à
// zéro (mineflayer-pvp ne frappe qu'au bout du cooldown) → aucun coup ne part.
const REARM_MIN_GAP_MS = 1000;

/** PUR — faut-il remettre l'arme en main maintenant ? (au plus 1×/s, jamais pendant un usage d'objet) */
function rushRearmWanted({ heldName = null, weaponName = null, usingHeldItem = false, now = 0, lastRearmAt = -Infinity, minGapMs = REARM_MIN_GAP_MS } = {}) {
  if (!weaponName) return false;
  if (usingHeldItem) return false;
  if (heldName === weaponName) return false;
  return !(_num(now) && _num(lastRearmAt) && now - lastRearmAt < minGapMs);
}

// Ce qu'un AUTRE timer n'a pas le droit de mettre en main pendant la charge (ramassage de minerai,
// torche d'ambiance, outil d'un dig) : outils et objets d'usage. Les BLOCS restent permis (mur anti-lave,
// mur de panique = survie), la nourriture a son propre verrou (eatDuringRush), l'arme est toujours permise.
const _RUSH_FORBIDDEN = /(_pickaxe|_shovel|_hoe|^torch$|^soul_torch$|_bucket$|^bucket$|_boat$|^flint_and_steel$|^shears$|^fishing_rod$)/;
/** PUR — cet equip 'hand' est-il interdit pendant la charge ? */
function rushEquipBlocked({ rushing = false, itemName = null, dest = 'hand', weaponName = null } = {}) {
  if (!rushing || dest !== 'hand' || !itemName) return false;
  if (itemName === weaponName) return false;
  if (/_axe$/.test(itemName) && /_axe$/.test(String(weaponName || ''))) return false;
  return _RUSH_FORBIDDEN.test(itemName);
}

/** Coups d'épée portés, par cible (deux ticks frappent parfois au même instant : un seul compte). */
const STRIKE_GAP_MS = 400;
const STRIKE_MEMORY_MS = 12000;
function createStrikeLog() {
  let id = null; let n = 0; let at = -Infinity; const old = new Map();
  return {
    note(target, now) {
      if (target !== id) { if (id != null) old.set(id, { n, at }); const o = old.get(target); id = target; n = o ? o.n : 0; at = o ? o.at : -Infinity; if (old.size > 8) old.clear(); }
      if (now - at > STRIKE_MEMORY_MS) n = 0;
      if (now - at >= STRIKE_GAP_MS) { n++; at = now; }
    },
    hits(target, now) {
      const o = target === id ? { n, at } : old.get(target);
      return o && now - o.at <= STRIKE_MEMORY_MS ? o.n : 0;
    },
    /** ms depuis le dernier coup porté à cette cible (Infinity : jamais). */
    since(target, now) {
      const o = target === id ? { at } : old.get(target);
      return o ? now - o.at : Infinity;
    },
  };
}

/** PUR — la charge en cours est-elle sur le point de tuer ? Le mur de panique attend : il lui tournait le dos à un coup près. */
function rushFinishes({ rushing, dist, struck } = {}) {
  return !!rushing && struck >= 1 && _num(dist) && dist <= RUSH_HOLD_DIST;
}

/** PUR — côté du pas de zigzag à `elapsedMs` depuis le début de la charge (alterne chaque période). */
function zigzagSide(elapsedMs, periodMs = 400) {
  const k = Math.floor(Math.max(0, elapsedMs || 0) / Math.max(1, periodMs));
  return k % 2 === 0 ? 'left' : 'right';
}

module.exports = {
  RUSH_DIST_SHIELD, createStrikeLog, rushFinishes,
  decideSkeletonResponse, isPack, exitWay, PACK_HOLES, rushMinHp, findCoverCell, zigzagSide, shooterSees,
  rushStopReason, eatDuringRush, callerFromStack, rushRearmWanted, rushEquipBlocked, REARM_MIN_GAP_MS, RUSH_ABORT_HP, RUSH_EAT_FOOD,
  RUSH_DIST, CONTACT_DIST, RUSH_MIN_HP_CONTACT, RUSH_MIN_HP_CLOSE, RUSH_DESPERATE_HP, MIN_WEAPON_DMG, COVER_RADIUS,
};
