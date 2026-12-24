'use strict';
// ─── CHASSER POUR UN ÉQUIPIER QUI SE MEURT (23/12) ──────────────────────────────────────────────
// carteC14 : NethBot1 à 0,35 PV, faim 11, rien à manger, muré à y -18 de 10,7 à 20,0 min ; première bouchée à 21,65. NethBot3, complet
// à 11,7, tuait à 13,8 une vache pour lui-même à 34 blocs de la base, en 15 s. Personne n'avait de viande en poche, donc personne
// n'était demandé. 47 agonies de plus de 20 s dans les journaux (121 min) : un équipier à 14 PV ou plus dans 39 d'entre elles.
// Comme à trois sur un serveur : le mourant le dit, UN équipier en état va tuer deux à quatre bêtes près des bases et les lui porte.
// PUR : qui est en détresse, qui y va, où chasser, quand s'arrêter. Câblage : index.js (foodRescueStep).
const { REGEN_FOOD } = require('./reflexes');

const BEAT_FRESH_MS = 60000;
const SELF_HUNT_MS = 60000;           // de jour, il chasse d'abord lui-même : la plupart de ses sorties durent 35 à 110 s
const YIELD_MS = 8000;                // mon armure n'est pas finie : un équipier complet passe d'abord
const STOCK_YIELD_MS = 12000;         // je devrais chasser, un autre a déjà de quoi en poche : à lui
const HEAL_TO = 14;                   // PV visés par le repas (l'appel part sous 12, les grottes rouvrent à 10)
const WANT_MAX = 24;
const TRIP_MAX_MS = 4 * 60000;        // tout compris ; au-delà, un autre prend la suite
const DONE_REST_MS = 60000;
const FAIL_REST_MS = 2 * 60000;
const CUT_REST_MS = 5000;             // un combat m'a arrêté : je reprends, la viande déjà en poche
const HELP_WAIT_MS = 100000;          // un secouriste s'est annoncé : on l'attend caché, au plus
const DUSK_TICK = 11000;              // la nuit tombe avant qu'un blessé ait fini sa chasse
const DUSK_LATE = 12400;              // deux pièces : rentré avant que les monstres soient nombreux
const NIGHT_HERD = 48;
const NIGHT_HERD_IRON = 72;           // carteC15 : trois vaches à 60 blocs de la base, douze secondes de course en armure complète
const DAY_HERD = 80;
const PREY_COST = 40;
const FAIR_MS = 35000;                // de quoi le remettre à 18 de faim, et 35 s de chasse : on y va

/**
 * Ma détresse, publiée dans le battement → 'dying' (hungerFirst.dyingHungry) | 'hurt' (de nuit, trop blessé pour les grottes, sans
 * régénération, et je ne peux pas chasser) | null. Rien de mangeable en poche dans les deux cas.
 */
function distress({ hp, food, points, dying = false, caveOk = true, night = false } = {}) {
  if (!(hp > 0) || points !== 0 || !(food <= REGEN_FOOD)) return null;
  if (dying) return 'dying';
  return night && !caveOk ? 'hurt' : null;
}

/** Le repas qu'il lui faut, en points : `min` le remet à 18 de faim, `want` lui rend aussi ses PV (1,5 point par PV). */
function mealFor({ hp, food } = {}) {
  const min = Math.max(3, 18 - food);
  return { min, want: Math.min(WANT_MAX, Math.max(min + 3, Math.ceil(min + 1.5 * Math.max(0, HEAL_TO - hp)))) };
}

/** 'night' | 'dusk' (elle tombe) | 'late' (elle est presque là) | null. Heure inconnue : null. */
function darkness({ night = false, tod = null } = {}) {
  if (night || !Number.isFinite(tod) || tod < DUSK_TICK || tod >= 13000) return night ? 'night' : null;
  return tod >= DUSK_LATE ? 'late' : 'dusk';
}

/** Ce que je peux lui laisser. Il se meurt, moi non : tout, sauf un repas si j'ai faim moi aussi. */
function giveable({ points = 0, food = 20 } = {}) { return Math.max(0, points - (food >= 10 ? 0 : 6)); }

/**
 * L'équipier à secourir : le mourant d'abord, puis le plus ancien appel. `have` = points que je peux déjà donner (alors rien à chasser) ;
 * `free(m)` = personne d'autre ne s'en charge ; `rest` : nom → pas avant. Pour un blessé qui n'est pas mourant, on ne chasse pas la nuit :
 * seulement un bot complet qui a déjà de quoi.
 * Celui qui a déjà de quoi en poche passe avant celui qui devrait chasser (80 parties : 31 chasses de nuit, 4 nourris, 5 morts).
 * → { to, level, at, min, want, extra, mate } | null. `extra` = le premier repas des autres qui appellent, compté dans `want` : un seul voyage.
 */
function pickDistress({ mates, selfName, now, worn = 0, have = 0, dark = null, rest = new Map(), free = () => true } = {}) {
  const out = [];
  let calls = 0;
  for (const m of mates || []) {
    const s = m && m.sos;
    if (!s || m.name === selfName || m.role === 'mapper' || !(now - m.at < BEAT_FRESH_MS) || rest.get(m.name) > now || !free(m)) continue;
    const meal = mealFor(s);
    const mine = have >= meal.min;
    calls += meal.min;
    if (s.level === 'hurt' && !(mine && worn >= 4)) continue;
    const other = !mine && mates.some((q) => q && q !== m && q.name !== selfName && q.role !== 'mapper' && !q.sos && now - q.at < BEAT_FRESH_MS + 30000 && q.foodStock >= meal.min + 3);
    const wait = (worn >= 4 ? 0 : YIELD_MS) + (dark || mine ? 0 : SELF_HUNT_MS) + (other ? STOCK_YIELD_MS : 0);
    if (now - s.at >= wait) out.push({ to: m.name, level: s.level, at: s.at, ...meal, mate: m });
  }
  out.sort((a, b) => (a.level === b.level ? a.at - b.at : a.level === 'dying' ? -1 : 1));
  if (!out.length) return null;
  const extra = calls - out[0].min;
  return Object.assign(out[0], { extra, want: Math.min(WANT_MAX + 6, out[0].want + extra) });
}

/**
 * En état d'y aller ? null = oui, sinon la raison. De nuit, huit chasses de bots complets à 14 PV ou plus : une seule mort (un défaut
 * devant le creeper, corrigé depuis) ; en dessous, ou avec trois pièces, un bot sur trois finissait mourant à son tour.
 * La viande déjà en poche (`hunt` faux) : vingt secondes de surface à sa base, deux pièces suffisent.
 */
function fitWhy({ hp, worn = 0, armed = false, dark = null, threat = null, hunt = true } = {}) {
  if (Number.isFinite(threat) && threat <= 12) return 'threat';
  if (hunt && !armed) return 'unarmed';
  if (!dark || worn >= 4) return hp >= (dark === 'night' && hunt ? 14 : 12) ? null : 'hurt';
  if (!hunt) return worn < 2 ? 'bare' : hp >= 14 ? null : 'hurt';
  const min = dark === 'dusk' ? 2 : 3;
  return worn < min ? 'bare' : hp >= (dark === 'night' ? 18 : 16) ? null : 'hurt';
}

/**
 * Où chasser ? 'here' (dehors, une bête à portée ou un troupeau connu tout près) ou 'home' (/home safe, puis le troupeau connu) → { from, herd } | null.
 * `near(point, maxDist)` = le troupeau connu le plus proche (huntReach.knownHerdNear) ; `self` = null si je suis sous terre.
 */
function huntGround({ self = null, preyCost = null, safe = null, near = () => null, dark = null, worn = 0 } = {}) {
  const max = !dark ? DAY_HERD : worn >= 4 ? NIGHT_HERD_IRON : NIGHT_HERD;
  if (self && Number.isFinite(preyCost) && preyCost <= PREY_COST) return { from: 'here', herd: null };
  const a = self ? near(self, max) : null;
  const b = safe ? near(safe, max) : null;
  if (a && !(b && b.dist + 16 < a.dist)) return { from: 'here', herd: a };   // /home : 8 s, soit 16 blocs de marche
  return b ? { from: 'home', herd: b } : null;
}

/** On arrête de tuer ? `have` = ce que je peux lui laisser, `foe` = un monstre à ≤ 12 blocs. */
function huntDone({ have = 0, min = 3, want = WANT_MAX, ms = 0, foe = false, moot = false, hp = 20 } = {}) {
  if (moot || hp <= 8 || have >= want) return true;
  return have >= min && (foe || ms >= FAIR_MS);
}

module.exports = { distress, mealFor, darkness, giveable, pickDistress, fitWhy, huntGround, huntDone,
  SELF_HUNT_MS, YIELD_MS, STOCK_YIELD_MS, TRIP_MAX_MS, DONE_REST_MS, FAIL_REST_MS, CUT_REST_MS, HELP_WAIT_MS, WANT_MAX, NIGHT_HERD, NIGHT_HERD_IRON, DAY_HERD };
