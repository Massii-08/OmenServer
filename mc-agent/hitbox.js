'use strict';
// DEMI-LARGEUR VANILLA (22/12/2026, piège #82). Minecraft calcule la boîte du joueur en FLOTTANT :
// 0.6f / 2 = 0,30000001192092896. prismarine-physics prend 0,3 tout rond : à chaque contact avec un mur
// le bot s'arrête 1,2e-8 bloc trop loin, donc DANS le mur aux yeux du serveur. Paper 1.21.8 tolérait
// 1e-7 ; Paper 1.21.11 ne tolère plus rien : chaque pas est refusé et le bot est replacé jusqu'à 20 fois
// par seconde (`unjam` en boucle, puis jam_loop).
// ⚠️ Pas de marge en plus « pour être sûr » : cette valeur tombe juste en double (25 bits), une autre
// ré-introduit des arrondis qui laissent le client entrer dans le mur.
const VANILLA_HALF_WIDTH = Math.fround(0.6) / 2;

function applyVanillaHitbox(bot) {
  if (!bot || !bot.physics || typeof bot.physics.playerHalfWidth !== 'number') return false;
  bot.physics.playerHalfWidth = VANILLA_HALF_WIDTH;
  return true;
}

/** bot.physics n'existe qu'après l'injection des plugins mineflayer (avant le 1er spawn). */
function installVanillaHitbox(bot, onDone = () => {}) {
  bot.once('inject_allowed', () => onDone(applyVanillaHitbox(bot)));
}

// BOÎTES DÉCALÉES (24/12/2026). Stalagmites et bambous ne sont pas au centre de leur case : le jeu les décale en x et en z d'une
// valeur tirée de la case (Mth.getSeed, OffsetType.XZ, lus dans le jar 1.21.4), et on les heurte là où on les voit. minecraft-data
// ne donne que la boîte de la case 0, 0, la plus au nord-ouest : ailleurs, le bot marchait dans un bloc que le serveur met jusqu'à un
// quart de bloc plus loin (un demi pour le bambou), chaque pas refusé, et il poussait 15 s (carteE7/NethBot1 10,44, carteE8/NethBot2 7,18).
const SHIFTED = { pointed_dripstone: 0.125, bamboo: 0.25 };   // décalage le plus grand, en blocs (getMaxHorizontalOffset)
const _seeds = new Map();

/** PUR — [x, z] : de combien le jeu décale le bloc de cette case. Les entiers sont ceux de Java : `int` pour x * 3129871, puis `long`. */
function boxShift(x, z, max) {
  const key = x * 0x4000000 + z;
  let s = _seeds.get(key);
  if (!s) {
    const long = (n) => BigInt.asIntN(64, n);
    const i = long(BigInt(Math.imul(x, 3129871)) ^ long(BigInt(z) * 116129781n));
    const seed = long(i * i * 42317861n + i * 11n) >> 16n;
    s = [seed, seed >> 8n].map((n) => (Math.fround(Number(n & 15n) / 15) - 0.5) * 0.5);
    if (_seeds.size > 5000) _seeds.clear();
    _seeds.set(key, s);
  }
  return s.map((d) => Math.max(-max, Math.min(max, d)));
}

/** La boîte du serveur dans `bot.blockAt` : physique, pathfinder, foulée et trajets calculés le lisent tous. `onDone(sortes de blocs)` */
function installShiftedBoxes(bot, onDone = () => {}) {
  bot.once('inject_allowed', () => {
    const byName = (bot.registry && bot.registry.blocksByName) || {};
    const maxOf = new Map(Object.keys(SHIFTED).filter((n) => byName[n]).map((n) => [byName[n].id, SHIFTED[n]]));
    const read = bot.blockAt;
    if (typeof read !== 'function') return onDone(0);
    bot.blockAt = (p, extra) => {
      const b = read(p, extra);
      const max = b ? maxOf.get(b.type) : undefined;
      if (max && b.shapes) {
        const [x, z] = boxShift(b.position.x, b.position.z, max).map((d) => d + max);   // depuis la case 0, 0, décalée de -max
        b.shapes = b.shapes.map((q) => [q[0] + x, q[1], q[2] + z, q[3] + x, q[4], q[5] + z]);   // des copies : le registre est partagé
      }
      return b;
    };
    return onDone(maxOf.size);
  });
}

module.exports = { VANILLA_HALF_WIDTH, applyVanillaHitbox, installVanillaHitbox, boxShift, installShiftedBoxes };
