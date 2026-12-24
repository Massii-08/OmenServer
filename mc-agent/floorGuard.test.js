'use strict';
// Le bloc qui nous porte au-dessus d'un gouffre (floorGuard.js). Vraie physique ; le câblage est dans index.floorguard.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { floorDrop, guardFloorDig, guardFloorMoves, HOLD_MS } = require('./floorGuard');
const { world, miner, waitTicks, SOUTH } = require('./bench/monde');

/** Plancher de `thick` blocs (y 9 et dessous) au-dessus d'un vide ; `more` : { 'x,y,z': nom | null }. */
const floor = (thick, more = {}, bottom = -45) => (x, y, z) => { const k = `${x},${y},${z}`; if (k in more) return more[k]; return (y <= 9 && y > 9 - thick) || y <= bottom ? 'stone' : null; };
function scene(solid, opts) {
  const w = world(solid, opts);
  const bot = miner(w);
  const events = [];
  assert.strictEqual(guardFloorDig(bot, { emit: (e) => events.push(e) }), true);
  return Object.assign(w, { events, b: (x, y, z) => bot.blockAt(new Vec3(x, y, z)) });
}
const refuses = (p) => assert.rejects(p, /^Error: void_below$/);

test('une dalle épaisse : il descend à la hauteur du minerai et le prend à plat ; une dalle mince : du dessus, à côté', async () => {
  const deep = scene(floor(2, { '0,9,0': 'iron_ore', '0,8,0': null }));
  await deep.bot.dig(deep.b(0, 9, 0));
  await waitTicks(deep.bot, 20);
  assert.strictEqual(deep.bot.entity.position.y, 9);
  assert.strictEqual(deep.bot.dug.length, 2);
  assert.deepStrictEqual(deep.bot.dug[1], [0, 9, 0]);
  assert.strictEqual(deep.bot.keys.forward, false);
  deep.stop();
  const thin = scene(floor(1, { '0,9,0': 'iron_ore' }));
  await thin.bot.dig(thin.b(0, 9, 0));
  await waitTicks(thin.bot, 20);
  assert.strictEqual(thin.bot.entity.position.y, 10);
  assert.deepStrictEqual(thin.bot.dug, [[0, 9, 0]]);
  assert.deepStrictEqual(thin.events, [{ type: 'dig_refused_void', block: 'iron_ore', depth: 24, on: 'void', aside: true }]);
  thin.stop();
});

test('de la pierre, ou quelqu un qui conduit : refusé net, sans bouger ; une fois dit, 30 s de silence', async () => {
  for (const [name, block, set] of [
    ['pierre', 'stone', () => {}],
    ['trajet', 'iron_ore', (b) => { b.pathfinder.goal = {}; }],
    ['fuite', 'iron_ore', (b) => { b._mcaMoveHeld = () => 'creeper'; }],
    ['touche', 'iron_ore', (b) => { b.keys.left = true; }],
  ]) {
    const s = scene(floor(1, { '0,9,0': block }));
    set(s.bot);
    const log = s.bot.log.length;
    await refuses(s.bot.dig(s.b(0, 9, 0)));
    s.bot.keys.left = false;
    await refuses(s.bot.dig(s.b(0, 9, 0)));
    assert.deepStrictEqual(s.bot.dug, [], name);
    assert.strictEqual(s.bot.log.length, log, name + ' : aucune touche');
    assert.deepStrictEqual(s.events.map((e) => e.aside), [false], name);
    assert.strictEqual(s.bot._mcaFloor.left(s.b(0, 9, 0)), true, name);
    s.stop();
  }
});

test('trois blocs de chute et l eau restent libres : descente, puits et abri creusent comme avant', async () => {
  for (const [name, more] of [['roche', {}], ['trois', { '0,8,0': null, '0,7,0': null }], ['eau', { '0,8,0': null, '0,7,0': null, '0,6,0': null, '0,5,0': null, '0,4,0': 'water' }]]) {
    const s = scene(floor(name === 'eau' ? 8 : 5, Object.assign({ '0,9,0': 'iron_ore' }, more)));
    await s.bot.dig(s.b(0, 9, 0));
    assert.deepStrictEqual(s.bot.dug, [[0, 9, 0]], name);
    assert.deepStrictEqual(s.events, [], name);
    s.stop();
  }
});

test('chute qui coûte : selon les PV pour la pierre ; un minerai, lui, se prend de côté dès qu elle ferait mal', async () => {
  const six = { '0,8,0': null, '0,7,0': null, '0,6,0': null, '0,5,0': null, '0,4,0': null };          // six blocs de chute, trois de dégâts
  const fit = scene(floor(8, six));
  await fit.bot.dig(fit.b(0, 9, 0));
  assert.deepStrictEqual(fit.events, []);
  fit.stop();
  const hurt = scene(floor(8, six));
  hurt.bot.health = 9;
  await refuses(hurt.bot.dig(hurt.b(0, 9, 0)));
  hurt.stop();
  const ore = scene(floor(8, Object.assign({ '0,9,0': 'iron_ore' }, six)));
  await ore.bot.dig(ore.b(0, 9, 0));
  await waitTicks(ore.bot, 20);
  assert.strictEqual(ore.bot.entity.position.y, 9);
  assert.strictEqual(ore.events[0].aside, true);
  ore.stop();
});

// carteE16/NethBot1 4,81 (24/12) : la grotte sous le minerai qu'il casse, une stalagmite neuf blocs plus bas : 20 PV → 4. Sur la pierre, six.
test('une stalagmite sous le bloc qui le porte : jamais de la pierre, un minerai se prend de côté ; juste dessous, elle ne coûte rien', async () => {
  const over = (gap, more) => { const m = { ...more }; for (let y = 8; y > 8 - gap; y--) m[`0,${y},0`] = null; m[`0,${8 - gap},0`] = 'pointed_dripstone'; return scene(floor(12, m)); };
  for (const gap of [2, 8]) {
    const rock = over(gap);
    await refuses(rock.bot.dig(rock.b(0, 9, 0)));
    assert.deepStrictEqual(rock.events, [{ type: 'dig_refused_void', block: 'stone', depth: gap, on: 'spike', aside: false }]);
    rock.stop();
    const ore = over(gap, { '0,9,0': 'iron_ore' });
    await ore.bot.dig(ore.b(0, 9, 0));
    await waitTicks(ore.bot, 20);
    assert.deepStrictEqual([ore.bot.entity.position.y >= 9, ore.events[0].aside, ore.bot.dug.slice(-1)[0]], [true, true, [0, 9, 0]]);
    ore.stop();
  }
  const low = over(0);
  assert.strictEqual(floorDrop(low.bot, low.b(0, 9, 0)), null, 'un bloc de chute : 1 PV');
  low.stop();
});

test('lave, colonne pas chargée, gravier suspendu dessous : non ; gravier posé sur du dur : oui', () => {
  const drop = (more, bottom) => { const s = scene(floor(1, more, bottom)); const d = floorDrop(s.bot, s.b(0, 9, 0)); s.stop(); return d && [d.surface, d.ok]; };
  assert.deepStrictEqual(drop({ '0,8,0': 'lava' }), ['lava', false]);
  assert.deepStrictEqual(drop({ '0,7,0': undefined }), ['unknown', false]);
  assert.deepStrictEqual(drop({ '0,8,0': 'gravel' }), ['void', false]);
  assert.deepStrictEqual(drop({ '0,8,0': 'gravel', '0,7,0': 'stone' }), null);
});

test('au bord : un autre appui suffit, sauf si son centre est sur le bloc ; en plein saut, le bloc le porte encore', () => {
  const s = scene(floor(1));
  const at = (x, y, z) => { s.bot.entity.position = new Vec3(x, y, z); return !!floorDrop(s.bot, s.b(0, 9, 0)); };
  assert.strictEqual(at(1.2, 10, 0.5), false, 'il déborde dessus, son centre est à côté');
  assert.strictEqual(at(0.8, 10, 0.5), true, 'centre dessus, un bout à côté');
  assert.strictEqual(at(0.5, 11.2, 0.5), true, 'en plein saut');
  assert.strictEqual(at(2.5, 10, 0.5), false);
  s.set(1, 9, 0, null);
  assert.strictEqual(at(1.2, 10, 0.5), true, 'il ne tient plus que par le bord');
  s.bot.entity.isInWater = true;
  assert.strictEqual(at(0.5, 10, 0.5), false, 'dans l eau on nage');
  s.stop();
});

test('il marche sur le bloc qu il est en train de casser : le coup s arrête, il ne tombe pas', async () => {
  const s = scene(floor(1, { '2,9,0': 'iron_ore' }), { yaw: -Math.PI / 2 });
  const p = refuses(s.bot.dig(s.b(2, 9, 0)));
  await waitTicks(s.bot, 3);
  s.bot.entity.position = new Vec3(2.5, 10, 0.5);
  await p;
  await waitTicks(s.bot, 30);
  assert.strictEqual(s.bot.entity.position.y, 10);
  assert.strictEqual(s.bot.targetDigBlock, null);
  assert.strictEqual(s.bot._mcaFloor.left(s.b(2, 9, 0)), true);
  s.bot.entity.position = new Vec3(3.5, 10, 0.5);                              // passé : il peut le prendre d'ici
  assert.strictEqual(s.bot._mcaFloor.left(s.b(2, 9, 0)), false);
  await s.bot.dig(s.b(2, 9, 0));
  assert.deepStrictEqual(s.bot.dug, [[2, 9, 0]]);
  s.stop();
});

test('un autre se met à creuser ou à conduire pendant le pas de côté : on ne lui coupe rien', async () => {
  const s = scene(floor(1, { '0,9,0': 'iron_ore' }));
  const p = assert.rejects(s.bot.dig(s.b(0, 9, 0)), /Digging aborted: taken/);
  await waitTicks(s.bot, 2);
  const other = s.b(-1, 9, -1);
  s.bot.targetDigBlock = other;
  await p;
  assert.strictEqual(s.bot.targetDigBlock, other);
  assert.deepStrictEqual(s.bot.dug, []);
  s.stop();
});

test('pathfinder : le bloc refusé lui est interdit 30 s, en trajet seulement ; les autres jamais', async () => {
  const { Movements } = require('mineflayer-pathfinder');
  const s = scene(floor(1));
  const moves = new Movements(s.bot);
  assert.strictEqual(guardFloorMoves(moves, s.bot), true);
  assert.strictEqual(guardFloorMoves(moves, s.bot), false, 'une seule règle');
  await refuses(s.bot.dig(s.b(0, 9, 0)));
  const cost = (x) => moves.exclusionBreak(s.b(x, 9, 0));
  assert.strictEqual(cost(0), 0, 'à l arrêt, collectBlock doit entendre le refus');
  s.bot.pathfinder.goal = {};
  assert.deepStrictEqual([cost(0), cost(1)], [100, 0]);
  await waitTicks(s.bot, HOLD_MS / 50 + 2);
  assert.strictEqual(cost(0), 0);
  s.stop();
});

test('un escalier de douze marches et un puits d abri passent sans un refus', async () => {
  const { descendDiagonal } = require('./skills/descendDiagonal');
  const { mineDown } = require('./skills/mineDown');
  const rock = (x, y, z) => (y <= 39 || (y <= 45 && (x || z)) ? 'stone' : null);
  const s = scene(rock, { pos: [0.5, 40, 0.5], yaw: SOUTH });
  const r = await descendDiagonal(s.bot, { targetY: 28, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([s.bot.dug.length, s.bot.gotos, s.events.length], [36, 0, 0]);
  s.stop();
  const pit = scene(rock, { pos: [0.5, 40, 0.5] });
  assert.deepStrictEqual(await mineDown(pit.bot, { count: 3, land: {}, digTimeoutMs: 15000 }), { ok: true, dug: 3 });
  assert.deepStrictEqual([pit.bot.entity.position.y, pit.events.length], [37, 0]);
  pit.stop();
});

test('faux bots sans physique : l enveloppe laisse passer', async () => {
  const dug = [];
  const bot = { dig: async (b) => { dug.push(b.name); }, entity: { position: { x: 0, y: 5, z: 0 } }, blockAt: () => null };
  assert.strictEqual(guardFloorDig(bot), true);
  assert.strictEqual(guardFloorDig(bot), false);
  await bot.dig({ name: 'stone', position: new Vec3(3, 5, 0) });
  await bot.dig({ name: 'dirt' });
  assert.deepStrictEqual(dug, ['stone', 'dirt']);
  assert.strictEqual(guardFloorDig(null), false);
});
