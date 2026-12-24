'use strict';
// ─── DUEL AU CONTACT (22/12) — décisions PURES ────────────────────────────────────────────────────
// Mesuré au banc (Paper 1.21.11, Hard, 3 pièces de fer, épée en pierre) sur les morts « zombie » du 22/12 :
//   • bot à découvert, frappe passive seule : 5 coups, 0 PV perdu ;
//   • bot surpris PENDANT UN MINAGE : 14 à 18 coups pour le même zombie, 8 à 10 coups reçus. Le minage
//     continuait pendant le duel, et chaque balancement du bras (350 ms) remet à zéro la recharge d'attaque
//     côté serveur : l'épée ne faisait presque plus de dégâts ;
//   • mineflayer-pvp refrappait 100 à 360 ms après un coup dès que le zombie revenait à portée (coup perdu,
//     recharge gâchée) et marchait au contact au lieu de laisser venir.
// Ce que fait un joueur : il lâche son bloc, sort l'épée, attend la recharge, recule d'un pas si ça colle.
// Le câblage (index.js, section DUEL) lit le monde ; rien ici ne touche au bot.

const { cooldownReady, isWeapon } = require('./aura');

const DUEL_REACH = 4.5;        // un ennemi visible à cette distance : on lâche le minage et on sort l'arme
const DUEL_LINGER_MS = 900;    // le zombie repoussé revient en ~0,7 s : le duel n'est pas fini
const DUEL_MAX_MS = 15000;     // ennemi visible mais jamais atteint (derrière une grille…) : on rend la main
const DUEL_REST_MS = 10000;    // … et on ne se laisse pas reprendre tout de suite
const PVP_ATTACK_RANGE = 3.2;  // centre à centre ; portée vanilla = 3 blocs jusqu'à la hitbox (demi-largeur 0,3)
const SWING_PENDING_MS = 600;  // un coup de mineflayer-pvp met 100 à 250 ms à partir (bouclier, regard)
const BACKSTEP_DIST = 2.2;     // plus près : le marcheur frappe (sa portée ≈ 1,4)
const RECHARGE_DIST = 3;       // épée vide : 0,65 s à attendre, il fait 1,5 bloc pendant ce temps

// Marcheurs de mêlée qui viennent d'eux-mêmes : on les laisse arriver sur l'épée.
const WALKERS = new Set(['zombie', 'husk', 'zombie_villager', 'drowned']);
const SHOOTERS = new Set(['skeleton', 'stray', 'bogged']);

/**
 * PUR — coup de mineflayer-pvp à ce tick : 'hit' | 'equip' | 'wait'.
 * @param {{inRange, near, held, weapon, lastHitAt, now, eating, pendingAt, busy}} o  busy = pose de blocs (abri, mur) ;
 *   near === false = ennemi loin ou derrière la roche : l'outil du travail reste en main (23/12, carteB5/NethBot3 : la
 *   pioche de l'escalier remplacée par l'épée à chaque tick, 443 s pour 26 blocs)
 */
function swingPlan(o = {}) {
  if (o.eating) return 'wait';
  if (o.pendingAt && o.now - o.pendingAt < SWING_PENDING_MS) return 'wait';
  if (!isWeapon(o.held) && isWeapon(o.weapon)) return o.busy || o.near === false ? 'wait' : 'equip';
  if (!o.inRange || !cooldownReady(o.lastHitAt, o.now, o.held)) return 'wait';
  return 'hit';
}

// REPOUSSER (24/12, carteE7/NethBot1 : surpris à 3 blocs, `waits recharge`, deux coups de pelle de fer) : la recharge ne règle que
// les dégâts, un coup faible repousse autant qu'un coup plein ; mais pas deux fois en dix ticks (le serveur l'ignore).
const SHOVE_GAP_MS = 500;
const CONTACT = 1.43;          // il frappe à cette distance, par axe
const WALK = 2.33;             // blocs/s
const LATE_MS = 200;           // sa position a jusqu'à trois ticks de retard, notre coup met un tick
/** PUR — sera-t-il collé avant que l'épée soit prête ? Alors on le repousse maintenant. gap = écart par axe ; sinceHit = ms depuis notre dernier coup sur lui. */
function shoveDue({ name, gap, pace = WALK, readyMs, sinceHit } = {}) {
  if (!WALKERS.has(name) || !(readyMs > 0) || !(sinceHit >= SHOVE_GAP_MS)) return false;
  return (gap - CONTACT) / pace * 1000 <= readyMs + LATE_MS;
}

/** PUR — pourquoi pas de coup à ce tick ? (bilan du duel : dig1/NethBot1, 6,5 s et 0 coup sans aucune trace) */
function waitReason(o = {}) {
  if (o.eating) return 'eat';
  if (o.pendingAt && o.now - o.pendingAt < SWING_PENDING_MS) return 'pending';
  if (!isWeapon(o.held) && isWeapon(o.weapon)) return 'hand';
  return o.inRange ? 'recharge' : 'range';
}

/** PUR — assez près pour sortir l'arme : au corps à corps, ou visible à portée de duel. */
const TOUCH_DIST = 2.2;
const weaponNear = (dist, seen) => dist <= TOUCH_DIST || (dist <= DUEL_REACH && !!seen);

// POURSUITE SANS FIN (23/12) : mineflayer-pvp garde sa cible jusqu'à sa mort ou 128 blocs. Quand le travail a repris le
// but du pathfinder, ou que l'ennemi est derrière la roche, plus personne ne va vers lui, mais le bot reste « en combat »
// (épée ressortie, appels d'un équipier refusés). Un ennemi qui revient au contact est repris par le duel et l'aura.
const CHASE_LOST_MS = 2500;
const CHASE_HIDDEN_MS = 8000;
/** Suivi d'une cible : note(…) à chaque tick → 'goal_taken' | 'hidden' (la lâcher) | null. */
function createChaseWatch() {
  let id = null, engagedAt = 0, gainAt = 0, best = Infinity;
  return {
    note({ id: i, now, dist, near, seen, ours, held }) {
      if (i !== id || near || held) { id = i; engagedAt = now; gainAt = now; best = dist; return null; }
      if (ours) engagedAt = now;
      if (seen || dist <= best - 1) { gainAt = now; best = dist; }
      if (now - engagedAt >= CHASE_LOST_MS) return 'goal_taken';
      return now - gainAt >= CHASE_HIDDEN_MS ? 'hidden' : null;
    },
  };
}

/** PUR — ce combat tient-il les déplacements ? Mêlée seulement ; nage, réponse à un tireur, fuite récente : non. */
const DUEL_YIELD_MS = 2500;
function leadsMoves({ mob, swimming, skeleton, yieldedAt, now } = {}) {
  if (SHOOTERS.has(mob) || swimming || skeleton) return false;
  return !(Number.isFinite(yieldedAt) && now - yieldedAt < DUEL_YIELD_MS);
}

/** PUR — cet objet attend-il la fin du duel ? (outil ou torche d'un autre système ; jamais arme, repas, bloc) */
function isDuelTool(name, weaponName) {
  if (typeof name !== 'string' || name === weaponName) return false;
  return /_(pickaxe|shovel|hoe|axe)$/.test(name) || name === 'torch';
}

/** Verrou de duel : `touch(near, now)` à chaque tick → 'start' | 'end' | null ; `active(now)`. */
function createDuelLock() {
  let startedAt = null, lastNear = null, restUntil = -Infinity;
  return {
    active: (now) => startedAt != null && now - lastNear <= DUEL_LINGER_MS && now - startedAt <= DUEL_MAX_MS,
    /** Un coup porté : ce combat avance, la borne repart. */
    hit(now) { if (startedAt != null) startedAt = now; },
    touch(near, now) {
      if (startedAt == null) {
        if (!near || now < restUntil) return null;
        startedAt = now; lastNear = now;
        return 'start';
      }
      if (near) lastNear = now;
      const tooLong = now - startedAt > DUEL_MAX_MS;
      if (!tooLong && now - lastNear <= DUEL_LINGER_MS) return null;
      startedAt = null;
      if (tooLong) restUntil = now + DUEL_REST_MS;
      return 'end';
    },
    reset() { startedAt = null; restUntil = -Infinity; },
  };
}

/** PUR — faut-il reculer d'un pas devant cet ennemi ? `charged` = l'épée est prête : on le laisse arriver dessus. */
function wantBackStep(name, dist, charged = true) {
  return WALKERS.has(name) && Number.isFinite(dist) && dist < (charged ? BACKSTEP_DIST : RECHARGE_DIST);
}

/** PUR — l'arme est-elle en main et prête ? */
function weaponCharged({ held, lastHitAt, now } = {}) {
  return isWeapon(held) && cooldownReady(lastHitAt, now, held);
}

/** PUR — un coup peut-il partir maintenant ? Avec l'arme si on en a une, sinon avec ce qu'on tient. */
function swingReady({ held, weapon, lastHitAt, now } = {}) {
  return (isWeapon(held) || !isWeapon(weapon)) && cooldownReady(lastHitAt, now, held);
}

/**
 * PUR — distance de suivi pour mineflayer-pvp (défaut du plugin : 2). Un marcheur : on le laisse venir. Un
 * tireur : 1, car GoalFollow ne rafraîchit sa cible que si elle bouge de PLUS que cette distance — à 2, un
 * squelette qui recule laissait le bot planté à 4-5 blocs, sous les flèches et hors de portée d'épée.
 */
function followRangeFor(name) {
  if (WALKERS.has(name)) return 2.5;
  return SHOOTERS.has(name) ? 1 : 2;
}

const BAD = /lava|water|fire|magma|cactus|sweet_berry|powder_snow|wither_rose/;

/** Case debout sûre : sol plein, pieds et tête libres, rien de dangereux. Inconnu → non. */
function _standOk(blockAt, x, y, z) {
  const [floor, feet, head] = [blockAt(x, y - 1, z), blockAt(x, y, z), blockAt(x, y + 1, z)];
  if (!floor || !feet || !head) return false;
  if (floor.boundingBox !== 'block' || feet.boundingBox === 'block' || head.boundingBox === 'block') return false;
  return !(BAD.test(floor.name) || BAD.test(feet.name) || BAD.test(head.name));
}

/** PUR — la case derrière soi (à l'opposé de l'ennemi) est-elle libre, avec un vrai sol ? */
function backStepOk(blockAt, me, foe) {
  const dx = me.x - foe.x, dz = me.z - foe.z, n = Math.hypot(dx, dz);
  if (!(n > 0.05)) return false;
  const y = Math.floor(me.y + 0.01);
  return [0.6, 1.1].every((s) => _standOk(blockAt, Math.floor(me.x + (dx / n) * s), y, Math.floor(me.z + (dz / n) * s)));
}

/** PUR — combien de blocs libres dans le dos, tout droit à l'opposé de l'ennemi, au même niveau (`max` au plus) ? */
function roomBehind(blockAt, me, foe, max = 4) {
  const dx = me.x - foe.x, dz = me.z - foe.z, n = Math.hypot(dx, dz);
  if (!(n > 0.05)) return 0;
  const y = Math.floor(me.y + 0.01);
  let room = 0;
  for (let s = 0.6; s <= max + 0.3; s += 0.5) {
    if (!_standOk(blockAt, Math.floor(me.x + (dx / n) * s), y, Math.floor(me.z + (dz / n) * s))) return room;
    room = Math.min(max, s);
  }
  return max;
}

/** PUR — peut-on courir droit sur ce tireur ? Même niveau, ≤ 16 blocs, 3 cases de large plates et sûres. */
function straightOk(blockAt, me, foe) {
  const dx = foe.x - me.x, dz = foe.z - me.z, n = Math.hypot(dx, dz);
  if (!(n > 0.05) || n > 16 || Math.abs(foe.y - me.y) >= 1) return false;
  const y = Math.floor(me.y + 0.01), ux = dx / n, uz = dz / n;
  for (let d = 0; d <= n; d += 0.7) {
    for (const side of [-0.9, 0, 0.9]) {
      if (!_standOk(blockAt, Math.floor(me.x + ux * d - uz * side), y, Math.floor(me.z + uz * d + ux * side))) return false;
    }
  }
  return true;
}

const r1 = (x) => Math.round((x || 0) * 10) / 10;

/** Bilan d'un duel (event `duel`) : ce qui manquait aux journaux — arme en main, coups portés, coups reçus. */
function createDuelStats() {
  let s = null;
  return {
    start({ mob, hp, now, held, from }) { s = { mob, held: held || null, from: Number.isFinite(from) ? r1(from) : null, first: null, foes: 1, waits: {}, t: now, hp0: hp, last: hp, hits: {}, at: null, gap: null, hurt: 0, lost: 0, digs: 0, back: false }; },
    hit(held, now) {
      if (!s) return;
      const k = held || 'main_nue';
      s.hits[k] = (s.hits[k] || 0) + 1;
      s.first = s.first || 'me';
      if (s.at != null) s.gap = Math.min(s.gap == null ? Infinity : s.gap, now - s.at);
      s.at = now;
    },
    hp(h) {
      if (!s || !Number.isFinite(h)) return;
      if (h < s.last) { s.hurt += 1; s.lost += s.last - h; s.first = s.first || 'mob'; }
      s.last = h;
    },
    dig() { if (s) s.digs += 1; },
    wait(why) { if (s) s.waits[why] = (s.waits[why] || 0) + 1; },
    foes(n) { if (s && n > s.foes) s.foes = n; },
    back() { if (s) s.back = true; },
    end({ hp, now }) {
      if (!s) return null;
      const o = { mob: s.mob, took_s: r1((now - s.t) / 1000), hp0: r1(s.hp0), hp: r1(hp), hits: s.hits, min_gap_ms: s.gap,
        hurt: s.hurt, lost: r1(s.lost), digs_cut: s.digs, back: s.back,
        foes: s.foes, mob_held: s.held, from: s.from, first: s.first, waits: s.waits };
      s = null;
      return o;
    },
  };
}

module.exports = {
  weaponNear, createChaseWatch, CHASE_LOST_MS, CHASE_HIDDEN_MS,
  swingPlan, shoveDue, waitReason, leadsMoves, DUEL_YIELD_MS, isDuelTool, createDuelLock, wantBackStep, weaponCharged, swingReady, followRangeFor, backStepOk, roomBehind, straightOk, createDuelStats,
  DUEL_REACH, DUEL_LINGER_MS, DUEL_MAX_MS, DUEL_REST_MS, PVP_ATTACK_RANGE, WALKERS, SHOOTERS,
};
