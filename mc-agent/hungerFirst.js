'use strict';
// LA NOURRITURE D'ABORD (22/12, 9 parties mesurées : perte1/NethBot3, tout1/NethBot1, tout2/NethBot2+3).
// Blessé, poche vide, faim < 18 : plus AUCUN PV ne revient. Le bot repartait miner à 4,6 PV, récupérait
// « à vide » 60 s de suite (`no_regen` ×9) et mourait de faim. Ordre d'un joueur : demander à un coéquipier
// qui a de quoi, aller chasser — et si rien ne vient, reprendre le travail (jamais d'attente sans fin).
// PUR : décisions seulement ; le câblage (présence, /tpa, jet, chasse) vit dans index.js.
const { FOOD_POINTS } = require('./food');
const { REGEN_FOOD } = require('./reflexes');

const HURT_HP = 10;                   // en dessous, une mauvaise rencontre au fond est une mort
const STARVING_FOOD = 4;              // famine : les PV vont tomber, blessé ou pas
const EPISODE_MAX_MS = 6 * 60000;     // un épisode rend la main au bout de 6 min…
const MAX_RUNS = 4;                   // …ou de 4 sorties (troupeau connu), 2 sinon : pas de boucle à vide
const MAX_RUNS_BLIND = 2;
const HOLD_HP = 6;                    // = homewarp.IMMINENT_HP : une flèche de plus et c'est la mort
const NIGHT_WAIT_MAX_MS = 12 * 60000; // une nuit ≈ 9 min : au-delà on rend la main, jamais d'attente à vie
const RELEASE_MS = 10 * 60000;        // relâché : 10 min de travail avant d'y revenir
const WAIT_GIFT_MS = 45000;           // un donneur connu : on l'attend au plus 45 s, puis on chasse
const FOOD_WANT_POINTS = 18;          // de quoi repasser à 18 de faim et garder une bouchée
const DONOR_MIN_POINTS = 24;          // un donneur garde toujours DONOR_KEEP_POINTS
const DONOR_KEEP_POINTS = 12;
const ASK_TTL_MS = 5 * 60000;
const MATE_FRESH_MS = 3 * 60000;
const NOT_GIVEN = new Set(['rotten_flesh', 'suspicious_stew']);

const GRAZE_POINTS = 12;              // = food.STOCK_POINTS : au-dessus, on ne s'arrête pas
const GRAZE_DIST = 24;                // « au passage » : quelques secondes de détour
const GRAZE_DIST_HUNGRY = 32;         // 14 de faim ou moins : un détour court vaut mieux qu'une expédition plus tard
const GRAZE_HUNGER = 14;
const GRAZE_CLIMB = 2.5;              // un bloc de dénivelé coûte 2,5 blocs de marche (= hunt.CLIMB_COST)
const GRAZE_MIN_Y = 58;
const GRAZE_EVERY_MS = 45000;
const GRAZE_FAIL_MS = 3 * 60000;

const _n = (v) => typeof v === 'number' && Number.isFinite(v);

/** Le bot est-il dans l'impasse (rien en poche, plus de régénération, blessé ou affamé) ? */
function needsFoodFirst({ health, food, points } = {}) {
  if (!_n(health) || !_n(food) || !_n(points) || !(health > 0)) return false;   // donnée absente ≠ zéro
  if (points > 0) return false;                                                // au filet « manger » d'agir
  return food <= STARVING_FOOD || (health <= HURT_HP && food <= REGEN_FOOD);
}

/**
 * PV critiques, plus de régénération, nuit (perte2/NethBot2 : 2,16 PV remonté de nuit, tué par le 1er
 * squelette, tout l'équipement perdu) → ni surface ni minage : on attend l'aube muré. La faim ne baisse
 * presque pas à l'arrêt. Faim à 0 : attendre tue aussi → on sort quand même.
 */
function nightHold({ health, food, isNight } = {}) {
  return isNight === true && _n(health) && _n(food) && health > 0 && health <= HOLD_HP && food > 0 && food <= REGEN_FOOD;
}

/**
 * Un pas. s = { need, now, since, runs, askedAt, releasedAt, donor: nom|null, herdKnown, blocked (nuit sans armure) }
 * → 'none' | 'ask' | 'wait_gift' | 'hold' (abri jusqu'à l'aube, `nightHold` + `heldMs`) | 'food_run' | 'release' (fin d'épisode : on retourne travailler)
 */
function hungerFirstStep(s = {}) {
  if (!s.need) return 'none';
  const now = s.now;
  if (_n(s.releasedAt) && s.releasedAt > 0 && now - s.releasedAt < RELEASE_MS) return 'none';
  const held = Number(s.heldMs) || 0;
  const age = _n(s.since) && s.since > 0 ? now - s.since - held : 0;   // l'attente de l'aube ne compte pas
  if (age >= EPISODE_MAX_MS) return 'release';
  if (s.donor) {
    if (!(s.askedAt > 0) || now - s.askedAt >= ASK_TTL_MS) return 'ask';
    if (now - s.askedAt < WAIT_GIFT_MS) return 'wait_gift';
  }
  if (s.nightHold) return held < NIGHT_WAIT_MAX_MS ? 'hold' : 'release';
  if (s.blocked) return 'none';                         // nu de nuit : la discipline de nuit décide, pas nous
  if ((Number(s.runs) || 0) >= (s.herdKnown ? MAX_RUNS : MAX_RUNS_BLIND)) return 'release';
  return 'food_run';
}

const _fresh = (m, now) => _n(m.at) && now - m.at <= MATE_FRESH_MS;

/** Le coéquipier frais le mieux fourni (≥ DONOR_MIN_POINTS, champ `foodStock` de sa présence) | null. */
function pickFoodDonor({ mates, selfName, now } = {}) {
  let best = null;
  for (const m of mates || []) {
    if (!m || !m.name || m.name === selfName || !_fresh(m, now) || m.foodWant > 0) continue;
    if (!(Number(m.foodStock) >= DONOR_MIN_POINTS)) continue;
    if (!best || m.foodStock > best.foodStock) best = m;
  }
  return best ? best.name : null;
}

/** Donneur : la demande la plus ancienne que je peux servir → { to, points } | null. */
function pickFoodGift({ mates, selfName, now, points, skip } = {}) {
  if (!(Number(points) >= DONOR_MIN_POINTS)) return null;
  let best = null;
  for (const m of mates || []) {
    if (!m || !m.name || m.name === selfName || !_fresh(m, now)) continue;
    if (!(m.foodWant > 0) || !_n(m.foodAt) || now - m.foodAt >= ASK_TTL_MS || (skip && skip.has(m.name))) continue;
    if (!best || m.foodAt < best.foodAt) best = m;
  }
  return best ? { to: String(best.name), points: Math.min(best.foodWant, points - DONOR_KEEP_POINTS) } : null;
}

/** Piles à jeter pour ~`points` de faim, sans jamais dépasser ce que le donneur garde. Le plus nourrissant d'abord. */
function foodTossPlan(items, points) {
  let left = Number(points) || 0;
  const out = [];
  const ok = (items || []).filter((i) => i && i.count > 0 && FOOD_POINTS[i.name] > 0 && !NOT_GIVEN.has(i.name))
    .sort((a, b) => FOOD_POINTS[b.name] - FOOD_POINTS[a.name]);
  for (const it of ok) {
    const n = Math.min(it.count, Math.floor(left / FOOD_POINTS[it.name]));
    if (n <= 0) continue;
    out.push({ type: it.type, name: it.name, count: n });
    left -= n * FOOD_POINTS[it.name];
  }
  return out;
}

/** Une bête à deux pas, de jour, en surface, sans hostile : deux coups d'épée maintenant évitent une expédition. */
function grazeNow({ points, y, isDay, preyDist, preyDy, food, hostileDist, armed, lastAt, lastOk, now } = {}) {
  if (!_n(points) || points >= GRAZE_POINTS) return false;
  if (!_n(y) || y < GRAZE_MIN_Y || isDay !== true || armed !== true) return false;
  const reach = _n(food) && food <= GRAZE_HUNGER ? GRAZE_DIST_HUNGRY : GRAZE_DIST;
  if (!_n(preyDist) || preyDist + (_n(preyDy) ? GRAZE_CLIMB * Math.abs(preyDy) : 0) > reach) return false;   // perchée = pas « à côté »
  if (_n(hostileDist) && hostileDist <= 12) return false;
  return !(lastAt > 0 && now - lastAt < (lastOk ? GRAZE_EVERY_MS : GRAZE_FAIL_MS));
}

module.exports = {
  needsFoodFirst, nightHold, hungerFirstStep, pickFoodDonor, pickFoodGift, foodTossPlan, grazeNow,
  HURT_HP, HOLD_HP, NIGHT_WAIT_MAX_MS, EPISODE_MAX_MS, MAX_RUNS, MAX_RUNS_BLIND, RELEASE_MS, WAIT_GIFT_MS, FOOD_WANT_POINTS, DONOR_MIN_POINTS,
  DONOR_KEEP_POINTS, ASK_TTL_MS, GRAZE_DIST, GRAZE_EVERY_MS, GRAZE_FAIL_MS,
};
