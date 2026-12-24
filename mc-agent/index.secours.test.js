'use strict';
// SECOURS ET DONS DE VIVRES (24/12) : le VRAI texte d'index.js exécuté dans un bac à sable `vm`.
// siteD14 : NethBot1 à 4,8 PV, faim 16, muré à y -48, a attendu de 34,09 à 39,60 min. Trois secouristes sont venus en 0,3 s de /tpa, de la chair
// putréfiée en poche : comptée comme un repas, jamais jetée (`not_taken`, deux minutes de repos). Don ordinaire (siteB2, siteC2) : le même voyage pour rien.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const H = require('./hungerFirst');
const { foodPoints } = require('./food');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function fnSrc(name) {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\([^\\n]*(?:\\}$|\\{$[\\s\\S]*?^\\}$)`, 'm'));
  assert.ok(m, `function ${name} introuvable`);
  return m[0];
}
/** De mateWantsFood à giveRescueFood, avec ce qui se trouve entre elles. */
const GIFT = SRC.slice(SRC.indexOf('function mateWantsFood('), SRC.indexOf('/** Creuse ces blocs, outil en main.'));
assert.ok(GIFT.includes('function giveRescueFood('), 'bloc du don de secours introuvable');

const T0 = 1.8e12;
const it = (name, count = 1) => ({ name, count, type: name });
const DYING = { at: T0 - 120000, level: 'dying', hp: 4.8, food: 16 };   // il lui faut trois points

/** NethBot2 (moi), complet et repu ; NethBot1 se meurt au fond (`sos`), ou dit seulement qu'il a faim. `loot` = ce que rapporte une chasse. */
function sandbox({ items = [], sos = DYING, him = {}, others = [], food = 20, tpa = true, loot = null, herd = false, home = null, onWarp = () => {} } = {}) {
  const table = {};
  const sb = {
    ...H, foodPoints, feedPure: require('./foodRescue'), rescue: require('./rescue'), rdvPure: require('./rendezvous'),
    t: T0, items, said: [], handed: [], tossed: [], hunts: 0, homes: 0, events: [], swallowed: [], Date: { now: () => sb.t },
    mates: [{ name: 'NethBot1', role: 'worker', x: 120, y: -48, z: 40, at: T0 - 2000, foodStock: 0, foodWant: 18, foodAt: T0 - 60000, sos: sos || undefined, ...him }, ...others],
    REGROUP: true, IS_MAPPER: false, FEED_CHECK_MS: 6000, AID_MOOT_CHECK_MS: 5000, PEER_GIFT_CHECK_MS: 15000, FOOD_GIVEN_TTL_MS: 300000, HOME_SAFE: 'safe',
    _feedStepAt: 0, _feedSaidAt: 0, _feedRest: new Map(), _foodGiven: new Map(), _foodGiftCheckAt: 0, _aidTrip: null, _ironAidBusy: false, _caveTripBusy: false, _sos: null,
    _migrating: false, _deathDebtBusy: false, _rdvBusy: false, _rdvPending: null, _shelterInFlight: false, _lastGoalAt: 0, taskToken: { cancelled: false }, whitelist: [],
    presence: { list: () => sb.mates }, lifeStale: () => false, isAllowed: () => tpa, isLumberjackObjective: () => false, migrationOwnsBot: () => false, mateNoPick: () => false,
    _wornArmor: () => new Set(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']), bestWeapon: () => ({}), foodDark: () => false, isNight: () => false,
    _seenThreatDist: () => Infinity, _nearestThreatDist: () => null, peerDonorSafe: () => true, rdvSafeNow: () => home, rdvBookmarkWork: () => true, stopMotion: () => {},
    markWorkBeforeTrip: () => true, returnToWork: async () => true, aidBackToWork: async () => {}, rdvReturn: async () => {}, safeWarpHome: async () => { sb.homes += 1; return { warped: true }; },
    sleep: async (ms) => { sb.t += ms; }, awaitWarp: async () => { sb.t += 300; return { warped: true }; },
    reachMate: async (to) => { sb.bot.chat('/tpa ' + to); sb.t += 300; onWarp(sb); return 'tpa'; },
    feedGroundNow: () => (herd || loot ? { from: 'here', herd: null } : null), feedHunt: async () => { sb.hunts += 1; sb.t += 40000; sb.items.push(...(loot || [])); },
    buildCtxInv: () => { const o = {}; for (const i of sb.items) o[i.name] = (o[i.name] || 0) + i.count; return o; },
    // Comme la vraie : ce qui est nommé, dans la quantité dite ; rien à lancer → `nothing_to_toss`.
    handOffPieces: async (to, names, counts) => { const gone = names.filter((n) => take(n, counts[n])); sb.handed.push([to, { ...counts }]); return gone.length ? { given: gone.length } : { given: 0, reason: 'nothing_to_toss' }; },
    _teamClaims: { tryClaim: (k) => { if (table[k]) return false; table[k] = { by: 'NethBot2' }; return true; }, release: (k) => { delete table[k]; }, refresh: () => true, peek: (k) => table[k] || null },
    table,
    bot: { username: 'NethBot2', health: 20, food, time: { timeOfDay: 3000 }, entity: { position: new Vec3(0, 64, 0) }, chat: (m) => sb.said.push(m), lookAt: async () => {},
      players: { NethBot1: { entity: { position: new Vec3(1, 64, 0) } } }, inventory: { items: () => sb.items }, toss: async (type, meta, n) => { take(type, n); sb.tossed.push([type, n]); } },
    emit: (e) => sb.events.push({ ...e }), swallow: (w, e) => sb.swallowed.push(w + ' ' + e.message),
  };
  const take = (name, n) => { const i = sb.items.find((x) => x.name === name); if (!i || !(n > 0)) return false; i.count -= Math.min(n, i.count); sb.items = sb.items.filter((x) => x.count > 0); return true; };
  vm.createContext(sb);
  vm.runInContext(['\'use strict\';', GIFT, ...['aidMoot', 'feedHave', 'feedReach', 'feedJobNow', 'foodRescueStep', 'foodMatesNear', 'foodMatesByHome', 'foodCallPick', 'foodGiftOnFoot',
    'peerFoodGiftStep'].map(fnSrc)].join('\n'), sb);
  sb.G = (code) => vm.runInContext(code, sb);
  /** Un secours complet → [parti ?, /tpa, chasses, remises, fin]. */
  sb.rescueRun = async () => {
    const went = await sb.G('foodRescueStep(1)');
    assert.deepStrictEqual(sb.swallowed, []);
    const end = sb.events.find((e) => e.type === 'food_rescue' && e.phase === 'done');
    return [went, sb.said, sb.hunts, sb.handed, end ? [end.ok, end.points, end.why] : null];
  };
  /** Ce que l'entraide ordinaire fait dans la même situation : rien ne doit bouger si rien ne doit partir. */
  sb.giftRun = async () => {
    await sb.G('peerFoodGiftStep(1)');
    assert.deepStrictEqual(sb.swallowed, []);
    return [sb.said, sb.tossed, sb.handed, sb.homes];
  };
  return sb;
}

test('siteD14 : deux chairs putréfiées en poche, un équipier qui se meurt → pas de chasse, un seul trajet, il les reçoit', async () => {
  const sb = sandbox({ items: [it('rotten_flesh', 2), it('stone_pickaxe'), it('suspicious_stew')] });
  assert.deepStrictEqual(await sb.rescueRun(), [true, ['/tpa NethBot1'], 0, [['NethBot1', { rotten_flesh: 2 }]], [true, 4, null]]);
  assert.deepStrictEqual(sb.items.map((i) => i.name), ['stone_pickaxe', 'suspicious_stew']);
  assert.deepStrictEqual(Object.keys(sb.table), [], 'plus rien de réservé');
  const gift = sb.events.find((e) => e.type === 'food_gift');
  assert.deepStrictEqual([gift.ok, gift.via, gift.reason], [true, 'rescue', null]);
});

test('le même, hors détresse : il a seulement faim → aucun trajet, aucune remise, par aucun chemin', async () => {
  for (const n of [2, 30]) {
    const sb = sandbox({ items: [it('rotten_flesh', n), it('suspicious_stew')], sos: null });
    assert.deepStrictEqual(await sb.rescueRun(), [false, [], 0, [], null], n + ' pièces');
    assert.deepStrictEqual(await sb.giftRun(), [[], [], [], 0], n + ' pièces');
    assert.deepStrictEqual([{ ...sb.G("foodFor('NethBot1')") }, await sb.G("giveRescueFood('NethBot1', 1)"), sb.handed], [{}, 0, []]);
  }
});

// siteB2/NethBot1 7,84, siteC2/NethBot3 9,40, siteC2/NethBot2 10,34 : `food_gift warped:true items:0 points:4|9|11`.
test('don ordinaire : que de la chair putréfiée en poche et un affamé qui demande → ni /tpa, ni marche, ni /home', async () => {
  const home = { x: 100, y: 64, z: 0 };
  const flesh = (o) => sandbox({ items: [it('rotten_flesh', 30)], sos: null, home, ...o });
  assert.deepStrictEqual(await flesh().giftRun(), [[], [], [], 0]);
  assert.deepStrictEqual(await flesh({ him: { pinned: 'hurt' } }).giftRun(), [[], [], [], 0], 'blessé et cloué');
  assert.deepStrictEqual(await flesh({ tpa: false, him: { x: 20, y: 64, z: 0 } }).giftRun(), [[], [], [], 0], 'à pied');
  const near = { tpa: false, him: { x: 110, y: 64, z: 0, pinned: 'hurt' } };
  assert.deepStrictEqual(await flesh(near).giftRun(), [[], [], [], 0], 'par ma base');
  assert.strictEqual(flesh(near).G('foodCallPick()'), null, 'terré : je ne sors pas pour ça');
  const beef = sandbox({ items: [it('beef', 10)], sos: null, home, ...near });
  assert.strictEqual(beef.G('foodCallPick()').to, 'NethBot1', 'témoin : du bœuf, je sors');
});

test('don ordinaire : la chair putréfiée ne gonfle plus ma réserve, et ne part pas ; du bœuf, comme avant', async () => {
  const beef = sandbox({ items: [it('beef', 10)], sos: null });
  assert.deepStrictEqual(await beef.giftRun(), [['/tpa NethBot1'], [['beef', 6]], [], 0]);
  const mixed = sandbox({ items: [it('rotten_flesh', 30), it('beef', 8)], sos: null });
  assert.deepStrictEqual(await mixed.giftRun(), [['/tpa NethBot1'], [['beef', 4]], [], 0], 'douze points gardés en vivres qui se donnent');
  // Deux pains, un repas gardé pour moi : quatre points à donner, zéro pain, donc pas de voyage.
  assert.deepStrictEqual(await sandbox({ items: [it('bread', 2)], sos: null, food: 15, him: { pinned: 'hurt' } }).giftRun(), [[], [], [], 0]);
});

test('le meilleur d abord, la chair putréfiée pour finir le compte', async () => {
  const sb = sandbox({ items: [it('rotten_flesh', 9), it('beef', 1)], sos: { ...DYING, food: 11 } });
  const [, said, hunts, handed] = await sb.rescueRun();
  assert.deepStrictEqual([said.length, hunts, handed[0][1]], [1, 0, { beef: 1, rotten_flesh: 9 }]);
  assert.deepStrictEqual(Object.keys(sb.handed[0][1]), ['beef', 'rotten_flesh']);
});

test('deux équipiers se meurent, un seul steak : le premier l a, au lieu de zéro objet (3 points demandés, une pièce à 8)', async () => {
  const other = { name: 'NethBot3', role: 'worker', x: 0, y: 60, z: 90, at: T0 - 2000, foodStock: 0, sos: { ...DYING, at: T0 - 90000, food: 11 } };
  const sb = sandbox({ items: [it('cooked_beef')], others: [other] });
  assert.deepStrictEqual((await sb.rescueRun()).slice(1), [['/tpa NethBot1'], 0, [['NethBot1', { cooked_beef: 1 }]], [true, 8, null]]);
});

test('une minute de chasse pour un seul poulet : il l a quand même ; rien du tout → aucun trajet', async () => {
  const one = sandbox({ loot: [it('chicken')] });
  assert.deepStrictEqual((await one.rescueRun()).slice(1), [['/tpa NethBot1'], 1, [['NethBot1', { chicken: 1 }]], [true, 2, null]]);
  const none = sandbox({ herd: true });
  assert.deepStrictEqual((await none.rescueRun()).slice(1), [[], 1, [], [false, 0, 'no_meat']]);
  const stew = sandbox({ herd: true, items: [it('suspicious_stew', 3)] });
  assert.deepStrictEqual((await stew.rescueRun()).slice(1), [[], 1, [], [false, 0, 'no_meat']], 'la soupe suspecte n est pas un repas');
});

test('rien en poche, ou mon dernier repas alors que j ai faim moi aussi, et aucun troupeau : je ne pars pas', async () => {
  for (const o of [{}, { items: [it('suspicious_stew', 3)] }, { items: [it('rotten_flesh', 3)], food: 8 }]) {
    const sb = sandbox(o);
    assert.deepStrictEqual(await sb.rescueRun(), [false, [], 0, [], null], JSON.stringify(o));
    assert.strictEqual(sb.events[0].why, 'no_herd');
  }
});

test('il a mangé pendant mon trajet : la chair putréfiée reste en poche, et ce n est pas un raté', async () => {
  const sb = sandbox({ items: [it('rotten_flesh', 2)], onWarp: (s) => { s.t += 6000; delete s.mates[0].sos; } });
  assert.deepStrictEqual((await sb.rescueRun()).slice(1), [['/tpa NethBot1'], 0, [], [false, 0, 'served']]);
});

// Le donneur de fer (et la trousse) passe par foodFor : sa réserve de 6 ou 12 points faisait repartir de chez un mourant sans rien lui laisser.
test('avec la pièce de fer, chez un mourant : au moins de quoi le remettre à 18 de faim, chair putréfiée comprise ; jamais mon dernier repas', async () => {
  const left = (items, o = {}) => ({ ...sandbox({ items, ...o }).G("foodFor('NethBot1')") });
  assert.deepStrictEqual(left([it('rotten_flesh', 2)], { food: 15 }), { rotten_flesh: 2 });
  assert.deepStrictEqual(left([it('cooked_beef'), it('rotten_flesh', 9)]), { cooked_beef: 1, rotten_flesh: 5 });
  assert.deepStrictEqual(left([it('cooked_beef', 2)], { food: 15 }), { cooked_beef: 1 }, 'quatre points de trop en poche : un steak, pas zéro');
  assert.deepStrictEqual(left([it('rotten_flesh', 3)], { food: 8 }), {}, 'j ai faim moi aussi : mon dernier repas');
  assert.deepStrictEqual(left([it('suspicious_stew', 2)]), {});
  const sb = sandbox({ items: [it('rotten_flesh', 2)], food: 15 });
  assert.strictEqual(await sb.G("giveRescueFood('NethBot1', 1)"), 4);
  assert.deepStrictEqual(sb.handed, [['NethBot1', { rotten_flesh: 2 }]]);
});

test('avec la pièce de fer, chez un équipier qui a faim ou qui a tout perdu : seul ce qui se donne compte, ma réserve tient', () => {
  const left = (items, o = {}) => ({ ...sandbox({ items, sos: null, ...o }).G("foodFor('NethBot1')") });
  const bare = { him: { foodWant: 0, noPick: T0 - 60000 } };
  assert.deepStrictEqual(left([it('rotten_flesh', 30), it('beef', 5)], { food: 15 }), { beef: 1 }, 'quinze points de bœuf, douze gardés');
  assert.deepStrictEqual(left([it('rotten_flesh', 30), it('beef', 4)], bare), {}, 'douze points de bœuf : ma réserve');
  assert.deepStrictEqual(left([it('rotten_flesh', 30), it('beef', 8)], bare), { beef: 4 });
  assert.deepStrictEqual(left([it('beef', 8)], { him: { ...bare.him, foodStock: 12 } }), {}, 'il a de quoi manger, chair putréfiée comprise');
});
