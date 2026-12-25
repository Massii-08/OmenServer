'use strict';
// Montée en PILIER (#7 retours live Massii) — la technique humaine du pillaring :
//  1. regarder vers le bas ; 2. sauter ; 3. attendre l'APEX du saut (velocity.y repasse ≈ 0) ;
//  4. À CET INSTANT poser le bloc contre la FACE SUPÉRIEURE du bloc sous les pieds ; 5. retomber dessus.
// Pas avant l'apex (collision), pas après (on retombe). Retry si la pose rate.
// Garde-fou #6 : JAMAIS de pose sans bloc de référence PLEIN réel (le bloc sous les pieds).
const { Vec3 } = require('vec3');
const { boundedDig, boundedEquip } = require('../digBound');

// Blocs sacrifiables pour le pilier (mêmes familles que le remblai de placeBlockNear).
const SCAFFOLD = [
  'cobblestone', 'dirt', 'cobbled_deepslate', 'netherrack', 'stone',
  'granite', 'diorite', 'andesite', 'tuff', 'coarse_dirt', 'grass_block',
];
const LOOSE = ['sand', 'red_sand', 'gravel'];   // tient aussi, posé sur du plein : à défaut du reste (carteC7/NethBot2)

/**
 * Attend l'APEX du saut : velocity.y monte (>0.1) puis retombe sous epsilon (≤0.05). Borné.
 * Injectables : sleep (tests). Retourne true à l'apex, false au timeout.
 * `opts.minDy` (déf 0.9) : seuil du critère HAUTEUR — réduit par pillarUp quand on nage (#21/10).
 */
async function waitForApex(bot, opts = {}) {
  const timeoutMs = opts.timeoutMs || 1500;
  const pollMs = opts.pollMs || 20;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const startY = opts.startY;
  const minDy = opts.minDy != null ? opts.minDy : 0.9;
  const t0 = Date.now();
  let rising = false;
  while (Date.now() - t0 < timeoutMs) {
    const vy = (bot.entity && bot.entity.velocity && bot.entity.velocity.y) || 0;
    // Critère HAUTEUR (retour live Massii 2026-07-15) : poser au POINT LE PLUS HAUT — dès que le
    // bot a gagné ~1 bloc (dy ≥ minDy), on est à l'apex utile même si la vélocité est bruitée.
    const y = (bot.entity && bot.entity.position && bot.entity.position.y);
    if (startY != null && y != null && y - startY >= minDy) return true;
    if (vy > 0.1) rising = true;
    else if (rising && vy <= 0.05) return true;   // sommet du saut : c'est MAINTENANT qu'on pose
    await sleep(pollMs);
  }
  return false;
}

/**
 * pillarUp(bot, {height}, token) → {ok, placed, reason?}
 * Monte de `height` blocs en pilier (saut + pose à l'apex). S'arrête proprement si plus de blocs,
 * plus de support plein sous les pieds (#6), ou pose impossible après retry.
 */
async function pillarUp(bot, { height = 1 } = {}, token = null, opts = {}) {
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  // `token.gone` : téléporté ou mort en pleine pose (25/12). Les touches sont à celui qui a pris la suite, on ne les lâche pas à sa place.
  const drop = () => { if (!(token && token.gone)) { try { bot.setControlState('jump', false); } catch (e) {} } };
  let placed = 0;
  for (let i = 0; i < height; i++) {
    if (token && token.cancelled) return { ok: placed > 0, placed, cancelled: true };
    const have = bot.inventory.items();
    const item = have.find((it) => SCAFFOLD.includes(it.name)) || have.find((it) => LOOSE.includes(it.name));
    if (!item) return { ok: placed > 0, placed, reason: 'no_blocks' };

    const feet = bot.entity.position.floored ? bot.entity.position.floored() : bot.entity.position;
    const below = bot.blockAt(feet.offset ? feet.offset(0, -1, 0) : { x: feet.x, y: feet.y - 1, z: feet.z });
    if (!below || below.boundingBox !== 'block') return { ok: placed > 0, placed, reason: 'no_support' }; // #6

    // ⚠️ DÉGAGER LE PLAFOND D'ABORD (Massii, live 27/07 : « NethBot5 essaie de placer un bloc sous
    // lui sans avoir cassé le bloc au-dessus de sa tête »). Sous un plafond, le saut est bloqué :
    // le bot ne quitte jamais le sol, l'apex n'arrive pas, et il boucle sur `place_failed` en
    // pilonnant le sol. Un joueur casse le bloc au-dessus de sa tête AVANT de monter.
    try {
      const head2 = bot.blockAt(feet.offset ? feet.offset(0, 2, 0) : { x: feet.x, y: feet.y + 2, z: feet.z });
      if (head2 && head2.boundingBox === 'block') {
        const tool = opts.bestToolFor ? opts.bestToolFor(bot, head2) : null;
        if (tool) await boundedEquip(bot, tool, 'hand');
        // BORNÉ (21/10) : `bot.dig` nu peut ne jamais rendre la main (téléport, casse refusée) — cf. digBound.
        await boundedDig(bot, head2, { token });
      }
    } catch (e) { /* best-effort : si on ne peut pas dégager, le retry existant couvre */ }

    try { if (bot.lookAt && below.position) await bot.lookAt(below.position, true); } catch (e) {} // regarder en bas
    try { await bot.equip(item, 'hand'); } catch (e) { return { ok: placed > 0, placed, reason: 'equip_failed' }; }

    // Sous l'eau, tenir jump ne donne PAS un saut parabolique (impulsion puis chute) mais une
    // ascension LENTE et CONTINUE : vy ne dépasse jamais 0.1 (le critère vélocité ne s'arme jamais)
    // et le seuil hauteur par défaut (0.9) n'est atteint qu'après plusieurs secondes — mesuré live
    // (21/10, NethBot3) : 8 `water_climb` sur 11 en `placed:0,reason:place_failed`, deux cycles de
    // 64s perdus. Seuil réduit + fenêtre allongée QUE si réellement immergé (la pose sur terre ferme
    // n'est pas touchée : `bot.entity.isInWater` est faux par construction hors de l'eau).
    const underwater = !!(bot.entity && bot.entity.isInWater);
    const apexMinDy = opts.apexMinDy != null ? opts.apexMinDy : (underwater ? 0.35 : 0.9);
    const apexTimeoutMs = opts.apexTimeoutMs || (underwater ? 2500 : 1500);

    let success = false;
    for (let attempt = 0; attempt < 2 && !success; attempt++) {
      if (token && token.cancelled) return { ok: placed > 0, placed, cancelled: true };   // une pose qui n'aboutit pas dure 5 s : pas une seconde
      if (bot._mcaPlaceReady) await bot._mcaPlaceReady(feet);   // sous un arc bandé : la flèche au sol, le saut après (pillarPlace.js)
      const startY = bot.entity && bot.entity.position ? bot.entity.position.y : null;
      try { bot.setControlState('jump', true); } catch (e) {}
      const apex = await waitForApex(bot, { sleep, timeoutMs: apexTimeoutMs, pollMs: opts.pollMs, startY, minDy: apexMinDy });
      if (token && token.cancelled) { drop(); return { ok: placed > 0, placed, cancelled: true }; }
      if (!apex) { drop(); continue; } // saut raté → retente
      try {
        // ⚠️ Le JUMP reste TENU pendant la pose (retour live Massii 2026-07-15) : le couper avant
        // fait retomber le bot pendant le roundtrip placeBlock → pose sous le niveau max → échec.
        await bot.placeBlock(below, new Vec3(0, 1, 0));      // face SUPÉRIEURE du bloc sous les pieds
        const b = bot.blockAt(feet);                         // le bloc posé occupe l'ancienne case des pieds
        success = !!(b && b.boundingBox === 'block');        // #6 : pose confirmée, pas de ghost
      } catch (e) { /* pose ratée (timing) → retry */ }
      drop();
      if (!success) await sleep(250);                        // retomber avant de retenter
    }
    if (!success) return { ok: placed > 0, placed, reason: 'place_failed' };
    placed++;
  }
  return { ok: true, placed };
}

module.exports = { pillarUp, waitForApex, SCAFFOLD, LOOSE };
