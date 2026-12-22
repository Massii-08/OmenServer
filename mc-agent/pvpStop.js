'use strict';
// FIN DE COMBAT SANS DRAPEAU. `PVP.stop()` de mineflayer-pvp appelle `pathfinder.stop()` puis attend
// `path_stop` 5 s. Or `pathfinder.stop()` n'arrête rien : il ARME un drapeau, lu au prochain nœud de chemin
// ou au prochain setGoal/setMovements. Au contact (chemin vide) rien ne le consomme : le but suivant
// (ramassage, travail, fuite) était annulé aussitôt, ou bien — 5 s plus tard — `setGoal(null)` effaçait un
// but posé entre-temps, et `stoppedAttacking` (qui déclenche le butin) arrivait 5 s trop tard.
//
// On remplace `stop` sur l'INSTANCE `bot.pvp` : les appels internes `this.stop()` (attack avant une
// nouvelle cible, entityGone, checkRange) passent donc aussi par ici. Ni drapeau ni attente : on retire
// SEULEMENT le GoalFollow de la cible quittée, et `stoppedAttacking` part dans la foulée, cible déjà vide
// (ordre lu par pluginMoves.js et par le butin post-combat).

const INSTALLED = Symbol.for('mca.pvpStop.installed');
const PENDING = Symbol.for('mca.pvpStop.pending');

/**
 * @param {object} bot
 * @param {object} [o]
 * @param {Function} [o.onError]   — erreur d'un écouteur ou du pathfinder (jamais relancée)
 * @param {Function} [o.clearGoal] — retire le but de pvp ; index.js l'y fait traverser le verrou de but
 *   (goalHold) : sans ça un setGoal(null) pendant une charge serait ignoré et le bot garderait le
 *   GoalFollow d'un mort.
 * @returns {boolean} true si posé, false si différé (plugin pas encore injecté)
 */
function installPvpStop(bot, { onError = () => {}, clearGoal = null } = {}) {
  const apply = () => {
    const pvp = bot.pvp;
    if (!pvp) return false;
    if (pvp[INSTALLED]) return true;
    pvp[INSTALLED] = true;
    pvp.stop = function stopWithoutFlag() {
      const target = this.target;
      if (target == null) return Promise.resolve();
      this.target = undefined;
      try {
        const goal = bot.pathfinder.goal;
        // GoalFollow garde son entité : c'est le but de CE combat. Tout autre but reste en place.
        if (goal && goal.entity === target) {
          if (clearGoal) clearGoal(); else bot.pathfinder.setGoal(null);
        }
      } catch (e) { onError(e); }
      try { bot.emit('stoppedAttacking'); } catch (e) { onError(e); }
      return Promise.resolve();
    };
    return true;
  };
  if (apply()) return true;
  // `bot.loadPlugin` avant `inject_allowed` ne fait qu'inscrire le plugin : `bot.pvp` naît à cet
  // événement, dont le chargeur est un écouteur plus ancien que le nôtre.
  if (!bot[PENDING]) {
    bot[PENDING] = true;
    bot.once('inject_allowed', () => {
      if (!apply()) onError(new Error('pvpStop: bot.pvp absent à inject_allowed'));
    });
  }
  return false;
}

module.exports = { installPvpStop };
