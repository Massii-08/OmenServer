'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('./rescue');
const T0 = 1e12;
const STONE = { name: 'stone', boundingBox: 'block' }; const AIR = { name: 'air', boundingBox: 'empty' }; const WATER = { name: 'water', boundingBox: 'empty' };
// Trou d'une case (2 de haut) en pleine roche, y 45.
const pit = (x, y, z) => (x === 0 && z === 0 && (y === 45 || y === 46) ? AIR : STONE);

test('pinnedWhy : 0,99 PV ou muré → il ne viendra pas', () => {
  assert.strictEqual(R.pinnedWhy({ hp: 0.99 }), 'hurt');
  assert.strictEqual(R.pinnedWhy({ hp: 15, sheltered: true }), 'sealed');
  assert.strictEqual(R.pinnedWhy({ hp: 15 }), null);
});

test('healFirst : 0,99 PV et 9 points en poche → guérir ; rien à manger ni régénération → non', () => {
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 12, points: 9 }), true);
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 18, points: 0 }), true);
  assert.strictEqual(R.healFirst({ hp: 0.99, food: 12, points: 0 }), false);
  assert.strictEqual(R.healFirst({ hp: 12, food: 12, points: 9 }), false);
  assert.strictEqual(R.healFirst({ hp: 2, food: 12, points: 9, now: T0, restUntil: T0 + 1 }), false);
  // pausep1/NethBot2 : 6,0 PV tout rond n'était « pas blessé ». Commencé, le soin va jusqu'à 10.
  const h = (hp, was) => R.healFirst({ hp, food: 12, points: 9, was });
  assert.deepStrictEqual([h(6), h(6.1), h(9.9, true), h(10, true)], [true, false, true, false]);
});

test('healFirst, dehors la nuit : dès 10 PV et jusqu à 14 ; ailleurs, 6 et 10 comme avant', () => {
  // carte3/NethBot3, 11,88 : 5,1 PV, nourri à 20, ressorti sitôt passé 6 PV ; sept secondes plus tard, deux squelettes, 8,5 → 2,3.
  const h = (hp, out, was) => R.healFirst({ hp, food: 20, points: 0, out, was });
  assert.deepStrictEqual([h(6.1, true), h(8.5, true), h(10, true), h(10.1, true)], [true, true, true, false]);
  assert.deepStrictEqual([h(13.9, true, true), h(14, true, true)], [true, false]);
  assert.deepStrictEqual([h(6, false), h(6.1, false), h(9.9, false, true), h(10, false, true)], [true, false, true, false]);
  assert.deepStrictEqual([R.healTo(true), R.healTo(false), R.HEAL_TO], [14, 10, 10]);
  assert.strictEqual(R.healFirst({ hp: 8.5, food: 17, points: 0, out: true }), false, 'rien ne remonterait : il ne s arrête pas');
  assert.strictEqual(R.healFirst({ hp: 8.5, food: 20, points: 0, out: true, now: T0, restUntil: T0 + 1 }), false);
});

test('healCover : se mettre à l abri d un coup — deux blocs en galerie, un trou en surface, rien dans l eau ni devant un donneur', () => {
  const c = (o) => R.healCover({ open: 9, blocks: 20, ...o });
  assert.strictEqual(c({}), 'pit', 'à découvert, de jour');
  assert.strictEqual(c({ open: 0 }), 'closed');
  assert.strictEqual(c({ under: true, open: 6 }), 'fill', 'au fond : jamais un puits');
  assert.strictEqual(c({ covered: true, open: 2 }), 'fill', 'galerie de montagne');
  assert.strictEqual(c({ covered: true, open: 2, blocks: 1 }), 'pit', 'rien pour boucher : le trou donne ses blocs');
  assert.strictEqual(c({ covered: true, open: 7 }), 'pit', 'grande salle');
  assert.strictEqual(c({ wet: true }), 'none');
  assert.strictEqual(c({ still: true }), 'none', 'on me tend une pièce : pas un bloc entre lui et moi');
  // carteE2/NethBot1, 2,75 : 4 PV, cinq monstres, neuf ouvertures ; dix secondes de blocs posés pour rien.
  const cave = (o) => c({ under: true, foe: 9, home: true, ...o });
  assert.deepStrictEqual([cave({}), cave({ home: false }), cave({ foe: null }), cave({ foe: 20 }), cave({ open: 3 })], ['home', 'fill', 'fill', 'fill', 'fill'], 'grotte ouverte et du monde : chez lui d abord');
});

// 23/12, escp1/NethBot2 : 8,35 PV, faim 4, rien à manger, armure complète, plastron en poche → 22 attentes de 15 à 34 s, dix minutes.
test('donorTrip : la vie qui compte est celle sous l armure ; une vie qui ne remontera pas ne s attend jamais', () => {
  const d = (o) => R.donorTrip({ hp: 8.35, worn: 4, food: 4, points: 0, base: true, ...o });
  assert.strictEqual(d(), 'any', 'escp1 : il part');
  assert.strictEqual(d({ base: false }), 'any');
  assert.strictEqual(d({ hp: 6.5 }), 'base', 'par /home et le rendez-vous seulement');
  assert.strictEqual(d({ hp: 6.5, food: 19 }), 'base');
  assert.strictEqual(d({ hp: 3 }), 'base', 'trop faible et sans régénération : le lieu le plus sûr, le receveur vient');
  assert.strictEqual(d({ hp: 3, food: 19 }), 'rest', 'ses PV remontent : quelques secondes');
  assert.strictEqual(d({ hp: 3, points: 5 }), 'rest', 'il a de quoi manger');
  assert.strictEqual(d({ hp: 6.5, food: 19, base: false }), 'rest', 'à pied, il faut 8 PV');
  assert.strictEqual(d({ hp: 8.35, worn: 2, food: 19 }), 'rest', 'sans armure complète, l ancienne règle : 10 PV');
  assert.strictEqual(d({ hp: 10, worn: 0 }), 'any');
});

test('donorTrip : jamais plus de deux refus de suite', () => {
  const d = (rests, base = false) => R.donorTrip({ hp: 4, worn: 4, food: 19, points: 9, base, rests });
  assert.deepStrictEqual([d(0), d(1), d(2)], ['rest', 'rest', 'any']);
  assert.strictEqual(d(2, true), 'base');
});

test('rescueFoodPoints : repu → tout ce qu il a ; affamé → il garde sa réserve', () => {
  assert.strictEqual(R.rescueFoodPoints({ points: 8, food: 20 }), 8);
  assert.strictEqual(R.rescueFoodPoints({ points: 8, food: 12 }), 0);
  assert.strictEqual(R.rescueFoodPoints({ points: 20, food: 12 }), 8);
  assert.strictEqual(R.rescueFoodPoints({ points: 13, food: 12, hurt: true }), 7, 'lui est blessé : je garde un repas');
});

test('deadlySpot : rdvp1/NethBot1 44,08 — mort il y a 40 s, monstres sur place → pas maintenant', () => {
  const s = { death: { x: 70, y: 87, z: 85, at: T0 - 40000 }, mate: { x: 70, z: 92 }, now: T0, hp: 20, seen: 5 };
  assert.strictEqual(R.deadlySpot(s), 'mobs');
  assert.strictEqual(R.deadlySpot({ ...s, seen: 0 }), null, 'ils sont partis : on livre');
  assert.strictEqual(R.deadlySpot({ ...s, seen: 1 }), null);
  assert.strictEqual(R.deadlySpot({ ...s, seen: 1, hp: 9 }), 'mobs');
  assert.strictEqual(R.deadlySpot({ ...s, mate: { x: 150, z: 92 } }), null, 'il a bougé');
  assert.strictEqual(R.deadlySpot({ ...s, seen: null }), 'unseen');
  assert.strictEqual(R.deadlySpot({ ...s, seen: null, now: T0 + 60000 }), null, 'jamais une longue attente');
  assert.strictEqual(R.deadlySpot({ ...s, death: null }), null);
});

test('roomCells : à deux dans un trou d une case → 3 blocs de recul à creuser, jamais vers l eau', () => {
  const me = { x: 0.5, y: 45, z: 0.5 }; const mate = { x: 0.5, y: 45, z: 0.4 };
  assert.strictEqual(R.roomCells(pit, me, mate).length, 6);
  const wet = (x, y, z) => (x >= 2 && z === 0 ? WATER : pit(x, y, z));
  assert.ok(R.roomCells(wet, me, mate).every((c) => c.x <= 0));
  assert.strictEqual(R.roomCells((x, y, z) => (y >= 45 && (x || z) ? WATER : pit(x, y, z)), me, mate), null);
  assert.deepStrictEqual(R.roomCells((x, y) => (y < 45 ? STONE : AIR), me, mate), [], 'en plaine : rien à creuser');
});

test('wallCells : la paroi du receveur muré ; rien si on se voit ; jamais une paroi qui retient l eau', () => {
  const two = (x, y, z) => (z === 0 && (x === 0 || x === 2) && (y === 45 || y === 46) ? AIR : STONE);
  const a = { x: 0.5, y: 45, z: 0.5 }; const b = { x: 2.5, y: 45, z: 0.5 };
  const w = R.wallCells(two, a, b);
  assert.ok(w.length >= 1 && w.every((c) => c.x === 1 && c.z === 0));
  assert.deepStrictEqual(R.wallCells((x, y) => (y < 45 ? STONE : AIR), a, b), []);
  assert.strictEqual(R.wallCells((x, y, z) => (z === 1 ? WATER : two(x, y, z)), a, b), null);
});

// Le vrai texte de healFirstStep (index.js) : à l'abri, guérir, puis rendre la main sans échec ; sans effet, ne pas s'y enfermer.
const vm = require('node:vm');
const SRC = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');
const fnSrc = (name) => { const i = SRC.search(new RegExp('^(async )?function ' + name + '\\(', 'm')); assert.ok(i >= 0, name); return SRC.slice(i, SRC.indexOf('\n}\n', i) + 2); };
function healSandbox(o = {}) {
  const clock = { t: T0 };
  const sb = { rescue: R, calls: [], events: [], clock, lastShelterT: 0, HEAL_EXIT_WAIT_MS: 20000, HEAL_ROUNDS: 3, _healRestUntil: 0, _healing: false, _lifeGen: 1, lifeStale: () => false, Date: { now: () => clock.t }, Math,
    bot: { health: 0.99, food: 12, entity: { position: { x: 0, y: o.under === false ? 70 : 45, z: 0 } }, time: { timeOfDay: 4000 }, ...o.bot },
    foodPoints: () => (o.points == null ? 9 : o.points), buildCtxInv: () => ({}), taskToken: { cancelled: false }, isInWater: () => !!o.wet, giftHoldsStill: () => false,
    isNight: () => !!o.night, _rdvBusy: false, _rdvPending: null, _giftRecvBusy: false, _foodRecvBusy: false, _healingOut: false, _healOutRestUntil: 0,
    nightUndergroundNow: () => o.under !== false, rockAbove: () => o.under !== false, cellBlockCount: () => 20, spawnDangerNow: () => null, cellSealedNow: () => sb.closed === true,
    nightSealOpen: () => (sb.closed ? [] : Array.from({ length: o.open || 2 })), stopMotion() {}, withTimeout: (p) => p, nightSeal: async () => { sb.calls.push('seal'); sb.closed = true; },
    hideFromThreat: async (why, d, opt) => { sb.calls.push('trou:' + why); if (o.pitFails) return { ok: false, reason: 'no_fall' }; await opt.inside({ sealed: true, mode: 'pit', depth: 3, token: { cancelled: !!o.called } }); sb.calls.push('dehors'); return { ok: true }; },
    recoverLowHp: async (n, opt) => { sb.calls.push(n + ':' + opt.targetHp + (opt.sealed ? ':clos' : '')); clock.t += 20000; const g = o.gain == null ? 9.5 : o.gain; sb.bot.health += g; return { outcome: sb.bot.health >= opt.targetHp ? 'healed' : 'timeout' }; } };
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  vm.runInContext(['healOutNow', 'healDueNow', 'healFirstStep'].map(fnSrc).join('\n'), sb);
  return sb;
}

test('healFirstStep : en galerie, muré, soigné à 10 PV, puis le planner re-décide ; sans gain → le but repart', async () => {
  const ok = healSandbox();
  const r = await ok.healFirstStep({ name: 'iron_deep' });
  assert.deepStrictEqual([ok.calls.join(), r.wait, r.reason], ['seal,iron_deep:10:clos', true, 'recovering']);
  const e = ok.events.find((x) => x.type === 'heal_first');
  assert.deepStrictEqual([e.how, e.hp0, e.goal, e.took_ms, e.outcome], ['fill', 0.99, 'iron_deep', 20000, 'healed']);
  assert.strictEqual(await ok.healFirstStep({ name: 'iron_deep' }), null, 'guéri : le but part tout de suite');
  const no = healSandbox({ gain: 0 });
  await no.healFirstStep({ name: 'iron_deep' });
  assert.strictEqual(await no.healFirstStep({ name: 'iron_deep' }), null);
  assert.ok(SRC.indexOf('await healFirstStep(g)') < SRC.indexOf('runGoalSkill(g, _gen)'));
});

test('healFirstStep : en surface, il mange DANS un trou couvert ; trou raté → il se soigne quand même', async () => {
  const sb = healSandbox({ under: false, open: 9 });
  await sb.healFirstStep({ name: 'logs' });
  assert.strictEqual(sb.calls.join(), 'trou:heal,logs:10:clos,dehors');
  const bad = healSandbox({ under: false, open: 9, pitFails: true });
  await bad.healFirstStep({ name: 'logs' });
  assert.strictEqual(bad.calls.join(), 'trou:heal,logs:10');
  assert.strictEqual(bad.events.at(-1).how, 'open');
  const wet = healSandbox({ under: false, wet: true });
  await wet.healFirstStep({ name: 'logs' });
  assert.strictEqual(wet.calls.join(), 'logs:10');
});

test('healFirstStep : interrompu (un donneur l appelle, une fuite) → pas de soin à découvert, et on y revient dans dix secondes, pas trois minutes', async () => {
  const sb = healSandbox({ under: false, open: 9, called: true });
  assert.strictEqual((await sb.healFirstStep({ name: 'logs' })).outcome, 'cancelled');
  assert.strictEqual(sb.calls.join(), 'trou:heal,dehors');
  assert.strictEqual(await sb.healFirstStep({ name: 'logs' }), null, 'le but passe');
  sb.clock.t += 10000;
  assert.ok(await sb.healFirstStep({ name: 'logs' }));
});

test('healFirstStep : grotte ouverte, monstres autour → /home safe, et le trou se creuse là-haut ; /home refusé → il bouche', async () => {
  const cave = (warped) => {
    const sb = healSandbox({ open: 9 });
    Object.assign(sb, { lowHpSignals: () => ({ threatDist: 9 }), foodHomeDist: () => 40,
      healWarpHome: async () => { sb.calls.push('home'); if (warped) sb.nightUndergroundNow = () => false; return warped; } });
    return sb;
  };
  const ok = cave(true);
  await ok.healFirstStep({ name: 'furnace' });
  assert.strictEqual(ok.calls.join(), 'home,trou:heal,furnace:10:clos,dehors');
  assert.deepStrictEqual([ok.events.at(-1).how, ok.events.at(-1).home], ['pit', true]);
  const no = cave(false);
  await no.healFirstStep({ name: 'furnace' });
  assert.strictEqual(no.calls.join(), 'home,seal,furnace:10:clos');
});

test('healWarpHome : /home tout de suite, sans se murer d abord (la grotte est trop ouverte pour ça) ; le verrou de remontée est rendu', async () => {
  const calls = [];
  const sb = vm.createContext({ _surfaceTripBusy: false, HOME_SAFE: 'safe', SURFACE_TRIP_SETTLE_MS: 1500, stopMotion() {}, swallow() {}, sleep: async () => {},
    withTimeout: (p) => p, safeWarpHome: async (n, o) => { calls.push(`${n}:${o.ctx}:${o.tactic}`); return { warped: true }; } });
  vm.runInContext(fnSrc('healWarpHome'), sb);
  assert.strictEqual(await sb.healWarpHome(), true);
  assert.deepStrictEqual([calls, sb._surfaceTripBusy], [['safe:heal:none'], false]);
  sb._surfaceTripBusy = true;
  assert.strictEqual(await sb.healWarpHome(), false, 'une remontée est déjà en route');
});

test('healFirstStep : chassé de sa case en plein soin → il se remet à l abri là où il est, trois fois au plus', async () => {
  const sb = healSandbox();
  let n = 0;
  const heal = sb.recoverLowHp;
  sb.recoverLowHp = async (a, b) => { if (n++) return heal(a, b); sb.calls.push('chassé'); sb.closed = false; sb.nightUndergroundNow = sb.rockAbove = () => false; return { outcome: 'moved' }; };
  await sb.healFirstStep({ name: 'iron_deep' });
  assert.strictEqual(sb.calls.join(), 'seal,chassé,trou:heal,iron_deep:10:clos,dehors');
  assert.deepStrictEqual([sb.events.at(-1).outcome, sb.events.at(-1).moved], ['healed', 1]);
  const lost = healSandbox({ under: false, open: 9, pitFails: true });
  lost.recoverLowHp = async () => { lost.calls.push('chassé'); return { outcome: 'moved' }; };
  await lost.healFirstStep({ name: 'logs' });
  assert.strictEqual(lost.calls.filter((c) => c === 'chassé').length, 3);
});

test('healFirstStep : ça remonte encore quand la minute est passée → il continue, il ne repart pas à 7 PV', async () => {
  const sb = healSandbox({ gain: 5 });
  await sb.healFirstStep({ name: 'iron_deep' });
  assert.strictEqual(sb.calls.join(), 'seal,iron_deep:10:clos,iron_deep:10:clos');
  assert.ok(sb.bot.health >= 10);
});

// ── carte3/NethBot3, 11,88 : 5,1 PV, le ventre plein, ressorti de son trou en pleine nuit sitôt passé 6 PV ──
const outside = (o = {}) => healSandbox({ under: false, open: 9, night: true, gain: 5.5, ...o, bot: { health: 8.5, food: 20, ...o.bot } });

test('healFirstStep, dehors la nuit : à 8,5 PV, un trou et jusqu à 14 PV ; de jour ou sous terre, il ne s arrête pas', async () => {
  const sb = outside();
  await sb.healFirstStep({ name: 'descend_y54' });
  assert.strictEqual(sb.calls.join(), 'trou:heal,descend_y54:14:clos,dehors');
  assert.deepStrictEqual([sb.events.at(-1).outcome, sb.events.at(-1).out], ['healed', true]);
  assert.strictEqual(await sb.healFirstStep({ name: 'descend_y54' }), null, 'à 14 PV il repart');
  assert.strictEqual(await outside({ night: false }).healFirstStep({ name: 'logs' }), null);
  assert.strictEqual(await outside({ under: true }).healFirstStep({ name: 'iron_deep' }), null);
  const cave = outside({ under: true, open: 2, bot: { health: 5 } });
  await cave.healFirstStep({ name: 'iron_deep' });
  assert.strictEqual(cave.calls.join(), 'seal,iron_deep:10:clos', 'sous terre, la nuit : 10 PV, comme avant');
});

test('healFirstStep, dehors la nuit : la cible est relevée avant de creuser, et après le /home', async () => {
  const sb = outside();
  const hide = sb.hideFromThreat;
  sb.hideFromThreat = (...a) => { sb.nightUndergroundNow = () => true; return hide(...a); };   // au fond de son trou, il se croit sous terre
  await sb.healFirstStep({ name: 'logs' });
  assert.strictEqual(sb.calls.join(), 'trou:heal,logs:14:clos,dehors');
  const up = healSandbox({ open: 9, night: true, gain: 13.5 });
  Object.assign(up, { lowHpSignals: () => ({ threatDist: 9 }), foodHomeDist: () => 40, healWarpHome: async () => { up.calls.push('home'); up.nightUndergroundNow = () => false; return true; } });
  await up.healFirstStep({ name: 'furnace' });
  assert.strictEqual(up.calls.join(), 'home,trou:heal,furnace:14:clos,dehors', 'remonté d une grotte : dehors aussi');
});

test('healFirstStep, dehors la nuit : une pièce à livrer, un rendez-vous, une remise en cours, ou dans l eau → les seuils du jour', async () => {
  for (const v of ['_rdvBusy', '_rdvPending', '_giftRecvBusy', '_foodRecvBusy', '_healing', '_healingOut', '_healRestUntil', '_healOutRestUntil']) assert.match(SRC, new RegExp('^let ' + v + '\\b', 'm'), v);
  const logs = { name: 'logs' };
  for (const [g, over, wet] of [[{ name: 'help_deliver', skill: 'deliverIronAid' }, {}], [logs, { _rdvBusy: true }], [logs, { _rdvPending: { at: T0 } }], [logs, { _giftRecvBusy: true }], [logs, { _foodRecvBusy: true }], [logs, {}, true]]) {
    const at = (health) => Object.assign(outside({ wet, bot: { health } }), over);
    assert.strictEqual(await at(8.5).healFirstStep(g), null, g.name + JSON.stringify(over) + wet);
    const low = at(5);
    await low.healFirstStep(g);
    assert.ok(low.calls.join().includes(g.name + ':10'), low.calls.join());
  }
});

test('healFirstStep, dehors la nuit : un donneur appelle → il rend la main au-dessus de 6 PV ; en dessous, le soin d abord, comme avant', async () => {
  const sb = outside({ open: 2 });
  sb.rockAbove = () => true;                                   // galerie de montagne bouchée : pas d'abri que l'appel puisse annuler
  const seen = [];
  sb.recoverLowHp = async (n, { token }) => {
    for (const [hp, call] of [[8.5, null], [8.5, { at: T0 }], [6, { at: T0 }]]) { sb.bot.health = hp; sb._rdvPending = call; seen.push(!!(token && token.cancelled)); }
    return { outcome: 'cancelled' };
  };
  await sb.healFirstStep({ name: 'mountain_iron' });
  assert.deepStrictEqual(seen, [false, true, false]);
});

test('healDueNow : commencé à 8,5 PV dehors, il ne retient plus personne au rendez-vous, sous terre ou au matin ; commencé à 5, jusqu à 10 comme avant', () => {
  for (const change of [(s) => { s._rdvBusy = true; }, (s) => { s.nightUndergroundNow = () => true; }, (s) => { s.isNight = () => false; }]) {
    const sb = outside();
    assert.strictEqual(sb.healDueNow(), true);
    change(sb);
    assert.strictEqual(sb.healDueNow(), false);
    const low = outside({ bot: { health: 5 } });
    low.healDueNow();
    change(low);
    const at = (hp) => { low.bot.health = hp; return low.healDueNow(); };
    assert.deepStrictEqual([at(9.5), at(10)], [true, false]);
  }
});

test('healFirstStep : sans effet à 8,5 PV, il ne retarde pas le soin d un mourant ; sans effet à 3 PV, il attend dehors aussi', async () => {
  const sb = outside({ gain: 0 });
  const at = async (hp) => { sb.bot.health = hp; return !!(await sb.healFirstStep({ name: 'logs' })); };
  assert.deepStrictEqual([await at(8.5), await at(8.5), await at(3), await at(3), await at(8.5)], [true, false, true, false, false]);
});

test('le butin d une mort passe avant ce soin, et 14 PV suffisent pour y retourner', () => {
  const run = fnSrc('runSkillWithTelemetry');
  assert.ok(run.indexOf('await lootRetryStep()') > 0 && run.indexOf('await lootRetryStep()') < run.indexOf('await healFirstStep(g)'));
  assert.ok(require('./deathLoot').RETRY_HP <= R.healTo(true));
});

// ── carteB10/NethBot1 18,9 : 3 PV, sa galerie continue ; pausep1/NethBot1 15,74 : 2,56 PV et de la chair en poche, il descend ──
const HF = require('./hungerFirst');
function cutSandbox(o = {}) {
  const skill = { cancelled: false, skillParent: { cancelled: false } };
  const sb = { events: [], NO_GIVE: true, IS_MAPPER: false, rescue: R, dyingHungry: HF.dyingHungry, _dying: false, _dyingSaidAt: 0, _healing: false, _healingOut: false, _healRestUntil: 0, _healOutRestUntil: 0, Date: { now: () => T0 },
    isNight: () => false, nightUndergroundNow: () => true, duelActive: () => false, _rdvPending: null, _giftRecvBusy: false, _foodRecvBusy: false,
    _skillInFlight: 1, _curGoal: { name: 'iron_deep', skill: 'branchMine', at: T0 - 20000 }, _grazePreempted: null, _foodRunBusy: false, _huntCookBusy: 0, _rdvBusy: false, _stillBusy: false,
    _imminentBusy: false, _armorBusy: false, _sideTrip: false, _migrating: false, _escaping: false, _deathDebtBusy: false, _foodTripBusy: false, _craftDepth: 0, _nightHold: 0, _shelterInFlight: null,
    bot: { health: o.hp, food: o.food, entity: { position: { x: 0, y: 14, z: 0 } }, pvp: {}, currentWindow: null }, foodPoints: () => o.points || 0, buildCtxInv: () => ({}),
    isInWater: () => false, criticalGesture: () => false, stopMotion() { sb.stopped = true; }, taskToken: skill, skill };
  Object.assign(sb, o.over);
  sb.emit = (e) => sb.events.push(e);
  vm.createContext(sb);
  vm.runInContext([SRC.match(/^const DYING_CUT = .*$/m)[0], ...['dyingNow', 'healOutNow', 'healDueNow', 'dyingCutTick'].map(fnSrc), 'dyingCutTick();'].join('\n'), sb);
  return sb;
}

test('dyingCutTick : 3 PV en pleine galerie → le but est coupé, qu il ait de quoi se soigner ou non', () => {
  const b10 = cutSandbox({ hp: 3, food: 11 });
  assert.deepStrictEqual([b10.skill.cancelled, b10.stopped, b10.events[0].type, b10._grazePreempted], [true, true, 'food_only_cut', 'iron_deep']);
  const heal = cutSandbox({ hp: 2.56, food: 16, points: 4, over: { _curGoal: { name: 'descend_y16', skill: 'descendDiagonal', at: T0 - 20000 } } });
  assert.deepStrictEqual([heal.skill.cancelled, heal.events[0].type, heal.events[0].goal], [true, 'heal_cut', 'descend_y16']);
  assert.strictEqual(cutSandbox({ hp: 5, food: 20 }).events[0].type, 'heal_cut', 'la vie remonte : on l attend à l abri');
  assert.strictEqual(cutSandbox({ hp: 3, food: 11, over: { _armorBusy: true } }).events.length, 0, 'à la forge : il finit');
  assert.strictEqual(cutSandbox({ hp: 3, food: 11, over: { _armorBusy: true, _sideTrip: true } }).skill.cancelled, true, 'parti miner pendant la cuisson : coupé comme en galerie');
  for (const o of [{ hp: 8, food: 11 }, { hp: 3, food: 16, points: 4, over: { _healRestUntil: T0 + 1000 } }, { hp: 3, food: 16, points: 4, over: { bot: { health: 3, food: 16, entity: {}, pvp: { target: {} }, currentWindow: null } } }]) {
    assert.strictEqual(cutSandbox(o).events.length, 0);
  }
});

test('dyingCutTick, dehors la nuit : à 9 PV le but est coupé ; ni de jour, ni sous terre, ni en plein duel, ni à 12 PV pour les deux derniers', () => {
  const at = (hp, over) => cutSandbox({ hp, food: 20, over: { isNight: () => true, nightUndergroundNow: () => false, ...over } }).events.map((e) => e.type).join();
  assert.strictEqual(at(9), 'heal_cut');
  assert.deepStrictEqual([at(9, { isNight: () => false }), at(9, { nightUndergroundNow: () => true }), at(9, { duelActive: () => true }), at(12, { _healingOut: true })], ['', '', '', '']);
  assert.deepStrictEqual([at(5, { duelActive: () => true }), at(9, { _healing: true, duelActive: () => true })], ['heal_cut', 'heal_cut'], 'commencé à 6 PV ou moins : comme avant');
});
