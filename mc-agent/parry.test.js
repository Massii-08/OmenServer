'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createBlowWatch, parryPlan, REACH, PERIOD_MS, LEAD_MS, COVER_MS, KEEP_MS, FREE_MS, STILL_MS, HARMLESS_MS, IDLE_MS } = require('./parry');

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
