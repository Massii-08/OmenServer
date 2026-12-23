'use strict';
// ─── SORCIÈRE : FUIR POUR DE VRAI (23/12) ───────────────────────────────────────────────────────
// carteB3/NethBot1 29,75 : trois `reflex flee flee_only` en 3 s, et le bot meurt sur la case où il était. La fuite
// visait un point à 20 blocs DANS LA ROCHE ; pour y aller il fallait creuser, or le duel (une sorcière à ≤ 4,5 blocs)
// retient chaque coup de pioche jusqu'à sa propre fin. Ici : un couloir ouvert qui sort de sa vue ou de sa portée (elle
// lance à 10 blocs), sinon l'épée si elle est au contact, sinon un muret.
// PUR : ni bot ni horloge. Câblage : index.js, witchTick.

const START_DIST = 10;              // portée de ses potions
const FAR_DIST = 14;
const HIDE_MIN = 5;                 // hors de vue mais collée derrière le coin : elle y est dans la seconde
const REACH = 3.5;
const HIDDEN_MS = 800;
const MAX_MS = 8000;
const FIGHT_HP = 14;
const RUNS_MAX = 3;                 // autant de fuites en RUNS_MS : elle nous suit, on règle la question
const RUNS_MS = 45000;

/** PUR — que faire ? 'run' (un chemin existe) | 'fight' | 'wall' | 'dig' | null (rien à craindre). */
function witchPlan({ dist, seen, route, hasBlock, armed, hp, runs = 0 } = {}) {
  if (!seen || !(dist <= START_DIST)) return null;
  if (armed && runs >= RUNS_MAX && hp >= FIGHT_HP) return 'fight';
  if (route) return 'run';
  if (armed && dist <= REACH) return 'fight';               // dos au mur : 26 PV, elle ne frappe pas au corps à corps
  if (hasBlock) return 'wall';
  return armed ? 'fight' : 'dig';
}

/** PUR — la fuite est-elle finie ? null | 'gone' | 'far' | 'hidden' | 'walled' | 'max'. */
function witchFleeDone({ dist, seen, hiddenMs = 0, walled = false, elapsedMs = 0 } = {}) {
  if (dist == null) return 'gone';
  if (walled && !seen) return 'walled';
  if (dist >= FAR_DIST) return 'far';
  if (!seen && hiddenMs >= HIDDEN_MS && dist >= HIDE_MIN) return 'hidden';
  return elapsedMs >= MAX_MS ? 'max' : null;
}

module.exports = { witchPlan, witchFleeDone, START_DIST, FAR_DIST, HIDE_MIN, MAX_MS, RUNS_MS, REACH };
