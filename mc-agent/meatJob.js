'use strict';
// LA VIANDE CUIT À CÔTÉ DU FER (23/12). Neuf parties, 27 bots : 0 ou 1 bouchée cuite chacun, jusqu'à 26 crues. La cuisson
// debout est refusée tant qu'une pièce d'armure reste à forger (cookMeat, `armor_first`), c'est-à-dire toute la partie. Or le
// fer cuit déjà 30 à 90 s pendant que le bot travaille autour : un four de plus à côté (huit pierres), chargé de viande, et on
// reprend avec le fer ce qui est cuit (le reste revient cru). PUR : décisions ; le câblage (meatBeside, meatJobCollect) vit dans index.js.
const { FOOD_POINTS } = require('./food');
const { rawMeatStacks } = require('./cookMeat');
const { spareFuelUnits, SMELT_ITEM_MS, FURNACE_STONE } = require('./furnaceJob');

const MEAT_JOB_MIN = 2;               // pièces qui auront le temps de cuire
const MEAT_JOB_MAX = 8;               // un charbon
const STONE_KEEP = 8;                 // de quoi murer ou se couvrir
const MEAT_LATE_MS = 4000;            // chargée après le fer
const MEAT_NEAR = 24;                 // plus loin, on n'y va pas exprès
const MEAT_WAIT_MS = 8000;            // presque fini : on attend
const MEAT_TTL_MS = 10 * 60000;

/**
 * Le fer vient d'être chargé, il cuit encore `cookMs` : que mettre à cuire à côté ? `craftable` : une table sous la main.
 * → { go: true, name, out, count, craft (four à fabriquer) } | { go: false, reason }
 */
function meatJobPlan({ items, cookMs, craftable = false, threatDist = null, wet = false } = {}) {
  const no = (reason) => ({ go: false, reason });
  const have = (n) => (items || []).reduce((s, i) => s + (i && i.name === n ? Number(i.count) || 0 : 0), 0);
  const during = Math.floor(((Number(cookMs) || 0) - MEAT_LATE_MS + MEAT_WAIT_MS) / SMELT_ITEM_MS);
  // Un four n'a qu'une entrée : la sorte qui gagne le plus de points à être cuite dans ce temps-là.
  const gain = (s) => (FOOD_POINTS[s.out] - FOOD_POINTS[s.name]) * Math.min(s.count, Math.max(during, 1));
  const best = rawMeatStacks(items).filter((s) => s.count >= MEAT_JOB_MIN).sort((a, b) => gain(b) - gain(a))[0];
  if (!best) return no('few_raw');
  if (during < MEAT_JOB_MIN) return no('short');
  if (wet) return no('wet');
  if (threatDist != null && threatDist <= 12) return no('hostile');
  const craft = have('furnace') < 1;
  if (craft && !(craftable && Math.max(have('cobblestone'), have('cobbled_deepslate'), have('blackstone')) >= FURNACE_STONE + STONE_KEEP)) return no('no_furnace');
  const count = Math.min(best.count, MEAT_JOB_MAX, spareFuelUnits(items) - have('raw_iron'));   // le fer encore en poche garde son combustible
  if (count < MEAT_JOB_MIN) return no('no_fuel');
  return { go: true, name: best.name, out: best.out, count, craft };
}

/** Reprendre la viande ? → 'none' | 'forget' (trop vieux) | 'later' (loin, ou danger) | 'wait' (quelques secondes) | 'take' (cuite, ou on part : le reste est repris cru) */
function meatCollectPlan({ job, now, dist, threatDist = null, hp = 20 } = {}) {
  if (!job) return 'none';
  if (now - job.at > MEAT_TTL_MS) return 'forget';
  if (!(dist <= MEAT_NEAR) || (threatDist != null && threatDist <= 8) || hp <= 6) return 'later';
  const left = job.readyAt - now;
  return left > 0 && left <= MEAT_WAIT_MS ? 'wait' : 'take';
}

module.exports = { meatJobPlan, meatCollectPlan, MEAT_JOB_MIN, MEAT_JOB_MAX, MEAT_NEAR, MEAT_WAIT_MS, MEAT_TTL_MS };
