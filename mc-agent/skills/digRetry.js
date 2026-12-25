'use strict';
// UN CREUSAGE COUPÉ SE REPREND SUR PLACE (23/12 : 18 descentes de but et 16 de nuit perdues en `dig_failed`).
// mineflayer n'a qu'UN dig à la fois : tout autre `bot.dig` (minerai à portée, pathfinder), une bouchée, un duel ou une
// fuite de creeper le coupe (« Digging aborted »). Trois essais en 2 s tombaient tous pendant la même bouchée ou la même
// fuite (6 s). Une coupure EXPLIQUÉE (la main est prise, `busy`) ne compte donc pas comme un essai : on attend la main.
const { swallow } = require('../swallow');
const { bestToolFor } = require('../tools');
const { cheapestPickFor } = require('../gear');
let _emit; try { _emit = require('../io').emit; } catch (e) { _emit = () => {}; }

const DIG_ATTEMPTS = 3;             // coupures sans explication
const DIG_FREE_MS = 12000;          // temps de pioche perdu sur un même bloc, main libre : au-delà, deux systèmes se battent
const DIG_BUSY_MS = 90000;          // survie comprise : au-delà, l'appelant décide
const CUT_PAUSE_MS = 100;
const FOREIGN_DIG_WAIT_MS = 3000;   // dig d'un autre en cours : on le laisse finir (minerai = ~1-2 s)
const BUSY_WAIT_MS = 15000;         // repas, duel, fuite : tous bornés plus court que ça
const SHELL_WAIT_MS = 60000;        // fermé dans sa coquille (index.js, packShell, 50 s au plus) : un coup de pioche l'ouvrirait
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isTransientDigError(msg) { return /aborted/i.test(String(msg || '')); }

const _bag = (bot) => (bot.inventory && bot.inventory.items()) || [];
const hasPick = (bot) => _bag(bot).some((i) => i && i.name && i.name.endsWith('_pickaxe'));
/** L'outil à tenir pour ce bloc, relu dans le sac : celui du coup d'avant a pu casser. */
function toolFor(bot, block) {
  const name = cheapestPickFor(_bag(bot), block.name);
  return (name && _bag(bot).find((i) => i.name === name)) || bestToolFor(bot, block);
}
/** Même règle pour la roche ; la pelle et la hache gardent la terre et le bois. */
function rockToolFor(bot, block) {
  const tool = bestToolFor(bot, block);
  return tool && /_pickaxe$/.test(tool.name) ? toolFor(bot, block) : tool;
}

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
    if (Date.now() - t0 >= (h === 'dig' ? digMs : h === 'shell' ? SHELL_WAIT_MS : busyMs)) return false;
    await _sleep(Math.max(1, stepMs));
  }
}

/**
 * PUR — qui a appelé `stopDigging` ? `diggingAborted` part pendant cet appel : la pile le nomme. → `fonction@fichier:ligne`,
 * 'pathfinder', 'dig' (un autre creusage, appelant perdu) ou null.
 */
function cutterFromStack(stack) {
  let other = null;
  for (const raw of String(stack || '').split('\n').slice(1)) {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(raw);
    if (!m || /^node:/.test(m[2])) continue;
    const fn = (m[1] || '?').replace(/ \[as .*\]$/, '').replace(/^.*\./, '');
    if (/mineflayer-pathfinder/.test(m[2])) return 'pathfinder';
    if (/node_modules/.test(m[2])) { if (fn === 'dig') other = 'dig'; continue; }
    if (/[\\/]digRetry\.js$/.test(m[2]) || fn === 'stopMotion' || fn === 'stopDigging') continue;
    return `${fn}@${m[2].replace(/^.*[\\/]/, '')}:${m[3]}`;
  }
  return other;
}

/**
 * Creuse, en reprenant le MÊME bloc après une coupure. « Digging aborted » ne vient jamais du bloc : un de nos systèmes a
 * appelé `stopDigging`. Coupure expliquée (main prise au même instant ou juste après, ou appelant connu) → on reprend tant
 * que ça n'a pas coûté `freeMs` de pioche pour rien ; sans aucune explication → DIG_ATTEMPTS essais.
 *  reread() : relit le bloc avant un nouvel essai → { block } | { done:true } (parti) | { stop:{…} } (eau, hors de portée…).
 *  prepare(block) : remet l'outil en main avant un nouvel essai (la bouchée ou le duel l'a changé) ; faux = plus d'outil, on
 *  s'arrête ({ noTool:true }) au lieu de finir à la main.
 *  expired() : vrai → on rend la main au prochain essai ({ expired:true }).
 *  aim(block) : place le regard avant chaque essai ; mineflayer ne le bouge alors pas (sous les pieds, il viserait un cap au hasard).
 * → { ok:true } | { ok:false, err, cancelled? } | { ok:false, err, …stop }, toujours avec `waited` (ms).
 * Événement `dig_cut` { by, n, ok, block } : un par bloc coupé par un système connu.
 */
async function digPersist(bot, block, { token = null, busy = null, retryMs = 400, reread, prepare = null, expired = null, aim = null,
  freeMs = DIG_FREE_MS, busyMaxMs = DIG_BUSY_MS, say = _emit } = {}) {
  const cuts = { by: null, n: 0 };
  const r = await _persist(bot, block, { token, busy, retryMs, reread, prepare, expired, aim, freeMs, busyMaxMs }, cuts);
  if (cuts.by) { try { say({ type: 'dig_cut', by: cuts.by, n: cuts.n, ok: !!r.ok, block: block && block.name }); } catch (e) { swallow('dig:say', e); } }
  return r;
}

async function _persist(bot, block, { token, busy, retryMs, reread, prepare, expired, aim, freeMs, busyMaxMs }, cuts) {
  let err = null;
  let waited = 0;                    // temps rendu à la survie : l'appelant ne le compte pas comme de la lenteur
  let free = 0;                      // pioche et pauses pour rien, la main étant à nous
  let cur = block;
  let tries = 0;
  const t00 = Date.now();
  const wait = async () => {
    const t0 = Date.now();
    await waitHandFree(bot, { token, busy, stepMs: Math.min(100, retryMs) });
    waited += Date.now() - t0;
  };
  for (let n = 0; tries < DIG_ATTEMPTS && free < freeMs && Date.now() - t00 < busyMaxMs; n++) {
    if (token && token.cancelled) return { ok: false, cancelled: true, err, waited };
    await wait();
    if (token && token.cancelled) return { ok: false, cancelled: true, err, waited };
    if (n > 0) {
      if (expired && expired()) return { ok: false, err, waited, expired: true };
      const r = reread();
      if (r.done) return { ok: true, waited };
      if (r.stop) return Object.assign({ ok: false, err, waited }, r.stop);
      cur = r.block;
      if (prepare && (await prepare(cur)) === false) return { ok: false, err, waited, noTool: true };
    }
    let by = null;
    const onCut = () => { by = cutterFromStack(new Error().stack) || by; };
    const hear = typeof bot.on === 'function' && typeof bot.removeListener === 'function';
    if (hear) bot.on('diggingAborted', onCut);
    const t1 = Date.now();
    try { if (aim) { await aim(cur); await bot.dig(cur, 'ignore'); } else await bot.dig(cur); return { ok: true, waited }; }
    catch (e) {
      err = (e && e.message) ? String(e.message).slice(0, 80) : String(e);
      if (!isTransientDigError(err)) return { ok: false, err, waited };
      if (e && e.digAbort) by = e.digAbort;                    // coupé par digBound.js, qui dit pourquoi (outil changé…)
      if (by) { cuts.by = by; cuts.n++; }
      // Celui qui coupe lève souvent son drapeau juste après : on regarde pendant la pause. Appelant connu, main libre : on
      // reprend presque aussitôt, comme un joueur qui rappuie.
      const pause = by ? Math.min(retryMs, CUT_PAUSE_MS) : retryMs;
      let held = handHolder(bot, busy);
      for (const t2 = Date.now(); !held && Date.now() - t2 < pause;) { await _sleep(Math.max(1, Math.min(50, pause))); held = handHolder(bot, busy); }
      if (!held) { free += Date.now() - t1; if (!by) tries++; }
    } finally { if (hear) bot.removeListener('diggingAborted', onCut); }
  }
  return reread().done ? { ok: true, waited } : { ok: false, err, waited };   // le bloc a peut-être cédé côté serveur entre-temps
}

module.exports = { digPersist, waitHandFree, handHolder, isTransientDigError, cutterFromStack, toolFor, rockToolFor, hasPick, DIG_ATTEMPTS, DIG_FREE_MS, BUSY_WAIT_MS };
