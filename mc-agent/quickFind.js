'use strict';
// LIRE LES BLOCS SANS LES FABRIQUER (24/12). Avant chaque départ, relire le fer en vue coûtait une seconde (279 choix : 1,07 s + 34 µs
// par case de trajet), programme figé : ni marche, ni bouclier. `bot.findBlocks` (mineflayer 4.37) fabrique un objet Block, avec biome et
// lumière, pour les 4 096 cases de toute section dont la palette contient le bloc cherché ; sous 64 l'anti-xray y laisse le fer qu'il
// cache. Et une section d'un seul bloc n'a pas de palette : il lit donc aussi en entier tout l'air au-dessus du sol.
// Ici on lit les numéros d'état dans les sections. Même réponse que mineflayer, au bloc et à l'ordre près (quickFind.test.js, et 52 vrais
// départs sur quatre cartes : 780 000 blocs fabriqués et 840 ms par relevé, contre 45 blocs et 8 ms une fois le code chaud).
let vec3 = null; let Octahedron = null;
try { vec3 = require('vec3'); Octahedron = require('prismarine-world').iterators.OctahedronIterator; } catch (e) { Octahedron = null; }   // absent : mineflayer répond comme avant

const _tables = new WeakMap();                       // registre → { clé: table par numéro d'état }

/** Table par numéro d'état : 1 pour ceux dont le bloc passe `test`. Calculée une fois par registre et par clé. */
function stateTable(registry, key, test) {
  let t = _tables.get(registry);
  if (!t) _tables.set(registry, t = new Map());
  let f = t.get(key);
  if (!f) {
    const kinds = registry.blocksByStateId; const all = Object.keys(kinds).map(Number);
    f = new Uint8Array(all.reduce((m, s) => Math.max(m, s), 0) + 1);
    for (const s of all) if (kinds[s] && test(kinds[s])) f[s] = 1;
    if (t.size >= 200) t.clear();                    // 28 Ko pièce
    t.set(key, f);
  }
  return f;
}

/** Ce bot se lit-il par sections ? (monde de mineflayer, 1.18 et plus ; un bot d'essai réduit à `blockAt` : non) */
function readable(bot) {
  return !!(bot && bot.world && typeof bot.world.getColumn === 'function' && bot.registry && bot.registry.blocksByStateId && bot.game && Number.isFinite(bot.game.minY));
}

/** Lecture directe, à refaire à chaque passe : (x, y, z) entiers → numéro d'état, null si le tronçon n'est pas chargé. Ou null : pas lisible ainsi. */
function stateReader(bot) {
  if (!readable(bot)) return null;
  const low = bot.game.minY >> 4; let cx = NaN; let cz = NaN; let sections = null;
  return (x, y, z) => {
    if (x >> 4 !== cx || z >> 4 !== cz) { cx = x >> 4; cz = z >> 4; const c = bot.world.getColumn(cx, cz); sections = c ? c.sections : null; }
    if (!sections) return null;
    const s = sections[(y >> 4) - low];
    return s ? s.data.get((y & 15) << 8 | (z & 15) << 4 | (x & 15)) : 0;
  };
}

/** Table des états de ces blocs-là, donnés par numéro. */
function wantTable(bot, ids) { return stateTable(bot.registry, [...ids].sort((a, b) => a - b).join(), (b) => ids.includes(b.id)); }

const _hits = new Uint8Array(4096);
/**
 * Les cases voulues d'une section : 1 en y << 8 | z << 4 | x. null : aucune. Le tableau ressert à l'appel suivant.
 * Les numéros sont rangés par mots de 64 bits (prismarine-chunk, BitArrayNoSpan) : dépliés mot par mot, dix fois plus vite que `get` case par case.
 */
function wantedCells(sec, want) {
  const d = sec.data; const names = d.palette;
  if (d.value !== undefined) return want[d.value] ? _hits.fill(1) : null;           // un seul bloc partout
  if (names && !names.some((s) => want[s])) return null;
  let n = 0; _hits.fill(0);
  const bits = d.data;
  if (!bits || !(bits.data instanceof Uint32Array) || !(bits.valuesPerLong > 0)) {   // rangée autrement : par la bibliothèque
    for (let i = 0; i < 4096; i++) if (want[d.get(i)]) { _hits[i] = 1; n++; }
    return n ? _hits : null;
  }
  const ok = names ? names.map((s) => want[s]) : want; const { data, bitsPerValue: b, valuesPerLong: per, valueMask: mask } = bits;
  for (let i = 0, w = 0; i < 4096; w += 2) {
    const lo = data[w]; const hi = data[w + 1];
    for (let j = 0, s = 0; j < per && i < 4096; j++, i++, s += b) {
      if (ok[(s >= 32 ? hi >>> (s - 32) : s + b > 32 ? lo >>> s | hi << (32 - s) : lo >>> s) & mask]) { _hits[i] = 1; n++; }
    }
  }
  return n ? _hits : null;
}

const _gap = (s, v) => Math.max(s * 16 - v, v - (s * 16 + 15), 0);

/** `bot.findBlocks` pour une recherche par numéros de blocs : mêmes sections, même arrêt, même tri. null : à mineflayer de répondre. */
function quickBlocks(bot, options) {
  const r = options.maxDistance || 16; const count = options.count || 1; const ids = [].concat(options.matching);
  if (!Octahedron || !readable(bot) || options.useExtraInfo || !ids.length || ids.some((i) => typeof i !== 'number')) return null;
  const want = wantTable(bot, ids);
  const point = (options.point || bot.entity.position).floored();
  const low = bot.game.minY >> 4; const levels = bot.game.height >> 4;
  const start = vec3(point.x >> 4, point.y >> 4, point.z >> 4); const it = new Octahedron(start, Math.ceil((r + 8) / 16));
  const seen = new Set(); const out = []; let layer = 0;
  for (let q = start; q; q = it.next()) {
    const c = bot.world.getColumn(q.x, q.z); const sy = q.y - low; const k = q.x + ',' + q.y + ',' + q.z;
    if (c && sy >= 0 && sy < levels && !seen.has(k)) {
      seen.add(k);
      const hits = c.sections[sy] && Math.hypot(_gap(q.x, point.x), _gap(q.y, point.y), _gap(q.z, point.z)) <= r + 1 && wantedCells(c.sections[sy], want);
      // Dans l'ordre où mineflayer les lit (x, puis y, puis z) : c'est lui qui départage deux blocs à la même distance.
      if (hits) for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) {
        if (hits[y << 8 | z << 4 | x] !== 1) continue;
        const at = vec3(q.x * 16 + x, q.y * 16 + y, q.z * 16 + z);
        if (at.distanceTo(point) <= r) out.push(at);
      }
    }
    if (layer !== it.apothem && out.length >= count) break;                         // une couche commencée se finit : un bloc plus proche peut y être
    layer = it.apothem;
  }
  return out.sort((a, b) => a.distanceTo(point) - b.distanceTo(point)).slice(0, count);
}

module.exports = { quickBlocks, stateReader, stateTable, wantTable, wantedCells };
