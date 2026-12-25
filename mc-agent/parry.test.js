'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createBlowWatch, parryPlan, PARRIED, REACH, PERIOD_MS, LEAD_MS, COVER_MS, KEEP_MS, FREE_MS, STILL_MS, HARMLESS_MS, IDLE_MS } = require('./parry');
const duel = require('./duel');

const ME = { x: 0, y: 64, z: 0 };
const zombie = (id, x, z = 0, o = {}) => Object.assign({ id, name: 'zombie', position: { x, y: 64, z } }, o);
const scan = (w, list, now, o = {}) => w.scan(list, o.me || ME, now, Object.assign({ sees: () => true }, o));

// ─── DANS COMBIEN DE TEMPS SON COUP PEUT-IL TOMBER ? ─────────────────────────────────────────────────────────────────
test('un zombie au contact qui n a pas encore frappé : tout de suite ; à 4 blocs : le temps de marcher', () => {
  const w = createBlowWatch();
  assert.strictEqual(scan(w, [zombie(1, 1.3)], 0)[0].inMs, 0);
  const far = scan(w, [zombie(1, 4)], 100)[0].inMs;
  assert.ok(far > 800 && far < 1100, `${far} : 2,3 blocs par seconde`);
});

test('son bras vient de partir : une seconde de libre, même collé', () => {
  const w = createBlowWatch();
  scan(w, [zombie(1, 1.3)], 0);
  w.swung(1, 50);
  assert.strictEqual(scan(w, [zombie(1, 1.3)], 100)[0].inMs, PERIOD_MS - 50);
  assert.strictEqual(scan(w, [zombie(1, 1.3)], 50 + PERIOD_MS)[0].inMs, 0);
});

test('un de nos coups le repousse : il lui faut une demi-seconde pour revenir', () => {
  const w = createBlowWatch();
  scan(w, [zombie(1, 2)], 0);
  w.pushed(1, 0);
  assert.ok(scan(w, [zombie(1, 1.7)], 50)[0].inMs >= 400, 'sa position arrive en retard');
  assert.strictEqual(scan(w, [zombie(1, 1.7)], 700)[0].inMs, 0);
});

// Arène, boyau de deux de haut (zb1102, zb1003, zb1104) : frappé à 0,7 bloc 0,18 s avant son coup, il a frappé quand même.
test('collé sous un plafond bas, notre coup ne l arrête pas', () => {
  const w = createBlowWatch();
  scan(w, [zombie(1, 1.3)], 0);
  w.pushed(1, 0);
  assert.strictEqual(scan(w, [zombie(1, 1.3)], 50)[0].inMs, 0);
});

test('au contact et jamais un coup : ce n est pas à nous qu il en veut, jusqu à ce que son bras parte', () => {
  const w = createBlowWatch();
  const t0 = 1000, end = t0 + HARMLESS_MS;
  for (let t = t0; t <= end; t += 50) assert.strictEqual(scan(w, [zombie(1, 1.3)], t).length, 1);
  assert.strictEqual(scan(w, [zombie(1, 1.3)], end + 50).length, 0);
  w.swung(1, end + 100);
  assert.strictEqual(scan(w, [zombie(1, 1.3)], end + 150).length, 1);
  assert.ok(HARMLESS_MS > PERIOD_MS);
});

test('sa boîte se touche par axe, pas en rond : en diagonale il frappe de plus loin', () => {
  const w = createBlowWatch();
  assert.strictEqual(scan(w, [zombie(1, 1.4, 1.4)], 0)[0].inMs, 0, '2 blocs en ligne droite, mais 1,4 sur chaque axe');
  assert.ok(scan(w, [zombie(2, 2.6)], 0)[0].inMs > 200);
});

test('on le dépasse en courant : il ne rattrape personne ; on lui marche dessus : plus tôt', () => {
  const w = createBlowWatch();
  assert.strictEqual(scan(w, [zombie(1, 2.2)], 0, { v: { x: -5, z: 0 } }).length, 0);
  const still = scan(w, [zombie(1, 4)], 50)[0].inMs;
  assert.ok(scan(w, [zombie(1, 4)], 100, { v: { x: 4.3, z: 0 } })[0].inMs < still / 2);
});

test('un bébé zombie va deux fois plus vite', () => {
  const w = createBlowWatch();
  const [slow] = scan(w, [zombie(1, 4)], 0), [fast] = scan(w, [zombie(2, 4, 0, { metadata: { 16: true } })], 0);
  assert.ok(fast.inMs < slow.inMs * 0.6);
});

test('caché derrière la roche, au-dessus ou en dessous de nous : il ne peut pas frapper', () => {
  const w = createBlowWatch();
  assert.strictEqual(scan(w, [zombie(1, 1.3)], 0, { sees: () => false }).length, 0);
  assert.strictEqual(scan(w, [zombie(2, 1, 0, { position: { x: 1, y: 67, z: 0 } })], 0).length, 0);
  assert.strictEqual(scan(w, [zombie(3, 1, 0, { position: { x: 1, y: 61, z: 0 } })], 0).length, 0);
});

test('la vue ne se relit que pour ceux qui sont près, et pas à chaque tick', () => {
  const w = createBlowWatch();
  let n = 0;
  const sees = () => { n += 1; return true; };
  for (let t = 0; t < 300; t += 50) scan(w, [zombie(1, 2), zombie(2, 9)], t, { sees });
  assert.ok(n <= 2, `${n} lancers de rayon`);
});

test('de qui vient le coup paré ? de celui dont le bras vient de partir', () => {
  const w = createBlowWatch();
  scan(w, [zombie(1, 1.3), zombie(2, -1.3)], 0);
  w.swung(2, 100);
  assert.strictEqual(w.striker(120), 2);
  assert.strictEqual(w.striker(600), null, 'une flèche, alors');
});

test('le plus pressé d abord', () => {
  const w = createBlowWatch();
  scan(w, [zombie(1, 1.3), zombie(2, 2)], 0);
  w.swung(1, 0);
  assert.deepStrictEqual(scan(w, [zombie(1, 1.3), zombie(2, 2)], 50).map((f) => f.id), [2, 1]);
});

// ─── LES ARAIGNÉES (25/12) ───────────────────────────────────────────────────────────────────────────────────────────
// Dix parties : 16 duels contre celles des cavernes, 9 morsures, six empoisonnements à 11 PV, bouclier au bras et jamais levé : l'horloge
// des coups ne les connaissait pas.
const spider = (id, x, dy = 0, name = 'cave_spider', angry = true) => ({ id, name, position: { x, y: 64 + dy, z: 0 }, metadata: { 15: angry ? 4 : 0 } });
const biteIn = (w, e, now = 0) => { const [f] = scan(w, [e], now); return f ? f.inMs : null; };

test('on pare le coup des marcheurs et des deux araignées, de personne d autre', () => {
  assert.deepStrictEqual([...PARRIED].sort(), [...duel.WALKERS, 'cave_spider', 'spider'].sort());
});

test('chaque araignée mord selon sa largeur, et arrive au pas d un joueur', () => {
  const w = createBlowWatch();
  assert.strictEqual(biteIn(w, spider(1, 1.75)), 0);
  assert.strictEqual(biteIn(w, spider(2, 2.1, 0, 'spider')), 0, 'la commune est deux fois plus large');
  const cave = biteIn(w, spider(3, 3)), zomb = scan(w, [zombie(4, 3)], 0)[0].inMs;
  assert.ok(cave > 200 && cave < zomb * 0.65, `${cave} contre ${zomb}`);
  assert.ok(biteIn(w, spider(5, 3, 0, 'spider')) < cave);
});

test('notre coup ne l arrête que hors de sa portée à elle', () => {
  const w = createBlowWatch();
  scan(w, [spider(1, 2, 0, 'spider'), spider(2, 2)], 0);
  w.pushed(1, 0); w.pushed(2, 0);
  assert.strictEqual(biteIn(w, spider(1, 2, 0, 'spider'), 50), 0);
  assert.ok(biteIn(w, spider(2, 1.7), 50) >= 400);
});

test('sous nos pieds elle ne mord pas, mais elle grimpe : un zombie, non', () => {
  const w = createBlowWatch();
  const up = biteIn(w, spider(1, 1, -2));
  assert.ok(up > 250 && up < 500, String(up));
  assert.strictEqual(biteIn(w, spider(2, 1, -0.7, 'spider')), 0, 'la commune dépasse du trou');
  assert.ok(biteIn(w, spider(5, 1, -1.7, 'spider')) > 150, 'plus bas, elle doit monter aussi');
  assert.strictEqual(biteIn(w, spider(3, 1, -4)), null);
  assert.strictEqual(scan(w, [zombie(4, 1, 0, { position: { x: 1, y: 62, z: 0 } })], 0).length, 0);
});

// Le jour, une araignée ne fait rien à personne. Son drapeau de colère (metadata 15, bit 4) s'éteint aussi en plein bond.
test('une araignée calme n est pas une menace ; en colère il y a un instant, elle est en plein bond', () => {
  const w = createBlowWatch();
  assert.strictEqual(biteIn(w, spider(1, 1.5, 0, 'spider', false), 0), null);
  assert.strictEqual(biteIn(w, { id: 2, name: 'spider', position: { x: 1.5, y: 64, z: 0 } }, 0), null, 'pas de drapeau : calme');
  assert.strictEqual(biteIn(w, spider(1, 1.5, 0, 'spider'), 50), 0);
  assert.strictEqual(biteIn(w, spider(1, 1.2, 1, 'spider', false), 600), 0);
  assert.strictEqual(biteIn(w, spider(1, 1.2, 0, 'spider', false), 4000), null, 'calmée');
  scan(w, [spider(3, 1.2, 5)], 0);
  assert.strictEqual(biteIn(w, spider(3, 1.2, 1, 'cave_spider', false), 500), 0, 'elle nous saute dessus du haut de la paroi');
});

// ─── LEVER, TENIR, FRAPPER ───────────────────────────────────────────────────────────────────────────────────────────
const foe = (inMs, gap = 1.3, id = 1) => ({ id, inMs, gap, dist: gap });
const plan = (o) => { const p = parryPlan(Object.assign({ foes: [foe(0)], ready: false, reach: true, up: false, upFor: 0, idleMs: 0 }, o)); return [p.up, p.hold]; };

// carteE7/NethBot1 6,14 : épée vide (elle vient de tuer le squelette), zombie à la pelle de fer à 3 blocs, bouclier au bras
// jamais levé : 11,6 PV en deux coups.
test('épée vide et il arrive : bouclier levé, assez tôt pour couvrir', () => {
  assert.deepStrictEqual(plan({ foes: [foe(LEAD_MS - 50, 2.6)] }), [true, false]);
  assert.deepStrictEqual(plan({ foes: [foe(LEAD_MS + 300, 3.4)] }), [false, false], 'pas si tôt : on recule mieux sans');
  assert.ok(LEAD_MS > COVER_MS + 100);
});

test('on ne bouge pas : il reste levé entre deux coups', () => {
  assert.deepStrictEqual(plan({ foes: [foe(STILL_MS - 50)], still: true }), [true, false]);
  assert.deepStrictEqual(plan({ foes: [foe(STILL_MS - 50)], still: true, ready: true }), [false, false], 'sauf pour frapper');
});

test('épée prête et il est encore hors de portée de frapper : on frappe, notre coup le repousse', () => {
  assert.deepStrictEqual(plan({ ready: true, foes: [foe(200, 2.2)] }), [false, false]);
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 400, foes: [foe(200, 2.2)] }), [false, false]);
});

test('son coup va tomber : on le reçoit sur le bouclier, le nôtre part ensuite', () => {
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 400 }), [true, true]);
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 400, foes: [foe(950)] }), [false, false], 'il vient de frapper : à nous');
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 150, foes: [foe(217, 0.7)] }), [true, true], 'zb1102 : il couvrira à temps');
  assert.deepStrictEqual(plan({ ready: true, foes: [foe(300)] }), [true, true], 'il va frapper, le bouclier a juste le temps');
  assert.ok(FREE_MS > COVER_MS + 50 && FREE_MS + 200 < PERIOD_MS, 'une fenêtre par seconde');
});

test('son coup tombera avant que le bouclier couvre : autant frapper d abord', () => {
  assert.deepStrictEqual(plan({ ready: true }), [false, false]);
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 50, foes: [foe(100)] }), [false, false]);
});

test('épée prête et personne ne frappe avec (les mains sont ailleurs) : le bouclier d abord, et le coup libre reste libre', () => {
  assert.deepStrictEqual(plan({ ready: true, idleMs: IDLE_MS + 1 }), [true, false]);
  assert.deepStrictEqual(plan({ ready: true, idleMs: IDLE_MS + 1, up: true, upFor: 400 }), [true, true], 'les mains revenues, on n y va pas sous son coup');
  assert.deepStrictEqual(plan({ ready: true, idleMs: IDLE_MS + 1, up: true, upFor: 400, foes: [foe(950)] }), [false, false]);
});

test('levé, on ne le baisse pas au premier pas qu il fait en arrière', () => {
  assert.deepStrictEqual(plan({ up: true, upFor: 400, foes: [foe(LEAD_MS + 50)] }), [true, false]);
  assert.deepStrictEqual(plan({ up: true, upFor: 400, foes: [foe(KEEP_MS + 50)] }), [false, false]);
});

test('deux zombies : c est celui qui va frapper qui compte, pas celui qu on repousse', () => {
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 400, foes: [foe(100, 1.3, 2), foe(950)] }), [true, true]);
  assert.deepStrictEqual(plan({ ready: true, up: true, upFor: 400, foes: [foe(100, 1.4, 2), foe(600, 2.4)] }), [true, true]);
  assert.deepStrictEqual(plan({ foes: [] }), [false, false]);
});

// ─── LEVER, TENIR, FRAPPER : UNE ARAIGNÉE (25/12) ───
const READY = { ready: true, up: true, upFor: 400 }, STRIKE = [false, false], HOLD = [true, true], RAISE = [true, false];
const facing = (foes, o) => plan(Object.assign({ foes }, o));

test('elle va mordre : on le prend sur le bouclier, le nôtre part ensuite ; et il monte plus tôt que pour un zombie', () => {
  const w = createBlowWatch();
  assert.deepStrictEqual(facing(scan(w, [spider(1, 1.3)], 0), READY), HOLD);
  w.swung(1, 0);
  assert.deepStrictEqual(facing(scan(w, [spider(1, 1.3)], 50), READY), STRIKE);
  const walking = scan(w, [spider(2, 4)], 0), inMs = walking[0].inMs;
  assert.ok(inMs > LEAD_MS + 100, String(inMs));
  assert.deepStrictEqual(facing(walking), RAISE);
  assert.deepStrictEqual(facing([foe(inMs, 4)]), STRIKE, 'un zombie : pas encore');
});

// Arène, ha06galcsf, kb06s9ccsf, kb2as9ccsf : l'épée redevient prête entre deux relevés, la frappe lit encore « rien à retenir » et baisse le
// bouclier 0,2 s avant la morsure.
test('l épée se recharge et elle va mordre : on retient déjà, pour le cas où elle serait prête avant le prochain relevé', () => {
  const w = createBlowWatch(), at = (now) => { w.swung(1, 0); return scan(w, [spider(1, 1.3)], now); };
  assert.deepStrictEqual(facing(at(750), { up: true, upFor: 400 }), HOLD);
  assert.deepStrictEqual(facing(at(300), { up: true, upFor: 200 }), RAISE, 'dans 0,7 s : on a le temps de frapper');
  assert.deepStrictEqual(facing(at(750)), RAISE, 'bouclier baissé, il ne couvrirait plus à temps : le nôtre d abord');
  assert.deepStrictEqual(facing([foe(250)], { up: true, upFor: 400 }), RAISE, 'un zombie : comme avant');
});

// Arène, n118galcsf : montrée à 2,3 blocs, elle était au contact le temps de baisser le bouclier ; mordu 50 ms après notre coup.
test('bouclier levé, elle est à 2,3 blocs : trop tard pour le baisser et frapper', () => {
  const at = (x) => scan(createBlowWatch(), [spider(1, x)], 0);
  assert.deepStrictEqual(facing(at(2.3), READY), HOLD);
  assert.deepStrictEqual(facing(at(2.6), READY), STRIKE);
  assert.deepStrictEqual(facing(at(2.3), { ready: true }), STRIKE, 'déjà baissé : on frappe, notre coup l arrête');
  assert.deepStrictEqual(facing(scan(createBlowWatch(), [zombie(1, 2.3)], 0), READY), STRIKE, 'un zombie va deux fois moins vite');
});

/** En colère à 3 blocs, puis en plein bond (drapeau éteint) depuis `ms`, à `dy` au-dessus de nos pieds. */
const leaping = (dy, ms = 300) => { const w = createBlowWatch(); scan(w, [spider(1, 3)], 0); return scan(w, [spider(1, 0.6, dy, 'cave_spider', false)], ms); };

// Arène : 107 coups donnés quand elle nous survole en plein bond, à plus de 2,2 blocs : quatre morsures dans les 0,35 s ; plus bas, une sur
// six ; à la même hauteur mais en colère, deux en cinq coups.
test('elle nous saute par-dessus : on frappe au passage, et le bouclier remonte avant qu elle touche terre', () => {
  assert.deepStrictEqual(facing(leaping(2.6), READY), STRIKE);
  assert.deepStrictEqual(facing(leaping(2.6)), RAISE);
  assert.deepStrictEqual(facing(leaping(1.9), READY), HOLD, 'elle retombe sur nous');
  assert.deepStrictEqual(facing(scan(createBlowWatch(), [spider(1, 0.6, 2.6)], 0), READY), HOLD, 'g925galcsf : pas un bond, notre coup vient de l envoyer en l air');
  assert.strictEqual(scan(createBlowWatch(), [zombie(4, 0.8, 0, { position: { x: 0.8, y: 66.1, z: 0 } })], 0).length, 0, 'un zombie ne saute pas');
});

// Arène, n126galcsf, n11bgalcsf, n11igalcsf : dans un boyau elle s'accroche au mur en plein bond, juste au-dessus de nous, deux secondes et
// plus ; ha2mgalcsf : elle rampe au plafond, en colère. Lassé au bout de 1,3 s, le bot l'oubliait et baissait le bouclier : elle tombait
// à ce moment-là.
test('accrochée au-dessus de nous, au mur ou au plafond : au bout d un moment on la frappe, sans l oublier', () => {
  for (const [dy, angry] of [[1.6, false], [2.5, true]]) {
    const w = createBlowWatch(), at = (ms, y = dy) => scan(w, [spider(1, 0.5, y, 'cave_spider', angry)], ms);
    scan(w, [spider(1, 3)], 0);
    for (let ms = 50; ms <= HARMLESS_MS; ms += 50) assert.deepStrictEqual(facing(at(ms), READY), HOLD, `${dy} ${ms} ms`);
    assert.deepStrictEqual(facing(at(1400), READY), STRIKE);
    assert.deepStrictEqual(facing(at(1400)), RAISE, 'notre coup parti, elle va tomber');
    assert.deepStrictEqual(facing(at(1450, 0.9), READY), HOLD, 'elle redescend : elle va mordre');
    assert.strictEqual(at(2700).length, 0, 'jamais rien : ce n est pas à nous qu elle en veut');
  }
});

// Arène, vb01s9csf : accrochée au-dessus de nous et frappée deux fois, elle passait pour calmée au bout de 2,6 s ; bouclier baissé, elle est
// tombée et a mordu.
test('on vient de la frapper : elle n est pas calmée, le bouclier reste', () => {
  for (const angry of [false, true]) {
    const w = createBlowWatch(), at = (ms) => scan(w, [spider(1, 0.5, 1.6, 'cave_spider', angry)], ms);
    scan(w, [spider(1, 3)], 0);
    for (let ms = 50; ms <= 2500; ms += 50) at(ms);
    w.pushed(1, 2500);
    assert.deepStrictEqual(facing(at(3000)), RAISE);
    assert.strictEqual(at(5200).length, 0, 'plus rien depuis : oubliée');
  }
  const w = createBlowWatch(), z = [zombie(1, 1.3)];
  for (let ms = 0; ms <= 1200; ms += 50) scan(w, z, ms);
  w.pushed(1, 1200);
  assert.strictEqual(scan(w, z, 1400).length, 0, 'un zombie : comme avant');
});

test('la commune mord à 1,4 PV et sans poison : on ne retient pas notre coup, le bouclier couvre la recharge', () => {
  const foes = scan(createBlowWatch(), [spider(1, 1.3, 0, 'spider')], 0);
  assert.deepStrictEqual(facing(foes, READY), STRIKE);
  assert.deepStrictEqual(facing(foes), RAISE);
  assert.deepStrictEqual(facing(foes.concat(foe(100, 1.4, 2)), READY), HOLD, 'un zombie avec elle : c est lui qu on attend');
});

// ─── LE DUEL ENTIER, dans un boyau de deux de haut : rien pour reculer, un coup ne le repousse que d'un demi-bloc ───
// Règles du serveur 1.21.4 : pas de 0,053 de poussée au sol, frottement 0,546, coup à 1,43 toutes les 20 ticks, bouclier
// après 5 ticks, positions envoyées tous les 3 ticks. Retrouve l'arène : 9,8 PV perdus par duel avec la première règle.
function corridor({ from, empty, shift, late, hits = 5, baby = false }) {
  const w = createBlowWatch();
  let x = from, vx = 0, air = 0, cd = 0, use = -1, left = hits, up = false, upAt = 0, lowAt = -1e9, hitAt = empty ? 0 : -650, shown = x, plan = null, idle = 0;
  const out = [], sum = { taken: 0, parried: 0, ms: null };
  for (let tick = 0; tick < 400; tick++) {
    for (const p of out.splice(0)) {
      if (p !== 'hit') use = p === 'raise' ? 0 : -1;
      else if (x <= 3.3) { vx = vx / 2 - 0.4; air = 2; if (!--left) return Object.assign(sum, { ms: tick * 50 }); }
    }
    if (use >= 0) use += 1;
    const ground = air !== 1;
    vx += x > 0.55 ? (ground ? (baby ? 0.118 : 0.0529) : 0.0046) : 0;
    x = Math.max(0.5, x - vx); vx *= ground ? 0.546 : 0.91;
    if (air) air -= 1;
    if (cd) cd -= 1;
    const now = tick * 50 + late;
    if (!cd && x < 1.43) { cd = 20; w.swung(1, tick * 50); if (use >= 5) sum.parried += 1; else sum.taken += 1; }
    if (tick % 3 === shift) shown = x;
    const ready = now - hitAt >= 650, reach = shown <= 3.2;
    if (!ready || !reach) idle = 0; else if (!up) idle += 50;
    plan = parryPlan({ foes: scan(w, [zombie(1, shown, 0, { metadata: { 16: baby } })], now), ready, reach, up, upFor: now - upAt, idleMs: idle, still: true });
    if (plan.up !== up) { up = plan.up; out.push(up ? 'raise' : 'lower'); if (up) upAt = now; else lowAt = now; }
    if (tick % 2 && ready && shown <= 3.1 && !plan.hold && !up && now - lowAt >= 40) { hitAt = now; out.push('hit'); w.pushed(1, now); }
  }
  return sum;
}
const everyPhase = (o) => {
  const all = [];
  for (let shift = 0; shift < 3; shift++) for (const late of [5, 23, 41]) for (const more of [0, 0.04, 0.08]) all.push(corridor(Object.assign({}, o, { from: o.from + more, shift, late })));
  return { taken: Math.max(...all.map((r) => r.taken)), parried: Math.min(...all.map((r) => r.parried)), ms: Math.max(...all.map((r) => (r.ms === null ? Infinity : r.ms))) };
};

test('boyau, épée vide, zombie armé à 2,6 blocs : aucun coup reçu, et il meurt en cinq secondes', () => {
  const r = everyPhase({ from: 2.6, empty: true });
  assert.strictEqual(r.taken, 0);
  assert.ok(r.parried >= 3 && r.ms <= 5500, JSON.stringify(r));
});

test('boyau, épée prête, zombie à 4 blocs, à 2 blocs, bébé : aucun coup reçu non plus', () => {
  assert.strictEqual(everyPhase({ from: 4, empty: false }).taken, 0);
  assert.strictEqual(everyPhase({ from: 2, empty: false }).taken, 0);
  assert.strictEqual(everyPhase({ from: 3, empty: true, baby: true }).taken, 0);
  assert.ok(everyPhase({ from: 4, empty: false }).ms <= 4500);
});

test('déjà collé, épée vide : le premier coup est pour nous, un seul', () => {
  assert.strictEqual(everyPhase({ from: 1.3, empty: true }).taken, 1);
  assert.ok(REACH > 1.43, 'sa position a jusqu à trois ticks de retard');
});

// ─── LE DUEL ENTIER contre une araignée des cavernes, sur du plat (25/12) ───
// Mêmes règles du serveur ; elle : 0,09 de poussée au sol, un bond de 0,4 / 0,4 entre 2 et `leapAt` blocs, une morsure à 1,48 par axe toutes
// les 20 ticks, jamais avant d'avoir touché terre, et trois coups d'épée en pierre pour la tuer.
function leaper({ from, empty, leapAt, shift, late, guard = true, hits = 3 }) {
  const w = createBlowWatch();
  let x = from, y = 0, vx = 0, vy = 0, leap = false, cd = 0, use = -1, left = hits, up = false, upAt = 0, lowAt = -1e9, hitAt = empty ? 0 : -650, shown = [x, 0], idle = 0;
  const out = [], sum = { taken: 0, ms: Infinity };
  scan(w, [spider(1, x)], -50);                     // elle arrive en marchant, en colère
  for (let tick = 0; tick < 400; tick++) {
    const side = x < 0 ? -1 : 1, away = Math.abs(x);
    for (const p of out.splice(0)) {
      if (p !== 'hit') use = p === 'raise' ? 0 : -1;
      else if (Math.hypot(x, y) <= 3.3) { vx = vx / 2 - 0.4 * side; if (!y) vy = 0.4; if (!--left) return Object.assign(sum, { ms: tick * 50 }); }
    }
    if (use >= 0) use += 1;
    if (y) vx += 0.006 * side;
    else if ((leap = vy <= 0 && away >= 2 && away <= leapAt)) { vx = 0.4 * side + 0.2 * vx; vy = 0.4; } else if (away > 0.4) vx += 0.09 * side;
    x -= vx; y = Math.max(0, y + vy);
    vx *= y ? 0.91 : 0.546; vy = y ? (vy - 0.08) * 0.98 : 0;
    if (cd) cd -= 1;
    const now = tick * 50 + late;
    if (!cd && !(leap && y) && Math.abs(x) < 1.48 && y < 1.8) { cd = 20; w.swung(1, tick * 50); if (use < 5) sum.taken += 1; }
    if (tick % 3 === shift) shown = [x, y];
    const dist = Math.hypot(...shown), ready = now - hitAt >= 650, reach = dist <= 3.2;
    if (!ready || !reach) idle = 0; else if (!up) idle += 50;
    const p = guard ? parryPlan({ foes: scan(w, [spider(1, ...shown, 'cave_spider', !(leap && y))], now), ready, reach, up, upFor: now - upAt, idleMs: idle, still: true }) : { up: false, hold: false };
    if (p.up !== up) { up = p.up; out.push(up ? 'raise' : 'lower'); if (up) upAt = now; else lowAt = now; }
    if (tick % 2 && ready && dist <= 3.1 && !p.hold && !up && now - lowAt >= 40) { hitAt = now; out.push('hit'); w.pushed(1, now); }
  }
  return sum;
}
const everyLeap = (o) => {
  const all = [];
  for (let shift = 0; shift < 3; shift++) for (const late of [5, 23, 41]) for (const more of [0, 0.04, 0.08, 0.3, 0.6]) for (const leapAt of [0, 2.3, 3, 3.8]) all.push(leaper(Object.assign({}, o, { from: o.from + more, shift, late, leapAt })));
  const mean = (f) => all.reduce((s, r) => s + f(r), 0) / all.length;
  return { taken: mean((r) => r.taken), ms: Math.round(mean((r) => r.ms)) };
};

test('elle marche, saute, nous passe par-dessus : aucune morsure, et moins d une seconde de plus', () => {
  for (const from of [3, 4]) for (const empty of [true, false]) {
    const r = everyLeap({ from, empty }), bare = everyLeap({ from, empty, guard: false });
    assert.strictEqual(r.taken, 0, JSON.stringify({ from, empty, r }));
    assert.ok(r.ms <= bare.ms + 800, JSON.stringify({ from, empty, r, bare }));
  }
  assert.ok(everyLeap({ from: 3, empty: true, guard: false }).taken > 0.9, 'sans parade, épée vide : une morsure par duel');
});
