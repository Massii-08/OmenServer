'use strict';
// ─── FIN D'UN SKILL EXPIRÉ (audit 22/12) ────────────────────────────────────────────────────────
// `withTimeout` rend la main à l'heure dite mais n'annule RIEN : le skill continuait derrière et pilotait le
// bot en même temps que le suivant. index.boundedTask annule son jeton propre puis attend ICI, un temps
// BORNÉ, qu'il soit vraiment sorti. Un geste critique (nage hors de l'eau, bouchée, lave) se termine
// d'abord : pas d'arrêt du mouvement tant qu'il dure (plafond criticalMs).
const GRACE_MS = 5000;        // un skill relit son jeton entre deux gestes (dig, pas) : quelques secondes
const LAST_MS = 2000;         // après l'arrêt du bras, un bot.dig rejette aussitôt
const CRITICAL_MS = 20000;

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Attend la sortie de `p` (résolue OU rejetée). stop() = arrêt du mouvement, différé après un geste critique ;
 * hardStop() = arrêt du bras compris, une fois, si le skill n'est pas sorti dans la grâce.
 * → { exited, waitedMs, critical, aborted? }
 */
async function awaitExit(p, o = {}) {
  const now = o.now || Date.now;
  const sleep = o.sleep || _sleep;
  const poll = o.pollMs || 200;
  const grace = o.graceMs != null ? o.graceMs : GRACE_MS;
  const last = o.lastMs != null ? o.lastMs : LAST_MS;
  const critMax = o.criticalMs != null ? o.criticalMs : CRITICAL_MS;
  const call = (fn) => { try { return typeof fn === 'function' ? fn() : undefined; } catch (e) { return undefined; } };
  let exited = false;
  const done = () => { exited = true; };
  const settled = Promise.resolve(p).then(done, done);
  const t0 = now();
  let critical = false;
  const out = (extra) => Object.assign({ exited, waitedMs: now() - t0, critical }, extra || {});
  // → 'exited' | 'aborted' | 'time' | 'free' (le geste critique est fini)
  const until = async (limit, wantFree) => {
    const s = now();
    for (;;) {
      await Promise.race([settled, sleep(poll)]);
      if (exited) return 'exited';
      if (call(o.aborted)) return 'aborted';
      if (wantFree && !call(o.critical)) return 'free';
      if (now() - s >= limit) return 'time';
    }
  };
  if (call(o.critical)) {
    critical = true;
    const w = await until(critMax, true);
    if (w === 'aborted') return out({ aborted: true });
    if (w !== 'free') return out();              // sorti, ou plafond : jamais d'arrêt PAR-DESSUS un geste vital
    call(o.stop);
  }
  let w = await until(grace, false);
  if (w === 'time' && !call(o.critical)) { call(o.hardStop); w = await until(last, false); }
  return out(w === 'aborted' ? { aborted: true } : null);
}

/** `t` est-il `anc`, ou un jeton dérivé (deriveToken / tranche) de lui ? */
function tokenDescendsFrom(t, anc) {
  for (let i = 0; t && i < 20; i++) { if (t === anc) return true; t = t.parent; }
  return false;
}

module.exports = { awaitExit, tokenDescendsFrom, GRACE_MS, LAST_MS, CRITICAL_MS };
