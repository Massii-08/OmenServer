'use strict';
// Le VRAI calcul de mineflayer-pathfinder, coupé après chaque case : ce qu'une machine chargée lui fait, au pire moment à chaque fois.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { keepPathCells } = require('./pathCells');

const registry = require('prismarine-registry')('1.21.4');
const Block = require('prismarine-block')(registry);

/** Un couloir d'un bloc de large, entre deux murs. `ground[x]` : le bloc sur lequel on marche et sa hauteur. */
function corridor(ground) {
  const kind = (p) => {
    const g = p.z === 0 ? ground[p.x] : null;
    if (!g || p.y < g[1]) return 'bedrock';
    return p.y === g[1] ? g[0] : 'air';
  };
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry, game: { minY: -64 }, entities: {}, inventory: { items: () => [] }, clearControlStates() {}, setControlState() {}, stopDigging() {},
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {}, velocity: new Vec3(0, 0, 0) },
    blockAt: (q) => { const p = q.floored(); const b = Block.fromStateId(registry.blocksByName[kind(p)].defaultState, 0); b.position = p; return b; },
  });
  pathfinder(bot);
  const moves = new Movements(bot);
  moves.canDig = false;
  bot.pathfinder.setMovements(moves);
  /** `every` : cases étudiées entre deux coupures. */
  return (goal, every = 1) => {
    let k = 0;
    const tickTimeout = { valueOf: () => (++k % (every + 1) ? Infinity : -1) };
    let last = null, cuts = -1;
    for (const { result } of bot.pathfinder.getPathFromTo(moves, bot.entity.position, goal, { tickTimeout, timeout: Infinity })) { last = result; cuts++; }
    return { status: last.status, cuts, path: last.path.map((m) => [Math.floor(m.x), Math.floor(m.y + 0.2), Math.floor(m.z)].join(',')) };
  };
}
const FLAT = Array.from({ length: 7 }, () => ['stone', 63]);
// Le coffre de carteB14 : 0,875 de haut, et la marche suivante un bloc plus haut que lui.
const CHEST = [['stone', 63], ['stone', 63], ['stone', 63], ['chest', 64], ['stone', 65], ['stone', 65], ['stone', 65]];

test('témoin (arène, coffre de carteB14/NethBot1) : le calcul coupé perd le passage par-dessus le coffre, et jusqu au but à plat', () => {
  assert.strictEqual(corridor(CHEST)(new goals.GoalBlock(6, 66, 0), 1e9).status, 'success', 'd un trait, il passe');
  assert.strictEqual(corridor(CHEST)(new goals.GoalBlock(6, 66, 0)).status, 'noPath');
  assert.strictEqual(corridor(FLAT)(new goals.GoalBlock(6, 64, 0)).status, 'noPath');
});

test('coupé ou non, le calcul rend le même chemin : par-dessus un coffre, et jusqu au but exact', () => {
  assert.deepStrictEqual([keepPathCells(), keepPathCells()], [true, false], 'posé une seule fois');
  for (const [ground, y] of [[CHEST, 66], [FLAT, 64]]) {
    const whole = corridor(ground)(new goals.GoalBlock(6, y, 0), 1e9);
    const cut = corridor(ground)(new goals.GoalBlock(6, y, 0));
    assert.deepStrictEqual([whole.cuts, cut.cuts > 5], [0, true]);
    assert.deepStrictEqual([cut.status, cut.path], ['success', whole.path]);
    assert.strictEqual(cut.path.at(-1), `6,${y},0`);
  }
});

test('ce qui reste à casser et à poser est partagé avec la recherche : ce que l exécution en retire ne revient pas', () => {
  const AStar = require('mineflayer-pathfinder/lib/astar');
  const Move = require('mineflayer-pathfinder/lib/move');
  const first = new Move(0, 64, 0, 9, 0);
  const dug = new Move(1, 64, 0, 9, 1, [new Vec3(1, 64, 0)], [{ x: 1, y: 63, z: 0 }]);
  const a = new AStar(first, { getNeighbors: () => [dug] }, { heuristic: () => 1, isEnd: (n) => n.x === 1 }, 1e9, 1e9);
  const r = a.compute();
  assert.deepStrictEqual([r.status, r.path.length, r.path[0] instanceof Move, r.path[0].hash], ['success', 1, true, '1,64,0']);
  r.path[0].x = 1.5; r.path[0].toBreak.shift(); r.path[0].toPlace.shift();
  assert.deepStrictEqual([dug.x, dug.toBreak.length, dug.toPlace.length], [1, 0, 0]);
});

test('branché dans index.js', () => {
  assert.match(fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8'), /^keepPathCells\(\);/m);
});
