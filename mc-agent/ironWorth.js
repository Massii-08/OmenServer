'use strict';
// CE QUE VAUT UNE GRAPPE DE FER (23/12). La montagne classait ses grappes sur une sortie fixe de 40 blocs, la grotte sur minerais /
// distance, et la montagne passait toujours la première. Ici une seule mesure pour les deux, en secondes : ce qu'une grappe rapporte
// avant même d'y aller. La recherche de trajet (oreRoute.js) part de toutes les grappes à la fois, chacune avec son retard sur la
// meilleure : la première atteinte est celle qui rapporte le plus, trajet compris. Module PUR.
//
// Mesuré sur 249 sorties de 17 parties (23/12) :
const MINE_S = { hill: 2.0, cave: 3.1, drop: 0.4 };   // secondes par fer, ramassage compris ; `drop` : du fer déjà cassé, resté au sol (looseIron.js)
const SMELT_S = 45;                        // un retour au four : le même prix pour 6 fers que pour 20
const SMELT_IRON = 6;                      // en dessous, on n'y retourne pas à chaque fois
const IRON_S = 11;                         // ce qu'un fer vaut, tout compris : de 9 à 13, 63 vrais départs restent à moins de 13 % du meilleur choix possible
const NEED = 24;                           // une armure : le minerai de trop ne vaut rien
// Le trajet deviné, tant qu'il n'est pas calculé : ajusté sur 558 trajets calculés, à 10 s près. En montagne le minerai est dans la roche.
const TRIP = { hill: { at: 20, flat: 0.55, down: 0, up: 0.45 }, cave: { at: 3.5, flat: 0.57, down: 0.9, up: 0.6 }, drop: { at: 2, flat: 0.4, down: 0.3, up: 0.6 } };   // au sol : par le passage qu'il a ouvert
const KEEP = 4;                            // grappes suivies par la recherche : au-delà, le choix n'est pas meilleur et le calcul une fois et demie plus long
const SURE_S = 10;                         // l'écart moyen entre un trajet deviné et le vrai

/** PUR — fer attendu. En montagne tout se voit (pas d'anti-xray au-dessus de 64) ; en grotte la roche cache le reste du filon : 5,9 vus, 8,5 rapportés. */
function ironOf(kind, seen) { return kind === 'cave' ? 1 + 1.3 * seen : seen; }

/** PUR — ce que la grappe rapporte, en secondes, avant son trajet. Sous 6 fers, presque rien : elle ne vaut que toute proche. Au sol, c'est un
 *  crochet avant la grappe suivante, pas un retour au four de plus. */
function gainOf(kind, seen, need = NEED) {
  const iron = Math.min(Math.max(1, need), ironOf(kind, seen));
  return iron * (IRON_S - MINE_S[kind]) - (kind === 'drop' ? 0 : SMELT_S * Math.min(1, iron / SMELT_IRON));
}

/** PUR — ce qu'une grappe vue de `from` promet, en secondes : ce qu'elle rapporte moins le trajet deviné. */
function hopeOf(c, from, need = NEED) {
  const t = TRIP[c.kind]; const dy = c.y - from.y;
  return gainOf(c.kind, c.count, need) - t.at - t.flat * Math.hypot(c.x - from.x, c.z - from.z) - (dy > 0 ? t.up * dy : -t.down * dy);
}

/** PUR — les `KEEP` grappes de `list` qui promettent le plus, la meilleure d'abord. */
function shortlist(list, from, need = NEED, keep = KEEP) {
  return list.map((c) => ({ c, v: hopeOf(c, from, need) })).sort((a, b) => b.v - a.v).slice(0, keep).map((q) => q.c);
}

/**
 * PUR — la grappe à prendre. `list` : la liste courte ; `hit` : celle que la recherche a atteinte, en `est` secondes. Quand elle s'est
 * arrêtée à sa limite de cases (`full`), une grotte profonde n'a pas eu son prix : la plus prometteuse passe devant si elle promet
 * SURE_S de plus. Rien d'atteint : la plus prometteuse.
 */
function settle(list, from, need, { hit = null, est = 0, full = false } = {}) {
  const top = list[0] || null;
  if (!hit) return top;
  return full && top !== hit && hopeOf(top, from, need) - SURE_S > gainOf(hit.kind, hit.count, need) - est ? top : hit;
}

/** PUR — tous les minerais des grappes `list` ({ kind, count, ores }), chacun avec le retard de la sienne (`late`, secondes) et son rang (`of`). */
function lateOres(list, need = NEED) {
  const gains = list.map((c) => gainOf(c.kind, c.count, need)); const top = Math.max(...gains);
  return list.flatMap((c, of) => c.ores.map((q) => ({ x: q.x, y: q.y, z: q.z, late: top - gains[of], of })));
}

module.exports = { MINE_S, SMELT_S, SMELT_IRON, IRON_S, NEED, KEEP, SURE_S, ironOf, gainOf, hopeOf, shortlist, settle, lateOres };
