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
const { MINE_S, ironOf } = require('./ironWorth');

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
 * PUR — au moment de charger, fenêtre ouverte : ce que la poche a vraiment. Le combustible prévu s'il est là, sinon un autre dans le
 * même four (dixs1/NethBot2, 23/12 : les bûches étaient devenues des planches, four repris, 42 s). → { load, count } | null
 */
function fuelAtLoad(items, { item = 'raw_iron', load = null, count = 0 } = {}) {
  const have = (n) => (items || []).reduce((s, i) => s + (i && i.name === n ? i.count || 0 : 0), 0);
  const want = Math.min(Math.max(0, Math.floor(Number(count) || 0)), have(item));
  if (want < 1) return null;
  if (load && have(load.name) >= load.qty) return { load, count: want };
  const p = fuelLoadPlan(items, want);
  return p.loads.length && p.smeltable >= 1 ? { load: p.loads[0], count: p.smeltable } : null;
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
    // Loin : le fer ATTEND dans le four (on y repassera, cf. furnaceCollectRoute). On n'en change que si l'on
    // peut relancer un four ICI ; l'ancien passe alors dans la liste des fours en attente (furnaceParkAdd).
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
  if (!Array.isArray(j.extra)) return j;
  const extra = j.extra.filter((u) => u && u.pos && [u.pos.x, u.pos.y, u.pos.z].every((v) => typeof v === 'number' && Number.isFinite(v)));
  return furnaceJobOf(j, furnaceUnits(Object.assign({}, j, { extra })));
}

/**
 * PUR — comment aller ramasser le four de mine ?
 * sig = { dist (3D, null = ?), dy (bot.y - four.y), workDist (chantier `work` ↔ four, XZ ; null = pas de
 * chantier), workDy (chantier.y - four.y, null = ?), inWater, trip ('walk' | 'warp_work' : un trajet déjà jugé
 * rentable par furnaceTripPlan), home (homeHelps : la maison est devant lui, plus vite que la marche) } → 'here' | 'walk' | 'warp_work' | 'later'.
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
  const workAtFurnace = s.workDist != null && Number.isFinite(w) && w <= FURNACE_WORK_NEAR && !s.inWater
    && !(s.workDy != null && Math.abs(Number(s.workDy)) > FURNACE_WORK_NEAR);   // même XZ mais 40 blocs plus haut : inutile
  if (workAtFurnace && (d > 24 || dy > 8 || dy < -12 || s.home)) return 'warp_work';   // bien dessous aussi : un puits ne se remonte pas à pied
  if (d <= SMELT_JOB_COLLECT_DIST) return 'walk';
  if (s.trip === 'warp_work' && !s.inWater) return 'warp_work';
  return s.trip === 'walk' ? 'walk' : 'later';
}

// ─── NE PLUS LAISSER DE FER DANS UN FOUR (23/12 : 77 fers abandonnés, 14 fours « disparus » sur 15 parties) ───
const IRON_MINE_MS = 20000;               // miner un fer de remplacement coûte environ 20 s
const TRIP_MIN_IRON = 4;                  // la pièce la moins chère (des bottes)
const TRIP_MAX_DIST = 240;                // au-delà, le trajet à pied est trop incertain pour être estimé
const PARKED_MAX = 4;
const LEAVE_NEAR = 32;                    // plus loin que ça, on est déjà parti
const LEAVE_WAIT_MS = 45000;

/**
 * PUR — aller rechercher un four loin d'ici vaut-il le trajet ? On compare l'aller-retour au temps de reminer le
 * même fer. sig = { count (fer dedans), need (fer qui manque encore), dist, dy, workDist, workDy, inWater }
 * → { via: 'walk' | 'warp_work', ms, worth } | null
 */
function furnaceTripPlan(sig = {}) {
  const s = sig || {};
  const iron = Math.min(Number(s.count) || 0, Number(s.need) || 0);
  if (iron < TRIP_MIN_IRON || s.dist == null || !Number.isFinite(Number(s.dist))) return null;
  const worth = iron * IRON_MINE_MS;
  const opts = [];
  const d = Number(s.dist);
  // À pied : 3 blocs/s à plat, et 1,5 s par bloc de dénivelé (escalier creusé), aller et retour.
  if (d <= TRIP_MAX_DIST) opts.push({ via: 'walk', ms: Math.round(2 * (d / 3 + Math.abs(Number(s.dy) || 0) * 1.5) * 1000), worth });
  // Par /home work : le trajet restant se fait dans la roche, et l'on est déjà rendu au chantier.
  if (s.workDist != null && Number.isFinite(Number(s.workDist)) && !s.inWater) {
    opts.push({ via: 'warp_work', ms: Math.round(8000 + (Number(s.workDist) + Math.abs(Number(s.workDy) || 0)) * 1500), worth });
  }
  opts.sort((a, b) => a.ms - b.ms);
  return opts.length && opts[0].ms < worth ? opts[0] : null;
}

const _samePos = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;

/** PUR — range un four dans la liste des fours en attente (sans doublon, les plus garnis d'abord, bornée). */
function furnaceParkAdd(list, job) {
  const out = (list || []).filter((j) => j && !_samePos(j.pos, job && job.pos));
  if (job && job.pos) out.push(job);
  return out.sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, PARKED_MAX);
}

/** PUR — relit la liste du mémo : chaque four passe les mêmes contrôles que le four courant. */
function furnaceParkRestore(memo, now) {
  const l = memo && memo.parkedFurnaces;
  return Array.isArray(l) ? l.filter((j) => furnaceJobRestore({ furnaceJob: j }, now)).slice(0, PARKED_MAX) : [];
}

/**
 * PUR — avant de quitter le secteur : { job, now, dist, threatDist, hp, hurry }
 * → 'go' (rien à faire, loin, ou en danger : le four reste en mémoire) | 'wait' (presque cuit) | 'take' (cuit, ou
 * trop long : on reprend lingots ET fer cru). `hurry` : ne jamais attendre la cuisson. `back` : je reviens ici tout de
 * suite après, ce qui cuit reste à cuire (rentrer trois fours allumés prenait 7 à 13 s, puis il fallait tout reposer).
 */
function furnaceLeavePlan({ job, now, dist, threatDist = null, hp = 20, hurry = false, back = false } = {}) {
  if (!job || dist == null || dist > LEAVE_NEAR) return 'go';
  if ((threatDist != null && threatDist <= 10) || hp <= 8) return 'go';
  const left = (Number(job.readyAt) || 0) - (Number(now) || 0);
  if (back && left > 0) return 'go';
  return left > 0 && left <= LEAVE_WAIT_MS && !hurry ? 'wait' : 'take';
}

/**
 * Le pathfinder ne traverse plus NOS fours pleins : la lib n'interdit de casser que les coffres, et un trajet
 * « travail à côté du four » passait au travers. `isOurs(pos)` est relu à chaque bloc. → true si posé.
 */
function guardFurnaces(moves, isOurs) {
  if (!moves || !Array.isArray(moves.exclusionAreasBreak)) return false;
  moves.exclusionAreasBreak.push((b) => (b && b.position && isOurs(b.position) ? 100 : 0));
  return true;
}

/**
 * Idem pour les coups de pioche directs (enveloppe `bot.dig`, une fois) : `unjam` cassait « le bloc devant » le bot, donc le four
 * devant lequel il attend (escp1/NethBot3, 5,8 s après le chargement), et la galerie celui posé dans un trou de filon.
 * La reprise passe : elle sort d'abord le four du job.
 */
function guardFurnaceDig(bot, isOurs) {
  if (!bot || typeof bot.dig !== 'function' || bot._mcaFurnaceDig) return false;
  bot._mcaFurnaceDig = true;
  const dig = bot.dig;
  bot.dig = function keepFurnace(block) {
    if (block && block.name === 'furnace' && block.position && isOurs(block.position)) return Promise.reject(new Error('my_furnace'));
    return dig.apply(this, arguments);
  };
  return true;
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
  // Bâtons en trop (23/12) : 0,5 fonte pièce, deux restent pour une pioche. Seulement s'ils font toute la fournée.
  if (want <= 32 && (t.stick || 0) - 2 >= want * 2) return { convert: null, load: { name: 'stick', qty: want * 2 }, smeltable: want };
  // Bûches écorcées : aucune recette de planches (cf. planks.logBase), elles brûlent telles quelles.
  const raw = fuelLoadPlan((items || []).filter((i) => i && /^stripped_.*_log$/.test(i.name || '')), want);
  return raw.loads.length ? { convert: null, load: raw.loads[0], smeltable: raw.smeltable } : none;
}

// ─── TOUT CE QUI BRÛLE (23/12, le propriétaire : bois, planches, bâtons, outils en bois en trop) ──────────────
const WOODEN_TOOL = /^wooden_(pickaxe|sword|axe|shovel|hoe)$/;

/**
 * PUR — ce qu'on ne brûle pas, par nom : 2 bâtons et de quoi refaire une table (woodReserve), l'outil en bois
 * qui est le seul de sa sorte. → { [nom]: quantité gardée }
 */
function fuelKeep(items) {
  const t = _totals(items);
  const keep = { stick: 2 };
  let left = woodReserve(items);
  const woods = Object.keys(t).filter((n) => n.endsWith('_planks')).sort((a, b) => t[b] - t[a])
    .concat(Object.keys(t).filter((n) => n.endsWith('_log')).sort((a, b) => t[b] - t[a]));
  for (const n of woods) {
    if (left <= 0) break;
    const per = n.endsWith('_log') ? PLANKS_PER_LOG : 1;
    keep[n] = Math.min(t[n], Math.ceil(left / per));
    left -= keep[n] * per;
  }
  for (const n of Object.keys(t)) {
    const m = WOODEN_TOOL.exec(n);
    if (!m || m[1] === 'hoe') continue;
    if (!Object.keys(t).some((o) => o !== n && o.endsWith('_' + m[1]))) keep[n] = 1;
  }
  return keep;
}

/** PUR — fontes possibles avec TOUT le combustible en trop (un four surveillé se recharge, sorte après sorte). */
function spareFuelUnits(items) {
  const t = _totals(items);
  const keep = fuelKeep(items);
  let u = 0;
  for (const n of Object.keys(t)) {
    const free = Math.max(0, t[n] - (keep[n] || 0));
    const v = n === 'stick' ? 0.5 : WOODEN_TOOL.test(n) ? 1 : n.endsWith('_log') && !n.startsWith('stripped_') ? PLANKS_PER_LOG * 1.5 : fuelValue(n);
    u += free * v;
  }
  return Math.floor(u);
}

/**
 * PUR — bûches à débiter avant une fonte SURVEILLÉE de `count` fers : ce que le four brûlera, réserve gardée (fuelKeep). Les planches de la première
 * paient souvent la table (24/12, carteE17/NethBot3 : une bûche débitée, un fer cuit sur les deux attendus). Une bûche brûlée entière ne compte pas :
 * elle vaut quatre fois plus débitée. → [{ name, logs }]
 */
function logsForSmelt(items, count, { ignoreCoal = false } = {}) {
  const t = _totals(items), cut = {};
  const isLog = (n) => n.endsWith('_log') && !n.startsWith('stripped_');
  const burns = () => {
    const keep = fuelKeep(Object.keys(t).map((name) => ({ name, count: t[name] })));
    return Object.keys(t).reduce((u, n) => u + (isLog(n) || (ignoreCoal && _isCoal(n)) ? 0
      : Math.max(0, t[n] - (keep[n] || 0)) * (n === 'stick' ? 0.5 : WOODEN_TOOL.test(n) ? 1 : fuelValue(n))), 0);
  };
  while (burns() < (Number(count) || 0)) {
    const log = Object.keys(t).filter((n) => isLog(n) && t[n] > 0).sort((a, b) => t[b] - t[a])[0];
    if (!log) break;
    const planks = log.replace(/_log$/, '_planks');
    t[log]--; t[planks] = (t[planks] || 0) + PLANKS_PER_LOG; cut[log] = (cut[log] || 0) + 1;
  }
  return Object.keys(cut).map((name) => ({ name, logs: cut[name] }));
}

/** PUR — charbons à laisser pour fondre `iron` fers : ce que le bois en trop ne fond pas, un charbon pour huit. */
function coalForIron(items, iron) {
  const wood = (items || []).filter((i) => i && !_isCoal(i.name));
  return Math.max(0, Math.ceil(((Number(iron) || 0) - spareFuelUnits(wood)) / 8));
}

// ─── PLUSIEURS FOURS CÔTE À CÔTE (23/12) ─────────────────────────────────────────────────────────
// Mesuré sur 9 parties : 105 lots et 10 471 s d'attente, 10 s par fer dans UN four (un lot de 8 : 89 s en médiane).
// Un joueur pose deux ou trois fours et répartit. Le job garde un four principal (`pos`, `count` = le TOTAL) et les
// autres dans `extra` ; tout ce qui ne connaît qu'un four continue de marcher.
const BATTERY_MAX = 5;                    // 24/12, douze parties : trois au plus, 8,2 fers et 36 s au dernier lot, 60 s debout par bot
const BATTERY_EASY = 3;                   // au-delà : jamais de pierre à casser avant d'allumer (latePlan, pendant que ça cuit), et chacun doit
const MORE_OVEN_MS = 5000;                // rapporter ça EN PLUS de ses gestes : une seconde de cuisson n'est attendue debout qu'une fois sur deux, un geste toujours
const BATTERY_MIN_IRON = 4;               // moins : les gestes d'un four de plus coûtent autant que la cuisson
const BATTERY_SPLIT_IRON = 3;             // mais au premier choix, trois fers se partagent : 8 fournées de 3 dans UN four, 32 à 49 s, contre 24 à 27 en 3 ou 4
const BATTERY_STONE_KEEP = 16;            // sous terre : la réserve anti-lave (cobble_lava : 12) et un peu de marge
const STONE_SPARE_Y = 58;                 // plus haut, sans lave à côté : de quoi poser un pied suffit
const STONE_SPARE_KEEP = 4;
const DIG_STONE_MS = 1000;                // une pierre par l'escalier, ramassée (146 escaliers : 1,1 s en médiane, 0,8 depuis les pas directs)
const DIG_START_MS = 3000;                // choisir la place, y aller, reprendre la table
const DIG_STONE_MAX = 28;                 // trois fours et la réserve du jour : plus, et le premier fer attendrait
const STONE_KEEP_MS = 30000;              // ce que vaut la réserve de pierres : elle se refait en minant (carteE18/NethBot1 : gardée, 14 fers dans UN four, 142 s)
const TORCH_COAL_MS = 10000;              // ce que valent les deux charbons des torches : pas 35 s de cuisson de plus
const FURNACE_STONE = 8;
const EMPTY_FURNACE_DIST = 12;            // un four vide (8 pierres) se reprend en passant, il ne vaut pas un trajet
const UNIT_GESTURE_MS = 2750;             // un four de plus, mesuré : poser et charger 0,55 s, vider 0,4, casser et ramasser 1,8
const FURNACE_CRAFT_MS = 3000;
const _isCoal = (n) => n === 'coal' || n === 'charcoal';

/** PUR — `count` objets répartis dans `n` fours : parts égales, la plus grosse d'abord, jamais de part vide. */
function batteryShares(count, n) {
  const c = Math.max(0, Math.floor(Number(count) || 0));
  const k = Math.max(1, Math.min(Math.floor(Number(n) || 1), c));
  return c ? Array.from({ length: k }, (_, i) => Math.floor(c / k) + (i < c % k ? 1 : 0)) : [];
}

/** PUR — combustible de chaque part, pris l'une après l'autre dans la poche. null = une part n'est pas couverte. */
function batteryFuel(items, shares) {
  const t = _totals(items);
  const loads = [];
  const convert = [];
  for (const count of shares) {
    const p = fuelPrepPlan(Object.keys(t).map((name) => ({ name, count: t[name] })), count);
    if (!p.load || p.smeltable < count) return null;
    if (p.convert) {
      t[p.convert.from] -= p.convert.logs;
      t[p.convert.to] = (t[p.convert.to] || 0) + p.convert.logs * PLANKS_PER_LOG;
      const same = convert.find((c) => c.from === p.convert.from);
      if (same) same.logs += p.convert.logs; else convert.push(Object.assign({}, p.convert));
    }
    t[p.load.name] -= p.load.qty;
    loads.push({ name: p.load.name, qty: p.load.qty, count });
  }
  return { loads, convert };
}

/** PUR — fours que la pierre en poche paie, une sorte de pierre par four, `keep` cobblestones gardées. */
function furnacesFromStone(items, keep = BATTERY_STONE_KEEP) {
  const t = _totals(items);
  const n = (k, k0) => Math.max(0, Math.floor(((t[k] || 0) - k0) / FURNACE_STONE));
  return n('cobblestone', keep) + n('cobbled_deepslate', 0) + n('blackstone', 0);
}

/** PUR — un four en poche, ou de quoi en tailler un ici (le premier passe avant la réserve de pierre). */
function furnaceAtHand(items, canCraft) {
  return (_totals(items).furnace || 0) > 0 || (!!canCraft && furnacesFromStone(items, 0) > 0);
}

/** PUR — les mêmes objets par paquets de trois (deux planches pile) : pas plus de bois en `n` fours que dans un seul. 9 en 2 : 6/3 au lieu de 5/4. */
function batteryThrees(count, n) {
  const packs = Math.floor(count / 3);
  const s = Array.from({ length: n }, (_, i) => 3 * (Math.floor(packs / n) + (i < packs % n ? 1 : 0)));
  s[n - 1] += count % 3;
  return s.filter((c) => c > 0).sort((a, b) => b - a);
}

/** PUR — pierres à casser pour tailler `n` fours de plus sans entamer la réserve. */
function stoneShort(items, n, keep) {
  const need = Math.max(0, n - furnacesFromStone(items, Infinity)) * FURNACE_STONE;
  return need ? Math.max(0, need + keep - (_totals(items).cobblestone || 0)) : 0;
}

/** PUR — le feu de ces fours : parts égales, sinon par paquets de trois ; sans toucher au charbon des torches si le reste suffit. */
function batteryLoads(items, want, n, coalKeep) {
  const spare = items.map((i) => Object.assign({}, i));
  for (let k = coalKeep, i = 0; i < spare.length; i++) if (_isCoal(spare[i].name)) { const q = Math.min(k, spare[i].count); spare[i].count -= q; k -= q; }
  const cuts = [batteryShares(want, n)].concat(n > 1 ? [batteryThrees(want, n)] : []).filter((c) => c.length === n);
  for (const from of [spare, items]) for (const c of cuts) { const f = batteryFuel(from, c); if (f) return Object.assign(f, { cookMs: c[0] * SMELT_ITEM_MS }); }
  return null;
}

/**
 * PUR — la pierre de `craft` fours, au moins cher : { stone (à casser d'abord), ms (le temps que ça prend), toll (ce que vaut la réserve
 * entamée, à la place) } ; null = ni l'un ni l'autre.
 */
function _stoneFor({ items, canCraft, keep, keepMs, dig, digMs }, craft) {
  const free = { stone: 0, ms: 0, toll: 0 };
  if (craft < 1) return free;
  if (!canCraft) return null;
  if (craft <= furnacesFromStone(items, keep)) return free;
  const stone = stoneShort(items, craft, keep);
  const dug = stone <= dig ? DIG_START_MS + stone * digMs : Infinity;
  const toll = craft <= furnacesFromStone(items, 0) ? keepMs : Infinity;
  if (Math.min(dug, toll) === Infinity) return null;
  return toll < dug ? { stone: 0, ms: 0, toll } : { stone, ms: dug, toll: 0 };
}

/** PUR — ce que coûtent `n` fours au lieu d'un. */
const _ovensMs = (n) => (n - 1) * UNIT_GESTURE_MS + Math.max(0, n - BATTERY_EASY) * MORE_OVEN_MS;
/** PUR — cuire plus tard `iron` fers de plus avec `n` fours en poche : dans autant qu'il en faut, pas forcément tous. */
const _laterMs = (iron, n) => (iron > 0 ? Math.min(...Array.from({ length: n }, (_, i) => Math.ceil(iron / (i + 1)) * SMELT_ITEM_MS + _ovensMs(i + 1))) : 0);

/** PUR — exactement `want` objets : le nombre de fours qui finit le plus tôt, ou null (ni four, ni feu pour autant). */
function _batteryFor(o, want) {
  const { items, max, short } = o;
  const t = _totals(items);
  const have = t.furnace || 0;
  const coal = (t.coal || 0) + (t.charcoal || 0);
  const coalKeep = (t.torch || 0) >= TORCH_ENOUGH ? 0 : TORCH_COAL_KEEP;
  const coalOf = (f) => f.loads.reduce((s, l) => s + (_isCoal(l.name) ? l.qty : 0), 0);
  const later = Math.max(0, short - want);                   // le fer des pièces suivantes cuira dans les mêmes fours
  let one = null;
  let best = null;
  for (let n = 1; n <= (want >= BATTERY_SPLIT_IRON ? Math.max(1, max) : 1); n++) {
    const craft = Math.max(0, n - have);
    const rock = _stoneFor(n > 1 ? o : Object.assign({}, o, { keep: 0 }), craft);   // le premier passe avant la réserve
    if (!rock || (n > BATTERY_EASY && rock.stone)) break;
    const fuel = batteryLoads(items, want, n, coalKeep);
    if (!fuel) continue;
    if (n === 1) one = fuel;
    const dark = n > 1 && coal - coalOf(fuel) < coalKeep && coalOf(fuel) > (one ? coalOf(one) : Infinity);
    const ms = fuel.cookMs + _ovensMs(n) + (craft ? FURNACE_CRAFT_MS : 0) + rock.ms + rock.toll + (dark ? TORCH_COAL_MS : 0)
      + _laterMs(later, Math.min(max, Math.max(n, have)));
    if (!best || ms < best.ms) {
      best = { n, craft, stone: rock.stone, units: fuel.loads.map((l) => ({ count: l.count, load: { name: l.name, qty: l.qty } })), convert: fuel.convert, cookMs: fuel.cookMs, count: want, ms };
    }
  }
  return best;
}

/**
 * PUR — combien de fours pour `count` fers ? Le nombre qui finit le plus tôt, gestes, fabrication et pierres comptés. Pas assez de
 * feu pour tout → ce qu'il peut fondre, réparti pareil (il partait dans un seul four). `keep` : pierres à garder, sauf si elles coûtent
 * plus de `keepMs` de cuisson. `dig` : pierres qu'il peut casser ici avant d'allumer, `digMs` chacune. `short` : le fer que l'armure
 * demande encore en tout, ce lot compris.
 * → { n, craft (fours à fabriquer), stone (pierres à casser d'abord), units: [{ count, load: {name, qty} }], convert, cookMs, count } | null (ni four, ni feu)
 */
function batteryPlan({ items = [], count = 0, canCraft = false, max = BATTERY_MAX, keep = BATTERY_STONE_KEEP, keepMs = STONE_KEEP_MS, dig = 0, digMs = DIG_STONE_MS, short = 0 } = {}) {
  if (!(furnaceAtHand(items, canCraft) || (canCraft && dig > 0))) return null;
  const o = { items, canCraft, max, keep, keepMs, dig, digMs, short };
  for (let c = Math.max(0, Math.floor(Number(count) || 0)); c > 0; c--) { const p = _batteryFor(o, c); if (p) return p; }
  return null;
}

// LE DERNIER LOT EMPORTE LE FER DE L'ÉQUIPE (24/12). Mesuré sur 25 parties : 12 forges finales de donneur sur 45 cuisaient 1 ou 2 fers devant UN
// four avec 2 à 10 fers bruts de plus en poche que l'équipe attendait ; ce fer repartait à part, 30 à 45 s de plus avant le premier don.
const TEAM_LOAD_MAX = 8;          // un plastron
const TEAM_DELAY_MS = 22000;      // deux couches de plus : celui qui attend finit après moi, une fournée à part lui coûte 35 à 45 s (carteD29/NethBot1 : 41 s)

/** PUR — combien de fers de l'équipe mettre au même feu que les `own` miens ; `battery` : les arguments de batteryPlan sans `count`. Mon feu d'abord. */
function teamLoad({ own = 0, spare = 0, team = 0, ...battery } = {}) {
  if (!(own > 0)) return 0;
  const plan = (count) => batteryPlan(Object.assign({}, battery, { count }));
  const mine = plan(own);
  if (!mine || mine.count !== own) return 0;
  for (let k = Math.floor(Math.min(spare, team, TEAM_LOAD_MAX)); k > 0; k--) {
    const p = plan(own + k);
    if (p && p.count === own + k && p.ms - mine.ms <= TEAM_DELAY_MS) return k;
  }
  return 0;
}

/** PUR — pourquoi pas plus de `n` fours, ou pas tout le fer ? 'fuel', 'table', 'stone' : ce qui manquait ; 'placed' : le calcul en voulait plus (la pose) ; 'other'. */
function batteryWhy(o, n) {
  const more = (x) => { const p = batteryPlan(Object.assign({}, o, x)); return !!p && p.n > n; };
  const plus = (...names) => (o.items || []).concat(names.map((name) => ({ name, count: 64 })));
  const p0 = batteryPlan(Object.assign({}, o, { dig: 0 }));
  if (p0 && p0.count < o.count) return 'fuel';
  if (p0 && p0.n > n) return 'placed';
  if (more({ items: plus('coal') })) return 'fuel';
  if (more({ canCraft: true })) return 'table';
  if (more({ items: plus('cobblestone') })) return 'stone';
  return more({ items: plus('coal', 'cobblestone'), canCraft: true }) ? 'several' : 'other';
}

// LE LOT PARTI DANS TROP PEU DE FOURS (24/12, douze parties : un combat, une pose refusée ou la pierre qui manque ; 73 à 165 s debout devant UN four,
// et c'était le dernier bot). Dès que c'est calme on en pose d'autres, et ce qui attend son tour y passe avec son combustible.
const SPREAD_LEFT_MS = 20000;             // moins de cuisson que ça : rien à gagner
const SPREAD_START_MS = 4000;             // joué : 6 s pour un four de plus, 8,6 s pour deux
const SPREAD_UNIT_MS = 2300;
const SPREAD_TAKE_MS = 2200;              // et le vider, le casser, le ramasser à la fin
const SPREAD_GAIN_MS = 6000;

/**
 * PUR — un four qui cuit, vu à l'heure `t` : { left (fers pas encore cuits, celui du feu compris), fuel (ce qui n'est pas entamé), whole (les fers
 * que l'élément entamé porte encore) }. Chargé sans qu'on sache de quoi : fuel null.
 */
function ovenAt(u, t) {
  const cooked = Math.min(u.count, Math.max(0, u.count - ((u.end || 0) - t) / SMELT_ITEM_MS));
  const done = Math.floor(cooked + 1e-6);
  const v = u.load ? fuelValue(u.load.name) : 0;
  if (!(v > 0)) return { left: u.count - done, fuel: null, whole: 0 };
  const used = Math.min(u.load.qty, Math.max(1, Math.ceil(cooked / v - 1e-6)));
  return { left: u.count - done, fuel: { name: u.load.name, qty: u.load.qty - used }, whole: used * v - done };
}

/** PUR — combustible non entamé qu'il faut laisser à un four pour qu'il finisse `keep` fers. */
const ovenNeeds = (whole, keep, name) => Math.ceil(Math.max(0, keep - whole) / fuelValue(name));

/** PUR — ce que la poche peut mettre au feu tel quel : charbon et planches, le bois d'une table et des bâtons mis de côté (les bûches d'abord). */
function _pocketFire(items) {
  const t = _totals(items);
  const names = Object.keys(t);
  let keep = woodReserve(items) - PLANKS_PER_LOG * names.filter((n) => n.endsWith('_log')).reduce((s, n) => s + t[n], 0);
  const fire = {};
  for (const n of names.filter((x) => x.endsWith('_planks')).sort((a, b) => t[b] - t[a])) {
    const q = Math.min(Math.max(0, keep), t[n]);
    keep -= q;
    fire[n] = t[n] - q;
  }
  for (const n of names.filter(_isCoal)) fire[n] = t[n];
  return fire;
}

/**
 * PUR — partager entre les fours qui cuisent (`lit`, vus par ovenAt) et `k` fours neufs : ce que chacun garde au plus et ce qui part ailleurs, au plus
 * tôt fini. Celui qui cuit garde de quoi finir ce qu'il garde ; le reste de son feu suit le fer.
 * → { keep, most (fers du plus chargé), loads: [{ name, qty, count }], dark (le charbon des torches y passe) } | null
 */
function spreadShare({ lit = [], items = [], k = 0 } = {}) {
  const total = lit.reduce((s, u) => s + u.left, 0);
  const top = Math.max(0, ...lit.map((u) => u.left));
  if (!(k > 0) || !total) return null;
  const pocket = _pocketFire(items);
  const coalKeep = (_totals(items).torch || 0) >= TORCH_ENOUGH ? 0 : TORCH_COAL_KEEP;
  for (let most = Math.ceil(total / (lit.length + k)); most < top; most++) {
    for (let keep = most; keep > 0; keep--) {
      const moved = lit.reduce((s, u) => s + Math.max(0, u.left - keep), 0);
      if (moved > k * most) break;
      if (moved < k) continue;
      const fire = Object.assign({}, pocket);
      for (const u of lit) if (u.left > keep && u.fuel) fire[u.fuel.name] = (fire[u.fuel.name] || 0) + Math.max(0, u.fuel.qty - ovenNeeds(u.whole, keep, u.fuel.name));
      const coal = (fire.coal || 0) + (fire.charcoal || 0);
      // La table et les bâtons sont déjà mis de côté : fuelPrepPlan ne les retient pas une seconde fois.
      const bag = Object.keys(fire).map((name) => ({ name, count: fire[name] })).concat({ name: 'crafting_table', count: 1 }, { name: 'stick', count: 2 }, { name: 'torch', count: TORCH_ENOUGH });
      const f = batteryLoads(bag, moved, k, coalKeep);
      if (!f || f.convert.length || f.cookMs > most * SMELT_ITEM_MS) continue;
      return { keep, most, loads: f.loads, dark: coal - f.loads.reduce((s, l) => s + (_isCoal(l.name) ? l.qty : 0), 0) < Math.min(coalKeep, coal) };
    }
  }
  return null;
}

/**
 * PUR — en poser d'autres maintenant ? Mêmes coûts que batteryPlan (tailler, casser la pierre, la réserve), mais le four cuit pendant qu'on s'y met.
 * sig = { units (furnaceUnits), now, items, canCraft, keep, keepMs, dig, digMs, walkMs (revenir devant), max }
 * → { k (fours de plus à charger), craft, stone (pierres à casser d'abord), ms, left } | null
 */
function latePlan({ units = [], now = 0, items = [], canCraft = false, keep = BATTERY_STONE_KEEP, keepMs = STONE_KEEP_MS, dig = 0, digMs = DIG_STONE_MS, walkMs = 0, max = BATTERY_MAX } = {}) {
  const lit = units.filter((u) => u.count > 0);
  const left = Math.max(0, ...lit.map((u) => (u.end || 0) - now));
  if (left < SPREAD_LEFT_MS || !lit.some((u) => ovenAt(u, now).left >= BATTERY_MIN_IRON)) return null;
  const have = (_totals(items).furnace || 0) + units.length - lit.length;   // déjà posés, restés vides
  let best = null;
  for (let k = 1; k <= max - lit.length; k++) {
    const craft = Math.max(0, k - have);
    const rock = _stoneFor({ items, canCraft, keep, keepMs, dig, digMs }, craft);
    if (!rock) break;
    const prep = walkMs + rock.ms + (craft ? FURNACE_CRAFT_MS : 0) + SPREAD_START_MS + k * SPREAD_UNIT_MS;
    const s = spreadShare({ lit: lit.map((u) => ovenAt(u, now + prep)), items, k });
    if (!s) continue;
    const ms = prep + rock.toll + s.most * SMELT_ITEM_MS + k * SPREAD_TAKE_MS + Math.max(0, lit.length + k - BATTERY_EASY) * MORE_OVEN_MS + (s.dark ? TORCH_COAL_MS : 0);
    if (left - ms >= SPREAD_GAIN_MS && (!best || ms < best.ms)) best = { k, craft, stone: rock.stone, ms, left };
  }
  return best;
}

// LE FER EN POCHE (24/12, 48 parties : 21 fois devant ses fours avec du fer brut, allumé après la récolte, 30 s perdues ; carteB37/NethBot1 7,49 :
// deux fers au feu, six en poche et trois fours, 22 s debout avant d'allumer).
const POCKET_LEFT_MS = 12000;             // moins : le temps de poser, le lot est fini

/**
 * PUR — combien des `raw` fers en poche allumer maintenant dans des fours neufs (en poche, posés vides, ou taillés dans la pierre en poche : jamais
 * de pierre à aller casser), à côté de ceux qui cuisent ? Sinon ils partent après la récolte. `idle` : rien d'autre à faire, un seul fer suffit.
 * → { units: [{ count, load }], craft, count, ms (tout fini), later (tout fini en attendant) } | null
 */
function pocketPlan({ units = [], now = 0, raw = 0, items = [], canCraft = false, keep = BATTERY_STONE_KEEP, keepMs = STONE_KEEP_MS, walkMs = 0, max = BATTERY_MAX, idle = false } = {}) {
  const lit = units.filter((u) => u.count > 0);
  const left = Math.max(0, ...lit.map((u) => (u.end || 0) - now));
  const want = Math.floor(Number(raw) || 0);
  if (!lit.length || left < POCKET_LEFT_MS || want < (idle ? 1 : BATTERY_MIN_IRON)) return null;
  const t = _totals(items);
  const have = (t.furnace || 0) + units.length - lit.length;   // déjà posés, restés vides
  const ovens = Math.max(1, Math.min(max, lit.length + have + (canCraft ? furnacesFromStone(items, keep) : 0)));
  const coal = (t.coal || 0) + (t.charcoal || 0);
  const coalKeep = (t.torch || 0) >= TORCH_ENOUGH ? 0 : TORCH_COAL_KEEP;
  const after = (iron) => (iron > 0 ? SPREAD_START_MS + _laterMs(iron, ovens) : 0);   // ce qui attend la fin du lot
  const later = left + after(want);
  let best = null;
  for (let c = want; c > 0; c--) {                            // à égalité, le plus de fer au feu
    for (let n = 1; n <= Math.min(max - lit.length, c); n++) {
      const craft = Math.max(0, n - have);
      const rock = _stoneFor({ items, canCraft, keep, keepMs, dig: 0 }, craft);
      if (!rock) break;
      const fuel = batteryLoads(items, c, n, coalKeep);
      if (!fuel || fuel.convert.length) continue;
      const dark = coal - fuel.loads.reduce((s, l) => s + (_isCoal(l.name) ? l.qty : 0), 0) < Math.min(coalKeep, coal);
      const prep = walkMs + (craft ? FURNACE_CRAFT_MS : 0) + SPREAD_START_MS + n * SPREAD_UNIT_MS;
      const ms = Math.max(prep + fuel.cookMs + rock.toll + (dark ? TORCH_COAL_MS : 0), left + after(want - c));
      if (later - ms >= SPREAD_GAIN_MS && (!best || ms < best.ms)) {
        best = { units: fuel.loads.map((l) => ({ count: l.count, load: { name: l.name, qty: l.qty } })), craft, count: c, ms, later };
      }
    }
  }
  return best;
}

const _unit = (pos, count, end, load) => Object.assign({ pos, count: Number(count) || 0 }, typeof end === 'number' ? { end } : {}, load ? { load } : {});

/** PUR — les fours d'un job : [{ pos, count, end?, load? }], le principal d'abord. `end` : l'heure à laquelle ce four-là a fini ; `load` : son feu, au départ. */
function furnaceUnits(job) {
  if (!job || !job.pos) return [];
  const extra = Array.isArray(job.extra) ? job.extra : [];
  const rest = extra.reduce((s, u) => s + (Number(u.count) || 0), 0);
  return [_unit(job.pos, Math.max(0, (Number(job.count) || 0) - rest), job.end, job.load)].concat(extra.map((u) => _unit(u.pos, u.count, u.end, u.load)));
}

/** PUR — le même job réduit (ou étendu) aux fours `units` ; plus aucun → null. Il est prêt quand le dernier qui reste a fini. */
function furnaceJobOf(job, units) {
  if (!units || !units.length) return null;
  const j = Object.assign({}, job, { pos: units[0].pos, count: units.reduce((s, u) => s + (Number(u.count) || 0), 0) });
  delete j.extra;
  delete j.end;
  delete j.load;
  if (typeof units[0].end === 'number') j.end = units[0].end;
  if (units[0].load) j.load = units[0].load;
  if (units.length > 1) j.extra = units.slice(1).map((u) => _unit(u.pos, u.count, u.end, u.load));
  const ends = units.filter((u) => u.count > 0).map((u) => u.end);
  if (ends.length && ends.every((e) => typeof e === 'number')) j.readyAt = Math.max(...ends);
  return j;
}

// LA FIN D'UN LOT (23/12, 57 lots : 13,8 s entre le dernier fer cuit et la reprise). Trois secondes de marge, puis chaque four vidé,
// cassé et ramassé l'un après l'autre. Un joueur est devant quand ça finit, et prend en avance celui qui n'avait que deux fers.
const TAKE_MS = 500;                      // ouvrir, vider, refermer
const EARLY_LEFT_MS = 2500;               // vider, casser, ramasser : fini avant que les autres soient prêts

/** PUR — quand se mettre à vider : les fours finissent l'un après l'autre, chacun se vide en une demi-seconde. */
function takeFrom(job) {
  const ready = Number(job && job.readyAt) || 0;
  const ends = furnaceUnits(job).filter((u) => u.count > 0).map((u) => (u.end != null ? u.end : ready)).sort((a, b) => a - b);
  return ends.length ? Math.max(...ends.map((e, i) => e - i * TAKE_MS)) : ready;
}

/** PUR — un four fini pendant que les autres cuisent encore un moment, ou null. */
function doneEarly(job, now) {
  const units = furnaceUnits(job).filter((u) => u.count > 0 && u.end != null);
  if (!units.length || Math.max(...units.map((u) => u.end)) - now < EARLY_LEFT_MS) return null;
  return units.find((u) => u.end <= now) || null;
}

const SPOT_FREE = /^(air|cave_air|void_air|short_grass|grass|fern|snow)$/;
// Un clic droit les OUVRE au lieu de poser contre eux.
const USABLE_BLOCK = /furnace$|^smoker$|^crafting_table$|chest$|^barrel$|shulker_box$|_bed$|_door$|_trapdoor$|_fence_gate$|anvil$|_table$|^(stonecutter|grindstone|loom|lectern|brewing_stand|note_block|hopper|dispenser|dropper|crafter|beacon|lever|respawn_anchor)$/;
const SPOT_KEEP = /bedrock|obsidian|spawner|portal_frame|reinforced_deepslate|_ore$/;
const SPOT_FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil)$|_concrete_powder$/;

/**
 * PUR — où poser un four de plus autour du bot ? Une case libre près du premier (à côté, ou au-dessus contre la paroi),
 * sinon une niche creusée dans la paroi. Jamais la dernière sortie, jamais accroché à un bloc qui s'ouvre au clic,
 * jamais de niche au bord d'un fluide. sig = { feet: {x,y,z}, near (premier four), read(x,y,z) → bloc, canDig, busy(case) }
 * → [{ cell, ref, face, dig }], la meilleure d'abord.
 */
function furnaceSpots({ feet, near = null, read, canDig = false, busy = null } = {}) {
  if (!feet || typeof read !== 'function') return [];
  const at = (dx, dy, dz) => read(feet.x + dx, feet.y + dy, feet.z + dz);
  const open = (b) => !!b && b.boundingBox === 'empty' && !/water|lava|fire|cobweb|portal/.test(b.name || '');
  const solid = (b) => !!b && b.boundingBox === 'block';
  const four = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const six = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
  // Une sortie : pieds et tête libres d'un côté, ou une marche à monter.
  const exits = (cx, cy, cz) => four.filter(([dx, dz]) => {
    const free = (dy) => !(cx === dx && cy === dy && cz === dz) && open(at(dx, dy, dz));
    return free(1) && (free(0) || (open(at(dx, 2, dz)) && open(at(0, 2, 0))));
  }).length;
  const before = exits(null, null, null);
  // Un four se monte comme une marche, mais à cinq il finirait dans un U : un côté de plain-pied vaut un coin plus loin.
  const level = (cx, cy, cz) => four.filter(([dx, dz]) => [0, 1].every((dy) => !(cx === dx && cy === dy && cz === dz) && open(at(dx, dy, dz)))).length;
  const flat = level(null, null, null);
  const out = [];
  for (const dy of [0, 1]) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        const b = at(dx, dy, dz);
        if (!b) continue;
        const dig = !SPOT_FREE.test(b.name || '');
        if (dig) {
          if (!canDig || (dx && dz) || !solid(b) || USABLE_BLOCK.test(b.name) || SPOT_KEEP.test(b.name)) continue;
          const round = six.map((d) => at(dx + d[0], dy + d[1], dz + d[2]));
          if (round.some((r) => !r || /water|lava/.test(r.name || '')) || SPOT_FALLS.test(round[5].name || '')) continue;
        } else if (dx && dz && !open(at(dx, 1, 0)) && !open(at(0, 1, dz))) continue;   // un coin qu'on ne voit pas
        const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
        if (busy && busy(cell)) continue;
        const d = six.find((v) => {
          if (dx + v[0] === 0 && dz + v[2] === 0) return false;                         // là où se tient le bot
          const r = at(dx + v[0], dy + v[1], dz + v[2]);
          return solid(r) && !USABLE_BLOCK.test(r.name || '');
        });
        if (!d) continue;
        const after = dig ? before : exits(dx, dy, dz);
        if (before > 0 && after < 1) continue;
        const away = near ? Math.hypot(cell.x - near.x, cell.y - near.y, cell.z - near.z) : 0;
        out.push({ cell, ref: { x: cell.x + d[0], y: cell.y + d[1], z: cell.z + d[2] }, face: { x: 0 - d[0], y: 0 - d[1], z: 0 - d[2] }, dig,
          cost: (before - after) * 10 + (dig ? 3 : (flat - level(dx, dy, dz)) * 1.5) + away + dy * 0.5 + (d[1] === -1 ? 0 : 0.25) });
      }
    }
  }
  return out.sort((a, b) => a.cost - b.cost).map(({ cell, ref, face, dig }) => ({ cell, ref, face, dig }));
}

// ─── LE FOUR CUIT PENDANT QUE JE TRAVAILLE (22/12) ───────────────────────────────────────────────
const SMELT_BATCH = 12;                   // bottes + casque, puis jambières, puis plastron : la protection tôt
// Travail d'appoint : AUTOUR DU FOUR et à son niveau (23/12 : 24 blocs autour du BOT ; carteC9/NethBot2 et escp1/NethBot2
// descendus de 16 et 17 blocs chercher du charbon, fer repris 13 min et 55 s trop tard).
const NEAR_WORK_DIST = 12;
const NEAR_WORK_DOWN = 3;
const NEAR_WORK_UP = 5;
/** PUR — ce bloc est-il assez près du four pour qu'on en revienne en quelques secondes ? */
function furnaceAround(job, p) {
  if (!job || !job.pos || !p) return false;
  const dy = p.y - job.pos.y;
  return Math.hypot(p.x - job.pos.x, p.z - job.pos.z) <= NEAR_WORK_DIST && dy >= -NEAR_WORK_DOWN && dy <= NEAR_WORK_UP;
}

// LA GRAPPE SUIVANTE PENDANT LA CUISSON (24/12, huit parties : 78 lots, 42 s d'attente chacun, 137 s par bot ; à 20 blocs et en montagne
// seulement, il n'y partait que huit fois). L'aller se paie de toute façon, maintenant ou une fois les lingots repris : partir maintenant ne
// coûte que le RETOUR au four. À pied il vaut l'aller ; par la maison `work`, posée devant les fours à l'allumage, cinq secondes.
const SIDE_FAR = 44;                      // du four, en 3D : à 48 il n'est plus « à portée » (furnaceJobNear), vers 64 il ne cuit plus
const SIDE_BACK = 0.7;                    // part de la cuisson restante que le retour peut coûter
const SIDE_LATE_S = 40;                   // les lingots peuvent attendre ça, le temps de finir la grappe
const SIDE_SLACK_S = 20;                  // le minage a traîné : il la finit quand même
const SIDE_FEW_S = 6;                     // des lingots attendus : deux ou trois fers suffisent pour y aller
// La première pièce portée peut attendre un peu (24/12, douze parties : 29 refus, 24 s debout chacun, et 21 fois il part ensuite à la même grappe).
const SIDE_FIRST_S = 20;                  // … ça au plus, et jamais plus que la cuisson qui restait
const SIDE_FIRST_HP = 14;
const SIDE_MOST = 2 / 3;                  // la grappe entière n'y tient pas : le plus gros, ou rien
const SIDE_LAST_S = 8;                    // mountainMine ne change plus de minerai dans les huit dernières secondes
// Colline sans trajet calculé : neuf chantiers partis quand même, tous arrivés, en 32 à 77 s pour 18 à 49 blocs (le trajet deviné d'ironWorth.js : 32 à 52 s).
const SIDE_BLIND = { max: 30, at: 40, flat: 0.55, up: 0.45 };
const HOME_NEAR = 8;                      // la maison est « devant » les fours
const HOME_JUMP = 17;                     // un saut plus court ne se voit pas (index.awaitWarp : 16 blocs) et se marche aussi vite
const HOME_S = 5;                         // /home work et le pas qui suit : 3,7 s mesurées

/** PUR — la maison `work` ({ x, y, z } ; y null : inconnu) ramène-t-elle devant ce four plus vite que la marche, depuis `from` ? */
function homeHelps(job, from, home) {
  if (!job || !job.pos || !from || !home || home.y == null) return false;
  if (Math.hypot(home.x - job.pos.x, home.z - job.pos.z) > HOME_NEAR || Math.abs(home.y - job.pos.y) > HOME_NEAR) return false;
  return Math.hypot(home.x - from.x, home.y - from.y, home.z - from.z) > HOME_JUMP;
}

/** PUR — un chemin déjà ouvert, en secondes (29 retours mesurés). */
const openWalk = (a, b) => 0.55 * Math.hypot(a.x - b.x, a.z - b.z) + 0.5 * Math.abs(a.y - b.y);

/** PUR — le retard permis à des lingots attendus (index.lotAwaited), en secondes : la première pièce, bot valide, et une colline de jour ou le bouclier au bras. */
function sideLate({ hold, hp, kind, night = false, shield = false } = {}) {
  return hold === 'first' && hp >= SIDE_FIRST_HP && ((kind === 'hill' && !night) || shield) ? SIDE_FIRST_S : 0;
}

/** PUR — l'aller vers une colline qu'aucun trajet calculé n'atteint, au plus large ; null : trop loin pour le deviner. */
function blindTrip(from, site) {
  const flat = Math.hypot(site.x - from.x, site.z - from.z); const dy = site.y - from.y;
  return Math.hypot(flat, dy) <= SIDE_BLIND.max ? SIDE_BLIND.at + SIDE_BLIND.flat * flat + SIDE_BLIND.up * Math.max(0, dy) : null;
}

/**
 * PUR — partir de `from` miner `site` ({ kind: 'hill' | 'cave', count, x, y, z }) pendant les `left` secondes de cuisson qui restent ? `est` :
 * l'aller calculé (null : aucun ; `blind` : le but suivant partirait quand même, on le devine) ; `need` : le fer qui manque encore ; `hold` : ces
 * lingots sont attendus (première pièce portée, armure ou don que ce lot termine), il doit être revenu quand c'est cuit, ou avec `late` secondes
 * de retard au plus (sideLate). → { go, back, until, late, est, guess?, rush? } : le retour, quand quitter la grappe en secondes d'ici, le retard
 * prévu à la reprise, et `rush` : plus une seconde à donner à une autre corvée avant ; ou { go: false, why }.
 */
function sideTrip({ job, site, from, est = null, left = 0, need = Infinity, home = null, hold = false, late = 0, blind = false } = {}) {
  const guess = est == null && blind ? blindTrip(from, site) : null;
  const go = est == null ? guess : est;
  if (go == null) return { go: false, why: 'no_route' };
  const seen = guess == null ? { est: go } : { est: go, guess: true };
  if (Math.hypot(site.x - job.pos.x, site.y - job.pos.y, site.z - job.pos.z) > SIDE_FAR) return { go: false, why: 'far', ...seen };
  // Le chemin de l'aller, ouvert, ne coûte pas plus au retour ; s'il est parti d'une corvée, ce qui la sépare du four en plus.
  const back = homeHelps(job, site, home) ? HOME_S : Math.min(2 + openWalk(site, job.pos), go + openWalk(from, job.pos));
  if (back > SIDE_BACK * left) return { go: false, why: 'back', back, ...seen };
  const mine = Math.min(need, ironOf(site.kind, site.count)) * MINE_S[site.kind];
  const after = (dig) => Math.max(0, go + dig + back - left);
  if (!hold || !(late > 0)) {
    const cap = left + (hold ? 0 : SIDE_LATE_S);
    const dig = hold ? Math.min(mine, SIDE_FEW_S) : mine;
    if (go + back + dig > cap) return { go: false, why: 'late', back, late: after(dig), ...seen };
    return { go: true, back, until: cap - back + (hold ? 0 : SIDE_SLACK_S), late: after(dig), ...seen };
  }
  // Il gagne la cuisson qui reste, il ne perd jamais plus. Ce que ce retard laisse miner : toute la grappe, ou le plus gros ; à l'heure, trois fers suffisent.
  const fits = Math.min(mine, left + Math.min(late, left) - back - go);
  if (fits < SIDE_MOST * mine && go + back + Math.min(mine, SIDE_FEW_S) > left) return { go: false, why: 'late', back, late: after(mine), ...seen };
  return { go: true, back, until: go + fits + SIDE_LAST_S, late: after(fits), rush: after(fits) > 0, ...seen };
}

/**
 * PUR — que faire du fer en poche pour la prochaine pièce ? nextCost = coût de la pièce la moins chère qui
 * manque (null = rien à forger), ironKeep = fer réservé à un quota. → {act:'craft'|'smelt', need} | null
 */
function forgePlan({ ingots = 0, raw = 0, nextCost = null, ironKeep = 0 } = {}) {
  if (!(nextCost > 0) || ingots + raw - ironKeep < nextCost) return null;
  if (ingots >= nextCost) return { act: 'craft', need: 0 };
  return { act: 'smelt', need: nextCost - ingots };
}

/**
 * PUR — une bête ou un repas se présente avec du brut en poche : le four d'abord (carteB38/NethBot1 : 35 s de chasse avec tout le fer de son
 * plastron en brut, puis 33 s d'attente). `missing` = fer de TOUTES les pièces qui lui manquent. → 'forge' (la dernière fournée : la chasse
 * attend) | 'light' (allumer, chasser pendant la cuisson) | null (la poche ne paie aucune pièce en fondant)
 */
function lightFirst({ ingots = 0, raw = 0, nextCost = null, missing = 0, ironKeep = 0 } = {}) {
  const plan = forgePlan({ ingots, raw, nextCost, ironKeep });
  if (!plan || plan.act !== 'smelt') return null;
  return ingots + raw - ironKeep >= missing ? 'forge' : 'light';
}

/** PUR — taille de la fournée : au moins `need`, au plus le besoin total, SMELT_BATCH dans un seul four ; à deux fours et plus, tout d'un coup. */
function smeltBatch({ need = 0, raw = 0, total = 0, furnaces = 1 } = {}) {
  return Math.min(raw, Math.max(need, furnaces > 1 ? total : Math.min(total, SMELT_BATCH)));
}

/**
 * PUR — replié d'un four fui : attendre encore de s'être soigné avant d'y retourner ? (siteD20/NethBot1, 25/12 : /home à 8 PV, renvoyé
 * au four parmi trois zombies, mort.) fledMs = âge de la fuite, dist = d'ici au four. Un monstre sur lui ne le renvoie pas : il riposte sur place.
 */
function ovenHold({ hp, iron = 0, fledMs = null, dist } = {}) {
  return hp > 0 && hp < 18 && iron < 3 && fledMs != null && fledMs < 60000 && dist > 16;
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

const NEAR_COAL_MAX = 3;                  // un charbon par four, trois au plus : une corvée prend 11 s (18 mesurées)
/**
 * PUR — ce qui manque vraiment pour finir, ce lot sorti : { coal, wood (bûches), stone } à ramasser pendant la cuisson, 0 = laisser.
 * 24/12, huit parties : 61 corvées de charbon, de bois et de pierre, 21 utiles (pierre 5 sur 19 : les trois fours étaient déjà là), et
 * chacune fait reprendre les lingots deux secondes plus tard.
 * `ovens` : les fours qui cuisent, ils reviennent en poche ; `iron` : les fers encore à fondre après eux ; `planks` : ce qui manque au
 * compte du bois (goals.woodNeed) ; `keep` : les pierres à garder.
 */
function nearNeeds({ items = [], ovens = 0, iron = 0, planks = 0, keep = BATTERY_STONE_KEEP } = {}) {
  const have = items.concat({ name: 'furnace', count: ovens });
  const t = _totals(have);
  const short = Math.max(0, planks);
  const plan = batteryPlan({ items: have.concat({ name: 'coal', count: 64 }, { name: 'cobblestone', count: 64 }), count: iron, canCraft: true, keep });
  // Un charbon libère cinq planches : à deux pas du four, il évite une sortie bois.
  let coal = plan ? Math.min(NEAR_COAL_MAX, Math.ceil(Math.min(iron, short * 1.5) / 8)) : 0;
  while (plan && coal < NEAR_COAL_MAX && !batteryLoads(have.concat({ name: 'coal', count: coal }), plan.count, Math.min(plan.n, NEAR_COAL_MAX), 0)) coal++;
  if (plan && !t.torch) coal = Math.max(coal, TORCH_COAL_KEEP - (t.coal || 0) - (t.charcoal || 0));
  return { coal, wood: Math.ceil(short / PLANKS_PER_LOG), stone: plan ? stoneShort(have, plan.craft, keep) : 0 };
}

/**
 * PUR — quoi faire autour du four pendant la cuisson ? seen = {iron, coal, wood, stone} visibles à portée, site = la grappe suivante (sideTrip),
 * `rush` : il y part déjà en retard ; coal = poche ; need = ce qui manque (nearNeeds) ; tried = sortes déjà faites pendant cette cuisson.
 */
function nearWorkPick({ seen = {}, hasPick = false, ironWanted = false, coal = 0, need = {}, tried = [], outside = true, rush = false } = {}) {
  if (!outside) return null;
  const ok = (k) => !!seen[k] && need[k] !== 0 && !tried.includes(k);
  if (hasPick && ironWanted && ok('iron')) return { kind: 'iron', count: 4 };
  if (hasPick && ironWanted && ok('site') && (rush || !(coal < NEAR_COAL_MAX && ok('coal')))) return { kind: 'site', count: 0 };
  if (hasPick && ok('coal')) return { kind: 'coal', count: need.coal };
  if (ok('wood')) return { kind: 'wood', count: need.wood };
  if (hasPick && ok('stone')) return { kind: 'stone', count: need.stone };
  return null;
}

const HOME_TREE_S = 10;                   // l'arbre de la base, quand elle est trop loin pour être lue
/**
 * PUR — à court en portant un coéquipier : le combustible le plus vite en main, trajet compris (24/12, carteB21/NethBot1 : 61 s de percée vers un
 * arbre à 28 blocs, la pioche cassée, quand /home le posait près d'un autre). Secondes de marche, null = pas atteint : `coal` par la route
 * calculée, `wood` à pied d'ici, `home` à pied de la base (undefined = pas lue). → 'coal' | 'wood' | 'home' | null (rien de mesuré).
 */
function fuelRoute({ coal = null, wood = null, home }) {
  const all = [['wood', wood], ['coal', coal], ['home', home === undefined ? HOME_S + HOME_TREE_S : home === null ? null : HOME_S + home]];
  const far = all.filter(([, s]) => s !== null && Number.isFinite(s)).sort((a, b) => a[1] - b[1]);
  return far.length ? far[0][0] : null;
}

/** PUR — combustible visible le plus proche (distances, null = pas en vue) : 'coal' | 'wood' | null. */
function nearestFuel({ coal = null, wood = null, hasPick = false } = {}) {
  const c = hasPick && coal != null ? coal : Infinity;
  const w = wood != null ? wood : Infinity;
  if (c === Infinity && w === Infinity) return null;
  return c <= w ? 'coal' : 'wood';
}

module.exports = {
  BATTERY_MAX, BATTERY_MIN_IRON, BATTERY_STONE_KEEP, FURNACE_STONE, USABLE_BLOCK, STONE_SPARE_Y, STONE_SPARE_KEEP, DIG_STONE_MS, DIG_STONE_MAX, batteryWhy,
  ovenAt, ovenNeeds, spreadShare, latePlan, SPREAD_LEFT_MS, pocketPlan,
  EMPTY_FURNACE_DIST, batteryShares, batteryFuel, batteryPlan, teamLoad, furnacesFromStone, furnaceAtHand, furnaceUnits, furnaceJobOf, furnaceSpots, takeFrom, doneEarly, TAKE_MS,
  furnaceTripPlan, furnaceParkAdd, furnaceParkRestore, furnaceLeavePlan, guardFurnaces, guardFurnaceDig, fuelKeep, spareFuelUnits, logsForSmelt, coalForIron, LEAVE_NEAR,
  woodReserve, fuelPrepPlan, forgePlan, lightFirst, smeltBatch, furnaceStay, nearNeeds, nearWorkPick, nearestFuel, fuelRoute, SMELT_BATCH, NEAR_WORK_DIST, furnaceAround, PLANKS_PER_LOG, homeHelps, sideTrip, sideLate, SIDE_FAR,
  FURNACE_RETRY_MS, FURNACE_WORK_NEAR, furnaceJobRestore, furnaceCollectRoute, ovenHold,
  SMELT_JOB_MIN_RAW, SMELT_JOB_MAX, SMELT_ITEM_MS, SMELT_JOB_COLLECT_DIST, SMELT_JOB_ABANDON_DIST, SMELT_JOB_ABANDON_MS,
  fuelValue, fuelLoadPlan, fuelAtLoad, furnaceJobPlan, jobReadyAt,
};
