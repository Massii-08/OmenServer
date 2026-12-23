'use strict';
// Pas de chasse de nuit avant de descendre, et le coffre de la base au matin (23/12, secp1/NethBot3) : les vraies fonctions d'index.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function fnSrc(name) {
  const m = SRC.match(new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}$', 'm'));
  assert.ok(m, name + ' introuvable');
  return m[0];
}
test('nightHuntIdle : armé, la nuit, 17 de faim → pas de lapin avant de descendre (secp1 NethBot3)', () => {
  const mk = (tod) => { const c = { bot: { food: 17, time: { timeOfDay: tod } }, isNight: (b) => b.time.timeOfDay >= 12800 }; vm.createContext(c); vm.runInContext(fnSrc('nightHuntIdle'), c); return c; };
  const sb = mk(20000);
  assert.strictEqual(sb.nightHuntIdle(), true);
  sb.bot.food = 6;
  assert.strictEqual(sb.nightHuntIdle(), false, 'affamé : la règle d avant décide');
  assert.strictEqual(mk(1500).nightHuntIdle(), false);
  assert.match(fnSrc('runGoalSkill'), /_noNightHunt = [\s\S]{0,220}nightHuntIdle\(\)/);
});

test('descente de nuit, sortie interdite à 5 de faim, deux pièces ou plus → ni chasse ni porte (carteC7/NethBot1 17,2 : douze refus sans rien faire)', () => {
  const src = fnSrc('runGoalSkill').match(/const _noNightHunt = [\s\S]*?;\n/)[0];
  const at = (night, blocked, food) => vm.runInContext(src + '_noNightHunt', vm.createContext({ bot: { food }, isNight: () => night, nightLockdownNow: () => false, foodNightBlocked: () => blocked, nightHuntIdle: () => night && food > 6 }));
  assert.strictEqual(at(true, true, 5), true);
  assert.strictEqual(at(true, false, 1), false, 'vraie famine : la chasse, puis la porte');
  assert.strictEqual(at(false, true, 5), false, 'petit matin, blessé : quarante secondes, on ne descend pas à jeun pour ça');
});

test('stashRetryStep : de jour, sans pioche, but bois → le coffre de la base, une fois par 3 min', async () => {
  const mk = (o = {}) => {
    const sb = { n: 0, t: 1e9, items: o.items || [], _stashRetryAt: 0, isNight: () => !!o.night, loadBaseState: () => ({ stash: o.none ? null : { x: 80, y: 87, z: 28 } }), Date: { now: () => sb.t } };
    sb.bot = { time: { timeOfDay: 100 }, inventory: { items: () => sb.items } };
    sb.restoreStashIfUseful = async () => { sb.n++; if (!o.fails) sb.items = [{ name: 'stone_pickaxe' }, { name: 'oak_log' }]; };
    vm.createContext(sb);
    vm.runInContext(fnSrc('stashRetryStep'), sb);
    return sb;
  };
  const g = { name: 'logs', skill: 'gatherLog' };
  assert.strictEqual(await mk().stashRetryStep(g), true);
  assert.strictEqual(await mk().stashRetryStep({ skill: 'craft' }), false);
  assert.strictEqual(await mk({ night: true }).stashRetryStep(g), false);
  assert.strictEqual(await mk({ none: true }).stashRetryStep(g), false);
  assert.strictEqual(await mk({ items: [{ name: 'iron_pickaxe' }] }).stashRetryStep(g), false);
  const f = mk({ fails: true });
  assert.strictEqual(await f.stashRetryStep(g), false);
  await f.stashRetryStep(g);
  assert.strictEqual(f.n, 1);
});
