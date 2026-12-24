'use strict';
// POSE REFUSÉE PAR LE SERVEUR (23/12). mineflayer attend 5 s un changement de bloc qui ne viendra pas : une pose
// enchaînait jusqu'à 16 essais (aprp1/NethBot1 : 115 s debout avec son four en main ; carteB5/NethBot3 : 180 s).
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { placeBlockNear, placeAt } = require('./placeBlockNear');

const AIR = 'air';
const FULL = (n) => !/^(air|cave_air|water|lava|short_grass|poppy)$/.test(n);

/** Un bot dans un petit monde : `cells` = { 'x,y,z': nom } ; hors liste, air au-dessus de y 63, pierre dessous. */
function rig({ cells = {}, refuse = () => false, silent = false } = {}) {
  const w = Object.assign({}, cells);
  const calls = [];
  const nameAt = (p) => { const k = `${p.x},${p.y},${p.z}`; return k in w ? w[k] : (p.y >= 64 ? AIR : 'stone'); };
  const inv = [{ name: 'furnace', count: 3 }, { name: 'stone_pickaxe', count: 1 }];
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, width: 0.6, height: 1.8 },
    entities: {},
    inventory: { items: () => inv },
    registry: { itemsByName: {} },
    heldItem: null,
    equip: async (it) => { bot.heldItem = it; },
    blockAt: (p) => { const n = nameAt(p); return { name: n, boundingBox: FULL(n) ? 'block' : 'empty', position: new Vec3(p.x, p.y, p.z) }; },
    dig: async (b) => { w[`${b.position.x},${b.position.y},${b.position.z}`] = AIR; calls.push(['dig', b.name]); },
    placeBlock: async (ref, face) => {
      const at = ref.position.plus(face);
      calls.push(['place', ref.name, `${at.x},${at.y},${at.z}`]);
      if (refuse(ref, at)) return new Promise(() => {});            // le serveur se tait
      w[`${at.x},${at.y},${at.z}`] = bot.heldItem.name;
      if (silent) return new Promise(() => {});                     // posé, mais l'événement s'est perdu
      return undefined;
    },
  };
  return { bot, calls, w };
}

test('serveur muet : la pose rend la main après 4 refus, pas après 16', async () => {
  const { bot, calls } = rig({ refuse: () => true });
  const t0 = Date.now();
  const r = await placeBlockNear(bot, 'furnace', { placeMs: 20 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_space', 'la raison ne change jamais');
  assert.strictEqual(r.refused, 4);
  assert.strictEqual(calls.filter((c) => c[0] === 'place').length, 4);
  assert.ok(Date.now() - t0 < 1500);
});

test('un seul refus : la direction suivante est essayée', async () => {
  let n = 0;
  const { bot } = rig({ refuse: () => ++n === 1 });
  const r = await placeBlockNear(bot, 'furnace', { placeMs: 20 });
  assert.strictEqual(r.ok, true);
});

test('posé mais événement perdu : le bloc est là, c est une réussite', async () => {
  const { bot, calls } = rig({ silent: true });
  const r = await placeBlockNear(bot, 'furnace', { placeMs: 20 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(calls.filter((c) => c[0] === 'place').length, 1);
});

test('jamais accroché à un four, une table ou un coffre : un clic droit les ouvre', async () => {
  // Sol de la case Est = une table, Ouest = un coffre ; Sud = un four debout, sa case de tête est libre (passe 5).
  const { bot, calls } = rig({ cells: { '1,63,0': 'crafting_table', '-1,63,0': 'chest', '0,64,1': 'furnace', '0,64,-1': 'bedrock' } });
  const r = await placeBlockNear(bot, 'furnace', { placeMs: 20 });
  assert.strictEqual(r.ok, true);
  assert.ok(calls.filter((c) => c[0] === 'place').every((c) => !/table|chest|furnace/.test(c[1])), JSON.stringify(calls));
});

test('placeAt : case choisie, niche creusée puis four posé', async () => {
  const { bot, calls, w } = rig({ cells: { '0,64,1': 'stone' } });
  const r = await placeAt(bot, 'furnace', { cell: { x: 0, y: 64, z: 1 }, ref: { x: 0, y: 63, z: 1 }, face: { x: 0, y: 1, z: 0 }, dig: true }, { placeMs: 20 });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['dig', 'place']);
  assert.strictEqual(w['0,64,1'], 'furnace');
});

test('placeAt : refus du serveur → échec dit, en une fois', async () => {
  const { bot, calls } = rig({ refuse: () => true });
  const r = await placeAt(bot, 'furnace', { cell: { x: 1, y: 64, z: 0 }, ref: { x: 1, y: 63, z: 0 }, face: { x: 0, y: 1, z: 0 }, dig: false }, { placeMs: 20 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(calls.length, 1);
});

// carteD17/NethBot1 4,99 : trois fours posés sous un arc bandé.
test('une flèche arrive : le four attend qu elle passe, et l attente ne mange pas le délai de la pose', async () => {
  const { bot, calls } = rig();
  let asked = 0;
  bot._mcaPlaceReady = () => { asked++; return new Promise((r) => setTimeout(() => { calls.push(['passée']); r(); }, 60)); };
  const r = await placeBlockNear(bot, 'furnace', { placeMs: 20 });
  assert.deepStrictEqual([r.ok, asked, calls.map((c) => c[0])], [true, 1, ['passée', 'place']]);
});
