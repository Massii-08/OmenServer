'use strict';
// REJOINDRE UN COÉQUIPIER AU FOND (25/12, joinDeep.js) : à qui demander le /tpa, et pourquoi pas. Le câblage : index.joindeep.test.js.
const test = require('node:test');
const assert = require('node:assert');
const { pickDeepMate, headingAway } = require('./joinDeep');

const NOW = 1_000_000;
const me = (o) => Object.assign({ x: 0, y: 70, z: 0, hp: 20, worn: 4, food: 20, inv: { iron_pickaxe: 1, bread: 3 } }, o);
const mate = (o) => Object.assign({ name: 'NethBot2', role: 'worker', x: 90, y: -53, z: 40, at: NOW - 20_000 }, o);
const ask = (o = {}) => pickDeepMate(Object.assign({ self: me(), selfName: 'NethBot1', mates: [mate()], now: NOW }, o));
const whyMate = (m, o) => ask(Object.assign({ mates: [mate(m)] }, o)).why;
const whyMe = (s) => ask({ self: me(s) }).why;

test('siteD15 : NethBot2 au fond, NethBot1 en surface et équipé → c est à lui qu on demande', () => {
  const r = ask();
  assert.strictEqual(r.mate.name, 'NethBot2');
  assert.strictEqual(r.why, undefined);
});

test('un coéquipier qu on ne rejoint pas, et la raison', () => {
  assert.strictEqual(ask({ mates: [] }).why, 'no_mate');
  assert.strictEqual(ask({ mates: undefined }).why, 'no_mate');
  assert.strictEqual(whyMate({ at: NOW - 90_000 }), 'no_mate', 'vu il y a 90 s : trop vieux');
  assert.strictEqual(whyMate({ at: NOW - 89_999 }), undefined);
  assert.strictEqual(whyMate({ role: 'mapper' }), 'no_mate');
  assert.strictEqual(whyMate({ name: 'NethBot1' }), 'no_mate', 'moi-même');
  assert.strictEqual(whyMate({ y: -19 }), 'no_mate');
  assert.strictEqual(whyMate({ y: undefined }), 'no_mate', 'hauteur jamais publiée');
  assert.strictEqual(whyMate({ pinned: 'hurt' }), 'pinned');
  assert.strictEqual(ask({ mates: [null, mate()] }).mate.name, 'NethBot2');
});

test('au moins 40 blocs plus bas que moi : 39, l escalier arrive presque aussi vite', () => {
  assert.strictEqual(ask({ self: me({ y: 19 }), mates: [mate({ y: -20 })] }).why, 'not_lower');
  assert.strictEqual(ask({ self: me({ y: 20 }), mates: [mate({ y: -20 })] }).mate.y, -20);
  assert.strictEqual(whyMe({ y: -53 }), 'not_lower', 'déjà en bas');
});

test('un lieu à éviter : c est sa position à lui qui est jugée, le suivant est pris', () => {
  const nest = (p) => p.x === 90 && p.y === -53 && p.z === 40;
  assert.strictEqual(ask({ avoid: nest }).why, 'avoid');
  assert.strictEqual(ask({ avoid: nest, mates: [mate(), mate({ name: 'NethBot3', x: 200, at: NOW - 80_000 })] }).mate.name, 'NethBot3');
});

test('essayé en vain : une minute avant de redemander au même, l autre tout de suite', () => {
  const rest = new Map([['NethBot2', NOW - 59_999]]);
  assert.strictEqual(ask({ rest }).why, 'rest');
  assert.strictEqual(ask({ rest, mates: [mate(), mate({ name: 'NethBot3', at: NOW - 80_000 })] }).mate.name, 'NethBot3');
  assert.strictEqual(ask({ rest: new Map([['NethBot2', NOW - 60_000]]) }).mate.name, 'NethBot2');
});

test('ce qui me manque à moi : 14 PV, trois pièces de fer, une pioche, de quoi manger', () => {
  assert.deepStrictEqual([whyMe({ hp: 13.9 }), whyMe({ hp: 14 }), whyMe({ hp: undefined })], ['hp', undefined, 'hp']);
  assert.deepStrictEqual([whyMe({ worn: 2 }), whyMe({ worn: 3 })], ['armor', undefined]);
  assert.deepStrictEqual([whyMe({ food: 13, inv: { iron_pickaxe: 1 } }), whyMe({ food: 14, inv: { iron_pickaxe: 1 } }), whyMe({ food: 3 })], ['food', undefined, undefined]);
});

test('la pioche : fer ou mieux, ou de quoi la faire sur place (les mêmes 3 lingots, bâtons et table que la chaîne)', () => {
  const pick = (inv) => whyMe({ inv });
  assert.strictEqual(pick({ stone_pickaxe: 2 }), 'pick');
  assert.strictEqual(pick({ diamond_pickaxe: 1 }), undefined);
  assert.strictEqual(pick({ iron_ingot: 3, stick: 2, crafting_table: 1 }), undefined);
  assert.strictEqual(pick({ iron_ingot: 3, oak_planks: 6 }), undefined, 'deux planches pour les bâtons, quatre pour la table');
  assert.strictEqual(pick({ iron_ingot: 2, stick: 2, crafting_table: 1 }), 'pick');
  assert.strictEqual(pick({ iron_ingot: 3, stick: 2 }), 'pick', 'ni table ni planches');
});

test('la raison dite est celle qui a compté : personne au fond, puis le coéquipier, puis moi', () => {
  const naked = me({ worn: 0 });
  assert.strictEqual(ask({ self: naked, mates: [] }).why, 'no_mate');
  assert.strictEqual(ask({ self: naked }).why, 'armor');
  assert.strictEqual(ask({ mates: [mate({ y: 60 }), mate({ name: 'NethBot3', pinned: 'sealed' })] }).why, 'pinned', 'celle du plus près de convenir');
});

test('deux au fond : la présence la plus fraîche, puis le plus profond', () => {
  const b3 = (o) => mate(Object.assign({ name: 'NethBot3' }, o));
  assert.strictEqual(ask({ mates: [mate(), b3({ at: NOW - 5_000, y: -30 })] }).mate.name, 'NethBot3');
  assert.strictEqual(ask({ mates: [mate(), b3({ at: NOW - 20_000, y: -58 })] }).mate.name, 'NethBot3');
  assert.strictEqual(ask({ mates: [mate(), b3({ at: NOW - 20_000, y: -40 })] }).mate.name, 'NethBot2');
});

test('la galerie tourne le dos au coéquipier le plus proche, à moins de 24 blocs', () => {
  const p = { x: 0, y: -53, z: 0 };
  assert.deepStrictEqual(headingAway(p, [{ x: 10, y: -53, z: 3 }]), { dx: -1, dz: 0 });
  assert.deepStrictEqual(headingAway(p, [{ x: 2, y: -50, z: -9 }]), { dx: 0, dz: 1 });
  assert.deepStrictEqual(headingAway(p, [{ x: -20, y: -53, z: 0 }, { x: 0, y: -53, z: 6 }]), { dx: 0, dz: -1 }, 'le plus proche des deux');
  assert.strictEqual(headingAway(p, [{ x: 24, y: -53, z: 0 }]), null);
  assert.strictEqual(headingAway(p, [{ x: 0, y: -10, z: 3 }]), null, 'quarante blocs au-dessus : il ne creuse pas ici');
  assert.strictEqual(headingAway(p, []), null);
});

test('posé sur le même bloc que lui (/tpa) : l opposé de son regard, le /tpa m a donné le même', () => {
  const p = { x: 0.4, y: -53, z: 0.4 };
  assert.deepStrictEqual(headingAway(p, [{ x: 0.5, y: -53, z: 0.5, yaw: 0 }]), { dx: 0, dz: 1 }, 'il regarde au nord');
  assert.deepStrictEqual(headingAway(p, [{ x: 0.5, y: -53, z: 0.5, yaw: -Math.PI / 2 }]), { dx: -1, dz: 0 }, 'il regarde à l est');
});
