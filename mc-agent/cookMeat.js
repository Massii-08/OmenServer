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
const { batteryShares, batteryFuel, coalForIron, spareFuelUnits, SMELT_ITEM_MS, PLANKS_PER_LOG, BATTERY_MAX } = require('./furnaceJob');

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
/** Une poche [{name,count}] : un seul tas par nom, sans les entrées vides. */
const _pocket = (items) => Object.entries((items || []).reduce((t, i) => { if (i && i.name) t[i.name] = (t[i.name] || 0) + (Number(i.count) || 0); return t; }, {})).map(([name, count]) => ({ name, count }));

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
  const pocket = _pocket(items);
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

// ─── LE LOT D'UN BOT EN FORME, DANS PLUSIEURS FOURS (24/12) ──────────────────────────────────────
// Douze bots entre l'armure et la descente : 31 s debout devant UN four ; site7, 69 à 77 s en deux lots, trois à cinq fours en poche. Un joueur
// pose ses fours autour de lui, une ou deux pièces dans chacun. Gestes relevés sur les lots de fer (1 à 5 fours) et de soin (40 lots) :
const OVEN_BASE_MS = 2400;            // s'arrêter, choisir la place
const OVEN_LOAD_MS = 650;             // poser et charger, l'un après l'autre
const OVEN_TAKE_MS = 1850;            // vider, casser, ramasser
const OVEN_EMPTY_MS = 450;            // un four qui était déjà là : le vider suffit
const OVEN_CRAFT_MS = 3000;           // sortir la table, tailler, la reprendre : le même prix pour un four ou trois
const OVEN_PIECES = 2;                // pièces par four : au-delà, on attend de nouveau debout
const OVEN_GAIN_MS = 1500;            // un four de plus doit rapporter ça
const OVEN_PIECE_MS = 4000;           // une pièce laissée crue coûtera ça au lot suivant
const OVEN_COAL_MS = 2000;            // un charbon brûlé pour une ou deux pièces, à retrouver (même filon : 1,9 s)
const OVEN_STICKS = 8;                // bâtons de deux pioches et des torches : ils ne brûlent pas
const TORCH_COALS = 2;                // comme pour le fer (furnaceJob) : deux charbons restent à qui a moins de huit torches
const TORCHES = 8;

/** PUR — temps debout (ms) pour ces parts, un four chacune : `stand` étaient déjà là, `craft` se taillent d'abord. Vidés dans l'ordre où ils finissent. */
function ovensMs(counts, { stand = 0, craft = 0 } = {}) {
  let t = OVEN_BASE_MS + (craft > 0 ? OVEN_CRAFT_MS : 0);
  const done = counts.map((c, i) => { t += OVEN_LOAD_MS; return { at: t + c * SMELT_ITEM_MS, cost: i < stand ? OVEN_EMPTY_MS : OVEN_TAKE_MS }; });
  for (const d of done.sort((a, b) => a.at - b.at)) t = Math.max(t, d.at) + d.cost;
  return t;
}

/** PUR — `pieces` viandes et tout le fer dans `n` fours : une sorte et deux pièces au plus par four, les plus longues d'abord. null = un four resterait vide, ou une pièce dehors. */
function lotShares(meats, n, pieces, iron) {
  const shares = iron > 0 ? batteryShares(iron, Math.ceil(iron / OVEN_PIECES)).map((count) => ({ name: 'raw_iron', out: 'iron_ingot', count })) : [];
  const left = meats.map((m) => Object.assign({}, m));
  const fits = (m) => Math.min(m.count, OVEN_PIECES);
  for (let k = pieces; k > 0;) {
    // Deux d'un coup plutôt qu'une ; à égalité, la plus nourrissante.
    const m = left.filter((x) => x.count > 0).sort((a, b) => fits(b) - fits(a) || _points(b.name) + _sat(b.name) - _points(a.name) - _sat(a.name))[0];
    if (!m || shares.length >= n) return null;
    const count = Math.min(fits(m), k);
    shares.push({ name: m.name, out: m.out, count });
    m.count -= count;
    k -= count;
  }
  for (let i = 0; shares.length < n; i++) {                    // des fours de reste : une part de deux se dédouble
    if (i >= shares.length) return null;
    if (shares[i].count < 2) continue;
    shares.push(Object.assign({}, shares[i], { count: shares[i].count - 1 }));
    shares[i].count = 1;
  }
  return shares.sort((a, b) => b.count - a.count);
}

/**
 * PUR — le feu de ces parts : le bois en trop aux plus petites, le charbon au reste ; la table, les bâtons, les charbons des torches et `reserve` fontes
 * (le fer) restent en poche. → { loads: [{ name, qty }], convert, coal } | null
 */
function lotFuel(pocket, counts, reserve) {
  const has = (n) => (pocket.find((i) => i.name === n) || { count: 0 }).count;
  let keep = has('torch') < TORCHES ? TORCH_COALS : 0;
  let bag = pocket.map((i) => {
    if (i.name === 'stick') return { name: 'stick', count: Math.min(i.count, 2) };   // furnaceJob en garde deux : les autres sont mis de côté
    const k = _isCoal(i.name) ? Math.min(keep, i.count) : 0;
    keep -= k;
    return { name: i.name, count: i.count - k };
  });
  const loads = [];
  const convert = [];
  let coal = 0;
  for (const i of counts.map((_, k) => k).sort((a, b) => counts[a] - counts[b])) {
    const f = batteryFuel(bag.filter((x) => !_isCoal(x.name)), [counts[i]]) || batteryFuel(bag, [counts[i]]);
    if (!f) return null;
    const { name, qty } = f.loads[0];
    loads[i] = { name, qty };
    if (_isCoal(name)) coal += qty;
    bag.push({ name, count: -qty });
    for (const c of f.convert) {
      bag.push({ name: c.from, count: -c.logs }, { name: c.to, count: c.logs * PLANKS_PER_LOG });
      const same = convert.find((x) => x.from === c.from);
      if (same) same.logs += c.logs; else convert.push(Object.assign({}, c));
    }
    bag = _pocket(bag);
  }
  const rest = bag.filter((i) => i.name !== 'stick').concat({ name: 'stick', count: Math.max(Math.min(has('stick'), 2), has('stick') - OVEN_STICKS + 2) });
  return spareFuelUnits(rest) >= reserve ? { loads, convert, coal } : null;
}

/**
 * PUR — la viande dans plusieurs fours à la fois, ou null (un seul four, comme avant). `stand` : fours debout, libres, à portée de main ; `craft` : ceux
 * que la pierre en trop paie ; `iron` : les fers du but qui suit, à cuire dans le même lot ; `reserve` : fontes à garder (ironFuelReserve).
 * Le nombre de fours est celui qui rend le total le plus court, gestes compris ; un four de plus ne se pose que s'il rapporte.
 * → { n, craft (à tailler), pieces, iron, loads: [{ name, out, count, fuel: {name, qty} }], convert, ms, oneMs (un seul four, quatre pièces au plus) }
 */
function meatOvensPlan({ items = [], stand = 0, craft = 0, iron = 0, reserve = 0, max = BATTERY_MAX } = {}) {
  const pocket = _pocket(items);
  const meats = rawMeatStacks(pocket);
  const raw = meats.reduce((s, m) => s + m.count, 0);
  if (raw < COOK_LOT_MIN) return null;
  const ready = stand + (pocket.find((i) => i.name === 'furnace') || { count: 0 }).count;
  const alone = Math.min(raw, Math.floor((COOK_LOT_MAX_MS - COOK_OVERHEAD_MS) / COOK_ITEM_MS));
  const oneMs = ovensMs([alone]);
  const best = (fe) => {
    let plan = null;
    let bar = oneMs - alone * OVEN_PIECE_MS;
    for (let n = 2; n <= Math.min(max, ready + craft); n++) {
      for (let pieces = Math.min(raw, OVEN_PIECES * (n - Math.ceil(fe / OVEN_PIECES))); pieces >= COOK_LOT_MIN; pieces--) {
        const shares = lotShares(meats, n, pieces, fe);
        const fuel = shares && lotFuel(pocket, shares.map((s) => s.count), reserve - fe);
        if (!fuel) continue;                                   // pas de feu pour tout, ou trop de sortes : une pièce de moins
        const made = Math.max(0, n - ready);
        const ms = ovensMs(shares.map((s) => s.count), { stand, craft: made });
        const score = ms + fuel.coal * OVEN_COAL_MS - pieces * OVEN_PIECE_MS;
        if (score <= bar - OVEN_GAIN_MS) {
          bar = score;
          plan = { n, craft: made, pieces, iron: fe, loads: shares.map((s, i) => Object.assign(s, { fuel: fuel.loads[i] })), convert: fuel.convert, ms, oneMs };
        }
        break;
      }
    }
    return plan;
  };
  const both = iron > 0 ? best(iron) : null;
  // Trois fers prennent deux fours : s'ils laissaient de quoi refaire un lot de viande, ils attendent leur tour et cuisent après, comme avant.
  return both && raw - both.pieces < COOK_LOT_MIN ? both : best(0);
}

// ─── AVANT DE DESCENDRE AU DIAMANT (25/12, mealTrip.js) ──────────────────────────────────────────
const DIVE_RAW_MIN = 2;
const DIVE_PIECE_MS = 5000;           // laissée crue, une pièce perd seize points sur vingt, dix PV : deux de plus valent une seconde fournée
/** PUR — les outils en bois qu'un meilleur remplace : dix secondes de feu chacun, une pièce. */
function _oldTools(pocket) {
  return pocket.map((i) => i.name).filter((n) => {
    const m = /^wooden_(pickaxe|axe|sword|shovel)$/.exec(n);
    return m && pocket.some((o) => o.name !== n && o.name.endsWith('_' + m[1]));
  });
}

/**
 * PUR — dès deux pièces crues, un four par pièce (cinq au plus), taillés s'il en manque, une fournée. Ils restent là : huit pierres chacun, il en a
 * soixante-quatre. Le lot le plus rentable qui tient dans `maxMs`. Les vieux outils brûlent d'abord : quatorze poches sur cinquante n'avaient ni bois
 * ni charbon en trop, douze en portaient. → comme meatOvensPlan, avec `leave` ; null = ni four, ni feu, ni temps.
 */
function diveOvensPlan({ items = [], stand = 0, craft = 0, reserve = 0, maxMs = COOK_LOT_MAX_MS, max = BATTERY_MAX } = {}) {
  const pocket = _pocket(items);
  const meats = rawMeatStacks(pocket);
  const raw = meats.reduce((s, m) => s + m.count, 0);
  const ready = stand + (pocket.find((i) => i.name === 'furnace') || { count: 0 }).count;
  const tools = _oldTools(pocket);
  const bag = pocket.filter((i) => !tools.includes(i.name));
  const fires = (counts) => {                                  // un outil par part d'une pièce, le reste comme d'habitude
    let t = 0;
    const loads = counts.map((c) => (c === 1 && t < tools.length ? { name: tools[t++], qty: 1 } : null));
    const rest = counts.filter((_, i) => !loads[i]);
    const f = rest.length ? lotFuel(bag, rest, reserve) : { loads: [], convert: [], coal: 0 };
    return f && { loads: loads.map((l) => l || f.loads.shift()), convert: f.convert, coal: f.coal };
  };
  let plan = null;
  let bar = Infinity;
  for (let n = 1; n <= Math.min(max, ready + craft); n++) {
    for (let pieces = Math.min(raw, OVEN_PIECES * n); pieces >= DIVE_RAW_MIN; pieces--) {
      const shares = lotShares(meats, n, pieces, 0);
      const fuel = shares && fires(shares.map((s) => s.count));
      if (!fuel) continue;
      const made = Math.max(0, n - ready);
      const ms = ovensMs(shares.map((s) => s.count), { stand: n, craft: made });
      const score = ms + fuel.coal * OVEN_COAL_MS - pieces * DIVE_PIECE_MS;
      if (ms > maxMs || score >= bar) continue;
      bar = score;
      plan = { n, craft: made, pieces, iron: 0, loads: shares.map((s, i) => Object.assign(s, { fuel: fuel.loads[i] })), convert: fuel.convert, ms, leave: true };
    }
  }
  return plan;
}

module.exports = {
  HEAL_LOT_HP, HEAL_LOT_MIN, HEAL_LOT_MAX, HEAL_TARGET, HEAL_ENOUGH, healReach, healLotPlan, ovensMs, meatOvensPlan, OVEN_TAKE_MS, DIVE_RAW_MIN, diveOvensPlan,
  RAW2COOKED, SATURATION, COOK_LOT_MIN, COOK_PIECE_MIN, COOK_ITEM_MS, COOK_OVERHEAD_MS, COOK_LOT_MAX_MS, COOK_LOT_HARD_MS,
  COOK_FUEL_MARGIN, COOK_FAIL_COOLDOWN_MS, RAW_EAT_HUNGER, RAW_DEFER_MAX_MS,
  isRawMeat, rawMeatStacks, rawMeatCount, ironFuelReserve, cookLotPlan, rawEatAllowed, ateFields,
};
