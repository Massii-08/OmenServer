'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./hungerFirst');
const C = require('./caution');
const R = require('./huntReach');
const { lowHpStep } = require('./lowhp');
const T0 = 1e12;
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

test('needsFoodFirst : l’impasse mesurée (4,6 PV, faim 12, poche vide) ; pas un bot sain, nourri ou illisible', () => {
  assert.strictEqual(H.needsFoodFirst({ health: 4.6, food: 12, points: 0 }), true);
  assert.strictEqual(H.needsFoodFirst({ health: 20, food: 3, points: 0 }), true, 'famine');
  assert.strictEqual(H.needsFoodFirst({ health: 4.6, food: 19, points: 0 }), false, 'il régénère');
  assert.strictEqual(H.needsFoodFirst({ health: 4.6, food: 12, points: 3 }), false, 'il a de quoi manger');
  assert.strictEqual(H.needsFoodFirst({ health: 18, food: 12, points: 0 }), false);
  assert.strictEqual(H.needsFoodFirst({ health: 4, food: null, points: 0 }), false);
});

test('needsFoodFirst deep : la galerie faute de grotte relève le seuil à moins de 12 PV, rien d’autre ne change', () => {
  const s = { health: 11, food: 16, points: 0 };
  assert.strictEqual(H.needsFoodFirst({ ...s, deep: true }), true);
  assert.strictEqual(H.needsFoodFirst(s), false);
  assert.strictEqual(H.needsFoodFirst({ ...s, health: 12, deep: true }), false, 'la grotte est permise');
  assert.strictEqual(H.needsFoodFirst({ ...s, food: 18, deep: true }), false, 'il régénère');
  assert.strictEqual(H.needsFoodFirst({ ...s, points: 3, deep: true }), false, 'il a de quoi manger');
  assert.strictEqual(H.needsFoodFirst({ ...s, health: 10 }), true, 'comme avant');
});

test('hungerFirstStep : demander, attendre 45 s, chasser, puis TOUJOURS rendre la main', () => {
  const s = { need: true, now: T0, since: T0 - 1000, runs: 0, askedAt: 0, releasedAt: 0, donor: 'B', herdKnown: true };
  assert.strictEqual(H.hungerFirstStep(s), 'ask');
  assert.strictEqual(H.hungerFirstStep({ ...s, askedAt: T0 - 5000 }), 'wait_gift');
  assert.strictEqual(H.hungerFirstStep({ ...s, askedAt: T0 - 46000 }), 'food_run');
  assert.strictEqual(H.hungerFirstStep({ ...s, donor: null }), 'food_run');
  assert.strictEqual(H.hungerFirstStep({ ...s, donor: null, runs: 4 }), 'release');
  assert.strictEqual(H.hungerFirstStep({ ...s, donor: null, runs: 2, herdKnown: false }), 'release', 'sans troupeau : pas de boucle à vide');
  assert.strictEqual(H.hungerFirstStep({ ...s, since: T0 - H.EPISODE_MAX_MS }), 'release');
  assert.strictEqual(H.hungerFirstStep({ ...s, releasedAt: T0 - 60000 }), 'none', 'relâché : il travaille');
  assert.strictEqual(H.hungerFirstStep({ ...s, donor: null, blocked: true }), 'none', 'nu de nuit');
  assert.strictEqual(H.hungerFirstStep({ ...s, need: false }), 'none');
});

test('entraide : le mieux fourni donne, garde 12 points, sert la demande la plus ancienne', () => {
  const mates = [
    { name: 'A', at: T0, foodStock: 30 }, { name: 'B', at: T0, foodStock: 60 },
    { name: 'C', at: T0 - 10 * 60000, foodStock: 99 }, { name: 'moi', at: T0, foodStock: 99 },
    { name: 'D', at: T0, foodStock: 0, foodWant: 18, foodAt: T0 - 5000 }, { name: 'E', at: T0, foodStock: 0, foodWant: 18, foodAt: T0 - 9000 },
  ];
  assert.strictEqual(H.pickFoodDonor({ mates, selfName: 'moi', now: T0 }), 'B');
  assert.deepStrictEqual(H.pickFoodGift({ mates, selfName: 'moi', now: T0, points: 24 }), { to: 'E', points: 12 });
  assert.deepStrictEqual(H.pickFoodGift({ mates, selfName: 'moi', now: T0, points: 80, skip: new Set(['E']) }), { to: 'D', points: 18 });
  assert.strictEqual(H.pickFoodGift({ mates, selfName: 'moi', now: T0, points: 17 }), null);
  assert.deepStrictEqual(H.foodTossPlan([{ type: 1, name: 'rotten_flesh', count: 9 }, { type: 2, name: 'beef', count: 4 }, { type: 3, name: 'cooked_beef', count: 1 }], 12),
    [{ type: 3, name: 'cooked_beef', count: 1 }, { type: 2, name: 'beef', count: 1 }]);
});

const pocket = (...l) => l.map(([name, count], type) => ({ type, name, count }));
const toss = (items, points, min) => H.foodTossPlan(pocket(...items), points, min).map((s) => [s.name, s.count]);

// siteD14/NethBot1 (24/12, 34,09 à 39,60 min) : 4,8 PV, faim 16, muré à y -48 ; trois secouristes venus en 0,3 s, de la chair putréfiée en poche, rien jeté.
test('foodTossPlan en secours : le plus nourrissant d’abord, la chair putréfiée après tout le reste ; la soupe suspecte jamais', () => {
  assert.deepStrictEqual(toss([['rotten_flesh', 9], ['beef', 2]], 12, 7), [['beef', 2], ['rotten_flesh', 3]]);
  assert.deepStrictEqual(toss([['rotten_flesh', 2]], 4, 3), [['rotten_flesh', 2]], 'rien d’autre : elle part');
  assert.deepStrictEqual(toss([['rotten_flesh', 5], ['potato', 2], ['mutton', 1]], 10, 3), [['mutton', 1], ['potato', 2], ['rotten_flesh', 3]], 'après une pomme de terre à 1 point');
  assert.deepStrictEqual(toss([['suspicious_stew', 3]], 18, 7), []);
  assert.deepStrictEqual(toss([['suspicious_stew', 3], ['rotten_flesh', 1]], 18, 7), [['rotten_flesh', 1]]);
  for (const min of [undefined, 0, null, NaN]) assert.deepStrictEqual(toss([['rotten_flesh', 9], ['suspicious_stew', 1], ['cooked_beef', 1]], 12, min), [['cooked_beef', 1]], 'don ordinaire : ' + min);
});

test('foodTossPlan en secours : une pièce de trop plutôt qu’une de moins jusqu’au minimum, jamais plus que demandé ensuite ; don ordinaire, jamais au-dessus', () => {
  assert.deepStrictEqual([toss([['cooked_beef', 1]], 3, 3), toss([['rotten_flesh', 2]], 3, 3), toss([['mutton', 2]], 3, 3)],
    [[['cooked_beef', 1]], [['rotten_flesh', 2]], [['mutton', 2]]], '3 points demandés');
  assert.deepStrictEqual(toss([['beef', 5]], 7, 7), [['beef', 3]], 'six points le laissent à 17 de faim : il ne guérit pas');
  assert.deepStrictEqual(toss([['chicken', 1]], 7, 7), [['chicken', 1]], 'moins que le minimum : il l’a quand même');
  assert.deepStrictEqual(toss([['cooked_beef', 3]], 10, 3), [['cooked_beef', 1]]);
  assert.deepStrictEqual(toss([['cooked_beef', 1], ['beef', 4]], 7, 7), [['cooked_beef', 1]], 'le minimum est atteint : le reste reste en poche');
  assert.deepStrictEqual([toss([['cooked_beef', 1]], 3), toss([['mutton', 2]], 3), toss([['beef', 5]], -4)], [[], [['mutton', 1]], []]);
});

test('givablePoints : chair putréfiée et soupe suspecte comptent zéro, le reste comme foodPoints ; carte ou liste (piège #61)', () => {
  const { foodPoints } = require('./food');
  const good = [['beef', 4], ['bread', 2], ['dirt', 64]]; const junk = [['rotten_flesh', 9], ['suspicious_stew', 1]];
  assert.strictEqual(H.givablePoints(pocket(...good, ...junk)), 22);
  assert.strictEqual(H.givablePoints(Object.fromEntries([...good, ...junk])), 22);
  assert.strictEqual(H.givablePoints(pocket(...good)), foodPoints(pocket(...good)));
  assert.strictEqual(H.givablePoints(pocket(...junk)), 0);
  for (const v of [[], {}, null, undefined, [null, { count: 3 }]]) assert.strictEqual(H.givablePoints(v), 0, JSON.stringify(v));
});

// siteB2/NethBot1 7,84, siteC2/NethBot3 9,40 et NethBot2 10,34 : `food_gift warped:true items:0 points:4|9|11`.
test('don ordinaire : seul ce qui se donne compte dans ma réserve, et aucun voyage si rien ne doit partir', () => {
  const gift = (items, o = {}) => H.pickFoodGift({ mates: [{ name: 'B', at: T0, foodWant: 18, foodAt: T0 - 1000, pinned: o.pinned }], selfName: 'moi', now: T0, items: pocket(...items), food: o.food || 14 });
  assert.strictEqual(gift([['rotten_flesh', 30]]), null);
  assert.strictEqual(gift([['rotten_flesh', 30]], { pinned: 'hurt', food: 20 }), null, 'même blessé : sans `sos`, elle ne se donne pas');
  assert.strictEqual(gift([['rotten_flesh', 30], ['beef', 5]]), null, 'quinze points de bœuf : ma réserve');
  assert.deepStrictEqual(gift([['rotten_flesh', 30], ['beef', 8]]), { to: 'B', points: 12 });
  assert.strictEqual(gift([['bread', 2]], { pinned: 'hurt' }), null, 'un repas gardé, 4 points : aucun pain ne partirait');
  assert.deepStrictEqual(gift([['bread', 3]], { pinned: 'hurt' }), { to: 'B', points: 9 });
});

test('à qui demander : celui qui n’a que de la chair putréfiée n’est pas un donneur ; un battement sans `foodGive`, comme avant', () => {
  const ask = (...mates) => H.pickFoodDonor({ mates: mates.map((m, i) => ({ name: 'B' + i, at: T0, ...m })), selfName: 'moi', now: T0 });
  assert.strictEqual(ask({ foodStock: 40, foodGive: 0 }), null);
  assert.strictEqual(ask({ foodStock: 60, foodGive: 18 }, { foodStock: 30, foodGive: 30 }), 'B1', 'le mieux fourni en vivres qui se donnent');
  assert.strictEqual(ask({ foodStock: 40 }), 'B0');
  assert.strictEqual(H.pickFoodDonor({ mates: [{ name: 'B', at: T0, foodStock: 20, foodGive: 6 }], selfName: 'moi', now: T0, hurt: true }), null);
});

test('grazeNow : une bête à deux pas seulement, jamais un détour', () => {
  const s = { points: 0, y: 68, isDay: true, preyDist: 12, hostileDist: null, armed: true, lastAt: 0, now: T0 };
  assert.strictEqual(H.grazeNow(s), true);
  for (const o of [{ points: 12 }, { y: 40 }, { isDay: false }, { isDay: null }, { preyDist: 40 }, { preyDist: null }, { hostileDist: 8 }, { armed: false },
    { lastAt: T0 - 60000, lastOk: false }]) assert.strictEqual(H.grazeNow({ ...s, ...o }), false, JSON.stringify(o));
  // 23/12 : la quête longue n'interrompt plus le travail à 14 de faim, la chasse au passage va donc un peu plus loin
  assert.strictEqual(H.grazeNow({ ...s, preyDist: 30, food: 20 }), false);
  assert.strictEqual(H.grazeNow({ ...s, preyDist: 30, food: 14 }), true);
  assert.strictEqual(H.grazeNow({ ...s, preyDist: 20, preyDy: 9, food: 14 }), false, 'sur la falaise : inaccessible');
});

test('foodRunCooldownAfter : troupeau connu → 45 s, 90 s, puis 3 min ; 15 min seulement sans aucune bête ; trajet coincé → 1 min', () => {
  const f = (streak, herdKnown = true) => C.foodRunCooldownAfter({ before: 0, after: 0, herdKnown, streak });
  assert.deepStrictEqual([f(1), f(2), f(3), f(4)], [45000, 90000, 180000, 180000]);
  assert.strictEqual(f(1, false), C.FOOD_RUN_STERILE_COOLDOWN_MS);
  assert.strictEqual(C.foodRunCooldownAfter({ before: 0, after: 0, herdKnown: false, streak: 5, stuck: true }), 60000);
});

test('surfaceTripNeeded : blessé à faim 12 au fond → on remonte ; indemne → non', () => {
  assert.strictEqual(C.surfaceTripNeeded({ y: 12, food: 12, foodItems: 0, hurt: true }), true);
  assert.strictEqual(C.surfaceTripNeeded({ y: 12, food: 12, foodItems: 0 }), false);
});

test('surfaceTripNeeded : affamé et enfermé au-dessus de 45 → la base d abord (escp1/NethBot2, mort de faim à y 69)', () => {
  const s = (o) => C.surfaceTripNeeded({ y: 73, food: 3, foodItems: 0, enclosed: true, homeDist: 90, ...o });
  assert.strictEqual(s(), true);
  assert.deepStrictEqual([s({ enclosed: false }), s({ food: 9 }), s({ foodItems: 2 }), s({ homeDist: 5 })], [false, false, false, false]);
  assert.strictEqual(s({ food: 9, y: 52 }), true, 'sous 58, aucune marche vers un troupeau ne part');
  assert.strictEqual(s({ food: 12, hurt: true }), true, 'blessé : la régénération est coupée dès 17');
  assert.strictEqual(s({ homeDist: undefined }), true, 'home inconnu : safeWarpHome tranchera');
});

test('portée : 25 blocs de dénivelé = falaise à 10 blocs, pente à 45', () => {
  const self = { x: 0, y: 64, z: 0 };
  const cow = (x, y) => ({ id: 1, name: 'cow', isValid: true, position: { x, y, z: 0 } });
  assert.strictEqual(R.isReachablePrey(cow(10, 89), self), false);
  assert.strictEqual(R.isReachablePrey(cow(45, 89), self), true);
  assert.strictEqual(R.isReachablePrey(cow(90, 120), self), false);
});

test('lowHpStep : récupération sans régénération possible → on n’attend pas devant un squelette à 9 blocs', () => {
  const s = { health: 4.6, food: 12, hasFood: false, threatDist: 9, underground: true };
  assert.strictEqual(lowHpStep({ ...s, waitedMs: 0 }), 'food_run');
  assert.strictEqual(lowHpStep({ ...s, waitedMs: 0, foodRunTriedRecently: true }), 'proceed');
  assert.strictEqual(lowHpStep({ ...s, waitedMs: 11000, food: 19 }), 'wait', 'il régénère');
});

test('index.js : câblage (niveau module, planner, présence, tpa, chasse)', () => {
  for (const v of ['_foodAsk', '_ff', '_foodGiftCheckAt', '_grazeAt', '_foodRunSterile']) assert.match(SRC, new RegExp('^let ' + v + '\\b', 'm'), v);
  const i = SRC.indexOf('async function runSkillWithTelemetry(g)');
  const body = SRC.slice(i, SRC.indexOf('\n}\n', i));
  assert.ok(body.indexOf('peerFoodGiftStep(_gen)') > 0 && body.indexOf('foodFirstStep(g, _gen)') > 0 && body.indexOf('grazeStep(g)') > 0);
  assert.ok(body.indexOf('foodFirstStep(g, _gen)') < body.indexOf('runGoalSkill(g, _gen)'));
  assert.match(SRC, /st\.foodStock = foodPoints\(invB\)/);
  assert.match(SRC, /peek\('food:' \+ bot\.username\)/);
  assert.match(SRC, /huntPassive\(bot, \{ count, maxDistance: HUNT_RUN_RADIUS, maxCost: HUNT_RUN_COST, maxFails: HUNT_MAX_FAILS, ms \}, token/);
});

// ── foodFirstStep exécuté (vrai texte d'index.js, bac à sable) ────────────────────────────────────
const vm = require('node:vm');
function fnSrc(name) {
  const i = SRC.search(new RegExp('^(async )?function ' + name + '\\(', 'm'));
  return SRC.slice(i, SRC.indexOf('\n}\n', i) + 2);
}
function ffSandbox(o = {}) {
  const clock = { t: T0 };
  const sb = {
    events: [], clock, runs: 0, eats: 0, points: 0, Date: { now: () => clock.t }, Math, Object, String,
    NO_GIVE: true, IS_MAPPER: false, taskToken: { cancelled: false }, whitelist: [], isAllowed: () => true,
    lifeStale: () => false, migrationOwnsBot: () => false, nightLockdownNow: () => false,
    bot: { username: 'moi', health: 4.6, food: 12, entity: { position: { x: 0, y: 64, z: 0 } } },
    presence: { list: () => o.mates || [] }, _beatNow: () => {}, foodHerdKnown: () => o.herd !== false,
    foodPoints: () => sb.points, buildCtxInv: () => ({}), FOOD_FIRST_SKIP_CRITICAL: new RegExp(SRC.match(/const FOOD_FIRST_SKIP_CRITICAL = \/(.+)\/;/)[1]), FOOD_FIRST_SKIP: new RegExp(SRC.match(/const FOOD_FIRST_SKIP = \/(.+)\/;/)[1]),
    HOLD_HP: H.HOLD_HP, nightHold: H.nightHold, isNight: () => !!(o.nightUntil && clock.t < T0 + o.nightUntil), nightUndergroundNow: () => sb.bot.entity.position.y < 45,
    _nightHold: 0, _lastGoalAt: 0, seals: 0, nightSealOpen: () => [], _nearestThreatDist: () => null, stopMotion: () => {}, withTimeout: async (p) => p, nightSeal: async () => { sb.seals++; }, maybeNightShelter: async () => { sb.sheltered = true; },
    needsFoodFirst: H.needsFoodFirst, hungerFirstStep: H.hungerFirstStep, pickFoodDonor: H.pickFoodDonor,
    dyingHungry: H.dyingHungry, vainStill: H.vainStill, _dying: false, _dyingSaidAt: 0, DYING_REST_MS: 20000, _huntLast: null, foodPreyInView: () => !!sb.prey, _wornArmor: () => new Set(o.worn || []),
    HUNT_VAIN_TRIP: new RegExp(SRC.match(/const HUNT_VAIN_TRIP = \/(.+)\/;/)[1]), FOOD_FIRST_SKIP_DYING: new RegExp(SRC.match(/const FOOD_FIRST_SKIP_DYING = \/(.+)\/;/)[1]),
    _ff: { since: 0, runs: 0, releasedAt: 0 }, _foodAsk: null, _foodRunBusy: false, _huntCookBusy: 0, _lastFoodRunAt: 0,
    FOOD_FIRST_BLOCKED_MS: 5000, FOOD_FIRST_BUSY_MAX_MS: 60000, foodTripState: () => ({ busyWhy: o.busy ? o.busy(sb) : null, isDay: !(o.nightUntil && clock.t < T0 + o.nightUntil) }), FOOD_RUN_TIMEOUT_MS: 1, FOOD_TRIP_MS: 1, FOOD_TRIP_LONG_EXTRA_MS: 1, COOK_LOT_HARD_MS: 1,
    boundedTask: async (f) => f(), swallow: (c, e) => { throw e; },
    sleep: async (ms) => { clock.t += ms; if (o.onSleep) o.onSleep(sb); },
    ensureFood: async () => { sb.runs++; clock.t += o.runMs ? o.runMs(sb) : 50000; if (o.onRun) o.onRun(sb); },
    hungerNetTick: async () => { sb.eats++; },
  };
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  sb.hurtDawn = H.hurtDawn; sb.hides = 0; sb.spawnDangerNow = () => null; sb.hideFromThreat = async () => { sb.hides++; clock.t += 20000; };
  vm.runInContext(['foodFirstNeed', 'dyingNow', 'foodDark', 'lowHpNightHold', 'foodFirstStep'].map(fnSrc).join('\n'), sb);
  return sb;
}
const ff = (sb, skill = 'branchMine') => vm.runInContext(`foodFirstStep({ name: 'iron_deep', skill: '${skill}' }, 0)`, sb);

test('foodFirstStep : 1re chasse ratée, 2e réussie → nourri AVANT de redescendre miner', async () => {
  const sb = ffSandbox({ onRun: (s) => { if (s.runs === 2) s.points = 6; } });
  const r = await ff(sb);
  assert.strictEqual(r.wait, true);
  assert.deepStrictEqual([sb.runs, sb.eats, sb._foodRunBusy], [2, 1, false]);
  assert.strictEqual(sb.events.at(-1).outcome, 'fed');
});

test('foodFirstStep : rien à manger nulle part → relâché, le but part, et on n’y revient pas tout de suite', async () => {
  const sb = ffSandbox({ herd: false }); sb.bot.health = 8;
  assert.strictEqual(await ff(sb), null);
  assert.strictEqual(sb.runs, 2);
  assert.strictEqual(sb.events.at(-1).outcome, 'released');
  const n = sb.events.length;
  assert.strictEqual(await ff(sb), null);
  assert.deepStrictEqual([sb.runs, sb.events.length], [2, n], 'aucune boucle');
  sb.clock.t += H.RELEASE_MS;
  await ff(sb);
  assert.strictEqual(sb.runs, 4, 'nouvel épisode après 10 min de travail');
});

test('foodFirstStep : sorties bloquées en quelques ms (combat, warp) → non comptées, on réessaie, borné', async () => {
  const sb = ffSandbox({ runMs: (s) => (s.runs <= 3 ? 4 : 50000), onRun: (s) => { if (s.runs === 4) s.points = 6; } });
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.strictEqual(sb.runs, 4);
  const never = ffSandbox({ runMs: () => 4 }); never.bot.health = 8;
  assert.strictEqual(await ff(never), null);
  assert.strictEqual(never.runs, 12 + H.MAX_RUNS, 'jamais de boucle sans fin');
  assert.ok(never.clock.t - T0 < 90000);
});

test('foodFirstStep : un donneur → on demande, il livre, aucune chasse', async () => {
  const sb = ffSandbox({ mates: [{ name: 'B', at: T0, foodStock: 40 }], onSleep: (s) => { if (s.clock.t >= T0 + 8000) s.points = 18; } });
  sb.bot.health = 8;
  const r = await ff(sb);
  assert.strictEqual(r.outcome, 'fed');
  assert.strictEqual(sb.runs, 0);
  assert.deepStrictEqual(sb.events.map((e) => e.type), ['food_first', 'food_ask', 'food_first_done']);
});

// siteC2 : l'affamé restait 45 s à attendre un équipier dont les « 40 points » étaient de la chair putréfiée, qu'il ne donne pas.
test('foodFirstStep : l’équipier fourni n’a que de la chair putréfiée → aucune demande, aucune attente, il part chasser', async () => {
  const sb = ffSandbox({ mates: [{ name: 'B', at: T0, foodStock: 40, foodGive: 0 }], onRun: (s) => { s.points = 6; } });
  sb.bot.health = 8;
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.deepStrictEqual([sb.runs, sb.events.filter((e) => e.type === 'food_ask').length], [1, 0]);
});

test('le battement : ma réserve entière (`foodStock`) et ce qui s’en donne (`foodGive`) ; pour ma faim à moi, la chair putréfiée compte', () => {
  const beat = (...items) => {
    const sb = { ...H, foodPoints: require('./food').foodPoints, st: {}, invB: Object.fromEntries(items), _foodAsk: null, _foodHungryAt: 0, foodFirstNeed: () => false,
      bot: { health: 20, food: 8 }, Date: { now: () => T0 } };
    vm.createContext(sb);
    vm.runInContext(SRC.slice(SRC.indexOf('st.foodStock = foodPoints(invB)'), SRC.indexOf('} else _foodHungryAt = 0;')) + '}', sb);
    return [sb.st.foodStock, sb.st.foodGive, sb.st.foodWant];
  };
  assert.deepStrictEqual(beat(['rotten_flesh', 9]), [18, 0, undefined], 'il mangera ça : il ne demande rien');
  assert.deepStrictEqual(beat(['rotten_flesh', 9], ['beef', 4]), [30, 12, undefined]);
  assert.deepStrictEqual(beat(['dirt', 9]), [0, 0, H.FOOD_WANT_POINTS]);
});

test('foodFirstStep : bot sain, ou but de craft → le but part aussitôt, sans rien émettre', async () => {
  const ok = ffSandbox(); ok.bot.health = 20;
  assert.strictEqual(await ff(ok), null);
  const craft = ffSandbox(); craft.bot.health = 8;   // blessé mais pas critique : le craft se fait sur place
  assert.strictEqual(await ff(craft, 'craft'), null);
  assert.deepStrictEqual([ok.events.length, craft.events.length], [0, 0]);
});

test('carteB30/NethBot3 : 11 PV, faim 16, galerie sans grotte → manger d’abord ; montagne ou armure complète → le but part', async () => {
  const hurt = (worn) => {
    const sb = ffSandbox({ worn, onRun: (s) => { s.points = 6; } });
    Object.assign(sb.bot, { health: 11, food: 16 });
    return sb;
  };
  const deep = hurt(['a', 'b', 'c']);
  assert.strictEqual((await ff(deep))?.outcome, 'fed');
  assert.deepStrictEqual([deep.runs, deep.events[0].type], [1, 'food_first']);
  const mountain = hurt(['a', 'b', 'c']);
  assert.strictEqual(await vm.runInContext("foodFirstStep({ name: 'mountain_iron', skill: 'mountainIron' }, 0)", mountain), null);
  const full = hurt(['a', 'b', 'c', 'd']);
  assert.strictEqual(await ff(full), null);
  assert.deepStrictEqual([mountain.runs, mountain.events.length, full.runs, full.events.length], [0, 0, 0, 0]);
});

// ── perte2/NethBot2 (41-52 min) : 2,16 PV, faim 14, poche vide, y -24, nuit ─────────────────────────
function perte2(o = {}) {
  const sb = ffSandbox({ nightUntil: 7 * 60000, ...o });
  Object.assign(sb.bot, { health: 2.16, food: 14, time: { timeOfDay: 16000 } });
  sb.bot.entity.position.y = -24;
  return sb;
}

test('perte2 : iron_deep à 2,16 PV de nuit → muré jusqu’à l’aube, AUCUNE sortie de nuit, puis la chasse', async () => {
  let ranAt = null;
  const sb = perte2({ onRun: (s) => { ranAt = ranAt || s.clock.t; s.points = 6; } });
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.ok(ranAt - T0 >= 7 * 60000, 'la première sortie attend l’aube');
  assert.deepStrictEqual(sb.events.map((e) => e.type), ['food_only', 'food_first', 'food_first_hold', 'food_first_seal', 'food_first_run', 'food_first_done']);
  assert.ok(sb.clock.t - sb._lastGoalAt < 60000, 'le watchdog du planner (6 min sans but) ne coupe pas la sortie de l’aube');
  assert.ok(sb.seals >= 1 && sb._nightHold === 0);
});

// carteC14/NethBot1 (10,7 à 20,0) : muré à y -18. Un équipier peut l'appeler à sa base avec de la viande : il doit l'entendre.
test('mourant, muré pour la nuit : un donneur l’appelle à sa base → il y va dans les trois secondes, et ne dort plus jusqu’à l’aube', async () => {
  let at = null;
  const sb = perte2({ onSleep: (s) => { if (!at && s.clock.t - T0 >= 60000) { at = s.clock.t; s._rdvPending = { at, cut: false }; } } });
  Object.assign(sb, { _rdvPending: null, _shelterInFlight: null, rdvReceiveStep: async () => { sb._rdvPending = null; sb.wentAt = sb.clock.t; sb.points = 18; return true; } });
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.ok(sb.wentAt - at <= 3000 && sb.runs === 0, `${sb.wentAt - at} ms`);
});

test('mourant, de jour : un équipier chasse pour lui → il attend au lieu de courir à 2 PV ; personne au bout de cent secondes, il y va', async () => {
  const go = async (came) => {
    const sb = ffSandbox({ onRun: (s) => { s.points = 6; }, onSleep: (s) => { if (came && s.clock.t - T0 >= 40000) s.points = 12; } });
    sb.bot.health = 2;
    sb._seenThreatDist = () => null;
    sb._teamClaims = { peek: (k) => (k === 'feed:moi' ? { by: 'B' } : null) };
    sb.feedPure = require('./foodRescue');
    vm.runInContext(fnSrc('feedHelpComing'), sb);
    assert.strictEqual((await ff(sb)).outcome, 'fed');
    return [sb.runs, sb.clock.t - T0, sb.events.filter((e) => e.type === 'food_rescue_wait').length];
  };
  const a = await go(true);
  assert.deepStrictEqual([a[0], a[1] <= 42000, a[2]], [0, true, 1]);
  const b = await go(false);
  assert.ok(b[0] === 1 && b[1] >= 100000 && b[1] <= 160000, String(b));
});

// carteE1/NethBot2 (19,75) et carteC9/NethBot2 (19,5) : 2,4 et 1,5 PV, sortis entre la fin de la nuit et le lever du soleil, morts.
test('petit matin, à 2 PV : terré jusqu’au soleil levé, puis la chasse ; en surface, un trou plutôt que debout dehors', async () => {
  const go = async (y) => {
    const sun = (s) => { const t = s.clock.t - T0; s.bot.time.timeOfDay = t < 60000 ? 22000 : t < 100000 ? 23600 : 200; };
    const sb = perte2({ nightUntil: 60000, onSleep: sun, onRun: (s) => { s.ranAt = s.ranAt || s.clock.t - 50000; s.points = 6; } });   // une sortie dure 50 s ici
    sb.bot.entity.position.y = y;
    assert.strictEqual((await ff(sb)).outcome, 'fed');
    return sb;
  };
  const under = await go(-24);
  assert.ok(under.ranAt - T0 >= 100000 && under.ranAt - T0 < 110000, String(under.ranAt - T0));
  assert.strictEqual(under.hides, 0);
  const top = await go(70);
  assert.ok(top.ranAt - T0 >= 100000 && top.hides >= 1, String(top.ranAt - T0));
});

test('perte2 : help_pick (pioche cassée) attend aussi ; indemne, il part tout de suite', async () => {
  const sb = perte2({ onRun: (s) => { s.points = 6; } });
  assert.strictEqual((await ff(sb, 'ensurePick')).outcome, 'fed');
  const ok = perte2(); ok.bot.health = 9;
  assert.strictEqual(await ff(ok, 'ensurePick'), null);
  assert.strictEqual(ok.events.length, 0);
});

test('à PV critiques, un but de craft (refusé de toute façon) ne court-circuite pas la porte ; la chasse si', async () => {
  const sb = perte2({ onRun: (s) => { s.points = 6; } });
  assert.strictEqual((await ff(sb, 'craft')).outcome, 'fed');
  const hunt = perte2();
  assert.strictEqual(await ff(hunt, 'huntCook'), null);
  assert.strictEqual(hunt.events.length, 0);
});

test('perte2 : horloge figée sur la nuit → à 12 min il sort manger quand même (à 2 PV, jamais la mine), et la porte se rouvre', async () => {
  const at = [];
  const sb = perte2({ nightUntil: 1e12, onRun: (s) => at.push(s.clock.t) });
  assert.strictEqual((await ff(sb)).outcome, 'no_food');
  assert.ok(at.length > 0 && at[0] - T0 >= H.NIGHT_WAIT_MAX_MS && at[0] - T0 <= H.NIGHT_WAIT_MAX_MS + 65000, String(at[0] - T0));
  assert.strictEqual(vm.runInContext('lowHpNightHold()', sb), false, 'la recherche de pioche redevient possible');
});

test('perte2 : la nuit, un donneur livre au fond ; faim à 0 → on sort quand même', async () => {
  const sb = perte2({ mates: [{ name: 'B', at: T0, foodStock: 40 }], onSleep: (s) => { if (s.clock.t >= T0 + 9000) s.points = 18; } });
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.deepStrictEqual([sb.runs, sb.seals], [0, 0]);
  assert.strictEqual(H.nightHold({ health: 2.16, food: 0, isNight: true }), false);
  assert.strictEqual(H.nightHold({ health: 2.16, food: 14, isNight: false }), false);
  assert.strictEqual(H.nightHold({ health: 2.16, food: 18, isNight: true }), false, 'il régénère');
});

test('perte2 : les autres portes vers la surface lisent la même garde (minuteur, pioche, remontée)', () => {
  assert.match(fnSrc('foodRunTick'), /lowHpNightHold\(\)\) return;/);
  const p = fnSrc('_recoverPickaxeInner');
  assert.ok(p.indexOf("'low_hp_night'") > 0 && p.indexOf("'low_hp_night'") < p.indexOf("'pick_recovery_trip'"));
  assert.match(SRC, /hurt: \(\) => [^\n]*!lowHpNightHold\(\)/);
});

test('wantsFood : blessé sans régénération possible → il le dit à 16 de faim (rdvp1/NethBot3), pas seulement à 10', () => {
  assert.strictEqual(H.wantsFood({ health: 0.99, food: 16, points: 0 }), true);
  assert.strictEqual(H.wantsFood({ health: 20, food: 10, points: 0 }), true);
  for (const o of [{ health: 20, food: 16, points: 0 }, { health: 2, food: 18, points: 0 }, { health: 2, food: 12, points: 3 }]) assert.strictEqual(H.wantsFood(o), false, JSON.stringify(o));
});

test('foodFirstStep : une pièce à livrer et la vie du trajet → la livraison passe avant la chasse (escp1 : 72 s de sorties à vide)', async () => {
  const sb = ffSandbox();
  sb.bot.health = 8.35;
  sb.aidGoesNow = (g) => g.skill === 'deliverIronAid';
  assert.strictEqual(await ff(sb, 'deliverIronAid'), null);
  assert.ok(!sb.events.some((e) => e.type === 'food_first'), JSON.stringify(sb.events));
  // Sous 6 PV sans rien pour remonter, l'inverse : manger d'abord.
  const weak = ffSandbox({ onRun: (s) => { s.points = 6; } });
  weak.bot.health = 4;
  weak.aidGoesNow = (g) => g.skill === 'deliverIronAid';
  await ff(weak, 'deliverIronAid');
  assert.strictEqual(weak.runs, 1);
});

test('nightHuntOk : en fer complet et au-dessus de 10 PV, à 6 de faim ou moins ; blessé, la règle des autres (carteE1/NethBot1 : 9 PV, mort)', () => {
  assert.deepStrictEqual([14, 6].map((food) => H.nightHuntOk({ worn: 4, food, cost: 60, health: 18 })), [false, true]);
  assert.strictEqual(H.nightHuntOk({ worn: 4, food: 14, cost: 13, health: 9 }), false);
  assert.strictEqual(H.nightHuntOk({ worn: 4, food: 4, cost: 13, health: 9 }), true, 'vraie faim, bête toute proche');
  assert.strictEqual(H.nightHuntOk({ worn: 4, food: 1, cost: null, health: 9 }), true, 'à l agonie, toujours');
  assert.match(fnSrc('foodNightBlocked'), /health: bot\.health/);
});

// 23/12, pausep1/NethBot3 et carteE1/NethBot2 : 15,6 min enterrés, la pièce de l'équipier en poche ou son fer à fondre.
const dyingDonor = (o = {}) => {
  const sb = perte2(Object.assign({ worn: ['a', 'b', 'c', 'd'] }, o));
  Object.assign(sb.bot, { health: 4.4, food: 9 });
  sb.asked = [];
  sb.dyingAidStep = (g) => { sb.asked.push(sb.clock.t); return o.step ? o.step(sb, g) : null; };
  return sb;
};
test('foodFirstStep, mourant, pièce prête et base à portée → la livraison part, ni trou ni chasse ; autre but → le planner choisit', async () => {
  const sb = dyingDonor({ step: () => 'go' });
  assert.strictEqual(await ff(sb, 'deliverIronAid'), null);
  assert.deepStrictEqual([sb.runs, sb.seals, sb.sheltered], [0, 0, undefined]);
  const other = dyingDonor({ step: () => 'call' });
  const r = await ff(other, 'smeltIron');
  assert.deepStrictEqual([r.wait, r.outcome, other.seals], [true, 'aid_ready', 0]);
});
test('foodFirstStep, mourant, retenu sous terre : il fond et forge pour son équipier, et ne part qu une fois le travail fini', async () => {
  const sb = dyingDonor({ step: (s) => (s.forge >= 3 ? 'call' : null) });
  sb.forge = 0;
  sb.donorPitStep = async () => { assert.ok(sb._nightHold > 0, 'les minuteurs le laissent en paix'); sb.forge++; return sb.forge < 3; };
  const r = await ff(sb, 'craft');
  assert.deepStrictEqual([sb.forge, r.outcome], [3, 'aid_ready']);
  assert.strictEqual(sb.asked.length, 1, 'rien demandé pendant qu il travaille');
  assert.strictEqual(sb._nightHold, 0);
});
test('carteE1/NethBot2, 9,72 : 5,6 PV, faim 17, de jour au fond, 26 fers pour un équipier → il forge, puis livre ; aucune chasse', async () => {
  const day = (o = {}) => {
    const sb = dyingDonor({ nightUntil: 0, onRun: (s) => { s.points = 6; }, step: (s) => (s.forge >= 3 ? 'call' : null) });
    Object.assign(sb.bot, { health: 5.6, food: 17 }, o.bot);
    if (o.y) sb.bot.entity.position.y = o.y;
    sb.forge = 0;
    sb.donorPitStep = async () => { sb.forge++; return sb.forge < 3; };
    return sb;
  };
  const sb = day();
  assert.strictEqual((await ff(sb, 'craft')).outcome, 'aid_ready');
  assert.deepStrictEqual([sb.forge, sb.runs, sb.seals], [3, 0, 0]);
  const hungry = day({ bot: { food: 6 } });
  assert.strictEqual((await ff(hungry, 'craft')).outcome, 'fed');
  assert.deepStrictEqual([hungry.forge, hungry.runs], [0, 1], 'affamé : manger d abord');
  const up = day({ y: 70 });
  await ff(up, 'craft');
  assert.deepStrictEqual([up.forge, up.runs], [0, 1], 'en surface, rien où s enfermer');
});

test('foodFirstStep : la survie tient encore le bot (warp, eau) → on attend, sans brûler d’essai (sec1 : six sorties à vide) ; jamais sans fin', async () => {
  const sb = ffSandbox({ busy: (s) => (s.clock.t < T0 + 9000 ? 'imminent' : null), onRun: (s) => { s.points = 6; } });
  await ff(sb);
  assert.strictEqual(sb.runs, 1);
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'food_first_wait').map((e) => e.why), ['imminent']);
  const stuck = ffSandbox({ busy: () => 'water', onRun: (s) => { s.points = 6; } });
  await ff(stuck);
  assert.strictEqual(stuck.runs, 1, 'au bout d’une minute on tente quand même');
});

test('panicThreatNear : pas de mur de panique quand personne n’est là (il volait le but de la chasse toutes les 8 s)', () => {
  for (const [d, want] of [[null, false], [30, false], [15, true], [3, true]]) {
    const sb = { _nearestThreatDist: () => d };
    vm.createContext(sb); vm.runInContext(fnSrc('panicThreatNear'), sb);
    assert.strictEqual(vm.runInContext('panicThreatNear()', sb), want, String(d));
  }
  const i = SRC.indexOf('onPanic: () => {'); const body = SRC.slice(i, SRC.indexOf('onDefensive:', i));
  assert.ok(body.indexOf('panicThreatNear()') > body.indexOf('panic_swim_up') && body.indexOf('panicThreatNear()') < body.indexOf("vital: 'panic_wall'"));
});

// ── carteB3 (23/12) : descendu blessé (7 PV ; à 6 et moins, dyingHungry), à jeun, pioche en main → il mine, il n'attend pas l'aube en bas ──
const miner = (o = {}) => {
  const sb = perte2(o);
  Object.assign(sb, { nightMine: H.nightMine, holdsPick: () => o.pick !== false, _nightMineAt: 0, foodNightBlocked: () => sb.isNight() });
  sb.bot.health = 7;
  return sb;
};
test('sous terre, la nuit, blessé à jeun, pioche en main → le but part tout de suite ; à l aube la chasse est neuve', async () => {
  const sb = miner({ onRun: (s) => { s.points = 6; } });
  for (let i = 0; i < 5; i++) { assert.strictEqual(await ff(sb), null); sb.clock.t += 60000; }
  assert.deepStrictEqual([sb.runs, sb.seals], [0, 0]);
  assert.ok(sb.events.every((e) => e.type === 'night_mine') && sb.events.length >= 4);
  sb.clock.t = T0 + 8 * 60000;
  assert.strictEqual((await ff(sb)).outcome, 'fed', 'le jour venu, il va manger');
  assert.strictEqual(sb.runs, 1);
});
test('sous terre à 6 PV tout rond → muré jusqu’à l’aube, même la pioche en main ; à 7 PV, un monstre à 5 blocs ne l’arrête pas', async () => {
  const six = miner({ onRun: (s) => { s.points = 6; } }); six.bot.health = 6;
  assert.strictEqual((await ff(six)).outcome, 'fed');
  assert.ok(six.seals >= 1);
  const sb = miner();
  sb._nearestThreatDist = () => 5;
  assert.strictEqual(await ff(sb), null);
  assert.deepStrictEqual([sb.seals, sb.clock.t - T0], [0, 0]);
});
test('sous terre, un donneur connu → on demande et on attend 45 s, puis on mine', async () => {
  const sb = miner({ mates: [{ name: 'B', at: T0 + 60000, foodStock: 40 }] });
  assert.strictEqual(await ff(sb), null);
  assert.strictEqual(sb.events[0].type, 'food_ask');
  assert.ok(sb.clock.t - T0 >= H.WAIT_GIFT_MS && sb.clock.t - T0 < H.WAIT_GIFT_MS + 5000);
});
// Retenu par `foodRunTick` à 6 de faim (site11/NethBot3), il descend à 4 : cette porte-ci chasse sans passer par le minuteur.
test('au fond, la nuit, complet, 20 PV, personne à chasser là-haut → il mine, à 6 comme à 4 de faim ; une bête près de la base → il y va', async () => {
  const go = async (food, vain) => {
    const sb = miner({ worn: ['a', 'b', 'c', 'd'], onRun: (s) => { s.points = 6; } });
    Object.assign(sb, { foodNightBlocked: () => false, nightTripVain: () => vain });
    Object.assign(sb.bot, { health: 20, food });
    const r = await ff(sb);
    return [r ? r.outcome : 'le but part', sb.runs, sb.seals, sb.events.length ? sb.events[0].type : '-'].join(' ');
  };
  assert.strictEqual(await go(6, true), 'le but part 0 0 -');
  assert.strictEqual(await go(4, true), 'le but part 0 0 night_mine');
  assert.strictEqual(await go(4, false), 'fed 1 0 food_first');
});

test('foodHerdKnown : un troupeau mémorisé qu on verrait d ici, sans une bête, n est plus connu (site11/NethBot3) ; plus loin, avec une bête ou à peine arrivé, si', () => {
  const HR = require('./huntReach'); const FT = require('./foodTrip');
  const known = (x, o = {}) => {
    const sb = { bot: { entity: { position: { x: 0, y: 66, z: 0 } }, entities: o.see || {} }, Date: { now: () => T0 }, nearestPassive: () => null, HUNT_SIGHT_RADIUS: 96, PASSIVE_NAMES: HR.PASSIVE_NAMES, _tpAt: o.tpAt || 0,
      knownHerdNear: HR.knownHerdNear, herdsLoad: HR.herdsLoad, triedCellsLoad: FT.triedCellsLoad, loadBaseState: () => ({ herds: [{ x, z: 0, n: 3, at: T0 - 60000 }] }) };
    vm.createContext(sb);
    vm.runInContext(['herdGone', 'herdsLeft', 'foodHerdKnown'].map(fnSrc).join('\n'), sb);
    return sb.foodHerdKnown();
  };
  assert.deepStrictEqual([known(58), known(120), known(58, { see: { 1: { name: 'pig', position: { x: 70, y: 66, z: 0 } } } }), known(58, { tpAt: T0 - 2000 })], [false, true, true, true]);
});

test('trois expéditions de suite sans un pas → relâché, pas seize essais (carteC2/NethBot3)', async () => {
  const sb = ffSandbox({ runMs: () => 100, onRun: (s) => { s._tripStillAt = s.clock.t; } });
  sb._tripStillAt = 0; sb.bot.health = 8;
  assert.strictEqual(await ff(sb), null);
  assert.strictEqual(sb.runs, H.MAX_STILL_TRIPS);
  assert.strictEqual(sb.events.at(-1).outcome, 'released');
  const moving = ffSandbox({ runMs: () => 100 }); moving._tripStillAt = 0; moving.bot.health = 8;
  await ff(moving);
  assert.strictEqual(moving.runs, 12 + H.MAX_RUNS, 'bloqué par autre chose (combat, warp) : inchangé');
});

// ── escp1/NethBot2 (23/12) : 1 PV, faim 12, poche vide → `help_mountain`, `furnace`, `iron_ore`, chute mortelle ──
test('dyingHungry : sous 6 PV sans rien pour remonter, tenu jusqu à 10 PV ou 18 de faim', () => {
  const d = (health, food, points, was) => H.dyingHungry({ health, food, points, was });
  assert.deepStrictEqual([d(1, 12, 0), d(6, 17, 0), d(6.1, 12, 0), d(8, 12, 0, true), d(10, 12, 0, true)], [true, true, false, true, false]);   // 6,0 compris (pausep1/NethBot2)
  assert.deepStrictEqual([d(1, 18, 0), d(1, 12, 3), d(1, null, 0), d(0, 12, 0)], [false, false, false, false]);
});

test('mourant : ni mine, ni four, ni montagne ; il cherche, se repose, recommence, et ne rend jamais la main au but', async () => {
  for (const skill of ['branchMine', 'mountainIron', 'smeltIron', 'craft', 'gather', 'deliverIronAid']) {
    const sb = ffSandbox({ herd: false, worn: ['a', 'b', 'c', 'd'] });
    sb.bot.health = 1;
    for (let i = 0; i < 3; i++) {
      const r = await ff(sb, skill);
      assert.deepStrictEqual([r && r.wait, r && r.outcome], [true, 'no_food'], skill);
    }
    assert.strictEqual(sb.runs, 6, 'deux sorties, une pause, et on repart');
    assert.ok(sb.events.some((e) => e.type === 'food_only') && sb.events.some((e) => e.type === 'food_only_rest'));
  }
  const saved = ffSandbox({ onRun: (s) => { s.points = 6; } }); saved.bot.health = 1;
  assert.strictEqual((await ff(saved)).outcome, 'fed');
  const eat = ffSandbox(); eat.bot.health = 1;
  assert.strictEqual(await ff(eat, 'huntCook'), null, 'aller chasser, c est le but même');
});

test('mourant sous terre la nuit → il ne mine pas (carteC9/NethBot2, escp1/NethBot1 : morts 1 à 5 min après) ; il attend l aube muré', async () => {
  const sb = miner({ onRun: (s) => { s.points = 6; } });
  sb.bot.health = 1.5;
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.ok(sb.seals >= 1 && sb.clock.t - T0 >= 7 * 60000);
  assert.ok(!sb.events.some((e) => e.type === 'night_mine'));
});

test('mourant de nuit, relâché il y a peu, 8 PV dans le mode → à l abri quand même ; nourri, l attente est oubliée', async () => {
  const sb = perte2({ onRun: (s) => { s.points = 6; } });
  sb._ff = { since: 0, runs: 0, releasedAt: T0 - 60000 };
  assert.strictEqual((await ff(sb)).outcome, 'fed');
  assert.ok(sb.seals >= 1 && sb.runs === 1);
  sb._dying = true; sb.points = 0; sb.bot.health = 8;
  assert.strictEqual(H.nightHold({ health: 8, food: 14, isNight: true }), false);
  const eight = perte2({ onRun: (s) => { s.points = 6; } }); eight._dying = true; eight.bot.health = 8;
  await ff(eight);
  assert.ok(eight.seals >= 1, 'le mode tient jusqu à 10 PV');
  const fed = ffSandbox(); fed.points = 6; fed._ff = { since: 0, runs: 0, releasedAt: 0, heldMs: 700000 };
  await ff(fed);
  assert.strictEqual(fed._ff.heldMs, undefined);
});

test('livraison en main, armure complète, 8 PV, faim 4 → elle passe d abord (escp1/NethBot2 : 10 min devant son plastron) ; sous 6 PV, non', async () => {
  const sb = ffSandbox({ worn: ['a', 'b', 'c', 'd'] });
  Object.assign(sb.bot, { health: 8.35, food: 4 });
  assert.strictEqual(await ff(sb, 'deliverIronAid'), null);
  assert.strictEqual(sb.runs, 0);
  const bare = ffSandbox({ worn: ['a'] }); Object.assign(bare.bot, { health: 8.35, food: 4 });
  await ff(bare, 'deliverIronAid');
  assert.ok(bare.runs > 0);
});

test('un essai sans proie ne se refait pas sur place (escp1/NethBot2 : vingt fois 1 ms) ; jour levé, bête en vue ou 30 blocs plus loin → si', async () => {
  const night = (o = {}) => { const sb = ffSandbox({ nightUntil: 7 * 60000, runMs: () => 1, onRun: (s) => { s._huntLast = { at: s.clock.t, trip: 'night' }; }, ...o }); Object.assign(sb.bot, { health: 8.35, food: 4 }); return sb; };
  const sb = night();
  for (let i = 0; i < 6; i++) { assert.strictEqual(await ff(sb, 'mountainIron'), null, 'le but repart'); sb.clock.t += 20000; }
  assert.strictEqual(sb.runs, 1);
  sb.bot.entity.position.x = 31;
  await ff(sb, 'mountainIron');
  assert.strictEqual(sb.runs, 2, 'déplacé');
  sb.prey = true;
  await ff(sb, 'mountainIron');
  assert.ok(sb.runs > 2, 'bête en vue');
  const dawn = night(); await ff(dawn, 'mountainIron'); const n = dawn.runs;
  dawn.clock.t = T0 + 4 * 60000; await ff(dawn, 'mountainIron');
  assert.strictEqual(dawn.runs, n);
  const v = { at: T0, x: 0, z: 0, day: false }; const at = { pos: { x: 0, z: 0 }, now: T0 + 1000 };
  assert.deepStrictEqual([H.vainStill(v, { ...at, day: false }), H.vainStill(v, { ...at, day: true }), H.vainStill(v, { ...at, day: false, now: T0 + H.VAIN_MAX_MS })], [true, false, false]);
});

test('index.js : un but de mine en cours est coupé quand le bot tombe sous 6 PV sans rien pour remonter ; variables au niveau module', () => {
  for (const v of ['_dying', '_dyingSaidAt', '_huntLast']) assert.match(SRC, new RegExp('^let ' + v + '\\b', 'm'), v);
  assert.match(SRC, /setInterval\(\(\) => \{ try \{ dyingCutTick\(\); \}/);
  const cut = fnSrc('dyingCutTick');
  assert.ok(cut.indexOf('!dyingNow()') > 0 && cut.indexOf('bot.pvp.target') > 0 && cut.indexOf('criticalGesture()') > 0);
  assert.strictEqual(C.foodRunNeeded({ food: 12, health: 1, foodItems: 0, now: 1e6 + 61000, lastRunAt: 1e6, cooldownMs: 15 * 60000 }), true);
  assert.strictEqual(C.foodRunNeeded({ food: 12, health: 8, foodItems: 0, now: 1e6 + 61000, lastRunAt: 1e6, cooldownMs: 15 * 60000 }), false);
});

// AVANT LA CHASSE, LE FOUR (24/12 : dix fois un affamé est parti chasser avec du brut à fondre en poche).
test('foodFirstStep : bête en vue → four allumé avant la sortie ; aucune bête → pas d allumage', async () => {
  for (const prey of [true, false]) {
    const sb = ffSandbox({ onRun: (s) => { s.points = 6; } });
    sb.prey = prey; sb.lights = [];
    sb.lightBeforeHunt = async (why, opts) => { sb.lights.push([why, opts.forge, sb.runs]); sb.clock.t += 3000; return 'lit'; };
    await ff(sb);
    assert.deepStrictEqual(sb.lights, prey ? [['food_first', false, 0]] : [], `prey=${prey}`);
    assert.strictEqual(sb.runs, 1);
  }
});

test('surfaceTripNeeded : le même plancher que la marche — sous ciel ouvert elle part dès 50, la base attend 6 de faim', () => {
  const T = require('./foodTrip');
  for (const y of [49, 50, 52, 57, 58, 64]) for (const openSky of [true, false]) {
    const walk = T.shouldFoodTrip({ points: 0, passiveInView: false, isDay: true, y, openSky }).go;
    assert.strictEqual(C.surfaceTripNeeded({ y, food: 9, foodItems: 0, enclosed: true, homeDist: 90, openSky }), !walk, `y ${y}, ciel ${openSky}`);
  }
});
