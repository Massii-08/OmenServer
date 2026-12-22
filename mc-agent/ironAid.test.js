'use strict';
// Entraide fer (22/12) — valeurs des chronos ref1 / comb2 / comb3.
const test = require('node:test');
const assert = require('node:assert');
const A = require('./ironAid');
const G = require('./goals');

const T0 = 1_800_000_000_000;
const FULL = { armor: 4, worn: 4, missing: [], need: 0, ingots: 0, iron: 0 };
const M = (name, o = {}) => Object.assign({ name, role: 'worker', x: 50, y: 70, z: 0, at: T0 - 5000 }, FULL, o);
const need = (miss, iron = 0) => ({ armor: 4 - miss.length, worn: 4 - miss.length, missing: miss, ingots: iron, iron,
  need: miss.reduce((n, p) => n + A.COST[p], 0) });
const plan = (o) => A.planIronAid(Object.assign({ selfName: 'NethBot3', selfWorn: 4, self: { x: 0, y: 16, z: 0 }, now: T0, pocket: {} }, o));
const H = 'iron_helmet', C = 'iron_chestplate', L = 'iron_leggings', B = 'iron_boots';

test('pas d aide avant ma propre armure, ni si tout le monde est équipé', () => {
  assert.strictEqual(plan({ selfWorn: 3, mates: [M('NethBot2', need([C]))] }), null);
  assert.strictEqual(plan({ mates: [M('NethBot2')] }), null);
  assert.strictEqual(plan({ mates: [] }), null);
});

test('comb2 25.7 : 8 fers bruts en poche → le plastron, sans re-miner', () => {
  const r = plan({ pocket: { raw: 8 }, mates: [M('NethBot1', need([L, C], 0))] });
  assert.deepStrictEqual([r.to, r.pieces, r.need, r.ready], ['NethBot1', [C], 8, false]);
});

test('comb3 43.9 : il ne lui manque QU UNE pièce → exactement son prix, pas un stock de 8', () => {
  const r = plan({ mates: [M('NethBot2', need([L], 0))] });
  assert.deepStrictEqual([r.pieces, r.need], [[L], 7]);
});

test('le plus près de finir d abord ; son fer (brut compris) est déduit', () => {
  const r = plan({ mates: [M('NethBot1', need([B, H, L, C], 0)), M('NethBot2', need([H, C], 6))] });
  assert.deepStrictEqual([r.to, r.pieces], ['NethBot2', [C]]);          // il paie son casque, je prends le plastron
  assert.strictEqual(plan({ mates: [M('NethBot2', need([C], 8))] }), null);   // il a déjà de quoi
});

test('il a le fer mais ne forge rien depuis 6 min → son fer ne compte plus', () => {
  const seen = { NethBot2: { key: C, since: T0 - 7 * 60000 } };
  assert.strictEqual(plan({ seen, mates: [M('NethBot2', need([C], 8))] }).pieces[0], C);
});

test('dernière pièce, quelques lingots manquants et je les ai → lingots exacts', () => {
  const r = plan({ pocket: { ingots: 6 }, mates: [M('NethBot2', need([C], 5))] });
  assert.deepStrictEqual([r.pieces, r.ingots, r.need, r.ready], [[], 3, 3, true]);
});

test('pièce déjà forgée en poche → prêt à livrer', () => {
  const r = plan({ pocket: { pieces: [L] }, mates: [M('NethBot2', need([L, C]))] });
  assert.deepStrictEqual([r.pieces, r.ready, r.need], [[L], true, 0]);
});

test('deux aidants : jamais la même pièce', () => {
  const other = M('NethBot1', { aidTo: 'NethBot2', aidPieces: [C], aidIngots: 0 });
  assert.deepStrictEqual(plan({ mates: [other, M('NethBot2', need([L, C]))] }).pieces, [L]);
  assert.strictEqual(plan({ mates: [other, M('NethBot2', need([C]))] }), null);
  // conflit simultané : le plus petit nom garde, l'autre cède.
  const cur = { to: 'NethBot2', pieces: [C] };
  assert.strictEqual(plan({ current: cur, mates: [other, M('NethBot2', need([C]))] }), null);
  const later = M('NethBot4', { aidTo: 'NethBot2', aidPieces: [C] });
  assert.deepStrictEqual(plan({ current: cur, mates: [later, M('NethBot2', need([C]))] }).pieces, [C]);
});

test('juste livré : on n en refait pas une avant son prochain battement', () => {
  const m = M('NethBot2', need([C]));
  assert.strictEqual(plan({ delivered: { NethBot2: { at: T0, pieces: [C], ingots: 0 } }, mates: [m] }), null);
  assert.ok(plan({ delivered: { NethBot2: { at: m.at - 1, pieces: [C], ingots: 0 } }, mates: [m] }));
});

test('bornes : absent, cartographe, écarté, trop loin à pied', () => {
  const m = need([C]);
  assert.strictEqual(plan({ mates: [M('NethBot2', Object.assign({}, m, { at: T0 - 181000 }))] }), null);
  assert.strictEqual(plan({ mates: [M('MapBot1', Object.assign({}, m, { role: 'mapper' }))] }), null);
  assert.strictEqual(plan({ skip: new Map([['NethBot2', T0 + 1]]), mates: [M('NethBot2', m)] }), null);
  const far = M('NethBot2', Object.assign({}, m, { x: 900 }));
  assert.strictEqual(plan({ mates: [far] }), null);
  assert.ok(plan({ canTp: true, mates: [far] }));
});

test('phase diamant verrouillée : usure non, coéquipier nu ou jamais équipé oui', () => {
  const m = M('NethBot2', need([C]));
  assert.strictEqual(plan({ latched: true, mates: [m] }), null);
  assert.ok(plan({ latched: true, seen: { NethBot2: { key: C, since: T0, never: true } }, mates: [m] }));
  assert.ok(plan({ latched: true, mates: [M('NethBot2', need([H, L, C]))] }));
});

test('noteMates : jamais équipé, absent gardé, abandon après 25 min sans effet', () => {
  const m = M('NethBot2', need([C]));
  let r = A.noteMates({ mates: [m], now: T0, aiding: 'NethBot2' });
  assert.strictEqual(r.seen.NethBot2.never, true);
  r = A.noteMates({ seen: r.seen, mates: [], now: T0 + 1000 });
  assert.ok(r.seen.NethBot2);
  r = A.noteMates({ seen: r.seen, mates: [m], now: T0 + A.GIVE_UP_MS + 1, aiding: 'NethBot2' });
  assert.deepStrictEqual(r.giveUp, ['NethBot2']);
  const full = A.noteMates({ seen: r.seen, mates: [M('NethBot2')], now: T0 }).seen;
  assert.strictEqual(full.NethBot2.never, false);
  assert.strictEqual(A.noteMates({ seen: full, mates: [m], now: T0 }).seen.NethBot2.never, false);   // usure
  assert.strictEqual(A.noteMates({ mates: [m], now: T0, latched: true }).seen.NethBot2.never, false);
});

test('route — ref1 38.8 : donneur y=-31, receveur y=64 → /home safe puis à pied', () => {
  const self = { x: 60, y: -31, z: 24 }, mate = { x: 79, y: 64, z: 84 };
  assert.strictEqual(A.aidRoute({ self, mate, safe: { x: 40, y: 70, z: 40 } }), 'safe_walk');
  assert.strictEqual(A.aidRoute({ self, mate }), 'walk');
  assert.strictEqual(A.aidRoute({ self, mate, canTp: true }), 'tpa');
  assert.strictEqual(A.aidRoute({ self, mate, canTp: true, visibleDist: 10 }), 'hand');
  assert.strictEqual(A.aidRoute({ self, mate: { x: 900, y: 64, z: 0 } }), null);
});

test('don de voisinage : visible à ≤ 16 blocs, surplus réel, quantité exacte', () => {
  const mates = [M('NethBot2', need([C], 4))];
  const f = (o) => A.pickNearbyShare(Object.assign({ ingots: 10, need: 0, visible: { NethBot2: 9 }, mates, now: T0 }, o));
  assert.deepStrictEqual(f(), { to: 'NethBot2', amount: 4 });
  assert.strictEqual(f({ visible: {} }), null);                       // 2D ≤ 64 ne suffit plus
  assert.strictEqual(f({ visible: { NethBot2: 33 } }), null);
  assert.strictEqual(f({ need: 8 }), null);                           // mon besoin d'abord
});

// ─── La chaîne ───────────────────────────────────────────────────────
const next = (ctx) => { const g = G.firstUnmet(G.chainFor('iron_help'), ctx); return g && g.name; };
const AID = (o) => Object.assign({ to: 'NethBot1', pieces: [C], ingots: 0, need: 8, ready: false }, o);
const PICK = { stone_pickaxe: 1, coal: 4, furnace: 1 };

test('chaîne : comb2 25.7, 8 bruts à y=101 → fondre, forger, livrer (plus de descente)', () => {
  assert.strictEqual(next({ inv: { ...PICK, raw_iron: 8 }, y: 101, ironAid: AID() }), 'iron_surplus');
  assert.strictEqual(next({ inv: { ...PICK, iron_ingot: 8 }, y: 101, ironAid: AID() }), 'help_forge');
  assert.strictEqual(next({ inv: { ...PICK, iron_chestplate: 1 }, y: 101, ironAid: AID({ need: 0, ready: true }) }), 'help_deliver');
  assert.strictEqual(next({ inv: PICK, y: 101, ironAid: null }), null);
  assert.strictEqual(next({ inv: { ...PICK, raw_iron: 3 }, y: 101, ironAid: AID({ pieces: [B], need: 4 }) }), 'descend_y16');
  assert.strictEqual(next({ inv: { ...PICK, iron_ingot: 5 }, y: 60, ironAid: AID({ pieces: [], ingots: 3, need: 3, ready: true }) }), 'help_deliver');
});

test('enchaînement : le plan fait foi, null → diamant, undefined → comme avant', () => {
  const mates = [M('NethBot1', need([C]))];
  const f = (o) => G.chainAfterDone(Object.assign({ objective: 'iron_armor', steps: 5, mates, canTp: false, giftTarget: null, now: T0 }, o)).next;
  assert.strictEqual(f({ ironAid: AID() }), 'iron_help');
  assert.strictEqual(f({ ironAid: null }), 'diamond');
  assert.strictEqual(f({}), 'iron_help');
});
