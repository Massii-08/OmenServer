'use strict';
// Creeper : partir tout de suite ou le frapper en sprint (creeperFight.js). 6 morts en 8 parties le 23/12.
const test = require('node:test');
const assert = require('node:assert');
const F = require('./creeperFight');

test('reachTo : de l œil à la boîte (3,3 blocs de centre à centre = 3 de portée), et plus loin si le creeper est en hauteur', () => {
  const me = { x: 0, y: 64, z: 0 };
  assert.ok(Math.abs(F.reachTo(me, { x: 3.3, y: 64, z: 0 }) - 3) < 1e-9);
  assert.ok(F.reachTo(me, { x: 3, y: 67, z: 0 }) > 3);
  assert.ok(F.reachTo(me, { x: 0.2, y: 64, z: 0 }) < 0.01, 'collé');
});

test('creeperMove : seul et armé → on lui fait face ; pas seul, sans arme ou blessé → on court', () => {
  const o = { dist: 5, seen: true, fusing: false, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true };
  assert.strictEqual(F.creeperMove(o), 'strike');
  assert.strictEqual(F.creeperMove({ ...o, alone: false }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, armed: false }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, hp: 5 }), 'run');
});

test('creeperMove : jamais de blocs à poser à moins de 5 blocs (carteC11, pausep1 : morts au pied du muret)', () => {
  const coince = { dist: 3.7, seen: true, fusing: false, armed: false, alone: true, hp: 20, route: () => null, blocks: true };
  assert.strictEqual(F.creeperMove(coince), 'strike', 'coincé et près : le repousser, même à la pioche');
  assert.strictEqual(F.creeperMove({ ...coince, dist: 6 }), 'wall');
  assert.strictEqual(F.creeperMove({ ...coince, dist: 6, blocks: false }), 'strike');
  for (const dist of [1, 2, 3, 4, 4.9]) for (const armed of [true, false]) for (const route of [() => null, () => ({})]) assert.notStrictEqual(F.creeperMove({ ...coince, dist, armed, route }), 'wall');
});

test('creeperMove : mèche trop avancée → on court si on peut ; caché → on l attend l arme sortie ; dans l eau → le pathfinder', () => {
  const o = { dist: 4, seen: true, fusing: true, fuseMs: 1000, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true };
  assert.strictEqual(F.creeperMove(o), 'run');
  assert.strictEqual(F.creeperMove({ ...o, fuseMs: 200 }), 'strike');
  assert.strictEqual(F.creeperMove({ ...o, seen: false, fusing: false }), 'watch');
  assert.strictEqual(F.creeperMove({ ...o, seen: false, fusing: false, armed: false }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, seen: false, fusing: false, armed: false, route: () => null }), 'watch');
  assert.strictEqual(F.creeperMove({ ...o, wet: true, route: () => null }), 'away');
});

test('strikeStep : il approche → charge à ≤ 4,8, coup à portée, puis à reculons le temps de recharger', () => {
  const at = (gap, o = {}) => F.strikeStep({ gap, reach: gap - 0.3, fusing: false, ready: true, room: true, ...o });
  assert.strictEqual(at(6), 'hold');
  assert.strictEqual(at(4.5), 'charge');
  assert.strictEqual(at(3.25), 'hit');
  assert.strictEqual(at(3.25, { ready: false }), 'back');
  assert.strictEqual(at(5, { ready: false }), 'hold');
  assert.strictEqual(at(6, { idleMs: 1200 }), 'charge', 'il reste planté : on y va');
  assert.strictEqual(at(3.25, { ready: false, room: false }), 'hold', 'dos au mur : on attend la recharge');
});

test('strikeStep : il gonfle → on recule au-delà de 7 blocs ; dos au mur, on le repousse tant que la mèche est jeune', () => {
  const at = (gap, o = {}) => F.strikeStep({ gap, reach: gap - 0.3, fusing: true, fuseMs: 200, ready: true, room: true, ...o });
  assert.strictEqual(at(3.2), 'hit', 'le coup le renvoie à 6 blocs : moins de souffle, ou mèche éteinte');
  assert.strictEqual(at(4.5), 'back');
  assert.strictEqual(at(4.5, { room: false }), 'charge');
  assert.strictEqual(at(4.5, { room: false, fuseMs: 1100 }), 'hold', 'trop tard : le plus loin possible');
});

test('drawFirst : surpris de près, on frappe avec ce qu on tient (changer d objet coûte 0,6 s)', () => {
  assert.strictEqual(F.drawFirst({ gap: 6, held: 'cobblestone', weapon: 'stone_sword', ready: true }), true);
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'cobblestone', weapon: 'stone_sword', ready: true }), false);
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'stone_pickaxe', weapon: 'stone_sword', ready: false }), true, 'elle vient de miner : rien à perdre');
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'stone_sword', weapon: 'stone_sword', ready: false }), false);
  assert.strictEqual(F.drawFirst({ gap: 4, held: null, weapon: null, ready: true }), false);
});

// carteB12/NethBot3, 9,10-9,38 : cinq murs de suite à 2,2-3,9 blocs, comptés bons, mort derrière le dernier.
test('exposed / wallHolds : un mur ne vaut que si pieds ET tête sont masqués, et le creeper à plus de 3 blocs', () => {
  const self = { x: 0.5, y: 64, z: 0.5 }; const foe = { x: 4.5, y: 64, z: 0.5 };
  const world = (cells) => (a, b) => { for (let i = 1; i < 80; i++) { const t = i / 80; const k = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t].map(Math.floor).join(','); if (cells.includes(k)) return false; } return true; };
  const open = (cells) => F.exposed({ self, foe, clear: world(cells) });
  assert.strictEqual(open([]), true);
  assert.strictEqual(open(['1,65,0']), true, 'la tête masquée, les pieds à découvert');
  assert.strictEqual(open(['1,64,0']), true, 'les pieds masqués, il voit la tête');
  assert.strictEqual(open(['1,64,0', '1,65,0']), false);
  assert.strictEqual(F.exposed({ self, foe: { x: 3.5, y: 64, z: 3.2 }, clear: world(['1,64,0', '1,65,0']) }), true, 'il est passé sur le côté');
  assert.strictEqual(F.wallHolds({ dist: 3.9, open: false }), true);
  assert.strictEqual(F.wallHolds({ dist: 2.6, open: false }), false);
  assert.strictEqual(F.wallHolds({ dist: 5, open: true }), false);
});

test('isDead : le corps d un creeper tué reste une seconde ; PV inconnus → vivant', () => {
  const m = []; m[9] = 0;
  assert.strictEqual(F.isDead({ metadata: m }), true);
  assert.strictEqual(F.isDead({ metadata: [] }), false);
  assert.strictEqual(F.isDead(null), false);
});
