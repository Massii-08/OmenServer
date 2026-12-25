'use strict';
// REPRENDRE SA TABLE / SON FOUR COMME UN JOUEUR (23/12) : outil en main, 1-3 s de casse, ramassage, et on part.
// collectBlock marchait jusqu'à la case EXACTE de l'objet (souvent une niche d'un bloc de haut, injoignable) et
// attendait 20-25 s alors que la table était déjà en poche. Ici on s'arrête dès que la poche a reçu le bloc, et
// chaque étape est bornée : une table neuve coûte 4 planches, pas une demi-minute.
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { bestToolFor } = require('../tools');
const { swallow } = require('../swallow');

const WALK_MS = 8000;        // rejoindre le bloc
const PICKUP_MS = 1200;      // l'objet arrive souvent tout seul
const FETCH_MS = 3500;       // sinon, aller le chercher
const REACH = 4.5;
const WALK_MAX = 12;         // au-delà, une neuve coûte moins
const SLOW_MS = 8000;        // une casse plus longue aussi : sous l'eau et sans appui, une table demande 47 s

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function pocketCount(bot, name) {
  return ((bot.inventory && bot.inventory.items()) || []).reduce((s, i) => s + (i.name === name ? (i.count || 1) : 0), 0);
}

/** Attend `ok()` au plus `ms`. */
async function until(ok, ms, stop) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 >= ms || stop()) return false;
    await wait(50);
  }
  return true;
}

/** Marche vers `goal`, coupée dès que `ok()` ou à l'échéance. Ne coupe que SON but, jamais celui d'un autre. */
async function walk(bot, goal, ms, ok, stop) {
  let over = false;
  Promise.resolve().then(() => bot.pathfinder.goto(goal)).catch((e) => swallow('reclaim:walk', e)).then(() => { over = true; });
  await until(() => over || ok(), ms, stop);
  if (!over && (bot.pathfinder.goal === undefined || bot.pathfinder.goal === goal)) bot.pathfinder.setGoal(null);
}

/** Casse `block`, bornée au temps de casse prévu + 1,5 s. */
async function breakBlock(bot, block) {
  let ms = 4000;
  try { if (typeof bot.digTime === 'function') ms = Math.min(20000, bot.digTime(block)); } catch (e) { swallow('reclaim:digtime', e); }
  let timer = null;
  const late = new Promise((r, reject) => { timer = setTimeout(() => reject(new Error('dig_timeout')), ms + 1500); });
  try { await Promise.race([bot.dig(block, true), late]); }
  catch (e) {
    if (e && e.message === 'dig_timeout' && typeof bot.stopDigging === 'function') bot.stopDigging();
    throw e;
  } finally { clearTimeout(timer); }
}

/** L'objet tombé le plus proche de la case cassée (≤ 4 blocs), du bon type quand mineflayer sait le lire. */
function dropNear(bot, at, name) {
  let best = null, bestD = 4;
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e.name !== 'item' || !e.position) continue;
    let it = null;
    try { it = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : null; } catch (err) { it = null; }
    if (it && it.name !== name) continue;
    const d = Math.hypot(e.position.x - at.x - 0.5, e.position.y - at.y, e.position.z - at.z - 0.5);
    if (d <= bestD) { best = e; bestD = d; }
  }
  return best;
}

/**
 * @param pos  {x,y,z} quelconque (un four en mémoire est un objet nu, pas un Vec3)
 * @param opts À LA CHAÎNE (plusieurs fours) : `noWait` casse et rend la main ; le dernier attend tout, `had` = la poche avant le
 *             premier, `due` = combien d'objets en tout. Attendre chaque objet coûtait une demi-seconde par four.
 * @returns {ok:true, got:boolean} — got=false : le bloc n'est plus là, rien à reprendre
 *        | {ok:false, reason:'far'|'unreachable'|'slow'|'dig_failed'|'not_picked'|'cancelled', err?}
 */
async function reclaimPlaced(bot, pos, name, opts = {}) {
  const stop = () => !!(opts.token && opts.token.cancelled);
  const at = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
  const read = () => { const b = bot.blockAt(at); return b && b.name === name ? b : null; };
  const due = opts.due || 1;
  const goal = (opts.had != null ? opts.had : pocketCount(bot, name)) + due;
  const got = () => pocketCount(bot, name) >= goal;
  const eyes = () => Math.hypot(bot.entity.position.x - at.x - 0.5, bot.entity.position.y + 1.6 - at.y - 0.5, bot.entity.position.z - at.z - 0.5);
  if (!read()) return { ok: true, got: false };
  if (eyes() > WALK_MAX) return { ok: false, reason: 'far' };
  if (eyes() > REACH) {
    await walk(bot, new goals.GoalNear(at.x, at.y, at.z, 2), opts.walkMs || WALK_MS, () => eyes() <= REACH - 0.5, stop);
    if (stop()) return { ok: false, reason: 'cancelled' };
    if (eyes() > REACH) return { ok: false, reason: 'unreachable' };
  } else if (bot.pathfinder && !bot.targetDigBlock) bot.pathfinder.setGoal(null);
  // Un minerai en train d'être cassé par un timer : bot.dig l'annulerait, et lui le nôtre.
  await until(() => !bot.targetDigBlock, 1500, stop);
  let err = null;
  for (let i = 0; i < 2 && read(); i++) {
    if (stop()) return { ok: false, reason: 'cancelled' };
    try {
      const tool = bestToolFor(bot, read());       // relu à chaque essai : un four cassé sans pioche ne rend rien
      if (tool) await bot.equip(tool, 'hand');
      // En plein saut la casse est cinq fois plus lente : on touche terre d'abord. Dans l'eau elle le reste, et le bot coule pendant
      // qu'il tape (site8/NethBot2, 25/12 : 21 s sous l'eau pour sa table, 12 → 4 PV).
      const quick = () => !read() || typeof bot.digTime !== 'function' || bot.digTime(read()) <= SLOW_MS;
      if (!await until(quick, 1000, stop)) return { ok: false, reason: stop() ? 'cancelled' : 'slow' };
      await breakBlock(bot, read());
    } catch (e) { err = e; swallow('reclaim:dig', e); await wait(150); }
  }
  if (read()) return { ok: false, reason: 'dig_failed', err: err ? String(err.message || err).slice(0, 80) : undefined };
  if (opts.noWait) return { ok: true, got: got() };
  if (await until(got, opts.pickupMs || PICKUP_MS, stop)) return { ok: true, got: true };
  for (let k = 0, range = 1; k < 2 * due; k++) {
    const e = !stop() && dropNear(bot, at, name);
    if (!e) break;
    const n0 = pocketCount(bot, name);
    const more = () => pocketCount(bot, name) > n0;
    const p = e.position.floored();
    await walk(bot, new goals.GoalNear(p.x, p.y, p.z, range), (opts.fetchMs || FETCH_MS) / 2, more, stop);
    if (await until(got, 400, stop)) return { ok: true, got: true };
    if (!more() && range === 0) break;
    range = more() ? 1 : 0;
  }
  if (got()) return { ok: true, got: true };
  return { ok: false, reason: stop() ? 'cancelled' : 'not_picked' };
}

module.exports = { reclaimPlaced, WALK_MAX };
