'use strict';
// Câblage du plafond de remblai et de no_pick_stuck (23/10, NethBot1 session 408). La logique est PURE
// (fillCap.js, noPick.js, skills/craft.js) ; ici on fige le câblage dans index.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `function ${name} introuvable au niveau module`);
  return m[0];
};

test('état du plafond au NIVEAU MODULE (piège #56)', () => {
  for (const v of ['_fillCapAt', '_fillCapBusy', '_fillCapTimer', '_lastPickRebuildWhy', '_noPickStuckAt']) {
    assert.match(SRC, new RegExp(`^let ${v} = `, 'm'), v);
  }
});

test('installFillCap : branché sur playerCollect (le bot seulement), appelé dans onSpawn', () => {
  const f = fnSrc('installFillCap');
  assert.match(f, /bot\.on\('playerCollect'/);
  assert.match(f, /collector\.id !== bot\.entity\.id/);
  assert.match(fnSrc('onSpawn'), /installFillCap\(\)/);
});

test('capFillStacks : throttlé, jamais pendant un craft / une fenêtre / un coup de pioche, émet fill_capped', () => {
  const f = fnSrc('capFillStacks');
  assert.match(f, /fillCapDue\(Date\.now\(\), _fillCapAt\)/);
  assert.match(f, /_craftDepth > 0/);
  assert.match(f, /bot\.currentWindow/);
  assert.match(f, /bot\.targetDigBlock/);
  assert.match(f, /fillOverflow\(/);
  assert.match(f, /type: 'fill_capped'/);
});

test('descente : pioche irremplaçable → no_pick_stuck (event + raison), plus de boucle no_pickaxe', () => {
  const f = fnSrc('runGoalSkill');
  const i = f.indexOf("rebuildPickHere('descend')");
  assert.ok(i > 0);
  const tail = f.slice(i, i + 1200);
  assert.match(tail, /type: 'no_pick_stuck'/);
  assert.match(tail, /reason: 'no_pick_stuck'/);
  assert.match(fnSrc('rebuildPickHere'), /_lastPickRebuildWhy = /);
});

// dig_failed ×8 de la descente (23/10, session 408) : câblage escalier ↔ ramassage opportuniste.
test('descente : _stairDepth au NIVEAU MODULE, incrémenté par le descendDiagonal gardé ET le TP /home work', () => {
  assert.match(SRC, /^let _stairDepth = 0;/m);
  const f = fnSrc('descendDiagonal');
  assert.match(f, /_stairDepth\+\+/);
  assert.match(f, /finally \{ _stairDepth = Math\.max\(0, _stairDepth - 1\); \}/);
  const g = fnSrc('runGoalSkill');
  const i = g.indexOf("type: 'descend_via_home_work'");
  assert.ok(i > 0);
  assert.match(g.slice(i, i + 600), /_stairDepth\+\+[\s\S]*goHome\(bot, HOME_WORK\)[\s\S]*_stairDepth - 1/);
});

test('ramassage opportuniste : scope `stair` pendant une descente, jamais de dig par-dessus celui d\'un autre', () => {
  assert.match(SRC, /stair: _stairDepth > 0,/);
  const j = SRC.indexOf('await withTimeout(bot.dig(blk)');
  const i = SRC.lastIndexOf('oregrab.mayStartDig(bot.targetDigBlock)', j);   // il y en a un autre, avant de marcher vers le minerai
  assert.ok(i > 0 && j > i && j - i < 300, 'garde juste avant le dig du ramassage');
});

test('goal_failed transmet `err` quand le skill en donne un (dig_failed : quelle erreur ?)', () => {
  assert.match(SRC, /type: 'goal_failed', name: g\.name, reason: \(r && r\.reason\) \|\| 'unknown' \}, \(r && r\.err\) \? \{ err:/);
});

test('capFillStacks : jamais dans l\'abri ni dans un espace fermé — vise une case ouverte (tossTarget), sinon attend', () => {
  const f = fnSrc('capFillStacks');
  assert.match(f, /if \(_shelterInFlight\) return;/);
  assert.match(f, /tossTarget\(/);
  assert.match(f, /type: 'fill_cap_deferred'/);
  assert.match(f, /bot\.lookAt\(vec3Lib\(aim\.x, aim\.y, aim\.z\), true\)/);
  assert.doesNotMatch(f, /yaw \+ Math\.PI/, 'plus de jet aveugle « derrière soi »');
  // le report n'arme pas le throttle : la passe reprend au premier ramassage après la sortie
  assert.ok(f.indexOf('_fillCapAt = Date.now()') > f.indexOf("type: 'fill_cap_deferred'"));
  assert.match(SRC, /^let _fillCapDeferAt = 0;/m);
});

// carteC1/NethBot2 41,49 et carteB11/NethBot3 19,72 : la pioche, sortie pendant qu'il se tournait, avait pris la case du remblai à jeter.
test('capFillStacks : pendant qu il se tourne, la pioche prend la case d une pile listée → cette pile est sautée, les autres partent', async () => {
  const slots = {};
  const put = (slot, name, count) => { slots[slot] = { name, count, slot }; };
  put(39, 'cobblestone', 64); put(38, 'cobblestone', 63); put(37, 'cobblestone', 62); put(12, 'cobblestone', 61); put(13, 'granite', 5); put(31, 'stone_pickaxe', 1);
  const events = [], thrown = [];
  const bot = {
    inventory: { slots, items: () => Object.values(slots).filter(Boolean) }, currentWindow: null, targetDigBlock: null, entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 },
    blockAt: () => null, look: async () => {},
    lookAt: async () => { const was = slots[39]; put(39, 'stone_pickaxe', 1); slots[31] = { ...was, slot: 31 }; },
    tossStack: async (it) => { thrown.push(slots[it.slot].name); slots[it.slot] = null; },
  };
  const fc = require('./fillCap');
  const sb = { bot, emit: (e) => events.push(e), fillCapDue: () => true, fillOverflow: () => [slots[13], slots[39], slots[12]], tossTarget: () => ({ x: 2, y: 64, z: 0 }), craftCombatNow: () => false,
    vec3Lib: (x, y, z) => ({ x, y, z }), _fillCapBusy: false, _fillCapAt: 0, _fillCapDeferAt: 0, _craftDepth: 0, _shelterInFlight: null, Date, Math, Number, Promise, console };
  assert.ok(fc.fillOverflow, 'le tri réel existe');
  vm.createContext(sb);
  await vm.runInContext(`${fnSrc('capFillStacks')}\ncapFillStacks()`, sb);
  assert.deepStrictEqual(thrown, ['granite', 'cobblestone']);
  assert.strictEqual(JSON.stringify(events.map((e) => [e.type, e.tossed])), '[["fill_capped",["granite:5","cobblestone:61"]]]');
});

// carteB30/NethBot3 7,55 (24/12) : la fin d'un jet ferme, côté serveur, la fenêtre en cours, quelle qu'elle soit ; un four venait de s'ouvrir.
test('capFillStacks : une fonte en cours → aucun jet ne commence ; elle commence pendant le tri → il s arrête entre deux piles', async () => {
  const run = async (still, onToss) => {
    const piles = [36, 37, 38].map((slot) => ({ name: 'cobblestone', count: 64, slot })); const thrown = [];
    const bot = {
      inventory: { slots: Object.fromEntries(piles.map((p) => [p.slot, p])), items: () => piles }, currentWindow: null, targetDigBlock: null, entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 },
      blockAt: () => null, look: async () => {}, lookAt: async () => {},
      tossStack: async (it) => { thrown.push(it.slot); if (onToss) onToss(sb); },
    };
    const sb = { bot, emit() {}, fillCapDue: () => true, fillOverflow: () => piles, tossTarget: () => ({ x: 2, y: 64, z: 0 }), craftCombatNow: () => false, _stillBusy: still,
      vec3Lib: (x, y, z) => ({ x, y, z }), _fillCapBusy: false, _fillCapAt: 0, _fillCapDeferAt: 0, _craftDepth: 0, _shelterInFlight: null, Date, Math, Number, Promise, console };
    vm.createContext(sb);
    await vm.runInContext(`${fnSrc('capFillStacks')}\ncapFillStacks()`, sb);
    return { thrown, armed: sb._fillCapAt > 0 };
  };
  assert.deepStrictEqual(await run(false), { thrown: [36, 37, 38], armed: true });
  assert.deepStrictEqual(await run(true), { thrown: [], armed: false }, 'le délai n est pas entamé : la passe repart au ramassage suivant');
  assert.deepStrictEqual((await run(false, (sb) => { sb._stillBusy = true; })).thrown, [36]);
});

// carteC15/NethBot3 4,47 : la passe attend 500 ms après un coup de pioche, le trajet est reparti ; l'ancien regard rendu en plein saut.
for (const [nom, walks, back] of [['le bot n a pas bougé la tête : le regard revient', false, 1], ['un trajet a repris la tête entre-temps : on la lui laisse', true, 0]]) {
  test(`capFillStacks : ${nom}`, async () => {
    const pile = { name: 'cobblestone', count: 53, slot: 36 }; const looks = [];
    const bot = {
      inventory: { slots: { 36: pile }, items: () => [pile] }, currentWindow: null, targetDigBlock: null, entity: { position: { x: 0, y: 64, z: 0 }, yaw: 1, pitch: 0 },
      blockAt: () => null, lookAt: async () => { bot.entity.yaw = 2; }, look: async (yaw) => { looks.push(yaw); bot.entity.yaw = yaw; },
      tossStack: async () => { if (walks) bot.entity.yaw = 3; },
    };
    const sb = { bot, emit() {}, fillCapDue: () => true, fillOverflow: () => [pile], tossTarget: () => ({ x: 2, y: 64, z: 0 }), craftCombatNow: () => false,
      vec3Lib: (x, y, z) => ({ x, y, z }), _fillCapBusy: false, _fillCapAt: 0, _fillCapDeferAt: 0, _craftDepth: 0, _shelterInFlight: null, Date, Math, Number, Promise, console };
    vm.createContext(sb);
    await vm.runInContext(`${fnSrc('capFillStacks')}\ncapFillStacks()`, sb);
    assert.deepStrictEqual(looks, back ? [1] : []);
    assert.strictEqual(sb._fillCapBusy, false);
  });
}
