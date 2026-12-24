'use strict';
// CE QUI BLESSE (24/12). Seuls les coups et les flèches laissaient une trace : une chute, une stalagmite, le feu, la noyade n'en laissaient
// aucune (carteE16/NethBot1 4,81 et carteE17/NethBot1 2,51 : 20 PV → 4, rien au journal, des heures à deviner). Le serveur le dit pourtant :
// `damage_event` donne le numéro du type de dégât, dans l'ordre de son registre `minecraft:damage_type`, envoyé avant l'entrée en jeu.
// Les PV d'après arrivent dans le paquet de vie qui suit.

const EACH_MS = 1000;               // le feu, la noyade, la faim se répètent : une ligne par seconde et par cause, avec leur nombre
const LAND_MS = 1000;               // une chute finie depuis moins longtemps explique la blessure
const FELL = 1.5;                   // plus bas, c'est une marche
const round = (v) => Math.round(v * 10) / 10;
const names = (entries) => (entries || []).map((e) => String(e && e.key).replace(/^minecraft:/, ''));

/** Un événement `hurt` par blessure du bot : { why, by?, hp0, hp, fell?, n?, x, y, z }. À brancher dès la création du bot. */
function installHurtLog(bot, { emit = () => {}, now = () => Date.now(), onError = () => {}, onHit = null } = {}) {
  const client = bot && bot._client;
  if (!client || typeof client.on !== 'function') return false;
  let types = null;                  // reçu du serveur ; sinon celui de minecraft-data pour cette version
  const typeName = (id) => {
    if (!types) { try { types = names(bot.registry.loginPacket.dimensionCodec['minecraft:damage_type'].entries); } catch (e) { types = null; } }
    return (types && types[id]) || '#' + id;
  };
  const open = new Map();            // cause → la ligne en cours
  const said = new Map();            // cause → l'heure de sa dernière ligne
  let peak = null; let landed = { fell: 0, at: -Infinity }; let was = null;
  const safe = (f) => (...a) => { try { f(...a); } catch (e) { onError(e); } };

  function note(why, by) {
    const p = bot.entity.position, k = why + ' ' + by, t = now();
    const falling = peak === null ? 0 : peak - p.y, fell = t - landed.at < LAND_MS ? landed.fell : falling;
    const r = open.get(k) || { why, by, hp0: was === null ? bot.health : was, hp: null, n: 0, fell: 0, at: t };
    Object.assign(r, { n: r.n + 1, waits: true, fell: Math.max(r.fell, fell), x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
    open.set(k, r);
    // Chaque coup, pas seulement la ligne groupée : un dégagement ne peut pas attendre une seconde (wallEscape.js).
    if (onHit) { try { onHit(why, by); } catch (e) { onError(e); } }
    return r;
  }
  function say(k, r) {
    open.delete(k); said.set(k, now());
    emit(Object.assign({ type: 'hurt', why: r.why }, r.by ? { by: r.by } : null, { hp0: round(r.hp0), hp: round(r.hp === null ? bot.health : r.hp) },
      r.fell >= FELL ? { fell: round(r.fell) } : null, r.n > 1 ? { n: r.n } : null, { x: r.x, y: r.y, z: r.z }));
  }
  /** Les lignes prêtes : PV connus (ou jamais venus : un coup absorbé), et la précédente de la même cause assez vieille. */
  function flush(all = false) {
    const t = now();
    for (const [k, r] of open) if (all || (r.waits ? t - r.at >= EACH_MS : t - (said.has(k) ? said.get(k) : -Infinity) >= EACH_MS)) say(k, r);
  }

  client.on('registry_data', safe((p) => { if (p && p.id === 'minecraft:damage_type' && p.entries && p.entries.length) types = names(p.entries); }));
  client.on('damage_event', safe((p) => {
    if (!bot.entity || p.entityId !== bot.entity.id) return;
    const by = p.sourceCauseId ? bot.entities[p.sourceCauseId - 1] : null;      // numéro + 1, 0 = personne
    note(typeName(p.sourceTypeId), (by && by !== bot.entity && by.name) || '');
  }));
  bot.on('health', safe(() => {
    const hp = bot.health;
    if (bot.entity && was !== null && hp < was - 0.01 && ![...open.values()].some((r) => r.waits)) note('unknown', '');   // rien annoncé (coup pendant l'invulnérabilité)
    for (const r of open.values()) if (r.waits) { r.hp = hp; r.waits = false; }
    was = hp;
    flush(!(hp > 0));
  }));
  bot.on('physicsTick', safe(() => {
    const e = bot.entity; if (!e || !e.position) return;
    const y = e.position.y;
    if (e.onGround || e.isInWater) { if (peak !== null && peak - y >= FELL) landed = { fell: peak - y, at: now() }; peak = y; } else peak = peak === null ? y : Math.max(peak, y);
    if (open.size) flush();
  }));
  bot.on('forcedMove', () => { peak = null; landed = { fell: 0, at: -Infinity }; });
  return true;
}

module.exports = { installHurtLog };
