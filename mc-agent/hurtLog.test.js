'use strict';
// Ce qui blesse le bot, dit par le serveur : faux paquets, dans l'ordre d'une vraie connexion.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { installHurtLog } = require('./hurtLog');

const ORDER = ['arrow', 'drown', 'fall', 'mob_attack', 'on_fire', 'stalagmite', 'starve'];
/** Un bot de 20 PV ; le registre du serveur donne l'ordre des types. */
function scene({ registry = ORDER, fallback = null } = {}) {
  let t = 1000; const out = [];
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  Object.assign(bot, { health: 20, entities: { 7: { id: 7, name: 'zombie' }, 9: { id: 9, name: 'arrow' } }, registry: { loginPacket: fallback },
    entity: { id: 1, onGround: true, isInWater: false, position: { x: 70.5, y: 24, z: -11.5 } } });
  installHurtLog(bot, { emit: (e) => out.push(e), now: () => t });
  if (registry) bot._client.emit('registry_data', { id: 'minecraft:damage_type', entries: registry.map((k) => ({ key: 'minecraft:' + k })) });
  bot._client.emit('registry_data', { id: 'minecraft:chat_type', entries: [{ key: 'minecraft:chat' }] });
  const tick = (n = 1, move = () => {}) => { for (let i = 0; i < n; i++) { t += 50; move(bot.entity); bot.emit('physicsTick'); } };
  const hurt = (why, { by = 0, id = 1 } = {}) => bot._client.emit('damage_event', { entityId: id, sourceTypeId: (registry || ORDER).indexOf(why), sourceCauseId: by ? by + 1 : 0, sourceDirectId: 0 });
  const hp = (v) => { bot.health = v; bot.emit('health'); };
  return { bot, out, tick, hurt, hp };
}

test('une chute sur une stalagmite : le type, les PV avant et après, la hauteur, l endroit', () => {
  const s = scene(); s.tick(3);
  s.tick(20, (e) => { e.onGround = false; e.position.y -= 0.45; });
  s.tick(1, (e) => { e.onGround = true; e.position.y = 14.7; });
  s.tick(2);                                                 // l aller-retour du serveur
  s.hurt('stalagmite'); assert.deepStrictEqual(s.out, [], 'les PV d après arrivent dans le paquet suivant');
  s.hp(3);
  assert.deepStrictEqual(s.out, [{ type: 'hurt', why: 'stalagmite', hp0: 20, hp: 3, fell: 9.3, x: 70, y: 14, z: -12 }]);
});

test('un coup : qui l a donné ; pas de hauteur sans chute ; les autres blessés ne comptent pas', () => {
  const s = scene(); s.tick(3);
  s.hurt('mob_attack', { by: 9, id: 7 }); s.hp(20);
  assert.deepStrictEqual(s.out, []);
  s.hurt('mob_attack', { by: 7 }); s.hp(17.04);
  assert.deepStrictEqual(s.out, [{ type: 'hurt', why: 'mob_attack', by: 'zombie', hp0: 20, hp: 17, x: 70, y: 24, z: -12 }]);
});

test('le feu, la noyade, la faim : une ligne par seconde au plus, rien de perdu', () => {
  const s = scene(); let v = 20;
  for (let i = 0; i < 80; i++) { if (i % 10 === 0) { s.hurt('on_fire'); s.hp(--v); } s.tick(); }      // toutes les demi-secondes, quatre secondes
  s.tick(30);
  assert.ok(s.out.length <= 5, String(s.out.length));
  assert.strictEqual(s.out.reduce((n, e) => n + (e.n || 1), 0), 8);
  assert.deepStrictEqual([s.out[0].hp0, s.out[s.out.length - 1].hp], [20, 12]);
  for (let i = 1; i < s.out.length; i++) assert.strictEqual(s.out[i].hp0, s.out[i - 1].hp, 'chaque ligne reprend où finit l autre');
});

test('deux blessures dans le même tick : une ligne chacune ; la mort s écrit tout de suite', () => {
  const s = scene(); s.tick();
  s.hurt('on_fire'); s.hurt('mob_attack', { by: 7 }); s.hp(12);
  assert.deepStrictEqual(s.out.map((e) => [e.why, e.hp0, e.hp]), [['on_fire', 20, 12], ['mob_attack', 20, 12]]);
  s.tick(2); s.hurt('on_fire'); s.hp(0);
  assert.deepStrictEqual([s.out.length, s.out[2].why, s.out[2].hp], [3, 'on_fire', 0], 'mort : pas d attente');
});

test('des PV perdus sans un mot du serveur se disent aussi ; en regagner ne dit rien', () => {
  const s = scene(); s.tick();
  s.hp(20); s.hp(15); s.hp(16);
  assert.deepStrictEqual(s.out.map((e) => [e.why, e.hp0, e.hp]), [['unknown', 20, 15]]);
});

test('un coup absorbé (aucun paquet de vie) se dit au bout d une seconde', () => {
  const s = scene(); s.tick(); s.hurt('mob_attack', { by: 7 }); s.tick(10);
  assert.deepStrictEqual(s.out, []);
  s.tick(15);
  assert.deepStrictEqual(s.out.map((e) => [e.why, e.hp0, e.hp]), [['mob_attack', 20, 20]]);
});

test('sans registre reçu, l ordre de minecraft-data ; sans lui, le numéro', () => {
  const s = scene({ registry: null, fallback: { dimensionCodec: { 'minecraft:damage_type': { entries: ORDER.map((k) => ({ key: 'minecraft:' + k })) } } } });
  s.hurt('drown'); s.hp(18);
  assert.strictEqual(s.out[0].why, 'drown');
  const r = scene({ registry: null }); r.hurt('drown'); r.hp(18);
  assert.strictEqual(r.out[0].why, '#1');
  assert.strictEqual(require('minecraft-data')('1.21.4').loginPacket.dimensionCodec['minecraft:damage_type'].entries[38].key, 'minecraft:stalagmite');
});

test('un téléport n est pas une chute', () => {
  const s = scene(); s.tick(3, (e) => { e.onGround = false; });
  s.bot.entity.position.y = 60; s.bot.emit('forcedMove'); s.tick(1, (e) => { e.onGround = true; });
  s.bot.entity.position.y = 20; s.bot.emit('forcedMove'); s.tick(2);
  s.hurt('starve'); s.hp(19);
  assert.strictEqual('fell' in s.out[0], false);
});

test('index.js le branche dès la création du bot : le registre arrive avant l entrée en jeu', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /^installHurtLog\(bot, \{ emit/m);
});

test('le rappel reçoit chaque coup, le journal reste groupé ; un rappel qui lève ne casse rien', () => {
  const run = (onHit) => {
    let t = 1000; const out = []; const hits = [];
    const bot = new EventEmitter(); bot._client = new EventEmitter();
    Object.assign(bot, { health: 20, entities: {}, registry: {}, entity: { id: 1, onGround: true, position: { x: 0, y: 64, z: 0 } } });
    installHurtLog(bot, { emit: (e) => out.push(e), now: () => t, onHit: onHit && ((why) => { hits.push(why); onHit(); }) });
    bot._client.emit('registry_data', { id: 'minecraft:damage_type', entries: [{ key: 'minecraft:in_wall' }] });
    for (let i = 0; i < 4; i++) {
      bot._client.emit('damage_event', { entityId: 1, sourceTypeId: 0, sourceCauseId: 0 });
      bot.health -= 1; bot.emit('health');
      for (let k = 0; k < 4; k++) { t += 50; bot.emit('physicsTick'); }
    }
    return { out, hits };
  };
  const plain = run(null);
  const hooked = run(() => {});
  assert.deepStrictEqual(hooked.hits, ['in_wall', 'in_wall', 'in_wall', 'in_wall']);
  assert.deepStrictEqual(hooked.out, plain.out);
  assert.deepStrictEqual(run(() => { throw new Error('x'); }).out, plain.out);
});
