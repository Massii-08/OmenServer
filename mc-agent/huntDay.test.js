'use strict';
// Chasse efficace et bien placée (23/12) : marche par étapes, butin ramassé et compté, chasse au passage, réserve du
// soir, partage à pied. Le texte réel d'index.js est exécuté en bac à sable.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const EventEmitter = require('node:events');
const { Vec3 } = require('vec3');
const hunt = require('./skills/hunt');
const H = require('./hungerFirst');
const F = require('./food');
const { runHuntCook } = require('./foodRun');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const T0 = 1e12;
const beast = (id, x, y = 64, z = 0, name = 'cow') => ({ id, name, isValid: true, position: new Vec3(x, y, z) });

/** Monde factice : horloge virtuelle ; `goto` fait marcher le bot de 1 bloc par 250 ms vers le but, sauf si `walk` dit non. */
function world(preys, { walk = () => true, onGoto, food = [] } = {}) {
  const bot = new EventEmitter();
  let t = 0; let cur = null;
  bot.goals = [];
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.entities = Object.fromEntries(preys.map((p) => [p.id, p]));
  bot.nearestEntity = () => null;
  bot.inventory = { items: () => food.filter((i) => i.count > 0) };
  bot.equip = async () => {};
  const settle = (e) => { const c = cur; cur = null; if (c) { if (e) c.no(e); else c.ok(); } };
  bot.pathfinder = {
    goal: null,
    setGoal(g) { bot.pathfinder.goal = g; if (!g) settle(Object.assign(new Error('x'), { name: 'GoalChanged' })); },
    goto(g) {
      bot.goals.push({ x: g.x, y: g.y, z: g.z, t });
      bot.pathfinder.goal = g;
      return new Promise((ok, no) => { cur = { g, ok, no }; const e = onGoto && onGoto(g, t); if (e) settle(e); });
    },
  };
  bot.pvp = { target: undefined, attack(e) { e.isValid = false; bot.emit('entityDead', e); if (bot.onKill) bot.onKill(e); }, stop() {} };
  const tick = async (ms = 250) => {
    t += ms;
    const g = bot.pathfinder.goal;
    if (g && walk(g, t)) {
      const p = bot.entity.position; const d = Math.hypot(g.x - p.x, g.z - p.z);
      const s = Math.min(d, ms / 250);
      if (d > 0.3) bot.entity.position = new Vec3(p.x + (g.x - p.x) / d * s, p.y, p.z + (g.z - p.z) / d * s);
      if (cur && d <= 1) settle();
    }
    if (bot.onTick) bot.onTick();
    await null;
  };
  return { bot, deps: { now: () => t, tick, sleep: tick } };
}

test('bête à 70 blocs : on s’en approche par bonds de 24 blocs, jamais un but à 70', async () => {
  const w = world([beast(1, 70)]);
  const r = await hunt.huntPassive(w.bot, { count: 1, maxDistance: 96 }, null, w.deps);
  assert.strictEqual(r.kills, 1);
  assert.ok(Math.abs(w.bot.goals[0].x) <= 25, JSON.stringify(w.bot.goals[0]));
});

test('A* expiré : le chemin PARTIEL est suivi, pas effacé par un but reposé aussitôt', async () => {
  let n = 0;
  const timeout = () => (n++ === 0 ? Object.assign(new Error('Took to long to decide path to goal!'), { name: 'Timeout' }) : null);
  const w = world([beast(1, 26)], { onGoto: timeout });
  const r = await hunt.huntPassive(w.bot, { count: 1, maxDistance: 96 }, null, w.deps);
  assert.strictEqual(r.kills, 1);
  assert.ok(!w.bot.goals[1] || w.bot.goals[1].t - w.bot.goals[0].t >= 1000, JSON.stringify(w.bot.goals));
});

test('le cap direct ne passe pas : on contourne ; rien ne passe : abandon en ≤ 11 s, avec la cause', async () => {
  const side = world([beast(1, 60)], { walk: (g) => Math.abs(g.z) > 5 || side.bot.entity.position.z > 5 });
  assert.strictEqual((await hunt.huntPassive(side.bot, { count: 1, maxDistance: 96 }, null, side.deps)).kills, 1);
  const seen = [];
  const wall = world([beast(1, 60)], { walk: () => false });
  const r = await hunt.huntPassive(wall.bot, { count: 1, maxDistance: 96 }, null, { ...wall.deps, onPrey: (o) => seen.push(o) });
  assert.strictEqual(r.ok, false);
  assert.ok(wall.deps.now() <= 11000, 'durée ' + wall.deps.now());
  assert.strictEqual(seen[0].why, 'astar_timeout');
});

test('stuck : la cause dit l’eau, le but volé, le pas de chemin', () => {
  const b = (o) => ({ entity: {}, ...o });
  assert.strictEqual(hunt.stuckWhy(b({ entity: { isInWater: true } })), 'water');
  assert.strictEqual(hunt.stuckWhy(b(), { stolen: 3, timeout: 0, noPath: 0 }), 'goal_stolen');
  assert.strictEqual(hunt.stuckWhy(b(), { stolen: 0, timeout: 2, noPath: 0 }), 'astar_timeout');
  assert.strictEqual(hunt.stuckWhy(b(), { noPath: 1 }), 'no_path');
  assert.strictEqual(hunt.stuckWhy(b(), {}), 'no_progress');
});

test('choix : la bête perchée à 20 blocs passe après celle de plain-pied à 35 ; une bête ratée d’ici n’est pas revisée', async () => {
  const cliff = beast(1, 20, 74); const flat = beast(2, 35);
  const w = world([cliff, flat]);
  assert.strictEqual(hunt.cheapestPrey(w.bot).prey, flat);
  const lone = beast(3, 60);
  const v = world([lone], { walk: () => false });
  await hunt.huntPassive(v.bot, { count: 1, maxDistance: 96 }, null, v.deps);
  assert.strictEqual(hunt.cheapestPrey(v.bot), null, 'même endroit, même échec');
  v.bot.entity.position = new Vec3(0, 64, 40);
  assert.strictEqual(hunt.cheapestPrey(v.bot).prey, lone, 'd’ailleurs, on peut réessayer');
});

test('butin : les morceaux tombés à 3 blocs du lieu de mort sont ramassés un par un', async () => {
  const food = [{ name: 'beef', count: 0 }];
  const w = world([beast(1, 3)], { food });
  w.bot.onKill = (e) => {
    for (const [i, z] of [[90, 3], [91, -3]]) w.bot.entities[i] = { id: i, name: 'item', isValid: true, position: new Vec3(e.position.x, 64, z), getDroppedItem: () => ({ name: 'beef' }) };
  };
  w.bot.onTick = () => {
    for (const it of Object.values(w.bot.entities)) {
      if (it.name === 'item' && it.isValid && it.position.distanceTo(w.bot.entity.position) <= 1.2) { it.isValid = false; food[0].count++; }
    }
  };
  const r = await hunt.huntPassive(w.bot, { count: 1 }, null, w.deps);
  assert.deepStrictEqual([food[0].count, r.loot], [2, 6]);
});

test('butin : viande avalée pendant la sortie → la sortie a nourri (loot), pas « stérile »', async () => {
  const events = [];
  const r = await runHuntCook({
    inventory: () => ({}), passiveInView: () => true, hunt: async () => ({ ok: true, kills: 1, loot: 3 }),
    cookLot: async () => 0, hasRod: () => false, fish: async () => null, emit: (e) => events.push(e),
  }, 4);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(events.at(-1).loot, 3);
});

test('grazeWhy : la raison du refus ; à mains nues seulement à nos pieds ; un but coupé pour plus près encore', () => {
  const s = { points: 0, y: 68, isDay: true, preyDist: 12, hostileDist: null, armed: true, food: 20, lastAt: 0, now: T0 };
  assert.strictEqual(H.grazeWhy(s), null, 'quelle que soit la faim');
  for (const [o, why] of [[{ points: 12 }, 'stocked'], [{ preyDist: 60 }, 'far'], [{ armed: false }, 'unarmed'], [{ isDay: false }, 'night'],
    [{ spentMs: 60000 }, 'budget'], [{ preyDist: 22, cut: true }, 'far'], [{ preyDist: null }, 'no_prey']]) assert.strictEqual(H.grazeWhy({ ...s, ...o }), why);
  assert.strictEqual(H.grazeWhy({ ...s, armed: false, preyDist: 8 }), null);
});

test('duskWhy : une sortie avant la nuit, seulement si la réserve ne tient pas et que quelque chose est accessible', () => {
  const s = { tod: 9000, isDay: true, tries: 0, lastAt: 0, now: T0, points: 0, food: 14, y: 70, hostileDist: null, armed: true, cost: 50 };
  assert.strictEqual(H.duskWhy(s), null);
  for (const [o, why] of [[{ tod: 5000 }, 'not_dusk'], [{ tod: 12500 }, 'not_dusk'], [{ tries: 2 }, 'done'], [{ tries: 1, lastAt: T0 - 5000 }, 'cooldown'], [{ points: 12 }, 'stocked'],
    [{ cost: 90 }, 'far'], [{ cost: null }, 'far'], [{ y: 40 }, 'underground']]) assert.strictEqual(H.duskWhy({ ...s, ...o }), why);
  assert.strictEqual(H.duskWhy({ ...s, cost: 90, herdDist: 80 }), null);
  // 23/12 : dès 5 min (outils faits), une bête accessible ; mais pas d'expédition vers un troupeau à cette heure-là
  assert.strictEqual(H.duskWhy({ ...s, tod: 6500, cost: 40 }), null);
  assert.strictEqual(H.duskWhy({ ...s, tod: 6500, cost: 55 }), 'far');
  assert.strictEqual(H.duskWhy({ ...s, tod: 6500, cost: 90, herdDist: 80 }), 'far');
});

test('sterileHere : même endroit → on attend 3 min (90 s en famine) ; ailleurs → tout de suite', () => {
  const s = { at: T0, from: { x: 0, z: 0 }, pos: { x: 5, z: 5 }, now: T0 + 45000, food: 9 };
  assert.strictEqual(H.sterileHere(s), true);
  assert.strictEqual(H.sterileHere({ ...s, pos: { x: 50, z: 0 } }), false);
  assert.strictEqual(H.sterileHere({ ...s, now: T0 + 181000 }), false);
  assert.strictEqual(H.sterileHere({ ...s, now: T0 + 95000, food: 2 }), false);
});

// ── câblage exécuté ───────────────────────────────────────────────────────────────────────────────
const fnSrc = (name) => { const i = SRC.search(new RegExp('^(async )?function ' + name + '\\(', 'm')); return SRC.slice(i, SRC.indexOf('\n}\n', i) + 2); };
const line = (re) => SRC.match(re)[0];
function sandbox(o = {}) {
  const sb = {
    events: [], hunts: [], walks: [], stops: 0, NO_GIVE: true, IS_MAPPER: false, HUNT_SIGHT_RADIUS: 96, console,
    foodPoints: () => o.points || 0, buildCtxInv: () => ({}), cautionNightNow: () => false, _nearestThreatDist: () => null, bestWeapon: () => (o.armed === false ? null : {}),
    cheapestPrey: () => (o.cost == null ? null : { cost: o.cost, prey: { position: new Vec3(o.flat == null ? o.cost : o.flat, 70, 0) } }), loadBaseState: () => ({}), herdsLoad: () => [], triedCellsLoad: () => null,
    HOLD_HP: H.HOLD_HP, hurtDawn: H.hurtDawn, packWhy: H.packWhy, PACK_POINTS: H.PACK_POINTS, preyGroup: () => o.group || 1, _wornArmor: () => ({ size: o.worn || 0 }), foodStock: () => o.meals || 0, _lifeGen: 1,
    knownHerdNear: () => o.herd || null, grazeWhy: H.grazeWhy, duskWhy: H.duskWhy, GRAZE_POINTS: H.GRAZE_POINTS, GRAZE_DIST_HUNGRY: H.GRAZE_DIST_HUNGRY, GRAZE_HUNGER: H.GRAZE_HUNGER, DUSK_COST: H.DUSK_COST, DUSK_FROM: H.DUSK_FROM,
    _huntCookBusy: 0, _foodRunBusy: false, _foodTripBusy: false, _skillInFlight: 0, _curGoal: null, taskToken: { cancelled: false },
    _rdvBusy: false, _rdvPending: null, _stillBusy: false, _imminentBusy: false, _smeltOppBusy: false, _armorBusy: false, _migrating: false, _escaping: false,
    _deathDebtBusy: false, _craftDepth: 0, _nightHold: 0, _shelterInFlight: null, isInWater: () => false, criticalGesture: () => false, stopMotion: () => { sb.stops++; },
    boundedTask: async (f) => f({ cancelled: false }), swallow: (c, e) => { throw e; }, pickJunkToToss: () => null,
    foodTripWalk: async (a) => { sb.walks.push(a.cell); return { moved: 60 }; },
    huntPassive: async (b, opt, tok, d) => { sb.hunts.push(opt); d.onPrey({ name: 'cow', outcome: 'kill', loot: 6 }); return { ok: true, kills: 1 }; },
    bot: { username: 'moi', food: o.food == null ? 14 : o.food, entity: { position: new Vec3(0, 70, 0) }, time: { timeOfDay: o.tod || 4000, day: 0 }, pvp: {}, currentWindow: null },
  };
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  vm.runInContext(['let _grazeAt = 0; let _grazeOk = false; let _foodLooted = 0;', line(/^let _grazeDay = .*$/m), line(/^let _pack = .*$/m), line(/^let _grazePreempted = [^;]*;/m), 'let _grazeSaidAt = 0;',
    fnSrc('noteHuntPrey'), fnSrc('huntMakeRoom'), fnSrc('huntWorth'), fnSrc('grazeLook'), fnSrc('grazeStep'), line(/^const GRAZE_CUT = .*$/m), line(/^const WOOD_FIRST_MS = .*$/m), fnSrc('grazeCutTick')].join('\n'), sb);
  sb.G = (c) => vm.runInContext(c, sb);
  return sb;
}

test('entre deux bêtes : blessé ou affamé, il mange ce qu il vient de ramasser ; indemne, il enchaîne', async () => {
  const bite = async (health, food, points) => {
    const sb = { bot: { health, food }, bites: 0, foodPoints: () => points, buildCtxInv: () => ({}), HOLD_HP: 6, HURT_BITE_HP: 10, hungerNetTick: async () => { sb.bites++; } };
    vm.createContext(sb);
    vm.runInContext(fnSrc('huntBite') + '\n' + fnSrc('huntHealReady'), sb);
    await sb.huntBite();
    return [sb.bites, sb.huntHealReady()];
  };
  assert.deepStrictEqual(await bite(6, 9, 3), [1, false], 'une vache : pas encore de quoi remonter à 18');
  assert.deepStrictEqual(await bite(6, 12, 9), [1, true], 'de quoi : la chasse s arrête');
  assert.deepStrictEqual(await bite(18, 7, 9), [1, false]);
  assert.deepStrictEqual(await bite(18, 14, 9), [0, false]);
  assert.deepStrictEqual(await bite(5, 9, 0), [0, false], 'rien ramassé');
  assert.deepStrictEqual(await bite(5, 20, 0), [0, true], 'repu : la vie remonte');
  for (const f of ['huntCookGoal', 'grazeStep']) assert.match(fnSrc(f), /between: \(\) => huntBite\(\)/);
  assert.match(fnSrc('huntCookGoal'), /enough: \(\) => huntHealReady\(\)/);
});

test('grazeLook : à 6 PV et moins, aucune bête « au passage » (le soin ou le repas d abord) ; à 7, si', async () => {
  const sb = sandbox({ cost: 5 });
  sb.bot.health = 6;
  assert.deepStrictEqual([sb.G('grazeLook(false).mode'), sb.G('grazeLook(false).why')], [null, 'hurt']);
  await sb.G('grazeStep({ name: "logs" })');
  assert.strictEqual(sb.hunts.length, 0);
  sb.bot.health = 7;
  assert.strictEqual(sb.G('grazeLook(false).mode'), 'graze');
});

test('grazeStep : bête à deux pas → chasse, le butin est compté ; bête loin → refus TRACÉ, une fois par minute', async () => {
  const sb = sandbox({ cost: 12 });
  await sb.G('grazeStep({ name: "logs" })');
  assert.deepStrictEqual([sb.hunts.length, sb.events.at(-1).type, sb.events.at(-1).loot, sb.G('_huntCookBusy')], [1, 'graze_done', 6, 0]);
  const far = sandbox({ cost: 80 });
  await far.G('grazeStep({ name: "logs" })'); await far.G('grazeStep({ name: "logs" })');
  assert.deepStrictEqual(far.events.map((e) => [e.type, e.why, e.cost]), [['graze_skip', 'far', 80]]);
});

test('avant la nuit : une seule sortie, vers la bête en vue ou le troupeau connu ; jamais si la réserve tient', async () => {
  const sb = sandbox({ cost: 90, herd: { x: 80, z: 0, dist: 80 }, tod: 9500 });
  await sb.G('grazeStep({ name: "x" })'); await sb.G('grazeStep({ name: "x" })');
  assert.deepStrictEqual([sb.walks.length, sb.hunts.length, sb.events[1].mode, sb.G('_foodTripBusy')], [1, 1, 'dusk', false]);
  const ok = sandbox({ cost: 50, tod: 9500, points: 12 });
  await ok.G('grazeStep({ name: "x" })');
  assert.strictEqual(ok.hunts.length, 0);
});

// LA BONNE CHASSE (23/12) : neuf parties, première viande entre 2 et 22 min avec dix à vingt-sept bêtes autour du départ.
test('packWhy : tôt, de jour, un troupeau à portée ; une fois ; complet sans trois repas → avant de repartir', () => {
  const s = { isDay: true, tod: 2500, armed: true, y: 68, hostileDist: null, cost: 54, flat: 40, group: 4, tries: 0, lastAt: 0, now: T0, worn: 0, meals: 0 };
  assert.strictEqual(H.packWhy(s), null, 'carteC9 : 54, 60 et 67 de coût après l’épée, refusés `far`');
  for (const [o, why] of [[{ isDay: false }, 'night'], [{ tod: 9000 }, 'late'], [{ y: 40 }, 'underground'], [{ armed: false }, 'unarmed'], [{ tries: 2 }, 'done'],
    [{ lastAt: T0 - 5000 }, 'cooldown'], [{ hostileDist: 9 }, 'hostile'], [{ cost: 90 }, 'far'], [{ flat: 60, cost: 60 }, 'far'], [{ group: 1 }, 'far'], [{ cost: null }, 'far']])
    assert.strictEqual(H.packWhy({ ...s, ...o }), why, JSON.stringify(o));
  const donor = { ...s, worn: 4, tod: 9500, group: 1 };
  assert.strictEqual(H.packWhy(donor), null, 'complet : même tard, même une bête seule');
  assert.strictEqual(H.packWhy({ ...donor, meals: 3 }), 'stocked');
  assert.strictEqual(H.packWhy({ ...donor, cost: null, herdDist: 80 }), null, 'ou le troupeau mémorisé');
  assert.strictEqual(H.packWhy({ ...s, cost: null, herdDist: 80 }), 'far', 'au début, pas d’expédition');
});

test('la bonne chasse passe avant le fer, une fois par jour ; elle ne coupe pas la montagne', async () => {
  const sb = sandbox({ cost: 54, flat: 40, group: 4, tod: 2500 });
  sb.mountainIronForPlanner = () => ({ x: 1 });
  await sb.G('grazeStep({ name: "mountain_iron" })');
  assert.deepStrictEqual([sb.hunts.length, sb.hunts[0].count, sb.events.at(-1).mode, sb.G('_grazeDay.spent')], [1, 6, 'early', 0]);
  await sb.G('grazeStep({ name: "mountain_iron" })');
  assert.strictEqual(sb.hunts.length, 1, 'une minute entre deux essais');
  const cut = (skill, cost) => {
    const c = sandbox({ cost, flat: cost, group: 4, tod: 2500 });
    const sk = { cancelled: false, skillParent: { cancelled: false } };
    Object.assign(c, { taskToken: sk, _skillInFlight: 1, _curGoal: { name: 'x', skill, at: Date.now() - 60000 } });
    c.G('grazeCutTick()');
    return sk.cancelled;
  };
  assert.deepStrictEqual([cut('gatherLog', 36), cut('gatherLog', 48), cut('mountainIron', 36)], [true, false, false]);
});

// Lancées au moment de partir pour le fer (carteD1/NethBot3, dixp1/NethBot1) : deux sur deux sans une bête, 37 et 24 s, `astar_timeout` à 39 blocs.
test('sur le départ pour le fer de montagne, la bonne chasse ne va qu à un troupeau tout proche ; avant un autre but, comme avant', async () => {
  const go = async (skill, cost) => { const sb = sandbox({ cost, flat: cost, group: 4, tod: 2500 }); await sb.G('grazeStep({ name: "x", skill: "' + skill + '" })'); return sb.hunts.length; };
  assert.deepStrictEqual([await go('mountainIron', 39), await go('mountainIron', 30), await go('gatherLog', 39)], [0, 1, 1]);
});

test('un donneur complet sans trois repas chasse avant de repartir en montagne ; une livraison en main passe d’abord', async () => {
  const o = { cost: 90, herd: { x: 80, z: 0, dist: 80 }, tod: 4600, worn: 4, meals: 0 };
  const sb = sandbox(o);
  sb.mountainIronForPlanner = () => ({ x: 1 });
  await sb.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
  assert.deepStrictEqual([sb.walks.length, sb.hunts.length, sb.events.at(-1).mode], [1, 1, 'donor']);
  const del = sandbox(o);
  await del.G('grazeStep({ name: "help_deliver", skill: "deliverIronAid" })');
  assert.strictEqual(del.hunts.length, 0);
  const fed = sandbox({ ...o, meals: 3 });
  await fed.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
  assert.strictEqual(fed.hunts.length, 0);
});

// 23/12 : quatre chasses de donneurs à 13-20 de faim pendant qu'un équipier attendait, trois sans rien (pausep1/NethBot3 : 62 s, trois lapins, 6 de faim perdus).
test('un équipier attend son fer et ma faim peut attendre → ni expédition ni réserve du soir ; une bête à deux pas, si', async () => {
  const o = { cost: 90, herd: { x: 80, z: 0, dist: 80 }, worn: 4, meals: 0 };
  for (const tod of [4600, 9500]) {
    const sb = sandbox({ ...o, tod });
    sb.aidOverMeal = () => true;
    await sb.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
    assert.deepStrictEqual([sb.walks.length, sb.hunts.length, sb.events.at(-1).type, sb.events.at(-1).pack], [0, 0, 'graze_skip', 'aid_first'], String(tod));
  }
  const near = sandbox({ ...o, cost: 12, tod: 4600 });
  near.aidOverMeal = () => true;
  await near.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
  assert.deepStrictEqual([near.hunts.length, near.events.at(-1).mode], [1, 'graze']);
});

// carteC10/NethBot3 (39,4 min) : complet, faim 9, jamais mangé de la partie, une bête à 104 et un troupeau connu à 45 ; `graze_skip far`,
// parti livrer en montagne, mort de faim à 44,3. L'aube : à 8,7 PV, il attend le soleil levé.
test('carteC10 : complet, faim 9, rien en poche → il va au troupeau connu avant de repartir ; blessé, au soleil levé', async () => {
  const go = async (tod, hp) => {
    const sb = sandbox({ cost: 104, food: 9, herd: { x: -45, z: 0, dist: 45 }, tod, worn: 4, meals: 0 });
    sb.bot.health = hp;
    await sb.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
    return [sb.walks.length, sb.hunts.length, sb.events.length ? sb.events.at(-1).mode || sb.events.at(-1).why : null].join(' ');
  };
  assert.deepStrictEqual([await go(23280, 20), await go(200, 8.7), await go(23280, 8.7)], ['1 1 donor', '1 1 donor', '0 0 night']);
});

// 23 rafales relevées, 234 s, trois suivies d'un repas : `pvp.attack` sur la bête la plus proche, dix fois 1,5 s, sans ramasser ni s'arrêter.
test('avant un but, la survie se bat, fuit et mange, mais ne chasse plus (grazeStep s en charge) ; le cartographe, si', async () => {
  const go = async (o) => {
    const sb = { NO_GIVE: true, IS_MAPPER: false, taskToken: {}, bot: {}, emit() {}, skeletonFirstFlee: 1, shelterHoldNow: 2, strikeInPlace: 3, fightGateDeps: () => ({}), sleep: async () => {}, deps: null, ...o };
    sb.survivalTick = async (b, d) => { sb.deps = d; return null; };
    vm.createContext(sb);
    vm.runInContext(fnSrc('settleSurvivalKit'), sb);
    await sb.settleSurvivalKit();
    return sb.deps.hunt;
  };
  assert.deepStrictEqual([await go({}), await go({ IS_MAPPER: true }), await go({ NO_GIVE: false })], [false, true, true]);
});

// carteC34/NethBot1 : un squelette à 9 blocs, le bouclier levé coupe chaque bouchée ; 18 « manger » d'affilée, 62 s.
test('deux repas sans effet : on passe au travail ; une bouchée qui réussit, la boucle continue', async () => {
  const go = async (bite) => {
    let n = 0;
    const sb = { NO_GIVE: true, IS_MAPPER: false, taskToken: {}, bot: { food: 6 }, emit() {}, skeletonFirstFlee: 1, shelterHoldNow: 2, strikeInPlace: 3, fightGateDeps: () => ({}), sleep: async () => {} };
    sb.survivalTick = async () => { n += 1; bite(sb.bot, n); return 'eat'; };
    vm.createContext(sb);
    vm.runInContext(fnSrc('settleSurvivalKit'), sb);
    await sb.settleSurvivalKit();
    return n;
  };
  assert.strictEqual(await go(() => {}), 2);
  assert.strictEqual(await go((b) => { b.food += 1; }), 10, 'il mange vraiment : jusqu au cap');
  assert.strictEqual(await go((b, n) => { if (n === 2) b.food += 5; }), 4, 'la bouchée réussie remet le compteur à zéro');
});

test('pickFoodDonor : cloué et blessé, un équipier qui a deux repas suffit (carteC9 : 5 min à 3,3 PV, NethBot3 avait 13 points)', () => {
  const mates = [{ name: 'C', at: T0, foodStock: 13 }];
  assert.strictEqual(H.pickFoodDonor({ mates, selfName: 'A', now: T0 }), null);
  assert.strictEqual(H.pickFoodDonor({ mates, selfName: 'A', now: T0, hurt: true }), 'C');
  assert.strictEqual(H.pickFoodDonor({ mates: [{ name: 'C', at: T0, foodStock: 8 }], selfName: 'A', now: T0, hurt: true }), null);
});

test('grazeCutTick : coupe le but de surface (jeton du SKILL, pas du planner) ; ni un craft, ni un combat, ni un but tout neuf', () => {
  const make = (o = {}, skill = 'gatherLog', age = 60000) => {
    const sb = sandbox({ cost: 10, ...o });
    const planner = { cancelled: false }; const sk = { cancelled: false, skillParent: planner };
    Object.assign(sb, { taskToken: sk, _skillInFlight: 1, _curGoal: { name: 'logs', skill, at: Date.now() - age } });
    return { sb, planner, sk };
  };
  const a = make(); a.sb.G('grazeCutTick()');
  assert.deepStrictEqual([a.sk.cancelled, a.planner.cancelled, a.sb.G('_grazePreempted'), a.sb.stops], [true, false, 'logs', 1]);
  const no = [make({}, 'craft'), make({}, 'gatherLog', 1000), make({ cost: 40 }), make({ points: 15 })];
  const f = make(); f.sb.bot.pvp.target = {}; no.push(f);
  for (const n of no) { n.sb.G('grazeCutTick()'); assert.strictEqual(n.sk.cancelled, false); }
});

// Neuf départs avec la hache à la troisième bûche : armé plus tôt, il lâchait l'arbre entamé pour chasser ; bois en 63 à 87 s contre 34 à 48 sans chasse.
test('le bois du départ se finit d abord : la chasse attend une minute, sauf s il a faim', () => {
  const cut = (age, food, skill = 'gatherLog') => {
    const sb = sandbox({ cost: 10, food }); const sk = { cancelled: false, skillParent: { cancelled: false } };
    Object.assign(sb, { taskToken: sk, _skillInFlight: 1, _curGoal: { name: 'logs', skill, at: Date.now() - age } });
    sb.G('grazeCutTick()');
    return sk.cancelled;
  };
  assert.deepStrictEqual([cut(20000, 20), cut(61000, 20), cut(20000, 12), cut(20000, 20, 'mountainIron')], [false, true, true, true]);
});

// siteE7/NethBot2, 21,24 min : monté pour du bois avec 27 diamants, 64 s de chasse, et redescendu sans une bûche.
test('phase diamant : le bois passe avant la chasse, faim ou pas ; une minute, et la bête repasse devant', async () => {
  const diamond = (o) => { const sb = Object.assign(sandbox({ cost: 10, food: 12, ...o }), { world: { objective: { type: o.type || 'diamond' } } }); sb.G('let _craftFirst = null;' + fnSrc('woodBeforeHunt')); return sb; };
  const step = async (name, skill, type, frontier = true) => { const sb = diamond({ type }); await sb.G(`grazeStep({ name: '${name}', skill: '${skill}' }, { frontier: ${frontier} })`); return sb.hunts.length; };
  assert.deepStrictEqual([await step('dia_wood', 'gatherLog'), await step('logs', 'gatherLog'), await step('diamond_caves', 'mineDiamonds'), await step('logs', 'gatherLog', 'iron_armor')], [0, 0, 1, 1]);
  assert.strictEqual(await step('logs', 'gatherLog', 'diamond', false), 1, 'la coupe vient d être lâchée pour elle : la chasse a bien lieu');
  const cut = (age, type) => {
    const sb = diamond({ type }); const sk = { cancelled: false, skillParent: { cancelled: false } };
    Object.assign(sb, { taskToken: sk, _skillInFlight: 1, _curGoal: { name: 'dia_wood', skill: 'gatherLog', at: Date.now() - age } });
    sb.G('grazeCutTick()');
    return sk.cancelled;
  };
  assert.deepStrictEqual([cut(20000), cut(61000), cut(20000, 'iron_armor')], [false, true, true]);
});

// siteB13/NethBot2, 7,57 min : le bois du bouclier en poche, 40 s de chasse d'abord, la viande a brûlé ses planches, et le bouclier a été mis de côté dix minutes.
test('phase diamant : une fabrication passe avant la chasse ; refusée, elle ne la retient pas deux fois de suite', async () => {
  const sb = Object.assign(sandbox({ cost: 10, food: 12 }), { world: { objective: { type: 'diamond' } } }); sb.G('let _craftFirst = null;' + fnSrc('woodBeforeHunt'));
  const step = async (g) => { const n = sb.hunts.length; await sb.G(`grazeStep(${g}, { frontier: true })`); return sb.hunts.length - n; };
  const shield = "{ name: 'dia_spare_shield', skill: 'craft' }";
  assert.deepStrictEqual([await step(shield), await step(shield)], [0, 1], 'trois secondes de table, puis la bête');
  const armor = Object.assign(sandbox({ cost: 10, food: 12 }), { world: { objective: { type: 'iron_armor' } } }); armor.G('let _craftFirst = null;' + fnSrc('woodBeforeHunt'));
  await armor.G(`grazeStep(${shield}, { frontier: true })`);
  assert.strictEqual(armor.hunts.length, 1, 'avant l\'armure, rien ne change');
});

test('de jour et sans faim, seule une bête qui rembourse le détour ; réserve faite, une vache à deux pas ; affamé ou au crépuscule, comme avant', async () => {
  const asked = []; const look = (o) => { const sb = sandbox(o); const all = sb.cheapestPrey; sb.cheapestPrey = (b, q) => { asked.push(q.worth); return q.worth > 0 && o.poor ? null : all(); }; return sb; };
  const poor = look({ cost: 17, food: 20, poor: true });
  await poor.G('grazeStep({ name: "planks" })');
  assert.deepStrictEqual([poor.hunts.length, poor.events.at(-1).why, poor.events.at(-1).cost], [0, 'poor', 17]);
  const hungry = look({ cost: 17, food: 12, poor: true });
  await hungry.G('grazeStep({ name: "planks" })');
  assert.deepStrictEqual([hungry.hunts.length, hungry.G('huntWorth()')], [1, 0]);
  const dusk = look({ cost: 40, food: 15, poor: true, tod: 9500 });
  await dusk.G('grazeStep({ name: "x" })');
  assert.deepStrictEqual([dusk.hunts.length, dusk.hunts[0].worth, dusk.events.at(-1).mode], [1, undefined, 'dusk']);
  const early = look({ cost: 30, food: 20, group: 3, tod: 2500 });
  await early.G('grazeStep({ name: "planks" })');
  assert.deepStrictEqual([early.events.at(-1).mode, early.hunts[0].worth()], ['early', 0.35]);
  early.foodPoints = () => 12;
  assert.strictEqual(early.hunts[0].worth(), 0.6);
  assert.strictEqual(look({ food: 20, worn: 4 }).G('huntWorth()'), 0, 'complet : trois repas avant de repartir');
});

test('planner : but coupé pour chasser → la chasse, puis { held } (ni échec ni succès)', () => {
  assert.match(fnSrc('runSkillWithTelemetry'), /await grazeStep\(g\); return \{ held: 'graze' \};/);
  assert.match(SRC, /setInterval\(\(\) => \{ try \{ grazeCutTick\(\); \}/);
  for (const v of ['_foodLooted', '_foodSterileAt', '_grazeDay', '_grazePreempted', '_foodHungryAt']) assert.match(SRC, new RegExp('^let ' + v + '\\b', 'm'), v);
});

function giftSandbox({ mate, tpa = false } = {}) {
  const pocket = [{ type: 1, name: 'beef', count: 10 }];
  const sb = {
    events: [], handed: [], claims: [], said: [], IS_MAPPER: false, _foodGiftCheckAt: 0, PEER_GIFT_CHECK_MS: 15000, FOOD_GIVEN_TTL_MS: 300000, _foodGiven: new Map(),
    _migrating: false, _lastGoalAt: 0, whitelist: [], isAllowed: () => tpa, migrationOwnsBot: () => false, lifeStale: () => false, taskToken: { cancelled: false },
    presence: { list: () => [mate] }, pickFoodGift: H.pickFoodGift, foodTossPlan: H.foodTossPlan, foodPoints: F.foodPoints,
    buildCtxInv: () => Object.fromEntries(pocket.map((i) => [i.name, i.count])), _nearestThreatDist: () => null, isNight: () => false, _wornArmor: () => new Map(),
    peerDonorSafe: require('./lumberjack').peerDonorSafe, swallow: (c, e) => { throw e; }, sleep: async () => {}, _distTo: (q) => sb.bot.entity.position.distanceTo(q),
    _teamClaims: { tryClaim: (k) => { sb.claims.push(k); return true; }, release: (k) => sb.claims.push('-' + k) },
    rdvSafeNow: () => null, HOME_SAFE: 'safe', warps: [], back: [], markWorkBeforeTrip: () => true, returnToWork: async (w) => { sb.back.push(w); return true; },
    safeWarpHome: async (n) => { sb.warps.push(n); sb.bot.entity.position = new Vec3(200, 64, 5); return { warped: true }; },
    matePos: () => ({ pos: new Vec3(mate.x, mate.y, mate.z), seen: true }), pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    gotoWithTimeout: async (b, g) => { b.entity.position = new Vec3(g.x - 2, g.y, g.z); },
    handOffPieces: async (to, names, counts) => { sb.handed.push([to, { ...counts }]); pocket[0].count -= counts.beef; return { given: 1 }; },
    bot: { username: 'moi', health: 20, food: 20, time: { timeOfDay: 3000 }, chat: (m) => sb.said.push(m), players: {}, inventory: { items: () => pocket }, entity: { position: new Vec3(0, 64, 0) } },
  };
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  vm.runInContext(['foodMatesNear', 'foodMatesByHome', 'foodCallPick', 'foodGiftOnFoot', 'peerFoodGiftStep'].map(fnSrc).join('\n'), sb);
  return sb;
}

test('partage SANS /tpa : l’affamé est à 30 blocs → j’y vais à pied et je lui donne, en gardant ma réserve ; loin → rien', async () => {
  const mate = { name: 'B', at: Date.now(), x: 30, y: 64, z: 0, foodStock: 0, foodWant: 18, foodAt: Date.now() - 1000 };
  const sb = giftSandbox({ mate });
  await vm.runInContext('peerFoodGiftStep(0)', sb);
  assert.deepStrictEqual(sb.handed, [['B', { beef: 6 }]]);
  assert.deepStrictEqual([sb.claims, sb.said.length, sb.events[0].ok, sb.events[0].points], [['food:B', '-food:B'], 0, true, 18]);
  const far = giftSandbox({ mate: { ...mate, x: 90 } });
  await vm.runInContext('peerFoodGiftStep(0)', far);
  assert.strictEqual(far.handed.length, 0);
});

test('don : un blessé cloué passe avant ma réserve et avant les autres ; repu, je donne tout', () => {
  const at = 1e12;
  const mates = [{ name: 'A', at, foodWant: 18, foodAt: at - 9000 }, { name: 'B', at, foodWant: 18, foodAt: at - 1000, pinned: 'hurt' }];
  const pick = (points, food) => H.pickFoodGift({ mates, selfName: 'moi', now: at, points, food });
  assert.deepStrictEqual(pick(15, 14), { to: 'B', points: 9 }, 'sec1 : quinze points en poche, personne n’y avait droit');
  assert.deepStrictEqual(pick(15, 19), { to: 'B', points: 15 });
  assert.strictEqual(pick(8, 14), null, 'moins d’une pièce à donner');
  assert.deepStrictEqual(H.pickFoodGift({ mates: [mates[0]], selfName: 'moi', now: at, points: 15, food: 19 }), null, 'pas blessé : la réserve tient');
});

test('don par la base : l’équipier blessé est terré près de ma base, à 200 blocs → /home safe, remise, retour ; valide ou loin de la base → rien', async () => {
  const mate = { name: 'B', at: Date.now(), x: 210, y: 64, z: 0, foodStock: 0, foodWant: 18, foodAt: Date.now() - 1000, pinned: 'hurt' };
  const home = { x: 200, y: 64, z: 5 };
  const sb = giftSandbox({ mate }); sb.rdvSafeNow = () => home;
  await vm.runInContext('peerFoodGiftStep(0)', sb);
  assert.deepStrictEqual([sb.warps, sb.handed.length, sb.back, sb.events.at(-1).via], [['safe'], 1, ['peer_food_gift'], 'home']);
  for (const m of [{ ...mate, pinned: undefined }, { ...mate, x: 300 }]) {
    const no = giftSandbox({ mate: m }); no.rdvSafeNow = () => home;
    await vm.runInContext('peerFoodGiftStep(0)', no);
    assert.deepStrictEqual([no.warps, no.handed.length], [[], 0]);
  }
  const lost = giftSandbox({ mate }); lost.rdvSafeNow = () => home; lost.safeWarpHome = async () => ({ warped: false });
  await vm.runInContext('peerFoodGiftStep(0)', lost);
  assert.deepStrictEqual([lost.handed.length, lost.events.at(-1).reason], [0, 'no_warp']);
});

test('donneur terré : il n’est appelé que sain et assez armé ; l’abri rend la main sans s’ouvrir', () => {
  const mate = { name: 'B', at: Date.now(), x: 210, y: 64, z: 0, foodStock: 0, foodWant: 18, foodAt: Date.now() - 1000, pinned: 'hurt' };
  const sb = giftSandbox({ mate }); sb.rdvSafeNow = () => ({ x: 200, y: 64, z: 5 });
  assert.strictEqual(vm.runInContext('foodCallPick()', sb), null, 'nu : il reste dans son trou');
  sb._wornArmor = () => new Map([['a', 1], ['b', 1]]);
  assert.strictEqual(vm.runInContext('foodCallPick()', sb).to, 'B');
  sb.bot.health = 9;
  assert.strictEqual(vm.runInContext('foodCallPick()', sb), null);
});

test('nightBiteOk : une bête à deux pas, personne autour, assez de PV', () => {
  const s = { hp: 5, cost: 9, threatDist: null, armed: true, lastAt: 0, now: 1e12 };
  assert.strictEqual(H.nightBiteOk(s), true);
  for (const o of [{ hp: 0.3 }, { cost: 30 }, { cost: null }, { threatDist: 18 }, { armed: false }, { lastAt: 1e12 - 60000 }]) assert.strictEqual(H.nightBiteOk({ ...s, ...o }), false, JSON.stringify(o));
});

test('réserve : une sortie qui rend la main tout de suite ne compte pas ; deux vraies au plus', async () => {
  const sb = sandbox({ cost: 50, tod: 9500 });
  sb.huntPassive = async () => ({ ok: false, kills: 0 });       // 0 ms : rien n'est parti (secp1/NethBot3, 8,0 min)
  await sb.G('grazeStep({ name: "x" })');
  assert.strictEqual(sb.G('_grazeDay.tries'), 0);
  assert.strictEqual(sb.G('grazeLook(false).dusk'), 'cooldown', 'mais pas de boucle : une minute avant de réessayer');
  sb.G('_grazeDay.triedAt = 1; _grazeDay.tries = 2');
  assert.strictEqual(sb.G('grazeLook(false).dusk'), 'done');
});

test('réserve de jour (dès 5 min) : 35 s au plus, pour ne pas retarder le fer', async () => {
  for (const [tod, max] of [[6500, 35000], [9500, 55000]]) {
    const sb = sandbox({ cost: 40, tod });
    await sb.G('grazeStep({ name: "x" })');
    assert.ok(sb.hunts[0].ms <= max && sb.hunts[0].ms > max - 1000, String(sb.hunts[0].ms));
  }
});

test('réserve : le fer de montagne à prendre passe avant, sauf vraie faim', () => {
  const sb = sandbox({ cost: 50, tod: 9500 });
  assert.strictEqual(sb.G('grazeLook(false).mode'), 'dusk');
  sb.mountainIronForPlanner = () => ({ x: 1 });
  assert.strictEqual(sb.G('grazeLook(true).dusk'), 'iron_first', 'nui1 : la marche vers la grappe était coupée');
  sb.G('bot.food = 7');
  assert.strictEqual(sb.G('grazeLook(false).mode'), 'dusk');
});

// Défaut vu en relisant (23/12) : un seul compteur pour les deux chasses. Celle du matin réussie interdisait celle du donneur.
test('complet dans la même journée après la bonne chasse du matin, et la poche vidée → il rechasse avant de repartir', async () => {
  const o = { cost: 54, flat: 40, group: 4, tod: 2500 };
  const sb = sandbox(o);
  sb.foodPoints = () => (sb.hunts.length === 1 && !o.eaten ? 15 : 0);
  await sb.G('grazeStep({ name: "logs" })');
  assert.deepStrictEqual([sb.hunts.length, sb.events.at(-1).mode], [1, 'early']);
  Object.assign(o, { eaten: true, worn: 4, meals: 0 });
  await sb.G('grazeStep({ name: "help_mountain", skill: "mountainIron" })');
  assert.deepStrictEqual([sb.hunts.length, sb.events.at(-1).mode], [2, 'donor']);
});

test('une pièce à livrer : une bête à deux pas, oui ; une expédition, jamais', async () => {
  for (const g of ['{ name: "help_deliver" }', '{ name: "help_deliver", skill: "deliverIronAid" }']) {
    const far = sandbox({ cost: 90, herd: { x: 80, z: 0, dist: 80 }, tod: 9500, worn: 4 });
    await far.G(`grazeStep(${g})`);
    assert.deepStrictEqual([far.walks.length, far.hunts.length], [0, 0], g);
    const near = sandbox({ cost: 12, tod: 4600, worn: 4 });
    await near.G(`grazeStep(${g})`);
    assert.deepStrictEqual([near.hunts.length, near.hunts[0].count, near.events.at(-1).mode], [1, 3, 'graze'], g);
  }
});

// AVANT LA CHASSE, LE FOUR (24/12, carteB38/NethBot1 : 35 s derrière deux cochons et un mouton avec tout le fer de son plastron en brut).
function lightSandbox(answer, o = {}) {
  const sb = sandbox({ cost: 12, ...o });
  Object.assign(sb, { lights: [], world: { objective: { type: 'iron_armor' } },
    lightBeforeHunt: async (why, opts) => { sb.lights.push({ why, forge: opts.forge, local: opts.local, hunts: sb.hunts.length }); return answer; } });
  vm.runInContext(['let _forgeRetryAt = 0;', line(/^const WOOD_GOALS = .*$/m), line(/^const FORGE_SKIP_SKILLS = [^;]+;/m), line(/^const ARMOR_FIRST_GOALS = .*$/m),
    line(/^function armorFirst\(.*$/m), fnSrc('forgeFollows')].join('\n'), sb);
  sb.graze = (g, frontier = true) => sb.G(`grazeStep(${JSON.stringify(g)}${frontier ? ', { frontier: true }' : ''})`);
  return sb;
}
const mine = { name: 'iron_deep', skill: 'branchMine' };

test('grazeStep : « forge » à la frontière → ni chasse ni compteur, la forge suit', async () => {
  const sb = lightSandbox('forge');
  assert.strictEqual(await sb.graze(mine), null);
  assert.deepStrictEqual([sb.hunts.length, sb.G('_grazeAt'), sb.G('_grazeDay.tries'), sb.G('_grazeDay.spent'), sb.G('_pack.tries'), sb.events.length], [0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual(sb.lights, [{ why: 'graze', forge: true, local: true, hunts: 0 }]);
});

test('grazeStep : four allumé d abord, la chasse part ensuite', async () => {
  const sb = lightSandbox('lit');
  await sb.graze(mine);
  assert.deepStrictEqual([sb.lights[0].hunts, sb.hunts.length], [0, 1]);
});

test('grazeStep : hors frontière, but refusé par la forge, forge au repos ou but de bois → jamais « forge » ; livraison → jamais d allumage', async () => {
  const forgeArg = async (g, frontier, setup) => { const sb = lightSandbox('lit'); if (setup) sb.G(setup); await sb.graze(g, frontier); return sb.lights[0].forge; };
  assert.strictEqual(await forgeArg(mine, false), false, 'but de jour coupé : le planner repassera par la frontière');
  assert.strictEqual(await forgeArg({ name: 'table', skill: 'craft' }, true), false);
  assert.strictEqual(await forgeArg(mine, true, '_forgeRetryAt = Date.now() + 60000'), false);
  assert.strictEqual(await forgeArg({ name: 'logs', skill: 'gatherLog' }, true), false, 'l attente du bûcheron peut rendre la main avant la forge');
  assert.strictEqual(await forgeArg({ name: 'iron_ingot', skill: 'smeltIron' }, true), true, 'le plastron d abord');
  for (const g of [{ name: 'help_deliver' }, { name: 'x', skill: 'deliverIronAid' }]) {
    const sb = lightSandbox('forge');
    await sb.graze(g);
    assert.deepStrictEqual(sb.lights, []);
  }
});

test('grazeStep : bête vers un troupeau lointain → pas « à côté du four » ; sans bête à chasser → pas d allumage', async () => {
  const far = lightSandbox('lit', { cost: 80 });
  await far.graze(mine);
  assert.deepStrictEqual([far.lights, far.hunts.length], [[], 0]);
  assert.match(fnSrc('runSkillWithTelemetry'), /grazeStep\(g, \{ frontier: true \}\)[\s\S]*forgeFrontier\(g\)/);
});

// siteC2 9,06 min (24/12) : NethBot3 partait nourrir quelqu'un alors qu'un équipier arrivait sur lui.
test('partage AVEC /tpa : un équipier arrive → pas de /tpa ni de réservation ; 10 s après, il part ; à pied, inchangé', async () => {
  const mate = { name: 'B', at: Date.now(), x: 30, y: 64, z: 0, foodStock: 0, foodWant: 18, foodAt: Date.now() - 1000 };
  let coming = 'C';
  const sb = giftSandbox({ mate, tpa: true }); sb.mateArriving = () => coming; sb.awaitWarp = async () => ({ warped: false }); sb.stopMotion = () => {};
  await vm.runInContext('peerFoodGiftStep(0)', sb);
  assert.deepStrictEqual([sb.said, sb.claims, sb._foodGiftCheckAt], [[], [], 0]);
  coming = null;
  await vm.runInContext('peerFoodGiftStep(0)', sb);
  assert.deepStrictEqual(sb.said, ['/tpa B']);
  const foot = giftSandbox({ mate }); foot.mateArriving = () => 'C';
  await vm.runInContext('peerFoodGiftStep(0)', foot);
  assert.strictEqual(foot.handed.length, 1);
});
