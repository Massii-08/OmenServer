'use strict';
// CUIRE LA VIANDE COMME UN JOUEUR (23/10). Décisions PURES ; le câblage vit dans index.js
// (cookMeatLot, filet anti-faim, hook du branch-mine, entre deux buts) et foodRun.js (après la chasse).
//
// Mesure live (6 h, mineurs NethBot1-3) : 288 viandes CRUES mangées pour 8 cuites, 102 `hunt_cook_done`
// sur 103 à `cooked:0`. Trois causes, toutes dans la chaîne d'avant :
//   1. la cuisson n'avait lieu QUE si le but en points n'était pas encore atteint — or le cru compte
//      3 points la pièce : 13 chasses fructueuses sur 23 atteignaient le but en cru, et ne cuisaient rien ;
//   2. elle puisait dans le budget de 60 s de la chasse : après une vague de ~35 s il restait rarement
//      les 28 s nécessaires à 2 pièces (`no_time`) ;
//   3. le filet anti-faim (timer 5 s) avalait le cru aussitôt (blessé + faim < 18), avant toute cuisson.
// Cru = 2-3 points, cuit = 6-8 + bien plus de saturation : on jetait les deux tiers de chaque bête.
const { FOOD_POINTS } = require('./food');
const { batteryShares, batteryFuel, coalForIron } = require('./furnaceJob');

const RAW2COOKED = Object.freeze({
  beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken',
  mutton: 'cooked_mutton', rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon',
});

const COOK_LOT_MIN = 3;               // on sort le four dès 3 pièces crues (tous types confondus)
const COOK_PIECE_MIN = 2;             // et seulement s'il peut en cuire au moins 2 (combustible/temps)
const COOK_ITEM_MS = 10000;           // four vanilla : 10 s par objet
const COOK_OVERHEAD_MS = 4000;        // poser / ouvrir / reprendre le four
const COOK_LOT_MAX_MS = 45000;        // plafond d'une cuisson (→ 4 pièces)
const COOK_LOT_HARD_MS = COOK_LOT_MAX_MS + 10000;   // garde-fou dur (marche ≤ 24 blocs, reprise du four)
const COOK_FUEL_MARGIN = 8;           // 1 charbon de marge au-delà de ce que le fer réclame
const COOK_FAIL_COOLDOWN_MS = 3 * 60 * 1000;        // une cuisson ratée : on ne retente pas avant 3 min
const RAW_EAT_HUNGER = 6;             // le cru se mange sans attendre à faim ≤ 6
const RAW_DEFER_MAX_MS = 90000;       // sinon on diffère le cru au plus 90 s (aucune occasion de cuire → on mange)

const isRawMeat = (name) => Object.prototype.hasOwnProperty.call(RAW2COOKED, name);

/** PUR — piles crues cuisables [{name,out,count}], la plus abondante d'abord. items = [{name,count}]. */
function rawMeatStacks(items) {
  const tot = {};
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !isRawMeat(it.name)) continue;
    const n = Number(it.count) || 0;
    if (n > 0) tot[it.name] = (tot[it.name] || 0) + n;
  }
  return Object.keys(tot)
    .map((name) => ({ name, out: RAW2COOKED[name], count: tot[name] }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}

function rawMeatCount(items) {
  return rawMeatStacks(items).reduce((s, st) => s + st.count, 0);
}

/**
 * PUR — combustible (en « objets fondables ») à NE PAS brûler pour la viande : la fonte du fer passe
 * avant. rawIron = minerai en poche, smeltNeed = lingots encore à fondre pour l'armure (goals.smeltNeed).
 */
function ironFuelReserve({ rawIron = 0, smeltNeed = 0 } = {}) {
  const n = (v) => Math.max(0, Number(v) || 0);
  return n(rawIron) + n(smeltNeed) + COOK_FUEL_MARGIN;
}

/**
 * PUR — que cuire maintenant ?
 * sig = { items, furnace: 'pocket'|'placed'|null, fuelUnits, reserveUnits, armorFirst, maxMs? }
 * armorFirst (23/12) : une pièce de fer reste à forger → pas de cuisson debout (40-48 s par lot, 2 à 4 par bot
 * et par partie) ; `go:false` rend aussi le cru mangeable tout de suite (rawEatAllowed, canCook faux).
 * → { go, reason: 'ok'|'armor_first'|'few_raw'|'no_furnace'|'no_fuel'|'no_time', pieces, lots:[{name,out,count}] }
 */
function cookLotPlan(sig = {}) {
  const s = sig || {};
  const no = (reason) => ({ go: false, reason, pieces: 0, lots: [] });
  const stacks = rawMeatStacks(s.items);
  const raw = stacks.reduce((a, st) => a + st.count, 0);
  if (raw < COOK_LOT_MIN) return no('few_raw');
  if (s.armorFirst) return no('armor_first');
  if (s.furnace !== 'pocket' && s.furnace !== 'placed') return no('no_furnace');
  const fuel = Number(s.fuelUnits);
  const reserve = Math.max(0, Number(s.reserveUnits) || 0);
  const spare = Number.isFinite(fuel) ? Math.floor(fuel - reserve) : 0;
  if (!(spare >= COOK_PIECE_MIN)) return no('no_fuel');
  const maxMs = s.maxMs != null ? Number(s.maxMs) : COOK_LOT_MAX_MS;
  const room = Number.isFinite(maxMs) ? Math.floor((maxMs - COOK_OVERHEAD_MS) / COOK_ITEM_MS) : 0;
  let left = Math.min(raw, spare, room);
  if (!(left >= COOK_PIECE_MIN)) return no('no_time');
  const lots = [];
  for (const st of stacks) {
    if (left <= 0) break;
    const c = Math.min(st.count, left);
    lots.push({ name: st.name, out: st.out, count: c });
    left -= c;
  }
  return { go: true, reason: 'ok', pieces: lots.reduce((a, l) => a + l.count, 0), lots };
}

/**
 * PUR — le filet anti-faim peut-il manger du CRU ? Oui à faim ≤ 6, blessé (`hurt`), s'il est impossible de cuire
 * (ni four ni combustible), ou si on l'a déjà différé RAW_DEFER_MAX_MS sans trouver l'occasion de cuire.
 */
function rawEatAllowed({ food, canCook = false, deferredMs = 0, hurt = false } = {}) {
  if (typeof food === 'number' && food <= RAW_EAT_HUNGER) return true;
  // BLESSÉ sous 18 de faim (24/10, eatSafe.healEatWanted) : pas de régénération tant qu'on n'a pas mangé —
  // différer le cru, c'est rester à 1 PV. La cuisson d'abord ne se décide qu'au filet (bot libre, PV ≥ 10).
  if (hurt) return true;
  if (!canCook) return true;
  return Number(deferredMs) >= RAW_DEFER_MAX_MS;
}

/** PUR — champs `raw`/`cooked` de l'event `ate`. */
function ateFields(name) {
  return { raw: isRawMeat(name), cooked: typeof name === 'string' && name.startsWith('cooked_') };
}

// ─── LE LOT DE SOIN (24/12) ──────────────────────────────────────────────────────────────────────
// 85 parties, à 10 PV ou moins : 343 viandes mangées crues pour 25 cuites, et 1,7 min pour remonter à 16 PV (6,6 au pire).
// Un porc cru rend trois PV, cuit il en rend dix en huit secondes. Un joueur blessé met un morceau par four et mange dix
// secondes plus tard. La règle d'un bot en forme (cookLotPlan : trois pièces, l'armure d'abord) ne change pas.
const HEAL_LOT_HP = 10;
const HEAL_LOT_MIN = 2;               // un seul morceau se mange cru, comme avant
const HEAL_LOT_MAX = 4;
const HEAL_TARGET = 18;               // PV visés par le nombre de morceaux
const HEAL_ENOUGH = 16;               // …et ceux qui suffisent : la chasse s'arrête, il repart
const HEAL_RAW_HP = 4;                // si bas, un morceau cru tout de suite s'il relance la régénération
const SATURATION = Object.freeze({ cooked_beef: 12.8, cooked_porkchop: 12.8, cooked_mutton: 9.6, cooked_salmon: 9.6, cooked_chicken: 7.2, cooked_rabbit: 6, cooked_cod: 6, apple: 2.4 });
const _isCoal = (n) => n === 'coal' || n === 'charcoal';
const _cooked = (n) => RAW2COOKED[n] || n;                       // une viande crue compte cuite, le reste pour ce qu'il est
const _points = (n) => FOOD_POINTS[_cooked(n)] || 0;
const _sat = (n) => SATURATION[_cooked(n)] || 1.2 * _points(n);  // pain, pomme de terre, soupe
const _isMeal = (n) => n !== 'rotten_flesh' && !isRawMeat(n) && FOOD_POINTS[n] >= 4;

/** PUR — PV atteints en mangeant tout cela dès que la faim le permet : 1,5 point le PV, la saturation d'abord, et 18 de faim au moins. */
function healReach({ hp = 0, food = 0, sat = 0 } = {}, pieces = []) {
  let h = hp;
  let f = food;
  let s = Math.max(0, Math.min(Number(sat) || 0, food));
  const left = pieces.slice();
  while (h < 20) {
    if (left.length && f < 20 && (s < 1.5 || f < 18)) {
      const n = left.shift();
      f = Math.min(20, f + _points(n));
      s = Math.min(f, s + _sat(n));
    } else if (f >= 18) {
      const a = Math.min(s, 1.5);
      s -= a;
      f -= 1.5 - a;
      h += 1;
    } else break;
  }
  return Math.min(20, h);
}

/** PUR — qui va dans quel four : une seule sorte par four, les fours de reste à celle qui cuirait le plus longtemps. → [{ name, out, count }] */
function ovenShares(names, ovens) {
  const kinds = [];
  for (const name of names) {
    const k = kinds.find((x) => x.name === name);
    if (k) k.count++; else if (kinds.length < ovens) kinds.push({ name, count: 1, ovens: 1 });
  }
  for (let free = ovens - kinds.length; free > 0; free--) {
    const k = kinds.slice().sort((a, b) => b.count / b.ovens - a.count / a.ovens)[0];
    if (!k || k.count <= k.ovens) break;
    k.ovens++;
  }
  return kinds.flatMap((k) => batteryShares(k.count, k.ovens).map((count) => ({ name: k.name, out: RAW2COOKED[k.name], count })));
}

/** PUR — le feu de ces fours : bois et bâtons en trop d'abord ; le charbon seulement si ce qui reste fond encore `iron` fers. → batteryFuel | null */
function healFuel(items, counts, iron) {
  const wood = batteryFuel(items.filter((i) => !_isCoal(i.name)), counts);
  if (wood) return wood;
  const f = batteryFuel(items, counts);
  if (!f) return null;
  const burnt = (n) => f.loads.reduce((s, l) => s + (l.name === n ? l.qty : 0), 0);
  const left = items.map((i) => ({ name: i.name, count: i.count - burnt(i.name) }));
  const coal = left.reduce((s, i) => s + (_isCoal(i.name) ? i.count : 0), 0);
  return coal >= coalForIron(left, iron) ? f : null;
}

/**
 * PUR — un blessé cuit-il sa viande maintenant ? sig = { hp, food, sat, items, ovens (fours en poche ou debout à portée de main),
 * clear (personne en vue, ou muré), gift (une remise en cours), iron (fers que le charbon doit encore fondre) }.
 * → { go, reason, can (il cuirait : four et feu sont là), held (la poche tient le lot : inutile de chasser encore), rawFirst (le morceau à
 *     manger cru d'abord, ou null), pieces, loads: [{ name, out, count, fuel: {name, qty} }], convert: [{ from, to, logs }] }
 */
function healLotPlan({ hp = 0, food = 0, sat = 0, items = [], ovens = 0, clear = true, gift = false, iron = 0 } = {}) {
  const out = (reason, o) => Object.assign({ go: false, reason, can: false, held: false, rawFirst: null, pieces: 0, loads: [], convert: [] }, o);
  if (!(hp > 0 && hp <= HEAL_LOT_HP)) return out('fine');
  if (gift) return out('gift');
  if (!(ovens > 0)) return out('no_furnace');
  const pocket = Object.entries((items || []).reduce((t, i) => { if (i && i.name) t[i.name] = (t[i.name] || 0) + (Number(i.count) || 0); return t; }, {})).map(([name, count]) => ({ name, count }));
  const value = (n) => _points(n) + _sat(n);
  const each = (list) => list.sort((a, b) => value(b.name) - value(a.name)).flatMap((st) => Array(Math.min(st.count, HEAL_LOT_MAX)).fill(st.name)).slice(0, HEAL_LOT_MAX);
  const meals = each(pocket.filter((i) => _isMeal(i.name)));     // ce qui est prêt se mange d'abord (reflexes.pickFood)
  const reach = (pieces) => healReach({ hp, food, sat }, meals.concat(pieces));
  if (reach([]) >= HEAL_ENOUGH) return out('healing');
  if (!healFuel(pocket, batteryShares(HEAL_LOT_MIN, ovens), iron)) return out('no_fuel');
  const stacks = rawMeatStacks(pocket);
  const best = each(stacks);
  const raw = stacks.reduce((s, st) => s + st.count, 0);
  // Très bas : un cru tout de suite, le moins bon, s'il ramène la faim à 18 — pas s'il entame un lot tout juste prêt. À jeun complet, toujours.
  const worst = meals.length ? [] : stacks.slice().reverse();
  const bite = food < 1 ? worst[0] : hp <= HEAL_RAW_HP && food < 18 && raw !== HEAL_LOT_MIN ? worst.find((st) => food + FOOD_POINTS[st.name] >= 18) : null;
  const rawFirst = bite ? bite.name : null;
  if (raw < HEAL_LOT_MIN) return out('few_raw', { can: true, rawFirst });
  const held = reach(best) >= HEAL_ENOUGH;
  if (!clear) return out('threat', { can: true, held, rawFirst });
  let n = 1;
  while (n < best.length && reach(best.slice(0, n)) < HEAL_TARGET) n++;
  for (n = Math.max(n, Math.min(ovens, HEAL_LOT_MIN)); n > 0; n--) {     // pas de feu pour tout : un morceau de moins
    const shares = ovenShares(best.slice(0, n), ovens);
    const f = healFuel(pocket, shares.map((s) => s.count), iron);
    if (!f) continue;
    const loads = shares.map((s, i) => Object.assign(s, { fuel: { name: f.loads[i].name, qty: f.loads[i].qty } }));
    return out('ok', { go: true, can: true, held, rawFirst, pieces: loads.reduce((a, l) => a + l.count, 0), loads, convert: f.convert });
  }
  return out('no_fuel');
}

module.exports = {
  HEAL_LOT_HP, HEAL_LOT_MIN, HEAL_LOT_MAX, HEAL_TARGET, HEAL_ENOUGH, healReach, healLotPlan,
  RAW2COOKED, COOK_LOT_MIN, COOK_PIECE_MIN, COOK_ITEM_MS, COOK_OVERHEAD_MS, COOK_LOT_MAX_MS, COOK_LOT_HARD_MS,
  COOK_FUEL_MARGIN, COOK_FAIL_COOLDOWN_MS, RAW_EAT_HUNGER, RAW_DEFER_MAX_MS,
  isRawMeat, rawMeatStacks, rawMeatCount, ironFuelReserve, cookLotPlan, rawEatAllowed, ateFields,
};
