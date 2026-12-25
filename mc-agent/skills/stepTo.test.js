'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { createStepper, coast, unsafe } = require('./stepTo');
const { world, miner, waitTicks, SOUTH, EAST } = require('../bench/monde');

const flatWorld = (x, y) => (y <= 9 ? 'stone' : null);

test('un pas à plat : 8 ticks au plus, arrêté sur la case, touche relâchée', async () => {
  const { bot, stop } = world(flatWorld, { yaw: EAST });
  const legs = createStepper(bot);
  const t0 = bot.ticks;
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  assert.strictEqual(await legs.arrive(), true);
  assert.ok(bot.ticks - t0 <= 9, `ticks=${bot.ticks - t0}`);
  assert.strictEqual(bot.keys.forward, false);
  await waitTicks(bot, 10);
  assert.ok(Math.abs(bot.entity.position.x - 1.5) <= 0.25, String(bot.entity.position));
  assert.deepStrictEqual(legs.end(), { n: 1, ok: 1, fail: {} });
  assert.strictEqual(bot.listenerCount('physicsTick') + bot.listenerCount('forcedMove'), 0);
  stop();
});

test('la marche de l escalier : il marche pendant que son sol est creusé et tombe pile dedans', async () => {
  const w = world((x, y, z) => (y <= 9 || x >= 2 ? 'stone' : null), { yaw: EAST });
  const legs = createStepper(w.bot);
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }, { down: 1 }), true);
  await waitTicks(w.bot, 12); w.set(1, 9, 0, null);
  assert.strictEqual(await legs.arrive(), true);
  await waitTicks(w.bot, 8);
  assert.strictEqual(w.bot.entity.position.y, 9);
  assert.strictEqual(w.bot.entity.onGround, true);
  legs.end(); w.stop();
});

test('un trou de deux ou trois blocs : il y tombe droit ; plus profond, ou de l eau au fond → refusé', async () => {
  for (const [depth, under, ok] of [[2, 'stone', true], [3, 'stone', true], [4, 'stone', false], [2, 'water', false], [3, 'lava', false]]) {
    const w = world((x, y, z) => { if (x !== 1 || z !== 0) return y <= 9 || x >= 2 ? 'stone' : null; return y > 9 - depth ? null : y === 9 - depth ? under : 'stone'; }, { yaw: EAST });
    const legs = createStepper(w.bot);
    assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }, { down: Math.min(depth, 3) }), ok, depth + under);
    if (ok) {
      assert.strictEqual(await legs.arrive(), true);
      await legs.land();
      assert.strictEqual(w.bot.entity.position.y, 10 - depth);
    }
    legs.end(); w.stop();
  }
});

test('la tête tourne d abord : pas un pas de côté ni en arrière avant de regarder sa case', async () => {
  const { bot, stop } = world(flatWorld, { yaw: SOUTH });
  const legs = createStepper(bot);
  legs.start({ x: 1, y: 10, z: 0 });
  let minX = 9; const see = () => { minX = Math.min(minX, bot.entity.position.x); }; bot.on('physicsTick', see);
  assert.strictEqual(await legs.arrive(), true);
  assert.ok(minX >= 0.49, String(minX));
  assert.ok(Math.abs(bot.entity.position.z - 0.5) < 0.25);
  legs.end(); stop();
});

test('refusé avant de partir : vide, lave ou eau à côté, sol brûlant, gravier au-dessus, case bouchée, diagonale, en l air, but d un autre', () => {
  const cases = {
    vide: { '1,9,0': null }, lave: { '2,10,0': 'lava' }, eau: { '1,11,1': 'water' }, 'eau dessus': { '1,12,0': 'water' }, magma: { '1,9,0': 'magma_block' },
    gravier: { '1,12,0': 'gravel' }, bouchée: { '1,11,0': 'stone' }, 'sol liquide': { '1,9,0': 'lava' },
  };
  for (const [name, blocks] of Object.entries(cases)) {
    const w = world((x, y, z) => { const k = `${x},${y},${z}`; return k in blocks ? blocks[k] : flatWorld(x, y); }, { yaw: EAST });
    const legs = createStepper(w.bot);
    assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false, name);
    assert.deepStrictEqual(w.bot.log, [], name);
    legs.end(); w.stop();
  }
  const w = world(flatWorld, { yaw: EAST });
  const legs = createStepper(w.bot);
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 1 }), false, 'diagonale');
  assert.strictEqual(legs.start({ x: 1, y: 9, z: 0 }), false, 'autre niveau');
  w.bot.pathfinder.goal = {}; assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false, 'un autre conduit'); w.bot.pathfinder.goal = null;
  w.bot.entity.onGround = false; assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false, 'en l air');
  legs.end(); w.stop();
});

test('sol sous la marche : creuser sa marche au-dessus du vide ou de la lave → refusé', () => {
  for (const under of [null, 'lava', 'water', 'magma_block']) {
    const w = world((x, y, z) => (x === 1 && y === 8 && z === 0 ? under : flatWorld(x, y)), { yaw: EAST });
    const legs = createStepper(w.bot);
    assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }, { down: 1 }), false, String(under));
    legs.end(); w.stop();
  }
});

test('coupé net, touche relâchée : jeton annulé, fuite, but posé, téléport, touche lâchée par un autre, eau qui arrive', async () => {
  for (const [name, act] of [
    ['cancelled', (o) => { o.token.cancelled = true; }],
    ['creeper', (o) => { o.busy = 'creeper'; }],
    ['goal', (o) => { o.bot.pathfinder.goal = {}; }],
    ['moved', (o) => { o.bot.entity.position = new Vec3(40.5, 10, 0.5); }],
    ['forced', (o) => { o.bot.emit('forcedMove'); }],
    ['keys', (o) => { o.bot.keys.back = true; }],
    ['released', (o) => { o.bot.keys.forward = false; }],
    ['liquid', (o) => { o.set(1, 10, 1, 'water'); }],
  ]) {
    const w = world(flatWorld, { yaw: EAST });
    const o = Object.assign(w, { token: { cancelled: false }, busy: null });
    const legs = createStepper(w.bot, { token: o.token, busy: () => o.busy });
    assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true, name);
    await waitTicks(w.bot, 2);
    assert.strictEqual(w.bot.keys.forward, true, name);
    act(o);
    assert.strictEqual(await legs.arrive(), false, name);
    assert.strictEqual(w.bot.keys.forward, false, name);
    const n = w.bot.log.length;
    await waitTicks(w.bot, 5);
    assert.strictEqual(w.bot.log.length, n, name + ' : on ne rappuie jamais');
    assert.deepStrictEqual(legs.end().fail, { [name]: 1 });
    w.stop();
  }
});

// Un pas coupé rend « non » et l'appelant repart aussitôt avec pathfinder : au milieu d'une pose, le bot marchait et le mur restait à moitié (24/12).
test('coupé par un muret qui se pose : arrive() attend qu il soit fini, puis le pas reprend', async () => {
  const w = world(flatWorld, { yaw: EAST });
  const legs = createStepper(w.bot, { busy: () => (w.bot._mcaCoverInFlight ? 'cover' : null) });
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  await waitTicks(w.bot, 2);
  let put, cut = null, refused = null;
  w.bot._mcaCoverInFlight = new Promise((r) => { put = r; });
  legs.arrive().then((v) => { cut = v; });
  await waitTicks(w.bot, 8);
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false);
  legs.arrive().then((v) => { refused = v; });
  await waitTicks(w.bot, 4);
  assert.deepStrictEqual([cut, refused, w.bot.keys.forward], [null, null, false], 'à l arrêt pendant la pose');
  w.bot._mcaCoverInFlight = null; put();
  await waitTicks(w.bot, 2);
  assert.deepStrictEqual([cut, refused], [false, false]);
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  assert.strictEqual(await legs.arrive(), true);
  legs.end(); w.stop();
});

// `mine` : la coquille tient elle-même la marche (`_mcaMoveHeld`).
test('il tient lui-même la marche (`mine`) : son propre verrou ne l empêche pas de faire son pas', async () => {
  const w = world(flatWorld, { yaw: EAST });
  w.bot._mcaMoveHeld = () => 'shell';
  const legs = createStepper(w.bot, { mine: 'shell' });
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  assert.strictEqual(await legs.arrive(), true);
  assert.deepStrictEqual(legs.end(), { n: 1, ok: 1, fail: {} });
  w.stop();
});

test('un autre prend la marche au milieu du pas : `mine` ne le couvre pas, il lâche la touche', async () => {
  const w = world(flatWorld, { yaw: EAST });
  let holder = 'shell';
  w.bot._mcaMoveHeld = () => holder;
  const legs = createStepper(w.bot, { mine: 'shell' });
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  await waitTicks(w.bot, 2);
  holder = 'creeper';
  assert.strictEqual(await legs.arrive(), false);
  assert.strictEqual(w.bot.keys.forward, false);
  assert.deepStrictEqual(legs.end().fail, { creeper: 1 });
  w.stop();
});

test('retenu par quelque chose d invisible → `still`, l appelant reprend pathfinder', async () => {
  const w = world(flatWorld, { yaw: EAST });
  const legs = createStepper(w.bot);
  legs.start({ x: 1, y: 10, z: 0 });
  w.bot.prependListener('physicsTick', () => { w.bot.entity.position = new Vec3(0.5, 10, 0.5); w.bot.entity.velocity = new Vec3(0, 0, 0); });
  assert.strictEqual(await legs.arrive(), false);
  assert.strictEqual(w.bot.keys.forward, false);
  assert.ok(legs.end().fail.still);
  w.stop();
});

test('un pas refusé après un pas réussi : arrive() dit non, jamais le oui du pas d avant', async () => {
  const w = world((x, y, z) => (x >= 2 && y === 9 ? null : flatWorld(x, y)), { yaw: EAST });
  const legs = createStepper(w.bot);
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), true);
  assert.strictEqual(await legs.arrive(), true);
  assert.strictEqual(await legs.arrive(), true, 'redemandé sur place : toujours oui');
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false);
  assert.strictEqual(await legs.arrive(), true, 'déjà dessus');
  assert.strictEqual(legs.start({ x: 2, y: 10, z: 0 }), false, 'vide devant');
  assert.strictEqual(await legs.arrive(), false);
  legs.end(); w.stop();
});

test('land : attend d être posé, et end() au milieu d un pas relâche tout', async () => {
  const w = world(flatWorld, { pos: [0.5, 11, 0.5], yaw: EAST });
  w.bot.entity.onGround = false;
  const legs = createStepper(w.bot);
  await legs.land();
  assert.strictEqual(w.bot.entity.onGround, true);
  legs.start({ x: 1, y: 10, z: 0 });
  await waitTicks(w.bot, 2);
  legs.end();
  assert.strictEqual(w.bot.keys.forward, false);
  w.stop();
});

test('faux bot (ni physique ni touches) : tout est refusé, rien ne plante', async () => {
  const bot = { entity: { position: { x: 0, y: 10, z: 0 }, yaw: 0 }, blockAt: () => null };
  const legs = createStepper(bot);
  await legs.land();
  assert.strictEqual(legs.start({ x: 1, y: 10, z: 0 }), false);
  assert.strictEqual(await legs.arrive(), false);
  assert.deepStrictEqual(legs.end(), { n: 0, ok: 0, fail: {} });
});

test('coast : l élan restant (frottement du sol), et unsafe dit pourquoi', () => {
  assert.ok(Math.abs(coast(0, 0.1) - 0.22) < 0.01);
  assert.strictEqual(coast(-1, 0), -1);
  assert.strictEqual(unsafe(() => null, 0, 0, 0), 'unknown');
});

// ─── L ESCALIER ENTIER, AVEC LA VRAIE PHYSIQUE ─────────────────────────────────────────────────────────────────
const { descendDiagonal } = require('./descendDiagonal');

test('douze marches sans pathfinder : trois blocs creusés par marche, moins de 45 ticks, aucune chute, touche relâchée', async () => {
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const w = world((x, y, z) => (y <= 39 || (y <= 45 && (x || z)) ? 'stone' : null), { pos: [0.5, 40, 0.5], yaw });
    const bot = miner(w);
    let fall = 0; let y0 = 40; bot.on('physicsTick', () => { const e = bot.entity; if (e.onGround) { fall = Math.max(fall, y0 - e.position.y); y0 = e.position.y; } });
    const t0 = bot.ticks;
    const r = await descendDiagonal(bot, { targetY: 28, maxDepth: 20, maxTurns: 6 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(bot.gotos, 0, JSON.stringify(r));
    assert.strictEqual(bot.dug.length, 36);
    assert.ok((bot.ticks - t0) / 12 < 45, `ticks par marche : ${(bot.ticks - t0) / 12}`);
    assert.strictEqual(Math.round(fall), 1);
    assert.strictEqual(bot.keys.forward, false);
    assert.strictEqual(bot.listenerCount('physicsTick'), 1);
    w.stop();
  }
});

test('toit de grotte, vraie physique : à plat puis en bas, sans chute ni pathfinder', async () => {
  const w = world((x, y, z) => ((y <= 39 && !(y <= 38 && x <= 3)) || (y > 39 && y <= 45 && (x || z)) ? 'stone' : null), { pos: [0.5, 40, 0.5], yaw: SOUTH });
  const bot = miner(w);
  const r = await descendDiagonal(bot, { targetY: 34, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(bot.gotos, 0, JSON.stringify(r));
  assert.strictEqual(r.holes.flat, 3);
  w.stop();
});

test('tunnel à plat puis en pente, vraie physique : pathfinder jamais appelé, 34 et 46 ticks par bloc au plus', async () => {
  const { tunnelTo } = require('./tunnelTo');
  for (const [target, n, max] of [[{ x: 14, y: 40, z: 0 }, 11, 34], [{ x: 0, y: 40, z: -14 }, 11, 34], [{ x: 14, y: 28, z: 0 }, 11, 46]]) {
    const w = world((x, y, z) => (y <= 39 || (y <= 45 && (x || z)) ? 'stone' : null), { pos: [0.5, 40, 0.5], yaw: SOUTH });
    const bot = miner(w);
    const t0 = bot.ticks;
    const r = await tunnelTo(bot, target, { maxSteps: 60 });
    const per = (bot.ticks - t0) / n;
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(bot.gotos, 0, JSON.stringify(r));
    assert.ok(per < max, 'ticks par bloc : ' + per);
    assert.strictEqual(bot.keys.forward, false);
    assert.strictEqual(bot.listenerCount('physicsTick'), 0);
    w.stop();
  }
});

test('galerie : couloir, branches latérales et serpentin suivent leur front sans pathfinder dans le couloir, 34 ticks par bloc au plus', async () => {
  const { branchMine } = require('./branchMine');
  const rock = (x, y, z) => (y <= 39 || (y <= 45 && (x || z)) ? 'stone' : null);
  // Couloir droit de 12 blocs, dans deux caps.
  for (const heading of [{ dx: 1, dz: 0 }, { dx: 0, dz: -1 }]) {
    const w = world(rock, { pos: [0.5, 40, 0.5], yaw: SOUTH });
    const bot = miner(w);
    const t0 = bot.ticks;
    const r = await branchMine(bot, { targetY: 40, mainLength: 12, branchSpacing: 99, heading, sealCaves: false, approachTimeoutMs: 500 });
    const per = (bot.ticks - t0) / 12;
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(bot.gotos, 0, JSON.stringify(r));
    assert.strictEqual(bot.dug.length, 24);
    assert.ok(per < 34, 'ticks par bloc : ' + per);
    assert.ok(Math.abs(bot.entity.position.x - 0.5) + Math.abs(bot.entity.position.z - 0.5) >= 10, String(bot.entity.position));
    assert.strictEqual(bot.keys.forward, false);
    assert.strictEqual(bot.listenerCount('physicsTick'), 0);
    w.stop();
  }
  // Serpentin : quatre virages au moins, et toujours aucun appel à pathfinder (au coude il arrive avant de creuser).
  const w = world(rock, { pos: [0.5, 40, 0.5], yaw: SOUTH });
  const bot = miner(w);
  let k = 0; const rng = () => [0.1, 0.9, 0.2, 0.7][k++ % 4];
  const r = await branchMine(bot, { targetY: 40, mainLength: 30, serpentine: true, heading: { dx: 1, dz: 0 }, sealCaves: false, rng, approachTimeoutMs: 500 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(bot.gotos, 0, JSON.stringify(r));
  assert.ok(r.legs.ok >= 25, JSON.stringify(r.legs));
  w.stop();
});

test('index.js : le pas direct sait qui tient les jambes ; escalier, tunnel et galerie disent leurs pas', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(src.includes('bot._mcaMoveHeld = () => escapeMaster() || handBusy()'));
  assert.ok(src.includes("emit({ type: 'steps', skill, n: r.legs.n"));
  assert.ok(src.includes("saySteps('stair', r)") && src.includes("saySteps('tunnel', await _tunnelToRaw(") && src.includes("saySteps('gallery', await _branchMineRaw("));
  assert.ok(src.includes("type: 'stair_holes'"));
});
