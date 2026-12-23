'use strict';
// LA VRAIE VITESSE DE LA PIOCHE SUR LES MINERAIS (23/12).
// minecraft-data 1.21 range tout bloc qui exige une pioche de pierre ou mieux (fer, or, lapis, redstone, diamant, obsidienne…)
// sous le matériau `incorrect_for_wooden_tool` au lieu de `mineable/pickaxe` : `block.digTime` n'y trouve aucun outil et compte
// une vitesse de 1. Mesuré en jeu : 4,55 s par minerai de fer (6,75 s dans l'ardoise) avec N'IMPORTE quelle pioche, là où
// le serveur en demande 1,15 (1,7) à la pioche de pierre, 0,75 à celle de fer. Le bot tenait le bloc quatre fois trop longtemps.

const WRONG = /^incorrect_for_/;

/** Donne à ces matériaux les vitesses de pioche. Idempotent (le registre est partagé par tout le process). → blocs corrigés */
function fixDigSpeed(registry) {
  const mats = registry && registry.materials;
  const pick = mats && mats['mineable/pickaxe'];
  if (!pick) return 0;                                         // autre version : rien à corriger
  const names = new Set();
  let blocks = 0;
  for (const b of Object.values(registry.blocksByName || {})) if (WRONG.test(b.material || '')) { names.add(b.material); blocks++; }
  for (const n of names) mats[n] = pick;
  return blocks;
}

module.exports = { fixDigSpeed };
