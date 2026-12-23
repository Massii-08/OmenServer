'use strict';
// « MONDE CHARGÉ » (22/12/2026, piège #82). Depuis 1.21.4 le client annonce `player_loaded` à la connexion,
// au respawn et au changement de dimension ; avant ça le serveur ignore ses actions EN SILENCE, 60 ticks au
// plus. mineflayer 4.37.1 ne l'envoie jamais : un bloc creusé dans les 3 premières secondes disparaît chez le
// bot mais reste sur le serveur (bloc fantôme), et le bot « tombe » dans un trou qui n'existe pas, replacé
// ~10 fois par seconde.
const POLL_MS = 50;
const MAX_WAIT_MS = 3000;   // au-delà, le serveur a débloqué le joueur tout seul
const AROUND_MS = 700;      // les colonnes d'à côté : attendues, sans s'y éterniser

/**
 * APRÈS UNE MORT, 1,5 S FIGÉ (mesuré au banc le 23/12). mineflayer 4.37.1 garde 1,5 s la réponse à la première position reçue
 * (physics.js, `respawnTimer` : de vieux serveurs renvoyaient le joueur) et ne bouge pas avant : le zombie du lit frappait deux
 * fois un bot immobile. Le client du jeu répond tout de suite, 1.21.4 l'accepte. On retire ce seul écouteur et on garde son autre
 * effet, le corps mort immobile. → true si retiré ; false : bibliothèque changée, son délai reste.
 */
function answerRespawnAtOnce(bot) {
  const slow = bot.listeners('death').find((f) => /respawnTimer\s*=/.test(Function.prototype.toString.call(f)));
  if (!slow) return false;
  bot.removeListener('death', slow);
  bot.on('death', () => { bot.physicsEnabled = false; });
  bot.on('respawn', () => { bot.physicsEnabled = true; });
  return true;
}

/**
 * Comme le client du jeu : on attend sa place, le sol sous les pieds et le terrain autour, puis on annonce. Une annonce par
 * spawn. → { placed() } : la position de cette vie est reçue, le bot peut bouger.
 */
function installClientLoaded(bot, { onSent = () => {}, pollMs = POLL_MS, maxWaitMs = MAX_WAIT_MS, aroundMs = AROUND_MS } = {}) {
  let timer = null;
  let placed = true;
  let fast = null;
  const stop = () => { clearInterval(timer); timer = null; };
  const around = (p) => {
    if (!bot.world || typeof bot.world.getColumn !== 'function') return true;
    for (let i = 0; i < 9; i++) if (!bot.world.getColumn((Math.floor(p.x) >> 4) + i % 3 - 1, (Math.floor(p.z) >> 4) + Math.floor(i / 3) - 1)) return false;
    return true;
  };
  bot.on('death', () => { placed = false; });
  bot.on('forcedMove', () => { placed = true; });
  bot.on('spawn', () => {
    if (!bot.registry || !bot.registry.isNewerOrEqualTo('1.21.4')) return;   // paquet inconnu avant
    if (fast === null) fast = answerRespawnAtOnce(bot);
    stop();
    const t0 = Date.now();
    const tick = () => {
      const p = bot.entity && bot.entity.position;
      const ms = Date.now() - t0;
      const ready = placed && !!(p && bot.blockAt(p.offset(0, -1, 0))) && (ms >= aroundMs || around(p));
      if (!ready && ms < maxWaitMs) return false;
      stop();
      bot._client.write('player_loaded', {});
      onSent(ms, fast);
      return true;
    };
    if (!tick()) timer = setInterval(tick, pollMs);
  });
  bot.on('end', stop);
  return { placed: () => placed };
}

module.exports = { installClientLoaded, answerRespawnAtOnce };
