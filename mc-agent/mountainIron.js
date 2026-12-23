'use strict';
// FER DES MONTAGNES (25/10, run Hard keepInventory OFF : 53 morts en 4 h, surtout en descente et en grotte).
//
// Config anti-xray du serveur (Paper, vérifiée) : `engine-mode: 1`, `max-block-height: 64`. Au-dessus de
// y = 64 les minerais ne sont PAS masqués : dans une colline ou une montagne, le fer est envoyé au client tel
// quel, même enterré dans la roche — `bot.findBlocks` le voit. Un joueur qui voit du fer à flanc de colline
// ne descend pas à Y16 : il creuse jusqu'à lui, à la lumière du jour, sans grotte ni descente.
// Sous 64, un minerai enterré est masqué : on n'y touche pas ici (c'est le travail d'iron_cave/iron_deep).
//
// Module PUR (zéro I/O) : filtrage, grappes, choix, portes. Le câblage (scan, trajet, minage) vit dans
// index.js (runMountainIron).

const MOUNTAIN_MIN_Y = 65;            // strictement au-dessus de max-block-height (64) : jamais masqué
const MOUNTAIN_SCAN_DIST = 56;        // rayon du scan findBlocks (borné : coût synchrone, piège #43a)
const MOUNTAIN_SCAN_COUNT = 64;       // borne en nombre du scan
const MOUNTAIN_MAX_DIST = 56;         // grappe visée à ≤ 56 blocs 3D
const MOUNTAIN_BOT_MIN_Y = 50;        // le bot doit être en surface (sous terre, le fer de montagne est loin)
const MOUNTAIN_MIN_HP = 10;           // blessé : pas de chantier de surface
const MOUNTAIN_FAIL_TTL_MS = 30 * 60 * 1000;   // grappe ratée : mise de côté 30 min
const MOUNTAIN_FAILS_MAX = 40;
const MOUNTAIN_CLUSTER_GAP = 2;       // deux minerais à ≤ 2 blocs (Chebyshev) = même grappe
const MOUNTAIN_MAX_MS = 4 * 60 * 1000;   // un chantier = 4 min au plus, trajet compris
// Coût FIXE d'une sortie, en blocs de trajet équivalents (26/10, 37 sorties de l'itération 4 : ~25-45 s
// d'approche, d'outil et de ramassage quelle que soit la grappe, ≈ 40 blocs de marche).
const MOUNTAIN_SORTIE_OVERHEAD = 40;
// La NUIT, sous terre (dans la roche) : grappes proches et pas plus haut que la poche + 3 — on creuse
// à travers la roche, on ne remonte pas vers la surface.
const MOUNTAIN_NIGHT_MAX_DIST = 24;
const MOUNTAIN_NIGHT_MAX_CLIMB = 3;

// LE SOIR (23/12, rdvp1/NethBot3 : 9 fers bruts en poche, la nuit tombe en plein chantier) : un bot peu armé doit avoir
// FONDU avant les monstres (12 800). Une fonte = 200 ticks par fer, 8 au plus d'un coup ; sans de quoi faire une pièce,
// il creuse jusqu'au coucher. Et on n'ouvre plus de chantier de surface après MOUNTAIN_LAST_START.
const MOUNTAIN_DUSK_TICK = 12000;
const MOUNTAIN_LAST_START = 10800;
const MOUNTAIN_NIGHT_END = 23200;
const SMELT_TICKS = 200;
const PIECE_MIN_IRON = 4;

const IRON_NAMES = new Set(['iron_ore', 'deepslate_iron_ore']);

function _fin(n) { return typeof n === 'number' && Number.isFinite(n); }
function _valid(o) { return o && _fin(o.x) && _fin(o.y) && _fin(o.z); }

/**
 * PUR — positions brutes (findBlocks + nom) → minerais de fer de montagne, forme {material,x,y,z,wet}.
 * `isWet(p)` optionnel : un minerai à ≤ 2 blocs de l'eau est écarté (anti-noyade, même règle que la carte).
 */
function mountainOres(raw, isWet) {
  const out = [];
  const seen = new Set();
  for (const o of Array.isArray(raw) ? raw : []) {
    if (!_valid(o) || !IRON_NAMES.has(o.material)) continue;
    const p = { x: Math.floor(o.x), y: Math.floor(o.y), z: Math.floor(o.z) };
    if (p.y < MOUNTAIN_MIN_Y) continue;
    const k = p.x + ',' + p.y + ',' + p.z;
    if (seen.has(k)) continue;
    seen.add(k);
    let wet = false;
    try { wet = typeof isWet === 'function' ? !!isWet(p) : false; } catch (e) { wet = false; }
    if (wet) continue;
    out.push({ material: o.material, x: p.x, y: p.y, z: p.z });
  }
  return out;
}

/** PUR — grappes (composantes connexes à ≤ MOUNTAIN_CLUSTER_GAP blocs, Chebyshev). */
function mountainClusters(ores) {
  const list = (Array.isArray(ores) ? ores : []).filter(_valid);
  const used = new Array(list.length).fill(false);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const comp = [list[i]];
    for (let q = 0; q < comp.length; q++) {
      const a = comp[q];
      for (let j = 0; j < list.length; j++) {
        if (used[j]) continue;
        const b = list[j];
        if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)) <= MOUNTAIN_CLUSTER_GAP) {
          used[j] = true;
          comp.push(b);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

/** Clé stable d'une grappe : son minerai le plus bas puis le plus petit x,z (ne dépend pas de l'ordre). */
function mountainKey(comp) {
  const s = comp.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x) || (a.z - b.z))[0];
  return 'mtn:' + s.x + ',' + s.y + ',' + s.z;
}

/** PUR — mises de côté encore actives (≤ 30 min, horloge du futur écartée). */
function mountainFailsPrune(fails, now) {
  if (!Array.isArray(fails) || !_fin(now)) return [];
  return fails.filter((f) => f && typeof f.key === 'string' && _fin(f.at) && f.at <= now
    && now - f.at < MOUNTAIN_FAIL_TTL_MS);
}

/** PUR — note un essai (raté ou terminé) : la grappe ne sera plus visée pendant 30 min. */
function mountainFailAdd(fails, key, why, now) {
  const kept = mountainFailsPrune(fails, now).filter((f) => f.key !== key);
  kept.push({ key: String(key), why: String(why || 'failed'), at: now });
  return kept.slice(-MOUNTAIN_FAILS_MAX);
}

/**
 * PUR — les grappes de fer de montagne à viser, la plus rentable d'abord.
 * opts = { now, fails, isClaimed(key), maxDist, maxClimb, minCount }.
 * RENDEMENT (26/10) = minerais / (sortie fixe + distance 3D + la moitié de la montée). Avant : distance −
 * 3 par minerai, qui préférait un minerai isolé à 10 blocs à une grappe de 4 à 30 — or une sortie coûte
 * ~40 blocs de trajet en fixe (mesuré) : 1,3 fer/min sur les petites grappes, 3,2 sur les grosses.
 * `maxClimb` : grappe écartée si son minerai le plus proche est plus de maxClimb au-dessus du bot.
 * Cible = minerai de la grappe le plus proche du bot.
 */
function rankMountainIron(ores, from, opts = {}) {
  if (!_valid(from)) return [];
  const maxDist = _fin(opts.maxDist) ? opts.maxDist : MOUNTAIN_MAX_DIST;
  const now = _fin(opts.now) ? opts.now : 0;
  const failed = new Set(mountainFailsPrune(opts.fails, now).map((f) => f.key));
  const out = [];
  for (const comp of mountainClusters(ores)) {
    if (comp.length < (opts.minCount || 1)) continue;
    const key = mountainKey(comp);
    if (failed.has(key)) continue;
    try { if (typeof opts.isClaimed === 'function' && opts.isClaimed(key)) continue; } catch (e) { /* non claimée */ }
    const sorted = comp.map((o) => Object.assign({}, o, { dist: Math.hypot(o.x - from.x, o.y - from.y, o.z - from.z) }))
      .sort((a, b) => a.dist - b.dist);
    const near = sorted[0];
    if (near.dist > maxDist) continue;
    if (_fin(opts.maxClimb) && near.y - from.y > opts.maxClimb) continue;
    const cost = (MOUNTAIN_SORTIE_OVERHEAD + near.dist + 0.5 * Math.max(0, near.y - from.y)) / comp.length;
    out.push({ cost, c: { key, x: near.x, y: near.y, z: near.z, count: comp.length, dist: Math.round(near.dist * 10) / 10,
      ores: sorted.map(({ dist, ...o }) => o) } });
  }
  return out.sort((a, b) => a.cost - b.cost).map((q) => q.c);
}

/** PUR — la première d'entre elles, ou null. */
function pickMountainIron(ores, from, opts = {}) { return rankMountainIron(ores, from, opts)[0] || null; }

/**
 * PUR — le fer de montagne est-il envisageable maintenant ?
 * sig = { objectiveOk, pickTier, hp, y, night, worn, inWater, underground, tod }
 * → { ok, why }. La NUIT, un bot à moins de 2 pièces ne fait pas de chantier de surface (règle de nuit) —
 * SAUF sous terre (26/10, `underground` : descendu dans la roche par la nuit au travail) : il y mine le fer
 * qu'il voit, à portée courte (MOUNTAIN_NIGHT_*), why 'night_underground'.
 */
function mountainGate(sig = {}) {
  const s = sig || {};
  if (!s.objectiveOk) return { ok: false, why: 'objective' };
  if (!(_fin(s.pickTier) && s.pickTier >= 2)) return { ok: false, why: 'no_pick' };   // pioche pierre+ (toolGuard)
  if (_fin(s.hp) && s.hp < MOUNTAIN_MIN_HP) return { ok: false, why: 'low_hp' };
  if (!_fin(s.y) || s.y < MOUNTAIN_BOT_MIN_Y) return { ok: false, why: 'underground' };
  if (s.inWater) return { ok: false, why: 'water' };
  if (s.night && !(_fin(s.worn) && s.worn >= 2)) {
    return s.underground === true ? { ok: true, why: 'night_underground' } : { ok: false, why: 'night' };
  }
  if (_fin(s.tod) && s.tod >= MOUNTAIN_LAST_START && s.tod < MOUNTAIN_NIGHT_END && !(_fin(s.worn) && s.worn >= 2)) return { ok: false, why: 'dusk' };
  return { ok: true, why: 'ok' };
}

/**
 * PUR — s'arrêter maintenant et aller fondre ? sig = { need (fer qui manque à l'équipement), have (brut + lingots + four), raw, tod, worn, night }
 * `left` (donneur) = fer encore à trouver pour le coéquipier (goals.helpIronLeft) : il remplace need/have. `need` ≤ 0 = pas de
 * compte à atteindre. `night` = chantier de nuit sous la roche. `more` = du minerai sous la main et une équipe qui en manque :
 * on continue après le compte (index.mountainExtraOk).
 */
function mountainStop(sig = {}) {
  const s = sig || {};
  if (!s.more && (_fin(s.left) ? s.left <= 0 : s.need > 0 && s.have >= s.need)) return 'enough';
  if (s.night || !_fin(s.tod) || (_fin(s.worn) && s.worn >= 2)) return null;
  const raw = Number(s.raw) || 0;
  const limit = raw >= PIECE_MIN_IRON ? MOUNTAIN_DUSK_TICK + 500 - SMELT_TICKS * Math.min(8, raw) : MOUNTAIN_DUSK_TICK;
  return s.tod >= limit && s.tod < MOUNTAIN_NIGHT_END ? 'dusk' : null;
}

// ─── LE DONNEUR REMONTE AU FER CONNU (23/12, secp1/NethBot2) ────────────────────────────────────
// 14 min de galerie pour 6 fers, de jour, alors que la carte connaissait des grappes à 30 blocs de la base (y 81 à 105).
// Rendement mesuré sur 19 parties : montagne 3,3 fers/min, grotte 1,8, galerie 0,2 (la même de y 16 à y -20, rien dessous).
const SURFACE_TRIP_REST_MS = 6 * 60 * 1000;   // revenu bredouille : la mine d'abord, on n'enchaîne pas les /home
const SURFACE_NEAR_BASE = 40;                 // déjà en surface et si près : le bot voit ce fer lui-même
const SURFACE_LAST_START = 9600;              // un chantier de 4 min doit finir avant le coucher (sauf pour un 4 pièces : la nuit ne l'arrête pas)
const SURFACE_MIN_ORES = 3;                   // 17 remontées lues (23/12) : 10 des 11 pour un seul minerai ne l'ont pas revu, les 6 pour 4 et plus oui

/**
 * PUR — du fond, vaut-il la peine de rentrer à la base pour le fer de montagne CONNU autour d'elle ?
 * sig = { ores (carte), base, pos, tod, hp, worn, pickTier, lastAt, now, fails, isClaimed } → la grappe, ou null.
 */
function surfaceIronTarget(sig = {}) {
  const s = sig || {};
  if (!_valid(s.base) || !_valid(s.pos) || !_fin(s.tod) || !_fin(s.now)) return null;
  if (s.tod >= SURFACE_LAST_START && s.tod < MOUNTAIN_NIGHT_END && !(s.worn >= 4)) return null;
  if (!(s.pickTier >= 2) || (_fin(s.hp) && s.hp < MOUNTAIN_MIN_HP)) return null;
  if (_fin(s.lastAt) && s.now - s.lastAt < SURFACE_TRIP_REST_MS) return null;
  if (s.pos.y >= MOUNTAIN_BOT_MIN_Y && Math.hypot(s.pos.x - s.base.x, s.pos.z - s.base.z) <= SURFACE_NEAR_BASE) return null;
  const near = (Array.isArray(s.ores) ? s.ores : []).filter((o) => o && !o.wet && Math.hypot(o.x - s.base.x, o.z - s.base.z) <= MOUNTAIN_MAX_DIST);
  return pickMountainIron(mountainOres(near), s.base, { now: s.now, fails: s.fails, isClaimed: s.isClaimed, minCount: SURFACE_MIN_ORES });
}

module.exports = {
  surfaceIronTarget, SURFACE_TRIP_REST_MS, SURFACE_LAST_START, SURFACE_MIN_ORES,
  mountainStop, MOUNTAIN_DUSK_TICK, MOUNTAIN_LAST_START,
  mountainOres, mountainClusters, mountainKey, mountainFailsPrune, mountainFailAdd, rankMountainIron, pickMountainIron, mountainGate,
  MOUNTAIN_MIN_Y, MOUNTAIN_SCAN_DIST, MOUNTAIN_SCAN_COUNT, MOUNTAIN_MAX_DIST, MOUNTAIN_BOT_MIN_Y, MOUNTAIN_MIN_HP,
  MOUNTAIN_FAIL_TTL_MS, MOUNTAIN_MAX_MS, IRON_NAMES, MOUNTAIN_SORTIE_OVERHEAD, MOUNTAIN_NIGHT_MAX_DIST, MOUNTAIN_NIGHT_MAX_CLIMB,
};
