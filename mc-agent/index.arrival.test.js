'use strict';
// RENTRÉ BLESSÉ PAR /home (25/12) : le CÂBLAGE d'index.js, EXÉCUTÉ sur une horloge simulée. Ce sont les vraies fonctions, du chien de garde des
// PV jusqu'au trou (hideFromThreat) et au soin (recoverLowHp) ; seuls le téléport, les 3,4 s du trou (siteC13/NethBot3, 14,22) et la poche sont joués.
//
// Mesuré sur 18 parties : 120 fuites réussies, 19 frappées dans les 12 s, 4 morts. siteD18/NethBot1, 15,93 : 1,5 PV, la nuit, dix secondes debout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnRe = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(fnRe(name), `function ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);
/** Ce qui sort de `vm` n'a pas les mêmes prototypes : comparé en texte. */
const pareil = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);

const T0 = 1_700_000_000_000;
const NUIT = 18000;
const JOUR = 6000;
const VOYAGE = 1500;                  // du /home tapé au téléport
const VERDICT = 600;                  // le sol de l'arrivée est jugé (noteSafeArrival), puis le départ apprend qu'il est rentré

/** Une horloge : chaque réveil à son heure, les promesses entre deux. */
function horloge() {
  const file = [];
  let n = 0;
  const h = {
    t: T0,
    setTimeout: (f, ms) => { file.push({ at: h.t + (ms || 0), n: ++n, f }); return n; },
    sleep: (ms) => new Promise((r) => { h.setTimeout(r, ms); }),
    async avance(ms) {
      const fin = h.t + ms;
      for (;;) {
        await new Promise((r) => setImmediate(r));
        const x = file.filter((y) => y.at <= fin).sort((a, b) => a.at - b.at || a.n - b.n)[0];
        if (!x) break;
        file.splice(file.indexOf(x), 1);
        h.t = Math.max(h.t, x.at);
        x.f();
      }
      h.t = fin;
    },
  };
  return h;
}

/** Le bot devant sa maison. `mobs` : { id, name, at:[x,y,z], vu } autour de lui, qui est en (0, 64, 0). */
function maison({ hp = 2, heure = NUIT, mobs = [], poche = 3, warped = true } = {}) {
  const h = horloge();
  const planner = { cancelled: false };
  const sb = {
    h, planner, events: [], trous: [], repas: [], warps: 0, arrets: 0, sorties: 0, cellule: null, poche,
    get ferme() { return !!sb.cellule; },
    Math, Object, Number, Promise, Array, String, Date: { now: () => h.t }, setTimeout: h.setTimeout, sleep: h.sleep,
    bot: { health: hp, food: 12, time: { timeOfDay: heure }, entity: { position: { x: 0, y: 64, z: 0 } }, entities: {}, pvp: { target: null } },
    emit: (e) => sb.events.push(Object.assign({ t: h.t }, e)), swallow: (c, e) => { throw e; },
    // le chien de garde des PV : le verdict est joué, le départ est le vrai
    homewarp: require('./homewarp'), deathzones: require('./deathzones'), imminentState: () => ({ health: sb.bot.health, nearbyHostiles: 0 }),
    imminentVerdictNow: () => ({ verdict: 'escape', early: false, solo: false }), skeletonRushFinishing: () => false, skeletonRushYield: () => {},
    fleeDeathCamp: async () => {}, bookmarkDeathHere: () => true, noteNest: () => {}, NEST_MOBS: 3, _fledAt: null,
    safeWarpHome: async () => {
      sb.warps++;
      await h.sleep(VOYAGE);
      if (!warped) return { warped: false };
      sb.arriveA = h.t;
      sb.cellule = null;                               // sa case est restée là-bas
      sb.onTeleport();
      await h.sleep(VERDICT);
      return { warped: true };
    },
    noteSafeArrival: () => {}, _floatSettleUntil: 0, _tpCount: 0, _tpAt: 0,
    taskToken: planner, taskCtl: { active: 'autonomous' }, _curGoal: null, _nightPreempted: null, _lifeGen: 1, lifeStale: (g) => g != null && g !== sb._lifeGen, _bornAt: 0,
    stopMotion: () => { sb.arrets++; }, criticalGesture: () => !!sb._shelterInFlight,
    // le monde autour
    isNight: require('./skills/shelter').isNight, isInWater: () => false, nightUndergroundNow: () => false, cellSealedNow: () => sb.ferme, nightLockdownNow: () => false,
    _isFoe: () => true, isThreatHostile: () => true, canSeeEntityNow: (e) => e.vu, RANGED: new Set(['skeleton']), respawnDash: require('./respawnDash'),
    respawnFleePlan: require('./respawnFlee').respawnFleePlan, rescue: require('./rescue'), spawnDangerNow: () => null,
    nearbyHostiles: (b, r) => Object.values(b.entities).filter((e) => sb._distTo(e.position) <= r),
    // l'abri : le vrai hideFromThreat, un trou de 3,4 s
    _shelterInFlight: null, _shelterTok: null, _shelterStartedAt: 0, lastShelterT: 0, _stillBusy: false, _meleePillar: null, meleePillarPlanNow: () => ({ act: 'none' }),
    fuites: 0, fleeBeforeHide: async () => { sb.fuites++; return false; }, creeperFirst: async () => {}, dashJoin: async () => false,
    withTimeout: (p) => p, hostilesNearNow: () => [], dawnExitThreatsNow: () => [], exitAwayFromThreats: () => {}, _wornArmor: () => new Set(['a', 'b']),
    shelterUntilDawn: async (b, tok, deps) => {
      sb.trous.push(h.t);
      for (let i = 0; i < 17; i++) { await h.sleep(200); if (tok.cancelled) return { ok: false, reason: 'cancelled' }; }
      const c = sb.cellule = { tok };
      try {
        if (deps.inside) await deps.inside({ mode: 'pit', depth: 3, sealed: true, token: tok });
        else while (!tok.cancelled) await h.sleep(5000);   // l'attente de l'aube ne relit son jeton que toutes les cinq secondes (skills/shelter.js)
      } finally { if (sb.cellule === c) sb.cellule = null; }
      return { ok: true };
    },
    // le soin : le vrai recoverLowHp, une poche de porc cuit
    ...require('./lowhp'), nightSeal: async () => 0, foodRunTick: async () => { sb.sorties++; }, _lowHpFoodRunAt: 0, _lowHpRecoverBusy: false, _noRegenGoal: null, _noRegenAt: 0,
    lowHpSignals: () => ({ health: sb.bot.health, food: sb.bot.food, hasFood: sb.poche > 0, threatDist: null, foodRunTriedRecently: sb._lowHpFoodRunAt > 0, underground: false, cellSealed: sb.ferme, nightHold: false }),
    ...require('./eatSafe'), attackDamage: () => 1, _combatEatHeldEmitAt: -Infinity, eatLockActive: () => !!sb.mange,
    hungerNetTick: async (tag, o = {}) => {
      if (sb.mange || sb.bot.food >= 18 || !sb.poche || sb._combatEatHeld(tag, o)) return false;
      sb.mange = true;
      sb.repas.push({ ms: h.t - sb.arriveA, ferme: sb.ferme });
      await h.sleep(1600);
      sb.mange = false; sb.poche--; sb.bot.food = Math.min(20, sb.bot.food + 8);
      return true;
    },
    // qui d'autre tient le bot
    IS_MAPPER: false, _migrating: false, migrationOwnsBot: () => false, _rdvPending: null, giftHoldsStill: () => false, handBusy: () => null, goalHeld: () => false,
    isOrderOwner: require('./foodTrip').isOrderOwner, _waterLock: { holder: () => null }, _creeperHold: { owner: null, until: 0 }, _skelRushBusy: false, _escaping: false, panicInFlight: false, _creeperFlee: null, _craftHands: 0,
    _crowd: null, _lavaExit: null, _witchFlee: null, _gate: null, _respawnFlee: null, _respawnDash: null, _witchFightUntil: 0, _duelLock: { active: () => false }, _auraLastHitAt: 0,
    _wardenRun: null, _homeRest: { at: 0, life: 0 }, _arrival: null, _ff: { releasedAt: 0 }, nightHold: require('./hungerFirst').nightHold, foodDark: () => sb.isNight(sb.bot),
  };
  for (const m of mobs) sb.bot.entities[m.id] = { id: m.id, name: m.name || 'zombie', isValid: true, vu: m.vu !== false, position: { x: m.at[0], y: m.at[1], z: m.at[2] } };
  vm.createContext(sb);
  for (const n of ['_imminentBusy', '_imminentRescue', '_imminentSeq', '_imminentRetryAt', '_deathMark', '_markNextAt', '_dzAlertHp', '_dzones'])
    run(sb, `var ${n} = ` + grab(new RegExp(`^let ${n} = ([^;]*);`, 'm'), `let ${n} (niveau module)`).replace(/^let \w+ = /, ''));
  for (const c of ['IMMINENT_RETRY_MS', 'MARK_EVERY_MS', 'THREAT_HIDE_MAX_MS', 'HIDE_CLOSE_EXTRA_MS', 'HEAL_EXIT_WAIT_MS', 'LOWHP_PROCEED_PAUSE_MS', 'LOWHP_MAX_REFUSED'])
    run(sb, grab(new RegExp(`^const ${c} = [^\\n]*$`, 'm'), `const ${c}`));
  run(sb, 'globalThis.onTeleport = ' + grab(/onTeleport: \(\) => \{[^\n]*\},$/m, 'onTeleport').replace(/^onTeleport: /, '').replace(/,$/, ';'));
  for (const f of ['_distTo', 'foesInSight', 'dashThreatsNow', 'escapeMaster', 'duelBusy', 'duelActive', '_caveAlert', '_combatEatHeld', 'recoverLowHp', 'hideFromThreat', 'abortShelterOnDeath', 'lowHpNightHold', 'holdImminent', 'imminentTick', 'runSkillWithTelemetry']) run(sb, fnSrc(f));
  // Nouveau (25/12) : chargé s'il existe, pour qu'un essai rouge dise ce que fait le bot, pas quel nom manque.
  for (const c of ['ARRIVAL_HURT_HP', 'ARRIVAL_FOE_DIST', 'ARRIVAL_WINDOW_MS', 'ARRIVAL_HEAL_MS']) { const m = SRC.match(new RegExp(`^const ${c} = [^\\n]*$`, 'm')); if (m) run(sb, m[0]); }
  for (const f of ['justFled', 'fledHome', 'arrivalFoes', 'arrivalExposed', 'arrivalHoldsBite', 'arrivalYields', 'arrivalCare', 'arrivalShelter', 'arrivalHeal', 'arrivalAct', 'arrivalTrace', 'arrivalHolds']) { const m = SRC.match(fnRe(f)); if (m) run(sb, m[0]); }
  sb.vus = (type) => sb.events.filter((e) => e.type === type);
  sb.ms = (e) => e.t - sb.arriveA;                     // depuis le téléport
  /** Le réflexe de repas et la régénération tournent tout le temps ; `fuite` = le chien de garde vient de le renvoyer. */
  const vit = () => {
    if (sb.bot.health > 0 && sb.arriveA) {
      if (sb.bot.food >= 18 && sb.bot.health < 20) sb.bot.health += 0.5;
      sb.hungerNetTick('reflex').catch((e) => { sb.casse = e; });
    }
    h.setTimeout(vit, 500);
  };
  vit();
  sb.fuite = () => sb.imminentTick();
  sb.arrive = async (ms) => { sb.fuite(); await h.avance(VOYAGE + ms); if (sb.casse) throw sb.casse; };
  return sb;
}
const seule = (sb) => { const t = sb.vus('safe_arrival'); assert.strictEqual(t.length, 1, 'une trace par fuite réussie'); const { hp, night, foes, first, closed_ms } = t[0]; return { hp, night, foes, first, closed_ms }; };

// ═════════════════════ A. la main est rendue ═════════════════════
test('arrivée confirmée : duel et bouclier libres, la grotte ne retient plus personne, dans la seconde', async () => {
  const sb = maison({ hp: 5, heure: JOUR, mobs: [{ id: 3, at: [2, 64, 0] }] });
  sb.fuite();
  pareil([sb.duelBusy(), sb._caveAlert()], [true, 'imminent'], 'en route');
  await sb.h.avance(VOYAGE + 1000);
  pareil([sb.duelBusy(), sb._caveAlert()], [false, null]);
});

test('à la maison, douze secondes sans second /home, sans signet de mort posé chez lui et sans alerte contre sa propre maison', async () => {
  const sb = maison({ hp: 2, mobs: [{ id: 3, at: [2, 64, 0] }, { id: 4, at: [0, 64, 2] }] });
  await sb.arrive(700);
  const alertes = JSON.stringify(sb._dzones);
  for (let i = 0; i < 11; i++) { sb.bot.health = 2 - i / 10; sb.imminentTick(); await sb.h.avance(1000); }
  pareil([sb.warps, sb.vus('imminent_bookmark_death').length, JSON.stringify(sb._dzones) === alertes], [1, 0, true]);
  await sb.h.avance(1000);
  sb.imminentTick();
  assert.strictEqual(sb.warps, 2, 'toujours dehors et mourant : il peut repartir');
});

test('ce qui l enverrait ailleurs garde ses douze secondes ; duel, soins, planner et grotte sont libres', () => {
  for (const f of ['tryRegroup', 'trySquad', 'teamAssistTick', 'mateGateNow', 'grazeCutTick', 'foodTripState', 'sweepFoodDrop', 'lootAfterCombat', 'foodRunTick'])
    assert.match(fnSrc(f), /justFled\(\)/, f);
  for (const f of ['duelBusy', '_caveAlert', 'dyingCutTick', 'plannerOrphanState', 'maybeMoveCampedSafeHome'])
    assert.doesNotMatch(fnSrc(f), /justFled/, f);
});

// ═════════════════════ C. fermé d'abord ═════════════════════
test('2 PV, la nuit, personne en vue : fermé en moins de 5 s, il mange DEDANS, puis il ressort sans attendre l aube', async () => {
  const sb = maison({ hp: 2 });
  await sb.arrive(5000);
  assert.strictEqual(sb.ferme, true);
  await sb.h.avance(60000);
  pareil(sb.repas.map((r) => r.ferme), [true], 'pas une bouchée debout dehors');
  pareil([sb.trous.length, sb.fuites, sb.ferme, sb.bot.health >= 14], [1, 0, false, true]);
  assert.strictEqual(sb.lastShelterT, 0, 'un soin n arme pas le délai de l abri de nuit');
  const t = seule(sb);
  assert.ok(t.closed_ms > 0 && t.closed_ms < 5000, `fermé en ${t.closed_ms} ms`);
  pareil(t, { hp: 2, night: true, foes: 0, first: 'seal', closed_ms: t.closed_ms });
});

test('coupé en plein but : le skill s arrête, jamais le planner, qui attend dehors la fin du soin puis re-décide', async () => {
  const sb = maison({ hp: 2 });
  sb.taskToken = { cancelled: false, skillParent: sb.planner };
  sb._curGoal = { name: 'iron_cave', skill: 'caveIron' };
  const skill = sb.taskToken;
  const sort = async () => { while (!skill.cancelled) await sb.h.sleep(50); sb._curGoal = null; sb.taskToken = sb.planner; return sb.runSkillWithTelemetry({ name: 'logs', skill: 'gatherLog' }); };
  let rendu = null;
  sort().then((r) => { rendu = r; });
  await sb.arrive(5000);
  pareil([skill.cancelled, sb.planner.cancelled, sb._nightPreempted, sb.ferme, rendu], [true, false, 'iron_cave', true, null]);
  await sb.h.avance(60000);
  pareil(rendu, { held: 'arrival' });
  assert.strictEqual(sb._arrival, null);
});

test('de jour, personne : rien ne change, il mange sans se fermer ; un monstre connu à 20 blocs, même caché : il se ferme', async () => {
  const calme = maison({ hp: 5, heure: JOUR });
  await calme.arrive(20000);
  pareil([calme.trous.length, calme.repas.length > 0, calme.repas[0].ferme, calme._arrival], [0, true, false, null]);
  pareil(seule(calme), { hp: 5, night: false, foes: 0, first: 'eat', closed_ms: null });
  const rode = maison({ hp: 5, heure: JOUR, mobs: [{ id: 3, at: [20, 64, 0], vu: false }] });
  await rode.arrive(5000);
  pareil([rode.trous.length, rode.fuites, rode.ferme], [1, 0, true]);
  const loin = maison({ hp: 5, heure: JOUR, mobs: [{ id: 3, at: [30, 64, 0] }] });
  await loin.arrive(5000);
  assert.strictEqual(loin.trous.length, 0);
  const forme = maison({ hp: 12 });
  await forme.arrive(5000);
  assert.strictEqual(forme.trous.length, 0, '12 PV : il n est plus blessé');
});

test('un monstre au contact : pas de trou, il se bat ; parti, il se ferme', async () => {
  const sb = maison({ hp: 5, mobs: [{ id: 3, at: [3, 64, 0] }] });
  sb.fuite();
  await sb.h.avance(VOYAGE + 1000);
  sb.bot.pvp.target = sb.bot.entities[3];
  await sb.h.avance(3000);
  pareil([sb.trous.length, sb.duelBusy()], [0, false]);
  delete sb.bot.entities[3]; sb.bot.pvp.target = null;
  await sb.h.avance(5000);
  pareil([sb.trous.length, sb.ferme], [1, true]);
  assert.strictEqual(seule(sb).first, 'fight');
});

test('un autre conduit (charge sur un squelette, ordre d un joueur) : pas de trou sous ses pieds ; la charge finie, il se ferme ; un ordre le fait ressortir', async () => {
  const sb = maison({ hp: 5, poche: 0, mobs: [{ id: 3, name: 'skeleton', at: [18, 64, 0] }] });
  sb._skelRushBusy = true; sb.taskCtl.active = 'skeleton_rush';
  await sb.arrive(4000);
  assert.strictEqual(sb.trous.length, 0);
  sb._skelRushBusy = false;                              // le nom reste jusqu'à la relance du planner
  await sb.h.avance(4500);
  pareil([sb.trous.length, sb.ferme], [1, true]);
  sb.taskCtl.active = 'follow';
  await sb.h.avance(1500);
  assert.strictEqual(sb.ferme, false);
});

test('jamais décollé du monstre : au bout de 15 s la main revient au planner', async () => {
  const sb = maison({ hp: 5, mobs: [{ id: 3, at: [3, 64, 0] }] });
  await sb.arrive(17000);
  pareil([sb.trous.length, sb._arrival], [0, null]);
  assert.strictEqual(seule(sb).closed_ms, null);
});

test('un monstre vu à 7 blocs : il s éloigne avant de creuser ; à 12, non : le trou se ferme avant lui', async () => {
  const pres = maison({ hp: 5, mobs: [{ id: 3, at: [7, 64, 0] }] });
  await pres.arrive(5000);
  assert.strictEqual(pres.fuites, 1);
  const loin = maison({ hp: 5, mobs: [{ id: 3, at: [12, 64, 0] }] });
  await loin.arrive(5000);
  pareil([loin.fuites, loin.ferme], [0, true]);
});

test('un abri resté dans la grotte, en chantier ou fermé jusqu à l aube : celui de la maison commence sans l attendre, et l ancien ne lui défait rien', async () => {
  for (const depuis of [500, 8000]) {
    const sb = maison({ hp: 2, poche: 0 });
    sb.bot.food = 18;                                    // il ne fait que remonter : le soin dure
    sb.hideFromThreat('tick', null).catch((e) => { sb.casse = e; });
    await sb.h.avance(depuis);
    sb.bot._mcaShelterPending = { mode: 'pit' };
    await sb.arrive(5000);
    pareil([sb.trous.length, sb.ferme, sb.bot._mcaShelterPending], [2, true, null], `abri de ${depuis} ms`);
    await sb.h.avance(5000);                             // l'ancien a fini de dormir
    pareil([sb.ferme, sb._stillBusy, !!sb._shelterInFlight], [true, true, true], `abri de ${depuis} ms`);
  }
});

test('la nuit, 2 PV et rien à manger : il reste dans sa case, il ne ressort pas en creuser une autre ; l aube ou un donneur l en font sortir', async () => {
  const sb = maison({ hp: 2, poche: 0 });
  await sb.arrive(5000);
  await sb.h.avance(5 * 60000);
  pareil([sb.trous.length, sb.ferme], [1, true]);
  sb.bot.time.timeOfDay = JOUR;
  await sb.h.avance(2000);
  pareil([sb.ferme, sb._arrival], [false, null]);
  const aide = maison({ hp: 2, poche: 0 });
  await aide.arrive(20000);
  aide._rdvPending = { from: 'NethBot2' };
  await aide.h.avance(2000);
  assert.strictEqual(aide.ferme, false);
});

test('rentré de jour sans rien à manger : la sortie nourriture attend douze secondes, elle n est pas comptée faite sans partir', async () => {
  const sb = maison({ hp: 5, heure: JOUR, poche: 0 });
  await sb.arrive(1000);
  sb.recoverLowHp('logs').catch((e) => { sb.casse = e; });
  await sb.h.avance(9000);
  assert.strictEqual(sb.sorties, 0);
  await sb.h.avance(5000);
  assert.strictEqual(sb.sorties, 1);
});

test('un autre téléport ou la mort pendant le soin : il rend la main, et l arrivée suivante n est pas bloquée', async () => {
  const sb = maison({ hp: 2, poche: 0 });
  sb.bot.food = 18;                                     // il ne fait que remonter
  await sb.arrive(6000);
  const a = sb._arrival;
  assert.ok(a && a.here());
  sb._tpCount++;
  assert.strictEqual(a.here(), false);
  await sb.h.avance(3000);
  pareil([sb._arrival, sb.ferme], [null, false]);
  const mort = maison({ hp: 2 });
  await mort.arrive(2000);
  mort._lifeGen++;
  assert.strictEqual(mort.arrivalHoldsBite(), false, 'la vie suivante mange quand elle veut');
  await mort.h.avance(1000);
  assert.strictEqual(seule(mort).closed_ms, null);
});

test('un donneur l appelle et il tient debout (plus de 6 PV) : il y va ; à 2 PV il se ferme d abord', async () => {
  const va = maison({ hp: 9 });
  va._rdvPending = { from: 'NethBot2' };
  await va.arrive(5000);
  assert.strictEqual(va.trous.length, 0);
  const bas = maison({ hp: 2 });
  bas._rdvPending = { from: 'NethBot2' };
  await bas.arrive(5000);
  assert.strictEqual(bas.ferme, true);
});

// ═════════════════════ D. la trace ═════════════════════
test('fuite ratée : ni trace, ni trou, ni retenue', async () => {
  const sb = maison({ hp: 2, warped: false });
  await sb.arrive(5000);
  pareil([sb.vus('safe_arrival').length, sb.trous.length, sb._homeRest.at, sb._imminentBusy], [0, 0, 0, false]);
});

test('le câblage : la mort et le téléport sont vus au niveau module, le planner attend avant de choisir et avant de lancer', () => {
  for (const d of [/^let _homeRest = \{ at: 0, life: 0 \};/m, /^let _arrival = null;/m, /^let _tpAt = 0;/m]) assert.match(SRC, d);
  assert.strictEqual((fnSrc('runSkillWithTelemetry').match(/await arrivalHolds\(_gen\)/g) || []).length, 2);
  assert.match(fnSrc('foodFirstStep'), /await arrivalHolds\(gen\)/);
  assert.match(fnSrc('healHoldsBite'), /arrivalHoldsBite\(\)/);
});
