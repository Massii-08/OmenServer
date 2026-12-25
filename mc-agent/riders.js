'use strict';
const { swallow } = require('./swallow');
// LE PASSAGER SUIT SA MONTURE (25/12, NethBot2 : tué en armure diamant par un bébé zombie sur une poule, sans une
// riposte — 35 s à le croire à 8-18 blocs). Le serveur n'envoie que des rotations pour une entité portée ; le client
// vanilla la replace sur sa monture à chaque tick, mineflayer non.
const SEAT_RATIO = 0.75;     // assise : aux trois quarts de la monture (poule 0,7 de haut, araignée 0,9)
const SEAT_DEFAULT = 0.5;    // monture de hauteur inconnue
const MAX_STACK = 4;         // pile de passagers suivie (et garde contre deux entités qui se portent)

function seatHeight(mount) {
  return Number.isFinite(mount.height) && mount.height > 0 ? mount.height * SEAT_RATIO : SEAT_DEFAULT;
}

/** Pose les écouteurs (idempotent par bot). */
function followRiders(bot) {
  if (!bot || typeof bot.on !== 'function' || !bot._client || bot._mcaRiders) return false;
  bot._mcaRiders = true;
  let placing = false;                       // nos propres `entityMoved` ne relancent rien

  const carry = (mount, depth, seen) => {
    for (const p of mount.passengers || []) {
      // Le bot lui-même : en bateau, c'est la physique qui le place.
      if (!p || p === bot.entity || p._mcaLeashed || !p.position || !mount.position || seen.has(p)) continue;
      seen.add(p);
      p.position.set(mount.position.x, mount.position.y + seatHeight(mount), mount.position.z);
      bot.emit('entityMoved', p);
      if (depth < MAX_STACK) carry(p, depth + 1, seen);
    }
  };
  const place = (mount) => {
    if (placing || !mount || !mount.passengers || !mount.passengers.length) return;
    placing = true;
    try { carry(mount, 1, new Set([mount])); } catch (e) { swallow('riders:place', e); } finally { placing = false; }
  };
  const unseat = (mount, keep) => {
    const list = (mount && mount.passengers) || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (keep.includes(p.id)) continue;
      list.splice(i, 1);
      if (p.vehicle === mount) p.vehicle = null;
    }
  };

  bot.on('entityMoved', place);
  // Posé après le plugin de mineflayer : `vehicle` / `passengers` sont déjà à jour. Celui qui DESCEND, lui, n'est
  // que l'absent de la liste — mineflayer le laisse sur sa monture, on le retire.
  bot._client.on('set_passengers', (packet) => {
    try {
      const mount = bot.entities[packet.entityId];
      if (!mount) return;
      unseat(mount, packet.passengers);
      for (const id of packet.passengers) if (bot.entities[id]) delete bot.entities[id]._mcaLeashed;
      place(mount);
    } catch (e) { swallow('riders:set', e); }
  });
  // En 1.21.4, `attach_entity` est la LAISSE (lama du marchand) ; mineflayer la range comme une monture. La bête
  // tenue marche elle-même : la déplacer fausserait tous ses déplacements relatifs suivants.
  bot._client.on('attach_entity', (packet) => {
    try { const e = bot.entities[packet.entityId]; if (e) e._mcaLeashed = true; } catch (e) { swallow('riders:leash', e); }
  });
  // Disparus (mort, hors de vue) : plus de lien, sinon la poule d'un zombie tué ne redevient jamais une proie.
  bot.on('entityGone', (e) => {
    try {
      if (!e) return;
      unseat(e, []);
      const mount = e.vehicle;
      if (!mount || !mount.passengers) return;
      const i = mount.passengers.indexOf(e);
      if (i >= 0) mount.passengers.splice(i, 1);
      e.vehicle = null;
    } catch (err) { swallow('riders:gone', err); }
  });
  return true;
}

module.exports = { followRiders, seatHeight };
