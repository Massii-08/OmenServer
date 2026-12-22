'use strict';
// « MONDE CHARGÉ » (22/12/2026, piège #82). Depuis 1.21.4 le client annonce `player_loaded` à la connexion,
// au respawn et au changement de dimension ; avant ça le serveur ignore ses actions EN SILENCE, 60 ticks au
// plus. mineflayer 4.37.1 ne l'envoie jamais : un bloc creusé dans les 3 premières secondes disparaît chez le
// bot mais reste sur le serveur (bloc fantôme), et le bot « tombe » dans un trou qui n'existe pas, replacé
// ~10 fois par seconde.
const POLL_MS = 50;
const MAX_WAIT_MS = 3000;   // au-delà, le serveur a débloqué le joueur tout seul

/** Comme le client du jeu : on attend le sol sous les pieds, puis on annonce. Une annonce par spawn. */
function installClientLoaded(bot, { onSent = () => {}, pollMs = POLL_MS, maxWaitMs = MAX_WAIT_MS } = {}) {
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  bot.on('spawn', () => {
    if (!bot.registry || !bot.registry.isNewerOrEqualTo('1.21.4')) return;   // paquet inconnu avant
    stop();
    const t0 = Date.now();
    const tick = () => {
      const p = bot.entity && bot.entity.position;
      const ready = !!(p && bot.blockAt(p.offset(0, -1, 0)));
      if (!ready && Date.now() - t0 < maxWaitMs) return false;
      stop();
      bot._client.write('player_loaded', {});
      onSent(Date.now() - t0);
      return true;
    };
    if (!tick()) timer = setInterval(tick, pollMs);
  });
  bot.on('end', stop);
}

module.exports = { installClientLoaded };
