'use strict';
// ─── LE BUTIN DE SA PROPRE MORT (23/12, sans keepInventory) ──────────────────────────────────────
// Mesuré sur perte1, perte2 et refp1 : 11 morts en portant du fer, 3 équipements repris. Les autres :
//   - deux récupérations concurrentes (/back du planner, /home death de la dette) s'arrachaient le bot : posé
//     SUR son butin à 0-1 bloc, il en repartait 1 à 5 s plus tard (perte2 NethBot3 46.7, perte1 NethBot3 37.2) ;
//   - /back passait après d'autres téléports et ne ramenait plus à la mort (perte2 NethBot2 52.0, à 119 blocs) ;
//   - un /sethome death refusé (en l'air, dans l'eau) laissait un vieux signet : « recovered » à 96 blocs du butin ;
//   - on tentait d'abord de tuer tout le monde, nu, avant de ramasser.
// Ici, la DÉCISION (pure) : y aller ou non, par où, que ramasser, quand décamper. UNE seule tentative par
// butin : on n'y meurt pas deux fois. Le câblage (téléport, marche, ramassage) vit dans index.js.

const TTL_MS = 5 * 60 * 1000;        // disparition vanilla des objets au sol
const TTL_MARGIN_MS = 15 * 1000;     // arriver 5 s avant la disparition ne sert à rien
const SAME_SPOT = 24;                // blocs : « au même endroit »
const LAND_OK = 12;                  // blocs : atterri assez près pour finir à pied
const HOME_OK = 24;
const DIRECT_WALK = 20;              // si près : à pied, sans téléport (awaitWarp ne verrait pas le saut)
const WALK_MAX_DAY = 96;
const WALK_MAX_NIGHT = 40;
const MIN_VALUE = 2;                 // en dessous, rien ne vaut un détour
const NIGHT_SURFACE_RISK = 3;
const SWEEP_RADIUS = 12;             // les objets d'une mort tombent à 1-3 blocs, l'eau ou la pente les éloigne
const SWEEP_MAX_MS = 25000;
const SWEEP_SETTLE_MS = 2500;        // les entités arrivent un instant après le téléport
const TARGET_MAX_MS = 4000;          // un objet inatteignable : on passe au suivant
const ESCAPE_HP = 6;
const ESCAPE_HP_SHOOTER = 9;         // une flèche en Hard retire jusqu'à ~6 PV sans armure

// Risque d'un tueur encore sur place pour un bot nu à 20 PV qui ramasse et repart (≈ 5 s sur place).
const MOB_RISK = { skeleton: 6, stray: 6, bogged: 6, parched: 6, pillager: 7, witch: 6, zombie: 2, husk: 2, zombie_villager: 2,
  drowned: 4, spider: 3, cave_spider: 5, creeper: 3, enderman: 0, blaze: 8, piglin_brute: 20, ravager: 20 };
const FORBIDDEN = new Set(['warden', 'wither', 'ender_dragon']);
const SHOOTERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isPos = (p) => !!p && [p.x, p.y, p.z].every((v) => typeof v === 'number' && Number.isFinite(v));
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

const ARMOR_COST = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 };
const MAT = { iron: 1, diamond: 4, netherite: 6, chainmail: 0.7, golden: 0.5, leather: 0.3 };

/** PUR — valeur d'une pile, en « lingots de fer » : ce que coûte son remplacement. */
function itemValue(name, count = 1) {
  const n = Math.max(0, num(count));
  if (typeof name !== 'string' || !n) return 0;
  const a = name.match(/^([a-z]+)_(helmet|chestplate|leggings|boots)$/);
  if (a) return (MAT[a[1]] || 0.3) * ARMOR_COST[a[2]] * n;
  if (/^(iron_ingot|raw_iron)$/.test(name)) return n;
  if (name === 'diamond') return 6 * n;
  if (name === 'shield') return 3;
  if (/^(diamond|netherite)_(pickaxe|sword|axe)$/.test(name)) return 12;
  if (/^iron_(pickaxe|sword|axe)$/.test(name)) return 4;
  if (/^stone_(pickaxe|sword|axe)$/.test(name)) return 1.5;
  if (/^(wooden|golden)_(pickaxe|sword|axe)$/.test(name)) return 0.5;
  if (name === 'bucket' || /_bucket$/.test(name)) return 3;
  if (/_(log|stem)$/.test(name)) return Math.min(6, 0.4 * n);
  if (/_planks$/.test(name)) return Math.min(3, 0.1 * n);
  if (/^(coal|charcoal)$/.test(name)) return Math.min(2, 0.1 * n);
  if (/^(crafting_table|furnace)$/.test(name)) return 0.5;
  if (/_bed$/.test(name)) return 1;
  if (/^(cooked_.*|bread|baked_potato|golden_apple|apple)$/.test(name)) return Math.min(4, 0.5 * n);
  if (/^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/.test(name)) return Math.min(2, 0.25 * n);
  return 0;
}

/** PUR — ce mob compte-t-il comme un danger sur le lieu du butin ? */
function isThreat(name) {
  return FORBIDDEN.has(name) || MOB_RISK[name] > 0;
}

/** PUR — valeur totale d'une liste d'objets ({name,count}), au dixième. */
function lootValue(items) {
  const t = (Array.isArray(items) ? items : []).reduce((s, i) => s + (i ? itemValue(i.name, i.count) : 0), 0);
  return Math.round(t * 10) / 10;
}

/**
 * PUR — la dette à retenir quand on meurt : la nouvelle, sauf si l'ancienne, encore valable et jamais tentée,
 * vaut plus (mort nu, loin de son vrai butin). Une nouvelle mort près d'un butin déjà tenté HÉRITE de sa
 * tentative : c'est ce qui interdit la deuxième mort en boucle.
 */
function mergeDebt(old, next, now) {
  if (!next) return old || null;
  const live = !!(old && old.exact && num(old.at) > 0 && now - old.at < TTL_MS - TTL_MARGIN_MS && isPos(old));
  if (!live) return next;
  if (num(old.tries) > 0) {
    return dist3(old, next) <= SAME_SPOT ? Object.assign({}, next, { tries: num(old.tries) }) : next;
  }
  return num(old.value) > num(next.value) ? old : next;
}

/** PUR — risque du lieu : tueurs vus autour à la mort + nuit à découvert. Infinity = jamais. */
function lootRisk({ mobs, night, underground } = {}) {
  let r = 0;
  for (const m of Array.isArray(mobs) ? mobs : []) {
    if (FORBIDDEN.has(m)) return Infinity;
    r += MOB_RISK[m] === undefined ? 3 : MOB_RISK[m];
  }
  if (night === true && !underground) r += NIGHT_SURFACE_RISK;
  return r;
}

/**
 * PUR — y retourner ? Rend { go, reason, value, risk }.
 * `debt` = { x,y,z,at,exact,value,mobs,underground,lava,tries } ; `kept` = inventaire gardé.
 */
function planLootTrip({ debt, now, night = null, kept = false } = {}) {
  const value = num(debt && debt.value);
  const out = (go, reason, risk = 0) => ({ go, reason, value, risk });
  if (!debt) return out(false, 'none');
  if (!isPos(debt) || !Number.isFinite(debt.at)) return out(false, 'invalid');
  if (kept) return out(false, 'kept_inventory');
  if (!debt.exact) return out(false, 'not_a_death');
  if (now - debt.at > TTL_MS - TTL_MARGIN_MS) return out(false, 'despawned');
  if (debt.lava) return out(false, 'lava');
  if (value < MIN_VALUE) return out(false, 'worthless');
  const risk = lootRisk({ mobs: debt.mobs, night, underground: !!debt.underground });
  if (risk === Infinity) return out(false, 'deadly_mob', 99);
  if (num(debt.tries) > 0) return out(false, 'already_tried', risk);
  if (risk > 0 && value <= risk) return out(false, 'not_worth_it', risk);
  return out(true, 'worth_it', risk);
}

/** PUR — les chemins à essayer, dans l'ordre : 'walk' | 'back' | 'home'. Toujours vérifiés à l'arrivée. */
function lootRoutes({ dist, homeDist = null, night = false } = {}) {
  if (Number.isFinite(dist) && dist <= DIRECT_WALK) return ['walk'];
  const r = ['back'];
  if (Number.isFinite(homeDist) && homeDist <= HOME_OK) r.push('home');
  if (Number.isFinite(dist) && dist <= (night ? WALK_MAX_NIGHT : WALK_MAX_DAY)) r.push('walk');
  return r;
}

/** PUR — l'objet à viser : le plus précieux par bloc de marche. `drops` = [{id,name,count,dist}]. */
function pickDrop(drops, { hostiles = 0, skip = null } = {}) {
  let best = null;
  let bestScore = -1;
  for (const d of drops || []) {
    if (!d || (skip && skip.has(d.id))) continue;
    // Nom illisible : on le prend (mieux vaut un caillou de trop qu'un plastron de moins).
    const v = d.name ? itemValue(d.name, d.count) : 1;
    if (hostiles > 0 && v <= 0) continue;       // sous les coups : seulement ce qui compte
    const score = (v + 0.05) / (1.5 + num(d.dist));
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

/** PUR — un pas du ramassage : 'wait' | 'collect' | 'done' | 'escape' | 'timeout'. */
function sweepStep({ elapsedMs, hp, hostiles = 0, shooters = 0, creeperDist = null, target = false } = {}) {
  if (Number.isFinite(creeperDist) && creeperDist <= 3) return 'escape';
  if (hostiles > 0 && Number.isFinite(hp) && hp <= (shooters > 0 ? ESCAPE_HP_SHOOTER : ESCAPE_HP)) return 'escape';
  if (elapsedMs >= SWEEP_MAX_MS) return 'timeout';
  if (target) return 'collect';
  return elapsedMs < SWEEP_SETTLE_MS ? 'wait' : 'done';
}

module.exports = {
  itemValue, isThreat, lootValue, mergeDebt, lootRisk, planLootTrip, lootRoutes, pickDrop, sweepStep, SHOOTERS,
  TTL_MS, TTL_MARGIN_MS, SAME_SPOT, LAND_OK, HOME_OK, DIRECT_WALK, SWEEP_RADIUS, SWEEP_MAX_MS, SWEEP_SETTLE_MS,
  TARGET_MAX_MS, ESCAPE_HP, ESCAPE_HP_SHOOTER, MIN_VALUE,
};
