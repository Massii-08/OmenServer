'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { planksPlan, plankNeed, PLANKS_PER_LOG, LOG_RESERVE } = require('./planks');

// ─── planksPlan ───────────────────────────────────────────────────────────────────────────────
// L'inventaire de référence est celui mesuré sur world_mn14 : les 6 planches sont là, mais
// réparties sur 2 essences — aucune recette concrète du bouclier n'est satisfaite.

test('planksPlan : 3 oak + 3 birch pour 6 → convertit des bûches (les 6 planches ne suffisent PAS)', () => {
  const p = planksPlan({ oak_planks: 3, birch_planks: 3, oak_log: 30, iron_ingot: 1 }, 6);
  assert.equal(p.action, 'craft_planks');
  assert.equal(p.plankName, 'oak_planks');
  assert.equal(p.logName, 'oak_log');
  assert.equal(p.logs, 1, '3 planches + 1 bûche = 7 ≥ 6 : une seule bûche suffit');
});

test('planksPlan : une essence tient déjà le compte → rien à faire', () => {
  assert.deepEqual(planksPlan({ oak_planks: 6, birch_planks: 3, oak_log: 30 }, 6), { action: 'none' });
});

test('planksPlan : compte atteint par l\'essence la MOINS fournie en planches aussi', () => {
  assert.deepEqual(planksPlan({ birch_planks: 8, oak_log: 30 }, 6), { action: 'none' });
});

test('planksPlan : besoin nul → rien à faire', () => {
  assert.deepEqual(planksPlan({ oak_log: 30 }, 0), { action: 'none' });
});

test('planksPlan : zéro planche, que des bûches → 2 bûches pour 6 planches', () => {
  const p = planksPlan({ oak_log: 30 }, 6);
  assert.equal(p.action, 'craft_planks');
  assert.equal(p.logs, 2, 'ceil(6/4) = 2');
  assert.equal(p.perLog, PLANKS_PER_LOG);
});

// Le cas qui doit rester un ÉCHEC PROPRE : sans bûches, aucune conversion ne peut homogénéiser.
// C'est ce verdict que goals.js réutilise pour SAUTER le but au lieu de le retenter à l'infini.
test('planksPlan : planches mixtes SANS bûches → impossible/no_logs (pas de boucle)', () => {
  assert.deepEqual(planksPlan({ oak_planks: 3, birch_planks: 3, iron_ingot: 1 }, 6),
    { action: 'impossible', reason: 'no_logs' });
});

test('planksPlan : bûches insuffisantes pour combler l\'écart → impossible/no_logs', () => {
  // 1 oak + 1 bûche = 5 < 6, et la réserve interdirait de toute façon d'y toucher.
  assert.equal(planksPlan({ oak_planks: 1, oak_log: 1 }, 6).action, 'impossible');
});

// RÉSERVE — les bûches BRUTES sont l'input du charbon de bois (smeltCharcoalGoal veut count+1
// bûches). On ne descend jamais sous LOG_RESERVE pour homogénéiser des planches.
test('planksPlan : la réserve de bûches est respectée → impossible/reserve', () => {
  const p = planksPlan({ oak_planks: 3, birch_planks: 3, oak_log: 2 }, 6);
  assert.deepEqual(p, { action: 'impossible', reason: 'reserve' });
  assert.equal(LOG_RESERVE, 2);
});

test('planksPlan : réserve désactivable → le plan repasse', () => {
  const p = planksPlan({ oak_planks: 3, birch_planks: 3, oak_log: 2 }, 6, { logReserve: 0 });
  assert.equal(p.action, 'craft_planks');
  assert.equal(p.logs, 1);
});

test('planksPlan : la réserve compte TOUTES les bûches, pas seulement l\'essence convertie', () => {
  // 1 seule bûche d'oak, mais 10 de bouleau à côté : le stock global reste largement au-dessus.
  const p = planksPlan({ oak_planks: 3, oak_log: 1, birch_log: 10 }, 6);
  assert.equal(p.action, 'craft_planks');
  assert.equal(p.logName, 'oak_log', 'oak ne coûte qu\'1 bûche (3 déjà en poche), bouleau en coûterait 2');
});

test('planksPlan : choix DÉTERMINISTE (le moins de bûches, puis ordre alpha)', () => {
  // acacia part de 0 (2 bûches), oak part de 4 (1 bûche) → oak gagne.
  const p = planksPlan({ oak_planks: 4, acacia_log: 30, oak_log: 30 }, 6);
  assert.equal(p.plankName, 'oak_planks');
  // à coût égal (0 planche des deux côtés), l'ordre alphabétique tranche → même verdict
  // pour les 5 ouvriers qui calculent chacun de leur côté.
  const q = planksPlan({ acacia_log: 30, oak_log: 30 }, 6);
  assert.equal(q.plankName, 'acacia_planks');
});

test('planksPlan : bois du Nether (crimson_stem) reconnu comme source', () => {
  const p = planksPlan({ crimson_stem: 30 }, 6);
  assert.equal(p.action, 'craft_planks');
  assert.equal(p.plankName, 'crimson_planks');
  assert.equal(p.logName, 'crimson_stem');
});

// minecraft-data 1.21.4 ne porte AUCUNE recette depuis les variantes écorcées / `_wood` :
// les proposer ferait promettre au prédicat un craft que la skill ne sait pas exécuter.
test('planksPlan : `_wood` et `stripped_*` NE SONT PAS des sources (aucune recette en data)', () => {
  assert.deepEqual(planksPlan({ oak_planks: 3, oak_wood: 30 }, 6), { action: 'impossible', reason: 'no_logs' });
  assert.deepEqual(planksPlan({ oak_planks: 3, stripped_oak_log: 30 }, 6), { action: 'impossible', reason: 'no_logs' });
});

// Seul item du registre 1.21.4 en `_log`/`_stem` qui n'ouvre sur aucune essence. Le proposer
// ferait promettre au but un craft impossible → boucle. Balayage complet du registre en garde-fou.
test('planksPlan : `mushroom_stem` n\'est PAS du bois (aucun mushroom_planks)', () => {
  assert.deepEqual(planksPlan({ mushroom_stem: 64 }, 6), { action: 'impossible', reason: 'no_logs' });
});

test('planksPlan : toute source proposée mène à une essence RÉELLE (registre 1.21.4 entier)', () => {
  const registry = require('prismarine-registry')('1.21.4');
  const orphelines = Object.keys(registry.itemsByName)
    .map((n) => planksPlan({ [n]: 64 }, 6))
    .filter((p) => p.action === 'craft_planks' && !registry.itemsByName[p.plankName])
    .map((p) => p.plankName);
  assert.deepEqual(orphelines, [], 'essences proposées sans item de planches : ' + orphelines.join(' '));
});

test('planksPlan : inventaire absent/vide → impossible, jamais de crash', () => {
  assert.equal(planksPlan(undefined, 6).action, 'impossible');
  assert.equal(planksPlan({}, 6).action, 'impossible');
});

test('planksPlan : comptes nuls ou négatifs ignorés', () => {
  assert.deepEqual(planksPlan({ oak_planks: 0, oak_log: 0 }, 6), { action: 'impossible', reason: 'no_logs' });
});

// ─── plankNeed ────────────────────────────────────────────────────────────────────────────────

test('plankNeed : bouclier (6 planches + 1 lingot) avec le lingot en poche → 6', () => {
  const delta = [{ name: 'pale_oak_planks', count: -6 }, { name: 'iron_ingot', count: -1 }, { name: 'shield', count: 1 }];
  assert.equal(plankNeed(delta, { iron_ingot: 1, oak_planks: 3, birch_planks: 3 }), 6);
});

// Sans lingot, convertir du bois ne débloquerait RIEN : on ne brûle pas de bûches pour rien.
test('plankNeed : autre ingrédient manquant → 0 (l\'échec ne vient pas des planches)', () => {
  const delta = [{ name: 'pale_oak_planks', count: -6 }, { name: 'iron_ingot', count: -1 }, { name: 'shield', count: 1 }];
  assert.equal(plankNeed(delta, { oak_planks: 3, birch_planks: 3 }), 0);
});

test('plankNeed : table de craft (4 planches) et bâtons (2 planches)', () => {
  assert.equal(plankNeed([{ name: 'oak_planks', count: -4 }, { name: 'crafting_table', count: 1 }], {}), 4);
  assert.equal(plankNeed([{ name: 'oak_planks', count: -2 }, { name: 'stick', count: 4 }], {}), 2);
});

test('plankNeed : pioche bois → 3 planches quand les bâtons sont là, 0 sinon', () => {
  const delta = [{ name: 'oak_planks', count: -3 }, { name: 'stick', count: -2 }, { name: 'wooden_pickaxe', count: 1 }];
  assert.equal(plankNeed(delta, { stick: 4 }), 3);
  assert.equal(plankNeed(delta, { stick: 1 }), 0);
});

// Garde-fou anti-récursion : la recette des planches elle-même ne CONSOMME pas de planches
// (elle en produit) → plankNeed rend 0, donc l'homogénéisation ne peut pas s'auto-appeler.
test('plankNeed : la recette des planches elle-même → 0 (pas de récursion)', () => {
  assert.equal(plankNeed([{ name: 'oak_log', count: -1 }, { name: 'oak_planks', count: 4 }], { oak_log: 30 }), 0);
});

test('plankNeed : recette sans planches → 0', () => {
  assert.equal(plankNeed([{ name: 'cobblestone', count: -3 }, { name: 'stick', count: -2 }], { cobblestone: 9, stick: 4 }), 0);
});

test('plankNeed : delta absent → 0, jamais de crash', () => {
  assert.equal(plankNeed(undefined, {}), 0);
  assert.equal(plankNeed([], undefined), 0);
});

// ─── bois de la pioche en diamant (25/12) ─────────────────────────────────────────────────────

const { sticksLeftIn, tableAndSticks, spareSticks } = require('./planks');
const { planIntermediates } = require('./craftPlan');

test('sticksLeftIn : deux planches de la MÊME essence font quatre bâtons, une bûche en vaut quatre', () => {
  assert.equal(sticksLeftIn({ oak_planks: 1 }, true), 0, 'la planche du fond (carte 2, bot 1)');
  assert.equal(sticksLeftIn({ oak_planks: 1, birch_planks: 1 }, true), 0);
  assert.equal(sticksLeftIn({ oak_planks: 2, birch_planks: 3 }, true), 8);
  assert.equal(sticksLeftIn({ oak_log: 1 }, true), 8);
  assert.equal(sticksLeftIn({ stripped_oak_log: 3, mushroom_stem: 2, stick: 9 }, true), 0, 'rien de tout ça ne se débite');
});

test('sticksLeftIn sans table : une fournée, et quatre planches d une essence restent pour elle', () => {
  assert.deepEqual([{ oak_log: 1 }, { oak_planks: 5 }, { oak_planks: 4, birch_planks: 3 }].map((inv) => sticksLeftIn(inv, false)), [0, 0, 0]);
  assert.deepEqual([{ oak_log: 2 }, { oak_planks: 6 }, { oak_log: 1, birch_log: 1 }, { oak_log: 9 }].map((inv) => sticksLeftIn(inv, false)), [4, 4, 4, 4]);
});

// Le prédicat et le craft doivent être d'accord : un but dû que le craft refuse (`no_wood:planks`) arme un trajet au bois.
test('sticksLeftIn : ce qu il promet, le plan de craft le fait, poche par poche et quelle que soit l essence servie', () => {
  const craftOnce = (pocket, order) => {
    const plan = planIntermediates('stick', pocket, { count: 1 });
    if (!plan.ok) return null;
    const inv = { ...pocket };
    for (const s of plan.steps) { inv[s.name.replace('_planks', '_log')] -= s.count; inv[s.name] = (inv[s.name] || 0) + 4 * s.count; }
    inv[order.find((b) => inv[b + '_planks'] >= 2) + '_planks'] -= 2;                 // bot.craft : la première recette qui passe
    return inv;
  };
  let seen = 0;
  for (const order of [['oak', 'birch'], ['birch', 'oak']]) {
    for (let ol = 0; ol <= 2; ol++) for (let op = 0; op <= 7; op++) for (let bl = 0; bl <= 2; bl++) for (let bp = 0; bp <= 7; bp++) {
      const inv = { oak_log: ol, oak_planks: op, birch_log: bl, birch_planks: bp }, why = JSON.stringify(inv);
      let made = 0, p = inv;
      while ((p = craftOnce(p, order))) made += 4;
      assert.equal(sticksLeftIn(inv, true), made, why);
      if (sticksLeftIn(inv, false) > 0) {
        const after = craftOnce(inv, order);
        assert.ok(after && planIntermediates('crafting_table', after, { count: 1 }).ok, 'la table reste faisable : ' + why);
        seen++;
      }
    }
  }
  assert.ok(seen > 500, 'cas sans table : ' + seen);
});

test('tableAndSticks : une table si aucune, et quatre bâtons', () => {
  const ok = [[{ stick: 4 }, true], [{ stick: 2, oak_planks: 2 }, true], [{ oak_log: 1 }, true], [{ oak_log: 2 }, false], [{ stick: 4, oak_log: 1 }, false], [{ oak_planks: 6 }, false]];
  const short = [[{ stick: 3 }, true], [{ stick: 2, oak_planks: 1 }, true], [{ stick: 9 }, false], [{ oak_log: 1 }, false], [{ stick: 3, oak_planks: 4 }, false], [{}, true]];
  for (const [inv, table] of ok) assert.equal(tableAndSticks(inv, table, 4), true, JSON.stringify(inv));
  for (const [inv, table] of short) assert.equal(tableAndSticks(inv, table, 4), false, JSON.stringify(inv));
});

test('spareSticks : deux bâtons gardés pour la pioche en diamant, fabricables compris ; une fois faite, plus de réserve', () => {
  assert.equal(spareSticks({ stick: 2 }, true), 0);
  assert.equal(spareSticks({ stick: 1 }, true), -1);
  assert.equal(spareSticks({ stick: 2, oak_planks: 2 }, true), 4);
  assert.equal(spareSticks({ stick: 1, oak_log: 1 }, false), -1, 'la bûche est pour la table');
  assert.equal(spareSticks({ diamond_pickaxe: 1 }, true), Infinity);
  assert.equal(spareSticks({ netherite_pickaxe: 1, stick: 1 }, false), Infinity);
});
