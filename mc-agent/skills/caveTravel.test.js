'use strict';
// Reprise d'un trajet de grotte (23/12) : les décisions, avec une horloge simulée.
const test = require('node:test');
const assert = require('node:assert');
const { progressClock, approachDeadline, resumeTrip, tripCut, foodWaits, placeHeld, RESUME_TRIES, TRIP_MAX_MS, APPROACH_MAX_MS } = require('./caveTravel');

const err = (name, message = name) => Object.assign(new Error(message), { name });

test('tripCut : un but volé, une alerte, une pioche perdue coupent le trajet ; notre échéance et l\'A* non', () => {
  for (const e of [err('GoalChanged'), err('PathStopped'), { name: 'Alert' }, { name: 'NoPick' },
    { message: 'The goal was changed before it could be completed!' }]) assert.strictEqual(tripCut(e), true, e.name);
  for (const e of [null, { name: 'OwnTimeout' }, err('NoPath'), err('Timeout', 'Took to long to decide path to goal!')]) assert.strictEqual(tripCut(e), false);
});

test('progressClock : un bloc gagné remet à zéro, un demi-bloc non, le temps d\'une alerte ne compte pas', () => {
  let t = 0;
  const c = progressClock(20, () => t);
  t = 9000; assert.strictEqual(c.tick(19.5), false);
  assert.strictEqual(c.idleMs(), 9000);
  t = 10000; assert.strictEqual(c.tick(18.9), true);
  assert.strictEqual(c.idleMs(), 0);
  t = 14000; c.tick(25, 'creeper');                      // 4 s de fuite, loin de la cible
  t = 18000; c.tick(26, 'creeper');
  assert.strictEqual(c.idleMs(), 0);
  t = 20000; c.tick(22);                                 // on revient : pas encore mieux qu'avant l'alerte
  assert.strictEqual(c.idleMs(), 2000);
});

/** Trajet joué : `legs` = [distance atteinte, verdict] à chaque essai. */
function trip(legs, o = {}) {
  const s = { t: 0, best: o.from || 40, runs: 0, waits: 0, said: [] };
  const attempt = async () => {
    const [d, r] = legs[Math.min(s.runs, legs.length - 1)];
    s.runs++; s.t += o.legMs || 10000; s.best = Math.min(s.best, d);
    return r;
  };
  const fx = {
    now: () => s.t, closest: () => s.best, cancelled: () => !!s.cancelled,
    blocked: () => (o.blocked ? o.blocked(s) : null),
    calm: async () => { s.waits++; s.t += 3000; if (o.onCalm) o.onCalm(s); return o.calm !== false; },
    say: (act, info) => s.said.push([act, info.why || null]),
  };
  return resumeTrip(attempt, fx, o.opts).then((r) => Object.assign(s, r));
}

test('resumeTrip : coupé puis arrivé → le trajet repart après l\'alerte et son verdict est rendu', async () => {
  const s = await trip([[25, 'interrupted'], [4, true]]);
  assert.deepStrictEqual([s.r, s.why, s.runs, s.waits], [true, null, 2, 1]);
  assert.deepStrictEqual(s.said, [['go', null]]);
});

test('resumeTrip : un verdict sur la cible n\'est jamais rejoué', async () => {
  for (const v of [false, 'stair_missed', true]) assert.deepStrictEqual((({ r, runs, waits }) => [r, runs, waits])(await trip([[30, v]])), [v, 1, 0]);
});

test('resumeTrip : jamais plus près → abandon après 3 reprises ; tant qu\'on avance, on continue', async () => {
  const stuck = await trip([[38, 'interrupted']]);
  assert.deepStrictEqual([stuck.r, stuck.why, stuck.runs], ['interrupted', 'no_progress', RESUME_TRIES + 1]);
  assert.deepStrictEqual(stuck.said[stuck.said.length - 1], ['stop', 'no_progress']);
  const moving = await trip([36, 32, 28, 24, 20, 16, 12].map((d) => [d, 'interrupted']).concat([[4, true]]));
  assert.deepStrictEqual([moving.r, moving.runs], [true, 8]);
});

test('resumeTrip : alerte qui ne finit pas, blessé, téléporté, annulé, trop long → on ne repart pas', async () => {
  assert.deepStrictEqual((({ why, runs }) => [why, runs])(await trip([[38, 'interrupted']], { calm: false })), ['alert', 1]);
  const hurt = await trip([[38, 'interrupted']], { blocked: () => 'low_hp' });
  assert.deepStrictEqual([hurt.why, hurt.runs, hurt.waits], ['low_hp', 1, 0], 'le planner soigne : on n\'attend pas');
  const late = await trip([[38, 'interrupted']], { blocked: (s) => (s.waits ? 'teleported' : null) });
  assert.deepStrictEqual([late.why, late.runs], ['teleported', 1], 'relu après l\'attente');
  const off = await trip([[38, 'interrupted']], { onCalm: (s) => { s.cancelled = true; } });
  assert.deepStrictEqual([off.why, off.runs, off.said.length], [null, 1, 0]);
  const long = await trip([36, 32, 28, 24, 20, 16, 12, 8].map((d) => [d, 'interrupted']), { legMs: TRIP_MAX_MS / 3 });
  assert.strictEqual(long.why, 'too_long');
  assert.ok(long.runs <= 4);
});

test('placeHeld : chassé deux fois et blessé, alerte sans fin, reprises pour rien → tenue ; un seul coup en route, un échange, une pioche : non', async () => {
  for (const g of [{ why: 'low_hp', cuts: 5 }, { why: 'low_hp', cuts: 2 }, { why: 'alert', cuts: 1 }, { why: 'no_progress', cuts: 4 }, { why: 'too_long', cuts: 9 }]) assert.strictEqual(placeHeld(g), true, JSON.stringify(g));
  for (const g of [{ why: 'low_hp', cuts: 1 }, { why: 'alert' }, { why: 'teleported', cuts: 3 }, { why: 'no_pick', cuts: 2 }, { why: null }, {}]) assert.strictEqual(placeHeld(g), false, JSON.stringify(g));
  const s = await trip([[38, 'interrupted']]);
  assert.strictEqual(s.cuts, RESUME_TRIES + 1, 'resumeTrip rend le nombre de coupures');
});

test('foodWaits : passé la moitié du trajet, ou au minage, manger attend ; jamais sous 7 de faim ni sous 6 PV', () => {
  const at = (o) => foodWaits(Object.assign({ food: 16, hp: 10, d0: 28, d: 8 }, o));
  assert.strictEqual(at(), true, 'carteC13/NethBot2 16.8 : à 8 blocs de 11 fers');
  assert.strictEqual(at({ d: 14 }), true);
  assert.strictEqual(at({ d: 15 }), false, 'à peine parti : il mange d abord');
  assert.strictEqual(at({ d: 15, mining: true }), true);
  assert.deepStrictEqual([7, 6].map((food) => at({ food })), [true, false]);
  assert.deepStrictEqual([6, 5.9].map((hp) => at({ hp })), [true, false]);
  assert.strictEqual(foodWaits({ food: 16, hp: 20 }), false, 'pas de trajet');
  assert.strictEqual(at({ food: undefined }), false);
});

test('approachDeadline : le budget de départ, repoussé tant que 3 blocs se gagnent en 20 s, 180 s au plus', () => {
  /** L'échéance (en s) lue à `at` s, la distance suivant `d(s)` et relue toutes les `every` s. */
  const read = (d, at, every = 5) => {
    let t = 0;
    const end = approachDeadline(0, 90000, () => d(t / 1000), () => t);
    let last = end();
    while (t < at * 1000) { t += every * 1000; last = end(); }
    return last / 1000;
  };
  assert.strictEqual(read(() => 45, 60), 90, 'rien gagné : le budget');
  assert.strictEqual(read((s) => 45 - 0.4 * s, 60), 90, 'il avance, mais le budget est plus loin');
  assert.strictEqual(read((s) => 45 - 0.4 * s, 88), 110, '0,4 bloc/s : 20 s de plus depuis le dernier gain');
  assert.strictEqual(read((s) => Math.max(20, 45 - s), 88), 90, 'calé à 20 blocs depuis 25 s');
  assert.strictEqual(read((s) => 45 - 0.1 * s, 108), 110, '3 blocs en 30 s : coupée 20 s après le dernier gain');
  assert.strictEqual(read((s) => 90 - 0.4 * s, 178), APPROACH_MAX_MS / 1000);
  assert.strictEqual(APPROACH_MAX_MS, 180000);
});
