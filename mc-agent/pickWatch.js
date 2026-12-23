'use strict';
// OÙ EST PASSÉE LA PIOCHE ? (23/12, dep1/NethBot1 : pioche en pierre faite à 4,9 min, absente à 8,8 min, aucun event entre
// les deux.) À chaque pioche en moins : usure lue juste avant, fenêtre ouverte, dernier jet. Observation seule.
const SETTLE_MS = 1500;                // un craft ou un equip déplace la pioche de case : on relit après
const isPick = (n) => typeof n === 'string' && n.endsWith('_pickaxe');

function pickCounts(items) {
  const out = {};
  for (const it of items || []) if (it && isPick(it.name)) out[it.name] = (out[it.name] || 0) + it.count;
  return out;
}

/** PUR — cause probable. `left` = coups restants à la dernière lecture (null = illisible). */
function lossWhy({ left, tossedAgoMs, window }) {
  if (left != null && left <= 2) return 'broken';
  if (tossedAgoMs != null && tossedAgoMs <= SETTLE_MS * 2) return 'tossed';
  return window ? 'window' : 'unknown';
}

/** Pose l'observateur (idempotent par bot). */
function watchPickLoss(bot, { emit = () => {}, now = Date.now, settleMs = SETTLE_MS } = {}) {
  if (!bot || !bot.inventory || typeof bot.inventory.on !== 'function' || bot._mcaPickWatch) return false;
  bot._mcaPickWatch = true;
  let known = pickCounts(bot.inventory.items());
  let toss = null, last = null, timer = null;
  for (const m of ['toss', 'tossStack']) {
    if (typeof bot[m] !== 'function') continue;
    const orig = bot[m];
    bot[m] = function watchedToss(item) {
      const def = item && typeof item === 'object' ? item : ((bot.registry && bot.registry.items) || {})[item];
      toss = { item: (def && def.name) || String(item), slot: item && item.slot != null ? item.slot : null, at: now() };
      return orig.apply(this, arguments);
    };
  }
  const check = () => {
    timer = null;
    const cur = pickCounts(bot.inventory.items());
    for (const name of Object.keys(known)) {
      if (!((cur[name] || 0) < known[name])) continue;
      const l = last && last.name === name ? last : {};
      const ago = toss ? now() - toss.at : null;
      emit({ type: 'pick_lost', item: name, why: lossWhy({ left: l.left, tossedAgoMs: ago, window: l.window }), left: l.left,
        slot: l.slot, window: l.window || null, digging: l.digging || null, last_toss: toss && toss.item, toss_slot: toss && toss.slot, toss_ago_ms: ago });
    }
    known = cur;
  };
  bot.inventory.on('updateSlot', (slot, oldItem, newItem) => {
    if (oldItem && isPick(oldItem.name) && !(newItem && newItem.name === oldItem.name)) {
      const used = oldItem.durabilityUsed, max = oldItem.maxDurability;
      last = { name: oldItem.name, slot, left: Number.isFinite(max) ? max - (used || 0) : null,
        window: bot.currentWindow ? String(bot.currentWindow.type || 'open') : null, digging: bot.targetDigBlock ? bot.targetDigBlock.name : null };
    } else if (!(newItem && isPick(newItem.name))) return;
    if (!timer) timer = setTimeout(check, settleMs);
  });
  return true;
}

module.exports = { watchPickLoss, lossWhy, pickCounts };
