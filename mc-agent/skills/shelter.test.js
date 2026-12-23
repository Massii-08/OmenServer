'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { roofPlan, shouldShelter } = require('./shelter');

test('roofPlan : bloc posable en poche → source inventory', () => {
  assert.strictEqual(roofPlan([{ name: 'dirt', count: 3 }], { hasPickaxe: false }).source, 'inventory');
});

test('roofPlan : rien en poche mais terrain minable → source mine', () => {
  assert.strictEqual(roofPlan([], { hasPickaxe: false, groundMineable: true }).source, 'mine');
});

test('roofPlan : rien en poche, pierre + pas de pioche → source none', () => {
  assert.strictEqual(roofPlan([{ name: 'stone_sword', count: 1 }], { hasPickaxe: false, groundMineable: false }).source, 'none');
});

test('shouldShelter : obscurité (light<=7) déclenche même y bas, sans dépendre de la nuit', () => {
  assert.strictEqual(shouldShelter({ night: false, lightLevel: 3, naked: true }).shelter, true);
});

test('shouldShelter : nuit + nu déclenche', () => {
  assert.strictEqual(shouldShelter({ night: true, lightLevel: null, naked: true }).shelter, true);
});

test('shouldShelter : jour + clair + équipé → non', () => {
  assert.strictEqual(shouldShelter({ night: false, lightLevel: 15, naked: false, lowHp: false, hostilesNear: false }).shelter, false);
});

test('shouldShelter : hostiles proches + nu (grotte) → déclenche même si light inconnu', () => {
  assert.strictEqual(shouldShelter({ night: false, lightLevel: null, naked: true, hostilesNear: true }).shelter, true);
});

// SOUS TERRE = jamais d'abri (Massii 16/07 : « du moment que les bots ressource sont sous terre
// pour miner, pas besoin de se cacher pour la nuit »). Piège vécu : sous terre il fait TOUJOURS
// sombre (lightLevel ≤7) et le mineur en chaîne armure est NU par définition → shouldShelter
// 'dark' le faisait s'enterrer 10-13 min en boucle DANS sa mine, où l'aube ne change rien.
test('shouldShelter : underground → jamais d\'abri, quel que soit le danger', () => {
  assert.deepStrictEqual(shouldShelter({ underground: true, night: true, naked: true }),
    { shelter: false, reason: 'underground' });
  assert.deepStrictEqual(shouldShelter({ underground: true, lightLevel: 0, lowHp: true }),
    { shelter: false, reason: 'underground' });
  assert.deepStrictEqual(shouldShelter({ underground: true, hostilesNear: true, naked: true }),
    { shelter: false, reason: 'underground' });
  assert.deepStrictEqual(shouldShelter({ underground: true, night: true, proactive: true }),
    { shelter: false, reason: 'underground' });
});

test('shouldShelter : en surface (underground false/absent) → comportements historiques inchangés', () => {
  assert.strictEqual(shouldShelter({ night: true, naked: true }).shelter, true);
  assert.strictEqual(shouldShelter({ underground: false, night: true, naked: true }).shelter, true);
  assert.strictEqual(shouldShelter({ lightLevel: 3, lowHp: true }).shelter, true);
  assert.strictEqual(shouldShelter({ night: false, naked: true }).shelter, false);
});

// ─── L'AUBE N'EST PAS LA FIN DES MONSTRES (live 19/10, spawn sous la canopée d'une vieille forêt) ──
// Mesuré en live : 14 des 17 morts des 10 dernières minutes sont « shot by Skeleton », avec toujours la
// même séquence : shelter dig_in → shelter dawn → shelter out → goal logs → reflex fight_ranged →
// reflex flee → take_cover placed:0 ok:false → mort. L'abri sortait dès que `isNight` devenait faux,
// sans regarder si les monstres de la nuit attendaient dehors. À l'ombre d'une canopée, zombies et
// squelettes NE BRÛLENT PAS au lever du jour : ils sont toujours là.
const {
  dawnExitDecision, DAWN_WAIT_MAX_MS, DAWN_WAIT_CHECK_MS, DAWN_WAIT_MIN_WORN,
} = require('./shelter');

test('dawnExitDecision : nu + hostiles présents + peu attendu → WAIT (rester dans l abri)', () => {
  assert.strictEqual(dawnExitDecision({ hostilesNear: 3, waitedMs: 0, worn: 0 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 1, waitedMs: 45000, worn: 1 }), 'wait');
});

test('dawnExitDecision : AUCUN hostile → GO (on sort tout de suite, comme avant)', () => {
  assert.strictEqual(dawnExitDecision({ hostilesNear: 0, waitedMs: 0, worn: 0 }), 'go');
  assert.strictEqual(dawnExitDecision({ hostilesNear: false, waitedMs: 0, worn: 0 }), 'go');
  assert.strictEqual(dawnExitDecision({ hostilesNear: undefined, waitedMs: 0, worn: 0 }), 'go');
  assert.strictEqual(dawnExitDecision({ hostilesNear: NaN, waitedMs: 0, worn: 0 }), 'go');
});

test('dawnExitDecision : ARMÉ (≥2 pièces) → GO même avec des hostiles dehors (un bot armé sort tout de suite)', () => {
  for (const worn of [2, 3, 4]) {
    assert.strictEqual(dawnExitDecision({ hostilesNear: 5, waitedMs: 0, worn }), 'go', `worn=${worn}`);
  }
});

test('dawnExitDecision : 1 pièce = encore nu (WAIT), 2 pièces = armé (GO) — le « nu » de caution/homes/spawn', () => {
  assert.strictEqual(DAWN_WAIT_MIN_WORN, 2);
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 0, worn: 1 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 0, worn: 2 }), 'go');
  // une seule définition du mot « nu » pour quatre gardes : si l une bouge, ce test le dit
  assert.strictEqual(DAWN_WAIT_MIN_WORN, require('../caution').CAUTION_MIN_WORN);
  assert.strictEqual(DAWN_WAIT_MIN_WORN, require('../homes').DEBT_MIN_WORN);
  assert.strictEqual(DAWN_WAIT_MIN_WORN, require('../unstuck').SPAWN_DANGER_MIN_WORN);
});

test('dawnExitDecision : borne DURE de 120 s — au-delà on sort quand même (vitesse : rien ne traîne)', () => {
  assert.strictEqual(DAWN_WAIT_MAX_MS, 120000);
  assert.strictEqual(dawnExitDecision({ hostilesNear: 4, waitedMs: 119999, worn: 0 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 4, waitedMs: 120000, worn: 0 }), 'go');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 4, waitedMs: 600000, worn: 0 }), 'go');
});

test('dawnExitDecision : worn INCONNU (inventaire illisible) = nu — « 0 = prudent » (on attend, borné)', () => {
  for (const worn of [undefined, null, NaN, -2, 'x']) {
    assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 0, worn }), 'wait', String(worn));
  }
});

test('dawnExitDecision : hostilesNear booléen accepté (true = au moins un)', () => {
  assert.strictEqual(dawnExitDecision({ hostilesNear: true, waitedMs: 0, worn: 0 }), 'wait');
});

test('dawnExitDecision : waitedMs absent/absurde = 0 ; borne et seuil injectables', () => {
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, worn: 0 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: NaN, worn: 0 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 30000, worn: 0, maxMs: 30000 }), 'go');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 29999, worn: 0, maxMs: 30000 }), 'wait');
  assert.strictEqual(dawnExitDecision({ hostilesNear: 2, waitedMs: 0, worn: 3, minWorn: 4 }), 'wait');
});

test('dawnExitDecision : entrée absurde → GO (jamais de throw, jamais de blocage dans le trou)', () => {
  assert.strictEqual(dawnExitDecision(), 'go');
  assert.strictEqual(dawnExitDecision(null), 'go');
  assert.strictEqual(dawnExitDecision({}), 'go');
  assert.strictEqual(dawnExitDecision('x'), 'go');
});

test('DAWN_WAIT_CHECK_MS : on re-vérifie toutes les 3 s, et la borne est un multiple entier du pas', () => {
  assert.strictEqual(DAWN_WAIT_CHECK_MS, 3000);
  assert.strictEqual(DAWN_WAIT_MAX_MS % DAWN_WAIT_CHECK_MS, 0);
});

// ─── ABRI QUITTÉ (discipline de nuit, 19/10 soir) ─────────────────────────────────────────────────
// L'attente de l'aube ne regardait que l'horloge : un bot DÉLOGÉ (fuite réflexe, combat, sauvetage,
// /home d'urgence) restait « à l'abri » jusqu'au matin… debout dehors, nu, à 100 blocs de son trou —
// et la discipline de nuit, qui attend la fin de l'abri en cours pour se ré-abriter, attendait avec lui.
const { shelterDisplaced, SHELTER_DISPLACED_BLOCKS } = require('./shelter');

test('shelterDisplaced : immobile, poussé contre la paroi, ou qui SAUTE dans son trou → toujours à l abri', () => {
  const a = { x: 10.5, y: 63, z: -4.5 };
  assert.strictEqual(shelterDisplaced(a, { x: 10.5, y: 63, z: -4.5 }), false);
  assert.strictEqual(shelterDisplaced(a, { x: 10.9, y: 63, z: -4.1 }), false, 'poussé par un zombie, reste dans la colonne');
  assert.strictEqual(shelterDisplaced(a, { x: 10.5, y: 64.25, z: -4.5 }), false, 'un saut (1,25) ne sort pas du trou');
});

test('shelterDisplaced : sorti de sa colonne (≥ 1,5 bloc) ou ressorti du trou (dy ≥ 1,5) → délogé', () => {
  const a = { x: 10.5, y: 63, z: -4.5 };
  assert.strictEqual(SHELTER_DISPLACED_BLOCKS, 1.5);
  assert.strictEqual(shelterDisplaced(a, { x: 12.1, y: 63, z: -4.5 }), true, 'un pas de côté hors du trou 1×1');
  assert.strictEqual(shelterDisplaced(a, { x: 10.5, y: 65, z: -4.5 }), true, 'remonté au niveau du sol');
  assert.strictEqual(shelterDisplaced(a, { x: 10.5, y: 60, z: -4.5 }), true, 'le fond a cédé (grotte dessous)');
  assert.strictEqual(shelterDisplaced(a, { x: 140, y: 70, z: 22 }), true, 'téléporté (/home safe d urgence)');
});

test('shelterDisplaced : coordonnées absentes ou absurdes → JAMAIS délogé (jamais sorti du trou sur une donnée manquante)', () => {
  assert.strictEqual(shelterDisplaced(null, { x: 0, y: 0, z: 0 }), false);
  assert.strictEqual(shelterDisplaced({ x: 0, y: 0, z: 0 }, null), false);
  assert.strictEqual(shelterDisplaced({}, { x: 99, y: 0, z: 0 }), false);
  assert.strictEqual(shelterDisplaced({ x: 0, y: 0, z: 0 }, { x: NaN, y: 0, z: 0 }), false);
  assert.strictEqual(shelterDisplaced(), false);
});

// ─── LA CELLULE FERMÉE : les blocs de toit/paroi (19/10 soir) ───────────────────────────────────
const { cellBlockItem, CELL_BLOCKS, SHELTER_PIT_DEPTH, SHELTER_MIN_DEPTH, createSpotMemory } = require('./shelter');

test('cellBlockItem : JAMAIS un bloc à gravité (sable/gravier retomberaient sur la tête du bot)', () => {
  for (const n of ['sand', 'red_sand', 'gravel', 'suspicious_sand']) assert.ok(!CELL_BLOCKS.includes(n), n);
  const inv = (items) => ({ inventory: { items: () => items } });
  assert.strictEqual(cellBlockItem(inv([{ name: 'sand', count: 9 }, { name: 'gravel', count: 9 }])), null);
});

test('cellBlockItem : la TERRE d abord (elle se reprend à la main à l aube), la pierre ensuite, les planches en dernier', () => {
  const inv = (items) => ({ inventory: { items: () => items } });
  assert.strictEqual(cellBlockItem(inv([{ name: 'cobblestone', count: 5 }, { name: 'dirt', count: 1 }])).name, 'dirt');
  assert.strictEqual(cellBlockItem(inv([{ name: 'oak_planks', count: 5 }, { name: 'cobblestone', count: 1 }])).name, 'cobblestone');
  assert.strictEqual(cellBlockItem(inv([{ name: 'oak_planks', count: 5 }])).name, 'oak_planks');
  assert.strictEqual(cellBlockItem(inv([{ name: 'dirt', count: 0 }])), null, 'une pile vide ne compte pas');
});

test('profondeur : 3 blocs (le bot ENTIER sous la surface, toit à fleur du sol) ; en dessous de 2, ce n est plus un abri', () => {
  assert.strictEqual(SHELTER_PIT_DEPTH, 3);
  assert.strictEqual(SHELTER_MIN_DEPTH, 2);
});

test('createSpotMemory : 2 échecs au même endroit (≤ 2 blocs) sont cumulés ; ailleurs, ou 10 min plus tard, on repart de zéro', () => {
  const m = createSpotMemory();
  const T = 1_700_000_000_000;
  assert.strictEqual(m.fails(10, 10, T), 0);
  m.fail(10, 10, T);
  m.fail(11, 9, T + 1000);
  assert.strictEqual(m.fails(10, 10, T + 2000), 2, 'à 1,4 bloc : le même endroit');
  assert.strictEqual(m.fails(20, 10, T + 2000), 0, 'à 10 blocs : un autre endroit');
  assert.strictEqual(m.fails(10, 10, T + 1000 + 10 * 60 * 1000 + 1), 0, 'oublié après 10 min');
  m.clear();
  assert.strictEqual(m.fails(10, 10, T + 3000), 0);
});

test('shouldShelter : en plein jour, nu à l ombre ou un hostile à 8 blocs → on travaille ; blessé ou acculé dans le noir → abri', () => {
  const day = { night: false, dusk: false, daylight: true, naked: true, lightLevel: 15 };
  assert.strictEqual(shouldShelter(day).shelter, false);
  assert.strictEqual(shouldShelter({ ...day, lightLevel: 0 }).shelter, false);
  assert.strictEqual(shouldShelter({ ...day, hostilesNear: true }).shelter, false);
  assert.strictEqual(shouldShelter({ ...day, lightLevel: 0, hostilesNear: true }).shelter, true);
  // carteD6/NethBot3 5,44 (20 PV, épée de pierre, un zombie, dans une galerie) : 24 s sous terre
  assert.strictEqual(shouldShelter({ ...day, lightLevel: 0, hostilesNear: true, armed: true }).shelter, false);
  assert.strictEqual(shouldShelter({ ...day, lightLevel: 0, hostilesNear: true, armed: true, lowHp: true }).shelter, true);
  assert.strictEqual(shouldShelter({ ...day, night: true, daylight: false, armed: true }).shelter, true);
  assert.strictEqual(shouldShelter({ ...day, lowHp: true, hostilesNear: true }).shelter, true);
  assert.strictEqual(shouldShelter({ ...day, night: true, daylight: false }).shelter, true);
});

test('shouldShelter : 4 pièces portées, un mob à 8 blocs dans le noir → il se bat (carteB1 NethBot3 29.37 : 17,8 PV, un zombie, un trou)', () => {
  const iron = { night: false, dusk: false, naked: false, lightLevel: 0, hostilesNear: true };
  assert.strictEqual(shouldShelter({ ...iron, daylight: true }).shelter, false);
  assert.strictEqual(shouldShelter({ ...iron, dusk: true }).shelter, false);
  assert.strictEqual(shouldShelter({ ...iron, night: true }).shelter, false);
  assert.strictEqual(shouldShelter({ ...iron, lowHp: true }).shelter, true);
  assert.strictEqual(shouldShelter({ ...iron, naked: true }).shelter, true);
});

// 23/12, carteB11/NethBot3 16,7 : abri creusé à côté du four d'un équipier. Un clic droit OUVRE un four au lieu d'y poser :
// 12 s de pose, et sa fenêtre restée ouverte trois minutes (poche figée, armure pas enfilée).
test('colmatage, toit et mur d urgence : jamais contre un four ou une table, un autre appui à côté', async () => {
  const { Vec3 } = require('vec3');
  const { sealSides, placeRoof } = require('./shelter');
  const { panicWall } = require('./panicWall');
  const world = (over) => {
    const cells = {};
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const nameAt = (p) => cells[key(p)] || over[key(p)] || (Math.floor(p.y) < 64 ? 'stone' : 'air');
    const refs = [];
    const inv = [{ name: 'dirt', count: 64 }];
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, heldItem: null, inventory: { items: () => inv }, equip: async (i) => { bot.heldItem = i; },
      blockAt: (p) => { const name = nameAt(p); return { name, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: name === 'air' ? 'empty' : 'block' }; },
      placeBlock: async (ref, f) => { refs.push(ref.name); if (/furnace|crafting_table/.test(ref.name)) throw new Error('fenêtre'); cells[key(ref.position.plus(f))] = 'dirt'; } };
    return { bot, refs, nameAt };
  };
  const feet = new Vec3(0, 64, 0);
  const s = world({ '2,64,0': 'furnace', '1,63,0': 'crafting_table', '1,65,1': 'stone' });
  await sealSides(s.bot, feet);
  assert.ok(!s.refs.some((r) => /furnace|crafting_table/.test(r)), s.refs.join());
  assert.strictEqual(s.nameAt(new Vec3(1, 65, 0)), 'dirt', 'l appui voisin a servi');
  const r = world({ '1,66,0': 'furnace', '1,65,0': 'furnace', '-1,65,0': 'stone' });
  assert.strictEqual((await placeRoof(r.bot, feet)).ok, true);
  assert.ok(!r.refs.includes('furnace'), r.refs.join());
  const p = world({ '1,63,0': 'furnace' });
  await panicWall(p.bot);
  assert.ok(p.refs.length && !p.refs.includes('furnace'), p.refs.join());
});
