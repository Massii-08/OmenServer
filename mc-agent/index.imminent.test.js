'use strict';
// ESSAIM 6-10 PV + GROTTE BLESSÉ (chrono 22/10 12:10-14:36) — le CÂBLAGE d'index.js, EXÉCUTÉ.
//
// La logique est testée dans homewarp.test.js (swarmEscapeEarly) et caveIron.test.js (caveHpOk). Ici on
// extrait le texte RÉEL des fonctions de glue et on l'exécute dans un bac à sable `vm` strict qui ne
// contient que ce que le module fournit au niveau module : un identifiant oublié ou un `let` déclaré
// dans onSpawn lève une ReferenceError ici, pas en prod (pièges #56/#61).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const homewarp = require('./homewarp');
const caveIronPick = require('./caveIron');
const { nearbyHostiles } = require('./survival');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const T0 = 1_700_000_000_000;

function glue({ health = 20, hostiles = 0, worn = 0, water = false, refusedAt, veto = false, food = 15, cave = { key: 'c1' }, shooter = false, loot = false, lone = {} } = {}) {
  const sb = {
    events: [], clock: { t: T0 }, vetoCalls: 0,
    _foodTripBusy: false, _huntCookBusy: 0, _deathDebtBusy: loot, _shooterThreatNow: () => shooter, _loneFoeSignals: () => lone,
    bot: { health, food, oxygenLevel: 20 },
    homewarp, caveIronPick,
    isInWater: () => water,
    lavaNearby: () => false,
    nearbyHostiles: () => Array.from({ length: hostiles }, () => ({ name: 'zombie' })),
    _wornArmor: () => new Set(Array.from({ length: worn }, (_, i) => `p${i}`)),
    _homeRefusedAt: refusedAt ? { safe: refusedAt } : {},
    ironCaveCtx: () => cave,
  };
  sb.emit = (e) => sb.events.push(e);
  sb.Date = { now: () => sb.clock.t };
  sb.safeHomeVeto = () => { sb.vetoCalls++; return veto ? { why: 'camped' } : null; };
  vm.createContext(sb);
  run(sb, grab(/^let _caveLowHpEmitAt = 0;$/m, 'let _caveLowHpEmitAt (niveau module)'));
  for (const f of ['imminentState', 'imminentVerdictNow', 'ironCaveForPlanner']) run(sb, fnSrc(f));
  run(sb, 'globalThis.api = { imminentState, imminentVerdictNow, ironCaveForPlanner };');
  return sb;
}

test('watchdog PV : 9 PV, 2 mobs, nu → départ anticipé (escape, early)', () => {
  const sb = glue({ health: 9, hostiles: 2, worn: 0 });
  const s = sb.api.imminentState();
  assert.strictEqual(s.armorPieces, 0);
  assert.strictEqual(s.nearbyHostiles, 2);
  assert.deepStrictEqual({ ...sb.api.imminentVerdictNow(s) }, { verdict: 'escape', early: true, solo: false });
});

test('watchdog PV : bande 6-10 dégradée (home campé / refusé) → null, jamais escape_no_warp (rester planté à 9 PV)', () => {
  const camped = glue({ health: 9, hostiles: 3, worn: 1, veto: true });
  assert.deepStrictEqual({ ...camped.api.imminentVerdictNow(camped.api.imminentState()) }, { verdict: null, early: true, solo: false });
  const refused = glue({ health: 9, hostiles: 3, worn: 1, refusedAt: T0 - 1000 });
  assert.deepStrictEqual({ ...refused.api.imminentVerdictNow(refused.api.imminentState()) }, { verdict: null, early: true, solo: false });
});

test('watchdog PV : ≤ 6 PV (escape, repère si campé, repère à un mob quand la maison est à côté)', () => {
  const a = glue({ health: 4, hostiles: 2, worn: 4 });
  assert.deepStrictEqual({ ...a.api.imminentVerdictNow(a.api.imminentState()) }, { verdict: 'escape', early: false, solo: false });
  const b = glue({ health: 4, hostiles: 2, veto: true });
  assert.strictEqual(b.api.imminentVerdictNow(b.api.imminentState()).verdict, 'bookmark', 'plus de maison : il se bat ou se replie, jamais planté');
  const c = glue({ health: 3, hostiles: 1 });
  assert.strictEqual(c.api.imminentVerdictNow(c.api.imminentState()).verdict, 'bookmark');
});

test('watchdog PV : fer complet ou un seul mob à 9 PV → rien (et le veto n\'est même pas lu)', () => {
  const full = glue({ health: 9, hostiles: 3, worn: 4 });
  assert.strictEqual(full.api.imminentVerdictNow(full.api.imminentState()).verdict, null);
  assert.strictEqual(full.vetoCalls, 0);
  const one = glue({ health: 9, hostiles: 1, worn: 0 });
  assert.strictEqual(one.api.imminentVerdictNow(one.api.imminentState()).verdict, null);
});

test('le watchdog d\'index.js passe bien par imminentState + imminentVerdictNow, et la bande essaim ne note pas de camp de mort', () => {
  assert.match(fnSrc('imminentTick'), /const s = imminentState\(\);\s*\n[\s\S]{0,300}const \{ verdict, early, solo \} = imminentVerdictNow\(s\);/);
  assert.match(SRC, /if \(!early && deathzones\.freshAlert\(\{ verdict, health: s\.health, lastHp: _dzAlertHp \}\)\) \{\s*\n\s*_dzAlertHp = s\.health;\s*\n\s*const pZ = bot\.entity && bot\.entity\.position;\s*\n\s*if \(pZ\) \{\s*\n\s*const dz = deathzones\.note\(/);
});

test('dans la lave ou en feu : la sortie de lave choisit entre l eau et la maison, sauf ennemi', () => {
  const v = (o) => { const g = glue(o); g.lavaNearby = () => true; g._lavaExit = { phase: 'burn' }; return g.api.imminentVerdictNow(g.api.imminentState()).verdict; };
  assert.strictEqual(v({ health: 5 }), 'bookmark');
  assert.strictEqual(v({ health: 5, veto: true }), 'bookmark');
  assert.strictEqual(v({ health: 5, hostiles: 2 }), 'escape');
  assert.strictEqual(v({ health: 5, shooter: true }), 'escape');
});

test('watchdog PV : un seul ennemi → départ ; /home indisponible → signet, jamais planté ; butin en cours → il décide', () => {
  const v = (o) => { const g = glue(o); return g.api.imminentVerdictNow(g.api.imminentState()); };
  assert.deepStrictEqual({ ...v({ health: 5, hostiles: 1, worn: 4, shooter: true }) }, { verdict: 'escape', early: false, solo: true });
  const lone = { homeDist: 33, foeDist: 1.4, struckMs: 50 };
  assert.deepStrictEqual({ ...v({ health: 2.5, hostiles: 1, lone }) }, { verdict: 'escape', early: false, solo: true });
  assert.strictEqual(v({ health: 2.5, hostiles: 1, lone, veto: true }).verdict, 'bookmark', 'home campé : il se bat ou fuit');
  assert.strictEqual(v({ health: 2.5, hostiles: 1, lone, refusedAt: T0 - 1000 }).verdict, 'bookmark');
  assert.strictEqual(v({ health: 2.5, hostiles: 1, lone, loot: true }).verdict, null, 'son butin garde la main');
  assert.strictEqual(v({ health: 2.5, hostiles: 3, lone }).solo, false, 'un essaim n est pas un seul ennemi');
  assert.strictEqual(v({ health: 8, worn: 2, shooter: true }).verdict, 'escape');
  assert.strictEqual(v({ health: 5, shooter: true, veto: true }).verdict, 'bookmark');
  assert.strictEqual(v({ health: 5, hostiles: 3, shooter: true, veto: true }).verdict, 'bookmark', 'essaim sans maison : pas six secondes planté');
  assert.strictEqual(v({ health: 5, water: true, veto: true }).verdict, 'escape_no_warp', 'dans l eau, la nage garde sa règle');
  assert.strictEqual(v({ health: 5, hostiles: 3, loot: true }).verdict, null);
  assert.strictEqual(v({ health: 5, water: true, loot: true }).verdict, 'escape', 'la noyade garde la main');
});

// ─── LE CHIEN DE GARDE EN ENTIER, SUR HORLOGE (24/12) ─────────────────────────────────────────────────────────────
// `tour()` = sa seconde ; `coup(id, pv)` = le paquet de dégâts, puis les PV, comme le serveur les envoie.
const V = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z); } });
function veille({ hp = 20, worn = 0, at = [50, 49, 27], home = [68, 66, -5], mobs = [], veto = false, warp = async () => ({ warped: true }), mure = false } = {}) {
  const timers = [];
  const mob = (m) => ({ id: m.id, name: m.name, kind: 'Hostile mobs', type: 'hostile', isValid: true, position: V(...m.at), vu: m.vu !== false });
  const sb = {
    events: [], clock: { t: T0 }, warps: [], stops: [], marks: 0, Math, Object, Number, Promise,
    bot: { health: hp, food: 15, oxygenLevel: 20, entity: { id: 1, position: V(...at) }, entities: {} },
    homewarp, nearbyHostiles, IS_MAPPER: false, RANGED: new Set(['skeleton', 'stray', 'bogged']), taskToken: { cancelled: false },
    deathzones: require('./deathzones'), NEST_MOBS: 3, noteNest: () => {}, _fledAt: null, fleeDeathCamp: async () => {}, escapeWater: async () => {},
    isInWater: () => false, lavaNearby: () => false, _wornArmor: () => new Set(Array.from({ length: worn }, (_, i) => `p${i}`)),
    _homeRefusedAt: {}, safeHomeVeto: () => (veto ? { why: 'camped' } : null), _safeHomePos: home && { x: home[0], y: home[1], z: home[2] },
    _foodTripBusy: false, _huntCookBusy: 0, _deathDebtBusy: false, _respawnDash: null, taskCtl: { active: null }, skeletonRushFinishing: () => false, skeletonRushYield: (by) => { sb.rendu = by; },
    canSeeEntityNow: (e) => e.vu, skeletonSees: (e) => e.vu, isThreatHostile: () => true, cellSealedNow: () => mure,
    bookmarkDeathHere: () => { sb.marks++; return true; }, swallow: (c, e) => { throw e; },
  };
  for (const m of mobs) sb.bot.entities[m.id] = mob(m);
  sb.emit = (e) => sb.events.push(e);
  sb.Date = { now: () => sb.clock.t };
  sb.setTimeout = (f, ms) => { timers.push({ at: sb.clock.t + ms, f }); return timers.length; };
  sb.stopMotion = (o) => { sb.stops.push(o || {}); };
  sb.safeWarpHome = (name, o) => { sb.warps.push({ t: sb.clock.t - T0, name, ...o }); return warp(sb); };
  vm.createContext(sb);
  for (const n of ['_imminentBusy', '_imminentRescue', '_imminentSeq', '_deathMark', '_markNextAt', '_dzAlertHp', '_dzones', '_struckBy', '_shooterSeen', '_imminentHp', '_imminentRetryAt', '_corneredAt'])
    run(sb, `var ${n} = ` + grab(new RegExp(`^let ${n} = ([^;]*);`, 'm'), `let ${n} (niveau module)`).replace(/^let \w+ = /, ''));
  for (const c of ['IMMINENT_RETRY_MS', 'MARK_EVERY_MS']) run(sb, grab(new RegExp(`^const ${c} = .*$`, 'm'), `const ${c}`));
  for (const f of ['_distTo', 'foesInSight', '_foeAgo', 'noteStruck', 'noteFoeDead', '_safeHomeDist', '_loneFoeSignals', '_shooterThreatNow', 'imminentState', 'imminentVerdictNow', 'holdImminent', 'imminentTick', 'imminentOnHurt']) run(sb, fnSrc(f));
  sb.tour = () => sb.imminentTick();
  sb.coup = (id, pv) => { sb.noteStruck(sb.bot.entities[id]); sb.bot.health = pv; sb.imminentOnHurt(); };
  sb.avance = (ms) => {
    const end = sb.clock.t + ms;
    for (;;) {
      const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1); sb.clock.t = due.at; due.f();
    }
    sb.clock.t = end;
  };
  sb.vus = (type) => sb.events.filter((e) => e.type === type);
  return sb;
}

test('rejeu carteE8/NethBot2 1,277 : la flèche le met à 6 PV, le tireur vient de passer derrière un bloc → il rentre à l instant, sans mur', () => {
  const sb = veille({ hp: 12, mobs: [{ id: 7, name: 'skeleton', at: [55, 50, 30], vu: false }, { id: 8, name: 'skeleton', at: [44, 49, 24], vu: false }] });
  sb.imminentOnHurt();
  sb.coup(7, 6);
  assert.deepStrictEqual(sb.warps, [{ t: 0, name: 'safe', ctx: 'imminent', tactic: 'none' }]);
  assert.strictEqual(sb.vus('imminent_bookmark_death').length, 0);
  assert.deepStrictEqual([sb.vus('imminent_escape')[0].solo, sb.vus('imminent_escape')[0].shooter], ['shooter', true]);
});

test('rejeu carteE6/NethBot1 1,614 : la pelle en fer du zombie, 12,3 → 2,5 PV dans l escalier → il rentre (mort 1,3 s plus tard)', () => {
  const sb = veille({ hp: 12.3, at: [74, 44, 30], home: [75, 66, 5], mobs: [{ id: 3, name: 'zombie', at: [74, 45, 31] }] });
  sb.tour();
  assert.strictEqual(sb.events.length, 0, 'à 12 PV rien');
  sb.coup(3, 2.5);
  assert.strictEqual(sb.warps.length, 1);
  assert.strictEqual(sb.vus('imminent_escape')[0].solo, 'hit');
});

test('rejeu carteE15/NethBot3 2,17 : nu, la maison vingt blocs au-dessus de sa grotte, une flèche le met à 7,5 PV → il rentre ; à plat, non', () => {
  const tir = (home) => {
    const sb = veille({ hp: 12, at: [66, 46, -8], home, mobs: [{ id: 5, name: 'skeleton', at: [66, 46, -1.6] }] });
    sb.coup(5, 7.5);
    return sb.warps.length;
  };
  assert.strictEqual(tir([69, 66, -4]), 1, 'aucun archer ne le suit à travers vingt blocs de roche');
  assert.strictEqual(tir([66, 48, -28]), 0, 'vingt blocs à plat : il l y suivrait');
  assert.strictEqual(tir([66, 56, -8]), 0, 'dix blocs de hauteur : trop près');
});

test('rejeu carteE13/NethBot3 4,18 : pendant sa charge sur le squelette le jeton du planner est annulé, les PV se gardent quand même', () => {
  const charge = (o = {}) => {
    const sb = veille({ hp: 14.1, worn: 1, at: [81, 58, 73], home: [70, 65, 6], mobs: [{ id: 7, name: 'skeleton', at: [77, 58, 73] }] });
    sb.taskToken.cancelled = true;
    sb.taskCtl.active = 'skeleton_rush';
    sb.skeletonRushFinishing = () => !!o.fini;
    return sb;
  };
  const a = charge();
  a.coup(7, 3.3);
  assert.deepStrictEqual([a.warps.length, a.rendu, a.vus('imminent_escape')[0].solo], [1, 'imminent', 'shooter'], 'la charge rend la main et il rentre');
  const b = charge({ fini: true });
  b.coup(7, 9.2);
  assert.strictEqual(b.events.length, 0, 'à 9 PV, un squelette presque mort se finit');
  b.coup(7, 3.3);
  assert.strictEqual(b.warps.length, 1, 'à 3 PV, non');
  const c = charge();
  c.taskCtl.active = null;
  c.coup(7, 3.3);
  assert.strictEqual(c.events.length, 0, 'bot arrêté : personne ne décide à sa place');
});

test('rejeu carteC2/NethBot1 20,72 : 2 pièces, un zombie à 3 blocs pendant la chasse, 7,8 → 3,6 PV → il rentre', () => {
  const sb = veille({ hp: 7.8, worn: 2, at: [128, 76, 173], home: [105, 64, 83], mobs: [{ id: 3, name: 'zombie', at: [128, 77, 176] }] });
  sb.tour();
  assert.strictEqual(sb.warps.length, 0);
  sb.coup(3, 3.6);
  assert.strictEqual(sb.warps.length, 1);
});

test('rejeu carteE7/NethBot1 6,14 : 11,6 PV, adossé, une pelle de fer, aucun passage à fermer → il rentre avant le premier coup', () => {
  const sb = veille({ hp: 11.6, at: [105, -1, -22], home: [69, 64, 6], mobs: [{ id: 3, name: 'zombie', at: [105, -1, -19] }] });
  sb.tour();
  assert.strictEqual(sb.warps.length, 0, 'tant qu il a une issue, il se bat');
  sb._corneredAt = sb.clock.t;                                // posé par le duel (crowdTick), qui appelle le chien de garde
  sb.tour();
  assert.deepStrictEqual(sb.warps, [{ t: 0, name: 'safe', ctx: 'imminent', tactic: 'none' }]);
  assert.strictEqual(sb.vus('imminent_escape')[0].solo, 'cornered');
  const pres = veille({ hp: 11.6, home: [60, 50, 27], mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }] });
  pres._corneredAt = pres.clock.t; pres.tour();
  assert.strictEqual(pres.warps.length, 0, 'la maison est à dix blocs : il l y suivrait');
  const vieux = veille({ hp: 11.6, mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }] });
  vieux._corneredAt = vieux.clock.t - 1500; vieux.tour();
  assert.strictEqual(vieux.warps.length, 0, 'c était tout à l heure');
});

test('un repère ne retient jamais une fuite, et rien de lui ne lève le verrou d une fuite partie après', () => {
  const sb = veille({ hp: 5, worn: 4, warp: () => new Promise(() => {}), mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }] });
  sb.tour();
  assert.strictEqual(sb.vus('imminent_bookmark_death').length, 1, 'armure complète : il se bat');
  assert.strictEqual(sb._imminentBusy, false, 'ni le duel, ni le repli, ni la fuite n attendent');
  assert.strictEqual(sb.stops.length, 0);
  sb.avance(1000);
  sb.bot.entities[4] = Object.assign({}, sb.bot.entities[3], { id: 4 });
  sb.tour();
  assert.strictEqual(sb.warps.length, 1, 'un deuxième monstre : départ, une seconde après le repère');
  sb.avance(6000);
  assert.strictEqual(sb._imminentBusy, true, 'le départ tient son verrou');
  sb.avance(6000);
  assert.strictEqual(sb._imminentBusy, false);
});

test('le repère garde son rythme : ni message ni /sethome death à chaque seconde', () => {
  const sb = veille({ hp: 5, home: null });
  for (let i = 0; i < 8; i++) { sb.tour(); sb.avance(1000); }
  assert.deepStrictEqual([sb.vus('imminent_bookmark_death').length, sb.marks], [1, 1]);
  const refuse = veille({ hp: 5, home: null });
  refuse.bookmarkDeathHere = () => { refuse.marks++; return false; };
  for (let i = 0; i < 8; i++) { refuse.tour(); refuse.avance(1000); }
  assert.strictEqual(refuse.marks, 2, 'refusé (lave, butin) : un essai toutes les 4 s au plus');
});

test('un départ qui échoue rend la main tout de suite ; la minuterie d un départ ne lève pas le verrou du suivant', async () => {
  const zombie = { id: 3, name: 'zombie', at: [51, 49, 27] };
  const sb = veille({ hp: 5, mobs: [zombie], warp: async () => ({ warped: false }) });
  sb.tour();
  assert.strictEqual(sb._imminentBusy, true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(sb._imminentBusy, false, 'pas parti : il se bat');
  sb.avance(8000);
  sb.safeWarpHome = () => new Promise(() => {});
  sb.tour();
  assert.strictEqual(sb._imminentBusy, true);
  sb.avance(4500);                                           // 12,5 s après le premier départ
  assert.strictEqual(sb._imminentBusy, true, 'la minuterie du premier est passée');
  sb.avance(8000);
  assert.strictEqual(sb._imminentBusy, false);
});

test('un départ refusé sur-le-champ ne recommence pas chaque seconde : il pose son repère et se bat', async () => {
  const sb = veille({ hp: 5, mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }], warp: async () => ({ warped: false, camped: true }) });
  for (let i = 0; i < 7; i++) { sb.tour(); await new Promise((r) => setImmediate(r)); sb.avance(1000); }
  assert.deepStrictEqual([sb.warps.length, sb.stops.length, sb.marks], [1, 1, 1]);
  assert.strictEqual(sb._imminentBusy, false);
});

test('rentré chez lui : la main est rendue dès l arrivée ; pas de second /home pendant 12 s, puis il peut repartir', async () => {
  const sb = veille({ hp: 2, mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }, { id: 4, name: 'zombie', at: [50, 49, 28] }] });
  const suite = () => new Promise((r) => setImmediate(r));
  sb.tour();
  assert.strictEqual(sb._imminentBusy, true, 'en route');
  await suite();
  assert.strictEqual(sb._imminentBusy, false, 'arrivé : il se bat, lève son bouclier ou se ferme (siteD18/NethBot1 15,93 : dix secondes debout, mort)');
  for (let i = 0; i < 11; i++) { sb.avance(1000); sb.tour(); await suite(); }
  assert.deepStrictEqual([sb.warps.length, sb._imminentBusy], [1, false], 'le même /home pour les mêmes monstres : non');
  sb.avance(1000); sb.tour();
  assert.strictEqual(sb.warps.length, 2, 'douze secondes plus tard, si');
});

test('rentré et fermé, il se soigne : deux zombies collés à sa case ne le renvoient pas au /home', () => {
  const chez = (arrivee) => {
    const sb = veille({ hp: 3, mure: true, mobs: [{ id: 3, name: 'zombie', at: [51, 49, 27] }, { id: 4, name: 'zombie', at: [50, 49, 28] }] });
    sb._arrival = arrivee;
    sb.tour();
    return sb.warps.length;
  };
  assert.deepStrictEqual([chez({ step: 'shut' }), chez({ step: 'dig' }), chez(null)], [0, 1, 1]);
});

test('un tireur vu il y a moins de 3 s compte encore ; mort, parti, ou lui muré : non', () => {
  const tireur = () => veille({ hp: 7, mobs: [{ id: 7, name: 'skeleton', at: [60, 49, 27] }] });
  const rejoue = (f, ms) => { const sb = tireur(); sb.bot.health = 9; sb.tour(); sb.bot.entities[7].vu = false; f(sb); sb.avance(ms); sb.bot.health = 7; sb.tour(); return sb.warps.length; };
  assert.strictEqual(rejoue(() => {}, 2000), 1);
  assert.strictEqual(rejoue(() => {}, 3100), 0);
  assert.strictEqual(rejoue((sb) => sb.noteFoeDead({ id: 7 }), 1000), 0);
  assert.strictEqual(rejoue((sb) => { delete sb.bot.entities[7]; }, 1000), 0);
  assert.strictEqual(rejoue((sb) => { sb.cellSealedNow = () => true; }, 1000), 0);
});

test('un seul monstre : tué, joueur, derrière la roche, muré → pas de départ', () => {
  const pres = { id: 3, name: 'zombie', at: [51, 49, 27] }, roche = { id: 3, name: 'zombie', at: [54, 49, 27], vu: false };
  const tue = veille({ hp: 8, mobs: [pres] });
  tue.noteStruck(tue.bot.entities[3]); tue.noteFoeDead({ id: 3 }); delete tue.bot.entities[3]; tue.bot.health = 4; tue.tour();
  assert.strictEqual(tue.warps.length, 0, 'il vient de le tuer');
  const ami = veille({ hp: 8 });
  ami.noteStruck({ id: 9, type: 'player' }); ami.bot.entities[9] = { id: 9, position: V(51, 49, 27), isValid: true, type: 'player', vu: true, name: 'player' };
  assert.strictEqual(ami._struckBy, null, 'le coup d épée d un équipier');
  const mur = veille({ hp: 5, mobs: [roche] });
  mur.tour();
  assert.strictEqual(mur.warps.length, 0, 'on ne voit pas à travers la roche');
  const mure = veille({ hp: 5, mobs: [pres], mure: true });
  mure.tour();
  assert.strictEqual(mure.warps.length, 0, 'muré, rien ne l atteint');
});

test('câblage : un tour par seconde, un autre à chaque coup reçu, et qui a frappé', () => {
  const spawn = fnSrc('onSpawn');
  assert.match(spawn, /imminentTick\(\);\s*\n\s*\} catch \(e\) \{ _imminentBusy = false; \}\s*\n\s*\}, 1000\);\s*\n\s*bot\.on\('health', imminentOnHurt\);/);
  assert.match(SRC, /^bot\.on\('entityHurt', [^\n]*noteStruck\(source\)/m);
  assert.match(SRC, /^bot\.on\('entityDead', [^\n]*noteFoeDead\(e\)/m);
});

// ─── LE MUR AVANT LE /HOME (24/12) : 48 départs devant un essaim, 21 morts avant même l'envoi ; 0 sur 64 sans mur ───
async function depart({ delai = 0, annule = 0, wet = false } = {}) {
  const fil = [];
  const sb = { bot: { inventory: { items: () => [{ name: 'cobblestone', count: 40 }] }, entity: { position: { x: 0, y: 12, z: 0, floored: () => ({ offset: () => ({}) }) } },
    blockAt: () => null, chat: (c) => fil.push(c), setControlState() {} }, Date, Math,
    HOME_SAFE: 'safe', SCAFFOLD: ['cobblestone'], _lifeGen: 1, lifeStale: () => false, taskToken: { cancelled: false }, safeHomeVeto: () => null, isInWater: () => wet,
    nearbyHostiles: () => [1, 2, 3], homewarp, stopMotion() {}, emit() {}, _tpWarmupAt: delai,
    awaitWarp: async () => (annule-- > 0 ? { warped: false, cancelled: true } : { warped: true }),
    secureSpot: async (b, t) => { fil.push('mur:' + t); }, withTimeout: async (p) => p,
    isSilentSafeFailure: () => false, _safeNoopStreak: 0, _waterLock: { holder: () => null }, noteSafeArrival: async () => {}, dashWatchOpen() {} };
  vm.createContext(sb);
  run(sb, fnSrc('safeWarpHome'));
  const r = await sb.safeWarpHome('safe', { ctx: 'imminent' });
  assert.strictEqual(r.warped, true);
  return fil;
}

test('trois monstres collés, serveur sans délai : /home d abord, pas six secondes de mur (carteE6/NethBot2 5,07)', async () => {
  assert.deepStrictEqual(await depart(), ['/home safe']);
  assert.deepStrictEqual(await depart({ delai: T0 }), ['mur:seal', '/home safe'], 'serveur à délai : le mur tient l attente');
  assert.deepStrictEqual(await depart({ annule: 1 }), ['/home safe', 'mur:seal', '/home safe'], 'annulé sous les coups : mur, puis second essai');
  assert.deepStrictEqual(await depart({ wet: true }), ['mur:float', '/home safe'], 'dans l eau il flotte');
});

test('le délai du serveur s apprend de ses annonces et de ses annulations', () => {
  assert.match(SRC, /^let _tpWarmupAt = 0;/m);
  assert.match(SRC, /if \(homewarp\.isTpWarmup\(msg\) \|\| homewarp\.isTpCancelled\(msg\)\) _tpWarmupAt = Date\.now\(\);/);
});

test('planner : grotte sautée sous 12 PV (event throttlé 1 / min), visée au-dessus', () => {
  const sb = glue({ health: 5, food: 14 });
  assert.strictEqual(sb.api.ironCaveForPlanner(), null);
  assert.strictEqual(sb.api.ironCaveForPlanner(), null);
  assert.strictEqual(sb.events.filter((e) => e.type === 'cave_skipped_low_hp').length, 1);
  assert.deepStrictEqual({ ...sb.events[0] }, { type: 'cave_skipped_low_hp', hp: 5, food: 14 });
  sb.clock.t += 61000;
  sb.api.ironCaveForPlanner();
  assert.strictEqual(sb.events.filter((e) => e.type === 'cave_skipped_low_hp').length, 2);
  sb.bot.health = 12;
  assert.deepStrictEqual({ ...sb.api.ironCaveForPlanner() }, { key: 'c1' });
});

test('planner : le donneur en fer complet va à la grotte dès 8 PV (carteC7 NethBot3 33.5 : 9,6 PV, 5,8 min de galerie à côté du fer)', () => {
  assert.deepStrictEqual({ ...glue({ health: 9.6, worn: 4 }).api.ironCaveForPlanner() }, { key: 'c1' });
  assert.strictEqual(glue({ health: 9.6, worn: 3 }).api.ironCaveForPlanner(), null);
  assert.strictEqual(glue({ health: 6.6, worn: 4 }).api.ironCaveForPlanner(), null);
});

test('le ctx du planner lit ironCaveForPlanner (pas ironCaveCtx en direct)', () => {
  assert.match(SRC, /^\s*ironCave: ironCaveForPlanner\(\),$/m);
});
