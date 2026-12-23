'use strict';
// ─── L'ENNEMI QUI ARRIVE (23/12) ─────────────────────────────────────────────────────────────────
// carteC12/NethBot1 13,53 : en plein minage, un zombie à l'épée de fer. Le duel commençait à 4,5 blocs : le temps de lâcher
// le bloc, de sortir l'épée et de la recharger (0,65 s), le zombie frappait le premier (`hits {}`, 16,4 PV en 1,2 s). Un
// joueur se retourne dès qu'il le voit venir et l'attend l'épée prête. Quel marcheur EN VUE sera là avant que je sois prêt ?
// PUR : ni bot ni horloge. Câblage : index.js, section DUEL.

const STRIKE = 3.2;             // ma portée, centre à centre (duel.PVP_ATTACK_RANGE)
const READY_MS = 1300;          // lâcher le bloc, se retourner, sortir l'épée, la recharger ; une demi-seconde de marge
const SEE_DIST = 14;
const MAX_DIST = 10;            // un bébé fait 6,8 blocs pendant READY_MS
const WINDOW_MS = 300;          // vitesse mesurée sur au moins ça
const MIN_SPEED = 0.8;          // blocs/s gagnés sur nous : en dessous, il ne vient pas
const STALL_MS = 2500;          // pris en main et il n'approche plus (un trou, une grille) : on rend la main
const STALL_GAIN = 0.7;
const STALL_REST_MS = 10000;
const COME_MS = 1500;           // repoussé par un coup, il revient en ~1,5 s

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function createApproach() {
  const tracks = new Map();
  return {
    /** À chaque tick : `list` = entités à suivre ({ id, position }), `self` = notre position. */
    see(list, self, now) {
      for (const e of list) {
        const p = e.position;
        const d = dist(p, self);
        if (!(d <= SEE_DIST)) continue;
        let k = tracks.get(e.id);
        if (!k || now - k.at > 1000) {
          k = { s: [], own: 0, close: 0, cameAt: now, best: Infinity, bestAt: 0, restUntil: k ? k.restUntil : -Infinity };
          tracks.set(e.id, k);
        }
        k.s.push({ t: now, x: p.x, y: p.y, z: p.z, d });
        while (k.s.length > 2 && now - k.s[1].t >= WINDOW_MS) k.s.shift();
        const o = k.s[0];
        const dt = (now - o.t) / 1000;
        if (dt * 1000 >= WINDOW_MS) {
          k.own = (dist(self, o) - d) / dt;       // ce que LUI a gagné : marcher vers un zombie planté ne compte pas
          k.close = (o.d - d) / dt;
          if (k.own >= MIN_SPEED) k.cameAt = now;
        }
        k.at = now; k.d = d;
      }
      for (const [id, k] of tracks) if (now - k.at > STALL_REST_MS) tracks.delete(id);
    },
    /** Celui qui sera à portée avant `readyMs(e)` : le premier arrivé. `canSee(e)` n'est appelé que pour lui. null sinon. */
    pick(list, now, { canSee, readyMs } = {}) {
      let best = null; let bestEta = Infinity;
      for (const e of list) {
        const k = tracks.get(e.id);
        // Il vient ET on ne le sème pas (un marcheur va deux fois moins vite que nous).
        if (!k || k.at !== now || k.d > MAX_DIST || k.own < MIN_SPEED || k.close < MIN_SPEED || now < k.restUntil) continue;
        const eta = ((k.d - STRIKE) / k.close) * 1000;
        if (eta >= bestEta || eta > ((readyMs && readyMs(e)) || READY_MS)) continue;
        if (canSee && !canSee(e)) continue;
        best = e; bestEta = eta;
      }
      if (!best) return null;
      const k = tracks.get(best.id);
      if (now - k.bestAt > STALL_MS * 2) k.best = Infinity;                     // une autre approche
      if (k.d <= k.best - STALL_GAIN) { k.best = k.d; k.bestAt = now; }
      if (now - k.bestAt > STALL_MS) { k.restUntil = now + STALL_REST_MS; k.best = Infinity; return null; }
      return best;
    },
    /** Vient-il encore (ou vient-il d'être repoussé) ? Alors on l'attend au lieu de marcher sur lui. */
    coming(id, now) {
      const k = tracks.get(id);
      return !!k && now - k.at <= COME_MS && now - k.cameAt <= COME_MS;
    },
  };
}

module.exports = { createApproach, READY_MS, SEE_DIST, MAX_DIST, STALL_MS, STALL_REST_MS, COME_MS };
