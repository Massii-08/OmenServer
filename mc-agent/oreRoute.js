'use strict';
// SORTIR, COURIR, PUIS CREUSER (23/12). Vers un filon de montagne le bot perçait droit dans la roche depuis le fond du trou où
// il venait de miner : 13 trajets sur 57 à 0,45 bloc/s, 50 à 119 s, 18 des 31 min de trajet (6 parties). L'A* de la bibliothèque
// avance dès son premier calcul, vers la case la plus proche du but quel que soit son prix : un mur à casser.
// Un joueur ressort au plus court, court dehors, et n'ouvre que les derniers blocs.
// Ici : le trajet le plus court EN SECONDES, cherché par les deux bouts. Depuis le bot : à pied partout, et en ouvrant ou en se
// hissant près du départ seulement (ses trous sont à sens unique : il y est tombé de deux blocs). Depuis le minerai : ce qu'il
// faut ouvrir. Puis un but que le pathfinder suit, tenu de n'ouvrir et de ne poser que ce qui est prévu : sans cela, dès qu'il
// y avait de la roche, il perçait à côté (63 blocs pour 24, banc). Module PUR : le monde se lit par `cell(x, y, z)`.

const AIR = 0;                  // on y passe
const ROCK = 1;                 // on marche dessus, on peut l'ouvrir
const LEAF = 2;                 // feuilles, demi-bloc : on ne passe pas, on ne monte pas dessus, on peut l'ouvrir
const HARD = 3;                 // on marche dessus, on ne l'ouvre pas
const BAD = 4;                  // lave, danger, bloc inconnu : ni l'un ni l'autre
const WATER = 5;                // on nage à sa surface, on n'ouvre rien à côté
const OUT = { k: BAD, s: Infinity };
const SHUT = { k: LEAF, s: Infinity };   // fermée au calcul : ni sol, ni passage, ni bloc à ouvrir

// Secondes par pas, mesurées au banc sur le relief (foulée comprise).
const FLAT_S = 0.2;
const DIAG_S = 0.28;
const UP_S = 0.42;
const DOWN_S = 0.3;
const DIG_EXTRA_S = 0.35;       // se tourner, changer d'outil, avancer : en plus du temps de casse
const PILLAR_S = 0.9;           // sauter et poser un bloc sous ses pieds
const SINK_S = 0.15;            // tomber d'un bloc dans le trou qu'on ouvre sous soi
const SWIM_S = 0.6;
const MAX_DROP = 3;             // trois blocs : aucune blessure
const PILLAR_MAX = 12;
const REACH = 4.2;              // de l'œil au centre du bloc : 4,4 (index._mountainReach), moins l'arrivée à ± 0,2
const ROUTE_MAX_S = 90;
const MAX_CELLS = 16000;        // par bout
const SLACK = 1.1;              // à 10 % du plus court, on s'arrête de chercher
const BOX = { r: 12, down: 4, up: 32 };   // autour du départ, là où l'on peut ouvrir pour sortir
const COLS = 14;                // tronçons de côté autour du départ : au-delà, rien n'est chargé

const SNAG_MS = 5 * 60000;      // au-delà, le terrain a pu changer
const REFUSED_MS = 60000;       // un pas refusé par le pathfinder : souvent une bête dans le passage
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const DANGER = /^(lava|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column|cobweb|fire|soul_fire|powder_snow|sweet_berry_bush|cactus|magma_block|pointed_dripstone|campfire|soul_campfire|wither_rose|nether_portal|end_portal)$/;
const KEEP = /chest|furnace|smoker|crafting_table|barrel|shulker|spawner|_bed$|_door$|anvil|enchanting|brewing|beacon|sign$/;
const FALLS = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel)$|concrete_powder$/;

/** PUR — ce qu'un bloc est pour le trajet. `speed` = vitesse de la pioche en poche (pierre 4, fer 6). → { k, s: secondes pour l'ouvrir, fall } */
function kindOf(b, speed = 4) {
  if (!b || DANGER.test(b.name)) return OUT;
  if (b.name === 'water') return { k: WATER, s: Infinity };
  // La hauteur réelle : un tapis de mousse ou une couche de neige se traverse, une demi-dalle ou une barrière n'est ni sol ni passage.
  const top = b.boundingBox !== 'block' ? 0 : b.shapes ? b.shapes.reduce((m, q) => Math.max(m, q[4]), 0) : 1;
  if (top < 0.2) return { k: AIR, s: 0 };
  const pick = /pickaxe|incorrect_for/.test(b.material || '');
  const s = (b.hardness * 1.5) / (pick ? speed : 1) + DIG_EXTRA_S;
  if (!b.diggable || !(b.hardness >= 0) || b.hardness > 5 || KEEP.test(b.name)) return { k: HARD, s: Infinity };
  if (/leaves/.test(b.name) || top < 0.8 || top > 1) return { k: LEAF, s };
  return FALLS.test(b.name) ? { k: ROCK, s, fall: true } : { k: ROCK, s };
}

/** Tas binaire (priorité, case). */
class Heap {
  constructor() { this.c = []; this.v = []; }
  get size() { return this.c.length; }
  get min() { return this.c.length ? this.c[0] : 0; }
  push(c, v) {
    let i = this.c.length;
    this.c.push(c); this.v.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.c[p] <= c) break;
      this.c[i] = this.c[p]; this.v[i] = this.v[p]; i = p;
    }
    this.c[i] = c; this.v[i] = v;
  }
  pop() {
    const top = this.v[0];
    const c = this.c.pop(); const v = this.v.pop(); const n = this.c.length;
    if (n) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= n) break;
        if (k + 1 < n && this.c[k + 1] < this.c[k]) k++;
        if (this.c[k] >= c) break;
        this.c[i] = this.c[k]; this.v[i] = this.v[k]; i = k;
      }
      this.c[i] = c; this.v[i] = v;
    }
    return top;
  }
}

/** L'espace autour du départ, par sections de 16³ prises au besoin (les Map coûtaient dix fois plus). Une case = un entier. */
function space(cell, o) {
  const ox = ((Math.floor(o.x) >> 4) - COLS / 2) * 16; const oz = ((Math.floor(o.z) >> 4) - COLS / 2) * 16;
  const secs = new Array(COLS * COLS * 24);
  const kinds = [OUT]; const ids = new Map();
  const sec = (q) => secs[q >> 12] || (secs[q >> 12] = { k: new Uint16Array(4096), o: new Float32Array(4096), f: new Uint8Array(4096),
    c: [new Float32Array(4096), new Float32Array(4096)], p: [new Int32Array(4096), new Int32Array(4096)] });
  const key = (x, y, z) => {
    const a = x - ox; const b = z - oz; const h = y + 64;
    if (a < 0 || b < 0 || a >= COLS * 16 || b >= COLS * 16 || h < 0 || h >= 384) return -1;
    return ((((h >> 4) * COLS + (a >> 4)) * COLS + (b >> 4)) << 12) | ((h & 15) << 8) | ((a & 15) << 4) | (b & 15);
  };
  const un = (q) => {
    const s = q >> 12; const col = s % (COLS * COLS);
    return { x: ox + Math.floor(col / COLS) * 16 + ((q >> 4) & 15), y: Math.floor(s / (COLS * COLS)) * 16 + ((q >> 8) & 15) - 64, z: oz + (col % COLS) * 16 + (q & 15) };
  };
  const at = (x, y, z) => {
    const q = key(x, y, z);
    if (q < 0) return OUT;
    const s = sec(q); const i = q & 4095;
    if (!s.k[i]) {
      const v = cell(x, y, z); let id = ids.get(v);
      if (id === undefined) { id = kinds.push(v) - 1; ids.set(v, id); }
      s.k[i] = id;
    }
    return kinds[s.k[i]];
  };
  const wet = (x, y, z) => at(x, y, z).k >= BAD;
  /** Secondes pour ouvrir une case. Jamais un bloc intouchable, ni avec un liquide derrière (lave, noyade), ni sous du gravier. */
  const open = (x, y, z) => {
    const b = at(x, y, z);
    if (b.k === AIR) return 0;
    if (b.k !== ROCK && b.k !== LEAF) return Infinity;
    const q = key(x, y, z); const s = sec(q); const i = q & 4095;
    if (!s.o[i]) s.o[i] = at(x, y + 1, z).fall || wet(x, y + 1, z) || wet(x + 1, y, z) || wet(x - 1, y, z) || wet(x, y, z + 1) || wet(x, y, z - 1) ? Infinity : b.s;
    return s.o[i];
  };
  const floor = (x, y, z) => { const k = at(x, y - 1, z).k; return k === ROCK || k === HARD; };
  const free = (x, y, z) => at(x, y, z).k === AIR && at(x, y + 1, z).k === AIR;
  const stands = (x, y, z) => free(x, y, z) && floor(x, y, z);
  const swims = (x, y, z) => at(x, y, z).k === WATER && at(x, y + 1, z).k === AIR;
  return { key, un, sec, at, open, floor, free, stands, swims };
}

/** De l'œil (debout en x, y, z), le minerai est-il à portée et sans rien devant ? Seulement de l'air entre les deux. */
function seesOre(at, x, y, z, ore) {
  const ex = x + 0.5; const ey = y + 1.62; const ez = z + 0.5;
  const dx = ore.x + 0.5 - ex; const dy = ore.y + 0.5 - ey; const dz = ore.z + 0.5 - ez;
  const d = Math.hypot(dx, dy, dz);
  if (d > REACH) return false;
  const n = Math.ceil(d / 0.1);
  for (let i = 1; i < n; i++) {
    const a = Math.floor(ex + dx * i / n); const b = Math.floor(ey + dy * i / n); const c = Math.floor(ez + dz * i / n);
    if (a === ore.x && b === ore.y && c === ore.z) return true;
    if (at(a, b, c).k !== AIR) return false;
  }
  return true;
}

const octile = (dx, dz) => Math.abs(Math.abs(dx) - Math.abs(dz)) + Math.min(Math.abs(dx), Math.abs(dz)) * Math.SQRT2;

// Au moins ce que coûtent `dy` blocs de haut, en plus de la course à plat.
const lift = (dy) => (dy > 0 ? 0.22 * dy : -0.11 * dy);

/**
 * Les pas du bot depuis une case : à pied, à la nage, hissé sur des blocs posés ; et (`dig`) en ouvrant la roche. `go(x, y, z, secondes)`.
 * Sans sol dessous (eau profonde, ou `hung` : hissé sur un bloc pas encore posé), la bibliothèque ne prévoit pas de saut d'un
 * cran : il se hisse jusqu'au niveau.
 */
function ahead({ at, open, floor, free, stands, swims, noPut }, x, y, z, dig, hung, blocks, go) {
  const up2 = at(x, y + 2, z).k === AIR; const wet = at(x, y, z).k === WATER; const firm = !hung && floor(x, y, z);
  let ledge = false;                                                      // une marche trop haute pour sauter, juste à côté
  for (const [dx, dz] of DIRS) {
    const a = x + dx; const b = z + dz;
    const feet = at(a, y, b).k; const head = at(a, y + 1, b).k;
    if (head !== AIR) { ledge = ledge || (firm && stands(a, y + 2, b)); continue; }
    if (feet === WATER) go(a, y, b, SWIM_S);
    else if (feet === AIR) {
      for (let d = 0; d <= MAX_DROP; d++) {
        const under = at(a, y - d - 1, b).k;
        if (under === AIR) continue;
        if (under === ROCK || under === HARD) go(a, y - d, b, d ? DOWN_S + 0.08 * d : FLAT_S);
        else if (under === WATER) go(a, y - d - 1, b, DOWN_S + SWIM_S);
        break;
      }
    } else if ((feet === ROCK || feet === HARD) && up2 && at(a, y + 2, b).k === AIR) { if (firm) go(a, y + 1, b, UP_S); else ledge = true; }
  }
  for (const [dx, dz] of DIAGS) if (stands(x + dx, y, z + dz) && free(x + dx, y, z) && free(x, y, z + dz)) go(x + dx, y, z + dz, DIAG_S);
  if (wet) return;
  const roof = blocks || dig ? open(x, y + 2, z) : Infinity;
  if (blocks && (dig || (ledge && up2)) && !noPut(x, y, z)) go(x, y + 1, z, roof + PILLAR_S);
  if (!dig) return;
  if (floor(x, y - 1, z)) go(x, y - 1, z, SINK_S + open(x, y - 1, z));
  for (const [dx, dz] of DIRS) {
    const a = x + dx; const b = z + dz;
    const head = open(a, y + 1, b);
    if (head === Infinity) continue;
    const feet = open(a, y, b);
    if (floor(a, y, b)) go(a, y, b, FLAT_S + feet + head);
    if (firm && floor(a, y + 1, b)) go(a, y + 1, b, UP_S + roof + head + open(a, y + 2, b));
    if (floor(a, y - 1, b)) go(a, y - 1, b, DOWN_S + feet + head + open(a, y - 1, b));
  }
}

/** À rebours : les cases d'où l'on entre dans celle-ci, en l'ouvrant s'il le faut. `blocks` : 0 si l'on en repart d'un saut. */
function behind({ at, open, floor, free, stands, swims, noPut }, x, y, z, blocks, go) {
  const wet = swims(x, y, z);
  const into = wet ? SWIM_S - FLAT_S : open(x, y, z) + open(x, y + 1, z);
  if (into === Infinity) return;
  const clear = wet || free(x, y, z);
  for (const [dx, dz] of DIRS) {
    const a = x + dx; const d = z + dz;
    for (let dy = -1; dy <= 1; dy++) {                                   // on vient de plus bas, du même niveau, de plus haut
      const b = y + dy;
      const w = swims(a, b, d);
      if (!floor(a, b, d) && (!w || dy < 0) || !w && open(a, b, d) + open(a, b + 1, d) === Infinity) continue;
      go(a, b, d, into + (dy < 0 ? open(a, b + 2, d) + UP_S : dy > 0 ? open(x, y + 2, z) + DOWN_S : FLAT_S));
    }
    if (clear) for (let dy = 2; dy <= MAX_DROP && at(x, y + dy, z).k === AIR; dy++) if (at(x, y + dy + 1, z).k === AIR && stands(a, y + dy, d)) go(a, y + dy, d, into + DOWN_S + 0.08 * dy);
  }
  if (wet) return;
  if (clear) for (const [dx, dz] of DIAGS) if (stands(x + dx, y, z + dz) && free(x + dx, y, z) && free(x, y, z + dz)) go(x + dx, y, z + dz, DIAG_S);
  // Un puits : il ouvre sous ses pieds, un bloc par niveau.
  if (at(x, y, z).k === ROCK && open(x, y + 2, z) < Infinity) go(x, y + 1, z, SINK_S + open(x, y, z));
  // Hissé sur des blocs posés, depuis le premier sol dessous.
  let up = 0;
  for (let n = 1; blocks && n <= blocks && n <= PILLAR_MAX; n++) {
    up += PILLAR_S + open(x, y - n + 2, z);
    if (up === Infinity || open(x, y - n, z) === Infinity || noPut(x, y - n, z)) break;
    if (floor(x, y - n, z)) { go(x, y - n, z, up); break; }
  }
}

/**
 * La recherche. Générateur : rend la main toutes les 32 cases, mise en place de l'arrivée comprise (cf. sliced ; quinze minerais : 40 à
 * 90 ms d'un seul bloc avant le 24/12). → { g, path: cases du bot au minerai, cells } ou null.
 * Chaque bout s'étend dans l'ordre du total estimé (ce qui est fait + la course à plat qui reste) ; fini dès que rien ne peut faire mieux.
 * Plusieurs minerais : `late` = les secondes de retard dont chacun part (ironWorth.js), `maxS` les compte ; → `ore`, celui du bout.
 */
function* searchRoute(cell, from, ore, o = {}) {
  const ores = Array.isArray(ore) ? ore : [ore]; const box = o.box || BOX;
  const g = space(cell, from); const { key, un, sec, at, open, floor, stands, swims } = g;
  g.noPut = o.noPut || (() => false);
  const maxCells = o.maxCells || MAX_CELLS; const blocks = o.blocks || 0;
  const x0 = Math.floor(from.x); const z0 = Math.floor(from.z);
  const y0 = Math.floor(from.y + 0.01) + (at(x0, Math.floor(from.y + 0.01), z0).k === ROCK ? 1 : 0);   // demi-bloc, terre labourée
  const heaps = [new Heap(), new Heap()]; const count = [0, 0];
  let best = -1; let bestS = o.maxS || ROUTE_MAX_S;
  // Hissé jusqu'ici depuis `a`, puis un saut d'un cran vers `b` : la bibliothèque ne sait pas le prévoir.
  const pillar = (a, x, y, z) => { if (a < 0) return false; const p = un(a); return p.x === x && p.z === z && p.y < y; };
  const jump = (b, x, y, z) => { if (b < 0) return false; const p = un(b); return p.y > y && (p.x !== x || p.z !== z); };
  const joins = (s, i, x, y, z) => !(pillar(s.p[0][i], x, y, z) && jump(s.p[1][i], x, y, z));
  // f : bits 1 et 2 = coût connu depuis le bot, depuis le minerai ; 4 et 8 = définitif.
  const left = (x, y, z) => {                                             // au moins ce qui reste jusqu'au plus proche des minerais
    let m = Infinity;
    for (const q of ores) m = Math.min(m, (q.late || 0) + FLAT_S * octile(x - q.x, z - q.z) + lift(Math.sign(q.y - y) * Math.max(0, Math.abs(q.y - y) - 6)));
    return m;
  };
  const add = (w, x, y, z, c, prev) => {
    const est = c + (w ? FLAT_S * octile(x - x0, z - z0) + lift(y - y0) : left(x, y, z));
    if (!(est < bestS)) return;
    const q = key(x, y, z);
    if (q < 0) return;
    const s = sec(q); const i = q & 4095;
    if ((s.f[i] & (1 << w)) && s.c[w][i] <= c) return;
    s.f[i] |= 1 << w; s.c[w][i] = c; s.p[w][i] = prev;
    if (s.f[i] & (2 >> w)) { const t = c + s.c[1 - w][i]; if (t < bestS && joins(s, i, x, y, z)) { bestS = t; best = q; } }
    heaps[w].push(est, q);
  };
  // Le départ. Au bord d'un bloc, la case des pieds est vide dessous : on part de celle où l'on retombe, ou d'une voisine.
  if (stands(x0, y0, z0)) add(0, x0, y0, z0, 0, -1);
  for (let d = 0; !heaps[0].size && d <= MAX_DROP; d++) {
    if (stands(x0, y0 - d, z0)) add(0, x0, y0 - d, z0, 0.1 * d, -1);
    else if (swims(x0, y0 + d, z0)) add(0, x0, y0 + d, z0, SWIM_S * d, -1);
  }
  for (const dy of [0, -1, 1]) if (!heaps[0].size) for (const [dx, dz] of DIRS.concat(DIAGS)) if (stands(x0 + dx, y0 + dy, z0 + dz)) add(0, x0 + dx, y0 + dy, z0 + dz, FLAT_S, -1);
  if (!heaps[0].size) return null;
  // L'arrivée : contre le minerai (GoalNear 2), ou d'où on le frappe sans rien ouvrir.
  const atOre = (q, x, y, z) => ((x - q.x) ** 2 + (y - q.y) ** 2 + (z - q.z) ** 2 <= 4 ? floor(x, y, z) && open(x, y, z) + open(x, y + 1, z) < Infinity
    : stands(x, y, z) && seesOre(at, x, y, z, q));
  for (const q of ores) for (let dx = -4; dx <= 4; dx++) for (let dy = -6; dy <= 4; dy++) {
    for (let dz = -4; dz <= 4; dz++) {
      const x = q.x + dx; const y = q.y + dy; const z = q.z + dz;
      if (atOre(q, x, y, z)) add(1, x, y, z, q.late || 0, -1);
    }
    yield 0;
  }
  for (let n = 1; ; n++) {
    if (n % 32 === 0) yield n;
    const bot = heaps[0].size > 0 && count[0] < maxCells; const vein = heaps[1].size > 0 && count[1] < maxCells;
    if (!bot && !vein) break;
    if (best >= 0 && Math.max(heaps[0].min, heaps[1].min) * SLACK >= bestS) break;
    const w = bot && (!vein || count[0] <= count[1]) ? 0 : 1;
    const q = heaps[w].pop(); const s = sec(q); const i = q & 4095;
    if (s.f[i] & (4 << w)) continue;
    s.f[i] |= 4 << w; count[w]++;
    const { x, y, z } = un(q); const c = s.c[w][i];
    if ((s.f[i] & (8 >> w)) && joins(s, i, x, y, z)) continue;           // l'autre bout est passé : au-delà, c'est lui le plus court
    const go = (a, b, d, t) => add(w, a, b, d, c + t, q);
    if (w) behind(g, x, y, z, jump(s.p[1][i], x, y, z) ? 0 : blocks, go);
    else ahead(g, x, y, z, Math.abs(x - x0) <= box.r && Math.abs(z - z0) <= box.r && y >= y0 - box.down && y <= y0 + box.up,
      pillar(s.p[0][i], x, y, z), blocks, go);
  }
  if (best < 0) return null;
  const path = [];
  for (let q = best; q >= 0; q = sec(q).p[0][q & 4095]) path.push(un(q));
  path.reverse();
  for (let q = sec(best).p[1][best & 4095]; q >= 0; q = sec(q).p[1][q & 4095]) {
    const b = un(q); let a = path[path.length - 1];
    while (a.x === b.x && a.z === b.z && a.y < b.y - 1) path.push(a = { x: a.x, y: a.y + 1, z: a.z });   // hissé de plusieurs blocs : un par un
    path.push(b);
  }
  const end = path[path.length - 1];
  const hit = ores.filter((q) => atOre(q, end.x, end.y, end.z)).sort((a, b) => (a.late || 0) - (b.late || 0))[0];
  return { g, path, cells: count[0] + count[1], ore: hit };
}

const name = (x, y, z) => x + ',' + y + ',' + z;

/** Le long d'un trajet : secondes jusqu'au bout depuis chaque case, blocs à ouvrir, cases où poser. */
function measure({ at, open }, path) {
  const rest = new Array(path.length).fill(0);
  const dug = new Set(); const put = new Set();
  for (let i = path.length - 2; i >= 0; i--) {
    const a = path[i]; const b = path[i + 1]; const dy = b.y - a.y;
    const cells = [];
    let s;
    if (a.x !== b.x || a.z !== b.z) {
      cells.push([b.x, b.y, b.z], [b.x, b.y + 1, b.z]);
      if (dy > 0) cells.push([a.x, a.y + 2, a.z]);
      if (dy < 0) cells.push([b.x, a.y + 1, b.z]);
      s = dy > 0 ? UP_S : dy < 0 ? DOWN_S - 0.08 * dy : a.x !== b.x && a.z !== b.z ? DIAG_S : FLAT_S;
      if (at(b.x, b.y, b.z).k === WATER) s += SWIM_S - FLAT_S;
    } else if (dy > 0) { s = PILLAR_S; put.add(name(a.x, a.y, a.z)); cells.push([b.x, b.y + 1, b.z]); } else { s = SINK_S; cells.push([b.x, b.y, b.z]); }
    for (const [x, y, z] of cells) {
      const k = at(x, y, z).k === WATER ? 0 : open(x, y, z);
      if (k > 0) dug.add(name(x, y, z));
      s += k;
    }
    rest[i] = rest[i + 1] + s;
  }
  return { rest, dug, put, opens: dug.size, places: put.size };
}

/** Dérouler un générateur par tranches de `sliceMs`, en rendant la main entre deux. `spent` : reçoit { own, worst }, le temps pris par nos tranches et la pire (ms). */
async function sliced(gen, { sliceMs = 8, now = Date.now, pause = () => new Promise((r) => setImmediate(r)), spent = null } = {}) {
  for (;;) {
    const t = now();
    let r;
    do { r = gen.next(); } while (!r.done && now() - t < sliceMs);
    if (spent) { const d = now() - t; spent.own = (spent.own || 0) + d; spent.worst = Math.max(spent.worst || 0, d); }
    if (r.done) return r.value;
    await pause();
  }
}

/**
 * Le trajet le plus court vers un minerai, en secondes : { path, rest: secondes qui restent depuis chaque case, dug, put: cases à
 * ouvrir et où poser, opens, places, cells } ou null (rien sous 90 s). `o.blocks` : blocs à poser en poche ; `o.noPut(x, y, z)` :
 * le serveur refuse de poser là.
 */
async function routeToOre(cell, from, ore, o = {}) {
  const r = await sliced(searchRoute(cell, from, ore, o), o);
  return r && Object.assign({ path: r.path, cells: r.cells, ore: r.ore }, measure(r.g, r.path));
}

/** Les pas du trajet que le pathfinder ne sait pas faire : `next(case)` → celles où il irait depuis elle. → [[case, suivante]…], par tranches. */
function refusedSteps(path, next, o) {
  return sliced((function* () {
    const bad = [];
    for (let i = 0; i + 1 < path.length; i++) {
      const b = path[i + 1];
      if (!next(path[i]).some((n) => n.x === b.x && n.y === b.y && n.z === b.z)) bad.push([path[i], b]);
      yield i;
    }
    return bad;
  })(), o);
}

/**
 * OÙ LES TRAJETS SE SONT ARRÊTÉS (23/12, carteD5/NethBot3 : le même, 17 s, relancé sept fois). `note` après un échec, `refuse` pour un pas
 * que le pathfinder ne sait pas faire ; `past` : le monde où sont fermés ces pas, et l'endroit qui en a arrêté deux pour la même
 * raison ; `noPut` : là où ne pas se hisser. Le trajet suivant passe ailleurs, ou part de la case d'à côté.
 */
function routeSnags() {
  let seen = [];                                                          // h : cases fermées en hauteur ; 0 = on y passe, on n'y pose pas
  const closed = (now) => { seen = seen.filter((s) => now < s.until); return seen.filter((s) => s.n >= 2); };
  return {
    note(p, why, now) {
      const q = { x: Math.floor(p.x), y: Math.floor(p.y + 0.2), z: Math.floor(p.z) };   // debout sur un coffre : 0,875
      const s = seen.find((v) => v.why === why && now < v.until && Math.max(Math.abs(v.x - q.x), Math.abs(v.y - q.y), Math.abs(v.z - q.z)) <= 1);
      if (s) { s.n++; s.until = now + SNAG_MS; } else seen.push(Object.assign(q, { why, h: 2, n: 1, until: now + SNAG_MS }));
    },
    refuse(a, b, now) {
      const up = a.x === b.x && a.z === b.z ? b.y - a.y : 0;              // hissé : c'est la pose qui est refusée ; sous ses pieds : ce bloc seulement
      seen.push({ x: b.x, y: up > 0 ? a.y : b.y, z: b.z, h: up > 0 ? 0 : up < 0 ? 1 : 2, n: 2, until: now + REFUSED_MS });
    },
    past(cell, now) {
      const shut = new Set(); for (const s of closed(now)) for (let i = 0; i < s.h; i++) shut.add(name(s.x, s.y + i, s.z));
      return shut.size ? (x, y, z) => (shut.has(name(x, y, z)) ? SHUT : cell(x, y, z)) : cell;
    },
    noPut(also, now) {
      const no = new Set(); for (const s of closed(now)) if (!s.h) no.add(name(s.x, s.y, s.z));
      return (x, y, z) => (no.size > 0 && no.has(name(x, y, z))) || (!!also && also(x, y, z));
    },
  };
}

const STEP_COST = 8;            // ce que vaut une seconde du trajet pour l'A* (son pas vaut 1, soit 0,2 s) : il colle au chemin sans tout explorer
const OFF_S = 1;                // une case à côté du chemin

/**
 * But du pathfinder qui SUIT un trajet connu. Avec un simple but lointain, le chemin provisoire vise la case la plus proche à
 * vol d'oiseau (la paroi du trou) ; ici ce qui reste se compte le long du trajet, en secondes.
 */
function routeGoal(Goal, { path, rest }) {
  const end = path[path.length - 1];
  const goal = new Goal();
  goal.heuristic = (n) => {
    let best = Infinity;
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const h = rest[i] + OFF_S * (Math.max(Math.abs(n.x - p.x), Math.abs(n.z - p.z)) + Math.abs(n.y - p.y));
      if (h < best) best = h;
    }
    return best * STEP_COST;
  };
  goal.isEnd = (n) => n.x === end.x && n.y === end.y && n.z === end.z;
  goal.x = end.x; goal.y = end.y; goal.z = end.z;
  return goal;
}

/** Réglages qui tiennent le pathfinder au trajet : il court où il veut, n'ouvre et ne pose que là où c'est prévu (l'herbe s'ôte où l'on pose). `moves` : ceux du moment, dont il garde les interdits. */
function routeMoves({ dug, put }, moves) {
  const only = (...sets) => (b) => (b && b.position && !sets.some((q) => q.has(name(b.position.x, b.position.y, b.position.z))) ? 100 : 0);
  return {
    exclusionAreasBreak: ((moves && moves.exclusionAreasBreak) || []).concat(only(dug, put)),
    exclusionAreasPlace: ((moves && moves.exclusionAreasPlace) || []).concat(only(put)),
  };
}

module.exports = { kindOf, routeToOre, routeGoal, routeMoves, routeSnags, refusedSteps, sliced, AIR, ROCK, LEAF, HARD, BAD, WATER };
