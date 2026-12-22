'use strict';
// LA LUMIÈRE LUE EN MIROIR (23/12). prismarine-chunk 1.40 lit les nappes de lumière du serveur (2048 octets,
// 2 cases par octet, la plus petite x d'abord) comme des entiers de 64 bits gros-boutistes : dans chaque
// rangée de 16 cases, les paires de x sont inversées. `block.skyLight` de x=0 est donc celui de x=14 : un bot
// en plein soleil lisait la lumière de l'intérieur d'une colline ou d'un tronc voisin → « il fait noir » →
// `shelter dig_in` en plein jour (integ4 : les 3 bots, et ~1 fois par 10 min dans toutes les parties).
// Second défaut : une section que le serveur n'envoie pas (tout au-dessus du relief) valait 0 au lieu de 15.
// Corrigé à la source (prototype de la colonne) : torches, abri, survey, tunnelGuard, digOut en profitent.
// La sonde ne corrige QUE si la bibliothèque se trompe : une mise à jour qui la répare désactive ceci.
const { swallow } = require('./swallow');

const DONE = Symbol('mcaLightFix');
const mirrorX = (x) => 14 - (x & ~1) + (x & 1);
const swap = (pos) => ({ x: mirrorX(pos.x & 15), y: pos.y, z: pos.z });

/** La classe lit-elle la lumière en miroir ? Une nappe dont seule la case x=0 est éclairée. */
function readsMirrored(Column) {
  const c = new Column({ minY: 0, worldHeight: 16 });
  const data = new Array(2048).fill(0);
  data[0] = 0x0f;                                  // x=0,y=0,z=0 → 15
  const none = [[0, 0]];
  c.loadParsedLight([data], [], [[0, 2]], none, none, none);   // section 1 = y 0-15
  if (c.getSkyLight({ x: 0, y: 0, z: 0 }) === 15) return false;
  return c.getSkyLight({ x: 14, y: 0, z: 0 }) === 15;
}

/** Corrige le prototype d'une colonne chargée. → 'fixed' | 'not_needed' | 'done' | null (forme inconnue). */
function fixColumn(col) {
  const proto = col && Object.getPrototypeOf(col);
  if (!proto || typeof proto.getSkyLight !== 'function' || typeof proto.loadParsedLight !== 'function') return null;
  if (proto[DONE]) return 'done';
  proto[DONE] = true;
  if (!readsMirrored(proto.constructor)) return 'not_needed';
  const sky = proto.getSkyLight;
  const block = proto.getBlockLight;
  proto.getBlockLight = function getBlockLight(pos) { return block.call(this, swap(pos)); };
  proto.getSkyLight = function getSkyLight(pos) {
    const s = this.skyLightSections || [];
    const i = ((pos.y - this.minY) >> 4) + 1;
    if (s[i]) return sky.call(this, swap(pos));
    if (!s.some(Boolean)) return 0;                // aucune lumière du ciel (Nether) ou pas encore livrée
    for (let k = i + 1; k < s.length; k++) {       // comme le client : le bas de la première section connue au-dessus
      if (s[k]) return sky.call(this, swap({ x: pos.x, y: this.minY + (k - 1) * 16, z: pos.z }));
    }
    return 15;                                     // au-dessus de tout relief : plein ciel
  };
  return 'fixed';
}

function installLightFix(bot, onDone = () => {}) {
  bot.on('chunkColumnLoad', (corner) => {
    try {
      const r = fixColumn(bot.world.getColumnAt(corner));
      if (r && r !== 'done') onDone(r);
    } catch (e) { swallow('light_fix', e); }
  });
}

module.exports = { installLightFix, fixColumn, readsMirrored, mirrorX };
