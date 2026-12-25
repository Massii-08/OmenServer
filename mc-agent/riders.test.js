'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { followRiders } = require('./riders');

// Doublure de mineflayer 4.37.1 : mêmes mises à jour de vehicle / passengers que lib/plugins/entities.js
// (un set_passengers qui raccourcit la liste ne détache personne, et rien ne nettoie à la disparition).
function fakeBot() {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entities = {};
  const get = (id) => bot.entities[id] || (bot.entities[id] = { id, position: new Vec3(0, 0, 0), passengers: [] });
  bot.add = (id, name, pos, height) => Object.assign(get(id), { name, height, position: new Vec3(...pos) });
  bot.entity = bot.add(1, 'player', [0, 64, 0], 1.8);
  const link = (p, v) => {
    if (p.vehicle) p.vehicle.passengers.splice(p.vehicle.passengers.indexOf(p), 1);
    p.vehicle = v;
    if (v) v.passengers.push(p);
  };
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    const list = passengers.map(get);
    for (const p of list) link(p, bot.entities[entityId]);
  });
  bot._client.on('attach_entity', ({ entityId, vehicleId }) => {
    const p = get(entityId);
    link(p, get(vehicleId));
    bot.emit('entityAttach', p, p.vehicle);
  });
  bot.ride = (mount, ...riders) => bot._client.emit('set_passengers', { entityId: mount, passengers: riders });
  bot.move = (id, x, y, z) => { bot.entities[id].position.set(x, y, z); bot.emit('entityMoved', bot.entities[id]); };
  return bot;
}

test('le cas du 25/12 : le bébé zombie suit la poule à chaque pas, dans le même Vec3', () => {
  const bot = fakeBot();
  followRiders(bot);
  const zombie = bot.add(2, 'zombie', [161.5, -26, 8.5], 0.975);
  const hen = bot.add(3, 'chicken', [161.5, -26, 8.5], 0.7);
  const kept = zombie.position;
  bot.ride(3, 2);
  for (const p of [[165, -32, 4], [178, -33, 7]]) {
    bot.move(3, ...p);
    const gap = zombie.position.distanceTo(hen.position);
    assert.ok(gap < 1, `zombie à ${gap} blocs de la poule`);
  }
  assert.strictEqual(zombie.position, kept);
  assert.deepStrictEqual([zombie.position.x, zombie.position.y, zombie.position.z], [178, -33 + 0.7 * 0.75, 7]);
});

test('monté après être apparu : placé tout de suite, et entityMoved est émis pour lui', () => {
  const bot = fakeBot();
  followRiders(bot);
  const moved = [];
  bot.on('entityMoved', (e) => moved.push(e.id));
  const skel = bot.add(2, 'skeleton', [0, 70, 0], 1.99);
  bot.add(3, 'spider', [10, 64, 10]);                    // hauteur inconnue : 0,5
  bot.ride(3, 2);
  assert.deepStrictEqual([skel.position.x, skel.position.y, skel.position.z], [10, 64.5, 10]);
  assert.deepStrictEqual(moved, [2]);
});

test('descendu (set_passengers sans lui) : il ne suit plus, et la monture ne porte plus personne', () => {
  const bot = fakeBot();
  followRiders(bot);
  const zombie = bot.add(2, 'zombie', [0, 64, 0], 0.975);
  const hen = bot.add(3, 'chicken', [0, 64, 0], 0.7);
  bot.ride(3, 2);
  bot.ride(3);
  assert.ok(!zombie.vehicle);
  assert.strictEqual(hen.passengers.length, 0);
  bot.move(3, 20, 64, 0);
  assert.strictEqual(zombie.position.x, 0);
});

test('disparitions : la monture ou le cavalier partis, plus de lien', () => {
  const bot = fakeBot();
  followRiders(bot);
  const zombie = bot.add(2, 'zombie', [0, 64, 0]);
  const hen = bot.add(3, 'chicken', [0, 64, 0], 0.7);
  bot.ride(3, 2);
  bot.emit('entityGone', zombie);
  assert.strictEqual(hen.passengers.length, 0, 'la poule redevient une proie');
  bot.ride(3, 2);
  bot.emit('entityGone', hen);
  assert.ok(!zombie.vehicle);
});

test('pile de deux : le passager du passager suit aussi', () => {
  const bot = fakeBot();
  followRiders(bot);
  const top = bot.add(2, 'skeleton', [0, 64, 0], 2);
  bot.add(3, 'zombie', [0, 64, 0], 1);
  bot.add(4, 'spider', [0, 64, 0], 0.9);
  bot.ride(3, 2);
  bot.ride(4, 3);
  bot.move(4, 30, 64, 30);
  assert.deepStrictEqual([top.position.x, top.position.z], [30, 30]);
  assert.ok(Math.abs(top.position.y - (64 + 0.9 * 0.75 + 0.75)) < 1e-9);
});

test('deux entités qui se portent l’une l’autre : pas de boucle sans fin', () => {
  const bot = fakeBot();
  followRiders(bot);
  const a = bot.add(2, 'zombie', [0, 64, 0], 1);
  const b = bot.add(3, 'zombie', [0, 64, 0], 1);
  a.passengers.push(b); b.passengers.push(a);
  let n = 0;
  bot.on('entityMoved', () => n++);
  bot.move(2, 5, 64, 5);
  assert.ok(n <= 5, `${n} événements`);
});

test('bot passager d’un bateau : sa position n’est pas touchée', () => {
  const bot = fakeBot();
  followRiders(bot);
  bot.add(2, 'oak_boat', [0, 62, 0], 0.5625);
  bot.ride(2, 1);
  bot.move(2, 8, 62, 8);
  assert.deepStrictEqual([bot.entity.position.x, bot.entity.position.y], [0, 64]);
});

test('une laisse (attach_entity en 1.21.4) n’est pas une monture : la bête reste où elle est', () => {
  const bot = fakeBot();
  followRiders(bot);
  const llama = bot.add(2, 'trader_llama', [3, 64, 0], 1.87);
  bot.add(3, 'wandering_trader', [0, 64, 0], 1.95);
  bot._client.emit('attach_entity', { entityId: 2, vehicleId: 3 });
  bot.move(3, 10, 64, 10);
  assert.deepStrictEqual([llama.position.x, llama.position.z], [3, 0]);
});

test('deux installations : les écouteurs ne sont posés qu’une fois', () => {
  const bot = fakeBot();
  followRiders(bot);
  const count = () => [bot.listenerCount('entityMoved'), bot.listenerCount('entityGone'), bot._client.listenerCount('set_passengers')];
  const before = count();
  followRiders(bot);
  assert.deepStrictEqual(count(), before);
});

test('monture absente de bot.entities, paquets illisibles : aucune exception', () => {
  const bot = fakeBot();
  followRiders(bot);
  bot.add(2, 'zombie', [0, 64, 0]);
  assert.doesNotThrow(() => {
    bot.ride(99, 2);
    bot._client.emit('set_passengers', { entityId: 99, passengers: [] });
    bot.emit('entityMoved', null);
    bot.emit('entityGone', null);
  });
  assert.doesNotThrow(() => followRiders(null));
});
