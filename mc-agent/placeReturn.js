'use strict';
// RETOUR DE POSE SANS FIN (piège #82). Après un bloc posé, mineflayer-pathfinder marche TOUT DROIT vers sa case (`returningPos`)
// et ne calcule plus aucun chemin avant d'y être. La variable est privée mais naît d'un `returnPos.clone()` : on garde la copie et,
// à chaque tick AVANT la bibliothèque, un retour impossible est ramené SOUS le bot. Jamais par minuteur : carteB34, il tombait à
// cet instant-là, un tick plus tard le point était déjà hors d'atteinte et les jambes sont restées mortes jusqu'à la fin.
const RETURN_MAX_MS = 1500;   // un vrai retour finit en moins d'une seconde
const NEAR_SQ = 0.04;         // le seuil « arrivé » de la bibliothèque
const FAR = 1.5;              // à l'horizontale
const LEVEL = 0.2;            // même hauteur
const FALL = 0.6;             // autre niveau, même en l'air

function installPlaceReturnGuard(bot, { maxMs = RETURN_MAX_MS, onDrop } = {}) {
  let pending = null;   // { live, at } : la bibliothèque n'a qu'un retour à la fois

  // En tête : la bibliothèque relit la distance dans le même tick, à la même position → 0, le verrou tombe à coup sûr.
  bot.prependListener('physicsTick', () => {
    const p = bot.entity && bot.entity.position;
    if (!pending || !p) return;
    const { live, at } = pending;
    const dx = live.x + 0.5 - p.x, dy = live.y - p.y, dz = live.z + 0.5 - p.z;   // la bibliothèque vise pos + (0,5 ; 0 ; 0,5)
    if (dx * dx + dy * dy + dz * dz <= NEAR_SQ) { pending = null; return; }        // elle la consomme dans ce tick
    const far = Math.hypot(dx, dz), height = Math.abs(dy), ms = Date.now() - at;
    let why = null;
    if (far > FAR) why = 'far';
    else if (height > FALL || (height > LEVEL && bot.entity.onGround)) why = 'level';
    else if (ms >= maxMs) why = 'late';
    if (!why) return;
    live.set(p.x - 0.5, p.y, p.z - 0.5);
    pending = null;
    try { if (onDrop) onDrop(why, { x: p.x, y: p.y, z: p.z, far, dy, ms }); } catch (e) { /* la trace ne bloque jamais les jambes */ }
  });

  bot.on('path_update', (r) => {
    for (const node of (r && r.path) || []) {
      for (const place of node.toPlace || []) {
        const pos = place.returnPos;
        if (!pos || Object.prototype.hasOwnProperty.call(pos, 'clone')) continue;
        pos.clone = function () {
          const live = Object.getPrototypeOf(this).clone.call(this);
          pending = { live, at: Date.now() };
          return live;
        };
      }
    }
  });
}

module.exports = { installPlaceReturnGuard };
