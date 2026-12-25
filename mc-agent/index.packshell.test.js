'use strict';
// MEUTE DE TIREURS (25/12 ; 6 parties, 18 robots en fer : 305 des 626 PV perdus, les pires épisodes sous 2 à 5 archers). Le vrai texte de
// index.js et les vrais takeCover, tunnelTo, stepTo, digRetry et goalHold, dans la vraie physique du jeu (bench/monde.js). La tête tourne à
// 3 rad/s et une pose refusée attend 5 s, comme dans mineflayer.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { world, miner } = require('./bench/monde');
const { bodyIn } = require('./skills/placeBlockNear');
const { digPersist } = require('./skills/digRetry');
const { takeCover, pickCoverBlock } = require('./skills/takeCover');
const { createSkipStore } = require('./skills/caveHunt');
const shelter = require('./skills/shelter');
const reflexes = require('./reflexes');
const G = require('./goalHold');
const caveTravel = require('./skills/caveTravel');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re) => { const m = SRC.match(re); return m ? m[0] : null; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
const lineSrc = (n) => { const l = grab(new RegExp(`^(?:const|let) ${n} = [^\\n]*;`, 'm')); return l && l.replace(/^(const|let) /, 'var '); };
const LINES = ['SKEL_HOLD_MS', 'SKEL_COVER_GOTO_MS', 'SKEL_RANGE', 'SKEL_HURT_MS', '_skelBusy', '_skelHoldUntil', '_skelHurtAt', '_skelHpDropAt', '_onLifeEnd', '_lifeGen', '_tpCount', 'tunnelTo'];
const FUNCS = ['skeletonSituation', 'skeletonVitalHazard', '_skelBlockAt', 'skeletonSees', 'skeletonHurtRecently', '_skelShield', '_skelShieldUp', '_skelCover', 'skeletonRespond',
  'noteStruck', 'handBusy', '_caveAlert', '_caveSettle', 'imminentVerdictNow', 'shelterHoldNow', 'cellSealedNow', 'nightSealOpen', '_nightFill', 'stopMotion', 'escapeMaster',
  'duelBusy', 'duelActive', 'duelRelease', 'auraTick', 'creeperTick', 'diamondCaveGoto', 'withTimeout', 'boundedTask', 'endLifeTasks', 'lifeStale', 'eatLockActive', 'criticalGesture', 'saySteps'];
const NEW_LINES = ['PACK_STEPS', 'PACK_ARROWS_MS', 'PACK_SKIP_MS', 'SHELL_SHUT_MS', 'SHELL_REST_MS', 'SHELL_HP', 'SHELL_CALM_MS', 'SHELL_OUT_MS', 'SHELL_STEPS', 'SHELL_MAX_MS',
  'SHELL_AGAIN_MS', 'SHELL_AGAIN_DIST', 'SHELL_ROCK', '_shell', '_shellLog', '_arrowAt', '_packUntil', '_huntTarget'];
const NEW_FUNCS = ['shootersNear', 'packEyes', 'shellSpot', 'packPlan', 'packLead', 'packAside', 'shellSafe', 'packCorner', 'shellRock', 'packShell'];

const solid = (b) => !!b && b.boundingBox === 'block';
// Un monde arrêté ne compte plus ses ticks : ce qui l'attend s'arrête là, au lieu de tourner sans fin.
const waitTicks = async (bot, n) => { const t = bot.ticks + n; while (bot.ticks < t) await new Promise((r) => { if (!bot.ended) setImmediate(r); }); };
let last = null;                                              // un seul monde à la fois : à deux, l'horloge simulée va deux fois trop vite
const gap = (a, b) => { const d = Math.abs(b - a) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };

/** Un robot en fer sous le feu de `foes`, et le texte de index.js qui décide pour lui. */
function meute(t, solide, o = {}) {
  if (last) last();
  const w = world(solide, { pos: o.pos || [0.5, 10, 0.5] });
  last = () => { w.bot.ended = true; w.stop(); };
  t.after(last);
  const bot = miner(w, { digTicks: 8 });
  const m = { w, bot, events: [], put: [], repas: [], buts: [], refus: 0, charges: 0, fuites: 0, aura: 0, blocs: o.blocs === undefined ? 32 : o.blocs, pain: o.pain === undefined ? 5 : o.pain };
  bot.entities = {};
  (o.foes || ARCHERS).forEach(([name, x, y, z], i) => { bot.entities[i + 1] = { id: i + 1, name, type: 'hostile', kind: 'Hostile mobs', isValid: true, position: new Vec3(x, y, z), width: 0.6, height: 1.99 }; });
  Object.assign(bot, { health: o.hp || 9, food: o.food || 17, pvp: { target: null, stop() {} }, usingHeldItem: false, activateItem() {}, deactivateItem() {}, isAlive: true });
  bot.entity.metadata = [];
  bot.inventory.items = () => [['iron_pickaxe', 1], ['iron_sword', 1], ['cobblestone', m.blocs], ['bread', m.pain]].filter((i) => i[1]).map(([name, count]) => ({ name, count }));
  bot.equip = async (it, dest) => { if ((dest || 'hand') === 'hand') bot.heldItem = it; };
  bot.lookAt = async (p, force) => {
    const d = p.minus(bot.entity.position.offset(0, 1.62, 0)), yaw = Math.atan2(-d.x, -d.z), pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    if (!force) await waitTicks(bot, Math.ceil(Math.max(gap(bot.entity.yaw, yaw), Math.abs(pitch - bot.entity.pitch)) / 0.15));
    Object.assign(bot.entity, { yaw, pitch });
  };
  bot.placeBlock = async (ref, face) => {
    const q = ref.position.plus(face), held = bot.heldItem;
    await bot.lookAt(ref.position.offset(0.5 + face.x / 2, 0.5 + face.y / 2, 0.5 + face.z / 2));
    await waitTicks(bot, 2);
    if (m.refuse || !held || held.name !== 'cobblestone' || !solid(w.at(ref.position.x, ref.position.y, ref.position.z)) || solid(w.at(q.x, q.y, q.z)) || bodyIn(bot, q)) {
      m.refus++; await waitTicks(bot, 100); throw new Error('Event blockUpdate did not fire within timeout of 5000ms');
    }
    m.put.push(`${q.x},${q.y},${q.z}`); m.blocs--;
    w.set(q.x, q.y, q.z, 'cobblestone');
  };
  bot.pathfinder.goal = null;
  bot.pathfinder.setGoal = (g) => { m.buts.push(g); bot.pathfinder.goal = g; };
  bot.pathfinder.goto = async (g) => {
    bot.gotos++;
    if (!o.marche) throw new Error('No path to the goal!');
    await waitTicks(bot, 10);
    bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
  };
  bot.on('physicsTick', () => { if (bot.food >= 18 && bot.health > 0 && bot.health < 20 && bot.ticks % (o.regen || 10) === 0) bot.health++; });

  const sb = Object.assign({}, require('./skeletonResponse'), require('./nightWork'), reflexes, require('./creeperFight'), {
    bot, console, Object, Array, Date, setTimeout, clearTimeout, setInterval, clearInterval, IS_MAPPER: false, vec3Lib: (x, y, z) => new Vec3(x, y, z), sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    emit: (e) => m.events.push(Object.assign({ at: Date.now() }, e)), swallow() {},
    creeperFight: require('./creeperFight'), CREEPER_SCAN_RADIUS: 12, isFleeHostile: require('./skills/fleeFrom').isFleeHostile, isInWater: () => !!m.eau, lavaNearby: () => false, armorPoints: () => 15, attackDamage: () => 6, _strikes: { hits: () => 0 },
    pickCoverBlock, takeCover, coverWhy: () => ({}), _skelRush: async () => { m.charges++; }, fleeFrom: () => { m.fuites++; }, bodyIn, createStepper: require('./skills/stepTo').createStepper,
    plugSpot: require('./plug').plugSpot, cellBlockCount: shelter.cellBlockCount, _nightCellItem: shelter.cellBlockItem, _nightPlaceRoof: shelter.placeRoof,
    _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release, resumeGoalHold: G.resume, pfGoals: { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    _skelRushBusy: false, skeletonRushYield() {}, _waterLock: { holder: () => null }, _waterEscape: null, _lavaExit: null, _creeperFlee: null, _witchFlee: null, _witchFightUntil: 0, _crowd: null, _gate: null, _respawnDash: null,
    _respawnFlee: null, _meleePillar: null, panicInFlight: false, _imminentBusy: false, _shelterInFlight: null, _craftHands: 0, _escaping: false, _deathDebtBusy: false, _struckBy: null, _shooterSeen: null, _auraBusy: false,
    _duelLock: { active: () => !!m.duel }, _duelBack: false, giftHoldsStill: () => !!m.don, mateGuardNow: () => false, noteChaser() {}, canSeeEntityNow: () => false, auraTarget: () => { m.aura++; return null; },
    taskToken: { cancelled: false }, taskCtl: { active: 'autonomous', cancel: () => { sb.taskToken.cancelled = true; } }, deriveToken: require('./plannerWatchdog').deriveToken, ...require('./skillExpiry'),
    homewarp: require('./homewarp'), _homeRefusedAt: {}, safeHomeVeto: () => null, _tunnelToRaw: require('./skills/tunnelTo').tunnelTo, behindHook: () => null,
    caveHuntSkip: createSkipStore(), _diamondHuntBusy: false, caveApproachBudgetMs: () => 45000, approachDeadline: caveTravel.approachDeadline, APPROACH_MAX_MS: caveTravel.APPROACH_MAX_MS, _eatBackoffUntil: 0,
    eatBite: async (food, tag, opt) => {
      m.repas.push({ food: food.name, sealed: !!(opt && opt.sealed), closed: sb.cellSealedNow() });
      bot._eatLockUntil = Date.now() + 3000;
      await waitTicks(bot, 32);
      bot._eatLockUntil = 0; m.pain--; bot.food = Math.min(20, bot.food + 5);
      return true;
    },
  });
  vm.createContext(sb);
  const src = [...LINES.map(lineSrc), ...FUNCS.map(fnSrc)];
  assert.ok(src.every(Boolean), 'introuvable dans index.js : ' + [...LINES, ...FUNCS].filter((n, i) => !src[i]));
  vm.runInContext(src.concat(NEW_LINES.map(lineSrc), NEW_FUNCS.map(fnSrc)).filter(Boolean).join('\n'), sb);
  if (o.decide) for (const f of ['packShell', 'packCorner', 'takeCover', '_skelRush', '_skelCover']) sb[f] = () => new Promise(() => {});   // la décision seule
  G.installGoalHold(bot.pathfinder, sb._creeperHold);
  bot._mcaMoveHeld = () => sb.escapeMaster() || sb.handBusy() || (G.isHeld(sb._creeperHold, Date.now()) ? sb._creeperHold.owner : null);   // celui de index.js
  const shellEv = (phase) => m.events.find((e) => e.type === 'pack_shell' && e.phase === phase);
  const until = async (f, ms, what) => { for (const t0 = Date.now(); !f();) { assert.ok(Date.now() - t0 < ms, `${what} : pas en ${ms} ms (${JSON.stringify(m.events)})`); await waitTicks(bot, 1); } };
  return Object.assign(m, { sb, shellEv, until,
    closed: () => until(() => shellEv('closed'), 8000, 'coquille jamais fermée'),
    end: async (ms = 90000) => {
      await until(() => !sb._skelBusy, ms, 'réponse jamais finie');
      assert.ok(!sb._shell, 'la coquille tient encore les mains');
      assert.strictEqual(G.isHeld(sb._creeperHold, Date.now()), false, 'le verrou de but est resté');
      assert.deepStrictEqual(m.events.filter((e) => e.type === 'skeleton_response_error'), []);
    } });
}

const dans = (x, z) => x < 0 || z < 0 || x > 24 || z > 24;
const COIN = (x, y, z) => (y <= 9 || y >= 14 || dans(x, z) ? 'stone' : null);                    // l'angle d'une salle haute de quatre blocs, la roche derrière
const ARCHERS = [['skeleton', 12.5, 10, 4.5], ['skeleton', 5.5, 10, 12.5]];

// ─── SE FERMER ──────────────────────────────────────────────────────────────────────────────────────
test('deux archers le voient, dans l angle d une salle : cinq blocs, le côté le plus exposé d abord, fermé en 1,5 s au plus', async (t) => {
  const m = meute(t, COIN);
  const dec = m.sb.skeletonRespond(null, 'ranged');
  assert.deepStrictEqual([dec.action, dec.reason], ['shell', 'pack']);
  assert.strictEqual(m.events[0].seen, 2);
  await m.closed();
  assert.deepStrictEqual(m.put, ['1,10,0', '1,11,0', '0,10,1', '0,11,1', '0,12,0']);
  const e = m.shellEv('closed');
  assert.deepStrictEqual([e.n, e.seen, e.open, e.placed, e.hp], [2, 2, 0, 5, 9]);
  assert.ok(e.took_ms <= 1500, `fermé en ${e.took_ms} ms`);
  await m.end();
});

test('un pied dans la case voisine : il se recentre avant de poser, le serveur refuserait le bloc', async (t) => {
  const m = meute(t, COIN, { pos: [0.75, 10, 0.4] });
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  assert.deepStrictEqual([m.refus, m.put.length], [0, 5]);
  assert.ok(m.shellEv('closed').took_ms <= 2000);
  await m.end();
});

test('un arc bandé : chaque bloc demande d abord si la flèche part, hors du délai de la pose', async (t) => {
  const m = meute(t, COIN);
  const asked = [];
  m.bot._mcaPlaceReady = (d) => { asked.push(`${d.x},${d.y},${d.z}`); return asked.length > 1 ? null : waitTicks(m.bot, 20); };
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  assert.deepStrictEqual(asked, m.put);
  await m.end();
});

test('aucune pose n aboutit : il lâche en moins de 5 s, et rien ne reste pris', async (t) => {
  const m = meute(t, COIN);
  m.refuse = true;
  m.sb.skeletonRespond(null, 'ranged');
  await m.end(5000);
  assert.strictEqual(m.shellEv('closed'), undefined);
  assert.strictEqual(m.shellEv('open').how, 'leak');
});

// ─── SE SOIGNER, PUIS SORTIR ────────────────────────────────────────────────────────────────────────
test('fermé, il mange, remonte à 16 PV, puis repart par la roche dos aux archers, sans rouvrir la grotte', async (t) => {
  const m = meute(t, COIN);
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  m.bot.pathfinder.setGoal('le but d une autre compétence');
  assert.strictEqual(m.bot.pathfinder.goal, null, 'son trajet attend');
  await m.end();
  assert.ok(m.repas.length >= 1 && m.repas.every((r) => r.food === 'bread' && r.sealed && r.closed), JSON.stringify(m.repas));
  const e = m.shellEv('out');
  assert.strictEqual(e.how, 'rock');
  assert.ok(m.bot.health >= 16 && e.at - m.shellEv('closed').at < 25000, `${m.bot.health} PV`);
  const p = m.bot.entity.position;
  assert.deepStrictEqual([Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)], [-7, 10, 0]);
  assert.strictEqual(m.bot.dug.length, 14, JSON.stringify(m.bot.dug));
  assert.ok(m.put.every((c) => m.w.at(...c.split(',').map(Number)).name === 'cobblestone'), 'la coquille reste fermée derrière lui');
  assert.deepStrictEqual([m.sb.packEyes(), m.bot.gotos], [0, 0]);
  assert.strictEqual(m.bot.pathfinder.goal, 'le but d une autre compétence', 'le trajet suspendu reprend');
});

test('les archers sont partis : quatre secondes sans personne, et il reprend sans creuser', async (t) => {
  const m = meute(t, COIN, { regen: 20 });
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  delete m.bot.entities[1]; m.bot.entities[2].position = new Vec3(-9.5, 10, 0.5);          // un seul reste, derrière la roche
  await m.end();
  assert.strictEqual(m.shellEv('out').how, 'calm');
  assert.deepStrictEqual(m.bot.dug, []);
});

test('ni roche ni calme : 25 s, pas plus ; ni de quoi manger ni faim pleine et la roche derrière : il n attend pas', async (t) => {
  const mince = meute(t, (x, y, z) => (y <= 9 || y >= 14 || x === -1 || z === -1 ? 'stone' : null));
  mince.sb.skeletonRespond(null, 'ranged');
  await mince.end();
  const e = mince.shellEv('out');
  assert.strictEqual(e.how, 'no_rock');
  assert.ok(Math.abs(e.at - mince.shellEv('closed').at - 25000) < 1000);
  const vide = meute(t, COIN, { pain: 0 });
  vide.sb.skeletonRespond(null, 'ranged');
  await vide.end(20000);
  assert.strictEqual(vide.shellEv('out').how, 'rock');
});

test('le diamant est derrière lui : il creuse vers lui ; de l eau contre la galerie : il prend l autre côté', async (t) => {
  const vers = async (o) => {
    const m = meute(t, o.monde || COIN, { hp: 18 });
    if (o.cible) { m.sb._diamondHuntBusy = true; await m.sb.diamondCaveGoto(o.cible, { cancelled: true }); }
    m.sb.skeletonRespond(null, 'ranged');
    await m.end();
    assert.strictEqual(m.shellEv('out').how, 'rock');
    return [Math.floor(m.bot.entity.position.x), Math.floor(m.bot.entity.position.z)];
  };
  assert.deepStrictEqual(await vers({}), [-7, 0]);
  assert.deepStrictEqual(await vers({ cible: { x: 2, y: 10, z: -20 } }), [0, -7]);
  assert.deepStrictEqual(await vers({ monde: (x, y, z) => (x === -3 && y === 11 && z === 1 ? 'water' : COIN(x, y, z)) }), [0, -7]);
});

test('pendant ce temps la chasse, la marche et le creusage des autres attendent, plus longtemps que leurs délais habituels', async (t) => {
  const m = meute(t, COIN, { hp: 5, regen: 80 });
  m.sb.skeletonRespond(null, 'ranged');
  assert.strictEqual(m.sb.handBusy(), 'shell');
  await m.closed();
  const b = m.bot.blockAt(new Vec3(-1, 10, 6));
  let libre = null;
  const autre = digPersist(m.bot, b, { busy: m.sb.handBusy, reread: () => ({ block: b }), say() {} });
  const chasse = m.sb._caveSettle({ cancelled: false }).then((ok) => { libre = { ok, busy: !!m.sb._shell }; });
  assert.strictEqual(m.sb._caveAlert(), 'shell');
  await m.until(() => m.shellEv('out'), 60000, 'jamais sorti');
  assert.ok(m.shellEv('out').at - m.shellEv('closed').at > 25000);
  assert.ok(!m.bot.dug.some((c) => c.join() === '-1,10,6'), 'un coup de pioche au milieu ouvrait la coquille');
  assert.strictEqual(libre, null);
  await m.end();
  assert.strictEqual((await autre).ok, true);
  await chasse;
  assert.deepStrictEqual(libre, { ok: true, busy: false });
});

// ─── TOUT CE QUI L INTERROMPT ───────────────────────────────────────────────────────────────────────
const CUTS = [
  ['mort', 'dead', (m) => m.sb.endLifeTasks('death')],
  ['téléporté', 'teleported', (m) => { m.sb._tpCount++; }],
  ['tâche annulée', 'cancelled', (m) => { m.sb.taskToken.cancelled = true; }],
  ['creeper', 'creeper', (m) => { m.sb._creeperFlee = {}; }],
  ['départ à la maison', 'imminent', (m) => { m.sb._imminentBusy = true; }],
  ['en feu', 'fire', (m) => { m.bot.entity.metadata[0] = 1; }],
];
for (const [name, how, cut] of CUTS) {
  test(`${name} : la coquille rend la main tout de suite, en se fermant, en mangeant, en creusant`, async (t) => {
    for (const [phase, ready] of [['open', (m) => m.put.length === 2], ['open', (m) => m.repas.length === 1], ['out', (m) => m.bot.dug.length === 3]]) {
      const m = meute(t, COIN);
      m.sb.skeletonRespond(null, 'ranged');
      await m.until(() => ready(m), 60000, 'jamais prêt');
      cut(m);
      await m.end(1500);
      assert.strictEqual(m.events.filter((e) => e.type === 'pack_shell').pop().how, how);
      assert.strictEqual(m.events.filter((e) => e.type === 'pack_shell').pop().phase, phase);
    }
  });
}

test('un bloc de la coquille saute : il n est plus à l abri, il le sait dans la demi-seconde', async (t) => {
  const m = meute(t, COIN);
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  m.w.set(1, 11, 0, null);
  await m.end(2500);
  assert.strictEqual(m.shellEv('open').how, 'open');
});

// ─── DÉCIDER ────────────────────────────────────────────────────────────────────────────────────────
test('jamais une troisième coquille au même endroit en 90 s : l ancienne logique décide', async (t) => {
  const act = (log) => { const m = meute(t, COIN, { decide: true }); m.sb._shellLog = log(Date.now()); return m.sb.skeletonRespond(null, 'ranged').action; };
  assert.strictEqual(act((now) => [{ x: 1, y: 10, z: 1, at: now - 80000 }]), 'shell');
  assert.strictEqual(act((now) => [{ x: 1, y: 10, z: 1, at: now - 80000 }, { x: 8, y: 10, z: 1, at: now - 9000 }]), 'block');
  assert.strictEqual(act((now) => [{ x: 1, y: 10, z: 1, at: now - 91000 }, { x: 8, y: 10, z: 1, at: now - 9000 }]), 'shell');
  assert.strictEqual(act((now) => [{ x: 40, y: 10, z: 1, at: now - 5000 }, { x: 8, y: 10, z: 1, at: now - 9000 }]), 'shell');
  const m = meute(t, COIN, { hp: 18 });
  m.sb.skeletonRespond(null, 'ranged');
  await m.end();
  assert.strictEqual(m.sb._shellLog.length, 1, 'chaque coquille se compte');
});

test('un seul des deux le voit : deux flèches en 4 s font une meute, une seule non', (t) => {
  const MUR = (x, y, z) => (x === 3 && z >= 5 && z <= 9 && y >= 10 ? 'stone' : COIN(x, y, z));                 // cache le second
  const act = (arrows) => {
    const m = meute(t, MUR, { foes: [ARCHERS[0], ['skeleton', 7.5, 10, 13.5]], decide: true });
    for (const ago of arrows) { const now = Date.now(); m.sb.Date = { now: () => now - ago }; m.sb.noteStruck(m.bot.entities[1]); m.sb.Date = Date; }
    const dec = m.sb.skeletonRespond(null, 'ranged');
    assert.strictEqual(m.events[0].seen, 1);
    return dec.reason;
  };
  assert.notStrictEqual(act([]), 'pack');
  assert.notStrictEqual(act([500]), 'pack');
  assert.notStrictEqual(act([4500, 500]), 'pack');
  assert.strictEqual(act([3500, 500]), 'pack');
});

test('un seul tireur, ou une remise d objets, un pied dans l eau, un creeper, un autre maître : rien ne change', async (t) => {
  const act = (o, set) => { const m = meute(t, COIN, Object.assign({ decide: true }, o)); if (set) set(m); const d = m.sb.skeletonRespond(null, 'ranged'); return d && d.reason; };
  assert.strictEqual(act({ foes: [ARCHERS[0]] }), 'wall');
  assert.strictEqual(act({ foes: [['skeleton', 3, 10, 0.5]] }), 'contact');
  assert.strictEqual(act({}, (m) => { m.don = true; }), 'wall');
  assert.strictEqual(act({}, (m) => { m.eau = true; }), 'water');
  assert.strictEqual(act({ foes: [...ARCHERS, ['creeper', 5.5, 10, 0.5]] }), null);
  assert.strictEqual(act({}, (m) => { G.hold(m.sb._creeperHold, Date.now() + 5000, 'gift_receive'); }), 'wall');
  assert.strictEqual(act({}, (m) => { G.hold(m.sb._creeperHold, Date.now() + 5000, 'duel'); }), 'pack', 'le duel, lui, cède');
  assert.strictEqual(act({ blocs: 4 }), 'wall', 'cinq ouvertures, quatre blocs');
});

test('une case cachée de tous à trois pas : il y va, et la chasse attend trois secondes ; mal caché, l ancien muret', async (t) => {
  const PAN = (x, y, z) => (x === 4 && z >= 3 && z <= 6 && y >= 10 ? 'stone' : COIN(x, y, z));
  const FOES = [['skeleton', 14.5, 10, 5.5], ['skeleton', 14.5, 10, 9.5]];
  const m = meute(t, PAN, { pos: [5.5, 10, 7.5], foes: FOES, marche: true });
  assert.strictEqual(m.sb.skeletonRespond(null, 'ranged').reason, 'corner_all');
  await m.end();
  assert.deepStrictEqual([m.sb.packEyes(), m.put.length], [0, 0]);
  assert.strictEqual(m.sb._caveAlert(), 'pack');
  await waitTicks(m.bot, 62);
  assert.strictEqual(m.sb._caveAlert(), null);
  const rate = meute(t, PAN, { pos: [5.5, 10, 7.5], foes: FOES });                         // le chemin n'aboutit pas, neuf ouvertures : pas de coquille
  rate.sb.skeletonRespond(null, 'ranged');
  await rate.end();
  assert.strictEqual(rate.events.find((e) => e.type === 'take_cover').from, 'skeleton_cover');
});

// ─── CE QUE LES AUTRES LISENT ───────────────────────────────────────────────────────────────────────
test('fermé et les PV stables : pas de /home ; s ils baissent dedans, ou s il n est pas fermé, l issue reste', async (t) => {
  const m = meute(t, COIN, { hp: 5, regen: 80, pain: 0, food: 18 });
  const s = { health: 5, inWater: false, lavaNear: false, nearbyHostiles: 3, armorPieces: 4, oxygen: 20 };
  assert.strictEqual(m.sb.imminentVerdictNow(s).verdict, 'escape', 'le banc : trois monstres autour, 5 PV');
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  assert.strictEqual(m.sb.imminentVerdictNow(s).verdict, null);
  await waitTicks(m.bot, 40);
  m.sb._skelHpDropAt = Date.now();
  assert.strictEqual(m.sb.imminentVerdictNow(s).verdict, 'escape');
  await waitTicks(m.bot, 62);
  assert.strictEqual(m.sb.imminentVerdictNow(s).verdict, null);
  m.w.set(0, 12, 0, null);
  assert.strictEqual(m.sb.imminentVerdictNow(s).verdict, 'escape');
  await m.end(2500);
});

test('dedans : ni fuite, ni mur de panique, ni duel, ni épée tirée, ni course devant un creeper', async (t) => {
  const m = meute(t, COIN);
  const panic = grab(/^ {6}onPanic: \(\) => \{[\s\S]*?^ {6}\},$/m);
  vm.runInContext(`var skeletonRushFinishing = () => false; var P = { ${panic} };`, m.sb);
  m.duel = true;
  assert.deepStrictEqual([m.sb.shelterHoldNow(), m.sb.duelActive()], [false, true]);
  m.sb.auraTick();
  assert.ok(m.aura > 0, 'le banc : l aura cherche une cible');
  m.duel = false;
  m.sb.skeletonRespond(null, 'ranged');
  await m.closed();
  m.duel = true; m.aura = 0;
  m.bot.entities[9] = { id: 9, name: 'creeper', type: 'hostile', kind: 'Hostile mobs', isValid: true, position: new Vec3(3.5, 10, 0.5), metadata: [] };
  let seen = 0;
  m.sb._wornArmor = () => { seen++; return new Set(); };                                  // la première chose lue une fois la garde passée
  m.sb.creeperTick(); m.sb.auraTick(); m.sb.P.onPanic();
  assert.deepStrictEqual([m.sb.shelterHoldNow(), m.sb.duelActive(), m.aura, seen, m.sb.panicInFlight], [true, false, 0, 0, false]);
  m.w.set(0, 12, 0, null);
  m.sb.creeperTick();
  assert.strictEqual(seen, 1, 'coquille ouverte : on court');
  await m.end(2500);
});

test('ramassage de minerai : muet dès qu il se ferme, même au milieu d un ramassage (relu avant chaque geste)', () => {
  const at = SRC.indexOf('const scopeNow = () =>');
  const text = SRC.slice(at, SRC.indexOf('});', at) + 3);
  const migrating = (shell) => {
    const box = { _shell: shell, oregrab: { grabScope: (o) => o }, veinBusy: () => false, bot: { pathfinder: { goal: null } } };
    const sb = new Proxy(box, { has: () => true, get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : k in globalThis ? globalThis[k] : false) });
    return vm.runInNewContext(`(function (sb) { with (sb) { ${text} return scopeNow(); } })`)(sb).migrating;
  };
  assert.deepStrictEqual([migrating(null), migrating({ closedAt: 0 })], [false, true]);
});

test('la chasse : la cible au milieu d eux est laissée trois minutes, celle que trois tireurs entourent passe après les autres', async (t) => {
  const m = meute(t, COIN, { hp: 18 });
  const cible = { x: 12, y: 10, z: 8 };
  m.sb._diamondHuntBusy = true;
  await m.sb.diamondCaveGoto(cible, { cancelled: true });
  assert.ok(m.sb._huntTarget === cible, 'la coquille sait ce qu il visait');
  m.sb.skeletonRespond(null, 'ranged');
  assert.strictEqual((await m.sb.diamondCaveGoto(cible, { cancelled: false })).why, 'shell', 'pas de départ : une coupure, pas un verdict');
  await m.end();
  assert.strictEqual(m.sb.caveHuntSkip.has('12,10,8'), true);
  const since = Date.now() - m.shellEv('out').at;
  await waitTicks(m.bot, Math.ceil((170000 - since) / 50));
  assert.strictEqual(m.sb.caveHuntSkip.has('12,10,8'), true);
  await waitTicks(m.bot, 800);
  assert.strictEqual(m.sb.caveHuntSkip.has('12,10,8'), false);
  const hook = SRC.slice(SRC.indexOf("if (goal.skill === 'caveHunt')")).match(/crowded: (\(t\) => [^\n]*),\n/);
  assert.ok(hook, 'crochet `crowded` absent du dispatch');
  const crowded = vm.runInContext(hook[1], m.sb);
  assert.strictEqual(crowded(cible), false, 'deux tireurs');
  m.bot.entities[3] = { id: 3, name: 'stray', type: 'hostile', isValid: true, position: new Vec3(12.5, 10, 18.5) };
  assert.strictEqual(crowded(cible), true);
  assert.strictEqual(crowded({ x: 12, y: 10, z: -8 }), false);
});
