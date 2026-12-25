'use strict';
// VIDER UN FILON COMME UN JOUEUR (23/12).
//
// Mesure (9 parties, 113 filons de grotte) : 13 s par minerai, pour 1,2 s de coup de pioche. collectBlock traite UN minerai
// à la fois : un trajet, le coup, 0,5 s d'attente, l'entrée dans la case exacte de l'objet, puis une attente SANS BORNE de
// son ramassage (30 s de délai par minerai, et la collecte suivante attend la précédente). Son but GoalLookAtBlock compte
// la hauteur des yeux à l'envers : un minerai au plafond n'est jamais « à portée », le bot creuse ou grimpe pour rien.
// Un joueur casse de la même place tout ce qu'il voit à portée de bras, passe une fois sur ce qui est tombé, puis se
// décale pour le reste (même leçon que fellTree.js pour le bois).
//
// Le filon se découvre en le vidant, par les FACES des cases ouvertes : jamais un minerai qu'on ne peut pas voir.
// Les gardes (lave, outil) et la survie sont injectées par branchMine.js et index.js.
const { Vec3 } = require('vec3');
const { swallow } = require('../swallow');
const { boundedDig } = require('../digBound');
const { waitHandFree } = require('./digRetry');
const { assessDrop } = require('./fallCheck');

const REACH = 4.5;                 // portée vanilla : de l'œil au point visé
const STAND_REACH = 4.2;           // en se plaçant : l'arrivée est à ± 0,2 du centre de la case
const EYE = 1.62;
const BREAK_GAP_MS = 250;          // 5 ticks entre deux blocs, comme un client vanilla ; l'anti-xray révèle les voisins pendant ce temps
const ORE_TRIES = 3;
const STAND_MS = 6000;             // se placer = quelques blocs (31 parties : 98 % des marches réussies durent moins de 4,4 s)
const STANDS_MAX = 12;
const MISSES_MAX = 2;              // placé, et toujours rien en vue
const CUTS_MAX = 3;                // trajets volés par la survie : à l'appelant d'attendre le calme
// Le bloc qui cache un minerai s'ouvre d'ici (31 parties : 44 filons abandonnés, 189 s de marche pour rien, souvent pour un seul bloc de pierre).
const COVER_NEAR = 3;              // sans marcher d'abord : un seul bloc, et le minerai tout près de l'œil
const COVERS_MAX = 2;              // après une marche qui n'a rien mis en vue
const OPENS_MAX = 6;               // par filon
// Une recherche de place vient d'échouer : un filon voisin ne la refait pas aussitôt (14 des 44 abandons, 65 s).
const BLIND_MS = 60000;
const BLIND_NEAR = 2;              // entre les deux minerais de départ, par axe
const BLIND_AWAY = 6;              // parti plus loin que ça : tout est à refaire
const BLIND_MAX = 8;
const VEIN_MS = 42000;             // sous la plus courte échéance des appelants (montagne, 45 s) : rien ne continue derrière eux
const LAST_PICKUP_MS = 6000;       // part gardée pour ramasser
// Une heure à tenir (`deadline`) : le coup de pioche, puis le ramassage de tout ce qui est tombé (720 filons de 50 parties, huit fois sur dix).
const DIG_MS = 1600;
const PICK_BASE_MS = 500;
const PICK_EACH_MS = 400;
const FAR = 32;                    // plus loin que ça du filon : le bot a été emmené (mort, /home)
const PICKUP_MAX = 10;
const PICKUP_GO_MS = 5000;
const PICKUP_WAIT_MS = 900;        // 10 ticks de délai de ramassage, plus la latence
const PICKUP_AGAIN_MS = 2500;      // second passage : il est à deux pas
const APPEAR_MS = 700;             // serveur chargé : l'objet est annoncé bien après le bloc (mesuré : plus de 250 ms)
const LEAN = 1.5;                  // d'une case voisine, un pas penché suffit (boîte de ramassage : 1,42)
const CLOSE = 0.9;                 // second passage : où que le bot s'arrête dans la case, l'objet est dans la boîte
const DROP_SPREAD = 3;
const DROP_FALL = 4;               // tombé plus bas : on n'y descend pas
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const DROPS = { iron: 'raw_iron', gold: 'raw_gold', coal: 'coal', diamond: 'diamond', emerald: 'emerald', redstone: 'redstone', lapis: 'lapis_lazuli' };

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _key = (c) => c.x + ',' + c.y + ',' + c.z;
const _cell = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) });
const _same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
/** La cause d'une erreur : son nom, ou son message quand ce nom n'est que « Error » (40 diamants laissés sous `dig_error:Error`). */
const errWhy = (e) => String((e && e.name !== 'Error' && e.name) || (e && e.message) || e || 'error').slice(0, 60);
/** Plein : il arrête le regard et retient un objet. Sa forme fait foi ; à défaut (vieux bouchons), sa boîte. */
const _full = (b) => !!b && (b.shapes ? b.shapes.length > 0 : b.boundingBox === 'block');

/** PUR — un coup de pioche de plus tient-il avant `until` (absent : oui), ramassage des `fallen` déjà par terre compris ? */
function digFits(now, until, fallen) {
  return !Number.isFinite(until) || now + DIG_MS + PICK_BASE_MS + PICK_EACH_MS * (fallen + 1) <= until;
}

/** Le bot sait-il viser et creuser d'une place ? (faux : vieux bouchons de test) */
function canMineInPlace(bot) {
  return !!(bot && typeof bot.dig === 'function' && bot.world && typeof bot.world.raycast === 'function' && bot.entity && bot.entity.position);
}

function eyeOf(bot) {
  const p = bot.entity.position;
  return new Vec3(p.x, p.y + (bot.entity.eyeHeight || EYE), p.z);
}

/** Les faces de `c` tournées vers l'œil et à portée, la plus proche d'abord : { dir, len } jusqu'à leur centre. */
function facesTo(c, eye, reach) {
  const faces = [];
  for (const a of ['x', 'y', 'z']) {
    const d = eye[a] - (c[a] + 0.5);
    if (Math.abs(d) <= 0.5) continue;                          // face vue par la tranche
    const to = new Vec3(c.x + 0.5, c.y + 0.5, c.z + 0.5);
    to[a] += Math.sign(d) * 0.5;
    const v = to.minus(eye);
    const len = v.norm();
    if (len > 0 && len <= reach) faces.push({ dir: v.scaled(1 / len), len });
  }
  return faces.sort((p, q) => p.len - q.len);
}

/** Distance de `eye` à la face de `c` la plus proche qu'on voit vraiment (même visée que dig 'raycast'), ou null. */
function faceInView(bot, c, eye, reach = REACH) {
  for (const { dir, len } of facesTo(c, eye, reach)) {
    const hit = bot.world.raycast(eye, dir, len + 0.5);
    if (hit && hit.position && _same(hit.position, c)) return len;
  }
  return null;
}

/** Pour chaque face de `c` à portée, les blocs pleins qui la cachent, dans l'ordre du regard. → [{ list, len }] */
function coversOf(bot, c, eye) {
  return facesTo(c, eye, REACH).map(({ dir, len }) => {
    const list = [];
    // Avec un `matcher`, le vrai lancer de rayon ne teste plus lui-même la forme des blocs traversés.
    bot.world.raycast(eye, dir, len + 0.5, (b, it) => {
      if (!(b.shapes && it && it.intersect ? it.intersect(b.shapes, b.position) : _full(b))) return false;
      if (_same(b.position, c)) return true;
      list.push(b);
      return false;
    });
    return { list, len };
  });
}

/** Ce sur quoi tombe l'objet du minerai `c` ; les blocs `gone`, qu'on aura ouverts, ne le retiennent plus. */
function below(bot, c, maxScan, gone = []) {
  const blockAt = (q) => (gone.some((b) => _same(b.position, q)) ? { name: 'air', boundingBox: 'empty' } : bot.blockAt(new Vec3(q.x, q.y, q.z)));
  return assessDrop(bot, { x: c.x, y: c.y - 1, z: c.z }, { maxScan, blockAt });
}
/** L'objet du minerai `c` se ramassera-t-il ? Posé sur du solide, pas plus de DROP_FALL sous les pieds. */
function dropsNear(bot, c, feetY, gone) {
  const d = below(bot, c, 12, gone);
  return d.surface === 'solid' && feetY - (c.y - d.depth) <= DROP_FALL;
}

/**
 * But de trajet : une case d'où au moins un de ces minerais est à portée et en vue, sans être posé dessus.
 * `opens(bloc)` : l'appelant ouvrira lui-même, une fois là, le bloc qui couvre un minerai.
 */
function standGoal(bot, ores, opens) {
  const eye = (n) => new Vec3(Math.floor(n.x) + 0.5, Math.floor(n.y) + EYE, Math.floor(n.z) + 0.5);
  const dist = (e, c) => Math.hypot(e.x - c.x - 0.5, e.y - c.y - 0.5, e.z - c.z - 0.5);
  return {
    heuristic: (n) => { const e = eye(n); return Math.max(0, Math.min(...ores.map((c) => dist(e, c))) - STAND_REACH); },
    isEnd: (n) => {
      const f = _cell(n), e = eye(n);
      const head = bot.blockAt(new Vec3(f.x, f.y + 1, f.z));
      if (head && /water|lava/.test(head.name)) return false;  // la tête sous l'eau, creuser est 5 fois plus long
      return ores.some((c) => {
        const flat = Math.abs(c.x - f.x) + Math.abs(c.z - f.z);
        if (flat === 0 && c.y < f.y) return false;
        // Contre le corps : en vue une fois la case ouverte (l'A* compte des blocs qu'il n'a pas encore creusés).
        if (flat === 1 && (c.y === f.y || c.y === f.y + 1)) return true;
        if (flat === 0 && c.y === f.y + 2) return true;
        // En diagonale au-dessous : un seul bloc peut le couvrir, au niveau des pieds.
        const lid = flat === 1 && c.y === f.y - 1 ? bot.blockAt(new Vec3(c.x, c.y + 1, c.z)) : null;
        if (lid && (!_full(lid) || opens(lid)) && dropsNear(bot, c, f.y)) return true;
        return dist(e, c) <= STAND_REACH + 0.5 && faceInView(bot, c, e, STAND_REACH) !== null;
      });
    },
    hasChanged: () => false,
    isValid: () => true,
  };
}

/** Trajet borné, coupé avec le jeton. → null (fini) ou la cause. Ne touche qu'à SON but : le verrou d'une fuite reste maître. */
async function goTo(bot, goal, ms, token) {
  const pf = bot.pathfinder;
  if (!pf || typeof pf.goto !== 'function') return 'no_pathfinder';
  const drop = () => { try { if (pf.goal === goal) pf.setGoal(null); } catch (e) { swallow('vein:drop_goal', e); } };
  return new Promise((resolve) => {
    let watch = null, timer = null;
    const end = (why) => { clearInterval(watch); clearTimeout(timer); drop(); resolve(why); };
    watch = setInterval(() => { if (token && token.cancelled) end('cancelled'); }, 200);
    timer = setTimeout(() => end('timeout'), Math.max(500, ms));
    Promise.resolve().then(() => pf.goto(goal)).then(() => end(null), (e) => end(errWhy(e)));
  });
}

const _alive = (bot, e) => e.isValid !== false && !!bot.entities && bot.entities[e.id] === e;

/** L'objet est-il dans la boîte de ramassage du joueur (élargie de 1 ; 0,5 ; 1) ? */
function inPickup(p, e) {
  const dy = e.position.y - p.y;
  return Math.abs(e.position.x - p.x) < 1.4 && Math.abs(e.position.z - p.z) < 1.4 && dy > -0.7 && dy < 2.25;
}

/** But : une case d'où l'objet se ramasse, ou presque (on se penche). Il suit l'objet, et tombe s'il est déjà en poche. */
function dropGoal(bot, e, reach = LEAN) {
  let at = e.position.clone();
  return {
    heuristic: (n) => Math.max(0, Math.hypot(Math.floor(n.x) + 0.5 - at.x, Math.floor(n.z) + 0.5 - at.z) - reach) + Math.max(0, Math.abs(n.y - at.y) - 2),
    isEnd: (n) => {
      const dy = at.y - Math.floor(n.y);
      return Math.abs(Math.floor(n.x) + 0.5 - at.x) <= reach && Math.abs(Math.floor(n.z) + 0.5 - at.z) <= reach && dy > -0.6 && dy < 2.1;
    },
    hasChanged: () => { if (e.position.distanceTo(at) < 0.6) return false; at = e.position.clone(); return true; },
    isValid: () => _alive(bot, e),
  };
}

/** `y0` : ses pieds en partant. L'objet d'un minerai du plafond est par terre à côté de lui, pas « tombé trop bas ». */
function nearestDrop(bot, cells, name, tried, y0) {
  const p = bot.entity.position;
  let best = null, bestD = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e.name !== 'item' || !e.position || e.isValid === false || tried.has(e.id)) continue;
    const d = p.distanceTo(e.position);
    if (d >= bestD || !cells.some((c) => Math.hypot(e.position.x - c.x - 0.5, e.position.z - c.z - 0.5) <= DROP_SPREAD
      && e.position.y - c.y <= 2 && Math.min(c.y, y0) - e.position.y <= DROP_FALL)) continue;
    let it = null;
    try { it = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : null; } catch (err) { it = null; }   // métadonnées pas encore là
    if (it && it.name === name) { best = e; bestD = d; }
  }
  return best;
}

function _count(bot, name) {
  try { return bot.inventory.items().reduce((s, i) => s + (i && i.name === name ? i.count : 0), 0); } catch (e) { return 0; }
}
function _bagFull(bot, name) {
  try {
    return typeof bot.inventory.emptySlotCount === 'function' && bot.inventory.emptySlotCount() === 0
      && !bot.inventory.items().some((i) => i.name === name && i.count < (i.stackSize || 64));
  } catch (e) { return false; }
}

/**
 * Passer sur ce qui est tombé des cases `cells` (minerai de `family`), au plus proche d'abord. Un objet inatteignable est laissé, il ne
 * bloque pas les autres. opts = { token, busy, stop(), until, leave, now, sleep, lava(cell) } ; `leave` : l'heure de repartir, aucun
 * second passage ne la dépasse. → objets gagnés
 */
async function collectDrops(bot, cells, family, opts = {}) {
  const { token = null, busy = null, now = Date.now, sleep = _sleep, lava = null } = opts;
  const name = DROPS[family] || family;
  const until = Number.isFinite(opts.until) ? opts.until : now() + 10000;
  const leave = Number.isFinite(opts.leave) ? Math.min(until, opts.leave) : until;
  let end = until;
  const stop = () => !!(token && token.cancelled) || now() >= end || (typeof opts.stop === 'function' && !!opts.stop());
  const before = _count(bot, name), y0 = bot.entity.position.y;
  const tried = new Set();
  let patience = APPEAR_MS;
  const boxed = (e) => inPickup(bot.entity.position, e);
  /** Le temps qu'il entre en poche ; annoncé hors de portée entre-temps, il n'y a plus rien à attendre ici. */
  const gone = async (e, ms) => { for (let k = 0; k < ms && boxed(e) && _alive(bot, e) && !stop(); k += 50) await sleep(50); };
  const push = (e) => lean(bot, e, { stop: () => stop() || !!(busy && busy()), sleep, lava });
  /**
   * ENCORE LÀ après l'attente (24/12, 47 parties : un fer sur quatre cassé seul et laissé). Le client le croit là où il est NÉ jusqu'à ce
   * que le serveur corrige, une fois par seconde ; il a roulé. Sa place est relue : un pas vers lui, et s'il est plus loin on va dessus.
   */
  const again = async (e, at, err) => {
    const moved = e.position.distanceTo(at) >= 0.6;
    if (!moved && /no ?path|timeout|to+ long/i.test(err || '')) return;                            // aucun chemin n'y mène
    if (_bagFull(bot, name) || now() + PICK_BASE_MS + PICK_EACH_MS > leave || (lava && lava(_cell(e.position)))) return;
    if (!(await waitHandFree(bot, { token, busy }))) return;
    end = leave;
    if (moved || boxed(e)) await push(e);                       // sinon on vient de se pencher vers lui, pour rien
    if (_alive(bot, e) && !boxed(e) && !stop()) await goTo(bot, dropGoal(bot, e, CLOSE), Math.min(PICKUP_AGAIN_MS, end - now()), token);
    await gone(e, 400);
    end = until;
  };
  while (tried.size < PICKUP_MAX && !stop() && !_bagFull(bot, name)) {
    const e = nearestDrop(bot, cells, name, tried, y0);
    if (!e && !tried.size && (patience -= 50) >= 0) { await sleep(50); continue; }   // rien vu encore : il arrive
    if (!e) break;
    if (!(await waitHandFree(bot, { token, busy }))) continue;
    tried.add(e.id);
    const at = e.position.clone();
    const err = boxed(e) ? null : await goTo(bot, dropGoal(bot, e), Math.min(PICKUP_GO_MS, until - now()), token);
    if (boxed(e)) await gone(e, PICKUP_WAIT_MS);
    else if (_alive(bot, e)) { await push(e); await gone(e, 400); }
    if (_alive(bot, e) && !stop()) await again(e, at, err);
  }
  return Math.max(0, _count(bot, name) - before);
}

/**
 * L'objet est à un cheveu de la boîte : un pas vers lui, accroupi (aucun bord ne fait tomber). Il y est déjà sans entrer en poche : il
 * n'est pas où on le croit, le même pas, jusqu'à ce que sa place soit corrigée.
 */
async function lean(bot, e, { stop, sleep, lava }) {
  const p = bot.entity.position, dy = e.position.y - p.y;
  if (typeof bot.setControlState !== 'function' || (bot.pathfinder && bot.pathfinder.goal)) return;   // un autre tient la marche
  if (Math.abs(e.position.x - p.x) > LEAN + 0.4 || Math.abs(e.position.z - p.z) > LEAN + 0.4 || (lava && lava(_cell(p)))) return;
  if (!(dy > -0.7 && dy < 2.25)) return;                       // au fond d'un trou : se pencher n'y change rien
  const was = inPickup(p, e);
  try {
    Promise.resolve(bot.lookAt(e.position)).catch((err) => swallow('vein:lean', err));
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    for (let k = 0; k < 12 && _alive(bot, e) && inPickup(bot.entity.position, e) === was && !stop(); k++) await sleep(50);
  } catch (err) { swallow('vein:lean', err); }
  finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
}

/** La dernière recherche de place ratée tout près du minerai `c`, il y a peu et sans être reparti depuis, ou null. */
function blindAt(bot, c, t) {
  const near = (b) => t - b.t < BLIND_MS && Math.max(Math.abs(b.x - c.x), Math.abs(b.y - c.y), Math.abs(b.z - c.z)) <= BLIND_NEAR
    && bot.entity.position.distanceTo(b.from) <= BLIND_AWAY;
  return (bot._mcaBlind || []).filter(near).pop() || null;
}
function markBlind(bot, c, why, t) {
  const b = { x: c.x, y: c.y, z: c.z, t, why, from: bot.entity.position.clone() };
  bot._mcaBlind = (bot._mcaBlind || []).concat(b).slice(-BLIND_MAX);
}

/**
 * Vide le filon qui commence en `start`. o = { family, sameVein(nom), clearLava(cell) → sec ?, lava(cell), equip(bloc), canHarvest(bloc),
 *   noTool(bloc), repick() (async, refaire une pioche), capped(), busy(), guard(cell) → il s'est passé quelque chose, emit, maxVein, maxMs, deadline,
 *   standMs (borne d'un trajet pour se placer), now, sleep }.
 * `deadline` : l'heure de repartir ; il ne casse que ce qu'il a le temps de ramasser avant (dixv1 : huit fers cassés, aucun en poche).
 * → { dug, got, stands, opened, left, why, … } ; `dug` = cassés et relus, `opened` = blocs ouverts pour découvrir un minerai, `why` = ce qui l'a
 * arrêté ou lui a fait laisser un minerai, `cuts` = trajets volés par la survie, `again` = 1 : une recherche venait d'échouer ici, il n'a pas
 * remarché. Trace `vein_mined`, avec `from`, la case des pieds au début.
 */
async function mineVein(bot, start, token, o) {
  const { now = Date.now, sleep = _sleep, busy = null, guard = null, maxVein = 64 } = o;
  const t0 = now();
  const endAt = t0 + (o.maxMs || VEIN_MS);
  const digUntil = Math.min(endAt - LAST_PICKUP_MS, Number.isFinite(o.deadline) ? o.deadline - DIG_MS - PICK_BASE_MS - PICK_EACH_MS : Infinity);
  const gen = bot._mcaVeinGen = (bot._mcaVeinGen || 0) + 1;    // un nouvel appel arrête celui que son appelant a laissé expirer
  const name = DROPS[o.family] || o.family;
  const had = _count(bot, name);
  const r = { dug: 0, got: 0, stands: 0, opened: 0, left: 0, why: 'done', dig_ms: 0, walk_ms: 0, pick_ms: 0, wait_ms: 0 };
  const p0 = _cell(bot.entity.position);
  const cells = new Map();
  const at = (c) => bot.blockAt(new Vec3(c.x, c.y, c.z));
  const isVein = (b) => !!b && o.sameVein(b.name);
  const timed = async (field, fn) => { const t = now(); try { return await fn(); } finally { r[field] += now() - t; } };
  // Arrêt net (rien n'est ramassé) ou fin du creusage (il reste le temps de ramasser : `token.grab` tient encore).
  const grab = (token && token.grab) || token;
  const lost = () => {
    if (grab && grab.cancelled) return 'cancelled';
    if (bot._mcaVeinGen !== gen) return 'superseded';
    if (bot.health <= 0) return 'dead';
    const p = bot.entity && bot.entity.position;
    return !p || Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z) > FAR ? 'displaced' : null;
  };
  const cut = () => lost() || (r.why === 'no_tool' ? 'no_tool'                      // le même outil pour tout le filon : inutile d'essayer les autres
    : token && token.cancelled ? 'enough' : now() >= digUntil || !digFits(now(), o.deadline, fresh.length) ? 'timeout' : r.dug >= maxVein ? 'max_vein' : o.capped && o.capped() ? 'capped' : null);

  /** Relit le filon : les voisins par les faces d'une case ouverte, ou d'un minerai s'ils sont eux-mêmes en vue. → ce qui reste */
  const scan = () => {
    const list = [...cells.values()], eye = eyeOf(bot);
    for (let i = 0; i < list.length; i++) {                    // la liste grandit en marchant
      const c = list[i];
      if (c.state === 'ore' && at(c) && !isVein(at(c))) c.state = 'open';
      if (c.state === 'left') continue;
      for (const [dx, dy, dz] of FACES) {
        const q = { x: c.x + dx, y: c.y + dy, z: c.z + dz, state: 'ore', tries: 0 };
        if (cells.has(_key(q)) || !isVein(at(q)) || (c.state === 'ore' && faceInView(bot, q, eye) === null)) continue;
        cells.set(_key(q), q);
        list.push(q);
      }
    }
    return list.filter((c) => c.state === 'ore');
  };
  /** Le prochain à casser d'ici : le voisin du dernier, celui qui porte le bot après les autres. */
  const pick = (ores) => {
    const eye = eyeOf(bot), feet = _cell(bot.entity.position);
    let best = null, bestS = Infinity;
    for (const c of ores) {
      const d = faceInView(bot, c, eye);
      if (d === null) continue;
      const under = c.x === feet.x && c.z === feet.z && c.y === feet.y - 1;
      if (under && !(below(bot, c, 2).surface === 'solid')) continue;    // un trou dessous : on le prendra d'à côté
      const s = (last ? Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z) : d) + (under ? 100 : 0);
      if (s < bestS) { best = c; bestS = s; }
    }
    return best;
  };
  let last = null, fresh = [], misses = 0, stuck = null, digErr = null;

  const tried = new Set();                                     // les blocs à ouvrir, un essai chacun
  /** Ce bloc peut-il être ouvert ? La garde des trajets (liquides, gravier au-dessus, coffres, zones protégées), et pas de lave contre lui. */
  const opens = (b) => {
    if (tried.size >= OPENS_MAX || tried.has(_key(b.position)) || isVein(b) || (o.lava && o.lava(b.position))) return false;
    const mv = bot.pathfinder && bot.pathfinder.movements;
    return !(mv && typeof mv.safeToBreak === 'function') || !!mv.safeToBreak(b);
  };
  /** Le bloc à casser d'ici pour découvrir un minerai connu, ou null : par la face la moins bouchée, puis la plus proche. */
  const cover = (ores) => {
    const eye = eyeOf(bot), feet = _cell(bot.entity.position), floor = { x: feet.x, y: feet.y - 1, z: feet.z };
    // Le premier s'ouvre d'ici (jamais celui qui porte le bot), les suivants s'ouvriront ou sont du filon, et l'objet ne sera pas perdu.
    const usable = (c, list) => list.length > 0 && list.length <= (misses ? COVERS_MAX : 1)
      && !_same(list[0].position, floor) && list.every((b, i) => opens(b) || (i > 0 && isVein(b)))
      && faceInView(bot, list[0].position, eye) !== null && dropsNear(bot, c, feet.y, list);
    const views = [];
    for (const c of ores) {
      if (!misses && eye.distanceTo(new Vec3(c.x + 0.5, c.y + 0.5, c.z + 0.5)) > COVER_NEAR) continue;
      for (const v of coversOf(bot, c, eye)) if (usable(c, v.list)) views.push(v);
    }
    views.sort((p, q) => p.list.length - q.list.length || p.len - q.len);
    return views.length ? views[0].list[0] : null;
  };

  /** Un coup de pioche borné sur la case `c`, si `is` y reconnaît encore le bloc. `digErr` : pourquoi il n'a rien donné. */
  const strike = async (c, is) => {
    for (let k = 0; k < 16 && bot.entity.onGround === false && !bot.entity.isInWater; k++) await sleep(50);   // en l'air, 5 fois plus long
    const b = at(c);
    if (!is(b)) return false;
    digErr = null;
    const d = await boundedDig(bot, b, { token, dig: (q) => bot.dig(q, false, 'raycast'), onError: (e) => { digErr = errWhy(e); swallow('vein:dig', e); } });
    if (!d.ok && !digErr) digErr = 'dig_' + d.reason;
    await sleep(BREAK_GAP_MS);
    return true;
  };
  const openOne = async (lid) => {
    const c = lid.position;
    tried.add(_key(c));
    await o.equip(at(c));
    if (!o.canHarvest(at(c))) return;                                               // à mains nues, 7,5 s de pierre
    if (!(await strike(c, _full))) return;
    if (!_full(at(c))) r.opened++;
    else if (busy && busy()) tried.delete(_key(c));                                 // coupé par la survie : pas un essai
  };
  const leave = (c, why) => { c.state = 'left'; r.why = why; };
  const digOne = async (c) => {
    if (below(bot, c, 12).surface === 'lava') return leave(c, 'lava');              // l'objet y brûlerait
    if (!(await o.clearLava(c))) return leave(c, 'lava');
    await o.equip(at(c));
    // Cassée en ouvrant la route : on en refait une ici (dixs1/NethBot3, 33 s de trajet, 8 fers à deux blocs, reparti vers un autre filon).
    if (!o.canHarvest(at(c)) && o.repick && !r.repick) { r.repick = 1; if (await o.repick()) await o.equip(at(c)); }
    if (!o.canHarvest(at(c))) { leave(c, 'no_tool'); o.noTool(at(c)); return; }
    if (!(await strike(c, isVein))) return;
    if (!isVein(at(c))) { r.dug++; c.state = 'open'; last = c; fresh.push(c); return; }
    if (!(busy && busy()) && ++c.tries >= ORE_TRIES) leave(c, digErr || 'dig_no_effect');   // coupé par la survie : pas un essai
  };
  const pickup = () => timed('pick_ms', () => {
    const from = fresh;
    fresh = [];
    return collectDrops(bot, from, o.family, { token: grab, busy, stop: lost, until: endAt, leave: o.deadline, now, sleep, lava: o.lava });
  });

  try {
    cells.set(_key(start), { x: start.x, y: start.y, z: start.z, state: 'ore', tries: 0 });
    for (;;) {
      const why = cut();
      if (why === 'timeout' && o.deadline && fresh.length && !lost()) { await pickup(); continue; }   // ramassé plus vite que prévu : encore un, s'il tient
      if (why) { r.why = why; break; }
      if (!(await timed('wait_ms', () => waitHandFree(bot, { token, busy }))) || lost()) continue;
      if (guard && await timed('wait_ms', () => guard(start))) continue;
      const ores = scan();
      const c = pick(ores);
      if (c) misses = 0;
      const lid = c || fresh.length ? null : cover(ores);                          // un joueur casse le bloc qui gêne, d'où il est
      if (c || lid) {
        if (bot.pathfinder && bot.pathfinder.goal) bot.pathfinder.setGoal(null);     // reste d'une approche : on creuse sur place
        await timed('dig_ms', () => (c ? digOne(c) : openOne(lid)));
        continue;
      }
      if (fresh.length) { await pickup(); continue; }                              // il rapproche du reste du filon
      if (!ores.length) break;
      if (stuck || misses >= MISSES_MAX || r.stands >= STANDS_MAX) {
        r.why = stuck || 'hidden';
        if (stuck && !r.dug) markBlind(bot, start, stuck, now());
        break;
      }
      const blind = blindAt(bot, start, now());
      if (blind) { r.why = blind.why; r.again = 1; break; }
      misses++;
      r.stands++;
      const err = await timed('walk_ms', () => goTo(bot, standGoal(bot, ores, opens), Math.min(o.standMs || STAND_MS, digUntil - now()), token));
      if (/^(GoalChanged|PathStopped)$/.test(err)) {           // but pris par une fuite ou un duel : la place n'y est pour rien
        misses--;
        if ((r.cuts = (r.cuts || 0) + 1) < CUTS_MAX) continue;
        r.why = 'interrupted';
        break;
      }
      // Aucune place trouvée : il n'en cherche pas d'autre, mais prend ce qui est en vue d'ici, ou derrière deux blocs au plus.
      stuck = /no ?path/i.test(err) ? 'no_path' : /timeout|to+ long/i.test(err) ? 'unreachable' : null;
    }
    if (fresh.length && !lost()) await pickup();
  } finally {
    r.left = [...cells.values()].filter((c) => c.state !== 'open').length;
    r.got = Math.max(0, _count(bot, name) - had);
    r.ms = now() - t0;
    if (o.emit) o.emit({ type: 'vein_mined', ore: o.family, ...r, x: start.x, y: start.y, z: start.z, from: [p0.x, p0.y, p0.z] });
  }
  return r;
}

module.exports = { mineVein, collectDrops, standGoal, dropGoal, faceInView, inPickup, canMineInPlace, digFits, VEIN_MS, REACH, BREAK_GAP_MS };
