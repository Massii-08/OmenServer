'use strict';
// « ARRIVÉ » SANS AVOIR BOUGÉ (23/12, carteD2/NethBot2 : 15 minerais de fer à deux blocs, quinze fois `hidden` en 14 s, rien
// miné). Le pathfinder calcule par tranches de 40 ms ; si aucune case voisine n'est plus proche du but au bout de la première,
// son chemin provisoire est VIDE, et `goto` (mineflayer-pathfinder 2.4.5, lib/goto.js) prend tout chemin vide pour une arrivée.
// Le vrai chemin (3 pas) était prêt 35 ms plus tard. 44 des 58 filons « cachés » de huit parties sont rendus en moins de 260 ms.
// Même enveloppe que la bibliothèque, sauf le chemin vide : inachevé → on attend la suite ; introuvable ou expiré → un échec.
const SAY_EVERY_MS = 60000;

function fail(name, message) {
  const e = new Error(message);
  e.name = name;
  return e;
}

/** Remplace `bot.pathfinder.goto`. Trace `goto_waited` : n attentes sauvées depuis la dernière, dont `ok` arrivées au but. */
function installTrueGoto(bot, { onEvent = () => {}, now = Date.now } = {}) {
  const pf = bot && bot.pathfinder;
  if (!pf || typeof pf.goto !== 'function' || pf._mcaTrueGoto) return false;
  pf._mcaTrueGoto = true;
  let n = 0, ok = 0, saidAt = -Infinity;
  const note = (arrived) => {
    n++;
    if (arrived) ok++;
    if (now() - saidAt < SAY_EVERY_MS) return;
    saidAt = now();
    onEvent({ type: 'goto_waited', n, ok });
    n = 0; ok = 0;
  };
  pf.goto = (goal) => new Promise((resolve, reject) => {
    let waited = false;
    const end = (err) => {
      bot.removeListener('goal_reached', reached);
      bot.removeListener('path_update', update);
      bot.removeListener('goal_updated', changed);
      bot.removeListener('path_stop', stopped);
      if (waited) note(!err);
      setTimeout(() => (err ? reject(err) : resolve()), 0);      // au tour suivant : le pathfinder finit d'abord de ranger
    };
    const reached = () => end();
    const update = (r) => {
      if (r.status === 'noPath') end(fail('NoPath', 'No path to the goal!'));
      else if (r.status === 'timeout') end(fail('Timeout', 'Took to long to decide path to goal!'));
      else if (r.path.length === 0) { if (r.status === 'success') end(); else waited = true; }
    };
    const changed = (g) => { if (g !== goal) end(fail('GoalChanged', 'The goal was changed before it could be completed!')); };
    const stopped = () => end(fail('PathStopped', 'Path was stopped before it could be completed! Thus, the desired goal was not reached.'));
    bot.on('path_stop', stopped);
    bot.on('goal_reached', reached);
    bot.on('path_update', update);
    bot.on('goal_updated', changed);
    pf.setGoal(goal);
  });
  return true;
}

module.exports = { installTrueGoto };
