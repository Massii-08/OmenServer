'use strict';
// FONDRE EN MINANT (Massii 21/10 : « fais qu'ils fassent comme les joueurs normaux »).
//
// Un joueur au fond de sa mine pose son four, y met son fer et son charbon, et CONTINUE de miner ; il
// repasse prendre ses lingots. Le bot, lui, fondait debout devant le four (smelt : poll ≤ 3 min, 10 s par
// minerai, `_stillBusy`), ou pas du tout tant que le branch-mine tournait (le timer de fonte
// opportuniste attend que le bot ne creuse plus). Ici la décision PURE d'un « travail de four » laissé
// derrière soi ; le câblage vit dans index.js (hook de survie du branch-mine).

const SMELT_JOB_MIN_RAW = 8;              // on lance un four dès 8 minerais (Massii : « dès qu'il y en a 8+ »)
const SMELT_JOB_MAX = 64;                 // une pile
const SMELT_ITEM_MS = 10000;              // 10 s par objet dans un four vanilla
const SMELT_JOB_MARGIN_MS = 3000;
const SMELT_JOB_COLLECT_DIST = 48;        // au-delà, on attend d'être revenu (fin de branche, fin du but)
const SMELT_JOB_ABANDON_DIST = 96;        // ≈ la distance de simulation : plus loin le four ne cuit plus
// 22/10 (NethBot1/3, chrono armure de fer) : 44 + 13 minerais de fer laissés dans des fours de mine —
// « oubliés » au bout de 20 min, à 96 blocs, ou par une relance du process. Le contenu d'un four ne
// disparaît pas : on ne l'oublie qu'au bout de 2 h, et loin on ATTEND (cf. furnaceCollectRoute).
const SMELT_JOB_ABANDON_MS = 2 * 3600 * 1000;
const FURNACE_RETRY_MS = 3 * 60 * 1000;   // après une ouverture ratée : on ne re-tente pas avant 3 min
const FURNACE_WORK_NEAR = 16;             // le chantier `work` est « au four » s'il est à ≤ 16 blocs (XZ)

/** PUR — unités de fonte d'un combustible (vanilla : charbon 8, planche 1,5, bûche 1,5). */
function fuelValue(name) {
  if (name === 'coal' || name === 'charcoal') return 8;
  if (typeof name === 'string' && (name.endsWith('_planks') || name.endsWith('_log'))) return 1.5;
  return 0;
}

/**
 * PUR — quel combustible charger pour fondre `count` objets ? Charbon d'abord (le bois sert aux outils),
 * puis planches, puis bûches. items = [{name,count}]. → { loads: [{name, qty}], units, smeltable }.
 * `smeltable` = ce que le combustible chargé permet réellement de fondre (≤ count).
 */
function fuelLoadPlan(items, count) {
  const want = Math.max(0, Math.floor(Number(count) || 0));
  const totals = {};
  for (const it of items || []) {
    if (!it || !it.name || !(fuelValue(it.name) > 0)) continue;
    totals[it.name] = (totals[it.name] || 0) + (it.count || 0);
  }
  const rank = (n) => (n === 'coal' ? 0 : n === 'charcoal' ? 1 : n.endsWith('_planks') ? 2 : 3);
  // Un four n'a qu'UN emplacement de combustible : une seule sorte par chargement — celle qui fond le
  // plus (jusqu'à `want`), à égalité le charbon avant le bois.
  let best = null;
  for (const n of Object.keys(totals)) {
    const v = fuelValue(n);
    const qty = Math.min(totals[n], Math.ceil(want / v));
    const cover = Math.min(want, Math.floor(qty * v));
    if (qty <= 0) continue;
    if (!best || cover > best.cover || (cover === best.cover && rank(n) < rank(best.name))) best = { name: n, qty, cover, units: qty * v };
  }
  const loads = best ? [{ name: best.name, qty: best.qty }] : [];
  const units = best ? best.units : 0;
  return { loads, units, smeltable: Math.min(want, Math.floor(units)) };
}

/**
 * PUR — quoi faire du four de mine ?
 * sig = { job: {pos, count, at, readyAt} | null, raw, hasFurnace, items, now, dist (au four, null = ?),
 *         minRaw (défaut 8 ; le besoin de la prochaine pièce d'armure quand il est plus petit) }
 * → { act: 'start', count } | { act: 'collect' } | { act: 'abandon', why } | { act: 'wait' } | { act: null }
 */
function furnaceJobPlan(sig = {}) {
  const s = sig || {};
  const now = Number(s.now) || 0;
  const min = Number(s.minRaw) > 0 ? Number(s.minRaw) : SMELT_JOB_MIN_RAW;
  if (s.job) {
    const d = Number(s.dist);
    if (now - (Number(s.job.at) || 0) > SMELT_JOB_ABANDON_MS) return { act: 'abandon', why: 'old' };
    // Loin : le fer ATTEND dans le four (on y repassera, cf. furnaceCollectRoute). On ne l'abandonne
    // que si l'on peut relancer un four ICI (sinon on perdrait le vieux sans rien gagner).
    if (s.dist != null && Number.isFinite(d) && d > SMELT_JOB_ABANDON_DIST) {
      const raw = Math.max(0, Number(s.raw) || 0);
      const fuel = raw >= min && s.hasFurnace ? fuelPrepPlan(s.items, Math.min(raw, SMELT_JOB_MAX)) : null;
      if (fuel && fuel.smeltable >= min) return { act: 'abandon', why: 'far' };
      return { act: 'wait' };
    }
    if (now < (Number(s.job.readyAt) || 0)) return { act: 'wait' };
    if (s.dist != null && Number.isFinite(d) && d <= SMELT_JOB_COLLECT_DIST) return { act: 'collect' };
    return { act: 'wait' };
  }
  const raw = Math.max(0, Number(s.raw) || 0);
  if (raw < min || !s.hasFurnace) return { act: null };
  const fuel = fuelPrepPlan(s.items, Math.min(raw, SMELT_JOB_MAX));
  if (fuel.smeltable < min) return { act: null };
  return { act: 'start', count: fuel.smeltable };
}

/** PUR — instant où un four lancé à `now` avec `count` objets a fini. */
function jobReadyAt(now, count) {
  return (Number(now) || 0) + Math.max(0, Number(count) || 0) * SMELT_ITEM_MS + SMELT_JOB_MARGIN_MS;
}

/**
 * PUR — relit le four de mine du mémo de base (relance du process : le four et son fer restent au fond).
 * → job valide ou null (mémo absent, abîmé, périmé, ou daté du futur = mémo d'un autre monde).
 */
function furnaceJobRestore(memo, now) {
  const j = memo && memo.furnaceJob;
  if (!j || typeof j !== 'object' || !j.pos) return null;
  const { x, y, z } = j.pos;
  if (![x, y, z].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const at = Number(j.at);
  const t = Number(now) || 0;
  if (!Number.isFinite(at) || at > t || t - at > SMELT_JOB_ABANDON_MS) return null;
  return j;
}

/**
 * PUR — comment aller ramasser le four de mine ?
 * sig = { dist (3D, null = ?), dy (bot.y - four.y), workDist (chantier `work` ↔ four, XZ ; null = pas de
 * chantier), inWater } → 'here' | 'walk' | 'warp_work' | 'later'.
 * Vécu 22/10 (NethBot1) : four 40 blocs SOUS la surface, bot remonté au /home safe → 40 s de pathfinder
 * vers le four à chaque but, 8 ouvertures ratées, fonte d'armure bloquée 14 min. Le chantier `work`
 * était posé à côté du four : un /home work et on y est.
 */
function furnaceCollectRoute(sig = {}) {
  const s = sig || {};
  const d = Number(s.dist);
  if (s.dist == null || !Number.isFinite(d)) return 'walk';
  if (d <= 3.5) return 'here';
  const dy = Number(s.dy) || 0;            // signé : > 0 = le bot est AU-DESSUS du four (remonté en surface)
  const w = Number(s.workDist);
  const workAtFurnace = s.workDist != null && Number.isFinite(w) && w <= FURNACE_WORK_NEAR && !s.inWater;
  if (workAtFurnace && (d > 24 || dy > 8)) return 'warp_work';
  if (d <= SMELT_JOB_COLLECT_DIST) return 'walk';
  return 'later';
}

// ─── AU BOIS COMME AU CHARBON (22/12, le propriétaire : « ils peuvent aussi utiliser le bois dans les fours ») ──
const PLANKS_PER_LOG = 4;                 // 1 bûche brute = 1,5 fonte ; ses 4 planches = 6
const TORCH_COAL_KEEP = 2;                // 2 charbons = 8 torches, gardés SI le bois peut faire la fonte
const TORCH_ENOUGH = 8;

/** PUR — total par nom d'une poche [{name,count}]. */
function _totals(items) {
  const t = {};
  for (const it of items || []) if (it && it.name) t[it.name] = (t[it.name] || 0) + (it.count || 0);
  return t;
}

/** PUR — planches à ne pas brûler : 4 s'il n'y a pas de table en poche, 2 s'il manque des bâtons. */
function woodReserve(items) {
  const t = _totals(items);
  return ((t.crafting_table || 0) > 0 ? 0 : 4) + ((t.stick || 0) >= 2 ? 0 : 2);
}

/**
 * PUR — combustible d'un four qu'on LAISSE (un seul emplacement : une seule sorte par chargement), bûches
 * converties en planches de la même essence si besoin. Charbon d'abord ; deux charbons restent pour les
 * torches quand le bois couvre toute la fonte.
 * → { convert: {from, to, logs} | null, load: {name, qty} | null, smeltable }
 */
function fuelPrepPlan(items, count) {
  const want = Math.max(0, Math.floor(Number(count) || 0));
  const none = { convert: null, load: null, smeltable: 0 };
  if (want < 1) return none;
  const t = _totals(items);
  const cover = (n, v) => Math.min(want, Math.floor(n * v));
  let coal = null;
  for (const n of ['coal', 'charcoal']) {
    const qty = Math.min(t[n] || 0, Math.ceil(want / 8));
    if (qty > 0 && (!coal || cover(qty, 8) > coal.smeltable)) {
      coal = { convert: null, load: { name: n, qty }, smeltable: cover(qty, 8) };
    }
  }
  let wood = null;
  const reserve = woodReserve(items);
  const species = new Set();
  for (const n of Object.keys(t)) {
    if (n.endsWith('_planks')) species.add(n.slice(0, -7));
    else if (n.endsWith('_log') && !n.startsWith('stripped_')) species.add(n.slice(0, -4));
  }
  const allPlanks = [...species].reduce((s, w) => s + (t[w + '_planks'] || 0) + (t[w + '_log'] || 0) * PLANKS_PER_LOG, 0);
  for (const w of species) {
    const planks = t[w + '_planks'] || 0;
    const logs = t[w + '_log'] || 0;
    const usable = Math.min(planks + logs * PLANKS_PER_LOG, allPlanks - reserve, 64);
    const qty = Math.min(usable, Math.ceil(want / 1.5));
    if (qty < 1) continue;
    const missing = Math.max(0, qty - planks);
    const c = { convert: missing > 0 ? { from: w + '_log', to: w + '_planks', logs: Math.ceil(missing / PLANKS_PER_LOG) } : null,
      load: { name: w + '_planks', qty }, smeltable: cover(qty, 1.5) };
    if (!wood || c.smeltable > wood.smeltable || (c.smeltable === wood.smeltable && wood.convert && !c.convert)) wood = c;
  }
  if (coal && coal.smeltable >= want) {
    const left = (t.coal || 0) + (t.charcoal || 0) - coal.load.qty;
    const keep = (t.torch || 0) >= TORCH_ENOUGH ? 0 : TORCH_COAL_KEEP;
    return (left < keep && wood && wood.smeltable >= want) ? wood : coal;
  }
  if (wood && (!coal || wood.smeltable > coal.smeltable)) return wood;
  if (coal) return coal;
  // Bûches écorcées : aucune recette de planches (cf. planks.logBase), elles brûlent telles quelles.
  const raw = fuelLoadPlan((items || []).filter((i) => i && /^stripped_.*_log$/.test(i.name || '')), want);
  return raw.loads.length ? { convert: null, load: raw.loads[0], smeltable: raw.smeltable } : none;
}

// ─── LE FOUR CUIT PENDANT QUE JE TRAVAILLE (22/12) ───────────────────────────────────────────────
const SMELT_BATCH = 12;                   // bottes + casque, puis jambières, puis plastron : la protection tôt
const NEAR_WORK_DIST = 24;                // travail d'appoint autour du four

/**
 * PUR — que faire du fer en poche pour la prochaine pièce ? nextCost = coût de la pièce la moins chère qui
 * manque (null = rien à forger), ironKeep = fer réservé à un quota. → {act:'craft'|'smelt', need} | null
 */
function forgePlan({ ingots = 0, raw = 0, nextCost = null, ironKeep = 0 } = {}) {
  if (!(nextCost > 0) || ingots + raw - ironKeep < nextCost) return null;
  if (ingots >= nextCost) return { act: 'craft', need: 0 };
  return { act: 'smelt', need: nextCost - ingots };
}

/** PUR — taille de la fournée : au moins `need`, au plus le besoin total et SMELT_BATCH. */
function smeltBatch({ need = 0, raw = 0, total = 0 } = {}) {
  return Math.min(raw, Math.max(need, Math.min(total, SMELT_BATCH)));
}

/**
 * PUR — un but peut-il démarrer en laissant le four tel quel ? (sinon : attendre en travaillant à côté,
 * puis ramasser). `local` = la ressource du but est visible à côté du four.
 */
function furnaceStay({ job, now, near, skill, local = false } = {}) {
  if (!job) return true;
  const mining = skill === 'branchMine' || skill === 'descendDiagonal' || skill === 'caveIron' || skill === 'gather';
  if (!near) return mining;                                   // four loin : règle d'avant (il attend)
  if ((Number(now) || 0) >= (Number(job.readyAt) || 0)) return false;   // cuit et proche : on ramasse d'abord
  if (job.pos && job.pos.y <= 30) return mining;              // fondre en minant
  return skill === 'craft' || skill === 'craftPlanks' || (skill === 'gather' && !!local);
}

/**
 * PUR — quoi faire autour du four pendant la cuisson ? seen = {iron, coal, wood, stone} visibles à portée ;
 * coal / wood (équiv. planches) / cobble = poche ; tried = sortes déjà faites pendant cette cuisson.
 */
function nearWorkPick({ seen = {}, hasPick = false, ironWanted = false, coal = 0, wood = 0, cobble = 0, tried = [], outside = true } = {}) {
  if (!outside) return null;
  const ok = (k) => !!seen[k] && !tried.includes(k);
  if (hasPick && ironWanted && ok('iron')) return { kind: 'iron', count: 4 };
  if (hasPick && coal < 16 && ok('coal')) return { kind: 'coal', count: 4 };
  if (wood < 24 && ok('wood')) return { kind: 'wood', count: 3 };
  if (hasPick && cobble < 32 && ok('stone')) return { kind: 'stone', count: 12 };
  return null;
}

/** PUR — combustible visible le plus proche (distances, null = pas en vue) : 'coal' | 'wood' | null. */
function nearestFuel({ coal = null, wood = null, hasPick = false } = {}) {
  const c = hasPick && coal != null ? coal : Infinity;
  const w = wood != null ? wood : Infinity;
  if (c === Infinity && w === Infinity) return null;
  return c <= w ? 'coal' : 'wood';
}

module.exports = {
  woodReserve, fuelPrepPlan, forgePlan, smeltBatch, furnaceStay, nearWorkPick, nearestFuel, SMELT_BATCH, NEAR_WORK_DIST, PLANKS_PER_LOG,
  FURNACE_RETRY_MS, FURNACE_WORK_NEAR, furnaceJobRestore, furnaceCollectRoute,
  SMELT_JOB_MIN_RAW, SMELT_JOB_MAX, SMELT_ITEM_MS, SMELT_JOB_COLLECT_DIST, SMELT_JOB_ABANDON_DIST, SMELT_JOB_ABANDON_MS,
  fuelValue, fuelLoadPlan, furnaceJobPlan, jobReadyAt,
};
