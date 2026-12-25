'use strict';
// CÂBLAGE (24/10) : handOffPieces (donneur) / receiveGiftFrom (receveur) — le VRAI texte d'index.js
// exécuté dans un bac à sable `vm` strict (pièges #56/#61 : un nom mal branché lève ici, pas en prod).
// Rejoue la livraison perdue de MapBot1 : poche pleine, donneur qui repartait 300 ms après le jet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Vec3 } = require('vec3');
const H = require('./handoff');
const GH = require('./goalHold');
const { pickJunkToToss } = require('./skills/craft');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) { const m = SRC.match(re); assert.ok(m, `${label} introuvable`); return m[0]; }
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const letSrc = (name) => grab(new RegExp(`^let ${name} = [^;]+;`, 'm'), `let ${name}`);

const PIECES = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];

/** La galerie de recul (clearHandoffSpot), pour les essais où l'on creuse vraiment. */
const COVER = [fnSrc('clearGiftFoe')];
const ROOM = [fnSrc('digCells'), fnSrc('_distTo'), grab(/^const _blockXYZ = [^\n]+;$/m, '_blockXYZ'), fnSrc('openToMate'), fnSrc('clearHandoffSpot')];

function sandbox(o = {}) {
  const listeners = {};
  const inv = (o.inv || []).map((x) => Object.assign({}, x));
  const worn = new Set(o.worn || []);
  const ground = (o.ground || []).map((g) => Object.assign({}, g));
  const sb = {
    events: [], clock: 1000, goals: [], tossed: [],
    emit(e) { sb.events.push(e); },
    Object, Math, Number, Array, JSON, Promise, String, Error, Set, Map, Infinity, NaN,
    Date: { now: () => sb.clock },
    sleep: async (ms) => { sb.clock += ms; if (sb.onTick) sb.onTick(sb); },
    _lifeGen: 0,
    lifeStale: (gen) => gen != null && gen !== sb._lifeGen,
    presence: o.presence || null,
    _beatNow: () => { sb.beats = (sb.beats || 0) + 1; },
    _creeperHold: GH.createHoldState(),
    holdGoal: GH.hold, holdSetGoal: (pf, st, g) => GH.holdSetGoal(pf, st, g), releaseGoalHold: GH.release,
    pfGoals: { GoalNear: function GoalNear(x, y, z, r) { this.x = x; this.y = y; this.z = z; this.r = r; } },
    gotoWithTimeout: async (b, goal) => { sb.goals.push(goal); if (sb.onGoto) sb.onGoto(sb, goal); },
    missingIronPieces: (_inv, w) => PIECES.filter((p) => !w.includes(p) && !inv.some((i) => i.name === p && i.count > 0)),
    buildCtxInv: () => ({}),
    _wornArmor: () => new Set(worn),
    ensureArmor: async () => {
      for (const it of inv) if (PIECES.includes(it.name) && it.count > 0) { worn.add(it.name); it.count = 0; }
    },
    pickJunkToToss,
    foesInSight: () => sb.foes || [], escapeMaster: () => (sb.escapeUntil > sb.clock ? 'creeper' : null),
    coverMate: async (f, to, dead, ms) => { sb.covered = (sb.covered || []).concat(f.name + ':' + ms); sb.clock += 3000; sb.foes = (sb.foes || []).filter((x) => x !== f); return true; },
    ground, inv, worn, listeners, swallow: (c, e) => { throw new Error(c + ': ' + (e && e.stack)); },
    bot: {
      username: o.me || 'NethBot3',
      entity: { id: 1, position: new Vec3(0, 64, 0) },
      players: {},
      entities: {},
      targetDigBlock: null,
      pathfinder: { setGoal: (g) => { sb.goals.push(g); if (sb.onGoal) sb.onGoal(sb, g); } },
      inventory: {
        items: () => inv.filter((i) => i.count > 0),
        emptySlotCount: () => (o.emptySlots != null ? o.emptySlots : 10) + sb.tossed.length,
      },
      on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
      lookAt: async (p) => { sb.lookedAt = p; },
      setControlState: () => {},
      tossStack: async (it) => {
        sb.tossed.push(it.name);
        it.count = 0;
        if (sb.onToss) sb.onToss(sb, it.name);
      },
    },
  };
  // entités : joueurs + objets au sol
  const syncEntities = () => {
    sb.bot.entities = {};
    let id = 100;
    for (const g of ground) {
      if (g.gone) continue;
      sb.bot.entities[id] = { id, name: 'item', position: new Vec3(g.x, g.y, g.z), getDroppedItem: () => ({ name: g.name }) };
      id++;
    }
  };
  sb.syncEntities = syncEntities;
  syncEntities();
  for (const [name, pos] of Object.entries(o.players || {})) {
    sb.bot.players[name] = { entity: { username: name, position: new Vec3(pos.x, pos.y, pos.z) } };
  }
  sb.collect = (byName, itemName) => {
    for (const fn of (listeners.playerCollect || [])) fn({ username: byName }, { getDroppedItem: () => ({ name: itemName }) });
  };
  vm.createContext(sb);
  vm.runInContext("'use strict';\n" + [
    `const { HANDOFF_MAX_TRIES, HANDOFF_ENTITY_WAIT_MS, HANDOFF_APPROACH_MS, HANDOFF_POLL_MS, HANDOFF_BEAT_CHECK_MS,
      HANDOFF_RECEIVE_WAIT_MS, isGiftForMe, slotsToFree, pickupTargets, tossReady, deliveryProof, handoffNext, receiverNext,
      HANDOFF_RETREAT_DIST, retreatCell, HANDOFF_AIM_MS, HANDOFF_READY_MS, HANDOFF_TOTAL_MS, HANDOFF_GONE_DIST, HANDOFF_FETCH_RADIUS,
      HANDOFF_FETCH_MS, tossCell, inPickupReach, giftTossPlan, lostAfter, isKitItemName } = H;`,
    "const GIFT_PIECES = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'];", letSrc('_giftRecvBusy'), letSrc('_handOffBusy'), fnSrc('_groundItems'), fnSrc('_pocketCount'), fnSrc('_waitPlayerEntity'),
    fnSrc('stepAwayFromGift'), fnSrc('giftWorld'), fnSrc('giftPlanNow'), fnSrc('takeGiftSpot'), fnSrc('waitGiftReady'), fnSrc('aimGift'), fnSrc('handOffPieces'), fnSrc('receiveGiftFrom'), ...COVER, ...(o.room ? ROOM : []),
    'this.handOffPieces = handOffPieces; this.receiveGiftFrom = receiveGiftFrom; this.stepAwayFromGift = stepAwayFromGift;'].join('\n'),
  Object.assign(sb, { H }));
  return sb;
}

test('donneur : jette à ≤ 2 blocs en REGARDANT le receveur, et ne conclut qu\'au ramassage vu', async () => {
  const sb = sandbox({ inv: [{ name: 'iron_leggings', count: 1 }, { name: 'iron_helmet', count: 1 }],
    players: { MapBot1: { x: 1, y: 64, z: 0 } } });
  // le receveur ramasse 3 s après le jet (délai de ramassage 2 s)
  let tossAt = null;
  sb.onToss = (s) => { if (tossAt == null) tossAt = s.clock; };
  sb.onTick = (s) => {
    if (tossAt != null && s.clock - tossAt >= 3000 && !s._done) {
      s._done = true; s.collect('MapBot1', 'iron_leggings'); s.collect('MapBot1', 'iron_helmet');
    }
  };
  const r = await sb.handOffPieces('MapBot1', ['iron_leggings', 'iron_helmet']);
  assert.deepStrictEqual([r.given, r.by, r.tries], [2, 'collected', 1]);
  assert.deepStrictEqual(sb.tossed, ['iron_leggings', 'iron_helmet']);
  assert.ok(sb.lookedAt && Math.abs(sb.lookedAt.x - 1) < 1e-9, 'regarde le receveur');
  const ok = sb.events.find((e) => e.type === 'gift_confirmed');
  assert.ok(ok && ok.took_ms >= 3000, 'preuve après le délai de ramassage, pas 500 ms après le TP');
  assert.strictEqual(sb.listeners.playerCollect.length, 0, 'listener retiré');
});

// Coordination 23/12 : le lancer nous cloue deux secondes tous les deux, un joueur nu prend les coups.
test('un monstre au contact de l un de nous : le donneur le tue, puis lance ; plus loin ou creeper : il lance tout de suite', async () => {
  const run = async (foes, o = {}) => {
    const sb = sandbox({ inv: [{ name: 'iron_leggings', count: 1 }], players: { NethBot2: { x: 2, y: 64, z: 0 } } });
    const at = {};
    sb.foes = foes.map(([name, x]) => ({ name, dist: Math.abs(x), ent: { position: new Vec3(x, 64, 0) } }));
    Object.assign(sb, o);
    sb.onToss = (s) => { at.toss = s.clock; at.left = s.foes.length; s.collect('NethBot2', 'iron_leggings'); };
    assert.strictEqual((await sb.handOffPieces('NethBot2', ['iron_leggings'])).given, 1);
    return Object.assign(at, { covered: sb.covered || [] });
  };
  const near = await run([['zombie', -4]]);
  assert.deepStrictEqual([near.covered, near.left], [['zombie:6000'], 0]);
  assert.deepStrictEqual((await run([['zombie', 6.5]])).covered, ['zombie:6000'], 'à 4,5 blocs de LUI');
  const quiet = await run([]);
  for (const f of [['zombie', 11], ['skeleton', -8], ['creeper', 4]]) {
    const r = await run([f]);
    assert.deepStrictEqual([r.covered, r.toss], [[], quiet.toss], f.join());
  }
  const fled = await run([], { escapeUntil: 3000 });
  assert.ok(fled.toss >= 3000 && fled.toss <= 4500, 'une fuite en cours se finit d abord : ' + fled.toss);
});

test('lingots entre mineurs (22/12) : quantité exacte ; le heartbeat (pièces) ne prouve rien, seul le ramassage compte', async () => {
  const mk = () => {
    const sb = sandbox({ inv: [{ name: 'iron_ingot', count: 10, type: 5 }], players: { NethBot2: { x: 1, y: 64, z: 0 } },
      presence: { list: () => [{ name: 'NethBot2', at: 1e9, missing: [] }] } });
    sb.bot.toss = async (type, meta, n) => { sb.inv[0].count -= n; sb.tossed.push(n); if (sb.onToss) sb.onToss(sb); };
    return sb;
  };
  const ok = mk();
  ok.onToss = (s) => s.collect('NethBot2', 'iron_ingot');
  assert.strictEqual((await ok.handOffPieces('NethBot2', ['iron_ingot'], { iron_ingot: 4 })).given, 1);
  assert.deepStrictEqual([ok.tossed, ok.inv[0].count], [[4], 6]);
  assert.strictEqual((await mk().handOffPieces('NethBot2', ['iron_ingot'], { iron_ingot: 4 })).given, 0);
});

test('receveur aidé (22/12) : une seule pièce reçue sur deux manquantes → il repart aussitôt, sans attendre 30 s', async () => {
  const sb = sandbox({ me: 'NethBot2', worn: ['iron_boots', 'iron_helmet'], players: { NethBot3: { x: 2, y: 64, z: 0 } } });
  sb.onTick = (s) => { if (s.clock >= 3000 && !s._d) { s._d = true; s.inv.push({ name: 'iron_chestplate', count: 1 }); } };
  await sb.receiveGiftFrom('NethBot3', { aid: true });
  const e = sb.events.find((x) => x.type === 'gift_received');
  assert.deepStrictEqual([e.outcome, e.gained], ['done', 1]);
  assert.ok(e.took_ms < 5000);
});

test('donneur : receveur à 5 blocs → s\'approche d\'abord (GoalNear), ne jette pas de loin', async () => {
  const sb = sandbox({ inv: [{ name: 'iron_helmet', count: 1 }], players: { MapBot1: { x: 5, y: 64, z: 0 } } });
  sb.onGoto = (s) => { s.bot.entity.position = new Vec3(4, 64, 0); };
  sb.onToss = (s) => { s.collect('MapBot1', 'iron_helmet'); };
  const r = await sb.handOffPieces('MapBot1', ['iron_helmet']);
  assert.strictEqual(r.given, 1);
  assert.ok(sb.goals.length >= 1 && sb.goals[0].x === 5);
  const t = sb.events.find((e) => e.type === 'gift_tossed');
  assert.ok(t.dist <= H.HANDOFF_TOSS_MAX_DIST);
});

test('donneur : rien de ramassé (poche pleine en face) → reprend, réessaie, given 0 — plus jamais de faux gift_delivered', async () => {
  const sb = sandbox({ inv: [{ name: 'iron_leggings', count: 1 }, { name: 'iron_helmet', count: 1 }],
    players: { MapBot1: { x: 1, y: 64, z: 0 } } });
  // l'objet jeté reste au sol ; quand le donneur va dessus il le reprend
  sb.onToss = (s, name) => { s.ground.push({ name, x: 1, y: 64, z: 0 }); s.syncEntities(); };
  sb.onGoto = (s, goal) => {
    for (const g of s.ground) if (!g.gone && g.x === goal.x) { g.gone = true; const it = s.inv.find((i) => i.name === g.name); it.count = 1; }
    s.syncEntities();
  };
  const r = await sb.handOffPieces('MapBot1', ['iron_leggings', 'iron_helmet']);
  assert.strictEqual(r.given, 0);
  assert.strictEqual(r.tries, H.HANDOFF_MAX_TRIES);
  const retries = sb.events.filter((e) => e.type === 'gift_retry');
  assert.deepStrictEqual(retries.map((e) => e.reason), ['unconfirmed', 'unconfirmed', 'unconfirmed', 'unconfirmed_final']);
  assert.strictEqual(sb.events.some((e) => e.type === 'gift_confirmed'), false);
  assert.strictEqual(sb.inv.filter((i) => i.count > 0).length, 2, 'les pièces sont revenues en poche');
});

test('donneur : preuve par heartbeat — receveur rebattu APRÈS le jet sans les pièces manquantes', async () => {
  const entry = { name: 'MapBot1', at: 0, missing: ['iron_helmet'] };
  const sb = sandbox({ inv: [{ name: 'iron_helmet', count: 1 }], players: { MapBot1: { x: 0.5, y: 64, z: 0 } },
    presence: { list: () => [entry] } });
  sb.onToss = (s) => { entry.at = s.clock + 4000; entry.missing = []; };
  const r = await sb.handOffPieces('MapBot1', ['iron_helmet']);
  assert.deepStrictEqual([r.given, r.by], [1, 'heartbeat']);
});

test('receveur : poche PLEINE → libère une case par pièce, va chercher le cadeau à ≤ 4 blocs, s\'équipe, rebat', async () => {
  const sb = sandbox({ me: 'MapBot1', emptySlots: 0,
    inv: [{ name: 'dirt', count: 64 }, { name: 'gravel', count: 40 }, { name: 'cobblestone', count: 64 }, { name: 'dirt', count: 30 }],
    worn: ['iron_chestplate', 'iron_boots'],
    players: { NethBot3: { x: 1, y: 64, z: 0 } } });
  let t0 = null;
  sb.onTick = (s) => {
    if (t0 == null) t0 = s.clock;
    if (!s._dropped && s.clock - t0 >= 1000) {   // le donneur jette 1 s après mon arrêt
      s._dropped = true;
      s.ground.push({ name: 'iron_leggings', x: 2, y: 64, z: 1 }, { name: 'iron_helmet', x: 2, y: 64, z: 1 });
      s.syncEntities();
    }
  };
  sb.onGoal = (s, g) => {
    if (!g || g.r !== 0) return;
    for (const it of s.ground) if (!it.gone && it.x === g.x) { it.gone = true; s.inv.push({ name: it.name, count: 1 }); }
    s.syncEntities();
  };
  await sb.receiveGiftFrom('NethBot3');
  const room = sb.events.find((e) => e.type === 'gift_receive_room');
  assert.ok(room && room.tossed.length === 2, 'deux cases libérées');
  assert.ok(room.tossed.every((t) => /^(dirt|gravel)/.test(t)), 'que du remblai');
  const got = sb.events.find((e) => e.type === 'gift_received');
  assert.deepStrictEqual([got.outcome, got.worn, got.gained], ['done', 4, 2]);
  assert.ok(sb.beats >= 1, 'heartbeat immédiat = preuve pour le donneur');
  assert.strictEqual(sb._creeperHold.owner, null, 'verrou de but relâché');
});

test('receveur : personne ne jette → s\'arrête au plus tard à 30 s', async () => {
  const sb = sandbox({ me: 'MapBot1', worn: ['iron_boots'], players: {} });
  const t0 = sb.clock;
  await sb.receiveGiftFrom('NethBot3');
  const got = sb.events.find((e) => e.type === 'gift_received');
  assert.strictEqual(got.outcome, 'timeout');
  assert.ok(sb.clock - t0 <= H.HANDOFF_RECEIVE_WAIT_MS + 1000);
});

test('receveur : ne vole jamais le verrou de but à la fuite creeper', async () => {
  const sb = sandbox({ me: 'MapBot1', worn: ['iron_boots'], players: {},
    ground: [{ name: 'iron_helmet', x: 1, y: 64, z: 0 }] });
  GH.hold(sb._creeperHold, sb.clock + 60000, 'creeper');
  await sb.receiveGiftFrom('NethBot3');
  assert.strictEqual(sb._creeperHold.owner, 'creeper');
  assert.strictEqual(sb.goals.length, 0, 'aucun but posé par-dessus la fuite');
});

test('deliverMapperArmor : gift_delivered n\'est plus émis qu\'après la preuve de handOffPieces', () => {
  const i = SRC.indexOf("if (goal.skill === 'deliverMapperArmor')");
  const j = SRC.indexOf("if (goal.skill === 'ensureArmor')", i);
  const body = SRC.slice(i, j);
  const ho = body.indexOf('await handOffPieces(');
  const unconf = body.indexOf("type: 'gift_unconfirmed'");
  const deliv = body.indexOf("type: 'gift_delivered'");
  assert.ok(ho > 0 && unconf > ho && deliv > unconf, 'handoff → sortie non prouvée → gift_delivered');
  assert.ok(!/giveItem\(/.test(body), 'plus de jet à l\'aveugle');
});

test('handler /tpaccept : une livraison qui me vise déclenche receiveGiftFrom', () => {
  const i = SRC.indexOf("bot.chat('/tpaccept'); emit({ type: 'command', command: '/tpaccept'");
  const seg = SRC.slice(i, i + 600);
  assert.ok(/_teamClaims\.peek\('marmor:' \+ bot\.username\)/.test(seg));
  assert.ok(/isGiftForMe\(/.test(seg) && /receiveGiftFrom\(tpWho\)/.test(seg));
});

test('deliverMapperArmor : budget de skill élargi (TP + remise prouvée + 1 nouvel essai ne tiennent pas en 90 s)', () => {
  assert.match(SRC, /deliverMapperArmor: 180000[ ,]/);
});

test('integ4 39.2 : galerie coudée → s écarter de l objet passe par le coude (≥ 3 blocs) au lieu de reculer dans la paroi', async () => {
  const sb = sandbox({ me: 'NethBot1', players: { NethBot3: { x: 0.5, y: 15, z: 0.5 } } });
  sb.bot.entity.position = new Vec3(1.5, 15, 0.5);
  const open = new Set(['0,0', '1,0', '1,1', '1,2', '1,3', '1,4']);
  sb.bot.blockAt = (p) => { const f = p.floored(); const air = (f.y === 15 || f.y === 16) && open.has(f.x + ',' + f.z);
    return { name: air ? 'air' : 'stone', boundingBox: air ? 'empty' : 'block' }; };
  sb.onGoto = (s, g) => { s.bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); };
  let backs = 0;
  sb.bot.setControlState = () => { backs += 1; };
  assert.ok(await sb.stepAwayFromGift('NethBot3') >= 3);
  const p = sb.bot.entity.position;
  assert.ok(p.x === 1.5 && p.z >= 3.5, String(p));
  assert.strictEqual(backs, 0);
});

// ─── LE LANCER POUR DE VRAI (23/12, carteC7 40,1 à 40,5) ────────────────────────────────────────────
// Bac à sable avec la physique du jeu : le regard n'est ENVOYÉ qu'au tick suivant (mineflayer), l'objet part dans le
// dernier regard envoyé, retombe où le calcul le dit, se ramasse 2 s après par le premier joueur à portée.
const eyes = (p) => ({ x: p.x, y: p.y + 1.62, z: p.z });
function arena({ donor, receiver, solid, water = () => false, facing, pieces = ['iron_chestplate'], pick = true, still = false }) {
  const sb = sandbox({ me: 'NethBot1', room: true, inv: pieces.map((name) => ({ name, count: 1 })), players: { NethBot2: receiver } });
  const dug = new Set();
  const isSolid = (x, y, z) => solid(x, y, z) && !dug.has(x + ',' + y + ',' + z);
  const world = (x, y, z) => (isSolid(x, y, z) ? 'solid' : water(x, y, z) ? 'water' : 'open');
  const me = () => sb.bot.entity.position;
  const him = () => sb.bot.players.NethBot2.entity.position;
  const items = [];
  let want = facing; let sent = facing;                              // point regardé : demandé / connu du serveur
  sb.clock = 100000; sb.flights = []; sb.dug = dug; sb.pickedBy = [];
  sb.vec3Lib = (x, y, z) => new Vec3(x, y, z);
  sb.rescue = require('./rescue');
  sb.bot.entity.position = new Vec3(donor.x, donor.y, donor.z);
  sb.bot.entity.yaw = 0;
  sb.bot.blockAt = (p) => { const f = p.floored(); const w = world(f.x, f.y, f.z);
    return { name: w === 'solid' ? 'stone' : w === 'water' ? 'water' : 'air', boundingBox: w === 'solid' ? 'block' : 'empty', position: f }; };
  sb.bot.lookAt = async (p) => { want = { x: p.x, y: p.y, z: p.z }; };
  sb.bot.equip = async () => {}; sb.bot.stopDigging = () => {};
  sb.bot.dig = async (b) => { if (!pick) throw new Error('no_pickaxe'); want = { x: b.position.x + 0.5, y: b.position.y + 0.5, z: b.position.z + 0.5 }; await sb.sleep(600); dug.add(b.position.x + ',' + b.position.y + ',' + b.position.z); };
  sb.bestToolFor = () => null; sb.withTimeout = (p) => p; sb._nearestThreatDist = () => null; sb.canSeeEntityNow = () => true;
  const drop = (it, n) => {
    const l = H.tossLanding({ from: me(), aim: sent, world });
    const h = me();                                                  // le client le voit une seconde encore dans ma main
    items.push({ name: it.name, n, at: sb.clock, x: l.x, y: l.y, z: l.z, hand: { x: h.x, y: h.y + 1.3, z: h.z } });
    sb.flights.push({ name: it.name, x: +l.x.toFixed(1), y: +l.y.toFixed(1), z: +l.z.toFixed(1) });
    it.count -= n;
    sync();
  };
  sb.bot.tossStack = async (it) => { sb.tossed.push(it.name); drop(it, it.count); };
  sb.bot.toss = async (type, m, n) => { const it = sb.inv.find((i) => i.type === type); sb.tossed.push(it.name + 'x' + n); drop(it, n); };
  const sync = () => { sb.bot.entities = {}; items.forEach((g, i) => { if (!g.gone) { const q = sb.clock - g.at < 1000 ? g.hand : g; sb.bot.entities[100 + i] = { id: 100 + i, name: 'item', position: new Vec3(q.x, q.y, q.z), getDroppedItem: () => ({ name: g.name }) }; } }); };
  const take = (g, who) => {
    g.gone = true; sb.pickedBy.push(who); sync();
    if (who === 'NethBot1') { const it = sb.inv.find((i) => i.name === g.name); it.count += g.n; } else sb.collect(who, g.name);
  };
  sb.steal = () => { for (const g of items) g.gone = true; sync(); };
  const tick = () => {
    sent = want;
    sync();
    for (const g of items) {
      if (g.gone || sb.clock - g.at < 2000) continue;
      if (H.inPickupReach(me(), g)) take(g, 'NethBot1');               // à égalité, le jeu sert toujours le même
      else if (H.inPickupReach(him(), g)) take(g, 'NethBot2');
      // le receveur va vers l'objet (receiveGiftFrom) : 4 pas au plus, 2 s après être tombé
      else if (!still && sb.clock - g.at >= 2600 && Math.hypot(g.x - him().x, g.z - him().z) < 5 && Math.abs(g.y - him().y) < 1.5) sb.bot.players.NethBot2.entity.position = new Vec3(g.x, him().y, g.z);
    }
  };
  sb.sleep = async (ms) => { for (let t = 0; t < ms; t += 50) { sb.clock += 50; tick(); if (sb.onTick) sb.onTick(sb); } };
  sb.gotoWithTimeout = async (b, g) => { sb.goals.push(g); await sb.sleep(400); want = eyes({ x: g.x + 0.5, y: g.y, z: g.z + 0.5 }); b.entity.position = new Vec3(Math.floor(g.x) + 0.5, Math.floor(g.y), Math.floor(g.z) + 0.5); };
  return sb;
}
const PIT_SOLID = (x, y, z) => y < 64 && !(z === 0 && (x === 1 || x === 2) && y >= 61);

test('carteC7 40,1 : fosse de deux cases, je viens de creuser derrière moi → la pièce va à LUI, du premier coup', async () => {
  const sb = arena({ donor: { x: 1.5, y: 61, z: 0.5 }, receiver: { x: 2.5, y: 61, z: 0.5 }, solid: PIT_SOLID, facing: { x: -3, y: 62, z: 0.5 } });
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, sb.flights.length], [1, 1], JSON.stringify([sb.flights, sb.pickedBy, sb.events]));
  assert.ok(sb.events.some((e) => e.type === 'rescue_room'), 'pas la place : la galerie de recul est creusée avant');
  assert.ok(sb.flights[0].x > 1.6, 'vers lui, pas dans ma galerie');
});

test('côte à côte, je regardais ailleurs → le regard est parti AVANT le lancer', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 1.4, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: -5, y: 65, z: 0.5 } });
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, sb.flights.length, sb.pickedBy.join()], [1, 1, 'NethBot2'], JSON.stringify([sb.flights, sb.events]));
});

test('integ4 39.2 rejoué : galerie coudée → la pièce est pour lui, du premier coup', async () => {
  const open = new Set(['0,0', '1,0', '1,1', '1,2', '1,3', '1,4']);
  const sb = arena({ donor: { x: 1.5, y: 15, z: 0.5 }, receiver: { x: 0.5, y: 15, z: 0.5 }, pieces: ['iron_helmet'], facing: { x: 1.5, y: 16, z: 4 },
    solid: (x, y, z) => !((y === 15 || y === 16) && open.has(x + ',' + z)) });
  const r = await sb.handOffPieces('NethBot2', ['iron_helmet']);
  assert.deepStrictEqual([r.given, sb.flights.length, sb.pickedBy.join()], [1, 1, 'NethBot2'], JSON.stringify([sb.flights, sb.events]));
});

test('au bord de l eau : la pièce ne part pas à la dérive', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 1.5, y: 64, z: 0.5 }, facing: { x: 5, y: 65, z: 0.5 },
    solid: (x, y) => y < 64 && !(x >= 2 && y >= 62), water: (x, y) => x >= 2 && y >= 62 && y < 64 });
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, sb.flights.length, sb.pickedBy.join()], [1, 1, 'NethBot2'], JSON.stringify([sb.flights, sb.events]));
  assert.ok(sb.flights[0].x < 2, 'tombée au sec');
});

test('il n est pas prêt : j attends qu il s arrête (`recv:<lui>`) avant de lancer (carteB1 27,36 : lancé 17 ms trop tôt)', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.7, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 } });
  let readyAt = null; let tossedAt = null;
  const claims = {};
  sb._teamClaims = { peek: (k) => claims[k] || null, tryClaim: () => true, release: () => true };
  const t0 = sb.clock;
  sb.onTick = (s) => { if (!readyAt && s.clock - t0 >= 1800) { readyAt = s.clock; claims['recv:NethBot2'] = { by: 'NethBot2', at: s.clock }; } if (!tossedAt && s.flights.length) tossedAt = s.clock; };
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.strictEqual(r.given, 1);
  assert.ok(readyAt && tossedAt >= readyAt, JSON.stringify([readyAt, tossedAt]));
  assert.strictEqual(sb.events.find((e) => e.type === 'gift_tossed').ready, 'ready');
});

test('il est parti (mort, /home) après le lancer → je reprends la pièce tout de suite (carteC3 41,6)', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.7, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 }, still: true });
  sb.onTick = (s) => { if (s.flights.length && !s._gone) { s._gone = s.clock; s.bot.players.NethBot2.entity.position = new Vec3(90, 64, 0.5); } };
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, r.reason, sb.pickedBy.join()], [0, 'receiver_left', 'NethBot1'], JSON.stringify(sb.events));
  assert.ok(sb.clock - sb._gone < 8000, 'pas 15 s d attente au pied de rien');
  assert.strictEqual(sb.inv[0].count, 1, 'la pièce est à moi : la livraison peut recommencer');
});

test('pièce disparue (un autre l a prise) → `gift_lost` avec où et qui, plus de « nothing_to_toss » 15 s plus tard (carteB1 27,7)', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 3.4, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 }, still: true });
  sb.onTick = (s) => {
    const e = Object.values(s.bot.entities)[0];
    if (e && !s._thief && s.clock - (s._at = s._at || s.clock) > 900) { s._thief = true; for (const fn of s.listeners.playerCollect) fn({ username: 'NethBot3' }, e); s.steal(); }
  };
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, r.reason], [0, 'taken'], JSON.stringify(sb.events));
  const lost = sb.events.find((e) => e.type === 'gift_lost');
  assert.strictEqual(lost.taken_by, 'NethBot3');
  assert.ok(Math.abs(lost.x - 3.4) < 3);
});

test('`extra` part dans le même lancer : pièce, fer et vivres en une fois', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.8, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 } });
  sb.inv.push({ name: 'iron_ingot', count: 9, type: 5 }, { name: 'bread', count: 4, type: 6 });
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate'], null, { iron_ingot: 4, bread: 2 });
  assert.deepStrictEqual(sb.flights.map((f) => f.name), ['iron_chestplate', 'iron_ingot', 'bread']);
  assert.deepStrictEqual([r.given, r.extra.iron_ingot, r.extra.bread], [1, 4, 2]);
  assert.deepStrictEqual(sb.inv.map((i) => i.count), [0, 5, 2]);
});

test('RECEVEUR : prêt = `recv:<moi>` posé une fois arrêté, rendu à la fin ; ce qui roule à 6 blocs se cherche, ce qui traînait avant à 6 blocs non', async () => {
  const sb = sandbox({ me: 'NethBot2', ground: [{ name: 'iron_boots', x: 6, y: 64, z: 0 }], players: { NethBot1: { x: 2, y: 64, z: 0 } } });
  const log = [];
  sb._teamClaims = { tryClaim: (k) => { log.push('+' + k); return true; }, release: (k) => { log.push('-' + k); return true; }, peek: () => null };
  sb.onTick = (s) => {
    if (!s._thrown && s.clock > 3000) { s._thrown = true; s.ground.push({ name: 'iron_chestplate', x: -5.5, y: 64, z: 0 }, { name: 'stone_pickaxe', x: -5, y: 64, z: 1 }); s.syncEntities(); }
  };
  sb.onGoal = (s, g) => { if (!g) return; const it = s.ground.find((x) => !x.gone && x.x === g.x); if (it) { it.gone = true; const had = s.inv.find((i) => i.name === it.name); if (had) had.count += 1; else s.inv.push({ name: it.name, count: 1 }); s.syncEntities(); } };
  await sb.receiveGiftFrom('NethBot1', { aid: true });
  assert.deepStrictEqual(log, ['+recv:NethBot2', '-recv:NethBot2']);
  assert.deepStrictEqual(sb.goals.filter(Boolean).map((g) => g.x), [-5, -5.5], 'le plus proche d abord, et rien d autre');
  assert.strictEqual(sb.events.find((e) => e.type === 'gift_received').outcome, 'done');
});

test('juste après le lancer, l objet paraît encore dans ma main : je ne pars pas dans n importe quel sens (banc « berge »)', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 3.3, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 } });
  const r = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r.given, sb.flights.length, sb.pickedBy.join(), sb.goals.length], [1, 1, 'NethBot2', 0], JSON.stringify([sb.goals, sb.events]));
});

test('escp1 35,7 : ni lui ni moi ne l atteignons → `gift_left` dit où elle est, au lieu de repartir sans un mot', async () => {
  const sb = arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 2.7, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 }, still: true });
  sb.onTick = (s) => { if (s.flights.length) s.bot.players.NethBot2.entity.position = new Vec3(10, 64, 0.5); };
  let tried = 0;
  sb.gotoWithTimeout = async () => { tried += 1; await sb.sleep(1000); };                 // un mur, un trou : je n'y arrive pas
  const r = await sb.handOffPieces('NethBot2', ['iron_leggings']);
  assert.deepStrictEqual([r.given, r.reason], [0, 'nothing_to_toss'], 'pas la bonne pièce : rien ne part');
  const r2 = await sb.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.deepStrictEqual([r2.given, r2.reason, r2.left.pieces.join()], [0, 'on_ground', 'iron_chestplate'], JSON.stringify(sb.events));
  assert.ok(tried >= 3, 'plusieurs passes avant d abandonner');
  const left = sb.events.find((e) => e.type === 'gift_left');
  assert.ok(left && Math.abs(left.x - r2.left.x) < 1e-9 && left.y === 64, JSON.stringify(left));
});

test('RECEVEUR de vivres : lui aussi dit quand il est prêt (`recv:<moi>`), sinon le donneur attend 5 s pour rien', async () => {
  const sb = sandbox({ me: 'NethBot2', players: { NethBot1: { x: 2, y: 64, z: 0 } } });
  const log = [];
  sb._teamClaims = { tryClaim: (k) => { if (log[log.length - 1] !== '+' + k) log.push('+' + k); return true; }, release: (k) => { log.push('-' + k); return true; }, peek: () => null };
  let points = 0;
  Object.assign(sb, { foodPoints: () => points, openToMate: async () => { log.push('ouvre'); }, hungerNetTick: async () => { log.push('mange'); }, _foodRecvBusy: false, _foodAsk: { at: 1 } });
  sb.onTick = (s) => { if (s.clock > 3000) points = 6; };
  vm.runInContext(fnSrc('receiveFoodFrom') + '\nthis.receiveFoodFrom = receiveFoodFrom;', sb);
  await sb.receiveFoodFrom('NethBot1');
  assert.deepStrictEqual(log.filter((x) => x !== 'ouvre' && x !== '+recv:NethBot2'), ['-recv:NethBot2', 'mange']);
  assert.ok(log.indexOf('ouvre') < log.indexOf('+recv:NethBot2'), 'la paroi d abord, prêt ensuite');
});

// carteC12/NethBot3 6,65 → 6,99 : ses vivres en poche, la réservation du donneur tenue encore 0,8 s → 20 s d'arrêt de plus.
test('RECEVEUR : la réservation est rendue et rien n est au sol → il repart, au lieu d attendre 20 ou 30 s', async () => {
  for (const [fn, key, src] of [['receiveFoodFrom', 'food:NethBot2', true], ['receiveGiftFrom', 'iron:NethBot2', false]]) {
    const sb = sandbox({ me: 'NethBot2', players: { NethBot1: { x: 2, y: 64, z: 0 } } });
    const t0 = sb.clock;
    sb._teamClaims = { tryClaim: () => true, release: () => true, peek: (k) => (k === key && sb.clock - t0 < 800 ? { by: 'NethBot1' } : null) };
    Object.assign(sb, { foodPoints: () => 12, openToMate: async () => {}, hungerNetTick: async () => {}, _foodRecvBusy: false, _foodAsk: null });
    if (src) vm.runInContext(fnSrc('receiveFoodFrom') + '\nthis.receiveFoodFrom = receiveFoodFrom;', sb);
    await sb[fn]('NethBot1', { aid: true });
    assert.ok(sb.clock - t0 <= 4000, fn + ' ' + (sb.clock - t0) + ' ms');
  }
});

test('RECEVEUR : la réservation est rendue mais la pièce est au sol → il la ramasse d abord', async () => {
  const sb = sandbox({ me: 'NethBot2', players: { NethBot1: { x: 2, y: 64, z: 0 } } });
  const t0 = sb.clock;
  sb._teamClaims = { tryClaim: () => true, release: () => true, peek: (k) => (k === 'iron:NethBot2' && sb.clock - t0 < 2500 ? { by: 'NethBot1' } : null) };
  sb.onTick = (s) => { if (!s._thrown && s.clock - t0 > 2000) { s._thrown = true; s.ground.push({ name: 'iron_chestplate', x: 5, y: 64, z: 0 }); s.syncEntities(); }
    if (s._walk && s.clock - s._walk > 4000 && !s.ground[0].gone) { s.ground[0].gone = true; s.inv.push({ name: 'iron_chestplate', count: 1 }); s.syncEntities(); } };
  sb.onGoal = (s, g) => { if (g && !s._walk) s._walk = s.clock; };
  await sb.receiveGiftFrom('NethBot1', { aid: true });
  assert.strictEqual(sb.events.find((e) => e.type === 'gift_received').outcome, 'done');
});

test('RECEVEUR : une fenêtre restée ouverte se ferme avant de recevoir, sinon il ne voit pas ce qu il ramasse', () => {
  for (const n of ['receiveGiftFrom', 'receiveFoodFrom']) assert.match(fnSrc(n), /closeStrayWindow\('gift_receive'\)/);
});

// 23/12, escp1 35.37 : NethBot1 à 0,2 PV dit `gift_receive_wait`, et son abri continue de se construire : 8 blocs entre lui et le donneur.
test('receveur : une remise suspend l abri en construction et le rebouchage, sauf ennemi au contact', async () => {
  const sb = { events: [], emit: (e) => sb.events.push(e), Number, Date, _giftRecvBusy: false, _foodRecvBusy: false, foe: null, _seenThreatDist: () => sb.foe,
    _shelterInFlight: null, _shelterTok: null, bot: { _mcaShelterPending: null }, lastShelterT: 5 };
  vm.createContext(sb);
  for (const n of ['giftHoldsStill', 'pauseShelterForGift']) vm.runInContext(fnSrc(n), sb);
  const run = (code) => vm.runInContext(code, sb);
  assert.strictEqual(run('giftHoldsStill()'), false);
  sb._giftRecvBusy = true;
  assert.strictEqual(run('giftHoldsStill()'), true);
  sb.foe = 3;
  assert.strictEqual(run('giftHoldsStill()'), false, 'un ennemi au contact : on se protège');
  sb._shelterInFlight = {}; sb._shelterTok = { cancelled: false };
  assert.strictEqual(run('pauseShelterForGift()'), false);
  sb.foe = null;
  assert.strictEqual(run('pauseShelterForGift()'), true);
  assert.deepStrictEqual([sb._shelterTok.cancelled, sb.lastShelterT, sb.events[0].type], [true, 0, 'shelter_paused']);
  sb._shelterTok = { cancelled: false }; sb.bot._mcaShelterPending = { mode: 'pit' };
  assert.strictEqual(run('pauseShelterForGift()'), false, 'déjà terré : on ouvre la paroi, on ne perd pas l abri');
  assert.match(SRC.slice(SRC.indexOf('async function receiveGiftFrom')), /pauseShelterForGift\(\)/);
  assert.match(SRC.match(/^async function nightSeal\(\) \{[\s\S]*?^\}$/m)[0], /giftHoldsStill\(\)/);
  assert.match(SRC.match(/^async function _shelterReseal\(info\) \{[\s\S]*?^\}$/m)[0], /giftHoldsStill\(\)/);
  assert.match(SRC.match(/^async function maybeNightShelter\([\s\S]*?^\}$/m)[0].slice(0, 700), /giftHoldsStill\(\)/);
});

test('panicWall : arrêté en route (remise), il ne pose plus rien', async () => {
  const { panicWall } = require('./skills/panicWall');
  const V3 = require('vec3').Vec3;
  let placed = 0;
  const bot = { entity: { position: new V3(0.5, 64, 0.5) }, inventory: { items: () => [{ name: 'cobblestone', count: 64 }] }, equip: async () => {},
    blockAt: (p) => (p.y < 64 ? { boundingBox: 'block', name: 'stone' } : { boundingBox: 'empty', name: 'air' }), placeBlock: async () => { placed += 1; } };
  await panicWall(bot, { stop: () => placed >= 2 });
  assert.strictEqual(placed, 2);
});

test('la trousse : la pioche la moins usée, la pile entière d un geste, le reste au compte', async () => {
  const inv = [{ type: 1, name: 'stone_pickaxe', count: 1, durabilityUsed: 120 }, { type: 1, name: 'stone_pickaxe', count: 1, durabilityUsed: 4 },
    { type: 2, name: 'cobblestone', count: 40 }, { type: 2, name: 'cobblestone', count: 64 }, { type: 3, name: 'oak_log', count: 10 }];
  const sb = sandbox({ inv, players: { NethBot2: { x: 1, y: 64, z: 0 } } });
  const out = [];
  sb.bot.tossStack = async (i) => { out.push([i.name, i.count, i.durabilityUsed]); i.count = 0; };
  sb.bot.toss = async (type, m, n) => { const i = sb.inv.find((q) => q.type === type && q.count >= n); out.push([i.name, n]); i.count -= n; };
  sb.onTick = (s) => { if (out.length >= 3 && s.clock > 3500 && !s._done) { s._done = true; s.collect('NethBot2', 'stone_pickaxe'); } };
  const r = await sb.handOffPieces('NethBot2', ['stone_pickaxe'], { stone_pickaxe: 1 }, { cobblestone: 64, oak_log: 8 });
  assert.strictEqual(r.given, 1);
  assert.deepStrictEqual(out, [['stone_pickaxe', 1, 4], ['cobblestone', 64, undefined], ['oak_log', 8]]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.extra)), { cobblestone: 64, oak_log: 8 });
});

test('receveur : la pioche reçue compte comme un don ; la pierre lancée avec elle se ramasse aussi', async () => {
  const sb = sandbox({ me: 'NethBot2', players: { NethBot1: { x: 2, y: 64, z: 0 } } });
  sb.kitLanded = (d) => { sb.landed = d; };
  sb.holdsPick = () => sb.inv.some((i) => /_pickaxe$/.test(i.name) && i.count > 0);
  sb.onTick = (s) => {
    if (s.clock >= 3000 && !s._t) { s._t = true; s.ground.push({ name: 'stone_pickaxe', x: 1, y: 64, z: 0 }, { name: 'cobblestone', x: 1, y: 64, z: 1 }); s.syncEntities(); }
    if (s.clock >= 5000 && !s._p) { s._p = true; s.ground[0].gone = true; s.inv.push({ name: 'stone_pickaxe', count: 1 }); s.syncEntities(); }
    if (s.clock >= 7000 && !s._c) { s._c = true; s.ground[1].gone = true; s.inv.push({ name: 'cobblestone', count: 64 }); s.syncEntities(); }
  };
  await sb.receiveGiftFrom('NethBot1', { aid: true });
  const e = sb.events.find((x) => x.type === 'gift_received');
  assert.deepStrictEqual([e.outcome, sb.landed, sb.inv.length], ['done', 'NethBot1', 2]);
  assert.ok(e.took_ms < 9000, `${e.took_ms} ms`);
});

test('receveur 4/4 sans pioche : il attend la trousse au lieu de repartir, et lui fait de la place', async () => {
  const sb = sandbox({ me: 'NethBot2', worn: PIECES, emptySlots: 0, players: { NethBot1: { x: 2, y: 64, z: 0 } },
    inv: ['dirt', 'granite', 'diorite', 'andesite', 'gravel', 'tuff', 'rotten_flesh'].map((name) => ({ name, count: 64 })) });
  sb.kitLanded = (d) => { sb.landed = d; };
  sb.holdsPick = () => sb.inv.some((i) => /_pickaxe$/.test(i.name) && i.count > 0);
  sb.onTick = (s) => {
    if (s.clock >= 5000 && !s._t) { s._t = true; s.ground.push({ name: 'stone_pickaxe', x: 1, y: 64, z: 0 }); s.syncEntities(); }
    if (s.clock >= 7000 && !s._p) { s._p = true; s.ground[0].gone = true; s.inv.push({ name: 'stone_pickaxe', count: 1 }); s.syncEntities(); }
  };
  await sb.receiveGiftFrom('NethBot1', { aid: true });
  assert.deepStrictEqual([sb.events.find((x) => x.type === 'gift_received').outcome, sb.landed], ['done', 'NethBot1']);
  assert.ok(sb.tossed.length >= 5, sb.tossed.join());
});

// TROUSSE DE FOND (25/12, rescueKit.js)
test('la trousse de fond : de mes pioches en fer, la moins bonne part et je garde l autre ; avec une en diamant, la meilleure ; jamais ma dernière', async () => {
  const pick = (name, max, left) => ({ type: 1, name, count: 1, maxDurability: max, durabilityUsed: max - left });
  const iron = (left) => pick('iron_pickaxe', 250, left);
  const run = async (inv) => {
    const sb = sandbox({ inv, players: { NethBot2: { x: 1, y: 64, z: 0 } } });
    sb.kitPure = require('./rescueKit');
    const out = [];
    sb.bot.tossStack = async (i) => { out.push(i.maxDurability - i.durabilityUsed); i.count = 0; };
    sb.onTick = (s) => { if (out.length && s.clock > 3500 && !s._done) { s._done = true; s.collect('NethBot2', 'iron_pickaxe'); } };
    const r = await sb.handOffPieces('NethBot2', ['iron_pickaxe'], { iron_pickaxe: 1 });
    return [r.given, out.join(), r.reason];
  };
  assert.deepStrictEqual(await run([iron(240), iron(100)]), [1, '100', undefined]);
  assert.deepStrictEqual(await run([iron(100), iron(240), pick('diamond_pickaxe', 1561, 900)]), [1, '240', undefined]);
  assert.deepStrictEqual(await run([iron(240)]), [0, '', 'nothing_to_toss']);
});

/** `inv` en poche, un équipier devant lui ; à 3 s il lance une pioche en fer et sa pierre (`o.none` : rien, il repart à 4 s). */
async function getsDeepKit(inv, o = {}) {
  const sb = sandbox(Object.assign({ me: 'NethBot2', inv, players: { NethBot1: { x: 2, y: 64, z: 0 } } }, o));
  const has = (re) => sb.inv.some((i) => re.test(i.name) && i.count > 0);
  sb.landed = [];
  sb.kitLanded = (d) => { sb.landed.push(d); };
  sb.holdsPick = () => has(/_pickaxe$/);
  sb.holdsDeepPick = () => has(/^(iron|diamond|netherite)_pickaxe$/);
  if (o.coming) sb.kitComing = () => !sb.holdsDeepPick();
  const step = (s, at, k, f) => { if (s.clock >= at && !s[k]) { s[k] = true; f(); s.syncEntities(); } };
  sb.onTick = (s) => {
    if (o.none) { step(s, 4000, '_g', () => { delete s.bot.players.NethBot1; }); return; }
    step(s, 3000, '_t', () => s.ground.push({ name: 'iron_pickaxe', x: 1, y: 64, z: 0 }, { name: 'cobbled_deepslate', x: 1, y: 64, z: 1 }));
    step(s, 5000, '_p', () => { s.ground[0].gone = true; s.inv.push({ name: 'iron_pickaxe', count: 1 }); });
    step(s, 7000, '_c', () => { s.ground[1].gone = true; s.inv.push({ name: 'cobbled_deepslate', count: 64 }); });
  };
  await sb.receiveGiftFrom('NethBot1', { aid: true });
  const e = sb.events.find((x) => x.type === 'gift_received');
  return [e.outcome, sb.landed.join(), has(/^cobbled_deepslate$/), e.took_ms < 9000];
}

test('receveur, une pioche de bois en poche : la pioche en fer compte comme un don, la pierre des abysses se ramasse, puis il lâche ce qui ne sert plus', async () => {
  assert.deepStrictEqual(await getsDeepKit([{ name: 'wooden_pickaxe', count: 1 }]), ['done', 'NethBot1', true, true]);
  assert.deepStrictEqual(await getsDeepKit([]), ['done', 'NethBot1', true, true]);
  assert.strictEqual((await getsDeepKit([{ name: 'iron_pickaxe', count: 1 }]))[1], '', 'il en avait déjà une : son travail continue');
});

test('receveur 4/4, une pioche de bois refaite entre-temps : il attend la trousse qui vient ; rien de lancé → il ne lâche pas son travail', async () => {
  const wood = () => [{ name: 'wooden_pickaxe', count: 1 }];
  assert.deepStrictEqual(await getsDeepKit(wood(), { worn: PIECES, coming: true }), ['done', 'NethBot1', true, true]);
  assert.deepStrictEqual((await getsDeepKit(wood(), { worn: PIECES, coming: true, none: true })).slice(0, 3), ['donor_left', '', false]);
});

// siteC2 9,06 min (24/12) : NethBot1 recevait à manger (verrou de but) pendant qu'il devait reculer de son plastron.
const busyNow = (sb) => vm.runInContext('_handOffBusy', sb);
function foodRecv() {
  const sb = sandbox({ me: 'NethBot2', players: { NethBot1: { x: 2, y: 64, z: 0 } } });
  sb._teamClaims = { tryClaim: () => true, release: () => true, peek: () => null };
  Object.assign(sb, { foodPoints: () => 0, openToMate: async () => {}, hungerNetTick: async () => {}, _foodRecvBusy: false, _foodAsk: null });
  vm.runInContext(fnSrc('receiveFoodFrom') + '\nthis.receiveFoodFrom = receiveFoodFrom;', sb);
  return sb;
}

test('receiveFoodFrom : une remise en cours l empêche de démarrer', async () => {
  const sb = foodRecv();
  vm.runInContext('_handOffBusy = 1', sb);
  const t0 = sb.clock;
  await sb.receiveFoodFrom('NethBot1');
  assert.deepStrictEqual([sb.clock - t0, sb.events.length, sb._creeperHold.owner], [0, 0, null]);
});

test('receiveFoodFrom : une remise qui commence pendant l attente le fait sortir, verrou de but rendu', async () => {
  const sb = foodRecv();
  const t0 = sb.clock;
  let held = null;
  sb.onTick = (s) => { if (s.clock - t0 >= 1500) { held = held || s._creeperHold.owner; vm.runInContext('_handOffBusy = 1', s); } };
  await sb.receiveFoodFrom('NethBot1');
  assert.deepStrictEqual([held, sb.clock - t0, sb._creeperHold.owner], ['gift_receive', 1500, null]);
});

test('handOffPieces : `_handOffBusy` levé pendant la remise, revenu à 0 après réussite, rien à jeter et changement de vie', async () => {
  const make = () => arena({ donor: { x: 0.5, y: 64, z: 0.5 }, receiver: { x: 3.3, y: 64, z: 0.5 }, solid: (x, y) => y < 64, facing: { x: 5, y: 65, z: 0.5 } });
  const ok = make();
  const run = ok.handOffPieces('NethBot2', ['iron_chestplate']);
  assert.strictEqual(busyNow(ok), 1);
  assert.strictEqual((await run).given, 1);
  assert.strictEqual(busyNow(ok), 0);
  const none = make();
  assert.strictEqual((await none.handOffPieces('NethBot2', ['iron_leggings'])).reason, 'nothing_to_toss');
  assert.strictEqual(busyNow(none), 0);
  const dead = make();
  const p = dead.handOffPieces('NethBot2', ['iron_chestplate']);
  dead._lifeGen = 1;
  assert.strictEqual((await p).reason, 'life_changed');
  assert.strictEqual(busyNow(dead), 0);
});
