'use strict';
// SORTIR D'UNE ZONE CREUSE (23/12, escp1/NethBot2 : `food_trip_exit how:dig` 7 fois sur 7 en `all_blocked:no_floor`,
// mort de faim à 44,7 min en armure complète, plus de 60 pierres en poche, au milieu d'anciennes galeries).
const { test } = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const D = require('./digOut');
const { digOut, stairStep, DIRS } = D;
const { exitPendingShelter } = require('./shelter');
const { enclosed } = require('../footReach');

const FALL = new Set(['gravel', 'sand']);
const FLUID = new Set(['water', 'lava']);
const isOpen = (n) => n === 'air' || FLUID.has(n);

/** `base(x,y,z)` → nom du bloc. */
function makeWorld(base) {
  const over = new Map();
  const k = (x, y, z) => `${x},${y},${z}`;
  const name = (x, y, z) => (over.has(k(x, y, z)) ? over.get(k(x, y, z)) : base(x, y, z));
  const read = (x, y, z) => ({ name: name(x, y, z), boundingBox: isOpen(name(x, y, z)) ? 'empty' : 'block' });
  return { name, read, set: (x, y, z, n) => over.set(k(x, y, z), n) };
}

/** Faux bot à vraie physique : il retombe, le gravier tombe, chaque pose sort de la poche, chaque casse y entre. */
function makeBot(w, start, pocket) {
  const inv = Object.assign({}, pocket);
  const log = { dug: 0, placed: 0, wet: 0, buried: 0 };
  const cell = () => ({ x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) });
  const put = (c) => { bot.entity.position = new Vec3(c.x + 0.5, c.y, c.z + 0.5); };
  const land = () => { const c = cell(); while (isOpen(w.name(c.x, c.y - 1, c.z))) c.y--; put(c); };
  const fall = (x, y0, z) => {
    for (let y = y0; y < y0 + 30; y++) {
      if (!FALL.has(w.name(x, y, z)) || w.name(x, y - 1, z) !== 'air') continue;
      const n = w.name(x, y, z);
      let to = y - 1;
      while (w.name(x, to - 1, z) === 'air') to--;
      w.set(x, y, z, 'air'); w.set(x, to, z, n);
      const c = cell();
      if (c.x === x && c.z === z && (to === c.y || to === c.y + 1)) log.buried++;
    }
  };
  const bot = {
    entity: { position: new Vec3(start.x + 0.5, start.y, start.z + 0.5), yaw: 0 },
    heldItem: null,
    inventory: { items: () => Object.keys(inv).filter((n) => inv[n] > 0).map((n) => ({ name: n, count: inv[n] })) },
    blockAt: (p) => Object.assign({ position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) },
      w.read(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    async equip(it) { bot.heldItem = it; },
    async lookAt() {},
    setControlState(c, on) {
      if (c !== 'jump') return;
      const f = cell();
      if (!on) land(); else if (isOpen(w.name(f.x, f.y + 2, f.z))) put({ x: f.x, y: f.y + 1, z: f.z });
    },
    async placeBlock(ref, face) {
      const c = ref.position.plus(face), b = cell(), it = bot.heldItem;
      if (isOpen(w.name(ref.position.x, ref.position.y, ref.position.z))) throw new Error('pose sans appui');
      if (!isOpen(w.name(c.x, c.y, c.z))) throw new Error('case pleine');
      if (c.x === b.x && c.z === b.z && (c.y === b.y || c.y === b.y + 1)) throw new Error('pose dans le corps');
      if (!it || !(inv[it.name] > 0)) throw new Error('rien en main');
      inv[it.name]--; log.placed++;
      w.set(c.x, c.y, c.z, it.name);
      fall(c.x, c.y, c.z);
    },
    async dig(b) {
      const { x, y, z } = b.position, n = w.name(x, y, z);
      log.dug++;
      for (const [ox, oy, oz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) if (FLUID.has(w.name(x + ox, y + oy, z + oz))) log.wet++;
      w.set(x, y, z, 'air');
      const pick = Object.keys(inv).some((i) => /_pickaxe$/.test(i) && inv[i] > 0);
      const item = n === 'stone' ? (pick ? 'cobblestone' : null) : (n === 'sandstone' && !pick ? null : n);
      if (item) inv[item] = (inv[item] || 0) + 1;
      fall(x, y, z);
      land();
    },
  };
  /** Un pas légal seulement : une marche de 1 sous un plafond ouvert, ou à plat / vers le bas. */
  const move = (up) => (b, to) => {
    const c = cell(), open = (x, y, z) => isOpen(w.name(x, y, z));
    if (Math.abs(to.x - c.x) + Math.abs(to.z - c.z) > 1 || to.y - c.y !== (up ? 1 : Math.min(0, to.y - c.y))) return false;
    if (!open(to.x, to.y, to.z) || !open(to.x, to.y + 1, to.z) || (up && !open(c.x, c.y + 2, c.z)) || (!up && !open(to.x, c.y + 1, to.z))) return false;
    if (up && open(to.x, to.y - 1, to.z)) return false;
    put(to); land();
    return cell().y === to.y;
  };
  return { bot, log, inv, cell, opts: { stepUp: move(true), walkTo: move(false), sleep: async () => {}, startDir: 0 } };
}

const SURFACE = 60;
/** Monde creux en damier : des salles de `w`×`h`×`w` séparées par une paroi d'un bloc. */
const grid = (w, h) => (x, y, z) => (y >= SURFACE ? 'air' : (x % (w + 1) === 0 || y % (h + 1) === 0 || z % (w + 1) === 0 ? 'stone' : 'air'));

test('damier creux : aucune paroi au contact (l’ancien code rendait all_blocked:no_floor), le bot sort quand même', async () => {
  const w = makeWorld(grid(3, 3));
  const at = { x: 2, y: 41, z: 2 };
  for (const d of DIRS) assert.strictEqual(stairStep(w.read, at, d).why, 'no_floor');
  const t = makeBot(w, at, { iron_pickaxe: 1, cobblestone: 64 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(t.cell().y >= 58, `y ${t.cell().y}`);
  assert.ok(r.floors + r.pillars > 0, JSON.stringify(r));
});

test('grande salle, loin des parois : la colonne sous les pieds, puis l’escalier dès qu’un côté le permet', async () => {
  const w = makeWorld(grid(11, 4));
  const t = makeBot(w, { x: 6, y: 41, z: 6 }, { iron_pickaxe: 1, cobblestone: 64 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.pillars > 0, JSON.stringify(r));
  assert.ok(r.steps > r.floors, `l'escalier reprend la main : ${JSON.stringify(r)}`);
});

test('salle noyée au-dessus : aucune case mouillée ouverte, on passe par le côté', async () => {
  const g = grid(3, 3);
  const w = makeWorld((x, y, z) => (x >= 1 && x <= 3 && z >= 1 && z <= 3 && y >= 45 && y <= 47 ? 'water' : g(x, y, z)));
  const t = makeBot(w, { x: 2, y: 41, z: 2 }, { iron_pickaxe: 1, cobblestone: 64 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(t.log.wet, 0);
});

test('un seul bloc d’eau au-dessus de la tête : deux pas de côté et l’escalier', async () => {
  const w = makeWorld((x, y, z) => (x === 0 && y === 42 && z === 0 ? 'water' : (y >= SURFACE || (x === 0 && z === 0 && (y === 40 || y === 41)) ? 'air' : 'stone')));
  const t = makeBot(w, { x: 0, y: 40, z: 0 }, { iron_pickaxe: 1 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(t.log.wet, 0);
  assert.ok(r.walked >= 1, JSON.stringify(r));
});

test('nappe d’eau continue au-dessus : échec propre, rien d’ouvert', async () => {
  const w = makeWorld((x, y, z) => (y === 42 ? 'water' : (y >= SURFACE || (x === 0 && z === 0 && (y === 40 || y === 41)) ? 'air' : 'stone')));
  const t = makeBot(w, { x: 0, y: 40, z: 0 }, { iron_pickaxe: 1, cobblestone: 64 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'all_blocked:fluid');
  assert.strictEqual(t.log.wet, 0);
});

test('poche vide au milieu d’une salle : on va à la paroi et on y taille l’escalier', async () => {
  const w = makeWorld(grid(5, 4));
  const t = makeBot(w, { x: 3, y: 41, z: 3 }, { iron_pickaxe: 1 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.walked >= 1, JSON.stringify(r));
});

test('poche vide, escalier impossible : trois blocs pris à la paroi, puis la colonne', async () => {
  // Puits 1×1 ouvert sur le ciel, de l'eau derrière la paroi à partir de la hauteur de tête.
  const wet = (x, y, z) => y >= 56 && y < SURFACE && (Math.abs(x) + Math.abs(z) === 2);
  const w = makeWorld((x, y, z) => (y >= SURFACE || (x === 0 && z === 0 && y >= 55) ? 'air' : (wet(x, y, z) ? 'water' : 'stone')));
  const t = makeBot(w, { x: 0, y: 55, z: 0 }, { stone_pickaxe: 1 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(t.log.wet, 0);
  assert.strictEqual(r.pillars, 3);
  assert.ok(r.mined >= 1 && t.log.dug <= 3, JSON.stringify([r, t.log]));
});

test('gravier au-dessus du plafond : jamais ouvert sur sa tête', async () => {
  const w = makeWorld((x, y, z) => {
    if (y >= SURFACE) return 'air';
    if (x >= 1 && x <= 3 && z >= 1 && z <= 3 && y >= 41 && y <= 43) return 'air';
    return y >= 45 && y <= 48 && Math.abs(x - 2) <= 4 && Math.abs(z - 2) <= 4 ? 'gravel' : 'stone';
  });
  const t = makeBot(w, { x: 2, y: 41, z: 2 }, { iron_pickaxe: 1, cobblestone: 64 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(t.log.buried, 0);
});

test('poche de sable seulement : une marche posée sur du plein suffit', async () => {
  const w = makeWorld(grid(3, 3));
  const t = makeBot(w, { x: 2, y: 41, z: 2 }, { iron_pickaxe: 1, sand: 8 });
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('jeton annulé et temps écoulé : relus pendant la colonne aussi', async () => {
  const token = { cancelled: false };
  const t = makeBot(makeWorld(grid(11, 4)), { x: 6, y: 41, z: 6 }, { iron_pickaxe: 1, cobblestone: 64 });
  const place = t.bot.placeBlock;
  t.bot.placeBlock = async (a, b) => { await place(a, b); token.cancelled = true; };
  const r = await digOut(t.bot, t.opts, token);
  assert.strictEqual(r.reason, 'cancelled');
  assert.strictEqual(t.log.placed, 1);
  const t2 = makeBot(makeWorld(grid(11, 4)), { x: 6, y: 41, z: 6 }, { iron_pickaxe: 1, cobblestone: 64 });
  let clock = 0;
  const r2 = await digOut(t2.bot, Object.assign({ now: () => (clock += 3000), maxMs: 30000 }, t2.opts));
  assert.strictEqual(r2.reason, 'timeout');
});

test('la pose est refusée par le serveur : échec borné, pas de boucle', async () => {
  const t = makeBot(makeWorld(grid(11, 4)), { x: 6, y: 41, z: 6 }, { iron_pickaxe: 1, cobblestone: 64 });
  let tries = 0;
  t.bot.placeBlock = async () => { tries++; throw new Error('refus'); };
  const r = await digOut(t.bot, t.opts);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'all_blocked:no_progress');
  assert.ok(tries <= 24, `${tries} poses`);
});

// ─── SORTIR D'UN ABRI SANS OUTIL (carteC7/NethBot2, 40.09) ──────────────────────────────────────────
// Fosse de quatre dans le sable et le grès, deux parois percées par un équipier, ni pioche ni bloc : `out escaped:true`, le bot au fond.
const BEACH = 63;
const beach = (holes) => (x, y, z) => (y >= BEACH || holes.has(`${x},${y},${z}`) ? 'air' : (y >= 61 ? 'sand' : 'sandstone'));
const PIT4 = ['0,59,0', '0,60,0', '0,61,0', '0,62,0'];

async function leave(t, pending) {
  const ev = [];
  t.bot._mcaShelterPending = Object.assign({ mode: 'pit', depth: 4, dugIn: true, top: { x: 0, y: BEACH, z: 0 } }, pending);
  const r = await exitPendingShelter(t.bot, null, { emit: (e) => ev.push(e), sleep: async () => {}, pitStepUp: t.opts.stepUp, pitWalkTo: t.opts.walkTo });
  return { r, out: ev.find((e) => e.action === 'out') };
}

test('abri : fosse aux parois percées, mains nues → un escalier jusqu en haut, et « sorti » seulement là', async () => {
  const w = makeWorld(beach(new Set([...PIT4, '1,59,0', '1,60,0'])));
  w.set(0, 61, 0, 'sandstone');                             // le toit
  const t = makeBot(w, { x: 0, y: 59, z: 0 }, {});
  const { r, out } = await leave(t);
  assert.ok(t.cell().y >= BEACH - 1, `pieds à ${t.cell().y}, ${JSON.stringify(out)}`);
  assert.deepStrictEqual([r.ok, out.ok, out.escaped], [true, true, true]);
  assert.ok(t.log.dug <= 16, `${t.log.dug} coups`);
  assert.strictEqual(t.log.buried, 0);
});

test('abri : trois sables en poche → il monte dessus, comme avec de la terre', async () => {
  const w = makeWorld(beach(new Set(PIT4)));
  const t = makeBot(w, { x: 0, y: 59, z: 0 }, { sand: 4 });
  const { out } = await leave(t);
  assert.ok(t.cell().y >= BEACH - 1);
  assert.deepStrictEqual([out.escaped, t.log.dug], [true, 0]);
});

test('abri au pied d une colline : l escalier remonté à hauteur du bord, mais encore sous terre, continue jusqu à l air', async () => {
  const hill = (x, y, z) => (y >= BEACH + Math.max(0, Math.min(6, 2 * x)) ? 'air' : 'dirt');
  const w = makeWorld((x, y, z) => (PIT4.includes(`${x},${y},${z}`) ? 'air' : hill(x, y, z)));
  for (const [x, z] of [[-1, 0], [0, 1], [0, -1]]) for (const y of [60, 61, 62, 63]) w.set(x, y, z, 'bedrock');
  const read = w.read;
  w.read = (x, y, z) => { const b = read(x, y, z); return b.name === 'bedrock' ? Object.assign(b, { diggable: false }) : b; };
  const t = makeBot(w, { x: 0, y: 59, z: 0 }, {});
  const { out } = await leave(t);
  const c = t.cell();
  assert.strictEqual(out.escaped, true, JSON.stringify(out));
  assert.ok(isOpen(w.name(c.x, c.y + 2, c.z)) && isOpen(w.name(c.x, c.y + 5, c.z)), `encore sous terre en ${JSON.stringify(c)}`);
});

test('abri : sous l eau de tous côtés, il le DIT et n ouvre rien', async () => {
  const holes = new Set(PIT4);
  const w = makeWorld((x, y, z) => (y === 62 && !(x === 0 && z === 0) && Math.max(Math.abs(x), Math.abs(z)) <= 9 ? 'water' : (Math.abs(x) + Math.abs(z) === 1 && y <= 62 ? 'obsidian' : beach(holes)(x, y, z))));
  const read = w.read;
  w.read = (x, y, z) => { const b = read(x, y, z); return b.name === 'obsidian' ? Object.assign(b, { diggable: false }) : b; };
  const t = makeBot(w, { x: 0, y: 59, z: 0 }, {});
  const { r, out } = await leave(t);
  assert.deepStrictEqual([r.ok, r.reason, out.ok, out.escaped], [false, 'still_in_pit', false, false]);
  assert.strictEqual(t.log.wet, 0);
});

test('abri muré : la paroi est ouverte sur deux blocs de haut, le bot peut s en aller', async () => {
  const w = makeWorld((x, y) => (y >= BEACH ? 'air' : 'sand'));
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [63, 64]) w.set(x, y, z, 'dirt');
  w.set(0, 65, 0, 'dirt');
  const t = makeBot(w, { x: 0, y: 63, z: 0 }, {});
  assert.strictEqual(enclosed(w.read, t.cell()), true);
  const { r, out } = await leave(t, { mode: 'walled', depth: 0, dugIn: false });
  assert.strictEqual(enclosed(w.read, t.cell()), false);
  assert.deepStrictEqual([r.ok, out.ok, out.mode], [true, true, 'walled']);
  assert.ok(t.log.dug <= 3, `${t.log.dug} coups`);
});
