'use strict';
// ─── LE COUP DU ZOMBIE, SUR LE BOUCLIER (24/12) ──────────────────────────────────────────────────────────────────────
// carteE7/NethBot1 6,14 : il vient de tuer un squelette, bouclier au bras, épée vide ; un zombie à la pelle de fer arrive à
// 3 blocs. Le garde ne connaissait que les tireurs : bouclier baissé, deux coups de 9,4, mort en 1,2 s. Un joueur lève le
// bouclier quand le coup peut tomber, l'encaisse dessus, et frappe : le zombie met une seconde entière avant de recommencer.
// PUR : ni bot ni horloge. Câblage : index.js, parryTick.

const REACH = 1.75;             // il touche à 1,43 par axe (sa boîte gonflée de 0,83) ; sa position a jusqu'à 3 ticks de retard
const PERIOD_MS = 1000;         // un coup toutes les 20 ticks, quoi qu'il arrive
const PACE = 2.33;              // blocs/s ; un bébé, 5,2
const BABY_PACE = 5.2;
const SPIDER_PACE = 4;
const PUSHED_MS = 500;          // repoussé par un coup, puis le chemin du retour
const NEAR = 6;                 // au-delà, on ne regarde même pas s'il nous voit
const LOS_MS = 150;
const TALL = 1.95;              // sa hauteur ; la nôtre 1,8
const LEAD_MS = 400;            // un bouclier levé couvre au bout de 250 ms ; le reste pour les à-coups
const COVER_MS = 250;
const KEEP_MS = 600;            // levé, on ne le baisse pas pour un pas en arrière
const FREE_MS = 350;            // frapper puis être couvert de nouveau (un tick pour relever, 250 ms, un tick de réseau)
const LOWER_MS = 50;            // le baisser d'abord : un tick de plus, et lui fait un pas de 0,12
const STILL_MS = 900;           // on ne recule pas (cul-de-sac, mur) : il reste levé entre deux coups, il ne ralentit personne
const HARMLESS_MS = 1300;       // au contact plus longtemps que sa période sans lever le bras : ce n'est pas à nous qu'il en veut
const IDLE_MS = 350;            // arme prête et personne ne s'en sert : les mains sont ailleurs

/** L'horloge des coups de chaque marcheur. Son bras se voit (paquet « animation »), coup paré ou non. */
function createBlowWatch() {
  const known = new Map();
  const of = (id) => { let k = known.get(id); if (!k) known.set(id, k = { swungAt: -Infinity, pushedAt: -Infinity, los: false, losAt: -Infinity, t: 0, gap: Infinity, due: 0 }); return k; };
  return {
    swung(id, now) { const k = of(id); k.swungAt = now; k.due = 0; },
    /** Notre coup l'éloigne d'un demi-bloc sous un plafond bas : ça ne l'arrête que s'il était encore hors de portée. */
    pushed(id, now) { const k = of(id); if (k.gap >= REACH) k.pushedAt = now; },
    /** Celui dont le bras vient de partir, ou null : c'est de lui que vient le coup reçu ou paré maintenant. */
    striker(now) {
      let best = null, at = now - 200;
      for (const [id, k] of known) if (k.swungAt > at && k.swungAt <= now) { best = id; at = k.swungAt; }
      return best;
    },
    /**
     * Ceux qui peuvent nous frapper bientôt, le plus pressé d'abord : { id, e, dist, gap (par axe), inMs }. `v` = notre vitesse (blocs/s) :
     * celui qu'on sème ne compte pas. `sees(e)` : ce monstre nous voit-il (lancer de rayon) ?
     */
    scan(list, me, now, { v = null, sees } = {}) {
      const out = [];
      for (const e of list) {
        const dx = e.position.x - me.x, dy = e.position.y - me.y, dz = e.position.z - me.z;
        const gap = Math.max(Math.abs(dx), Math.abs(dz));
        if (!(gap <= NEAR) || dy >= 1.8 || dy <= -TALL) continue;
        const k = of(e.id);
        k.t = now; k.gap = gap;
        const flat = Math.hypot(dx, dz) || 1;
        const pace = (/spider$/.test(e.name || '') ? SPIDER_PACE : e.metadata && e.metadata[16] === true ? BABY_PACE : PACE) + (v ? (v.x * dx + v.z * dz) / flat : 0);
        let walk = 0;
        if (gap > REACH) { if (pace < 0.5) continue; walk = (gap - REACH) / pace * 1000; }
        if (now - k.losAt >= LOS_MS) { k.los = !!sees(e); k.losAt = now; }
        if (!k.los) continue;
        const inMs = Math.max(walk, k.swungAt + PERIOD_MS - now, k.pushedAt + PUSHED_MS - now, 0);
        if (inMs > 0) k.due = 0; else if (!k.due) k.due = now; else if (now - k.due > HARMLESS_MS) continue;
        out.push({ id: e.id, e, dist: Math.hypot(dx, dy, dz), gap, inMs });
      }
      if (known.size > 32) for (const [id, k] of known) if (now - k.t > 10000) known.delete(id);
      return out.sort((a, b) => a.inMs - b.inMs);
    },
  };
}

/**
 * PUR — lever, tenir ou frapper ? → { up, hold } ; `hold` : l'arme est prête, mais son coup va tomber sur le bouclier d'abord.
 * On ne frappe que si rien ne peut tomber avant d'être couvert de nouveau : il est encore hors de portée (notre coup le repousse),
 * ou il vient de frapper. Collé sous un plafond de deux blocs, notre coup ne l'arrête pas : un seul par seconde, après le sien.
 * @param {{foes:Array<{inMs,gap,dist}>, ready:boolean, reach:boolean, up:boolean, upFor:number, idleMs:number, still:boolean}} o
 *   ready = arme chargée ; reach = un ennemi à portée d'épée ; upFor = levé depuis ; idleMs = prêt à frapper depuis, bouclier
 *   baissé, sans le faire ; still = on ne bouge pas
 */
function parryPlan({ foes = [], ready = false, reach = false, up = false, upFor = 0, idleMs = 0, still = false } = {}) {
  if (!foes.length) return { up: false, hold: false };
  const inMs = foes[0].inMs, can = ready && reach;
  if (can) {
    const near = foes.reduce((a, b) => (b.dist < a.dist ? b : a));
    const need = FREE_MS + (up ? LOWER_MS : 0), far = REACH + (up ? 0.25 : 0);
    const free = foes.every((f) => f.inMs >= need || (f === near && f.gap >= far));
    if (!free && inMs >= COVER_MS + LOWER_MS - (up ? upFor : 0)) return { up: true, hold: true };
    if (idleMs <= IDLE_MS) return { up: false, hold: false };      // libre, ou le sien tombera avant d'être couvert : le nôtre d'abord
  }
  return { up: inMs <= (still && !can ? STILL_MS : up ? KEEP_MS : LEAD_MS), hold: false };
}

module.exports = { createBlowWatch, parryPlan, REACH, PERIOD_MS, LEAD_MS, COVER_MS, KEEP_MS, FREE_MS, STILL_MS, HARMLESS_MS, IDLE_MS };
