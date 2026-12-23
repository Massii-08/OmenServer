'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { lowHpStep, craftBlockedAtLowHp } = require('./lowhp');

// Cas mesurés le 22/10 : NethBot1/NethBot3 à 3,6-5,3 PV, food 13-14, rien en poche, aucun gain de la
// sortie nourriture — le planner relançait `furnace`/`crafting_table` en boucle jusqu'à la mort.

test('lowHpStep : PV au-dessus du seuil critique → ok (aucun impact sur un bot sain)', () => {
  assert.strictEqual(lowHpStep({ health: 20, food: 2 }), 'ok');
  assert.strictEqual(lowHpStep({ health: 6.01, threatDist: 2 }), 'ok');
  assert.strictEqual(lowHpStep({}), 'ok', 'santé inconnue : ne jamais bloquer sans donnée fiable');
});

test('lowHpStep : de quoi manger et pas de régénération → manger d’abord', () => {
  assert.strictEqual(lowHpStep({ health: 5, food: 13, hasFood: true, threatDist: 12 }), 'eat', 'hostile en vue mais pas collé : on mange');
  assert.strictEqual(lowHpStep({ health: 5, food: null, hasFood: true }), 'eat', 'faim inconnue : on mange');
});

test('lowHpStep : régénération en cours (food ≥ 18) → on ne mange pas, on attend', () => {
  assert.strictEqual(lowHpStep({ health: 5, food: 18, hasFood: true }), 'wait');
  assert.strictEqual(lowHpStep({ health: 5, food: 20 }), 'wait');
});

test('lowHpStep : eat_failed répété → on cesse d’essayer de manger (pas de spin)', () => {
  assert.strictEqual(lowHpStep({ health: 5, food: 13, hasFood: true, eatFails: 3, foodRunTriedRecently: true }), 'proceed');
});

test('lowHpStep : hostile collé et les PV peuvent remonter → se murer une fois, puis attendre tant qu’il est en vue', () => {
  assert.strictEqual(lowHpStep({ health: 4, food: 19, threatDist: 5 }), 'seal');
  assert.strictEqual(lowHpStep({ health: 4, food: 19, threatDist: 5, sealed: true }), 'wait');
  assert.strictEqual(lowHpStep({ health: 4, food: 19, threatDist: 12 }), 'wait');
});

// 23/12 — escp1/NethBot2 : 8,35 PV, faim 4, poche vide, un plastron à livrer : 44 `low_hp_recover` de 15 à 34 s de 33,67 à
// 44,43 min, tous `no_regen`, puis mort de faim. carteC9/NethBot2 : la même boucle, 5 min, sur `sticks` et `spare_sticks`.
test('lowHpStep : faim sous 18 et rien à manger → jamais d’attente ni de mur, quel que soit le seuil demandé', () => {
  for (const targetHp of [undefined, 6, 10, 12, 16]) {
    const s = { health: 5.5, food: 13, targetHp };
    assert.strictEqual(lowHpStep({ ...s, threatDist: 12 }), 'food_run', 'vu à 12 blocs, seuil ' + targetHp);
    assert.strictEqual(lowHpStep({ ...s, threatDist: 7 }), 'food_run', 'un mur ne rend aucun PV');
    assert.strictEqual(lowHpStep({ ...s, foodRunTriedRecently: true }), 'proceed');
    assert.strictEqual(lowHpStep({ ...s, threatDist: 12, foodRunTriedRecently: true }), 'proceed');
  }
  // Des bouchées qui ne passent pas valent une poche vide.
  assert.strictEqual(lowHpStep({ health: 5, food: 13, hasFood: true, eatFails: 3, threatDist: 9, foodRunTriedRecently: true }), 'proceed');
});

test('lowHpStep : un ennemi au contact → quatre secondes pour se défendre, pas une de plus', () => {
  const { LOWHP_CONTACT_WAIT_MS } = require('./lowhp');
  assert.ok(LOWHP_CONTACT_WAIT_MS <= 5000);
  const s = { health: 4, food: 13, threatDist: 3, foodRunTriedRecently: true };
  assert.strictEqual(lowHpStep({ ...s, waitedMs: 0 }), 'wait');
  assert.strictEqual(lowHpStep({ ...s, waitedMs: LOWHP_CONTACT_WAIT_MS }), 'proceed');
});

test('lowHpStep : affamé, rien en poche, personne en vue → sortie nourriture, puis on laisse crafter', () => {
  assert.strictEqual(lowHpStep({ health: 5.3, food: 13 }), 'food_run');
  assert.strictEqual(lowHpStep({ health: 5.3, food: 13, foodRunTriedRecently: true }), 'proceed');
  assert.strictEqual(lowHpStep({ health: 5.3, food: 13, threatDist: 40, foodRunTriedRecently: true }), 'proceed');
});

test('craftBlockedAtLowHp : garde l’intention de 0990f4c — pas de craft à PV critiques avec une menace', () => {
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 20, threatDist: 4 }), true);
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 20, threatDist: 14 }), true, 'les PV remontent : on laisse passer l’ennemi');
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 13, hasFood: true, threatDist: 14 }), true, 'de quoi manger d’abord');
  assert.strictEqual(craftBlockedAtLowHp({ health: 20, threatDist: 2 }), false);
  // Rien ne reviendra (carteC9/NethBot2 : `sticks` refusé 9 fois en 2 min) : seul un ennemi au contact interdit 0,1 s de fabrication.
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 13, threatDist: 14 }), false);
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 13, threatDist: 4 }), true);
  // Personne : fabriquer ne coûte rien, même avec de quoi manger ou des PV qui remontent (healFirstStep soigne avant le but).
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 13 }), false);
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 19 }), false);
  // Ni menace, ni nourriture, ni régénération, sortie déjà tentée : attendre ne rend rien.
  assert.strictEqual(craftBlockedAtLowHp({ health: 4.33, food: 13, foodRunTriedRecently: true }), false);
});

test('shelterCraftThrottled : un craft refusé (low_hp_skip) n est retenté qu une fois par minute', () => {
  const { shelterCraftThrottled, LOWHP_SKIP_RETRY_MS } = require('./lowhp');
  assert.strictEqual(LOWHP_SKIP_RETRY_MS, 60000);
  assert.strictEqual(shelterCraftThrottled({ blocked: true, lastSkipAt: 1000, now: 6000 }), true, '5 s après : on attend');
  assert.strictEqual(shelterCraftThrottled({ blocked: true, lastSkipAt: 1000, now: 61000 }), false, '1 min après : on retente');
  assert.strictEqual(shelterCraftThrottled({ blocked: false, lastSkipAt: 1000, now: 6000 }), false, 'PV remontés : craft tout de suite');
  assert.strictEqual(shelterCraftThrottled({ blocked: true, lastSkipAt: 0, now: 6000 }), false, 'jamais refusé : on essaie');
  assert.strictEqual(shelterCraftThrottled({ blocked: true, lastSkipAt: 9000, now: 6000 }), false, 'horloge à rebours : pas de gel');
});

// 24/10 — NethBot2 (session 606) : 1,1 PV, faim 13, `gift_batch_craft:low_hp_skip` ×16 en 10 min, puis mort.
test('isLowHpSkip : la raison PRÉFIXÉE d un craft refusé déclenche aussi la récupération', () => {
  const { isLowHpSkip } = require('./lowhp');
  assert.strictEqual(isLowHpSkip('low_hp_skip'), true);
  assert.strictEqual(isLowHpSkip('gift_batch_craft:low_hp_skip'), true);
  assert.strictEqual(isLowHpSkip('craft:no_table:low_hp_skip'), true);
  assert.strictEqual(isLowHpSkip('not_low_hp_skipped'), false);
  assert.strictEqual(isLowHpSkip('gift_batch_craft:no_recipe'), false);
  assert.strictEqual(isLowHpSkip(null), false);
});

test('lowHpStep : hostile COLLÉ et de quoi manger → se murer D ABORD, manger ensuite (jamais en plein combat)', () => {
  assert.strictEqual(lowHpStep({ health: 5, food: 13, hasFood: true, threatDist: 3 }), 'seal');
  assert.strictEqual(lowHpStep({ health: 5, food: 13, hasFood: true, threatDist: 3, sealed: true }), 'eat');
});

test('low_hp BRUT (garde PV de caveHunt, 24/10) : reconnu, et la récupération vise 12 PV', () => {
  const { isLowHpSkip, lowHpTargetFor, lowHpStep } = require('./lowhp');
  assert.strictEqual(isLowHpSkip('low_hp'), true);
  assert.strictEqual(isLowHpSkip('caveHunt:low_hp'), true);
  assert.strictEqual(isLowHpSkip('not_low_hp'), false);
  assert.strictEqual(lowHpTargetFor('low_hp'), 12);
  assert.strictEqual(lowHpTargetFor('low_hp_skip'), null);
  // 9 PV : pas « critique » (≤ 6), mais sous la garde de grotte → on récupère (manger / sortie nourriture)
  assert.strictEqual(lowHpStep({ health: 9, food: 10, hasFood: true }), 'ok');
  assert.strictEqual(lowHpStep({ health: 9, food: 10, hasFood: true, targetHp: 12 }), 'eat');
  assert.strictEqual(lowHpStep({ health: 9, food: 4, hasFood: false, targetHp: 12 }), 'food_run');
  assert.strictEqual(lowHpStep({ health: 12, food: 4, hasFood: false, targetHp: 12 }), 'ok');
});

test('lowHpStep sous terre : pas de mur sauf hostile collé à PV critiques (Massii 25/10)', () => {
  // un hostile à 5 blocs, PV critiques : sous terre on mange au lieu de se murer
  assert.strictEqual(lowHpStep({ health: 4, food: 13, hasFood: true, threatDist: 5, underground: true }), 'eat');
  assert.strictEqual(lowHpStep({ health: 4, food: 19, threatDist: 5, underground: true }), 'wait');
  // collé ET critique : l'urgence réelle reste permise
  assert.strictEqual(lowHpStep({ health: 4, food: 13, hasFood: true, threatDist: 2, underground: true }), 'seal');
  // garde de grotte (cible 12) à 9 PV, hostile collé : pas critique → pas de mur sous terre
  assert.strictEqual(lowHpStep({ health: 9, food: 13, hasFood: true, threatDist: 2, underground: true, targetHp: 12 }), 'eat');
  // en surface : inchangé
  assert.strictEqual(lowHpStep({ health: 4, food: 19, threatDist: 5, underground: false }), 'seal');
});

test('case close : le craft passe même à PV critiques (carteC3 : 8 min sans pioche) ; un monstre DANS la case le bloque', () => {
  const base = { health: 5.3, food: 13 };
  assert.strictEqual(craftBlockedAtLowHp({ ...base, threatDist: 1.2 }), true, 'à découvert, au contact');
  assert.strictEqual(craftBlockedAtLowHp({ ...base, cellSealed: true }), false);
  assert.strictEqual(craftBlockedAtLowHp({ ...base, cellSealed: true, threatDist: 1.2 }), false, 'derrière la paroi');
  assert.strictEqual(craftBlockedAtLowHp({ ...base, cellSealed: true, threatDist: 0.4 }), true);
  assert.strictEqual(craftBlockedAtLowHp({ ...base, cellSealed: false, threatDist: 5 }), true);
});
test('la nuit, sortie nourriture interdite : le craft n attend pas l aube ; un monstre au contact, si', () => {
  const s = { health: 5, food: 13, nightHold: true, underground: true };
  assert.strictEqual(craftBlockedAtLowHp(s), false);
  assert.strictEqual(craftBlockedAtLowHp({ ...s, threatDist: 10 }), false);
  assert.strictEqual(craftBlockedAtLowHp({ ...s, underground: false }), false);
  assert.strictEqual(craftBlockedAtLowHp({ ...s, threatDist: 3 }), true);
});
