'use strict';
// CÂBLAGE de la frappe passive (aura) et du tick creeper (AltoClef MobDefenseChain, 20/10).
// La logique est testée dans aura.test.js / creeper.test.js ; ici on EXÉCUTE le vrai texte des fonctions
// de index.js dans un bac à sable `vm` strict (même technique que index.spawnflee.test.js) : un
// identifiant lu hors du niveau module (piège #56) → ReferenceError ici, pas en prod.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('./aura');
const CR = require('./creeper');
const TG = require('./threatgate');
const GH = require('./goalHold');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const mob = (name, dx, extra = {}) => Object.assign({ id: 100 + dx, name, kind: 'Hostile mobs', type: 'hostile',
  position: { x: dx, y: 70, z: 0 }, height: 1.95, isValid: true }, extra);

const RISE = [0, 0.42, 0.75, 1, 1.17, 1.25, 1.25, 1.18, 1.02, 0.8, 0.5, 0.12, 0];   // un saut, tick par tick, dans la vraie physique

function sandbox({ entities = [], held = null, items = [], digging = false, using = false, pvpTarget = null, clock = { t: 1_700_000_000_000 }, shelter = null } = {}) {
  const sb = {
    events: [], calls: [], keys: {}, clock,
    emit(e) { sb.events.push(e); },
    skeletonRushYield: () => false,   // fuite creeper = chemin vital : annule une charge sur squelette (23/10)
    Date: { now: () => clock.t },
    bot: {
      health: 20, food: 20,
      entity: { position: { x: 0, y: 70, z: 0 } },
      entities: Object.fromEntries(entities.map((e, i) => [i, e])),
      heldItem: held ? { name: held } : null,
      inventory: { items: () => items.map((name) => ({ name, count: 1 })) },
      targetDigBlock: digging ? { name: 'oak_log' } : null,
      usingHeldItem: using,
      pvp: { target: pvpTarget, stop: () => sb.calls.push('pvp_stop') },
      equip: (it) => { sb.calls.push('equip:' + it.name); sb.bot.heldItem = { name: it.name }; return Promise.resolve(); },
      attack: (e) => sb.calls.push('attack:' + e.name),
      blockAt: () => null,
      pathfinder: { setGoal: (g) => sb.calls.push('goal:' + (g ? (g.who || (Math.round(g.x) + ',' + Math.round(g.z))) : 'null')) },
      stopDigging: () => sb.calls.push('stop_dig'),
      setControlState: (k, v) => { sb.keys[k] = v; if (k === 'sprint' && v) sb.calls.push('sprint'); },
      look: (yaw) => { sb.yaw = yaw; return Promise.resolve(); },
      deactivateItem: () => sb.calls.push('lache_bouchee'),
    },
    bestWeapon: (b) => { const w = b.inventory.items().find((i) => i.name.endsWith('_sword') || i.name.endsWith('_axe')); return w || null; },
    auraTarget: A.auraTarget, auraPlan: A.auraPlan, auraReadyPlan: A.auraReadyPlan, AURA_READY_REACH: A.AURA_READY_REACH, hasLineOfSight: TG.hasLineOfSight,
    creeperPlan: CR.creeperPlan, isCreeperFusing: CR.isCreeperFusing, creeperAwayPoint: CR.awayPoint,
    creeperFleeDone: CR.fleeDone, CREEPER_FLEE_KEEP: CR.FLEE_KEEP,
    createHoldState: GH.createHoldState, holdSetGoal: GH.holdSetGoal, holdGoal: GH.hold, releaseGoalHold: GH.release, resumeGoalHold: GH.resume,
    coverPlan: require('./cover').coverPlan, creeperEscape: require('./creeperEscape'), creeperFight: require('./creeperFight'), duel: require('./duel'), cooldownReady: A.cooldownReady, isThreatHostile: () => true, RANGED: new Set(['skeleton']), coverWhy: () => ({}), swallow: (c, e) => { throw e; },
    withTimeout: (p) => p, pickCoverBlock: () => sb.block || null, takeCover: async () => { sb.calls.push('wall'); if (sb.onWall) sb.onWall(); return { ok: true, placed: 2 }; },
    vec3Lib: (x, y, z) => ({ x, y, z }),
    pfGoals: { GoalNearXZ: function (x, z, r) { this.x = x; this.z = z; this.r = r; }, GoalBlock: function (x, y, z) { this.x = x; this.y = y; this.z = z; this.who = 'case ' + [x, y, z]; } },
    _shelterInFlight: shelter, _stillBusy: false, _corneredAt: 0, _imminentBusy: false, imminentTick: () => { sb.calls.push('maison'); },
    shelterInPit: require('./skills/shelter').inPit,
    lavaGuard: require('./lavaGuard'),   // fuite creeper : fenêtre stricte anti-lave (23/10)
    attackCooldownMs: A.attackCooldownMs, edgeGuard: { leapHazard: () => sb.hazard || null },
    crit: Object.assign({}, require('./crit'), { headroom: () => !!sb.room, critTick: (b, { can }) => [7, 8, 9, 10].find((i) => can({ x: b.entity.position.x, y: 70 + RISE[i], z: 0 }, i * 50)) || null }),
  };
  vm.createContext(sb);
  for (const c of ['AURA_EVENT_EVERY_MS', 'CREEPER_SCAN_RADIUS', 'CREEPER_FLEE_MAX_MS', 'CREEPER_REPLAN_MS', 'CREEPER_DIG_REPLAN_MS', 'CREEPER_MOVE_TICK_MS', 'CREEPER_FIGHT_MAX_MS', 'CREEPER_WATCH_MS', 'CREEPER_RELEASE_GAP', 'CREEPER_LEAVE_MAX_MS', 'CREEPER_TRAP_RADIUS', 'CREEPER_ZONE_MS', 'CREEPER_PACK_RADIUS', '_creeperMemo', '_creeperHold']) run(sb, constSrc(c));
  for (const l of ['_auraLastHitAt', '_auraReadyAt','_auraBusy', '_auraEvAt', '_creeperFlee', '_creeperBlast', '_creeperZone', '_craftDepth', '_craftHands', '_respawnFlee', '_lavaExit', '_shelterTok', 'lastShelterT', '_meleePillar']) run(sb, letSrc(l));
  // Le VRAI verrou, comme posé dans onSpawn (horloge du bac à sable).
  run(sb, 'this.__hold = _creeperHold;');
  GH.installGoalHold(sb.bot.pathfinder, sb.__hold, () => clock.t);
  for (const f of ['_auraEmit', 'canSeeEntityNow', 'eatLockActive', 'auraTick', 'blockReader', 'creeperOpenLine', 'creeperAtOpenShelter', 'creeperFirst', 'creeperTool', 'critLeap', 'creeperArm', 'creeperHop', 'creeperDraw', 'creeperDue', 'creeperWalksTo', 'creeperCanCome', 'creeperTraps', 'creeperZoneNow', 'creeperWall', 'creeperCornered', 'creeperFleeStep', 'creeperKeys', 'creeperRunKeys', 'creeperStrikeKeys', 'shieldOnArm', 'creeperBrace', 'creeperMoveTick', 'creeperFleeEnd', 'creeperTick']) run(sb, fnSrc(f));
  return sb;
}
const flush = () => new Promise((r) => setImmediate(r));

test('auraTick : zombie à 2 blocs, épée en main → frappe + aura_hit ; re-tick immédiat → cooldown, pas de 2e coup', () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'stone_sword', items: ['stone_sword'] });
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie']);
  const ev = sb.events.find((e) => e.type === 'aura_hit');
  assert.ok(ev && ev.mob === 'zombie' && ev.dist === 2);
  sb.clock.t += 300;
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie'], 'cooldown épée 625 ms');
  sb.clock.t += 400;
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie', 'attack:zombie']);
  assert.strictEqual(sb.events.filter((e) => e.type === 'aura_hit').length, 1, 'event throttlé (1 / 10 s)');
});

test('auraTick : le duel vient de lancer son coup dans le même tick → un seul coup part ; 100 ms plus tard, elle frappe', () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'stone_sword', items: ['stone_sword'] });
  sb._pvpSwingAt = sb.clock.t;
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, []);
  sb.clock.t += 120;
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie'], 'son coup n\'est pas parti : l\'aura prend le relais');
});

test('auraTick : arme en poche, bûche en main → équipe (pas de coup ce tick, le cooldown repart)', async () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'oak_log', items: ['oak_log', 'stone_sword'] });
  run(sb, 'auraTick()');
  await flush();
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword']);
  sb.clock.t += 700;
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword', 'attack:zombie']);
});

// carteE22/NethBot2 1,85 et carteE7/NethBot3 1,33 (24/12) : l'arme sortie 0,1 à 0,2 s après la décision de murer, la pose partait sans bloc en main.
test('auraTick : un muret se pose contre un archer → l arme attend qu il soit fini ; un zombie au contact, elle prime', async () => {
  const sb = sandbox({ entities: [mob('skeleton', 5)], held: 'cobblestone', items: ['cobblestone', 'stone_sword'] });
  sb.bot._mcaCoverInFlight = Promise.resolve();
  run(sb, 'auraTick()'); await flush();
  assert.deepStrictEqual(sb.calls, [], 'le bloc reste en main');
  sb.bot.entities[1] = mob('zombie', 2);
  run(sb, 'auraTick()'); await flush();
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword'], 'au contact');
  delete sb.bot.entities[1];
  sb.bot.heldItem = { name: 'cobblestone' }; sb.bot._mcaCoverInFlight = null; sb.clock.t += 3000;
  run(sb, 'auraTick()'); await flush();
  assert.deepStrictEqual(sb.calls, ['equip:stone_sword', 'equip:stone_sword'], 'muret fini : l arme à l approche, comme avant');
});

test('auraTick : fabrication en attente → frappe ; fenêtre ouverte → rien', () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'stone_sword', items: ['stone_sword'] });
  run(sb, '_craftDepth = 1; _craftHands = 1; auraTick()');
  assert.deepStrictEqual(sb.calls, []);
  run(sb, '_craftHands = 0; auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie']);
});

test('auraTick : creuse avec une pioche → frappe AVEC la pioche, sans changer d objet', () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'stone_pickaxe', items: ['stone_pickaxe', 'stone_sword'], digging: true });
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, ['attack:zombie']);
});

test('auraTick : creeper / mange / combat pvp en cours / sans arme / hors portée → rien', () => {
  for (const o of [
    { entities: [mob('creeper', 2)], held: 'stone_sword', items: ['stone_sword'] },
    { entities: [mob('zombie', 2)], held: 'stone_sword', items: ['stone_sword'], using: true },
    { entities: [mob('zombie', 2)], held: 'stone_sword', items: ['stone_sword'], pvpTarget: { id: 9 } },
    { entities: [mob('zombie', 2)], held: 'oak_log', items: ['oak_log'] },
    { entities: [mob('zombie', 4)], held: 'stone_sword', items: ['stone_sword'] },
  ]) {
    const sb = sandbox(o);
    run(sb, 'auraTick()');
    assert.deepStrictEqual(sb.calls, [], JSON.stringify(o.entities.map((e) => e.name)));
  }
});

test('auraTick : zombie derrière un mur → pas de coup (ligne de vue)', () => {
  const sb = sandbox({ entities: [mob('zombie', 2.5)], held: 'stone_sword', items: ['stone_sword'] });
  sb.bot.blockAt = (q) => (q.x === 1 ? { boundingBox: 'block' } : null);
  run(sb, 'auraTick()');
  assert.deepStrictEqual(sb.calls, []);
});

const fusingCreeper = (dx) => { const m = []; m[CR.SWELL_DIR_INDEX] = 1; return mob('creeper', dx, { metadata: m }); };

test('creeperTick : creeper qui gonfle à 5 blocs → fuite à 12 blocs et plus (opposé), pvp coupé, sprint + creeper_flee', () => {
  const sb = sandbox({ entities: [fusingCreeper(5)], pvpTarget: { id: 1 }, digging: true });
  run(sb, 'creeperTick()');
  assert.ok(sb.calls.includes('pvp_stop'), 'coupe le combat en cours');
  assert.ok(sb.calls.includes('stop_dig'), 'interrompt le minage');
  assert.ok(sb.calls.includes('sprint'));
  assert.ok(sb.calls.includes('goal:-8,0'), sb.calls.join('|'));
  const ev = sb.events.find((e) => e.type === 'creeper_flee');
  assert.ok(ev && ev.fusing === true && ev.dist === 5);
});

// Arène, 24/12 : flèche en l'air, bouclier levé ; la fuite le baissait comme une bouchée, il remontait un tick après, trop tard pour couvrir.
test('creeperTick : la fuite commence bouclier levé → ce n est pas une bouchée, la garde décide seule', () => {
  const flee = (up) => { const sb = sandbox({ entities: [fusingCreeper(5)], using: true }); sb._shieldRaised = up; run(sb, 'creeperTick()'); return sb.calls.includes('lache_bouchee'); };
  assert.deepStrictEqual([flee(true), flee(false)], [false, true]);
});

test('creeperTick : creeper CALME à 3 blocs (les 11 morts) → fuite franche à 12 blocs, plus de petit pas à 6', () => {
  const sb = sandbox({ entities: [mob('creeper', 3)] });
  run(sb, 'creeperTick()');
  assert.ok(sb.calls.includes('goal:-10,0'), sb.calls.join('|'));
  const ev = sb.events.find((e) => e.type === 'creeper_flee');
  assert.ok(ev && ev.fusing === false && ev.dist === 3);
  const sb2 = sandbox({ entities: [mob('creeper', 8)] });
  run(sb2, 'creeperTick()');
  assert.deepStrictEqual(sb2.calls, []);
  const ev2 = sb2.events.find((e) => e.type === 'creeper_ignored');
  assert.ok(ev2 && ev2.fusing === false && ev2.dist === 8);
});

test('creeperTick : pendant la fuite, le planner NE PEUT PLUS poser son but (explore_waypoint au même ms) ; relâché à 12 blocs, pas avant', () => {
  const cr = mob('creeper', 3);
  const sb = sandbox({ entities: [cr] });
  run(sb, 'creeperTick()');
  sb.bot.pathfinder.setGoal({ who: 'PLANNER' });   // explore.js:113, la même milliseconde
  sb.bot.pathfinder.setGoal(null);                 // un stopMotion
  assert.ok(!sb.calls.includes('goal:PLANNER') && !sb.calls.includes('goal:null'), sb.calls.join('|'));
  // le creeper suit : à +1 s on re-vise le point de fuite (toujours à travers le verrou)
  sb.clock.t += 1000; sb.bot.entity.position = { x: -2, y: 70, z: 0 }; cr.position = { x: 1, y: 70, z: 0 };
  run(sb, 'creeperTick()');
  assert.ok(sb.calls.includes('goal:-12,0'), sb.calls.join('|'));
  // à 10 blocs : le chantier attend encore ; à 12, calme : verrou relâché, le planner reprend la main
  sb.clock.t += 250; sb.bot.entity.position = { x: -9, y: 70, z: 0 };
  run(sb, 'creeperTick()');
  assert.ok(!sb.events.some((e) => e.type === 'creeper_flee_end'), 'jamais de reprise à moins de 12 blocs');
  sb.clock.t += 250; sb.bot.entity.position = { x: -11, y: 70, z: 0 };
  run(sb, 'creeperTick()');
  const end = sb.events.find((e) => e.type === 'creeper_flee_end');
  assert.ok(end && end.why === 'safe' && end.dropped === 2, JSON.stringify(end));
  sb.bot.pathfinder.setGoal({ who: 'PLANNER' });
  assert.ok(sb.calls.includes('goal:PLANNER'));
});

test('creeperTick : la mèche est réévaluée à CHAQUE tick (plus de verrou aveugle de 3 s) ; borne de 6 s', () => {
  const cr = mob('creeper', 4);
  const sb = sandbox({ entities: [cr] });
  run(sb, 'creeperTick()');
  sb.clock.t += 250; cr.metadata = []; cr.metadata[CR.SWELL_DIR_INDEX] = 1;
  sb.bot.entity.position = { x: -5, y: 70, z: 0 };   // 9 blocs, mais il GONFLE : on continue
  run(sb, 'creeperTick()');
  assert.ok(!sb.events.some((e) => e.type === 'creeper_flee_end'), 'gonfle encore à 9 : fuite continue');
  sb.clock.t += 6000;
  run(sb, 'creeperTick()');
  const end = sb.events.find((e) => e.type === 'creeper_flee_end');
  assert.ok(end && end.why === 'max', 'jamais de verrou > 6 s');
  sb.bot.pathfinder.setGoal({ who: 'PLANNER' });
  assert.ok(sb.calls.includes('goal:PLANNER'));
});

test('creeperTick : mort pendant la fuite (plus de creeper en vue) → verrou relâché au tick suivant', () => {
  const sb = sandbox({ entities: [mob('creeper', 3)] });
  run(sb, 'creeperTick()');
  sb.bot.entities = {};
  sb.clock.t += 250;
  run(sb, 'creeperTick()');
  assert.ok(sb.events.some((e) => e.type === 'creeper_flee_end' && e.why === 'safe'));
});

// Le puits d'un abri autour de (0,z=0) : `depth` blocs sous la surface (y 70), toit posé ou non.
const pit = (depth, roof) => (q) => {
  const inside = q.x === 0 && q.z === 0 && q.y >= 70 - depth;
  return (roof && q.x === 0 && q.z === 0 && q.y === 70) || (q.y < 70 && !inside) ? { name: 'dirt', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
};
const digging = (depth, roof, cr) => {
  const sb = sandbox({ entities: [cr], shelter: Promise.resolve() });
  sb.bot.blockAt = pit(depth, roof); sb.bot.entity.position = { x: 0.5, y: 70 - depth, z: 0.5 };
  run(sb, "_shelterTok = { cancelled: false }; lastShelterT = 5; creeperTick()");
  return [run(sb, '_shelterTok.cancelled'), run(sb, 'lastShelterT'), !!run(sb, '_creeperFlee')];
};
test('creeperTick : terré dans un abri fermé, ou au fond d un puits bientôt fermé → on ne sort pas du trou', () => {
  assert.deepStrictEqual(digging(3, true, fusingCreeper(4)), [false, 5, false]);
  assert.deepStrictEqual(digging(2, false, fusingCreeper(1.5)), [false, 5, false], 'le toit va plus vite que la sortie');
  const sb = sandbox({ entities: [fusingCreeper(4)], shelter: Promise.resolve() });
  run(sb, 'creeperTick()'); assert.deepStrictEqual(sb.calls, [], 'pas de jeton d abri : on n y touche pas');
});
// carteE2/NethBot1 3,49 et aprp1/NethBot2 9,84 : morts en creusant leur abri, la réponse au creeper était muette.
test('creeperTick : l abri est à peine commencé et le creeper arrive → l abri s arrête, on court ou on frappe', () => {
  assert.deepStrictEqual(digging(1, false, mob('creeper', 5)), [true, 0, true]);
  assert.deepStrictEqual(digging(0, false, fusingCreeper(6)), [true, 0, true]);
  assert.deepStrictEqual(digging(1, false, mob('creeper', 9)), [false, 5, false], 'encore loin : on finit de creuser');
});
test('creeperFirst : un abri attend la fin de la fuite avant de creuser, et jamais sans borne', async () => {
  const sb = sandbox(); let n = 0;
  sb.sleep = async () => { if (++n === 3) run(sb, '_creeperFlee = null'); };
  run(sb, '_creeperFlee = {}'); await run(sb, 'creeperFirst()'); assert.strictEqual(n, 3);
  sb.sleep = async () => { n++; }; n = 0; run(sb, '_creeperFlee = {}'); await run(sb, 'creeperFirst()'); assert.ok(n > 20 && n <= 80);
  for (const f of ['maybeNightShelter', 'hideFromThreat']) {
    const body = fnSrc(f); assert.ok(body.indexOf('creeperFirst()') > 0 && body.indexOf('creeperFirst()') < body.indexOf('if (_shelterInFlight)'), f);
  }
});

test('index.js : les ticks aura/creeper sont armés au NIVEAU MODULE (setInterval) et l assistance d équipe ne vise jamais un creeper', () => {
  assert.match(SRC, /^setInterval\(\(\) => \{ try \{ duelTick\(\); \} catch \(e\) \{ swallow\('tick:duel', e\); \} auraTick\(\); \}, DUEL_TICK_MS\);$/m);
  assert.match(SRC, /^setInterval\(\(\) => \{ creeperTick\(\); \}, AURA_TICK_MS\);$/m);
  assert.match(fnSrc('teamAssistTick'), /name !== 'creeper'/);
});

test('index.js : le verrou de but est posé dans onSpawn par-dessus goalTrace, une fois par process', () => {
  assert.match(SRC, /^let _goalHoldInstalled = false;/m);
  assert.match(SRC, /installGoalHold\(bot\.pathfinder, _creeperHold\)/);
  const iTrace = SRC.indexOf('installGoalTrace(bot.pathfinder');
  const iHold = SRC.indexOf('installGoalHold(bot.pathfinder');
  assert.ok(iTrace > 0 && iHold > iTrace, 'hold APRÈS trace (enveloppe extérieure)');
});

// 24/10 (eatSafe.js) : l'aura ré-équipait l'épée pendant la bouchée → consume() rendu SANS manger ; et
// `usingHeldItem` est remis à faux par n'importe quel entity_status. Le verrou de bouchée la retient.
test('auraTick : bouchée en cours (verrou) → ni equip ni coup, même si usingHeldItem est faux', async () => {
  const sb = sandbox({ entities: [mob('zombie', 2)], held: 'cooked_beef', items: ['cooked_beef', 'stone_sword'] });
  sb.bot._eatLockUntil = sb.clock.t + 2000;
  run(sb, 'auraTick()');
  await flush();
  assert.ok(!sb.calls.some((c) => c.startsWith('equip:')), JSON.stringify(sb.calls));
  sb.bot._eatLockUntil = 0;
  sb.clock.t += 700;
  run(sb, 'auraTick()');
  await flush();
  assert.deepStrictEqual(sb.calls.filter((c) => c.startsWith('equip:')), ['equip:stone_sword'], 'verrou levé : l aura reprend');
});

// 23/12, rdvp1/NethBot3 : 5 fuites en 2 min du même creeper calme pendant l'escalier de nuit.
test('creeperTick : bot nu, creeper calme à 7,5 blocs → fuite s il est en vue, ignoré derrière la roche ; à 4 blocs toujours fui', () => {
  const nu = (dx, wall) => { const sb = sandbox({ entities: [mob('creeper', dx)] }); sb._wornArmor = () => new Set(); if (wall) sb.bot.blockAt = (q) => (q.x === 2 ? { name: 'stone', boundingBox: 'block' } : null); run(sb, 'creeperTick()'); return sb.events[0].type; };
  assert.strictEqual(nu(7.5, false), 'creeper_flee');
  assert.strictEqual(nu(7.5, true), 'creeper_ignored');
  assert.strictEqual(nu(4, true), 'creeper_flee');
});

// ── 23/12 : ÉVASION PAR UN VRAI CHEMIN (creeperEscape.js) ──
const tunnel = (from, to) => (q) => ((q.z === 0 && q.x >= from && q.x <= to && (q.y === 70 || q.y === 71)) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' });
const flat = (q) => (q.y < 70 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
const move = (sb, ms = 50) => { sb.clock.t += ms; run(sb, 'creeperMoveTick()'); };
test('creeperTick : sans arme, galerie ouverte → en sprint dos au creeper dès le premier tick, sans passer par le pathfinder', () => {
  const sb = sandbox({ entities: [mob('creeper', 4.5, { position: { x: 4.5, y: 70, z: 0.5 } })] });
  sb.bot.blockAt = tunnel(-20, 20); sb.bot.entity.position = { x: 0.5, y: 70, z: 0.5 };
  run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee').mode, 'run');
  assert.deepStrictEqual([sb.keys.forward, sb.keys.sprint, sb.keys.back], [true, true, false]);
  assert.ok(Math.abs(sb.yaw - Math.PI / 2) < 0.2, 'regard vers -x : ' + sb.yaw);
  assert.deepStrictEqual(sb.calls.filter((c) => c.startsWith('goal:')), []);
  assert.ok(!sb.calls.includes('wall'));
});
test('creeperTick : la course cale (0 bloc en 1 s) → le pathfinder prend la suite, un seul but', () => {
  const sb = sandbox({ entities: [mob('creeper', 4.5, { position: { x: 4.5, y: 70, z: 0.5 } })] });
  sb.bot.blockAt = tunnel(-20, 20); sb.bot.entity.position = { x: 0.5, y: 70, z: 0.5 };
  for (let i = 0; i < 9; i++) { run(sb, 'creeperTick()'); sb.clock.t += 250; }
  assert.deepStrictEqual(sb.calls.filter((c) => c.startsWith('goal:')), ['goal:case -9,70,0']);
});
test('creeperMoveTick : coincé, il gonfle à 3 blocs, bouclier au bras → touches lâchées, une seule fois ; il a sauté → on reprend', () => {
  const setup = (shield) => {
    const sb = sandbox({ entities: [fusingCreeper(4.2)] });
    sb.bot.inventory.slots = []; if (shield) sb.bot.inventory.slots[45] = { name: 'shield' };
    sb.bot.blockAt = tunnel(-1, 20); run(sb, 'creeperTick()');
    for (let i = 1; i <= 15; i++) { move(sb); if (i % 5 === 0) run(sb, 'creeperTick()'); }
    return sb;
  };
  const sb = setup(true);
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'creeper_brace').map((e) => [e.dist, e.fuse_ms >= 500 && e.fuse_ms <= 600]), [[4.2, true]]);
  assert.ok(vm.runInContext('!!_creeperBlast', sb));
  assert.deepStrictEqual([sb.keys.forward, sb.keys.back, sb.keys.sprint], [false, false, false]);
  sb.bot.entities = {}; move(sb, 200);
  assert.ok(vm.runInContext('!_creeperBlast', sb), 'le souffle est passé');
  assert.ok(!setup(false).events.some((e) => e.type === 'creeper_brace'), 'sans bouclier, rien à lever');
});
test('creeperTick : seul et armé → épée sortie, un coup en sprint à 3 blocs de portée, puis à reculons ; mort → le travail reprend', async () => {
  const cr = mob('creeper', 5.5); cr.metadata = [];
  const sb = sandbox({ entities: [cr], held: 'cobblestone', items: ['cobblestone', 'stone_sword'] });
  sb.bot.blockAt = flat;
  run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee').mode, 'strike');
  sb.bot.pathfinder.setGoal({ who: 'fours' });
  await flush();
  assert.ok(sb.calls.includes('equip:stone_sword'));
  cr.position = { x: 4.5, y: 70, z: 0 }; move(sb, 700);
  assert.deepStrictEqual([sb.keys.forward, sb.keys.sprint], [true, true], 'il approche : on charge');
  assert.ok(!sb.calls.includes('attack:creeper'));
  cr.position = { x: 3.25, y: 70, z: 0 }; move(sb);
  assert.ok(sb.calls.includes('attack:creeper') && sb.keys.sprint, 'coup porté en sprint');
  move(sb);
  assert.deepStrictEqual([sb.keys.forward, sb.keys.back, sb.keys.sprint], [false, true, false], 'recharge : à reculons, sans sprint');
  assert.strictEqual(sb.calls.filter((c) => c === 'attack:creeper').length, 1);
  cr.metadata[9] = 0; sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee_end').why, 'killed');
  const st = sb.events.find((e) => e.type === 'creeper_strike');
  assert.deepStrictEqual([st.hits, st.killed, st.weapon], [1, 1, 'stone_sword']);
  assert.strictEqual(sb.calls.filter((c) => c.startsWith('goal:')).pop(), 'goal:fours');
  assert.deepStrictEqual([sb.keys.forward, sb.keys.back], [false, false]);
});
// 24/12, 114 combats : quatre coups d épée de pierre pour 20 PV ; quinze fois soufflé après le troisième. Trois coups avec la hache.
const axeFight = async ({ held, from, hp = 20, back = 6, items = ['stone_pickaxe', 'stone_sword', 'stone_axe'], bare = true, blows, blockAt = flat }) => {
  const cr = mob('creeper', from); cr.metadata = []; cr.metadata[9] = hp;
  const sb = sandbox({ entities: [cr], held, items });
  if (bare) sb._wornArmor = () => new Set();
  sb.bot.blockAt = blockAt;
  const at = (x, ms = 50) => { cr.position = { x, y: 70, z: 0 }; move(sb, ms); return flush(); };
  sb.bot.attack = (e) => { sb.calls.push('attack:' + e.name); cr.metadata[9] = Math.max(0, cr.metadata[9] - require('./creeperFight').blowOf(sb.bot.heldItem.name)); };
  run(sb, 'creeperTick()'); await flush();
  for (let i = 0; i < blows && cr.metadata[9] > 0; i++) {
    for (let t = 0; t < 1300; t += 50) await at(back);     // renvoyé là (ou resté là), le temps qu il revienne
    const n = sb.calls.length;
    for (let t = 0; t < 1300 && !sb.calls.slice(n).includes('attack:creeper'); t += 50) await at(3.25);
    if (sb.mid) sb.mid(sb);
  }
  sb.clock.t += 250; run(sb, 'creeperTick()'); await flush();
  return { sb, did: sb.calls.filter((c) => /^(equip|attack)/.test(c)).map((c) => c.replace(/(equip|attack):(stone_)?/, (m, k) => (k === 'equip' ? '>' : '!'))).join(' '), ev: sb.events.find((e) => e.type === 'creeper_strike') };
};
test('creeperTick : pioche en main, il arrive de 8 blocs → la hache, trois coups ; tué, l épée revient en main pour tout le reste', async () => {
  const { sb, did, ev } = await axeFight({ held: 'stone_pickaxe', from: 7.9, blows: 5 });
  assert.strictEqual(did, '>axe !creeper !creeper !creeper >sword');
  assert.deepStrictEqual([ev.hits, ev.killed, ev.weapon], [3, 1, 'stone_axe']);
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee_end').why, 'killed');
});
test('creeperTick : l épée déjà en main ouvre, puis la hache pendant qu il est renvoyé : trois coups, un seul échange', async () => {
  const { did, ev } = await axeFight({ held: 'stone_sword', from: 4.5, blows: 5 });
  assert.strictEqual(did, '!creeper >axe !creeper !creeper >sword');
  assert.deepStrictEqual([ev.hits, ev.killed, ev.weapon], [3, 1, 'stone_sword+stone_axe']);
});
test('creeperTick : il ne recule pas (roche derrière lui), ou il lui reste 5 PV → l épée finit, aucun échange', async () => {
  assert.strictEqual((await axeFight({ held: 'stone_sword', from: 4.5, back: 3.6, blows: 5 })).did, '!creeper !creeper !creeper !creeper');
  assert.strictEqual((await axeFight({ held: 'stone_sword', from: 7.9, hp: 5, blows: 2 })).did, '!creeper');
});
test('creeperTick : la roche juste derrière lui avant le premier coup → l épée tout de suite', async () => {
  const rock = (q) => (q.y < 70 || q.x >= 6 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  assert.strictEqual((await axeFight({ held: 'stone_pickaxe', from: 5.9, back: 3.6, blows: 5, blockAt: rock })).did, '>sword !creeper !creeper !creeper !creeper');
});
test('creeperTick : la hache du bûcheron reste dans sa main après le combat', async () => {
  assert.strictEqual((await axeFight({ held: 'stone_axe', from: 7.9, blows: 5 })).did, '!creeper !creeper !creeper');
});
/**
 * Le combat tick par tick, avec la place de sauter : le creeper vient à 2,7 blocs/s, s'arrête à 3 blocs pour gonfler, et un coup
 * le renvoie (3,5 blocs en sprint, 2 sinon). Le serveur : ×1,5 en retombant, sans sprint. → les coups portés, '*' = critique.
 */
const leapFight = async ({ held, from, hp = 20, items = ['stone_pickaxe', 'stone_sword', 'stone_axe'], ticks = 160, wall = Infinity, hazard = null, each = () => {} }) => {
  const cr = mob('creeper', from); cr.metadata = []; cr.metadata[9] = hp;
  const sb = sandbox({ entities: [cr], held, items });
  Object.assign(sb, { room: true, hazard, _wornArmor: () => new Set() });
  sb.bot.blockAt = (q) => (q.y < 70 || q.x >= wall ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const me = sb.bot.entity, keys = sb.bot.setControlState, blows = [];
  Object.assign(me, { onGround: true, velocity: { x: 0, y: -0.08, z: 0 } });
  let air = 0, jump = false, x = from, stun = 0, lit = 0;
  sb.bot.setControlState = (k, v) => { keys(k, v); if (k === 'jump' && v) jump = true; };
  sb.bot.attack = () => {
    const c = air >= 7 && !sb.keys.sprint, far = sb.keys.sprint ? 3.5 : 2;
    blows.push((c ? '*' : '') + sb.bot.heldItem.name.replace('stone_', '')); sb.at = sb.clock.t;
    cr.metadata[9] = Math.max(0, cr.metadata[9] - require('./creeperFight').blowOf(sb.bot.heldItem.name) * (c ? 1.5 : 1));
    x = Math.min(x + far, wall - 0.3); stun = 10;
  };
  run(sb, 'creeperTick()'); await flush();
  for (let i = 1; i <= ticks && cr.metadata[9] > 0; i++) {
    if (me.onGround && jump) air = 1; else if (air) air = air >= 12 ? 0 : air + 1;
    jump = false;
    me.onGround = !air; me.position = { x: 0, y: 70 + (RISE[air] || 0), z: 0 }; me.velocity.y = air ? RISE[air + 1] - RISE[air] || -0.4 : -0.08;
    if (stun) stun--; else if (x > 2.95) x -= 0.135;
    if (x <= 3) { lit = lit || sb.clock.t; cr.metadata[16] = 1; } else if (x > 7) { lit = 0; cr.metadata[16] = -1; }
    cr.position = { x, y: 70, z: 0 };
    const n = blows.length; move(sb); await flush();
    if (air > 1) assert.strictEqual(blows.length, n, 'en l air, le coup ne part qu avec notre position');
    run(sb, 'if (_creeperFlee && _creeperFlee.hop) creeperMoveTick(true)');
    if (i % 5 === 0) { run(sb, 'creeperTick()'); await flush(); }
    each(sb, { cr, air, lit });
  }
  sb.clock.t += 250; run(sb, 'creeperTick()'); await flush();
  return { sb, did: blows.join(' '), ev: sb.events.find((e) => e.type === 'creeper_strike'), left: cr.metadata[9] };
};
// Arène (24/12) : 9 au sol, 13,5 en retombant. Un coup en sprint, qui le renvoie, puis un critique qui le tue.
test('creeper, la place de sauter : la hache, un coup en sprint et un critique ; deux coups au lieu de trois', async () => {
  const { did, ev } = await leapFight({ held: 'stone_pickaxe', from: 7.9 });
  assert.strictEqual(did, 'axe *axe');
  assert.deepStrictEqual([ev.hits, ev.crits, ev.killed, ev.weapon], [2, 1, 1, 'stone_axe']);
});
test('creeper : l épée ouvre à 4,5 blocs, la hache finit en deux coups simples, sans saut pour rien', async () => {
  const jumps = []; const { did } = await leapFight({ held: 'stone_sword', from: 4.5, each: (sb, { air }) => { if (air === 1) jumps.push(sb.clock.t); } });
  assert.strictEqual(did, 'sword axe axe'); assert.deepStrictEqual(jumps, []);
});
test('creeper bloqué contre la roche : un critique à chaque recharge, trois coups d épée au lieu de quatre', async () => {
  let lit = 0; const { sb, did, ev } = await leapFight({ held: 'stone_sword', from: 3, wall: 3.3, each: (s, o) => { lit = lit || o.lit; } });
  assert.strictEqual(did, 'sword *sword *sword'); assert.strictEqual(ev.crits, 2);
  assert.ok(sb.at - lit <= 1350, `la mèche dure 1,5 s, le dernier coup tombe à ${sb.at - lit} ms`);
});
// Arène (24/12, pien0) : quatre soufflés sur douze. L'épée prête, on attendait le critique : premier coup à 2,8 blocs au lieu de 3,8, la mèche déjà allumée.
test('creeper qui vient, la roche dans le dos : l épée prête, le premier coup part au plus loin, sans saut', async () => {
  const at = []; const { did } = await leapFight({ held: 'stone_sword', from: 4.2, wall: 4.5, each: (sb, { cr }) => { if (sb.at && !at.length) at.push(sb.at, cr.position.x); } });
  assert.match(did, /^sword /); assert.ok(at[1] > 3, 'à ' + at[1] + ' blocs, mèche éteinte');
});
// Même scène : repoussé contre la marche, son élan prolongé le mettait hors de portée ; saut 0,25 s trop tard, soufflé avant le troisième coup.
test('creeperHop : bloqué, on juge sa place, pas son élan, et le saut tient dans la recharge ; renvoyé, on suit son élan', () => {
  const sb = sandbox({ held: 'stone_sword', items: ['stone_sword'] }); sb.room = true;
  Object.assign(sb.bot.entity, { position: { x: 0, y: 70, z: 0 }, onGround: true, velocity: { x: 0, y: -0.08, z: 0 } });
  const hop = (ms, o) => {
    sb.f = { foe: mob('creeper', 3, { position: { x: 3, y: 70, z: 0 } }), room: true, hp: 7, flung: false, track: { see: () => ({ x: 2, z: 0, age: 50 }) }, ...o };
    run(sb, `_auraLastHitAt = Date.now() - ${ms}`);
    return run(sb, `creeperHop(f, bot.entity.position, { held: 'stone_sword', ready: ${ms >= 625}, hit: ${ms >= 625}, fusing: false, fuseMs: 0, gap: 3 }, Date.now())`);
  };
  assert.deepStrictEqual([hop(50), hop(300), hop(700)], [null, 'jump', null]);
  assert.strictEqual(hop(300, { flung: true }), null, 'il s éloigne encore');
  assert.strictEqual(hop(300, { track: { see: () => ({ x: -2.7, z: 0, age: 50 }) } }), 'jump', 'il revient : le saut, pas l attente');
  assert.strictEqual(hop(50, { track: { see: () => ({ x: -2.7, z: 0, age: 50 }) } }), null, 'jamais « attendre » : arme prête, on charge');
});
test('creeper : mèche allumée et un coup prêt à portée → il part, pas de saut ; en l air, le plan ne le fait pas partir en courant', async () => {
  const cr = mob('creeper', 2.9, { position: { x: 3.4, y: 70, z: 0.5 } }); cr.metadata = []; cr.metadata[9] = 11; cr.metadata[16] = 1;
  const sb = sandbox({ entities: [cr], held: 'stone_axe', items: ['stone_axe'] });
  Object.assign(sb, { room: true, _wornArmor: () => new Set() }); sb.bot.blockAt = tunnel(-20, 20);
  Object.assign(sb.bot.entity, { position: { x: 0.5, y: 70, z: 0.5 }, onGround: true, velocity: { x: 0, y: -0.08, z: 0 } });
  run(sb, 'creeperTick()'); move(sb);
  assert.deepStrictEqual([sb.calls.filter((c) => c === 'attack:creeper').length, sb.keys.jump], [1, false]);
  run(sb, 'const f0 = _creeperFlee; f0.hop = Date.now(); f0.mode = "strike"; f0.fuseAt = Date.now() - 1000'); sb.clock.t += 100;
  run(sb, 'creeperTick()'); assert.strictEqual(run(sb, '_creeperFlee.mode'), 'strike');
  sb.clock.t += 500; run(sb, 'creeperTick()'); assert.strictEqual(run(sb, '_creeperFlee.mode'), 'run', 'mèche tardive et une issue : retombé, il part');
});
test('creeper : un vide ou de la lave au bout du saut → jamais de saut, trois coups', async () => {
  const { did } = await leapFight({ held: 'stone_pickaxe', from: 7.9, hazard: 'lava' });
  assert.strictEqual(did, 'axe axe axe');
});
// Arène (24/12), cul-de-sac : la hache sortie avec un zombie dans le dos, 1,25 s sans un coup, 13,6 PV perdus au lieu de 5.
test('creeperTick : un zombie au contact et pas d issue → l épée, pas la hache', async () => {
  const cul = (q) => (q.y < 70 || q.y > 72 || Math.floor(q.z) !== 0 || q.x < -3 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const drawn = async (...near) => {
    const cr = mob('creeper', 7.9); cr.metadata = []; cr.metadata[9] = 20;
    const sb = sandbox({ entities: [cr, ...near], held: 'stone_pickaxe', items: ['stone_pickaxe', 'stone_sword', 'stone_axe'] });
    sb._wornArmor = () => new Set(); sb.bot.blockAt = cul;
    run(sb, 'creeperTick()'); await flush();
    return [run(sb, '_creeperFlee.mode'), sb.calls.find((c) => c.startsWith('equip'))];
  };
  assert.deepStrictEqual(await drawn(), ['strike', 'equip:stone_axe']);
  assert.deepStrictEqual(await drawn(mob('zombie', -2)), ['strike', 'equip:stone_sword']);
});
test('auraTick : pendant le combat, un zombie au contact prend un coup de la hache en main ; l aura ne reprend pas l épée', async () => {
  const cr = mob('creeper', 7.9); cr.metadata = []; cr.metadata[9] = 20;
  const sb = sandbox({ entities: [cr], held: 'stone_pickaxe', items: ['stone_pickaxe', 'stone_sword', 'stone_axe'] });
  sb._wornArmor = () => new Set(); sb.bot.blockAt = flat;
  run(sb, 'creeperTick()'); await flush();
  sb.bot.entities[1] = mob('zombie', -2); sb.clock.t += 1300;
  run(sb, 'auraTick()'); await flush();
  assert.deepStrictEqual(sb.calls.filter((c) => /^(equip|attack)/.test(c)), ['equip:stone_axe', 'attack:zombie']);
});
// Arène (24/12) : chaque coup prêt partait sur le zombie ; le creeper gonflait 1,3 s à 2,8 blocs devant une arme vide (trois morts sur 18).
test('auraTick : le creeper à portée, ou l arme pas rechargée à mi-mèche → le coup est pour lui ; 1,5 s sans qu il vienne, le zombie prend le sien', () => {
  const hits = ({ gap, mode = 'strike', after = 0 }) => {
    const cr = mob('creeper', gap); cr.metadata = []; cr.metadata[9] = 20;
    const sb = sandbox({ entities: [cr, mob('zombie', -2)], held: 'stone_axe', items: ['stone_sword', 'stone_axe'] });
    sb.cr = cr; run(sb, `_creeperFlee = { foe: cr, mode: '${mode}' }`);
    for (let t = 0; t <= after; t += 250) { run(sb, 'auraTick()'); sb.clock.t += 250; }
    return sb.calls.filter((c) => c.startsWith('attack')).length;
  };
  assert.deepStrictEqual([hits({ gap: 4 }), hits({ gap: 5 }), hits({ gap: 4, mode: 'run' })], [0, 1, 1]);
  assert.deepStrictEqual([hits({ gap: 4, after: 1250 }), hits({ gap: 4, after: 1750 })], [0, 1]);
});
test('creeperTick : un squelette en vue à 8 blocs ou un zombie à 5 → pas de combat, on part ; un zombie à 8 (plus lent) n empêche pas de frapper', () => {
  for (const [name, dx, mode] of [['skeleton', -8, 'run'], ['zombie', -5, 'run'], ['zombie', -8, 'strike']]) {
    const sb = sandbox({ entities: [mob('creeper', 4), mob(name, dx)], held: 'stone_sword', items: ['stone_sword'] });
    sb.bot.blockAt = flat;
    run(sb, 'creeperTick()');
    assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee').mode, mode, name + ' ' + dx);
  }
});
// carteC13/NethBot1, 5,52 : planté 6 s face à lui sans un coup (autre hauteur, marches, coude).
const box = (cells) => (q) => (cells(q) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' });
const near = (sb, x, y, z = 0.5) => { sb.bot.entity.position = { x, y, z }; };
test('creeperTick : seul et armé, mais il est perché ou au fond d une fosse → on part, on ne le regarde pas', () => {
  for (const [y, x, cells] of [[73, 6.5, (q) => q.y >= (q.x >= 3 ? 73 : 70) && q.y < 78], [67, 5.9, (q) => q.y >= (q.x === 5 ? 67 : 70) && q.y < 78]]) {
    const sb = sandbox({ entities: [mob('creeper', 3.9, { position: { x, y, z: 0.5 } })], held: 'stone_sword', items: ['stone_sword'] });
    sb.bot.blockAt = box(cells); near(sb, 2.5, 70);
    sb.hasLineOfSight = () => true;
    run(sb, 'creeperTick()');
    assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee').mode, 'run', 'creeper en y ' + y);
  }
});
test('creeperTick : une seconde face à lui sans un coup possible → on change de geste, et on n y revient pas avant 4 s', () => {
  const sb = sandbox({ entities: [mob('creeper', 4.5, { position: { x: 4.5, y: 70, z: 0.5 } })], held: 'stone_sword', items: ['stone_sword'] });
  sb.bot.blockAt = flat; near(sb, 0.5, 70);
  run(sb, 'creeperTick()');
  const modes = [];
  for (let i = 0; i < 100; i++) { move(sb); if (i % 5 === 4) { run(sb, 'creeperTick()'); modes.push(run(sb, '_creeperFlee && _creeperFlee.mode')); } }
  const ev = sb.events.find((e) => e.type === 'creeper_switch');
  assert.deepStrictEqual([ev.to, ev.why, ev.dist], ['run', 'vain', 4]);
  assert.ok(modes.indexOf('run') <= 5, 'en une seconde et quart au plus : ' + modes.join(' '));
  assert.ok(!modes.slice(modes.indexOf('run'), modes.indexOf('run') + 15).includes('strike'), modes.join(' '));
  assert.ok(!sb.events.some((e) => e.type === 'creeper_flee_end' && e.why === 'standoff'));
});
test('creeperTick : on vient de renoncer, il arrive à portée de bras et rien où courir → on le frappe quand même', () => {
  const cr = mob('creeper', 4.5, { position: { x: 4.5, y: 70, z: 0.5 } });
  const sb = sandbox({ entities: [cr], held: 'stone_sword', items: ['stone_sword'] });
  sb.bot.blockAt = tunnel(-1, 20); near(sb, 0.5, 70);
  run(sb, 'creeperTick()');
  run(sb, '_creeperFlee.vain = { on: () => true, tick: () => false }');
  sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.notStrictEqual(run(sb, '_creeperFlee.mode'), 'strike', 'hors de portée : un autre geste');
  cr.position = { x: 3.3, y: 70, z: 0.5 }; sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.strictEqual(run(sb, '_creeperFlee.mode'), 'strike');
  move(sb, 700); move(sb); assert.ok(sb.calls.includes('attack:creeper'));
});
test('creeperMoveTick : il attend plus haut dans l escalier → on monte jusqu à lui, en sautant les marches, et on le frappe à portée', () => {
  const cr = mob('creeper', 4.5, { position: { x: 4.5, y: 74, z: 0.5 } });
  const sb = sandbox({ entities: [cr], held: 'stone_sword', items: ['stone_sword'] });
  sb.bot.blockAt = box((q) => q.z === 0 && q.x >= -1 && q.x <= 12 && q.y >= 70 + q.x && q.y <= 72 + q.x); near(sb, 0.7, 70);
  sb.hasLineOfSight = () => true;
  run(sb, 'creeperTick()');
  assert.strictEqual(run(sb, '_creeperFlee.mode'), 'strike');
  move(sb); assert.strictEqual(sb.keys.forward, false, 'il est loin : on l attend');
  for (let i = 0; i < 24; i++) { move(sb); if (i % 5 === 4) run(sb, 'creeperTick()'); }
  assert.deepStrictEqual([sb.keys.forward, sb.keys.jump, sb.keys.back], [true, true, false]);
  near(sb, 2.2, 72);
  run(sb, 'creeperTick()'); move(sb); move(sb);
  assert.ok(sb.calls.includes('attack:creeper'), 'portée : ' + sb.calls.join('|'));
});
// carteE3/NethBot3, 7,22-7,47 : `walled` à 2,7 blocs, main rendue, mort. Rendre la main près de lui, c'est y retourner.
test('creeperTick : caché derrière un coin d où il peut venir → la main n est rendue qu une fois loin, pas après 4 s', () => {
  const cr = mob('creeper', 5.5, { position: { x: 5.5, y: 70, z: 1.5 } });
  const sb = sandbox({ entities: [cr], held: 'stone_sword', items: ['stone_sword'] });
  let seen = true; sb.hasLineOfSight = () => seen;
  sb.bot.blockAt = box((q) => (q.y === 70 || q.y === 71) && ((q.z === 0 && q.x >= -30 && q.x <= 5) || (q.x === 5 && q.z >= 0 && q.z <= 6))); near(sb, 0.5, 70);
  run(sb, 'creeperTick()'); seen = false;
  for (let i = 0; i < 20; i++) { sb.clock.t += 250; run(sb, 'creeperTick()'); }
  assert.ok(!sb.events.some((e) => e.type === 'creeper_flee_end'), JSON.stringify(sb.events));
  assert.strictEqual(run(sb, '_creeperFlee.mode'), 'run');
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'creeper_leave').map((e) => [e.why, e.dist]), [['hidden', 5.1]]);
  near(sb, -3.5, 70); sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee_end').why, 'hidden');
  assert.strictEqual(JSON.stringify(run(sb, 'creeperZoneNow()')), '[{"x":5.5,"y":70,"z":1.5}]', 'le trajet suivant évite sa zone');
  sb.clock.t += 31000; assert.strictEqual(run(sb, 'creeperZoneNow()'), null);
});
test('creeperTick : enfermé dans sa fosse ou derrière la roche, il ne peut pas venir → la main est rendue, on ne tourne pas en rond', () => {
  const sb = sandbox({ entities: [mob('creeper', 4, { position: { x: 4.5, y: 67, z: 0.5 } })], held: 'stone_sword', items: ['stone_sword'] });
  sb.bot.blockAt = box((q) => q.z === 0 && ((q.y >= 70 && q.y <= 72 && q.x >= -1 && q.x <= 8) || (q.x === 4 && q.y >= 67 && q.y <= 72))); near(sb, 0.5, 70);
  let seen = true; sb.hasLineOfSight = () => seen;
  for (let i = 0; i < 18; i++) { run(sb, 'creeperTick()'); sb.clock.t += 250; seen = false; }
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee_end').why, 'hidden');
  assert.ok(!sb.events.some((e) => e.type === 'creeper_leave'));
});
test('index.js : la zone du creeper pèse sur les trois Movements (planner, collecte, combat)', () => {
  assert.match(SRC, /for \(const m of \[moves, bot\.collectBlock && bot\.collectBlock\.movements, bot\.pvp && bot\.pvp\.movements\]\) creeperEscape\.installFoeZone\(m, creeperZoneNow\);/);
});
// carteB12/NethBot3, 9,10-9,38 : cinq murs de suite, le creeper à 2,2-3,9 blocs, mort derrière le cinquième.
test('creeperTick : coincé, le creeper à moins de 5 blocs → jamais de mur : on le repousse avec ce qu on a', () => {
  for (const dx of [2.2, 2.9, 3.9, 4.9]) {
    const sb = sandbox({ entities: [mob('creeper', dx)], held: 'stone_pickaxe', items: ['stone_pickaxe', 'cobblestone'] });
    sb._wornArmor = () => new Set();
    sb.bot.blockAt = tunnel(-1, 20); sb.block = { name: 'cobblestone' };
    run(sb, 'creeperTick()');
    assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee').mode, 'strike');
    assert.ok(!sb.calls.includes('wall'), 'à ' + dx);
    if (dx < 3) { move(sb); assert.ok(sb.calls.includes('attack:creeper'), 'à ' + dx); }
  }
});
// carteE23/NethBot2 (2,41) : 8,7 PV, sans armure, au fond d'un boyau. Il a fait face, le souffle l'a tué.
test('creeperTick : coincé sous 14 PV, un souffle tue → il appelle le retour à la maison, et frappe en attendant ; en forme, ou s il peut courir, non', () => {
  const go = (hp, cave) => {
    const sb = sandbox({ entities: [mob('creeper', 3.9, { position: { x: 3.9, y: 70, z: 0.5 } })], held: 'stone_sword', items: ['stone_sword'] });
    sb._wornArmor = () => new Set(); sb.bot.health = hp; sb.bot.blockAt = cave; near(sb, 0.5, 70);
    for (let i = 0; i < 4; i++) { run(sb, 'creeperTick()'); sb.clock.t += 250; }
    return [run(sb, '_creeperFlee.mode'), sb.calls.filter((c) => c === 'maison').length, sb.events.filter((e) => e.type === 'cornered').map((e) => e.mob + ' ' + e.hp).join()];
  };
  assert.deepStrictEqual(go(8.7, tunnel(-1, 20)), ['strike', 1, 'creeper 8.7'], 'une demande, pas une par tick');
  assert.deepStrictEqual(go(20, tunnel(-1, 20)), ['strike', 0, '']);
  assert.deepStrictEqual(go(8.7, tunnel(-20, 20)), ['run', 0, '']);
});
test('creeperTick : coincé sans arme, le creeper à 6 blocs → un mur, compté s il masque tout ; reprise 4 s après, puis ignoré tant qu il est caché', async () => {
  const setup = (depth) => {
    const sb = sandbox({ entities: [mob('creeper', 6)] });
    sb._wornArmor = () => new Set();
    let wall = false; const cave = tunnel(-1, 20);
    sb.bot.blockAt = (q) => (wall && q.x === 1 && q.y < 70 + depth ? { name: 'cobblestone', boundingBox: 'block' } : cave(q));
    sb.block = { name: 'cobblestone' }; sb.onWall = () => { wall = true; sb.bot.pathfinder.setGoal({ who: 'iron_cave' }); };
    return sb;
  };
  const low = setup(1);
  run(low, 'creeperTick()'); await flush(); await flush();
  assert.strictEqual(low.events.find((e) => e.type === 'creeper_wall').ok, false, 'un seul bloc : il voit encore la tête');
  const sb = setup(2);
  run(sb, 'creeperTick()'); await flush(); await flush();
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_wall').ok, true);
  const { dist, open, n } = sb.events.find((e) => e.type === 'creeper_wall');   // pourquoi un mur rate (35 sur 51)
  assert.deepStrictEqual([dist, open, n], [6, false, 2]);
  sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.ok(!sb.events.some((e) => e.type === 'creeper_flee_end'), 'le chantier ne reprend pas tout de suite derrière le mur');
  sb.clock.t += 4000; run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_flee_end').why, 'walled');
  assert.strictEqual(sb.calls.filter((c) => c.startsWith('goal:')).pop(), 'goal:iron_cave');
  sb.bot.entities[0].position.x = 4; sb.clock.t += 250; run(sb, 'creeperTick()');
  assert.strictEqual(sb.events.filter((e) => e.type === 'creeper_flee_end').length + sb.calls.filter((c) => c === 'wall').length, 2, 'pas de seconde fuite');
});
// carteB13/NethBot3 17,25 : `creeper_ignored` à 11,9 dans son escalier, première réaction à 5,5, mort 2,4 s après.
test('creeperTick : au fond d un escalier, un creeper en vue à 9 blocs → on réagit tout de suite ; en plaine, ou s il ne peut pas venir, non', () => {
  const go = (blockAt) => {
    const sb = sandbox({ entities: [mob('creeper', 9, { position: { x: -5.5, y: 76, z: 0.5 } })], held: 'stone_sword', items: ['stone_sword'] });
    sb._wornArmor = () => new Set([1, 2, 3, 4]); sb.bot.blockAt = blockAt; near(sb, 0.5, 70);
    run(sb, 'creeperTick()');
    return [run(sb, '_creeperFlee && _creeperFlee.mode'), sb.events.some((e) => e.type === 'creeper_ignored')];
  };
  const stair = (q) => q.z === 0 && q.x <= 0 && q.x >= -12 && q.y >= 70 - q.x && q.y <= 72 - q.x;
  assert.deepStrictEqual(go(box(stair)), ['strike', false]);
  assert.deepStrictEqual(go(box((q) => stair(q) || (q.x === -3 && q.z === 0 && q.y >= 58 && q.y <= 75))), [null, true], 'un trou entre nous : il ne passe pas');
  assert.deepStrictEqual(go(box((q) => stair(q) || (q.z === 0 && q.x >= 0 && q.x <= 20 && q.y >= 70 && q.y <= 72))), [null, true], 'une galerie dans le dos : rien ne presse');
});
test('creeperTick : sans arme au fond d un escalier, le creeper en haut → le mur bouche les deux cases au-dessus de la marche', async () => {
  const sb = sandbox({ entities: [mob('creeper', 5, { position: { x: -3.5, y: 74, z: 0.5 } })] });
  sb._wornArmor = () => new Set(); sb.block = { name: 'cobblestone' };
  const put = new Set();
  sb.bot.blockAt = (q) => (put.has([q.x, q.y, q.z].join()) || !(q.z === 0 && q.x <= 0 && q.x >= -12 && q.y >= 70 - q.x && q.y <= 72 - q.x) ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  near(sb, 0.5, 70);
  sb.takeCover = async (b, c, o) => { sb.calls.push('wall'); sb.plan = o.plan; for (const p of o.plan) put.add([p.x, p.y, p.z].join()); return { ok: true, placed: 2 }; };
  run(sb, 'creeperTick()'); await flush(); await flush();
  assert.strictEqual(JSON.stringify(sb.plan), '[{"x":-1,"y":71,"z":0},{"x":-1,"y":72,"z":0}]');
  assert.strictEqual(sb.events.find((e) => e.type === 'creeper_wall').ok, true, 'et il masque tout');
});
test('creeperTick : jamais deux murs de suite contre le même creeper → le deuxième coup, on lui fait face', async () => {
  const cr = mob('creeper', 6);
  const sb = sandbox({ entities: [cr], held: 'stone_pickaxe', items: ['stone_pickaxe', 'cobblestone'] });
  sb._wornArmor = () => new Set(); sb.bot.blockAt = tunnel(-1, 20); sb.block = { name: 'cobblestone' };
  run(sb, 'creeperTick()'); await flush(); await flush();
  sb.clock.t += 6500; run(sb, 'creeperTick()');            // borne de 6 s : la fuite rend la main
  sb.clock.t += 250; run(sb, 'creeperTick()'); await flush();
  assert.strictEqual(sb.calls.filter((c) => c === 'wall').length, 1);
  assert.strictEqual(run(sb, '_creeperFlee.mode'), 'strike');
});
test('creeperTick : sans arme, le même creeper qui revient une troisième fois en une minute → on l attend la pioche en main', () => {
  const cr = mob('creeper', 4.5, { position: { x: 4.5, y: 70, z: 0.5 } });
  const sb = sandbox({ entities: [cr], held: 'cobblestone', items: ['cobblestone', 'stone_pickaxe'] });
  sb.bot.blockAt = flat; sb.bot.entity.position = { x: 0.5, y: 70, z: 0.5 };
  const modes = [];
  for (let i = 0; i < 3; i++) {
    cr.position.x = 4.5; run(sb, 'creeperTick()'); modes.push(run(sb, '_creeperFlee.mode'));
    cr.position.x = 14; sb.clock.t += 3000; run(sb, 'creeperTick()'); sb.clock.t += 3000;
  }
  assert.deepStrictEqual(modes, ['run', 'run', 'strike']);
  assert.strictEqual(run(sb, '_creeperFlee'), null);
});
test('creeperTick : la bouchée est lâchée avant de courir (en mangeant on marche au pas)', () => {
  const sb = sandbox({ entities: [mob('creeper', 4)], using: true });
  sb.bot.blockAt = tunnel(-20, 20); sb.bot._eatLockUntil = sb.clock.t + 1500;
  run(sb, 'creeperTick()');
  assert.ok(sb.calls.includes('lache_bouchee') && sb.bot._eatLockUntil === 0);
});
test('survie pendant un minage : la fuite du creeper tient les jambes et les mains → ni combat, ni repas par-dessus', async () => {
  const sb = sandbox(); const did = [];
  Object.assign(sb, { survivalTick: async () => { did.push('survie'); }, eat: async () => { did.push('repas'); }, fightGateDeps: () => ({}), skeletonFirstFlee: 1, tunnelAwareFlee: 1, ensureTorches: async () => {}, recordAnchor: () => [] });
  for (const f of ['branchSurvivalTick', 'descentSurvivalTick']) {
    run(sb, fnSrc(f)); run(sb, '_creeperFlee = {}');
    await run(sb, f + '()');
    assert.deepStrictEqual(did, [], f);
  }
  run(sb, '_creeperFlee = null'); await run(sb, 'descentSurvivalTick()');
  assert.deepStrictEqual(did, ['survie', 'repas']);
});
test('index.js : pendant une fuite de creeper, ni muret contre un tireur, ni mur de panique, ni sprint à reculons', () => {
  assert.match(SRC, /^setInterval\(\(\) => \{ creeperMoveTick\(\); \}, CREEPER_MOVE_TICK_MS\);$/m);
  for (const hook of ['onCover: (shooter) => {', 'onPanic: () => {', 'onDefensive: (threat) => {']) {
    const at = SRC.indexOf(hook);
    assert.match(SRC.slice(at, at + 700), /if \(_creeperFlee\) return;/, hook);
  }
  assert.match(SRC, /if \(_creeperFlee && _creeperFlee\.keys\) return;/);
});
