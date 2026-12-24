'use strict';
// LE FER RESTÉ PAR TERRE (24/12). 50 parties : 4,2 fers cassés et jamais ramassés par partie (un rendez-vous, un duel, l'heure de revenir au
// four, l'objet tombé trois étages plus bas). dixv1/NethBot1 : huit fers à 27 blocs, et il part en miner d'autres à 33.
// Un objet tient cinq minutes : c'est la grappe la moins chère qui soit, un trajet et pas un coup de pioche. Module PUR.

const LIVE_MS = 285000;            // cinq minutes, moins le temps d'y arriver
const NEAR = 14;                   // de là, le client voit l'objet : absent, il a brûlé, coulé ou fondu dans la pile d'à côté
const BLIND_MS = 2000;             // le temps que les objets d'alentour arrivent (il vient d'être téléporté)
const PILE = 5;                    // un même tas
const TRIES = 2;
const BROKE_MS = 5000;             // l'objet tombe au moment où le minerai s'ouvre ; plus tard, ou plus loin, c'est celui d'un autre
const BROKE_DIST = 2.5;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Le registre de SON fer au sol. `w` : le monde ; `seen(id)` → { x, y, z, n } si le client voit l'objet, sinon null. */
function looseIron() {
  const items = new Map();                                                // id → { id, x, y, z, n, w, at, tries, blind }
  let broke = [];                                                         // { x, y, z, at } : les minerais qu'il vient d'ouvrir
  return {
    broke(p, now) { broke = broke.filter((b) => now - b.at < BROKE_MS); broke.push({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5, at: now }); },
    /** Un objet { id, x, y, z, n } vient d'apparaître, ou sa pile de grossir : à lui s'il sort d'un minerai qu'il vient d'ouvrir. */
    drop(q, now, w) {
      const old = items.get(q.id);
      if (old) Object.assign(old, q);
      else if (broke.some((b) => now - b.at < BROKE_MS && dist(b, q) <= BROKE_DIST)) items.set(q.id, { ...q, w, at: now, tries: 0, blind: 0 });
    },
    /** Sorti de la vue : sa dernière place. Disparu sous ses yeux : ramassé, brûlé, ou fondu dans la pile d'à côté. */
    gone(id, p, me) { const q = items.get(id); if (!q) return; if (me && dist(me, p) > NEAR) Object.assign(q, { x: p.x, y: p.y, z: p.z }); else items.delete(id); },
    taken(id) { items.delete(id); },
    /** Un passage de fait ; au deuxième, ce qui est encore là ne se reprend pas. */
    tried(ids) { for (const id of ids) { const q = items.get(id); if (q && ++q.tries >= TRIES) items.delete(id); } },
    /** Les tas qui tiennent encore, vus de `me`. Mêmes champs qu'une grappe de minerais ; `age` : secondes. */
    spots(me, seen, now, w) {
      const piles = [];
      for (const [id, q] of items) {
        const live = q.w === w ? seen(id) : null;
        const blind = q.w === w && !live && dist(q, me) <= NEAR;
        if (now - q.at >= LIVE_MS || (blind && q.blind && now - q.blind >= BLIND_MS)) { items.delete(id); continue; }
        q.blind = blind ? q.blind || now : 0;
        if (q.w !== w || blind) continue;
        if (live) Object.assign(q, live);
        const pile = piles.find((l) => dist(l[0], q) <= PILE);
        if (pile) pile.push(q); else piles.push([q]);
      }
      return piles.map((l) => ({ kind: 'drop', key: 'sol:' + l[0].id, x: l[0].x, y: l[0].y, z: l[0].z, count: l.reduce((n, q) => n + q.n, 0), ids: l.map((q) => q.id),
        age: Math.round((now - Math.min(...l.map((q) => q.at))) / 1000), ores: l.map((q) => ({ x: Math.floor(q.x), y: Math.floor(q.y + 0.2), z: Math.floor(q.z) })) }));
    },
  };
}

module.exports = { looseIron, LIVE_MS, NEAR, BLIND_MS, PILE, TRIES, BROKE_MS, BROKE_DIST };
