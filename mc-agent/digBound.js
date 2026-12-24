'use strict';
// ─── CREUSER SANS JAMAIS RESTER BLOQUÉ (live 21/10, NethBot3 session 48) ─────────────────────────
// `bot.dig` de mineflayer 4.37 (lib/plugins/digging.js) n'a AUCUNE borne : après l'envoi du paquet de
// fin, il attend l'event `blockUpdate:<pos>` qui annonce le bloc devenu air. Si cet event ne vient
// jamais — le bot a été TÉLÉPORTÉ pendant le creusage (/home safe parti juste avant l'abri : le chunk
// d'origine est déchargé, le serveur ignore un coup porté à 400 blocs), ou le serveur refuse la casse —
// la promesse ne se résout ni ne se rejette, JAMAIS. Vécu : `shelter dig_in` puis 10+ min sans un seul
// event, planner gelé, bot debout au jour levé.
// `boundedDig` : la course entre le creusage et trois sorties — borne de temps, téléport (`forcedMove`,
// émis par mineflayer à chaque position imposée par le serveur) et jeton annulé (relu toutes les 250 ms).
// Toute sortie autre que la casse appelle `bot.stopDigging()` (retire l'écouteur de mineflayer, arme
// `diggingAborted`) : rien ne reste en vol derrière nous.

const DIG_STEP_TIMEOUT_MS = 15000;   // une étape de creusage d'abri : ≤ 15 s (pierre à la main ≈ 7,5 s)
const EQUIP_TIMEOUT_MS = 5000;

/** Course promesse / borne, sans throw : → { ok:true, value } | { ok:false, reason:'timeout'|'error' }. */
function bounded(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve({ ok: false, reason: 'timeout' }); } }, ms);
    Promise.resolve(promise).then(
      (v) => { if (!done) { done = true; clearTimeout(t); resolve({ ok: true, value: v }); } },
      () => { if (!done) { done = true; clearTimeout(t); resolve({ ok: false, reason: 'error' }); } },
    );
  });
}

/** Équiper, borné (jamais de throw). → true si équipé. */
async function boundedEquip(bot, item, dest = 'hand', ms = EQUIP_TIMEOUT_MS) {
  if (!bot || typeof bot.equip !== 'function' || !item) return false;
  let p;
  try { p = bot.equip(item, dest); } catch (e) { return false; }
  const r = await bounded(p, ms);
  return r.ok;
}

// ─── TÉLÉPORT ≠ RECUL (live 22/10, NethBot1 session 206 : 5 morts en 85 s au point de réapparition) ──
// Un `forcedMove` qui déplace le bot de 2-10 blocs n'est PAS un téléport : c'est un recul (coup, flèche,
// correction de position du serveur pendant une fuite). L'ancien seuil unique (2) le prenait pour un
// téléport → l'abri abandonnait le trou commencé et en recommençait un AILLEURS, à découvert, sous les
// flèches. Trois classes : < 2 = resync (ignoré), 2-10 = 'displaced' (on coupe le coup, l'abri revient
// sur sa case), ≥ 10 = 'teleported' (/home, /tp, changement de monde : le trou est perdu).
const FORCED_MOVE_DISPLACE_DIST = 2;
const FORCED_MOVE_TELEPORT_DIST = 10;

/** PUR : nature d'un déplacement imposé de `dist` blocs → 'none' | 'displaced' | 'teleported'.
 *  Distance inconnue (pas de position) → 'teleported' (contrat d'origine). */
function classifyForcedMove(dist) {
  if (!Number.isFinite(dist)) return 'teleported';
  if (dist < FORCED_MOVE_DISPLACE_DIST) return 'none';
  return dist >= FORCED_MOVE_TELEPORT_DIST ? 'teleported' : 'displaced';
}

/**
 * Creuse `block`, borné. → { ok:true } | { ok:false, reason:'timeout'|'teleported'|'displaced'|'cancelled'|'error'|'no_block' }.
 * opts : { timeoutMs (déf 15 s), token ({cancelled}), pollMs (déf 250), dig(block) (déf bot.dig(block)), onError(e) }. Jamais de throw.
 *
 * ⚠️ `forcedMove` (mineflayer) n'est pas toujours un VRAI téléport : le paquet position_and_look que le
 * serveur envoie pour CONFIRMER le respawn (ou un simple resync anti-cheat) le déclenche aussi, SANS
 * déplacer le bot (`dist:0` mesuré en live, NethBot1 21/10 — mort en boucle juste après le respawn,
 * précisément parce que la dig du puits était avortée à tort à cet instant). Avec `bot.entity.position`
 * connu, on ne traite le `forcedMove` comme un téléport que s'il a RÉELLEMENT déplacé le bot (position
 * COPIÉE — `entity.position` est muté en place par le serveur, piège #73d). Sans `bot.entity` (faux bots
 * des tests d'origine) : comportement d'origine, tout forcedMove reste un téléport.
 */
function boundedDig(bot, block, opts = {}) {
  if (!bot || !block || typeof bot.dig !== 'function') return Promise.resolve({ ok: false, reason: 'no_block' });
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DIG_STEP_TIMEOUT_MS;
  const pollMs = Number.isFinite(opts.pollMs) && opts.pollMs > 0 ? opts.pollMs : 250;
  const token = opts.token || null;
  const p0 = bot.entity && bot.entity.position;
  const from = (p0 && Number.isFinite(p0.x) && Number.isFinite(p0.y) && Number.isFinite(p0.z))
    ? { x: p0.x, y: p0.y, z: p0.z } : null;
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let poll = null;
    const onMove = () => {
      if (from) {
        const p1 = bot.entity && bot.entity.position;
        const moved = p1 ? Math.hypot(p1.x - from.x, p1.y - from.y, p1.z - from.z) : Infinity;
        const kind = classifyForcedMove(moved);
        if (kind === 'none') return; // resync/confirmation de respawn — pas un vrai téléport
        finish({ ok: false, reason: kind }, true);   // 'displaced' (recul) ou 'teleported'
        return;
      }
      finish({ ok: false, reason: 'teleported' }, true);
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      try { if (typeof bot.removeListener === 'function') bot.removeListener('forcedMove', onMove); } catch (e) { /* best-effort */ }
    };
    function finish(res, abort) {
      if (done) return;
      done = true;
      cleanup();
      if (abort) { try { if (typeof bot.stopDigging === 'function') bot.stopDigging(); } catch (e) { /* best-effort */ } }
      resolve(res);
    }
    if (token && token.cancelled) { done = true; resolve({ ok: false, reason: 'cancelled' }); return; }
    try { if (typeof bot.on === 'function') bot.on('forcedMove', onMove); } catch (e) { /* best-effort */ }
    timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }, true), timeoutMs);
    if (token) poll = setInterval(() => { if (token.cancelled) finish({ ok: false, reason: 'cancelled' }, true); }, pollMs);
    let p;
    const failed = (e) => { if (typeof opts.onError === 'function') opts.onError(e); finish({ ok: false, reason: 'error' }, false); };
    try { p = typeof opts.dig === 'function' ? opts.dig(block) : bot.dig(block); } catch (e) { failed(e); return; }
    Promise.resolve(p).then(() => finish({ ok: true }, false), failed);
  });
}

// ─── TOUT `bot.dig` SE TERMINE (23/12, butp1/NethBot3 : 15 min de `descend_y16` figées) ──────────
// `boundedDig` ne protège que l'abri. Le creusage des skills, de collectBlock et du pathfinder appelle `bot.dig` nu : un
// /home pendant le coup décharge la colonne, la fin du coup n'y écrit rien (`blockUpdate` jamais émis) et
// `stopDigging` ne fait plus rien (`targetDigBlock` déjà null). On borne donc `bot.dig` lui-même, une fois :
// temps de casse calculé par mineflayer (obsidienne, main nue, eau, en l'air compris) + marge ; et rejet
// immédiat quand le serveur nous a emmenés loin du bloc.
const DIG_MARGIN_MS = 5000;          // regard humain, latence, tick en retard
const DIG_FAR_DIST = 10;             // portée 5 : au-delà du double, le bloc n'est plus le nôtre
const DIG_FALLBACK_MS = 30000;       // temps de casse illisible
const LATE_START_TRIES = 20;         // × 100 ms : le regard d'un creusage déjà rejeté finit, on l'arrête à son départ
const SWAP_CONFIRM_MS = 100;         // le serveur relit le sac après chaque clic : une case fausse un instant n'est pas un échange
const BOUNDED = Symbol.for('mca.digBound.bounded');

/** « Digging aborted: … » : même famille que l'arrêt de mineflayer, donc passagère pour les appelants. */
function digAbortError(why) {
  const e = new Error(`Digging aborted: ${why}`);
  e.digAbort = why;
  return e;
}
const isTeleportDigError = (e) => !!e && (e.digAbort === 'teleported' || /Digging aborted: teleported/.test(String(e.message || e)));

// L'OUTIL CHANGE PENDANT LE COUP (23/12). Le serveur juge la casse avec ce que le bot tient À LA FIN : pioche cassée au coup
// d'avant (314 relevées), four sorti par un autre système… il refuse, mineflayer croit le bloc parti, et le bot pousse dans
// un bloc fantôme : 143 positions refusées (carteC11/NethBot3), 12 des 30 « floating » dans les 20 s après une pioche
// cassée. Le vrai jeu recommence le coup quand l'objet en main change. Ici on le coupe : l'appelant reprend, outil en main.
const _heldType = (bot) => (bot.heldItem ? bot.heldItem.type : null);
/** Ce que le bot tient casse-t-il `block` moins vite que l'objet de type `was` ? Faux si on ne sait pas. */
function slowerTool(bot, block, was) {
  const now = _heldType(bot);
  if (now === was || typeof block.digTime !== 'function') return false;
  try { return block.digTime(now, false, false, false, [], {}) > block.digTime(was, false, false, false, [], {}); } catch (e) { return false; }
}

/** Enveloppe `bot.dig` (idempotent). À poser AVANT les autres enveloppes : leurs attentes ne sont pas du creusage. */
function boundBotDig(bot, { marginMs = DIG_MARGIN_MS, emit = () => {} } = {}) {
  if (!bot || typeof bot.dig !== 'function' || bot[BOUNDED]) return false;
  bot[BOUNDED] = true;
  const orig = bot.dig;
  let calls = 0;
  bot.dig = function boundDig(block) {
    const args = arguments;
    if (!block || !block.position) return orig.apply(this, args);
    const id = ++calls;
    const ev = `blockUpdate:${block.position}`;
    const before = new Set(bot.listeners(ev));
    const ours = () => bot.listeners(ev).filter((f) => !before.has(f) && f.name === 'onBlockUpdate');
    let ms = DIG_FALLBACK_MS;
    try { const t = bot.digTime(block); if (Number.isFinite(t)) ms = t; } catch (e) { /* `dig` lèvera lui-même */ }
    const was = _heldType(bot), t0 = Date.now();
    return new Promise((resolve, reject) => {
      let done = false, swap = null;
      const settle = (fn, v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(swap);
        bot.removeListener('forcedMove', onMove);
        bot.removeListener('heldItemChanged', onHeld);
        fn(v);
      };
      // Rien ne reste derrière : ni le coup en cours, ni l'écouteur de mineflayer (il finirait le creusage SUIVANT).
      const drop = (tries) => {
        if (calls !== id) { ours().slice(0, 1).forEach((f) => bot.removeListener(ev, f)); return; }
        const left = ours();
        if (!left.length && tries > 0) { setTimeout(() => drop(tries - 1), 100); return; }
        const cur = bot.targetDigBlock;
        if (cur && cur.position && cur.position.equals(block.position)) bot.stopDigging();
        left.forEach((f) => bot.removeListener(ev, f));
      };
      const abort = (why) => {
        if (done) return;
        const p = bot.entity && bot.entity.position;
        emit({ type: 'dig_aborted', why, block: block.name, x: block.position.x, y: block.position.y, z: block.position.z,
          dist: p ? Math.round(p.distanceTo(block.position)) : null, expected_ms: Math.round(ms) });
        settle(reject, digAbortError(why));
        drop(LATE_START_TRIES);
      };
      const onMove = () => {
        const p = bot.entity && bot.entity.position;
        if (p && p.distanceTo(block.position) > DIG_FAR_DIST) abort('teleported');
      };
      const judge = () => { swap = null; if (slowerTool(bot, block, was)) abort('tool'); };
      const onHeld = () => {
        if (done || swap || !slowerTool(bot, block, was)) return;
        if (t0 + ms - Date.now() <= 1.5 * SWAP_CONFIRM_MS) judge(); else swap = setTimeout(judge, SWAP_CONFIRM_MS);
      };
      const timer = setTimeout(() => abort('no_answer'), ms + marginMs);
      bot.on('forcedMove', onMove);
      bot.on('heldItemChanged', onHeld);
      (async () => orig.apply(this, args))().then((v) => settle(resolve, v), (e) => settle(reject, e));
    });
  };
  return true;
}

module.exports = { boundBotDig, digAbortError, isTeleportDigError, DIG_MARGIN_MS, DIG_FAR_DIST, boundedDig, boundedEquip, bounded, classifyForcedMove, DIG_STEP_TIMEOUT_MS, EQUIP_TIMEOUT_MS,
  FORCED_MOVE_DISPLACE_DIST, FORCED_MOVE_TELEPORT_DIST };
