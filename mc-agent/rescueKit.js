'use strict';
// ─── TROUSSE DE SECOURS (23/12) ─────────────────────────────────────────────────────────────────
// Un bot mort sans reprendre son sac met 4,6 min à reminer (25 cas, 116 min perdues), dont 41 % à chercher du bois ;
// carteC7/NethBot2 : 11 min. Au même moment ses équipiers ont deux ou trois pioches de pierre, une épée de bois qui ne
// sert plus, 5 à 10 bûches et 60 à 200 pierres. Un aller-retour d'une minute lui rend tout ça.
// TROUSSE DE FOND (25/12). Dix morts sans reprise en sept parties : l'armure revient en 0,3 à 2,3 min, les outils en 3,7 à 6,1, refaits depuis le
// bois. Les dix fois, un équipier avait une pioche en fer de trop ou 3 diamants : avec elle et seize pierres, il redescend aussitôt.
// PUR : quand la demander, quoi donner, à qui et par où. Câblage : index.js.
const { walkSeconds } = require('./rendezvous');
const { tableAndSticks } = require('./planks');

const SURE_MS = 5000;                 // sans pioche depuis : la poche est vide un instant à chaque réapparition
const TRIP_MAX_S = 40;                // l'aller ; avec la remise et le retour, une minute
const WARP_S = 8;
const BEAT_FRESH_MS = 60000;
const YIELD_MS = 8000;                // mon armure n'est pas finie : un équipier complet passe d'abord
// Je n'ai que de la pierre, et la première pioche reçue ferme la demande : celui qui a mieux passe d'abord. Seize secondes = les cinq de
// SURE_MS, son battement, un tour de huit chez l'autre (index.js KIT_CHECK_MS).
const POOR_YIELD_MS = 16000;
const MIN_USES = 80;                  // coups restants : en dessous, ni un cadeau pour le fond, ni une pioche avec laquelle rester
const DONE_REST_MS = 5 * 60000;
const FAIL_REST_MS = 2 * 60000;
const DONOR_HP = 14;
const DONOR_FOOD = 6;
const SWORDS = ['wooden_sword', 'golden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword'];
const USES = { iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };

const tally = (items) => { const o = {}; for (const i of items || []) if (i && i.name && i.count > 0) o[i.name] = (o[i.name] || 0) + i.count; return o; };
const sum = (inv, re) => Object.entries(inv).reduce((s, [k, n]) => s + (re.test(k) ? n : 0), 0);
const most = (inv, re) => Object.entries(inv).filter(([k]) => re.test(k)).sort((a, b) => b[1] - a[1])[0] || [null, 0];
const fin = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);
const usesLeft = (i) => (i.maxDurability || USES[i.name] || 250) - (i.durabilityUsed || 0);
const byUses = (items, name) => (items || []).filter((i) => i && i.name === name && i.count > 0).sort((a, b) => usesLeft(b) - usesLeft(a));
const sound = (items, name) => byUses(items, name).filter((i) => usesLeft(i) >= MIN_USES).reduce((s, i) => s + i.count, 0);

/** Plus de pioche, et pas de quoi en refaire une avec la poche. */
function stripped(items) {
  const inv = tally(items);
  if (sum(inv, /_pickaxe$/) > 0) return false;
  const wood = sum(inv, /_planks$/) + 4 * sum(inv, /_log$/);
  const stone = sum(inv, /^(cobblestone|cobbled_deepslate)$/);
  return wood < ((inv.stick || 0) >= 2 ? 0 : 2) + (stone >= 3 ? 0 : 3) + (inv.crafting_table ? 0 : 4);
}

/** La pioche de niveau fer que je peux céder en en gardant une bonne. → { pick, craft? } | null. `craft` : la mienne ou la sienne, à tailler d'abord. */
function deepPick(items, inv, { no, reserve }) {
  const iron = sound(items, 'iron_pickaxe');
  const dia = sound(items, 'diamond_pickaxe');
  const top = dia + sound(items, 'netherite_pickaxe');
  if (iron >= (top ? 1 : 2)) return { pick: 'iron_pickaxe' };
  if (dia && top >= 2) return { pick: 'diamond_pickaxe' };
  const can = (name, paid) => paid && !no.includes(name) && tableAndSticks(inv, inv.crafting_table > 0, 2);
  const gems = (inv.diamond || 0) >= 3;
  if (iron) return can('diamond_pickaxe', gems) ? { pick: 'iron_pickaxe', craft: 'diamond_pickaxe' } : null;   // de toute façon mon prochain but
  if (!top) return null;
  if (can('iron_pickaxe', (inv.iron_ingot || 0) - reserve >= 3)) return { pick: 'iron_pickaxe', craft: 'iron_pickaxe' };
  return can('diamond_pickaxe', gems) ? { pick: 'diamond_pickaxe', craft: 'diamond_pickaxe' } : null;
}

/** Seize pierres, claire ou des abysses (goals.wallStones) : une pile entière part d'un geste, sinon pierre par pierre et il m'en reste huit. */
function stoneShare(items, inv, full) {
  const kinds = ['cobblestone', 'cobbled_deepslate'].filter((n) => inv[n]).sort((a, b) => inv[b] - inv[a]);
  const total = kinds.reduce((s, n) => s + inv[n], 0);
  const spare = total - (full ? 16 : 24);
  const pile = (items || []).filter((i) => i && kinds.includes(i.name) && i.count >= 16 && i.count <= spare).sort((a, b) => b.count - a.count)[0];
  if (pile) return { [pile.name]: pile.count };
  const out = {};
  let due = Math.min(16, total - 8);
  if (due < 8) return out;
  for (const n of kinds) { const k = Math.min(due, inv[n]); if (k > 0) out[n] = k; due -= k; }
  return out;
}

/** Avec une pioche pour le fond : de quoi redescendre tout de suite, rien pour rebâtir. Chaque sorte est un lancer. */
function deepItems(items, inv, { full, shieldOn }) {
  const out = stoneShare(items, inv, full);
  const swords = SWORDS.filter((n) => inv[n]);
  const sword = swords.reduce((s, n) => s + inv[n], 0) >= 2 ? swords[0] : null;
  if (sword) out[sword] = 1;
  if (shieldOn && inv.shield) out.shield = 1;
  if (inv.torch >= 16) out.torch = Math.min(16, Math.floor(inv.torch / 2));
  const st = Math.min(4, (inv.stick || 0) - 2);
  if (st >= 2) out.stick = st;
  // Une table et des bâtons sans vraie épée : il s'arrêterait en tailler une de pierre avant de descendre (sword.js).
  if (inv.crafting_table >= 2 && SWORDS.indexOf(sword) >= 2) out.crafting_table = 1;
  return out;
}

/**
 * Ce que je peux donner sans me gêner. `worn` = mes pièces portées, `shieldOn` = un bouclier déjà au bras, `no` = tailles déjà ratées,
 * `reserve` = lingots qui ne sont pas à donner. → { pick, craft, items } (`craft` : ce qu'il faut tailler avant de partir, sinon false ;
 * `deep` : une pioche de niveau fer) | null (pas de pioche à céder).
 */
function kitPlan(items, { worn = 0, shieldOn = false, no = [], reserve = 0 } = {}) {
  const inv = tally(items);
  const full = worn >= 4;
  const deep = deepPick(items, inv, { no, reserve });
  if (deep) return { pick: deep.pick, craft: deep.craft || false, deep: true, items: deepItems(items, inv, { full, shieldOn }) };
  const stone = inv.stone_pickaxe || 0;
  const better = sum(inv, /^(iron|diamond|netherite)_pickaxe$/);
  const cobble = inv.cobblestone || 0;
  const sticks = inv.stick || 0;
  const wood = sum(inv, /_planks$/) + 4 * sum(inv, /_log$/);
  const more = Math.min(Math.floor(cobble / 3), Math.floor((sticks + 4 * Math.floor(wood / 2)) / 2));   // pioches que je peux encore tailler
  let pick = null;
  let craft = false;
  if (stone >= 3 || (stone && better) || (stone === 2 && more >= 1)) pick = 'stone_pickaxe';
  else if (stone + better >= 1 && more >= 2 && inv.crafting_table && !no.includes('stone_pickaxe')) { pick = 'stone_pickaxe'; craft = 'stone_pickaxe'; }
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

/**
 * L'objet à lancer, dans toute ma poche. Pierre, bois, épée : le moins usé. Fer et mieux : jamais la dernière, ni une qui casse en deux minutes ;
 * ma meilleure seulement si je travaille avec mieux qu'elle.
 */
function giftPick(items, name) {
  const all = byUses(items, name);
  const better = { iron_pickaxe: ['diamond_pickaxe', 'netherite_pickaxe'], diamond_pickaxe: ['netherite_pickaxe'] }[name];
  if (!better) return all[0] || null;
  const it = all[better.some((n) => sound(items, n)) ? 0 : 1];
  return it && usesLeft(it) >= MIN_USES ? it : null;
}

/** Le plus court chemin jusqu'à lui : { via: 'walk' | 'home' | 'tpa', s } | null au-delà de TRIP_MAX_S. `safe` = mon /home utilisable. */
function kitTrip({ self, mate, safe = null, canTp = false } = {}) {
  const ways = [{ via: 'walk', s: walkSeconds(self, mate) }];
  if (fin(safe)) ways.push({ via: 'home', s: WARP_S + walkSeconds(safe, mate) });
  if (canTp) ways.push({ via: 'tpa', s: WARP_S });
  const best = ways.sort((a, b) => a.s - b.s)[0];
  return best.s <= TRIP_MAX_S ? best : null;
}

/**
 * Ce que je laisse passer, depuis qu'il n'a plus de pioche, à mieux placé que moi. `poor` : je n'ai que de la pierre ou du bois pour lui ; un
 * équipier qui a des diamants, en poche ou sur lui, a presque toujours une pioche en fer de trop.
 */
function yieldMs({ mates, selfName, to, now, worn = 4, poor = false } = {}) {
  const rich = (m) => !!m && m.name !== selfName && m.name !== to && m.role !== 'mapper' && !(m.noPick > 0) && now - m.at < BEAT_FRESH_MS && (m.diamonds > 0 || m.diaWorn > 0);
  if (poor && (mates || []).some(rich)) return POOR_YIELD_MS;
  return worn < 4 ? YIELD_MS : 0;
}

/** L'équipier sans pioche que je peux servir au plus vite, ou null. `rest` : nom → pas avant ; `nest(m)` : on vient de mourir là. */
function pickKitMate({ mates, selfName, now, self, safe = null, canTp = () => false, rest = new Map(), nest = () => false, worn = 0, hp = 20, poor = false } = {}) {
  let best = null;
  for (const m of mates || []) {
    if (!m || m.name === selfName || m.role === 'mapper' || !(m.noPick > 0) || !fin(m) || !(now - m.at < BEAT_FRESH_MS)) continue;
    if (rest.get(m.name) > now || now - m.noPick < yieldMs({ mates, selfName, to: m.name, now, worn, poor })) continue;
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

module.exports = { stripped, kitPlan, giftPick, kitTrip, yieldMs, pickKitMate, donorFit, SURE_MS, TRIP_MAX_S, YIELD_MS, POOR_YIELD_MS, MIN_USES, DONE_REST_MS, FAIL_REST_MS };
