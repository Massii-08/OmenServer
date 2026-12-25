'use strict';
// BUT CALÉ (23/12) : le planner rend la main après 4 échecs d'un même but et attendait 90 s, sans rien faire.
// Ici le but calé est mis de côté HOLD_MS et l'on dit quels autres buts se font SANS lui. Tout but qui cale à son
// tour est mis de côté aussi : quand il n'en reste aucun, l'appelant fait sa pause — pas de boucle.
const HOLD_MS = 90000;
const FORGET_MS = 10 * 60 * 1000;      // calé il y a plus longtemps : on repart de la pause courte
const PAUSES_S = [30, 60, 90];

const n = (inv, name) => (inv && inv[name]) || 0;
const stonePick = (inv) => ['stone', 'iron', 'diamond', 'netherite'].some((t) => n(inv, `${t}_pickaxe`) > 0);
const orePick = (inv) => ['iron', 'diamond', 'netherite'].some((t) => n(inv, `${t}_pickaxe`) > 0);
const anyPick = (inv) => Object.keys(inv || {}).some((k) => k.endsWith('_pickaxe') && inv[k] > 0);

/** PUR — ce but a-t-il ses moyens MAINTENANT, sans le but calé ? Les crafts en chaîne : non (ils dépendent de lui). */
function doable(g, ctx = {}) {
  const inv = ctx.inv || {};
  const y = ctx.y;
  switch (g && g.skill) {
    case 'gather': return anyPick(inv);
    case 'gatherLog': return y !== undefined && y > 40;
    case 'mountainIron': case 'caveIron': case 'descendDiagonal': return stonePick(inv);
    case 'caveHunt': return orePick(inv);   // au fond, pioche en diamant infaisable : cinq pauses au lieu de chasser (25/12, siteE7/NethBot2)
    case 'branchMine': return stonePick(inv) && y !== undefined && y <= ((g.args && g.args.targetY) || 16) + 2;
    default: return false;
  }
}

/** `chain` : l'ordre compte, un but redevenu nécessaire AVANT le but calé passe normalement. */
function createStallHold({ chain = [], now = Date.now } = {}) {
  const held = new Map();              // nom → { at, times, g, skill, idx }
  // Un but calé puis atteint autrement ne filtre plus rien.
  const met = (g, ctx) => { try { return !!g.met(ctx); } catch (e) { return false; } };
  const live = (ctx) => [...held.values()].filter((h) => now() - h.at < HOLD_MS && !met(h.g, ctx));
  return {
    /** Note le but calé ; rend la pause (s) à faire si rien d'autre n'est possible. */
    stalled(g) {
      if (!g) return PAUSES_S[PAUSES_S.length - 1];
      const h = held.get(g.name);
      const times = h && now() - h.at < FORGET_MS ? h.times + 1 : 1;
      held.set(g.name, { at: now(), times, g, skill: g.skill, idx: chain.indexOf(g) });
      return PAUSES_S[Math.min(times, PAUSES_S.length) - 1];
    },
    /** `skip` du planner : tant qu'un but est de côté, seuls passent les buts faisables d'une autre nature. */
    skip(g, ctx) {
      const l = live(ctx);
      if (!l.length || !g) return false;
      const h = held.get(g.name);
      if (h && now() - h.at < HOLD_MS) return true;
      if (chain.indexOf(g) < Math.min(...l.map((x) => x.idx))) return false;
      if (g.skill !== 'gather' && l.some((x) => x.skill === g.skill)) return true;
      return !doable(g, ctx);
    },
  };
}

module.exports = { createStallHold, doable, HOLD_MS, PAUSES_S };
