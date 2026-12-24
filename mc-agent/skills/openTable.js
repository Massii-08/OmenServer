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

// ACCROUPI AUX YEUX DU SERVEUR (carteE23/bot 2, 24/12 : jusqu'à 19 `table_reclick` fermés de suite, alors que creuser,
// marcher et poser passaient). HYPOTHÈSE : c'est le seul état qui laisse poser et empêche d'ouvrir ; les traces trancheront.
// Le serveur renvoie ses drapeaux dans metadata[0] (bit 0x02 = accroupi) : on le croit lui, pas notre `controlState`.
function serverSneaks(bot) {
  try { return (bot.entity.metadata[0] & 0x02) !== 0; } catch (_) { return false; }    // pas d'information : debout
}

/** Se relever pour le serveur aussi. → true s'il nous voyait accroupi (sinon rien n'est envoyé). */
function standUp(bot) {
  if (!serverSneaks(bot)) return false;
  try {
    if (typeof bot.setControlState === 'function') bot.setControlState('sneak', false);
    // 1.21.3 à 1.21.5 : `player_input` n'y accroupit ni ne relève, le serveur attend `entity_action` (cf. pillarPlace.js).
    if (bot.supportFeature('newPlayerInputPacket') && !bot.supportFeature('entityActionUsesStringMapper')) bot._client.write('entity_action', { entityId: bot.entity.id, actionId: 1, jumpBoost: 0 });
  } catch (e) { swallow('table:standUp', e); }
  return true;
}

/** Ce qu'il faut savoir d'une table restée fermée. Chaque lecture est protégée : une trace ne fait rien échouer. */
function _whyShut(bot, block) {
  const read = (f) => { try { const v = f(); return v === undefined ? null : v; } catch (_) { return null; } };
  const p = block.position;
  return {
    x: read(() => Math.floor(p.x)), y: read(() => Math.floor(p.y)), z: read(() => Math.floor(p.z)),
    d: read(() => Math.round(bot.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) * 10) / 10),
    held: read(() => bot.heldItem.name),
    srv: read(() => bot.entity.metadata[0]),
    is: read(() => bot.blockAt(p).name),
  };
}

async function _reclick(bot, block, onStood) {
  try {
    if (typeof bot.setControlState === 'function') bot.setControlState('sneak', false);
    if (standUp(bot)) onStood();
    if (typeof bot.lookAt === 'function') await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
    await bot.activateBlock(block);
  } catch (e) { swallow('table:reclick', e); }
}

/** `start()` clique la table et attend sa fenêtre (bot.craft, bot.openBlock). Rend son résultat, ou lève `window_not_open`. */
async function withTableWindow(bot, block, start, { reclickMs = RECLICK_MS, giveUpMs = GIVE_UP_MS, what = null } = {}) {
  const can = block && typeof bot.listeners === 'function' && typeof bot.activateBlock === 'function';
  const before = can ? bot.listeners('windowOpen') : [];
  let stood = can && standUp(bot) ? 1 : 0;          // avant le 1er clic ; sans bloc, il n'y a rien à ouvrir
  const sayStood = (opened) => {
    if (stood && typeof bot._emit === 'function') bot._emit({ type: 'stood_up', n: stood, opened, ...block.position && { x: Math.floor(block.position.x), y: Math.floor(block.position.y), z: Math.floor(block.position.z) } });
  };
  const job = start();
  const waiting = can ? bot.listeners('windowOpen').filter((l) => !before.includes(l)) : [];
  if (!waiting.length) { sayStood(null); return job; }    // rien n'attend une fenêtre (craft 2×2, fenêtre déjà ouverte)
  let opened = false;
  const onOpen = () => { opened = true; stop(); };
  let nudge = null, limit = null;
  const stop = () => { clearInterval(nudge); clearTimeout(limit); bot.removeListener('windowOpen', onOpen); };
  bot.on('windowOpen', onOpen);
  let clicks = 1;
  const gaveUp = new Promise((resolve, reject) => {
    nudge = setInterval(() => { clicks++; _reclick(bot, block, () => { stood++; }); }, reclickMs);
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
    if (clicks > 1 && typeof bot._emit === 'function') bot._emit(Object.assign({ type: 'table_reclick', clicks, opened }, what ? { block: what } : {}, opened ? {} : _whyShut(bot, block)));
    sayStood(opened);
  }
}

/** Un four s'ouvre comme une table (carteC13/NethBot1 : 20 s devant une fenêtre jamais venue). → la fenêtre, ou lève en 3 s au plus. */
function openFurnaceSoon(bot, block, opts = {}) {
  return withTableWindow(bot, block, () => bot.openFurnace(block), Object.assign({}, FURNACE_OPEN, opts));
}

module.exports = { withTableWindow, openFurnaceSoon, serverSneaks, standUp, RECLICK_MS, GIVE_UP_MS, FURNACE_OPEN };
