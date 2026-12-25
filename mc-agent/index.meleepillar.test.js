'use strict';
// CÂBLAGE (live 22/10, NethBot3 : 9 morts « slain by Zombie » en 2 min 27 s, en plein jour, au point de
// réapparition) — pilier anti-mêlée + point de réapparition campé. Le texte RÉEL de index.js exécuté dans
// un bac à sable vm strict (cf. index.deathcampflee.test.js) : un identifiant oublié lève ici.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const meleePillar = require('./meleePillar');
const respawnCamp = require('./respawnCamp');
const { SCAFFOLD } = require('./skills/pillarUp');
const goalHold = require('./goalHold');
const bed = require('./bed');
const { hasLineOfSight } = require('./threatgate');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `function ${name} introuvable au niveau module de index.js`);
  return m[0];
};
const constSrc = (name) => {
  const m = SRC.match(new RegExp(`^const ${name} = [^\\n]*$`, 'm'));
  assert.ok(m, `const ${name} introuvable`);
  return m[0];
};

function v3(x, y, z) {
  return { x, y, z, floored() { return v3(Math.floor(x), Math.floor(y), Math.floor(z)); }, offset(a, b, c) { return v3(x + a, y + b, z + c); } };
}

function sandbox(opts = {}) {
  const zombies = opts.zombies || [
    { name: 'zombie', position: v3(0.5, 64, 0) }, { name: 'zombie', position: v3(-1, 64, 1) },
    { name: 'zombie', position: v3(1.7, 64, 0) },
  ];
  const ents = {};
  zombies.forEach((z, i) => { ents[i] = z; });
  const blocks = {};   // "x,y,z" → name
  let clock = Date.now();   // horloge simulée : `sleep(ms)` l'avance (les délais de tenue se testent sans attendre)
  const FakeDate = { now: () => clock };
  const solid = (p, name) => ({ name, position: p, boundingBox: 'block' });
  const bot = {
    health: 20, food: 20, time: { timeOfDay: 5000 },
    entity: { position: v3(0.5, 64, 0.5) },
    entities: ents,
    inventory: { items: () => (opts.items || [{ name: 'dirt', count: 32 }]) },
    pathfinder: { setGoal() {} },
    blockAt(p) {
      const k = `${p.x},${p.y},${p.z}`;
      if (blocks[k]) return solid(p, blocks[k]);
      return opts.rock && opts.rock(p) ? solid(p, 'stone') : { name: 'air', position: p, boundingBox: 'empty' };
    },
    attacks: 0, touches: {}, setControlState(k, v) { this.touches[k] = v; },
  };
  const memo = { value: opts.memo || {} };
  const sb = vm.createContext({
    events: [], bot, memo,
    emit(e) { sb.events.push(e); },
    meleePillar, respawnCamp, SCAFFOLD,
    boldFightAdvised: () => !!opts.fightAdvised, canDealWith: () => 1, armorPoints: () => 0, attackDamage: () => 1,
    isNight: () => false, isInWater: () => false,
    bestToolFor: () => null, boundedEquip: async () => {},
    boundedDig: async (b, blk) => { sb.dug.push(blk.name); delete blocks[`${blk.position.x},${blk.position.y},${blk.position.z}`]; bot.entity.position = v3(bot.entity.position.x, bot.entity.position.y - 1, bot.entity.position.z); },
    dug: [],
    pillarUp: opts.pillarUp || (async (b, { height }) => {
      for (let i = 0; i < height; i++) {
        const f = b.entity.position.floored();
        blocks[`${f.x},${f.y},${f.z}`] = 'dirt';
        b.entity.position = v3(b.entity.position.x, b.entity.position.y + 1, b.entity.position.z);
      }
      sb.pillarCalls++;
      return { ok: true, placed: height };
    }),
    pillarCalls: 0,
    withTimeout: (p) => p,
    sleep: async (ms) => { clock += ms || 0; sb.ticks++; if (opts.onSleep) opts.onSleep(sb); if (opts.reel) await new Promise((r) => { setTimeout(r, 20); }); },
    ticks: 0,
    _tpCount: 0, _lifeGen: 1, lifeStale: (g) => g !== sb._lifeGen, setInterval, clearInterval, swallow: (c, e) => { throw e; },
    strikeInPlace: () => { bot.attacks++; sb._auraLastHitAt = clock; },
    hasLineOfSight, vec3Lib: v3,
    clock: () => clock,
    _auraLastHitAt: 0,
    holdGoal: goalHold.hold, holdSetGoal: goalHold.holdSetGoal, releaseGoalHold: goalHold.release,
    _creeperHold: goalHold.createHoldState(), _creeperFlee: opts.creeperFlee || null,
    _shelterInFlight: null, _shelterTok: null, _shelterStartedAt: 0, _stillBusy: false,
    _escapeOnSpawn: false,
    loadBaseState: () => memo.value,
    saveBaseState: (m) => { memo.value = JSON.parse(JSON.stringify(m)); return true; },   // REMPLACE (comme le vrai)
    bedOf: bed.bedOf, bedMemoCleared: bed.bedMemoCleared, bedRetryMemo: bed.bedRetryMemo,
    Math, Date: FakeDate, Object, Promise, String, Number,
  });
  const code = [
    'let _meleePillar = null;', 'let _meleePillarFailAt = 0;', 'let _respawnCampedLast = null;',
    constSrc('PILLAR_UP_MAX_MS'), constSrc('PILLAR_POLL_MS'), constSrc('PILLAR_HIT_EVERY_MS'),
    fnSrc('canSeeEntityNow'), /^function pillarFoe\(/m.test(SRC) ? fnSrc('pillarFoe') : '',
    fnSrc('meleePillarPlanNow'), fnSrc('pillarDescend'), fnSrc('meleePillarRun'), fnSrc('meleePillarTick'),
    fnSrc('noteRespawnLife'), fnSrc('noteRespawnDeath'),
    'globalThis.__get = () => ({ _meleePillar, _meleePillarFailAt });',
  ].join('\n');
  vm.runInContext("'use strict';\n" + code, sb);
  sb.blocks = blocks;
  return sb;
}

test('grappe de 3 zombies au contact, nu, 32 terre → pilier 3, frappe, la grappe part → redescend en cassant SES 3 blocs', async () => {
  const sb = sandbox({
    onSleep: (s) => { if (s.ticks >= 3) { for (const k of Object.keys(s.bot.entities)) delete s.bot.entities[k]; } },
  });
  const plan = sb.meleePillarPlanNow();
  assert.strictEqual(plan.act, 'pillar');
  const r = await sb.meleePillarRun('spawn', plan);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.placed, 3);
  assert.strictEqual(r.why, 'clear');
  const phases = sb.events.filter((e) => e.type === 'melee_pillar').map((e) => e.phase);
  assert.deepStrictEqual(phases, ['up', 'hold', 'down']);
  assert.ok(sb.bot.attacks >= 1, 'frappe vers le bas pendant l attente');
  assert.deepStrictEqual([...sb.dug], ['dirt', 'dirt', 'dirt'], 'redescend en cassant le pilier');
  assert.strictEqual(sb.bot.entity.position.y, 64);
  assert.strictEqual(sb._shelterInFlight, null, 'verrou d abri relâché');
  assert.strictEqual(sb._stillBusy, false);
  assert.strictEqual(sb.__get()._meleePillar, null);
  assert.ok(!goalHold.isHeld(sb._creeperHold, Date.now()) || sb._creeperHold.owner !== 'melee_pillar');
});

test('pendant le pilier, l abri est VERROUILLÉ (_shelterInFlight posé) et le but pathfinder étranger est ignoré', async () => {
  let seen = null;
  const sb = sandbox({
    onSleep: (s) => {
      if (!seen) {
        seen = { shelter: !!s._shelterInFlight, busy: s._stillBusy, held: goalHold.isHeld(s._creeperHold, Date.now()), owner: s._creeperHold.owner };
      }
      for (const k of Object.keys(s.bot.entities)) delete s.bot.entities[k];
    },
  });
  await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.deepStrictEqual(seen, { shelter: true, busy: true, held: true, owner: 'melee_pillar' });
});

test('mort sur le pilier (jeton annulé par abortShelterOnDeath) : pas de descente, verrous relâchés', async () => {
  const sb = sandbox({ onSleep: (s) => { if (s._shelterTok) s._shelterTok.cancelled = true; } });
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.strictEqual(r.why, 'cancelled');
  assert.strictEqual(sb.dug.length, 0);
  assert.strictEqual(sb._shelterInFlight, null);
});

test('pose ratée (1 seul étage) → failed + cooldown : le tick suivant ne relance pas', async () => {
  const sb = sandbox({ pillarUp: async () => ({ ok: true, placed: 1, reason: 'place_failed' }) });
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.strictEqual(r.ok, false);
  assert.ok(sb.events.some((e) => e.type === 'melee_pillar' && e.phase === 'failed' && e.reason === 'place_failed'));
  assert.ok(sb.__get()._meleePillarFailAt > 0);
  assert.strictEqual(sb.meleePillarPlanNow().reason, 'cooldown');
});

test('sans bloc en poche, armé pour gagner (boldFightAdvised), ou fuite creeper en cours : pas de pilier', () => {
  assert.strictEqual(sandbox({ creeperFlee: { startedAt: 1 } }).meleePillarPlanNow().reason, 'busy');
  const g = sandbox({}); g._gate = { stand: { x: 0, y: 64, z: 0 } };
  assert.strictEqual(g.meleePillarPlanNow().reason, 'busy', 'derrière son bloc, il ne grimpe pas');
  assert.strictEqual(sandbox({ items: [{ name: 'oak_log', count: 10 }] }).meleePillarPlanNow().reason, 'no_blocks');
  assert.strictEqual(sandbox({ fightAdvised: true }).meleePillarPlanNow().reason, 'fight_advised');
});

test('meleePillarTick : ne part pas pendant un abri déjà en cours (zombies sur le toit à ≤ 4 blocs)', async () => {
  // Les zombies partent au 3e tour : sinon l'attente en haut du pilier tourne à vide jusqu'à sa limite réelle (90 s).
  const sb = sandbox({ onSleep: (s) => { if (s.ticks >= 3) for (const k of Object.keys(s.bot.entities)) delete s.bot.entities[k]; } });
  sb._shelterInFlight = Promise.resolve();
  sb.meleePillarTick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(sb.pillarCalls, 0);
  sb._shelterInFlight = null;
  sb.meleePillarTick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(sb.pillarCalls, 1);
});

test('point de réapparition campé : 2 vies de quelques secondes au même point → respawn_camped, évasion armée, camp retenu', () => {
  const sb = sandbox();
  sb.noteRespawnLife({ x: 94.7, y: 64.75, z: -49.3 });
  assert.strictEqual(sb.noteRespawnDeath(), null, '1 mort : pas encore campé');
  sb.noteRespawnLife({ x: 94.7, y: 64.75, z: -49.3 });
  const camp = sb.noteRespawnDeath();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(camp)), { x: 95, z: -49, deaths: 2 });
  assert.strictEqual(sb._escapeOnSpawn, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.events.filter((e) => e.type === 'respawn_camped'))), [{ type: 'respawn_camped', x: 95, z: -49, deaths: 2 }]);
  assert.ok(respawnCamp.campedNear(sb.memo.value, { x: 100, z: -45 }, Date.now()), 'camp persisté dans le mémo');
  sb.noteRespawnLife({ x: 94, y: 64, z: -50 });
  sb.noteRespawnDeath();
  assert.strictEqual(sb.events.filter((e) => e.type === 'respawn_camped').length, 1, 'un event par camp, pas par mort');
});

test('le point campé EST le lit du bot → lit abandonné (mémo vidé + retry différé), le reste du mémo intact', () => {
  const sb = sandbox({ memo: { base: { x: 90, z: -50 }, bed: { x: 93, y: 64, z: -50, at: 1 } } });
  for (let i = 0; i < 2; i++) { sb.noteRespawnLife({ x: 94, y: 64, z: -49 }); sb.noteRespawnDeath(); }
  assert.strictEqual(bed.bedOf(sb.memo.value), null);
  assert.ok(bed.bedRetryActive(sb.memo.value, Date.now()));
  assert.deepStrictEqual(sb.memo.value.base, { x: 90, z: -50 });
  assert.ok(sb.events.some((e) => e.type === 'bed_abandoned' && e.why === 'respawn_camped'));
});

test('lit AILLEURS que le point campé : gardé', () => {
  const sb = sandbox({ memo: { bed: { x: 57, y: 67, z: -23, at: 1 } } });
  for (let i = 0; i < 2; i++) { sb.noteRespawnLife({ x: 94, y: 64, z: -49 }); sb.noteRespawnDeath(); }
  assert.ok(bed.bedOf(sb.memo.value));
});

// carteE28/NethBot1 (24/12) : trois zombies 3 blocs plus bas derrière la roche → quatre tours, 280 s perdues.
const Z = (x, y, z) => ({ name: 'zombie', position: v3(x, y, z), height: 1.95 });
const WALLED = () => [Z(3, 61, 0.5), Z(-2, 61, 0.5), Z(0.5, 61, 3)];
const ROCK = (p) => p.y < 64 && !(p.y >= 61 && (p.x === 3 || p.x === -2 || p.z === 3));

test('trois zombies à 4 blocs derrière la roche : pas de tour ; les mêmes en vue : tour', () => {
  const walled = sandbox({ zombies: WALLED(), rock: ROCK });
  assert.strictEqual(walled.meleePillarPlanNow().reason, 'few_mobs');
  assert.strictEqual(sandbox({ zombies: WALLED() }).meleePillarPlanNow().act, 'pillar');
});

test('un zombie à 1,5 bloc derrière un coin compte quand même', () => {
  const corner = (p) => p.x === 1 && p.y >= 64 && p.y <= 66;
  const r = sandbox({ zombies: [Z(2, 64, 0.5), Z(0.5, 64, -1)], rock: corner }).meleePillarPlanNow();
  assert.deepStrictEqual([r.act, r.mobs], ['pillar', 2]);
});

// En haut de la tour : mur opaque en x = 3, les zombies passent derrière (x = 4) puis reviennent (x = 2).
function hold(move) {
  const zombies = [Z(2, 64, 0.5), Z(2, 64, 1.5)];
  const sb = sandbox({
    zombies, rock: (p) => p.x === 3,
    onSleep: (s) => { s.t0 = s.t0 || s.clock() - 400; move(zombies, s.clock() - s.t0, s); },
  });
  return sb;
}
const place = (zs, x) => { for (const z of zs) z.position = v3(x, 64, z.position.z); };

test('tenue : zombies cachés 1 s puis revenus → il reste en haut', async () => {
  let seenAfter = false;
  const sb = hold((zs, t, s) => {
    place(zs, t > 800 && t <= 1800 ? 4 : 2);
    if (t > 4000) { seenAfter = true; if (s._shelterTok) s._shelterTok.cancelled = true; }
  });
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.deepStrictEqual([r.why, seenAfter], ['cancelled', true]);
});

test('tenue : cachés plus de 2 s → il redescend (clear)', async () => {
  const sb = hold((zs, t, s) => { if (t > 800) place(zs, 4); if (t > 8000 && s._shelterTok) s._shelterTok.cancelled = true; });
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.strictEqual(r.why, 'clear');
  assert.ok(sb.clock() - sb.t0 >= meleePillar.PILLAR_CLEAR_MS, 'pas avant 2 s sans personne');
});

test('tenue : des zombies en vue mais hors de portée → idle après 12 s, pas de remontée aussitôt', async () => {
  const sb = hold((zs, t, s) => { place(zs, -4.5); if (t > 30000 && s._shelterTok) s._shelterTok.cancelled = true; });
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.strictEqual(r.why, 'idle');
  assert.ok(sb.__get()._meleePillarFailAt > 0);
});

test('tenue : un zombie collé au pied de la tour (masqué par la tour elle-même) reste compté et frappé', async () => {
  const zs = [Z(1.3, 64, 0.5), Z(0.5, 64, 1.3)];
  const sb = sandbox({ zombies: zs, onSleep: (s) => { if (s.ticks >= 10 && s._shelterTok) s._shelterTok.cancelled = true; } });
  // les blocs posés par la tour sont opaques : la ligne de vue vers le pied est coupée
  const r = await sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  assert.strictEqual(r.why, 'cancelled');
  assert.ok(sb.bot.attacks >= 1);
});

// ─── TÉLÉPORTÉ OU MORT EN PLEIN PILIER (25/12) : sur 18 parties, onze piliers ont continué après le /home, de 0,3 à 14,9 s ; deux morts
// (siteD17/NethBot2 33,21 et siteD18/NethBot1 15,93). Minuteries réelles ici : la coupure se mesure en temps réel.
const avant = (p, ms) => Promise.race([p, new Promise((r) => { setTimeout(() => r('toujours là'), ms); })]);
const verrous = (sb) => ({ abri: sb._shelterInFlight, jeton: sb._shelterTok, pilier: sb.__get()._meleePillar, immobile: sb._stillBusy, but: sb._creeperHold.owner });
const RENDU = { abri: null, jeton: null, pilier: null, immobile: false, but: null };
const etapes = (sb) => sb.events.filter((e) => e.type === 'melee_pillar').map((e) => (e.phase === 'down' ? 'down:' + e.why : e.phase));
/** Un autre abri, commencé juste après : rien de l'ancien pilier ne doit y toucher. */
function nouvelAbri(sb) {
  const abri = new Promise(() => {}); const jeton = { cancelled: false };
  Object.assign(sb, { _shelterInFlight: abri, _shelterTok: jeton, _stillBusy: true });
  goalHold.hold(sb._creeperHold, sb.clock() + 8000, 'respawn_flee');
  return () => assert.deepStrictEqual([sb._shelterInFlight === abri, sb._shelterTok === jeton, jeton.cancelled, sb._stillBusy, sb._creeperHold.owner], [true, true, false, true, 'respawn_flee']);
}

test('téléporté pendant une pose qui n aboutit jamais : tout est rendu dans la demi-seconde, et qui attendait cet abri repart', async () => {
  const sb = sandbox({ pillarUp: () => new Promise(() => {}) });
  const p = sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  const rejoint = sb._shelterInFlight.then(() => 'libre');
  sb.bot.touches.jump = true;                                 // pillarUp tient le saut pendant la pose
  sb._tpCount++;
  const r = await avant(p, 500);
  assert.deepStrictEqual([r.ok, r.why], [false, 'teleported']);
  assert.deepStrictEqual(verrous(sb), RENDU);
  assert.strictEqual(await avant(rejoint, 50), 'libre');
  assert.strictEqual(sb.bot.touches.jump, false, 'il ne saute pas sur place à la maison');
  assert.strictEqual(sb.__get()._meleePillarFailAt, 0, 'pas une pose ratée : il est parti');
  assert.deepStrictEqual(etapes(sb), ['up', 'down:teleported']);
});

test('la vieille exécution qui finit après un nouvel abri ne lui défait rien', async () => {
  let finit = null;
  const sb = sandbox({ pillarUp: () => new Promise((r) => { finit = r; }) });
  const p = sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  sb._tpCount++;
  assert.notStrictEqual(await avant(p, 500), 'toujours là');
  const intact = nouvelAbri(sb);
  finit({ ok: false, placed: 0, reason: 'place_failed' });
  await new Promise((r) => setImmediate(r));
  intact();
  assert.strictEqual(sb.__get()._meleePillarFailAt, 0);
  assert.deepStrictEqual(etapes(sb), ['up', 'down:teleported'], 'une seule fin');
});

test('mort en plein pilier : la vie suivante a déjà son abri, l ancien pilier se retire sans y toucher', async () => {
  const sb = sandbox({ pillarUp: () => new Promise(() => {}) });
  const p = sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  sb.bot.touches.jump = true;
  sb._lifeGen++;
  const intact = nouvelAbri(sb);                              // abortShelterOnDeath a rendu les verrous, un autre les a repris
  const r = await avant(p, 500);
  assert.strictEqual(r.why, 'died');
  assert.strictEqual(sb.__get()._meleePillar, null);
  assert.strictEqual(sb.bot.touches.jump, false, 'la vie suivante ne commence pas en sautant');
  intact();
});

test('téléporté en haut de sa tour : ni descente ni bloc cassé, le sol de la maison n est pas sa tour', async () => {
  const sb = sandbox({ reel: true });
  const p = sb.meleePillarRun('tick', sb.meleePillarPlanNow());
  setTimeout(() => { sb._tpCount++; for (const k of Object.keys(sb.bot.entities)) delete sb.bot.entities[k]; }, 60);
  const r = await avant(p, 600);
  assert.deepStrictEqual([r.why, sb.dug.length], ['teleported', 0]);
  await new Promise((f) => { setTimeout(f, 60); });
  assert.deepStrictEqual([sb.dug.length, etapes(sb)], [0, ['up', 'hold', 'down:teleported']]);
  assert.deepStrictEqual(verrous(sb), RENDU);
});

test('hideFromThreat : le pilier coupé par une téléportation ne se finit pas en trou, l arrivée décide', () => {
  assert.match(fnSrc('hideFromThreat'), /if \(r\.why === 'teleported'\) return \{ ok: false, reason: 'teleported' \};/);
});

test('hideFromThreat essaie le pilier AVANT la fuite et le puits ; guardSpawn passe par hideFromThreat', () => {
  const hide = fnSrc('hideFromThreat');
  const iPillar = hide.indexOf('meleePillarRun(');
  const iFlee = hide.indexOf('fleeBeforeHide(');
  const iDig = hide.indexOf('shelterUntilDawn(');
  assert.ok(iPillar > 0 && iPillar < iFlee && iFlee < iDig);
  assert.ok(/await hideFromThreat\('spawn'/.test(fnSrc('guardSpawn')));
  assert.ok(/_meleePillar\) break/.test(fnSrc('fleeBeforeHide')), 'la fuite d avant-abri cède au pilier');
  assert.ok(/if \(_meleePillar\) return true;/.test(fnSrc('shelterHoldNow')), 'perché = tenir la case (réflexes)');
  assert.ok(/setInterval\(meleePillarTick, PILLAR_TICK_MS\)/.test(SRC), 'timer branché');
  assert.ok(/noteRespawnLife\(_lastRespawnPos\)/.test(SRC) && /\n  noteRespawnDeath\(\);/.test(SRC), 'vies branchées au spawn et à la mort');
  assert.ok(/bedFail\('camped_spot'\)/.test(fnSrc('ensureBedGoal')), 'pas de lit sur un camp');
});
