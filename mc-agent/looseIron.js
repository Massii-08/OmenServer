'use strict';
// LE FER RESTÉ PAR TERRE (24/12). 50 parties : 4,2 fers cassés et jamais ramassés par partie (un rendez-vous, un duel, l'heure de revenir au
// four, l'objet tombé trois étages plus bas). dixv1/NethBot1 : huit fers à 27 blocs, et il part en miner d'autres à 33.
// Un objet tient cinq minutes : c'est la grappe la moins chère qui soit, un trajet et pas un coup de pioche. Module PUR.

const LIVE_MS = 285000;            // cinq minutes, moins le temps d'y arriver
const NEAR = 14;                   // de là, le client voit l'objet : absent, il a brûlé, coulé ou fondu dans la pile d'à côté
const BLIND_MS = 2000;             // le temps que les objets d'alentour arrivent (il vient d'être téléporté)
const PILE = 5;                    // un même tas
const TRIES = 2;
const CUTS = 3;                    // trajets coupés en route sans approcher…
const CLOSER = 3;                  // …de trois blocs de plus que jamais
const LEFT_MS = 45000;             // le temps que le creeper d'en bas s'en aille
const BROKE_MS = 5000;             // l'objet tombe au moment où le minerai s'ouvre ; plus tard, ou plus loin, c'est celui d'un autre
const BROKE_DIST = 2.5;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const FRESH = { cuts: 0, best: Infinity, until: 0 };                      // trajets coupés de suite, la plus courte distance atteinte, laissé jusque-là
const lapsed = (q, now) => { if (q.until && now >= q.until) Object.assign(q, FRESH); };

/** Le registre de SON fer au sol. `w` : le monde ; `seen(id)` → { x, y, z, n } si le client voit l'objet, sinon null. */
function looseIron() {
  const items = new Map();                                                // id → { id, x, y, z, n, w, at, tries, blind, cuts, best, until }
  let broke = [];                                                         // { x, y, z, at } : les minerais qu'il vient d'ouvrir
  return {
    broke(p, now) { broke = broke.filter((b) => now - b.at < BROKE_MS); broke.push({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5, at: now }); },
    /** Un objet { id, x, y, z, n } vient d'apparaître, ou sa pile de grossir : à lui s'il sort d'un minerai qu'il vient d'ouvrir. */
    drop(q, now, w) {
      const old = items.get(q.id);
      if (old) Object.assign(old, q);
      else if (broke.some((b) => now - b.at < BROKE_MS && dist(b, q) <= BROKE_DIST)) items.set(q.id, { ...q, w, at: now, tries: 0, blind: 0, ...FRESH });
    },
    /** Sorti de la vue : sa dernière place. Disparu sous ses yeux : ramassé, brûlé, ou fondu dans la pile d'à côté. */
    gone(id, p, me) { const q = items.get(id); if (!q) return; if (me && dist(me, p) > NEAR) Object.assign(q, { x: p.x, y: p.y, z: p.z }); else items.delete(id); },
    taken(id) { items.delete(id); },
    /** Un passage de fait ; au deuxième, ce qui est encore là ne se reprend pas. */
    tried(ids) { for (const id of ids) { const q = items.get(id); if (q && ++q.tries >= TRIES) items.delete(id); } },
    /**
     * Le trajet vers ces objets, parti de `from` blocs, a été coupé à `d` blocs du tas : une fuite, un autre but. Le tas n'y est pour rien, mais il reste
     * le moins cher : siteC11/NethBot3, 24/12, dix-sept départs de suite coupés par le même creeper, 99 s. Trois coupures sans approcher : laissé 45 s,
     * sauf plus près que jamais. Une qui approche remet le compte à zéro. Le départ compte dans la distance atteinte : un trajet qui s'éloigne d'abord
     * (l'escalier est de l'autre côté) finit plus loin qu'il n'a commencé, et il se croirait plus près que jamais en revenant à son point de départ.
     */
    cut(ids, d, now, from = d) {
      for (const id of ids) {
        const q = items.get(id);
        if (!q) continue;
        lapsed(q, now);
        q.cuts = q.best < Infinity && d <= q.best - CLOSER ? 0 : q.cuts + 1;
        q.best = Math.min(q.best, d, from);
        q.until = q.cuts >= CUTS ? now + LEFT_MS : 0;
      }
    },
    /** Les tas qui tiennent encore, vus de `me`. Mêmes champs qu'une grappe de minerais ; `age` : secondes. */
    spots(me, seen, now, w) {
      const piles = [];
      const left = (l) => l.some((q) => q.until) && Math.min(...l.map((q) => dist(q, me))) > Math.min(...l.map((q) => q.best)) - CLOSER;
      for (const [id, q] of items) {
        lapsed(q, now);
        const live = q.w === w ? seen(id) : null;
        const blind = q.w === w && !live && dist(q, me) <= NEAR;
        if (now - q.at >= LIVE_MS || (blind && q.blind && now - q.blind >= BLIND_MS)) { items.delete(id); continue; }
        q.blind = blind ? q.blind || now : 0;
        if (q.w !== w || blind) continue;
        if (live) Object.assign(q, live);
        const pile = piles.find((l) => dist(l[0], q) <= PILE);
        if (pile) pile.push(q); else piles.push([q]);
      }
      return piles.filter((l) => !left(l)).map((l) => ({ kind: 'drop', key: 'sol:' + l[0].id, x: l[0].x, y: l[0].y, z: l[0].z, count: l.reduce((n, q) => n + q.n, 0), ids: l.map((q) => q.id),
        age: Math.round((now - Math.min(...l.map((q) => q.at))) / 1000), ores: l.map((q) => ({ x: Math.floor(q.x), y: Math.floor(q.y + 0.2), z: Math.floor(q.z) })) }));
    },
  };
}

module.exports = { looseIron, LIVE_MS, NEAR, BLIND_MS, PILE, TRIES, CUTS, CLOSER, LEFT_MS, BROKE_MS, BROKE_DIST };
