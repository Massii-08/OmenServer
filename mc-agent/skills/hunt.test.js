'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { huntPassive, cheapestPrey, preyGroup } = require('./hunt');

const at = (x) => ({ x, y: 64, z: 0, distanceTo(o) { return Math.abs(this.x - o.x); } });
function fakeBot(entities) {
  const attacked = [];
  return {
    attacked,
    entity: { position: at(0) },
    nearestEntity: (f) => entities.filter(f).sort((a, b) => Math.abs(a.position.x) - Math.abs(b.position.x))[0] || null,
    equip: async () => {},
    pvp: { attack: (e) => { attacked.push(e.name); e.isValid = false; }, stop() {} },
  };
}

test('huntPassive names:[sheep] : ignore la vache plus proche, tue le mouton (laine du lit)', async () => {
  const bot = fakeBot([{ name: 'cow', position: at(3), isValid: true }, { name: 'sheep', position: at(10), isValid: true }]);
  const r = await huntPassive(bot, { count: 1, maxDistance: 32, names: ['sheep'] }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0 });
  assert.deepStrictEqual(bot.attacked, ['sheep']);
  assert.strictEqual(r.kills, 1);
});

test('huntPassive sans names : comportement historique (le passif le plus proche)', async () => {
  const bot = fakeBot([{ name: 'cow', position: at(3), isValid: true }, { name: 'sheep', position: at(10), isValid: true }]);
  await huntPassive(bot, { count: 1 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0 });
  assert.deepStrictEqual(bot.attacked, ['cow']);
});

test('huntPassive names:[sheep] : mouton hors rayon → 0 kill', async () => {
  const bot = fakeBot([{ name: 'sheep', position: at(60), isValid: true }]);
  const r = await huntPassive(bot, { count: 1, maxDistance: 48, names: ['sheep'] }, null, { sleep: async () => {} });
  assert.strictEqual(r.kills, 0);
});

test('huntPassive : bête injoignable (approche ratée) → écartée, on chasse la suivante', async () => {
  const cow = { name: 'cow', position: at(5), isValid: true };
  const pig = { name: 'pig', position: at(40), isValid: true };
  const bot = fakeBot([cow, pig]);
  const tried = [];
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, {
    sleep: async () => {}, goto: async () => {}, pickupMs: 0,
    approach: async (e) => { tried.push(e.name); return e.name === 'pig'; },
  });
  assert.deepStrictEqual(tried, ['cow', 'pig']);
  assert.deepStrictEqual(bot.attacked, ['pig']);
  assert.deepStrictEqual(r, { ok: true, kills: 1, fails: 1, causes: { unreachable: 1 } });
});

test('huntPassive : une bête à 40 blocs est chassée (portée 96), une à 120 ignorée', async () => {
  const bot = fakeBot([{ name: 'cow', position: at(40), isValid: true }]);
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true });
  assert.strictEqual(r.kills, 1);
  const far = fakeBot([{ name: 'cow', position: at(120), isValid: true }]);
  const r2 = await huntPassive(far, { count: 1, maxDistance: 96 }, null, { sleep: async () => {}, approach: async () => true });
  assert.strictEqual(r2.kills, 0);
});

test('huntPassive : une bête qui fuit (pas tuée) est écartée, pas toute la sortie ; maxFails borne', async () => {
  const bot = fakeBot([
    { name: 'cow', position: at(3), isValid: true },
    { name: 'cow', position: at(6), isValid: true },
    { name: 'cow', position: at(9), isValid: true },
  ]);
  bot.pvp.attack = (e) => { bot.attacked.push(e.position.x); };   // jamais tuée
  const r = await huntPassive(bot, { count: 3, maxDistance: 96, maxFails: 2 }, null, {
    sleep: async () => {}, approach: async () => true, killTimeoutMs: 1,
  });
  assert.deepStrictEqual(bot.attacked, [3, 6], 'deux bêtes tentées, puis on s arrête');
  assert.deepStrictEqual(r, { ok: false, kills: 0, fails: 2, causes: { escaped: 2 } });
});

test('huntPassive : enchaîne les bêtes proches jusqu à count', async () => {
  const bot = fakeBot([{ name: 'pig', position: at(3), isValid: true }, { name: 'pig', position: at(8), isValid: true }, { name: 'sheep', position: at(12), isValid: true }]);
  const r = await huntPassive(bot, { count: 3, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true });
  assert.strictEqual(r.kills, 3);
});

test('huntPassive : `between` (une bouchée) est attendu après chaque prise, avant la bête suivante ; `enough` arrête la chasse', async () => {
  const bot = fakeBot([3, 8, 12].map((x) => ({ name: 'pig', position: at(x), isValid: true })));
  const log = [];
  const kill = bot.pvp.attack;
  bot.pvp.attack = (e) => { log.push('coup'); kill(e); };
  let bites = 0;
  const r = await huntPassive(bot, { count: 3, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true,
    onPrey: () => log.push('prise'), between: async () => { await new Promise((ok) => setTimeout(ok, 5)); bites++; log.push('bouchée'); }, enough: () => bites >= 2 });
  assert.deepStrictEqual(log, ['coup', 'prise', 'bouchée', 'coup', 'prise', 'bouchée']);
  assert.strictEqual(r.kills, 2);
});

const pos = (x) => ({ x, y: 64, z: 0, distanceTo(o) { return Math.hypot(this.x - o.x, this.z - o.z); } });
const meadow = (list, o) => Object.assign(fakeBot(list), { entity: { position: pos(0) }, entities: Object.fromEntries(list.map((e, i) => [i, Object.assign(e, { id: i, isValid: true })])), food: 20, health: 20 }, o);

// 81 lapins poursuivis (23/12) : 906 s, 72 points de faim, soit 0,9 par bête contre 4,5 pour une vache ou un cochon, au même prix (11 s).
test('lapin : nourri et en forme, on le laisse ; affamé, blessé ou demandé par `names`, on le prend', async () => {
  const see = (o, names) => { const c = cheapestPrey(meadow([{ name: 'rabbit', position: pos(6) }], o), { radius: 64, names }); return c && c.prey.name; };
  assert.deepStrictEqual([see({}), see({ food: 9 }), see({ food: 8 }), see({ food: 15, health: 10 }), see({}, ['rabbit'])], [null, null, 'rabbit', 'rabbit', 'rabbit']);
  const bot = meadow([{ name: 'rabbit', position: pos(4) }, { name: 'cow', position: pos(20) }, { name: 'rabbit', position: pos(21) }]);
  const r = await huntPassive(bot, { count: 4, maxDistance: 64 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true });
  assert.deepStrictEqual([bot.attacked, r.kills, r.fails], [['cow'], 1, 0]);
  assert.strictEqual(preyGroup(bot, { position: pos(20) }), 0, 'la vache est morte, un lapin ne fait pas un troupeau');
});

// carteD1, 1,6 à 2,0 min : NethBot2 et NethBot3 frappent les quatre mêmes bêtes ; le premier ramasse tout, l'autre a couru 26 s pour rien.
test('chacun sa bête : celle d un équipier est laissée sans compter un raté, la mienne est réservée puis rendue', async () => {
  const held = { 'prey:0': 'NethBot2' }; const log = [];
  const claims = { tryClaim: (k) => { if (held[k] && held[k] !== 'NethBot3') return false; held[k] = 'NethBot3'; log.push('+' + k); return true; },
    peek: (k) => (held[k] ? { by: held[k] } : null), release: (k) => { if (held[k] === 'NethBot3') { delete held[k]; log.push('-' + k); } return true; } };
  const go = async (c) => {
    const bot = meadow([{ name: 'cow', position: pos(5) }, { name: 'cow', position: pos(9) }], { username: 'NethBot3', _teamClaims: c });
    const seen = [];
    const r = await huntPassive(bot, { count: 4, maxDistance: 64 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true, onPrey: (o) => seen.push(o.outcome) });
    return [bot.attacked.length, r.fails, seen.join()];
  };
  assert.deepStrictEqual(await go(claims), [1, 0, 'mate,kill']);
  assert.deepStrictEqual([log, held], [['+prey:1', '-prey:1'], { 'prey:0': 'NethBot2' }]);
  assert.deepStrictEqual(await go({ tryClaim: () => false, peek: () => null, release: () => false }), [2, 0, 'kill,kill'], 'fichier illisible : on chasse quand même');
  assert.deepStrictEqual(await go(null), [2, 0, 'kill,kill']);
});

test('huntPassive : jeton coupé pendant l approche → arrêt propre, aucune attaque', async () => {
  const bot = fakeBot([{ name: 'pig', position: at(30), isValid: true }]);
  const token = { cancelled: false };
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, token, { sleep: async () => {}, approach: async () => { token.cancelled = true; return true; } });
  assert.deepStrictEqual(bot.attacked, []);
  assert.strictEqual(r.kills, 0);
});

test('huntPassive : approche par défaut sans pathfinder → comportement historique (pvp suit)', async () => {
  const bot = fakeBot([{ name: 'pig', position: at(30), isValid: true }]);
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0 });
  assert.strictEqual(r.kills, 1);
});

test('huntPassive : approche par défaut — un goto qui « réussit » sans rapprocher ne tourne pas en boucle', async () => {
  const bot = fakeBot([{ name: 'pig', position: at(25), isValid: true }]);
  let gotos = 0;
  bot.pathfinder = { goto: async () => { gotos++; }, setGoal() {} };
  const r = await huntPassive(bot, { count: 1, maxDistance: 96, maxFails: 1 }, null, { sleep: async () => {} });
  assert.strictEqual(gotos, 2);
  assert.strictEqual(r.kills, 0);
});

test('huntPassive : approche par défaut — la marche rapproche → attaque une fois à portée', async () => {
  const pig = { name: 'pig', position: at(50), isValid: true };
  const bot = fakeBot([pig]);
  bot.pathfinder = { goto: async () => { pig.position = at(pig.position.x - 20); }, setGoal() {} };
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0 });
  assert.deepStrictEqual(bot.attacked, ['pig']);
  assert.strictEqual(r.kills, 1);
});

test('huntPassive : approche par défaut — NoPath répété sans se rapprocher → bête écartée', async () => {
  const bot = fakeBot([{ name: 'pig', position: at(25), isValid: true }]);
  let gotos = 0;
  bot.pathfinder = { goto: () => { gotos++; return Promise.reject(new Error('NoPath')); }, setGoal() {} };
  const r = await huntPassive(bot, { count: 1, maxDistance: 96, maxFails: 1 }, null, { sleep: async () => {} });
  assert.strictEqual(gotos, 2);
  assert.deepStrictEqual(bot.attacked, []);
  assert.deepStrictEqual(r, { ok: false, kills: 0, fails: 1, causes: { no_path: 1 } });
});

// ─── Comptage honnête (25/10 : kills:4, got:0) ──────────────────────────────────────────────────
const { EventEmitter } = require('events');
const { preyOutcome } = require('./hunt');

function trackedBot(entities, { dies = true, drop = 'beef' } = {}) {
  const bot = Object.assign(new EventEmitter(), fakeBot(entities));
  const items = [];
  bot.inventory = { items: () => items.slice() };
  bot.pvp.attack = (e) => {
    bot.attacked.push(e.name);
    if (dies) { bot.emit('entityDead', e); if (drop) items.push({ name: drop, count: 1 }); }
    e.isValid = false;                      // mort OU sortie de portée de suivi : même symptôme
  };
  return bot;
}

test('preyOutcome : PUR — mort vue ou nourriture gagnée = kill ; sinon perdue', () => {
  assert.strictEqual(preyOutcome({ tracked: false }), 'kill', 'historique sans événements');
  assert.strictEqual(preyOutcome({ tracked: true, died: true, foodBefore: 0, foodAfter: 0 }), 'kill');
  assert.strictEqual(preyOutcome({ tracked: true, died: false, foodBefore: 1, foodAfter: 3 }), 'kill');
  assert.strictEqual(preyOutcome({ tracked: true, died: false, foodBefore: 2, foodAfter: 2 }), 'lost');
});

test('huntPassive : proie qui devient invalide SANS mourir (sortie de portée) → pas un kill, comptée perdue', async () => {
  const bot = trackedBot([{ name: 'cow', position: at(5), isValid: true }], { dies: false });
  let gotos = 0;
  const r = await huntPassive(bot, { count: 1, maxDistance: 96, maxFails: 1 }, null, { sleep: async () => {}, goto: async () => { gotos++; }, pickupMs: 0, approach: async () => true });
  assert.deepStrictEqual(r, { ok: false, kills: 0, fails: 1, lost: 1, causes: { lost: 1 } });
  assert.strictEqual(gotos, 0, 'pas de ramassage : rien n est tombé');
  assert.strictEqual(bot.listenerCount('entityDead'), 0, 'écouteur retiré');
});

test('huntPassive : mort vue → kill, même forme de retour qu avant', async () => {
  const bot = trackedBot([{ name: 'cow', position: at(5), isValid: true }]);
  const r = await huntPassive(bot, { count: 1, maxDistance: 96 }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true });
  assert.deepStrictEqual(r, { ok: true, kills: 1, fails: 0, loot: 3 });
  assert.strictEqual(bot.listenerCount('entityDead'), 0);
});

// carteB14/NethBot2, 1,40 à 2,25 min : 53 s pour 17 points, dont trois poulets à 42, 21 et 17 blocs quand une vache était à 16.
test('worth : la bête qui rend le plus par seconde ; sous le minimum demandé, on la laisse', () => {
  const see = (list, worth, o) => { const c = cheapestPrey(meadow(list.map(([name, x]) => ({ name, position: pos(x) })), o), { radius: 96, worth }); return c && c.prey.name + c.cost; };
  assert.strictEqual(see([['chicken', 42], ['chicken', 21], ['chicken', 17], ['cow', 16]], 0.35), 'cow16');
  assert.strictEqual(see([['chicken', 8], ['cow', 20]], 0.35), 'cow20', 'cinq points en 7,7 s, pas deux en 4,9');
  assert.deepStrictEqual([see([['chicken', 17]], 0.35), see([['chicken', 8]], 0.35), see([['cow', 45]], 0.35), see([['cow', 60]], 0.35)], [null, 'chicken8', 'cow45', null]);
  assert.strictEqual(see([['chicken', 17]]), 'chicken17', 'sans minimum : comme avant');
});

test('worth relu à chaque prise : la réserve faite, le poulet à quatre blocs reste là', async () => {
  const bot = meadow([{ name: 'pig', position: pos(6) }, { name: 'pig', position: pos(9) }, { name: 'chicken', position: pos(4) }]);
  const r = await huntPassive(bot, { count: 6, maxDistance: 96, worth: () => (bot.attacked.length >= 2 ? 0.6 : 0.35) }, null, { sleep: async () => {}, goto: async () => {}, pickupMs: 0, approach: async () => true });
  assert.deepStrictEqual([bot.attacked, r.kills, r.fails], [['pig', 'pig'], 2, 0]);
});

test('une bête montée n’est pas une proie : la poule sous le bébé zombie reste là (25/12)', () => {
  const hen = { name: 'chicken', position: pos(3), isValid: true, passengers: [{ name: 'zombie' }] };
  const cow = { name: 'cow', position: pos(10), isValid: true, passengers: [] };
  assert.strictEqual(cheapestPrey(meadow([hen, cow]), { radius: 64, names: ['chicken', 'cow'] }).prey.name, 'cow');
  const alone = meadow([hen]);
  assert.strictEqual(cheapestPrey(alone, { radius: 64, names: ['chicken'] }), null);
  assert.strictEqual(preyGroup(alone, hen), 0);
});
