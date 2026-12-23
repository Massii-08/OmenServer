'use strict';
// LA TABLE QUI NE S'OUVRE PAS (23/12). mineflayer clique UNE fois puis attend la fenêtre 20 s (integ4/NethBot1 :
// `windowOpen did not fire within timeout of 20000ms`, aussi comb2 et perte1). Un joueur re-clique au bout de deux
// secondes. On re-clique donc, regard forcé et sans être accroupi (accroupi, un clic n'ouvre rien), et on abandonne à 8 s.
// ⚠️ Pas de second `bot.craft` en parallèle : le premier attend encore la fenêtre, les deux cliqueraient dedans.
// À l'abandon, on retire son écouteur : une fenêtre ouverte plus tard ne réveille pas un craft fantôme.
const { swallow } = require('../swallow');

const RECLICK_MS = 2500;
const GIVE_UP_MS = 8000;
// Un four ne dépend d'aucun craft en attente : on le sait plus vite, et l'appelant a un second essai (puis la pioche).
const FURNACE_OPEN = { reclickMs: 1200, giveUpMs: 3000, what: 'furnace' };

async function _reclick(bot, block) {
  try {
    if (typeof bot.setControlState === 'function') bot.setControlState('sneak', false);
    if (typeof bot.lookAt === 'function') await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
    await bot.activateBlock(block);
  } catch (e) { swallow('table:reclick', e); }
}

/** `start()` clique la table et attend sa fenêtre (bot.craft, bot.openBlock). Rend son résultat, ou lève `window_not_open`. */
async function withTableWindow(bot, block, start, { reclickMs = RECLICK_MS, giveUpMs = GIVE_UP_MS, what = null } = {}) {
  const can = block && typeof bot.listeners === 'function' && typeof bot.activateBlock === 'function';
  const before = can ? bot.listeners('windowOpen') : [];
  const job = start();
  const waiting = can ? bot.listeners('windowOpen').filter((l) => !before.includes(l)) : [];
  if (!waiting.length) return job;                  // rien n'attend une fenêtre (craft 2×2, fenêtre déjà ouverte)
  let opened = false;
  const onOpen = () => { opened = true; stop(); };
  let nudge = null, limit = null;
  const stop = () => { clearInterval(nudge); clearTimeout(limit); bot.removeListener('windowOpen', onOpen); };
  bot.on('windowOpen', onOpen);
  let clicks = 1;
  const gaveUp = new Promise((resolve, reject) => {
    nudge = setInterval(() => { clicks++; _reclick(bot, block); }, reclickMs);
    limit = setTimeout(() => {
      if (opened) return;
      stop();
      for (const l of waiting) bot.removeListener('windowOpen', l);
      reject(new Error('window_not_open:' + clicks));
    }, giveUpMs);
  });
  Promise.resolve(job).catch(() => {});             // abandonné : son rejet tardif est attendu
  try { return await Promise.race([job, gaveUp]); }
  finally {
    stop();
    if (clicks > 1 && typeof bot._emit === 'function') bot._emit(Object.assign({ type: 'table_reclick', clicks, opened }, what ? { block: what } : {}));
  }
}

/** Un four s'ouvre comme une table (carteC13/NethBot1 : 20 s devant une fenêtre jamais venue). → la fenêtre, ou lève en 3 s au plus. */
function openFurnaceSoon(bot, block, opts = {}) {
  return withTableWindow(bot, block, () => bot.openFurnace(block), Object.assign({}, FURNACE_OPEN, opts));
}

module.exports = { withTableWindow, openFurnaceSoon, RECLICK_MS, GIVE_UP_MS, FURNACE_OPEN };
