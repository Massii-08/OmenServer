'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const D = require('./dryGround');
const homewarp = require('./homewarp');
const GH = require('./goalHold');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => SRC.match(new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}$`, 'm'))[0];

const AIR = { name: 'air', boundingBox: 'empty' };
const STONE = { name: 'stone', boundingBox: 'block' };
const WATER = { name: 'water', boundingBox: 'empty' };
const LEAVES = { name: 'oak_leaves', boundingBox: 'block' };
/** Terrain plat (sol plein sous y 65) + cases modifiées. */
const world = (over = {}) => (p) => over[[p.x, p.y, p.z].join()] || (p.y < 65 ? STONE : AIR);
const at = (x, y, z) => ({ x: x + 0.5, y, z: z + 0.5 });
const SAFE = { radius: D.SAFE_RADIUS, pit: true };

test('sol plat sec → ok ; arbre au-dessus → ok ; blocs illisibles → jamais un refus', () => {
  assert.deepStrictEqual(D.drySpot(world(), at(0, 65, 0), SAFE), { ok: true, why: null });
  assert.strictEqual(D.drySpot(world({ '0,68,0': LEAVES }), at(0, 65, 0), SAFE).ok, true);
  assert.strictEqual(D.drySpot(() => null, at(0, 65, 0), SAFE).ok, null);
});

test('dans l eau, au-dessus (plancher mince), à côté → refus', () => {
  assert.strictEqual(D.drySpot(world({ '0,65,0': WATER }), at(0, 65, 0), SAFE).why, 'in_water');
  assert.strictEqual(D.drySpot(world({ '0,62,0': WATER }), at(0, 65, 0), SAFE).why, 'over_water');
  assert.strictEqual(D.drySpot(world({ '2,64,0': WATER }), at(0, 65, 0), SAFE).why, 'near_water');
  assert.strictEqual(D.drySpot(world({ '3,64,0': WATER }), at(0, 65, 0), SAFE).ok, true);
});

test('secp1 17,6 min : fond du puits d abri (y 62, à sec ce jour-là) → pit ; sous un toit → pit', () => {
  const puits = world({ '0,64,0': AIR, '0,63,0': AIR, '0,62,0': AIR });
  assert.strictEqual(D.drySpot(puits, at(0, 62, 0), SAFE).why, 'pit');
  assert.strictEqual(D.drySpot(world({ '0,67,0': STONE }), at(0, 65, 0), SAFE).why, 'pit');
  // carteC7/NethBot2, 40.09 : deux parois percées par un équipier ne font pas du fond de la fosse un endroit où habiter
  const percee = world({ '0,64,0': AIR, '0,63,0': AIR, '0,62,0': AIR, '0,61,0': AIR, '1,61,0': AIR, '1,62,0': AIR, '0,61,1': AIR, '0,62,1': AIR });
  assert.strictEqual(D.drySpot(percee, at(0, 61, 0), SAFE).why, 'pit');
});

test('findDrySpot : la case sèche la plus proche, pas la berge ; aucune → null', () => {
  const lac = {};
  for (let x = -20; x <= 1; x++) for (let z = -20; z <= 20; z++) lac[[x, 64, z].join()] = WATER;
  const p = D.findDrySpot(world(lac), at(2, 65, 0));
  assert.deepStrictEqual(p, { x: 4, y: 65, z: 0 });
  assert.strictEqual(D.findDrySpot((q) => (q.y < 65 ? WATER : AIR), at(0, 65, 0)), null);
});

test('waterAbove : surface à portée, plafond, tête à l air', () => {
  const lac = (q) => (q.y < 50 ? STONE : q.y < 63 ? WATER : AIR);
  assert.strictEqual(D.waterAbove(lac, at(0, 58, 0)), 4);
  assert.strictEqual(D.waterAbove((q) => (q.y === 61 ? STONE : lac(q)), at(0, 58, 0)), null);
  assert.strictEqual(D.waterAbove(lac, at(0, 62, 0)), 0);
});

// ── homewarp.bookmark ──
function signBot(over, y = 65) {
  const chat = []; const refus = [];
  return { chat, refus, entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: world(over), chatLog: chat,
    ...{ chat: (m) => chat.push(m) }, _mcaOnBookmarkRefused: (i) => refus.push(i), log: chat };
}
test('bookmark : safe refusé près de l eau (rien envoyé), work accepté à 2 blocs mais pas contre elle, death jamais bloqué', () => {
  let b = signBot({ '2,64,0': WATER });
  assert.strictEqual(homewarp.bookmark(b, 'safe'), false);
  assert.deepStrictEqual(b.log, []); assert.strictEqual(b.refus[0].reason, 'near_water'); assert.strictEqual(b.refus[0].wet, true);
  assert.strictEqual(homewarp.bookmark(b, 'work'), 'work');
  b = signBot({ '1,64,0': WATER });
  assert.strictEqual(homewarp.bookmark(b, 'work'), false);
  assert.strictEqual(homewarp.bookmark(b, 'death'), 'death');
});
test('bookmark : galerie profonde → un trou n empêche ni work ni un safe de repli', () => {
  const trou = { '0,12,0': AIR, '0,13,0': AIR };
  assert.strictEqual(homewarp.bookmark(signBot(trou, 12), 'work'), 'work');
  assert.strictEqual(homewarp.bookmark(signBot(trou, 12), 'safe'), 'safe');
});

// ── glue de index.js ──
function sandbox({ over = {}, pos = [0.5, 65, 0.5], wet = false, swim, walk = true, extra = {} } = {}) {
  const chat = []; const events = []; const goals = [];
  const bot = { entity: { position: new Vec3(...pos), onGround: true }, isAlive: true, blockAt: world(over), chat: (m) => chat.push(m),
    _mcaLastHome: { name: 'safe', at: Date.now() },
    pathfinder: { setGoal: (g) => { goals.push(g); if (g && walk) { bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); } } } };
  const sb = { bot, homewarp, dryGround: D, events, chatLog: chat, goals, emit: (e) => events.push(e), swallow: (c, e) => events.push({ type: 'swallowed', c, m: String(e) }),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2))), Date, Math, Object, Number, Promise,
    wet, isInWater: () => sb.wet, eyeInWater: () => sb.wet, swims: 0,
    escapeWater: async () => { sb.swims++; if (swim) swim(sb); return { ok: !sb.wet }; },
    goalHeld: GH.isHeld, holdGoal: GH.hold, holdSetGoal: GH.holdSetGoal, releaseGoalHold: GH.release, _creeperHold: GH.createHoldState(),
    pfGoals: { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } },
    HOME_SAFE: 'safe', SAFE_HOME_MIN_Y: 58, SAFE_MISSING_MEMO_KEY: 'safeHomeMissingAt', memo: {},
    loadBaseState: () => sb.memo, saveBaseState: (m) => { sb.memo = m; return true; }, noted: [],
    noteSafeHome: (p, why) => { sb._safeWet = false; sb._safeHomeSet = true; sb.noted.push(why); return true; },
    spawnDangerNow: () => null, _lifeGen: 1, _safeWet: false, _safeArrival: null, _safeArrivalAt: 0, _safeHomeSet: true, _safeHomeSurface: true, _homeRefusedAt: {},
    _lavaExit: null, _dousedAt: 0, _safeHomePos: null, _distTo: (q) => bot.entity.position.distanceTo(new Vec3(q.x, q.y, q.z)), ...extra };
  vm.createContext(sb);
  const c = SRC.match(/^const DRY_WALK_MS = [^\n]+$/m)[0].replace('const', 'var');
  vm.runInContext(c + '\n' + ['reachDryLand', 'noteSafeArrival', 'landFirstAtSpawn', 'safeHomeVeto'].map(fnSrc).join('\n'), sb);
  return sb;
}
const LAC = {};
for (let x = -9; x <= 1; x++) for (let z = -9; z <= 9; z++) LAC[[x, 64, z].join()] = WATER;

test('/home safe arrivé dans l eau : condamné tout de suite, rive, puis safe reposé au sec', async () => {
  let vetoPendant = null;
  const sb = sandbox({ over: LAC, wet: true, swim: (s) => { vetoPendant = s.safeHomeVeto('drowning'); s.wet = false; s.bot.entity.position = new Vec3(2.5, 65, 0.5); } });
  const [a, b] = await Promise.all([sb.noteSafeArrival(), sb.noteSafeArrival()]);
  assert.strictEqual(a && b, true); assert.strictEqual(sb.swims, 1, 'une seule réparation');
  assert.strictEqual(vetoPendant.why, 'wet');
  assert.deepStrictEqual(sb.chatLog, ['/sethome safe']); assert.deepStrictEqual(Array.from(sb.noted), ['wet_repair']);
  assert.strictEqual(homewarp.groundVerdict(sb.bot, 'safe').ok, true);
  assert.strictEqual(sb._creeperHold.owner, null, 'verrou rendu');
  assert.strictEqual(await sb.noteSafeArrival(), false, 'un seul jugement par /home');
});
test('rive introuvable : safe reste condamné, y compris pour le process suivant', async () => {
  const sb = sandbox({ wet: true });
  await sb.noteSafeArrival();
  assert.strictEqual(sb._safeWet, true); assert.strictEqual(sb._safeHomeSet, false);
  assert.ok(Number.isFinite(sb.memo.safeHomeMissingAt)); assert.deepStrictEqual(sb.chatLog, []);
});
test('arrivée sèche, ou autre téléport → rien', async () => {
  const sb = sandbox(); await sb.noteSafeArrival();
  assert.strictEqual(sb._safeWet, false); assert.strictEqual(sb.events.length, 0);
  const w = sandbox({ wet: true }); w.bot._mcaLastHome = { name: 'work', at: Date.now() };
  assert.strictEqual(await w.noteSafeArrival(), false); assert.strictEqual(w.swims, 0);
});
test('rentré en feu, il a couru à l eau : la maison reste bonne ; noyée, elle est condamnée quand même', async () => {
  const at = (x) => ({ wet: true, extra: { _dousedAt: Date.now(), _safeHomePos: { x, y: 65, z: 0.5 } } });
  const loin = sandbox(at(18.5));
  assert.strictEqual(await loin.noteSafeArrival(), false); assert.strictEqual(loin._safeWet, false); assert.strictEqual(loin.swims, 0);
  const dedans = sandbox(at(1.5)); await dedans.noteSafeArrival();
  assert.strictEqual(dedans._safeWet, true);
});
test('réapparition : eau → rive d abord ; berge avec hostile → la garde d abord ; sol sec → rien', async () => {
  const e = sandbox({ over: LAC, wet: true, swim: (s) => { s.wet = false; s.bot.entity.position = new Vec3(6.5, 65, 0.5); } });
  assert.strictEqual(await e.landFirstAtSpawn(), true); assert.strictEqual(e.swims, 1);
  const h = sandbox({ over: LAC, pos: [2.5, 65, 0.5], extra: { spawnDangerNow: () => ({ mob: 'drowned' }) } });
  assert.strictEqual(await h.landFirstAtSpawn(), false); assert.strictEqual(h.goals.length, 0);
  const b = sandbox({ over: LAC, pos: [2.5, 65, 0.5] });
  assert.strictEqual(await b.landFirstAtSpawn(), true); assert.ok(b.goals.length > 0);
  const s = sandbox(); assert.strictEqual(await s.landFirstAtSpawn(), false); assert.strictEqual(s.events.length, 0);
});

test('câblage : terre avant butin, nage avant /home, arrivée jugée à chaque téléport, eyeInWater importé', () => {
  assert.match(SRC, /const _dash = await respawnDashSettled\(\);[^\n]*\n[^\n]*await landFirstAtSpawn\(\)[^\n]*\n(?:[^\n]*\n){0,3}?[^\n]*_loot = await recoverDeathLoot\(\)/);   // la course, la terre, le butin
  assert.ok(SRC.indexOf("type: 'water_rescue_swim'") < SRC.indexOf("type: 'water_rescue_home_safe'"));
  assert.match(SRC, /onTeleport: [^\n]*noteSafeArrival\(\); /);
  assert.match(SRC, /const \{ isInWater, eyeInWater, escapeWater: _escapeWaterRaw/);
  assert.match(SRC, /if \(r\.warped && name === HOME_SAFE\) await noteSafeArrival\(\)/);
});
