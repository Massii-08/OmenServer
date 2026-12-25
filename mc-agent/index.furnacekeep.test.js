'use strict';
// NE PLUS LAISSER DE FER DANS UN FOUR (23/12). Le VRAI texte d'index.js tourne dans un bac à sable strict (piège #56) ;
// les cas viennent des parties enregistrées (rdvp1, integ4, comb2).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const FJ = require('./furnaceJob');
const { smelt, spareItems, burnValue } = require('./skills/smelt');
const { depositPlan } = require('./stash');
const { buildCtxInv, armorNeed } = require('./goals');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const letSrc = (n) => grab(new RegExp(`^let ${n} = [^;]+;`, 'm'), n);
const T0 = 1_800_000_000_000;
const FNS = ['_furnaceDist', 'furnaceJobNear', 'setFurnaceJob', 'restoreFurnaceJob', 'setParkedFurnaces', 'parkFurnaceJob', 'adoptFurnace', '_distToJob',
  'adoptNearbyFurnace', 'isMyFurnace', 'noteFurnaceDug', '_workAt', 'furnaceHome', 'furnaceHop', 'bookmarkFurnace', 'furnaceReach', 'furnaceCarve', 'ironMissingNow', 'furnaceTripStep',
  'furnaceBeforeLeaving', 'deferFurnaceJob', 'emptyFurnace', 'collectFurnaceJob', 'furnaceJobTick', '_invTotal',
  '_jobHas', 'furnacePocket', 'furnaceHands', 'craftHands', 'furnaceCalm', 'furnaceCraftable', 'placeExtraFurnace', 'furnaceLit', 'loadFurnace', 'takeFurnace', 'lastItems', 'openMyFurnace', 'smashFurnace', 'furnaceMakeWay'];

/** o.go(sb, goal, errs) : ce que fait un trajet du pathfinder. o.legs : idem pour les jambes creusées. */
function sandbox(o = {}) {
  const clock = { t: T0 };
  const bag = Object.assign({}, o.bag);
  const oven = { raw: 0, out: 8 };
  const sb = {
    events: [], clock, bag, oven, emit(e) { sb.events.push(e); }, swallow(c, e) { sb.errors = (sb.errors || []).concat(c + ':' + (e && e.message)); },
    Date: { now: () => clock.t }, ...FJ, buildCtxInv, armorNeed, sleep: async (ms) => { clock.t += ms; if (o.onSleep) o.onSleep(sb); },
    _craftDepth: 0, _craftHands: 0, _auraBusy: false, duelActive: () => false, craftCombatNow: () => false, CRAFT_COMBAT_WAIT_MS: 8000, FURNACE_CARVE_DIST: 20, LATE_COOK_MS: 12000, handBusy: () => null, rebuildPickHere: async () => !o.noPick,
    boundedTask: async (f) => f(sb.taskToken), carveTo: async (b, t, opts) => { sb.carves = (sb.carves || 0) + 1; clock.t += 8000; if (o.carve) o.carve(sb, t, opts); return { ok: !!o.carve, reason: o.carve ? null : 'no_progress' }; },
    IS_MAPPER: false, NO_GIVE: true, HOME_WORK: 'work', isLumberjackObjective: () => false, _loadDeepWork: () => null, _ironAid: null,
    world: { objective: { type: 'iron_armor' } }, taskToken: { cancelled: false }, _tpCount: 0, _tpWarmupAt: 0, _lastGoalAt: 0, _wornArmor: () => new Set(),
    memo: o.memo || {}, loadBaseState: () => sb.memo, saveBaseState: (m) => { sb.memo = m; },
    _workSet: !!o.work, _workPos: o.work ? { x: o.work.x, z: o.work.z } : null, _botXZ: () => ({ x: sb.bot.entity.position.x, z: sb.bot.entity.position.z }),
    _noteWorkDepth: () => { const p = sb.bot.entity.position; sb.memo = Object.assign({}, sb.memo, { workDepth: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } }); },
    homewarp: { bookmark: () => { sb.marks = (sb.marks || 0) + 1; return true; }, goWork: () => { sb.warps = (sb.warps || 0) + 1; Object.assign(sb.bot.entity.position, o.work); } },
    awaitWarp: async () => ({ warped: true }), isInWater: () => false, nightLockdownNow: () => !!o.night, _nearestThreatDist: () => (sb.foe == null ? null : sb.foe),
    pfGoals: { GoalNear: function (x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, openFurnaceSoon: (b, block) => b.openFurnace(block), vec3Lib: (x, y, z) => ({ x, y, z }),
    _mountainGo: async (goal, ms, tok, errs) => { sb.goes = (sb.goes || 0) + 1; clock.t += 3000; if (o.go) o.go(sb, goal, errs); else Object.assign(sb.bot.entity.position, { x: goal.x + 1, y: goal.y, z: goal.z }); },
    _caveRouteTo: async (ores, tok, errs) => { sb.routes = (sb.routes || 0) + 1; return o.route ? o.route(sb, ores[0], errs) : false; },
    _caveLegsTo: async (t, tok, errs) => { sb.legs = (sb.legs || 0) + 1; clock.t += 10000; if (o.legs) o.legs(sb, t, errs); return true; },
    _caveSettle: async () => { sb.settled = (sb.settled || 0) + 1; return true; }, reclaimBlock: async () => { sb.reclaimed = true; },
    bot: {
      health: 20, food: 20, entity: { position: Object.assign({ x: 0, y: 16, z: 0 }, o.pos), onGround: true },
      inventory: { items: () => Object.keys(bag).filter((n) => bag[n] > 0).map((name) => ({ name, count: bag[name] })) },
      blockAt: (v) => (o.unloaded ? null : { name: o.block || 'furnace', position: v }),
      openFurnace: async () => ({ outputItem: () => (oven.out ? { count: oven.out } : null), inputItem: () => (oven.raw ? { count: oven.raw } : null), fuelItem: () => null, close() {},
        takeOutput: async () => { bag.iron_ingot = (bag.iron_ingot || 0) + oven.out; oven.out = 0; }, takeInput: async () => { bag.raw_iron = (bag.raw_iron || 0) + oven.raw; oven.raw = 0; } }),
    },
  };
  if (o.work) sb.memo.workDepth = { ...o.work };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + ['_furnaceJob', '_furnaceJobBusy', '_furnaceJobRestored', '_parkedFurnaces', '_tripBusy'].map(letSrc).concat(FNS.map(fnSrc))
    .concat(FNS.map((n) => `this.${n} = ${n};`), 'this.job = () => _furnaceJob; this.parked = () => _parkedFurnaces; this.trip = () => _tripBusy;').join('\n'), sb);
  return sb;
}
const job = (x, y, z, count = 8, more = {}) => ({ pos: { x, y, z }, count, at: T0 - 200000, readyAt: T0 - 60000, ...more });
const ph = (sb, p) => sb.events.filter((e) => e.phase === p);

test('rdvp1 : trajet coupé par un combat → on laisse finir et on reprend, le fer revient', async () => {
  let n = 0;
  const sb = sandbox({ pos: { x: 12, y: 5 }, go: (s, g, errs) => { if (++n < 3) errs.push(new Error('The goal was changed before it could be completed!')); else Object.assign(s.bot.entity.position, { x: g.x + 1, y: g.y, z: g.z }); } });
  sb.setFurnaceJob(job(0, 16, 0));
  assert.strictEqual(await sb.collectFurnaceJob('goal'), true);
  assert.strictEqual(sb.settled, 2);
  assert.strictEqual(sb.bag.iron_ingot, 8);
});

test('dixs1/NethBot1 (17 blocs en 76 s, 12 lingots prêts) : le trajet calculé d abord, l approche au jugé seulement sans lui', async () => {
  const there = (s, t) => { Object.assign(s.bot.entity.position, { x: t.x + 2, y: t.y, z: t.z }); return true; };
  const go = async (o) => { const s = sandbox({ pos: { x: 17 }, ...o }); s.setFurnaceJob(job(0, 16, 0)); return [await s.collectFurnaceJob('goal'), s.routes || 0, s.goes || 0, s.settled || 0]; };
  assert.deepStrictEqual(await go({ route: there }), [true, 1, 0, 0]);
  assert.deepStrictEqual(await go({}), [true, 1, 1, 0], 'aucun trajet : comme avant');
  assert.deepStrictEqual(await go({ pos: { x: 5 } }), [true, 0, 1, 0], 'à deux pas : rien à calculer');
  let n = 0;
  assert.deepStrictEqual(await go({ route: (s, t, errs) => (n++ ? there(s, t) : (errs.push(new Error('The goal was changed before it could be completed!')), false)) }), [true, 2, 0, 1],
    'coupé par un combat : on le laisse finir, puis on recalcule');
});

// Retour de la grappe : la maison `work` a été posée devant les fours à l'allumage, elle ramène en cinq secondes.
test('maison devant les fours : le retour passe par elle au-delà de 17 blocs ; pas sur un serveur qui fait attendre', async () => {
  const go = async (o, more) => { const s = sandbox({ pos: { x: 20 }, work: { x: 1, y: 16, z: 1 }, ...o }); Object.assign(s, more); s.setFurnaceJob(job(0, 16, 0)); return [await s.collectFurnaceJob('armor'), s.warps || 0, s.goes || 0]; };
  assert.deepStrictEqual(await go({}), [true, 1, 0]);
  assert.deepStrictEqual(await go({ pos: { x: 12 } }), [true, 0, 1], 'tout près : à pied');
  assert.deepStrictEqual(await go({}, { _tpWarmupAt: T0 - 60000 }), [true, 0, 1]);
  assert.deepStrictEqual(await go({ work: { x: 12, y: 16, z: 1 } }), [true, 0, 1], 'elle n est pas devant');
  const hop = sandbox({ pos: { x: 20 }, work: { x: 1, y: 16, z: 1 } });
  assert.deepStrictEqual([await hop.furnaceHop(job(0, 16, 0)), hop.warps], [true, 1]);
  const refused = sandbox({ pos: { x: 20 }, work: { x: 1, y: 16, z: 1 } });
  refused.homewarp.goWork = () => false;
  assert.strictEqual(await refused.furnaceHop(job(0, 16, 0)), false);
});

test('rdvp1 : four 11 blocs plus haut dans la roche, aucun chemin → jambes creusées', async () => {
  const sb = sandbox({ pos: { x: 4, y: 5 }, go: (s, g) => { if (s.legs) Object.assign(s.bot.entity.position, { x: g.x + 1, y: g.y, z: g.z }); }, legs: (s, t) => { s.bot.entity.position.y = t.y - 5; } });
  sb.setFurnaceJob(job(0, 16, 0));
  assert.strictEqual(await sb.collectFurnaceJob('goal'), true);
  assert.strictEqual(sb.legs, 1);
});

test('« sans chemin » à 8 blocs : on se fraye un passage et le fer revient (carteC9/NethBot2, carteC7/NethBot3)', async () => {
  const sb = sandbox({ pos: { x: 1, y: 8 }, go: () => {}, carve: (s, t) => Object.assign(s.bot.entity.position, { x: t.x + 1, y: t.y - 1, z: t.z }) });
  sb.setFurnaceJob(job(0, 16, 0));
  assert.strictEqual(await sb.collectFurnaceJob('armor'), true);
  assert.strictEqual(sb.carves, 1);
  assert.strictEqual(sb.bag.iron_ingot, 8);
  const e = sb.events.find((x) => x.type === 'furnace_carve');
  assert.deepStrictEqual([e.ok, e.from, e.dist], [true, 8, 1]);
  // Trop loin, sans pioche ni de quoi en refaire, ou ennemi au contact : pas de percée.
  for (const o of [{ pos: { x: 30 } }, { pos: { x: 1, y: 8 }, noPick: true }]) {
    const no = sandbox({ ...o, go: () => {} });
    no.setFurnaceJob(job(0, 16, 0));
    assert.strictEqual(await no.collectFurnaceJob('armor'), false);
    assert.strictEqual(no.carves, undefined);
  }
  const foe = sandbox({ pos: { x: 1, y: 8 }, go: () => {} });
  foe.foe = 3;
  foe.setFurnaceJob(job(0, 16, 0));
  await foe.collectFurnaceJob('armor');
  assert.strictEqual(foe.carves, undefined);
});

test('trajet qui avance : fini même si le budget est court (carteC9/NethBot2, 109 blocs en 73 s) ; figé : non', async () => {
  const walk = (step) => (s, g) => { const p = s.bot.entity.position; s.clock.t += 17000; if (p.x - g.x <= step) p.x = g.x + 1; else p.x -= step; };
  const sb = sandbox({ pos: { x: 109, y: 16 }, go: walk(22), legs: () => {} });
  sb.setFurnaceJob(job(0, 16, 0));
  await sb.furnaceTripStep({ skill: 'branchMine' });
  assert.strictEqual(sb.bag.iron_ingot, 8, JSON.stringify(ph(sb, 'open_failed')));
  const slow = sandbox({ pos: { x: 109, y: 16 }, go: walk(4), legs: () => {} });
  slow.setFurnaceJob(job(0, 16, 0));
  await slow.furnaceTripStep({ skill: 'branchMine' });
  assert.strictEqual(slow.bag.iron_ingot, undefined);
  assert.ok(slow.clock.t - T0 < 200000);
});

test('hors d atteinte : borné, four gardé ; combat → 20 s, roche → 3 min puis de moins en moins souvent', async () => {
  const rock = sandbox({ pos: { x: 20 }, go: () => {} });
  rock.setFurnaceJob(job(0, 16, 0));
  assert.strictEqual(await rock.collectFurnaceJob('goal'), false);
  assert.ok(rock.clock.t - T0 <= 75000);
  assert.strictEqual(rock.job().retryAt - rock.clock.t, FJ.FURNACE_RETRY_MS);
  assert.strictEqual(ph(rock, 'open_failed')[0].cut, 'no_path');
  rock.clock.t = rock.job().retryAt + 1;
  await rock.collectFurnaceJob('goal');
  assert.strictEqual(rock.job().retryAt - rock.clock.t, 2 * FJ.FURNACE_RETRY_MS);

  const hurt = sandbox({ pos: { x: 20 } });
  hurt.setFurnaceJob(job(0, 16, 0));
  hurt.bot.health = 2.5; hurt.foe = 3;
  assert.strictEqual(await hurt.collectFurnaceJob('armor'), false);
  assert.strictEqual(hurt.goes, undefined, 'en danger : aucun trajet');
  assert.strictEqual(hurt.job().retryAt - hurt.clock.t, 20000);
});

test('signet work : posé au four ; ni redoublé, ni volé à un chantier de fond', () => {
  const sb = sandbox({ pos: { x: 61, y: 16, z: -98 }, work: { x: 56, y: 5, z: -95 } });
  sb.bookmarkFurnace({ x: 61, y: 16, z: -99 });
  assert.strictEqual(sb.marks, 1, 'rdvp1 : le signet était 11 blocs plus bas');
  assert.strictEqual(sb.events[0].why, 'furnace');
  sb.bookmarkFurnace({ x: 61, y: 16, z: -99 });
  assert.strictEqual(sb.marks, 1);
  const deep = sandbox({ pos: { x: 0, y: 70, z: 0 }, work: { x: 100, y: 12, z: 0 } });
  deep.bookmarkFurnace({ x: 1, y: 70, z: 0 });
  assert.strictEqual(deep.marks, undefined);
});

const at = (x, name) => ({ name, position: { x, y: 16, z: 0 } });
test('four cassé par le bot lui-même (integ4, comb2) : reconnu, contenu ramassé, cause dite', async () => {
  const sb = sandbox({ pos: { x: 3 }, block: 'air', go: (s) => { s.bag.raw_iron = 2; s.bot.entity.position.x = 0; } });
  sb.setFurnaceJob(job(0, 16, 0, 3, { readyAt: T0 + 60000 }));
  sb.noteFurnaceDug(at(9, 'furnace'), at(9, 'air'));
  sb.noteFurnaceDug(null, null);                               // changement de monde
  sb.noteFurnaceDug(at(0, 'furnace'), at(0, 'furnace'));       // il s'allume
  assert.strictEqual(sb.job().dug, undefined);
  sb.noteFurnaceDug(at(0, 'furnace'), at(0, 'air'));
  assert.ok(sb.job().dug);
  await sb.furnaceJobTick();                                   // sans attendre la fin de la cuisson
  const l = ph(sb, 'lost')[0];
  assert.deepStrictEqual([l.cause, l.block, l.picked], ['dug_by_me', 'air', 2]);
  assert.strictEqual(sb.job(), null);
});

test('carteC9/NethBot2 : le four cassé et tout son contenu sont déjà en poche → `recovered`, pas `lost`', async () => {
  const sb = sandbox({ pos: { x: 1 }, block: 'air', bag: { raw_iron: 1 } });
  sb.setFurnaceJob(job(0, 16, 0, 6, { readyAt: T0 + 60000 }));
  sb.noteFurnaceDug(at(0, 'furnace'), at(0, 'air'));
  Object.assign(sb.bag, { raw_iron: 7, furnace: 1 });          // ramassé dans la foulée
  await sb.furnaceJobTick();
  assert.strictEqual(ph(sb, 'lost').length, 0);
  const r = ph(sb, 'recovered')[0];
  assert.deepStrictEqual([r.cause, r.count, r.picked], ['dug_by_me', 6, 6]);
  assert.strictEqual(sb.job(), null);
});

test('personne ne casse un de mes fours pleins : ni `unjam`, ni la galerie ; la reprise, si', async () => {
  const sb = sandbox();
  const dug = [];
  const bot = { dig: async (b) => { dug.push(b.position.x); } };
  assert.strictEqual(FJ.guardFurnaceDig(bot, sb.isMyFurnace), true);
  assert.strictEqual(FJ.guardFurnaceDig(bot, sb.isMyFurnace), false, 'une seule enveloppe');
  sb.setFurnaceJob(job(0, 16, 0, 6, { extra: [{ pos: { x: 1, y: 16, z: 0 }, count: 3 }] }));
  await assert.rejects(bot.dig(at(0, 'furnace')), /my_furnace/);
  await assert.rejects(bot.dig(at(1, 'furnace')), /my_furnace/);
  await bot.dig(at(5, 'furnace'));
  await bot.dig(at(2, 'stone'));
  sb.setFurnaceJob(null);
  await bot.dig(at(0, 'furnace'));
  assert.deepStrictEqual(dug, [5, 2, 0]);
  assert.match(SRC, /guardFurnaceDig\(bot, isMyFurnace\)/);
});

test('chunk non chargé : jamais « disparu »', async () => {
  const sb = sandbox({ unloaded: true });
  sb.setFurnaceJob(job(2, 16, 0));
  await sb.collectFurnaceJob('goal');
  assert.ok(sb.job());
  assert.strictEqual(ph(sb, 'lost').length, 0);
});

test('le vrai pathfinder ne traverse plus mes fours pleins, mais casse toujours un four étranger', () => {
  const { Movements } = require('mineflayer-pathfinder');
  const registry = require('prismarine-registry')('1.21.4');
  const moves = new Movements({ registry, pathfinder: {} });
  const sb = sandbox();
  sb.setFurnaceJob(job(1, 16, 0));
  moves.getBlock = () => ({ liquid: false, canFall: false });
  const f = (x) => ({ type: registry.blocksByName.furnace.id, position: { x, y: 16, z: 0 } });
  assert.ok(moves.safeToBreak(f(1)), 'le défaut : la lib casse un four');
  assert.strictEqual(FJ.guardFurnaces(moves, sb.isMyFurnace), true);
  assert.ok(!moves.safeToBreak(f(1)));
  assert.ok(moves.safeToBreak(f(5)));
  sb.setFurnaceJob(null);
  assert.ok(moves.safeToBreak(f(1)), 'relu à chaque bloc');
  assert.match(SRC, /guardFurnaces\(m, isMyFurnace\)/);
  // PAS `diggingCompleted` : mineflayer-pathfinder en retire tous les écouteurs après chacun de ses creusages, mineflayer à la mort.
  assert.match(SRC, /bot\.on\('blockUpdate', noteFurnaceDug\)/);
  assert.doesNotMatch(SRC, /bot\.on\('digging(Completed|Aborted)'/);
});

test('loin et de quoi relancer un four : l ancien attend, persisté, puis repris quand le bot repasse', async () => {
  const sb = sandbox({ pos: { x: 200 }, bag: { raw_iron: 9, furnace: 1, coal: 3 } });
  sb.setFurnaceJob(job(0, 16, 0, 10));
  await sb.furnaceJobTick();
  assert.strictEqual(sb.job(), null);
  assert.strictEqual(ph(sb, 'abandon').length, 0);
  assert.strictEqual(sb.memo.parkedFurnaces[0].count, 10);
  const again = sandbox({ memo: JSON.parse(JSON.stringify(sb.memo)), pos: { x: 20 } });   // relance du process
  again.restoreFurnaceJob();
  assert.strictEqual(again.parked().length, 1);
  await again.furnaceJobTick();
  assert.strictEqual(again.bag.iron_ingot, 8);
  assert.strictEqual(again.parked().length, 0);
});

test('trajet : 10 fers à 110 blocs valent le retour ; pas blessé, pas menacé, pas nu la nuit en surface, pas sans besoin', async () => {
  const mk = (o) => { const sb = sandbox({ pos: { x: 110, y: 66 }, ...o }); sb.setFurnaceJob(job(0, 66, 0, 10)); return sb; };
  const ok = mk({});
  await ok.furnaceTripStep({ skill: 'branchMine' });
  assert.strictEqual(ph(ok, 'trip')[0].via, 'walk');
  assert.strictEqual(ok.bag.iron_ingot, 8);
  for (const tweak of [(s) => { s.bot.health = 8; }, (s) => { s.foe = 9; }, (s) => { s.bot.food = 5; }, (s) => { s.bag.iron_ingot = 40; }]) {
    const sb = mk({}); tweak(sb);
    await sb.furnaceTripStep({ skill: 'branchMine' });
    assert.strictEqual(ph(sb, 'trip').length, 0);
    assert.ok(sb.job(), 'le four reste en mémoire');
  }
  const night = mk({ night: true });
  await night.furnaceTripStep({ skill: 'branchMine' });
  assert.strictEqual(ph(night, 'trip').length, 0);
});

// carteE30/NethBot3 : 1 min 43 dans la roche vers ses fours, ses deux équipiers l appelant à la base. Le trajet se coupe comme un skill.
test('trajet : il tourne avec un jeton à lui (furnace_trip), sous un drapeau que le rendez-vous lit ; coupé, le four reste noté', async () => {
  let during = null, opts = null;
  const planner = { cancelled: false };
  const sb = sandbox({ pos: { x: 110, y: 66 }, go: (s) => { during = s.trip(); if (s.taskToken !== planner) s.taskToken.cancelled = true; } });
  sb.taskToken = planner;
  sb.boundedTask = async (f, ms, o) => {
    opts = { ms, ...o };
    const tok = { cancelled: false, skillParent: planner };
    sb.taskToken = tok;
    try { return await f(tok); } finally { sb.taskToken = planner; }
  };
  sb.setFurnaceJob(job(0, 66, 0, 10));
  await sb.furnaceTripStep({ skill: 'branchMine' });
  assert.deepStrictEqual([during, sb.trip(), opts.name, opts.own, planner.cancelled], [true, false, 'furnace_trip', true, false]);
  assert.ok(opts.ms > 180000, 'plus long que la borne du trajet lui-même');
  assert.strictEqual(sb.job().count, 10, 'coupé en route : le four reste en mémoire');
  assert.strictEqual(sb.job().retryAt - sb.clock.t, 20000, 'nouvel essai dans 20 s');
});

test('trajet par /home work quand le chantier est au four', async () => {
  const sb = sandbox({ pos: { x: 80, y: 65, z: 115 }, work: { x: 2, y: 16, z: 2 } });
  sb.setFurnaceJob(job(0, 16, 0, 8));
  await sb.furnaceTripStep({ skill: 'mountainIron' });
  assert.strictEqual(sb.warps, 1);
  assert.strictEqual(sb.bag.iron_ingot, 8);
});

test('avant de partir : attendre les dernières secondes, sinon reprendre aussi le cru ; menacé → partir', async () => {
  const soon = sandbox({ pos: { x: 2 } });
  soon.setFurnaceJob(job(0, 16, 0, 8, { readyAt: T0 + 20000 }));
  await soon.furnaceBeforeLeaving('wood_trip');
  assert.ok(soon.clock.t >= T0 + 20000); assert.strictEqual(soon.job(), null);
  const long = sandbox({ pos: { x: 2 } });
  long.oven.raw = 6; long.oven.out = 2;
  long.setFurnaceJob(job(0, 16, 0, 8, { readyAt: T0 + 90000 }));
  await long.furnaceBeforeLeaving('food', { hurry: true });
  assert.deepStrictEqual([long.bag.raw_iron, long.bag.iron_ingot], [6, 2]);
  const foe = sandbox({ pos: { x: 2 } });
  foe.foe = 5;
  foe.setFurnaceJob(job(0, 16, 0));
  await foe.furnaceBeforeLeaving('night');
  assert.ok(foe.job()); assert.strictEqual(foe.clock.t, T0);
  const late = sandbox({ pos: { x: 2 }, onSleep: (s) => { s.foe = 4; } });   // un mob arrive pendant l'attente
  late.setFurnaceJob(job(0, 16, 0, 8, { readyAt: T0 + 40000 }));
  await late.furnaceBeforeLeaving('wood_trip');
  assert.ok(late.clock.t < T0 + 3000); assert.ok(late.job());
});

// carteD5 10,13, carteD6 8,02, carteE6 11,32 : 7 à 13 s pour rentrer trois fours allumés avant le rendez-vous, puis tout à reposer et à rallumer.
test('appelé à sa base, il revient ici juste après : les fours allumés restent à cuire ; déjà cuits, le fer part avec lui', async () => {
  const on = sandbox({ pos: { x: 2 } });
  on.oven.raw = 6; on.oven.out = 2;
  on.setFurnaceJob(job(0, 16, 0, 8, { readyAt: T0 + 20000 }));
  await on.furnaceBeforeLeaving('rdv', { hurry: true, back: true });
  assert.deepStrictEqual([!!on.job(), on.clock.t, on.bag.raw_iron || 0, on.bag.iron_ingot || 0], [true, T0, 0, 0]);
  const done = sandbox({ pos: { x: 2 } });
  done.setFurnaceJob(job(0, 16, 0, 8, { readyAt: T0 - 1000 }));
  await done.furnaceBeforeLeaving('rdv', { hurry: true, back: true });
  assert.strictEqual(done.bag.iron_ingot, 8);
  assert.match(fnSrc('rdvReceiveStep'), /safeWarpHome\(HOME_SAFE, \{ ctx: 'rdv', back: true \}\)/);
  assert.match(fnSrc('safeWarpHome'), /furnaceBeforeLeaving\(opts\.ctx, \{[^\n]*back: !!opts\.back/);
});

test('sortie nourriture qui coupe la reprise (escp1/NethBot2, 28.73) : le fer prêt part avec nous', async () => {
  const sb = sandbox({ pos: { x: 4, y: 8 } });
  sb.setFurnaceJob(job(0, 16, 0));
  sb.taskToken.cancelled = true;
  assert.strictEqual(await sb.collectFurnaceJob('smelt_goal'), false);
  assert.strictEqual(ph(sb, 'open_failed')[0].cut, 'cancelled');
  sb.taskToken = { cancelled: false };
  await sb.furnaceBeforeLeaving('food', { hurry: true });
  assert.strictEqual(sb.bag.iron_ingot, 8);
  assert.strictEqual(ph(sb, 'collect')[0].why, 'leave_food');
  // Vraiment hors d'atteinte tout à l'heure : on ne réessaie pas en partant.
  const no = sandbox({ pos: { x: 4, y: 8 } });
  no.setFurnaceJob(job(0, 16, 0, 8, { fails: 1, retryAt: T0 + 60000 }));
  await no.furnaceBeforeLeaving('food', { hurry: true });
  assert.ok(no.job()); assert.strictEqual(no.goes, undefined);
  assert.match(fnSrc('foodRunTick'), /foodRunTakeover\(\)[\s\S]*furnaceBeforeLeaving\('food'[\s\S]*ensureFood\(\)/);
});

test('furnaceTripPlan : coût du retour contre 20 s par fer', () => {
  const P = FJ.furnaceTripPlan;
  assert.strictEqual(P({ count: 10, need: 24, dist: 110, dy: 0 }).via, 'walk');
  assert.strictEqual(P({ count: 3, need: 24, dist: 50, dy: 0 }), null, 'moins qu une pièce');
  assert.strictEqual(P({ count: 10, need: 2, dist: 50, dy: 0 }), null, 'plus besoin de fer');
  assert.strictEqual(P({ count: 4, need: 24, dist: 200, dy: 0 }), null, '133 s de marche pour 80 s de minage');
  assert.strictEqual(P({ count: 8, need: 24, dist: 120, dy: 49, workDist: 5, workDy: -11 }).via, 'warp_work');
  assert.strictEqual(FJ.furnaceCollectRoute({ dist: 60, dy: 0, workDist: 2, workDy: 40 }), 'later', 'chantier 40 blocs au-dessus du four');
});

test('combustible : tout le bois en trop, jamais de quoi refaire une pioche et une table', async () => {
  const items = (o) => Object.keys(o).map((name) => ({ name, count: o[name] }));
  assert.deepStrictEqual(FJ.fuelKeep(items({ oak_planks: 10, birch_planks: 2, stick: 1, wooden_sword: 1 })), { stick: 2, oak_planks: 6, wooden_sword: 1 });
  assert.strictEqual(FJ.fuelKeep(items({ wooden_pickaxe: 1, stone_pickaxe: 1 })).wooden_pickaxe, undefined);
  assert.strictEqual(FJ.spareFuelUnits(items({ crafting_table: 1, stick: 10, wooden_pickaxe: 1, iron_pickaxe: 1 })), 5);
  assert.strictEqual(FJ.spareFuelUnits(items({ oak_planks: 4 })), 0);
  assert.deepStrictEqual(FJ.fuelPrepPlan(items({ crafting_table: 1, stick: 12 }), 5).load, { name: 'stick', qty: 10 });
  assert.strictEqual(burnValue('wooden_axe'), 1);
  assert.deepStrictEqual(spareItems([{ name: 'stick', count: 1 }, { name: 'stick', count: 5 }], { stick: 2 }), [{ name: 'stick', count: 4 }]);
  const bot = { registry: { itemsByName: { raw_iron: { id: 1 } }, blocksByName: { furnace: { id: 2 } } }, findBlock: () => ({}), inventory: { items: () => items({ raw_iron: 4, stick: 2 }) } };
  assert.strictEqual((await smelt(bot, { input: 'raw_iron', output: 'iron_ingot', count: 4, fuel: ['stick'], keep: { stick: 2 } })).reason, 'no_fuel');
});

test('coffre de base : les planches de la fonte à venir ne sont pas déposées', () => {
  const inv = [{ name: 'stone_pickaxe', count: 1 }, { name: 'oak_planks', count: 24 }];
  const planks = (p) => ((p.items || []).find((i) => i.name === 'oak_planks') || { count: 0 }).count;
  const base = { inv, hasFurnace: true, nearBase: true, safe: true };
  assert.strictEqual(planks(depositPlan(base)), 16);
  assert.strictEqual(planks(depositPlan({ ...base, fuelPlanks: 16 })), 0);
});

// siteD20/NethBot1 (25/12) : /home à 8 PV, à 48 blocs ; ramené au four 17 s après avec 12 PV, un coup, mort.
/** Le four en (0,16,0), fui à T0 ; le robot à 48 blocs. `o.nest: null` : aucun nid. settleSurvivalKit et le trajet sont notés. */
function replie(o = {}) {
  const sb = sandbox({ pos: { x: 48 }, ...o });
  Object.assign(sb, { _furnaceWaitUntil: 0, _fledAt: o.fled || null, FLED_RADIUS: 16, wornIronCount: require('./lumberjack').wornIronCount,
    nestAt: () => (o.nest === null ? null : { x: 0, y: 16, z: 0, at: T0, why: o.why || 'crowd' }),
    settleSurvivalKit: async () => { sb.kit = (sb.kit || 0) + 1; }, left: [] });
  const go = sb._mountainGo;
  sb._mountainGo = async (...a) => { sb.left.push([sb.bot.health, sb.clock.t - T0]); return go(...a); };
  sb.bot.health = o.hp || 8;
  sb.reach = (tok = { cancelled: false }) => sb.furnaceReach(job(0, 16, 0), 40000, tok);
  sb.waited = () => sb.events.filter((e) => e.type === 'furnace_wait_heal').map((e) => [e.why, e.hp0, e.hp, e.took_ms]);
  return sb;
}
const remonte = (sb) => { sb.bot.health = Math.min(20, 8 + Math.floor((sb.clock.t - T0) / 1000)); };

test('replié loin d un four fui : il se soigne sur place et ne repart qu à 18 PV', async () => {
  const sb = replie({ onSleep: remonte });
  assert.strictEqual(await sb.reach(), null);
  assert.deepStrictEqual(sb.left, [[18, 10000]]);
  assert.ok(sb.kit >= 5, 'il mange et riposte pendant ce temps');
  assert.deepStrictEqual(sb.waited(), [['crowd', 8, 18, 10000]]);
});

test('PV bloqués à 10 : il part 45 s après la fuite, et l attente ne mange pas le temps du trajet', async () => {
  const sb = replie({ hp: 10 });
  assert.strictEqual(await sb.reach(), null);
  assert.deepStrictEqual(sb.left, [[10, 45000]]);
  assert.strictEqual(sb.carves, undefined);
});

test('pendant qu il se soigne : jeton annulé → cancelled, téléporté → interrupted, sans un pas', async () => {
  for (const [cut, out] of [[(sb, tok) => { tok.cancelled = true; }, 'cancelled'], [(sb) => { sb._tpCount++; }, 'interrupted']]) {
    const tok = { cancelled: false };
    const sb = replie({ onSleep: (s) => cut(s, tok) });
    assert.deepStrictEqual([await sb.reach(tok), sb.left], [out, []]);
    assert.ok(sb.clock.t - T0 <= 1000);
  }
});

test('mort là-bas, ou fuite sans nid (_fledAt) à 16 blocs du four : même attente', async () => {
  for (const [o, why] of [[{ why: 'death' }, 'death'], [{ nest: null, fled: { x: 16, y: 16, z: 0, at: T0 } }, 'fled']]) {
    const sb = replie({ ...o, onSleep: remonte });
    await sb.reach();
    assert.deepStrictEqual(sb.waited(), [[why, 8, 18, 10000]]);
  }
});

test('un monstre à 8 blocs ne le renvoie pas blessé au four : il reste, riposte, et part à 18 PV', async () => {
  const sb = replie({ hp: 12, onSleep: (s) => { s.bot.health = Math.min(20, 12 + Math.floor((s.clock.t - T0) / 1000)); } });
  sb.foe = 8;
  await sb.reach();
  assert.deepStrictEqual([sb.left, sb.waited()], [[[18, 6000]], [['crowd', 12, 18, 6000]]]);
  assert.ok(sb.kit >= 1);
});

test('four jamais fui, fui trop loin ou trop tôt, trois pièces de fer ou four tout près : il part aussitôt', async () => {
  const iron = () => new Set(['iron_helmet', 'iron_chestplate', 'iron_boots']);
  for (const [name, o, more] of [['jamais', { nest: null }], ['fuite à 17 blocs', { nest: null, fled: { x: 17, y: 16, z: 0, at: T0 } }],
    ['fuite de 50 s', { nest: null, fled: { x: 0, y: 16, z: 0, at: T0 - 50000 } }], ['armé', {}, { _wornArmor: iron }], ['près', { pos: { x: 16 } }]]) {
    const sb = replie(o);
    Object.assign(sb, more);
    await sb.reach();
    assert.strictEqual((sb.left[0] || [])[1], 0, name);
    assert.deepStrictEqual([sb.waited(), sb.kit], [[], undefined], name);
  }
});

// site14/NethBot3 3,28 (25/12) : ni nid ni fuite, une milliseconde passe entre deux lectures de l'heure → `n.why` sur null, la fonte de 13 fers perdue.
test('jamais fui, et l heure avance pendant qu il le vérifie : il part, sans erreur ni attente racontée', async () => {
  const sb = replie({ nest: null });
  sb.Date = { now: () => sb.clock.t++ };
  assert.strictEqual(await sb.reach(), null);
  assert.deepStrictEqual([sb.left.length > 0, sb.waited(), sb.kit], [true, [], undefined]);
});

test('câblage : trajet entre deux buts, départs, et jamais de sortie nue la nuit pour un four', () => {
  assert.match(fnSrc('runSkillWithTelemetry'), /furnaceTripStep\(g\)/);
  // Appelé pendant le trajet, il y va juste après : pas après tout le but suivant.
  assert.match(fnSrc('runSkillWithTelemetry'), /furnaceTripStep\(g\);[^\n]*\n\s*if \([^\n]*_rdvPending && await rdvReceiveStep\(_gen\)/);
  assert.match(fnSrc('ensureFood'), /foodWarpHome\(/); assert.match(fnSrc('foodWarpHome'), /furnaceBeforeLeaving\('food'/);
  // carteC20/NethBot2 7,24 : douze fers repris crus pour aller manger. Ce qui cuit reste à cuire, il revient au même endroit.
  for (const f of ['foodRunTick', 'foodWarpHome']) assert.match(fnSrc(f), /furnaceBeforeLeaving\('food', \{[^\n]*back: true/);
  assert.match(fnSrc('safeWarpHome'), /iron_aid\|rdv\|wood_trip[\s\S]*furnaceBeforeLeaving/);
  assert.match(fnSrc('_duskDeepStep'), /furnaceBeforeLeaving\('night'/);
  assert.match(fnSrc('safeWarpHome'), /confine_enforce/);
  assert.match(SRC, /_huntCookBusy > 0 \|\| .*_furnaceJobBusy\b/, 'la laisse attend la fin de la reprise');
  assert.match(SRC, /if \(Date\.now\(\) < _furnaceWaitUntil\) \{ _jamSample = null; return; \}/, 'unjam : debout devant son four');
  assert.match(fnSrc('finishFurnaceJob'), /nightLockdownNow\(\) && nightUndergroundNow\(\)/);
});
