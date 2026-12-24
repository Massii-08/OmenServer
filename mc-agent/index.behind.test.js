'use strict';
// FERMER DERRIÈRE SOI (24/12, carteE6/NethBot1 1,31 → 1,64) : le vrai texte de index.js, les vrais escalier, tunnel et galerie,
// dans la vraie physique du jeu (bench/monde.js). Le juge est un zombie : peut-il encore rejoindre le bot par derrière ?
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { world, miner, waitTicks, EAST } = require('./bench/monde');
const { bodyIn } = require('./skills/placeBlockNear');
const shelter = require('./skills/shelter');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re) => { const m = SRC.match(re); return m ? m[0] : null; };
const must = (t, n) => { assert.ok(t, `${n} introuvable dans index.js`); return t; };
const fnSrc = (n) => must(grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')), n);
const lineSrc = (n) => must(grab(new RegExp(`^(?:const|let) ${n} = [^\\n]*;`, 'm')), n).replace(/^(const|let) /, 'var ');

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** Un marcheur haut de deux blocs, qui saute un bloc et tombe sans compter : arrive-t-il à portée de `to` ? */
function rejoint(w, from, to) {
  const libre = (x, y, z) => { const b = w.at(x, y, z); return !!b && b.boundingBox === 'empty'; };
  const but = to.map(Math.floor);
  const vu = new Set([from.join(',')]);
  for (let file = [from], i = 0; i < file.length && i < 20000; i++) {
    const [x, y, z] = file[i];
    if (Math.abs(x - but[0]) + Math.abs(z - but[2]) <= 1 && Math.abs(y - but[1]) <= 1) return true;
    for (const [dx, dz] of DIRS) {
      const nx = x + dx, nz = z + dz;
      let ny = null;
      if (Math.abs(nx) > 24 || Math.abs(nz) > 24) continue;
      if (libre(nx, y, nz) && libre(nx, y + 1, nz)) { ny = y; while (ny > y - 40 && libre(nx, ny - 1, nz)) ny--; }
      else if (libre(x, y + 2, z) && libre(nx, y + 1, nz) && libre(nx, y + 2, nz)) ny = y + 1;
      const k = [nx, ny, nz].join(',');
      if (ny !== null && !vu.has(k)) { vu.add(k); file.push([nx, ny, nz]); }
    }
  }
  return false;
}

/** Un chantier : le monde, le bot qui sait poser, ses monstres, et le texte de index.js qui le fait creuser. */
function chantier(solide, o = {}) {
  const w = world(solide, { pos: o.pos || [0.5, 50, 0.5], yaw: o.yaw === undefined ? EAST : o.yaw });
  const bot = miner(w);
  const m = { w, bot, events: [], put: [], refus: 0, vus: new Set(o.vus || []), main: null, brave: false, don: false, blocs: o.blocs === undefined ? 32 : o.blocs };
  bot.entities = {};
  for (const [id, name, x, y, z] of o.foes || []) bot.entities[id] = { id, name, type: name === 'player' ? 'player' : 'hostile', isValid: true, position: new Vec3(x, y, z), width: 0.6, height: 1.95 };
  Object.assign(bot, { players: {}, username: 'NethBot1', findBlock: () => null, findBlocks: () => [], nearestEntity: () => null, waitForTicks: (n) => waitTicks(bot, n), lookAt: async () => {} });
  bot.inventory.items = () => [{ name: 'stone_pickaxe', count: 1 }].concat(m.blocs ? [{ name: 'cobblestone', count: m.blocs }] : []);
  bot.placeBlock = async (ref, face) => {
    const q = { x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z };
    await waitTicks(bot, 4);
    if (w.at(ref.position.x, ref.position.y, ref.position.z).boundingBox !== 'block' || w.at(q.x, q.y, q.z).boundingBox === 'block' || bodyIn(bot, q)) { m.refus++; throw new Error('pose refusée'); }
    m.put.push([q.x, q.y, q.z]); m.blocs--;
    w.set(q.x, q.y, q.z, 'cobblestone');
  };
  const dist = (p) => p.distanceTo(bot.entity.position);
  const hostile = (e) => e.type === 'hostile';
  const sb = Object.assign({}, require('./plug'), { nightSealCells: require('./nightWork').nightSealCells }, {
    bot, console, Object, Math, Set, Map, Number, Promise, JSON, String, Array, Date, setTimeout, clearTimeout,
    emit: (e) => m.events.push(e), swallow: (c, e) => { throw e; }, taskToken: { cancelled: false }, vec3Lib: (x, y, z) => new Vec3(x, y, z),
    bodyIn, cellBlockCount: shelter.cellBlockCount, _nightCellItem: shelter.cellBlockItem, _nightPlaceRoof: shelter.placeRoof,
    isInWater: () => !!m.eau, handBusy: () => m.main, escapeMaster: () => null, giftHoldsStill: () => m.don, nestBrave: () => m.brave, _shelterInFlight: null,
    isThreatHostile: hostile, isFleeHostile: hostile, NEUTRAL_NO_PROVOKE: new Set(['enderman']), RANGED: new Set(['skeleton']), _distTo: dist,
    canSeeEntityNow: (e) => m.vus.has(e.id), withTimeout: (p) => p, _struckBy: null, _shooterSeen: null,
    _stairDepth: 0, moveOffAnchorsBeforeDescent: async () => true,
    _descendDiagonalRaw: require('./skills/descendDiagonal').descendDiagonal, _tunnelToRaw: require('./skills/tunnelTo').tunnelTo,
    _branchMineRaw: require('./skills/branchMine').branchMine, bmBail: require('./skills/branchMine').bmBail,
    _bmPhase: null, _bmCrashHits: 0, _bmPersistMark() {}, _bmClearMark() {}, _bmCrashGuard: async () => ({ skip: false }), world: { objective: null },
  });
  vm.createContext(sb);
  vm.runInContext([].concat(['_chasers', '_behindAt', '_behindNextAt', 'BEHIND_RETRY_MS', 'BEHIND_REST_MS'].map(lineSrc),
    ['noteChaser', 'chaserNow', 'closeBehind', 'behindHook', 'foesInSight', '_foeAgo', 'noteStruck', 'noteFoeDead', '_nightFill', 'nightSealOpen', 'saySteps', 'descendDiagonal', 'branchMine'].map(fnSrc), [lineSrc('tunnelTo')]).join('\n'), sb);
  return Object.assign(m, { sb, pieds: () => { const p = bot.entity.position; return [p.x, p.y, p.z]; }, ferme: () => m.events.filter((e) => e.type === 'behind_plugged') });
}
const PLAINE = (x, y, z) => (y < 50 ? 'stone' : null);
const ZOMBIE = [7, 'zombie', -9.5, 50, 0.5];
const DEPUIS = [-10, 50, 0];

test('carteE6/NethBot1 : le zombie qu il vient de semer ne descend plus son escalier de pierre', async () => {
  const m = chantier(PLAINE, { foes: [ZOMBIE] });
  m.sb.noteStruck(m.bot.entities[7]);                      // 9,8 PV par coup, puis perdu de vue
  await waitTicks(m.bot, 40);
  const r = await m.sb.descendDiagonal(m.bot, { targetY: 42, maxDepth: 12, shaft: false }, { cancelled: false });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(rejoint(m.w, DEPUIS, m.pieds()), false, 'le zombie le rejoint encore');
  assert.ok(m.put.length >= 1 && m.put.length <= 3, JSON.stringify(m.put));
  assert.ok(Math.min(...m.put.map((q) => q[1])) >= 46, 'fermé après deux ou trois marches : ' + JSON.stringify(m.put));
  const e = m.ferme();
  assert.strictEqual(e.length, 1);
  assert.deepStrictEqual([e[0].ok, e[0].skill, e[0].foe, e[0].placed, e[0].open], [true, 'stair', 'zombie', m.put.length, 0]);
  m.w.stop();
});

test('personne derrière lui : l escalier reste ouvert, pas un bloc posé', async () => {
  for (const cas of ['personne', 'vieux', 'mort', 'parti']) {
    const m = chantier(PLAINE, { foes: cas === 'personne' ? [] : [ZOMBIE] });
    if (cas !== 'personne') m.sb.noteStruck(m.bot.entities[7]);
    if (cas === 'vieux') await waitTicks(m.bot, 620);      // 31 s
    if (cas === 'mort') m.sb.noteFoeDead(m.bot.entities[7]);
    if (cas === 'parti') m.bot.entities[7].isValid = false;
    await m.sb.descendDiagonal(m.bot, { targetY: 42, maxDepth: 12, shaft: false }, { cancelled: false });
    assert.strictEqual(m.bot.entity.position.y, 42, cas);
    assert.deepStrictEqual(m.put, [], cas);
    assert.strictEqual(rejoint(m.w, DEPUIS, m.pieds()), true, cas);
    m.w.stop();
  }
});

test('un puits : le bloc au-dessus de sa tête un niveau plus tôt, et un seul', async () => {
  const m = chantier(PLAINE, { foes: [ZOMBIE] });
  m.sb.noteStruck(m.bot.entities[7]);
  const r = await m.sb.descendDiagonal(m.bot, { targetY: 38, maxDepth: 14 }, { cancelled: false });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(m.put, [[0, 49, 0]]);
  assert.strictEqual(m.ferme().length, 1);
  assert.strictEqual(rejoint(m.w, DEPUIS, m.pieds()), false);
  m.w.stop();
});

/** Une galerie déjà ouverte derrière lui, jusqu'à la salle d'où vient le zombie. */
const GALERIE = (x, y, z) => ((y === 16 || y === 17) && z === 0 && x <= 0 && x >= -12 ? null : x < -12 && y >= 16 && y <= 19 && Math.abs(z) <= 3 ? null : 'stone');
const SALLE = { pos: [0.5, 16, 0.5], foes: [[7, 'zombie', -13.5, 16, 0.5]] };
test('galerie et tunnel : deux blocs dans son dos, et il continue', async () => {
  for (const [nom, creuse] of [
    ['gallery', (m) => m.sb.branchMine(m.bot, { targetY: 16, mainLength: 6, serpentine: true, rng: () => 0.9 }, { cancelled: false })],
    ['gallery', (m) => m.sb.branchMine(m.bot, { targetY: 16, mainLength: 6, branchSpacing: 9 }, { cancelled: false })],
    ['tunnel', (m) => vm.runInContext('tunnelTo', m.sb)(m.bot, { x: 9, y: 16, z: 0 }, {}, { cancelled: false })],
  ]) {
    const m = chantier(GALERIE, SALLE);
    m.sb.noteStruck(m.bot.entities[7]);
    const r = await creuse(m);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(m.bot.entity.position.x > 4, `il n a pas avancé : ${m.bot.entity.position}`);
    assert.strictEqual(rejoint(m.w, [-14, 16, 0], m.pieds()), false, nom + ' : le zombie le rejoint');
    assert.strictEqual(m.put.length, 2, nom + ' ' + JSON.stringify(m.put));
    assert.deepStrictEqual(m.ferme().map((e) => [e.ok, e.skill]), [[true, nom]]);
    m.w.stop();
  }
});

test('un monstre en vue à 12 blocs compte, celui de devant et celui de 20 blocs non', async () => {
  const essai = async (foe) => {
    const m = chantier(GALERIE, { pos: [0.5, 16, 0.5], foes: [foe], vus: [7] });
    const du = m.sb.behindHook('gallery').due({ dx: 1, dz: 0 });
    m.w.stop();
    return du;
  };
  assert.strictEqual(await essai([7, 'skeleton', -11.5, 16, 0.5]), true);
  assert.strictEqual(await essai([7, 'skeleton', 10.5, 16, 0.5]), false);
  assert.strictEqual(await essai([7, 'skeleton', -19.5, 16, 0.5]), false);
});

test('il ne pose rien : don en cours, dans l eau, main prise, en armure et en forme, sans blocs, monstre collé', async () => {
  for (const [cas, change] of Object.entries({
    don: (m) => { m.don = true; }, eau: (m) => { m.eau = true; }, main: (m) => { m.main = 'duel'; }, forme: (m) => { m.brave = true; }, blocs: (m) => { m.blocs = 1; },
    collé: (m) => { m.bot.entities[7].position = new Vec3(-0.6, 16, 0.5); },
  })) {
    const m = chantier(GALERIE, SALLE);
    m.sb.noteStruck(m.bot.entities[7]);
    change(m);
    const h = m.sb.behindHook('gallery');
    if (h.due({ dx: 1, dz: 0 })) assert.strictEqual(await h.close({ dx: 1, dz: 0 }), false, cas);
    assert.deepStrictEqual(m.put, [], cas);
    assert.deepStrictEqual(m.events, [], cas);
    m.w.stop();
  }
});

test('fermé une fois : plus rien tant que le monstre ne se remontre pas ; une salle ouverte ne se mure pas', async () => {
  const m = chantier(GALERIE, SALLE);
  m.sb.noteStruck(m.bot.entities[7]);
  const h = m.sb.behindHook('gallery'), est = { dx: 1, dz: 0 };
  assert.strictEqual(await h.close(est), true);
  assert.strictEqual(h.due(est), false);
  await waitTicks(m.bot, 320);
  assert.strictEqual(h.due(est), false);
  m.sb.noteStruck(m.bot.entities[7]);
  assert.strictEqual(h.due(est), true, 'il l a encore touché');
  m.w.stop();
  const salle = chantier((x, y) => (y >= 16 && y <= 19 ? null : 'stone'), SALLE);
  salle.sb.noteStruck(salle.bot.entities[7]);
  assert.strictEqual(await salle.sb.behindHook('stair').close(est), false);
  assert.deepStrictEqual([salle.put, salle.events], [[], []]);
  salle.w.stop();
});

test('un monstre aperçu sans arrêt derrière lui : un bouchon toutes les 15 s au plus, pas un par pas', async () => {
  const m = chantier(GALERIE, Object.assign({ vus: [7] }, SALLE));
  const at = [];
  const emit = m.sb.emit; m.sb.emit = (e) => { if (e.type === 'behind_plugged') at.push(m.bot.ticks); emit(e); };
  m.bot.entities[7].position = new Vec3(-4.5, 16, 0.5);
  const r = await m.sb.branchMine(m.bot, { targetY: 16, mainLength: 14, branchSpacing: 99 }, { cancelled: false });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(m.bot.entity.position.x > 12 && at.length >= 1, JSON.stringify([m.bot.entity.position, at]));
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 300, JSON.stringify(at));
  m.w.stop();
});

test('câblage : le duel, le repli et les coups reçus nourrissent la mémoire du poursuivant', () => {
  assert.match(fnSrc('noteStruck'), /noteChaser\(source\.id\)/);
  assert.match(fnSrc('noteFoeDead'), /_chasers\.delete\(e\.id\)/);
  assert.match(fnSrc('duelTick'), /noteChaser\(foe\.id\)/);
  assert.strictEqual((fnSrc('crowdTick').match(/noteChaser\(f\.id\)/g) || []).length, 2);
  assert.match(fnSrc('descendDiagonal'), /behind: typeof behindHook === 'function' \? behindHook\('stair'\) : null/);
  assert.match(SRC, /^const tunnelTo = .*behind: behindHook\('tunnel'\)/m);
  assert.match(fnSrc('branchMine'), /behindHook\('gallery'\)/);
});
