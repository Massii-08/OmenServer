'use strict';
// DES PROVISIONS AVANT LA PREMIÈRE DESCENTE AU DIAMANT (25/12). Décisions PURES ; les gestes sont dans index.js (mealTripStep).
//
// 18 robots, 643 min au fond : 64 min à chercher à manger, 211 repas dont 25 cuits. Sous 18 de faim il regagne 1,5 PV par minute au lieu de
// 3,1 et remonte à la base deux fois plus souvent. Les cartes où la descente part déjà sous terre n'ont jamais eu de chasse : poche vide.
// Un joueur complet emporte trois ou quatre viandes cuites. C'est une minute, et elle ne se paie qu'une fois par vie.
const { FOOD_POINTS } = require('./food');
const { SATURATION, RAW2COOKED, isRawMeat } = require('./cookMeat');

const MEAL_LOW = 40;                 // valeur (mealValue) sous laquelle il va en chercher
const MEAL_PIECES = 5;               // cinq fours, et plus de 60 de valeur quelle que soit la bête (cinq poulets cuits : 66) : la chasse s'arrête
const MEAL_RAW = 2;                  // dès deux pièces crues, il cuit avant de descendre
const MEAL_REACH = 64;               // la première bête : au-delà d'un effort de 64, une sur trente est prise (huntReach)
const MEAL_NEXT = 16;                // les suivantes : à seize blocs de la dernière
const MEAL_FOE = 12;
const MEAL_HP = 6;                   // en dessous, le soin d'abord
const MEAL_MATE_FOOD = 14;           // assez de faim pour rejoindre l'équipier du fond (joinDeep)
const MEAL_Y = 45;                   // la surface, comme runGoalSkill et foodGate
const MEAL_SURFACE_MS = 60000;
const MEAL_DEEP_MS = 100000;         // /home aller et retour compris
const MEAL_COOK_MS = 25000;          // tailler, poser, une fournée de dix secondes, vider
const MEAL_BACK_MS = 10000;          // le /home du retour
const MEAL_SAY_MS = 60000;
const MEND_HP = 10;                  // sous dix PV, pas de redescente par /home
const MEND_TO_HP = 14;               // 31 redescentes : en dessous, 7 sur 16 sont remontés dans les deux minutes ; au-dessus, 2 sur 15
const MEND_MS = 45000;
const MEND_REFUSALS = 3;             // refus de suite sans un PV de gagné : attendre ne rapporte plus rien (un robot est resté une heure à 2 PV)
const NIGHT_FROM = 12800;            // les bornes de shelter.isNightTime
const NIGHT_TO = 23200;

const COOKED = new Set(Object.values(RAW2COOKED));
const LEAN = new Set(['cod', 'salmon', 'tropical_fish']);        // poisson cru : presque pas de saturation

/** La poche, carte {nom: quantité} ou liste [{name, count}] → [[nom, quantité]] de ce qui se mange. */
function meals(inv) {
  const all = Array.isArray(inv) ? inv.filter(Boolean).map((i) => [i.name, i.count]) : Object.entries(inv || {});
  return all.filter(([n, c]) => Object.prototype.hasOwnProperty.call(FOOD_POINTS, n) && c > 0);
}

function pieceValue(name) {
  const points = FOOD_POINTS[name];
  if (name === 'rotten_flesh') return points;                    // l'effet Faim reprend le reste
  const k = LEAN.has(name) ? 0.2 : isRawMeat(name) || name === 'potato' ? 0.6 : 1.2;
  return points + (SATURATION[name] || k * points);
}

/** PUR — ce que la poche rend, faim + saturation (1,5 point = 1 PV). `cooked` : le cru compté cuit, puisqu'il passe au four avant la descente. */
function mealValue(inv, { cooked = false } = {}) {
  const v = meals(inv).reduce((s, [n, c]) => s + c * pieceValue(cooked && RAW2COOKED[n] ? RAW2COOKED[n] : n), 0);
  return Math.round(v * 10) / 10;
}

/** PUR — pièces de viande en poche : { raw, all }. */
function mealPieces(inv) {
  const n = (ok) => meals(inv).reduce((s, [name, c]) => s + (ok(name) ? c : 0), 0);
  const raw = n(isRawMeat);
  return { raw, all: raw + n((name) => COOKED.has(name)) };
}

/** PUR — plafond de l'étape, tout compris, selon l'endroit d'où il part. */
function mealCap(y) { return y >= MEAL_Y ? MEAL_SURFACE_MS : MEAL_DEEP_MS; }

/** PUR — temps de jour restant (ms) ; 0 la nuit ou si l'heure est inconnue. */
function mealDayLeftMs(tod) {
  if (!(typeof tod === 'number' && Number.isFinite(tod))) return 0;
  const t = tod > NIGHT_TO ? tod - 24000 : tod;
  return Math.max(0, NIGHT_FROM - t) * 50;
}

/** PUR — temps pour la chasse : le plafond moins ce qui est passé, la cuisson et le retour. */
function mealHuntMs({ y, spentMs = 0 }) {
  return Math.max(0, mealCap(y) - spentMs - MEAL_COOK_MS - (y >= MEAL_Y ? 0 : MEAL_BACK_MS));
}

/**
 * PUR — pourquoi ne pas aller aux provisions maintenant ? null = il y va.
 * s = { done (déjà fait dans cette vie), worn, pick, value (mealValue, le cru compté cuit), busy, aid (un équipier attend son fer), hp, food, y,
 *       day, leftMs (mealDayLeftMs), hunted (grazeStep sort d'ici), home (la base en surface), camped, foe (le plus proche, en surface),
 *       prey ('prey' | 'herd' | null), mate (un /tpa vers un équipier du fond est possible) }. Les quatre derniers coûtent une lecture : une fois, à la fin.
 */
function mealTripWhy(s = {}) {
  if (s.done) return 'done';
  if (!(s.worn >= 4)) return 'armor';
  if (!s.pick) return 'no_pick';
  if (s.value >= MEAL_LOW) return 'stocked';
  if (s.busy) return 'busy';
  if (s.aid) return 'aid_first';
  if (!(s.hp > MEAL_HP)) return 'hurt';
  if (s.day !== true) return 'night';
  if (!(s.leftMs >= mealHuntMs({ y: s.y }))) return 'late';     // les fours et le retour tiennent dans le crépuscule
  if (s.y >= MEAL_Y) {
    if (s.hunted) return 'hunted';
    const foe = s.foe;
    if (foe != null && foe <= MEAL_FOE) return 'hostile';
  } else {
    if (!s.home) return 'no_home';
    if (s.camped) return 'camped';
  }
  if (!s.prey) return 'no_prey';
  if (s.food >= MEAL_MATE_FOOD && s.mate) return 'mate_deep';
  return null;
}

/** PUR — ce qui arrête la chasse en route : un monstre, la nuit, le temps ; null = il continue. */
function mealStop({ foe = null, tod = null, leftMs = 0 } = {}) {
  if (foe != null && foe <= MEAL_FOE) return 'hostile';
  if (tod >= NIGHT_FROM && tod <= NIGHT_TO) return 'night';
  return leftMs > 0 ? null : 'time';
}

/**
 * PUR — redescendre par /home maintenant ? 'go' | 'mend' (il mange et attend) | 'eat' (la faim coupe le soin et la poche est vide : un repas d'abord) |
 * 'spent' (blessé, mais rien ne revient : il y va). PV inconnus : 'go'.
 */
function diveMend({ hp, food, points = 0, refused = 0 } = {}) {
  if (!(hp < MEND_HP)) return 'go';
  if (refused >= MEND_REFUSALS) return 'spent';
  return food >= 18 || points > 0 ? 'mend' : 'eat';
}

module.exports = {
  MEAL_LOW, MEAL_PIECES, MEAL_RAW, MEAL_REACH, MEAL_NEXT, MEAL_FOE, MEAL_HP, MEAL_MATE_FOOD, MEAL_Y,
  MEAL_SURFACE_MS, MEAL_DEEP_MS, MEAL_COOK_MS, MEAL_BACK_MS, MEAL_SAY_MS, MEND_HP, MEND_TO_HP, MEND_MS,
  mealValue, mealPieces, mealCap, mealDayLeftMs, mealHuntMs, mealTripWhy, mealStop, diveMend,
};
