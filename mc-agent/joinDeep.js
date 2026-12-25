'use strict';
// REJOINDRE UN COÉQUIPIER AU FOND (25/12). Six parties de 45 min, 18 robots : descendre à y -54 prend 1,7 à 5,9 min, et chacun creusait la
// sienne avec le premier déjà en bas (40 min perdues), puis recreusait après un retour à la base (43 min, dont 32 avec un coéquipier sous
// y -20). Un /tpa accepté : 3 à 8 s, ce que fait un vrai joueur. Module PUR : à qui demander, ou pourquoi pas. L'action : joinDeepStep, index.js.
const { diamondPickCount, diaWoodEnough, invCount, PICK_IRON } = require('./goals');
const { foodPoints } = require('./food');
const { ahead } = require('./heading');

const DEEP_Y = -20;                // « au fond » : dans la bande où l'on cherche le diamant
const MIN_LOWER = 40;              // blocs à gagner : en dessous, l'escalier arrive presque aussi vite
const FRESH_MS = 90000;            // la présence bat toutes les 60 s
const REST_MS = 60000;             // un /tpa resté sans suite : pas deux fois de suite au même
const HP = 14, WORN = 3, FOOD = 14;
const AWAY = 24;                   // blocs : plus près, deux galeries se gênent

/** Ce qui manque à `self` { hp, worn, food, inv } pour tomber au milieu d'une grotte : 'hp' | 'armor' | 'pick' | 'food', ou null. */
function unready(self) {
  if (!(self.hp >= HP)) return 'hp';
  if (!(self.worn >= WORN)) return 'armor';
  if (diamondPickCount(self) < 1 && !(invCount(self.inv, 'iron_ingot') >= PICK_IRON && diaWoodEnough(self))) return 'pick';
  return self.food >= FOOD || foodPoints(self.inv) > 0 ? null : 'food';
}

/**
 * À qui demander le /tpa → { mate } ou { why }. `mates` : la présence du groupe ; `avoid(pos)` : un lieu où ne pas aller ; `rest` : Map
 * nom → heure du dernier /tpa sans suite. `why` : ce qui a écarté le coéquipier le plus près de convenir, sinon ce qui me manque à moi.
 */
function pickDeepMate({ self, selfName, mates, now, avoid = null, rest = null }) {
  const tests = [
    ['no_mate', (m) => !!m && m.name !== selfName && m.role !== 'mapper' && now - m.at < FRESH_MS && m.y <= DEEP_Y],
    ['not_lower', (m) => self.y - m.y >= MIN_LOWER],
    ['pinned', (m) => !m.pinned],
    ['avoid', (m) => !(avoid && avoid(m))],
    ['rest', (m) => !(rest && now - rest.get(m.name) < REST_MS)],
  ];
  const fits = []; let last = 0;
  for (const m of mates || []) {
    const i = tests.findIndex(([, ok]) => !ok(m));
    if (i < 0) fits.push(m); else last = Math.max(last, i);
  }
  const why = fits.length ? unready(self) : tests[last][0];
  return why ? { why } : { mate: fits.sort((a, b) => b.at - a.at || a.y - b.y)[0] };
}

/**
 * Le cap { dx, dz } d'une galerie qui tourne le dos au plus proche de `mates` ({ x, y, z, yaw }), à moins de 24 blocs ; null : personne.
 * Sur le même bloc que lui, l'opposé de son regard : le /tpa donne aussi le sien, les deux partaient creuser du même côté.
 */
function headingAway(p, mates) {
  const gap = (m) => Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z);
  const m = mates.filter((o) => gap(o) < AWAY).sort((a, b) => gap(a) - gap(b))[0];
  if (!m) return null;
  let dx = p.x - m.x, dz = p.z - m.z;
  if (Math.hypot(dx, dz) < 1) { const look = ahead(m.yaw); dx = -look.dx; dz = -look.dz; }
  return Math.abs(dx) >= Math.abs(dz) ? { dx: Math.sign(dx), dz: 0 } : { dx: 0, dz: Math.sign(dz) };
}

module.exports = { pickDeepMate, headingAway, DEEP_Y, MIN_LOWER };
