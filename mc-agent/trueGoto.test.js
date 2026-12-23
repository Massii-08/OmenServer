'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { installTrueGoto } = require('./trueGoto');

function rig() {
  const bot = new EventEmitter();
  const said = [];
  bot.pathfinder = { goal: null, setGoal(g) { this.goal = g; bot.emit('goal_updated', g, false); }, goto: async () => { throw new Error('ancien goto'); } };
  assert.strictEqual(installTrueGoto(bot, { onEvent: (o) => said.push(o), now: () => bot.t || 0 }), true);
  return { bot, said };
}
const state = async (p) => { let s = 'attend'; p.then(() => { s = 'arrive'; }, (e) => { s = e.name; }); await new Promise((r) => setTimeout(r, 15)); return s; };
const step = [{ x: 1, y: 70, z: 0 }];

test('carteD2/NethBot2 7,2 : premier calcul inachevé, chemin vide → il attend la suite au lieu de se dire arrivé', async () => {
  const { bot, said } = rig();
  const goal = {};
  const p = bot.pathfinder.goto(goal);
  bot.emit('path_update', { status: 'partial', path: [] });
  bot.emit('path_update', { status: 'partial', path: [] });
  assert.strictEqual(await state(p), 'attend');
  bot.emit('path_update', { status: 'success', path: step });
  assert.strictEqual(await state(p), 'attend');
  bot.emit('goal_reached', goal);
  assert.strictEqual(await state(p), 'arrive');
  assert.strictEqual(bot.listenerCount('path_update') + bot.listenerCount('goal_reached') + bot.listenerCount('goal_updated') + bot.listenerCount('path_stop'), 0);
  assert.strictEqual(said.length, 1);
  assert.deepStrictEqual([said[0].n, said[0].ok], [1, 1]);
});

test('chemin vide : déjà au but → arrivé ; aucun chemin, ou calcul expiré → c est un échec', async () => {
  for (const [status, want] of [['success', 'arrive'], ['noPath', 'NoPath'], ['timeout', 'Timeout']]) {
    const { bot } = rig();
    const p = bot.pathfinder.goto({});
    bot.emit('path_update', { status, path: [] });
    assert.strictEqual(await state(p), want, status);
  }
});

test('le reste ne change pas : chemin partiel suivi, échec, but volé, arrêt', async () => {
  for (const [fire, want] of [
    [(b) => b.emit('path_update', { status: 'partial', path: step }), 'attend'],
    [(b) => b.emit('path_update', { status: 'noPath', path: step }), 'NoPath'],
    [(b) => b.emit('path_update', { status: 'timeout', path: step }), 'Timeout'],
    [(b) => b.pathfinder.setGoal({}), 'GoalChanged'],
    [(b) => b.pathfinder.setGoal(null), 'GoalChanged'],
    [(b) => b.emit('path_stop'), 'PathStopped'],
  ]) {
    const { bot } = rig();
    const p = bot.pathfinder.goto({ mine: true });
    fire(bot);
    assert.strictEqual(await state(p), want);
  }
});

test('l événement est compté et espacé', async () => {
  const { bot, said } = rig();
  for (let i = 0; i < 5; i++) {
    bot.t = i * 1000;
    const p = bot.pathfinder.goto({});
    bot.emit('path_update', { status: 'partial', path: [] });
    bot.emit('path_update', { status: 'timeout', path: [] });
    await p.catch(() => {});
  }
  assert.strictEqual(said.length, 1, 'une fois par minute au plus');
  bot.t = 61000;
  const p = bot.pathfinder.goto({});
  bot.emit('path_update', { status: 'partial', path: [] });
  bot.emit('goal_reached');
  await p;
  assert.deepStrictEqual([said.length, said[1].n, said[1].ok], [2, 5, 1]);
});

test('sans pathfinder, ou posé deux fois : rien', () => {
  assert.strictEqual(installTrueGoto({}), false);
  const { bot } = rig();
  assert.strictEqual(installTrueGoto(bot), false);
});
