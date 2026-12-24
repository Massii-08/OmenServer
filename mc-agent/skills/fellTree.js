'use strict';
// ABATTRE UN ARBRE ENTIER COMME UN JOUEUR (22/12).
//
// Mesure (8 parties, 353 minutes-bot de buts bois) : 234 min de récolte pour 525 bûches = 27 s par bûche,
// contre 3 s à la main. collectBlock traite UNE bûche à la fois et vise la plus proche en 3D — souvent la
// cime : chemin recalculé à chaque bûche (« Took to long to decide path » ×43, « The goal was changed » ×47),
// `logs` finissait en timeout avec 3-4 bûches. Un joueur marche au PIED du tronc, casse les bûches du bas,
// entre dans le tronc et casse le reste au-dessus de sa tête sans plus bouger ; tout lui tombe dessus.
//
// Décisions PURES (trunksOf, trunkCost, pickTrunk) + le geste (fellNearestTree). Rien ici ne lance
// d'exploration : sans arbre abattable en vue, gather garde son chemin historique.
const { swallow } = require('../swallow');
const { bestToolFor } = require('../tools');
const { stagePoint } = require('./hunt');
const { surfaceWalk } = require('../movement');
const { AIR, ROCK, LEAF, HARD, sliced } = require('../oreRoute');
let goals = null, Movements = null;
try { ({ goals, Movements } = require('mineflayer-pathfinder')); } catch (e) { goals = null; }

const TRUNK_REACH = 7;             // du pied (indice 0) à l'indice 6 : à portée de bras, debout dans le tronc
const HAND_LOG_S = 3;              // une bûche à la main ; à la hache c'est plus court, l'ordre ne change pas
const WALK_BPS = 2;                // marche en terrain boisé, chemin réel compris (integ4 : 1,2 à 2 blocs/s vers l'arbre, pas 4)
const CLIMB_S = 1.5;               // par bloc de dénivelé
const APPROACH_S = 3;              // se placer, entrer dans le tronc
const MATE_RADIUS = 4;             // un coéquipier au pied de l'arbre : on le lui laisse
const MATE_PENALTY_S = 20;
const LOW_BRANCH = 1;              // un pied au plus 1 bloc au-dessus du sol reste atteignable
const SCAN_COUNT = 256;
// LA MARCHE TANT QU'ELLE AVANCE (23/12). Un délai fixe coupait des trajets presque finis (rdvp1 : `goto_timeout` à 15, 10,
// 7 et 3 blocs du tronc après 12 à 44 s), et le chemin partiel d'un A* expiré était jeté puis recalculé.
const WALK_CAP_MS = 75000;
const STALL_MS = 10000;            // ni déplacement ni rapprochement (une pierre à la main = 7,5 s, un A* = 5 s)
const DETOUR_MS = 20000;           // on bouge sans plus s'en rapprocher
const LEG_THINK_MS = 1000;         // chemin partiel d'un A* expiré : suivi tant qu'on bouge
const MAX_DEAD_LEGS = 2;           // jambes finies d'elles-mêmes sans avancer
const MAX_STOLEN = 3;
const ARM_FLAT = 3.5;              // assez près à plat pour que tout le tronc soit à portée une fois dedans
const PICKUP_MAX = 6;
const TURNS = [0, 45, -45, 90];
const OUTFIT_LOGS = 3;             // trois bûches = table, bâtons, hache et pioche de bois
const TOP_LEFT = 2;                // le compte y est : il finit le tronc s'il n'en reste que deux
const NEARER = 4;                  // rapproché d'au moins 4 blocs : l'arbre n'est pas inatteignable, le trajet est à finir

// LE CHEMIN, PAS LE VOL D'OISEAU (24/12). 239 arbres rejoués sur le vrai relief : 19 n'avaient aucun chemin à pied, et ont pris 353 s de marche sur
// 590 (19 s pièce, 1 s pour les autres). Carte n°1 : derrière une butte aux flancs à pic, puis au bord d'un ravin, quatre arbres « à 17 blocs, de
// plain-pied » passaient devant ceux du bas de la pente ; dix parties de suite, 12 à 30 s chaque fois, et trois chutes de 19 blocs (70 s de plus).
const STEP_S = 0.2, DIAG_S = 0.28, UP_S = 0.42, DROP_S = 0.3, SINK_S = 0.15, DROP_MAX = 3;   // les pas d'oreRoute.js ; mesuré ici : 105 s pour 132 prévues
const FLOOD_S = 20;                // cent blocs à plat
const ARRIVE = 2.9;                // d'ici, le pied du tronc est à portée de bras
const SIDE_D = 3;                  // l'arbre d'à côté, de plain-pied : rien à calculer
const SPARE_S = 1.5;               // par bûche : de quoi avoir un second choix si le premier est pris entre-temps
const UNSEEN_S = 40;               // pas de chemin à pied : après tous les autres
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

const _k = (x, y, z) => x + ',' + y + ',' + z;

/**
 * PUR — troncs = colonnes verticales continues de bûches, POSÉES AU SOL. `at(x,y,z)` → {name, solid} | null.
 * Une branche (rien de solide dessous) n'est pas un tronc ; un pied dans l'eau non plus (mangrove, rive :
 * miner y est 5 fois plus lent et le bot s'y noie). → [{ x, y, z, n, name }] (y = pied, n = bûches à portée).
 */
function trunksOf(logs, at) {
  const set = new Set((logs || []).map((p) => _k(p.x, p.y, p.z)));
  const out = [];
  for (const p of logs || []) {
    if (set.has(_k(p.x, p.y - 1, p.z))) continue;            // pas le pied de sa colonne
    let ground = null;
    for (let d = 1; d <= 1 + LOW_BRANCH && !ground; d++) {
      const b = at(p.x, p.y - d, p.z);
      if (!b) break;
      if (/water|lava/.test(b.name || '')) break;
      if (b.solid && !/_leaves$/.test(b.name || '')) ground = b;
    }
    if (!ground) continue;
    let wet = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const b = at(p.x + dx, p.y, p.z + dz);
      if (b && /water|lava/.test(b.name || '')) wet++;
    }
    if (wet >= 2) continue;
    let n = 1;
    while (n < TRUNK_REACH && set.has(_k(p.x, p.y + n, p.z))) n++;
    const self = at(p.x, p.y, p.z);
    out.push({ x: p.x, y: p.y, z: p.z, n, name: (self && self.name) || null });
  }
  return out;
}

const _useful = (t, want) => Math.max(1, Math.min(t.n, Math.max(1, want)));
/**
 * PUR — secondes par bûche : trajet + coupe, rapportés au nombre de bûches utiles. Trajet : `walk` (walkTimes) quand on l'a calculé, sinon distance
 * et dénivelé.
 */
function trunkCost(t, { pos, want = 1, mates = [], walk = null } = {}) {
  const d = Math.hypot(t.x + 0.5 - pos.x, t.z + 0.5 - pos.z);
  const climb = Math.abs(t.y - pos.y);
  const fly = d / WALK_BPS + climb * CLIMB_S, foot = walk && walk.get(treeKey(t));
  let s = (!walk ? fly : foot === undefined ? fly + UNSEEN_S : foot) + APPROACH_S;
  for (const m of mates || []) {
    if (!m) continue;
    const md = Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z);
    if (md <= MATE_RADIUS && md < d) { s += MATE_PENALTY_S; break; }
  }
  return s / _useful(t, want) + HAND_LOG_S;
}

/**
 * PUR — secondes de marche jusqu'à portée de chaque tronc, par le sol naturel : Map(treeKey → s), sans ceux qu'on n'atteint pas. Marches d'un
 * bloc, chutes de trois au plus, feuillage ouvert à la main ; ni roche percée, ni nage, ni pont. S'arrête dès qu'aucun tronc restant ne peut battre
 * les deux meilleurs. `cell(x, y, z)` → { k, s } (oreRoute.kindOf). Générateur : rend la main toutes les 64 cases.
 */
function* walkTimes(cell, trunks, ctx, { maxS = FLOOD_S } = {}) {
  const from = { x: Math.floor(ctx.pos.x), y: Math.floor(ctx.pos.y + 0.01), z: Math.floor(ctx.pos.z) };
  const pass = (x, y, z) => { const c = cell(x, y, z); return c.k === AIR ? 0 : c.k === LEAF ? c.s : Infinity; };
  const room = (x, y, z) => pass(x, y, z) + pass(x, y + 1, z);
  const ground = (x, y, z) => { const k = cell(x, y, z).k; return k === ROCK || k === HARD || k === LEAF; };   // au départ, un bot est souvent sur un arbre
  const out = new Map(), cost = new Map(), queue = [], found = [];
  const add = (x, y, z, c) => {
    if (!(c <= maxS) || Math.abs(x - from.x) > 127 || Math.abs(z - from.z) > 127) return;
    const k = ((x - from.x + 128) * 256 + z - from.z + 128) * 512 + y + 64;
    if (cost.has(k) && cost.get(k) <= c) return;
    cost.set(k, c);
    const b = Math.floor(c * 20);
    (queue[b] || (queue[b] = [])).push({ x, y, z, c, k });
  };
  add(from.x, from.y, from.z, 0);
  const want = ctx.want || 1;
  let left = (trunks || []).slice(), n = 0;
  for (let b = 0; b < queue.length && left.length; b++) {
    for (const q of queue[b] || []) {
      if (q.c > cost.get(q.k)) continue;                       // retrouvée plus vite entre-temps
      if (++n % 64 === 0) yield n;
      left = left.filter((t) => {
        if (Math.hypot(t.x - q.x, t.y - q.y, t.z - q.z) > ARRIVE) return true;
        out.set(treeKey(t), q.c);
        found.push(trunkCost(t, { ...ctx, walk: out }));
        return false;
      });
      if (!left.length) break;
      for (const [dx, dz] of SIDES) {
        const x = q.x + dx, z = q.z + dz, w = room(x, q.y, z);
        if (w < Infinity) {
          for (let d = 0; d <= DROP_MAX; d++) {
            if (ground(x, q.y - d - 1, z)) { add(x, q.y - d, z, q.c + w + (d ? DROP_S + 0.08 * d : STEP_S)); break; }
            if (cell(x, q.y - d - 1, z).k !== AIR) break;
          }
        } else if (ground(x, q.y, z)) add(x, q.y + 1, z, q.c + UP_S + room(x, q.y + 1, z) + pass(q.x, q.y + 2, q.z));
      }
      const under = cell(q.x, q.y - 1, q.z);
      if (under.k === LEAF) {                                  // descendre à travers le feuillage
        for (let d = 1; d <= DROP_MAX + 1; d++) {
          if (ground(q.x, q.y - d - 1, q.z)) { add(q.x, q.y - d, q.z, q.c + under.s + SINK_S * d); break; }
          if (cell(q.x, q.y - d - 1, q.z).k !== AIR) break;
        }
      }
      for (const [dx, dz] of CORNERS) {
        const x = q.x + dx, z = q.z + dz;
        if (room(x, q.y, z) === 0 && ground(x, q.y - 1, z) && room(x, q.y, q.z) === 0 && room(q.x, q.y, z) === 0) add(x, q.y, z, q.c + DIAG_S);
      }
    }
    if (!found.length) continue;
    found.sort((p, q) => p - q);
    const most = left.reduce((m, t) => Math.max(m, _useful(t, want)), 1);
    if ((b / 20 + APPROACH_S) / most + HAND_LOG_S >= Math.min(found[0] + SPARE_S, found.length > 1 ? found[1] : Infinity)) break;
  }
  return out;
}

/** Secondes de marche de `from` (Vec3) jusqu'à l'arbre le plus vite atteint à pied ; null : aucun, undefined : l'endroit n'est pas chargé. */
async function treeSeconds(bot, from, { ids, cell, claims = null, maxDistance = 48 } = {}) {
  const at3 = (x, y, z) => { const v = from.clone(); v.x = x; v.y = y; v.z = z; return bot.blockAt(v); };
  if (!at3(from.x, from.y, from.z)) return undefined;
  const logs = bot.findBlocks({ point: from, matching: ids, maxDistance, count: SCAN_COUNT }) || [];
  const free = trunksOf(logs, (x, y, z) => { const b = at3(x, y, z); return b ? { name: b.name, solid: b.boundingBox === 'block' } : null; })
    .filter((t) => !_taken(claims, t, bot.username));
  if (!free.length) return null;
  const walk = await sliced(walkTimes(cell, free, { pos: { x: from.x, y: from.y, z: from.z }, want: 4 }));
  return walk.size ? Math.min(...walk.values()) : null;
}

/** PUR — le tronc le moins cher par bûche, ou null. `skip(t)` : pied récemment raté. */
function pickTrunk(trunks, ctx) {
  let best = null, bc = Infinity;
  for (const t of trunks || []) {
    if (typeof ctx.skip === 'function' && ctx.skip(t)) continue;
    const c = trunkCost(t, ctx);
    if (c < bc) { bc = c; best = t; }
  }
  return best;
}

/** PUR — côte à côte (départ), chacun SON arbre : le 1er par nom prend le meilleur, le 2e le suivant… (integ1 : 3 bots sur le même tronc). */
function pickSpread(trunks, ctx, self) {
  const before = (ctx.mates || []).filter((m) => m && m.name < self && Math.hypot(m.x - ctx.pos.x, m.z - ctx.pos.z) <= 10).length;
  let pool = trunks, t = pickTrunk(pool, ctx);
  for (let k = 0; k < before && t; k++) { const o = t; pool = pool.filter((q) => q !== o); t = pickTrunk(pool, ctx) || o; }
  return t;
}

/** PUR — du moins cher au plus cher par bûche. */
function rankTrunks(trunks, ctx) {
  return (trunks || []).map((t) => ({ t, c: trunkCost(t, ctx) })).sort((a, b) => a.c - b.c).map((o) => o.t);
}

const treeKey = (t) => 'tree:' + t.x + ',' + t.z;
const _taken = (claims, t, self) => { const c = claims && typeof claims.peek === 'function' ? claims.peek(treeKey(t)) : null; return !!c && c.by !== self; };
/**
 * CHACUN SON ARBRE (23/12, rdvp1 : trois bots sur le même tronc, 5, 0 et 0 bûches — `pickSpread` ne voit que les
 * coéquipiers à ≤ 10 blocs, et le premier était déjà parti). Le moins cher que personne ne tient, réservé dans les
 * claims d'équipe. Tous pris : le meilleur quand même, sans attendre. → { tree, key|null }
 */
function claimTree(claims, trunks, ctx, self) {
  if (!claims || typeof claims.tryClaim !== 'function') return { tree: pickSpread(trunks, ctx, self), key: null };
  const order = rankTrunks(trunks, ctx);
  for (const t of order) {
    if (_taken(claims, t, self)) continue;                     // lecture seule : pas un verrou par arbre pris
    if (claims.tryClaim(treeKey(t))) return { tree: t, key: treeKey(t) };
  }
  return { tree: order[0] || null, key: null };
}

function _axeHeld(bot) {
  try { return bot.inventory.items().some((i) => i && /_axe$/.test(i.name)); } catch (e) { return true; }
}
function _logCount(bot) {
  try { return bot.inventory.items().reduce((s, i) => s + (i && /_log$/.test(i.name) ? i.count : 0), 0); } catch (e) { return 0; }
}
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Marche jusqu'au tronc tant qu'on avance : bonds de 24 blocs au-delà de 28 (stagePoint, comme la chasse), chemin partiel
 * gardé, but volé reposé. `arrived()` = la bûche du bas est à portée et en vue : inutile de faire les derniers blocs.
 * → null (arrivé) ou la cause : 'stopped' | 'stolen' | 'no_path' | 'stuck' | 'detour' | 'too_long' (+ dernière erreur).
 */
async function walkToTree(bot, tree, { goto, stop, arrived, sleep, stallMs = STALL_MS, detourMs = DETOUR_MS, capMs = WALK_CAP_MS } = {}) {
  const t0 = Date.now();
  const dist = () => { const p = bot.entity.position; return Math.hypot(tree.x + 0.5 - p.x, tree.z + 0.5 - p.z) + Math.abs(tree.y - p.y) * 0.5; };
  let best = dist(), bestAt = t0, movedAt = t0, from = { ...bot.entity.position };
  let why = null, dead = 0, stolen = 0, turn = 0, err = null;
  const watch = () => {                                        // vrai = arrêter la jambe en cours
    if (stop()) { why = 'stopped'; return true; }
    if (arrived()) return true;
    const t = Date.now(), p = bot.entity.position, d = dist();
    if (d <= best - 1.5) { best = d; bestAt = t; }
    if (Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z) >= 1.5 || bot.targetDigBlock) { from = { x: p.x, y: p.y, z: p.z }; movedAt = t; }
    if (t - t0 >= capMs) why = 'too_long';
    else if (t - bestAt >= stallMs && t - movedAt >= stallMs) why = 'stuck';
    else if (t - bestAt >= detourMs) why = 'detour';
    return !!why;
  };
  // Un chemin partiel tourne encore : on l'arrête, sauf si un autre a déjà posé SON but.
  let mine = null;
  const drop = () => { try { if (mine && bot.pathfinder && bot.pathfinder.goal === mine) bot.pathfinder.setGoal(null); } catch (e) { swallow('fell:drop', e); } };
  const fail = () => { drop(); return fault(); };
  const fault = () => ({ why, err: err ? String(err.message || err).slice(0, 60) : null });
  for (;;) {
    if (watch()) { if (why) return fail(); drop(); return null; }
    const p = bot.entity.position;
    const s = goals.GoalNearXZ ? stagePoint(p, tree, TURNS[turn]) : null;
    const d0 = dist();
    const p0 = { x: p.x, z: p.z };
    err = null;
    mine = s ? new goals.GoalNearXZ(s.x, s.z, 4) : new goals.GoalNear(tree.x, tree.y, tree.z, 2);
    try { await goto(bot, mine, capMs, watch); }
    catch (e) { err = e; swallow('fell:walk', e); }
    if (arrived()) { drop(); return null; }
    if (why) return fail();
    const name = String(err && err.name), msg = String(err && err.message);
    if (/GoalChanged|PathStopped/.test(name) || /goal was changed|path was stopped/i.test(msg)) {
      if (++stolen >= MAX_STOLEN) { why = 'stolen'; return fail(); }
      await sleep(800);                                       // l'autre minuteur finit son geste, puis on repart
      continue;
    }
    if (!err && !s && dist() <= ARM_FLAT) return null;
    if (name === 'Timeout' || /took to long/i.test(msg)) {     // A* expiré : le pathfinder suit encore son chemin partiel
      let q = { ...bot.entity.position }, qAt = Date.now();
      while (Date.now() - qAt < LEG_THINK_MS && !watch()) {
        await sleep(200);
        const n = bot.entity.position;
        if (Math.hypot(n.x - q.x, n.y - q.y, n.z - q.z) >= 0.8) { q = { ...n }; qAt = Date.now(); }
      }
    }
    if (watch()) { if (why) return fail(); drop(); return null; }
    const n = bot.entity.position;
    if (dist() <= d0 - 1 || (s && Math.hypot(n.x - p0.x, n.z - p0.z) >= 4)) { dead = 0; stolen = 0; turn = 0; continue; }
    if (s && turn < TURNS.length - 1) { turn++; continue; }   // ce cap ne passe pas : on contourne
    if (++dead >= (/^NoPath$/.test(name) || /no path/i.test(msg) ? 1 : MAX_DEAD_LEGS)) { why = 'no_path'; return fail(); }
  }
}

/** Une bûche qui traîne au sol près du pied (item lâché), ou null. `skip` = déjà essayées. */
function _droppedLog(bot, base, skip = null) {
  try {
    for (const e of Object.values(bot.entities || {})) {
      if (!e || e.name !== 'item' || !e.position || e.isValid === false || (skip && skip.has(e))) continue;
      if (Math.hypot(e.position.x - base.x - 0.5, e.position.z - base.z - 0.5) > 5 || Math.abs(e.position.y - base.y) > 3) continue;
      const it = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : null;
      if (it && /_log$/.test(it.name || '')) return e;
    }
  } catch (e) { swallow('fell:drops', e); }
  return null;
}

/**
 * Abat le meilleur tronc en vue. → { ok:true, got, dug, tree, … } | { ok:false, reason, tree? }
 *   reason : 'no_tree' (rien d'abattable en vue → chemin historique), 'unreachable', 'closer' (raté mais nettement
 *   rapproché) et 'interrupted' (un autre minuteur a pris le but) : l'arbre reste bon, on re-choisit d'ici ; 'no_dig', 'danger', 'cancelled'.
 * opts = { ids, want, maxDistance, isDead(pos), goto(bot, goal, ms, abortIf), danger(), defend(), claims,
 *          cell() → le monde lu par oreRoute (sans lui : arbres comparés à vol d'oiseau),
 *          outfit(bûches ramassées) → true si quelque chose a été fabriqué }.
 */
async function fellNearestTree(bot, opts = {}, token = null) {
  const held = { key: null };
  try { return await _fell(bot, opts, token, held); }
  finally {                                                   // abattu, raté, annulé ou mort : l'arbre est rendu
    if (held.key) { try { opts.claims.release(held.key); } catch (e) { swallow('fell:release', e); } }
  }
}

async function _fell(bot, opts, token, held) {
  const { ids, want = 1, maxDistance = 64, isDead = null, goto, danger = null, defend = null, sleep = _sleep } = opts;
  if (!goals || !ids || typeof goto !== 'function' || typeof bot.findBlocks !== 'function' || typeof bot.blockAt !== 'function'
    || typeof bot.dig !== 'function' || !bot.entity || !bot.entity.position) return { ok: false, reason: 'no_tree' };
  const cancelled = () => !!(token && token.cancelled);
  const inDanger = () => { try { return typeof danger === 'function' && !!danger(); } catch (e) { return false; } };
  const stop = () => cancelled() || inDanger();
  const p0 = bot.entity.position.clone();                     // figée : entity.position est muté pendant la marche
  const at3 = (x, y, z) => { const v = p0.clone(); v.x = x; v.y = y; v.z = z; return bot.blockAt(v); };
  let logs = [];
  try { logs = bot.findBlocks({ matching: ids, maxDistance, count: SCAN_COUNT }) || []; } catch (e) { swallow('fell:scan', e); }
  const mates = [];
  try {
    for (const [name, pl] of Object.entries(bot.players || {})) {
      if (name !== bot.username && pl && pl.entity && pl.entity.position) mates.push({ name, x: pl.entity.position.x, z: pl.entity.position.z });
    }
  } catch (e) { swallow('fell:mates', e); }
  const trunks = trunksOf(logs, (x, y, z) => { const b = at3(x, y, z); return b ? { name: b.name, solid: b.boundingBox === 'block' } : null; });
  const left0 = trunks.filter((t) => !(isDead && isDead(t)));
  const ctx = { pos: { x: p0.x, y: p0.y, z: p0.z }, want, mates };
  const free = left0.filter((t) => !_taken(opts.claims, t, bot.username)), near = pickTrunk(free, ctx), c0 = Date.now();
  if (typeof opts.cell === 'function' && near && (Math.hypot(near.x + 0.5 - p0.x, near.z + 0.5 - p0.z) > SIDE_D || Math.abs(near.y - p0.y) > 1)) {
    try { const walk = await sliced(walkTimes(opts.cell(), free, ctx)); if (walk.size) ctx.walk = walk; } catch (e) { swallow('fell:walk_times', e); }
  }
  const pick = claimTree(opts.claims, left0, ctx, bot.username);
  const tree = pick.tree;
  held.key = pick.key;
  if (!tree) return { ok: false, reason: 'no_tree' };
  const est = (t) => { const s = ctx.walk && ctx.walk.get(treeKey(t)); return s === undefined || s === null ? null : +s.toFixed(1); };
  if (ctx.walk && tree !== near && bot._emit) {
    bot._emit({ type: 'tree_choice', x: tree.x, y: tree.y, z: tree.z, est_s: est(tree), was: { x: near.x, y: near.y, z: near.z, est_s: est(near) }, calc_ms: Date.now() - c0 });
  }

  // À portée de bras : la bûche du bas se casse d'ici, en la VOYANT. Sans ces deux tests (vieux bouchon) : on va au pied.
  const inArm = () => {
    const p = bot.entity.position;
    if (typeof bot.canDigBlock !== 'function' || typeof bot.canSeeBlock !== 'function'
      || Math.hypot(tree.x + 0.5 - p.x, tree.z + 0.5 - p.z) > ARM_FLAT) return false;
    const b = at3(tree.x, tree.y, tree.z);
    return !!b && ids.includes(b.type) && bot.canDigBlock(b) && bot.canSeeBlock(b);
  };
  const t0 = Date.now();
  const before = _logCount(bot);
  const dist = Math.hypot(tree.x + 0.5 - p0.x, tree.z + 0.5 - p0.z);
  if (dist > 2.5 || Math.abs(tree.y - p0.y) > 2) {
    const w = await surfaceWalk(bot, Movements, () => walkToTree(bot, tree, Object.assign({ goto, stop, sleep, arrived: () => inArm() }, opts.walk)));
    if (w) {
      if (cancelled()) return { ok: false, reason: 'cancelled', tree };
      if (inDanger()) return { ok: false, reason: 'danger', tree };
      const p1 = bot.entity.position;
      const left = Math.hypot(tree.x + 0.5 - p1.x, tree.z + 0.5 - p1.z);
      const reason = dist - left >= NEARER ? 'closer' : (w.why === 'stolen' ? 'interrupted' : 'unreachable');
      return { ok: false, reason, tree, est_s: est(tree) || undefined, dist: Math.round(dist), left: Math.round(left), dy: Math.round(tree.y - p1.y), walk_ms: Date.now() - t0, why: w.why, err: w.err || undefined };
    }
    if (held.key) { try { opts.claims.refresh(held.key); } catch (e) { swallow('fell:refresh', e); } }
  }
  const walkMs = Date.now() - t0;

  let dug = 0;
  const digAt = async (i) => {
    const b = at3(tree.x, tree.y + i, tree.z);
    if (!b || !ids.includes(b.type !== undefined ? b.type : -1)) return 'gone';
    // En l'air le coup est cinq fois plus long (45 arbres sur 417 : 15 s la bûche à la main au lieu de 3) : il retombe d'abord.
    for (let k = 0; k < 16 && bot.entity.onGround === false && !bot.entity.isInWater && !stop(); k++) await sleep(50);
    if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(b)) return 'far';
    if (typeof bot.canSeeBlock === 'function' && !bot.canSeeBlock(b)) return 'hidden';   // pas de coupe à travers le feuillage
    const tool = bestToolFor(bot, b);
    if (tool && (!bot.heldItem || bot.heldItem.name !== tool.name)) { try { await bot.equip(tool, 'hand'); } catch (e) { swallow('fell:equip', e); } }
    try { await bot.dig(b, true); dug++; return 'dug'; }
    catch (e) { swallow('fell:dig', e); return 'failed'; }
  };
  const left = () => { for (let i = 0; i < tree.n; i++) { const b = at3(tree.x, tree.y + i, tree.z); if (b && ids.includes(b.type)) return true; } return false; };
  let inside = false;
  // LA HACHE AU MILIEU DU PREMIER ARBRE (23/12) : le tronc entier à la main prenait 17 à 27 s (3 s la bûche, 1,5 s à la hache).
  let outfit = typeof opts.outfit === 'function' && !_axeHeld(bot) ? opts.outfit : null;
  let spent = 0;                                              // bûches parties dans l'outil : elles restent comptées
  const picked = () => _logCount(bot) - before + spent;
  const enough = () => picked() >= want && [...Array(tree.n).keys()].filter((i) => { const b = at3(tree.x, tree.y + i, tree.z); return b && ids.includes(b.type); }).length > TOP_LEFT;
  for (let pass = 0; pass < 3 && left() && !enough(); pass++) {
    for (let i = 0; i < tree.n; i++) {
      if (stop() || enough()) break;
      if (typeof defend === 'function') await defend();
      const cut = await digAt(i);
      if (outfit && inside && cut === 'dug' && dug >= OUTFIT_LOGS && left() && !stop()) {
        for (let w = 0; w < 8 && picked() < OUTFIT_LOGS; w++) await sleep(100);        // la dernière tombe encore
        const had = _logCount(bot), go = outfit;
        outfit = null;
        try {
          if (await go(picked())) {
            spent += Math.max(0, had - _logCount(bot));
            if (!stop()) await goto(bot, new goals.GoalBlock(tree.x, tree.y, tree.z), 4000, stop);   // il a repris sa table à côté
          } else outfit = go;                                                          // pas encore de quoi (une bûche au sol) : à la prochaine
        } catch (e) { swallow('fell:outfit', e); }
      }
      // Les deux premières parties : on entre dans le tronc, le reste se casse au-dessus de la tête.
      if (i === 1 && !inside && !stop()) {
        inside = true;
        try { await goto(bot, new goals.GoalBlock(tree.x, tree.y, tree.z), 4000, stop); } catch (e) { swallow('fell:enter', e); }
      }
    }
    if (stop()) break;
  }
  if (!cancelled() && dug > 0) {
    await sleep(700);                                         // les dernières bûches tombent
    const tried = new Set();                                  // une bûche hors d'atteinte ne fait plus abandonner les autres
    for (let k = 0; k < PICKUP_MAX && !stop(); k++) {
      const e = _droppedLog(bot, tree, tried);
      if (!e) break;
      tried.add(e);
      try { await goto(bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 0), 4000, stop); } catch (err) { swallow('fell:pickup', err); }
      await sleep(250);
    }
  }
  const got = Math.max(0, picked());
  const res = { got, dug, tree, n: tree.n, est_s: est(tree) || undefined, dist: Math.round(dist), walk_ms: walkMs, took_ms: Date.now() - t0 };
  if (cancelled()) return Object.assign(res, { ok: got > 0, reason: 'cancelled' });
  if (inDanger()) return Object.assign(res, { ok: got > 0, reason: 'danger' });
  if (dug === 0 && got === 0) return Object.assign(res, { ok: false, reason: 'no_dig' });
  return Object.assign(res, { ok: true });
}

module.exports = { walkToTree, walkTimes, treeSeconds, trunksOf, trunkCost, pickTrunk, pickSpread, claimTree, treeKey, fellNearestTree, TRUNK_REACH, MATE_PENALTY_S };
