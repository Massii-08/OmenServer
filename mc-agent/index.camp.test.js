'use strict';
// LE FOUR DU CAMP (23/12) : 17 des 61 fours de camp relevés ont été posés en pleine descente, jusqu'à 38 blocs sous la base.
// carteC11/NethBot3 4,41 : posé au milieu de son escalier, sous la pioche en plein coup : 41 s de surplace, 143 positions refusées.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => { const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, name + ' introuvable'); return m[0]; };

function camp(o = {}) {
  const placed = [];
  const sb = {
    events: [], placed, emit: (e) => sb.events.push(e.type), Math, Object, CONFINE: null, _confineDyn: { x: 86, z: 81, radius: 140 },
    _campEstablished: false, _anchorSet: true, _safeHomePos: { x: 86, y: 66, z: 81 }, _stairDepth: 0, _caveTripBusy: false, _mountainBusy: false,
    _craftDepth: 0, _ironAidBusy: false, _rdvBusy: false, _furnaceJobBusy: false, handBusy: () => null,
    placeBlockNear: async (b, it) => { placed.push(it); return { ok: true }; },
    bot: { entity: { position: { x: 88, y: 66, z: 80 } }, registry: { blocksByName: { furnace: { id: 1 }, chest: { id: 2 } } }, targetDigBlock: null, pathfinder: { goal: null },
      findBlock: ({ matching }) => (placed.includes(matching[0] === 1 ? 'furnace' : 'chest') ? {} : null), inventory: { items: () => [{ name: 'furnace', count: 1 }] } },
  };
  Object.assign(sb, o.set || {});
  Object.assign(sb.bot, o.bot || {});
  if (o.pos) sb.bot.entity.position = o.pos;
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + (SRC.includes('function campBusy()') ? fnSrc('campBusy') : '') + '\n' + fnSrc('tryEstablishCamp'), sb);
  return sb;
}

test('à la base, les mains libres : le four est posé et le camp établi', async () => {
  for (const o of [{}, { set: { _safeHomePos: null } }]) {
    const sb = camp(o);
    await sb.tryEstablishCamp();
    assert.deepStrictEqual([sb.placed, sb.events, sb._campEstablished], [['furnace'], ['camp_block_placed', 'camp_established'], true]);
  }
});

test('carteC11/NethBot3 4,41 : 20 blocs sous la base, dans son escalier → rien', async () => {
  for (const o of [{ pos: { x: 98, y: 46, z: 99 } }, { set: { _stairDepth: 1 } }]) {
    const sb = camp(o);
    await sb.tryEstablishCamp();
    assert.deepStrictEqual([sb.placed, sb._campEstablished], [[], false]);
  }
});

test('un coup de pioche, un trajet, une fuite, une fenêtre ou une sortie de minerai en cours : le four attend', async () => {
  const cases = [{ bot: { targetDigBlock: {} } }, { bot: { pathfinder: { goal: {} } } }, { bot: { currentWindow: {} } }, { set: { handBusy: () => 'creeper' } },
    ...['_caveTripBusy', '_mountainBusy', '_craftDepth', '_ironAidBusy', '_rdvBusy', '_furnaceJobBusy'].map((k) => ({ set: { [k]: 1 } }))];
  for (const o of cases) {
    const sb = camp(o);
    await sb.tryEstablishCamp();
    assert.deepStrictEqual([sb.placed, sb._campEstablished], [[], false], JSON.stringify(Object.keys(o.set || o.bot)));
  }
});
