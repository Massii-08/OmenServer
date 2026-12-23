'use strict';
// SORTIR EN ESCALIER (20/10, NethBot1 sessions 309-313) — la relocation de repli SANS home.
//
// Vécu : NethBot1 emmuré dans une pochette de pierre à (-43,40,-340) (air sur 1-2 cases, eau à 2 blocs).
// Chaque session : jams ×12 → `unjam_relocate` → `relocate_home_safe` → « Player has not set a home. »
// → `autonomous_stalled jam_loop` → process quitte → respawn AU MÊME ENDROIT (keepInventory, position
// conservée) → recommence. Aucun secours ne marchait : pas de home, et le pathfinder ne voit aucune
// sortie. Un joueur réel, lui, creuse un escalier vers la surface.
//
// Escalier 1×2 montant : pour un pas vers (dx,dz) depuis les pieds (x,y,z) on dégage
//   H = (x, y+2, z)            la tête au-dessus de soi (pour pouvoir sauter),
//   A = (x+dx, y+1, z+dz)      la case des pieds du pas suivant,
//   B = (x+dx, y+2, z+dz)      la case de la tête du pas suivant,
// et on exige un SOL plein en F = (x+dx, y, z+dz). Un fluide DANS ou À CÔTÉ d'une case à ouvrir
// (eau/lave au-dessus, sur un flanc) → on change de direction : ouvrir la case lâcherait le fluide
// dans l'escalier. 4 directions essayées ; toutes bloquées → échec propre (l'appelant a son repli).
//
// DANS UNE ZONE CREUSE (23/12, escp1/NethBot2 : 7 sorties sur 7 en `all_blocked:no_floor`, mort de faim avec plus de
// 60 pierres en poche). Au milieu d'une galerie la case voisine est vide : l'escalier rendait la main sans un geste.
// Un joueur, dans l'ordre (upMove, sideMove, mineMove) :
//   1. l'escalier dans la roche ;   2. la marche qui manque, POSÉE dès qu'elle a un appui ;   3. la COLONNE sous ses pieds ;
//   4. quelques pas à plat jusqu'à la case la plus proche d'où l'on monte (paroi, plafond sans eau) ;
//   5. poche vide : deux ou trois blocs pris à la paroi.
// GRAVIER, SABLE : jamais ouverts au-dessus de soi ; la colonne d'à côté se vide depuis sa propre case, puis on y entre.
//
// Fini quand le bot voit le ciel : ciel ouvert sur 8 blocs (feuillage ignoré) ET y ≥ minY, ou lumière
// du ciel pleine sur la case de la tête. Borné en temps (90 s par défaut) et par le jeton d'annulation.
// Décisions PURES (stairStep, upMove, sideMove, isOutside…) ; l'exécution (saut, marche) est injectable pour les tests.
const { bestToolFor } = require('../tools');
const { boundedDig, boundedEquip, bounded } = require('../digBound');
const { pillarUp, SCAFFOLD, LOOSE } = require('./pillarUp');
const { swallow } = require('../swallow');

let vec3; try { vec3 = require('vec3'); } catch (e) { vec3 = null; }
const _v = (x, y, z) => (vec3 ? vec3(x, y, z) : { x, y, z });

const DIRS = [{ dx: 1, dz: 0 }, { dx: 0, dz: 1 }, { dx: -1, dz: 0 }, { dx: 0, dz: -1 }];
const NB = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const FLUID_RE = /^(water|lava|flowing_water|flowing_lava|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const UNBREAKABLE = new Set(['bedrock', 'barrier', 'end_portal_frame', 'reinforced_deepslate',
  'command_block', 'structure_block', 'light']);
const SKY_IGNORE_RE = /leaves$|^(vine|glow_lichen|snow)$/;
const FALLING_RE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel)$|_concrete_powder$/;
const CLICKABLE_RE = /chest$|furnace$|smoker$|table$|barrel$|anvil$|shulker_box$|door$|gate$|_bed$|hopper$/;   // un clic les ouvre
const DIG_OUT_MAX_MS = 90000;
const OPEN_SKY_HEIGHT = 8;
const PILLAR_LOOK = 16;            // hauteur de plafond inspectée avant de commencer une colonne
const PILLAR_STEP_MS = 20000;      // un bloc de colonne : deux sauts, deux poses refusées
const DIG_MS = 20000;              // une case : l'ardoise à la main en demande 15
const PLACE_MS = 6000;             // mineflayer attend 5 s l'écho d'une pose
const SIDE_RADIUS = 5;             // à plat, on ne cherche pas plus loin
const DROP_MAX = 2;                // redescendre d'une marche qu'on a posée pour rien
const MINE_BLOCKS = 3;
const MINE_ROUNDS = 2;
const FALL_ROUNDS = 24;            // coups de pelle dans une même colonne qui retombe
const FALL_WAIT_MS = 400;          // le gravier met un instant à descendre
const TURN_S = 1;                  // tourner ne vaut le coup que pour gagner plus d'une seconde
const MOVE_TRIES = 2;              // un même geste au même endroit
const FAILS_MAX = 8;               // gestes ratés d'affilée (deux par direction)

const isFluid = (b) => !!b && (FLUID_RE.test(String(b.name || '')) || b.waterlogged === true);
const isSolid = (b) => !!b && b.boundingBox === 'block';
const isFalling = (b) => isSolid(b) && FALLING_RE.test(String(b.name || ''));
const _k = (c) => `${c.x},${c.y},${c.z}`;
const _at = (read, c) => read(c.x, c.y, c.z);

/**
 * PUR — le bot est-il dehors ? read(x,y,z) → bloc | null. pos = pieds (entiers).
 * Dehors = ciel ouvert sur `height` blocs au-dessus de la tête (feuillage ignoré) ET y ≥ minY,
 * OU lumière du ciel pleine (15) sur la case de la tête (quand le serveur l'envoie).
 */
function isOutside(read, pos, { minY = 58, height = OPEN_SKY_HEIGHT } = {}) {
  const head = read(pos.x, pos.y + 1, pos.z);
  if (head && head.skyLight === 15) return true;
  if (!(pos.y >= minY)) return false;
  for (let dy = 2; dy < 2 + height; dy++) {
    const b = read(pos.x, pos.y + dy, pos.z);
    if (!b) return false;                                  // chunk inconnu : on ne conclut pas
    if (isSolid(b) && !SKY_IGNORE_RE.test(String(b.name || ''))) return false;
  }
  return true;
}

/** PUR — ouvrir ces cases est-il sûr ? `own` : les cases du bot, déjà ouvertes. → null, ou la raison du refus. */
function _openWhy(read, cells, own) {
  for (const c of cells) {
    const b = _at(read, c);
    if (!b) return 'unknown';
    if (isFluid(b)) return 'fluid';
    if (UNBREAKABLE.has(b.name) || (isSolid(b) && b.diggable === false)) return 'unbreakable';
  }
  // Voisins des cases qu'on ouvre : un fluide qui les touche entrerait dans l'escalier.
  const mine = new Set([...own, ...cells].map(_k));
  for (const c of cells) {
    for (const [ox, oy, oz] of NB) {
      const n = { x: c.x + ox, y: c.y + oy, z: c.z + oz };
      if (!mine.has(_k(n)) && isFluid(_at(read, n))) return 'fluid';
    }
  }
  return null;
}

/** PUR — ouvrir la case `c` ferait-il descendre du gravier ou du sable ? */
const _wouldFall = (read, c) => isSolid(_at(read, c)) && isFalling(read(c.x, c.y + 1, c.z));

/**
 * PUR — prochain pas d'escalier dans la direction `dir`.
 * @returns {{act:'step', dig:Array<{x,y,z}>, to:{x,y,z}}
 *          | {act:'blocked', why:'fluid'|'unbreakable'|'no_floor'|'unknown'|'falling'}}
 * `no_floor` dit aussi ce qu'il faudrait : { dig, to, floor } (floor = la case où poser la marche).
 */
function stairStep(read, pos, dir) {
  const { x, y, z } = pos;
  const { dx, dz } = dir;
  const H = { x, y: y + 2, z };
  const A = { x: x + dx, y: y + 1, z: z + dz };
  const B = { x: x + dx, y: y + 2, z: z + dz };
  const F = { x: x + dx, y, z: z + dz };
  const cells = [H, A, B];
  const why = _openWhy(read, cells, [{ x, y, z }, { x, y: y + 1, z }]);
  if (why) return { act: 'blocked', why };
  const f = _at(read, F);
  if (!f) return { act: 'blocked', why: 'unknown' };
  if (isFluid(f)) return { act: 'blocked', why: 'fluid' };
  if (_wouldFall(read, H)) return { act: 'blocked', why: 'falling' };
  const dig = cells.filter((c) => isSolid(_at(read, c)));
  // Le futur plafond retient du gravier : on le fait descendre MAINTENANT, tant qu'on est à côté.
  const C = { x: B.x, y: B.y + 1, z: B.z };
  if (_wouldFall(read, C) && !_openWhy(read, [C], [B])) dig.push(C);
  if (!isSolid(f)) return { act: 'blocked', why: 'no_floor', dig, to: A, floor: F };
  return { act: 'step', dig, to: A };
}

/** PUR — un pas à plat (ou une chute de DROP_MAX au plus) : deux cases ouvertes, un sol plein, pas de fluide. */
function flatStep(read, pos, dir) {
  const A = { x: pos.x + dir.dx, y: pos.y, z: pos.z + dir.dz };
  const B = { x: A.x, y: A.y + 1, z: A.z };
  const why = _openWhy(read, [B, A], [pos, { x: pos.x, y: pos.y + 1, z: pos.z }]);
  if (why) return { act: 'blocked', why };
  let to = null;
  for (let d = 0; d <= DROP_MAX && !to; d++) {
    const g = read(A.x, A.y - 1 - d, A.z);
    if (!g || isFluid(g)) return { act: 'blocked', why: g ? 'fluid' : 'unknown' };
    if (isSolid(g)) to = { x: A.x, y: A.y - d, z: A.z };
  }
  if (!to) return { act: 'blocked', why: 'no_floor' };
  const dig = [B, A].filter((c) => isSolid(_at(read, c)));
  const C = { x: A.x, y: A.y + 2, z: A.z };
  if (_wouldFall(read, C) && !_openWhy(read, [C], [B])) dig.push(C);
  return { act: 'walk', dig, to };
}

/** PUR — sur quoi poser un bloc en `c` : dessous, derrière, à côté (`loose` : dessous seulement). → { ref, face } | null */
function supportFor(read, c, dir, { loose = false } = {}) {
  const sides = [[0, -1, 0]];
  if (!loose) sides.push([dir.dx, 0, dir.dz], [dir.dz, 0, dir.dx], [-dir.dz, 0, -dir.dx]);
  for (const [ox, oy, oz] of sides) {
    const ref = { x: c.x + ox, y: c.y + oy, z: c.z + oz };
    const r = _at(read, ref);
    if (isSolid(r) && !CLICKABLE_RE.test(String(r.name || ''))) return { ref, face: { x: 0 - ox, y: 0 - oy, z: 0 - oz } };
  }
  return null;
}

/** PUR — monter d'un bloc en colonne. Son plafond doit pouvoir s'ouvrir : pas de colonne sous l'eau ni sous le gravier. */
function pillarStep(read, pos) {
  const { x, y, z } = pos;
  if (!isSolid(read(x, y - 1, z))) return { act: 'blocked', why: 'no_floor' };
  for (let dy = 2; dy <= PILLAR_LOOK; dy++) {
    const c = { x, y: y + dy, z };
    const why = _openWhy(read, [c], [{ x, y: y + dy - 1, z }]);
    if (why) return { act: 'blocked', why };
    if (_wouldFall(read, c)) return { act: 'blocked', why: 'falling' };
    if (isSolid(_at(read, c))) break;
  }
  const H = { x, y: y + 2, z };
  return { act: 'pillar', dig: isSolid(_at(read, H)) ? [H] : [], to: { x, y: y + 1, z } };
}

/**
 * PUR — comment gagner un bloc de hauteur d'ici ?
 * ctx : di (cap), blocks / loose (posables en poche : pleins, ou qui tombent), skip(act, i) (geste déjà fait ou raté
 * ici), secs(bloc) (temps pour le casser). → { act:'stair'|'floor'|'pillar', i, dig, to, … } | { act:'blocked', why }
 */
function upMove(read, pos, { di = 0, blocks = 0, loose = 0, skip = () => false, secs = () => 0 } = {}) {
  let best = null, why = null, failed = false;
  const gaps = [];
  for (let k = 0; k < DIRS.length; k++) {
    const i = (di + k) % DIRS.length;
    const s = stairStep(read, pos, DIRS[i]);
    if (s.act === 'step') {
      if (skip('stair', i)) { failed = true; continue; }
      const t = s.dig.reduce((n, c) => n + secs(_at(read, c)), k ? TURN_S : 0);
      if (!best || t < best.t) best = { act: 'stair', i, dig: s.dig, to: s.to, t };
    } else if (s.why === 'no_floor') gaps.push({ i, s });
    else why = s.why;
  }
  if (best) return best;
  if (blocks > 0 || loose > 0) {
    for (const { i, s } of gaps) {
      const on = supportFor(read, s.floor, DIRS[i], { loose: !(blocks > 0) });
      if (!on) continue;
      if (skip('floor', i)) { failed = true; continue; }
      return Object.assign({ act: 'floor', i, dig: s.dig, to: s.to, floor: s.floor }, on);
    }
  }
  if (blocks > 0 || loose > 0) {
    const p = pillarStep(read, pos);
    if (p.act === 'pillar' && !skip('pillar', 0)) return Object.assign({ i: di }, p);
    if (p.act === 'pillar') failed = true; else if (!why) why = p.why;
  }
  return { act: 'blocked', why: failed ? 'no_progress' : (gaps.length ? 'no_floor' : why || 'unknown') };
}

/** PUR — le monde une fois ces cases ouvertes (ce qui serait tombé dedans est vidé aussi). */
function _after(read, dig) {
  if (!dig.length) return read;
  const air = new Set();
  for (const c of dig) {
    air.add(_k(c));
    for (let y = c.y + 1; isFalling(read(c.x, y, c.z)); y++) air.add(`${c.x},${y},${c.z}`);
  }
  return (x, y, z) => (air.has(`${x},${y},${z}`) ? { name: 'air', boundingBox: 'empty' } : read(x, y, z));
}

/** PUR — d'ici on ne monte pas : le premier pas vers la case la moins chère d'où l'on monte (≤ SIDE_RADIUS), ou null. */
function sideMove(read, pos, ctx = {}) {
  const { di = 0, secs = () => 0, skipAt = () => () => false } = ctx;
  const cost = new Map([[_k(pos), 0]]);
  const open = [{ p: pos, c: 0, i: di, first: null, read }];
  while (open.length) {
    let m = 0;
    for (let j = 1; j < open.length; j++) if (open[j].c < open[m].c) m = j;
    const n = open.splice(m, 1)[0];
    if (n.first && upMove(n.read, n.p, Object.assign({}, ctx, { di: n.i, skip: skipAt(n.p) })).act !== 'blocked') return n.first;
    for (let k = 0; k < DIRS.length; k++) {
      const i = (n.i + k) % DIRS.length;
      const s = flatStep(n.read, n.p, DIRS[i]);
      if (s.act !== 'walk' || skipAt(n.p)('walk', i)) continue;
      if (Math.max(Math.abs(s.to.x - pos.x), Math.abs(s.to.z - pos.z)) > SIDE_RADIUS || pos.y - s.to.y > DROP_MAX) continue;
      const c = n.c + 1 + 2 * (n.p.y - s.to.y) + s.dig.reduce((t, q) => t + 1 + secs(_at(n.read, q)), 0);
      if (cost.has(_k(s.to)) && cost.get(_k(s.to)) <= c) continue;
      cost.set(_k(s.to), c);
      open.push({ p: s.to, c, i, first: n.first || { act: 'walk', i, dig: s.dig, to: s.to }, read: _after(n.read, s.dig) });
    }
  }
  return null;
}

/** PUR — poche vide : ce que la paroi au contact peut donner (terre à la main, pierre à la pioche). → [cases], 3 au plus */
function mineMove(read, pos, { hasPick = false } = {}) {
  const gives = (b) => /^(dirt|grass_block|coarse_dirt|podzol|mycelium|dirt_path|farmland|sand|red_sand|gravel)$/.test(b.name)
    || (hasPick && /^(stone|cobblestone|deepslate|cobbled_deepslate|granite|diorite|andesite|tuff|netherrack)$/.test(b.name));
  const own = [pos, { x: pos.x, y: pos.y + 1, z: pos.z }];
  const out = [];
  for (const dy of [1, 0]) {                               // à hauteur de tête d'abord : en bas, c'est un appui
    for (const d of DIRS) {
      const c = { x: pos.x + d.dx, y: pos.y + dy, z: pos.z + d.dz };
      const b = _at(read, c);
      if (isSolid(b) && gives(b) && !_openWhy(read, [c], own)) out.push(c);
    }
  }
  return out.slice(0, MINE_BLOCKS);
}

/** Direction de départ : celle du regard (yaw mineflayer : 0 = -z… on arrondit au cardinal). */
function dirIndexFromYaw(yaw) {
  const dx = Math.round(-Math.sin(yaw || 0)), dz = Math.round(Math.cos(yaw || 0));
  const i = DIRS.findIndex((d) => d.dx === dx && d.dz === dz);
  return i >= 0 ? i : 0;
}

const _floorPos = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Saut vers la marche `to` (contrôles réels). true si le bot y est arrivé. */
async function defaultStepUp(bot, to, { sleep = _sleep, maxMs = 1500 } = {}) {
  try { await bot.lookAt(_v(to.x + 0.5, to.y + 1.6, to.z + 0.5), true); } catch (e) { /* best-effort */ }
  const arrived = () => {
    const p = bot.entity && bot.entity.position;
    return !!p && Math.floor(p.y) >= to.y && Math.abs(p.x - (to.x + 0.5)) < 0.75 && Math.abs(p.z - (to.z + 0.5)) < 0.75;
  };
  try { bot.setControlState('forward', true); bot.setControlState('jump', true); } catch (e) { /* best-effort */ }
  const t0 = Date.now();
  let ok = false;
  while (Date.now() - t0 < maxMs) {
    if (arrived()) { ok = true; break; }
    await sleep(50);
  }
  try { bot.setControlState('jump', false); bot.setControlState('forward', false); } catch (e) { /* best-effort */ }
  return ok || arrived();
}

/** Marche (contrôles réels) jusqu'au centre de la case `to`, à plat ou en contrebas. true si le bot y est posé. */
async function defaultWalk(bot, to, { sleep = _sleep, maxMs = 1500 } = {}) {
  const off = () => {
    const p = bot.entity && bot.entity.position;
    return p ? Math.hypot(p.x - (to.x + 0.5), p.z - (to.z + 0.5)) : Infinity;
  };
  const landed = () => off() < 0.7 && Math.floor(bot.entity.position.y) === to.y;
  const t0 = Date.now();
  try { await bot.lookAt(_v(to.x + 0.5, to.y + 1.6, to.z + 0.5), true); bot.setControlState('forward', true); } catch (e) { /* best-effort */ }
  while (off() > 0.3 && Date.now() - t0 < maxMs) await sleep(50);
  try { bot.setControlState('forward', false); } catch (e) { /* best-effort */ }
  while (!landed() && Date.now() - t0 < maxMs) await sleep(50);      // la chute finit
  return landed();
}

/** Recentre dans sa case (geste de mineflayer-pathfinder en fin de trajet) : la boîte ne déborde plus sur la case à remplir. */
function _center(bot) {
  const e = bot.entity;
  const p = e && e.position;
  if (!p) return;
  const cx = Math.floor(p.x) + 0.5, cz = Math.floor(p.z) + 0.5;
  if (Math.abs(p.x - cx) > 0.1) p.x = cx;
  if (Math.abs(p.z - cz) > 0.1) p.z = cz;
  if (e.velocity) { e.velocity.x = 0; e.velocity.z = 0; }
}

/**
 * digOut(bot, opts, token) → {ok, reason?, steps, floors, pillars, walked, mined, dir?, took_s}
 * steps : marches montées (dont `floors` posées) ; pillars : blocs de colonne ; walked : pas à plat ; mined : blocs pris à la paroi.
 * opts : maxMs (90 s), minY (58), now/sleep (horloge), stepUp(bot,to) et walkTo(bot,to) injectables, startDir (index 0-3),
 * isOut() (dehors selon l'appelant : sortir d'une fosse n'est pas remonter à la surface).
 * reasons : cancelled | no_pos | timeout | all_blocked:<why>
 */
async function digOut(bot, opts = {}, token = null) {
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : _sleep;
  const maxMs = opts.maxMs || DIG_OUT_MAX_MS;
  const minY = opts.minY != null ? opts.minY : 58;
  const stepUp = typeof opts.stepUp === 'function' ? opts.stepUp : (b, to) => defaultStepUp(b, to, { sleep });
  const walkTo = typeof opts.walkTo === 'function' ? opts.walkTo : (b, to) => defaultWalk(b, to, { sleep });
  const read = (x, y, z) => { try { return bot.blockAt(_v(x, y, z)); } catch (e) { return null; } };
  const out = typeof opts.isOut === 'function' ? opts.isOut : (pos) => isOutside(read, pos, { minY });
  const t0 = now();
  const n = { steps: 0, floors: 0, pillars: 0, walked: 0, mined: 0 };
  const done = (r) => Object.assign({ took_s: Math.round((now() - t0) / 1000) }, r, n);
  const cut = () => ((token && token.cancelled) ? 'cancelled' : (now() - t0 >= maxMs ? 'timeout' : null));
  const tok = { get cancelled() { return !!cut(); } };
  const items = () => ((bot.inventory && bot.inventory.items()) || []).filter((it) => it && it.name);
  const count = (ok) => items().reduce((t, it) => t + (ok(it.name) ? it.count || 0 : 0), 0);
  const secs = (b) => {
    if (!isSolid(b) || typeof b.digTime !== 'function') return isSolid(b) ? 1 : 0;
    const tool = bestToolFor(bot, b);
    try { return b.digTime(tool ? tool.type : null, false, false, false, [], {}) / 1000; } catch (e) { return 1; }
  };
  // Un geste réussi n'est jamais rejoué au même endroit (s'y retrouver veut dire qu'il n'a mené nulle part), un raté deux fois.
  const used = new Map();
  const skipAt = (p) => { const k = _k(p); return (act, i) => (used.get(`${k}|${act}|${i}`) || 0) >= MOVE_TRIES; };

  /** Ouvre ces cases, dans l'ordre ; ce qui retombe dedans (gravier, sable) est repris. → true si tout est ouvert. */
  async function clear(cells) {
    let loose = false, quiet = false, bad = 0;
    for (let k = 0; k < cells.length + FALL_ROUNDS; k++) {
      if (cut()) return false;
      const c = cells.find((q) => isSolid(_at(read, q)));
      if (!c) {
        if (!loose || quiet) return true;
        quiet = true;
        await sleep(FALL_WAIT_MS);
        continue;
      }
      quiet = false;
      const b = _at(read, c);
      loose = loose || isFalling(b) || isFalling(read(c.x, c.y + 1, c.z));
      const tool = bestToolFor(bot, b);                    // rien d'adapté : mains nues, plus lent, mais ça creuse
      if (tool) await boundedEquip(bot, tool, 'hand');
      const r = await boundedDig(bot, b, { token: tok, timeoutMs: DIG_MS });
      if (!r.ok && (++bad >= 2 || r.reason === 'teleported')) return false;
    }
    return false;
  }

  /** Le saut finit sur le bord de la marche : attendre d'être DANS la case, sinon le pas suivant se calcule d'à côté. */
  async function settle(to) {
    const there = () => { const q = _floorPos(bot.entity.position); return q.x === to.x && q.y === to.y && q.z === to.z; };
    for (let i = 0; i < 6 && !there(); i++) await sleep(50);
    return there() || !!(await walkTo(bot, to));
  }

  async function play(m) {
    if (!(await clear(m.dig))) return false;
    if (m.act === 'walk') { if (!(await walkTo(bot, m.to))) return false; n.walked++; return true; }
    if (m.act === 'pillar') {
      _center(bot);
      const lim = { over: false, get cancelled() { return this.over || tok.cancelled; } };
      const r = await bounded(pillarUp(bot, { height: 1 }, lim, { sleep, bestToolFor }), PILLAR_STEP_MS);
      lim.over = true;                                     // `bounded` n'arrête rien : la colonne ne continue pas derrière nous
      if (!(r.ok && r.value && r.value.placed > 0)) return false;
      n.pillars++;
      return true;
    }
    if (m.act === 'floor') {
      const have = items();
      const it = have.find((q) => SCAFFOLD.includes(q.name)) || (m.face.y === 1 ? have.find((q) => LOOSE.includes(q.name)) : null);
      if (!it || !(await boundedEquip(bot, it, 'hand'))) return false;
      _center(bot);
      await bounded(bot.placeBlock(_at(read, m.ref), _v(m.face.x, m.face.y, m.face.z)), PLACE_MS);
      if (!isSolid(_at(read, m.floor))) return false;      // seul le monde fait foi : l'écho de la pose se perd parfois
      n.floors++;
    }
    if (!(await stepUp(bot, m.to)) || !(await settle(m.to))) return false;
    n.steps++;
    return true;
  }

  let di = Number.isInteger(opts.startDir) ? ((opts.startDir % 4) + 4) % 4
    : dirIndexFromYaw(bot.entity && bot.entity.yaw);
  let fails = 0, rounds = 0, why = null;
  while (!(why = cut())) {
    const p = bot.entity && bot.entity.position;
    if (!p) return done({ ok: false, reason: 'no_pos' });
    const pos = _floorPos(p);
    if (out(pos)) return done({ ok: true, dir: DIRS[di] });
    // Du gravier dans sa propre case : on se dégage avant tout.
    const own = [{ x: pos.x, y: pos.y + 1, z: pos.z }, pos].filter((c) => isFalling(_at(read, c)));
    if (own.length) {
      if (!(await clear(own)) && ++fails >= FAILS_MAX) { why = 'all_blocked:falling'; break; }
      continue;
    }
    const seen = new Map();
    const near = (x, y, z) => { const k = `${x},${y},${z}`; if (!seen.has(k)) seen.set(k, read(x, y, z)); return seen.get(k); };
    const blocks = count((m) => SCAFFOLD.includes(m));
    const ctx = { di, secs, blocks, loose: count((m) => LOOSE.includes(m)), skip: skipAt(pos), skipAt };
    let m = upMove(near, pos, ctx);
    if (m.act === 'blocked') {
      const side = sideMove(near, pos, ctx);
      const wall = side || blocks || rounds >= MINE_ROUNDS ? [] : mineMove(near, pos, { hasPick: items().some((it) => /_pickaxe$/.test(it.name)) });
      const rich = Object.assign({}, ctx, { blocks: MINE_BLOCKS });          // seulement si des blocs débloquent quelque chose
      const then = wall.length ? _after(near, wall) : near;
      if (wall.length && (upMove(then, pos, rich).act !== 'blocked' || sideMove(then, pos, rich))) {
        rounds++;
        await clear(wall);
        for (let i = 0; i < 4 && count((q) => SCAFFOLD.includes(q)) < wall.length; i++) await sleep(250);   // le temps de les ramasser
        n.mined += wall.length;
        continue;
      }
      if (!side) { why = 'all_blocked:' + m.why; break; }
      m = side;
    }
    let ok = false;
    try { ok = await play(m); } catch (e) { swallow('dig_out:' + m.act, e); }
    const key = `${_k(pos)}|${m.act}|${m.act === 'pillar' ? 0 : m.i}`;
    used.set(key, ok ? MOVE_TRIES : (used.get(key) || 0) + 1);
    if (ok) { fails = 0; di = m.i; continue; }
    if (cut()) continue;
    if (++fails >= FAILS_MAX) { why = 'all_blocked:no_progress'; break; }
    await sleep(50);
  }
  return done({ ok: false, reason: why });
}

module.exports = { digOut, defaultStepUp, stairStep, isOutside, dirIndexFromYaw, DIRS, DIG_OUT_MAX_MS, isFluid,
  upMove, sideMove, mineMove, pillarStep, supportFor };
