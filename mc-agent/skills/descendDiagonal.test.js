'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { descendDiagonal } = require('./descendDiagonal');

// --- Fake bot minimal pour tester la géométrie + anti-lave (sans vrai mineflayer).
// On simule une colonne d'air avec un sol stone + un "champ" de blocs nommés à des positions clés.
const SOUTH = Math.PI, EAST = -Math.PI / 2;                    // yaw 0 = nord (heading.js)
function pos(x, y, z) { return { x, y, z, offset(dx, dy, dz) { return pos(x + dx, y + dy, z + dz); } }; }

function makeBot({ startY = 10, world = {}, yaw = 0 } = {}) {
  const calls = { dig: [], equip: [], setControlState: [], lookAt: [], goto: [] };
  const bot = {
    entity: { position: pos(0, startY, 0), yaw },
    registry: { blocksByName: {
      stone: { id: 1 }, deepslate: { id: 2 }, dirt: { id: 3 },
      lava: { id: 10 }, flowing_lava: { id: 11 },
      air: { id: 0 }, cave_air: { id: 0 },
    } },
    inventory: { items: () => [
      { name: 'stone_pickaxe', count: 1, type: 'pickaxe' },
      { name: 'cobblestone', count: 32, type: 'block' },
    ] },
    blockAt(p) {
      const key = `${p.x},${p.y},${p.z}`;
      if (world[key]) return { name: world[key], position: p, boundingBox: world[key] === 'air' ? 'empty' : 'block' };
      // par défaut : stone partout sauf la colonne du bot (air aux pieds + tête)
      const bp = bot.entity.position;
      if (p.x === Math.floor(bp.x) && p.z === Math.floor(bp.z) && (p.y === Math.floor(bp.y) || p.y === Math.floor(bp.y) + 1)) {
        return { name: 'air', position: p, boundingBox: 'empty' };
      }
      return { name: 'stone', position: p, boundingBox: 'block' };
    },
    async dig(block) {
      calls.dig.push(block.position);
      // simule : le bloc miné devient air dans le monde
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      world[key] = 'air';
    },
    async equip(item, slot) { calls.equip.push({ name: item.name, slot }); },
    async placeBlock(ref, face) {
      calls.placeBlock = calls.placeBlock || [];
      calls.placeBlock.push({ ref: ref.position, face });
      const key = `${ref.position.x + face.x},${ref.position.y + face.y},${ref.position.z + face.z}`;
      world[key] = 'cobblestone';
    },
    setControlState(c, v) { calls.setControlState.push([c, v]); },
    async lookAt(p) { calls.lookAt.push(p); },
    async waitForTicks(n) { /* no-op */ },
    // Pathfinder mocké : déplace réellement la position du bot vers la cible du goal.
    // Le vrai mineflayer-pathfinder lit/écrit en continu bot.entity.position ; pour les tests
    // on simule juste l'effet net (téléport synchrone à la cible).
    pathfinder: {
      async goto(goal) {
        const tx = (goal && (goal.x !== undefined ? goal.x : (goal.target && goal.target.x)));
        const ty = (goal && (goal.y !== undefined ? goal.y : (goal.target && goal.target.y)));
        const tz = (goal && (goal.z !== undefined ? goal.z : (goal.target && goal.target.z)));
        if (typeof tx === 'number' && typeof ty === 'number' && typeof tz === 'number') {
          calls.goto.push({ x: tx, y: ty, z: tz });
          bot.entity.position = pos(tx, ty, tz);
        }
      },
    },
  };
  return { bot, calls, world };
}

test('descendDiagonal : descend OK 5 paliers de stone, reachedY décroît', async () => {
  const { bot } = makeBot({ startY: 10 });
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20 });
  assert.strictEqual(r.ok, true);
  assert.ok(r.reachedY <= 5, `reachedY=${r.reachedY} should be <= 5`);
});

test('descendDiagonal : onSurvivalTick appelé pendant la descente (survie continue) — bug review #7', async () => {
  // La descente Y64→-58 dure plusieurs minutes ; sans hook, AUCUNE survie ne tourne (réflexes seuls).
  const { bot } = makeBot({ startY: 20 });
  const ticks = [];
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 40, onSurvivalTick: (s) => { ticks.push(s); }, survivalEvery: 4 });
  assert.strictEqual(r.ok, true);
  assert.ok(ticks.length >= 1, `onSurvivalTick appelé au moins 1× pendant la descente (ticks=${JSON.stringify(ticks)})`);
  assert.strictEqual(ticks[0], 0, 'survie dès le 1er palier');
  assert.ok(ticks.every((s) => s % 4 === 0), 'cadence survivalEvery respectée');
});

test('descendDiagonal : token.cancelled stoppe net', async () => {
  const { bot } = makeBot({ startY: 10 });
  const r = await descendDiagonal(bot, { targetY: -10, maxDepth: 100 }, { cancelled: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.cancelled, true);
});

test('descendDiagonal : lave devant -> stop reason=lava_ahead', async () => {
  // place de la lave dans le sens d'avancement (cap est = x+1) à proximité.
  const world = { '1,10,0': 'lava' };
  const { bot } = makeBot({ startY: 10, world, yaw: -Math.PI / 2 });
  const r = await descendDiagonal(bot, { targetY: -10, maxDepth: 50 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'lava_ahead');
});

test('descendDiagonal : air à Y<=-50 -> stop reason=air_at_y_-50 (grotte/lave possible)', async () => {
  // bot à Y=-49, on lui demande de descendre. La case devant à Y=-50 doit être de l'air.
  const world = { '1,-50,0': 'air' };
  const { bot } = makeBot({ startY: -49, world, yaw: -Math.PI / 2 });
  const r = await descendDiagonal(bot, { targetY: -54, maxDepth: 20 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'air_at_y_-50');
});

test('descendDiagonal : équipe la pioche pierre (bestToolFor)', async () => {
  const { bot, calls } = makeBot({ startY: 10 });
  await descendDiagonal(bot, { targetY: 5, maxDepth: 20 });
  assert.ok(calls.equip.length > 0, 'should equip a tool');
  assert.ok(calls.equip.some((e) => e.name === 'stone_pickaxe'), 'should equip stone_pickaxe');
});

test('descendDiagonal : maxDepth atteint -> stop avec reachedY', async () => {
  const { bot } = makeBot({ startY: 64 });
  const r = await descendDiagonal(bot, { targetY: -100, maxDepth: 3 });
  // 3 paliers : on a descendu 3 blocs au max
  assert.ok(r.reachedY >= 61, `reachedY=${r.reachedY} should be >= 61 (only 3 steps)`);
  assert.strictEqual(r.reason, 'max_depth');
});

test('descendDiagonal : cardinaux — yaw arrondi à un axe (E/W/N/S)', async () => {
  // yaw ≈ -π/2 (est = +x). Vérifier qu'on creuse bien à x+1 et pas en diagonale xz.
  const { bot, calls } = makeBot({ startY: 10, yaw: -Math.PI / 2 });
  await descendDiagonal(bot, { targetY: 8, maxDepth: 5 });
  // Premiers digs : devraient être à x=1 (ou plus loin), z=0
  const firstDig = calls.dig[0];
  assert.strictEqual(firstDig.x, 1, 'first dig should be at x=1 (east)');
  assert.strictEqual(firstDig.z, 0, 'first dig should be at z=0');
});

test('descendDiagonal : déjà à Y target -> ok immédiat sans miner', async () => {
  const { bot, calls } = makeBot({ startY: -54 });
  const r = await descendDiagonal(bot, { targetY: -54, maxDepth: 50 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(calls.dig.length, 0);
});

test('descendDiagonal : pathfinder.goto appelé après chaque palier (déplacement réel)', async () => {
  // Vérifie que la nouvelle implémentation utilise pathfinder pour AVANCER (vs mutation position).
  const { bot, calls } = makeBot({ startY: 10, yaw: -Math.PI / 2 });
  await descendDiagonal(bot, { targetY: 7, maxDepth: 10 });
  assert.ok(calls.goto.length >= 1, `pathfinder.goto should be called at least once (got ${calls.goto.length})`);
  // chaque goto avance la position du bot d'une marche diagonale (cap +x, -y) → x croît, y décroît.
  if (calls.goto.length >= 2) {
    assert.ok(calls.goto[1].x > calls.goto[0].x || calls.goto[1].y < calls.goto[0].y,
      'consecutive goto targets should progress diagonally');
  }
});

// --- Phase 3 : anti-chute (pont au-dessus des grottes) -------------------------------------------

test('descendDiagonal : petit gap SURVIVABLE -> SAUTE (pas de pont, affinage joueur réel)', async () => {
  // gap de 2 d'air sous la marche, sol dur juste dessous : chute ~3 blocs = 0 dégât → on saute
  const world = { '0,8,1': 'air', '0,7,1': 'air' };
  const { bot, calls } = makeBot({ startY: 10, world, yaw: SOUTH });
  bot.health = 20;
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20 });
  assert.strictEqual((calls.placeBlock || []).length, 0, 'aucun pont : la chute est un raccourci');
  assert.strictEqual(r.ok, true);
});

test('descendDiagonal : gouffre PROFOND (>1/2 PV) -> PONT pose (placeBlock) puis continue', async () => {
  // colonne d'air y=8..-9 sous la marche : chute ~18 blocs (~15 HP) > 10 (moitié de 20) → pont
  const world = {};
  for (let y = 8; y >= -9; y--) world[`0,${y},1`] = 'air';
  const { bot, calls } = makeBot({ startY: 10, world, yaw: SOUTH });
  bot.health = 20;
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20 });
  assert.ok((calls.placeBlock || []).length >= 1, 'un pont a été posé');
  assert.strictEqual(r.ok, true, 'la descente continue après le pont');
});

test('descendDiagonal : gouffre profond SANS placeBlock -> drop_ahead (pas de chute mortelle)', async () => {
  const world = {};
  for (let y = 8; y >= -9; y--) world[`0,${y},1`] = 'air';
  const { bot } = makeBot({ startY: 10, world, yaw: SOUTH });
  bot.health = 20;
  delete bot.placeBlock;
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'drop_ahead');
});

test('descendDiagonal : EAU devant -> stop reason=water_ahead (anti-noyade descente, BUG live 16/06)', async () => {
  // Les probes ne sondaient QUE la lave → l'eau d'une poche d'aquifère localisée passait → le bot
  // creusait/avançait dedans → noyade → warp surface → re-descente en boucle (vécu ResBot1 16/06).
  const world = { '1,10,0': 'water' };
  const { bot } = makeBot({ startY: 10, world, yaw: -Math.PI / 2 });   // cap est = x+1
  const r = await descendDiagonal(bot, { targetY: -10, maxDepth: 50 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'water_ahead');
});

test('descendDiagonal : chute finissant dans l\'EAU sans pont -> water_ahead (JAMAIS sauter dans une nappe)', async () => {
  // safeToDrop traite l'eau comme un atterrissage SÛR (anti dégâts de chute) — correct pour la
  // motricité naturelle, MAIS une nappe profonde NOIE en descente minière. On ponte ; sans pont
  // possible → water_ahead (l'appelant tourne), jamais le saut noyade.
  const world = { '0,8,1': 'air', '0,7,1': 'air', '0,6,1': 'air', '0,5,1': 'water' };
  const { bot } = makeBot({ startY: 10, world, yaw: SOUTH });
  bot.health = 20;
  delete bot.placeBlock;
  const r = await descendDiagonal(bot, { targetY: 0, maxDepth: 20 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'water_ahead');
});

test('descendDiagonal : stopWhen vrai → arrêt net avec stopped:true (escalier « jusqu\'à N cobble », 21/10)', async () => {
  const { bot, calls } = makeBot({ startY: 64 });
  let checks = 0;
  const r = await descendDiagonal(bot, { targetY: 20, maxDepth: 40, stopWhen: () => (++checks) > 3 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.stopped, true);
  assert.ok(calls.dig.length > 0 && calls.dig.length <= 9, `3 paliers creusés au plus (digs=${calls.dig.length})`);
  assert.ok(r.reachedY > 58, `reachedY=${r.reachedY}`);
});

test('descendDiagonal : stopWhen qui lève = ignoré (best-effort, la descente continue)', async () => {
  const { bot } = makeBot({ startY: 10 });
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, stopWhen: () => { throw new Error('x'); } });
  assert.strictEqual(r.ok, true);
  assert.ok(!r.stopped);
});

// SURPLACE (21/10, NethBot3) : `max_depth` ×19 en 10-20 s chacun = 200 paliers à vide. Ici le goto
// échoue toujours (marche inaccessible) et rien n'est creusable (canSeeBlock faux) : avant, la boucle
// allait jusqu'à maxDepth ; désormais `no_progress` au 8e palier sans gain de profondeur.
test('descendDiagonal : coincé sur place (goto KO, rien de visible) → no_progress, pas max_depth', async () => {
  const { bot } = makeBot({ startY: 64 });
  bot.canSeeBlock = () => false;
  let gotos = 0;
  bot.pathfinder.goto = async () => { gotos++; throw new Error('NoPath'); };
  const { NO_PROGRESS_STEPS } = require('./descendDiagonal');
  const r = await descendDiagonal(bot, { targetY: 16, maxDepth: 200 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_progress');
  assert.ok(gotos <= NO_PROGRESS_STEPS, `gotos=${gotos} : sortie rapide, pas 200 tours`);
});

test('buildGoal : la fin est la COLONNE de la marche — jamais la case creusée sous les pieds (puits vertical, 22/10)', () => {
  const { buildGoal } = require('./descendDiagonal');
  const g = buildGoal(11, 63, 5);                  // bot en (10,64,5), cap +x → marche (11,63,5)
  if (typeof g.isEnd !== 'function') return;        // sans mineflayer-pathfinder : objet POJO, rien à vérifier
  assert.strictEqual(g.isEnd({ x: 11, y: 63, z: 5 }), true, 'la marche');
  assert.strictEqual(g.isEnd({ x: 11, y: 60, z: 5 }), true, 'plus bas dans la colonne (saut survivable)');
  assert.strictEqual(g.isEnd({ x: 10, y: 63, z: 5 }), false, 'creuser tout droit sous soi : REFUSÉ');
  assert.strictEqual(g.isEnd({ x: 11, y: 64, z: 5 }), false, 'au-dessus de la marche : pas une descente');
});

// ─── DIG INTERROMPU (23/10, NethBot1 session 408 : `descend_y16 dig_failed` ×8 en 10 min) ───────────
// Un `bot.dig` lancé par un AUTRE (ramassage opportuniste, fuite de creeper, repas) appelle
// `stopDigging` → le dig de l'escalier rejette « Digging aborted ». Ce n'est pas une impasse du terrain :
// on retente (borné) le MÊME bloc, et l'échec final porte l'erreur (`err`) pour la suite.
test('descendDiagonal : dig « Digging aborted » une fois → retenté, la descente continue', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  let aborts = 1;
  bot.dig = async (block) => {
    calls.dig.push(block.position);
    if (aborts > 0) { aborts--; throw new Error('Digging aborted'); }
    world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
  };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const first = calls.dig[0], second = calls.dig[1];
  assert.deepStrictEqual([second.x, second.y, second.z], [first.x, first.y, first.z], 'même bloc retenté');
});

test('descendDiagonal : dig toujours avorté → dig_failed BORNÉ (3 essais) avec err', async () => {
  const { bot, calls } = makeBot({ startY: 10 });
  bot.dig = async (block) => { calls.dig.push(block.position); throw new Error('Digging aborted'); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'dig_failed');
  assert.strictEqual(r.err, 'Digging aborted');
  assert.strictEqual(calls.dig.length, 3);
});

test('descendDiagonal : erreur non transitoire (dig time Infinity) → pas de retry, err transmis', async () => {
  const { bot, calls } = makeBot({ startY: 10 });
  bot.dig = async (block) => { calls.dig.push(block.position); throw new Error('dig time for bedrock is Infinity'); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.reason, 'dig_failed');
  assert.match(r.err, /Infinity/);
  assert.strictEqual(calls.dig.length, 1);
});

test('descendDiagonal : dig avorté mais le bloc est parti (un autre l\'a miné) → on continue', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  let n = 0;
  bot.dig = async (block) => {
    calls.dig.push(block.position);
    world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
    if (n++ === 0) throw new Error('Digging aborted');
  };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('descendDiagonal : dig d\'un AUTRE en cours (targetDigBlock) → on attend qu\'il finisse au lieu de l\'avorter', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  bot.targetDigBlock = { name: 'coal_ore' };
  setTimeout(() => { bot.targetDigBlock = null; }, 30);
  let sawForeign = false;
  bot.dig = async (block) => {
    if (bot.targetDigBlock) sawForeign = true;
    calls.dig.push(block.position);
    world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
  };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sawForeign, false, 'le dig de l\'escalier ne démarre pas par-dessus celui d\'un autre');
});

test('jeton annulé pendant un dig → le bot n\'AVANCE plus (le pathfinder est déjà au skill suivant)', async () => {
  for (let at = 1; at <= 6; at++) {                      // quel que soit le bloc de la marche en cours
    const { bot, calls } = makeBot({ startY: 40 });
    const token = { cancelled: false };
    const dig = bot.dig; let n = 0; let gotos = null;
    bot.dig = async (b) => { await dig(b); if (++n === at) { token.cancelled = true; gotos = calls.goto.length; } };
    const r = await descendDiagonal(bot, { targetY: 10 }, token);
    assert.strictEqual(r.cancelled, true);
    assert.strictEqual(calls.goto.length, gotos, 'dig n°' + at);
  }
});

// ─── L'ESCALIER TOURNE (22/12) ──────────────────────────────────────────────────────────────────
// 17 `water_ahead` sur les parties mesurées ; ref1 B1 : 5 de suite en 7 min, chacun suivi d'une marche de 30-50 blocs.
test('maxTurns : eau devant (est) → l escalier tourne et atteint la cible', async () => {
  const { bot, calls } = makeBot({ startY: 10, world: { '2,9,0': 'water' }, yaw: EAST });
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.turns, 1);
  assert.ok(!calls.dig.some((p) => p.x > 0 && p.z === 0), 'jamais creusé vers l eau');
});

test('maxTurns absent : comportement d avant, water_ahead', async () => {
  const { bot } = makeBot({ startY: 10, world: { '2,9,0': 'water' }, yaw: EAST });
  assert.strictEqual((await descendDiagonal(bot, { targetY: 5, maxDepth: 30 })).reason, 'water_ahead');
});

test('maxTurns : eau de tous les côtés → water_ahead, rien de creusé', async () => {
  const world = { '1,9,0': 'water', '-1,9,0': 'water', '0,9,1': 'water', '0,9,-1': 'water' };
  const { bot, calls } = makeBot({ startY: 10, world, yaw: EAST });
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 });
  assert.strictEqual(r.reason, 'water_ahead');
  assert.strictEqual(calls.dig.length, 0);
});

test('maxTurns : un côté dont la case à ouvrir TOUCHE de l eau n est pas choisi', async () => {
  const { bot, calls } = makeBot({ startY: 10, world: { '2,9,0': 'water', '1,9,1': 'water' }, yaw: EAST });
  const r = await descendDiagonal(bot, { targetY: 8, maxDepth: 30, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!calls.dig.some((p) => p.x === 0 && p.z === 1), 'la case voisine de l eau reste fermée');
});

test('maxTurns : vide profond devant, sans remblai → il tourne au lieu de drop_ahead', async () => {
  const world = {};
  for (let y = -30; y <= 8; y++) world['1,' + y + ',0'] = 'air';
  const { bot } = makeBot({ startY: 10, world, yaw: EAST });
  bot.inventory.items = () => [{ name: 'stone_pickaxe', count: 1 }];
  bot.health = 20;
  assert.strictEqual((await descendDiagonal(bot, { targetY: 5, maxDepth: 30 })).reason, 'drop_ahead');
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

// 23/12 : tourner devant l'eau ne doit pas envoyer l'escalier dans le nid où le bot vient de mourir.
test('capOk : à terrain égal, il tourne vers le côté sans nid ; aucun côté sans nid → il tourne quand même', async () => {
  const run = async (capOk) => {
    const { bot, calls } = makeBot({ startY: 10, world: { '2,9,0': 'water' }, yaw: EAST });
    const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6, capOk });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    return calls.goto[0].z;
  };
  const free = await run(undefined);
  assert.strictEqual(await run((p, d) => d.dz !== free), -free);
  assert.strictEqual(await run(() => false), free);
  assert.strictEqual(await run(() => { throw new Error('x'); }), free);
});

test('maxTurns : lave devant → jamais de virage, on s arrête', async () => {
  const { bot } = makeBot({ startY: 10, world: { '1,10,0': 'lava' }, yaw: EAST });
  assert.strictEqual((await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 })).reason, 'lava_ahead');
});

// carteE7/NethBot1 (24/12) : la mare était sur le côté de la troisième marche, les cinq sondages ne regardent que devant.
test('lave à deux blocs d une case à ouvrir, même de côté ou derrière la roche → l escalier passe ailleurs', async () => {
  const far = (dig, lava) => Math.min(...dig.map((q) => Math.max(Math.abs(q.x - lava[0]), Math.abs(q.y - lava[1]), Math.abs(q.z - lava[2]))));
  for (const lava of [[3, 8, 1], [3, 8, 2], [3, 8, -2], [4, 6, 1], [5, 7, 0], [2, 6, 0]]) {
    const { bot, calls } = makeBot({ startY: 10, world: { [lava.join(',')]: 'lava' }, yaw: EAST });
    const r = await descendDiagonal(bot, { targetY: 2, maxDepth: 40, maxTurns: 6 });
    assert.strictEqual(r.ok, true, JSON.stringify([lava, r]));
    assert.ok(far(calls.dig, lava) > 2, JSON.stringify([lava, calls.dig]));
  }
  // Sans virage permis (appelant ancien) : il rend la main avant d'ouvrir.
  const { bot, calls } = makeBot({ startY: 10, world: { '3,8,2': 'lava' }, yaw: EAST });
  const r = await descendDiagonal(bot, { targetY: 2, maxDepth: 40 });
  assert.strictEqual(r.reason, 'lava_ahead');
  assert.ok(far(calls.dig, [3, 8, 2]) > 2, JSON.stringify(calls.dig));
});

// carteE8/NethBot1 (24/12) : la mare touchait la première marche, la lave a descendu l'escalier derrière lui.
test('au bord d une mare : il s en éloigne ; la lave contre ses propres cases : pas de marche d ici', async () => {
  const run = async (lava) => {
    const { bot, calls } = makeBot({ startY: 10, world: { [lava]: 'lava' }, yaw: EAST });
    return { r: await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 }), dig: calls.dig };
  };
  const shore = await run('1,9,0');                          // la surface de la mare est au ras du sol
  assert.strictEqual(shore.r.ok, true, JSON.stringify(shore.r));
  assert.ok(shore.dig.length && shore.dig.every((q) => q.x < 0), JSON.stringify(shore.dig));
  for (const lava of ['1,10,0', '0,11,1', '0,12,0']) {
    const wet = await run(lava);
    assert.strictEqual(wet.r.reason, 'lava_ahead', lava);
    assert.strictEqual(wet.dig.length, 0, lava);
  }
});

test('au fond (y ≤ -45) la lave est partout : seuls les sondages d avant comptent', async () => {
  const { bot } = makeBot({ startY: -46, world: { '3,-48,2': 'lava' }, yaw: EAST });
  assert.strictEqual((await descendDiagonal(bot, { targetY: -49, maxDepth: 40, maxTurns: 6 })).ok, true);
});

test('goto rejeté aussitôt (un autre a changé le but) : on souffle au lieu de brûler les paliers', async () => {
  const { bot } = makeBot({ startY: 10 });
  const real = bot.pathfinder.goto; let n = 0;
  const t0 = Date.now();
  bot.pathfinder.goto = async (g) => { if (++n <= 3) throw new Error('The goal was changed before it could be completed!'); return real(g); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, digRetryMs: 30 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(Date.now() - t0 >= 80, 'trois pauses de 30 ms');
});

// ─── MAUVAIS OUTIL, MARCHES LENTES (23/12, butp1/NethBot3 : 8 marches en 180 s) ─────────────────────
test('fenêtre restée ouverte : equip sans effet → fermée, et la roche part à la pioche', async () => {
  const { bot } = makeBot({ startY: 10 });
  bot.heldItem = { name: 'dirt' };
  bot.currentWindow = { type: 'minecraft:crafting' };
  bot.closeWindow = () => { bot.currentWindow = null; };
  bot.equip = async (it) => { if (!bot.currentWindow) bot.heldItem = { name: it.name }; };
  const held = []; const dig = bot.dig;
  bot.dig = async (b) => { held.push(bot.heldItem.name); return dig(b); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(held.length && held.every((h) => h === 'stone_pickaxe'), held.join());
});

test('la main ne suit jamais → tool_refused avec la cause, rien n est creusé à la main', async () => {
  const { bot, calls } = makeBot({ startY: 10 });
  bot.heldItem = { name: 'dirt' };
  bot.equip = async () => { throw new Error('equip_blocked'); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.reason, 'tool_refused');
  assert.match(r.err, /held=dirt/);
  assert.strictEqual(calls.dig.length, 0);
});

test('deux marches de suite trop lentes → too_slow, sans attendre la limite', async () => {
  const { bot } = makeBot({ startY: 40 });
  const dig = bot.dig;
  bot.dig = async (b) => { await new Promise((r) => setTimeout(r, 15)); return dig(b); };
  const r = await descendDiagonal(bot, { targetY: 5, slowStepMs: 20 });
  assert.strictEqual(r.reason, 'too_slow');
  assert.ok(r.reachedY >= 38);
});

test('goto qui ne rend jamais la main → borné, notre but coupé, no_progress', async () => {
  const { bot } = makeBot({ startY: 10 });
  let cut = 0;
  bot.pathfinder = { goal: null, goto: (g) => { bot.pathfinder.goal = g; return new Promise(() => {}); }, setGoal: (g) => { cut++; bot.pathfinder.goal = g; } };
  const r = await descendDiagonal(bot, { targetY: 5, gotoMs: 5, digRetryMs: 1 });
  assert.strictEqual(r.reason, 'no_progress');
  assert.ok(cut > 0);
});

// ─── COINCÉ : TOURNER (23/12, rdvp1/NethBot1 : `no_progress` puis un abri refusé) ─────────────────────
test('marche refusée par pathfinder → l escalier tourne au 2e palier et finit la descente', async () => {
  const { bot } = makeBot({ startY: 10, yaw: EAST });
  const real = bot.pathfinder.goto; let refused = 0;
  bot.pathfinder.goto = async (g) => { if (g.x > 0 && g.z === 0) { refused++; throw new Error('No path to the goal!'); } return real(g); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 40, maxTurns: 6, digRetryMs: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(refused <= 2, `refus=${refused}`);
});

test('tous les caps refusés → no_progress, chacun essayé, jamais deux fois le même', async () => {
  const { bot } = makeBot({ startY: 10, yaw: EAST });
  const caps = [];
  bot.pathfinder.goto = async (g) => { const c = g.x + ',' + g.z; if (caps[caps.length - 1] !== c) caps.push(c); throw new Error('No path to the goal!'); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 40, maxTurns: 6, digRetryMs: 1 });
  assert.strictEqual(r.reason, 'no_progress');
  assert.strictEqual(new Set(caps).size, 4, caps.join(' '));
  assert.strictEqual(caps.length, 4, caps.join(' '));
});

test('sous l eau et sans progrès → water_ahead (in_water) en 2 paliers, pas 8', async () => {
  const { bot } = makeBot({ startY: 10, yaw: EAST });
  const at = bot.blockAt; let n = 0;
  bot.blockAt = (p) => (p.x === 0 && p.z === 0 && (p.y === 10 || p.y === 11) ? { name: 'seagrass', position: p, boundingBox: 'empty' } : at(p));
  bot.pathfinder.goto = async () => { n++; throw new Error('No path to the goal!'); };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 40, maxTurns: 6, digRetryMs: 1 });
  assert.deepStrictEqual([r.reason, r.err], ['water_ahead', 'in_water']);
  assert.ok(n <= 2, `gotos=${n}`);
});

for (const [name, world] of [['juste sous la marche', { '1,8,0': 'water' }], ['un bloc d air plus bas', { '1,8,0': 'air', '1,7,0': 'water' }], ['un herbier', { '1,8,0': 'tall_seagrass' }]]) {
  test(`eau ${name} → jamais la marche d avant : on tourne`, async () => {
    const { bot, calls } = makeBot({ startY: 10, world, yaw: EAST });
    delete bot.placeBlock;
    assert.strictEqual((await descendDiagonal(bot, { targetY: 5, maxDepth: 30 })).reason, 'water_ahead');
    const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30, maxTurns: 6 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(!calls.goto.some((g) => g.x === 1 && g.z === 0));
  });
}

test('trou « sûr » mais plus profond que ce que pathfinder descend → ponté, pas huit paliers sur place', async () => {
  const world = { '1,8,0': 'air', '1,7,0': 'air', '1,6,0': 'air', '1,5,0': 'air' };   // sol en y 4 : 5 blocs sous les pieds
  const { bot, calls } = makeBot({ startY: 10, world, yaw: EAST });
  bot.health = 20;
  bot.pathfinder.movements = { maxDropDown: 4 };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 30 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok((calls.placeBlock || []).length >= 1);
});

// ─── REPRISE APRÈS COUPURE (23/12, dig1 et butp1 : « Digging aborted » faisait échouer le but en 2-6 s) ───────────
test('repas ou fuite qui coupe tout pendant longtemps → on attend la main, puis on finit la descente', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  let busy = null; let cuts = 0; let dugBusy = 0;
  bot.dig = async (block) => {
    if (busy) dugBusy++;
    calls.dig.push(block.position);
    if (cuts < 5) { cuts++; busy = 'creeper'; setTimeout(() => { busy = null; }, 15); throw new Error('Digging aborted'); }
    world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
  };
  const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 20, digRetryMs: 1, handBusy: () => busy });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(cuts, 5);
  assert.strictEqual(dugBusy, 0, 'jamais un coup de pioche pendant la fuite');
});

test('emporté hors de portée par la fuite → l escalier repart d où il est, pas de dig_failed', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  let first = true;
  bot.canDigBlock = (b) => Math.hypot(b.position.x - bot.entity.position.x, b.position.z - bot.entity.position.z) < 5;
  bot.dig = async (block) => {
    calls.dig.push(block.position);
    if (first) { first = false; bot.entity.position = pos(7, 10, 0); throw new Error('Digging aborted'); }
    world[`${block.position.x},${block.position.y},${block.position.z}`] = 'air';
  };
  const r = await descendDiagonal(bot, { targetY: 6, maxDepth: 20, digRetryMs: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('attendre la fin d un combat n est pas une marche lente (too_slow)', async () => {
  const { bot, calls, world } = makeBot({ startY: 10 });
  let busy = null; const cut = new Set();
  bot.dig = async (block) => {
    const k = `${block.position.x},${block.position.y},${block.position.z}`;
    calls.dig.push(block.position);
    if (!cut.has(k)) { cut.add(k); busy = 'duel'; setTimeout(() => { busy = null; }, 40); throw new Error('Digging aborted'); }
    world[k] = 'air';
  };
  const r = await descendDiagonal(bot, { targetY: 6, maxDepth: 20, digRetryMs: 1, slowStepMs: 60, handBusy: () => busy });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('les trois cases du passage sont ouvertes par l escalier, tête d abord (rien pour le pathfinder)', async () => {
  const { bot, calls } = makeBot({ startY: 10 });
  await descendDiagonal(bot, { targetY: 9, maxDepth: 3 });
  assert.deepStrictEqual(calls.dig.map((p) => p.y), [11, 10, 9]);
});

test('butp1/NethBot3 : creusage sans réponse après un /home, dig borné → `teleported`, pas 15 min', async () => {
  const { EventEmitter } = require('node:events');
  const { bot } = makeBot({ startY: 33 });
  const { Vec3 } = require('vec3');
  const at = bot.blockAt;
  bot.blockAt = (q) => { const b = at(q); b.position = new Vec3(q.x, q.y, q.z); return b; };
  bot.entity.position = new Vec3(0, 33, 0);
  const ee = new EventEmitter();
  Object.assign(bot, { on: ee.on.bind(ee), removeListener: ee.removeListener.bind(ee), listeners: ee.listeners.bind(ee), emit: ee.emit.bind(ee),
    digTime: () => 20, stopDigging() {} });
  bot.dig = () => { setTimeout(() => { bot.entity.position = new Vec3(60, 75, 0); bot.emit('forcedMove'); }, 10); return new Promise(() => {}); };
  require('../digBound').boundBotDig(bot, { marginMs: 100 });
  const t0 = Date.now();
  const r = await descendDiagonal(bot, { targetY: 16, maxDepth: 60, digRetryMs: 1 });
  assert.strictEqual(r.reason, 'teleported', JSON.stringify(r));
  assert.ok(Date.now() - t0 < 8000);
});

// ─── DESCENTE QUI N AVANCE PLUS (23/12, carteB5/NethBot3 : 217 s pour 4 blocs) ─────────────────────────
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
test('plus un bloc de gagné : la main est rendue, même si le temps passe dans la survie ou l attente', async () => {
  for (const mode of ['survie', 'main', 'marche']) {
    const { bot } = makeBot({ startY: 40 });
    bot.pathfinder.goto = async () => { if (mode === 'marche') await nap(15); };       // jamais un pas
    let n = 0;
    const t0 = Date.now();
    const r = await descendDiagonal(bot, { targetY: 5, maxDepth: 400, digRetryMs: 1, survivalEvery: 1, stallWorkMs: 40, stallMs: 80, slowStepMs: 1e6,
      onSurvivalTick: mode === 'survie' ? () => nap(30) : null, handBusy: mode === 'main' ? () => (n++ % 8 ? 'duel' : null) : null });
    assert.strictEqual(r.reason, 'too_slow', mode + ' ' + JSON.stringify(r));
    assert.ok(Date.now() - t0 < 1000, mode);
    assert.match(r.err, /stall=/);
  }
});

test('un repas cuit au crochet de survie (24/12, index.js healCookMine) n est pas du surplace', async () => {
  const { bot } = makeBot({ startY: 20 });
  let meals = 0;
  const r = await descendDiagonal(bot, { targetY: 5, survivalEvery: 4, digRetryMs: 1, stallMs: 80, onSurvivalTick: () => (meals++ ? null : nap(120)) });
  assert.deepStrictEqual([r.ok, r.reachedY <= 5, meals > 1], [true, true, true], JSON.stringify(r));
});

test('descente lente mais qui avance : jamais coupée par la garde de surplace', async () => {
  const { bot } = makeBot({ startY: 20 });
  const real = bot.pathfinder.goto;
  bot.pathfinder.goto = async (g) => { await nap(12); return real(g); };
  const r = await descendDiagonal(bot, { targetY: 5, stallWorkMs: 60, stallMs: 90 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('répartition du temps rendue avec le résultat', async () => {
  const { bot } = makeBot({ startY: 12 });
  const real = bot.pathfinder.goto;
  bot.pathfinder.goto = async (g) => { await nap(20); return real(g); };
  const r = await descendDiagonal(bot, { targetY: 8, onSurvivalTick: () => nap(20) });
  for (const k of ['survival', 'hand', 'dig', 'walk']) assert.ok(Number.isFinite(r.spent[k]), k);
  assert.ok(r.spent.walk >= 60 && r.spent.survival >= 15, JSON.stringify(r.spent));
});

test('dernière pioche cassée au milieu d une marche → no_pickaxe tout de suite, le bloc suivant n est pas creusé à la main', async () => {
  const { bot, calls } = makeBot({ startY: 20 });
  const dig = bot.dig;
  let items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 32 }];
  bot.inventory.items = () => items;
  bot.dig = async (b) => { await dig(b); items = items.filter((i) => i.name !== 'stone_pickaxe'); };
  const r = await descendDiagonal(bot, { targetY: 5 });
  assert.strictEqual(r.reason, 'no_pickaxe');
  assert.strictEqual(calls.dig.length, 1);
});

// ─── UN TROU N ARRÊTE PAS UN JOUEUR (23/12, carteC9/NethBot2 : 4 `drop_ahead` au même endroit, 5 min à y 43-45) ─────
// Le bot descendait sur le TOIT d'une grande grotte : vide sous la marche des quatre côtés, la roche à 4 blocs.
/** `cave(x, y, z)` vrai = vide ; les blocs creusés ou posés priment. Le pas fait tomber jusqu'au premier sol. */
function makeCave(cave, opts, name = 'cave_air') {
  const m = makeBot(opts);
  const at = m.bot.blockAt;
  m.bot.blockAt = (p) => (!m.world[`${p.x},${p.y},${p.z}`] && cave(p.x, p.y, p.z) ? { name, position: p, boundingBox: 'empty' } : at(p));
  m.falls = [];
  m.bot.health = 20;
  m.bot.pathfinder.goto = async (g) => {
    let y = g.y;
    while (y > g.y - 40 && m.bot.blockAt(pos(g.x, y - 1, g.z)).boundingBox !== 'block') y--;
    m.falls.push(m.bot.entity.position.y - y);
    m.calls.goto.push({ x: g.x, y, z: g.z });
    m.bot.entity.position = pos(g.x, y, g.z);
  };
  return m;
}
const CAPS = [0, Math.PI / 2, Math.PI, -Math.PI / 2];

test('toit d une grande grotte : quelques pas à plat jusqu à la roche, puis l escalier reprend', async () => {
  for (const yaw of CAPS) {
    const m = makeCave((x, y) => y <= 8 && x <= 3, { startY: 10, yaw });
    const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 12, maxTurns: 6 });
    assert.strictEqual(r.ok, true, yaw + ' ' + JSON.stringify(r));
    assert.ok(Math.max(...m.falls) <= 1, 'aucune chute : ' + m.falls);
    assert.strictEqual(r.holes.flat, 3);
    assert.ok(!m.calls.placeBlock, 'rien à ponter au-dessus d un vide sans paroi');
  }
});

test('toit en pente (la vraie grotte de carteC9) : à plat, une marche, à plat… sans jamais rendre la main', async () => {
  const roof = (x) => (x <= 3 ? 8 : x <= 6 ? 7 : x <= 9 ? 6 : x <= 11 ? 5 : -99);
  for (const yaw of CAPS) {
    const m = makeCave((x, y) => y <= roof(x), { startY: 10, yaw });
    const r = await descendDiagonal(m.bot, { targetY: -5, maxDepth: 27, maxTurns: 6 });
    assert.strictEqual(r.ok, true, yaw + ' ' + JSON.stringify(r));
    assert.ok(Math.max(...m.falls) <= 3, 'pas une chute qui blesse : ' + m.falls);
  }
});

test('vide devant et des deux côtés, après plusieurs marches → demi-tour sous son propre escalier', async () => {
  const m = makeCave((x, y, z) => y <= 15 && (z >= 3 || x !== 0), { startY: 20, yaw: SOUTH });
  const r = await descendDiagonal(m.bot, { targetY: 10, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(Math.max(...m.falls) <= 1, String(m.falls));
});

test('escalier en colimaçon dans un pilier de 2×2 : trente virages, le compte repart à chaque bloc gagné', async () => {
  const m = makeCave((x, y, z) => !(x >= 0 && x <= 1 && z >= 0 && z <= 1), { startY: 40, yaw: EAST });
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: 10, maxDepth: 60, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.turns > 6);
  assert.ok(Math.max(...m.falls) <= 1, String(m.falls));
});

test('nappe d eau sous la marche des quatre côtés → à plat jusqu au sec, jamais dans l eau', async () => {
  const m = makeCave((x, y, z) => y === 8 && Math.abs(x) <= 3 && Math.abs(z) <= 3, { startY: 10, yaw: EAST }, 'water');
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(Math.max(...m.falls) <= 1, String(m.falls));
});

test('petit trou à parois, pose qui ne répond jamais → bornée, puis une autre voie', async () => {
  const m = makeCave((x, y, z) => y <= 8 && Math.abs(x) + Math.abs(z) === 1, { startY: 10, yaw: EAST });
  let asked = 0;
  m.bot.placeBlock = () => { asked++; return new Promise(() => {}); };
  const t0 = Date.now();
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6, bridgeMs: 30 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(asked >= 1 && asked <= 2, `poses=${asked}`);
  assert.ok(Date.now() - t0 < 1500);
});

test('un archer le vise : le pont attend sa flèche, et cette attente n est pas prise sur le délai de la pose', async () => {
  const m = makeCave((x, y, z) => y <= 8 && Math.abs(x) + Math.abs(z) === 1, { startY: 10, yaw: EAST });
  const waited = [], late = [];
  const put = m.bot.placeBlock.bind(m.bot);
  m.bot._mcaPlaceReady = (d) => new Promise((r) => setTimeout(() => { waited.push(`${d.x},${d.y},${d.z}`); r(); }, 60));
  m.bot.placeBlock = async (ref, face) => { if (!waited.length) late.push(1); return put(ref, face); };
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6, bridgeMs: 30 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([waited.length >= 1, late.length, m.calls.placeBlock.length >= 1], [true, 0, true]);
});

test('perché sur un pilier au milieu du vide : sans bloc, drop_ahead tout de suite ; avec, il descend le long en posant', async () => {
  const pillar = (x, y, z) => y <= 9 && (x !== 0 || z !== 0);
  const m = makeCave(pillar, { startY: 10, yaw: EAST });
  m.bot.inventory.items = () => [{ name: 'stone_pickaxe', count: 1 }];
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.reason, 'drop_ahead');
  assert.strictEqual(m.calls.dig.length + m.calls.goto.length, 0);
  const n = makeCave(pillar, { startY: 10, yaw: EAST });
  const r2 = await descendDiagonal(n.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.ok(Math.max(...n.falls) <= 1, String(n.falls));
});

test('à plat : ni sol qui tombe (gravier sur le vide), ni eau ou lave voisine', async () => {
  for (const [k, bad] of [['1,9,0', 'gravel'], ['1,9,0', 'water'], ['2,10,0', 'lava'], ['1,10,1', 'water'], ['1,12,0', 'lava']]) {
    const m = makeCave((x, y, z) => y <= 8 && Math.abs(x) <= 3 && Math.abs(z) <= 12, { startY: 10, yaw: EAST, world: { [k]: bad } });
    const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
    assert.ok(!m.calls.goto.some((g) => g.x === 1 && g.z === 0), k + bad);
    assert.ok(r.ok || r.reason === 'lava_ahead', JSON.stringify(r));      // de la lave devant : l escalier rend la main, comme avant
  }
});

test('sans maxTurns (appelant ancien) : ni virage ni palier à plat, drop_ahead comme avant', async () => {
  const m = makeCave((x, y) => y <= 8 && x <= 3, { startY: 10, yaw: EAST });
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 12 });
  assert.strictEqual(r.reason, 'drop_ahead');
  assert.strictEqual(m.calls.goto.length, 0);
});

// ─── UNE STALAGMITE SOUS LA MARCHE (24/12, carteE21/NethBot3 3,3 : l escalier débouche dans une grotte, 20 PV → 8) ───
const TIP = { name: 'pointed_dripstone', boundingBox: 'block', getProperties: () => ({ thickness: 'tip', vertical_direction: 'up' }) };
/** Un trou de `gap` blocs sous la marche de l est, une pointe au fond. */
function spikePit(gap) {
  const m = makeCave((x, y, z) => x === 1 && z === 0 && y <= 8 && y > 8 - gap, { startY: 10, yaw: EAST });
  const at = m.bot.blockAt;
  m.bot.blockAt = (p) => (p.x === 1 && p.y === 8 - gap && p.z === 0 && !m.world[`1,${p.y},0`] ? Object.assign({ position: p }, TIP) : at(p));
  m.landed = () => m.calls.goto.filter((g) => m.bot.blockAt(pos(g.x, g.y - 1, g.z)).name === 'pointed_dripstone');
  return m;
}

test('une pointe sous la marche, contre elle ou deux blocs plus bas : il tourne, ou pose un bloc, jamais dessus', async () => {
  for (const gap of [0, 1, 2]) {
    const m = spikePit(gap);
    const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
    assert.deepStrictEqual([r.ok, m.landed(), Math.max(...m.falls) <= 1], [true, [], true], gap + ' ' + JSON.stringify(r));
    const n = spikePit(gap);                                             // un appelant qui ne tourne pas
    const r2 = await descendDiagonal(n.bot, { targetY: 4, maxDepth: 20 });
    assert.deepStrictEqual([r2.ok, r2.reason, n.landed()], gap ? [true, undefined, []] : [false, 'drop_ahead', []], gap + ' ' + JSON.stringify(r2));
    assert.strictEqual((n.calls.placeBlock || []).length, gap ? 1 : 0, 'la case de la pointe est prise : rien à y poser');
  }
});

test('des pointes de l autre côté aussi : le virage et le palier à plat les évitent', async () => {
  const m = makeCave((x, y, z) => x === 1 && z === 0 && y === 8, { startY: 10, yaw: EAST });
  const at = m.bot.blockAt; const tips = new Set(['1,7,0', '0,8,1', '0,8,-1', '0,9,2']);
  m.bot.blockAt = (p) => { const k = `${p.x},${p.y},${p.z}`; return tips.has(k) && !m.world[k] ? Object.assign({ position: p }, TIP) : at(p); };
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: 4, maxDepth: 20, maxTurns: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(m.calls.goto.filter((g) => tips.has(`${g.x},${g.y - 1},${g.z}`)), []);
});

// ─── ESCALIER DIRIGÉ (23/12) : `steer(pieds, cap)` relu à chaque marche ─────────────────────────────────────────────
const steerTo = (t) => (p, dir) => require('../caveIron').stairDir(p, t, dir);

test('steer : l escalier tourne quand un axe est fini et arrive sur la cible, au lieu de douze blocs à côté', async () => {
  const t = { x: 9, y: 10, z: 11 };
  const { bot } = makeBot({ startY: 30, yaw: 0 });
  const r = await descendDiagonal(bot, { targetY: t.y, maxDepth: 40, maxTurns: 6, steer: steerTo(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const p = bot.entity.position;
  assert.ok(Math.abs(p.x - t.x) + Math.abs(p.z - t.z) <= 1, `fini en ${p.x},${p.y},${p.z}`);
});

test('steer : juste au-dessus de la cible, il descend à côté et revient dessous ; aucune chute, jamais deux fois sa colonne', async () => {
  const t = { x: 0, y: 10, z: 0 };
  const m = makeCave(() => false, { startY: 34, yaw: EAST });
  const r = await descendDiagonal(m.bot, { targetY: t.y, maxDepth: 40, maxTurns: 6, steer: steerTo(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const p = m.bot.entity.position;
  assert.ok(Math.abs(p.x) + Math.abs(p.z) <= 3, `fini en ${p.x},${p.y},${p.z}`);
  assert.ok(Math.max(...m.falls) <= 1, 'aucun trou creusé sous ses propres marches : ' + m.falls);
});

test('steer : jamais vers de l eau ; l obstacle passé, il reprend le cap demandé', async () => {
  const t = { x: 14, y: 10, z: 0 };
  const m = makeCave((x, y, z) => x >= 5 && x <= 6 && Math.abs(z) <= 2, { startY: 30, yaw: EAST }, 'water');
  const r = await descendDiagonal(m.bot, { targetY: t.y, maxDepth: 40, maxTurns: 6, steer: steerTo(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!m.calls.goto.some((g) => g.x >= 5 && g.x <= 6 && Math.abs(g.z) <= 2), 'jamais dans la nappe');
  const p = m.bot.entity.position;
  assert.ok(Math.abs(p.x - t.x) + Math.abs(p.z - t.z) <= 4, `fini en ${p.x},${p.y},${p.z}`);
});

test('steer : un cap refusé par pathfinder n est pas redemandé avant d avoir gagné une marche ; un steer qui lève est ignoré', async () => {
  const { bot, calls } = makeBot({ startY: 12, yaw: EAST });
  const go = bot.pathfinder.goto;
  bot.pathfinder.goto = async (g) => { if (g.x === 1 && g.z === 0) { calls.goto.push({ x: g.x, y: g.y, z: g.z }); throw new Error('No path'); } return go(g); };
  const r = await descendDiagonal(bot, { targetY: 8, maxDepth: 30, maxTurns: 6, digRetryMs: 1, steer: () => ({ dx: 1, dz: 0 }) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(calls.goto.filter((g) => g.x === 1 && g.z === 0).length <= 3, 'pas huit fois la même marche refusée');
  const b2 = makeBot({ startY: 10, yaw: EAST }).bot;
  assert.strictEqual((await descendDiagonal(b2, { targetY: 5, steer: () => { throw new Error('x'); } })).ok, true);
});

// Le toit d'une grotte entre lui et la grappe (terrain de carteB10/NethBot2 9.97) : il tournait le dos à la grappe et n'y revenait plus.
const gains = (t) => (p, d) => require('../caveIron').stairGains(p, t, d);
const roofAhead = (x, y) => y <= 8 && x >= 1 && x <= 3;

test('steer : toit d une grotte vers la cible → à plat par-dessus, jamais un virage qui l en éloigne', async () => {
  const t = { x: 14, y: 4, z: 0 };
  const m = makeCave(roofAhead, { startY: 10, yaw: EAST });
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: t.y, maxDepth: 40, maxTurns: 6, steer: steerTo(t), capOk: gains(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const p = m.bot.entity.position;
  assert.ok(Math.abs(p.x - t.x) + Math.abs(p.z - t.z) <= 5, `fini en ${p.x},${p.y},${p.z}`);
  assert.ok(Math.max(...m.falls) <= 1, String(m.falls));
});

test('steer : même toit, mais de la profondeur à revendre → il descend à côté, sans un pas à plat', async () => {
  const t = { x: 5, y: -8, z: 0 };
  const m = makeCave(roofAhead, { startY: 10, yaw: EAST });
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: t.y, maxDepth: 60, maxTurns: 6, steer: steerTo(t), capOk: gains(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.holes.flat, 0, JSON.stringify(r));
  assert.ok(Math.max(...m.falls) <= 1, String(m.falls));
});

test('steer : le vide partout du bon côté → n importe quel côté plutôt que d abandonner', async () => {
  const t = { x: 14, y: 4, z: 0 };
  const m = makeCave((x, y) => y <= 9 && x >= 1, { startY: 10, yaw: EAST });
  delete m.bot.placeBlock;
  const r = await descendDiagonal(m.bot, { targetY: t.y, maxDepth: 40, maxTurns: 6, steer: steerTo(t), capOk: gains(t) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

// ─── DEEP DARK (24/12) : ni marche, ni pas à plat, ni puits là-dedans ──────────────────────────────────────────────
test('deep dark devant : l escalier tourne et finit sa descente à côté', async () => {
  const { bot, calls } = makeBot({ startY: 30, yaw: 0 });     // nord : z décroît
  bot._mcaDarkAvoid = (q) => q.z <= -4;
  const r = await descendDiagonal(bot, { targetY: 10, maxDepth: 60, maxTurns: 8 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(calls.dig.every((q) => q.z > -4), 'pas un bloc du deep dark');
});

test('deep dark partout dessous : il s arrête au bord et le dit, avec ou sans virages', async () => {
  for (const maxTurns of [0, 8]) {
    const { bot, calls } = makeBot({ startY: 30, yaw: EAST });
    const r = await descendDiagonal(bot, { targetY: -54, maxDepth: 200, maxTurns, avoid: (q) => q.y < 12 });
    assert.deepStrictEqual([r.ok, r.reason], [false, 'deep_dark'], JSON.stringify(r));
    assert.ok(r.reachedY >= 12 && r.reachedY < 15, `y ${r.reachedY}`);
    assert.ok(calls.dig.every((q) => q.y >= 12));
  }
});

test('deep dark sous le bord d une nappe : il la longe à plat jusqu où l on peut descendre, comme un trou', async () => {
  const { bot, calls } = makeBot({ startY: 30, yaw: EAST });
  bot._mcaDarkAvoid = (q) => q.y < 24 && q.x < 11;
  const r = await descendDiagonal(bot, { targetY: 10, maxDepth: 60, maxTurns: 8 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(calls.dig.every((q) => !(q.y < 24 && q.x < 11)));
});

test('deep dark : un contrôle qui lève n arrête rien', async () => {
  const { bot } = makeBot({ startY: 12 });
  bot._mcaDarkAvoid = () => { throw new Error('x'); };
  assert.strictEqual((await descendDiagonal(bot, { targetY: 5, maxDepth: 20 })).ok, true);
});
