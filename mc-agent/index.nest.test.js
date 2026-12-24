'use strict';
// CÂBLAGE DES NIDS DE MONSTRES (23/12, carteC7/NethBot2 : quatre morts en 11 min dans le même nid, trois fois ramené là
// par son propre /home work). Les vraies fonctions d'index.js, avec les vrais deathspots et homewarp.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const homewarp = require('./homewarp');
const deathSpotsMod = require('./deathspots');
const { cardinalFromYaw } = require('./skills/descendDiagonal');
const { yawOf } = require('./caveIron');
const { wornIronCount } = require('./lumberjack');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const NEST_FNS = ['loadNests', 'nestBrave', 'nestAt', 'workHomePos', 'noteNest', 'dropWorkInNest', 'fledWork', 'workNest', 'shareNests', 'returnToWork'];

/** Un bot, son mémo de base, l'horloge simulée ; `disk` partagé = le même bot après un redémarrage. */
function world(o = {}) {
  const w = { events: [], t: o.t || 1_000_000, disk: o.disk || {}, beats: 0, worn: o.worn || [] };
  const sent = [];
  const bot = { username: o.name || 'NethBot2', health: 20, chat: (c) => sent.push(c), entity: { position: Object.assign({ x: 0, y: 64, z: 0 }, o.at || {}) } };
  class ClockDate extends Date { static now() { return w.t; } }
  const sb = {
    bot, homewarp, Date: ClockDate, Math, Object, Array, Number, JSON,
    HOME_WORK: 'work', NEST_MOBS: deathSpotsMod.NEST_MOBS,
    deathSpots: deathSpotsMod.createDeathSpots({ now: () => w.t }),
    emit: (e) => w.events.push(e), swallow: (c, e) => { throw e; },
    loadBaseState: () => w.disk.memo || null, saveBaseState: (st) => { w.disk.memo = JSON.parse(JSON.stringify(st)); return true; },
    nightUndergroundNow: () => bot.entity.position.y < 45,
    _wornArmor: () => new Set(w.worn), wornIronCount,
    _workSet: !!o.work, _forgetDeepWork: (why) => { w.forgot = why; }, _beatNow: () => { w.beats++; },
    awaitWarp: async () => { w.waited = true; return { warped: true }; },
  };
  vm.createContext(sb);
  vm.runInContext([letSrc('_nestsLoaded'), letSrc('_nestEvAt'), letSrc('_fledAt'), grab(/^const FLED_RADIUS = .*$/m, 'FLED_RADIUS'), ...NEST_FNS.map(fnSrc)].join('\n'), sb);
  bot._mcaWorkVeto = (op) => sb.workNest(op);
  if (o.work) bot._mcaWorkHome = o.work;
  w.go = (x, y, z) => { bot.entity.position = { x, y, z }; };
  w.of = (type) => w.events.filter((e) => e.type === type);
  return { w, sb, bot, sent };
}
const TRAVAIL = { x: 41, y: -19, z: 76 };

test('carteC7/NethBot2 rejoué : une seule mort près du chantier l abandonne, et rien ne le ramène dans le nid', async () => {
  const { w, sb, bot, sent } = world({ work: TRAVAIL, at: { x: 51, y: -3, z: 69 } });
  sb.noteNest(bot.entity.position, 'death', ['skeleton', 'zombie', 'creeper']);
  assert.strictEqual(sb._workSet, false);
  assert.strictEqual(w.forgot, 'nest');
  assert.deepStrictEqual(w.of('work_abandoned_death_spot').map((e) => e.why), ['nest']);
  assert.deepStrictEqual([w.of('nest_noted')[0].why, w.of('nest_noted')[0].mobs.length], ['death', 3]);
  // 25,106 : `work_bookmarked why:wood_trip` re-posé dans le nid
  w.go(45, -18, 76);
  assert.strictEqual(homewarp.bookmark(bot, 'work'), false);
  // 27,724 : `descend_via_home_work`
  w.go(60, 70, 60);
  sb._workSet = true;
  assert.strictEqual(homewarp.goHome(bot, 'work'), false);
  assert.strictEqual(await sb.returnToWork('x'), false);
  assert.strictEqual(w.waited, undefined, 'pas 12 s d attente pour un /home refusé');
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(w.of('home_refused_nest').length, 1);
});

test('un chantier à 60 blocs du nid reste ouvert ; ailleurs le bot peut en poser un neuf', () => {
  const { w, sb, bot, sent } = world({ work: { x: 120, y: 10, z: 76 }, at: { x: 51, y: -3, z: 69 } });
  sb.noteNest(bot.entity.position, 'death', ['skeleton']);
  assert.strictEqual(sb._workSet, true);
  assert.strictEqual(w.of('work_abandoned_death_spot').length, 0);
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work');
  w.go(200, 16, 200);
  assert.strictEqual(homewarp.bookmark(bot, 'work'), 'work');
  assert.deepStrictEqual(sent, ['/home work', '/sethome work']);
});

test('après un redémarrage : les nids reviennent du mémo, le chantier est jugé sur workDepth ; le reste du mémo est gardé', () => {
  const disk = { memo: { base: { x: 1 }, workDepth: Object.assign({ at: 1 }, TRAVAIL) } };
  const a = world({ disk, at: { x: 51, y: -3, z: 69 } });
  a.sb.noteNest(a.bot.entity.position, 'death', []);
  assert.deepStrictEqual(disk.memo.base, { x: 1 });
  assert.strictEqual(disk.memo.nests.length, 1);
  const b = world({ disk, t: 1_060_000, at: { x: 0, y: 70, z: 0 } });
  assert.ok(b.sb.nestAt(TRAVAIL));
  assert.strictEqual(homewarp.goHome(b.bot, 'work'), false);
});

test('30 min plus tard le nid est oublié : /home work redevient permis', () => {
  const { w, sb, bot } = world({ work: TRAVAIL, at: { x: 51, y: -3, z: 69 } });
  sb.noteNest(bot.entity.position, 'death', []);
  w.t += deathSpotsMod.NEST_TTL_MS + 1000;
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work');
});

test('partage : le nid d un équipier ferme MON chantier ; rien à dire quand on le connaît déjà', () => {
  const a = world({ name: 'NethBot3', at: { x: 39, y: -18, z: 79 } });
  a.sb.noteNest(a.bot.entity.position, 'death', ['skeleton', 'skeleton', 'zombie']);
  assert.strictEqual(a.w.beats, 1, 'publié tout de suite');
  const entry = JSON.parse(JSON.stringify({ name: 'NethBot3', x: 39, z: 79, role: 'worker', nests: a.sb.deathSpots.nests() }));
  const b = world({ work: TRAVAIL });
  b.sb.shareNests([{ name: 'NethBot2', nests: [{ x: 0, y: 64, z: 0, at: b.w.t }] }, { name: 'NethBot1' }, null, entry]);
  assert.strictEqual(b.sb._workSet, false);
  assert.strictEqual(b.sb.nestAt({ x: 0, y: 64, z: 0 }), null, 'mon propre battement ne m apprend rien');
  assert.deepStrictEqual(b.w.of('nest_shared').map((e) => [e.from, e.n]), [['NethBot3', 1]]);
  b.sb.shareNests([entry]);
  assert.strictEqual(b.w.of('nest_shared').length, 1);
  assert.strictEqual(b.w.disk.memo.nests.length, 1, 'gardé au redémarrage');
});

const FER3 = ['iron_helmet', 'iron_chestplate', 'iron_leggings'];
test('simple fuite : /home work refusé le temps qu elle dure, mais le chantier n est pas oublié ; en armure et en forme, on y retourne', () => {
  const { w, sb, bot, sent } = world({ work: TRAVAIL, at: { x: 41, y: -19, z: 80 } });
  sb.noteNest(bot.entity.position, 'crowd', ['zombie', 'zombie', 'spider']);
  assert.strictEqual(sb._workSet, true, 'il y reviendra');
  assert.strictEqual(w.forgot, undefined);
  w.go(60, 70, 60);
  assert.strictEqual(homewarp.goHome(bot, 'work'), false);
  w.worn = FER3; bot.health = 14;
  assert.strictEqual(homewarp.goHome(bot, 'work'), false, 'en armure mais blessé');
  bot.health = 18;
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work');
  w.worn = ['iron_helmet', 'leather_chestplate', 'iron_leggings'];
  bot.health = 17;   // à 18 PV et plus, deux pièces de fer suffisent
  assert.strictEqual(homewarp.goHome(bot, 'work'), false, 'du cuir n est pas une armure');
  w.t += deathSpotsMod.NEST_FLED_TTL_MS + 1000;
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work');
  assert.deepStrictEqual(sent, ['/home work', '/home work']);
});

test('nid de mort : l armure n y change rien (carteC2/NethBot1, 4 pièces et 20 PV, re-mort 30 s après)', () => {
  const { sb, bot } = world({ work: TRAVAIL, at: { x: 41, y: -19, z: 80 }, worn: FER3 });
  sb.noteNest(bot.entity.position, 'death', []);
  assert.strictEqual(sb._workSet, false);
  assert.strictEqual(homewarp.goHome(bot, 'work'), false);
});

// carteB41/NethBot2 : 20 PV, deux pièces, `/home work` refusé à cause de trois zombies notés 110 s plus tôt ; deux minutes à pied.
test('simple fuite : guéri (18 PV) et deux pièces de fer, on y retourne ; sinon non, et un nid de mort reste fermé', () => {
  const go = (health, worn, why = 'crowd') => {
    const { sb, bot } = world({ work: TRAVAIL, at: { x: 41, y: -19, z: 80 }, worn });
    sb.noteNest(bot.entity.position, why, ['zombie', 'zombie', 'zombie']);
    bot.health = health;
    return homewarp.goHome(bot, 'work');
  };
  const FER2 = FER3.slice(0, 2);
  assert.strictEqual(go(20, FER2), 'work');
  assert.strictEqual(go(18, FER2), 'work');
  assert.strictEqual(go(17, FER2), false);
  assert.strictEqual(go(20, FER3.slice(0, 1)), false);
  assert.strictEqual(go(20, FER2, 'death'), false);
});

test('four : pas de trajet par /home work tant que le chantier est dans un nid', () => {
  const { w, sb, bot } = world({ work: TRAVAIL, at: { x: 41, y: -19, z: 80 } });
  vm.runInContext(letSrc('_workPos') + '\n' + fnSrc('_workAt') + '\n_workPos = { x: 41, z: 76 };', sb);
  assert.ok(sb._workAt());
  sb.noteNest(bot.entity.position, 'crowd', ['zombie', 'zombie', 'spider']);
  assert.strictEqual(sb._workAt(), null);
  w.t += deathSpotsMod.NEST_FLED_TTL_MS + 1000;
  assert.ok(sb._workAt());
});

test('câblage : mort, fuites devant ≥ 3 monstres, crochets de homewarp, présence, grottes, crépuscule', () => {
  const death = grab(/^bot\.on\('death', \(\) => \{[\s\S]*?^\}\);$/m, "bot.on('death')");
  assert.ok(death.indexOf('noteDeathLoot(p)') < death.indexOf("noteNest(p, 'death'"), 'le butin juge le lieu AVANT ce nid-ci');
  assert.ok(death.indexOf("noteNest(p, 'death'") < death.lastIndexOf('process.exit(2)'));
  assert.match(SRC, /s\.nearbyHostiles >= NEST_MOBS\) noteNest\(/);
  assert.match(fnSrc('crowdTick'), /plan\.n >= NEST_MOBS\) noteNest\(/);
  assert.match(SRC, /bot\._mcaWorkVeto = \(op\) => workNest\(op\);/);
  assert.match(SRC, /nests: deathSpots\.nests\(\)/);
  assert.match(SRC, /shareNests\(presence\.list\(\)\)/);
  assert.strictEqual((fnSrc('ironCaveCtx').match(/isNest/g) || []).length >= 2, true);
  assert.match(fnSrc('_duskDeepStep'), /nestAt\(work\)/);
  assert.match(SRC, /if \(NO_GIVE && _workSet && !workNest\('go'\) && bot\.entity/, 'descente : pas 9 s d attente pour un /home refusé');
  assert.strictEqual((SRC.match(/warp && !workNest\('go'\)|'go_deep' && !workNest\('go'\)/g) || []).length, 2, 'chantier de diamant gardé');
});

// ── La descente ne repart pas vers le nid ───────────────────────────────────────────────────────────
function stairWorld({ nests = [], at = { x: 0, y: 64, z: 0 }, yaw = -Math.PI / 2, brave = false } = {}) {
  const ev = [];
  const ds = deathSpotsMod.createDeathSpots({ now: () => 1000 });
  for (const n of nests) ds.noteNest(Object.assign({ underground: true }, n));
  const bot = { entity: { position: at, yaw }, look: async (y) => { bot.entity.yaw = y; } };
  const sb = { bot, Math, Object, Number, deathSpots: ds, stairHeading: deathSpotsMod.stairHeading, stairInNests: deathSpotsMod.stairInNests,
    cardinalFromYaw, caveIronPick: { yawOf }, loadNests() {}, nestBrave: () => !!brave, emit: (e) => ev.push(e), swallow: (c, e) => { throw e; },
    _stairDepth: 0, moveOffAnchorsBeforeDescent: async () => true,
    _descendDiagonalRaw: async (b, o) => { sb.got = o; return { ok: true, dir: cardinalFromYaw(b.entity.yaw) }; } };
  vm.createContext(sb);
  vm.runInContext([fnSrc('turnFromNests'), fnSrc('saySteps'), fnSrc('descendDiagonal')].join('\n'), sb);
  return { sb, ev, bot };
}

test('descente : un nid sous l escalier → il part d un autre côté ; sinon son cap est gardé', async () => {
  const nid = { x: 40, y: 20, z: 0 };
  const a = stairWorld({ nests: [nid] });
  const r = await a.sb.descendDiagonal(a.bot, { targetY: 16 });
  assert.notDeepStrictEqual(r.dir, { dx: 1, dz: 0 });
  assert.strictEqual(a.ev[0].type, 'descend_nest_turn');
  assert.strictEqual(a.sb.got.capOk({ x: 10, y: 54, z: 0 }, { dx: 1, dz: 0 }), false);
  assert.strictEqual(a.sb.got.capOk({ x: 10, y: 54, z: 0 }, { dx: -1, dz: 0 }), true);
  const b = stairWorld({ nests: [] });
  assert.deepStrictEqual((await b.sb.descendDiagonal(b.bot, { targetY: 16 })).dir, { dx: 1, dz: 0 });
  assert.deepStrictEqual(b.ev, []);
});

test('descente : le nid d une simple fuite dévie un bot peu armé, pas un bot en armure', async () => {
  const nid = { x: 40, y: 20, z: 0, why: 'crowd' };
  const a = stairWorld({ nests: [nid] });
  assert.notDeepStrictEqual((await a.sb.descendDiagonal(a.bot, { targetY: 16 })).dir, { dx: 1, dz: 0 });
  const b = stairWorld({ nests: [nid], brave: true });
  assert.deepStrictEqual((await b.sb.descendDiagonal(b.bot, { targetY: 16 })).dir, { dx: 1, dz: 0 });
});

test('descente visée (escalier vers une grotte) : son cap n est pas touché ; un nid de surface ne compte pas', async () => {
  const a = stairWorld({ nests: [{ x: 40, y: 20, z: 0 }] });
  assert.deepStrictEqual((await a.sb.descendDiagonal(a.bot, { targetY: 16, aimed: true })).dir, { dx: 1, dz: 0 });
  assert.match(fnSrc('_caveStairTo'), /aimed: true/);
  const b = stairWorld({ nests: [{ x: 10, y: 60, z: 0, underground: false }] });
  assert.deepStrictEqual((await b.sb.descendDiagonal(b.bot, { targetY: 16 })).dir, { dx: 1, dz: 0 });
});

test('une grappe d où un équipier s est fait chasser : de côté pour moi aussi, une seule trace, gardée au mémo', () => {
  const { w, sb } = world();
  sb.caveIronPick = require('./caveIron'); sb._ironCaveCache = { at: 5, cave: {} };
  vm.runInContext(fnSrc('shareCaveCuts'), sb);
  const cut = { x: 39, y: 9, z: 79, at: w.t - 1000 };
  const mates = [{ name: 'NethBot2', cuts: [{ x: 0, y: 0, z: 0, at: w.t }] }, { name: 'NethBot1' }, null, { name: 'NethBot3', cuts: [cut] }];
  sb.shareCaveCuts(mates); sb.shareCaveCuts(mates);
  assert.deepStrictEqual(w.of('cave_cut_shared').map((e) => [e.from, e.n]), [['NethBot3', 1]]);
  assert.deepStrictEqual(w.disk.memo.caveFails.map((f) => [f.x, f.why, f.from]), [[39, 'interrupted', 'NethBot3']]);
  assert.strictEqual(sb._ironCaveCache.at, 0, 'la cible est rechoisie');
});

test('index.js : le battement de présence dit les grappes tenues et lit celles des autres', () => {
  assert.match(SRC, /shareCaveCuts\(presence\.list\(\)\);/);
  assert.match(SRC, /cuts: caveIronPick\.caveCuts\(loadCaveFails\(Date\.now\(\)\), Date\.now\(\)\)/);
});

// ── Fuir devant un ou deux archers ne fait pas un nid, mais on n'y retourne pas aussitôt ─────────────
const B26 = { x: 1, y: 32, z: -17 };
const fuite = (sb, w, at) => vm.runInContext(`_fledAt = ${JSON.stringify(Object.assign({}, at, { at: w.t }))};`, sb);

test('carteB26/NethBot3 rejoué : chassé par deux archers, revenu 0,4 s après à 6,8 PV : refusé une minute, et tant qu il est blessé', async () => {
  const { w, sb, bot, sent } = world({ work: B26 });
  fuite(sb, w, { x: -2, y: 34, z: -27 });
  w.go(72, 86, 2); bot.health = 6.8; w.t += 400;
  assert.strictEqual(homewarp.goHome(bot, 'work'), false);
  assert.strictEqual(await sb.returnToWork('x'), false);
  assert.strictEqual(w.waited, undefined);
  assert.deepStrictEqual(w.of('home_refused_nest').map((e) => e.why), ['fled']);
  assert.strictEqual(sb._workSet, true, 'le chantier n est pas oublié');
  w.worn = FER3; bot.health = 17.3; w.t += 24000;
  assert.strictEqual(homewarp.goHome(bot, 'work'), false, 'en armure et en forme, mais ils sont encore là (8,48)');
  w.t += 36000;
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work', 'une minute sans joueur : ils sont partis');
  bot.health = 9;
  assert.strictEqual(homewarp.goHome(bot, 'work'), false, 'blessé, il se soigne d abord');
  w.t += 4 * 60000;
  assert.strictEqual(homewarp.goHome(bot, 'work'), 'work', 'cinq minutes au plus');
  assert.deepStrictEqual(sent, ['/home work', '/home work']);
});

test('fuite loin du chantier : il reste ouvert ; près de lui, le four n est pas repris par /home work dans la minute', () => {
  const { w, sb } = world({ work: B26 });
  vm.runInContext(letSrc('_workPos') + '\n' + fnSrc('_workAt') + '\n_workPos = { x: 1, z: -17 };', sb);
  fuite(sb, w, { x: 40, y: 34, z: -27 });
  assert.strictEqual(sb.workNest('go'), null);
  assert.ok(sb._workAt());
  fuite(sb, w, { x: 4, y: 30, z: -20 });
  assert.strictEqual(sb._workAt(), null);
  w.t += 61000;
  assert.ok(sb._workAt());
});

test('câblage : tout repli d urgence hors de l eau et de la lave est retenu, qu il fasse un nid ou non', () => {
  assert.match(fnSrc('imminentTick'), /noteNest\(bot\.entity\.position, 'imminent', s\.nearbyHostiles\);\n\s+else if \(!s\.inWater && !s\.lavaNear\) \{ const f = bot\.entity\.position; _fledAt = \{ x: f\.x, y: f\.y, z: f\.z, at: now \}; \}/);
});
