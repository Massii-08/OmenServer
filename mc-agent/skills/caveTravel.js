'use strict';
// UN TRAJET VERS UN MINERAI VA AU BOUT, OU S'ARRÊTE VITE (23/12). Mesuré sur 7 parties (507 min-bot) : 155 min de
// `iron_cave`, dont 55 en essais ratés. Trois causes, toutes chez nous :
//   - une alerte d'une seconde (creeper, duel, échange) finissait l'essai ; relancé sous la MÊME alerte, il échouait encore
//     (carteC3/NethBot3 : 3 échecs en 22 s sous un seul verrou d'échange → 12 min sans grotte) ;
//   - notre propre échéance passait pour un vol du but (« The goal was changed ») : galerie de secours interdite, essai
//     compté « interrompu » (carteB9/NethBot3 : 137 s, aucun événement) ;
//   - 60 s fixes : trop court pour un trajet qui avance, trop long pour un trajet calé.
// Ici les décisions seulement (horloge de progrès, reprises) ; les gestes sont dans index.js (_caveGo, _caveResumable).

const RESUME_TRIES = 3;              // reprises de suite SANS s'être rapproché : l'endroit est tenu, on change de cible
const RESUME_GAIN = 3;               // blocs gagnés sur le plus près jamais atteint = « ça avance », le compte repart
const TRIP_MAX_MS = 4 * 60 * 1000;   // au-delà on ne repart plus (le skill entier est borné à 10 min)

/**
 * PUR — cette erreur dit-elle que le trajet a été COUPÉ, sans rien dire du minerai ? But pris par un autre (fuite, combat,
 * échange), alerte qui dure (`Alert`), pioche cassée sans de quoi en refaire une (`NoPick`). Notre échéance n'en est pas une.
 */
function tripCut(e) {
  return !!e && (/^(GoalChanged|PathStopped|Alert|NoPick)$/.test(String(e.name || ''))
    || /goal was changed|path was stopped/i.test(String(e.message || '')));
}

/**
 * Avance-t-on ? `tick(d, alert)` à chaque relevé : un bloc gagné sur la meilleure distance remet l'horloge à zéro, et le temps
 * passé sous une alerte ne compte pas. `idleMs()` = temps écoulé sans rien gagner.
 */
function progressClock(d0, now = Date.now, step = 1) {
  let best = Number.isFinite(d0) ? d0 : Infinity;
  let at = now();
  let last = at;
  return {
    tick(d, alert) {
      const t = now();
      if (alert) at += t - last;
      last = t;
      if (!(Number.isFinite(d) && d <= best - step)) return false;
      best = d; at = t;
      return true;
    },
    idleMs: () => now() - at,
  };
}

const APPROACH_GAIN = 3;                 // blocs gagnés…
const APPROACH_GAIN_MS = 20000;          // … dans ces 20 s : elle avance encore
const APPROACH_MAX_MS = 180000;
/**
 * L'heure limite d'une approche, relue à chaque étape : le budget de départ, repoussé tant qu'elle AVANCE, 180 s au plus. (25/12, 6 parties : 21
 * approches coupées à l'échéance, 30 min ; sept des huit relevées avançaient encore, à moins de 11 blocs du diamant.) `dist()` : distance actuelle.
 */
function approachDeadline(t0, budgetMs, dist, now = Date.now) {
  const clock = progressClock(dist(), now, APPROACH_GAIN);
  return () => {
    clock.tick(dist());
    return Math.min(t0 + APPROACH_MAX_MS, Math.max(t0 + budgetMs, now() - clock.idleMs() + APPROACH_GAIN_MS));
  };
}

/**
 * Refaire le trajet vers la même cible après chaque alerte, depuis l'endroit où l'on est — jamais pendant.
 * attempt() → 'interrupted' (coupé) ou un verdict définitif, rendu tel quel.
 * fx : closest() plus petite distance atteinte · calm() attend la fin de l'alerte (borné) → bool · blocked() raison de ne pas
 *      repartir (téléporté, blessé…) ou null · cancelled() · now() · say(act, info) journal
 * → { r, why, cuts } ; why = pourquoi on n'est pas reparti : blocked() | 'alert' | 'no_progress' | 'too_long' | null ; cuts = coupures
 */
async function resumeTrip(attempt, fx, o = {}) {
  const tries = o.tries || RESUME_TRIES;
  const maxMs = o.maxMs || TRIP_MAX_MS;
  const t0 = fx.now();
  let best = fx.closest();
  let idle = 0;
  for (let n = 1; ; n++) {
    const r = await attempt();
    if (r !== 'interrupted' || fx.cancelled()) return { r, why: null };
    if (fx.closest() <= best - RESUME_GAIN) { best = fx.closest(); idle = 0; }
    const w0 = fx.now();
    let why = fx.blocked();
    if (!why) {
      const calm = await fx.calm();
      if (fx.cancelled()) return { r, why: null };
      why = fx.blocked() || (!calm ? 'alert' : ++idle > tries ? 'no_progress' : fx.now() - t0 > maxMs ? 'too_long' : null);
    }
    fx.say(why ? 'stop' : 'go', Object.assign({ n, waited_ms: fx.now() - w0 }, why ? { why } : {}));
    if (why) return { r, why, cuts: n };
  }
}

/** PUR — coupé pour de bon : des monstres tiennent-ils l'endroit ? Non pour un seul mauvais coup en route, un échange, une pioche perdue. */
function placeHeld({ why, cuts } = {}) {
  return why === 'no_progress' || why === 'too_long' || (why === 'alert' && cuts >= 1) || (why === 'low_hp' && cuts >= 2);
}

const FOOD_CUTS_TRIP = 7;                // sous 7 de faim, il mange d'abord
const HP_CUTS_TRIP = 6;                  // sous 6 PV sans régénération aussi (= caution.FOOD_RUN_DYING_HP)

/** PUR — une sortie nourriture attend-elle la fin de la sortie de grotte ? Oui passé la moitié du chemin (`d` sur `d0`), ou déjà au minage. */
function foodWaits({ food, hp, d0, d, mining = false } = {}) {
  if (!(food >= FOOD_CUTS_TRIP) || hp < HP_CUTS_TRIP) return false;
  return mining || d <= d0 / 2;
}

module.exports = { progressClock, approachDeadline, resumeTrip, tripCut, foodWaits, placeHeld, RESUME_TRIES, RESUME_GAIN, TRIP_MAX_MS, APPROACH_MAX_MS };
