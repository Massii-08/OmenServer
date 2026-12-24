'use strict';
// Creeper : partir tout de suite ou le frapper en sprint (creeperFight.js). 6 morts en 8 parties le 23/12.
const test = require('node:test');
const assert = require('node:assert');
const F = require('./creeperFight');

test('reachTo : de l œil à la boîte (3,3 blocs de centre à centre = 3 de portée), et plus loin si le creeper est en hauteur', () => {
  const me = { x: 0, y: 64, z: 0 };
  assert.ok(Math.abs(F.reachTo(me, { x: 3.3, y: 64, z: 0 }) - 3) < 1e-9);
  assert.ok(F.reachTo(me, { x: 3, y: 67, z: 0 }) > 3);
  assert.ok(F.reachTo(me, { x: 0.2, y: 64, z: 0 }) < 0.01, 'collé');
});

test('creeperMove : seul et armé → on lui fait face ; pas seul, sans arme ou blessé → on court', () => {
  const o = { dist: 5, seen: true, fusing: false, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true };
  assert.strictEqual(F.creeperMove(o), 'strike');
  assert.strictEqual(F.creeperMove({ ...o, alone: false }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, armed: false }), 'run');
  assert.deepStrictEqual([F.creeperMove({ ...o, hp: 13 }), F.creeperMove({ ...o, hp: 14 })], ['run', 'strike']);
  assert.ok(F.SAFE_GAP >= 12, 'parti d un trait, 12 blocs au moins');
});

test('creeperMove : jamais de blocs à poser à moins de 5 blocs (carteC11, pausep1 : morts au pied du muret)', () => {
  const coince = { dist: 3.7, seen: true, fusing: false, armed: false, alone: true, hp: 20, route: () => null, blocks: true };
  assert.strictEqual(F.creeperMove(coince), 'strike', 'coincé et près : le repousser, même à la pioche');
  assert.strictEqual(F.creeperMove({ ...coince, dist: 6 }), 'wall');
  assert.strictEqual(F.creeperMove({ ...coince, dist: 6, blocks: false }), 'strike');
  for (const dist of [1, 2, 3, 4, 4.9]) for (const armed of [true, false]) for (const route of [() => null, () => ({})]) assert.notStrictEqual(F.creeperMove({ ...coince, dist, armed, route }), 'wall');
});

test('creeperMove : mèche trop avancée → on court si on peut ; caché → on l attend l arme sortie ; dans l eau → le pathfinder', () => {
  const o = { dist: 4, seen: true, fusing: true, fuseMs: 1000, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true };
  assert.strictEqual(F.creeperMove(o), 'run');
  assert.strictEqual(F.creeperMove({ ...o, fuseMs: 200 }), 'strike');
  assert.strictEqual(F.creeperMove({ ...o, dist: 5, seen: false, fusing: false }), 'watch');
  assert.strictEqual(F.creeperMove({ ...o, seen: false, fusing: false, armed: false }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, seen: false, fusing: false, armed: false, route: () => null }), 'watch');
  assert.strictEqual(F.creeperMove({ ...o, wet: true, route: () => null }), 'away');
});

// carteC13/NethBot1, 5,52-5,62 : six secondes face à un creeper sur une autre hauteur, de 6,8 à 3,5 blocs, aucun coup.
test('creeperMove : hors d atteinte → jamais « strike » : on court ; coincé, deux blocs s il est à plus de 3, sinon on creuse à l opposé', () => {
  const o = { dist: 4, seen: true, fusing: false, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true, can: () => false };
  assert.strictEqual(F.creeperMove(o), 'run');
  assert.strictEqual(F.creeperMove({ ...o, route: () => null }), 'wall');
  assert.strictEqual(F.creeperMove({ ...o, route: () => null, blocks: false }), 'away');
  assert.strictEqual(F.creeperMove({ ...o, route: () => null, dist: 2.9 }), 'away');
  assert.strictEqual(F.creeperMove({ ...o, armed: false, route: () => null }), 'wall');
  assert.strictEqual(F.creeperMove({ ...o, can: () => true }), 'strike');
  assert.strictEqual(F.creeperMove({ ...o, dist: 5, seen: false, can: () => { throw new Error('caché : on ne le calcule pas'); } }), 'watch');
});

// 23/12, 28 parties : main rendue à moins de 7 blocs 159 fois ; dans les 10 s, 11 morts et 81 nouvelles fuites.
test('creeperMove : caché tout près, on s écarte d abord ; et une fuite qui n a pas fini s éloigne au lieu d attendre', () => {
  const o = { dist: 3.6, seen: false, fusing: false, armed: true, alone: true, hp: 20, route: () => ({}), blocks: true };
  assert.strictEqual(F.creeperMove(o), 'run', 'il sortirait du coin à deux blocs');
  assert.strictEqual(F.creeperMove({ ...o, route: () => null }), 'watch');
  assert.strictEqual(F.creeperMove({ ...o, dist: 5, leave: true }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, dist: 5, leave: true, route: () => null }), 'away', 'coincé : creuser à l opposé');
  assert.strictEqual(F.creeperMove({ ...o, seen: true, leave: true }), 'run');
  assert.strictEqual(F.creeperMove({ ...o, seen: true, leave: true, route: () => null }), 'strike', 'il revient et on est coincé : on se bat');
});

test('createVain : une seconde l arme chargée, à moins de 5 blocs, sans coup possible → on change de geste pendant 4 s', () => {
  const run = (n, every = {}) => { const v = F.createVain(); let gave = 0, t = 0; for (let i = 0; i < n; i++) { t += 50; if (v.tick({ now: t, gap: 3.5, ready: true, hit: false, ...(i % 15 === 14 ? every : {}) })) gave = gave || t; } return { v, gave, t }; };
  const { v, gave } = run(40);
  assert.strictEqual(gave, 1050);
  assert.deepStrictEqual([v.on(gave + 3900), v.on(gave + 4100)], [true, false]);
  assert.strictEqual(run(60, { hit: true }).gave, 0, 'les coups portent');
  assert.strictEqual(run(60, { ready: false }).gave, 0, 'la recharge n est pas une seconde perdue');
  assert.strictEqual(run(60, { gap: 6 }).gave, 0, 'il est encore loin : on l attend');
  assert.strictEqual(F.createVain().tick({ now: 1, gap: 6, ready: true, hit: false, idleMs: 3600 }), true, 'mais pas éternellement');
});
// Arène (24/12), marche de deux blocs, 6 essais sur 120 : attendu 3,5 s derrière son mur, puis deux critiques ; 0,2 à 0,9 s après le dernier,
// il lui tournait le dos pour creuser, à 5 PV de la fin (20 → 2,3 PV). Pareil dans carteE17/NethBot3 (20 → 5,7).
test('createVain : on y avait renoncé, et un coup porte → le combat reprend pour de bon', () => {
  const v = F.createVain();
  assert.strictEqual(v.tick({ now: 5000, gap: 6, ready: true, hit: false, idleMs: 3600 }), true);
  assert.strictEqual(v.tick({ now: 6000, gap: 3.2, ready: true, hit: true }), false);
  assert.strictEqual(v.on(6050), false);
  for (let t = 6050; t < 9000; t += 50) assert.strictEqual(v.tick({ now: t, gap: 6.5, ready: t > 7250, hit: false, idleMs: t - 6000 }), false, `à ${t} ms`);
});

test('strikeStep : il approche → charge à ≤ 4,8, coup à portée, puis à reculons le temps de recharger', () => {
  const at = (gap, o = {}) => F.strikeStep({ gap, reach: gap - 0.3, fusing: false, ready: true, room: true, ...o });
  assert.strictEqual(at(6), 'hold');
  assert.strictEqual(at(4.5), 'charge');
  assert.strictEqual(at(3.25), 'hit');
  assert.strictEqual(at(3.25, { ready: false }), 'back');
  assert.strictEqual(at(5, { ready: false }), 'hold');
  assert.strictEqual(at(6, { idleMs: 1200 }), 'charge', 'il reste planté : on y va');
  assert.strictEqual(at(3.25, { ready: false, room: false }), 'hold', 'dos au mur : on attend la recharge');
});

test('strikeStep : il gonfle → on recule au-delà de 7 blocs ; dos au mur, on le repousse tant que la mèche est jeune', () => {
  const at = (gap, o = {}) => F.strikeStep({ gap, reach: gap - 0.3, fusing: true, fuseMs: 200, ready: true, room: true, ...o });
  assert.strictEqual(at(3.2), 'hit', 'le coup le renvoie à 6 blocs : moins de souffle, ou mèche éteinte');
  assert.strictEqual(at(4.5), 'back');
  assert.strictEqual(at(4.5, { room: false }), 'charge');
  assert.strictEqual(at(4.5, { room: false, fuseMs: 1100 }), 'hold', 'trop tard : le plus loin possible');
});

test('drawFirst : surpris de près, on frappe avec ce qu on tient (changer d objet coûte 0,6 s)', () => {
  assert.strictEqual(F.drawFirst({ gap: 6, held: 'cobblestone', weapon: 'stone_sword', ready: true }), true);
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'cobblestone', weapon: 'stone_sword', ready: true }), false);
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'stone_pickaxe', weapon: 'stone_sword', ready: false }), true, 'elle vient de miner : rien à perdre');
  assert.strictEqual(F.drawFirst({ gap: 4, held: 'stone_sword', weapon: 'stone_sword', ready: false }), false);
  assert.strictEqual(F.drawFirst({ gap: 4, held: null, weapon: null, ready: true }), false);
});

// 24/12, 114 combats à l épée de pierre : quatre coups, tué 26 fois sans perdre un PV ; trois coups, pas tué 15 fois, dont la mort
// de carteC30/NethBot3 (1,73). Un creeper a 20 PV, l épée en ôte 5, la hache 9.
const arm = (o) => F.creeperWeapon({ names: ['stone_pickaxe', 'stone_sword', 'cobblestone', 'stone_axe'], held: 'stone_pickaxe', sinceMs: Infinity, gap: 8, ...o });
test('creeperWeapon : trois coups au lieu de quatre — la hache si elle sera prête à son arrivée, sinon l épée ouvre et la hache suit', () => {
  assert.strictEqual(arm(), 'stone_axe', 'à 8 blocs : 1,8 s devant nous');
  assert.strictEqual(arm({ gap: 5.5 }), 'stone_sword', 'il est là avant 1,25 s : 5 + 9 + 9 font aussi trois coups');
  for (const gap of [4, 5, 8]) assert.strictEqual(arm({ gap, held: 'stone_sword' }), 'stone_sword', 'déjà en main : elle ouvre, à ' + gap);
  assert.strictEqual(arm({ gap: 5, held: 'stone_sword', hp: 15, sinceMs: 300, hitMs: 300 }), 'stone_axe', 'il est renvoyé : deux coups de hache au lieu de trois');
  assert.strictEqual(arm({ gap: 5, held: 'stone_axe', hp: 11, sinceMs: 300, hitMs: 300 }), 'stone_axe');
});
test('creeperWeapon : jamais d échange qui ne gagne pas un coup', () => {
  for (const gap of [3, 5, 8]) for (const hp of [1, 5]) assert.strictEqual(arm({ gap, hp, held: 'stone_sword' }), 'stone_sword', `${hp} PV à ${gap} blocs : un coup d épée suffit`);
  assert.strictEqual(arm({ gap: 5, held: 'stone_axe', hp: 2, sinceMs: 300, hitMs: 300 }), 'stone_axe', 'elle sera prête avant qu il revienne');
  assert.strictEqual(arm({ held: 'stone_sword', switched: true }), 'stone_sword', 'un seul échange entre deux coups : deux creepers côte à côte');
  assert.strictEqual(arm({ held: 'cobblestone', switched: true }), 'stone_axe', 'la main a été reprise par autre chose : on ressort l arme');
});
// Arène : dans un escalier, la roche derrière lui, il ne recule pas ; un coup toutes les 0,65 s, et la mèche dure 1,5 s.
test('creeperWeapon : le coup ne l a pas renvoyé → c est la cadence qui compte', () => {
  const stuck = (o) => arm({ gap: 3.2, flung: false, sinceMs: 300, hitMs: 300, ...o });
  assert.strictEqual(stuck({ held: 'stone_sword', hp: 15 }), 'stone_sword', '5 + 5 + 5 en 1,6 s, 9 + 9 en 2,5 s');
  assert.strictEqual(stuck({ held: 'stone_axe', hp: 11 }), 'stone_axe', '9 puis l épée');
  assert.strictEqual(stuck({ held: 'stone_axe', hp: 2 }), 'stone_sword', 'le dernier coup : la première prête');
  assert.strictEqual(arm({ flung: false }), 'stone_sword', 'la roche derrière lui, vue avant le premier coup : pas de hache à 1,25 s le coup');
});
// Arène (24/12) : un zombie collé dans le dos, la hache sortie pour le creeper ; 1,25 s sans un coup, 13,6 PV perdus au lieu de 5.
test('creeperWeapon : un autre monstre au contact → l épée, qui sert contre les deux', () => {
  assert.strictEqual(arm({ crowd: true }), 'stone_sword');
  assert.strictEqual(arm({ crowd: true, held: 'stone_sword', gap: 5, hp: 15, sinceMs: 300, hitMs: 300 }), 'stone_sword');
  assert.strictEqual(F.creeperWeapon({ names: ['stone_axe'], held: null, crowd: true }), 'stone_axe', 'pas d épée');
});
// Le coup critique (crit.js) : ×1,5 en retombant d'un saut. 9 puis 13,5 : deux coups de hache.
test('creeperWeapon : la place de sauter → deux coups de hache ; prête une demi-seconde après son arrivée au plus', () => {
  const hop = (o) => arm({ crit: true, ...o });
  for (const held of ['stone_pickaxe', 'stone_sword']) for (const gap of [5.5, 8]) assert.strictEqual(hop({ held, gap }), 'stone_axe', `${held}, à ${gap} blocs : 2 coups au lieu de 3`);
  for (const gap of [3.2, 4, 5]) assert.strictEqual(hop({ gap }), 'stone_sword', 'à ' + gap + ' : la mèche brûlerait plus d une demi-seconde devant une hache vide');
  assert.strictEqual(hop({ gap: 5, held: 'stone_sword', hp: 15, sinceMs: 300, hitMs: 300 }), 'stone_axe', 'encore deux coups dans les deux cas : 9 + 6 n a pas besoin du critique');
  assert.strictEqual(hop({ gap: 6, held: 'stone_sword', hp: 7 }), 'stone_axe', 'un coup simple de hache, plutôt qu un critique d épée à réussir');
  assert.strictEqual(hop({ gap: 6, held: 'stone_sword', hp: 5 }), 'stone_sword', 'un coup d épée suffit');
  assert.strictEqual(hop({ names: ['diamond_sword', 'stone_axe'], held: 'diamond_sword' }), 'diamond_sword', '7 puis 13,5 : deux coups aussi');
});
test('creeperWeapon : bloqué contre la roche, avec la place de sauter → l épée, chaque coup critique ; la hache si elle est déjà prête', () => {
  const stuck = (o) => arm({ gap: 3.2, flung: false, crit: true, ...o });
  assert.strictEqual(stuck({ held: 'stone_sword' }), 'stone_sword', '5 + 7,5 + 7,5 en 1,25 s');
  assert.strictEqual(stuck({ held: 'stone_pickaxe', sinceMs: 0 }), 'stone_sword');
  assert.strictEqual(stuck({ held: 'stone_axe' }), 'stone_axe', '9 + 13,5 en 1,25 s');
  assert.strictEqual(stuck({ held: 'stone_axe', hp: 11, sinceMs: 300, hitMs: 300 }), 'stone_axe', 'le critique le tue');
});
test('hopNow : sauter seulement si le critique tue et que le coup simple ne tue pas ; mèche allumée, jamais à la place d un coup prêt', () => {
  const hop = (o) => F.hopNow({ hp: 11, blow: 9, hit: false, fusing: false, flung: true, ...o });
  assert.strictEqual(hop(), true);
  assert.strictEqual(hop({ hit: true }), true, 'à portée, mèche éteinte : 0,35 s de plus, et il est mort');
  assert.strictEqual(hop({ hit: true, fusing: true }), false, 'ce coup part maintenant');
  assert.strictEqual(hop({ fusing: true }), true, 'l arme se recharge de toute façon');
  for (const hp of [20, 9, 2]) assert.strictEqual(hop({ hp }), false, hp > 9 ? 'le coup en sprint le renvoie plus loin' : 'un coup simple suffit');
  // Arène (24/12, pien0) : devant un creeper qui descend l'escalier, on attendait le critique l'épée prête ; premier coup à 2,8 blocs, mèche allumée, soufflé.
  assert.strictEqual(hop({ hp: 20, flung: false }), true, 'il ne recule pas : le saut tient dans la recharge');
  assert.strictEqual(hop({ hp: 20, flung: false, ready: true }), false, 'arme prête : le coup le plus tôt possible');
  assert.strictEqual(hop({ hp: 11, flung: false, ready: true, hit: true }), false);
});
test('spareBlow : un coup au zombie tant que le creeper n est pas à portée ; à la hache, seulement si elle est rechargée à mi-mèche', () => {
  const at = (gap, held) => F.spareBlow({ gap, held });
  assert.deepStrictEqual([at(3.4, 'stone_sword'), at(3.7, 'stone_sword'), at(6, 'stone_sword')], [false, true, true]);
  assert.deepStrictEqual([at(4, 'stone_axe'), at(5, 'stone_axe')], [false, true]);
});
test('flings : libre derrière lui, le coup le renvoie ; une marche ou un mur dans le dos, il reste là', () => {
  const at = (solid) => F.flings({ self: { x: 0.5, y: 64, z: 0.5 }, foe: { x: 3.7, y: 65, z: 0.5 }, blockAt: (x, y, z) => ({ boundingBox: solid(x, y, z) ? 'block' : 'empty' }) });
  assert.strictEqual(at((x, y) => y < 65), true);
  assert.strictEqual(at((x, y) => y < 64), true, 'un vide derrière : plus loin encore');
  assert.strictEqual(at((x, y) => y < 62 + x), false, 'il descend un escalier vers nous');
  assert.strictEqual(at((x) => x >= 5), false, 'un mur');
  assert.strictEqual(at((x) => x >= 6), true);
  assert.strictEqual(F.flings({ self: { x: 0, y: 64, z: 0 }, foe: { x: 0, y: 66, z: 0 }, blockAt: () => null }), true);
});
test('creeperWeapon : autres paliers, une seule arme, aucune', () => {
  const only = (...names) => (o) => F.creeperWeapon({ names, held: null, sinceMs: Infinity, gap: 8, ...o });
  assert.strictEqual(only('stone_sword', 'wooden_axe')(), 'wooden_axe', '7 + 7 + 7');
  assert.strictEqual(only('diamond_sword', 'stone_axe')({ held: 'diamond_sword' }), 'diamond_sword', 'trois coups des deux côtés : la plus rapide');
  assert.strictEqual(only('iron_sword', 'stone_axe')({ held: 'iron_sword', gap: 4 }), 'iron_sword');
  assert.strictEqual(only('iron_sword', 'stone_axe')({ held: 'iron_sword' }), 'stone_axe', 'le temps de la sortir : 9 + 6 + 6, tué 1,25 s après le premier coup même s il ne recule pas');
  assert.strictEqual(only('stone_axe', 'iron_axe')(), 'iron_axe', 'autant de dégâts, plus vite prête');
  assert.strictEqual(only('wooden_sword', 'stone_sword')(), 'stone_sword');
  assert.strictEqual(only('stone_axe')({ gap: 4 }), 'stone_axe');
  assert.strictEqual(only('stone_pickaxe', 'cobblestone')(), null, 'une pioche n est pas une arme : creeperTool');
  assert.ok(F.blowOf('stone_shovel') > F.blowOf('stone_pickaxe') && F.blowOf('cobblestone') === 1);
});

// carteB12/NethBot3, 9,10-9,38 : cinq murs de suite à 2,2-3,9 blocs, comptés bons, mort derrière le dernier.
test('exposed / wallHolds : un mur ne vaut que si pieds ET tête sont masqués, et le creeper à plus de 3 blocs', () => {
  const self = { x: 0.5, y: 64, z: 0.5 }; const foe = { x: 4.5, y: 64, z: 0.5 };
  const world = (cells) => (a, b) => { for (let i = 1; i < 80; i++) { const t = i / 80; const k = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t].map(Math.floor).join(','); if (cells.includes(k)) return false; } return true; };
  const open = (cells) => F.exposed({ self, foe, clear: world(cells) });
  assert.strictEqual(open([]), true);
  assert.strictEqual(open(['1,65,0']), true, 'la tête masquée, les pieds à découvert');
  assert.strictEqual(open(['1,64,0']), true, 'les pieds masqués, il voit la tête');
  assert.strictEqual(open(['1,64,0', '1,65,0']), false);
  assert.strictEqual(F.exposed({ self, foe: { x: 3.5, y: 64, z: 3.2 }, clear: world(['1,64,0', '1,65,0']) }), true, 'il est passé sur le côté');
  assert.strictEqual(F.wallHolds({ dist: 3.9, open: false }), true);
  assert.strictEqual(F.wallHolds({ dist: 2.6, open: false }), false);
  assert.strictEqual(F.wallHolds({ dist: 5, open: true }), false);
});

// wallPlan : 51 murs mesurés, 35 ratés — `coverPlan` n'essayait que l'axe dominant (carteE30/NethBot2, 3,97 : mort derrière).
const { hasLineOfSight } = require('./threatgate');
/** Monde de roche, ouvert où `open(x, y, z)` ; sol plein sous y = 64. */
const cave = (open) => (x, y, z) => (y >= 64 && open(x, y, z) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' });
const plan = (blockAt, self, foe) => F.wallPlan({ blockAt, self, foe, los: hasLineOfSight });
/** La ligne est-elle fermée une fois les cases de `cells` posées ? */
const closed = (blockAt, self, foe, cells) => {
  const put = new Set(cells.map((c) => [c.x, c.y, c.z].join()));
  return !F.exposed({ self, foe, clear: (a, b) => hasLineOfSight(a, b, (q) => (put.has([q.x, q.y, q.z].join()) ? { boundingBox: 'block' } : blockAt(q.x, q.y, q.z))) });
};
const xz = (cells) => [...new Set(cells.map((c) => c.x + ',' + c.z))];

test('wallPlan : galerie droite d un bloc de large → les deux cases devant, comme aujourd hui', () => {
  const g = cave((x, y, z) => z === 0 && y <= 65);
  assert.deepStrictEqual(plan(g, { x: 0.5, y: 64, z: 0.5 }, { x: 4.5, y: 64, z: 0.5 }), [{ x: 1, y: 64, z: 0 }, { x: 1, y: 65, z: 0 }]);
});

test('wallPlan : au coude, creeper en biais et axe dominant déjà plein → l autre colonne, et la ligne est fermée', () => {
  const g = cave((x, y, z) => y <= 65 && ((x === 0 && z >= 0 && z <= 4) || (z >= 1 && z <= 4 && x >= 0 && x <= 5)));
  const self = { x: 0.5, y: 64, z: 0.7 }, foe = { x: 3.5, y: 64, z: 3.4 };
  assert.strictEqual(closed(g, self, foe, []), false, 'il nous voit');
  const cells = plan(g, self, foe);
  assert.deepStrictEqual(xz(cells), ['0,1']);
  assert.ok(closed(g, self, foe, cells));
});

test('wallPlan : en terrain ouvert, creeper en diagonale exacte → deux colonnes (quatre blocs), ligne fermée', () => {
  const g = cave(() => true);
  const self = { x: 0.5, y: 64, z: 0.5 }, foe = { x: 3.5, y: 64, z: 3.5 };
  const cells = plan(g, self, foe);
  assert.strictEqual(cells.length, 4);
  assert.deepStrictEqual(xz(cells), ['1,0', '0,1']);
  // (au coin exact le rayon échantillonné se faufile entre deux blocs qui se touchent : on juge un cheveu à côté)
  assert.ok(closed(g, self, { x: 3.5, y: 64, z: 3.2 }, cells));
});

test('wallPlan : du vide d un côté → la colonne qui tient passe devant celle qui ne peut pas', () => {
  // Creeper en diagonale, mais à l'ouest comme à l'est seule la colonne z a de quoi s'accrocher.
  const floor = (x, y, z) => y === 63 && x <= 0;
  const g = (x, y, z) => (floor(x, y, z) ? { boundingBox: 'block' } : { boundingBox: 'empty' });
  const self = { x: 0.5, y: 64, z: 0.5 }, foe = { x: 4.5, y: 64, z: 3.5 };
  const holds = plan(g, self, foe);
  assert.ok(xz(holds).includes('0,1'), JSON.stringify(holds));
});

test('wallPlan : au pied d une marche la colonne monte d une case ; rien ne ferme → le plan d aujourd hui', () => {
  const stair = cave((x, y, z) => z === 0 && x <= 0 && y >= 64 - x && y <= 66 - x);
  assert.deepStrictEqual(plan(stair, { x: 0.5, y: 64, z: 0.5 }, { x: -3.5, y: 68, z: 0.5 }), [{ x: -1, y: 65, z: 0 }, { x: -1, y: 66, z: 0 }]);
  // Il nous surplombe : aucun mur de deux blocs ne coupe la ligne.
  assert.deepStrictEqual(plan(cave(() => true), { x: 0.5, y: 64, z: 0.5 }, { x: 3.5, y: 72, z: 0.5 }), [{ x: 1, y: 64, z: 0 }, { x: 1, y: 65, z: 0 }]);
  assert.strictEqual(plan(cave(() => true), { x: 0.5, y: 64, z: 0.5 }, { x: 0.5, y: 68, z: 0.5 }), null);
});

// carteE3/NethBot3 7,3 : dans un escalier, « pieds et tête » tombe sur la marche (déjà pleine) et laisse le haut ouvert.
test('wallCells : au pied d une marche, le mur commence une case plus haut ; en plaine il ne change pas', () => {
  const plan = [{ x: 1, y: 64, z: 0 }, { x: 1, y: 65, z: 0 }];
  const world = (full) => (x, y, z) => ({ name: 'x', boundingBox: full.includes([x, y, z].join()) ? 'block' : 'empty' });
  assert.deepStrictEqual(F.wallCells({ blockAt: world([]), plan }), plan);
  assert.deepStrictEqual(F.wallCells({ blockAt: world(['1,64,0']), plan }), [{ x: 1, y: 65, z: 0 }, { x: 1, y: 66, z: 0 }]);
  assert.strictEqual(F.wallCells({ blockAt: world([]), plan: null }), null);
});

// 24/12, sonde sur le vrai serveur, bot nu : sans bouclier, mort à 2,5 blocs et 15,5 PV perdus à 4 ; levé face à lui 295 ms avant
// le souffle, 0 PV perdu, même à 1,2 bloc ; levé 212 ms avant, mort.
test('braceNow : il gonfle et la course ne nous en sort pas → bouclier à mi-mèche ; un coup prêt passe d abord, mais jamais trop tard', () => {
  const o = { shield: true, fusing: true, fuseMs: 550, dist: 3 };
  assert.strictEqual(F.braceNow(o), true, 'aucune issue');
  assert.strictEqual(F.braceNow({ ...o, shield: false }), false);
  assert.strictEqual(F.braceNow({ ...o, fusing: false }), false);
  assert.strictEqual(F.braceNow({ ...o, dist: 6.8 }), false, 'hors du souffle');
  assert.strictEqual(F.braceNow({ ...o, fuseMs: 200 }), false, 'encore le temps d un autre geste');
  assert.strictEqual(F.braceNow({ ...o, hit: true }), false, 'le coup d abord');
  assert.strictEqual(F.braceNow({ ...o, hit: true, fuseMs: 850 }), true, 'plus le temps : le bouclier ne couvre que 0,25 s après la levée');
  assert.strictEqual(F.braceNow({ ...o, clear: () => 700 }), false, 'la course nous en sort à temps');
  assert.strictEqual(F.braceNow({ ...o, clear: () => 1100 }), true, 'elle ne nous en sort pas');
});

// 24/12, arène, zombie dans le dos : « vain » au bout de 3,5 s alors qu il arrivait (8 blocs, puis 4), et 4 s sans un coup : mort.
test('createVain : tant qu il vient, l attendre n est pas vain ; planté là-bas depuis 3,5 s, si', () => {
  const v = F.createVain(); let gap = 12;
  for (let t = 0; t <= 4000; t += 50, gap -= 0.13) assert.strictEqual(v.tick({ now: t, gap: Math.max(gap, 4.9), ready: true, hit: false, idleMs: t }), false, `à ${t} ms, ${gap.toFixed(1)} blocs`);
  const w = F.createVain(); let at = null;
  for (let t = 0; t <= 4000 && at == null; t += 50) if (w.tick({ now: t, gap: 7, ready: true, hit: false, idleMs: t })) at = t;
  assert.strictEqual(at, 3500);
});

test('isDead : le corps d un creeper tué reste une seconde ; PV inconnus → vivant', () => {
  const m = []; m[9] = 0;
  assert.strictEqual(F.isDead({ metadata: m }), true);
  assert.strictEqual(F.isDead({ metadata: [] }), false);
  assert.strictEqual(F.isDead(null), false);
});

test('crowds : un tireur ou un autre creeper compte à 10 blocs, un zombie seulement à 6 (il est plus lent)', () => {
  const at = (name, dist, ranged = false) => F.crowds({ name, ranged, dist });
  assert.deepStrictEqual([at('zombie', 8), at('zombie', 5.5)], [false, true]);
  assert.deepStrictEqual([at('skeleton', 9, true), at('creeper', 9), at('skeleton', 11, true)], [true, true, false]);
});

// dixp1/NethBot2, 3,85-5,55 : 22 murs contre le même creeper, 100 s perdues, le fer à 9 blocs.
test('createFoeMemo : un seul mur par creeper et par minute ; deux fuites en une minute → il nous harcèle ; caché → connu 30 s', () => {
  const m = F.createFoeMemo();
  assert.deepStrictEqual([m.walled(7, 0), m.chased(7, 0), m.known(7, 0)], [false, false, false]);
  m.noteWall(7, 1000); m.noteHidden(7, 1000);
  assert.deepStrictEqual([m.walled(7, 40000), m.walled(8, 40000), m.walled(7, 62000)], [true, false, false]);
  assert.deepStrictEqual([m.known(7, 30000), m.known(7, 32000)], [true, false]);
  m.noteRun(7, 0); assert.strictEqual(m.chased(7, 5000), false);
  m.noteRun(7, 8000); assert.deepStrictEqual([m.chased(7, 9000), m.chased(7, 61000), m.chased(8, 9000)], [true, false, false]);
  for (let id = 100; id < 200; id++) m.noteRun(id, 9000);
  assert.strictEqual(m.chased(7, 9000), false, 'mémoire bornée');
});
