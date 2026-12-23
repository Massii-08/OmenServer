'use strict';
// ─── RENDEZ-VOUS À LA BASE POUR UN DON (23/12) ──────────────────────────────────────────────────
// Partie integ4 : NethBot2 a marché 4 min vers un coéquipier qui minait à y 15 sans l'atteindre (32.8 → 36.9),
// NethBot1 2 min. Leurs homes `safe` étaient à ~30 blocs l'un de l'autre, en surface.
// Comme deux joueurs : le donneur va À LA BASE DU RECEVEUR (son propre /home safe, puis quelques pas), pièces
// EN POCHE, et l'appelle. Le receveur ne lâche son travail qu'à ce moment : /home safe, il prend, /home work.
// Il n'attend donc jamais nu en surface : quand il arrive, un joueur en armure est déjà là.
//
// L'accord passe par les réservations partagées (claims.js, TTL 120 s), comme la remise `iron:<nom>` :
//   rdv:<receveur>:<donneur>  posée par le DONNEUR  = « je suis à ta base, j'ai tes pièces »
//   rdvok:<receveur>          posée par le RECEVEUR = « j'arrive »
// Une mort ou une déconnexion les laisse expirer ; chaque attente est bornée des deux côtés.
// PUR : aucune dépendance au bot. Le câblage vit dans index.js.

const WALK_BPS = 3;                  // marche en surface, détours compris
const DIG_BPS = 1;                   // vers un bot sous terre (mesuré integ4 : 115 blocs en 118 s)
const CLIMB_S = 0.4;                 // par bloc de dénivelé
const SURFACE_Y = 55;
const WARP_S = 8;                    // mise en sécurité + /home
const MEET_S = 14;                   // le receveur voit l'appel, lâche son skill, se téléporte
const INTERRUPT_S = 20;              // ce que coûte au receveur de s'interrompre
const BASE_WALK_MAX = 160;           // au-delà, les deux bases ne sont pas voisines
const ANSWER_MS = 40000;             // le donneur attend une réponse
const CALM_MS = 15000;               // des monstres autour de la base : on ne l'appelle pas, et on n'attend pas 40 s pour rien
const ARRIVE_MS = 35000;             // …puis l'arrivée de celui qui a répondu
const RECEIVER_ALONE_MS = 8000;      // arrivé, aucun donneur en vue
const RECEIVER_MAX_MS = 90000;       // tout compris, à la base
const RETRY_REST_MS = 4 * 60000;     // rendez-vous manqué : on ne le retente pas tout de suite
const STALL_MS = 30000;              // marche sans se rapprocher
const TUNNEL_IDLE_MS = 15000;        // … on perce avant d'abandonner
const TUNNEL_NEAR = 24;
const TUNNEL_MAX = 50;
const STALL_GAIN = 3;                // blocs gagnés qui comptent comme un progrès

const fin = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const yOf = (p, d) => (Number.isFinite(p.y) ? p.y : d);

const offerKey = (receiver, donor) => 'rdv:' + receiver + ':' + donor;
const answerKey = (receiver) => 'rdvok:' + receiver;

/** Durée estimée (s) d'un trajet à pied. Sous terre d'un côté ou de l'autre, on creuse. */
function walkSeconds(from, to) {
  if (!fin(from) || !fin(to)) return Infinity;
  const y0 = yOf(from, 64);
  const dy = Math.abs(y0 - yOf(to, y0));
  const dig = y0 < SURFACE_Y || yOf(to, y0) < SURFACE_Y;
  return flat(from, to) / (dig ? DIG_BPS : WALK_BPS) + dy * CLIMB_S;
}

/** Est-il déjà à sa base (en surface, à deux pas du home qu'il publie) ? */
function atBase(mate, safe = mate && mate.safe) {
  return fin(mate) && fin(safe) && yOf(mate, 0) >= SURFACE_Y && flat(mate, safe) <= 16;
}

/**
 * Marcher jusqu'à lui, ou se retrouver à SA base ? `safe` = mon home sûr utilisable (ou null) ; `mateSafe` = le sien,
 * tel qu'il le publie (null = pas de rendez-vous) ; `rested` = pas de rendez-vous manqué récemment.
 * → { mode: 'walk' | 'rdv', viaHome, walkS, rdvS }. viaHome = prendre mon /home safe d'abord.
 */
function tripPlan({ self, mate, safe = null, mateSafe = null, rested = true } = {}) {
  const walkS = walkSeconds(self, mate);
  const out = { mode: 'walk', viaHome: false, walkS, rdvS: Infinity };
  if (!rested || !fin(self) || !fin(mateSafe)) return out;
  if (mate && mate.pinned) return out;                 // blessé ou muré : il ne viendra pas, c'est à moi d'y aller
  // Déjà à sa base (en surface, à deux pas) : le rejoindre à pied EST le rendez-vous.
  if (atBase(mate, mateSafe)) return out;
  const foot = yOf(self, 64) >= SURFACE_Y && flat(self, mateSafe) <= BASE_WALK_MAX ? walkSeconds(self, mateSafe) : Infinity;
  const home = fin(safe) && flat(safe, mateSafe) <= BASE_WALK_MAX ? WARP_S + walkSeconds(safe, mateSafe) : Infinity;
  out.viaHome = home < foot;
  out.rdvS = Math.min(home, foot) + MEET_S;
  if (out.rdvS + INTERRUPT_S < walkS) out.mode = 'rdv';
  return out;
}

/** Suivi d'une marche : `note(dist, now)` → true quand le donneur ne se rapproche plus depuis STALL_MS. */
function approachWatch({ now, stallMs = STALL_MS, gain = STALL_GAIN } = {}) {
  let best = Infinity;
  let at = now;
  return {
    note(dist, t) {
      if (Number.isFinite(dist) && dist <= best - gain) { best = dist; at = t; }
      return t - at >= stallMs;
    },
    best: () => best,
    idle: (t) => t - at,
    reset(t) { best = Infinity; at = t; },
  };
}

/**
 * Donneur qui ne se rapproche plus : percer jusqu'au receveur ? De près (≤ 24 blocs), dès qu'il ne bouge plus. De plus loin,
 * après TUNNEL_IDLE_MS sans progrès, si l'un des deux est sous terre et que lui n'est pas plus haut (tunnelTo ne remonte pas).
 * (23/12, carteB5 : 4 marches calées 31 à 61 s à 25-49 blocs.) → { maxSteps, ms } | null
 */
function tunnelPlan({ dist, selfY, mateY, idleMs = 0, moved = Infinity, tries = 0 } = {}) {
  if (tries >= 2 || !(dist <= TUNNEL_MAX)) return null;
  if (dist <= TUNNEL_NEAR) return moved < 3 || idleMs >= TUNNEL_IDLE_MS ? { maxSteps: 40, ms: 45000 } : null;
  if (idleMs < TUNNEL_IDLE_MS || !(Math.min(selfY, mateY) < SURFACE_Y) || !(mateY - selfY <= 3)) return null;
  return { maxSteps: Math.ceil(dist * 1.6), ms: Math.min(110000, Math.round(45000 + (dist - TUNNEL_NEAR) * 2500)) };
}

/** Donneur sur place : 'meet' | 'wait' | 'no_answer' | 'no_show' | 'gone' | 'pinned' (il ne peut pas venir) | 'not_calm' (jamais appelé : monstres). */
function donorStep({ waitedMs, visibleDist = null, online = true, answeredMs = null, called = true, pinned = false } = {}) {
  if (Number.isFinite(visibleDist) && visibleDist <= 24) return 'meet';
  if (!online) return 'gone';
  if (!called) return waitedMs >= CALM_MS ? 'not_calm' : 'wait';
  if (pinned && answeredMs == null) return 'pinned';
  if (answeredMs != null) return answeredMs >= ARRIVE_MS ? 'no_show' : 'wait';
  return waitedMs >= ANSWER_MS ? 'no_answer' : 'wait';
}

/** Skills du receveur qu'on peut couper sans rien casser (minage, coupe) ; un craft ou un four se finit d'abord. */
const CUTTABLE = new Set(['branchMine', 'caveIron', 'mountainIron', 'descendDiagonal', 'gather', 'gatherLog', 'ensurePick']);

/** Le receveur peut-il partir maintenant ? null = oui, sinon la raison (il re-regarde 2 s plus tard). */
function receiverGate({ hp, inWater = false, threat = null, fighting = false, busy = false, sheltered = false, skill = null,
  hasSafe = false } = {}) {
  if (!hasSafe) return 'no_home';
  if (!(hp >= 6)) return 'low_hp';
  if (inWater) return 'water';
  if (fighting || (Number.isFinite(threat) && threat <= 8)) return 'fight';
  if (sheltered) return 'sheltered';
  if (busy) return 'busy';
  if (skill && !CUTTABLE.has(skill)) return 'skill';
  return null;
}

/** Receveur à la base : 'stay' | 'done' | 'alone' | 'danger' | 'timeout'. */
function receiverStep({ elapsedMs, worn, offers = 0, receiving = false, donorDist = null, hp = 20, threat = null } = {}) {
  if (receiving) return 'stay';                        // la remise en cours a sa propre borne (30 s)
  if (worn >= 4) return 'done';
  if (elapsedMs >= RECEIVER_MAX_MS) return 'timeout';
  const donorNear = Number.isFinite(donorDist) && donorDist <= 24;
  if (!donorNear && (hp < 6 || (Number.isFinite(threat) && threat <= 10))) return 'danger';
  if (!offers) return elapsedMs < 2000 ? 'stay' : 'done';
  if (!donorNear && elapsedMs >= RECEIVER_ALONE_MS) return 'alone';
  return 'stay';
}

module.exports = { tripPlan, atBase, walkSeconds, approachWatch, tunnelPlan, donorStep, receiverGate, receiverStep, offerKey, answerKey, CUTTABLE,
  BASE_WALK_MAX, CALM_MS, ANSWER_MS, ARRIVE_MS, RECEIVER_ALONE_MS, RECEIVER_MAX_MS, RETRY_REST_MS, STALL_MS, STALL_GAIN };
