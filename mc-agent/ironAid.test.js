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
  const p = plan({ mates: [M('NethBot2', need([C], 8))] });               // il a déjà de quoi : une d'avance (23/12, carteC13)
  assert.deepStrictEqual([p.pieces, p.need, p.spare], [[C], 8, true]);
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
  // Pièce prise : l'aidant n'a pas encore le fer → des lingots en renfort (23/12) ; il cuit → elle arrive, rien à doubler.
  assert.deepStrictEqual(plan({ mates: [other, M('NethBot2', need([C]))] }).pieces, []);
  const rich = Object.assign({}, other, { iron: 8, aidSince: T0 - 10000 });
  assert.strictEqual(plan({ mates: [rich, M('NethBot2', need([C]))] }), null);
  // conflit simultané : le plus petit nom garde, l'autre cède.
  const cur = { to: 'NethBot2', pieces: [C] };
  assert.strictEqual(plan({ current: cur, mates: [rich, M('NethBot2', need([C]))] }), null);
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

// ─── 23/12 (integ4) ─────────────────────────────────────────────────────────────────────────────
// La fin du test a changé le 23/12 : « je le laisse fondre » envoyait le donneur au diamant (135 min perdues sur 15 parties).
test('integ4 42.0 : 5 lingots en main, lui n a que du brut → je forge le casque ; du brut aussi : je le fais quand même', () => {
  const m = M('NethBot3', Object.assign(need([H], 9), { ingots: 0, iron: 9 }));
  const p = plan({ selfName: 'NethBot1', mates: [m], pocket: { ingots: 5 } });
  assert.deepStrictEqual([p.to, p.pieces], ['NethBot3', [H]]);
  const q = plan({ selfName: 'NethBot1', mates: [m], pocket: { raw: 5 } });
  assert.deepStrictEqual([q.pieces, q.need, q.ready], [[H], 5, false]);
  assert.strictEqual(plan({ selfName: 'NethBot1', mates: [Object.assign({}, m, { ingots: 5 })], pocket: { ingots: 5 } }).spare, true);
});

test('integ4 40.0 : la dernière pièce est prise par un aidant SANS fer → renfort en lingots ; il la tient depuis des minutes → en double', () => {
  const m = M('NethBot3', need([H]));
  const o = M('NethBot1', { aidTo: 'NethBot3', aidPieces: [H] });
  const p = plan({ selfName: 'NethBot2', mates: [m, o], pocket: { raw: 3 } });
  assert.deepStrictEqual([p.support, p.pieces, p.ingots, p.need, p.ready], [true, [], 5, 5, false]);
  assert.strictEqual(plan({ selfName: 'NethBot2', mates: [m, o], pocket: { ingots: 5 } }).ready, true);
  for (const q of [{ iron: 5 }, { aidHeld: true }]) {
    const at = (aidSince) => plan({ selfName: 'NethBot2', mates: [m, Object.assign({}, o, q, { aidSince })], pocket: {} });
    assert.strictEqual(at(T0 - 60000), null);
    const r = at(T0 - 200000);
    assert.deepStrictEqual([r.support, r.spare, r.pieces], [false, true, [H]]);
  }
  assert.deepStrictEqual(plan({ selfName: 'NethBot2', mates: [m, Object.assign({}, o, { iron: 5 })], pocket: {} }).pieces, [H], 'cinq bruts : rien ne cuit encore');
});

test('un renfort sans fer ne fait pas lâcher sa pièce au premier aidant (pas de va-et-vient)', () => {
  const m = M('NethBot3', need([H]));
  const helper = M('NethBot2', { aidTo: 'NethBot3', aidPieces: [], aidIngots: 5, aidSupport: true, aidHeld: false });
  assert.deepStrictEqual(plan({ selfName: 'NethBot1', mates: [m, helper], pocket: {} }).pieces, [H]);
});

test('une vraie pièce à faire passe avant un renfort', () => {
  const mates = [M('NethBot3', need([H])), M('NethBot1', { aidTo: 'NethBot3', aidPieces: [H] }), M('NethBot4', need([C]))];
  assert.strictEqual(plan({ selfName: 'NethBot2', mates, pocket: {} }).to, 'NethBot4');
});

test('hors de portée à pied mais bases voisines → plan gardé (rendez-vous)', () => {
  const m = M('NethBot1', Object.assign(need([C]), { x: 600, safe: { x: 40, y: 64, z: 0 } }));
  assert.strictEqual(plan({ mates: [m] }), null);
  assert.strictEqual(plan({ mates: [m], safe: { x: 0, y: 64, z: 0 } }).to, 'NethBot1');
});

test('retardataire : pièces annoncées laissées aux aidants tant qu il en manque d autres, doublées sinon', () => {
  const mates = [M('NethBot1', { aidTo: 'NethBot3', aidPieces: [C] }), M('NethBot2', { aidTo: 'NethBot9', aidPieces: [B] }),
    M('Mort', { aidTo: 'NethBot3', aidPieces: [H], at: T0 - 600000 })];
  const incoming = A.incomingPieces({ me: 'NethBot3', mates, missing: [H, C, B], now: T0 });
  assert.deepStrictEqual(incoming, [C]);
  assert.deepStrictEqual(A.leaveToHelpers({ missing: [H, C, B], incoming }), [C]);
  assert.deepStrictEqual(A.leaveToHelpers({ missing: [C], incoming }), []);
});

test('surplus remis avec la pièce : lingots puis brut, borné à son manque, ma réserve gardée', () => {
  assert.deepStrictEqual(A.surplusGift({ ingots: 4, raw: 6, reserve: 3, deficit: 20 }), { iron_ingot: 4, raw_iron: 3 });
  assert.deepStrictEqual(A.surplusGift({ ingots: 9, raw: 6, deficit: 5 }), { iron_ingot: 5 });
  assert.strictEqual(A.surplusGift({ ingots: 4, reserve: 3, deficit: 5 }), null);
  assert.strictEqual(A.surplusGift({ ingots: 9, deficit: 0 }), null);
});

test('chaîne : renfort → fondre ce que j ai, puis livrer des lingots, jamais de forge', () => {
  const ctx = (inv, ready) => ({ inv: Object.assign({}, PICK, inv), y: 16, worn: [H, C, L, B], ironAid: AID({ pieces: [], ingots: 5, need: 5, support: true, ready }) });
  assert.strictEqual(next(ctx({ raw_iron: 5 }, false)), next({ ...ctx({ raw_iron: 5 }, false), ironAid: AID({ pieces: [], ingots: 5, need: 5 }) }));
  assert.strictEqual(next(ctx({ iron_ingot: 5 }, true)), 'help_deliver');
});

test('un seul compte pour l aide : helpIronLeft vaut 0 exactement quand le fer du but est réuni', () => {
  for (const aid of [undefined, null, AID(), AID({ need: 4, pieces: [B] }), AID({ need: 0, ready: true }), AID({ pieces: [], ingots: 5, need: 5, support: true })]) {
    for (const [raw, ingots, furnaceIron] of [[0, 0, 0], [3, 0, 0], [2, 2, 0], [0, 0, 8], [4, 3, 1], [9, 0, 0]]) {
      const c = { inv: { ...PICK, raw_iron: raw, iron_ingot: ingots }, furnaceIron, y: 80, ironAid: aid, mountainIron: { key: 'k' } };
      assert.strictEqual(next(c) === 'help_mountain', G.helpIronLeft(c) > 0, JSON.stringify([aid, raw, ingots, furnaceIron]));
    }
  }
  assert.strictEqual(G.helpIronLeft({ inv: { raw_iron: 3 }, ironAid: AID() }), 5);
});

// 23/12, escp1 35.4 : jambières lancées à la base, jamais ramassées ; le donneur est reparti au diamant, le receveur n'a rien su.
test('giftLeftFor : la pièce au sol pour moi, encore utile et encore là, une seule fois', () => {
  const left = { to: 'moi', pieces: ['iron_leggings'], x: 88, y: 66, z: 20, at: T0 - 20000 };
  const at = (o = {}) => A.giftLeftFor({ me: 'moi', missing: ['iron_leggings', 'iron_boots'], now: T0, mates: [{ name: 'B', at: T0, left: { ...left, ...o } }] });
  assert.deepStrictEqual([at().from, at().pieces, at().x], ['B', ['iron_leggings'], 88]);
  assert.strictEqual(at({ to: 'autre' }), null);
  assert.strictEqual(at({ at: T0 - A.LEFT_TTL_MS }), null, 'elle a disparu');
  assert.strictEqual(at({ pieces: ['iron_helmet'] }), null, 'je l ai déjà');
  assert.strictEqual(A.giftLeftFor({ me: 'moi', missing: ['iron_leggings'], now: T0, done: new Set([left.at]), mates: [{ name: 'B', left }] }), null);
  assert.strictEqual(A.giftLeftFor({ me: 'moi', missing: [], now: T0, mates: null }), null);
});

test('leftRoute : à pied si c est près, par /home si elle est à ma base, rien si elle aura disparu', () => {
  const left = { x: 88, y: 66, z: 20, at: T0 };
  const r = (o) => A.leftRoute({ left, self: { x: 90, y: 66, z: 24 }, safe: { x: 94, y: 70, z: 31 }, now: T0, ...o });
  assert.strictEqual(r(), 'walk');
  assert.strictEqual(r({ self: { x: 167, y: 15, z: 5 } }), 'home');
  assert.strictEqual(r({ self: { x: 167, y: 15, z: 5 }, safe: null }), null);
  assert.strictEqual(r({ self: { x: 167, y: 15, z: 5 }, now: T0 + A.LEFT_TTL_MS - 8000 }), null);
  // Nu, de nuit : pas de traversée pour une pièce, le donneur reviendra.
  assert.deepStrictEqual([r({ bareNight: true }), r({ bareNight: true, self: { x: 110, y: 66, z: 24 }, safe: { x: 92, y: 68, z: 28 } }), r({ bareNight: true, self: { x: 167, y: 15, z: 5 }, safe: { x: 60, y: 66, z: 20 } })],
    ['walk', 'home', null]);
});

test('afterFail : trois échecs près de lui → on recommence dans la minute ; loin → une pause de 3 min au plus', () => {
  assert.deepStrictEqual(A.afterFail({ fails: 1, dist: 200 }), { waitMs: 5000 });
  const near = A.afterFail({ fails: 3, dist: 20 });
  assert.ok(near.waitMs <= 60000 && !near.restMs);
  assert.ok(A.afterFail({ fails: 3, dist: 200 }).restMs <= 180000);
});

// ─── LE DONNEUR NE LÂCHE PLUS (23/12, escp1/NethBot3 35,7) ───────────────────────────────────────
test('trois remises ratées : le même équipier reste servi, sa pièce prête ; à pièce égale en poche, un autre passe devant', () => {
  const rest = new Map([['NethBot1', T0 + 60000]]);
  const m = M('NethBot1', need([L, C]));
  const p = (mates, o = {}) => { const r = plan({ rest, pocket: { pieces: [L] }, mates, ...o }); return r && [r.to, r.pieces.join(), r.ready]; };
  assert.deepStrictEqual(p([m]), ['NethBot1', L, true]);
  assert.deepStrictEqual(p([m, M('NethBot2', need([B]))]), ['NethBot1', L, true]);          // la pièce en poche d'abord : on ne part pas miner
  const twin = M('NethBot2', need([L, C]));                                                 // même manque, même distance
  assert.deepStrictEqual(p([m, twin], { rest: null }), ['NethBot1', L, true]);
  assert.deepStrictEqual(p([m, twin]), ['NethBot2', L, true]);
  assert.deepStrictEqual(p([m, twin], { pocket: {} }), ['NethBot2', C, false]);
});

const raw = (miss, iron, ingots = 0) => Object.assign(need(miss, iron), { ingots });
test('aprp1/NethBot3 18,9 : 14 fers NON fondus chez lui, le plastron pris par l autre donneur → les jambières, pas le diamant', () => {
  const mates = [M('NethBot1', raw([H, C, L], 14)), M('NethBot2', { aidTo: 'NethBot1', aidPieces: [C], iron: 2 })];
  const r = plan({ mates });
  assert.deepStrictEqual([r.to, r.pieces, r.need, r.ready, r.deficit], ['NethBot1', [L], 7, false, 0]);
});

test('carteC9/NethBot3 39,9 : 2 pièces sur 4, 15 fers au four, personne d autre ne l aide → il reste', () => {
  assert.deepStrictEqual(plan({ mates: [M('NethBot2', raw([C, L], 15))] }).pieces, [C]);
  assert.deepStrictEqual(plan({ pocket: { raw: 8 }, mates: [M('NethBot2', raw([C, L], 15))] }).pieces, [C]);
  assert.strictEqual(plan({ mates: [M('NethBot2', raw([C, L], 15, 15))] }).spare, true, 'tout en lingots : il forge dans la minute, une d avance');
});

test('un équipier à qui il manque VRAIMENT du fer passe avant celui qui a son brut ; sans table, jamais un don de 0 lingot', () => {
  const mates = [M('NethBot1', raw([L], 7)), M('NethBot2', need([L, C], 0))];
  assert.strictEqual(plan({ mates }).to, 'NethBot2');
  const held = plan({ pocket: { pieces: [L] }, mates: [mates[0], M('NethBot2', need([H], 0))] });
  assert.deepStrictEqual([held.to, held.ready], ['NethBot1', true], 'une pièce prête se donne d abord');
  const r = plan({ noForge: true, mates: [mates[0]] });
  assert.deepStrictEqual([r.pieces, r.ingots, r.need, r.ready], [[], 7, 7, false]);
});

// 23/12, carteC13 16.80 : le plastron de NethBot1 « pris » par NethBot3 (aucun fer), 8 bruts chez NethBot1 : NethBot2 part au diamant
// à cinq blocs de la grappe qu'il allait miner. NethBot1 n'a son plastron qu'à 21.68 (four qui ne s'ouvre pas, donneur mort).
test('couvert n est pas porté : tant qu il lui manque une pièce, j en prépare une d avance ; libre seulement quand il porte tout', () => {
  const m = M('NethBot1', raw([C], 8));
  const other = (o) => M('NethBot3', Object.assign({ aidTo: 'NethBot1', aidPieces: [C], iron: 0 }, o));
  const as2 = (o) => plan(Object.assign({ selfName: 'NethBot2' }, o));
  const r = as2({ mates: [m, other()] });
  assert.deepStrictEqual([r.to, r.pieces, r.need, r.ready, r.support, r.spare], ['NethBot1', [C], 8, false, false, true]);
  // Un autre a la pièce, ou son fer au four : elle arrive, je suis libre. Sauf s'il est coincé, si je l'attends depuis des minutes (carteC15 : 10 min),
  // ou s'il n'a que du brut (carteE6 : 9 bruts et pas de charbon ; c'est le second donneur qui a équipé NethBot1).
  for (const o of [{ iron: 8, aidSince: T0 - 20000 }, { aidHeld: true }, { aidHeld: true, aidSince: T0 - 60000 }]) assert.strictEqual(as2({ mates: [m, other(o)] }), null, JSON.stringify(o));
  for (const o of [{ iron: 8, aidSince: T0 - 5 * 60000 }, { aidHeld: true, pinned: 'hurt' }, { aidHeld: true, sos: { at: T0, level: 1 } }, { iron: 7 }, { iron: 9 }]) {
    assert.deepStrictEqual(as2({ mates: [m, other(o)] }).pieces, [C], JSON.stringify(o));
  }
  assert.ok(as2({ mates: [M('NethBot1', need([C])), other({ iron: 5 })] }).support, 'le fer manque encore : du renfort d abord');
  assert.strictEqual(as2({ mates: [m, other({ aidHeld: true })], pocket: { pieces: [C] } }).ready, true, 'la mienne est prête : le premier arrivé la donne');
  assert.strictEqual(as2({ mates: [M('NethBot1'), M('NethBot3')] }), null, 'il porte tout');
  // Bornes : 25 min sans rien de neuf chez lui, ou l'équipe déjà passée au diamant (usure).
  const seen = (since, never) => ({ NethBot1: { key: C, since, never } });
  assert.strictEqual(as2({ mates: [M('NethBot1', need([C], 8))], seen: seen(T0 - A.STALE_IRON_MS + 1000) }).spare, true);
  assert.strictEqual(as2({ mates: [m, other({ aidHeld: true })], seen: seen(T0 - A.GIVE_UP_MS - 1) }), null);
  assert.strictEqual(as2({ latched: true, mates: [m, other()] }), null);
  assert.ok(as2({ latched: true, mates: [m, other()], seen: seen(T0, true) }));
});

test('pièce d avance : celle que ses lingots ne paient pas et que personne n a en main ; une vraie pièce manquante passe devant', () => {
  const rich = M('NethBot1', raw([H, L, C], 12, 12));                     // ses 12 lingots font le casque et les jambières
  assert.deepStrictEqual(plan({ mates: [M('NethBot1', raw([H, L, C], 20, 20))] }).pieces, [C], 'tout est payé : la plus chère');
  const h = (o) => M('NethBot2', Object.assign({ aidTo: 'NethBot1', aidPieces: [C], iron: 8, aidSince: T0 - 20000 }, o));
  assert.deepStrictEqual(plan({ mates: [M('NethBot1', raw([H, L, C], 20, 12)), h({ iron: 0, aidSince: 0 })] }).pieces, [C], 'promise sans un fer');
  assert.strictEqual(plan({ mates: [rich, h()] }), null);
  assert.strictEqual(plan({ mates: [M('NethBot1', raw([H, C], 13, 5)), h({ aidHeld: true })] }), null, 'il ne reste qu elle, et elle est faite');
  assert.deepStrictEqual(plan({ mates: [M('NethBot1', raw([L, C], 15, 3)), h({ aidHeld: true })] }).pieces, [L]);
  assert.strictEqual(plan({ mates: [rich, h(), M('NethBot4', need([B]))] }).to, 'NethBot4');
});

// dixu3 : NethBot1 a le plastron de NethBot2 en poche à 6,39 ; NethBot3, complet à 6,50, en refait un à 7,52. 34 doublons relevés, 22 min de second donneur.
test('deux donneurs, une seule pièce : le second en prend une autre, un autre équipier, ou rien ; à égalité un seul lâche', () => {
  const nb2 = (o) => M('NethBot2', raw([H, L, C], 21, 3), o);
  const nb1 = (o) => M('NethBot1', Object.assign({ aidTo: 'NethBot2', aidPieces: [C], aidHeld: true, aidSince: T0 - 90000 }, o));
  const as3 = (o) => plan(Object.assign({ selfName: 'NethBot3', pocket: { raw: 10 } }, o));
  assert.deepStrictEqual(as3({ mates: [nb2(), nb1()] }).pieces, [L], 'autre chose que le plastron');
  const paid = M('NethBot2', raw([H, L, C], 21, 12));                     // ses lingots font déjà le casque et les jambières
  assert.strictEqual(as3({ mates: [paid, nb1()] }), null);
  assert.strictEqual(as3({ mates: [paid, nb1()], current: { to: 'NethBot2', pieces: [L] } }), null, 'mes jambières ne lui manquent plus, je ne passe pas au plastron');
  // Le mien est déjà forgé : je le porte quand même, le premier arrivé le donne.
  assert.strictEqual(as3({ mates: [paid, nb1()], pocket: { pieces: [C] } }).ready, true);
  // Tous deux ont le fer au four pour la même pièce : un seul lâche, jamais les deux.
  const both = (me, him) => plan({ selfName: me, pocket: { cooking: 8 }, current: { to: 'NethBot2', pieces: [C] }, mates: [paid, M(him, { aidTo: 'NethBot2', aidPieces: [C], iron: 8, aidSince: T0 - 5000 })] });
  assert.deepStrictEqual([both('NethBot1', 'NethBot3').pieces, both('NethBot3', 'NethBot1')], [[C], null]);
});

// dixq1 11.54 : jambières remises à NethBot3 (7 lingots, casque et plastron manquants), le plastron annoncé par NethBot1 sans un fer.
// Son battement datait d'avant la remise : plan nul pendant une seconde, et le donneur au diamant (NethBot3 en 4/4 à 14.01).
test('juste après une remise : le plan se fait sur ce qu il lui reste, pas sur son ancien battement', () => {
  const m = M('NethBot3', raw([H, L, C], 7, 7));
  const o = M('NethBot1', { aidTo: 'NethBot3', aidPieces: [C], iron: 0 });
  const delivered = { NethBot3: { at: T0, pieces: [L], ingots: 0 } };
  const r = plan({ selfName: 'NethBot2', mates: [m, o], delivered, pocket: { raw: 3 } });
  assert.deepStrictEqual([r.to, r.support, r.ingots], ['NethBot3', true, 6], 'casque 5 + plastron 8, moins ses 7 lingots');
  // carteB13 18.50 : quatre lingots donnés pour son plastron, il en a quatre : payé, pas porté.
  const p = plan({ selfName: 'NethBot1', mates: [M('NethBot3', raw([C], 4, 4))], delivered: { NethBot3: { at: T0, pieces: [], ingots: 4 } } });
  assert.deepStrictEqual([p.pieces, p.spare], [[C], true]);
});

test('le receveur ne compte pas sur une pièce d avance : il forge la sienne, sauf si elle est déjà faite', () => {
  const inc = (o) => A.incomingPieces({ me: 'NethBot3', missing: [L, C], now: T0, mates: [M('NethBot1', Object.assign({ aidTo: 'NethBot3', aidPieces: [C] }, o))] });
  assert.deepStrictEqual([inc({}), inc({ aidSpare: true }), inc({ aidSpare: true, aidHeld: true })], [[C], [], [C]]);
});

test('ironToCook : son armure et la prochaine pièce de l équipe ; complet, celle qu il prépare, deux plastrons au plus', () => {
  const n = (o) => A.ironToCook(o);
  assert.strictEqual(n({ own: 12, team: 30 }), 20, 'un plastron de plus, pas les trente fers de l équipe');
  assert.strictEqual(n({ own: 12, team: 4 }), 16);
  assert.strictEqual(n({ own: 12 }), 12);
  assert.strictEqual(n({ own: 0, team: 30 }), 16);
  assert.strictEqual(n({ own: -3, team: 0, aid: 8 }), 5, 'une pièce d avance, trois lingots déjà là');
  assert.strictEqual(n({ own: -9, team: 8, aid: 8 }), 0);
  assert.strictEqual(n({}), 0);
});

test('teamIronNeed : ce qui manque aux autres, moins leur fer et celui des équipiers complets ; ni moi, ni un absent, ni un cartographe', () => {
  const n = (mates) => A.teamIronNeed({ selfName: 'NethBot3', mates, now: T0 });
  assert.strictEqual(n([M('NethBot1', need([H, C, L, B])), M('NethBot2', need([C], 3))]), 24 + 5);
  assert.strictEqual(n([M('NethBot1', need([C], 20)), M('NethBot2', need([L], 0))]), 7, 'le trop-plein de l un ne sert pas à l autre');
  assert.strictEqual(n([M('NethBot1', need([C], 0)), M('NethBot2', { armor: 4, missing: [], iron: 6 })]), 2);
  assert.strictEqual(n([M('NethBot3', need([C], 0)), M('MapBot1', Object.assign({ role: 'mapper' }, need([C], 0))), M('NethBot2', Object.assign(need([C], 0), { at: T0 - 10 * 60000 }))]), 0);
  assert.strictEqual(A.teamIronNeed({ selfName: 'x', now: T0 }), 0);
});

// 23/12, carteC7 55.6 → 59.8 : NethBot1 annonce jambières (7 fers), plastron (8), puis plastron et bottes (12). Le receveur voit neuf annonces.
test('une pièce que mon fer paie se finit : le fer trouvé en plus s y ajoute, il ne la remplace pas', () => {
  const m = M('NethBot2', need([B, H, L, C]));
  const go = (raw, ingots, current) => plan({ pocket: { raw, ingots }, current, mates: [m] });
  let p = go(7, 0, null);
  assert.deepStrictEqual(p.pieces, [L]);
  p = go(8, 0, p);
  assert.deepStrictEqual([p.pieces, p.need], [[L], 7], 'le huitième fer ne fait pas passer au plastron');
  assert.deepStrictEqual(go(12, 0, p).pieces, [L, H], 'de quoi en faire une deuxième : elle s ajoute');
  assert.deepStrictEqual(go(5, 7, p).pieces, [L], 'les lingots sont prêts : on forge, on n attend pas la suivante');
  assert.deepStrictEqual(plan({ pocket: { raw: 8 }, current: p, mates: [M('NethBot2', need([B, H, C]))] }).pieces, [C], 'il a eu ses jambières ailleurs');
});

test('deux donneurs sur la même pièce : celui qui l a en poche la garde, puis celui qui a le fer, puis le plus petit nom', () => {
  const m = M('NethBot2', need([H, C]));
  const other = (o) => M('NethBot1', { aidTo: 'NethBot2', aidPieces: [H], ...o });
  const me = (pocket, o) => plan({ pocket, current: { to: 'NethBot2', pieces: [H] }, mates: [m, other(o)] });
  assert.deepStrictEqual([me({ pieces: [H] }).pieces, me({ pieces: [H] }).ready], [[H], true], 'NethBot1 n a rien : je livre mon casque');
  assert.deepStrictEqual(me({ raw: 5 }).pieces, [H]);
  assert.deepStrictEqual(me({ raw: 5 }, { iron: 5 }).pieces, [C], 'à égalité, le nom');
  assert.deepStrictEqual(me({ raw: 5 }, { iron: 5, aidHeld: true }).pieces, [C]);
});

// 23/12, carteB13 16.5 et 17.24, dixp1 12.53 : le donneur continuait vers un équipier déjà servi.
test('ce que je porte ne lui sert plus : il a la pièce ; ou, pour des lingots, il a réuni son fer et je suis loin', () => {
  const now = 1e9;
  const m = (o) => Object.assign({ name: 'NethBot2', at: now - 1000, missing: ['iron_chestplate'], iron: 0 }, o);
  const moot = (o) => A.giftMoot(Object.assign({ now, dist: 60 }, o));
  assert.strictEqual(moot({ mate: m(), pieces: ['iron_chestplate'] }), false);
  assert.strictEqual(moot({ mate: m({ missing: ['iron_boots'] }), pieces: ['iron_chestplate'] }), true, 'il l a, il lui manque autre chose');
  assert.strictEqual(moot({ mate: m({ missing: ['iron_boots'] }), pieces: ['iron_chestplate', 'iron_boots'] }), false);
  assert.strictEqual(moot({ mate: m({ missing: [] }), ingots: 3 }), true);
  assert.strictEqual(moot({ mate: m({ iron: 8 }), ingots: 3 }), true, 'son fer suffit');
  assert.strictEqual(moot({ mate: m({ iron: 8 }), ingots: 3, dist: 10 }), false, 'à deux pas : cinq secondes, et il forge tout de suite');
  assert.strictEqual(moot({ mate: m({ iron: 5 }), ingots: 3 }), false);
  assert.strictEqual(moot({ mate: m({ iron: 8 }), pieces: ['iron_chestplate'] }), false, 'une pièce faite vaut mieux que son fer');
  assert.strictEqual(moot({ mate: m({ missing: [], at: now - 200000 }), ingots: 3 }), false, 'battement périmé : on ne sait pas');
  assert.strictEqual(moot({ mate: null, ingots: 3 }), false);
});
