'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { assessDrop, safeToDrop, isSpike, spikeFall, SPIKE_TOP } = require('./fallCheck');

// monde vertical simulé : map y → nom de bloc (colonne x=0,z=0)
function columnAt(col) {
  return (q) => {
    const name = col[q.y] || 'air';
    return { name, boundingBox: (name === 'air' || name === 'water' || name === 'lava' || name === 'cave_air') ? 'empty' : 'block' };
  };
}

test('assessDrop : sol dur à 4 d\'air → {depth:4, solid}', () => {
  const at = columnAt({ 5: 'stone' });               // air en 9..6, stone à 5
  const a = assessDrop(null, { x: 0, y: 9, z: 0 }, { blockAt: at });
  assert.deepStrictEqual(a, { depth: 4, surface: 'solid' });
});

test('assessDrop : eau en bas → water ; lave → lava ; rien → void', () => {
  assert.strictEqual(assessDrop(null, { x: 0, y: 9, z: 0 }, { blockAt: columnAt({ 6: 'water' }) }).surface, 'water');
  assert.strictEqual(assessDrop(null, { x: 0, y: 9, z: 0 }, { blockAt: columnAt({ 6: 'lava' }) }).surface, 'lava');
  assert.strictEqual(assessDrop(null, { x: 0, y: 9, z: 0 }, { blockAt: columnAt({}) }).surface, 'void');
});

test('safeToDrop : petite chute (5 blocs, ~3 HP) à pleine vie → OUI (joueur réel)', () => {
  // depth 4 → chute ~5 blocs → dégâts ~2 HP ≤ 10 (moitié de 20)
  assert.strictEqual(safeToDrop({ depth: 4, surface: 'solid' }, 20), true);
});

test('safeToDrop : chute ~13 blocs (~10 HP) à 20 PV → limite OUI ; à 12 PV → NON', () => {
  const a = { depth: 12, surface: 'solid' };          // chute 13 → 10 HP
  assert.strictEqual(safeToDrop(a, 20), true);        // 10 ≤ 10
  assert.strictEqual(safeToDrop(a, 12), false);       // 10 > 6
});

test('safeToDrop : eau = toujours oui, même blessé ; lave/vide/unknown = jamais', () => {
  assert.strictEqual(safeToDrop({ depth: 20, surface: 'water' }, 4), true);
  assert.strictEqual(safeToDrop({ depth: 2, surface: 'lava' }, 20), false);
  assert.strictEqual(safeToDrop({ depth: 24, surface: 'void' }, 20), false);
  assert.strictEqual(safeToDrop({ depth: 3, surface: 'unknown' }, 20), false);
});

test('safeToDrop (Massii) : PV < 75% → refus même pour une petite chute (sauf eau)', () => {
  assert.strictEqual(safeToDrop({ depth: 4, surface: 'solid' }, 14), false); // 14 < 15
  assert.strictEqual(safeToDrop({ depth: 4, surface: 'solid' }, 15), true);
  assert.strictEqual(safeToDrop({ depth: 10, surface: 'water' }, 6), true);  // eau = toujours ok
});

// ─── Une chute de 2 blocs ne fait AUCUN degat (Massii, live 27/07) ──────────────────────────────
// « Les bots doivent apprendre que s ils tombent de 2 blocs de hauteur c est pas grave, parce que
// des fois ils n avancent pas parce que c est 2 blocs de hauteur. » Le refus venait du garde
// `hp < 15` qui bloquait TOUTE chute volontaire — y compris celles a zero degat. En Minecraft les
// degats de chute commencent au-dela de 3 blocs : sauter 2 blocs est gratuit, meme a 1 PV.
test('safeToDrop : une chute SANS degat est toujours acceptee, meme blesse', () => {
  assert.strictEqual(safeToDrop({ depth: 1, surface: 'solid' }, 3), true);
  assert.strictEqual(safeToDrop({ depth: 2, surface: 'solid' }, 3), true);
  assert.strictEqual(safeToDrop({ depth: 2, surface: 'solid' }, 20), true);
});

test('safeToDrop : des qu il y a du degat, le garde PV reprend', () => {
  assert.strictEqual(safeToDrop({ depth: 3, surface: 'solid' }, 14), false);  // 1 degat, blesse
  assert.strictEqual(safeToDrop({ depth: 3, surface: 'solid' }, 20), true);
});

// ─── LA POINTE D UNE STALAGMITE (24/12, carteE16/NethBot1 4,81 et carteE21/NethBot3 3,3 : 16 et 12 PV d un coup) ───
test('stalagmite : la vraie pointe est reconnue, tournée vers le haut seulement, et ce n est pas un sol', () => {
  const registry = require('prismarine-registry')('1.21.4');
  const Block = require('prismarine-block')(registry);
  const d = registry.blocksByName.pointed_dripstone; const spikes = [];
  for (let s = d.minStateId; s <= d.maxStateId; s++) if (isSpike(Block.fromStateId(s, 0))) spikes.push(Block.fromStateId(s, 0));
  assert.deepStrictEqual(spikes.map((b) => [b.getProperties().thickness, b.getProperties().vertical_direction]), [['tip', 'up'], ['tip', 'up']], 'dans l eau ou non');
  assert.ok(spikes.every((b) => b.shapes[0][4] === SPIKE_TOP));
  assert.ok(![null, undefined, { name: 'pointed_dripstone' }, { name: 'stone' }].some(isSpike), 'état inconnu : comme avant');
  const at = (q) => (q.y === 5 ? spikes[0] : { name: 'air', boundingBox: 'empty' });
  assert.deepStrictEqual(assessDrop(null, { x: 0, y: 8, z: 0 }, { blockAt: at }), { depth: 3, surface: 'spike' });
});

test('stalagmite : trois blocs, gratuits ailleurs, en prennent cinq ; personne ne saute dessus, même en forme', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 9].map((n) => Math.ceil(spikeFall(n + 1 - SPIKE_TOP) - 3)), [1, 3, 5, 7, 17], 'PV perdus : ⌈2 × (chute − 1)⌉, règle du serveur');
  for (const depth of [0, 1, 2, 6]) assert.strictEqual(safeToDrop({ depth, surface: 'spike' }, 20), false);
});

test('safeToDrop : lave/vide restent refuses meme a faible profondeur', () => {
  assert.strictEqual(safeToDrop({ depth: 1, surface: 'lava' }, 20), false);
  assert.strictEqual(safeToDrop({ depth: 2, surface: 'void' }, 20), false);
});
