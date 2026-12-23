'use strict';
// EN TRAJET, LE CORPS SUIT LE CHEMIN, PAS LE REGARD (23/12, carteC15/NethBot3 4,47 : 20 PV → 0 dans la lave). mineflayer fait
// avancer et sauter le bot dans l'axe de sa tête, et mineflayer-pathfinder ne la remet sur son chemin qu'une fois par tick ; en
// l'air, si la case suivante est à creuser, plus du tout avant le sol. Un regard posé entre deux ticks (jeter des pierres,
// frapper en marchant, tendre un objet) emportait donc un pas, ou tout un saut, de travers : ici l'ancien regard, rendu en plein
// saut, a fait manquer le bloc visé. La tête tourne toujours (l'objet part du bon côté), les jambes gardent le cap du chemin.

const LEGS = Symbol.for('mca.steadyLegs');

/**
 * À brancher après tout ce qui choisit un cap dans `physicsTick` (pathfinder, foulée, bouclier). Ne joue que pendant un trajet
 * du pathfinder : qui conduit à la main tourne la tête pour aller ailleurs. `onKeep(écart, en l'air ou au départ d'un saut)`.
 * Rend false si la physique n'est pas encore là. Idempotent.
 */
function installSteadyLegs(bot, onKeep = () => {}) {
  const ph = bot && bot.physics;
  if (!ph || typeof ph.simulatePlayer !== 'function' || !bot.pathfinder) return false;
  if (ph[LEGS]) return true;
  const base = ph.simulatePlayer;
  let course = null;                 // le cap du trajet, null hors trajet
  let before = null;                 // la tête au début du tick
  let keys = null; let mine = null;  // les touches du vrai bot : pathfinder et foulée simulent aussi des trajets
  bot.prependListener('physicsTick', () => { mine = keys; before = bot.entity ? bot.entity.yaw : null; });
  // Tournée pendant le tick : c'est un cap. Sinon l'ancien vaut encore (le pathfinder se tait jusqu'au sol).
  bot.on('physicsTick', () => {
    if (!bot.entity || !bot.pathfinder.isMoving()) course = null;
    else if (course === null || bot.entity.yaw !== before) course = bot.entity.yaw;
  });
  bot.on('forcedMove', () => { course = null; });
  ph.simulatePlayer = function steadyLegs(st, world) {
    keys = st.control;
    if (course !== null && keys && keys === mine && st.yaw !== course && bot.pathfinder.isMoving()) {
      const off = Math.abs(Math.atan2(Math.sin(st.yaw - course), Math.cos(st.yaw - course)));
      st.yaw = course;
      if (keys.forward || keys.back || keys.left || keys.right) onKeep(off, !st.onGround || !!keys.jump);
    }
    return base.call(this, st, world);
  };
  ph[LEGS] = true;
  return true;
}

module.exports = { installSteadyLegs };
