'use strict';
// CÂBLAGE de la file de craft (fix 20/10). Mesuré (NethBot2, session 278) : t1_sword craft_failed ×2 +
// craft_no_effect ×2 et crafting_table craft_no_effect, tous en plein combat ou juste après un /tpa de
// squad tiré pendant le craft. On exécute le VRAI texte de craftSmart / craftCombatNow /
// craftMatterSummary dans un bac à sable `vm` strict (piège #56 : un identifiant hors niveau module lève ici).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { isFleeHostile } = require('./skills/fleeFrom');
const { NEUTRAL_NO_PROVOKE } = require('./survival');
const homewarp = require('./homewarp');
const { FOODS, EMERGENCY_FOODS } = require('./reflexes');
const lowhp = require('./lowhp');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const constSrc = (name) => grab(new RegExp(`^const ${name} = [^;]+;`, 'm'), `const ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

const zombie = (dx) => ({ name: 'zombie', kind: 'Hostile mobs', position: { x: dx, y: 70, z: 0 }, isValid: true });

function sandbox({ entities = [], raw } = {}) {
  const clock = { t: 0 };
  const sb = {
    events: [], log: [], clock,
    _auraEmit(type, payload) { sb.events.push(Object.assign({ type }, payload)); },
    Date: { now: () => clock.t },
    sleep: async (ms) => { clock.t += ms; },
    setTimeout, clearTimeout, Promise,
    isFleeHostile, NEUTRAL_NO_PROVOKE, homewarp, FOODS, EMERGENCY_FOODS,
    craftBlockedAtLowHp: lowhp.craftBlockedAtLowHp, LOWHP_FOOD_RUN_TTL_MS: lowhp.LOWHP_FOOD_RUN_TTL_MS,
    LOWHP_HIDDEN_DIST: lowhp.LOWHP_HIDDEN_DIST, LOWHP_THREAT_RADIUS: lowhp.LOWHP_THREAT_RADIUS,
    bot: {
      entity: { position: { x: 0, y: 70, z: 0 } },
      entities: Object.fromEntries(entities.map((e, i) => [i, e])),
      pvp: { target: null },
      health: 20,
      inventory: { items: () => [{ name: 'birch_planks', count: 1 }, { name: 'acacia_planks', count: 1 }, { name: 'dirt', count: 5 }], emptySlotCount: () => 0 },
    },
    _craftSmartRaw: raw || (async (a) => { sb.log.push('start:' + a.name); await Promise.resolve(); sb.log.push('end:' + a.name); return { ok: true }; }),
  };
  vm.createContext(sb);
  for (const c of ['CRAFT_QUEUE_MAX_WAIT_MS', 'CRAFT_COMBAT_WAIT_MS', 'CRAFT_COMBAT_RADIUS']) run(sb, constSrc(c));
  for (const l of ['_craftTail', '_craftDepth', '_lowHpFoodRunAt']) run(sb, letSrc(l));
  for (const f of ['craftCombatNow', 'craftMatterSummary', 'lowHpSignals', 'craftLowHpBlocked', 'craftSmart']) run(sb, fnSrc(f));
  return sb;
}

test('craftSmart : deux crafts concurrents (planner + filet à minuterie) sont SÉRIALISÉS', async () => {
  let releaseA;
  const sb = sandbox({
    raw: async (a) => {
      sb.log.push('start:' + a.name + ':' + run(sb, '_craftDepth'));
      if (a.name === 'A') await new Promise((r) => { releaseA = r; });
      sb.log.push('end:' + a.name);
      return { ok: true };
    },
  });
  const pa = run(sb, "craftSmart({ name: 'A' })");
  const pb = run(sb, "craftSmart({ name: 'B' })");
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(sb.log, ['start:A:1'], 'B attend la fin de A');
  releaseA();
  await pa; await pb;
  assert.deepStrictEqual(sb.log, ['start:A:1', 'end:A', 'start:B:1', 'end:B']);
  assert.strictEqual(run(sb, '_craftDepth'), 0);
});

test('craftSmart : zombie à 3 blocs → attend (borné 8 s) puis crafte + craft_deferred ; zombie à 9 → crafte tout de suite', async () => {
  const sb = sandbox({ entities: [zombie(3)] });
  const r = await run(sb, "craftSmart({ name: 'stone_sword' })");
  assert.strictEqual(r.ok, true);
  const ev = sb.events.find((e) => e.type === 'craft_deferred');
  assert.ok(ev && ev.name === 'stone_sword' && ev.waited_ms >= 8000 && ev.combat === true, JSON.stringify(ev));
  const sb2 = sandbox({ entities: [zombie(9)] });
  await run(sb2, "craftSmart({ name: 'stone_sword' })");
  assert.ok(!sb2.events.some((e) => e.type === 'craft_deferred'));
  assert.strictEqual(sb2.clock.t, 0);
});

test('craftSmart : combat pvp en cours → attend qu il finisse', async () => {
  const sb = sandbox({});
  sb.bot.pvp.target = { id: 9 };
  const orig = sb.sleep;
  sb.sleep = async (ms) => { await orig(ms); if (sb.clock.t >= 1500) sb.bot.pvp.target = null; };
  await run(sb, "craftSmart({ name: 'stick' })");
  const ev = sb.events.find((e) => e.type === 'craft_deferred');
  assert.ok(ev && ev.combat === false && ev.waited_ms === 1500, JSON.stringify(ev));
});

test('craftSmart : échec → craft_fail_ctx avec la matière PAR ESSENCE et les cases vides ; jamais bloqué si le craft lève', async () => {
  const sb = sandbox({ raw: async () => ({ ok: false, reason: 'no_recipe' }) });
  const r = await run(sb, "craftSmart({ name: 'stick' })");
  assert.strictEqual(r.reason, 'no_recipe');
  const ev = sb.events.find((e) => e.type === 'craft_fail_ctx');
  assert.ok(ev, 'event attendu');
  assert.deepStrictEqual({ ...ev.mat }, { birch_planks: 1, acacia_planks: 1 });
  assert.strictEqual(ev.empty, 0);
  const sb2 = sandbox({ raw: async () => { throw new Error('boom'); } });
  await assert.rejects(() => run(sb2, "craftSmart({ name: 'x' })"));
  assert.strictEqual(run(sb2, '_craftDepth'), 0, 'compteur rendu même sur exception');
  await assert.rejects(() => run(sb2, "craftSmart({ name: 'y' })"), 'la file n est pas bloquée : le craft suivant s exécute');
});

// PV CRITIQUES (fix 21/10, veille autonome, NethBot3 session-94) : craft torche déféré 2,5 s pendant
// un combat à 4,33 PV, exécuté dès que le combat redevient momentanément faux → mort ~500 ms après
// (crafter coupe l'aura, cf. test ci-dessous). Aucun craft ne doit partir à PV critiques (≤6, seuil
// homewarp.IMMINENT_HP), ni au départ, ni après un différé où les PV auraient chuté entre-temps.
test('craftSmart : PV critiques et un ennemi en vue → craft SKIPPÉ (ni au départ, ni après un différé)', async () => {
  const sb = sandbox({ entities: [zombie(10)] });
  sb.bot.health = 4.5;
  const r = await run(sb, "craftSmart({ name: 'torch' })");
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'low_hp_skip');
  assert.strictEqual(sb.log.length, 0, 'le craft RAW n a jamais démarré');
  const ev = sb.events.find((e) => e.type === 'craft_skipped_low_hp');
  assert.ok(ev && ev.name === 'torch' && ev.health === 4.5, JSON.stringify(ev));
  assert.strictEqual(run(sb, '_craftDepth'), 0, 'compteur rendu même sur skip');

  // Les PV chutent à critique PENDANT le différé combat (démarre à 20, un zombie à 3 blocs force
  // l attente) : le craft ne doit PAS partir juste parce que le combat s est arrêté avant les PV.
  const sb2 = sandbox({ entities: [zombie(3)] });
  const origSleep = sb2.sleep;
  sb2.sleep = async (ms) => { await origSleep(ms); if (sb2.clock.t >= 1000) sb2.bot.health = 5; };
  const r2 = await run(sb2, "craftSmart({ name: 'torch' })");
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.reason, 'low_hp_skip');
  assert.strictEqual(sb2.log.length, 0);
});

test('craftSmart : PV sains → aucun impact (non-régression)', async () => {
  const sb = sandbox({});
  sb.bot.health = 20;
  const r = await run(sb, "craftSmart({ name: 'torch' })");
  assert.strictEqual(r.ok, true);
  assert.ok(!sb.events.some((e) => e.type === 'craft_skipped_low_hp'));
});

test('craftItem : les mains ne sont prises que le temps des clics, et pas au milieu d un duel', async () => {
  const sb = sandbox({ raw: async () => { sb.log.push('trajet:' + run(sb, '_craftHands')); return run(sb, "craftItem(bot, { name: 'stick' })"); } });
  let duel = 3;
  sb._auraBusy = false;
  sb.duelActive = () => duel > 0 && duel-- > 0;
  sb.craftClicks = async (b, a) => { sb.log.push('clics:' + run(sb, '_craftHands') + ':' + duel); if (a.name === 'raté') throw new Error('boom'); return { ok: true }; };
  run(sb, letSrc('_craftHands')); run(sb, fnSrc('craftHands')); run(sb, fnSrc('craftItem'));
  await run(sb, "craftSmart({ name: 'stick' })");
  assert.deepStrictEqual(sb.log, ['trajet:0', 'clics:1:0'], 'le duel finit, puis on clique');
  assert.strictEqual(run(sb, '_craftHands'), 0);
  await assert.rejects(() => run(sb, "craftItem(bot, { name: 'raté' })"));
  assert.strictEqual(run(sb, '_craftHands'), 0, 'rendues même sur exception');
  sb.duelActive = () => true;                              // un duel sans fin : borné, la fabrication part
  const t = sb.clock.t;
  await run(sb, "craftItem(bot, { name: 'stick' })");
  assert.ok(sb.clock.t - t >= 8000 && sb.clock.t - t <= 8200);
});

test('index.js : l aura et le /tpa de squad respectent un craft en cours', () => {
  assert.match(fnSrc('auraTick'), /if \(_craftHands > 0\) return;/);
  assert.match(fnSrc('duelBusy'), /_craftHands > 0/);
  assert.match(SRC, /_foodTripBusy \|\| _exploreBusy( \|\| _caveTripBusy)? \|\| _craftDepth > 0( \|\| _skelRushBusy)?( \|\| _huntCookBusy > 0)?;\n  const pick = squadTarget\(/);
});

// ─── 22/10 : refus à PV critiques → RÉCUPÉRER, pas réessayer ─────────────────────────────────
test('craftSmart : PV critiques, rien à manger, sortie nourriture déjà tentée, personne en vue → le craft part', async () => {
  // Attendre ne rendrait aucun PV (faim < 18) : figer le bot ne le sauve pas, un craft sans menace ne coûte rien.
  const sb = sandbox({});
  sb.bot.health = 4.5; sb.bot.food = 13;
  sb.clock.t = 100000;
  run(sb, '_lowHpFoodRunAt = 99000');
  const r = await run(sb, "craftSmart({ name: 'crafting_table' })");
  assert.strictEqual(r.ok, true);
  assert.ok(!sb.events.some((e) => e.type === 'craft_skipped_low_hp'));
});

test('craftSmart : PV critiques qui peuvent remonter + hostile à 12 blocs → refusé (intention de 0990f4c)', async () => {
  const sb = sandbox({ entities: [zombie(12)] });
  sb.bot.health = 4.5; sb.bot.food = 19;
  const r = await run(sb, "craftSmart({ name: 'crafting_table' })");
  assert.strictEqual(r.reason, 'low_hp_skip');
});

// carteC9/NethBot2, 11,87 à 16,5 : 6 PV, faim 15, poche vide. `sticks` puis `spare_sticks` refusés seize fois à cause d'un
// squelette et d'un creeper à 7-12 blocs DERRIÈRE LA ROCHE ; `low_hp_recover` 10 s, `no_regen`, et on recommence.
test('craftSmart : un squelette derrière la roche n interdit rien ; tout près, si, même caché', async () => {
  for (const [dx, ok] of [[9.9, true], [7.6, true], [2.5, false]]) {
    const sb = sandbox({ entities: [zombie(dx)] });
    sb.bot.health = 6; sb.bot.food = 19;                    // PV qui remontent : la garde la plus stricte
    sb.canSeeEntityNow = () => false;
    const r = await run(sb, "craftSmart({ name: 'stick' })");
    assert.strictEqual(r.ok, ok, `caché à ${dx}`);
  }
  const seen = sandbox({ entities: [zombie(9.9)] });
  seen.bot.health = 6; seen.bot.food = 19;
  seen.canSeeEntityNow = () => true;
  assert.strictEqual((await run(seen, "craftSmart({ name: 'stick' })")).reason, 'low_hp_skip');
});

test('runSkillWithTelemetry : low_hp_skip → recoverLowHp + wait:true, AVANT goal_failed / noteZoneFailure', () => {
  const body = fnSrc('runSkillWithTelemetry');
  const iSkip = body.indexOf('isLowHpSkip(r.reason)');
  const iFail = body.indexOf("type: 'goal_failed'");
  assert.ok(iSkip > 0 && iFail > 0 && iSkip < iFail, 'le refus est intercepté avant le bloc d échec');
  assert.match(body, /await recoverLowHp\(g\.name, \{ targetHp: lowHpTargetFor\(r\.reason\) \|\| undefined \}\)/);
  assert.match(body, /return \{ ok: false, reason: 'recovering', wait: true, outcome: rec\.outcome \};/);
});

// recoverLowHp exécuté pour de vrai (bac à sable) : ordre des pas et borne.
function recoverSandbox({ health = 4, food = 13, items = [], entities = [], onSleep } = {}) {
  const clock = { t: 1000 };
  const sb = {
    events: [], calls: [], clock,
    emit(ev) { sb.events.push(ev); },
    Date: { now: () => clock.t },
    sleep: async (ms) => { clock.t += ms; if (onSleep) onSleep(sb); },
    withTimeout: (p) => Promise.resolve(p),
    taskToken: { cancelled: false },
    migrationOwnsBot: () => false,
    stopMotion: () => { sb.calls.push('stopMotion'); },
    nightSeal: async () => { sb.calls.push('seal'); return 3; },
    foodRunTick: async (o) => { sb.calls.push('food_run'); sb.foodRunOpts = o; clock.t += 20000; },
    // 24/10 : la récupération mange par le filet (hungerNetTick : bouchées vérifiées, cru accepté blessé).
    hungerNetTick: async (tag) => { sb.calls.push('eat'); sb.eatTags = (sb.eatTags || []).concat([tag]); sb.bot.food = 20; sb.bot._items.length = 0; return true; },
    isFleeHostile, NEUTRAL_NO_PROVOKE, FOODS, EMERGENCY_FOODS,
    lowHpStep: lowhp.lowHpStep, LOWHP_HIDDEN_DIST: lowhp.LOWHP_HIDDEN_DIST, LOWHP_THREAT_RADIUS: lowhp.LOWHP_THREAT_RADIUS, LOWHP_RECOVERY_BUDGET_MS: lowhp.LOWHP_RECOVERY_BUDGET_MS, LOWHP_FOOD_RUN_TTL_MS: lowhp.LOWHP_FOOD_RUN_TTL_MS,
    bot: {
      health, food, _items: items.slice(),
      entity: { position: { x: 0, y: 70, z: 0 } },
      entities: Object.fromEntries(entities.map((e, i) => [i, e])),
      pvp: { target: null },
      stopDigging() {},
    },
  };
  sb.bot.inventory = { items: () => sb.bot._items };
  vm.createContext(sb);
  run(sb, constSrc('LOWHP_PROCEED_PAUSE_MS')); run(sb, constSrc('LOWHP_MAX_REFUSED'));
  for (const l of ['_lowHpFoodRunAt', '_lowHpRecoverBusy', '_noRegenAt', '_noRegenGoal']) run(sb, letSrc(l));
  for (const f of ['lowHpSignals', 'recoverLowHp']) run(sb, fnSrc(f));
  return sb;
}

test('recoverLowHp : de quoi manger → mange, puis attend la régénération jusqu’au-dessus du seuil', async () => {
  const sb = recoverSandbox({ items: [{ name: 'rotten_flesh', count: 3 }], onSleep: (s) => { s.bot.health += 0.5; } });
  const r = await run(sb, "recoverLowHp('furnace')");
  assert.strictEqual(r.outcome, 'healed');
  assert.deepStrictEqual(sb.calls, ['eat']);
  assert.ok(sb.bot.health > 6);
  const done = sb.events.find((e) => e.type === 'low_hp_recover_done');
  assert.ok(done && done.outcome === 'healed' && done.eats === 1, JSON.stringify(done));
  assert.strictEqual(run(sb, '_lowHpRecoverBusy'), false);
});

test('recoverLowHp : affamé, rien en poche, personne → UNE sortie nourriture puis rend la main (no_regen)', async () => {
  const sb = recoverSandbox({ health: 5.3, food: 13 });
  const r = await run(sb, "recoverLowHp('crafting_table')");
  assert.strictEqual(r.outcome, 'no_regen');
  assert.deepStrictEqual(sb.calls, ['food_run']);
});

test('recoverLowHp : hostile collé, les PV peuvent remonter → se mure une fois puis attend, borné à 60 s', async () => {
  const sb = recoverSandbox({ health: 3.6, food: 19, entities: [zombie(4)] });
  const r = await run(sb, "recoverLowHp('furnace')");
  assert.strictEqual(r.outcome, 'timeout');
  assert.deepStrictEqual(sb.calls, ['stopMotion', 'seal']);
  assert.ok(sb.clock.t - 1000 >= 60000 && sb.clock.t - 1000 <= 61000, 'budget respecté : ' + (sb.clock.t - 1000));
});

// escp1/NethBot2 : 8,35 PV, faim 4, rien à manger, une livraison en main ; 44 récupérations de 15 s et plus, puis la mort.
test('recoverLowHp : rien ne peut revenir → une sortie nourriture DANS le but, puis la main est rendue aussitôt, pour tous les seuils', async () => {
  for (const targetHp of [undefined, 6, 10, 12, 16]) {
    const sb = recoverSandbox({ health: 5.5, food: 4, entities: [zombie(12)] });
    const call = `recoverLowHp('help_deliver', { targetHp: ${targetHp} })`;
    assert.strictEqual((await run(sb, call)).outcome, 'no_regen');
    assert.deepStrictEqual(sb.calls, ['food_run'], 'ni mur ni attente, seuil ' + targetHp);
    // `foodRunTakeover` attendait 30 s que le but en cours finisse… celui qui l'attendait (4 cas sur 4 dans les journaux).
    assert.strictEqual(sb.foodRunOpts && sb.foodRunOpts.inGoal, true);
    sb.clock.t += 20000;
    const t = sb.clock.t;
    assert.strictEqual((await run(sb, call)).outcome, 'no_regen');
    assert.strictEqual(sb.clock.t - t, 0, 'plus une seconde d’attente, seuil ' + targetHp);
    assert.deepStrictEqual(sb.calls, ['food_run'], 'une sortie toutes les 5 min au plus');
  }
});

test('recoverLowHp : annulé → rend la main tout de suite', async () => {
  const sb = recoverSandbox({ entities: [zombie(4)] });
  sb.taskToken.cancelled = true;
  const r = await run(sb, "recoverLowHp('furnace')");
  assert.strictEqual(r.outcome, 'cancelled');
  assert.deepStrictEqual(sb.calls, []);
});

// 24/10 : un joueur à deux cœurs avec un zombie collé se mure AVANT de manger (la bouchée rengaine l'arme).
test('recoverLowHp : hostile collé ET de quoi manger → se mure d abord, puis mange (muré) par le filet', async () => {
  const sb = recoverSandbox({ health: 2, food: 13, items: [{ name: 'beef', count: 3 }], entities: [zombie(4)],
    onSleep: (s) => { s.bot.health += 1; } });
  await run(sb, "recoverLowHp('gift_craft')");
  assert.deepStrictEqual(sb.calls.slice(0, 3), ['stopMotion', 'seal', 'eat']);
  assert.deepStrictEqual(sb.eatTags, ['low_hp_recover']);
});


test('recoverLowHp(targetHp 12) : `low_hp` de caveHunt à 9 PV → mange puis attend 12 PV (plus de retry à vide)', async () => {
  const sb = recoverSandbox({ health: 9, food: 10, items: [{ name: 'bread', count: 2 }], onSleep: (s) => { s.bot.health += 0.5; } });
  const r = await run(sb, "recoverLowHp('diamond_caves', { targetHp: 12 })");
  assert.strictEqual(r.outcome, 'healed');
  assert.deepStrictEqual(sb.calls, ['eat']);
  assert.ok(sb.bot.health >= 12, 'jusqu au seuil de la grotte : ' + sb.bot.health);
});

// pausep1/NethBot1, 15,74 : 2,56 PV, une bouchée sans effet, puis le filet espace ses essais ; trois refus en 3 s valaient
// `no_regen`, et il est descendu miner. La bouchée est passée 23 s plus tard.
test('recoverLowHp : une bouchée RETENUE n est pas une bouchée ratée ; trois vrais ratés, si ; et on n insiste pas sans fin', async () => {
  const eats = (plan) => {
    const sb = recoverSandbox({ health: 2.56, food: 16, items: [{ name: 'rotten_flesh', count: 3 }], onSleep: (s) => { if (s.bot.food >= 18) s.bot.health += 1; } });
    let n = 0;
    sb._eatNoEffectStreak = 0; sb._eatBackoffUntil = 5e12;
    sb.hungerNetTick = async () => { const v = plan(n++); if (v === 'raté') { sb._eatNoEffectStreak++; return false; } if (v === true) { sb.bot.food = 20; return true; } return false; };
    return sb;
  };
  const late = eats((n) => (n === 0 ? 'raté' : n < 7 ? 'retenu' : true));
  assert.strictEqual((await run(late, "recoverLowHp('iron_deep', { targetHp: 10 })")).outcome, 'healed');
  const failed = eats(() => 'raté');
  assert.strictEqual((await run(failed, "recoverLowHp('iron_deep', { targetHp: 10, noRun: true })")).outcome, 'no_regen');
  assert.ok(failed.clock.t <= 5000);
  const never = eats(() => 'retenu');
  assert.strictEqual((await run(never, "recoverLowHp('iron_deep', { targetHp: 10, noRun: true })")).outcome, 'no_regen');
  assert.ok(never.clock.t > 15000 && never.clock.t <= 32000, 'le temps d un essai espacé, pas la minute : ' + never.clock.t);
  assert.deepStrictEqual(never.calls, [], 'noRun : aucune sortie depuis le trou');
  assert.strictEqual(run(never, '_eatBackoffUntil'), 0, 'immobile, les mains libres : les essais espacés n ont plus lieu d être');
});

test('recoverLowHp : déjà clos (`sealed`) → il ne se mure pas une deuxième fois', async () => {
  const sb = recoverSandbox({ health: 3.6, food: 19, entities: [zombie(4)], onSleep: (s) => { s.bot.health += 0.5; } });
  assert.strictEqual((await run(sb, "recoverLowHp('furnace', { targetHp: 10, sealed: true })")).outcome, 'healed');
  assert.deepStrictEqual(sb.calls, []);
});

// carteE2/NethBot1, 2,83 à 3,35 : `sealed` était resté vrai après un /home et trois fuites de creeper ; soigné à découvert, à 29 blocs de ses blocs, mort 8 s après.
test('recoverLowHp : déplacé de sa case (fuite, /home), il n est plus muré : le soin rend la main (`moved`), un autre appelant se remure', async () => {
  const away = (o) => recoverSandbox({ health: 3.6, food: 19, entities: [zombie(4)], onSleep: (s) => { s.bot.health += 0.2; if (s.clock.t === 4000) { s.bot.entity.position.x = 30; s.bot.entities[0].position.x = 34; } }, ...o });
  const heal = away();
  assert.strictEqual((await run(heal, "recoverLowHp('furnace', { targetHp: 10, sealed: true, noRun: true })")).outcome, 'moved');
  assert.deepStrictEqual([heal.calls, heal.clock.t], [[], 4000]);
  const other = away();
  assert.strictEqual((await run(other, "recoverLowHp('furnace', { targetHp: 10 })")).outcome, 'healed');
  assert.strictEqual(other.calls.filter((c) => c === 'seal').length, 2, 'une fois ici, une fois là-bas');
  const open = away({ entities: [zombie(14)] });
  assert.strictEqual((await run(open, "recoverLowHp('furnace', { targetHp: 10, noRun: true })")).outcome, 'moved', 'à découvert aussi, loin d où il était');
});

// 61 parties : 14 attentes « combat » de 2 à 8 s sans un coup échangé — des monstres murés.
test('craftCombatNow : un hostile muré ne retient pas le craft ; en vue ou à ≤ 2 blocs, si', () => {
  const now = (dx, seen) => {
    const sb = sandbox({ entities: [zombie(dx)] });
    if (seen !== undefined) sb.canSeeEntityNow = () => seen;
    return run(sb, 'craftCombatNow()');
  };
  assert.strictEqual(now(4, false), false);
  assert.strictEqual(now(4, true), true);
  assert.strictEqual(now(1.5, false), true);
  assert.strictEqual(now(4), true, 'sans lecture de vue : comme avant');
});

test('recoverLowHp : le même but refusé coup sur coup → deux secondes de pause, pas une boucle en ms', async () => {
  const sb = recoverSandbox({ health: 9, food: 4 });
  const again = () => run(sb, "recoverLowHp('diamond_caves', { targetHp: 12 })");
  assert.strictEqual((await again()).outcome, 'no_regen');
  assert.deepStrictEqual(sb.calls, ['food_run']);
  const t = sb.clock.t;
  assert.strictEqual((await again()).outcome, 'no_regen');
  assert.strictEqual(sb.clock.t - t, 2000);
  const t2 = sb.clock.t;                                    // un AUTRE but : rien ne le retient
  await run(sb, "recoverLowHp('sticks')");
  assert.strictEqual(sb.clock.t - t2, 0);
});
