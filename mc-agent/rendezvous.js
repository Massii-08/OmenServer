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

const WALK_BPS = 2;                  // marche en surface, à vol d'oiseau, détours et arrêts compris (23/12, 472 tranches mesurées ; 3 avant : 1,45 fois trop court)
const DIG_BPS = 0.4;                 // vers un bot sous terre (23/12, dix marches : 25 s prévues à 1 bloc/s → 70, 35 → 121, 36 → 86 et ratée)
const WALK_NEAR = 15;                // à portée de pas : on y va, même en creusant
const CLIMB_S = 0.4;                 // par bloc de dénivelé (0,34 mesuré)
const ROOF_S = 30;                   // il est dans la roche, même à y 90 : les derniers blocs se percent (carteB12 12.40 : 65 s pour 32)
const SURFACE_Y = 55;
const WARP_S = 2;                    // /home : 0,3 s en médiane, 9 fois sur 10 sous 1 s (24/12, 72 départs de donneurs)
const WARP_WAIT_S = 8;               // …sur un serveur qui fait attendre ses téléports
const SITE_SLOW = 1.25;              // à pied depuis un chantier (falaise, trou de mine), plus long que prévu : 1,24 fois en médiane, 61 s pour 38 (dixu3)
const HOME_HERE = 16;                // je suis déjà chez moi : rien à gagner, et un /home aussi court ne se voit pas (awaitWarp : 9 s d'attente, 13 fois sur 493)
const MEET_S = 14;                   // le receveur voit l'appel, lâche son skill, se téléporte
const BASE_EDGE_S = 8;               // à pied seulement si c'est nettement plus court que par la base (le receveur s'arrête dans les deux cas)
const BASE_WALK_MAX = 160;           // au-delà, les deux bases ne sont pas voisines
const ANSWER_MS = 40000;             // le donneur attend une réponse
const CALM_MS = 15000;               // des monstres autour de la base : on ne l'appelle pas, et on n'attend pas 40 s pour rien
const PINNED_MS = 15000;             // …moins longtemps s'il se dit muré ou blessé : il répond en 2 s ou pas du tout
const ARRIVE_MS = 45000;             // …puis l'arrivée de celui qui a répondu (il répond dès qu'il coupe son travail)
const RECEIVER_ALONE_MS = 8000;      // arrivé, aucun donneur en vue
const RECEIVER_MAX_MS = 90000;       // tout compris, à la base
const RETRY_REST_MS = 60000;         // rendez-vous manqué : on ne le retente pas tout de suite (4 min avant : la marche ratait à la place)
const RECALL_MS = 15000;             // …sauf s'il n'a seulement pas pu répondre
const NO_HOME_REST_MS = 4 * 60000;   // mon /home safe n'est pas parti
const DANGER_REST_MS = 10000;        // reparti devant un monstre : le temps que le donneur nettoie
const DROPPED_MS = 3000;             // il a rendu sa réponse sans être là : il ne vient plus
const CALL_MAX_MS = 75000;           // appels retirés puis refaits à cause des monstres, tout compris
// Monstres EN VUE qui gênent une remise (23/12) : un tireur ou un creeper compte de plus loin, et tous là où l'on vient de mourir.
const FOE_NEAR = 12;
const FOE_FAR = 16;
const FOE_NEST = 24;
const NEST_FRESH_MS = 3 * 60000;
const LONG_REACH = new Set(['creeper', 'skeleton', 'stray', 'bogged', 'pillager', 'witch']);
const COVER_HP = 12;                 // en dessous, le donneur ne va pas au-devant d'un monstre
const COVER_WORN = 3;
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
 * Marcher jusqu'à lui, ou se retrouver à SA base ? La base est la règle (23/12, 26 remises : 8 réussies sur 10 par elle, 5 sur
 * 10 à pied, et sous terre le double du temps prévu). On marche s'il est à deux pas, déjà à sa base, ou si c'est nettement
 * plus court et tous deux dehors : une marche prévue aussi rapide a donné une mort, un calage et 65 s (dixp1, carteB12).
 * `safe` = mon home sûr utilisable (ou null) ; `mateSafe` = le sien, tel qu'il le publie (null = pas de rendez-vous) ;
 * `rested` = pas de rendez-vous manqué récemment ; `warpS` = ce que coûte un /home ici.
 * → { mode: 'walk' | 'rdv', viaHome, walkS, rdvS, footS, homeS, why }. viaHome = mon /home safe d'abord ; why = pourquoi à pied.
 */
function tripPlan({ self, mate, safe = null, mateSafe = null, rested = true, warpS = WARP_S } = {}) {
  const walkS = walkSeconds(self, mate) + (mate && mate.under && yOf(mate, 64) >= SURFACE_Y ? ROOF_S : 0);
  const out = { mode: 'walk', viaHome: false, walkS, rdvS: Infinity, why: null };
  const walk = (why, viaHome = false) => Object.assign(out, { why, viaHome });
  if (fin(self) && fin(mate) && Math.hypot(flat(self, mate), yOf(self, 64) - yOf(mate, yOf(self, 64))) <= WALK_NEAR) return walk('near');
  if (!fin(self) || !fin(mateSafe)) return walk('no_base');
  const deep = yOf(self, 64) < SURFACE_Y;
  const there = atBase(mate, mateSafe);                // déjà à sa base (en surface, à deux pas) : le rejoindre EST le rendez-vous
  const at = there ? mate : mateSafe;
  const foot = !deep && flat(self, at) <= BASE_WALK_MAX ? walkSeconds(self, at) : Infinity;
  const here = fin(safe) && !deep && Math.hypot(flat(safe, self), yOf(safe, 64) - yOf(self, 64)) <= HOME_HERE;
  const home = fin(safe) && !here && flat(safe, at) <= BASE_WALK_MAX ? warpS + walkSeconds(safe, at) : Infinity;
  const viaHome = home < Infinity && home <= foot * SITE_SLOW;
  Object.assign(out, { footS: foot, homeS: home });
  if (there) return walk('at_base', viaHome);
  out.rdvS = (viaHome ? home : foot) + MEET_S;
  if (!rested) return walk('missed');
  if (!Number.isFinite(out.rdvS)) return walk('far_bases');
  if (!deep && fin(mate) && yOf(mate, 64) >= SURFACE_Y && walkS + BASE_EDGE_S <= out.rdvS) return walk('surface');
  return Object.assign(out, { mode: 'rdv', viaHome });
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

/** Le monstre qui gêne une remise ici, ou null. `foes` = [{ name, dist }] EN VUE ; `nest` = l'un de nous vient de mourir là. */
function spotFoe(foes, { nest = false } = {}) {
  return (foes || []).find((f) => f.dist <= (nest ? FOE_NEST : LONG_REACH.has(f.name) ? FOE_FAR : FOE_NEAR)) || null;
}

/** Le donneur va-t-il le tuer au lieu de l'attendre ? En armure, en forme, armé ; jamais un creeper ni ce qu'on fuit. */
function coverable({ mob, hp, worn, armed = true, fleeOnly = false } = {}) {
  return !!armed && worn >= COVER_WORN && hp >= COVER_HP && mob !== 'creeper' && !fleeOnly;
}

const GUARD_DIST = 6;                // un équipier en armure à cette distance couvre celui qui reçoit

/** Receveur blessé : tient-il sa place à côté d'un équipier en armure complète ? Pas devant un creeper ni un tireur EN VUE (`foes`). */
function guardHolds({ dist = null, worn = 0, foes = [] } = {}) {
  return Number.isFinite(dist) && dist <= GUARD_DIST && worn >= 4 && !(foes || []).some((f) => LONG_REACH.has(f.name) && f.dist <= FOE_FAR);
}

/** Donneur sur place : 'meet' | 'wait'| 'no_answer' | 'no_show' | 'gone' | 'pinned' (il ne peut pas venir) | 'not_calm' (pas d'appel : monstres). */
function donorStep({ waitedMs, visibleDist = null, online = true, answeredMs = null, called = true, pinned = false, totalMs = 0, dropped = false } = {}) {
  if (Number.isFinite(visibleDist) && visibleDist <= 24) return 'meet';
  if (!online) return 'gone';
  if (answeredMs == null && totalMs >= CALL_MAX_MS) return called ? 'no_answer' : 'not_calm';
  if (!called) return waitedMs >= CALM_MS ? 'not_calm' : 'wait';
  if (pinned && answeredMs == null) return waitedMs >= PINNED_MS ? 'pinned' : 'wait';
  if (answeredMs != null) return answeredMs >= (dropped ? DROPPED_MS : ARRIVE_MS) ? 'no_show' : 'wait';
  return waitedMs >= ANSWER_MS ? 'no_answer' : 'wait';
}

const OWN_ARMOR_MS = 45000;          // donneur pas encore là : le rendez-vous en prend autant ou plus que mes fours
const OWN_FORGE_S = 6;               // four éteint → pièce enfilée : reprendre les lots, façonner
const TAKE_S = 15;                   // donneur sur place : du départ à la pièce prise, 7 s en médiane, 3 fois sur 4 sous 15 (24/12, 38 remises)
const HERE_FRESH_MS = 60000;

/** Tout ce qui me manque cuit déjà : attendre mes fours (`leftMs`) ? `here` = un donneur est à ma base avec tout ce qui me manque. */
function ownForgeFirst({ leftMs, here = false } = {}) {
  return here ? leftMs / 1000 + OWN_FORGE_S <= TAKE_S : leftMs <= OWN_ARMOR_MS;
}

/** Le donneur (parmi `offers`) qui est à ma base `safe` avec TOUTES mes pièces manquantes en poche, d'après son battement ; ou null. */
function donorHere({ me, mates, offers, missing, safe, now } = {}) {
  if (!fin(safe) || !(missing || []).length) return null;
  return (mates || []).find((m) => m && (offers || []).includes(m.name) && m.aidTo === me && m.aidHeld && now - m.at <= HERE_FRESH_MS
    && fin(m) && flat(m, safe) <= 24 && missing.every((p) => (m.aidPieces || []).includes(p))) || null;
}

/** Un donneur venu à pied n'appelle pas : celui qui est en vue (`dists[nom]` ≤ 24), pour moi, une pièce qui me manque en poche ; ou null. */
function donorInSight({ me, mates, missing, dists, now } = {}) {
  const d = (mates || []).find((m) => m && m.aidTo === me && m.aidHeld && now - m.at <= HERE_FRESH_MS
    && (dists || {})[m.name] <= 24 && (m.aidPieces || []).some((p) => (missing || []).includes(p)));
  return d ? d.name : null;
}

/** Skills du receveur qu'on peut couper sans rien casser (minage, coupe) ; un craft ou un four se finit d'abord. */
const CUTTABLE = new Set(['branchMine', 'caveIron', 'mountainIron', 'descendDiagonal', 'gather', 'gatherLog', 'ensurePick']);

/**
 * Le receveur peut-il partir maintenant ? null = oui, sinon la raison (il re-regarde 2 s plus tard). `guarded` = un joueur en
 * armure m'attend à ma base, et le coin est calme : blessé ou muré, j'y suis mieux que dans mon trou.
 */
function receiverGate({ hp, inWater = false, threat = null, fighting = false, busy = false, sheltered = false, skill = null,
  hasSafe = false, guarded = false } = {}) {
  if (!hasSafe) return 'no_home';
  if (!guarded && !(hp >= 6)) return 'low_hp';
  if (inWater) return 'water';
  if (fighting || (Number.isFinite(threat) && threat <= 8)) return 'fight';
  if (sheltered && !guarded) return 'sheltered';
  if (busy) return 'busy';
  if (skill && !CUTTABLE.has(skill)) return 'skill';
  return null;
}

/** Receveur à la base : 'stay' | 'done' | 'alone' | 'danger' | 'timeout'. `threat` = distance du monstre qui gêne (spotFoe) ; `hungry` = on m'apporte à manger. */
function receiverStep({ elapsedMs, worn, offers = 0, receiving = false, donorDist = null, hp = 20, threat = null, hungry = false } = {}) {
  if (receiving) return 'stay';                        // la remise en cours a sa propre borne (30 s)
  if (worn >= 4 && !hungry) return 'done';
  if (elapsedMs >= RECEIVER_MAX_MS) return 'timeout';
  const donorNear = Number.isFinite(donorDist) && donorDist <= 24;
  // Le temps de le voir : 3 s blessé, 1 s devant un monstre qui n'est pas encore sur moi.
  if (!donorNear && ((hp < 6 && elapsedMs >= 3000) || (Number.isFinite(threat) && (threat <= 5 || elapsedMs >= 1000)))) return 'danger';
  if (!offers) return elapsedMs < 2000 ? 'stay' : 'done';
  if (!donorNear && elapsedMs >= RECEIVER_ALONE_MS) return 'alone';
  return 'stay';
}

module.exports = { guardHolds, ownForgeFirst, donorHere, donorInSight, WARP_S, WARP_WAIT_S, tripPlan, atBase, walkSeconds, approachWatch, tunnelPlan, donorStep, receiverGate, receiverStep, spotFoe, coverable, offerKey, answerKey, CUTTABLE,
  NEST_FRESH_MS, DANGER_REST_MS, CALL_MAX_MS,
  BASE_WALK_MAX, WALK_NEAR, SURFACE_Y, CALM_MS, ANSWER_MS, ARRIVE_MS, RECEIVER_ALONE_MS, RECEIVER_MAX_MS, RETRY_REST_MS, RECALL_MS, NO_HOME_REST_MS, STALL_MS, TUNNEL_IDLE_MS, STALL_GAIN };
