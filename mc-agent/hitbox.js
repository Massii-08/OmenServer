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

module.exports = { VANILLA_HALF_WIDTH, applyVanillaHitbox, installVanillaHitbox };
