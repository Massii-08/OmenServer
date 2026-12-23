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
let goals = null;
try { goals = require('mineflayer-pathfinder').goals; } catch (e) { goals = null; }

const TRUNK_REACH = 7;             // du pied (indice 0) à l'indice 6 : à portée de bras, debout dans le tronc
const HAND_LOG_S = 3;              // une bûche à la main ; à la hache c'est plus court, l'ordre ne change pas
const WALK_BPS = 2;                // marche en terrain boisé, chemin réel compris (integ4 : 1,2 à 2 blocs/s vers l'arbre, pas 4)
const CLIMB_S = 1.5;               // par bloc de dénivelé
const APPROACH_S = 3;              // se placer, entrer dans le tronc
const MATE_RADIUS = 4;             // un coéquipier au pied de l'arbre : on le lui laisse
const MATE_PENALTY_S = 20;
const LOW_BRANCH = 1;              // un pied au plus 1 bloc au-dessus du sol reste atteignable
const SCAN_COUNT = 256;
const MAX_WALK_MS = 60000;
const NEARER = 4;                  // rapproché d'au moins 4 blocs : l'arbre n'est pas inatteignable, le trajet est à finir

/** PUR — temps accordé au trajet : la vitesse observée, plus de quoi chercher le chemin et grimper. */
function walkBudgetMs(dist, dy = 0) { return Math.min(MAX_WALK_MS, 10000 + (dist / 1.2) * 1000 + Math.abs(dy) * CLIMB_S * 1000); }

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

/** PUR — secondes par bûche : trajet (distance + dénivelé) + coupe, rapportés au nombre de bûches utiles. */
function trunkCost(t, { pos, want = 1, mates = [] } = {}) {
  const d = Math.hypot(t.x + 0.5 - pos.x, t.z + 0.5 - pos.z);
  const climb = Math.abs(t.y - pos.y);
  let s = d / WALK_BPS + climb * CLIMB_S + APPROACH_S;
  for (const m of mates || []) {
    if (!m) continue;
    const md = Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z);
    if (md <= MATE_RADIUS && md < d) { s += MATE_PENALTY_S; break; }
  }
  const useful = Math.max(1, Math.min(t.n, Math.max(1, want)));
  return s / useful + HAND_LOG_S;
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
/**
 * CHACUN SON ARBRE (23/12, rdvp1 : trois bots sur le même tronc, 5, 0 et 0 bûches — `pickSpread` ne voit que les
 * coéquipiers à ≤ 10 blocs, et le premier était déjà parti). Le moins cher que personne ne tient, réservé dans les
 * claims d'équipe. Tous pris : le meilleur quand même, sans attendre. → { tree, key|null }
 */
function claimTree(claims, trunks, ctx, self) {
  if (!claims || typeof claims.tryClaim !== 'function') return { tree: pickSpread(trunks, ctx, self), key: null };
  const order = rankTrunks(trunks, ctx);
  for (const t of order) {
    const c = typeof claims.peek === 'function' ? claims.peek(treeKey(t)) : null;
    if (c && c.by !== self) continue;                          // lecture seule : pas un verrou par arbre pris
    if (claims.tryClaim(treeKey(t))) return { tree: t, key: treeKey(t) };
  }
  return { tree: order[0] || null, key: null };
}

function _logCount(bot) {
  try { return bot.inventory.items().reduce((s, i) => s + (i && /_log$/.test(i.name) ? i.count : 0), 0); } catch (e) { return 0; }
}
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Une bûche qui traîne au sol près du pied (item lâché), ou null. */
function _droppedLog(bot, base) {
  try {
    for (const e of Object.values(bot.entities || {})) {
      if (!e || e.name !== 'item' || !e.position || e.isValid === false) continue;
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
 * opts = { ids, want, maxDistance, isDead(pos), goto(bot, goal, ms, abortIf), danger(), defend(), claims }.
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
  const pick = claimTree(opts.claims, left0, { pos: { x: p0.x, y: p0.y, z: p0.z }, want, mates }, bot.username);
  const tree = pick.tree;
  held.key = pick.key;
  if (!tree) return { ok: false, reason: 'no_tree' };

  const t0 = Date.now();
  const before = _logCount(bot);
  const dist = Math.hypot(tree.x + 0.5 - p0.x, tree.z + 0.5 - p0.z);
  if (dist > 2.5 || Math.abs(tree.y - p0.y) > 2) {
    try { await goto(bot, new goals.GoalNear(tree.x, tree.y, tree.z, 2), walkBudgetMs(dist, tree.y - p0.y), stop); }
    catch (e) {
      if (cancelled()) return { ok: false, reason: 'cancelled', tree };
      if (inDanger()) return { ok: false, reason: 'danger', tree };
      swallow('fell:walk', e);
      const p1 = bot.entity.position;
      const left = Math.hypot(tree.x + 0.5 - p1.x, tree.z + 0.5 - p1.z);
      const reason = dist - left >= NEARER ? 'closer' : (/goal was changed/i.test(String((e && e.message) || e)) ? 'interrupted' : 'unreachable');
      return { ok: false, reason, tree, dist: Math.round(dist), left: Math.round(left), dy: Math.round(tree.y - p1.y), walk_ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 60) };
    }
  }
  const walkMs = Date.now() - t0;

  let dug = 0;
  const digAt = async (i) => {
    const b = at3(tree.x, tree.y + i, tree.z);
    if (!b || !ids.includes(b.type !== undefined ? b.type : -1)) return 'gone';
    if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(b)) return 'far';
    if (typeof bot.canSeeBlock === 'function' && !bot.canSeeBlock(b)) return 'hidden';   // pas de coupe à travers le feuillage
    const tool = bestToolFor(bot, b);
    if (tool && (!bot.heldItem || bot.heldItem.name !== tool.name)) { try { await bot.equip(tool, 'hand'); } catch (e) { swallow('fell:equip', e); } }
    try { await bot.dig(b, true); dug++; return 'dug'; }
    catch (e) { swallow('fell:dig', e); return 'failed'; }
  };
  const left = () => { for (let i = 0; i < tree.n; i++) { const b = at3(tree.x, tree.y + i, tree.z); if (b && ids.includes(b.type)) return true; } return false; };
  let inside = false;
  for (let pass = 0; pass < 3 && left(); pass++) {
    for (let i = 0; i < tree.n; i++) {
      if (stop()) break;
      if (typeof defend === 'function') await defend();
      await digAt(i);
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
    for (let k = 0; k < 3 && !stop(); k++) {
      const e = _droppedLog(bot, tree);
      if (!e) break;
      try { await goto(bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 0), 4000, stop); } catch (err) { swallow('fell:pickup', err); break; }
      await sleep(250);
    }
  }
  const got = Math.max(0, _logCount(bot) - before);
  const res = { got, dug, tree, n: tree.n, dist: Math.round(dist), walk_ms: walkMs, took_ms: Date.now() - t0 };
  if (cancelled()) return Object.assign(res, { ok: got > 0, reason: 'cancelled' });
  if (inDanger()) return Object.assign(res, { ok: got > 0, reason: 'danger' });
  if (dug === 0 && got === 0) return Object.assign(res, { ok: false, reason: 'no_dig' });
  return Object.assign(res, { ok: true });
}

module.exports = { walkBudgetMs, trunksOf, trunkCost, pickTrunk, pickSpread, claimTree, treeKey, fellNearestTree, TRUNK_REACH, MATE_PENALTY_S };
