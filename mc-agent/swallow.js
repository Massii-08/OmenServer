'use strict';
// ─── ERREURS AVALÉES (audit 22/12) ──────────────────────────────────────────────────────────────
// Un `catch (e) {}` vide rend un TypeError aussi muet qu'un NoPath : la fonction est morte et rien ne le
// dit (pièges #55a, #56, #61). `swallow(contexte, e)` garde le même déroulé — l'erreur reste avalée, jamais
// de throw — mais COMPTE et journalise (event `swallowed`), avec un débit limité : une même cause au même
// endroit est dite une fois par minute, et 20 events par minute au plus, tous endroits confondus.
// À réserver aux endroits où une erreur peut cacher un vrai défaut ; pas aux nettoyages best-effort.
const REPEAT_MS = 60000;
const MAX_PER_MIN = 20;
const MAX_KEYS = 500;

/** Message d'une erreur quelconque, borné. Ne lève jamais. */
function errText(e) {
  try { return String((e && e.message) || e).slice(0, 200); } catch (x) { return 'unreadable_error'; }
}

function createSwallow({ emit = null, now = Date.now } = {}) {
  let out = emit;
  const counts = new Map();   // contexte → total
  const seen = new Map();     // contexte|cause → { at, skipped }
  let winAt = -Infinity;
  let winN = 0;
  function swallow(ctx, e) {
    try {
      const c = String(ctx || 'unknown');
      if (counts.size < MAX_KEYS || counts.has(c)) counts.set(c, (counts.get(c) || 0) + 1);
      const err = errText(e);
      const key = c + '|' + err.replace(/-?\d+(\.\d+)?/g, '#');   // « timeout at 12 » et « … 13 » = même cause
      const t = now();
      let s = seen.get(key);
      if (s && t - s.at < REPEAT_MS) { s.skipped++; return; }
      if (t - winAt >= REPEAT_MS) { winAt = t; winN = 0; }
      if (!out || winN >= MAX_PER_MIN) { if (s) s.skipped++; return; }
      winN++;
      const ev = { type: 'swallowed', ctx: c, err, count: counts.get(c) || 1 };
      if (s && s.skipped) ev.skipped = s.skipped;
      const name = e && e.name;
      if (name === 'TypeError' || name === 'ReferenceError' || name === 'RangeError') ev.defect = true;
      if (e && e.stack) ev.stack = String(e.stack).split('\n').slice(1, 5).map((l) => l.trim()).join(' < ').slice(0, 400);
      if (!s && seen.size >= MAX_KEYS) seen.delete(seen.keys().next().value);
      seen.set(key, { at: t, skipped: 0 });
      out(ev);
    } catch (x) { /* un journal ne casse jamais ce qu'il observe */ }
  }
  swallow.setEmit = (fn) => { out = typeof fn === 'function' ? fn : null; };
  swallow.counts = () => Object.fromEntries(counts);
  swallow.size = () => seen.size;
  return swallow;
}

// Instance partagée du process : muette tant qu'index.js ne l'a pas branchée (tests unitaires des skills).
const swallow = createSwallow();

module.exports = { swallow, setSwallowEmit: swallow.setEmit, createSwallow, errText };
