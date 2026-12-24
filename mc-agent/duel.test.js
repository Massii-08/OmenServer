'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('./duel');

test('swingPlan : la recharge de l arme tenue est respectée, même quand la cible revient à portée', () => {
  const base = { inRange: true, held: 'stone_sword', weapon: 'stone_sword', lastHitAt: 10000, eating: false, pendingAt: 0 };
  assert.strictEqual(D.swingPlan({ ...base, now: 10260 }), 'wait');   // banc 22/12 : coups à 105-359 ms, perdus
  assert.strictEqual(D.swingPlan({ ...base, now: 10640 }), 'hit');
  assert.strictEqual(D.swingPlan({ ...base, now: 10640, inRange: false }), 'wait');
  assert.strictEqual(D.swingPlan({ ...base, now: 10640, eating: true }), 'wait');
  assert.strictEqual(D.swingPlan({ ...base, now: 10640, pendingAt: 10600 }), 'wait');   // un coup est déjà en route
  assert.strictEqual(D.swingPlan({ ...base, now: 12000, pendingAt: 10600 }), 'hit');    // … mais jamais bloqué à vie
});

test('swingPlan : autre chose qu une arme en main → la ressortir, sauf pose de blocs en cours', () => {
  const base = { inRange: true, lastHitAt: 0, now: 10000, eating: false, pendingAt: 0 };
  assert.strictEqual(D.swingPlan({ ...base, held: 'cooked_beef', weapon: 'stone_sword' }), 'equip');
  assert.strictEqual(D.swingPlan({ ...base, held: 'stone_pickaxe', weapon: 'stone_sword' }), 'equip');
  assert.strictEqual(D.swingPlan({ ...base, held: 'cobblestone', weapon: 'stone_sword', busy: true }), 'wait');
  assert.strictEqual(D.swingPlan({ ...base, held: 'stone_pickaxe', weapon: null }), 'hit');   // pas d arme : la pioche
});

test('isDuelTool : outils et torches attendent la fin du duel ; arme, nourriture, blocs passent', () => {
  for (const n of ['stone_pickaxe', 'iron_shovel', 'torch', 'stone_axe']) assert.strictEqual(D.isDuelTool(n, 'stone_sword'), true, n);
  for (const n of ['stone_sword', 'cooked_beef', 'cobblestone', 'shield', undefined]) assert.strictEqual(D.isDuelTool(n, 'stone_sword'), false, String(n));
  assert.strictEqual(D.isDuelTool('stone_axe', 'stone_axe'), false);   // la hache est l arme
});

test('createDuelLock : actif tant qu un ennemi est au contact, relâché après, borné dans la durée', () => {
  const l = D.createDuelLock();
  assert.strictEqual(l.active(0), false);
  assert.strictEqual(l.touch(true, 1000), 'start');
  assert.strictEqual(l.active(1000), true);
  assert.strictEqual(l.touch(false, 1300), null);
  assert.strictEqual(l.active(1300), true);          // le zombie recule après un coup : toujours en duel
  assert.strictEqual(l.touch(true, 1500), null);
  assert.strictEqual(l.touch(false, 1500 + D.DUEL_LINGER_MS + 1), 'end');
  assert.strictEqual(l.active(1500 + D.DUEL_LINGER_MS + 1), false);
  // un ennemi visible mais jamais atteint ne gèle pas le travail
  assert.strictEqual(l.touch(true, 20000), 'start');
  let r = null, t = 20000;
  while (t <= 20000 + D.DUEL_MAX_MS + 200 && r !== 'end') { t += 100; r = l.touch(true, t); }
  assert.strictEqual(r, 'end');
  assert.strictEqual(l.touch(true, t + 1000), null);
  assert.strictEqual(l.active(t + 1000), false);
  assert.strictEqual(l.touch(true, t + D.DUEL_REST_MS + 1), 'start');
});

const flat = (over = {}) => (x, y, z) => over[`${x},${y},${z}`] || (y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });

test('backStepOk : recule sur du plat, jamais dans un trou, un mur, la lave ou l eau', () => {
  const me = { x: 0.5, y: 64, z: 0.5 }, foe = { x: 1.7, y: 64, z: 0.5 };
  assert.strictEqual(D.backStepOk(flat(), me, foe), true);
  assert.strictEqual(D.backStepOk(flat({ '-1,63,0': { name: 'air', boundingBox: 'empty' } }), me, foe), false);
  assert.strictEqual(D.backStepOk(flat({ '-1,64,0': { name: 'stone', boundingBox: 'block' } }), me, foe), false);
  assert.strictEqual(D.backStepOk(flat({ '-1,65,0': { name: 'stone', boundingBox: 'block' } }), me, foe), false);
  assert.strictEqual(D.backStepOk(flat({ '-1,64,0': { name: 'lava', boundingBox: 'empty' } }), me, foe), false);
  assert.strictEqual(D.backStepOk(flat({ '-1,63,0': { name: 'magma_block', boundingBox: 'block' } }), me, foe), false);
  assert.strictEqual(D.backStepOk(() => null, me, foe), false);
  assert.strictEqual(D.backStepOk(flat(), me, { x: 0.5, y: 64, z: 0.5 }), false);   // superposés : pas de direction
});

test('straightOk : course droite sur un tireur seulement si toute la ligne est plate et sûre', () => {
  const me = { x: 0.5, y: 64, z: 0.5 }, foe = { x: 8.5, y: 64, z: 0.5 };
  assert.strictEqual(D.straightOk(flat(), me, foe), true);
  assert.strictEqual(D.straightOk(flat({ '4,63,0': { name: 'air', boundingBox: 'empty' } }), me, foe), false);
  assert.strictEqual(D.straightOk(flat({ '4,63,0': { name: 'lava', boundingBox: 'empty' } }), me, foe), false);
  assert.strictEqual(D.straightOk(flat({ '4,64,0': { name: 'stone', boundingBox: 'block' } }), me, foe), false);
  assert.strictEqual(D.straightOk(flat(), me, { x: 8.5, y: 66, z: 0.5 }), false);
  assert.strictEqual(D.straightOk(flat(), me, { x: 30.5, y: 64, z: 0.5 }), false);
  assert.strictEqual(D.straightOk(flat({ '4,63,1': { name: 'lava', boundingBox: 'empty' } }), me, foe), false, 'lave à côté : le zigzag y mènerait');
});

test('roomBehind : combien de blocs libres dans le dos, tout droit', () => {
  const flat = (over = {}) => (x, y, z) => over[`${x},${y},${z}`] || (y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const me = { x: 0.5, y: 64, z: 0.5 }, foe = { x: 3.5, y: 64, z: 0.5 };
  assert.strictEqual(D.roomBehind(flat(), me, foe), 4);
  assert.ok(D.roomBehind(flat({ '-3,64,0': { name: 'stone', boundingBox: 'block' } }), me, foe) <= 2.6);
  assert.strictEqual(D.roomBehind(flat({ '-1,64,0': { name: 'stone', boundingBox: 'block' } }), me, foe), 0);
  assert.strictEqual(D.roomBehind(flat({ '-1,63,0': { name: 'air', boundingBox: 'empty' } }), me, foe), 0, 'une marche plus bas ne se descend pas à reculons');
  assert.strictEqual(D.roomBehind(() => null, me, foe), 0);
});

test('wantBackStep : seulement contre un marcheur collé', () => {
  assert.strictEqual(D.wantBackStep('zombie', 1.2), true);
  assert.strictEqual(D.wantBackStep('zombie', 2.8), false);
  assert.strictEqual(D.wantBackStep('skeleton', 1.2), false);
  assert.strictEqual(D.wantBackStep('creeper', 1.2), false);
});

test('wantBackStep : épée vide, on garde trois blocs ; prête, on le laisse arriver dessus', () => {
  assert.strictEqual(D.wantBackStep('zombie', 2.8, false), true);
  assert.strictEqual(D.wantBackStep('zombie', 2.8, true), false);
  assert.strictEqual(D.wantBackStep('zombie', 3.3, false), false);
  assert.strictEqual(D.wantBackStep('skeleton', 2.8, false), false);
});

// Paper : la recharge ne règle que les dégâts, un coup faible repousse autant ; mais pas deux fois en dix ticks.
test('shoveDue : il sera collé avant que l épée soit prête → le repousser tout de suite, au plus toutes les demi-secondes', () => {
  const o = { name: 'zombie', gap: 2, readyMs: 600, sinceHit: Infinity };
  assert.strictEqual(D.shoveDue(o), true);
  assert.strictEqual(D.shoveDue({ ...o, gap: 2.9, readyMs: 300 }), false, 'l épée sera prête avant lui');
  assert.strictEqual(D.shoveDue({ ...o, gap: 2.9, readyMs: 300, pace: 5.2 }), true, 'un bébé, non');
  assert.strictEqual(D.shoveDue({ ...o, sinceHit: 400 }), false, 'le coup ne le repousserait pas');
  assert.strictEqual(D.shoveDue({ ...o, gap: 1.2, sinceHit: 500, readyMs: 125 }), true);
  assert.strictEqual(D.shoveDue({ ...o, readyMs: 0 }), false, 'prête : un vrai coup');
  assert.strictEqual(D.shoveDue({ ...o, name: 'spider' }), false);
});

test('createDuelLock : un combat où l on touche n est jamais abandonné à 15 s', () => {
  const l = D.createDuelLock();
  let t = 1000;
  assert.strictEqual(l.touch(true, t), 'start');
  for (; t < 40000; t += 100) { if (t % 700 === 0) l.hit(t); assert.strictEqual(l.touch(true, t), null); assert.ok(l.active(t)); }
});

test('bilan du duel : à quelle distance il a été pris en main, et qui a frappé le premier', () => {
  const s = D.createDuelStats();
  s.start({ mob: 'zombie', hp: 20, now: 0, held: 'iron_sword', from: 6.123 });
  s.hit('stone_sword', 500); s.hp(8);
  const a = s.end({ hp: 8, now: 1000 });
  assert.strictEqual(a.from, 6.1); assert.strictEqual(a.first, 'me');
  s.start({ mob: 'zombie', hp: 20, now: 0 });
  s.hp(8); s.hit('stone_sword', 500);
  assert.strictEqual(s.end({ hp: 8, now: 1000 }).first, 'mob');
});

test('followRangeFor : on laisse venir un marcheur, on colle un tireur qui recule', () => {
  // GoalFollow ne rafraîchit la cible que si elle bouge de PLUS que la distance de suivi : à 2, un squelette qui
  // recule de 1 à 2 blocs laissait le bot planté à 4-5 blocs, sous les flèches et hors de portée d'épée.
  for (const n of ['skeleton', 'stray', 'bogged']) assert.strictEqual(D.followRangeFor(n), 1, n);
  assert.ok(D.followRangeFor('zombie') > D.followRangeFor('skeleton'));
  assert.strictEqual(D.followRangeFor('cow'), 2);
});

test('createDuelStats : bilan du duel (coups, armes, intervalle, PV)', () => {
  const s = D.createDuelStats();
  s.start({ mob: 'zombie', hp: 20, now: 1000, held: 'iron_shovel' });
  s.wait('range'); s.wait('range'); s.foes(3); s.foes(2);
  s.hit('stone_sword', 1100); s.hit('stone_sword', 1750); s.hit('stone_pickaxe', 1900);
  s.hp(16.7); s.hp(17.7); s.hp(14.4);
  s.dig(); s.back();
  assert.deepStrictEqual(s.end({ hp: 14.4, now: 4000 }), {
    mob: 'zombie', took_s: 3, hp0: 20, hp: 14.4, hits: { stone_sword: 2, stone_pickaxe: 1 }, min_gap_ms: 150,
    hurt: 2, lost: 6.6, digs_cut: 1, back: true,
    foes: 3, mob_held: 'iron_shovel', from: null, first: 'me', waits: { range: 2 },
  });
  assert.strictEqual(s.end({ hp: 14.4, now: 5000 }), null);
});

// ─── CIBLE HORS D ATTEINTE (23/12, carteB5/NethBot3 : 217 s pour 4 blocs, épée en main) ───────────────
test('swingPlan : ennemi hors de portée ou caché → l outil du travail reste en main', () => {
  const base = { inRange: false, held: 'stone_pickaxe', weapon: 'stone_sword', lastHitAt: 0, now: 10000 };
  assert.strictEqual(D.swingPlan({ ...base, near: false }), 'wait');
  assert.strictEqual(D.swingPlan({ ...base, near: true }), 'equip');
});

test('poursuite : but pris par un autre 2,5 s, ou caché 8 s sans approche → lâchée ; sinon jamais', () => {
  const run = (o, ms) => { const w = D.createChaseWatch(); let r = null; for (let t = 0; t <= ms && !r; t += 100) { const v = w.note({ id: 7, now: t, dist: 10, near: false, seen: true, ours: true, ...(typeof o === 'function' ? o(t) : o) }); if (v) r = [v, t]; } return r; };
  assert.deepStrictEqual(run({ ours: false }, 60000), ['goal_taken', D.CHASE_LOST_MS]);
  assert.deepStrictEqual(run({ seen: false }, 60000), ['hidden', D.CHASE_HIDDEN_MS]);
  assert.strictEqual(run({}, 60000), null, 'visible et poursuivi');
  assert.strictEqual(run({ ours: false, near: true }, 60000), null, 'au contact');
  assert.strictEqual(run((t) => ({ seen: false, dist: 60 - t / 1000 }), 40000), null, 'on s en rapproche');
  assert.strictEqual(run({ ours: false, held: true }, 60000), null, 'une fuite tient le but : elle décide');
  assert.strictEqual(run((t) => ({ ours: false, id: Math.floor(t / 2000) }), 20000), null, 'chaque cible a son délai');
});
