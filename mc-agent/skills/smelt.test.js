'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { pickFuelByPriority } = require('./smelt');

const FUEL = ['coal', 'charcoal', 'oak_planks', 'oak_log']; // ordre = priorité (§0-bis)

test('pickFuelByPriority : charbon préféré au bois même si le bois est 1er en inventaire', () => {
  const inv = [{ name: 'oak_log', count: 10 }, { name: 'coal', count: 3 }];
  assert.strictEqual(pickFuelByPriority(inv, FUEL).name, 'coal');
});

test('pickFuelByPriority : charcoal préféré au bois', () => {
  const inv = [{ name: 'oak_planks', count: 8 }, { name: 'charcoal', count: 2 }];
  assert.strictEqual(pickFuelByPriority(inv, FUEL).name, 'charcoal');
});

test('pickFuelByPriority : sans charbon → repli sur le bois (ordre de la liste)', () => {
  const inv = [{ name: 'oak_log', count: 4 }, { name: 'oak_planks', count: 4 }];
  assert.strictEqual(pickFuelByPriority(inv, FUEL).name, 'oak_planks'); // planks avant log dans FUEL
});

test('pickFuelByPriority : aucun combustible → null', () => {
  assert.strictEqual(pickFuelByPriority([{ name: 'dirt', count: 1 }], FUEL), null);
  assert.strictEqual(pickFuelByPriority([], FUEL), null);
  assert.strictEqual(pickFuelByPriority(null, FUEL), null);
});

// ─── Comptage des lingots récupérés (bug vu en prod, world_ax4 25/07) ─────────
// `furnace.takeOutput()` retire la PILE ENTIÈRE (5 lingots d'un coup), mais la boucle faisait
// `got += 1`. Une fonte parfaitement réussie rendait donc `ok:false` (got=2 pour 7 lingots) →
// le planner croyait à un échec et rebouclait sur un but déjà atteint. Preuve live : trois
// `opportunistic_smelt ok:false` alors que les bots avaient bel et bien 1 et 6 lingots en poche.
const { smelt } = require('./smelt');

function fakeFurnaceBot({ outputStacks }) {
  const stacks = outputStacks.slice();
  let current = null;
  const furnace = {
    putInput: async () => {},
    putFuel: async () => {},
    fuelItem: () => ({ name: 'coal', count: 1 }),
    inputItem: () => (stacks.length ? { name: 'raw_iron', count: 1 } : null),
    outputItem: () => { if (!current && stacks.length) current = { name: 'iron_ingot', count: stacks[0] }; return current; },
    takeOutput: async () => { const t = current; stacks.shift(); current = null; return t; },
    close: () => {},
  };
  return {
    registry: {
      itemsByName: { raw_iron: { id: 1 }, iron_ingot: { id: 2 }, coal: { id: 3 } },
      blocksByName: { furnace: { id: 9 } },   // _findFurnace le lit SOUS registry
    },
    inventory: { items: () => [{ name: 'raw_iron', count: 8 }, { name: 'coal', count: 4 }] },
    findBlock: () => ({ position: { x: 0, y: 64, z: 0 } }),
    openFurnace: async () => furnace,
  };
}

test('smelt compte les lingots RÉELLEMENT pris (pile entière), pas 1 par prise', async () => {
  // 7 demandés, livrés en 2 piles (5 puis 2) → 2 prises. L'ancien code comptait got=2 → ok:false.
  const bot = fakeFurnaceBot({ outputStacks: [5, 2] });
  const r = await smelt(bot, { input: 'raw_iron', output: 'iron_ingot', count: 7, fuel: ['coal'], pollMs: 1 });
  assert.strictEqual(r.got, 7, `got=${r.got} : la pile entière doit compter`);
  assert.strictEqual(r.ok, true, 'une fonte complète ne doit pas être rapportée en échec');
});

test('smelt : fonte partielle réelle → ok:false, mais got reflète le vrai gain', async () => {
  const bot = fakeFurnaceBot({ outputStacks: [2] });
  const r = await smelt(bot, { input: 'raw_iron', output: 'iron_ingot', count: 7, fuel: ['coal'], pollMs: 1 });
  assert.strictEqual(r.got, 2);
  assert.strictEqual(r.ok, false);
});

// ─── Bûches → planches AVANT de brûler (analyse jeu humain, 26/07) ───────────
// Une bûche brûlée telle quelle fond 1,5 objet. Convertie en 4 planches, elle en fond 6.
// Brûler la bûche brute gaspille donc 75 % du bois — alors que le manque de combustible est
// précisément ce qui bloquait la fonte (4 fontes réussies en 6 h 36 de run).
const { logsToConvert } = require('./smelt');

test('pas de charbon + des bûches → on convertit avant de brûler', () => {
  const plan = logsToConvert([{ name: 'oak_log', count: 3 }, { name: 'raw_iron', count: 4 }], 4);
  assert.strictEqual(plan.convert, true);
  assert.strictEqual(plan.name, 'oak_log');
});

test('du charbon en poche → on n\'entame pas le bois (il sert à crafter)', () => {
  const plan = logsToConvert([{ name: 'oak_log', count: 3 }, { name: 'coal', count: 2 }], 4);
  assert.strictEqual(plan.convert, false);
});

test('déjà assez de planches → inutile de convertir', () => {
  const plan = logsToConvert([{ name: 'oak_log', count: 3 }, { name: 'oak_planks', count: 20 }], 4);
  assert.strictEqual(plan.convert, false);
});

test('aucune bûche → rien à faire', () => {
  assert.strictEqual(logsToConvert([{ name: 'oak_planks', count: 2 }], 4).convert, false);
  assert.strictEqual(logsToConvert([], 4).convert, false);
  assert.strictEqual(logsToConvert(null, 4).convert, false);
});

test('la 1re essence trouvée est choisie (les recettes sont par essence)', () => {
  const plan = logsToConvert([{ name: 'spruce_log', count: 2 }], 6);
  assert.strictEqual(plan.name, 'spruce_log');
});

// ─── Combustible dosé (23/10, cuisson de viande) ─────────────────────────────
// `putFuel(min(pile, want))` chargeait UN charbon PAR objet : 4 charbons (32 fontes) pour 4 steaks, le
// reste coincé dans un four posé (perdu) — et c'est le charbon réservé à la fonte du fer.
test('smelt : charge juste ce qu il faut de combustible (1 charbon fond 8 objets, 1 planche 1,5)', async () => {
  const put = [];
  const bot = fakeFurnaceBot({ outputStacks: [4] });
  const f = await bot.openFurnace();
  f.putFuel = async (id, meta, n) => { put.push(n); };
  f.fuelItem = () => null;                                 // rien dedans à l'ouverture, allumé aussitôt chargé
  bot.openFurnace = async () => f;
  await smelt(bot, { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['coal'], pollMs: 1 });
  assert.deepStrictEqual(put, [1]);

  const put2 = [];
  const bot2 = fakeFurnaceBot({ outputStacks: [4] });
  bot2.registry.itemsByName.oak_planks = { id: 4 };
  bot2.inventory.items = () => [{ name: 'raw_iron', count: 8 }, { name: 'oak_planks', count: 10 }];
  const f2 = await bot2.openFurnace();
  f2.putFuel = async (id, meta, n) => { put2.push(n); };
  f2.fuelItem = () => null;
  bot2.openFurnace = async () => f2;
  await smelt(bot2, { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['oak_planks'], pollMs: 1 });
  assert.deepStrictEqual(put2, [3]);                       // ceil(4 / 1,5)
});

// ─── FONTE INTERROMPUE : LE FER N'EST JAMAIS PERDU, LA RAISON EST DITE (22/12) ───────────────────────
// 140 fontes ratées sur 15 parcours : la fenêtre se fermait (bot emmené par un autre skill), la boucle
// lisait des cases périmées jusqu'au délai, puis le four était cassé avec le fer dedans.
const { EventEmitter } = require('node:events');

// 24/12 — `timed` : il cuit au temps (10 s l'objet, un charbon part à l'allumage) sur une horloge simulée, au lieu d'un objet par relevé.
// `deaf` : combien d'ouvertures le serveur a déjà refermées ; nos clics n'y bougent que l'écran. `bars` : ce que l'écran reçoit de la
// flamme ('all' ; 'zero' = le total manque, elle reste à 0 ; null = rien). `warm` : flamme d'avant, en s. `wake` : serveur gelé jusque-là.
function liveFurnace({ raw = 4, coal = 4, onPoll = null, burns = true, timed = false, deaf = 0, bars = 'all', warm = 0, wake = 0 } = {}) {
  const bag = { raw_iron: raw, coal, iron_ingot: 0 };            // bag et slot : la vérité du serveur
  const slot = { in: 0, fuel: 0, out: 0 };
  const byId = { 1: 'raw_iron', 2: 'iron_ingot', 3: 'coal' };
  const list = (b) => Object.entries(b).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count }));
  let polls = 0;
  let shown = bag;                                               // ce que rend bot.inventory
  const bot = {
    bag, slot, opens: 0, events: [],
    _emit: (e) => bot.events.push(e),
    registry: { itemsByName: { raw_iron: { id: 1 }, iron_ingot: { id: 2 }, coal: { id: 3 } }, blocksByName: { furnace: { id: 9 } } },
    inventory: { items: () => list(shown) },
    findBlock: () => ({ position: { x: 0, y: 64, z: 0 } }),
    currentWindow: null,
    openFurnace: async () => { const w = bot.opens++ ? screen() : f; if (bot.opens <= deaf) w.deafen(); bot.currentWindow = w; return w; },
  };
  const screen = () => {
    const w = new EventEmitter();
    let b = bag, s = slot;                                       // ce que montre cette fenêtre
    const move = (k, name) => { const n = s[k]; b[name] += n; s[k] = 0; return { name, count: n }; };
    return Object.assign(w, {
      fuel: null, totalFuel: null, progress: null, deaf: false,
      deafen: () => { b = { ...b }; s = { ...s }; w.deaf = true; },
      items: () => list(b),
      putInput: async (id, m, q) => { b[byId[id]] -= q; s.in += q; },
      putFuel: async (id, m, q) => { b[byId[id]] -= q; s.fuel += q; },
      inputItem: () => (s.in ? { name: 'raw_iron', count: s.in } : null),
      fuelItem: () => (s.fuel ? { name: 'coal', count: s.fuel } : null),
      outputItem: () => {
        polls++;
        if (onPoll) onPoll(polls, bot, w);
        if (!timed && burns && s.in && bot.currentWindow === w) { s.in--; s.out++; }
        return s.out ? { name: 'iron_ingot', count: s.out } : null;
      },
      takeOutput: async () => move('out', 'iron_ingot'),
      takeInput: async () => move('in', 'raw_iron'),
      takeFuel: async () => move('fuel', 'coal'),
      close: () => { if (bot.currentWindow === w) { bot.currentWindow = null; shown = b; w.emit('close'); } },
    });
  };
  const f = screen();
  let t = 0, flame = warm, prog = 0;
  const second = () => {                                         // une seconde de jeu
    if (!burns || t < wake) return;
    if (!flame && slot.in && slot.fuel) { slot.fuel--; flame = 80; }
    if (!flame) return;
    flame--;
    if (slot.in && ++prog === 10) { prog = 0; slot.in--; slot.out++; }
    const w = bot.currentWindow;
    if (!w || w.deaf || !bars) return;
    w.totalFuel = bars === 'zero' ? null : 1600;
    w.fuel = bars === 'zero' ? 0 : flame / 80;
    w.progress = bars === 'zero' ? 0 : prog / 10;
    w.emit('update');
  };
  const time = { pollMs: 1000, now: () => t, sleep: async (ms) => { for (const end = t + ms; t < end;) { t += 100; if (t % 1000 === 0) second(); } } };
  return { bot, f, time };
}
const RUN = { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['coal'], pollMs: 1 };

test('smelt : fenêtre fermée par autre chose → window_closed tout de suite, avec ce qui reste dans le four', async () => {
  const { bot } = liveFurnace({ burns: false, onPoll: (n, b, f) => { if (n === 3) { b.currentWindow = null; f.emit('close'); } } });
  const t0 = Date.now();
  const r = await smelt(bot, { ...RUN, maxMs: 5000 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'window_closed');
  assert.strictEqual(r.left, 4);
  assert.ok(Date.now() - t0 < 2000, 'on n attend pas le délai sur des cases périmées');
});

test('smelt : jeton annulé → entrée et combustible repris avant de fermer', async () => {
  const tok = { cancelled: false };
  const { bot } = liveFurnace({ burns: false, onPoll: (n) => { if (n === 2) tok.cancelled = true; } });
  const r = await smelt(bot, RUN, tok);
  assert.strictEqual(r.reason, 'cancelled');
  assert.strictEqual(r.left, 0);
  assert.strictEqual(bot.bag.raw_iron, 4);
  assert.deepStrictEqual(bot.slot, { in: 0, fuel: 0, out: 0 });
});

test('smelt : délai dépassé → timeout, rien ne reste dans le four', async () => {
  const { bot } = liveFurnace({ burns: false });
  const r = await smelt(bot, { ...RUN, maxMs: 20 });
  assert.strictEqual(r.reason, 'timeout');
  assert.strictEqual(bot.bag.raw_iron, 4);
});

test('smelt : fonte complète → ok, pas de raison, rien dans le four', async () => {
  const { bot } = liveFurnace();
  const r = await smelt(bot, RUN);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.got, 4);
  assert.strictEqual(r.reason, undefined);
  assert.strictEqual(bot.bag.iron_ingot, 4);
});

test('smelt : prise impossible (poche pleine) → take_failed, sans boucler jusqu au délai', async () => {
  const { bot, f } = liveFurnace();
  f.takeOutput = async () => { throw new Error('inventory full'); };
  const r = await smelt(bot, { ...RUN, maxMs: 5000 });
  assert.strictEqual(r.reason, 'take_failed');
  assert.ok(r.left > 0);
});

// ─── LE FOUR FIGÉ (24/12, carteB30/NethBot3 : 182 s debout devant un four où rien ne bougeait) ───────────────────────────
// Cause probable : un `close_window` parti du tri de poche. Paper ne regarde pas de quelle fenêtre il parle, ferme le four et ne le
// dit pas au client (lu dans le jar 1.21.4) : l'écran montre un four chargé, le fer n'a jamais quitté la poche.
const timedRun = (w, opts, tok) => smelt(w.bot, { ...RUN, ...w.time, ...opts }, tok);

test('smelt : four sourd jusqu à la réouverture → vu en quatre secondes, rouvert, rechargé, tout est fondu', async () => {
  const w = liveFurnace({ timed: true, deaf: 1 });
  assert.deepStrictEqual(await timedRun(w), { ok: true, got: 4 });
  assert.deepStrictEqual(w.bot.bag, { raw_iron: 0, coal: 3, iron_ingot: 4 });
  assert.strictEqual(w.bot.opens, 2);
  assert.deepStrictEqual(w.bot.events, [{ type: 'smelt_stall', n: 1, in: 4, out: 0, fuel: 1, progress: null, flame: null, pocket: 0,
    real: { in: 0, out: 0, fuel: 0, pocket: 4 } }], 'ce que montrait l écran, puis ce que dit le serveur');
  assert.ok(w.time.now() < 47000, `${w.time.now()} ms`);
});

test('smelt : four sourd pour toujours → stalled en moins de dix secondes, une seule réouverture, le fer est en poche', async () => {
  const w = liveFurnace({ timed: true, deaf: Infinity });
  assert.deepStrictEqual(await timedRun(w), { ok: false, got: 0, left: 0, want: 4, reason: 'stalled' });
  assert.deepStrictEqual(w.bot.events.map((e) => [e.type, e.n]), [['smelt_stall', 1], ['smelt_stall', 2]]);
  assert.strictEqual(w.bot.opens, 2);
  assert.strictEqual(w.bot.bag.raw_iron, 4);
  assert.deepStrictEqual(w.bot.inventory.items(), [{ name: 'raw_iron', count: 4 }, { name: 'coal', count: 4 }], 'vu du bot aussi');
  assert.ok(w.time.now() < 10000, `${w.time.now()} ms`);
});

for (const [nom, opts] of [
  ['ordinaire', {}],
  ['dont la flamme et la progression ne sont jamais reçues (null)', { bars: null }],
  ['retrouvé allumé, total de la flamme inconnu : elle reste à 0', { bars: 'zero', warm: 30 }],
]) {
  test(`smelt : un four ${nom} cuit dix secondes par objet, il n est pas figé`, async () => {
    const w = liveFurnace({ timed: true, ...opts });
    assert.deepStrictEqual(await timedRun(w), { ok: true, got: 4 });
    assert.strictEqual(w.bot.opens, 1);
    assert.deepStrictEqual(w.bot.events, []);
  });
}

for (const [nom, when, opts] of [
  ['entre deux objets', (s) => s.in === 3 && !s.out, {}],
  ['un lingot en sortie, que l écran croit pris', (s) => s.out === 1, {}],
  // Rouvert allumé, mineflayer ne reçoit pas toujours le total de la flamme : elle reste à 0 pendant qu'il brûle le dernier charbon.
  ['dernier charbon, flamme illisible', (s) => s.in === 3 && !s.out, { coal: 1, bars: 'zero' }],
]) {
  test(`smelt : fenêtre devenue sourde en pleine cuisson (${nom}) → rouverte au bout de treize secondes, rien n est perdu ni compté deux fois`, async () => {
    const w = liveFurnace({ timed: true, ...opts, onPoll: (n, b, f) => { if (b.opens === 1 && !f.deaf && when(b.slot)) f.deafen(); } });
    assert.deepStrictEqual(await timedRun(w), { ok: true, got: 4 });
    assert.strictEqual(w.bot.bag.iron_ingot, 4);
    assert.deepStrictEqual([w.bot.opens, w.bot.events.length], [2, 1]);
    assert.ok(w.time.now() < 47000, `il a continué de cuire pendant ce temps : ${w.time.now()} ms`);
  });
}

test('smelt : un serveur gelé six secondes ressemble à un four figé → rouvert, mais rien n est chargé deux fois', async () => {
  const w = liveFurnace({ timed: true, raw: 8, wake: 6000 });
  assert.deepStrictEqual(await timedRun(w), { ok: true, got: 4 });
  assert.deepStrictEqual(w.bot.bag, { raw_iron: 4, coal: 3, iron_ingot: 4 });
  assert.deepStrictEqual(w.bot.events.map((e) => e.real), [{ in: 4, out: 0, fuel: 1, pocket: 4 }]);
});

test('smelt : figé et impossible à rouvrir → stalled, avec ce qui peut être resté dedans (l appelant y retourne)', async () => {
  const w = liveFurnace({ timed: true, deaf: 1 });
  const open = w.bot.openFurnace;
  w.bot.openFurnace = async () => { if (w.bot.opens) throw new Error('window_not_open:3'); return open(); };
  assert.deepStrictEqual(await timedRun(w), { ok: false, got: 0, left: 4, want: 4, reason: 'stalled' });
  assert.deepStrictEqual(w.bot.events.map((e) => [e.n, e.real]), [[1, null]]);
});

test('smelt : jeton annulé pendant la réouverture → cancelled, rien n est rechargé', async () => {
  const tok = { cancelled: false };
  const w = liveFurnace({ timed: true, deaf: 1 });
  const open = w.bot.openFurnace;
  let loads = 0;
  w.bot.openFurnace = async () => {
    const f = await open();
    if (w.bot.opens === 2) { tok.cancelled = true; f.putInput = async () => { loads++; }; }
    return f;
  };
  const r = await timedRun(w, {}, tok);
  assert.deepStrictEqual([r.reason, r.left, loads, w.bot.bag.raw_iron], ['cancelled', 0, 0, 4]);
});

test('smelt : le plafond suit le nombre d objets (10 s chacun, plus 30 s) ; l appelant peut imposer le sien', async () => {
  // La fenêtre vit (le serveur parle à chaque relevé) mais rien ne cuit : seul le plafond arrête la fonte.
  for (const [count, maxMs, end] of [[1, undefined, 40], [4, undefined, 70], [4, 9000, 9]]) {
    const w = liveFurnace({ timed: true, burns: false, onPoll: (n, b, f) => f.emit('update') });
    assert.strictEqual((await timedRun(w, { count, maxMs })).reason, 'timeout');
    const s = w.time.now() / 1000;
    assert.ok(s >= end && s <= end + 2, `${s} s pour ${end}`);
  }
});

test('logsToConvert : un seul charbon ne suffit pas pour 12 → on convertit ce qui manque', () => {
  const plan = logsToConvert([{ name: 'coal', count: 1 }, { name: 'oak_log', count: 5 }], 12);
  assert.deepStrictEqual(plan, { convert: true, name: 'oak_log', logs: 1 });
});

// ─── LE COMBUSTIBLE SE CHOISIT DANS LA FENÊTRE OUVERTE (23/12, carteC13/NethBot1) ────────────────────
// `bot.inventory` ne bouge plus tant que le four est ouvert : la seule planche, déjà brûlée, était reproposée chaque seconde
// (« Can't find birch_planks in slots [3 - 39] », 121 fois) devant un four éteint, bâtons en poche.
const BURN = { birch_planks: 3, stick: 1, coal: 16, oak_planks: 3 };   // en demi-objets
function staleOven({ pocket, seen = null, inFuel = null, refuse = [] }) {
  const f = new EventEmitter();
  const names = ['raw_iron', 'iron_ingot', 'coal', 'birch_planks', 'stick', 'oak_planks'];
  const real = Object.assign({}, pocket);
  const list = (o) => Object.entries(o).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count }));
  let shown = Object.assign({}, seen || pocket);                 // ce que rend bot.inventory
  const s = { in: 0, fuel: inFuel && Object.assign({}, inFuel), out: 0, flame: 0, prog: 0, cold: 0, polls: 0, tried: [] };
  const bot = {
    s, real,
    registry: { itemsByName: Object.fromEntries(names.map((n, i) => [n, { id: i + 1 }])), blocksByName: { furnace: { id: 9 } } },
    inventory: { items: () => list(shown) },
    findBlock: () => ({ position: { x: 0, y: 64, z: 0 } }),
    currentWindow: null,
    openFurnace: async () => { bot.currentWindow = f; return f; },
  };
  const light = () => { if (!s.flame && s.fuel && s.in) { s.flame = BURN[s.fuel.name]; if (--s.fuel.count < 1) s.fuel = null; } };
  const take = (n, q) => {
    if (!(real[n] >= q)) throw new Error(`Can't find ${n} in slots [3 - 39]`);
    real[n] -= q;
  };
  Object.assign(f, {
    fuel: null,
    items: () => list(real),
    putInput: async (id, m, q) => { take('raw_iron', q); s.in += q; light(); },
    putFuel: async (id, m, q) => {
      const n = names[id - 1];
      s.tried.push(n);
      if (refuse.includes(n)) throw new Error('server rejected');
      if (s.fuel && s.fuel.name !== n) throw new Error('destination full');
      take(n, q);
      s.fuel = { name: n, count: ((s.fuel && s.fuel.count) || 0) + q };
      light();
    },
    inputItem: () => (s.in ? { name: 'raw_iron', count: s.in } : null),
    fuelItem: () => (s.fuel ? { name: s.fuel.name, count: s.fuel.count } : null),
    outputItem: () => {                                          // un relevé = un demi-objet cuit
      s.polls++;
      if (s.in && s.flame) { s.flame--; if (++s.prog === 2) { s.prog = 0; s.in--; s.out++; } } else if (s.in) s.cold++;
      light();
      f.fuel = s.flame ? 0.5 : 0;
      return s.out ? { name: 'iron_ingot', count: s.out } : null;
    },
    takeOutput: async () => { const n = s.out; real.iron_ingot = (real.iron_ingot || 0) + n; s.out = 0; return { name: 'iron_ingot', count: n }; },
    takeInput: async () => { real.raw_iron += s.in; s.in = 0; },
    takeFuel: async () => { real[s.fuel.name] = (real[s.fuel.name] || 0) + s.fuel.count; s.fuel = null; },
    close: () => { if (bot.currentWindow === f) { bot.currentWindow = null; shown = real; f.emit('close'); } },
  });
  return bot;
}
const MIX = { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['coal', 'birch_planks', 'oak_planks', 'stick'], pollMs: 1, maxMs: 3000 };

test('smelt : une planche puis des bâtons → chaque sorte à son tour, jamais deux fois une planche déjà brûlée', async () => {
  const bot = staleOven({ pocket: { raw_iron: 4, birch_planks: 1, stick: 6 } });
  const r = await smelt(bot, MIX);
  assert.deepStrictEqual(r, { ok: true, got: 4 });
  assert.deepStrictEqual(bot.s.tried, ['birch_planks', 'stick']);
  assert.strictEqual(bot.s.cold, 0, 'la flamme ne s éteint pas entre deux sortes : le fer refroidit deux fois plus vite qu il ne cuit');
});

test('smelt : la poche annonçait plus que la fenêtre → on fond ce qui est payé, sans attendre devant un four éteint', async () => {
  const bot = staleOven({ pocket: { raw_iron: 4, birch_planks: 1 }, seen: { raw_iron: 4, birch_planks: 3 } });
  const r = await smelt(bot, MIX);
  assert.strictEqual(r.got, 1);
  assert.strictEqual(bot.real.raw_iron, 3, 'le reste n a pas quitté la poche');
  assert.ok(bot.s.polls < 12, `${bot.s.polls} relevés`);
});

test('smelt : une sorte refusée une fois est écartée, la suivante sert ; plus rien → no_fuel_left et le fer cru revient', async () => {
  const ok = staleOven({ pocket: { raw_iron: 4, birch_planks: 3, oak_planks: 3 }, refuse: ['birch_planks'] });
  assert.deepStrictEqual(await smelt(ok, MIX), { ok: true, got: 4 });
  assert.deepStrictEqual(ok.s.tried, ['birch_planks', 'oak_planks']);
  const out = staleOven({ pocket: { raw_iron: 4, birch_planks: 3 }, refuse: ['birch_planks'] });
  const r = await smelt(out, MIX);
  assert.strictEqual(r.reason, 'no_fuel_left');
  assert.deepStrictEqual(out.s.tried, ['birch_planks']);
  assert.strictEqual(r.left, 0);
  assert.strictEqual(out.real.raw_iron, 4);
  assert.ok(out.s.polls < 6, `${out.s.polls} relevés devant un four froid`);
});

test('smelt : four retrouvé avec son combustible → il compte, et rien d autre n est poussé dans sa case', async () => {
  const bot = staleOven({ pocket: { raw_iron: 4, birch_planks: 1 }, inFuel: { name: 'coal', count: 1 } });
  assert.deepStrictEqual(await smelt(bot, MIX), { ok: true, got: 4 });
  assert.deepStrictEqual(bot.s.tried, []);
});
