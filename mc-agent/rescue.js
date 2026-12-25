'use strict';
// ─── SECOURIR UN ÉQUIPIER COINCÉ (23/12, rdvp1 33-45 min) ───────────────────────────────────────
// NethBot3 : 0,99 PV, 16 de faim, poche vide, muré à y 45. NethBot1 l'attend 40 s à la base (il ne peut pas venir),
// marche 2 min, bute à 8 blocs, puis reprend quatre fois son propre casque : dans un trou d'une case, les deux joueurs
// touchent l'objet et c'est toujours le même qui le ramasse. Et il n'apportait rien à manger.
// PUR : décisions et géométrie. Câblage : index.js.
const { REGEN_FOOD } = require('./reflexes');

const HURT_HP = 6;                    // = rendezvous.receiverGate : en dessous, il ne bouge plus
const HEAL_TO = 10;
// Dehors, de nuit (carte3/NethBot3, 11,88 : 5,1 PV, nourri à 20 dans un trou couvert, ressorti sitôt passé 6 PV ; sept secondes plus
// tard, deux squelettes, 8,5 → 2,3 PV, un deuxième sauvetage). Un joueur reste dans son trou : le ventre plein, quinze secondes suffisent.
const OUT_HURT_HP = 10;
const OUT_HEAL_TO = 14;               // = deathLoot.RETRY_HP : de quoi retourner aussi à son butin
const DEATH_MS = 3 * 60000;
const DEATH_RADIUS = 32;
const SEE_RADIUS = 32;                // plus loin, je ne vois pas ce qui attend là-bas

/** Pourquoi ne puis-je pas venir à un rendez-vous ? 'hurt' | 'sealed' | null. Publié dans le battement. */
function pinnedWhy({ hp, sheltered = false } = {}) {
  if (typeof hp === 'number' && hp > 0 && hp < HURT_HP) return 'hurt';
  return sheltered ? 'sealed' : null;
}

const TRIP_HP = 8;                    // en armure complète, 8 PV en valent une vingtaine sans rien
const BASE_HP = 6;                    // … et 6 suffisent quand le trajet passe par /home et le rendez-vous
const MAX_RESTS = 2;                  // refus « je me soigne » d'affilée

/** PV qu'il faut pour partir livrer. */
function tripHp({ worn = 0, base = false } = {}) {
  if (!(worn >= 4)) return HEAL_TO;
  return base ? BASE_HP : TRIP_HP;
}

/**
 * Un donneur blessé part-il ? (escp1/NethBot2 : plastron en poche, 8,35 PV, faim 4, rien à manger : 22 attentes, dix minutes.)
 * `base` = le trajet peut passer par /home et le rendez-vous ; `rests` = refus de suite. Une vie qui ne remontera pas ne
 * s'attend pas. → 'any' (tout trajet) | 'base' (par la base seulement) | 'rest'.
 */
function donorTrip({ hp, worn = 0, food = 0, points = 0, base = false, rests = 0 } = {}) {
  if (hp >= tripHp({ worn })) return 'any';
  const heals = food > REGEN_FOOD || points > 0;
  if (base && (hp >= tripHp({ worn, base }) || !heals)) return 'base';
  if (rests >= MAX_RESTS) return base ? 'base' : 'any';
  return 'rest';
}

/** Points de nourriture qu'un donneur peut laisser : tout s'il est repu, sinon ce qui dépasse sa réserve. */
function rescueFoodPoints({ points = 0, food = 0, hurt = false } = {}) {
  return Math.max(0, points - (food > REGEN_FOOD ? 0 : hurt ? 6 : 12));   // il est blessé : je ne garde qu'un repas
}

/** Jusqu'où se soigner ? `out` = dehors, de nuit. */
function healTo(out) { return out ? OUT_HEAL_TO : HEAL_TO; }

/**
 * Blessé avec de quoi guérir (nourriture ou régénération en cours) : on guérit AVANT de reprendre. `was` = déjà commencé : jusqu'à 10 PV.
 * `out` = dehors, de nuit : dès 10 PV, et jusqu'à 14.
 */
function healFirst({ hp, food, points, restUntil = 0, now = 0, was = false, out = false } = {}) {
  const hurt = typeof hp === 'number' && hp > 0 && (hp <= (out ? OUT_HURT_HP : HURT_HP) || (was && hp < healTo(out)));
  return hurt && now >= restUntil && (points > 0 || food > REGEN_FOOD);
}

const FILL_MAX = 4;                   // galerie : la marche d'où l'on vient et le front. Au-delà, un trou coûte moins de blocs
const HOME_FOE_DIST = 16;
/**
 * Se mettre à l'abri d'un coup avant de manger (23/12) → 'closed' (il l'est déjà) | 'fill' (boucher la galerie) | 'pit' (un trou
 * sous ses pieds et un toit) | 'none' (dans l'eau, ou devant un donneur : pas un bloc entre lui et moi) | 'home' (/home safe d'abord :
 * une grotte ouverte et du monde autour ; carteE2/NethBot1, 2,75 : 4 PV, cinq monstres, neuf ouvertures, dix secondes de blocs pour rien).
 */
function healCover({ open = 9, under = false, covered = false, wet = false, still = false, blocks = 0, foe = null, home = false } = {}) {
  if (wet || still) return 'none';
  if (!(open > 0)) return 'closed';
  if (home && under && open > FILL_MAX && typeof foe === 'number' && foe <= HOME_FOE_DIST) return 'home';
  return under || (covered && open <= FILL_MAX && blocks >= open) ? 'fill' : 'pit';
}

/**
 * Livrer là où je viens de mourir ? (NethBot1 : 43,5 / 44,4 / 45,1 min, même endroit, même groupe.) `death` = { x, y, z, at } ;
 * `seen` = monstres vus à ≤ 24 blocs de ce lieu, ou null si je suis trop loin pour voir. → raison | null.
 */
function deadlySpot({ death, mate, now, hp, seen = null } = {}) {
  if (!death || !mate || !(now - death.at < DEATH_MS)) return null;
  if (Math.hypot(mate.x - death.x, mate.z - death.z) > DEATH_RADIUS) return null;
  if (seen === null) return now - death.at < DEATH_MS / 2 ? 'unseen' : null;
  if (seen >= 2 || (seen === 1 && !(hp >= 16))) return 'mobs';
  return null;
}

const FLUID = /water|lava|seagrass|kelp|bubble/;
const solid = (b) => !!b && b.boundingBox === 'block';
const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) });
/** Bloc qu'on peut ouvrir sans noyer personne. */
function openable(blockAt, x, y, z) {
  const b = blockAt(x, y, z);
  if (!b || FLUID.test(b.name) || b.name === 'bedrock' || b.name === 'obsidian') return false;
  return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].every(([a, c, d]) => { const n = blockAt(x + a, y + c, z + d); return !n || !FLUID.test(n.name); });
}

/** La paroi entre deux joueurs proches : blocs pleins sur la ligne yeux → poitrine. [] = rien ; null = à ne pas ouvrir. */
function wallCells(blockAt, from, to, max = 4) {
  const a = { x: from.x, y: from.y + 1.6, z: from.z }; const b = { x: to.x, y: to.y + 1, z: to.z };
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.2) || 1;
  const out = []; const seen = new Set();
  for (let i = 0; i <= n; i++) {
    const c = cellOf({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n, z: a.z + (b.z - a.z) * i / n });
    const k = c.x + ',' + c.y + ',' + c.z;
    if (seen.has(k)) continue;
    seen.add(k);
    if (!solid(blockAt(c.x, c.y, c.z))) continue;
    if (!openable(blockAt, c.x, c.y, c.z)) return null;
    out.push(c);
  }
  return out.length <= max ? out : null;
}

/** De quoi reculer de 3 blocs après le jet : la galerie la moins longue à creuser, à l'opposé du receveur. → blocs | null. */
function roomCells(blockAt, from, away, len = 3) {
  const s = cellOf(from);
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const dig = []; let ok = true;
    for (let k = 1; k <= len && ok; k++) {
      const x = s.x + dx * k; const z = s.z + dz * k;
      if (k === 1 && Math.hypot(x + 0.5 - away.x, z + 0.5 - away.z) < 1) ok = false;
      if (!solid(blockAt(x, s.y - 1, z))) ok = false;
      for (const y of [s.y + 1, s.y]) {
        const b = blockAt(x, y, z);
        if (!b || FLUID.test(b.name)) ok = false;
        else if (solid(b)) { if (openable(blockAt, x, y, z)) dig.push({ x, y, z }); else ok = false; }
      }
    }
    if (ok && Math.hypot(s.x + dx * len + 0.5 - away.x, s.z + dz * len + 0.5 - away.z) >= 2.5 && (!best || dig.length < best.length)) best = dig;
  }
  return best;
}

module.exports = { donorTrip, tripHp, MAX_RESTS, pinnedWhy, rescueFoodPoints, healTo, healFirst, healCover, deadlySpot, wallCells, roomCells, HURT_HP, HEAL_TO, OUT_HURT_HP, DEATH_MS, DEATH_RADIUS, SEE_RADIUS };
