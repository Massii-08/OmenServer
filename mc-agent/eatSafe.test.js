'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const E = require('./eatSafe');

test('healEatWanted : blessé (< 16) et faim < 18 → manger pour se soigner', () => {
  assert.strictEqual(E.healEatWanted({ health: 1.1, food: 13 }), true, 'NethBot2 session 606');
  assert.strictEqual(E.healEatWanted({ health: 15.9, food: 17 }), true);
  assert.strictEqual(E.healEatWanted({ health: 16, food: 13 }), false);
  assert.strictEqual(E.healEatWanted({ health: 5, food: 18 }), false, 'la régénération fait le travail');
  assert.strictEqual(E.healEatWanted({ health: 0, food: 10 }), false, 'mort');
  assert.strictEqual(E.healEatWanted({ health: 5 }), false, 'faim inconnue');
});

test('eatEffective : faim montée OU objet consommé ; rien → bouchée factice', () => {
  assert.strictEqual(E.eatEffective({ foodBefore: 17, foodAfter: 20 }), true);
  assert.strictEqual(E.eatEffective({ foodBefore: 17, foodAfter: 17, countBefore: 5, countAfter: 4 }), true);
  assert.strictEqual(E.eatEffective({ foodBefore: 17, foodAfter: 17, countBefore: 5, countAfter: 5 }), false, 'le porc à faim 17');
  assert.strictEqual(E.eatEffective({}), false);
});

test('itemCount : somme des piles du même nom', () => {
  assert.strictEqual(E.itemCount([{ name: 'beef', count: 3 }, { name: 'beef', count: 2 }, { name: 'bread', count: 1 }], 'beef'), 5);
  assert.strictEqual(E.itemCount(null, 'beef'), 0);
});

test('noEffectBackoffMs : 0 au premier raté, puis 15 s, 30 s, plafond 60 s', () => {
  assert.deepStrictEqual([0, 1, 2, 3, 4, 9].map(E.noEffectBackoffMs), [0, 0, 15000, 30000, 60000, 60000]);
});

test('eatLockWaitMs : un equip étranger attend la fin de la bouchée, le repas passe, jamais de gel', () => {
  assert.strictEqual(E.eatLockWaitMs({ lockUntil: 3000, now: 1000 }), 2000);
  assert.strictEqual(E.eatLockWaitMs({ lockUntil: 3000, now: 1000, isFood: true }), 0);
  assert.strictEqual(E.eatLockWaitMs({ lockUntil: 900, now: 1000 }), 0);
  assert.strictEqual(E.eatLockWaitMs({ lockUntil: 1e12, now: 1000 }), E.EAT_LOCK_MS, 'verrou absurde borné');
  assert.strictEqual(E.eatLockWaitMs({}), 0);
});

test('cookFirstWhenHurt : cuire d abord seulement si possible, libre, et PV ≥ 10', () => {
  assert.strictEqual(E.cookFirstWhenHurt({ health: 12, canCook: true, free: true }), true);
  assert.strictEqual(E.cookFirstWhenHurt({ health: 5, canCook: true, free: true }), false, 'en danger : le cru tout de suite');
  assert.strictEqual(E.cookFirstWhenHurt({ health: 12, canCook: true, free: false }), false, 'occupé : pas d attente');
  assert.strictEqual(E.cookFirstWhenHurt({ health: 12, canCook: false, free: true }), false);
});

// ─── PAS DE BOUCHÉE AU CONTACT (26/10) ─────────────────────────────────────────────────────────────
// NethBot3 en fer complet : `reflex eat` ×6 en 20 s, `reflex fight zombie`, `reflex eat`, puis
// `fight_last_stand hp:3.2` et mort — pendant la bouchée il ne frappe pas, le zombie collé l'achève.
const { combatEatBlocked, COMBAT_EAT_REACH } = require('./eatSafe');

test('combatEatBlocked : hostile à ≤ 3,5 blocs, armé → pas de bouchée', () => {
  assert.equal(COMBAT_EAT_REACH, 3.5);
  assert.equal(combatEatBlocked({ nearestDist: 2.3, health: 11, attackDamage: 6 }), true);
  assert.equal(combatEatBlocked({ nearestDist: 3.5, health: 18, attackDamage: 6 }), true);
});

test('combatEatBlocked : hostile plus loin ou absent → on mange', () => {
  assert.equal(combatEatBlocked({ nearestDist: 3.6, health: 11, attackDamage: 6 }), false);
  assert.equal(combatEatBlocked({ nearestDist: null, health: 11, attackDamage: 6 }), false);
  assert.equal(combatEatBlocked({ health: 11, attackDamage: 6 }), false);
});

test('combatEatBlocked : muré dans l\'abri → on mange même au contact', () => {
  assert.equal(combatEatBlocked({ nearestDist: 1.5, health: 11, attackDamage: 6, sealed: true }), false);
});

test('combatEatBlocked : PV ≤ 4 et aucun coup possible → on mange', () => {
  assert.equal(combatEatBlocked({ nearestDist: 2, health: 4, attackDamage: 0 }), false);      // pas d'arme
  assert.equal(combatEatBlocked({ nearestDist: 3.3, health: 3, attackDamage: 6 }), false);    // hors portée de coup
  // PV ≤ 4 mais armé ET à portée de coup : on finit le combat
  assert.equal(combatEatBlocked({ nearestDist: 2, health: 3.2, attackDamage: 6 }), true);
  // pas d'arme mais PV > 4 : on recule / on frappe, on ne mange pas
  assert.equal(combatEatBlocked({ nearestDist: 2, health: 9, attackDamage: 0 }), true);
});

test('shareConsume : deux déclencheurs au même instant = une seule bouchée, partagée', async () => {
  let calls = 0; let done;
  const bot = { consume() { calls++; return new Promise((r) => { done = r; }); } };
  const eating = E.shareConsume(bot);
  const a = bot.consume(); const b = bot.consume();
  assert.strictEqual(calls, 1);
  assert.strictEqual(eating(), true);
  assert.ok(bot._eatLockUntil > Date.now(), 'l arme attend la fin, quel que soit le mangeur');
  done('ok');
  assert.deepStrictEqual(await Promise.all([a, b]), ['ok', 'ok']);
  assert.strictEqual(eating(), false);
  assert.strictEqual(bot._eatLockUntil, 0);
  const c = bot.consume(); assert.strictEqual(calls, 2); done(); await c;
});

test('shareConsume : un échec est rendu à tous, puis on peut remanger', async () => {
  const bot = { consume: async () => { throw new Error('Food is full'); } };
  const eating = E.shareConsume(bot);
  await assert.rejects(bot.consume(), /full/);
  assert.strictEqual(eating(), false);
});

// 23/12 : 31 `no_effect` pour 52 `ate`. mineflayer 4.37.1 clôt consume() au premier set_slot venu (bloc ramassé), objet inchangé en main :
// le serveur, lui, mange encore ; on rengainait au milieu de la bouchée.
function eater({ endAt = 40, food = 14, count = 3 } = {}) {
  const bot = { health: 8, food, heldItem: { name: 'beef' }, items: [{ name: 'beef', count }] };
  bot.inventory = { items: () => bot.items };
  bot.consume = async () => {};                 // clos tout de suite, à tort
  if (endAt != null) setTimeout(() => { bot.food += 3; bot.items = [{ name: 'beef', count: count - 1 }]; }, endAt);
  return bot;
}
test('shareConsume : consume() clos trop tôt → on tient l aliment jusqu à la vraie fin', async () => {
  const bot = eater({ endAt: 400 }); const eating = E.shareConsume(bot);   // large : 40 ms se rataient sur une machine chargée
  const p = bot.consume();
  await new Promise((r) => setTimeout(r, 15));
  assert.strictEqual(eating(), true, 'bouchée encore en cours');
  assert.ok(bot._eatLockUntil > Date.now());
  await p;
  assert.strictEqual(bot.food, 17);
  assert.strictEqual(eating(), false);
});
test('shareConsume : aliment réellement rengainé, ou mort → on n attend pas', async () => {
  for (const cut of [(b) => { b.heldItem = { name: 'stone_sword' }; }, (b) => { b.health = 0; }]) {
    const bot = eater({ endAt: null }); E.shareConsume(bot);
    const t0 = Date.now(); const p = bot.consume(); cut(bot); await p;
    assert.ok(Date.now() - t0 < E.BITE_MAX_MS / 2);
  }
});
test('shareConsume : le serveur ne confirme jamais → attente bornée à une bouchée', async () => {
  const bot = eater({ endAt: null }); E.shareConsume(bot);
  const t0 = Date.now(); await bot.consume();
  assert.ok(Date.now() - t0 < E.BITE_MAX_MS + 3000);
});
