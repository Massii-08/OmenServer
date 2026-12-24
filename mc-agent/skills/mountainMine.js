'use strict';
// LE CHANTIER DE FER DE MONTAGNE (23/12). Mesuré sur 205 sorties de 20 parties : 3,4 fers/min ; 29 % des trajets de
// collectBlock coupés (45 % quand le réflexe de chasse s'en mêle) ; 19 sorties `unreachable`, dont 10 où l’A* rendait
// « Took to long to decide path » ; et une sortie coupée à 300 s (rdvp1/NethBot3) comptée comme un échec avec 9 fers en poche.
// Un joueur va au minerai LE PLUS PROCHE, casse tout ce qu'il voit à portée de bras, ramasse, puis fait un pas de
// plus. Il s'arrête quand il a son compte, ou quand le soir vient.
// Effets injectés (index.js, runMountainIron) : ce fichier ne décide que de l'ordre et de l'arrêt.

const INTERRUPT_RETRIES = 2;      // un trajet COUPÉ (fuite, combat) n'est pas un verdict sur le minerai
const MAX_CUTS = 12;              // coupé tant de fois : on rend la main, la grappe reste bonne
const DEAD_ENDS = 3;              // minerais inatteignables d'affilée avant de quitter la grappe
const LAST_CALL_MS = 8000;        // il reste moins que ça : on ne repart pas vers un autre minerai
const GRAB_LATE_MS = 4000;        // l'heure passée, ce qui est tombé se ramasse encore (la tâche qui nous porte tient 5 s de plus)

/** PUR — le minerai restant le plus proche de `from` (null = aucun). */
function nearestOre(left, from) {
  let best = null, bestD = Infinity;
  for (const o of left) {
    const d = from ? Math.hypot(o.x + 0.5 - from.x, o.y - from.y, o.z + 0.5 - from.z) : 0;
    if (d < bestD) { best = o; bestD = d; }
  }
  return best;
}

/**
 * d = { ores, tok, deadline, now(), pos(), stateOf(ore) 'ore'|'gone'|'unloaded', stop() → 'enough'|'dusk'|null, moved() (téléporté),
 *       canMine(), repick() (async, optionnel : en refaire une ici), survival(), goto(ore, tok, ms) → {reached, interrupted, why}, settle(tok), wet() (async, true = coincé dans l'eau),
 *       dig(ore, left, tok) → [minerais cassés], vein(ore, tok) → n }   (tok.grab : le jeton du ramassage ; tok.until : l'heure de repartir)
 * → { outcome, why, reached, gone, mined, cut, left, travel_ms, mine_ms }
 */
async function mountainMine(d) {
  const left = d.ores.slice();
  const tries = new Map();
  const r = { outcome: 'done', why: null, reached: 0, gone: 0, mined: 0, cut: 0, left: 0, travel_ms: 0, mine_ms: 0 };
  // Pourquoi s'arrêter maintenant ? Relu entre deux gestes ET par chaque geste, à travers le jeton dérivé.
  const hard = () => (d.tok.cancelled ? 'cancelled' : d.moved() ? 'interrupted' : null);
  const halt = () => hard() || (d.now() >= d.deadline ? 'timeout' : d.stop());
  // `grab` : le jeton du ramassage. Compte atteint, soir ou heure passée, on ne casse plus ; ce qui est tombé se ramasse quand même.
  const step = { get cancelled() { return !!halt(); }, until: d.deadline,
    grab: { get cancelled() { return !!hard() || d.now() >= d.deadline + GRAB_LATE_MS; } } };
  const drop = (o) => { const i = left.indexOf(o); if (i >= 0) left.splice(i, 1); };
  let dead = 0;
  while (left.length) {
    const why = halt();
    if (why) { r.outcome = why; break; }
    if (d.deadline - d.now() < LAST_CALL_MS) { r.outcome = 'timeout'; break; }
    // Trois trajets coupés vers le même : un autre d'abord, on y reviendra par un autre côté.
    const turn = (o) => Math.floor((tries.get(o) || 0) / (INTERRUPT_RETRIES + 1));
    const first = Math.min(...left.map(turn));
    const ore = nearestOre(left.filter((o) => turn(o) === first), d.pos());
    const st = d.stateOf(ore);
    if (st === 'gone') { r.gone++; drop(ore); continue; }
    if (!d.canMine() && !(d.repick && await d.repick())) { r.outcome = 'no_pick'; break; }
    await d.survival();
    if (step.cancelled) continue;
    const t0 = d.now();
    const go = await d.goto(ore, step, d.deadline - t0);
    r.travel_ms += d.now() - t0;
    if (!go.reached) {
      if (step.cancelled) continue;
      r.why = go.why || null;
      if (go.interrupted) {
        // La fuite a coupé, le chemin n'a rien dit : 9 des 11 grappes `unreachable` n'avaient que ça (30 min de mise de côté).
        tries.set(ore, (tries.get(ore) || 0) + 1);
        if (++r.cut >= MAX_CUTS) { r.outcome = 'interrupted'; break; }
        await d.settle(step);
        continue;
      }
      drop(ore);
      if (++dead >= DEAD_ENDS) { r.outcome = 'unreachable'; break; }
      continue;
    }
    dead = 0;
    r.reached++;
    if (await d.wet()) { r.outcome = 'water'; break; }
    const t1 = d.now();
    const got = await d.dig(ore, left.slice(), step);
    for (const o of got) drop(o);
    r.mined += got.length;
    // Pas en vue d'ici (derrière un bloc) : l'ancien geste, qui s'en approche et l'ouvre. Sa pioche cassée devant : le minerai reste à prendre.
    if (!got.includes(ore) && !step.cancelled) { const n = await d.vein(ore, step); r.mined += n; if (n || d.canMine()) drop(ore); }
    r.mine_ms += d.now() - t1;
  }
  r.left = left.length;
  if ((r.outcome === 'done' || r.outcome === 'unreachable') && r.reached === 0) r.outcome = r.gone >= d.ores.length ? 'gone' : 'unreachable';
  return r;
}

module.exports = { mountainMine, nearestOre, INTERRUPT_RETRIES, MAX_CUTS, DEAD_ENDS, LAST_CALL_MS, GRAB_LATE_MS };
