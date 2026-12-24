'use strict';
// Évaluation de chute (affinage « joueur réel », demande Massii 07/06) : un vrai joueur n'a pas
// peur de perdre 2-3 cœurs — on ne PONTE/contourne que si la chute coûterait plus de la MOITIÉ
// des PV courants, ou tombe dans lave/vide. Dégâts de chute ≈ (blocs − 3) HP ; eau en bas = 0
// (raccourci gratuit). Pur/testable : blockAt injectable.

const WATER = new Set(['water', 'flowing_water', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass']);
const LAVA = new Set(['lava', 'flowing_lava']);

/**
 * PUR — la pointe d'une stalagmite, tournée vers le haut (24/12, carteE16/NethBot1 4,81 : 20 PV → 4, rien au journal). Pour nous c'était un sol. Y
 * retomber coûte ⌈2 × (chute − 1)⌉ PV au lieu de ⌈chute − 3⌉, l'armure n'y fait rien (PointedDripstoneBlock.fallOn, serveur 1.21.4).
 */
function isSpike(b) {
  if (!b || b.name !== 'pointed_dripstone' || typeof b.getProperties !== 'function') return false;
  const p = b.getProperties();
  return !!p && p.thickness === 'tip' && p.vertical_direction === 'up';
}
const SPIKE_TOP = 0.6875;                                     // elle s'arrête là dans sa case
/** PUR — la chute sur de la pierre qui ferait aussi mal que `fall` blocs sur une pointe. */
const spikeFall = (fall) => 2 * fall + 1;

/**
 * Sonde verticalement depuis `cell` (1re cellule d'AIR sous le pas) jusqu'au fond.
 * → { depth, surface: 'solid'|'spike'|'water'|'lava'|'void'|'unknown' } ; 'spike' = la pointe d'une stalagmite.
 *   depth = nb de cellules d'air traversées AVANT la surface trouvée.
 */
function assessDrop(bot, cell, opts = {}) {
  const maxScan = opts.maxScan || 24;
  const at = opts.blockAt || ((q) => bot.blockAt(q));
  for (let d = 0; d < maxScan; d++) {
    let b = null;
    try { b = at({ x: cell.x, y: cell.y - d, z: cell.z }); } catch (e) { return { depth: d, surface: 'unknown' }; }
    if (!b) return { depth: d, surface: 'unknown' };          // chunk non chargé → prudence
    if (LAVA.has(b.name)) return { depth: d, surface: 'lava' };
    if (WATER.has(b.name)) return { depth: d, surface: 'water' };
    if (b.boundingBox === 'block') return { depth: d, surface: isSpike(b) ? 'spike' : 'solid' };
  }
  return { depth: maxScan, surface: 'void' };                 // rien en 24 blocs → gouffre
}

/**
 * Chute acceptable « comme un joueur » ? Eau = toujours oui (0 dégât). Sol dur : il faut être
 * EN FORME (PV ≥ 75% — correction Massii : des chutes répétées à moitié de vie s'accumulent et
 * tuent) ET dégâts estimés (depth+1−3 HP) ≤ 50% des PV courants. Lave/vide/inconnu = non.
 * Sous 75% : pont/évitement, on laisse la régen remonter avant de retenter.
 * Une stalagmite = non, à tout PV : un joueur se décale ou pose un bloc, il ne saute pas sur une pointe.
 */
function safeToDrop(assessment, health) {
  if (!assessment) return false;
  if (assessment.surface === 'water') return true;
  if (assessment.surface !== 'solid') return false;
  const hp = (health == null ? 20 : health);
  const dmg = Math.max(0, (assessment.depth + 1) - 3);
  // Une chute SANS dégât est gratuite — la refuser bloque le bot pour rien (Massii, live 27/07 :
  // « des fois ils n'avancent pas parce que c'est 2 blocs de hauteur »). En Minecraft les dégâts
  // de chute commencent au-delà de 3 blocs : descendre 2 blocs ne coûte rien, même à 1 PV.
  // Le garde PV ne concerne donc que les chutes qui font VRAIMENT mal.
  if (dmg === 0) return true;
  if (hp < 15) return false;                                  // < ~75% : pas de chute coûteuse
  return dmg <= Math.max(1, hp / 2);
}

module.exports = { assessDrop, safeToDrop, isSpike, spikeFall, SPIKE_TOP, WATER, LAVA };
