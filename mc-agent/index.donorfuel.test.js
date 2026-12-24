'use strict';
// À COURT DE COMBUSTIBLE EN PORTANT UN COÉQUIPIER (24/12, carteB21/NethBot1). Le VRAI texte d'index.js dans un bac à sable strict (piège #56).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const { fuelRoute } = require('./furnaceJob');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, `${n} introuvable`); return m[0]; };

/** wood, home : secondes à pied d'ici et de la base ; coal : route calculée ; base : null = campée ou sous terre ; warp : /home aboutit. */
function sandbox({ wood = null, home = null, coal = null, base = { x: 68, y: 82, z: 3 }, dist = 25, warp = true, pick = 'stone_pickaxe' } = {}) {
  const sb = {
    events: [], warps: [], asked: [], fuelRoute, Date, Math, Number, Object,
    emit(e) { sb.events.push(e); }, swallow(ctx, e) { sb.swallowed = ctx + ':' + (e && e.message); },
    bot: { entity: { position: new Vec3(67.5, 67, -17.5) }, registry: { blocksByName: { spruce_log: { id: 51 }, stone: { id: 1 } } }, inventory: { items: () => (pick ? [{ name: pick, count: 1 }] : []) } },
    treeSeconds: async (b, from, o) => { sb.asked.push([from.x, from.y, from.z, o.maxDistance, o.ids.join()]); return from.y === 82 ? (home === 'unread' ? undefined : home) : wood; },
    require: () => ({ scanExposedOres: () => (coal === null ? [] : [{ name: 'coal_ore', x: 60, y: 66, z: -17 }]) }),
    _routePlan: async () => ({ r: coal === false ? null : { rest: [coal] } }), _routeCell: () => () => null, _teamClaims: null,
    rdvSafeNow: (mine) => (mine ? base : null), _distTo: () => dist,
    safeWarpHome: async (n, o) => { sb.warps.push([n, o.ctx]); return { warped: warp }; },
  };
  vm.createContext(sb);
  vm.runInContext(fnSrc('donorFuel'), sb);
  sb.run = async (tok = { cancelled: false }) => { const r = await sb.donorFuel(tok); assert.strictEqual(sb.swallowed, undefined); return r; };
  return sb;
}

test('dans la montagne, aucun arbre à pied : /home, et l arbre de la base (carteB21/NethBot1)', async () => {
  const sb = sandbox({ home: 3 });
  assert.strictEqual(await sb.run(), 'home');
  assert.deepStrictEqual(sb.warps, [['safe', 'iron_aid']]);
  assert.deepStrictEqual(sb.asked, [[67.5, 67, -17.5, 48, '51'], [68, 82, 3, 32, '51']]);
  const { calc_ms, took_ms, ...e } = sb.events[0];
  assert.deepStrictEqual(e, { type: 'fuel_route', pick: 'home', coal_s: null, wood_s: null, home_s: 3 });
});

test('la base trop loin pour être lue gagne quand rien n est à pied ; un arbre ou du charbon proche passe devant', async () => {
  const far = sandbox({ home: 'unread' });
  assert.strictEqual(await far.run(), 'home');
  assert.strictEqual(far.events[0].home_s, 'unread');
  const near = sandbox({ wood: 4, home: 3 });
  assert.strictEqual(await near.run(), 'wood');
  assert.strictEqual(near.warps.length, 0);
  assert.strictEqual(await sandbox({ wood: 9, coal: 3, home: 2 }).run(), 'coal');
  assert.strictEqual(await sandbox({ wood: 9, coal: 3, home: null, pick: null }).run(), 'wood', 'sans pioche, pas de charbon');
});

test('maison campée, déjà à la base, /home refusé ou but annulé : ce qui reste, sans s entêter', async () => {
  assert.strictEqual(await sandbox({ base: null }).run(), null, 'comme avant');
  const there = sandbox({ wood: 6, dist: 12 });
  assert.strictEqual(await there.run(), 'wood');
  assert.strictEqual(there.asked.length, 1, 'il y est déjà');
  assert.strictEqual(await sandbox({ wood: 15, home: 1, warp: false }).run(), 'wood');
  const cut = sandbox({ home: 1 });
  await cut.run({ cancelled: true });
  assert.strictEqual(cut.warps.length, 0);
});

test('câblage : seulement les buts de combustible du donneur, avant le trajet bois, et le choix vaut pour les deux buts', () => {
  const src = fnSrc('runGoalSkill');
  assert.match(SRC, /^const DONOR_FUEL = new Set\(\['help_fuel', 'help_coal'\]\);$/m);
  assert.ok(src.indexOf('await donorFuel(_tok)') < src.indexOf('woodTripWanted(goal)'));
  assert.match(src, /_fuel \? \(_fuel === 'coal' \? 'coal' : 'wood'\) : nearestFuel\(seen\)/);
  assert.match(src, /_fuel \? _fuel !== 'coal' : nearestFuel\(fuelInSight\(\)\) === 'wood'/);
});
