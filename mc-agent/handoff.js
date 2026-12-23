'use strict';
// REMISE EN MAIN PROPRE D'UNE PIÈCE D'ARMURE (24/10, livraison perdue au cartographe).
//
// Vécu (MapBot1, groupe 943e2c) : NethBot3 `gift_tpa` → `gift_delivered pieces:2` 500 ms plus tard →
// `/home work` 300 ms après — et MapBot1 est resté à 2/4 pendant 1 h 30 (même lot livré DEUX fois, les
// deux fois perdu). Trois défauts cumulés :
//   1. le donneur jetait à l'aveugle aussitôt arrivé (l'entité du receveur n'est souvent pas encore
//      connue du client 500 ms après un TP → pas de `lookAt`, la pièce part dans l'ancien regard) ;
//   2. il déclarait `gift_delivered` sur le seul fait d'avoir jeté — or un objet jeté n'est ramassable
//      qu'au bout de 40 ticks (2 s), et il était déjà reparti ;
//   3. le receveur ne savait pas qu'on le livrait : le cartographe repartait explorer, le mineur
//      reprenait son tunnel, et MapBot1 avait la poche PLEINE (`craft_fail_ctx … empty: 0`) — un
//      joueur à la poche pleine ne ramasse rien, l'objet reste par terre et despawn en 5 min.
// Comme deux joueurs : le receveur s'arrête et fait de la place, le donneur s'approche, regarde, jette,
// et ne repart qu'après avoir VU la pièce ramassée (event `playerCollect` du receveur, ou son heartbeat
// qui ne la liste plus manquante) — sinon il reprend ses objets et réessaie.
//
// PUR : aucune dépendance au bot. Le câblage (TP, jet, ramassage, verrou de but) vit dans index.js.

const HANDOFF_TOSS_MAX_DIST = 2;       // on ne jette qu'à ≤ 2 blocs du receveur
const HANDOFF_CONFIRM_MS = 9000;       // attente de la preuve de ramassage après le jet (il se ramasse au bout de 2 s)
const HANDOFF_RECEIVE_WAIT_MS = 30000; // le receveur attend au plus 30 s
const HANDOFF_PICKUP_RADIUS = 4;       // objets au sol qu'on prend pour un cadeau, par défaut
const HANDOFF_FETCH_RADIUS = 8;        // le receveur va chercher ce qu'on vient de lui lancer jusque-là
const HANDOFF_FETCH_MS = 6000;         // un objet pas atteint en 6 s : on le laisse
const HANDOFF_MAX_TRIES = 4;           // 1 jet + 3 nouveaux essais, HANDOFF_TOTAL_MS en tout
const HANDOFF_ENTITY_WAIT_MS = 3000;   // après le TP, l'entité du receveur met un instant à apparaître
const HANDOFF_APPROACH_MS = 8000;      // marche bornée jusqu'au receveur
const HANDOFF_POLL_MS = 500;
const HANDOFF_BEAT_CHECK_MS = 2000;    // présence relue au plus toutes les 2 s (verrou partagé)
const HANDOFF_DONOR_GONE_MS = 3000;    // donneur hors de vue depuis 3 s et rien au sol → fin d'attente

const GIFT_ITEM_RE = /_(helmet|chestplate|leggings|boots)$|^shield$/;

/** Le TP entrant est-il une LIVRAISON pour moi ? Vrai si `requester` tient la réservation `marmor:<me>`. */
function isGiftForMe({ claim, me, requester } = {}) {
  if (!claim || !requester || requester === me) return false;
  return claim.by === requester;
}

/** Cases à libérer pour recevoir `expected` objets (chacun prend une case : l'armure ne s'empile pas). */
function slotsToFree({ emptySlots, expected } = {}) {
  const want = Math.max(1, Math.floor(Number(expected) || 0));
  const free = Math.max(0, Math.floor(Number(emptySlots) || 0));
  return Math.max(0, want - free);
}

/** Ce qu'un équipier peut lancer en plus d'une armure : fer, outils, bois, vivres, lumière. */
const KIT_ITEM_RE = /_(pickaxe|sword|axe|planks|log)$|^(stick|shield|iron_ingot|raw_iron|coal|charcoal|torch|crafting_table|bread|apple|carrot|baked_potato|(cooked_)?(beef|porkchop|mutton|chicken|rabbit|cod|salmon))$/;
function isKitItemName(name) { return name != null && (GIFT_ITEM_RE.test(String(name)) || KIT_ITEM_RE.test(String(name))); }

/** Objet au sol qui vaut le détour : pièce d'armure ou bouclier (nom inconnu → on le prend). */
function isGiftItemName(name) {
  if (name == null) return true;
  return GIFT_ITEM_RE.test(String(name));
}

/**
 * Objets au sol à ramasser : à ≤ `radius` blocs (3D), cadeaux seulement, le plus proche d'abord.
 * `items` = [{ id, name, x, y, z }] ; `also` = autres noms attendus (lingots d'un don entre mineurs).
 */
function pickupTargets({ self, items, radius = HANDOFF_PICKUP_RADIUS, also = [] } = {}) {
  if (!self || !Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    if (!it || !Number.isFinite(it.x) || !Number.isFinite(it.y) || !Number.isFinite(it.z)) continue;
    if (!isGiftItemName(it.name) && !also.includes(it.name)) continue;
    const d = Math.hypot(it.x - self.x, it.y - self.y, it.z - self.z);
    if (d <= radius) out.push(Object.assign({}, it, { dist: d }));
  }
  out.sort((a, b) => a.dist - b.dist);
  return out;
}

/** Peut-on jeter d'ici ? */
function tossReady(dist, maxDist = HANDOFF_TOSS_MAX_DIST) {
  return Number.isFinite(dist) && dist <= maxDist;
}

/**
 * Preuve de remise. `pieces` = noms jetés ; `collected` = nb de ces objets vus RAMASSÉS par le receveur
 * (event playerCollect) ; `receiver` = son entrée de présence (aplatie : `at`, `missing`) ; `tossAt` =
 * instant du jet ; `pocketBack` = nb de ces pièces revenues dans la poche du donneur.
 * → { proven, by, back }. Jamais de preuve tant qu'une pièce est revenue chez le donneur.
 */
function deliveryProof({ pieces, collected = 0, receiver = null, tossAt = 0, pocketBack = 0 } = {}) {
  const list = Array.isArray(pieces) ? pieces.filter(Boolean) : [];
  if (!list.length) return { proven: false, by: null, back: false };
  const back = Number(pocketBack) || 0;
  if (back >= list.length) return { proven: false, by: null, back: true };
  if (back > 0) return { proven: false, by: null, back: false };
  if ((Number(collected) || 0) >= list.length) return { proven: true, by: 'collected', back: false };
  if (receiver && Number(receiver.at) > Number(tossAt) && Array.isArray(receiver.missing)
    && list.every((p) => !receiver.missing.includes(p))) {
    return { proven: true, by: 'heartbeat', back: false };
  }
  return { proven: false, by: null, back: false };
}

const HANDOFF_RETREAT_DIST = 3;        // ramassage = ~1,5 bloc autour du joueur ; l'objet roule encore d'un bloc

/**
 * Où reculer après le jet ? (integ4 39.2 : NethBot1 a repris TROIS fois ses pièces, resté à 1 bloc : dans une galerie
 * coudée, reculer tout droit bute contre la paroi.) Parcours des cases praticables depuis `from` → la 1re à ≥ `min`
 * blocs de `away` ; à défaut la plus éloignée, si elle fait gagner au moins un bloc ; sinon null.
 * `walkable(x, y, z)` = un joueur tient debout dans cette case.
 */
function retreatCell({ from, away, walkable, min = HANDOFF_RETREAT_DIST, maxCells = 80 } = {}) {
  if (!from || !away || typeof walkable !== 'function') return null;
  const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  const dist = (c) => Math.hypot(c.x + 0.5 - away.x, c.y - away.y, c.z + 0.5 - away.z);
  const key = (c) => c.x + ',' + c.y + ',' + c.z;
  const seen = new Set([key(start)]);
  const queue = [start];
  let best = null;
  for (let i = 0; i < queue.length && i < maxCells; i++) {
    const c = queue[i];
    const d = dist(c);
    if (i > 0 && d >= min) return Object.assign({ dist: d }, c);
    if (i > 0 && (!best || d > best.dist)) best = Object.assign({ dist: d }, c);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, -1, 1]) {
        const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
        if (seen.has(key(n)) || !walkable(n.x, n.y, n.z)) continue;
        if (dist(n) < 1) continue;                     // jamais à travers le receveur
        seen.add(key(n));
        queue.push(n);
        break;
      }
    }
  }
  const now = Math.hypot(from.x - away.x, from.y - away.y, from.z - away.z);
  return best && best.dist >= now + 1 ? best : null;
}

// ─── LE LANCER (23/12, carteC7 40,1 à 40,5 : quatre lancers côte à côte, quatre fois repris par le donneur) ───
// Rejoué sur un vrai serveur : 1. `lookAt` n'envoie le regard qu'au tick suivant alors que le lancer part tout de suite →
// l'objet filait dans l'ANCIEN regard, donc dans la galerie de recul creusée à l'opposé du receveur ; 2. il retombe à
// 2-3 blocs et se ramasse à ~1,4 bloc en x ET en z : d'où l'on lance compte plus que le pas en arrière.
// Ici : où l'objet retombe, qui pourra le prendre, et donc d'où et vers où le lancer.
const HANDOFF_AIM_MS = 150;            // 3 ticks : le regard est parti avant le lancer
const HANDOFF_READY_MS = 5000;         // attente du receveur (il relit les réservations toutes les 2 s)
const HANDOFF_TOTAL_MS = 60000;        // une remise entière, au plus
const HANDOFF_GONE_DIST = 16;          // plus loin, il est parti (mort, /home) : on reprend ses affaires
const EYE = 1.62;
const TOSS_V = 0.3;                    // bloc/tick dans le regard, +0,1 vers le haut
const ITEM_R = 0.125;
const DANGER_CELL = /lava|fire|cactus/;
const WATER_CELL = /water|kelp|seagrass|bubble/;

/** Ce qu'un objet lancé rencontre dans ce bloc : 'solid' | 'water' | 'danger' (il brûle) | 'open'. Inconnu = plein. */
function tossCell(block) {
  if (!block) return 'solid';
  if (DANGER_CELL.test(block.name)) return 'danger';
  if (WATER_CELL.test(block.name)) return 'water';
  return block.boundingBox === 'block' ? 'solid' : 'open';
}

/** Un joueur debout en `feet` touche-t-il un objet posé en `item` ? (sa boîte + 1 bloc sur les côtés, 0,5 en haut et en bas) */
function inPickupReach(feet, item, margin = 0) {
  return Math.abs(item.x - feet.x) <= 1.425 + margin && Math.abs(item.z - feet.z) <= 1.425 + margin
    && item.y + 0.25 >= feet.y - 0.5 - margin && item.y <= feet.y + 2.3 + margin;
}

/**
 * Où sera l'objet lancé par un joueur debout en `from` qui regarde `aim`, quand il pourra être ramassé ? Physique du jeu,
 * tick par tick : au sec il s'arrête vite ; dans l'eau il garde son élan et file de plusieurs blocs (banc : 6 blocs).
 * `world(x, y, z)` = tossCell de la case ; `kick` = l'aléa vertical du jeu (±0,1). → { x, y, z, wet, danger }.
 */
function tossLanding({ from, aim, world, kick = 0 } = {}) {
  const d = { x: aim.x - from.x, y: aim.y - from.y - EYE, z: aim.z - from.z };
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const v = { x: TOSS_V * d.x / len, y: TOSS_V * d.y / len + 0.1 + kick, z: TOSS_V * d.z / len };
  const p = { x: from.x, y: from.y + EYE - 0.3, z: from.z };
  const end = (wet, danger) => ({ x: p.x, y: p.y, z: p.z, wet, danger });
  const hits = (x, y, z) => {
    for (const a of [-ITEM_R, ITEM_R]) for (const b of [0, 0.249]) for (const c of [-ITEM_R, ITEM_R]) {
      if (world(Math.floor(x + a), Math.floor(y + b), Math.floor(z + c)) === 'solid') return true;
    }
    return false;
  };
  for (let t = 0; t < 100; t++) {
    const cell = world(Math.floor(p.x), Math.floor(p.y + 0.1), Math.floor(p.z));
    if (cell === 'danger') return end(false, true);
    const wet = cell === 'water';
    if (wet && t >= 40) return end(true, false);
    if (wet) { v.x *= 0.99; v.z *= 0.99; if (v.y < 0.06) v.y += 5e-4; } else v.y -= 0.04;
    let ground = false;
    if (!hits(p.x, p.y + v.y, p.z)) p.y += v.y;
    else { if (v.y < 0) { ground = true; p.y = Math.floor(p.y + v.y + 1e-9) + 1; } v.y = 0; }
    if (!hits(p.x + v.x, p.y, p.z)) p.x += v.x; else v.x = 0;
    if (!hits(p.x, p.y, p.z + v.z)) p.z += v.z; else v.z = 0;
    const f = ground ? 0.588 : 0.98;
    v.x *= f; v.z *= f; v.y *= 0.98;
    if (ground) {
      if (world(Math.floor(p.x), Math.floor(p.y - 0.1), Math.floor(p.z)) === 'danger') return end(false, true);
      if (Math.hypot(v.x, v.z) < 0.005) return end(wet, false);
    }
  }
  return end(false, false);
}

/** Cases où l'on peut se tenir autour de `from`, avec le nombre de pas. `swim` = l'eau aussi. */
function stepsAround({ from, world, max, avoid = null, swim = false, cap = 70 }) {
  const ok = (x, y, z) => {
    const a = world(x, y, z); const under = world(x, y - 1, z);
    return (a === 'open' || (swim && a === 'water')) && world(x, y + 1, z) === 'open' && (under === 'solid' || (swim && (a === 'water' || under === 'water')));
  };
  const key = (c) => c.x + ',' + c.y + ',' + c.z;
  const s = { x: Math.floor(from.x), y: Math.floor(from.y + 0.01), z: Math.floor(from.z), steps: 0 };
  const seen = new Set([key(s)]);
  const out = [s];
  for (let i = 0; i < out.length && out.length < cap; i++) {
    const c = out[i];
    if (c.steps >= max) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, -1, 1]) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz, steps: c.steps + 1 };
      if (seen.has(key(n)) || !ok(n.x, n.y, n.z)) continue;
      if (dy === 1 && world(c.x, c.y + 2, c.z) !== 'open') continue;
      if (dy === -1 && world(n.x, n.y + 2, n.z) !== 'open') continue;
      if (avoid && Math.hypot(n.x + 0.5 - avoid.x, n.y - avoid.y, n.z + 0.5 - avoid.z) < 0.8) continue;   // jamais à travers l'autre
      seen.add(key(n));
      out.push(n);
      break;
    }
  }
  return out;
}

const feetOf = (c) => ({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 });
const TOSS_PITCHES = [null, 0, 0.35, -0.35, -0.7, -1];   // null = sa poitrine ; sinon l'angle, en radians
const TOSS_KICKS = [0, 0.06, -0.06];

/**
 * D'où et vers où lancer pour que l'objet soit À LUI : il retombe à sa portée (ou à quelques pas de lui), hors de la
 * mienne. À défaut, à ma portée mais avec la place de m'écarter dans les 2 s. Peu de pas, au sec, jamais dans la lave.
 * → { cell: case où aller (null = ici), aim: point à regarder, landing, retreat: à fuir aussitôt, steps, walk } | null.
 */
function giftTossPlan({ donor, receiver, world, skip = null, maxSteps = 5 } = {}) {
  if (!donor || !receiver || typeof world !== 'function') return null;
  const his = stepsAround({ from: receiver, world, max: 4, swim: true, cap: 45 });
  const walkFor = (l) => {
    if (inPickupReach(receiver, l, -0.1)) return 0;
    for (const c of his) if (c.steps && inPickupReach(feetOf(c), l, -0.15)) return c.steps;
    return Infinity;
  };
  let best = null;
  for (const c of stepsAround({ from: donor, world, max: maxSteps, avoid: receiver })) {
    if (best && c.steps >= best.score) break;                 // les cases viennent par nombre de pas : on ne fera pas mieux
    if (skip && skip.has(c.x + ',' + c.y + ',' + c.z)) continue;
    const feet = c.steps ? feetOf(c) : donor;
    const h = Math.hypot(receiver.x - feet.x, receiver.z - feet.z);
    if (h < 0.35 || h > 3.6 || receiver.y - feet.y > 1.6 || feet.y - receiver.y > 5) continue;
    const eye = feet.y + EYE;
    for (let i = 0; i < TOSS_PITCHES.length; i++) {
      const a = TOSS_PITCHES[i] === null ? Math.atan2(receiver.y + 1 - eye, h) : TOSS_PITCHES[i];
      const aim = { x: receiver.x, y: eye + Math.tan(a) * h, z: receiver.z };
      let walk = 0; let landing = null; let mine = false; let wet = false;
      for (const kick of TOSS_KICKS) {
        const l = tossLanding({ from: feet, aim, world, kick });
        walk = l.danger ? Infinity : Math.max(walk, walkFor(l));
        if (walk > 4) break;
        if (!landing) landing = l;
        wet = wet || l.wet;
        mine = mine || inPickupReach(feet, l, 0.1);
      }
      if (walk > 4) continue;
      let away = 0;
      if (mine) {
        const out = stepsAround({ from: feet, world, max: 4, avoid: landing, cap: 30 }).find((q) => q.steps && !inPickupReach(feetOf(q), landing, 0.3)
          && Math.hypot(q.x + 0.5 - receiver.x, q.z + 0.5 - receiver.z) > 1);
        if (!out) continue;
        away = out.steps;
      }
      const score = c.steps + walk * 0.8 + (mine ? 1.5 + away * 0.5 : 0) + (wet ? 2 : 0) + i * 0.05;
      if (!best || score < best.score) best = { cell: c.steps ? { x: c.x, y: c.y, z: c.z } : null, aim, landing, retreat: mine, steps: c.steps, walk, score };
    }
  }
  return best;
}

/** Plus rien en poche ni au sol, et lui n'a rien pris : la pièce est perdue. */
function lostAfter({ pieces, pocketBack = 0, onGround = 0 } = {}) {
  return Array.isArray(pieces) && pieces.length > 0 && !(pocketBack > 0) && !(onGround > 0);
}

/** Donneur : 'delivered' | 'wait' | 'retry' | 'give_up'. */
function handoffNext({ proof, elapsedMs, confirmMs = HANDOFF_CONFIRM_MS, tries = 1, maxTries = HANDOFF_MAX_TRIES } = {}) {
  if (proof && proof.proven) return 'delivered';
  const out = () => (tries < maxTries ? 'retry' : 'give_up');
  if (proof && proof.back) return out();            // tout est revenu chez moi : inutile d'attendre
  if ((Number(elapsedMs) || 0) < confirmMs) return 'wait';
  return out();
}

/**
 * Receveur : 'done' | 'collect' | 'wait' | 'donor_left' | 'timeout'.
 * `gotAll` = plus aucune pièce manquante ; `groundLeft` = objets-cadeaux au sol à portée ;
 * `donorSeen` = le donneur a été vu près de moi ; `donorGoneMs` = depuis quand il n'est plus là (0 = là).
 */
function receiverNext({ elapsedMs, waitMs = HANDOFF_RECEIVE_WAIT_MS, gotAll = false, groundLeft = 0,
  donorSeen = false, donorGoneMs = 0 } = {}) {
  if (gotAll && !groundLeft) return 'done';
  if ((Number(elapsedMs) || 0) >= waitMs) return 'timeout';
  if (groundLeft > 0) return 'collect';
  if (donorSeen && (Number(donorGoneMs) || 0) >= HANDOFF_DONOR_GONE_MS) return 'donor_left';
  return 'wait';
}

module.exports = {
  HANDOFF_TOSS_MAX_DIST, HANDOFF_CONFIRM_MS, HANDOFF_RECEIVE_WAIT_MS, HANDOFF_PICKUP_RADIUS,
  HANDOFF_MAX_TRIES, HANDOFF_ENTITY_WAIT_MS, HANDOFF_APPROACH_MS, HANDOFF_POLL_MS, HANDOFF_BEAT_CHECK_MS,
  HANDOFF_DONOR_GONE_MS, HANDOFF_RETREAT_DIST, retreatCell,
  HANDOFF_AIM_MS, HANDOFF_READY_MS, HANDOFF_TOTAL_MS, HANDOFF_GONE_DIST, HANDOFF_FETCH_RADIUS, HANDOFF_FETCH_MS, isKitItemName, tossCell, inPickupReach, tossLanding, giftTossPlan, lostAfter,
  isGiftForMe, slotsToFree, isGiftItemName, pickupTargets, tossReady, deliveryProof, handoffNext, receiverNext,
};
