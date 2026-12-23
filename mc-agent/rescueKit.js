'use strict';
// ─── TROUSSE DE SECOURS (23/12) ─────────────────────────────────────────────────────────────────
// Un bot mort sans reprendre son sac met 4,6 min à reminer (25 cas, 116 min perdues), dont 41 % à chercher du bois ;
// carteC7/NethBot2 : 11 min. Au même moment ses équipiers ont deux ou trois pioches de pierre, une épée de bois qui ne
// sert plus, 5 à 10 bûches et 60 à 200 pierres. Un aller-retour d'une minute lui rend tout ça.
// PUR : quand la demander, quoi donner, à qui et par où. Câblage : index.js.
const { walkSeconds } = require('./rendezvous');

const SURE_MS = 5000;                 // sans pioche depuis : la poche est vide un instant à chaque réapparition
const TRIP_MAX_S = 40;                // l'aller ; avec la remise et le retour, une minute
const WARP_S = 8;
const BEAT_FRESH_MS = 60000;
const YIELD_MS = 8000;                // mon armure n'est pas finie : un équipier complet passe d'abord
const DONE_REST_MS = 5 * 60000;
const FAIL_REST_MS = 2 * 60000;
const DONOR_HP = 14;
const DONOR_FOOD = 6;
const SWORDS = ['wooden_sword', 'golden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword'];

const tally = (items) => { const o = {}; for (const i of items || []) if (i && i.name && i.count > 0) o[i.name] = (o[i.name] || 0) + i.count; return o; };
const sum = (inv, re) => Object.entries(inv).reduce((s, [k, n]) => s + (re.test(k) ? n : 0), 0);
const most = (inv, re) => Object.entries(inv).filter(([k]) => re.test(k)).sort((a, b) => b[1] - a[1])[0] || [null, 0];
const fin = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Plus de pioche, et pas de quoi en refaire une avec la poche. */
function stripped(items) {
  const inv = tally(items);
  if (sum(inv, /_pickaxe$/) > 0) return false;
  const wood = sum(inv, /_planks$/) + 4 * sum(inv, /_log$/);
  const stone = sum(inv, /^(cobblestone|cobbled_deepslate)$/);
  return wood < ((inv.stick || 0) >= 2 ? 0 : 2) + (stone >= 3 ? 0 : 3) + (inv.crafting_table ? 0 : 4);
}

/**
 * Ce que je peux donner sans me gêner. `worn` = mes pièces portées, `shieldOn` = un bouclier déjà au bras.
 * → { pick, craft, items } (`craft` : pioche à tailler avant de partir) | null (pas de pioche à céder).
 */
function kitPlan(items, { worn = 0, shieldOn = false } = {}) {
  const inv = tally(items);
  const full = worn >= 4;
  const stone = inv.stone_pickaxe || 0;
  const better = sum(inv, /^(iron|diamond|netherite)_pickaxe$/);
  const cobble = inv.cobblestone || 0;
  const sticks = inv.stick || 0;
  const wood = sum(inv, /_planks$/) + 4 * sum(inv, /_log$/);
  const more = Math.min(Math.floor(cobble / 3), Math.floor((sticks + 4 * Math.floor(wood / 2)) / 2));   // pioches que je peux encore tailler
  let pick = null;
  let craft = false;
  if (stone >= 3 || (stone && better) || (stone === 2 && more >= 1)) pick = 'stone_pickaxe';
  else if (stone + better >= 1 && more >= 2 && inv.crafting_table) { pick = 'stone_pickaxe'; craft = true; }
  else if (stone + better >= 1 && inv.wooden_pickaxe) pick = 'wooden_pickaxe';
  if (!pick) return null;
  const out = {};
  const swords = SWORDS.filter((n) => inv[n]);
  if (swords.reduce((s, n) => s + inv[n], 0) >= 2) out[swords[0]] = 1;
  const st = Math.min(4, sticks - (craft ? 4 : full ? 2 : 4));
  if (st >= 2) out.stick = st;
  // Cinq bûches ou huit planches : en dessous, il repart couper du bois (goals.js, `logs`).
  const [log, logs] = most(inv, /_log$/);
  const [plank, planks] = most(inv, /_planks$/);
  const l = Math.min(8, logs - (full ? 1 : 3));
  const p = Math.min(24, planks - (full ? 4 : 12));
  let left = wood;
  if (l >= 5) { out[log] = l; left -= 4 * l; } else if (p >= 8) { out[plank] = p; left -= p; } else if (l >= 2) { out[log] = l; left -= 4 * l; }
  if ((inv.crafting_table || 0) >= 2 || (full && inv.crafting_table && !craft && left >= 8)) out.crafting_table = 1;
  // Une pile entière part d'un seul geste ; sinon, pierre par pierre.
  const spare = cobble - (full ? 16 : 24);
  const pile = (items || []).filter((i) => i && i.name === 'cobblestone' && i.count >= 16 && i.count <= spare).sort((a, b) => b.count - a.count)[0];
  if (pile) out.cobblestone = pile.count; else if (spare >= 8) out.cobblestone = Math.min(16, spare);
  if (shieldOn && inv.shield) out.shield = 1;
  return { pick, craft, items: out };
}

/** Le plus court chemin jusqu'à lui : { via: 'walk' | 'home' | 'tpa', s } | null au-delà de TRIP_MAX_S. `safe` = mon /home utilisable. */
function kitTrip({ self, mate, safe = null, canTp = false } = {}) {
  const ways = [{ via: 'walk', s: walkSeconds(self, mate) }];
  if (fin(safe)) ways.push({ via: 'home', s: WARP_S + walkSeconds(safe, mate) });
  if (canTp) ways.push({ via: 'tpa', s: WARP_S });
  const best = ways.sort((a, b) => a.s - b.s)[0];
  return best.s <= TRIP_MAX_S ? best : null;
}

/** L'équipier sans pioche que je peux servir au plus vite, ou null. `rest` : nom → pas avant ; `nest(m)` : on vient de mourir là. */
function pickKitMate({ mates, selfName, now, self, safe = null, canTp = () => false, rest = new Map(), nest = () => false, worn = 0, hp = 20 } = {}) {
  let best = null;
  for (const m of mates || []) {
    if (!m || m.name === selfName || m.role === 'mapper' || !(m.noPick > 0) || !fin(m) || !(now - m.at < BEAT_FRESH_MS)) continue;
    if (rest.get(m.name) > now || (worn < 4 && now - m.noPick < YIELD_MS)) continue;
    if (nest(m) && !(worn >= 4 && hp >= 16)) continue;
    const t = kitTrip({ self, mate: m, safe, canTp: canTp(m.name) });
    if (t && (!best || t.s < best.s)) best = Object.assign({ to: m.name }, t);
  }
  return best;
}

/** En état de faire le détour ? De nuit, en armure. `threat` = distance du monstre en vue. */
function donorFit({ hp, food, worn = 0, night = false, threat = null } = {}) {
  return hp >= DONOR_HP && food >= DONOR_FOOD && !(night && worn < 3) && !(Number.isFinite(threat) && threat <= 12);
}

module.exports = { stripped, kitPlan, kitTrip, pickKitMate, donorFit, SURE_MS, TRIP_MAX_S, YIELD_MS, DONE_REST_MS, FAIL_REST_MS };
