'use strict';
// Câblage index.js du bouclier tenu en continu (25/10). Sandbox vm : fonctions de NIVEAU MODULE extraites
// (piège #56) sur un faux bot. Mesure live d'origine : NethBot3 session 744, 4 pièces de fer + bouclier en
// main secondaire, mort 3× « shot by Skeleton » sans avoir levé le bouclier (items() ne voit pas le slot 45).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const G = require('./shieldGuard');
const { auraTarget } = require('./aura');
const { shooterSees } = require('./skeletonResponse');
const { RANGED } = require('./reflexes');
const duel = require('./duel');
const crowd = require('./crowd');
const creeperFight = require('./creeperFight');
const { isCreeperFusing } = require('./creeper');
const parry = require('./parry');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const grab = (re, label) => { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; };
const fnSrc = (n) => grab(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), n);
const constSrc = (n) => grab(new RegExp(`^const ${n} = [^;]+;`, 'm'), n);

function setup({ offhand = { name: 'shield' }, bag = [], skel = { x: 8, y: 64, z: 0 }, wall = false, pvpTarget = null, using = false, drawn = false, moving = false, flight = null } = {}) {
  const calls = { sent: [], act: [], deact: 0, equip: [], look: 0, resp: [] };
  const slots = []; slots[45] = offhand;
  const ents = {};
  if (skel) ents[7] = { id: 7, name: 'skeleton', type: 'hostile', metadata: { 8: drawn ? 1 : 0 }, position: Object.assign({ offset: (a, b, c) => ({ x: skel.x + a, y: skel.y + b, z: skel.z + c }) }, skel) };
  const bot = {
    health: 20, entity: { id: 1, position: { x: 0, y: 64, z: 0 }, yaw: 0, onGround: true }, entities: ents, handlers: {},
    inventory: { slots, items: () => bag },
    usingHeldItem: using,
    pvp: { target: pvpTarget },
    pathfinder: { isMoving: () => moving },
    blockAt: (v) => ({ boundingBox: (v.y <= 63 || (wall && v.x === 4 && v.y <= 66)) ? 'block' : 'empty', shapes: [[0, 0, 0, 1, 1, 1]] }),
    activateItem(off) { calls.act.push(!!off); this.usingHeldItem = true; },
    deactivateItem() { calls.deact++; this.usingHeldItem = false; },
    equip: async (it, dest) => { calls.equip.push([it.name, dest]); },
    lookAt: async () => { calls.look++; },
    getControlState: (k) => k === 'back' && moving,
    on(ev, f) { this.handlers[ev] = f; },
    _client: { on(ev, f) { bot.handlers['raw:' + ev] = f; }, write(n) { calls.sent.push(n); } },
  };
  const events = [];
  const clock = { t: 1_700_000_000_000 };
  const sb = Object.assign({ bot, RANGED, shooterSees, Date: { now: () => clock.t }, Math, Object, auraTarget, canSeeEntityNow: () => true,
    emit: (e) => events.push(e), vec3Lib: (x, y, z) => ({ x, y, z }), 
    escapeMaster: () => flight, _waterEscape: null, _respawnFlee: null, _creeperFlee: null, _crowd: null, creeperFight, isCreeperFusing, eatLockActive: () => bot._eatLockUntil > clock.t,
    skeletonRespond: (e, from) => { calls.resp.push([e.id, from]); return { action: 'rush' }; }, giftHoldsStill: () => !!sb.gift, duelActive: () => !!sb.dueling,
    duel, crowd, duelBusy: () => !!sb.busy, bestWeapon: () => bag.find((i) => /_sword$/.test(i.name)) || null, foeHeldName: (e) => (e.equipment ? e.equipment[0].name : null), _auraLastHitAt: 0, BLOW_COVER_MS: parry.COVER_MS, BLOW_STILL_MS: parry.STILL_MS }, G, parry);
  vm.createContext(sb);
  vm.runInContext(`'use strict';
    ${constSrc('SKEL_RANGE')}
    let _shieldRaised = false; let _shieldGuardWant = false; let _shieldWrappedBot = null;
    let _shieldEquipAt = -Infinity; let _shieldEmitAt = -Infinity; let _shieldRaises = 0; let _skelRushBusy = false;
    let _shieldThreats = []; let _shieldReadAt = 0; let _shieldRaisedAt = 0; let _pin = null;
    ${constSrc('_shieldWatch')}
    let _shieldBlows = []; let _parry = null; let _parryIdleMs = 0; let _shieldLoweredAt = 0; let _flightParry = null; let _flightWhy = null;
    ${constSrc('CREEPER_SCAN_RADIUS')}
    ${/^const _blowWatch = /m.test(SRC) ? constSrc('_blowWatch') : ''}
    ${['_skelBlockAt', 'skeletonSees', '_skelShield', 'shieldPulseRelease', 'wireShieldGuard', 'shieldOnArm', 'shieldFlight', 'arrowDue', 'underFire', 'shieldAim', 'noteArrow', 'noteBlow', 'blowDue', 'parryTick', 'flightParryTick', 'shotComing', 'stillOnPurpose', 'shieldGuardTick'].filter((n) => SRC.includes(`function ${n}(`)).map(fnSrc).join('\n')}
    globalThis.api = { tick: shieldGuardTick, shield: _skelShield, release: shieldPulseRelease, aim: shieldAim, due: arrowDue, fire: underFire, blow: typeof blowDue === 'function' ? blowDue : () => false, shot: typeof shotComing === 'function' ? shotComing : () => null,
      get raised() { return _shieldRaised; }, get want() { return _shieldGuardWant; } };`, sb);
  /** Ticks de 50 ms pendant `ms`, l'arc dans l'état `d`. */
  const run = (ms, d) => { if (d != null && ents[7]) ents[7].metadata[8] = d ? 1 : 0; for (let i = 0; i < ms; i += 50) { clock.t += 50; sb.api.tick(); } };
  return { bot, sb, calls, events, clock, run, api: sb.api };
}

/** L'écart, en degrés, entre le regard voulu et ce qui est en (x, z). */
const offTo = (h, x, z) => { const a = h.api.aim().yaw - Math.atan2(-x, -z); return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) * 180 / Math.PI; };

/** Une flèche de `id` apparaît, comme le serveur l'annonce ; `at` : ailleurs que devant lui. */
const loose = (h, id, at = {}) => {
  const by = h.bot.entities[id].position;
  h.bot.entities[90] = { id: 90, name: 'arrow', type: 'projectile', position: { x: by.x, y: by.y + 1.5, z: by.z } };
  h.bot.handlers['raw:spawn_entity'](Object.assign({ entityId: 90, type: 6, x: by.x, y: by.y + 1.5, z: by.z, objectData: id }, at));
  delete h.bot.entities[90];
};

test('_skelShield trouve le bouclier en MAIN SECONDAIRE (avant : null → jamais levé)', () => {
  const h = setup();
  assert.strictEqual(h.sb.api.shield().name, 'shield');
});

test('squelette qui voit le bot à 8 blocs → bouclier levé (main secondaire), UNE seule fois sur 3 ticks', () => {
  const h = setup();
  h.sb.api.tick(); h.sb.api.tick(); h.sb.api.tick();
  assert.deepStrictEqual(h.calls.act, [true], 'pas de relance de use_item (délai vanilla de 5 ticks)');
  assert.strictEqual(h.sb.api.raised, true);
  assert.ok(h.events.some((e) => e.type === 'shield_guard' && e.act === 'raise'));
  assert.ok(Math.abs(h.sb.api.aim().yaw - Math.atan2(-8, 0)) < 1e-6, 'face au tireur à l\'arrêt');
});

test('les gestes d ailleurs savent que c est le bouclier qui est levé, pas une bouchée', () => {
  const h = setup();
  const up = [h.bot._mcaShieldUp];
  h.sb.api.tick(); up.push(h.bot._mcaShieldUp);
  h.bot.deactivateItem(); up.push(h.bot._mcaShieldUp);
  h.bot.activateItem(); up.push(h.bot._mcaShieldUp);
  assert.deepStrictEqual(up.map(Boolean), [false, true, false, false]);
});

test('l\'impulsion historique de 2 s ne baisse PAS un bouclier que le garde tient', () => {
  const h = setup();
  h.sb.api.tick();
  assert.strictEqual(h.sb.api.release(), false);
  assert.strictEqual(h.calls.deact, 0);
});

test('squelette disparu → bouclier baissé', () => {
  const h = setup();
  h.sb.api.tick();
  delete h.bot.entities[7];
  h.sb.api.tick();
  assert.strictEqual(h.calls.deact, 1);
  assert.strictEqual(h.sb.api.raised, false);
});

test('mur entre les deux (pas de ligne de vue) → pas levé', () => {
  const h = setup({ wall: true });
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.act, []);
});

test('cible pvp à portée de coup → baissé pour frapper', () => {
  const h = setup({ skel: { x: 2, y: 64, z: 0 } });
  h.bot.pvp.target = h.bot.entities[7];
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.act, []);
});

test('repas en cours (main principale utilisée) → on ne l\'interrompt pas', () => {
  const h = setup({ using: true });
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.act, []);
  assert.strictEqual(h.calls.deact, 0);
});

test('bouclier dans le SAC + tireur qui voit → équipé en main secondaire', () => {
  const h = setup({ offhand: null, bag: [{ name: 'shield' }] });
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.equip, [['shield', 'off-hand']]);
});

// ─── AU RYTHME DE L'ARC (23/12) ────────────────────────────────────────────────────────────────
test('en marche : baissé tant que l arc est au repos, levé avant la flèche, baissé quand elle est passée', () => {
  const h = setup({ moving: true });
  h.run(300);
  assert.deepStrictEqual(h.calls.act, [], 'il court');
  assert.strictEqual(h.api.aim(), null, 'et regarde son chemin');
  h.run(300, true);
  assert.deepStrictEqual(h.calls.act, [], 'arc à peine bandé');
  h.run(200);
  assert.deepStrictEqual(h.calls.act, [true]);
  assert.strictEqual(h.api.due(), true);
  assert.ok(h.api.aim());
  h.run(400); h.run(300, false);
  assert.strictEqual(h.api.raised, true, 'elle vole');
  h.run(400);
  assert.strictEqual(h.api.raised, false);
  assert.strictEqual(h.api.due(), false);
});

test('une bouchée en cours : la flèche passe avant, la bouchée est relâchée et son verrou aussi', () => {
  const h = setup({ using: true, moving: true });
  h.bot._eatLockUntil = h.clock.t + 2600;
  h.run(100); h.run(500, true);
  assert.strictEqual(h.calls.deact, 1);
  assert.deepStrictEqual(h.calls.act, [true]);
  assert.strictEqual(h.bot._eatLockUntil, 0);
});

test('au contact du tireur aussi, on pare la flèche avant de frapper', () => {
  const h = setup({ skel: { x: 2, y: 64, z: 0 } });
  h.bot.pvp.target = h.bot.entities[7];
  h.run(100); h.run(500, true);
  assert.deepStrictEqual(h.calls.act, [true]);
});

// Mesuré sur Paper (pose.js, 23/12) : poser un bloc baisse le bouclier côté serveur ; levé pendant une bouchée, il est ignoré ;
// manger bouclier levé aussi. En arène, 9 flèches reçues de face « bouclier levé depuis 0,7 à 5,7 s », juste après un muret.
test('un bloc posé fait baisser le bouclier au serveur : relevé au tick suivant', () => {
  const h = setup();
  h.run(100);
  assert.deepStrictEqual(h.calls.act, [true]);
  h.bot._client.write('position', {});
  h.run(100);
  assert.deepStrictEqual(h.calls.act, [true], 'un paquet ordinaire ne change rien');
  h.bot._client.write('block_place', {});
  assert.strictEqual(h.api.raised, false);
  h.run(50);
  assert.deepStrictEqual(h.calls.act, [true, true]);
  assert.deepStrictEqual(h.calls.sent, ['position', 'block_place'], 'les paquets passent');
});

test('se servir de la main droite bouclier levé : il est baissé d abord, sinon le serveur ignore le geste', () => {
  const h = setup();
  h.run(100);
  h.bot.activateItem();
  assert.strictEqual(h.calls.deact, 1);
  assert.strictEqual(h.api.raised, false);
});

test('lave, sorcière, passage fermé, course après une mort, nage : les jambes d abord, la flèche arrive ou pas', () => {
  for (const flight of ['lava', 'witch', 'witch_fight', 'gate', 'respawn', null]) {
    const h = setup({ moving: true, flight });
    if (!flight) h.sb._waterEscape = {};
    h.run(100); h.run(1000, true);
    assert.deepStrictEqual(h.calls.act, [], String(flight));
    assert.strictEqual(h.api.aim(), null);
  }
});

// ─── EN PLEINE FUITE DEVANT UN CREEPER OU UN GROUPE (24/12) ───
/** Un archer à 10 blocs à l'est ; il fuit le creeper à `x` (est ou ouest). */
function fleeing({ x = 7, by = 'creeper', run = { mode: 'run', mark: { x: 0, y: 64, z: 0 }, walling: false } } = {}) {
  const h = setup({ moving: true, flight: by, skel: { x: 10, y: 64, z: 0 } });
  h.leg = h.sb[by === 'creeper' ? '_creeperFlee' : '_crowd'] = run;
  if (by === 'creeper') h.c = h.bot.entities[9] = { id: 9, name: 'creeper', type: 'hostile', metadata: { 16: -1 }, position: { x, y: 64, z: 0 } };
  return h;
}

// carteB29/NethBot2 6,72 à 6,82 : quatre flèches de suite, creeper à 5-10 blocs mèche éteinte, bouclier au bras jamais levé.
test('fuite devant un creeper : il court pendant que l arc se bande, pare, et repart au tick suivant', () => {
  const h = fleeing();
  h.run(100); h.run(650, true);
  assert.deepStrictEqual(h.calls.act, [], 'il court encore');
  h.run(200);
  assert.deepStrictEqual(h.calls.act, [true]);
  assert.ok(offTo(h, 10, 0) < 1, 'face à l archer');
  assert.strictEqual(h.leg.mark, null, 'immobile exprès : la course ne se croit pas coincée');
  h.run(150); h.run(200, false);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  h.run(50);
  assert.deepStrictEqual([h.api.raised, h.api.aim()], [false, null]);
  const e = h.events.find((q) => q.type === 'flight_parry');
  assert.deepStrictEqual([e.flee, e.mode, e.got, e.creeper, e.shooter], ['creeper', 'run', 'blocked', 7, 10]);
  assert.ok(e.ms <= 450, `${e.ms} ms au pas`);
});

test('mèche allumée, creeper trop près, mur en cours : il court, et la flèche reçue dit pourquoi', () => {
  const lit = fleeing({ x: 5 }); lit.c.metadata[16] = 1;
  const near = fleeing({ x: -4 });
  const wall = fleeing({ run: { mode: 'wall', walling: true } });
  for (const [h, skip] of [[lit, 'fuse'], [near, 'near'], [wall, 'busy']]) {
    h.run(100); h.run(1000, true);
    assert.deepStrictEqual(h.calls.act, [], skip);
    h.bot.handlers.entityHurt(h.bot.entity, h.bot.entities[7]);
    const e = h.events.find((q) => q.type === 'arrow');
    assert.deepStrictEqual([e.why, e.skip], ['flight', skip]);
  }
});

test('la flèche reçue en fuite dit pourquoi il ne s est pas arrêté quand il en était encore temps', () => {
  const h = fleeing({ x: -3.5 });
  h.run(100); h.run(950, true); loose(h, 7); h.run(200, false);
  h.bot.handlers.entityHurt(h.bot.entity, h.bot.entities[7]);
  assert.strictEqual(h.events.find((q) => q.type === 'arrow').skip, 'near');
});

test('la mèche s allume pendant qu il pare : il repart tout de suite', () => {
  const h = fleeing({ x: 5 });
  h.run(100); h.run(850, true);
  assert.strictEqual(h.api.raised, true);
  h.c.metadata[16] = 1;
  h.run(50);
  assert.strictEqual(h.api.raised, false);
  assert.strictEqual(h.events.find((q) => q.type === 'flight_parry').got, 'fuse');
});

test('repli devant un groupe : la flèche, si personne ne peut frapper dans le dos', () => {
  const z = (x) => ({ id: 8, name: 'zombie', type: 'hostile', isValid: true, position: { x, y: 64, z: 0 } });
  const far = fleeing({ by: 'crowd', run: { target: {}, mark: { x: 9, y: 64, z: 9 }, markAt: 0 } }); far.bot.entities[8] = z(-5);
  far.run(100); far.run(850, true);
  assert.deepStrictEqual(far.calls.act, [true]);
  assert.deepStrictEqual([far.leg.mark.x, far.leg.markAt], [0, far.clock.t], 'pas un repli bloqué');
  const close = fleeing({ by: 'crowd', run: { target: {}, mark: { x: 9, y: 64, z: 9 }, markAt: 0 } }); close.bot.entities[8] = z(-1.6);
  close.run(100); close.run(1000, true);
  assert.deepStrictEqual(close.calls.act, []);
  const spider = fleeing({ by: 'crowd', run: { target: {}, mark: { x: 9, y: 64, z: 9 }, markAt: 0 } }); spider.bot.entities[8] = Object.assign(z(-3.6), { name: 'spider', metadata: { 15: 4 } });
  spider.run(100); spider.run(1000, true);
  assert.deepStrictEqual(spider.calls.act, [], 'une araignée arrive plus vite');
});

test('la fuite finit pendant la parade : le bouclier reste, la trace est écrite', () => {
  const h = fleeing();
  h.run(100); h.run(850, true);
  h.sb.escapeMaster = () => null; h.sb._creeperFlee = null; delete h.bot.entities[9];
  h.run(50);
  assert.strictEqual(h.api.raised, true);
  assert.strictEqual(h.events.filter((q) => q.type === 'flight_parry').length, 1);
});

test('un zombie au contact, l arc au repos : baissé pour le frapper', () => {
  const h = setup();
  h.run(50);
  assert.strictEqual(h.api.raised, true);
  h.bot.entities[8] = { id: 8, name: 'zombie', type: 'hostile', position: { x: 1.5, y: 64, z: 0 } };
  h.run(50);
  assert.strictEqual(h.api.raised, false);
});

test('sous le tir : un tireur qui voit le bot, à portée ; caché, non', () => {
  const h = setup(); h.run(50);
  assert.strictEqual(h.api.fire(), true);
  const k = setup({ wall: true }); k.run(50);
  assert.strictEqual(k.api.fire(), false);
});

test('chaque flèche laisse une trace : reçue (et pourquoi), ou parée', () => {
  const h = setup({ moving: true });
  h.run(100);
  h.bot.handlers.entityHurt(h.bot.entity, h.bot.entities[7]);
  h.run(500, true);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 2 });
  h.bot.handlers.entityHurt({ id: 9 }, h.bot.entities[7]);
  const a = h.events.filter((e) => e.type === 'arrow');
  assert.deepStrictEqual(a.map((e) => [e.got, e.up, e.why || null]), [['hit', false, 'rhythm'], ['blocked', true, null]]);
  assert.strictEqual(a[0].dist, 8);
  assert.strictEqual(a[0].ang, 90);
});

test('une flèche d un arc jamais vu bandé : ce tireur est tenu pour toujours prêt', () => {
  const h = setup({ moving: true });
  h.run(100);
  loose(h, 7);
  h.run(50);
  assert.deepStrictEqual(h.calls.act, [true]);
});

// Sondé en arène (24/12) : mineflayer 4.37 ne met PAS `objectData` sur l'entité, seul le paquet dit qui a tiré. Lu au mauvais endroit
// depuis le 23/12, le tireur n'était jamais connu.
test('une vieille flèche qui rentre dans notre vue, ou un bot qui a ramé pendant que l arc se bandait : pas un tireur caché', () => {
  const old = setup({ moving: true });
  old.run(100);
  loose(old, 7, { x: 30, z: 4 });                 // plantée loin de lui
  old.run(50);
  const lag = setup({ moving: true });
  lag.run(100);
  lag.bot.entities[7].metadata[8] = 1;            // bandé, aucun tick de la garde entre les deux
  loose(lag, 7);
  lag.bot.entities[7].metadata[8] = 0;
  lag.run(1000);
  assert.deepStrictEqual([old.calls.act, lag.calls.act], [[], []]);
});

// ─── LE COUP DU ZOMBIE (parry.js, 24/12) ─────────────────────────────────────────────────────────────────────────────
/** Un zombie à la pelle de fer à `x` blocs, l'épée vide depuis maintenant ; le squelette est mort. */
function melee(x, o = {}) {
  const h = setup(Object.assign({ skel: null, moving: true, bag: [{ name: 'stone_sword' }] }, o));
  h.bot.heldItem = { name: 'stone_sword' };
  h.sb._auraLastHitAt = h.clock.t;
  h.z = h.bot.entities[8] = { id: 8, name: 'zombie', type: 'hostile', kind: 'Hostile mobs', isValid: true, equipment: [{ name: 'iron_shovel' }], position: { x, y: 64, z: 0 } };
  return h;
}

// carteE7/NethBot1 6,14 : bouclier au bras, deux coups de 9,4 PV en 1,2 s, jamais levé.
test('un zombie arrive et l épée est vide : bouclier levé et tourné vers lui', () => {
  const h = melee(2.4);
  h.run(100);
  assert.deepStrictEqual(h.calls.act, [true]);
  assert.ok(Math.abs(h.api.aim().yaw - Math.atan2(-2.4, 0)) < 1e-6);
  assert.strictEqual(h.api.blow(), false, 'l épée se recharge : rien à retenir');
  assert.strictEqual(h.api.fire(), false, 'ce n est pas un tireur');
});

test('épée prête, son coup va tomber : on tient ; il a frappé : baissé, à nous ; et on relève avant le suivant', () => {
  const h = melee(1.3);
  h.run(700);
  assert.strictEqual(h.api.raised, true);
  assert.strictEqual(h.api.blow(), true, 'le nôtre attend');
  h.bot.handlers.entitySwingArm(h.z);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  assert.deepStrictEqual(h.events.filter((e) => e.type === 'blow').map((e) => [e.got, e.mob, e.held, e.up]), [['blocked', 'zombie', 'iron_shovel', true]]);
  assert.ok(!h.events.some((e) => e.type === 'arrow'), 'ce n est pas une flèche');
  h.run(50);
  assert.strictEqual(h.api.raised, false);
  assert.strictEqual(h.api.blow(), false);
  h.sb._auraLastHitAt = h.clock.t;                  // notre coup est parti
  h.run(300);
  assert.strictEqual(h.api.raised, false, 'une seconde de libre');
  h.run(250);
  assert.strictEqual(h.api.raised, true);
});

// ─── LA MORSURE D'UNE ARAIGNÉE (25/12) ───
// Dix parties : 9 morsures d'araignées des cavernes en 16 duels, 11 PV de poison à chaque fois, bouclier au bras et jamais levé. Parée,
// une morsure ne pose pas de poison.
const spider = (x, o = {}) => { const h = melee(x, o); Object.assign(h.z, { name: o.name || 'cave_spider', equipment: null, metadata: { 15: o.calm ? 0 : 4 } }); return h; };
const blows = (h) => h.events.filter((e) => e.type === 'blow').map((e) => [e.got, e.mob, e.up, e.why || null]);

test('une araignée arrive et l épée se recharge : bouclier levé et tourné vers elle avant la morsure', () => {
  for (const name of ['cave_spider', 'spider']) {
    const h = spider(3, { name });
    h.run(50);
    assert.deepStrictEqual(h.calls.act, [true], name);
    assert.ok(offTo(h, 3, 0) < 1e-6);
    assert.strictEqual(h.api.blow(), false, 'rien à retenir, l épée est vide');
  }
});

test('elle va mordre, l épée est prête : on tient ; mordu sur le bouclier : baissé, à nous, et le bilan dit qui', () => {
  const h = spider(1.3);
  h.run(700);
  assert.deepStrictEqual([h.api.raised, h.api.blow()], [true, true]);
  h.bot.handlers.entitySwingArm(h.z);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  assert.deepStrictEqual(blows(h), [['blocked', 'cave_spider', true, null]]);
  assert.ok(!h.events.some((e) => e.type === 'arrow'), 'ce n est pas une flèche');
  h.run(50);
  assert.deepStrictEqual([h.api.raised, h.api.blow()], [false, false]);
  h.sb._auraLastHitAt = h.clock.t;                  // notre coup est parti
  h.run(600);
  assert.strictEqual(h.api.raised, true, 'relevé avant la suivante');
});

test('l épée se recharge encore, sa morsure arrive : la frappe est déjà retenue', () => {
  const h = spider(1.3);
  h.run(400);
  assert.deepStrictEqual([h.api.raised, h.api.blow()], [true, true]);
  h.bot.handlers.entitySwingArm(h.z);
  h.run(50);
  assert.strictEqual(h.api.blow(), false, 'elle vient de mordre');
  const z = melee(1.3); z.run(400);
  assert.strictEqual(z.api.blow(), false, 'un zombie : comme avant');
});

test('une morsure reçue laisse un bilan aussi, et dit pourquoi le bouclier n y était pas', () => {
  const h = spider(1.3, { name: 'spider', offhand: null });
  h.run(50);
  h.bot.handlers.entityHurt(h.bot.entity, h.z);
  assert.deepStrictEqual(blows(h), [['hit', 'spider', false, 'none']]);
});

test('le jour, une araignée calme à cinq blocs et nous à l arrêt : pas de bouclier, la bouchée continue ; elle se fâche : il monte', () => {
  const h = spider(5, { name: 'spider', calm: true, moving: false, using: true });
  h.run(1000);
  assert.deepStrictEqual([h.calls.act, h.calls.deact], [[], 0]);
  h.z.metadata[15] = 4;
  h.run(50);
  assert.deepStrictEqual(h.calls.act, [true]);
});

test('bouclier dans le sac et une araignée qui arrive : au bras', () => {
  const h = spider(4, { offhand: null, bag: [{ name: 'shield' }, { name: 'stone_sword' }] });
  h.run(50);
  assert.deepStrictEqual(h.calls.equip, [['shield', 'off-hand']]);
});

// ─── DEUX MENACES (24/12) ───
// carteD20/NethBot2 3,77 : un zombie à 0,5 bloc devant, une flèche à 128° dans le dos, bouclier levé.
test('un zombie devant et la flèche d un archer à 128° : le bouclier entre les deux', () => {
  const h = melee(1.3, { skel: { x: -3.5, y: 64, z: 4.5 } });
  h.run(100); h.run(600, true);
  assert.ok(offTo(h, 1.3, 0) < 75 && offTo(h, -3.5, 4.5) < 75, `${offTo(h, 1.3, 0)} ${offTo(h, -3.5, 4.5)}`);
});

test('la flèche est parée : bouclier baissé au tick suivant, il repart ; la suivante est parée aussi', () => {
  const h = setup({ moving: true });
  h.run(100); h.run(950, true); h.run(50, false);
  assert.strictEqual(h.api.raised, true);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  h.run(50);
  assert.strictEqual(h.api.raised, false);
  h.run(900); h.run(500, true);
  assert.strictEqual(h.api.raised, true);
});

test('deux archers : la flèche parée est celle qui arrivait, l autre compte encore', () => {
  const h = setup({ moving: true, skel: { x: 5, y: 64, z: 0 } });
  const far = h.bot.entities[10] = Object.assign({}, h.bot.entities[7], { id: 10, metadata: { 8: 0 }, position: { x: 0, y: 64, z: 12, offset: () => ({ x: 0, y: 65, z: 12 }) } });
  h.run(100); far.metadata[8] = 1; h.run(600); h.run(500, true);       // le lointain a bandé 600 ms avant le proche
  loose(h, 10);
  far.metadata[8] = 0; h.run(350);
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  assert.strictEqual(h.events.filter((e) => e.type === 'arrow').pop().dist, 12);
  h.run(50);
  assert.strictEqual(h.api.raised, true, 'l autre est encore bandé');
  assert.ok(offTo(h, 5, 0) < 1, 'et le bouclier se tourne vers lui');
});

test('dans un cul-de-sac on ne recule pas : relevé dès que le nôtre est parti', () => {
  const h = melee(1.3, { moving: false });
  h.run(300);
  h.bot.handlers.entitySwingArm(h.z);
  h.sb._auraLastHitAt = h.clock.t;
  h.run(150);
  assert.strictEqual(h.api.raised, true);
});

test('zombie loin, caché, ou qu on sème en courant ; abri en cours : le bouclier ne bouge pas', () => {
  const far = melee(5); far.run(100); assert.deepStrictEqual(far.calls.act, []);
  const hid = melee(1.5); hid.sb.canSeeEntityNow = () => false; hid.run(100); assert.deepStrictEqual(hid.calls.act, []);
  const run = melee(2.2); run.sb.api.tick({ x: -5, z: 0 }); assert.deepStrictEqual(run.calls.act, []);
  const dig = melee(1.5); dig.sb.busy = true; dig.run(100); assert.deepStrictEqual(dig.calls.act, []);
});

test('bouclier dans le sac et un zombie qui arrive : au bras', () => {
  const h = melee(4, { offhand: null, bag: [{ name: 'shield' }, { name: 'stone_sword' }] });
  h.run(50);
  assert.deepStrictEqual(h.calls.equip, [['shield', 'off-hand']]);
});

test('creeper qui va sauter, pas d issue : bouclier levé et tourné vers lui en pleine fuite ; il a sauté → baissé', () => {
  const h = setup({ skel: null, flight: 'creeper' });
  h.sb.api.tick(); assert.deepStrictEqual(h.calls.act, []);
  h.sb._creeperBlast = { e: { id: 9, name: 'creeper', position: { x: 0, y: 64, z: 3 } }, seenAt: h.sb.Date.now() };
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.act, [true]);
  assert.ok(Math.abs(Math.abs(h.sb.api.aim().yaw) - Math.PI) < 0.01, JSON.stringify(h.sb.api.aim()));
  h.sb._creeperBlast = null; h.sb.api.tick();
  assert.deepStrictEqual([h.calls.deact > 0, h.sb.api.aim()], [true, null]);
});

// Arène : un zombie au contact faisait baisser le bouclier toutes les 100 ms pour un coup, et le creeper a sauté pendant un creux (14,7 PV).
test('derrière le bouclier face au creeper, aucun de nos coups ne le fait baisser (auraTick et duelSwing demandent à blowDue)', () => {
  const h = setup({ skel: null, flight: 'creeper' });
  h.sb.api.tick(); assert.strictEqual(h.sb.api.blow(), false);
  h.sb._creeperBlast = { e: { id: 9, name: 'creeper', position: { x: 0, y: 64, z: 3 } }, seenAt: h.sb.Date.now() };
  h.sb.api.tick(); assert.strictEqual(h.sb.api.blow(), true);
  h.sb._creeperBlast = null; assert.strictEqual(h.sb.api.blow(), false);
  assert.strictEqual((SRC.match(/arrowDue\(\) \|\| blowDue\(\)/g) || []).length, 2);
});

test('une fuite de creeper commence, le bouclier est dans le sac : au bras', () => {
  const h = setup({ skel: null, flight: 'creeper', offhand: null, bag: [{ name: 'shield' }] });
  h.sb._creeperFlee = { mode: 'run' };
  h.sb.api.tick();
  assert.deepStrictEqual(h.calls.equip, [['shield', 'off-hand']]);
});

// ─── POSER UN BLOC SOUS LES FLÈCHES (24/12, pillarPlace.js) ──────────────────────────────────────────────────────────
test('poser un bloc : pas pendant qu une flèche arrive', () => {
  const h = setup();
  const cell = { x: 1, y: 64, z: 0 };
  const s = [];
  h.run(200); s.push(h.api.shot(cell));                       // l'arc au repos
  h.run(300, true); s.push(h.api.shot(cell));                 // à peine bandé : le bouclier aura le temps de couvrir
  h.run(200); s.push(h.api.shot(cell));
  h.run(400); loose(h, 7); h.run(100, false); s.push(h.api.shot(cell));   // en vol
  h.bot.handlers['raw:entity_status']({ entityId: 1, entityStatus: 29 });
  h.run(50); s.push(h.api.shot(cell));                        // parée
  assert.deepStrictEqual(s, [false, false, true, true, false]);
});

test('mais tout de suite s il y a plus pressé : fuite, chute, lave, sauvetage ; ou si attendre ne sert à rien', () => {
  const cell = { x: 1, y: 64, z: 0 };
  const under = (o, f = () => {}) => { const h = setup(o); h.run(100); h.run(600, true); f(h); return h.api.shot(cell); };
  const solidBut = (h, x, name) => { const at = h.bot.blockAt; h.bot.blockAt = (p) => (p.x === x && p.y === 64 && !p.z ? { name, boundingBox: name === 'lava' ? 'empty' : 'block', shapes: [[0, 0, 0, 1, 1, 1]] } : at(p)); };
  assert.strictEqual(under({}), true, 'témoin');
  assert.strictEqual(under({ flight: 'creeper' }), false, 'fuite');
  assert.strictEqual(under({ offhand: null }), false, 'pas de bouclier');
  assert.strictEqual(under({}, (h) => { h.bot.entity.onGround = false; h.bot.entity.velocity = { x: 0, y: -0.9, z: 0 }; }), false, 'chute');
  assert.strictEqual(under({}, (h) => { h.bot.entity.onGround = false; h.bot.entity.velocity = { x: 0, y: 0.2, z: 0 }; }), true, 'un saut n en est pas une');
  assert.strictEqual(under({}, (h) => { h.bot.physicsEnabled = false; }), false, 'sauvetage au-dessus du vide');
  assert.strictEqual(under({}, (h) => solidBut(h, 2, 'lava')), false, 'lave');
  assert.strictEqual(under({}, (h) => solidBut(h, 2, 'stone')), true, 'la pierre, elle, ne presse pas');
  // Arène, 24/12 : 0,5 s d'attente au pied du pilier, deux zombies à 2 blocs, trois coups.
  const near = (d, name = 'zombie') => (h) => { h.bot.entities[60] = { id: 60, name, isValid: true, height: 1.95, position: { x: 0, y: 64, z: -d } }; };
  assert.strictEqual(under({}, near(4)), false, 'un zombie sera là avant la flèche');
  assert.strictEqual(under({}, near(9)), true);
  assert.strictEqual(under({}, near(4, 'cow')), true);
});

test('un coup reçu dit pourquoi', () => {
  const none = melee(1.3, { offhand: null });
  none.run(50);
  none.bot.handlers.entityHurt(none.bot.entity, none.z);
  const late = melee(1.3);
  late.run(100);
  late.bot.handlers.entityHurt(late.bot.entity, late.z);
  const why = (h) => h.events.filter((e) => e.type === 'blow').map((e) => [e.got, e.up, e.why]);
  assert.deepStrictEqual(why(none), [['hit', false, 'none']]);
  assert.deepStrictEqual(why(late), [['hit', true, 'late']]);
});

// ─── ÉPINGLÉ DERRIÈRE SON BOUCLIER (24/12) ───
// siteD15/NethBot3, 10,92 à 11,47 min : 33 s sur la même case, bouclier levé, un seul squelette à 10 blocs, seize flèches parées. Aucune ne
// blessait : personne ne s'occupait de lui.
const besieged = () => setup({ skel: { x: 10, y: 64, z: 0 } });

test('levé depuis 4 s sans avancer, le tireur en vue : on s occupe de lui ; pas avant, ni deux fois en 4 s', () => {
  const h = besieged();
  h.run(4000);
  assert.deepStrictEqual(h.calls.resp, []);
  h.run(100);
  assert.deepStrictEqual(h.calls.resp, [[7, 'pinned']]);
  h.run(3900);
  assert.strictEqual(h.calls.resp.length, 1);
  h.run(300);
  assert.strictEqual(h.calls.resp.length, 2);
});

test('il avance, ou un bloc posé a fait baisser le bouclier : pas épinglé', () => {
  const go = besieged();
  go.run(2000); go.bot.entity.position.x = 1.6; go.run(4000);
  assert.deepStrictEqual(go.calls.resp, []);
  const sway = besieged();
  sway.run(2000); sway.bot.entity.position.x = 1; sway.run(2100);
  assert.strictEqual(sway.calls.resp.length, 1, 'un pas de côté n est pas avancer');
  const put = besieged();
  put.run(3000); put.bot._client.write('block_place', {}); put.run(3000);
  assert.deepStrictEqual(put.calls.resp, [], 'le compte repart de la nouvelle levée');
  put.run(1200);
  assert.strictEqual(put.calls.resp.length, 1);
});

// Carte B, bot 3 : 52 s bouclier levé devant son four, c'est voulu ; et le compte ne doit pas tomber dans le creux entre deux fournées.
test('immobile exprès : four, établi, fenêtre, abri, soin, remise, fuite, duel, réponse en cours ; ensuite il a 4 s pour repartir', () => {
  const why = {
    four: (h, on) => { h.sb._furnaceWaitUntil = on ? Infinity : 0; },
    'cuisson en cours': (h, on) => { h.sb._stillBusy = on; },
    établi: (h, on) => { h.sb._craftHands = on ? 1 : 0; },
    'fenêtre ouverte': (h, on) => { h.bot.currentWindow = on ? {} : null; },
    abri: (h, on) => { h.sb._shelterInFlight = on; },
    soin: (h, on) => { h.sb._lowHpRecoverBusy = on; },
    remise: (h, on) => { h.sb.gift = on; },
    fuite: (h, on) => { h.sb.busy = on; },
    duel: (h, on) => { h.sb.dueling = on; },
    'réponse en cours': (h, on) => { h.sb._skelBusy = on; },
  };
  for (const [name, set] of Object.entries(why)) {
    const h = besieged();
    set(h, true); h.run(52000);
    assert.deepStrictEqual(h.calls.resp, [], name);
    set(h, false); h.run(3900);
    assert.deepStrictEqual(h.calls.resp, [], `${name}, à peine fini`);
    h.run(200);
    assert.deepStrictEqual(h.calls.resp, [[7, 'pinned']], `${name}, puis figé`);
  }
});
