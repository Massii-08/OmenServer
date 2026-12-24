'use strict';
// ─── CREEPER : PARTIR TOUT DE SUITE, OU LE FRAPPER EN SPRINT (23/12) ─────────────────────────────────
// 6 morts sur les 8 dernières parties, toutes commencées à ≤ 4,3 blocs, 5 fois sur 6 avec un muret : poser deux blocs
// prend le temps qu'il fallait pour partir. carteB12/NethBot3 : cinq murs de suite en 17 s à 2,2-3,9 blocs, comptés
// bons, mort derrière le cinquième. Ce que fait un joueur : dos au creeper, en sprint (5,6 blocs/s contre 2,7) ; et
// s'il est seul avec lui, un coup en sprint juste avant les 3 blocs où la mèche s'allume. Le coup le renvoie à 6-7
// blocs, on recule le temps de recharger, et on recommence : quatre coups d'épée en pierre.
// PUR : aucune lecture du monde. Câblage : index.js, creeperFleeStep (le choix) et creeperMoveTick (les touches).

const REACH = 3;                 // portée d'un joueur : de l'œil à la boîte du creeper (0,6 × 1,7)
const CHARGE_GAP = 4.8;          // d'ici, deux ou trois foulées amènent le coup à ~3,2 blocs, mèche éteinte
const KEEP_GAP = 4.6;            // recharge en cours : on recule jusque-là
const LATE_FUSE_MS = 900;        // mèche de 1,5 s : au-delà, trop tard pour s'approcher encore
const IDLE_MS = 1000;            // il n'approche pas : c'est nous qui y allons
const FIGHT_HP = 14;             // en dessous, un souffle à 4-5 blocs suffit : on court
const FIGHT_RADIUS = 6;          // seul et armé : on lui fait face dès qu'il est en vue à cette distance
const ALONE_RADIUS = 10;         // un tireur ou un autre creeper en vue d'ici : on ne se bat pas, on part
const MELEE_RADIUS = 6;          // un zombie est plus lent que lui : plus loin, on a le temps d'un coup
const WALL_MIN = 5;              // plus près, jamais de blocs à poser
const WALLED_MIN = 3;            // un mur collé au creeper ne protège pas
const SAFE_GAP = 12;             // le travail ne reprend pas avant
const VAIN_MS = 1000;            // arme chargée, lui à moins de 5 blocs, et pas un coup possible : ce combat ne mène à rien
const VAIN_FAR_MS = 3500;        // plus loin : il ne vient pas, et on ne l'atteint pas
const VAIN_HOLD_MS = 4000;       // on y a renoncé : un autre geste, au moins ce temps-là
const FUSE_MS = 1500;            // la mèche, du premier gonflement au souffle
const BLAST_GAP = 6.5;           // plus loin, il ne blesse plus
const BRACE_MS = 500;            // bouclier au bras : levé à mi-mèche, il ne couvre que 0,25 s après la levée
const BRACE_LAST_MS = 800;       // un coup est prêt et il est à portée : le coup d'abord, jusque-là
const MEMO_MS = 60000;           // un seul mur par creeper dans la minute ; deux fuites : il nous harcèle
const KNOWN_MS = 30000;          // attendu 4 s sans le voir venir : ignoré tant qu'il reste caché

const EYE = 1.62;
const FOE_EYE = 1.45;

/** PUR — de l'œil du joueur à la boîte du creeper : la distance que le jeu compare à 3 blocs. */
function reachTo(self, foe) {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ey = self.y + EYE;
  return Math.hypot(self.x - clamp(self.x, foe.x - 0.3, foe.x + 0.3), ey - clamp(ey, foe.y, foe.y + 1.7), self.z - clamp(self.z, foe.z - 0.3, foe.z + 0.3));
}

/** PUR — déjà mort (le corps reste une seconde) ? Métadonnée 9 : les PV. */
function isDead(e) {
  const hp = e && e.metadata && e.metadata[9];
  return typeof hp === 'number' && hp <= 0;
}

/**
 * PUR — la ligne creeper → corps est-elle ouverte quelque part ? La mèche se juge d'œil à œil, mais le souffle part de ses
 * pieds vers tout le corps. `clear(de, vers)` : rien d'opaque entre deux points.
 */
function exposed({ self, foe, clear }) {
  if (clear({ x: foe.x, y: foe.y + FOE_EYE, z: foe.z }, { x: self.x, y: self.y + EYE, z: self.z })) return true;
  const n = Math.hypot(self.x - foe.x, self.z - foe.z) || 1;
  const px = -(self.z - foe.z) / n; const pz = (self.x - foe.x) / n;
  const from = { x: foe.x, y: foe.y + 0.1, z: foe.z };
  return [0.1, 0.9, EYE].some((h) => [-0.28, 0, 0.28].some((s) => clear(from, { x: self.x + px * s, y: self.y + h, z: self.z + pz * s })));
}

/** PUR — ce mur protège-t-il ? Toute la ligne bouchée, et le creeper à plus de 3 blocs du corps. */
function wallHolds({ dist, open }) { return !open && dist > WALLED_MIN; }

/** PUR — les deux cases du mur (`plan` = pieds et tête, cover.coverPlan). Au pied d'une marche la première est déjà pleine : on monte d'une case, sinon le haut reste ouvert. */
function wallCells({ blockAt, plan }) {
  if (!plan) return null;
  const foot = plan[0], b = blockAt(foot.x, foot.y, foot.z);
  return b && b.boundingBox === 'block' ? plan.map((c) => ({ ...c, y: c.y + 1 })) : plan;
}

/**
 * PUR — le geste du moment :
 *   'strike' : lui faire face et le frapper (seul et armé ; ou coincé, avec ce qu'on a en main) ;
 *   'run'    : courir sur un chemin praticable ;  'wall' : coincé et assez loin, deux blocs ;
 *   'watch'  : il est caché, on l'attend l'arme sortie ;
 *   'away'   : dans l'eau, terrain inconnu, ou coincé sans pouvoir ni le toucher ni murer : au pathfinder, qui creuse.
 * `route()` : le chemin de fuite ou null ; `can()` : peut-on vraiment le frapper, d'ici ou par un chemin court à pied ? Une
 * autre hauteur ne se franchit pas en le regardant (carteC13/NethBot1, 5,52 : 6 s face à lui, pas un coup). Chers tous les
 * deux : demandés seulement si la réponse en dépend. `leave` : la fuite devait finir, mais il est encore tout près.
 */
function creeperMove({ dist, seen, fusing, fuseMs = 0, armed, alone, hp, route = () => null, can = () => true, blocks, wet, leave } = {}) {
  if (wet) return route() ? 'run' : 'away';
  const brave = !!armed && !!alone && hp >= FIGHT_HP;
  if (leave && route()) return 'run';
  if (!seen && !fusing) return leave ? 'away' : (brave && dist >= KEEP_GAP) || !route() ? 'watch' : 'run';
  if ((!brave || (fusing && fuseMs >= LATE_FUSE_MS)) && route()) return 'run';
  if (!can()) return route() ? 'run' : dist > WALLED_MIN && blocks ? 'wall' : 'away';
  if (!brave && !fusing && dist >= WALL_MIN && blocks) return 'wall';
  return 'strike';
}

/**
 * PUR — un pas du combat : 'hit' | 'charge' (vers lui, en sprint) | 'back' (à reculons, face à lui) | 'hold'.
 * @param {{gap, reach, fusing, fuseMs, ready, room, idleMs}} o  gap : centre à centre ; room : la place derrière soi est
 *   libre ; idleMs : depuis quand on l'attend sans bouger
 */
function strikeStep({ gap, reach, fusing, fuseMs = 0, ready, room, idleMs = 0 } = {}) {
  if (ready && reach <= REACH) return 'hit';
  if (fusing) {
    if (room) return 'back';                                        // il ne bouge plus : au-delà de 7 blocs la mèche s'éteint
    return ready && fuseMs < LATE_FUSE_MS && gap <= CHARGE_GAP ? 'charge' : 'hold';
  }
  if (!ready) return room && gap < KEEP_GAP ? 'back' : 'hold';
  return gap <= CHARGE_GAP || idleMs >= IDLE_MS ? 'charge' : 'hold';
}

/**
 * Un combat qui ne mène à rien : une seconde l'arme chargée à moins de 5 blocs sans coup possible, ou 3,5 s à se regarder de
 * plus loin sans qu'il vienne. `tick` → true à l'instant où l'on renonce ; `on(now)` : on vient de renoncer, un autre geste s'impose.
 */
function createVain() {
  let since = null, until = 0, mark = null;
  return {
    tick({ now, gap, ready, hit, idleMs = 0 }) {
      if (now < until) return false;
      if (hit || !ready || gap >= CHARGE_GAP) since = null; else if (since == null) since = now;
      // Il approche, ou un coup vient de le renvoyer : l'attendre n'est pas perdre son temps, les 3,5 s repartent.
      if (!mark) mark = { gap, at: now - idleMs }; else if (gap <= mark.gap - 0.8 || gap > mark.gap + 2) mark = { gap, at: now };
      if ((since == null || now - since < VAIN_MS) && (hit || Math.min(idleMs, now - mark.at) < VAIN_FAR_MS)) return false;
      since = null; mark = null; until = now + VAIN_HOLD_MS;
      return true;
    },
    on: (now) => now < until,
  };
}

/**
 * PUR — acculé, il gonfle : bouclier levé, face à lui, sans bouger ? Mesuré sur le vrai serveur, bot nu : levé 0,3 s avant le
 * souffle, 0 PV perdu ; sans, mort à 2,5 blocs. `hit` : un coup est prêt et il est à portée ; `clear()` : dans combien de ms
 * la course nous met hors du souffle (Infinity : pas d'issue).
 */
function braceNow({ shield, fusing, fuseMs = 0, dist, hit = false, clear = () => Infinity } = {}) {
  if (!shield || !fusing || !(dist < BLAST_GAP) || fuseMs < (hit ? BRACE_LAST_MS : BRACE_MS)) return false;
  return clear() > FUSE_MS - fuseMs - 100;
}

/** PUR — sortir l'arme tout de suite, ou frapper d'abord avec ce qu'on tient ? Changer d'objet coûte 0,6 s de recharge. */
function drawFirst({ gap, held, weapon, ready }) {
  if (!weapon || held === weapon) return false;
  return !(ready && gap <= CHARGE_GAP);
}

/** PUR — cet autre monstre EN VUE empêche-t-il de se battre ? */
function crowds({ name, ranged, dist }) { return dist <= (ranged || name === 'creeper' ? ALONE_RADIUS : MELEE_RADIUS); }

/** Ce qu'on a déjà fait contre chaque creeper (dixp1/NethBot2 : 22 murs contre le même, 100 s perdues à 9 blocs du fer). */
function createFoeMemo() {
  const all = new Map();
  const of = (id) => {
    if (!all.has(id)) { if (all.size >= 20) all.delete(all.keys().next().value); all.set(id, { wall: -Infinity, hidden: -Infinity, runs: [] }); }
    return all.get(id);
  };
  const read = (id, f) => (all.has(id) ? f(all.get(id)) : false);
  return {
    noteWall(id, now) { of(id).wall = now; },
    noteHidden(id, now) { of(id).hidden = now; },
    noteRun(id, now) { of(id).runs.push(now); },
    walled: (id, now) => read(id, (m) => now - m.wall < MEMO_MS),
    known: (id, now) => read(id, (m) => now - m.hidden < KNOWN_MS),
    chased: (id, now) => read(id, (m) => m.runs.filter((t) => now - t < MEMO_MS).length >= 2),
  };
}

module.exports = {
  reachTo, isDead, exposed, wallHolds, wallCells, creeperMove, strikeStep, createVain, braceNow, drawFirst, crowds, createFoeMemo,
  BLAST_GAP, REACH, CHARGE_GAP, KEEP_GAP, LATE_FUSE_MS, IDLE_MS, FIGHT_HP, FIGHT_RADIUS, ALONE_RADIUS, MELEE_RADIUS, WALL_MIN, WALLED_MIN, SAFE_GAP,
};
