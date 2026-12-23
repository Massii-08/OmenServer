'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('./mountainIron');

const iron = (x, y, z, material = 'iron_ore') => ({ material, x, y, z });

test('mountainOres : seul le fer STRICTEMENT au-dessus de 64 (anti-xray max-block-height 64)', () => {
  const out = M.mountainOres([iron(0, 64, 0), iron(1, 65, 0), iron(2, 90, 0), { material: 'coal_ore', x: 3, y: 90, z: 0 }]);
  assert.deepStrictEqual(out.map((o) => o.y), [65, 90]);
});

test('mountainOres : dédoublonne et écarte le fer mouillé', () => {
  const out = M.mountainOres([iron(1, 70, 1), iron(1.4, 70.2, 1.7), iron(5, 70, 5)], (p) => p.x === 5);
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual([out[0].x, out[0].y, out[0].z], [1, 70, 1]);
});

test('mountainClusters : minerais à ≤ 2 blocs = une grappe, chaînage transitif', () => {
  const cl = M.mountainClusters([iron(0, 70, 0), iron(2, 70, 0), iron(4, 71, 0), iron(20, 70, 0)]);
  assert.deepStrictEqual(cl.map((c) => c.length).sort(), [1, 3]);
});

test('mountainKey : indépendante de l ordre', () => {
  const a = [iron(3, 72, 3), iron(2, 70, 2)];
  assert.strictEqual(M.mountainKey(a), M.mountainKey(a.slice().reverse()));
  assert.strictEqual(M.mountainKey(a), 'mtn:2,70,2');
});

test('pickMountainIron : la grappe la plus rentable, cible = minerai le plus proche', () => {
  const from = { x: 0, y: 70, z: 0 };
  const ores = [iron(10, 70, 0), iron(30, 72, 0), iron(31, 72, 0), iron(32, 72, 0), iron(33, 73, 0)];
  const c = M.pickMountainIron(ores, from, { now: 1000 });
  // 26/10 : rendement fer / (sortie fixe + trajet) — la grappe de 4 à 30 bat le minerai isolé à 10
  // (avant : coût distance − 3/minerai, qui envoyait NethBot1 sur des grappes de 1 : 1,3 fer/min)
  assert.strictEqual(c.x, 30);
  assert.strictEqual(c.count, 4);
  const far = M.pickMountainIron([iron(30, 70, 0), iron(31, 70, 0), iron(32, 70, 0), iron(33, 70, 0), iron(25, 70, 20)], from, { now: 1 });
  assert.strictEqual(far.count, 4);                 // 30 − 9 = 21 < 32
  assert.strictEqual(far.x, 30);
  assert.strictEqual(far.ores[0].x, 30);
  assert.ok(!('dist' in far.ores[0]));
});

test('pickMountainIron : distance max, grappe ratée < 30 min et claimée écartées', () => {
  const from = { x: 0, y: 70, z: 0 };
  assert.strictEqual(M.pickMountainIron([iron(80, 70, 0)], from, { now: 1 }), null);
  const ores = [iron(10, 70, 0), iron(20, 70, 0)];
  const k10 = 'mtn:10,70,0';
  const fails = M.mountainFailAdd([], k10, 'unreachable', 1000);
  assert.strictEqual(M.pickMountainIron(ores, from, { now: 2000, fails }).x, 20);
  assert.strictEqual(M.pickMountainIron(ores, from, { now: 1000 + M.MOUNTAIN_FAIL_TTL_MS + 1, fails }).x, 10);
  assert.strictEqual(M.pickMountainIron(ores, from, { now: 2000, isClaimed: (k) => k === k10 }).x, 20);
  assert.strictEqual(M.pickMountainIron([], from, { now: 1 }), null);
  assert.strictEqual(M.pickMountainIron(ores, null, { now: 1 }), null);
});

test('mountainFailsPrune : TTL, horloge du futur, entrées invalides', () => {
  const f = [{ key: 'a', at: 100 }, { key: 'b', at: 5000 }, { key: 'c' }, null];
  assert.deepStrictEqual(M.mountainFailsPrune(f, 1000).map((x) => x.key), ['a']);
  assert.deepStrictEqual(M.mountainFailsPrune('x', 1000), []);
});

test('mountainGate : pioche pierre+, PV, surface, eau, nuit du bot peu armé', () => {
  const base = { objectiveOk: true, pickTier: 2, hp: 20, y: 80, night: false, worn: 0 };
  assert.strictEqual(M.mountainGate(base).ok, true);
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { objectiveOk: false })).why, 'objective');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { pickTier: 1 })).why, 'no_pick');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { hp: 6 })).why, 'low_hp');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { y: 30 })).why, 'underground');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { inWater: true })).why, 'water');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { night: true })).why, 'night');
  assert.strictEqual(M.mountainGate(Object.assign({}, base, { night: true, worn: 2 })).ok, true);
});

// ─── CHRONO ZÉRO → ARMURE, itération 4 (26/10) ─────────────────────────────────────────────────────
// Mesure (37 sorties) : une sortie coûte ~25-45 s fixes (approche, outil, ramassage) quelle que soit la
// grappe. NethBot1 visait les grappes de 1-2 minerais les plus proches : 22 fers en 15 sorties (1,3/min) ;
// NethBot3, sur des grappes de 6-9 : 32 fers en 7 sorties (3,2/min). On maximise fer / coût.
test('pickMountainIron : rendement — la grappe de 4 à 30 blocs bat le minerai isolé à 10', () => {
  const from = { x: 0, y: 70, z: 0 };
  const c = M.pickMountainIron([iron(10, 70, 0), iron(30, 72, 0), iron(31, 72, 0), iron(32, 72, 0), iron(33, 73, 0)], from, { now: 1 });
  assert.strictEqual(c.count, 4);
  assert.strictEqual(c.x, 30);
  // à rendement égal ou meilleur, le proche reste préféré : 2 minerais à 3 contre 3 à 40
  const d = M.pickMountainIron([iron(3, 70, 0), iron(4, 70, 0), iron(40, 70, 0), iron(41, 70, 0), iron(42, 70, 0)], from, { now: 1 });
  assert.strictEqual(d.count, 2);
  // la montée reste pénalisée
  const e = M.pickMountainIron([iron(20, 70, 0), iron(21, 70, 0), iron(0, 70, 20), iron(0, 70, 21)].concat([iron(20, 90, 20), iron(21, 90, 20)]), from, { now: 1 });
  assert.strictEqual(e.y, 70);
});

test('pickMountainIron : maxClimb écarte les grappes trop au-dessus (nuit dans la roche)', () => {
  const from = { x: 0, y: 85, z: 0 };
  const ores = [iron(5, 95, 0), iron(6, 95, 0), iron(7, 95, 0), iron(12, 86, 0)];
  assert.strictEqual(M.pickMountainIron(ores, from, { now: 1 }).y, 95);
  assert.strictEqual(M.pickMountainIron(ores, from, { now: 1, maxClimb: 3 }).y, 86);
  assert.strictEqual(M.pickMountainIron([iron(5, 95, 0)], from, { now: 1, maxClimb: 3 }), null);
});

// Massii : « sous terre, pas d'abri, on continue à miner ». La nuit, dans la roche de la montagne
// (descendu par la nuit au travail, au-dessus de 64), le fer reste VISIBLE : on le creuse.
test('mountainGate : la nuit, un bot nu SOUS TERRE (dans la roche) peut miner le fer de montagne', () => {
  const night = { objectiveOk: true, pickTier: 2, hp: 20, y: 85, night: true, worn: 0 };
  assert.strictEqual(M.mountainGate(night).why, 'night');
  const u = M.mountainGate(Object.assign({}, night, { underground: true }));
  assert.strictEqual(u.ok, true);
  assert.strictEqual(u.why, 'night_underground');
  assert.strictEqual(M.mountainGate(Object.assign({}, night, { underground: true, y: 40 })).why, 'underground');
  assert.strictEqual(M.mountainGate(Object.assign({}, night, { underground: true, hp: 6 })).why, 'low_hp');
  assert.strictEqual(M.mountainGate(Object.assign({}, night, { underground: true, inWater: true })).why, 'water');
});

test('mountainStop : le compte y est → enough ; pour un coéquipier (need 0) jamais', () => {
  const { mountainStop } = require('./mountainIron');
  assert.strictEqual(mountainStop({ need: 24, have: 24, raw: 24, tod: 3000, worn: 0 }), 'enough');
  assert.strictEqual(mountainStop({ need: 24, have: 23, raw: 23, tod: 3000, worn: 0 }), null);
  assert.strictEqual(mountainStop({ need: 0, have: 40, raw: 40, tod: 3000, worn: 4 }), null);
});

test('mountainStop : le soir, assez tôt pour fondre ce qu on a', () => {
  const { mountainStop } = require('./mountainIron');
  const at = (tod, raw, o = {}) => mountainStop(Object.assign({ need: 24, have: raw, raw, tod, worn: 0 }, o));
  assert.strictEqual(at(10899, 9), null);
  assert.strictEqual(at(10900, 9), 'dusk');
  assert.strictEqual(at(11500, 4), null);
  assert.strictEqual(at(11999, 0), null);
  assert.strictEqual(at(12000, 0), 'dusk');
  assert.strictEqual(at(13000, 9, { worn: 2 }), null, 'armé : la nuit ne l arrête pas');
  assert.strictEqual(at(13000, 9, { night: true }), null, 'sous la roche, on continue');
  assert.strictEqual(at(23500, 9), null, 'l aube');
  assert.strictEqual(at(undefined, 9), null, 'heure inconnue');
});

test('mountainGate : pas de nouveau chantier de surface au crépuscule pour un bot peu armé', () => {
  const { mountainGate } = require('./mountainIron');
  const g = (o) => mountainGate(Object.assign({ objectiveOk: true, pickTier: 2, hp: 20, y: 80, night: false, worn: 0 }, o));
  assert.strictEqual(g({ tod: 10799 }).ok, true);
  assert.deepStrictEqual(g({ tod: 10800 }), { ok: false, why: 'dusk' });
  assert.strictEqual(g({ tod: 10800, worn: 2 }).ok, true);
  assert.strictEqual(g({}).ok, true, 'heure inconnue : comme avant');
});

test('surfaceIronTarget : donneur au fond, de jour, fer connu près de la base → on rentre (secp1 NethBot2, 41 min)', () => {
  const ores = [[78, 99, 43], [77, 99, 43], [78, 99, 44], [77, 99, 44]].map(([x, y, z]) => ({ material: 'iron_ore', x, y, z, exposed: false, wet: false }));
  const go = (o) => M.surfaceIronTarget(Object.assign({ ores, base: { x: 86, y: 65, z: 21 }, pos: { x: 214, y: 12, z: 100 }, tod: 1500, hp: 20, pickTier: 2, now: 1e9 }, o));
  assert.strictEqual(go().count, 4);
  assert.strictEqual(go({ tod: 23500 }).count, 4, 'dès l aube');
  assert.strictEqual(go({ tod: 14000 }), null, 'la nuit');
  assert.strictEqual(go({ tod: 10000 }), null, 'trop tard pour un chantier');
  assert.strictEqual(go({ lastAt: 1e9 - 60000 }), null, 'il en revient');
  assert.strictEqual(go({ pickTier: 1 }), null);
  assert.strictEqual(go({ hp: 6 }), null);
  assert.strictEqual(go({ pos: { x: 90, y: 66, z: 25 } }), null, 'déjà sur place : le but montagne le voit lui-même');
  assert.strictEqual(go({ ores: ores.map((o) => Object.assign({}, o, { x: o.x + 200 })) }), null, 'trop loin de la base');
  assert.strictEqual(go({ ores: ores.map((o) => Object.assign({}, o, { wet: true })) }), null);
  assert.strictEqual(go({ ores: ores.map((o) => Object.assign({}, o, { y: 20 })) }), null, 'sous 64 : pas ici');
  assert.strictEqual(go({ base: null }), null);
});

test('surfaceIronTarget : un ou deux minerais ne valent pas la remontée (10 des 11 pour un seul minerai : bredouilles) ; de nuit pour un 4 pièces', () => {
  const at = (n) => [[78, 99, 43], [77, 99, 43], [78, 99, 44], [77, 99, 44]].slice(0, n).map(([x, y, z]) => ({ material: 'iron_ore', x, y, z, wet: false }));
  const go = (o) => M.surfaceIronTarget(Object.assign({ ores: at(4), base: { x: 86, y: 65, z: 21 }, pos: { x: 214, y: 12, z: 100 }, tod: 1500, hp: 20, pickTier: 2, now: 1e9 }, o));
  assert.strictEqual(go({ ores: at(2) }), null);
  assert.strictEqual(go({ ores: at(3) }).count, 3);
  assert.strictEqual(go({ tod: 14000, worn: 4 }).count, 4);
  assert.strictEqual(go({ tod: 14000, worn: 3 }), null);
  assert.strictEqual(go({ tod: 14000, worn: 4, hp: 6 }), null);
});

test('mountainStop : le donneur s arrête au compte du plan (`left`), jamais au sien', () => {
  const at = (o) => M.mountainStop(Object.assign({ need: 3, have: 3, raw: 3, tod: 3000, worn: 4 }, o));
  assert.strictEqual(at({}), 'enough', 'pour lui-même : sa pioche');
  assert.strictEqual(at({ left: 5 }), null);
  assert.strictEqual(at({ left: 0, need: 24 }), 'enough');
});

test('mountainStop : `more` (minerai sous la main, équipe en manque) lève le compte, jamais le soir', () => {
  const at = (o) => M.mountainStop(Object.assign({ need: 8, have: 8, raw: 8, tod: 3000, worn: 0, more: true }, o));
  assert.strictEqual(at({}), null);
  assert.strictEqual(at({ more: false }), 'enough');
  assert.strictEqual(at({ left: 0 }), null);
  assert.strictEqual(at({ tod: 11500 }), 'dusk');
});

test('rankMountainIron : toutes les grappes, la plus rentable d abord ; pickMountainIron en est la première', () => {
  const o = (x) => ({ material: 'iron_ore', x, y: 70, z: 0 });
  const from = { x: 0, y: 70, z: 0 };
  const r = M.rankMountainIron([o(10), o(30), o(31), o(32), o(33)], from, { now: 1 });
  assert.deepStrictEqual(r.map((c) => c.count), [4, 1]);
  assert.deepStrictEqual(M.pickMountainIron([o(10), o(30), o(31), o(32), o(33)], from, { now: 1 }), r[0]);
  assert.deepStrictEqual(Object.keys(r[0]).sort(), ['count', 'dist', 'key', 'ores', 'x', 'y', 'z']);
  assert.deepStrictEqual(M.rankMountainIron([], from, { now: 1 }), []);
});
