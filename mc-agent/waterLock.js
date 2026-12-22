'use strict';
// ─── QUI TIENT LES COMMANDES DANS L'EAU (audit 22/12, étape 1) ──────────────────────────────────
// Vingt endroits lancent escapeWater (réflexe d'oxygène, watchdogs, pré-hooks de skills). Deux nages en même
// temps se défaisaient : la première finie relâchait jump/forward de l'autre, et le garde-temps d'un goto
// coupait le but du voisin. Ici : UN titulaire, avec une priorité et un BAIL. Plus prioritaire = prend la
// main ; égal ou moins = refusé (l'appelant rejoint la nage en cours). Le titulaire renouvelle à chaque tour ;
// s'il meurt, le bail tombe tout seul. Module PUR (horloge injectable) ; la glue est dans index.escapeWater.
const WATER_PRIO = { SWIM: 1, SURVIVAL: 2 };
const MAX_LEASE_MS = 60000;

function createWaterLock({ now = Date.now } = {}) {
  let cur = null;   // { owner, prio, until }
  const clamp = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_LEASE_MS) : MAX_LEASE_MS);
  const holder = () => { if (cur && now() >= cur.until) cur = null; return cur; };
  const held = (lease) => !!lease && holder() === lease;
  return {
    holder, held,
    /** → bail, ou null si quelqu'un d'au moins aussi prioritaire tient déjà. */
    acquire(owner, prio, ms) {
      const h = holder();
      if (h && h.prio >= prio) return null;
      cur = { owner, prio, until: now() + clamp(ms) };
      return cur;
    },
    /** Prolonge ; false = bail perdu : le titulaire doit s'effacer sans toucher aux commandes. */
    renew(lease, ms) { if (!held(lease)) return false; lease.until = now() + clamp(ms); return true; },
    release(lease) { if (!held(lease)) return false; cur = null; return true; },
  };
}

module.exports = { createWaterLock, WATER_PRIO, MAX_LEASE_MS };
