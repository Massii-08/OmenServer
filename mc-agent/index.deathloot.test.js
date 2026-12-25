'use strict';
// Câblage de la reprise du butin : les vraies fonctions d'index.js, avec les vrais deathLoot, homes, homewarp et goalHold.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const deathLoot = require('./deathLoot');
const deepDark = require('./deepDark');
const homewarp = require('./homewarp');
const hold = require('./goalHold');
const { canBookmarkDeath } = require('./homes');
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function fnSrc(name) {
  const m = SRC.match(new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}$', 'm'));
  assert.ok(m, name + ' introuvable');
  return m[0];
}
const DEATH = { x: 100, y: 20, z: 100 };
const SPAWN = { x: 0, y: 70, z: 0 };
const KIT = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield'];

/** Petit monde : /back pose le bot où l'on veut, marcher sur un objet le ramasse, l'horloge est simulée. */
function world(o = {}) {
  const w = { events: [], cmds: [], t: 1_000_000, pocket: (o.pocket || []).slice(), debt: null };
  const entities = {};
  KIT.forEach((name, i) => { entities[10 + i] = { id: 10 + i, name: 'item', position: new Vec3(DEATH.x + 1 + i * 0.3, DEATH.y, DEATH.z), getDroppedItem: () => ({ name, count: 1 }) }; });
  (o.mobs || []).forEach((m, i) => { entities[50 + i] = Object.assign({ id: 50 + i }, m); });
  const bot = {
    username: 'NethBot1', health: 20, entities, time: { timeOfDay: 6000 }, entity: { id: 1, position: new Vec3(SPAWN.x, SPAWN.y, SPAWN.z) },
    inventory: { items: () => w.pocket.map((name) => ({ name, count: 1 })), slots: [] },
    chat(c) {
      w.cmds.push(c);
      if (c === '/back') bot.entity.position = new Vec3(...(o.backTo || [DEATH.x, DEATH.y, DEATH.z]));
      if (c === '/home death' && o.homeTo) bot.entity.position = new Vec3(...o.homeTo);
      if (o.onCmd) o.onCmd(c, sb);
    },
    pathfinder: { setGoal(g) { w.goal = g; } },
  };
  class ClockDate extends Date { static now() { return w.t; } }
  const sb = {
    bot, deathLoot, homewarp, canBookmarkDeath, Date: ClockDate, Math, Object, Set, Infinity, console,
    HOME_DEATH: 'death', HOME_SAFE: 'safe', DEATH_INV_SETTLE_MS: 3000, _tpCount: 0,
    _deathDebtBusy: false, _aliveLoot: null, _deathHomePos: o.home || null, _lifeGen: 1, _creeperHold: hold.createHoldState(),
    lifeStale: (g) => g !== sb._lifeGen, _lootLater: null, _lootFrozen: { at: 0, ms: 0, seen: 0 }, stopMotion() {},
    emit: (e) => w.events.push(e), swallow: (c, e) => { throw e; },
    loadDeathDebt: () => w.debt, persistDeathDebt: (d) => { w.debt = d; sb._lootLater = d && d.exact && d.tries > 0 ? d : null; },
    settleDeathDebt: (r) => { w.debt = null; sb._lootLater = null; w.settled = r; },
    isNight: () => !!o.night, nightUndergroundNow: () => !o.surface, _blockNameAt: () => o.feet || 'air',
    skeletonSees: () => true, installPickupEquip() {}, _wornArmor: () => new Set(),
    holdGoal: hold.hold, holdSetGoal: hold.holdSetGoal, releaseGoalHold: hold.release,
    pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    gotoWithTimeout: async (b, g) => { w.cmds.push('walk'); b.entity.position = new Vec3(g.x, g.y, g.z); },
    awaitWarp: async () => { w.t += 300; return {}; },
    withTimeout: async (p) => p, ensureArmor: async () => {},
    sleep: async (ms) => {
      w.t += ms;
      if (o.tick) o.tick(sb, w);
      if (!w.goal) return;
      for (const e of Object.values(entities)) {
        if (e.name === 'item' && Math.hypot(e.position.x - w.goal.x, e.position.z - w.goal.z) < 0.01) {
          w.pocket.push(e.getDroppedItem().name); delete entities[e.id]; w.goal = null; break;
        }
      }
    },
  };
  hold.installGoalHold(bot.pathfinder, sb._creeperHold, () => w.t);
  bot._mcaWarpHold = (n, x) => sb._deathDebtBusy && !(x && (x.ctx === 'death_loot' || x.ctx === 'imminent'));
  vm.createContext(sb);
  vm.runInContext(['_lootItemsNow', '_groundItems', 'noteDeathLoot', '_deathInvKept', '_reachDeathLoot', '_sweepDeathLoot', '_mobsInSight', 'recoverDeathLoot', '_agedDebt', 'ageDeathLoot', 'lootRetryStep', 'lootBackGood'].map(fnSrc).join('\n'), sb);
  w.die = (items = KIT) => { sb._aliveLoot = items.map((name) => ({ name, count: 1 })); return sb.noteDeathLoot(DEATH); };
  w.phase = (p) => w.events.find((e) => e.type === 'death_loot' && e.phase === p);
  return { w, sb, bot };
}

test('mort en fer complet : /back est la PREMIÈRE commande, tout est repris, la dette se lève', async () => {
  const { w, sb } = world();
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.deepStrictEqual([r.ok, r.arrived, r.reason], [true, true, 'recovered']);
  assert.strictEqual(w.cmds[0], '/back');
  assert.strictEqual(w.pocket.length, 5);
  assert.strictEqual(w.settled, 'recovered');
  assert.strictEqual(w.phase('done').got, 27);
  assert.strictEqual(w.phase('done').left, 0);
  assert.strictEqual(sb._deathDebtBusy, false);
  assert.strictEqual(sb._creeperHold.owner, null);
});

test('pendant la reprise, aucune autre routine ne téléporte le bot (perte2 NethBot2/3)', async () => {
  let n = 0;
  const { w, sb, bot } = world({ tick: (s) => { if (s._deathDebtBusy && n++ < 5) homewarp.goHome(s.bot, 'work'); } });
  w.die();
  await sb.recoverDeathLoot();
  assert.ok(n > 0);
  assert.ok(!w.cmds.includes('/home work'), w.cmds.join(' '));
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work', 'le verrou tombe après');
});

test('/back mène ailleurs et le signet est ancien → « unreachable », jamais « recovered »', async () => {
  const { w, sb } = world({ backTo: [400, 70, 400], home: { x: 10, y: 60, z: 10 }, homeTo: [10, 60, 10] });
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.strictEqual(r.reason, 'unreachable');
  assert.ok(!w.cmds.includes('/home death'));
  assert.strictEqual(w.debt.tries, 1, 'une armure hors de portée reste due');
  const b = world({ backTo: [400, 70, 400] });
  b.w.die(['iron_boots', 'iron_ingot']);
  await b.sb.recoverDeathLoot();
  assert.strictEqual(b.w.settled, 'unreachable', 'un petit butin : une seule tentative');
});

test('/back mène ailleurs mais le signet est bon → /home death', async () => {
  const { w, sb } = world({ backTo: [400, 70, 400], home: { x: 101, y: 20, z: 100 }, homeTo: [101, 20, 100] });
  w.die();
  assert.strictEqual((await sb.recoverDeathLoot()).ok, true);
  assert.deepStrictEqual(w.cmds.slice(0, 2), ['/back', '/home death']);
});

test('keepInventory : inventaire rendu → aucun téléport', async () => {
  const { w, sb } = world({ pocket: KIT });
  w.die();
  assert.strictEqual((await sb.recoverDeathLoot()).reason, 'kept_inventory');
  assert.deepStrictEqual(w.cmds, []);
  assert.strictEqual(w.phase('skipped').reason, 'kept_inventory');
});

test('inventaire de la vie passée encore affiché à la réapparition → pas pris pour un inventaire gardé', async () => {
  const { w, sb } = world({ pocket: KIT, tick: (s, ww) => { if (!ww.cleared && ww.t > 1_000_500) { ww.cleared = true; ww.pocket.length = 0; } } });
  w.die();
  assert.strictEqual((await sb.recoverDeathLoot()).reason, 'recovered');
});

test('squelette sur place et PV bas → /home safe avec ce qui est pris, et l event le dit', async () => {
  const mobs = [{ name: 'skeleton', position: new Vec3(DEATH.x + 6, DEATH.y, DEATH.z) }];
  const { w, sb } = world({ mobs, tick: (s, ww) => { if (ww.pocket.length >= 2) s.bot.health = 7; } });
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.deepStrictEqual([r.ok, r.reason], [false, 'fled']);
  assert.ok(w.cmds.includes('/home safe'));
  assert.ok(w.phase('done').got > 0 && w.phase('done').left > 0);
});

test('mort pendant la reprise : la dette garde sa tentative, la vie suivante n y repart pas aussitôt', async () => {
  const { w, sb } = world({ tick: (s, ww) => { if (ww.pocket.length === 1 && !ww.killed) { ww.killed = true; s._lifeGen++; } } });
  w.die();
  assert.strictEqual((await sb.recoverDeathLoot()).reason, 'died');
  assert.strictEqual(w.debt.tries, 1);
  w.die();                          // re-mort au même endroit
  w.pocket.length = 0;
  const r = await sb.recoverDeathLoot();
  assert.strictEqual(r.reason, 'later');
  assert.ok(w.debt && w.debt.value >= 27, 'l armure restée au sol reste due');
  assert.strictEqual(w.cmds.filter((c) => c === '/back').length, 1, 'un seul voyage');
});

test('warden au moment de la mort → ni tout de suite, ni jamais : le butin reste dû (24/12) ; un autre tueur imbattable, ou la lave → on renonce avec la raison', async () => {
  const a = world({ mobs: [{ name: 'warden', position: new Vec3(DEATH.x + 5, DEATH.y, DEATH.z) }] });
  Object.assign(a.sb, { deepDark, _wardenSign: null, WARDEN_NEAR: deepDark.ZONE_R, deferDeathLoot: (why) => { a.w.waits = why; } });
  a.w.die();
  assert.strictEqual((await a.sb.recoverDeathLoot()).reason, 'warden_wait');
  assert.deepStrictEqual([a.w.waits, a.w.cmds, a.w.settled], ['warden', [], undefined], 'pas un téléport, pas d abandon');
  assert.ok(a.w.debt.value >= 27);
  const d = world({ mobs: [{ name: 'wither', position: new Vec3(DEATH.x + 5, DEATH.y, DEATH.z) }] });
  d.w.die();
  assert.strictEqual((await d.sb.recoverDeathLoot()).reason, 'deadly_mob');
  const b = world({ feet: 'lava' });
  b.w.die();
  assert.strictEqual((await b.sb.recoverDeathLoot()).reason, 'lava');
});

test('onSpawn : butin AVANT la garde de spawn, et une vie dépassée s arrête', () => {
  const on = SRC.slice(SRC.indexOf('async function onSpawn()'));
  const i = on.indexOf('await recoverDeathLoot()');
  const j = on.indexOf('spawn_superseded', i);
  assert.ok(i > 0 && i < j && j < on.indexOf('await guardSpawn()'));
  assert.ok(i > on.indexOf('bootDone = true'));
  const others = SRC.replace(fnSrc('rdvReturn'), '');              // lui rentre d'un rendez-vous, il ne reprend pas de butin
  assert.strictEqual((others.match(/chat\('\/back'\)/g) || []).length, 1, 'une seule routine de récupération');
});

test('le /home work d une vie finie n est plus envoyé (perte2 NethBot2 52.0)', () => {
  const f = fnSrc('_recoverPickaxeInner');
  const g = f.indexOf('_tok.cancelled) return', f.indexOf('stone_pickaxe'));
  assert.ok(g > 0 && g < f.indexOf('homewarp.goHome(bot, HOME_WORK)'));
  assert.match(f, /const _tok = taskToken|_tok/);
});

test('secp1/NethBot3 36,6 : un téléport l arrache du butin → /back aussitôt, armure reprise', async () => {
  let pulled = false;
  const { w, sb } = world({ surface: true, night: true, tick: (s) => { if (!pulled) { pulled = true; s.bot.entity.position = new Vec3(SPAWN.x, SPAWN.y, SPAWN.z); } } });
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.strictEqual(r.reason, 'recovered');
  assert.strictEqual(w.pocket.length, 5);
  assert.strictEqual(w.cmds.filter((c) => c === '/back').length, 2);
  assert.ok(w.phase('pulled_away'));
});

test('arraché encore et encore : la dette n est PAS soldée « nothing_found », et on y retourne au jour par le signet', async () => {
  let on = true;
  const { w, sb } = world({ surface: true, homeTo: [DEATH.x, DEATH.y, DEATH.z], tick: (s) => { if (on) { s.bot.entity.position = new Vec3(SPAWN.x, SPAWN.y, SPAWN.z); w.goal = null; } } });
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.deepStrictEqual([r.ok, r.arrived, r.reason], [false, false, 'pulled_away']);
  assert.strictEqual(JSON.stringify([w.settled || null, w.debt && w.debt.value, w.debt && w.debt.tries]), '[null,27,1]');
  assert.strictEqual(w.settled, undefined);
  on = false;
  sb.isNight = () => true;
  w.t += 60000;
  assert.strictEqual(await sb.lootRetryStep(), false, 'la nuit, en surface : pas encore');
  sb.isNight = () => false;
  assert.strictEqual(await sb.lootRetryStep(), true);
  assert.ok(w.cmds.includes('/home death'));
  assert.strictEqual(w.pocket.length, 5);
  assert.strictEqual(w.settled, 'recovered');
  assert.strictEqual(await sb.lootRetryStep(), false, 'soldé');
});

test('loin du butin gardé, son âge ne court pas', () => {
  const { w, sb } = world();
  sb.persistDeathDebt({ x: 500, y: 60, z: 500, at: w.t, exact: true, value: 50, tries: 1 });
  for (let i = 0; i < 100; i++) { sb.ageDeathLoot(); w.t += 1000; }
  assert.ok(sb._agedDebt(w.debt).frozen >= 98000);
  sb.bot.entity.position = new Vec3(400, 60, 500);
  const f = sb._agedDebt(w.debt).frozen;
  for (let i = 0; i < 10; i++) { sb.ageDeathLoot(); w.t += 1000; }
  assert.strictEqual(sb._agedDebt(w.debt).frozen, f);
});

test('le /home d urgence d une vie finie ne part plus (murage de 6 s, mort entre-temps)', async () => {
  const cmds = [];
  const ev = [];
  const sb = { bot: { inventory: { items: () => [] }, entity: { position: new Vec3(0, 64, 0) }, blockAt: () => null, chat: (c) => cmds.push(c), setControlState() {} },
    HOME_SAFE: 'safe', SCAFFOLD: [], _lifeGen: 1, taskToken: {}, safeHomeVeto: () => null, isInWater: () => false, nearbyHostiles: () => [],
    homewarp: Object.assign({}, homewarp, { secureTactic: () => 'seal' }), secureSpot: async () => { sb._lifeGen = 3; }, withTimeout: (p) => p,
    lifeStale: (g) => g !== sb._lifeGen, stopMotion() {}, emit: (e) => ev.push(e), awaitWarp: async () => ({ warped: true }), console };
  vm.createContext(sb);
  vm.runInContext(fnSrc('safeWarpHome'), sb);
  const r = await sb.safeWarpHome('safe', { ctx: 'imminent' });
  assert.strictEqual(r.warped, false);
  assert.deepStrictEqual(cmds, []);
  assert.strictEqual(ev[0].type, 'safe_warp_dropped');
});

test('le planner consulte lootRetryStep avant l abri et avant tout but', () => {
  const f = fnSrc('runSkillWithTelemetry');
  assert.ok(f.indexOf('await lootRetryStep()') > 0 && f.indexOf('await lootRetryStep()') < f.indexOf('await holdForNight(g)'));
});

test('butin repris au milieu d un camp (carteC1/NethBot2 29,8) → /home safe attendu avant de rendre la main ; un zombie seul ne suffit pas', async () => {
  const mob = (name, dx) => ({ name, position: new Vec3(DEATH.x + dx, DEATH.y, DEATH.z + 9) });
  const camp = world({ mobs: [mob('witch', 0), mob('zombie', 3)] });
  camp.w.die();
  const r = await camp.sb.recoverDeathLoot();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(camp.w.cmds.pop(), '/home safe');
  assert.ok(camp.w.phase('done').camp.includes('witch'));
  const calm = world({ mobs: [mob('zombie', 0)] });
  calm.w.die(); await calm.sb.recoverDeathLoot();
  assert.ok(!calm.w.cmds.includes('/home safe'));
  assert.strictEqual(calm.w.phase('done').camp, undefined);
});

// 23/12 : le butin repris, on ne se remet pas au travail au milieu du nid (carteC7/NethBot2 : 4 morts en 11 min).
test('butin repris là où des monstres l ont tué → il rentre, même si plus personne n est en vue', async () => {
  const mobs = [{ name: 'skeleton', position: new Vec3(DEATH.x + 9, DEATH.y, DEATH.z) }];
  const { w, sb } = world({ mobs, tick: (s) => { delete s.bot.entities[50]; } });
  w.die();
  const r = await sb.recoverDeathLoot();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(w.cmds.pop(), '/home safe');
  assert.deepStrictEqual([w.phase('done').away, w.phase('done').camp], ['mobs', undefined]);
});

test('déjà un nid avant cette mort (chute au bord du précédent) → il rentre aussi ; le nid de CETTE mort ne compte pas', async () => {
  const { w, sb } = world();
  sb.nestAt = () => ({ x: 90, y: 20, z: 100 });
  w.die();
  assert.strictEqual(w.debt.nest, true);
  await sb.recoverDeathLoot();
  assert.strictEqual(w.cmds.pop(), '/home safe');
  assert.strictEqual(w.phase('done').away, 'nest');
  const calm = world();
  calm.sb.nestAt = () => null;
  calm.w.die();
  assert.strictEqual(calm.w.debt.nest, undefined);
  await calm.sb.recoverDeathLoot();
  assert.ok(!calm.w.cmds.includes('/home safe'));
  assert.strictEqual(calm.w.phase('done').away, undefined);
});

test('mort chez soi : /home safe ramènerait au même endroit, il reste', async () => {
  const mobs = [{ name: 'skeleton', position: new Vec3(DEATH.x + 9, DEATH.y, DEATH.z) }];
  const { w, sb } = world({ mobs, tick: (s) => { delete s.bot.entities[50]; } });
  sb._safeHomePos = { x: DEATH.x + 5, y: DEATH.y, z: DEATH.z };
  w.die();
  await sb.recoverDeathLoot();
  assert.ok(!w.cmds.includes('/home safe'));
});
