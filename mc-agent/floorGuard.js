'use strict';
// NE JAMAIS CASSER LE BLOC QUI NOUS PORTE AU-DESSUS D'UN GOUFFRE (23/12, carteD2 : deux chutes mortelles en 4 min).
// NethBot3 13,626 : debout sur un minerai de fer, plafond d'une grotte ; le ramassage opportuniste le casse, 55 blocs de chute,
// trois pièces perdues. NethBot1 9,61 : pareil sur un charbon, par collectBlock, 49 blocs. Chaque skill a sa garde de la
// lave, presque aucun celle du vide : une seule garde, donc, là où tout passe, `bot.dig`.
// Et comme un joueur, on ne renonce pas au minerai : un pas de côté sur un sol plein, et on le casse de là.
const vec3 = require('vec3');
const { swallow } = require('./swallow');
const { assessDrop, safeToDrop } = require('./skills/fallCheck');
const { createStepper, unsafe, FALLING } = require('./skills/stepTo');
const { waitLanding } = require('./skills/mineDown');

const HALF = 0.3;                    // demi-largeur du joueur
const REACH_DOWN = 4;                // en plein saut ou en chute, le sol est plus bas que les pieds
const FREE_FALL = 3;                 // blocs de chute sans dégât
const HOLD_MS = 30000;               // un bloc refusé n'est ni redemandé par pathfinder, ni redit, avant ça
const STEP_DIG_MS = 1500;            // on ne s'abaisse d'une marche que si elle se casse vite
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ORE = /_ore$|^ancient_debris$/;
const ROCK = /^(stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|coarse_dirt|grass_block|cobblestone|cobbled_deepslate|netherrack|smooth_basalt|dripstone_block|sandstone|moss_block)$|_ore$/;

const _key = (p) => `${p.x},${p.y},${p.z}`;
const _reader = (bot) => (x, y, z) => { try { return bot.blockAt(vec3(x, y, z), false); } catch (e) { return null; } };
/** Un tapis, une couche de neige ne portent personne : ils partent avec le bloc du dessous. */
const _isFloor = (b) => !!b && b.boundingBox === 'block' && !(b.shapes && b.shapes.length && b.shapes.every((s) => s[4] < 0.4));
const _voidError = () => new Error('void_below');

/** Gravier ou sable suspendu, comme le monde en génère au plafond des grottes : il tombe au premier bloc touché, ce n'est pas un sol. */
function _hangs(at, x, y, z) {
  let b = at(x, y, z);
  if (!b || !FALLING.has(b.name)) return false;
  while (b && FALLING.has(b.name)) b = at(x, --y, z);
  return !b || b.boundingBox !== 'block';
}

/**
 * PUR — casser `block` ferait-il tomber le bot de plus de trois blocs, ou dans la lave, le vide, l'inconnu, ou sur une stalagmite ?
 * null = non ; sinon { depth, surface, ok } : `ok` = chute douloureuse mais permise avec ces PV (skills/fallCheck.js).
 * Un autre appui sous sa boîte suffit, sauf si son centre est sur ce bloc : il ne tiendrait qu'au bord.
 */
function floorDrop(bot, block) {
  const e = bot && bot.entity, p = e && e.position, q = block && block.position;
  if (!p || !q || e.isInWater || q.y >= p.y || q.y < p.y - REACH_DOWN - 1) return null;
  if (q.x >= p.x + HALF || q.x + 1 <= p.x - HALF || q.z >= p.z + HALF || q.z + 1 <= p.z - HALF) return null;
  const at = _reader(bot);
  const top = Math.floor(p.y - 0.01);
  let level = -Infinity, others = 0;
  for (let x = Math.floor(p.x - HALF + 0.001); x <= Math.floor(p.x + HALF - 0.001); x++) {
    for (let z = Math.floor(p.z - HALF + 0.001); z <= Math.floor(p.z + HALF - 0.001); z++) {
      let y = top;
      while (y > top - REACH_DOWN && !_isFloor(at(x, y, z))) y--;
      if (y === top - REACH_DOWN) continue;
      if (y > level) { level = y; others = 0; }
      if (y === level && (x !== q.x || z !== q.z)) others++;
    }
  }
  if (q.y !== level || !_isFloor(at(q.x, q.y, q.z))) return null;            // il ne le porte pas
  const x = Math.floor(p.x), z = Math.floor(p.z), on = x === q.x && z === q.z;
  if (others && !on) return null;
  // Son centre n'est sur rien : il pendait au bord de ce bloc, il tombera dans sa propre colonne.
  const a = assessDrop(bot, { x, y: on ? q.y - 1 : q.y, z }, { blockAt: (c) => (_hangs(at, c.x, c.y, c.z) ? { name: 'air', boundingBox: 'empty' } : at(c.x, c.y, c.z)) });
  if (a.surface === 'water' || (a.surface === 'solid' && a.depth < FREE_FALL) || (a.surface === 'spike' && a.depth === 0)) return null;   // pointe juste dessous : 1 PV
  return { depth: a.depth, surface: a.surface, ok: safeToDrop(a, bot.health) };
}

/** Quelqu'un conduit : un trajet, la survie, une touche tenue. On ne déplace pas le bot à sa place. */
function _driven(bot) {
  try {
    if (bot.pathfinder && bot.pathfinder.goal) return true;
    if (typeof bot._mcaMoveHeld === 'function' && bot._mcaMoveHeld()) return true;
    return typeof bot.getControlState === 'function' && ['forward', 'back', 'left', 'right', 'jump'].some((k) => bot.getControlState(k));
  } catch (e) { return true; }
}

/**
 * Un pas sur un sol plein à côté de `block`, puis, si la roche a deux blocs d'épaisseur, une marche plus bas : à la hauteur du
 * minerai, ce qui en tombe est ramassé avant de filer dans le trou. `cut(b)` casse un bloc. → vrai si `block` ne porte plus le bot.
 */
async function _stepAside(bot, block, cut) {
  const at = _reader(bot), q = block.position, legs = createStepper(bot);
  try {
    await legs.land();
    const p = bot.entity.position, y = Math.floor(p.y + 0.01);
    const cells = SIDES.map(([dx, dz]) => ({ x: Math.floor(p.x) + dx, y, z: Math.floor(p.z) + dz }))
      .filter((c) => (c.x !== q.x || c.z !== q.z) && Math.abs(c.x - q.x) + Math.abs(c.z - q.z) <= 2);
    for (const c of cells) { c.low = unsafe(at, c.x, y, c.z, 1) === null; c.step = _isFloor(at(c.x, y - 1, c.z)); }
    cells.sort((a, b) => b.low - a.low);                                   // d'abord là où l'on pourra descendre
    let c = null;
    for (const k of cells) if (legs.start(k, { down: k.step ? 0 : 1 }) && await legs.arrive()) { c = k; break; }
    await legs.land();
    if (!c || floorDrop(bot, block)) return false;
    const under = at(c.x, y - 1, c.z), y0 = bot.entity.position.y;
    try {
      if (c.low && c.step && q.y === y - 1 && ROCK.test(under.name) && !_driven(bot) && bot.digTime(under) <= STEP_DIG_MS) {
        await cut(under);
        await waitLanding(bot, y0, { maxMs: 800 });
      }
    } catch (e) { swallow('floor:lower', e); }
    return !floorDrop(bot, block);
  } finally { legs.end(); }
}

/**
 * Enveloppe `bot.dig` (idempotent, une par bot). Le bloc qui porte le bot au-dessus d'une chute interdite n'est jamais cassé :
 * ni au départ du coup, ni si le bot marche dessus pendant qu'il le casse. Un minerai se prend de côté quand personne ne
 * conduit. Sinon l'appel est rejeté (« void_below ») : l'appelant laisse ce bloc.
 * `bot._mcaFloor.left(b)` : refusé il y a peu et toujours sous nos pieds, inutile de redemander.
 * Événement `dig_refused_void` { block, depth, on, aside } : `aside` = pris de côté. Une fois par bloc.
 */
function guardFloorDig(bot, { emit = () => {} } = {}) {
  if (!bot || typeof bot.dig !== 'function' || bot._mcaFloor) return false;
  const dig = bot.dig;
  const held = new Map();
  const refused = (p) => { const t = held.get(_key(p)); return t !== undefined && Date.now() - t < HOLD_MS; };
  let stepping = false, cutAt = null;
  const say = (block, d, aside) => {
    const again = refused(block.position);
    if (held.size > 64) held.clear();
    if (!aside) held.set(_key(block.position), Date.now());
    if (!again) { try { emit({ type: 'dig_refused_void', block: block.name, depth: d.depth, on: d.surface, aside }); } catch (e) { swallow('floor:say', e); } }
  };
  bot._mcaFloor = { refused, left: (b) => { if (!b || !b.position || !refused(b.position)) return false; const d = floorDrop(bot, b); return !!d && !d.ok; } };
  if (typeof bot.on === 'function') {
    bot.on('physicsTick', () => {
      const b = bot.targetDigBlock, d = b && floorDrop(bot, b);
      if (!d || d.ok) return;
      cutAt = _key(b.position);
      say(b, d, false);
      bot.stopDigging();
    });
  }
  bot.dig = function guardFloor(block) {
    const self = this, args = arguments;
    const strike = () => {
      cutAt = null;
      return Promise.resolve(dig.apply(self, args)).catch((e) => { throw cutAt !== null && cutAt === _key(block.position) ? _voidError() : e; });
    };
    const d = floorDrop(bot, block);
    if (!d) return strike();
    if (!ORE.test(block.name) || stepping || refused(block.position) || _driven(bot)) {
      if (d.ok) return strike();
      say(block, d, false);
      return Promise.reject(_voidError());
    }
    stepping = true;
    return _stepAside(bot, block, (b) => dig.call(self, b)).catch((e) => { swallow('floor:aside', e); return false; }).then((moved) => {
      stepping = false;
      if (bot.targetDigBlock || _driven(bot)) throw new Error('Digging aborted: taken');   // un autre a pris la main pendant le pas
      const aside = moved && !floorDrop(bot, block);
      if (!aside && d.ok) return strike();
      say(block, d, aside);
      if (!aside) throw _voidError();
      return strike();
    });
  };
  return true;
}

/** Les Movements ne redemandent pas le bloc refusé : pathfinder cherche un autre chemin. En trajet seulement, car collectBlock
 *  lit la même règle avant de casser sa cible et compterait ce refus muet comme une récolte. */
function guardFloorMoves(moves, bot) {
  if (!moves || !Array.isArray(moves.exclusionAreasBreak) || moves._mcaFloor) return false;
  moves._mcaFloor = true;
  moves.exclusionAreasBreak.push((b) => (b && b.position && bot._mcaFloor && bot.pathfinder && bot.pathfinder.goal && bot._mcaFloor.refused(b.position) ? 100 : 0));
  return true;
}

module.exports = { floorDrop, guardFloorDig, guardFloorMoves, HOLD_MS };
