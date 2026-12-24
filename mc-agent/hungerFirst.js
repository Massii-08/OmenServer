'use strict';
// LA NOURRITURE D'ABORD (22/12, 9 parties mesurées : perte1/NethBot3, tout1/NethBot1, tout2/NethBot2+3).
// Blessé, poche vide, faim < 18 : plus AUCUN PV ne revient. Le bot repartait miner à 4,6 PV, récupérait
// « à vide » 60 s de suite (`no_regen` ×9) et mourait de faim. Ordre d'un joueur : demander à un coéquipier
// qui a de quoi, aller chasser — et si rien ne vient, reprendre le travail (jamais d'attente sans fin).
// PUR : décisions seulement ; le câblage (présence, /tpa, jet, chasse) vit dans index.js.
const { FOOD_POINTS, foodPoints } = require('./food');
const { REGEN_FOOD } = require('./reflexes');

const HURT_HP = 10;                   // en dessous, une mauvaise rencontre au fond est une mort
const CAVE_HURT_HP = 12;              // sans grotte connue et sous ce seuil, il chasse avant la galerie
const STARVING_FOOD = 4;              // famine : les PV vont tomber, blessé ou pas
const EPISODE_MAX_MS = 6 * 60000;     // un épisode rend la main au bout de 6 min…
const MAX_RUNS = 4;                   // …ou de 4 sorties (troupeau connu), 2 sinon : pas de boucle à vide
const MAX_RUNS_BLIND = 2;
const HOLD_HP = 6;                    // = homewarp.IMMINENT_HP : une flèche de plus et c'est la mort
const DYING_HP = 6;                   // sous 6 PV sans rien pour remonter : plus qu'un seul travail, aller manger…
const DYING_OUT_HP = 10;              // …jusqu'à 10 PV ou 18 de faim
const VAIN_MOVE = 30;                 // un essai sans proie ne se refait pas sur place…
const VAIN_MAX_MS = 5 * 60000;        // …sauf jour levé, bête en vue, ou au bout de 5 min
const NIGHT_WAIT_MAX_MS = 12 * 60000; // une nuit ≈ 9 min : au-delà on rend la main, jamais d'attente à vie
const RELEASE_MS = 10 * 60000;        // relâché : 10 min de travail avant d'y revenir
const WAIT_GIFT_MS = 45000;           // un donneur connu : on l'attend au plus 45 s, puis on chasse
const FOOD_WANT_POINTS = 18;          // de quoi repasser à 18 de faim et garder une bouchée
const DONOR_MIN_POINTS = 18;          // un donneur garde toujours DONOR_KEEP_POINTS ; 24 = 4 vaches crues, jamais atteint en partie
const DONOR_KEEP_POINTS = 12;
const HURT_KEEP_POINTS = 6;           // un repas
const GIFT_MIN_POINTS = 3;            // une pièce de viande crue : en dessous, le trajet ne vaut rien
const ASK_TTL_MS = 5 * 60000;
const MATE_FRESH_MS = 3 * 60000;
const NOT_GIVEN = new Set(['rotten_flesh', 'suspicious_stew']);
const LAST_GIVEN = 'rotten_flesh';    // …sauf à un mourant, après tout le reste (siteD14/NethBot2 32,88 : faim 11 → 19, il régénère)

const GRAZE_POINTS = 12;              // = food.STOCK_POINTS : au-dessus, on ne s'arrête pas
const GRAZE_DIST = 24;                // « au passage » : quelques secondes de détour
const GRAZE_DIST_HUNGRY = 32;         // 14 de faim ou moins : un détour court vaut mieux qu'une expédition plus tard
const GRAZE_HUNGER = 14;
const GRAZE_CLIMB = 2.5;              // un bloc de dénivelé coûte 2,5 blocs de marche (= hunt.CLIMB_COST)
const GRAZE_MIN_Y = 58;
const GRAZE_EVERY_MS = 45000;
const GRAZE_FAIL_MS = 3 * 60000;
const GRAZE_UNARMED = 10;             // à mains nues : seulement une bête à nos pieds
const GRAZE_DAY_MS = 60000;           // temps de chasse au passage par jour, tout compris
const CUT_MARGIN = 4;                 // couper un but en cours : un peu plus près encore qu'entre deux buts
// AVANT LA NUIT (23/12, dep1 : faim 10 à 13-15 min, poche vide, nuit à 11 min ; deux morts de faim). Une nuit sous
// terre coûte ~8 points de faim : sous 26 (faim + réserve), une sortie, une seule, vers le troupeau le plus accessible.
const DUSK_FROM = 8500;               // tick du jour : ~7 min
// 23/12 (sec1 et secp1, six bots) : la sortie de 7 min rentrait bredouille 5 fois sur 6 et rien ne la rejouait. Dès 5 min, outils
// faits, une bête à portée réelle suffit ; deux essais, et un départ avorté (secp1 : 0,1 s) n'en est pas un.
const RESERVE_FROM = 6000;
const RESERVE_COST = 48;
const RESERVE_TRIES = 2;
const RESERVE_GAP_MS = 60000;
const DUSK_TO = 11800;                // après, on ne serait plus rentré avant les monstres (13 000)
const DUSK_NEED = 26;
const DUSK_COST = 64;
const DUSK_HERD_DIST = 110;
// LA BONNE CHASSE (23/12, neuf parties : première viande entre 2 et 22 min, dix à vingt-sept bêtes autour du départ, 79 refus `far`,
// 84 chasses à vide ensuite). Un joueur la fait une fois, l'épée en main, et n'y pense plus de la partie.
const PACK_COST = 64;                 // marche + dénivelé : ~15 s
const PACK_FLAT = 48;
const PACK_TRIES = 2;
const PACK_GAP_MS = 60000;
const PACK_POINTS = 20;               // trois ou quatre vaches
const DONOR_MEALS = 3;                // en armure complète, on ne repart ni aider ni miner avec moins de trois aliments
const DONOR_TRIES = 3;
const NIGHT_HUNGRY = 6;               // armure complète, la nuit : 10 sorties relevées entre 7 et 17 de faim, aucune viande, deux morts
const DAWN_TICK = 23200;              // fin de la nuit ; les monstres ne brûlent qu'un peu après, il en reste jusqu'au soleil levé (24 000)
const NIGHT_FAMINE = 4;
const NIGHT_NEAR = 32;
const NIGHT_BITE_COST = 16;

const _n = (v) => typeof v === 'number' && Number.isFinite(v);

/** Le bot est-il dans l'impasse (rien en poche, plus de régénération, blessé ou affamé) ?
 *  `deep` : galerie choisie faute de grotte — entre 10 et 12 PV il y passait des minutes sans jamais guérir. */
function needsFoodFirst({ health, food, points, deep } = {}) {
  if (!_n(health) || !_n(food) || !_n(points) || !(health > 0)) return false;   // donnée absente ≠ zéro
  if (points > 0) return false;                                                // au filet « manger » d'agir
  const hurt = deep ? health < CAVE_HURT_HP : health <= HURT_HP;
  return food <= STARVING_FOOD || (hurt && food <= REGEN_FOOD);
}

/** Demande publiée dans le battement : poche vide et vraie faim, ou blessé sans régénération possible (rdvp1/NethBot3 : 0,99 PV, faim 16). */
function wantsFood({ health, food, points } = {}) {
  if (!_n(food) || points !== 0) return false;
  return food <= 10 || (_n(health) && health > 0 && health < 14 && food <= REGEN_FOOD);
}

/**
 * escp1/NethBot2 (23/12) : 1 PV, faim 12, poche vide ; `help_mountain`, `furnace`, `iron_ore`, puis une chute de 7 blocs.
 * Sous 6 PV sans régénération possible, ni mine, ni four, ni montagne : manger d'abord. `was` = déjà dans ce mode.
 */
function dyingHungry({ health, food, points, was } = {}) {
  if (!_n(health) || !_n(food) || !_n(points) || !(health > 0) || points > 0 || food > REGEN_FOOD) return false;
  return was === true ? health < DYING_OUT_HP : health <= DYING_HP;
}

/** Le dernier essai n'a rien trouvé à chasser : rien n'a changé depuis ? v = { at, x, z, day }, s = { pos, day, preyInView, now }. */
function vainStill(v, s = {}) {
  if (!v || !s.pos || s.preyInView === true || v.day !== s.day || s.now - v.at >= VAIN_MAX_MS) return false;
  return Math.hypot(s.pos.x - v.x, s.pos.z - v.z) < VAIN_MOVE;
}

/**
 * PV critiques, plus de régénération, nuit (perte2/NethBot2 : 2,16 PV remonté de nuit, tué par le 1er
 * squelette, tout l'équipement perdu) → ni surface ni minage : on attend l'aube muré. La faim ne baisse
 * presque pas à l'arrêt. Faim à 0 : attendre tue aussi → on sort quand même.
 */
function nightHold({ health, food, isNight } = {}) {
  return isNight === true && _n(health) && _n(food) && health > 0 && health <= HOLD_HP && food > 0 && food <= REGEN_FOOD;
}

const MAX_STILL_TRIPS = 3;             // expéditions de suite sans avoir fait un pas (carteC2 : seize en 80 s)
const MINE_THREAT_DIST = 8;            // un monstre tout près : on mure d'abord…
const MINE_SEAL_MS = 30000;            // …trente secondes au plus, puis on creuse ailleurs

/**
 * Blessé à jeun, de nuit, SOUS TERRE et pioche en main (23/12) : attendre ne rend aucun PV, il mine galerie fermée.
 * La sortie nourriture, elle, attend toujours l'aube. s = { need, barred (la nuit interdit la sortie), underground, hasPick, threatDist, heldMs }
 */
function nightMine(s = {}) {
  if (!s.need || !s.barred || !s.underground || !s.hasPick) return false;
  const near = _n(s.threatDist) && s.threatDist <= MINE_THREAT_DIST;
  return !near || (Number(s.heldMs) || 0) >= MINE_SEAL_MS;
}

/**
 * Un pas. s = { need, now, since, runs, askedAt, releasedAt, donor: nom|null, herdKnown, blocked (nuit sans armure) }
 * → 'none' | 'ask' | 'wait_gift' | 'hold' (abri jusqu'à l'aube, `nightHold` + `heldMs`) | 'food_run' | 'release' (fin d'épisode : on retourne travailler)
 * `dying` (dyingHungry) : jamais 'none' ni 'release' — 'rest' : une pause, puis on repart chercher. `vain` : vainStill.
 */
function hungerFirstStep(s = {}) {
  if (!s.need) return 'none';
  const now = s.now;
  const dying = s.dying === true;
  const over = dying ? 'rest' : 'release';
  if (!dying && _n(s.releasedAt) && s.releasedAt > 0 && now - s.releasedAt < RELEASE_MS) return 'none';
  const held = Number(s.heldMs) || 0;
  const age = _n(s.since) && s.since > 0 ? now - s.since - held : 0;   // l'attente de l'aube ne compte pas
  if (age >= EPISODE_MAX_MS) return over;
  if (s.donor) {
    if (!(s.askedAt > 0) || now - s.askedAt >= ASK_TTL_MS) return 'ask';
    if (now - s.askedAt < WAIT_GIFT_MS) return 'wait_gift';
  }
  if (s.nightMine && !dying) return 'none';             // sous terre, pioche en main : miner vaut mieux qu'attendre
  const waited = dying && held >= NIGHT_WAIT_MAX_MS;    // l'aube n'est jamais venue : on sort manger quand même
  if (s.nightHold && !waited) return held < NIGHT_WAIT_MAX_MS ? 'hold' : 'release';
  if (s.blocked && !waited) return dying ? 'rest' : 'none';   // nu de nuit : la discipline de nuit décide, pas nous
  if ((Number(s.stillTrips) || 0) >= MAX_STILL_TRIPS) return over;   // le chemin est bouché : recommencer n'y changera rien
  if ((Number(s.runs) || 0) >= (s.herdKnown ? MAX_RUNS : MAX_RUNS_BLIND)) return over;
  if (s.vain) return dying ? 'rest' : 'none';
  return 'food_run';
}

const _fresh = (m, now) => _n(m.at) && now - m.at <= MATE_FRESH_MS;

/** Points de faim que je donnerais vraiment (carte ou liste, comme foodPoints). La chair putréfiée me nourrit, moi, mais un don ordinaire
 *  la garde : comptée, elle faisait partir un /tpa pour jeter zéro objet (siteB2/NethBot1 7,84 ; siteC2/NethBot3 9,40, NethBot2 10,34). */
function givablePoints(inv) {
  const items = Array.isArray(inv) ? inv : Object.entries(inv || {}).map(([name, count]) => ({ name, count }));
  return foodPoints(items.filter((i) => i && !NOT_GIVEN.has(i.name)));
}

/** Ce qu'il donnerait, d'après son battement ; `foodStock` (tout ce qu'il a) s'il ne publie pas encore `foodGive`. */
const _gives = (m) => Number(m.foodGive != null ? m.foodGive : m.foodStock);

/** Le coéquipier frais le mieux fourni (≥ DONOR_MIN_POINTS en vivres qui se donnent) | null. */
function pickFoodDonor({ mates, selfName, now, hurt } = {}) {
  const min = hurt === true ? HURT_KEEP_POINTS + GIFT_MIN_POINTS : DONOR_MIN_POINTS;   // cloué et blessé : même un repas (cf. givable)
  let best = null;
  for (const m of mates || []) {
    if (!m || !m.name || m.name === selfName || !_fresh(m, now) || m.foodWant > 0) continue;
    if (!(_gives(m) >= min)) continue;
    if (!best || _gives(m) > _gives(best)) best = m;
  }
  return best ? best.name : null;
}

/** Ce que je peux laisser. Un blessé cloué sur place (`pinned: 'hurt'`) passe avant ma réserve : repu, je donne tout, sinon je garde un repas. */
function givable({ points, food, hurt } = {}) {
  const p = Number(points) || 0;
  if (hurt) return Math.max(0, p - (_n(food) && food > REGEN_FOOD ? 0 : HURT_KEEP_POINTS));
  return p >= DONOR_MIN_POINTS ? p - DONOR_KEEP_POINTS : 0;
}

/** Donneur : le blessé d'abord, puis la demande la plus ancienne que je peux servir → { to, points } | null. `items` = ma poche, `food` = ma faim.
 *  Aucun voyage si l'arrondi ne laisse partir aucune pièce (quatre points à donner, des pains à cinq). */
function pickFoodGift({ mates, selfName, now, items, points = givablePoints(items), skip, food } = {}) {
  let best = null;
  const hurt = (m) => m.pinned === 'hurt';
  const share = (m) => givable({ points, food, hurt: hurt(m) });
  for (const m of mates || []) {
    if (!m || !m.name || m.name === selfName || !_fresh(m, now)) continue;
    if (!(m.foodWant > 0) || !_n(m.foodAt) || now - m.foodAt >= ASK_TTL_MS || (skip && skip.has(m.name))) continue;
    if (share(m) < GIFT_MIN_POINTS || (items && !foodTossPlan(items, Math.min(m.foodWant, share(m))).length)) continue;
    if (!best || (hurt(m) && !hurt(best)) || (hurt(m) === hurt(best) && m.foodAt < best.foodAt)) best = m;
  }
  return best ? { to: String(best.name), points: Math.min(best.foodWant, share(best)) } : null;
}

/** Piles à jeter pour ~`points` de faim, sans jamais dépasser ce que le donneur garde. Le plus nourrissant d'abord.
 *  `min` > 0 = SECOURS, le repas qu'il faut à un mourant (foodRescue.mealFor) : la chair putréfiée part aussi, en dernier, et l'arrondi passe
 *  au-dessus jusqu'à `min` (trois points demandés, un steak en poche : rien ne partait). Avec de quoi, `min` est toujours atteint. */
function foodTossPlan(items, points, min = 0) {
  let left = Number(points) || 0;
  let due = Number(min) || 0;
  const sos = due > 0;
  const rank = (i) => (i.name === LAST_GIVEN ? 0 : FOOD_POINTS[i.name]);
  const out = [];
  const ok = (items || []).filter((i) => i && i.count > 0 && FOOD_POINTS[i.name] > 0 && (!NOT_GIVEN.has(i.name) || (sos && i.name === LAST_GIVEN)))
    .sort((a, b) => rank(b) - rank(a));
  for (const it of ok) {
    const p = FOOD_POINTS[it.name];
    const n = Math.min(it.count, Math.max(Math.floor(left / p), Math.ceil(due / p)));
    if (n <= 0) continue;
    out.push({ type: it.type, name: it.name, count: n });
    left -= n * p;
    due -= n * p;
  }
  return out;
}

/**
 * Une bête à deux pas, de jour, en surface, sans hostile : deux coups d'épée maintenant évitent une expédition.
 * → null (on y va) ou la RAISON du refus : ce refus muet a caché toute une partie sans une seule chasse au passage.
 * `cut` : il faudrait couper le but en cours.
 */
function grazeWhy({ points, y, isDay, preyDist, preyDy, food, hostileDist, armed, lastAt, lastOk, now, spentMs, cut } = {}) {
  if (!_n(points) || points >= GRAZE_POINTS) return 'stocked';
  if (!_n(y) || y < GRAZE_MIN_Y) return 'underground';
  if (isDay !== true) return 'night';
  if (!_n(preyDist)) return 'no_prey';
  const reach = armed !== true ? GRAZE_UNARMED : (_n(food) && food <= GRAZE_HUNGER ? GRAZE_DIST_HUNGRY : GRAZE_DIST) - (cut ? CUT_MARGIN : 0);
  if (preyDist + (_n(preyDy) ? GRAZE_CLIMB * Math.abs(preyDy) : 0) > reach) return armed !== true ? 'unarmed' : 'far';   // perchée = pas « à côté »
  if (_n(hostileDist) && hostileDist <= 12) return 'hostile';
  if (_n(spentMs) && spentMs >= GRAZE_DAY_MS) return 'budget';
  if (lastAt > 0 && now - lastAt < (lastOk ? GRAZE_EVERY_MS : GRAZE_FAIL_MS)) return 'cooldown';
  return null;
}
function grazeNow(s) { return grazeWhy(s) === null; }

/** La réserve avant la nuit : null (on sort, deux fois au plus) ou la raison du refus. `cost` = bête en vue, `herdDist` = troupeau mémorisé. */
function duskWhy({ tod, isDay, tries = 0, lastAt = 0, now, points, food, y, hostileDist, armed, cost, herdDist } = {}) {
  if (!_n(tod) || tod < RESERVE_FROM || tod > DUSK_TO || isDay !== true) return 'not_dusk';
  if (tries >= RESERVE_TRIES) return 'done';
  if (lastAt > 0 && now - lastAt < RESERVE_GAP_MS) return 'cooldown';
  if (!_n(points) || !_n(food) || points + food >= DUSK_NEED) return 'stocked';
  if (!_n(y) || y < GRAZE_MIN_Y) return 'underground';
  if (armed !== true) return 'unarmed';
  if (_n(hostileDist) && hostileDist <= 12) return 'hostile';
  if (tod < DUSK_FROM) return _n(cost) && cost <= RESERVE_COST ? null : 'far';   // de jour : pas d'expédition
  if (_n(cost) && cost <= DUSK_COST) return null;
  return _n(herdDist) && herdDist <= DUSK_HERD_DIST ? null : 'far';
}

/**
 * Une vraie chasse, de jour, avant le reste → null, ou la raison du refus.
 * Début de journée : un troupeau (≥ 2 bêtes) à portée, deux essais ; sur le départ pour le fer de montagne (`iron`), tout proche seulement. Complet (`worn` ≥ 4) avec moins de trois aliments : aussi une
 * bête seule ou le troupeau mémorisé (escp1/NethBot2 : 4 pièces à 24,6 min, rien en poche, reparti en montagne, mort de faim à 44,7).
 */
function packWhy({ isDay, tod, armed, y, hostileDist, cost, flat, group, herdDist, tries = 0, lastAt = 0, now, worn = 0, meals = 0, aid = false, iron = false } = {}) {
  const donor = worn >= 4;
  if (donor && aid) return 'aid_first';                                // un équipier attend son fer et ma faim peut attendre (index.aidOverMeal)
  if (donor && meals >= DONOR_MEALS) return 'stocked';
  if (isDay !== true) return 'night';
  if (!donor && !(_n(tod) && tod < DUSK_FROM)) return 'late';           // ensuite, c'est la réserve du soir
  if (!_n(y) || y < GRAZE_MIN_Y) return 'underground';
  if (armed !== true) return 'unarmed';
  if (tries >= (donor ? DONOR_TRIES : PACK_TRIES)) return 'done';
  if (lastAt > 0 && now - lastAt < PACK_GAP_MS) return 'cooldown';
  if (_n(hostileDist) && hostileDist <= 12) return 'hostile';
  if (_n(cost) && cost <= (iron && !donor ? GRAZE_DIST_HUNGRY : PACK_COST) && (donor || (_n(flat) && flat <= PACK_FLAT && group >= 2))) return null;
  return donor && _n(herdDist) && herdDist <= DUSK_HERD_DIST ? null : 'far';
}

/**
 * De nuit : chasser en surface, complet et en forme, à 6 de faim ou moins ; sinon en vraie famine seulement, vers une bête toute proche (ou à l'agonie).
 * Complet mais blessé, pareil (carteE1/NethBot1, 14,6 min : 9 PV, faim 14, remonté chasser un poulet entre deux squelettes, mort 50 s après).
 */
function nightHuntOk({ worn, food, cost, health } = {}) {
  if (!_n(food)) return false;
  if (worn >= 4 && !(health <= HURT_HP)) return food <= NIGHT_HUNGRY;
  return food <= 1 || (food <= NIGHT_FAMINE && _n(cost) && cost <= NIGHT_NEAR);
}

/**
 * Blessé, à jeun, de nuit, pas encore terré : une bête à quelques pas et personne autour → deux coups d'épée valent
 * mieux qu'une nuit entière sans régénération. Sous 3 PV on ne sort plus.
 */
function nightBiteOk({ hp, cost, threatDist, armed, lastAt, now } = {}) {
  return _n(hp) && hp >= 3 && armed === true && _n(cost) && cost <= NIGHT_BITE_COST
    && !(_n(threatDist) && threatDist <= 24) && !(lastAt > 0 && now - lastAt < 2 * 60000);
}

/** Sortie bredouille : même endroit = mêmes bêtes injoignables. On attend, sauf si on a bougé. */
/** Petit matin, blessé (≤ 10 PV) : la nuit n'est pas finie pour lui. */
function hurtDawn({ hp, tod } = {}) {
  return _n(hp) && hp <= HURT_HP && _n(tod) && tod % 24000 > DAWN_TICK;
}

function sterileHere({ at, pos, from, now, food } = {}) {
  if (!(at > 0) || !pos || !from) return false;
  if (now - at >= (_n(food) && food <= STARVING_FOOD ? 90000 : 3 * 60000)) return false;
  return Math.hypot(pos.x - from.x, pos.z - from.z) < 32;
}

module.exports = {
  MAX_STILL_TRIPS, nightMine, MINE_THREAT_DIST, MINE_SEAL_MS, dyingHungry, vainStill, DYING_HP, DYING_OUT_HP, VAIN_MOVE, VAIN_MAX_MS,
  packWhy, PACK_COST, PACK_POINTS, DONOR_MEALS,
  needsFoodFirst, wantsFood, nightHold, hungerFirstStep, pickFoodDonor, pickFoodGift, givablePoints, foodTossPlan, grazeNow, grazeWhy, duskWhy, nightHuntOk, hurtDawn, nightBiteOk, givable, sterileHere,
  HURT_HP, HOLD_HP, NIGHT_WAIT_MAX_MS, EPISODE_MAX_MS, MAX_RUNS, MAX_RUNS_BLIND, RELEASE_MS, WAIT_GIFT_MS, FOOD_WANT_POINTS, DONOR_MIN_POINTS,
  DONOR_KEEP_POINTS, ASK_TTL_MS, GRAZE_DIST, GRAZE_EVERY_MS, GRAZE_FAIL_MS, GRAZE_POINTS, GRAZE_DIST_HUNGRY, GRAZE_HUNGER, DUSK_COST, DUSK_FROM,
};
