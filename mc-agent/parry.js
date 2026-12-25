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

// ─── LES ARAIGNÉES (25/12) ───
// Dix parties : 9 morsures d'araignées des cavernes en 16 duels, 11 PV de poison chacune ; parée, une morsure n'empoisonne pas. Elle mord
// selon sa largeur (1,48 par axe, 1,83 pour la commune), va au pas d'un joueur et bondit, souvent par-dessus nous. Mesuré en arène :
//   slip : ce qu'elle avance le temps de baisser le bouclier ; lead : on le lève plus tôt ; above, climb : d'où elle nous tombe dessus ou
//   remonte sous nos pieds ; mood : son drapeau de colère se lit, éteint elle est calme (le jour) ou en plein bond ; harmless : accrochée
//   au-dessus de nous, elle peut attendre deux secondes ; light : 1,4 PV en armure et pas de poison, on ne retient pas notre coup.
const WALKER = { reach: REACH, slip: 0.25, pace: PACE, tall: TALL, above: 1.8, climb: 0, lead: LEAD_MS, harmless: HARMLESS_MS };
const SPIDER = { slip: 0.6, pace: 4, above: NEAR, climb: 2, lead: 650, harmless: 2600, mood: true };
const KINDS = {
  zombie: WALKER, husk: WALKER, zombie_villager: WALKER, drowned: WALKER,
  cave_spider: { ...SPIDER, reach: 1.8, tall: 0.5 },
  spider: { ...SPIDER, reach: 2.15, tall: 0.9, light: true },
};
const PARRIED = new Set(Object.keys(KINDS));      // ceux dont le coup se pare
// En plein bond, elle ne mord pas avant d'avoir touché terre : si haut au-dessus de nos pieds, il nous reste 0,4 s. Accrochée là depuis un
// moment, on n'attend plus, dès 1,2 bloc.
const OVER = 2.2, HUNG = 1.2;

/** L'horloge des coups de chaque marcheur. Son bras se voit (paquet « animation »), coup paré ou non. */
function createBlowWatch() {
  const known = new Map();
  const of = (id) => { let k = known.get(id); if (!k) known.set(id, k = { swungAt: -Infinity, pushedAt: -Infinity, los: false, losAt: -Infinity, t: 0, gap: Infinity, reach: REACH, angryAt: -Infinity, hitAt: -Infinity, due: 0 }); return k; };
  return {
    swung(id, now) { const k = of(id); k.swungAt = now; k.due = 0; },
    /** Notre coup l'éloigne d'un demi-bloc sous un plafond bas : ça ne l'arrête que s'il était encore hors de portée. */
    pushed(id, now) { const k = of(id); k.hitAt = now; if (k.gap >= k.reach) k.pushedAt = now; },
    /** Celui dont le bras vient de partir, ou null : c'est de lui que vient le coup reçu ou paré maintenant. */
    striker(now) {
      let best = null, at = now - 200;
      for (const [id, k] of known) if (k.swungAt > at && k.swungAt <= now) { best = id; at = k.swungAt; }
      return best;
    },
    /**
     * Ceux qui peuvent nous frapper bientôt, le plus pressé d'abord : { id, e, dist, gap (par axe), kind, inMs }. `v` = notre vitesse
     * (blocs/s) : celui qu'on sème ne compte pas. `sees(e)` : ce monstre nous voit-il (lancer de rayon) ?
     */
    scan(list, me, now, { v = null, sees } = {}) {
      const out = [];
      for (const e of list) {
        const s = KINDS[e.name] || WALKER;
        const dx = e.position.x - me.x, dy = e.position.y - me.y, dz = e.position.z - me.z;
        const gap = Math.max(Math.abs(dx), Math.abs(dz));
        if (!(gap <= NEAR) || dy >= s.above || dy <= -s.tall - s.climb) continue;
        const k = of(e.id);
        k.t = now; k.gap = gap; k.reach = s.reach;
        if (!s.mood || Number(e.metadata && e.metadata[15]) & 4) k.angryAt = now;
        const harmless = (since) => now - (s.mood ? Math.max(since, k.hitAt) : since) > s.harmless;      // on vient de la frapper : elle est à nous
        if (harmless(k.angryAt)) continue;
        const flat = Math.hypot(dx, dz) || 1;
        const pace = (e.metadata && e.metadata[16] === true ? BABY_PACE : s.pace) + (v ? (v.x * dx + v.z * dz) / flat : 0);
        let walk = 0;
        if (gap > s.reach) { if (pace < 0.5) continue; walk = (gap - s.reach) / pace * 1000; }
        if (now - k.losAt >= LOS_MS) { k.los = !!sees(e); k.losAt = now; }
        if (!k.los) continue;
        const wait = Math.max(walk, k.swungAt + PERIOD_MS - now, k.pushedAt + PUSHED_MS - now, 0);
        if (wait > 0) k.due = 0; else if (!k.due) k.due = now; else if (harmless(k.due)) continue;
        const leap = k.angryAt < now && dy > OVER, hung = k.due && now - k.due > HARMLESS_MS && dy > HUNG;
        const land = leap || hung ? FREE_MS + LOWER_MS : dy < -s.tall ? (-s.tall - dy) / s.pace * 1000 : 0;
        out.push({ id: e.id, e, dist: Math.hypot(dx, dy, dz), gap, kind: s, inMs: Math.max(wait, land) });
      }
      if (known.size > 32) for (const [id, k] of known) if (now - k.t > 10000) known.delete(id);
      return out.sort((a, b) => a.inMs - b.inMs);
    },
  };
}

/**
 * PUR — lever, tenir ou frapper ? → { up, hold } ; `hold` : l'arme est prête (une araignée : ou va l'être), mais son coup va tomber sur le bouclier d'abord.
 * On ne frappe que si rien ne peut tomber avant d'être couvert de nouveau : il est encore hors de portée (notre coup le repousse),
 * ou il vient de frapper. Collé sous un plafond de deux blocs, notre coup ne l'arrête pas : un seul par seconde, après le sien.
 * @param {{foes:Array<{inMs,gap,dist,kind}>, ready:boolean, reach:boolean, up:boolean, upFor:number, idleMs:number, still:boolean}} o
 *   ready = arme chargée ; reach = un ennemi à portée d'épée ; upFor = levé depuis ; idleMs = prêt à frapper depuis, bouclier
 *   baissé, sans le faire ; still = on ne bouge pas
 */
function parryPlan({ foes = [], ready = false, reach = false, up = false, upFor = 0, idleMs = 0, still = false } = {}) {
  if (!foes.length) return { up: false, hold: false };
  const inMs = foes[0].inMs, can = ready && reach, kind = (f) => f.kind || WALKER;
  const near = foes.reduce((a, b) => (b.dist < a.dist ? b : a));
  const need = FREE_MS + (up ? LOWER_MS : 0);
  const free = foes.every((f) => kind(f).light || f.inMs >= need || (f === near && f.gap >= kind(f).reach + (up ? kind(f).slip : 0)));
  const wait = !free && inMs >= COVER_MS + LOWER_MS - (up ? upFor : 0);
  if (can && wait) return { up: true, hold: true };
  if (can && idleMs <= IDLE_MS) return { up: false, hold: false };      // libre, ou le sien tombera avant d'être couvert : le nôtre d'abord
  // L'épée peut redevenir prête avant le prochain relevé : une araignée va mordre, on le dit déjà, sinon la frappe baisse le bouclier.
  return { up: foes.some((f) => f.inMs <= (still && !can ? STILL_MS : kind(f).lead + (up ? KEEP_MS - LEAD_MS : 0))), hold: wait && kind(foes[0]) !== WALKER };
}

module.exports = { createBlowWatch, parryPlan, PARRIED, REACH, PERIOD_MS, LEAD_MS, COVER_MS, KEEP_MS, FREE_MS, STILL_MS, HARMLESS_MS, IDLE_MS };
