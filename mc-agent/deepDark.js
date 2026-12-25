'use strict';
// DEEP DARK ET WARDEN (24/12). Douze morts en quatre parties : site7/NethBot3 (17,25 et 34,23 min), siteD15/NethBot2 (32,99), cinq sur site8, dont
// quatre en 48 s (34,69 → 35,41, trois du même bot), quatre sur site10 (18,57 → 34,15). Là où on a pu le mesurer, il était chargé 7 s (site7) et 34 s
// (siteD15) avant le premier coup, jamais vu : rien ne regardait au-delà de 10 blocs, ni derrière un mur. 500 PV, 45 au contact, un cri de 15 PV qui
// traverse murs, armure et bouclier à 15 blocs : un joueur ne se bat pas, il part.
// CE QU'ON ÉVITE (25/12) : le crieur, qui l'appelle, et le lieu où il vient de se montrer. Avant presque tous les premiers coups, le bot était passé à moins de
// 13 blocs d'un crieur dans les quatre minutes. Le biome deep dark n'interdit rien : sans crieur, aucun monstre n'y naît, et sur la carte habituelle 44 % des
// 544 diamants ramassés y sont, contre 12 % à moins de 16 blocs d'un crieur (carte n°3 : 22 % et 2 %).
// Ici, le savoir et les décisions ; index.js câble. Pour un autre module : `require('./deepDark').avoid(bot, pos)` → true si interdit.

const { stateTable, wantedCells } = require('./quickFind');

const SHRIEK_R = 16;          // le capteur entend à 8 blocs, le crieur entend le capteur à 8
const ZONE_R = 32;            // zone chaude, à plat ; et la distance à laquelle on part : le warden entend à 16 blocs, crie à 20
const ZONE_DY = 24;
const ZONE_HOT_MS = 4 * 60 * 1000;
const COLD_R = 16;            // ensuite, à plat et en hauteur. Éternelle à 48 blocs, une seule zone fermait 23 % du disque de 100 blocs autour de la base
const ZONE_MERGE = 16;        // plus près d'une zone connue : la même
const MAX_ZONES = 24;
const HOME_CLEAR = 24;
const ALERT_MS = 90 * 1000;   // un warden s'enfonce après 60 s sans rien percevoir : d'ici là, personne ne rejoint l'équipier qui le fuit
const DARKNESS_ID = 32;       // registre 1.21.4, qui commence à 0
const MAX_FACTS = 20000;
const RELOAD_MS = 2000;       // un tronçon absent est redemandé au plus toutes les deux secondes

const okPos = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// ─── Les signes ────────────────────────────────────────────────────────────────────────────────

const isWarden = (e) => !!e && e.name === 'warden' && e.isValid !== false;

/** Le warden chargé le plus proche, à toute distance et à travers les murs : { e, dist } ou null. */
function nearestWarden(entities, from) {
  let best = null;
  for (const e of Object.values(entities || {})) {
    if (!isWarden(e) || !okPos(e.position) || !okPos(from)) continue;
    const dist = dist3(e.position, from);
    if (!best || dist < best.dist) best = { e, dist };
  }
  return best;
}

/** Ce coup vient d'un warden (hurtLog.js) : le cri porte son nom même quand son auteur n'est pas chargé. */
const isBoom = (why, by) => why === 'sonic_boom' || by === 'warden';

/** mineflayer ne donne que le numéro d'un effet (`entityEffect`, `effect.id`), dans l'ordre du registre du jeu. */
function darknessId(registry) {
  const n = registry && registry.effectsByName;
  const d = n && (n.Darkness || n.darkness);
  return d && Number.isFinite(d.id) ? d.id : DARKNESS_ID;
}
const isDarkness = (registry, effect) => !!effect && Number(effect.id) === darknessId(registry);

/**
 * PUR — que faire d'un signe ? `by` : 'mob' | 'darkness' | 'hit'. 'home' = /home safe ; 'walk' = il est à la maison, seul un départ à pied éloigne ; 'stay' = trop
 * loin pour nous entendre ou nous toucher : un repli coûte 85 s en médiane, et le contrôle revient chaque seconde. Un coup ou l'obscurité (un crieur à moins de
 * 40 blocs) font toujours partir : la distance du warden chargé n'y change rien.
 */
function wardenAct({ by, dist = null, atHome = false } = {}) {
  if (by === 'mob' && dist > ZONE_R) return 'stay';
  if (atHome) return by === 'hit' || (dist !== null && dist <= HOME_CLEAR) ? 'walk' : 'stay';
  return 'home';
}

/** PUR — cet équipier fuit-il un warden en ce moment ? (`warden` = { at, x, y, z } dans son battement) */
const inAlert = (mate, now) => !!mate && !!mate.warden && Number.isFinite(mate.warden.at) && now - mate.warden.at < ALERT_MS;

/** PUR — l'heure du dernier signe connu autour de `p`, parmi des battements : 0 si personne n'en a vu là. */
function lastAlertNear(mates, p) {
  let at = 0;
  for (const m of mates || []) {
    const w = m && m.warden;
    if (!okPos(w) || !okPos(p) || !Number.isFinite(w.at) || Math.abs(w.y - p.y) > ZONE_DY || Math.hypot(w.x - p.x, w.z - p.z) > ZONE_R) continue;
    at = Math.max(at, w.at);
  }
  return at;
}

// ─── Le monde ──────────────────────────────────────────────────────────────────────────────────

let _world = { dim: null, seed: null, key: '' };
/** Clé du monde : dimension et graine hachée du serveur (paquet `login`). Un monde remis à zéro ne garde pas les zones de l'ancien. */
function worldOf(bot) {
  const dim = (bot && bot.game && bot.game.dimension) || 'overworld';
  const seed = (bot && (bot._mcaSeed || bot._worldKey)) || '';
  if (dim !== _world.dim || seed !== _world.seed) _world = { dim, seed, key: String(dim).replace(/^minecraft:/, '') + '@' + seed };
  return _world.key;
}

/** PUR — `p` est-il dans cette zone à l'heure `t` ? Chaude quatre minutes après le dernier signe, réduite ensuite : le crieur, lui, reste interdit. */
function inZone(z, p, t) {
  const dy = Math.abs(p.y - z.y), d2 = (p.x - z.x) ** 2 + (p.z - z.z) ** 2;
  if (dy > ZONE_DY || d2 > ZONE_R ** 2) return false;
  return t - z.at < ZONE_HOT_MS || (dy <= COLD_R && d2 <= COLD_R ** 2);
}

const isShrieker = (b) => b.name === 'sculk_shrieker';
const keyOf = (sx, sy, sz) => ((sx + 2097152) * 4194304 + (sz + 2097152)) * 32 + (sy + 8);

/**
 * Ce que ce bot sait du deep dark. Le terrain se lit par section de 16 blocs, une fois : un contrôle coûte ensuite moins d'une microseconde (le pathfinder en fait
 * des milliers). Ce qui a été lu reste su une fois le tronçon parti ; un autre monde vide tout, sauf les zones, qui portent le leur.
 */
function createDeepDark({ now = Date.now } = {}) {
  let zones = [];                    // { x, y, z, w, at } : `at` = heure du dernier signe, 0 = froide
  const facts = new Map();           // section → ses crieurs, ou l'heure à laquelle son tronçon manquait
  const around = new Map();          // section → { cries, done, at } : les crieurs des 27 sections d'autour
  let seen = null, over = false;     // le monde lu, et s'il a un deep dark

  function zoneAt(p, w) {
    if (!okPos(p)) return null;
    const t = now();
    for (const z of zones) if (z.w === w && inZone(z, p, t)) return z;
    return null;
  }

  /** Un signe ici, à l'heure `at`. Déjà connu, le plus récent gagne. → true : zone nouvelle ou réchauffée. */
  function note(p, w, at = now()) {
    if (!okPos(p) || typeof w !== 'string') return false;
    const q = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), w, at };
    const i = zones.findIndex((z) => z.w === w && Math.hypot(z.x - q.x, z.z - q.z) <= ZONE_MERGE && Math.abs(z.y - q.y) <= ZONE_MERGE);
    if (i >= 0 && at <= zones[i].at) return false;
    if (i >= 0) zones.splice(i, 1);
    zones.push(q);
    zones.sort((a, b) => a.at - b.at);
    // Trop de zones : celles d'un autre monde d'abord, puis la plus anciennement signalée.
    while (zones.length > MAX_ZONES) zones.splice(Math.max(0, zones.findIndex((z) => z.w !== w)), 1);
    return zones.includes(q);
  }

  /** Celles du mémo ou d'un équipier, avec leur heure ; sans elle (ancien mémo), froides. → les nouvelles et les réchauffées. */
  function addZones(list) {
    return (Array.isArray(list) ? list : []).filter((z) => z && note(z, z.w, Number.isFinite(z.at) ? z.at : 0));
  }

  const readable = (bot) => !!(bot.world && typeof bot.world.getColumn === 'function' && bot.registry && bot.registry.blocksByStateId && bot.game && Number.isFinite(bot.game.minY));

  /** Les crieurs de cette section, ou null si son tronçon n'est pas (encore) là. */
  function criesIn(bot, sx, sy, sz) {
    const k = keyOf(sx, sy, sz);
    const f = facts.get(k);
    if (Array.isArray(f)) return f;
    const t = now();
    if (f !== undefined && t - f < RELOAD_MS) return null;
    const col = bot.world.getColumn(sx, sz);
    const sections = col && col.sections;
    const sec = sections && sections[sy - (bot.game.minY >> 4)];
    const hits = sec && wantedCells(sec, stateTable(bot.registry, 'deep_dark:cries', isShrieker));
    const cries = [];
    if (hits) for (let i = 0; i < 4096; i++) if (hits[i]) cries.push({ x: sx * 16 + (i & 15), y: sy * 16 + (i >> 8), z: sz * 16 + ((i >> 4) & 15) });
    if (facts.size >= MAX_FACTS) { facts.clear(); around.clear(); }
    facts.set(k, sections ? cries : t);
    return sections ? cries : null;
  }

  function criesAround(bot, sx, sy, sz) {
    const k = keyOf(sx, sy, sz);
    const a = around.get(k);
    if (a && (a.done || now() - a.at < RELOAD_MS)) return a.cries;
    const r = { cries: [], done: true, at: now() };
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let l = -1; l <= 1; l++) {
      const c = criesIn(bot, sx + i, sy + j, sz + l);
      if (!c) r.done = false; else r.cries.push(...c);
    }
    around.set(k, r);
    return r.cries;
  }

  /** Le savoir du terrain est celui de ce monde-ci. false = pas de deep dark ici (Nether, End). */
  function sameWorld(w) {
    if (w !== seen) { facts.clear(); around.clear(); seen = w; over = !/nether|end@/.test(w); }
    return over;
  }

  /** Pourquoi ne pas y aller : 'zone' | 'shrieker', ou null. Terrain illisible ou tronçon absent : seules les zones comptent. */
  function why(bot, p) {
    if (!bot || !okPos(p)) return null;
    const w = worldOf(bot);
    if (zones.length && zoneAt(p, w)) return 'zone';
    if (!readable(bot) || !sameWorld(w)) return null;
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
    for (const c of criesAround(bot, x >> 4, y >> 4, z >> 4)) if ((c.x - x) ** 2 + (c.y - y) ** 2 + (c.z - z) ** 2 < SHRIEK_R ** 2) return 'shrieker';
    return null;
  }
  const avoid = (bot, p) => why(bot, p) !== null;

  /** Le crieur connu le plus proche : { x, y, z, dist } ou null. */
  function nearestShrieker(bot, p, r = 48) {
    if (!bot || !okPos(p) || !readable(bot) || !sameWorld(worldOf(bot))) return null;
    let best = null;
    const lo = (v) => Math.floor(v - r) >> 4, hi = (v) => Math.floor(v + r) >> 4;
    for (let sx = lo(p.x); sx <= hi(p.x); sx++) for (let sz = lo(p.z); sz <= hi(p.z); sz++) for (let sy = lo(p.y); sy <= hi(p.y); sy++) {
      for (const c of criesIn(bot, sx, sy, sz) || []) { const dist = dist3(c, p); if (dist <= r && (!best || dist < best.dist)) best = { x: c.x, y: c.y, z: c.z, dist }; }
    }
    return best;
  }

  /**
   * Où descendre de `from` à `toY` sans passer par un lieu interdit, avec `room` blocs de libres autour au fond pour la galerie : { x, z, dist } ou null (rien à
   * `maxR` blocs, ou tronçons absents). À cent blocs des bases de la carte habituelle, 22 à 39 % du niveau -54 est à moins de 16 blocs d'un crieur (25/12).
   */
  function nearestClear(bot, from, { toY = -54, minR = 0, maxR = 96, room = 8 } = {}) {
    if (!bot || !okPos(from) || !readable(bot)) return null;
    const x0 = Math.floor(from.x), z0 = Math.floor(from.z), top = Math.floor(from.y);
    const spots = [];
    for (let i = -Math.floor(maxR / 8); i <= maxR / 8; i++) for (let j = -Math.floor(maxR / 8); j <= maxR / 8; j++) {
      const dist = Math.hypot(i * 8, j * 8);
      if (dist >= minR && dist <= maxR) spots.push({ x: x0 + i * 8, z: z0 + j * 8, dist });
    }
    spots.sort((a, b) => a.dist - b.dist);
    const free = (x, y, z) => !avoid(bot, { x, y, z }) && criesIn(bot, x >> 4, Math.floor(y) >> 4, z >> 4) !== null;
    return spots.find(({ x, z }) => {
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (!free(x + i * room, toY, z + j * room)) return false;
      for (let y = toY + 4; y <= top; y += 4) if (!free(x, y, z)) return false;
      return true;
    }) || null;
  }

  /** Combien de blocs libres devant `from` dans la direction `d` ({ dx, dz }), jusqu'à `n` : le cap d'une galerie. */
  function clearRun(bot, from, d, n = 24) {
    if (!bot || !okPos(from) || !d) return 0;
    for (let i = 1; i <= n; i++) if (avoid(bot, { x: from.x + (d.dx || 0) * i, y: from.y, z: from.z + (d.dz || 0) * i })) return i - 1;
    return n;
  }

  return { zones: () => zones.map((z) => Object.assign({}, z)), note, addZones, zoneAt, why, avoid, nearestShrieker, nearestClear, clearRun };
}

const GUARD = Symbol.for('mca.deepDark.guard');
/** Le pathfinder demande `costAt(position)` pour chaque case : au-delà de 100 il n'y passe pas. Idempotent, suit les réglages temporaires. */
function installStepGuard(moves, costAt) {
  if (!moves || !Array.isArray(moves.exclusionAreasStep) || typeof costAt !== 'function') return false;
  if (moves[GUARD]) return true;
  moves[GUARD] = true;
  moves.exclusionAreasStep.push((b) => (b && b.position ? costAt(b.position) : 0));
  return true;
}

const shared = createDeepDark();    // un bot par programme : index.js et les autres modules lisent le même savoir

module.exports = {
  createDeepDark, shared, avoid: (bot, pos) => shared.avoid(bot, pos), installStepGuard,
  isWarden, nearestWarden, isBoom, darknessId, isDarkness, wardenAct, worldOf, inZone, inAlert, lastAlertNear, ZONE_R, ZONE_DY, ZONE_HOT_MS, MAX_ZONES, ALERT_MS,
};
