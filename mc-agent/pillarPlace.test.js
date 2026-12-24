'use strict';
// Le VRAI mineflayer-pathfinder qui se hisse, un saut de joueur tick par tick, et la règle du serveur : pas de bloc dans un corps.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { installPillarPlace, avoidRefused } = require('./pillarPlace');

const JUMP = [0.42, 0.753, 1.001, 1.166, 1.249, 1.252, 1.176, 1.024, 0.796, 0.494, 0.12, 0];   // hauteur des pieds, tick par tick
const beat = () => new Promise((r) => setImmediate(r));
const UP = new Vec3(0, 1, 0);

/**
 * Un bot sur le bloc (0, 63, 0) (`base`), pieds à 64. `sent` : hauteur des pieds à chaque pose reçue par le serveur, `windows` : les
 * fenêtres ouvertes par un clic sur une table, un four, un coffre, `low` : le tick où le serveur l'a vu s'accroupir (null : debout).
 */
function world({ ceiling = false, base = 'stone', version = '1.21.4' } = {}) {
  const bot = new EventEmitter();
  const w = { bot, sent: [], looks: [], stone: false, jumpAt: -1, ticks: 0, low: null, crouches: 0, windows: 0 };
  const keys = {};
  const { supportFeature } = require('minecraft-data')(version);
  const seen = (on) => { if (on && w.low === null) w.crouches++; w.low = on ? w.low ?? w.ticks : null; };
  // Où le serveur lit l'accroupi : actions 0 et 1 de entity_action jusqu'à la 1.21.5, player_input à partir de la 1.21.6.
  const write = (name, m) => {
    if (supportFeature('entityActionUsesStringMapper')) { if (name === 'player_input') seen(!!m.inputs.shift); } else if (name === 'entity_action' && m.actionId < 2) seen(m.actionId === 0);
  };
  // Ce que mineflayer 4.37 envoie : player_input dès que ce paquet existe, donc dès la 1.21.3.
  const sneak = (on) => (supportFeature('newPlayerInputPacket') ? write('player_input', { inputs: { shift: on } }) : write('entity_action', { actionId: on ? 0 : 1 }));
  Object.assign(bot, {
    registry: require('prismarine-registry')('1.21.11'), supportFeature, _client: { write },
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, onGround: true, velocity: new Vec3(0, 0, 0), yaw: 1, pitch: 0 },
    controlState: keys, setControlState: (k, v) => { if (k === 'sneak' && !!keys[k] !== v) sneak(v); keys[k] = v; }, getControlState: (k) => !!keys[k], stopDigging() {},
    clearControlStates() { for (const k of Object.keys(keys)) bot.setControlState(k, false); },
    look: async (yaw, pitch, force) => { w.looks.push([yaw, pitch, force]); }, lookAt: async () => {}, equip: async () => {},
    blockAt: (p) => ({ name: p.y === 63 && !p.x && !p.z ? base : p.y <= 63 || (w.stone && p.y === 64) ? 'stone' : 'air', position: p }),
  });
  w.opens = (ref) => /table|furnace|chest/.test(ref.name) && !(w.low !== null && w.low < w.ticks);   // accroupi depuis un tick au moins, sinon il l'ouvre
  // le serveur : refusé sans un mot si le corps occupe la case ; mineflayer attend alors 5 s
  bot._placeBlockWithOptions = async (ref, face) => {
    const y = bot.entity.position.y;
    if (w.opens(ref)) { w.windows++; return new Promise(() => {}); }
    w.sent.push(+(y - 64).toFixed(3));
    if (y < ref.position.y + face.y + 1) return new Promise(() => {});
    w.stone = true;
  };
  bot.placeBlock = (ref, face) => bot._placeBlockWithOptions(ref, face, { swingArm: 'right' });
  w.tick = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      if (keys.jump && w.jumpAt < 0 && !ceiling) w.jumpAt = 0;
      const h = w.jumpAt >= 0 ? JUMP[w.jumpAt++] : 0;
      if (w.jumpAt >= JUMP.length) w.jumpAt = -1;
      const floor = w.stone ? 65 : 64;
      bot.entity.position.y = Math.max(floor, 64 + h);
      if (bot.entity.position.y === floor) w.jumpAt = -1;
      bot.entity.onGround = bot.entity.position.y === floor;
      w.ticks++;
      bot.emit('physicsTick');
      await beat();
    }
  };
  return w;
}

/** Le pathfinder doit monter d'un étage : un bloc sous ses pieds, en sautant (`getMoveUp`). → ticks jusqu'au bloc posé, ou null. */
async function climb(guard, o) {
  const w = world(o);
  pathfinder(w.bot);
  if (guard) installPillarPlace(w.bot);
  w.bot.pathfinder.getPathTo = () => ({ status: 'success', path: [{ x: 0, y: 65, z: 0, toBreak: [], toPlace: [{ x: 0, y: 63, z: 0, dx: 0, dy: 1, dz: 0, jump: true }] }] });
  w.bot.pathfinder.setMovements({ clearCollisionIndex() {}, getScaffoldingItem: () => ({ name: 'dirt' }) });
  w.bot.pathfinder.setGoal({ isEnd: (n) => n.y >= 65, isValid: () => true, hasChanged: () => false });
  for (let i = 0; i < 40; i++) { await w.tick(); if (w.stone) return { ticks: i, w }; }
  return { ticks: null, w };
}

test('témoin (arène carteD2, 59,61,64) : la bibliothèque pose dès que les pieds quittent le sol, le serveur refuse, rien de posé', async () => {
  const { ticks, w } = await climb(false);
  assert.strictEqual(ticks, null);
  assert.ok(w.sent[0] < 1, `pose à +${w.sent[0]}`);
});

test('la pose part quand les pieds ont dépassé la case : un étage en moins d un demi-tour de saut, sans refus', async () => {
  const { ticks, w } = await climb(true);
  assert.ok(ticks !== null && ticks <= 12, `${ticks} ticks`);
  assert.deepStrictEqual(w.sent.length, 1);
  assert.ok(w.sent[0] >= 1, `pose à +${w.sent[0]}`);
  assert.deepStrictEqual(w.looks.at(-1), [1, -Math.PI / 2, true]);        // tête baissée sans tourner sur soi
});

test('une pose de côté, ou sans sauter, part tout de suite, par la voie d origine', async () => {
  const w = world();
  let raw = 0;
  w.bot.placeBlock = async () => { raw++; };
  installPillarPlace(w.bot);
  await w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP);                                // pas de saut
  w.bot.setControlState('jump', true);
  await w.bot.placeBlock({ position: new Vec3(3, 63, 0) }, UP);                                // pas sous lui
  await w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, new Vec3(1, 0, 0));                 // face de côté
  assert.deepStrictEqual([raw, w.sent, w.looks], [3, [], []]);
});

test('il ne monte pas (plafond) ou le saut est lâché : échec rapide, aucune pose envoyée pour rien', async () => {
  const stuck = world({ ceiling: true });
  installPillarPlace(stuck.bot);
  stuck.bot.setControlState('jump', true);
  let err = null;
  stuck.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { err = e; });
  await stuck.tick(40);
  assert.match(String(err && err.message), /rise/);
  const free = world();
  installPillarPlace(free.bot);
  free.bot.setControlState('jump', true);
  let off = null;
  free.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { off = e; });
  await free.tick(1);
  free.bot.setControlState('jump', false);
  await free.tick(1);
  assert.match(String(off && off.message), /released/);
  assert.deepStrictEqual([stuck.sent, free.sent], [[], []]);
});

test('deux demandes pour la même case partagent la même pose ; un refus rend la main en 1,5 s au lieu de 5', async () => {
  const w = world();
  installPillarPlace(w.bot);
  w.bot.setControlState('jump', true);
  const a = w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP), b = w.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP);
  await w.tick(6);
  await Promise.all([a, b]);
  assert.strictEqual(w.sent.length, 1);

  const no = world();
  const said = [];
  installPillarPlace(no.bot, { seenMs: 30, onEvent: (e) => said.push(e) });
  no.bot._placeBlockWithOptions = () => new Promise(() => {});                                 // un corps dans la case : silence du serveur
  no.bot.setControlState('jump', true);
  let err = null;
  const p = no.bot.placeBlock({ position: new Vec3(0, 63, 0) }, UP).catch((e) => { err = e; });
  await no.tick(6);
  await p;
  assert.match(String(err && err.message), /refused/);
  assert.deepStrictEqual([said[0].type, said[0].n, said[0].ko], ['pillar_place', 1, 1]);
});

// carteD5/NethBot3 (23/12, 4,25 → 6,2) : debout sur sa table après avoir lancé son four, 27 poses, 27 fenêtres ouvertes, deux minutes perdues.
test('debout sur une table, un four, un coffre : accroupi aux yeux du serveur avant le clic, debout ensuite, aucune fenêtre', async () => {
  for (const version of ['1.21.1', '1.21.4', '1.21.8']) {
    for (const base of ['crafting_table', 'furnace', 'chest']) {
      const { ticks, w } = await climb(true, { base, version });
      const at = `${version} ${base}`;
      assert.ok(ticks !== null && ticks <= 12, `${at} : ${ticks} ticks, ${w.windows} fenêtres`);
      await beat();
      assert.deepStrictEqual([w.windows, w.crouches, w.low, w.bot.getControlState('sneak')], [0, 1, null, false], at);
    }
  }
  const plain = await climb(true);
  assert.strictEqual(plain.w.crouches, 0, 'sur de la pierre, il ne s accroupit pas');
});

test('même règle pour une pose de côté contre un four ; un refus ne le laisse pas accroupi', async () => {
  const side = new Vec3(1, 0, 0);
  const w = world();
  w.bot.placeBlock = async (ref) => { if (w.opens(ref)) w.windows++; else w.sent.push(ref.name); };
  installPillarPlace(w.bot);
  const job = w.bot.placeBlock({ name: 'furnace', position: new Vec3(1, 64, 0) }, side);
  await w.tick(3);
  await job;
  assert.deepStrictEqual([w.windows, w.sent, w.crouches, w.low], [0, ['furnace'], 1, null]);
  await w.bot.placeBlock({ name: 'stone', position: new Vec3(1, 64, 0) }, side);       // contre de la pierre : ni accroupi, ni attente
  assert.deepStrictEqual([w.sent, w.crouches], [['furnace', 'stone'], 1]);

  const stood = world({ version: '1.21.8' });                                          // la garde du bord le relève entre-temps
  stood.bot.placeBlock = async (ref) => { if (stood.opens(ref)) stood.windows++; else stood.sent.push(ref.name); };
  installPillarPlace(stood.bot);
  const late = stood.bot.placeBlock({ name: 'furnace', position: new Vec3(1, 64, 0) }, side);
  stood.bot.setControlState('sneak', false);
  await stood.tick(4);
  await late;
  assert.deepStrictEqual([stood.windows, stood.sent, stood.low], [0, ['furnace'], null]);

  const no = world();
  no.bot.placeBlock = async () => { throw new Error('refused'); };
  installPillarPlace(no.bot);
  let err = null;
  no.bot.placeBlock({ name: 'chest', position: new Vec3(1, 64, 0) }, side).catch((e) => { err = e; });
  await no.tick(3);
  assert.match(String(err && err.message), /refused/);
  assert.deepStrictEqual([no.crouches, no.low, no.bot.getControlState('sneak')], [1, null, false]);
});

test('deux poses refusées sur la même case : le pathfinder n en prévoit pas de troisième, une minute durant ; un saut lâché n en est pas une', async () => {
  let t = 0;
  const w = world({ version: '1.21.4' });
  const { bot } = w;
  const registry = bot.registry; const Block = require('prismarine-block')(registry);
  const kind = (p) => (p.y <= 63 ? 'stone' : 'air');
  bot.blockAt = (p) => { const b = Block.fromStateId(registry.blocksByName[kind(p)].defaultState, 0); b.position = p.floored(); return b; };
  bot.inventory = { items: () => [{ type: registry.itemsByName.dirt.id, count: 9 }] };
  bot.entities = {};
  pathfinder(bot);
  const said = [];
  installPillarPlace(bot, { seenMs: 20, now: () => t, onEvent: (e) => said.push(e) });
  const moves = new Movements(bot);
  assert.deepStrictEqual([avoidRefused(moves, bot), avoidRefused(moves, bot), avoidRefused(null, bot)], [true, false, false]);
  const up = () => { const list = []; moves.getMoveUp({ x: 0, y: 64, z: 0, remainingBlocks: 9 }, list); return list.length; };
  const floor = { name: 'crafting_table', position: new Vec3(0, 63, 0) };
  bot._placeBlockWithOptions = () => new Promise(() => {});              // le serveur ne pose rien
  const fail = async () => { bot.setControlState('jump', true); const p = bot.placeBlock(floor, UP).catch((e) => e); await w.tick(12); return String((await p).message); };

  bot.setControlState('jump', true);
  const off = bot.placeBlock(floor, UP).catch((e) => e);
  bot.setControlState('jump', false);
  await w.tick(2);
  assert.match(String((await off).message), /released/);
  assert.match(await fail(), /refused/);
  assert.strictEqual(up(), 1, 'un refus : une bête a pu passer');
  assert.match(await fail(), /refused/);
  assert.strictEqual(up(), 0);
  assert.deepStrictEqual(said.filter((e) => e.type === 'place_refused').map((e) => [e.x, e.y, e.z, e.on]), [[0, 64, 0, 'crafting_table']]);
  assert.deepStrictEqual([bot._mcaNoPlace(0, 64, 0), bot._mcaNoPlace(0, 65, 0)], [true, false]);
  t += 60000;
  assert.strictEqual(up(), 1, 'une minute après, il réessaie');
});

// carteD25/NethBot1 (24/12) : un coup donné la garde du bord pressée accroupissait le bot côté serveur, 11 ouvertures refusées.
test('un coup sur une entité ne l accroupit pas côté serveur, hors d une vraie pose accroupie', async () => {
  for (const [version, expected] of [['1.21.4', false], ['1.21.6', true], ['1.21.1', true]]) {
    const w = world({ version });
    const sent = [], client = { write(name, m, extra) { sent.push({ name, m, extra, self: this }); return 'ok'; } };
    w.bot._client = client;
    installPillarPlace(w.bot);
    const hit = { target: 7, mouse: 1, sneaking: true };
    assert.strictEqual(w.bot._client.write('use_entity', hit, 'x'), 'ok', version);
    assert.deepStrictEqual([sent[0].m.sneaking, hit.sneaking, sent[0].extra, sent[0].self === client], [expected, true, 'x', true], version);
    const up = { target: 7, mouse: 1, sneaking: false };
    w.bot._client.write('use_entity', up);
    assert.strictEqual(sent[1].m, up, 'un coup debout passe tel quel');
  }
  const w = world();
  const hits = [];
  w.bot._client = { write: (name, m) => { if (name === 'use_entity') hits.push(m.sneaking); } };
  const hit = () => w.bot._client.write('use_entity', { target: 7, sneaking: true });
  const sprint = () => { for (const actionId of [3, 4]) w.bot._client.write('entity_action', { actionId }); };
  w.bot.placeBlock = async () => { hit(); sprint(); hit(); };
  installPillarPlace(w.bot);
  const job = w.bot.placeBlock({ name: 'furnace', position: new Vec3(1, 64, 0) }, new Vec3(1, 0, 0));
  await w.tick(3);
  await job;
  sprint();
  hit();
  assert.deepStrictEqual(hits, [true, true, false], 'accroupi pour de vrai : le coup le garde accroupi ; ensuite, non');
});

test('branché dans index.js, une seule fois', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /for \(const m of \[moves, bot\.collectBlock && bot\.collectBlock\.movements, bot\.pvp && bot\.pvp\.movements\]\) avoidRefused\(m, bot\);/);
  assert.match(src, /bot\.loadPlugin\(\(b\) => installPillarPlace\(b, \{ onEvent: emit, shot: shotComing \}\)\);/);
  const w = world();
  assert.strictEqual(installPillarPlace(w.bot), true);
  assert.strictEqual(installPillarPlace(w.bot), false);
});

test('la main reste au pathfinder tant qu il a un bloc à poser devant lui, et entre deux étages', () => {
  let t = 0;
  const w = world();
  const { bot } = w;
  pathfinder(bot);
  installPillarPlace(bot, { now: () => t });
  const node = (put) => ({ x: 0, y: 64, z: 0, toBreak: [], toPlace: put ? [{ x: 0, y: 63, z: 0 }] : [] });
  const trip = [...Array.from({ length: 12 }, () => node()), node(true), node()];
  assert.strictEqual(bot._mcaPlacing(), false, 'aucun trajet');
  bot.pathfinder.setGoal({ isEnd: () => false, isValid: () => true, hasChanged: () => false });
  bot.emit('path_update', { path: trip });
  assert.strictEqual(bot._mcaPlacing(), false, 'la pose est à douze pas : la main est libre');
  trip.splice(0, 9);                                           // la bibliothèque retire les pas faits du même tableau
  assert.strictEqual(bot._mcaPlacing(), true);
  bot.emit('path_update', { path: [node(), node()] });         // chemin recalculé sans pose : entre deux étages, il se refait à chaque bloc
  t += 1000;
  assert.strictEqual(bot._mcaPlacing(), true);
  t += 1000;
  assert.strictEqual(bot._mcaPlacing(), false);
  bot.emit('path_update', { path: [node(true)] });
  bot.pathfinder.setGoal(null);
  assert.strictEqual(bot._mcaPlacing(), false, 'trajet fini');
});

// ─── UNE FLÈCHE ARRIVE (24/12) ───────────────────────────────────────────────────────────────────────────────────────
// carteD17/NethBot1 4,99 et 5,13, carteC29/NethBot3 5,92 : un four, un muret, un étage posés sous un arc bandé. Poser fait baisser le
// bouclier et il ne couvre qu'après 5 ticks : trois flèches reçues bouclier « levé » depuis 130 à 206 ms.
/** Une flèche arrive tant que `w.shot` ; l'horloge suit les ticks, le bot tient un four. `raw` : [x visé, bloc en main]. */
function underFire() {
  const w = Object.assign(world(), { raw: [], said: [], shot: true, t: 1000 });
  w.bot.heldItem = { type: 4, name: 'furnace' };
  w.bot.equip = async (type) => { w.bot.heldItem = { type, name: type === 4 ? 'furnace' : 'other' }; };
  w.bot.placeBlock = async (ref) => { w.raw.push([ref.position.x, w.bot.heldItem.name]); };
  installPillarPlace(w.bot, { shot: () => w.shot, now: () => w.t, onEvent: (e) => w.said.push(e) });
  const { tick } = w;
  w.tick = async (n = 1) => { for (let i = 0; i < n; i++) { w.t += 50; await tick(); } };
  w.put = (x) => w.bot.placeBlock({ name: 'stone', position: new Vec3(x, 63, 0) }, UP);
  return w;
}

test('une flèche arrive : il la laisse passer derrière son bouclier, puis pose ; la main a repris son bloc', async () => {
  const w = underFire();
  const job = w.put(3);
  await w.tick(8);
  assert.deepStrictEqual(w.raw, []);
  w.bot.heldItem = { type: 9, name: 'stone_sword' };                    // un zombie a fait sortir l'épée
  w.shot = false;
  await w.tick();
  await job;
  assert.deepStrictEqual(w.raw, [[3, 'furnace']]);
  assert.deepStrictEqual(w.said, [{ type: 'place_wait', ms: 450, got: 'passed' }]);
  await w.put(4);                                                       // rien n'arrive : tout de suite
  assert.deepStrictEqual([w.raw.length, w.said.length], [2, 1]);
});

test('deux archers se relaient : 1,2 s d attente au plus, puis il pose tout ce qu il a à poser', async () => {
  const w = underFire();
  const job = w.put(3);
  await w.tick(23);
  assert.strictEqual(w.raw.length, 0);
  await w.tick(2);
  await job;
  assert.deepStrictEqual([w.raw.length, w.said[0].got], [1, 'timeout']);
  await w.put(4);
  await w.put(5);
  assert.strictEqual(w.raw.length, 3, 'le reste du muret suit sans rattendre');
  await w.tick(30);
  const later = w.put(6);
  await w.tick(2);
  assert.strictEqual(w.raw.length, 3, 'plus tard, la suivante est attendue');
  w.shot = false;                                                       // l'horloge s'arrête avec l'essai : ne rien laisser en attente
  await w.tick();
  await later;
});

test('parti ailleurs pendant l attente : rien n est posé, et ce n est pas un refus de la case', async () => {
  const w = underFire();
  for (let i = 0; i < 2; i++) {
    w.shot = true;
    let err = null;
    const job = w.put(3).catch((e) => { err = e; });
    await w.tick(2);
    w.bot.entity.position = w.bot.entity.position.offset(2.5, 0, 0);
    w.shot = false;
    await w.tick();
    await job;
    assert.match(String(err && err.message), /moved away/);
    w.t += 5000;
  }
  assert.deepStrictEqual([w.raw, w.bot._mcaNoPlace(3, 64, 0)], [[], false]);
});

test('se hisser sous un arc bandé : la pose attend, puis part du haut du saut', async () => {
  let shot = true;
  const w = world();
  pathfinder(w.bot);
  installPillarPlace(w.bot, { shot: () => shot });
  w.bot.pathfinder.getPathTo = () => ({ status: 'success', path: [{ x: 0, y: 65, z: 0, toBreak: [], toPlace: [{ x: 0, y: 63, z: 0, dx: 0, dy: 1, dz: 0, jump: true }] }] });
  w.bot.pathfinder.setMovements({ clearCollisionIndex() {}, getScaffoldingItem: () => ({ name: 'dirt' }) });
  w.bot.pathfinder.setGoal({ isEnd: (n) => n.y >= 65, isValid: () => true, hasChanged: () => false });
  await w.tick(15);
  assert.deepStrictEqual([w.sent, w.bot._mcaPlaceHeld], [[], true]);
  shot = false;
  for (let i = 0; i < 20 && !w.stone; i++) await w.tick();
  assert.strictEqual(w.sent.length, 1);
  assert.ok(w.sent[0] >= 1, `pose à +${w.sent[0]}`);
  assert.strictEqual(w.bot._mcaPlaceHeld, false);
});
