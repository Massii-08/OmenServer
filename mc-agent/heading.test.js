'use strict';
// DEVANT, C'EST DEVANT (23/12). `+cos` au lieu de `−cos` : le bot cassait le mur derrière lui (unjam), se faisait de la place dans son
// dos, longeait la paroi d'un côté pour descendre de l'autre. Chaque geste est joué aux quatre caps, sur le vrai texte d'index.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { ahead, yawOf } = require('./heading');
const { world, waitTicks } = require('./bench/monde');

const NEWS = [{ dx: 0, dz: -1 }, { dx: -1, dz: 0 }, { dx: 0, dz: 1 }, { dx: 1, dz: 0 }];   // nord, ouest, sud, est : +90° à chaque fois
const lookYaw = (d) => Math.atan2(-d.dx, -d.dz);                                          // la formule de bot.lookAt
const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };
/** Une fonction d'index.js seule. Ce que le test ne fournit pas vaut `false`. */
function run(name, box) {
  const sandbox = new Proxy(Object.assign({ Math, Date, Object, Promise, Number, Set, undefined, vec3Lib: (x, y, z) => new Vec3(x, y, z), ahead }, box),
    { has: () => true, get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : false), set: (t, k, v) => { t[k] = v; return true; } });
  return vm.runInNewContext(`(function (sb) { with (sb) { ${fnSrc(name)}\nreturn ${name}; } })`)(sandbox);
}

test('ahead : la direction de bot.lookAt, à 40° près, quel que soit le nombre de tours ; yawOf la rend', () => {
  for (const d of NEWS) {
    for (const off of [0, 0.7, -0.7, 2 * Math.PI, -4 * Math.PI]) assert.deepStrictEqual(ahead(lookYaw(d) + off), d, `${JSON.stringify(d)} ${off}`);
    assert.deepStrictEqual(ahead(yawOf(d)), d);
    assert.ok(Math.abs(Math.sin(yawOf(d) - lookYaw(d))) < 1e-9 && Math.cos(yawOf(d) - lookYaw(d)) > 0);
  }
  for (const bad of [undefined, null, NaN]) assert.deepStrictEqual(ahead(bad), NEWS[0]);
});

test('ahead : c\'est là que la touche AVANT emmène le bot, avec la vraie physique', async () => {
  for (const d of NEWS) {
    const w = world((x, y) => (y <= 63 ? 'stone' : null), { pos: [0.5, 64, 0.5], yaw: lookYaw(d) });
    w.bot.setControlState('forward', true);
    await waitTicks(w.bot, 20);
    const p = w.bot.entity.position;
    w.stop();
    assert.ok((p.x - 0.5) * d.dx + (p.z - 0.5) * d.dz > 2, `${JSON.stringify(d)} → ${p}`);
  }
});

test('makeRoomInPlace : sac plein, il ouvre les deux blocs DEVANT lui', async () => {
  for (const d of NEWS) {
    const dug = [];
    const bot = { entity: { position: new Vec3(10.5, 40, -3.5), yaw: lookYaw(d) }, inventory: { emptySlotCount: () => 0 }, equip: async () => {},
      blockAt: (p) => ({ name: 'stone', boundingBox: 'block', position: p }), dig: async (b) => { dug.push([b.position.x - 10, b.position.y - 40, b.position.z + 4]); } };
    await run('makeRoomInPlace', { tossJunk: async () => {}, bestToolFor: () => null })(bot);
    assert.deepStrictEqual(dug, [[d.dx, 0, d.dz], [d.dx, 1, d.dz]]);
  }
});

test('descente refusée : il longe la paroi du côté où l\'escalier repart, et fait le tour des quatre caps', async () => {
  const { cardinalFromYaw } = require('./skills/descendDiagonal');
  for (const first of NEWS) {
    const bot = { entity: { position: new Vec3(0.5, 40, 0.5), yaw: lookYaw(first) }, inventory: { items: () => [], slots: [] } };
    const stairs = []; const walks = [];
    bot.pathfinder = { goto: async (g) => { const p = bot.entity.position; walks.push([Math.floor(g.x) - Math.floor(p.x), Math.floor(g.z) - Math.floor(p.z)]); } };
    const r = await run('mineForType', {
      bot, taskToken: { cancelled: false }, oreBase: (t) => t, Y_OPT: { iron: 16 }, bestPickTier: () => 2, withTimeout: (p) => p, boundedTask: (f) => f({}),
      descendDiagonal: async () => { const d = cardinalFromYaw(bot.entity.yaw); stairs.push(d); bot.entity.yaw = lookYaw(d); return { ok: false, reason: 'drop_ahead' }; },   // il a regardé les blocs de ce cap
      aimSwingTo: async (y) => { bot.entity.yaw = y; }, stopMotion: () => {}, pfGoals: require('mineflayer-pathfinder').goals,
    })('iron', 1);
    assert.strictEqual(r.reason, 'drop_ahead');
    assert.deepStrictEqual(stairs[0], first, 'la première descente part devant lui');
    assert.deepStrictEqual(walks, stairs.slice(1).map((d) => [d.dx * 8, d.dz * 8]), 'il marche du côté où il va descendre');
    assert.strictEqual(new Set(stairs.map((d) => `${d.dx},${d.dz}`)).size, 4, JSON.stringify(stairs));
  }
});

test('escalier, galerie et sortie de fosse partent DEVANT le bot', async () => {
  const { cardinalFromYaw } = require('./skills/descendDiagonal');
  const { cardinalFromYaw: gallery } = require('./skills/branchMine');
  const { digOut, dirIndexFromYaw, DIRS } = require('./skills/digOut');
  for (const d of NEWS) {
    assert.deepStrictEqual(cardinalFromYaw(lookYaw(d)), d);
    assert.deepStrictEqual(gallery(lookYaw(d)), d);
    assert.deepStrictEqual(DIRS[dirIndexFromYaw(lookYaw(d))], d);
    const air = new Set(['0,40,0', '0,41,0']);
    const bot = { entity: { position: new Vec3(0.5, 40, 0.5), yaw: lookYaw(d) }, inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] }, equip: async () => {},
      blockAt: (p) => { const q = p.floored(); const open = q.y >= 44 || air.has(`${q.x},${q.y},${q.z}`); return { name: open ? 'air' : 'stone', boundingBox: open ? 'empty' : 'block', position: q }; },
      dig: async (b) => { air.add(`${b.position.x},${b.position.y},${b.position.z}`); } };
    const steps = [];
    await digOut(bot, { isOut: (p) => p.y > 41, sleep: async () => {}, stepUp: (b, to) => { steps.push([to.x, to.z]); b.entity.position = new Vec3(to.x + 0.5, to.y, to.z + 0.5); return true; } });
    assert.deepStrictEqual(steps[0], [d.dx, d.dz]);
  }
});
