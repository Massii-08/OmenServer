'use strict';
// Lieux de MORT RÉPÉTÉE (chutes dans un ravin, morts ENVIRONNEMENTALES sans mob) — run réel :
// un bot est mort 7 fois en 12 min AU MÊME ENDROIT. `_escapeOnSpawn` (index.js, sur bursts de
// morts rapprochées) éloigne le bot AU RESPAWN, mais le planner re-cible ensuite la même zone
// (son chantier y est) et il y retourne mourir : l'anti-camping traite le SYMPTÔME (le point de
// spawn), pas la CAUSE (le choix de cible du tour suivant). Ce module donne aux ÉLECTEURS DE
// CIBLE (câblage hors périmètre de ce module — cf. rapport de livraison) une mémoire de session
// des lieux mortels à consulter AVANT de s'y diriger.
//
// DISTINCT de `deathzones.js` (bannit des CAMPS DE COMBAT sur des alertes « mort IMMINENTE »,
// avant que la mort n'arrive) : ici on compte des MORTS RÉELLES (`bot.on('death')`), toute cause
// confondue — le signal qui a motivé la demande est environnemental (chute), mais le module ne
// discrimine pas la cause : `noteDeath` s'appelle une fois par event 'death', point final. Les
// deux modules sont complémentaires, pas redondants.
//
// Modèle : `memory.js` pour la forme (factory à état fermé, horloge injectable `opts.now`,
// pattern déjà éprouvé pour une mémoire de session qui s'oublie au respawn — très bien, la carte
// des dangers se réapprend) ; `workDrown.js` pour le fond (rayon + fenêtre + TTL + rafraîchissement,
// même famille de problème que « chantier adjacent à un aquifère », ici généralisé à TOUTE mort
// répétée au même endroit, pas seulement la noyade).
//
// Module PUR : zéro I/O, zéro require de mineflayer, testable sans client Minecraft.

const RADIUS = 16;                  // « le même endroit » — XZ seulement (la mort tombe, la chute varie en Y)
const WINDOW_MS = 15 * 60 * 1000;   // 2 morts DANS cette fenêtre l'une de l'autre → spot prouvé mortel
const TTL_MS = 30 * 60 * 1000;      // un ban expire SANS nouvelle mort dedans (le terrain peut changer/être réparé)
const THRESHOLD = 2;                // 2 morts proches suffisent (la 1ère = accident isolé toléré, cf. workDrown)
const MAX_DEATHS = 50;              // cap du journal brut des morts récentes (évince la plus ancienne)
const MAX_BANS = 20;                // cap des spots bannis actifs (évince le plus ancien)

// NIDS DE MONSTRES (23/12, carteC7/NethBot2 : quatre morts en 11 min entre (51,-3,69) et (41,-14,88), dont trois ramené
// là par son propre /home work). Le ban ci-dessus attend DEUX morts à 16 blocs ; ici une seule mort suffit, ou une
// fuite devant 3 monstres. La distance compte la hauteur : une mort en surface ne ferme pas la mine dessous.
const NEST_RADIUS = 24;
const NEST_MERGE = 12;                       // re-mort à deux pas : le même nid, prolongé
const NEST_TTL_MS = 30 * 60 * 1000;
const NEST_SURFACE_TTL_MS = 10 * 60 * 1000;  // le jour nettoie
const NEST_MOBS = 3;                         // fuir devant autant de monstres = un nid
// Simple fuite, personne n'est mort : plus petit, plus court, et ignoré par un bot en armure et en forme (`brave`), car les
// grottes à fer sont là où sont les monstres. Une mort ferme le lieu à tous, armure ou pas (carteC2/NethBot1 : 4 pièces
// et 20 PV, re-tué sur place 30 s après).
const NEST_FLED_RADIUS = 16;
const NEST_FLED_TTL_MS = 10 * 60 * 1000;
const MAX_NESTS = 12;

function _finite(n) { return typeof n === 'number' && Number.isFinite(n); }
function _dist(ax, az, bx, bz) { return Math.hypot(ax - bx, az - bz); }
/** Distance d'un nid à un point ; hauteur inconnue d'un côté → à plat. */
function _nestDist(n, x, y, z) { return Math.hypot(n.x - x, _finite(n.y) && _finite(y) ? n.y - y : 0, n.z - z); }
const _fled = (n) => !!n.why && n.why !== 'death';
const _nestTtl = (n) => (_fled(n) ? NEST_FLED_TTL_MS : n.surface ? NEST_SURFACE_TTL_MS : NEST_TTL_MS);
const _nestRadius = (n) => (_fled(n) ? NEST_FLED_RADIUS : NEST_RADIUS);

const CAPS = [{ dx: 1, dz: 0 }, { dx: 0, dz: 1 }, { dx: -1, dz: 0 }, { dx: 0, dz: -1 }];
/** PUR — marches d'un escalier (un bloc en avant, un bloc plus bas) à portée d'un nid. */
function stairInNests({ from, toY, dir, nests }) {
  const X = Math.floor(from.x); const Y = Math.floor(from.y); const Z = Math.floor(from.z);
  let hits = 0;
  for (let k = 1; k <= Y - toY; k++) {
    if (nests.some((n) => _nestDist(n, X + dir.dx * k, Y - k, Z + dir.dz * k) <= _nestRadius(n))) hits++;
  }
  return hits;
}
/** PUR — le cap à prendre pour descendre de `from` à `toY` sans longer un nid, ou null si le cap `dir` convient déjà. */
function stairHeading({ from, toY, dir, nests } = {}) {
  if (!from || !_finite(from.x) || !_finite(from.y) || !_finite(from.z) || !_finite(toY) || !dir || !nests || !nests.length) return null;
  const cur = stairInNests({ from, toY, dir, nests });
  if (!cur) return null;
  const best = CAPS.map((c) => ({ c, hits: stairInNests({ from, toY, dir: c, nests }) })).sort((a, b) => a.hits - b.hits)[0];
  return best.hits < cur ? { dx: best.c.dx, dz: best.c.dz } : null;
}

/**
 * Mémoire de session des lieux de mort répétée (aucune persistance disque — se réapprend au
 * respawn/process suivant, comme `deathzones.js`).
 *
 * @param {object} [opts]
 * @param {function():number} [opts.now]      horloge injectable, défaut Date.now (tests déterministes)
 * @param {number} [opts.radius]     défaut RADIUS (16, blocs, XZ)
 * @param {number} [opts.windowMs]   défaut WINDOW_MS (15 min)
 * @param {number} [opts.ttlMs]      défaut TTL_MS (30 min)
 * @param {number} [opts.threshold]  défaut THRESHOLD (2)
 * @param {number} [opts.maxDeaths]  défaut MAX_DEATHS (50)
 * @param {number} [opts.maxBans]    défaut MAX_BANS (20)
 * @returns {{noteDeath, isBanned, nearestBanDist, spots, noteNest, nestAt, nests, addNests}}
 */
function createDeathSpots(opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const radius = _finite(opts.radius) ? opts.radius : RADIUS;
  const windowMs = _finite(opts.windowMs) ? opts.windowMs : WINDOW_MS;
  const ttlMs = _finite(opts.ttlMs) ? opts.ttlMs : TTL_MS;
  const threshold = _finite(opts.threshold) ? opts.threshold : THRESHOLD;
  const maxDeaths = _finite(opts.maxDeaths) ? opts.maxDeaths : MAX_DEATHS;
  const maxBans = _finite(opts.maxBans) ? opts.maxBans : MAX_BANS;

  let deaths = []; // journal brut, cap maxDeaths, ordre = ordre d'arrivée : [{x,y,z,at}]
  let bans = [];   // spots bannis actifs, cap maxBans : [{x,z,bannedAt,lastDeathAt}]
  let nests = [];  // nids vivants, cap MAX_NESTS : [{x,y,z,at,why,surface}]

  function _liveBan(b, t) { return (t - b.lastDeathAt) <= ttlMs; }

  /** Purge les bans dont le TTL est dépassé, puis cape par nombre (évince les plus anciens créés). */
  function _pruneBans(t) {
    bans = bans.filter((b) => _liveBan(b, t));
    if (bans.length > maxBans) bans = bans.slice(bans.length - maxBans);
  }

  function _liveNests(t) {
    nests = nests.filter((n) => t - n.at < _nestTtl(n));
    return nests;
  }
  /** Ajoute ou prolonge ; rend true si c'est un lieu de plus. La mort remplace les fuites du même endroit, pas l'inverse. */
  function _putNest(n) {
    const here = nests.filter((o) => _nestDist(o, n.x, n.y, n.z) <= NEST_MERGE && !!o.surface === !!n.surface);
    const same = here.find((o) => _fled(o) === _fled(n));
    if (same) { if (n.at > same.at) same.at = n.at; return false; }
    if (!_fled(n)) nests = nests.filter((o) => !here.includes(o));
    nests.push(n);
    const end = (o) => o.at + _nestTtl(o);
    if (nests.length > MAX_NESTS) nests = nests.slice().sort((a, b) => end(a) - end(b)).slice(nests.length - MAX_NESTS);
    return !(_fled(n) && here.length);
  }

  return {
    /** Un nid ici : mort (`why: 'death'`) ou fuite devant ≥ NEST_MOBS monstres. → { ok, fresh } ; fresh = pas encore connu. */
    noteNest(p) {
      if (!p || !_finite(p.x) || !_finite(p.y) || !_finite(p.z)) return { ok: false, fresh: false };
      const t = now();
      _liveNests(t);
      return { ok: true, fresh: _putNest({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), at: t, why: p.why || 'death', surface: !p.underground }) };
    },

    /** Le nid le plus proche qui couvre ce point, ou null. `brave` (en armure, en forme) : les simples fuites ne comptent pas. */
    nestAt(x, y, z, { brave = false } = {}) {
      if (!_finite(x) || !_finite(z)) return null;
      let best = null; let bestD = Infinity;
      for (const n of _liveNests(now())) {
        if (brave && _fled(n)) continue;
        const d = _nestDist(n, x, y, z);
        if (d <= _nestRadius(n) && d < bestD) { best = n; bestD = d; }
      }
      return best ? Object.assign({}, best) : null;
    },

    /** Copie des nids vivants (mémo de base, présence d'équipe) ; `brave` comme ci-dessus. */
    nests({ brave = false } = {}) { return _liveNests(now()).filter((n) => !(brave && _fled(n))).map((n) => Object.assign({}, n)); },

    /** Nids d'un équipier ou d'avant un redémarrage, avec leur âge d'origine. → ceux qu'on ne connaissait pas. */
    addNests(list) {
      const t = now();
      _liveNests(t);
      return (Array.isArray(list) ? list : []).filter((n) => {
        if (!n || !_finite(n.x) || !_finite(n.z) || !_finite(n.at) || t - n.at >= _nestTtl(n)) return false;
        return _putNest({ x: n.x, y: _finite(n.y) ? n.y : null, z: n.z, at: Math.min(n.at, t), why: String(n.why || 'death'), surface: !!n.surface });
      });
    },

    /**
     * Enregistre une mort à (x,y,z) — coords arrondies à l'entier. Si ≥`threshold` morts sont
     * tombées à ≤`radius` l'une de l'autre en ≤`windowMs`, le spot devient BANNI. Une mort dans
     * un ban déjà actif le RAFRAÎCHIT (repousse son expiration) sans émettre un nouveau ban.
     * @returns {{ok:boolean, banned?:boolean, newlyBanned?:boolean, x?:number, z?:number}}
     *          ok=false = entrée ignorée (coords non finies), rien n'a été enregistré.
     */
    noteDeath(x, y, z) {
      if (!_finite(x) || !_finite(z)) return { ok: false };
      const t = now();
      const rx = Math.round(x);
      const rz = Math.round(z);
      const ry = _finite(y) ? Math.round(y) : null;

      deaths.push({ x: rx, y: ry, z: rz, at: t });
      if (deaths.length > maxDeaths) deaths = deaths.slice(deaths.length - maxDeaths);

      _pruneBans(t);
      const existing = bans.find((b) => _dist(b.x, b.z, rx, rz) <= radius);
      if (existing) {
        existing.lastDeathAt = t; // rafraîchissement : le TTL repart de maintenant, l'ancre ne bouge pas
        return { ok: true, banned: true, newlyBanned: false, x: existing.x, z: existing.z };
      }

      // Pas de ban actif ici : cette mort forme-t-elle un NOUVEAU cluster avec des morts
      // récentes (le journal brut, pas seulement les bans) ? Ancré sur CETTE mort (la plus
      // récente du cluster) — simple et déterministe, pas de calcul de centroïde.
      const nearbyRecent = deaths.filter((d) => (t - d.at) <= windowMs && _dist(d.x, d.z, rx, rz) <= radius);
      if (nearbyRecent.length >= threshold) {
        bans.push({ x: rx, z: rz, bannedAt: t, lastDeathAt: t });
        if (bans.length > maxBans) bans = bans.slice(bans.length - maxBans);
        return { ok: true, banned: true, newlyBanned: true, x: rx, z: rz };
      }
      return { ok: true, banned: false, newlyBanned: false, x: rx, z: rz };
    },

    /** true si (x,z) est à ≤ `radius` d'un spot encore banni (TTL non expiré). */
    isBanned(x, z) {
      if (!_finite(x) || !_finite(z)) return false;
      const t = now();
      return bans.some((b) => _liveBan(b, t) && _dist(b.x, b.z, x, z) <= radius);
    },

    /**
     * Distance (blocs) au ban actif le plus proche — Infinity si aucun ban vivant.
     * PAS gated par `radius` : un électeur de cible veut souvent COMPARER des candidats
     * (préférer le plus loin d'un spot mortel), pas juste écarter ceux qui sont dedans.
     */
    nearestBanDist(x, z) {
      if (!_finite(x) || !_finite(z)) return Infinity;
      const t = now();
      let best = Infinity;
      for (const b of bans) {
        if (!_liveBan(b, t)) continue;
        const d = _dist(b.x, b.z, x, z);
        if (d < best) best = d;
      }
      return best;
    },

    /** Liste des bans actifs (TTL non expiré) — pour events/debug. Non mutant. */
    spots() {
      const t = now();
      return bans.filter((b) => _liveBan(b, t))
        .map((b) => ({ x: b.x, z: b.z, bannedAt: b.bannedAt, lastDeathAt: b.lastDeathAt }));
    },
  };
}

module.exports = {
  createDeathSpots, stairHeading, stairInNests,
  NEST_RADIUS, NEST_TTL_MS, NEST_SURFACE_TTL_MS, NEST_FLED_RADIUS, NEST_FLED_TTL_MS, NEST_MOBS, MAX_NESTS,
  RADIUS, WINDOW_MS, TTL_MS, THRESHOLD, MAX_DEATHS, MAX_BANS,
};
