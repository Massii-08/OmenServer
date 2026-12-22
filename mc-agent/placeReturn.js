'use strict';
// RETOUR DE POSE SANS FIN (22/12/2026, piège #82). Après chaque bloc posé, mineflayer-pathfinder revient au
// centre de sa case (`returningPos`) en marchant TOUT DROIT, et ne fait rien d'autre tant qu'il n'y est pas :
// ni chemin, ni nouveau but. Un /home, une chute ou une simple marche entre les deux → il pousse contre
// l'obstacle pour toujours (mesuré : 200 s, 12 `unjam`, puis jam_loop). La variable est privée, mais elle
// naît d'un `returnPos.clone()` : on garde cette copie et, passé le délai, on la ramène SOUS le bot — la
// bibliothèque se croit arrivée et reprend. Sans effet si le retour (< 1 s) est déjà fini.
const RETURN_MAX_MS = 3000;

function installPlaceReturnGuard(bot, { maxMs = RETURN_MAX_MS } = {}) {
  bot.on('path_update', (r) => {
    for (const node of (r && r.path) || []) {
      for (const place of node.toPlace || []) {
        const pos = place.returnPos;
        if (!pos || Object.prototype.hasOwnProperty.call(pos, 'clone')) continue;
        pos.clone = function () {
          const live = Object.getPrototypeOf(this).clone.call(this);
          const timer = setTimeout(() => {
            const p = bot.entity && bot.entity.position;
            if (p) live.set(p.x - 0.5, p.y, p.z - 0.5);   // la bibliothèque vise pos + (0,5 ; 0 ; 0,5)
          }, maxMs);
          if (timer.unref) timer.unref();
          return live;
        };
      }
    }
  });
}

module.exports = { installPlaceReturnGuard };
