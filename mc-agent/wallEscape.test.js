'use strict';
// Coincé dans un bloc (siteD1/NethBot3, 2,56 min : 20 → 1 PV en 11 s, aucun code ne réagissait).
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { wallPlan, installWallEscape } = require('./wallEscape');

const mk = (name) => ({ name, boundingBox: name === 'air' || name === 'water' || name === 'lava' ? 'empty' : 'block', diggable: name !== 'bedrock' });
/** Sol de pierre sous y=64, de l'air au-dessus ; `over` : "x,y,z" → nom. */
function world(over = {}) {
  const cells = Object.assign({}, over);
  const read = (x, y, z) => Object.assign(mk(cells[`${x},${y},${z}`] || (y < 64 ? 'stone' : 'air')), { position: new Vec3(x, y, z) });
  return { cells, read };
}
const mid = { x: 0.5, y: 64, z: 0.5 };
const keys = (cells) => cells.map((c) => `${c.x},${c.y},${c.z}`);

test('tête dans la pierre → creuser cette case', () => {
  const p = wallPlan({ read: world({ '0,65,0': 'stone' }).read, pos: mid });
  assert.deepStrictEqual([p.act, keys(p.cells)], ['dig', ['0,65,0']]);
});

test('gravier sur la tête et aux pieds → les deux, tête d\'abord', () => {
  const p = wallPlan({ read: world({ '0,65,0': 'gravel', '0,64,0': 'gravel' }).read, pos: mid });
  assert.deepStrictEqual(keys(p.cells), ['0,65,0', '0,64,0']);
});

test('à cheval sur deux cases, un seul bloc plein → c\'est lui', () => {
  const p = wallPlan({ read: world({ '1,65,0': 'stone' }).read, pos: { x: 0.9, y: 64, z: 0.5 } });
  assert.deepStrictEqual([p.act, keys(p.cells)], ['dig', ['1,65,0']]);
});

test('client qui ne voit rien → pas de côté, ni vers le vide ni vers la lave', () => {
  const pos = { x: 0.6, y: 64, z: 0.5 };                       // +x est le plus proche, puis ±z, puis -x
  assert.deepStrictEqual(wallPlan({ read: world().read, pos }), { act: 'step', to: { x: 1, y: 64, z: 0 } });
  const hole = { '1,63,0': 'air', '1,62,0': 'air', '1,61,0': 'air', '0,63,1': 'lava' };
  assert.deepStrictEqual(wallPlan({ read: world(hole).read, pos }).to, { x: 0, y: 64, z: -1 });
  const edge = { '2,63,0': 'air', '2,62,0': 'air', '2,61,0': 'air' };    // un vide juste derrière la case
  assert.notDeepStrictEqual(wallPlan({ read: world(edge).read, pos }).to, { x: 1, y: 64, z: 0 });
  const wet = { '1,64,1': 'water', '1,64,-1': 'water', '-1,64,0': 'water', '0,64,1': 'water', '0,64,-1': 'water' };
  assert.strictEqual(wallPlan({ read: world(wet).read, pos }), null);
});

test('bedrock → pas de dig', () => {
  const p = wallPlan({ read: world({ '0,65,0': 'bedrock' }).read, pos: mid });
  assert.notStrictEqual(p && p.act, 'dig');
});

function scene(over, { refill = 0, onDig = null } = {}) {
  const w = world(over);
  const sb = { t: 1000, gen: 0, dug: [], events: [], equipped: [], keys: [] };
  sb.bot = {
    health: 12, entity: { position: new Vec3(0.5, 64, 0.5) }, targetDigBlock: null,
    blockAt: (p) => w.read(p.x, p.y, p.z),
    inventory: { items: () => [{ name: 'iron_shovel' }, { name: 'iron_pickaxe' }] },
    equip: async (it) => { sb.equipped.push(it.name); },
    dig: async (b) => {
      const k = `${b.position.x},${b.position.y},${b.position.z}`;
      sb.dug.push(k); sb.t += 500; delete w.cells[k];
      if (refill > 0) { refill--; w.cells[k] = 'gravel'; }
      if (onDig) onDig(sb);
    },
    look: async () => {},
    setControlState: (c, on) => { sb.keys.push([c, on]); if (on) sb.bot.entity.position = new Vec3(1.5, 64, 0.5); },
  };
  const hit = installWallEscape(sb.bot, { emit: (e) => sb.events.push(e), lifeGen: () => sb.gen, now: () => sb.t, sleep: async (ms) => { sb.t += ms; } });
  sb.hit = async (why = 'in_wall') => { sb.t += 500; await hit(why); };
  return sb;
}

test('un seul coup isolé, ou une autre cause → rien', async () => {
  const sb = scene({ '0,65,0': 'stone' });
  await sb.hit();
  sb.t += 3000; await sb.hit();
  await sb.hit('fall');
  assert.deepStrictEqual([sb.dug, sb.events], [[], []]);
});

test('deuxième coup → bon outil, creuse, trace', async () => {
  const sb = scene({ '0,65,0': 'gravel' });
  await sb.hit(); await sb.hit();
  assert.deepStrictEqual([sb.dug, sb.equipped], [['0,65,0'], ['iron_shovel']]);
  const e = sb.events[0];
  assert.deepStrictEqual([e.type, e.act, e.block, e.hp, e.ok], ['wall_escape', 'dig', 'gravel', 12, true]);
  assert.ok(e.took_ms >= 500);
});

test('gravier qui retombe deux fois → il recommence puis s\'arrête', async () => {
  const sb = scene({ '0,65,0': 'gravel' }, { refill: 2 });
  await sb.hit(); await sb.hit();
  assert.strictEqual(sb.dug.length, 3);
  assert.strictEqual(sb.events[0].ok, true);
});

test('gravier sans fin → 6 fois au plus', async () => {
  const sb = scene({ '0,65,0': 'gravel' }, { refill: 100 });
  await sb.hit(); await sb.hit();
  assert.deepStrictEqual([sb.dug.length, sb.events[0].ok], [6, false]);
});

test('déjà en train de creuser cette case → rien', async () => {
  const sb = scene({ '0,65,0': 'stone' });
  sb.bot.targetDigBlock = { position: new Vec3(0, 65, 0) };
  await sb.hit(); await sb.hit();
  assert.deepStrictEqual([sb.dug, sb.events], [[], []]);
});

test('changement de vie pendant le creusage → arrêt', async () => {
  const sb = scene({ '0,65,0': 'gravel', '0,64,0': 'gravel' }, { onDig: (s) => { s.gen = 1; } });
  await sb.hit(); await sb.hit();
  assert.deepStrictEqual([sb.dug, sb.events[0].ok], [['0,65,0'], false]);
});

test('un seul à la fois', async () => {
  const sb = scene({ '0,65,0': 'stone' });
  await sb.hit();
  await Promise.all([sb.hit(), sb.hit()]);
  assert.strictEqual(sb.dug.length, 1);
});

test('rien à creuser → un pas de côté, touche relâchée', async () => {
  const sb = scene({});
  await sb.hit(); await sb.hit();
  assert.deepStrictEqual(sb.keys, [['forward', true], ['forward', false]]);
  assert.deepStrictEqual([sb.events[0].act, sb.events[0].ok], ['step', true]);
});
