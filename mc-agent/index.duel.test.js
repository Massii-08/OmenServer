'use strict';
// CÂBLAGE du duel au contact (duel.js) : on EXÉCUTE le vrai texte des fonctions d'index.js dans un bac à sable
// `vm` (même technique que index.aura.test.js), avec le VRAI plugin mineflayer-pvp pour la cadence.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('./aura');
const D = require('./duel');
const G = require('./goalHold');
const C = require('./crowd');
const P = require('./approach');
const Gate = require('./gate');
const { PVP } = require('mineflayer-pvp/lib/PVP');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable au niveau module d'index.js`);
  return m[0];
}
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const lineSrc = (n) => grab(new RegExp(`^(?:let|const) ${n} = [^;]+;`, 'm'), n);

const RISE = [0, 0.42, 0.75, 1, 1.17, 1.25, 1.25, 1.18, 1.02, 0.8, 0.5, 0.12, 0];   // un saut, tick par tick, dans la vraie physique
const foe = (name, dx) => ({ id: 7, name, kind: 'Hostile mobs', type: 'hostile', position: vec(dx, 64, 0.5), height: 1.95, isValid: true });
function vec(x, y, z) {
  return { x, y, z, offset: (a, b, c) => vec(x + a, y + b, z + c), distanceTo: (o) => Math.hypot(o.x - x, o.y - y, o.z - z) };
}

function sandbox({ target, digging = true, held = 'stone_pickaxe', items = ['stone_pickaxe', 'stone_sword'], shelter = null } = {}) {
  const clock = { t: 1_700_000_000_000 };
  const calls = [], events = [];
  const bot = Object.assign(new EventEmitter(), {
    health: 20, food: 20, entity: { position: vec(0.5, 64, 0.5) }, entities: target ? { 7: target } : {},
    heldItem: held ? { name: held } : null,
    inventory: { items: () => items.map((name) => ({ name })), slots: [] },
    getEquipmentDestSlot: () => 45, supportFeature: () => false,
    targetDigBlock: digging ? { name: 'iron_ore' } : null,
    stopDigging() { calls.push('stop_dig'); bot.targetDigBlock = null; },
    dig(b) { calls.push('dig:' + b.name); return Promise.resolve(); },
    equip(it) { const n = it.name || it; calls.push('equip:' + n); bot.heldItem = { name: n }; bot.emit('heldItemChanged', bot.heldItem); return Promise.resolve(); },
    attack(e) { calls.push('attack:' + bot.heldItem.name + '@' + (clock.t - 1_700_000_000_000)); if (sb.onAttack) sb.onAttack(e); },
    lookAt: () => Promise.resolve(),
    setControlState(k, v) { calls.push(`${k}:${v}`); },
    blockAt: (q) => (q.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    deactivateItem() { calls.push('shield_down'); sb._shieldRaised = false; sb._shieldLoweredAt = clock.t; },
    pathfinder: { goal: null, stop() {}, setGoal(g) { calls.push('goal:' + (g ? g.name || 'x' : null)); this.goal = g; }, isMoving: () => false },
  });
  bot.pvp = Object.create(PVP.prototype);
  Object.assign(bot.pvp, { bot, target: null, timeToNextAttack: 0, wasInRange: false, blockingExplosion: false, followRange: 2, viewDistance: 128, attackRange: 3.5, movements: {} });
  const sb = {
    bot, calls, events, clock, Date: { now: () => clock.t }, emit: (e) => events.push(e), swallow: (c, e) => { throw e; },
    sleep: (ms) => { clock.t += ms; return Promise.resolve(); }, vec3Lib: vec,
    bestWeapon: () => bot.inventory.items().find((i) => i.name.endsWith('_sword')) || null,
    auraTarget: A.auraTarget, attackCooldownMs: A.attackCooldownMs, canSeeEntityNow: () => true, eatLockActive: () => false,
    _shelterInFlight: shelter, _meleePillar: null, panicInFlight: false, _imminentBusy: false, _respawnFlee: null, _creeperFlee: null, _craftDepth: 0, _craftHands: 0, _auraLastHitAt: 0,
    duel: D, _creeperHold: G.createHoldState(), goalHeld: G.isHeld, holdGoal: G.hold, holdSetGoal: G.holdSetGoal, releaseGoalHold: G.release, resumeGoalHold: G.resume,
    creeperEscape: require('./creeperEscape'), _lavaExit: null, _witchFlee: null, digAbortError: require('./digBound').digAbortError,
    crowd: C, _fightBreaker: { grant: (o) => calls.push('grant:' + o.ms) }, armorPieces: () => sb.pieces || 0, armorPoints: () => 0, lavaGuard: { strictFor() {} },
    createApproach: P.createApproach,
    pfGoals: { GoalFollow: class { constructor(entity, r) { Object.assign(this, { name: 'follow', entity, rangeSq: r * r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { name: 'choke', x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { name: 'away', x, z }); } } },
    _waterEscape: null, _skelBusy: false, _skelRushBusy: false, _shieldRaised: false, shieldOnArm: () => !!sb.shield, arrowDue: () => !!sb.due, blowDue: () => !!sb.blow, _shieldLoweredAt: 0, _blowWatch: require('./parry').createBlowWatch(),
    _strikes: require('./skeletonResponse').createStrikeLog(), enderSpare: () => !!sb.spare,
    gateSpot: Gate.gateSpot, gateFits: Gate.gateFits, pickCoverBlock: () => (sb.stones > 0 ? { name: 'cobblestone', count: sb.stones } : null), takeCover: async () => ({ ok: false }),
    blockReader: () => (x, y, z) => bot.blockAt(vec(x, y, z)), imminentTick: () => { calls.push('imminent'); }, _struckBy: null, underFire: () => !!sb.shooter, _corneredAt: 0, GATE_CALM_MS: Gate.GATE_CALM_MS, GATE_IDLE_MS: Gate.GATE_IDLE_MS,
    // Le coup critique : la place de sauter (`sb.room`) et un saut à plat, sans son élan ; la vraie physique est dans crit.test.js.
    creeperFight: require('./creeperFight'), cooldownReady: A.cooldownReady, edgeGuard: { leapHazard: () => sb.hazard || null }, queueMicrotask: (f) => f(),
    crit: Object.assign({}, require('./crit'), { headroom: () => !!sb.room, critTick: (b, { can }) => [7, 8, 9, 10].find((i) => can({ x: b.entity.position.x, y: 64 + RISE[i], z: b.entity.position.z }, i * 50)) || null }),
  };
  G.installGoalHold(bot.pathfinder, sb._creeperHold, () => clock.t);
  vm.createContext(sb);
  for (const n of ['_approach', '_duelFoe', 'HEAVY_READY_MS', '_duelLock', '_duelStats', '_chaseWatch', '_chaseAt', '_crowd', '_crowdRestUntil', '_crowdRuns', '_gate', '_gateNextAt', '_gateSeekAt', '_duelBack', '_duelSprint', '_duelWiredBot', '_duelHeld', '_pvpSwingAt', '_hopStrike', 'HOP_TICKS', 'LOWERED_MS', '_duelHop', '_duelTrack', 'LEAPT'].filter((n) => SRC.includes(`let ${n} =`) || SRC.includes(`const ${n} =`))) vm.runInContext(lineSrc(n), sb);
  for (const n of ['duelBusy', 'duelActive', 'creeperHands', 'duelGate', 'digTooFar', 'chaseLost', 'pvpDuelUpdate', 'shoveNow', 'duelSwing', 'duelLead', 'duelLetGo', 'foeHeldName', 'crowdFoes', 'crowdPursuers', 'crowdGo', 'crowdTick', 'gateFor', 'gateClose', 'gateShut', 'gateTick', 'crowdCornered', 'hopStrike', 'hopStrikeTick', 'critLeap', 'duelLeap', 'duelHopTick', 'wireDuel', 'duelFoe', 'foeHeavy', 'duelRelease', 'duelChase', 'duelTick'].filter((n) => SRC.includes(`function ${n}(`))) vm.runInContext(fnSrc(n), sb);
  vm.runInContext('wireDuel()', sb);
  return sb;
}
const run = (sb, c) => vm.runInContext(c, sb);

test('surpris en minant : le minage est coupé au contact, et ne repart qu après le duel', async () => {
  const z = foe('zombie', 3.5);
  const sb = sandbox({ target: z });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('stop_dig'), 'chaque balancement du minage remet la recharge à zéro');
  let done = false;
  sb.sleep = () => new Promise((r) => setImmediate(r));
  const p = sb.bot.dig({ name: 'stone' }).then(() => { done = true; });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.strictEqual(done, false, 'le skill attend la fin du duel');
  sb.bot.attack(z);
  sb.bot.entities = {};
  sb.clock.t += D.DUEL_LINGER_MS + 100;
  run(sb, 'duelTick()');
  await p;
  assert.ok(sb.calls.includes('dig:stone'));
  assert.ok(sb.events.some((e) => e.type === 'duel' && e.mob === 'zombie' && e.digs_cut === 1));
});

test('un outil demandé pendant le duel attend ; l arme et la nourriture passent tout de suite', () => {
  const sb = sandbox({ target: foe('zombie', 3.5) });
  run(sb, 'duelTick()');
  sb.calls.length = 0;
  sb.bot.equip({ name: 'stone_pickaxe' }, 'hand');
  assert.deepStrictEqual(sb.calls, []);
  sb.bot.equip({ name: 'stone_sword' }, 'hand');
  sb.bot.equip({ name: 'cooked_beef' }, 'hand');
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword', 'equip:cooked_beef']);
});

// carteE23/NethBot2 (2,41) : le creeper gonflait, et la reprise de sa table ressortait la hache entre deux coups : recharge à zéro deux
// fois, trois coups au lieu de quatre, mort. Sur 399 journaux, 13 combats sur 155 avec un minage par-dessus.
test('pendant une fuite ou un combat de creeper, l outil et le minage des autres attendent ; l arme du combat et une bouchée, non', async () => {
  const sb = sandbox({ digging: false, held: 'stone_sword' });
  const wake = []; sb.sleep = () => new Promise((r) => { wake.push(r); });
  sb._creeperFlee = { keys: true, mode: 'strike', took: 'stone_sword' };
  const at = (x) => ({ name: 'crafting_table', position: vec(x, 64, 0) });
  let far = null;
  const all = [sb.bot.equip({ name: 'wooden_axe' }, 'hand'), sb.bot.dig(at(2)), sb.bot.dig(at(14)).catch((e) => { far = e; })];
  await settle();
  assert.deepStrictEqual(sb.calls, []);
  sb.bot.equip({ name: 'stone_sword' }, 'hand'); sb.bot.equip({ name: 'bread' }); sb.bot.equip({ name: 'stone_axe' }, 'off-hand');
  assert.deepStrictEqual(sb.calls.splice(0), ['equip:stone_sword', 'equip:bread', 'equip:stone_axe']);
  sb._creeperFlee.took = 'stone_axe'; sb.bot.equip({ name: 'stone_axe' }, 'hand');
  assert.deepStrictEqual(sb.calls.splice(0), ['equip:stone_axe'], 'l arme de ce combat-là');
  sb._creeperFlee = null; wake.forEach((r) => r()); await Promise.all(all);
  assert.deepStrictEqual(sb.calls, ['equip:wooden_axe', 'dig:crafting_table']);
  assert.match(String(far), /Digging aborted/, 'loin de sa table, le coup de pioche ne ferait qu un trou fantôme');
});
// Arène (24/12) : la reprise de la table attendait la fin de la course, la pose du mur lui rouvrait la porte. Sa hache prenait la place du
// second bloc : 20 murs ratés sur 40, les deux morts de la scène.
test('creeper : pendant qu il pose son mur, l outil des autres attend encore ; le bloc passe', async () => {
  const sb = sandbox({ digging: false, held: 'stone_sword' });
  sb.sleep = () => new Promise(() => {});
  sb._creeperFlee = { keys: false, mode: 'wall', walling: true, took: 'stone_sword' };
  sb.bot.equip({ name: 'stone_axe' }, 'hand'); sb.bot.dig({ name: 'crafting_table' }); sb.bot.equip({ name: 'cobblestone' }, 'hand');
  await settle();
  assert.deepStrictEqual(sb.calls, ['equip:cobblestone']);
});
test('creeper : le pathfinder qui creuse pour partir, la noyade → les mains sont libres', () => {
  for (const o of [{ flee: { keys: false, mode: 'away' } }, { flee: { keys: true, mode: 'run' }, water: {} }]) {
    const sb = sandbox({ digging: false, held: 'stone_sword' });
    sb._creeperFlee = o.flee; sb._waterEscape = o.water || null;
    sb.bot.equip({ name: 'stone_pickaxe' }, 'hand'); sb.bot.dig({ name: 'stone' });
    assert.deepStrictEqual(sb.calls, ['equip:stone_pickaxe', 'dig:stone'], JSON.stringify(o.flee));
  }
});

// Le balayage de l'épée énervait l'enderman calme d'à côté (mesuré, 5 fois sur 5). Un coup donné en l'air ne balaie pas.
test('un enderman calme à côté de la cible : le coup part en l air, une fois le serveur prévenu qu on a quitté le sol', () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  const hits = () => sb.calls.filter((c) => c.startsWith('attack:')).length;
  const tick = (onGround) => { sb.bot.entity.onGround = onGround; sb.bot.emit('physicsTick'); };
  sb.bot.attack(z);
  assert.strictEqual(hits(), 1, 'personne à ménager : tout de suite');
  sb.spare = true; sb.calls.length = 0;
  sb.bot.attack(z);
  assert.deepStrictEqual(sb.calls, ['jump:true']);
  tick(true); tick(false);
  assert.strictEqual(hits(), 0, 'le serveur nous croit encore au sol');
  tick(false);
  assert.deepStrictEqual(sb.calls.map((c) => c.replace(/@.*/, '')), ['jump:true', 'jump:false', 'attack:stone_sword']);
  tick(false);
  assert.strictEqual(hits(), 1, 'un seul coup');
  // sous l'eau, bloqué : pas de saut possible, pas de coup, et la touche est relâchée
  sb.calls.length = 0;
  sb.bot.attack(z);
  for (let i = 0; i < 12; i++) tick(true);
  assert.deepStrictEqual(sb.calls, ['jump:true', 'jump:false']);
});

// seizep2/NethBot1 3,58 : une torche demandée à l'instant où le zombie arrive. La fabrication attendait « la fin du combat »
// en ayant déjà coupé la défense : `hits {}`, `waits {}`, deux coups de pelle de fer, mort.
test('une fabrication qui attend la fin du combat laisse le duel se battre ; une fenêtre ouverte, non', async () => {
  const sb = sandbox({ target: foe('zombie', 2.5), digging: false, held: 'stone_sword' });
  sb._craftDepth = 1;
  run(sb, 'duelTick()'); await settle();
  assert.ok(sb.calls.some((c) => c.startsWith('attack:')), 'personne d autre ne mène ce combat');
  const open = sandbox({ target: foe('zombie', 2.5), digging: false, held: 'stone_sword' });
  open._craftDepth = 1; open._craftHands = 1;
  run(open, 'duelTick()'); await settle();
  assert.ok(!open.calls.some((c) => /^(attack|equip)/.test(c)), 'un clic sur la mauvaise fenêtre');
});

// ─── JAMAIS SURPRIS (23/12) ───────────────────────────────────────────────────────────────────────
/** Le zombie avance de 2,33 blocs/s ; on note l'instant de chaque geste et la distance à ce moment. */
async function arrive(sb, z, { from = 10, until = 1.2, speed = 2.33 } = {}) {
  const log = [];
  for (let x = from + 0.5; x - 0.5 > until; x -= speed / 10) {
    z.position = vec(x, 64, 0.5);
    const n = sb.calls.length;
    run(sb, 'duelTick()'); await settle();
    for (const c of sb.calls.slice(n)) log.push({ c, d: Math.round((x - 0.5) * 10) / 10, t: sb.clock.t });
    if (log.some((l) => l.c.startsWith('attack:'))) break;
    sb.clock.t += 100;
  }
  return log;
}

test('en plein minage, un zombie arrive : bloc lâché et épée prête avant qu il soit là, le premier coup est à nous', async () => {
  const z = foe('zombie', 10.5);
  const sb = sandbox({ target: z });
  const log = await arrive(sb, z);
  const at = (re) => log.find((l) => re.test(l.c));
  assert.ok(at(/^stop_dig/).d > 5, JSON.stringify(log.slice(0, 6)));
  assert.ok(at(/^equip:stone_sword/).d > 5);
  assert.ok(at(/^attack:stone_sword/).d >= 2.9, 'un zombie frappe à 1,4 bloc');
  assert.ok(at(/^attack:/).t - at(/^equip:/).t >= 625, 'coup chargé');
});

test('il tient une épée de fer : pris en main plus tôt encore, et le bilan dit à quelle distance', async () => {
  const z = Object.assign(foe('zombie', 10.5), { equipment: [{ name: 'iron_sword' }] });
  const sb = sandbox({ target: z });
  const log = await arrive(sb, z);
  assert.ok(log.find((l) => l.c === 'stop_dig').d > 7);
  sb.bot.entities = {}; sb.clock.t += 1100;
  run(sb, 'duelTick()');
  const e = sb.events.find((x) => x.type === 'duel');
  assert.ok(e.from > 7, JSON.stringify(e));
  assert.strictEqual(e.first, 'me');
});

// Arène (24/12), un zombie au contact et un creeper : le réflexe lance mineflayer-pvp sur le zombie, chaque coup vide la recharge, et le
// creeper gonfle 1,3 s à 2,8 blocs devant une épée jamais prête (trois morts sur 18).
test('un creeper arrive : le coup prêt lui est gardé, celui de mineflayer-pvp attend', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z; sb._creeperFlee = {}; sb.creeperDue = () => sb.due2;
  const swing = async () => { run(sb, 'pvpDuelUpdate()'); await settle(); return sb.calls.filter((c) => c.startsWith('attack:')).length; };
  sb.due2 = true; assert.strictEqual(await swing(), 0);
  sb.due2 = false; assert.strictEqual(await swing(), 1);
});

test('caché derrière la roche, ou planté à 6 blocs : le minage continue', async () => {
  const hid = foe('zombie', 10.5);
  const sb = sandbox({ target: hid });
  sb.canSeeEntityNow = () => false;
  assert.ok(!(await arrive(sb, hid)).some((l) => l.c === 'stop_dig'));
  const still = sandbox({ target: foe('zombie', 6.5) });
  for (let i = 0; i < 30; i++) { run(still, 'duelTick()'); still.clock.t += 100; }
  assert.ok(!still.calls.includes('stop_dig'));
});

test('il vient : on l attend, l épée se recharge ; planté hors de portée, on y va', async () => {
  const z = foe('zombie', 5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z;
  for (let x = 5; x > 3.8; x -= 0.233) {
    z.position = vec(x, 64, 0.5);
    sb.bot.pathfinder.goal = { name: 'follow', entity: z };
    run(sb, 'duelTick()'); sb.clock.t += 100;
    assert.strictEqual(sb.bot.pathfinder.goal, null, 'à ' + x);
  }
  for (let i = 0; i < 25; i++) { run(sb, 'duelTick()'); sb.clock.t += 100; }
  assert.strictEqual(sb.bot.pathfinder.goal.entity, z);
});

test('deux zombies à portée : le coup part sur le plus proche, pas sur la cible de mineflayer-pvp', async () => {
  const far = foe('zombie', 3.5);
  const near = Object.assign(foe('zombie', 2.1), { id: 8 });
  const sb = sandbox({ target: far, digging: false, held: 'stone_sword' });
  sb.bot.entities[8] = near;
  sb.bot.pvp.target = far;
  const hit = [];
  const orig = sb.bot.attack;
  sb.bot.attack = (e) => { hit.push(e.id); return orig(e); };
  for (let i = 0; i < 20; i++) { run(sb, 'duelTick()'); sb.bot.pvp.update(); await settle(); sb.clock.t += 100; }
  assert.ok(hit.length >= 2 && hit.every((id) => id === 8), hit.join());
});

test('épée vide, zombie à 2,8 blocs : on recule ; prête, on frappe sans reculer', async () => {
  const z = foe('zombie', 3.3);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb._auraLastHitAt = sb.clock.t - 200;
  run(sb, 'duelTick()'); await settle();
  assert.ok(sb.calls.includes('back:true'));
  sb.clock.t += 700; sb.calls.length = 0;
  run(sb, 'duelTick()'); await settle();
  assert.ok(sb.calls.includes('back:false') && sb.calls.some((c) => c.startsWith('attack:')), sb.calls.join());
});

test('ni creeper, ni bot sans arme, ni abri en cours : le minage n est pas coupé', () => {
  for (const o of [{ target: foe('creeper', 3) }, { target: foe('zombie', 3), items: ['stone_pickaxe'] }, { target: foe('zombie', 3), shelter: {} }, { target: foe('zombie', 6) }]) {
    const sb = sandbox(o);
    run(sb, 'duelTick()');
    assert.ok(!sb.calls.includes('stop_dig'), JSON.stringify(o));
  }
});

test('mineflayer-pvp : ≥ 625 ms entre deux coups, même si la cible sort et revient à portée', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z;
  for (let i = 0; i < 80; i++) {                         // 4 s de ticks de 50 ms
    z.position = vec(i % 6 < 3 ? 2.5 : 4.4, 64, 0.5);    // repoussé, revient, repoussé…
    sb.bot.pvp.update();
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    sb.clock.t += 50;
  }
  const at = sb.calls.filter((c) => c.startsWith('attack:stone_sword@')).map((c) => Number(c.split('@')[1]));
  assert.ok(at.length >= 4, `${at.length} coups`);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 625, `écart ${at[i] - at[i - 1]} ms`);
});

test('mineflayer-pvp : pioche ou repas resté en main → l épée d abord, puis la recharge complète', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'cooked_beef' });
  sb.bot.pvp.target = z;
  for (let i = 0; i < 20; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; }
  const hits = sb.calls.filter((c) => /^(equip|attack)/.test(c));
  assert.strictEqual(hits[0], 'equip:stone_sword');
  assert.match(hits[1], /^attack:stone_sword@/);
  assert.ok(Number(hits[1].split('@')[1]) >= 625);
});

test('zombie collé : un pas de recul, relâché dès qu il s éloigne ; jamais dans le vide', () => {
  const z = foe('zombie', 1.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:true'));
  z.position = vec(3.5, 64, 0.5);
  run(sb, 'duelTick()');
  assert.strictEqual(sb.calls[sb.calls.length - 1], 'back:false');
  const sb2 = sandbox({ target: foe('zombie', 1.5), digging: false, held: 'stone_sword' });
  sb2.bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
  run(sb2, 'duelTick()');
  assert.ok(!sb2.calls.includes('back:true'));
});

test('une erreur dans un coup ne gèle pas le combat', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = z;
  let n = 0;
  sb.bot.lookAt = () => (++n === 1 ? Promise.reject(new Error('look')) : Promise.resolve());
  for (let i = 0; i < 40; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; }
  assert.ok(sb.calls.some((c) => c.startsWith('attack:')));
});

test('squelette pris pour cible : course droite sur sol plat, sprint lâché près de lui, chemin normal sinon', () => {
  const s = foe('skeleton', 9.5);
  const sb = sandbox({ target: s, digging: false, held: 'stone_sword' });
  sb.bot.pvp.target = s;
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, true);
  assert.ok(sb.calls.includes('sprint:true'));
  s.position = vec(3.5, 64, 0.5);
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('sprint:false'));
  sb.bot.blockAt = (q) => (q.x === 2 ? { name: 'lava', boundingBox: 'empty' } : { name: q.y < 64 ? 'stone' : 'air', boundingBox: q.y < 64 ? 'block' : 'empty' });
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, false);
  sb.bot.pvp.target = null;
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pvp.movements.allowFreeMotion, false);
});

test('mort en reculant : la touche est relâchée, le bot ne réapparaît pas en marche arrière', () => {
  const sb = sandbox({ target: foe('zombie', 1.5), digging: false });
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:true'));
  sb.bot.health = 0;
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:false'));
});

const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

test('un seul maître : le but du chantier est retiré, les suivants attendent, et le dernier repart après le duel', async () => {
  const z = foe('zombie', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.pathfinder.goal = { name: 'charbon' };
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pathfinder.goal, null, 'dig1/NethBot1 : near_furnace_work gardait le but pendant le duel');
  sb.bot.pathfinder.setGoal({ name: 'charbon2' });
  assert.strictEqual(sb.bot.pathfinder.goal, null, 'le travail attend');
  sb.bot.pvp.target = z;
  const follow = { name: 'follow', entity: z };
  sb.bot.pathfinder.setGoal(follow, true);
  assert.strictEqual(sb.bot.pathfinder.goal, follow, 'la poursuite de l ennemi du duel passe');
  for (let i = 0; i < 18; i++) { run(sb, 'duelTick()'); sb.clock.t += 100; }   // il ne bouge plus : on y va
  assert.strictEqual(sb.bot.pathfinder.goal.entity, z);
  sb.bot.attack(z);
  sb.bot.entities = {}; sb.bot.pvp.target = null;
  sb.clock.t += D.DUEL_LINGER_MS + 100;
  run(sb, 'duelTick()');
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'charbon2', 'le travail reprend');
  assert.strictEqual(sb._creeperHold.owner, null);
});

test('une fuite traverse le duel et le bot ne lui reprend pas les jambes aussitôt', () => {
  const sb = sandbox({ target: foe('zombie', 2.5), digging: false, held: 'stone_sword' });
  run(sb, 'duelTick()');
  sb.bot.pathfinder.setGoal({ name: 'fuite', mcaVital: true });
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'fuite');
  sb.clock.t += 200;
  run(sb, 'duelTick()');
  sb.bot.pathfinder.setGoal({ name: 'fuite2' });
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'fuite2');
});

test('ni en nageant, ni pendant une réponse à un tireur, ni si un autre réflexe tient déjà le but', () => {
  for (const o of [{ _waterEscape: {} }, { _skelBusy: true }]) {
    const sb = sandbox({ target: foe('zombie', 2.5), digging: false, held: 'stone_sword' });
    Object.assign(sb, o);
    run(sb, 'duelTick()');
    assert.strictEqual(sb._creeperHold.owner, null);
  }
  const sb = sandbox({ target: foe('zombie', 2.5), digging: false, held: 'stone_sword' });
  G.hold(sb._creeperHold, sb.clock.t + 5000, 'creeper');
  run(sb, 'duelTick()');
  assert.strictEqual(sb._creeperHold.owner, 'creeper');
});

test('la cible pvp est loin, un autre zombie colle : c est lui qu on frappe, à chaque recharge', async () => {
  const far = Object.assign(foe('zombie', 12), { id: 8 });
  const near = foe('zombie', 1.8);
  const sb = sandbox({ target: near, digging: false, held: 'stone_sword' });
  sb.bot.entities[8] = far;
  sb.bot.pvp.target = far;
  const hit = [];
  const orig = sb.bot.attack;
  sb.bot.attack = (e) => { hit.push(e.id); return orig(e); };
  for (let i = 0; i < 30; i++) { sb.bot.pvp.update(); run(sb, 'duelTick()'); await settle(); sb.clock.t += 100; }
  assert.ok(hit.length >= 4, `${hit.length} coups en 3 s`);
  assert.ok(hit.every((id) => id === 7));
});

test('bouclier au bras : le coup part du duel, pas de mineflayer-pvp ; une flèche arrive, il attend', async () => {
  const z = foe('skeleton', 2.5);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.shield = true; sb.due = true; sb.bot.pvp.target = z;
  let theirs = 0; sb.bot.pvp.attemptAttack = () => { theirs++; };
  const step = async (n) => { for (let i = 0; i < n; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; } };
  await step(20);
  assert.ok(!sb.calls.some((c) => c.startsWith('attack:')), 'on pare');
  sb.due = false; sb._shieldRaised = true;
  await step(1);
  assert.ok(sb.calls.includes('shield_down') && !sb.calls.some((c) => c.startsWith('attack:')), 'baissé d abord');
  await step(20);
  assert.strictEqual(sb.calls.filter((c) => c.startsWith('attack:stone_sword')).length, 2, 'puis un coup par recharge');
  assert.strictEqual(theirs, 0);
});

test('sans cible pvp et bouclier levé : baissé, puis le coup part', async () => {
  const sb = sandbox({ target: foe('zombie', 1.8), digging: false, held: 'stone_sword' });
  sb._shieldRaised = true;
  for (let i = 0; i < 4; i++) { run(sb, 'duelTick()'); await settle(); sb.clock.t += 100; }
  assert.ok(sb.calls.indexOf('shield_down') >= 0);
  assert.ok(sb.calls.findIndex((c) => c.startsWith('attack:')) > sb.calls.indexOf('shield_down'));
});

test('bilan : arme du mob et ce qui a retenu les coups', async () => {
  const z = Object.assign(foe('zombie', 4), { equipment: [{ name: 'iron_shovel' }] });
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  for (let i = 0; i < 3; i++) { run(sb, 'duelTick()'); sb.clock.t += 100; }
  sb.bot.health = 10; sb.bot.emit('health');
  sb.bot.entities = {}; sb.clock.t += 1100;
  run(sb, 'duelTick()');
  const e = sb.events.find((x) => x.type === 'duel');
  assert.strictEqual(e.mob_held, 'iron_shovel');
  assert.strictEqual(e.waits.range, 3);
});

test('groupe : repli avant d être entamé, un seul maître, puis face à eux au bout', () => {
  const sb = sandbox({ target: foe('zombie', 3), digging: false, held: 'stone_sword' });
  sb.bot.entities[8] = Object.assign(foe('zombie', 4), { id: 8 });
  sb.bot.entities[9] = Object.assign(foe('spider', 5), { id: 9 });
  run(sb, 'duelTick()');
  assert.strictEqual(sb._creeperHold.owner, 'crowd');
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'choke', 'un couloir ouvert, case précise');
  assert.ok(sb.bot.pathfinder.goal.x < 0, 'loin des trois');
  sb.bot.pathfinder.setGoal({ name: 'fuite', mcaVital: true });
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'choke', 'survie et réflexes ne se disputent plus le but');
  assert.ok(!sb.calls.includes('back:true'));
  for (let i = 0; i < 30 && run(sb, '!!_crowd'); i++) { sb.clock.t += 100; run(sb, 'duelTick()'); }
  assert.ok(sb.calls.includes('grant:8000'), 'coincé : on se bat');
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'crowd_retreat').map((e) => e.phase), ['start', 'end']);
  assert.strictEqual(sb._creeperHold.owner === 'crowd', false);
});

test('groupe en armure à 20 PV : on se bat', () => {
  const sb = sandbox({ target: foe('zombie', 3), digging: false, held: 'stone_sword' });
  sb.pieces = 4;
  sb.bot.entities[8] = Object.assign(foe('zombie', 4), { id: 8 });
  sb.bot.entities[9] = Object.assign(foe('spider', 5), { id: 9 });
  run(sb, 'duelTick()');
  assert.strictEqual(sb._creeperHold.owner, 'duel');
});

// carteB3/NethBot2 7,73 et carteC2/NethBot3 52,7 (23/12) : `crowd_retreat end clear` au premier virage, zombies à 2 blocs.
function chased() {
  const z = [Object.assign(foe('zombie', 3), { id: 7 }), Object.assign(foe('zombie', 3.5), { id: 8 })];
  const sb = sandbox({ target: z[0], digging: false, held: 'stone_sword' });
  sb.bot.entities = { 7: z[0], 8: z[1] };
  sb.bot.health = 10;
  run(sb, 'duelTick()');
  assert.ok(run(sb, '!!_crowd'), 'repli lancé');
  return { sb, z };
}

test('repli : cachés par un coin mais à 2 blocs, ils poursuivent encore', () => {
  const { sb, z } = chased();
  sb.canSeeEntityNow = () => false;
  for (let i = 0; i < 10; i++) { sb.clock.t += 100; run(sb, 'duelTick()'); }
  assert.ok(run(sb, '!!_crowd'), JSON.stringify(sb.events));
  for (const e of z) e.position = vec(30, 64, 0.5);          // vraiment semés
  sb.clock.t += 100; run(sb, 'duelTick()');
  assert.strictEqual(sb.events.at(-1).why, 'clear');
  assert.strictEqual(sb.events.at(-1).near, 0);
});

test('repli réussi puis rattrapé 1 s après : on repart, pas 6 s les bras ballants', () => {
  const { sb, z } = chased();
  for (const e of z) e.position = vec(30, 64, 0.5);
  sb.clock.t += 100; run(sb, 'duelTick()');
  z[0].position = vec(3, 64, 0.5); z[1].position = vec(3.5, 64, 0.5);
  for (let i = 0; i < 10; i++) { sb.clock.t += 100; run(sb, 'duelTick()'); }
  assert.strictEqual(sb.events.filter((e) => e.type === 'crowd_retreat' && e.phase === 'start').length, 2);
});

test('repli : toujours talonné au bout du trajet → un autre trajet, puis on fait face, borné', () => {
  const { sb, z } = chased();
  let t = 0;
  for (; t < 200 && run(sb, '!!_crowd'); t++) {
    sb.clock.t += 100;
    const p = sb.bot.entity.position;                       // il avance, ils suivent
    sb.bot.entity.position = vec(p.x - 0.4, 64, 0.5);
    z.forEach((e, i) => { e.position = vec(p.x + 2 + i, 64, 0.5); });
    run(sb, 'duelTick()');
  }
  const end = sb.events.at(-1);
  assert.ok(end.legs > 1, JSON.stringify(end));
  assert.ok(end.took_ms <= C.RETREAT_MAX_MS * 3 + 500);
  assert.ok(sb.calls.includes('grant:8000'), 'dos au mur : on frappe');
  assert.notStrictEqual(sb._creeperHold.owner, 'crowd');
});

// ─── CIBLE HORS D ATTEINTE (23/12, carteB5/NethBot3 : trois escaliers, 443 s pour 26 blocs) ────────────
const behindRock = () => {
  const z = foe('zombie', 9);
  const sb = sandbox({ target: z, digging: false, held: 'stone_pickaxe' });
  sb.canSeeEntityNow = () => false;
  sb.bot.pvp.target = z;
  sb.bot.pvp.stop = () => { sb.calls.push('pvp_stop'); sb.bot.pvp.target = undefined; };
  return sb;
};

test('zombie derrière la roche : la pioche n est jamais remplacée par l épée, et la cible est lâchée', () => {
  const sb = behindRock();
  sb.bot.pathfinder.goal = { name: 'marche' };                       // l escalier a repris le but
  for (let t = 0; t < 4000; t += 50) { sb.bot.pvp.update(); sb.clock.t += 50; }
  assert.ok(!sb.calls.some((c) => c.startsWith('equip:')), sb.calls.join());
  assert.ok(sb.calls.includes('pvp_stop'));
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'pvp_dropped').map((e) => [e.mob, e.why]), [['zombie', 'goal_taken']]);
});

// 18 parties : 27 des 79 `combat_loot` suivaient un `pvp_dropped`, le monstre vivant à 24,5 blocs. Il ramassait ses propres cailloux, et la cible
// de diamant qu il reprenait était coupée. Ici le vrai pvpStop, le vrai câblage du butin et sa vraie décision.
test('lâché vivant : rien à ramasser ; le suivant est tué : son butin, comme avant', async () => {
  const sb = behindRock();
  Object.assign(sb, { _combatTarget: null, _combatLootWired: false, _combatLootBusy: false, _migrating: false, _armorBusy: false, _baseBusy: false, _escaping: false, _deathDebtBusy: false,
    ...require('./food'), homewarp: require('./homewarp'), taskCtl: { active: 'autonomous' }, nearbyHostiles: () => [], isInWater: () => false, giftAround: () => false, lootNearby: async () => 1 });
  sb.bot.entities[1] = { type: 'item', position: vec(2, 64, 0.5) };          // un caillou qu il vient de miner
  delete sb.bot.pvp.stop; require('./pvpStop').installPvpStop(sb.bot);
  for (const n of ['wireCombatLoot', 'lootAfterCombat']) vm.runInContext(fnSrc(n), sb);
  run(sb, 'wireCombatLoot()');
  const loot = () => sb.events.filter((e) => e.type === 'combat_loot').map((e) => [e.items, e.target]);
  sb.bot.emit('startedAttacking');
  for (let t = 0; t < 4000; t += 50) { sb.bot.pvp.update(); sb.clock.t += 50; }
  await settle();
  assert.deepStrictEqual([sb.events.filter((e) => e.type === 'pvp_dropped').length, sb.bot.pvp.target, loot()], [1, undefined, []]);
  sb.bot.pvp.target = foe('spider', 2); sb.bot.emit('startedAttacking');
  sb.bot.pvp.stop();                                                          // ce que fait mineflayer-pvp quand la cible meurt
  await settle();
  assert.deepStrictEqual(loot(), [[1, 'spider']]);
});

test('charge sur un squelette, fuite en cours, gibier : la poursuite n est pas lâchée', () => {
  for (const set of [(s) => { s._skelRushBusy = true; }, (s) => { s._creeperHold.until = s.clock.t + 60000; s._creeperHold.owner = 'creeper'; }, (s) => { s.bot.pvp.target.kind = 'Passive mobs'; }]) {
    const sb = behindRock();
    set(sb);
    for (let t = 0; t < 4000; t += 50) { sb.bot.pvp.update(); sb.clock.t += 50; }
    assert.ok(!sb.calls.includes('pvp_stop'), String(set));
  }
});

test('zombie visible au contact, pioche en main : l épée sort toujours', () => {
  const z = foe('zombie', 3);
  const sb = sandbox({ target: z, digging: false, held: 'stone_pickaxe' });
  sb.bot.pvp.target = z;
  sb.bot.pvp.update();
  assert.ok(sb.calls.includes('equip:stone_sword'));
});

// carteE7/NethBot1 6,14 (parry.js) : bouclier levé, son coup va tomber dessus ; frapper maintenant, c'est le prendre en plein.
// 25/12 : la morsure d'une araignée aussi.
for (const name of ['zombie', 'cave_spider', 'spider']) test(`${name} : son coup va tomber sur le bouclier, le nôtre attend, puis part au tick qui suit`, async () => {
  const z = foe(name, 1.8);
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.shield = true; sb.blow = true; sb._shieldRaised = true; sb.bot.pvp.target = z;
  const step = async (n) => { for (let i = 0; i < n; i++) { sb.bot.pvp.update(); await new Promise((r) => setImmediate(r)); sb.clock.t += 50; } };
  const hits = () => sb.calls.filter((c) => c.startsWith('attack:')).length;
  await step(6);
  assert.ok(!sb.calls.includes('shield_down') && hits() === 0, 'on tient');
  sb.blow = false; sb.bot.deactivateItem();                      // il a frappé : le garde baisse le bouclier
  sb.bot.pvp.update(); await new Promise((r) => setImmediate(r));
  assert.strictEqual(hits(), 0, 'pas dans le même tick');
  sb.clock.t += 50;
  await step(1);
  assert.strictEqual(hits(), 1);
});

// ─── UN ZOMBIE QUI TUE EN DEUX COUPS, PAS DE BOUCLIER (24/12, carteE7/NethBot1 6,14, carteE6/NethBot1 1,62) ───
// Sa galerie : un bloc de large, deux de haut, x de 0 à `end` ; lui au fond, le zombie à la pelle de fer à `dx` blocs.
function gallery({ dx = 5, hp = 11.6, stones = 32, end = 12, place = true } = {}) {
  const z = Object.assign(foe('zombie', 0.5 + dx), { equipment: [{ name: 'iron_shovel' }] });
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  const put = new Set(), key = (q) => `${q.x},${q.y},${q.z}`;
  Object.assign(sb.bot, { health: hp, blockAt: (q) => (put.has(key(q)) || q.z !== 0 || q.x < 0 || q.x > end || q.y < 64 || q.y > 65 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }) });
  sb.stones = stones; sb.put = put;
  sb.takeCover = async (b, f, o) => { sb.calls.push('pose:' + o.plan.map(key).join(' ')); if (place) o.plan.forEach((c) => put.add(key(c))); return { ok: place, reason: place ? undefined : 'place_timeout' }; };
  sb.tick = async (n = 1) => { for (let i = 0; i < n; i++) { run(sb, 'duelTick()'); await settle(); sb.clock.t += 100; } };
  sb.phases = () => sb.events.filter((e) => e.type === 'crowd_retreat' || e.type === 'gate').map((e) => (e.type === 'gate' ? 'gate:' : '') + (e.why || e.to));
  return { sb, z };
}

test('au fond de sa galerie, une pelle de fer arrive : un bloc à ses pieds, puis il frappe par-dessus sans bouger', async () => {
  const { sb, z } = gallery();
  sb.bot.pathfinder.goal = { name: 'travail' };
  await sb.tick(2);
  assert.ok(sb.calls.includes('pose:1,64,0'), sb.calls.join());
  assert.deepStrictEqual(sb.phases(), ['gate', 'shut']);
  z.position = vec(2.3, 64, 0.5); sb.calls.length = 0;
  await sb.tick(30);
  const hits = sb.calls.filter((c) => c.startsWith('attack:stone_sword'));
  assert.ok(hits.length >= 4, 'un coup par recharge : ' + sb.calls.join());
  assert.ok(!sb.calls.some((c) => /^(back:true|goal:(follow|choke|away))/.test(c)), sb.calls.join());
  sb.bot.pathfinder.setGoal({ name: 'travail' });
  assert.notStrictEqual((sb.bot.pathfinder.goal || {}).name, 'travail', 'le travail attend');
  sb.bot.entities = {};
  await sb.tick(35);
  assert.strictEqual(run(sb, '_gate'), null);
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'travail', 'et il reprend');
  const e = sb.events.find((x) => x.type === 'gate');
  assert.deepStrictEqual([e.why, e.hits >= 4, e.lost], ['clear', true, 0]);
});

test('sorti de sa galerie : il y rentre, passe tout entier dans la case, puis ferme', async () => {
  const { sb, z } = gallery({ dx: 9 });
  sb.bot.entity.position = vec(5.5, 64, 0.5);
  sb.bot.blockAt = ((at) => (q) => (q.x >= 5 && q.x <= 14 && Math.abs(q.z) <= 3 && q.y >= 64 && q.y <= 67 && !sb.put.has(`${q.x},${q.y},${q.z}`) ? { name: 'air', boundingBox: 'empty' } : at(q)))(sb.bot.blockAt);
  await sb.tick();
  assert.strictEqual(sb.bot.pathfinder.goal.name, 'choke');
  assert.strictEqual(sb.bot.pathfinder.goal.x, 3, 'pas la première case : là, on le frappe encore en biais');
  sb.bot.entity.position = vec(3.9, 64, 0.5); z.position = vec(8.5, 64, 0.5); sb.calls.length = 0;
  await sb.tick(2);
  assert.ok(sb.calls.includes('back:true') && !sb.calls.some((c) => c.startsWith('pose:')), 'son corps est encore dans la case à remplir : ' + sb.calls.join());
  sb.bot.entity.position = vec(3.6, 64, 0.5);
  await sb.tick(2);
  assert.ok(sb.calls.includes('back:false') && sb.calls.includes('pose:4,64,0'), sb.calls.join());
});

test('collé, ou rien à poser, ou la pose ratée : adossé, il appelle le retour à la maison et se bat en attendant', async () => {
  const near = gallery({ dx: 2 }).sb;
  await near.tick();
  assert.ok(near._corneredAt > 0 && near.calls.includes('imminent') && near.calls.includes('grant:8000'), near.calls.join());
  assert.strictEqual(run(near, '_crowd'), null);
  const none = gallery({ stones: 0 }).sb;
  await none.tick();
  assert.ok(none._corneredAt > 0);
  const missed = gallery({ place: false }).sb;
  await missed.tick(3);
  assert.ok(missed.phases().includes('open') && missed._corneredAt > 0, JSON.stringify(missed.events));
  assert.ok(!missed.phases().includes('shut'));
});

test('adossé, l épée vide : il le repousse tout de suite, puis toutes les demi-secondes ; dès qu il y a la place, il ferme', async () => {
  const { sb, z } = gallery({ dx: 1.9, stones: 0 });
  const hits = () => sb.calls.filter((c) => c.startsWith('attack:')).length;
  sb._auraLastHitAt = sb.clock.t;                                  // elle vient d'être sortie
  await sb.tick();
  assert.strictEqual(hits(), 1, sb.calls.join());
  await sb.tick(4);
  assert.strictEqual(hits(), 1, 'avant dix ticks, un coup ne repousse pas');
  await sb.tick();
  assert.strictEqual(hits(), 2);
  const g = gallery({ dx: 1.9 });
  g.sb._auraLastHitAt = g.sb.clock.t;
  await g.sb.tick(2);
  assert.ok(!g.sb.calls.some((c) => c.startsWith('pose:')), 'collé : la case n est pas libre');
  g.z.position = vec(3.6, 64, 0.5);                                // repoussé
  await g.sb.tick(3);
  assert.ok(g.sb.calls.includes('pose:1,64,0'), g.sb.calls.join());
  assert.strictEqual(g.sb.calls.filter((c) => c === 'imminent').length, 1, 'un seul appel à la maison par seconde et demie');
});

test('de la place derrière, ou le bouclier au bras : pas de coup à vide', async () => {
  const z = Object.assign(foe('zombie', 1.9), { equipment: [{ name: 'iron_shovel' }] });
  const open = sandbox({ target: z, digging: false, held: 'stone_sword' });
  open._auraLastHitAt = open.clock.t;
  run(open, 'duelTick()'); await settle();
  assert.ok(!open.calls.some((c) => c.startsWith('attack:')), 'il recule');
  const { sb } = gallery({ dx: 1.9 });
  sb.shield = true; sb._auraLastHitAt = sb.clock.t;
  await sb.tick(2);
  assert.ok(!sb.calls.some((c) => c.startsWith('attack:')), 'le bouclier prend le coup');
});

test('de la place derrière, rien à fermer : le duel continue, en reculant ; bouclier au bras : comme avant', async () => {
  const z = Object.assign(foe('zombie', 1.9), { equipment: [{ name: 'iron_shovel' }] });
  const sb = sandbox({ target: z, digging: false, held: 'stone_sword' });
  sb.bot.health = 11.6; sb.stones = 32; sb._auraLastHitAt = sb.clock.t;
  run(sb, 'duelTick()');
  assert.ok(sb.calls.includes('back:true') && run(sb, '_crowd') === null && !sb._corneredAt, sb.calls.join());
  const { sb: s } = gallery();
  s.shield = true;
  await s.tick(3);
  assert.ok(run(s, '_crowd') === null && run(s, '_gate') === null && !s._corneredAt);
});

test('derrière son bloc : un coup reçu, un tireur qui le voit, le bloc cassé → c est fini, il se défend autrement', async () => {
  const ends = async (f) => { const { sb, z } = gallery(); await sb.tick(2); assert.ok(run(sb, '!!_gate')); z.position = vec(2.3, 64, 0.5); await sb.tick(4); f(sb); await sb.tick(1); return sb.phases().at(-1); };
  assert.strictEqual(await ends((sb) => { sb._struckBy = { id: 7, at: sb.clock.t }; sb.bot.health = 5; }), 'gate:hit');
  assert.strictEqual(await ends((sb) => { sb.shooter = true; }), 'gate:shooter');
  assert.strictEqual(await ends((sb) => { sb.put.clear(); }), 'gate:open');
  assert.strictEqual(await ends((sb) => { sb._creeperFlee = {}; }), 'gate:preempted');
  assert.strictEqual(await ends(() => {}), 'shut', 'sinon il tient');
});

test('derrière son bloc, ni fuite ni poursuite réflexe, et le chien de garde des PV se tait', () => {
  assert.match(fnSrc('escapeMaster'), /_gate\) return 'gate';/);
  assert.match(fnSrc('shelterHoldNow'), /_gate\) return true;/);
  assert.match(fnSrc('imminentVerdictNow'), /_gate && !\(s && \(s\.inWater \|\| s\.lavaNear\)\)\) verdict = null;/);
});
