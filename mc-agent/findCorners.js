'use strict';
// LES ARBRES INVISIBLES (23/12, carteC7/NethBot2 : nu, 20 PV, 5 min 30 à attendre l'aube, huit arbres à 21-25 blocs).
// `bot.findBlocks` (mineflayer 4.37, lib/plugins/blocks.js) ne lit pas la boule demandée : il parcourt les sections de
// 16 blocs en OCTAÈDRE, |dx| + |dy| + |dz| ≤ ceil((r + 8) / 16). À r = 24, deux sections : un arbre en diagonale et une
// section plus haut ou plus bas (17 en x, 12 en z, de l'autre côté de y 64) en est à trois et n'est jamais lu. À r ≤ 8,
// c'est une seule : même une table posée à 3 blocs, en diagonale d'un coin de section, passe inaperçue.
// Ici : quand la recherche d'origine rend moins que demandé, on lit aussi les sections que la boule touche et qu'elle a
// sautées. La vision ne change pas (même rayon, mêmes chunks déjà reçus). Recherche par identifiant de bloc seulement.
const { quickBlocks, wantTable, wantedCells } = require('./quickFind');

const SEC = 16;
const MAX_RADIUS = 64;
const SAY_EVERY_MS = 60000;

/** PUR — sections touchées par la boule (`point` entier, rayon r) et hors de l'octaèdre de mineflayer, les plus proches d'abord. */
function cornerSections(point, r) {
  const c = [point.x, point.y, point.z].map((v) => Math.floor(v / SEC));
  const seen = Math.ceil((r + 8) / SEC);
  const n = Math.ceil(r / SEC);
  const gap = (s, v) => Math.max(s * SEC - v, v - (s * SEC + SEC - 1), 0);
  const out = [];
  for (let dx = -n; dx <= n; dx++) {
    for (let dy = -n; dy <= n; dy++) {
      for (let dz = -n; dz <= n; dz++) {
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= seen) continue;
        const s = { x: c[0] + dx, y: c[1] + dy, z: c[2] + dz };
        s.d = Math.hypot(gap(s.x, point.x), gap(s.y, point.y), gap(s.z, point.z));
        if (s.d <= r) out.push(s);
      }
    }
  }
  return out.sort((a, b) => a.d - b.d);
}

/** Les blocs `ids` de ces sections, à ≤ r de `point`. `need` : on s'arrête dès qu'il y en a assez. */
function scanSections(bot, sections, ids, point, r, need) {
  const want = wantTable(bot, ids);
  const minY = bot.game.minY;
  const out = [];
  for (const s of sections) {
    if (out.length >= need) break;
    const column = bot.world.getColumn(s.x, s.z);
    const sec = column && column.sections[s.y - (minY >> 4)];
    const hits = sec && wantedCells(sec, want);
    if (hits) for (let i = 0; i < SEC * SEC * SEC; i++) {
      if (hits[i] !== 1) continue;
      const at = point.offset(s.x * SEC + (i & 15) - point.x, s.y * SEC + (i >> 8) - point.y, s.z * SEC + ((i >> 4) & 15) - point.z);
      if (at.distanceTo(point) <= r) out.push(at);
    }
  }
  return out;
}

/** Enveloppe `bot.findBlocks` (`bot.findBlock` passe par elle). Idempotent ; une erreur rend le résultat d'origine. */
function installFindCorners(bot, { emit = () => {}, now = Date.now, onError = () => {} } = {}) {
  if (!bot || typeof bot.findBlocks !== 'function' || bot._mcaFindCorners) return false;
  bot._mcaFindCorners = true;
  const orig = bot.findBlocks;
  let saidAt = -Infinity;
  bot.findBlocks = function findBlocksWithCorners(options) {
    let hits = null;
    try { hits = quickBlocks(bot, options); } catch (e) { onError(e); }   // la même réponse, sans fabriquer les blocs
    if (!hits) hits = orig.call(this, options);
    try {
      const { matching, maxDistance: r = 16, count = 1, useExtraInfo } = options;
      if (hits.length >= count || r > MAX_RADIUS || useExtraInfo || typeof matching === 'function') return hits;
      const ids = [].concat(matching);
      const point = (options.point || bot.entity.position).floored();
      const more = scanSections(bot, cornerSections(point, r), ids, point, r, count - hits.length);
      if (!more.length) return hits;
      const all = hits.concat(more).sort((a, b) => a.distanceTo(point) - b.distanceTo(point)).slice(0, count);
      if (!hits.length && now() - saidAt >= SAY_EVERY_MS) {      // sans elle, la recherche aurait dit « rien »
        saidAt = now();
        const b = bot.blockAt(all[0]);
        emit({ type: 'find_corner', block: b ? b.name : null, dist: Math.round(all[0].distanceTo(point)), n: all.length, radius: r });
      }
      return all;
    } catch (e) { onError(e); return hits; }
  };
  return true;
}

module.exports = { installFindCorners, cornerSections };
