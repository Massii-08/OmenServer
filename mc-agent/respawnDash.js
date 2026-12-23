'use strict';
// ─── RÉAPPARU CONTRE UN MONSTRE : COURIR D'ABORD, RÉFLÉCHIR APRÈS (23/12) ────────────────────────
// carteC12/NethBot2, 12,53 à 13,75 : HUIT morts en 70 s au même endroit, à 20 PV et avec UN zombie à 0,7-2,1 blocs. Il ne
// s'éloignait jamais de plus de 3 blocs : le butin, l'abri, la garde du spawn, la fuite, le repas et le duel se disputaient
// ses jambes. Un joueur tourne le dos au monstre et sprinte (5,6 blocs/s contre 2,3) : hors d'atteinte en une seconde.
// Ici, la DÉCISION (pure) : quand partir, vers quelle case, quand s'arrêter. La direction est un vrai chemin de cases (ni mur,
// ni trou, ni eau), choisi d'après l'avance qu'il laisse sur chaque monstre, et suivi avec les touches (dashSteer). Câblage :
// index.js, respawnDashTick et dashSteerTick.

const NEAR = 12;                    // un hostile EN VUE plus près que ça : on part (le rayon de la garde du spawn : elle creuserait un abri à la place)
const TOUCH = 3;                    // collé : même sans le voir (coin, porte)
const FAR = 24;                     // semé : plus personne en vue à cette distance, on s'arrête avant le bout de la jambe
const CALM = 12;                    // fini quand plus aucun hostile n'est en vue à cette distance…
const MIN_RUN = 20;                 // …et qu'on a mis au moins ça depuis le point de réapparition
const CAMP_RUN = 48;                // deux morts récentes ici : plus loin (= respawnEscape.CAMP_ESCAPE_MIN_DIST)
const MAX_MS = 20000;
const LEG = 34;                     // coût d'une jambe, en cases de plat
const LEG_LEFT = 6;                 // toujours suivi à l'approche du bout : la jambe suivante, sans s'arrêter
const STUCK_MS = 900;               // moins de 1,2 bloc en 0,9 s : calé
const STUCK_MOVE = 1.2;
const GAP_CAP = 18;                 // au-delà, plus d'avance ne vaut plus rien : le terrain départage
const GAP_MIN = 3;                  // en dessous, ce n'est pas une fuite
const REACH = 1.6;                  // portée d'un coup de zombie, demi-largeurs comprises
const TOO_CLOSE = 0.8;              // il serait sur nous
const CONTESTED = 5;                // passer à portée d'un coup : seulement s'il n'y a pas mieux
const SHOT = 16;
const LOOK_CELLS = 9;               // visée sur le chemin
const HALF = 0.32;                  // demi-largeur du joueur, un cheveu de marge
const JUMP_GAP = 0.9;               // trois ticks de montée à 0,28 bloc par tick
const OFF_PATH = 2.5;

const KIND = { UNKNOWN: 0, OPEN: 1, FLOOR: 2, WALL: 3, WATER: 4, LAVA: 5 };
const { UNKNOWN, OPEN, FLOOR, WALL, WATER, LAVA } = KIND;

// Blocs faits par le monstre pendant que le bot en court un (vitesses vanilla : zombie 2,3 blocs/s, araignée 4, bébé 5,2).
const PACE = { zombie: 0.42, husk: 0.42, zombie_villager: 0.42, drowned: 0.42, skeleton: 0.5, stray: 0.5, bogged: 0.5, parched: 0.5,
  creeper: 0.5, witch: 0.5, spider: 0.72, cave_spider: 0.72, pillager: 0.75, vindicator: 0.75 };
/** PUR — allure d'un monstre, en blocs par bloc couru. */
function paceOf({ name, baby = false } = {}) { return baby ? 0.95 : PACE[name] || 0.6; }

const okPos = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const gapTo = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** PUR — le monstre qui oblige à partir (le plus proche), ou null. `threats` = [{x,y,z,seen,…}]. */
function dashDanger({ self, threats = [] } = {}) {
  if (!okPos(self)) return null;
  let best = null; let bestD = Infinity;
  for (const t of threats) {
    const d = okPos(t) ? gapTo(self, t) : Infinity;
    if (d > (t.seen ? NEAR : TOUCH) || d >= bestD) continue;
    best = t; bestD = d;
  }
  return best;
}

// ── Le terrain, lu une seule fois par case ───────────────────────────────────────────────────────
const RX = 40; const RY = 24;                                  // demi-largeur et demi-hauteur explorées
const NX = RX * 2 + 1; const NY = RY * 2 + 1;
const _kinds = new Uint8Array(NX * NX * NY);
const _cost = new Float32Array(NX * NX * NY);
const CARD = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Le tireur `from` (pieds) voit-il un corps debout dans la case `c` ? Pas d'un demi-bloc sur les cases pleines. */
function clearLine(kindAt, from, c) {
  const a = { x: from.x, y: from.y + 1.6, z: from.z }; const b = { x: c.x + 0.5, y: c.y + 1.2, z: c.z + 0.5 };
  const n = Math.ceil(gapTo(a, b) * 2);
  for (let i = 1; i < n; i++) {
    const k = kindAt(Math.floor(a.x + (b.x - a.x) * i / n), Math.floor(a.y + (b.y - a.y) * i / n), Math.floor(a.z + (b.z - a.z) * i / n));
    if (k === FLOOR || k === WALL) return false;
  }
  return true;
}

/**
 * PUR — vers où courir ? Le chemin de cases praticables (marche d'un bloc, chute de 3 au plus) qui laisse le plus d'avance sur
 * tous les monstres, ou null : enfermé, terrain inconnu. `kindAt(x,y,z)` → KIND ; `threats` = [{x,y,z,pace,shooter}] ;
 * `from` = point de réapparition (on n'y revient pas) ; `avoid` = cases où l'on a calé.
 * → { x, y, z, cost, gap, path:[{x,y,z}] }
 */
function dashRoute({ kindAt, self, threats = [], from = null, avoid = [] } = {}) {
  if (typeof kindAt !== 'function' || !okPos(self)) return null;
  const sx = Math.floor(self.x); const sy = Math.floor(self.y + 0.01); const sz = Math.floor(self.z);
  const foes = threats.filter(okPos);
  _kinds.fill(255);
  _cost.fill(Infinity);
  const idx = (x, y, z) => ((x - sx + RX) * NX + (z - sz + RX)) * NY + (y - sy + RY);
  const inside = (x, y, z) => Math.abs(x - sx) <= RX && Math.abs(z - sz) <= RX && Math.abs(y - sy) <= RY;
  const kind = (x, y, z) => {
    if (!inside(x, y, z)) return UNKNOWN;
    const i = idx(x, y, z);
    if (_kinds[i] === 255) _kinds[i] = kindAt(x, y, z);
    return _kinds[i];
  };
  const body = (x, y, z) => kind(x, y, z) === OPEN && kind(x, y + 1, z) === OPEN;
  const burns = (x, y, z) => CARD.some(([dx, dz]) => kind(x + dx, y, z + dz) === LAVA || kind(x + dx, y - 1, z + dz) === LAVA);
  const startBurns = burns(sx, sy, sz);
  /** Où l'on se retrouve en faisant un pas : altitude et surcoût, ou null. */
  const land = (c, x, z) => {
    if (!body(x, c.y, z)) {
      return kind(x, c.y, z) === FLOOR && body(x, c.y + 1, z) && kind(c.x, c.y + 2, c.z) === OPEN ? { y: c.y + 1, add: 1.2 } : null;
    }
    for (let y = c.y; y >= c.y - 3; y--) {
      const k = kind(x, y - 1, z);
      if (k === FLOOR) return { y, add: (c.y - y) * 0.2 };
      if (k !== OPEN) return null;
    }
    return null;
  };
  // Avance sur le plus dangereux à l'instant où l'on atteint la case ; le point de départ repousse aussi.
  const lead = (x, y, z, cost) => foes.reduce((m, t) => Math.min(m, Math.hypot(x + 0.5 - t.x, y - t.y, z + 0.5 - t.z) - (t.pace || 0.6) * cost - REACH), Infinity);

  // `cost` = le temps mis (en cases) ; `w` = ce temps, plus ce que coûte de passer à portée d'un coup.
  const buckets = [[{ x: sx, y: sy, z: sz, cost: 0, w: 0, prev: null }]];
  _cost[idx(sx, sy, sz)] = 0;
  const reached = [];
  const push = (c, x, y, z, step) => {
    const cost = c.cost + step;
    let w = c.w + step;
    if (cost > LEG || !inside(x, y, z) || _cost[idx(x, y, z)] <= w) return;
    if (!startBurns && burns(x, y, z)) return;
    if (avoid.some((a) => Math.abs(a.x - x) <= 1 && Math.abs(a.z - z) <= 1 && Math.abs(a.y - y) <= 2)) return;
    for (const t of foes) {                                    // vers lui : jamais dans ses bras, à regret à portée de coup
      const d = Math.hypot(x + 0.5 - t.x, y - t.y, z + 0.5 - t.z);
      const left = d - (t.pace || 0.6) * cost;
      if (left >= REACH || d >= Math.hypot(c.x + 0.5 - t.x, c.y - t.y, c.z + 0.5 - t.z)) continue;
      if (left < TOO_CLOSE) return;
      w += CONTESTED;
    }
    if (_cost[idx(x, y, z)] <= w + 1e-4) return;
    _cost[idx(x, y, z)] = w;
    const b = Math.round(w * 5);
    (buckets[b] = buckets[b] || []).push({ x, y, z, cost, w, prev: c });
  };
  for (let b = 0; b < buckets.length; b++) {
    for (const c of buckets[b] || []) {
      if (_cost[idx(c.x, c.y, c.z)] < c.w - 1e-4) continue;     // déjà atteinte par mieux
      reached.push(c);
      for (const [dx, dz] of CARD) {
        const n = land(c, c.x + dx, c.z + dz);
        if (n) push(c, c.x + dx, n.y, c.z + dz, 1 + n.add);
      }
      for (const [dx, dz] of DIAG) {
        const x = c.x + dx; const z = c.z + dz;
        if (body(x, c.y, z) && kind(x, c.y - 1, z) === FLOOR && body(c.x + dx, c.y, c.z) && body(c.x, c.y, c.z + dz)) push(c, x, c.y, z, 1.41);
      }
    }
  }
  const home = okPos(from) ? from : null;
  const score = (c) => {
    let gap = lead(c.x, c.y, c.z, c.cost);
    if (home) gap = Math.min(gap, Math.hypot(c.x + 0.5 - home.x, c.z + 0.5 - home.z) - REACH);
    // Le terrain continue au-delà (coupé par la borne, pas par un mur) : pas un cul-de-sac. Et pas au fond d'une grotte.
    const open = c.cost >= LEG - 1.5 || CARD.some(([dx, dz]) => kind(c.x + dx, c.y, c.z + dz) === UNKNOWN);
    return { gap, pts: Math.min(gap, GAP_CAP) + (open ? 5 : 0) - 0.08 * c.w - 0.3 * Math.max(0, sy - c.y) };
  };
  const list = reached.filter((c) => c.cost >= 4).map((c) => Object.assign(score(c), { c })).filter((o) => o.gap >= GAP_MIN)
    .sort((a, b) => b.pts - a.pts);
  if (!list.length) return null;
  // À éloignement voisin, la case qu'aucun ne voit : un tireur n'y tire plus, un marcheur y perd sa trace en trois secondes.
  const spots = [];
  for (const o of list) {
    if (o.pts < list[0].pts - 6 || spots.length >= 24) break;
    if (!spots.some((s) => Math.abs(s.c.x - o.c.x) + Math.abs(s.c.z - o.c.z) < 4)) spots.push(o);
  }
  const unseen = (o, ts) => !ts.some((t) => gapTo(t, o.c) <= RX && clearLine(kind, t, o.c));
  const shooters = foes.filter((t) => t.shooter);
  const best = (foes.length && spots.find((o) => unseen(o, foes)))
    || (shooters.length && spots.find((o) => !shooters.some((t) => gapTo(t, o.c) <= SHOT + 1 && clearLine(kind, t, o.c)))) || list[0];
  const path = [];
  for (let c = best.c; c && c.prev; c = c.prev) path.push({ x: c.x, y: c.y, z: c.z });
  path.reverse();
  return { x: best.c.x, y: best.c.y, z: best.c.z, cost: Math.round(best.c.cost * 10) / 10, gap: Math.round(Math.min(best.gap, 99) * 10) / 10, path };
}

/** Un calcul à blanc : le moteur JS compile le chemin chaud avant le jour où chaque dixième compte. */
function warm() {
  dashRoute({ kindAt: (x, y, z) => (y < 70 + ((x * 7 + z * 13) % 11 === 0 ? 1 : 0) ? FLOOR : OPEN), self: { x: 0.5, y: 70, z: 0.5 }, threats: [{ x: 1.5, y: 70, z: 0.5, pace: 0.42 }] });
}

/** PUR — la ligne droite de `self` au centre de la case `c` reste-t-elle sur du plat, corps libre et sol sous les pieds ? */
function walkLine(kindAt, self, c) {
  const dx = c.x + 0.5 - self.x; const dz = c.z + 0.5 - self.z;
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) * 4));
  for (let i = 1; i <= n; i++) {
    const x = self.x + dx * i / n; const z = self.z + dz * i / n;
    if (kindAt(Math.floor(x), c.y - 1, Math.floor(z)) !== FLOOR) return false;
    for (const ox of [-HALF, HALF]) {
      for (const oz of [-HALF, HALF]) {
        const cx = Math.floor(x + ox); const cz = Math.floor(z + oz);
        if (kindAt(cx, c.y, cz) !== OPEN || kindAt(cx, c.y + 1, cz) !== OPEN) return false;
      }
    }
  }
  return true;
}

/**
 * PUR — un tick de course sur `path` (les cases de dashRoute), `i` = la prochaine. On vise la plus lointaine qu'une ligne droite
 * atteint, et une marche se saute juste avant de la toucher. Pas de pathfinder ici : il refait son calcul à chaque colonne de
 * terrain reçue, et une réapparition les reçoit toutes. → { i, yaw, forward, jump, off } ; off = trop loin du chemin.
 */
function dashSteer({ path, i = 0, self, kindAt, onGround = true, blocked = false } = {}) {
  const y = Math.floor(self.y + 0.01);
  const away = (c) => Math.hypot(c.x + 0.5 - self.x, c.z + 0.5 - self.z);
  let at = i; let near = Infinity;
  for (let j = i; j < path.length && j <= i + LOOK_CELLS; j++) {
    const d = away(path[j]) + Math.max(0, Math.abs(path[j].y - self.y) - 1.3);
    if (d < near - 1e-6) { near = d; at = j; }
  }
  if (away(path[at]) <= 0.5 && Math.abs(path[at].y - self.y) < 1 && at + 1 < path.length) at++;
  let aim = at;
  for (let j = Math.min(path.length - 1, at + LOOK_CELLS); j > at; j--) {
    if (path[j].y === y && walkLine(kindAt, self, path[j])) { aim = j; break; }
  }
  const c = path[aim];
  const dx = c.x + 0.5 - self.x; const dz = c.z + 0.5 - self.z;
  const face = Math.max(Math.abs(dx), Math.abs(dz)) - 0.8;      // d'ici à la marche, demi-largeurs ôtées
  return { i: at, yaw: Math.atan2(-dx, -dz), forward: Math.hypot(dx, dz) > 0.15, jump: !!onGround && (blocked || (c.y > y && face <= JUMP_GAP)), off: near > OFF_PATH };
}

/**
 * PUR — un pas de course : 'run' | 'leg' (nouvelle jambe à choisir) | 'stuck' | 'calm' | 'timeout'.
 * `dash` = { t0, from, dest, mark, markAt, minRun } ; `seenDist` = hostile EN VUE le plus proche, ou null.
 */
function dashNext({ now, dash, self, seenDist = null } = {}) {
  const run = Math.hypot(self.x - dash.from.x, self.z - dash.from.z);
  const left = dash.dest ? Math.hypot(self.x - dash.dest.x - 0.5, self.z - dash.dest.z - 0.5) : Infinity;
  if (run >= dash.minRun && (seenDist == null || seenDist > FAR || (seenDist > CALM && left <= LEG_LEFT))) return 'calm';
  if (now - dash.t0 >= MAX_MS) return 'timeout';
  if (!dash.dest) return 'leg';
  if (now - dash.markAt >= STUCK_MS && Math.hypot(self.x - dash.mark.x, self.y - dash.mark.y, self.z - dash.mark.z) < STUCK_MOVE) return 'stuck';
  return left <= LEG_LEFT ? 'leg' : 'run';
}

/** PUR — un monstre s'est-il mis entre le bot et sa case (moins de 5 blocs devant, 2 de côté) ? */
function dashBarred({ dash, self, threats = [] } = {}) {
  if (!dash || !dash.dest) return false;
  const dx = dash.dest.x + 0.5 - self.x; const dz = dash.dest.z + 0.5 - self.z;
  const n = Math.hypot(dx, dz) || 1;
  return threats.some((t) => {
    if (Math.abs(t.y - self.y) > 3) return false;
    const tx = t.x - self.x; const tz = t.z - self.z;
    const ahead = (tx * dx + tz * dz) / n;
    return ahead > 0.5 && ahead <= 5 && Math.abs(tx * dz - tz * dx) / n <= 2;
  });
}

const HOT = /lava|fire|magma/;
const WET = /^(water|seagrass|tall_seagrass|kelp|kelp_plant|bubble_column|lily_pad)$/;
const NO_STEP = /fence|_wall$|gate|door|pane|bars|chain|cactus|berry_bush|wither_rose|cobweb|powder_snow|dripstone|bamboo|ladder/;
/** Nature d'un état de bloc, d'après son nom et sa boîte. */
function kindOf(b) {
  if (!b) return UNKNOWN;
  if (HOT.test(b.name)) return LAVA;
  if (WET.test(b.name)) return WATER;
  if (NO_STEP.test(b.name)) return WALL;
  return b.boundingBox === 'block' ? FLOOR : OPEN;
}

/** Lecteur rapide du monde : `bot.blockAt` construit un objet par lecture, ici un numéro d'état et une table. */
function worldKinds(bot) {
  const table = bot._mcaBlockKinds = bot._mcaBlockKinds || new Map();
  const at = { x: 0, y: 0, z: 0 };
  let cx = null; let cz = null; let col = null;
  return (x, y, z) => {
    if (col === null || x >> 4 !== cx || z >> 4 !== cz) { cx = x >> 4; cz = z >> 4; col = bot.world.getColumn(cx, cz) || undefined; }
    if (!col) return UNKNOWN;
    at.x = x & 15; at.y = y; at.z = z & 15;
    const id = col.getBlockStateId(at);
    let k = table.get(id);
    if (k === undefined) { k = kindOf(bot.registry.blocksByStateId[id]); table.set(id, k); }
    return k;
  };
}

module.exports = { KIND, NEAR, TOUCH, FAR, CALM, STUCK_MS, MIN_RUN, CAMP_RUN, MAX_MS, LEG, paceOf, dashDanger, dashRoute, dashSteer, dashNext, dashBarred, clearLine,
  warm, worldKinds, kindOf };
