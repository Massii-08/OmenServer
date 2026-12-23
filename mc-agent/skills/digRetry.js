'use strict';
// UN CREUSAGE COUPÉ SE REPREND SUR PLACE (23/12 : 18 descentes de but et 16 de nuit perdues en `dig_failed`).
// mineflayer n'a qu'UN dig à la fois : tout autre `bot.dig` (minerai à portée, pathfinder), une bouchée, un duel ou une
// fuite de creeper le coupe (« Digging aborted »). Trois essais en 2 s tombaient tous pendant la même bouchée ou la même
// fuite (6 s). Une coupure EXPLIQUÉE (la main est prise, `busy`) ne compte donc pas comme un essai : on attend la main.
const { swallow } = require('../swallow');

const DIG_ATTEMPTS = 3;             // coupures sans explication
const DIG_ABORTS_MAX = 8;           // toutes coupures confondues, sur un même bloc
const FOREIGN_DIG_WAIT_MS = 3000;   // dig d'un autre en cours : on le laisse finir (minerai = ~1-2 s)
const BUSY_WAIT_MS = 15000;         // repas, duel, fuite : tous bornés plus court que ça
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isTransientDigError(msg) { return /aborted/i.test(String(msg || '')); }

/** Qui tient la main ? `busy()` (survie) ou un autre dig ; null = personne. */
function handHolder(bot, busy) {
  let b = null;
  if (typeof busy === 'function') { try { b = busy(); } catch (e) { swallow('dig:busy', e); } }
  return b || (bot.targetDigBlock ? 'dig' : null);
}

/** Attend que la main soit libre (borné). true = libre. */
async function waitHandFree(bot, { token = null, busy = null, stepMs = 100, digMs = FOREIGN_DIG_WAIT_MS, busyMs = BUSY_WAIT_MS } = {}) {
  const t0 = Date.now();
  for (;;) {
    const h = handHolder(bot, busy);
    if (!h) return true;
    if (token && token.cancelled) return false;
    if (Date.now() - t0 >= (h === 'dig' ? digMs : busyMs)) return false;
    await _sleep(Math.max(1, stepMs));
  }
}

/**
 * Creuse, en reprenant le MÊME bloc après une coupure.
 *  reread() : relit le bloc avant un nouvel essai → { block } | { done:true } (parti) | { stop:{…} } (eau, hors de portée…).
 *  prepare(block) : remet l'outil en main avant un nouvel essai (la bouchée ou le duel l'a changé).
 *  expired() : vrai → on rend la main au prochain essai ({ expired:true }).
 * → { ok:true } | { ok:false, err, cancelled? } | { ok:false, err, …stop }, toujours avec `waited` (ms).
 */
async function digPersist(bot, block, { token = null, busy = null, retryMs = 400, reread, prepare = null, expired = null } = {}) {
  let err = null;
  let waited = 0;                    // temps rendu à la survie : l'appelant ne le compte pas comme de la lenteur
  let cur = block;
  let tries = 0;
  for (let n = 0; n < DIG_ABORTS_MAX && tries < DIG_ATTEMPTS; n++) {
    if (token && token.cancelled) return { ok: false, cancelled: true, err, waited };
    const t0 = Date.now();
    await waitHandFree(bot, { token, busy, stepMs: Math.min(100, retryMs) });
    waited += Date.now() - t0;
    if (token && token.cancelled) return { ok: false, cancelled: true, err, waited };
    if (n > 0) {
      if (expired && expired()) return { ok: false, err, waited, expired: true };
      const r = reread();
      if (r.done) return { ok: true, waited };
      if (r.stop) return Object.assign({ ok: false, err, waited }, r.stop);
      cur = r.block;
      if (prepare) await prepare(cur);
    }
    try { await bot.dig(cur); return { ok: true, waited }; }
    catch (e) {
      err = (e && e.message) ? String(e.message).slice(0, 80) : String(e);
      if (!isTransientDigError(err)) return { ok: false, err, waited };
      if (!handHolder(bot, busy)) tries++;
      await _sleep(retryMs);
    }
  }
  return reread().done ? { ok: true, waited } : { ok: false, err, waited };   // le bloc a peut-être cédé côté serveur entre-temps
}

module.exports = { digPersist, waitHandFree, handHolder, isTransientDigError, DIG_ATTEMPTS, DIG_ABORTS_MAX, BUSY_WAIT_MS };
