'use strict';
// ─── CREEPER : PARTIR TOUT DE SUITE, OU LE FRAPPER EN SPRINT (23/12) ─────────────────────────────────
// 6 morts sur les 8 dernières parties, toutes commencées à ≤ 4,3 blocs, 5 fois sur 6 avec un muret : poser deux blocs
// prend le temps qu'il fallait pour partir. carteB12/NethBot3 : cinq murs de suite en 17 s à 2,2-3,9 blocs, comptés
// bons, mort derrière le cinquième. Ce que fait un joueur : dos au creeper, en sprint (5,6 blocs/s contre 2,7) ; et
// s'il est seul avec lui, un coup en sprint juste avant les 3 blocs où la mèche s'allume. Le coup le renvoie à 6-7
// blocs, on recule le temps de recharger, et on recommence : quatre coups d'épée en pierre, trois avec une hache.
// PUR : aucune lecture du monde. Câblage : index.js, creeperFleeStep (le choix) et creeperMoveTick (les touches).

const { attackCooldownMs } = require('./aura');
const { CRIT } = require('./crit');
const { coverPlan, coverColumn } = require('./cover');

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
 * PUR — les cases à remplir pour qu'il ne nous voie plus, ou null. L'axe dominant seul ratait 35 murs sur 51 : dans une
 * galerie, un creeper en biais, les deux cases visées sont déjà de la roche et l'ouverture d'à côté reste ouverte. On essaie
 * les quatre colonnes voisines, puis deux à deux, et on garde celle qui ferme avec le moins de blocs ; une colonne sans rien
 * où s'accrocher (skills/takeCover.js) passe après. Rien ne ferme : le plan d'avant. `los` = threatgate.hasLineOfSight.
 */
function wallPlan({ blockAt, self, foe, los }) {
  const usual = wallCells({ blockAt, plan: coverPlan(self, foe) });
  if (!usual) return null;
  const dx = foe.x - self.x, dz = foe.z - self.z;
  const ex = [Math.sign(dx) || 1, 0], ez = [0, Math.sign(dz) || 1];
  const [a, b] = Math.abs(dx) >= Math.abs(dz) ? [ex, ez] : [ez, ex];
  const full = (x, y, z) => { const bl = blockAt(x, y, z); return !!bl && bl.boundingBox === 'block'; };
  const holds = ({ x, y, z }) => full(x, y, z) || full(x, y - 1, z)
    || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([i, k]) => full(x + i, y, z + k) || full(x + i, y - 1, z + k));
  const cols = [a, b, [-a[0], -a[1]], [-b[0], -b[1]]].map(([i, k]) => {
    const cells = wallCells({ blockAt, plan: coverColumn(self, i, k) });
    return { cells, loose: !holds(cells[0]) };
  });
  const bx = Math.floor(self.x), bz = Math.floor(self.z), key = (x, y, z) => x + ',' + y + ',' + z;
  const closes = (cells) => {
    const put = new Set(cells.map((c) => key(c.x, c.y, c.z)));
    // Deux blocs qui se touchent par l'arête : rien ne passe entre eux, mais le rayon échantillonné s'y faufile (diagonale exacte).
    for (const p of cells) for (const q of cells) {
      if (p.y !== q.y || Math.abs(p.x - q.x) !== 1 || Math.abs(p.z - q.z) !== 1) continue;
      for (const [x, z] of [[p.x, q.z], [q.x, p.z]]) if (x !== bx || z !== bz) put.add(key(x, p.y, z));
    }
    const at = (p) => (put.has(key(p.x, p.y, p.z)) ? { boundingBox: 'block' } : blockAt(p.x, p.y, p.z));
    return !exposed({ self, foe, clear: (from, to) => los(from, to, at) });
  };
  const pairs = cols.flatMap((c, i) => cols.slice(i + 1).map((d) => [c, d]));
  for (const group of [cols.map((c) => [c]), pairs]) {
    const found = group.map((g) => {
      const cells = g.flatMap((c) => c.cells);
      return { cells, loose: g.some((c) => c.loose), n: cells.filter((c) => !full(c.x, c.y, c.z)).length };
    }).filter((o) => closes(o.cells)).sort((o, p) => o.loose - p.loose || o.n - p.n)[0];
    if (found) return found.cells;
  }
  return usual;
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
 * @param {{gap, reach, fusing, fuseMs, ready, room, idleMs, hop}} o  gap : centre à centre ; room : la place derrière soi est
 *   libre ; idleMs : depuis quand on l'attend sans bouger ; hop : il vient, et un critique le tuera : on l'attend pour sauter
 */
function strikeStep({ gap, reach, fusing, fuseMs = 0, ready, room, idleMs = 0, hop = false } = {}) {
  if (ready && reach <= REACH) return 'hit';
  if (fusing) {
    if (room) return 'back';                                        // il ne bouge plus : au-delà de 7 blocs la mèche s'éteint
    return ready && fuseMs < LATE_FUSE_MS && gap <= CHARGE_GAP ? 'charge' : 'hold';
  }
  if (!ready) return room && gap < KEEP_GAP ? 'back' : 'hold';
  if (hop) return 'hold';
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
      if (hit) { since = null; mark = null; until = 0; return false; }   // un coup porte : ce combat mène quelque part, on n'y renonce plus
      if (now < until) return false;
      if (!ready || gap >= CHARGE_GAP) since = null; else if (since == null) since = now;
      // Il approche : l'attendre n'est pas perdre son temps, les 3,5 s repartent.
      if (!mark) mark = { gap, at: now - idleMs }; else if (gap <= mark.gap - 0.8 || gap > mark.gap + 2) mark = { gap, at: now };
      if ((since == null || now - since < VAIN_MS) && Math.min(idleMs, now - mark.at) < VAIN_FAR_MS) return false;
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

/** PUR — sortir l'arme tout de suite, ou frapper d'abord avec ce qu'on tient ? Changer d'objet coûte 0,6 s de recharge (hache : 1,25). */
function drawFirst({ gap, held, weapon, ready }) {
  if (!weapon || held === weapon) return false;
  return !(ready && gap <= CHARGE_GAP);
}

// L'ARME (24/12). 114 combats à l'épée de pierre : quatre coups, tué 26 fois sans perdre un PV ; trois coups, pas tué 15 fois,
// dont cinq grosses pertes et la mort de carteC30/NethBot3 (1,73). Renvoyé, il met 1,5 à 2,2 s à revenir (arène, 150 coups) :
// la recharge de la hache tient dedans, et un coup de moins est un aller-retour de moins. S'il ne recule pas (la roche derrière
// lui, dans un escalier), c'est la cadence qui compte, et l'épée va plus vite.
const BLOW = {
  sword: { wooden: 4, golden: 4, stone: 5, iron: 6, diamond: 7, netherite: 8 },
  axe: { wooden: 7, golden: 7, stone: 9, iron: 9, diamond: 9, netherite: 10 },
  pickaxe: { wooden: 2, golden: 2, stone: 3, iron: 4, diamond: 5, netherite: 6 },
  shovel: { wooden: 2.5, golden: 2.5, stone: 3.5, iron: 4.5, diamond: 5.5, netherite: 6.5 },
};
const RETURN_MS = 1500;
const HIT_GAP = 3.2;             // le coup part d'ici
const PACE = 2.7;                // blocs/s, quand il vient
const FLUNG_DIST = 1.1;          // un coup qui le renvoie le déplace d'autant en 0,3 s ; bloqué, jamais de plus d'un bloc
const SEE_MS = 300;
const SPARE_LATE_MS = 700;       // la mèche dure 1,5 s : frappé à sa moitié, il repart encore à 6 blocs
const LATE_MS = 500;             // une arme prête d'autant plus tard que l'autre : la mèche brûlerait devant une main vide
const RISE_MS = 350;             // un saut : le temps de monter et de commencer à retomber
const HOP_FUSE_MS = 1200;        // mèche allumée : le critique tombe avant, ou l'on ne saute pas

/** PUR — PV ôtés par un coup à pleine charge (Java 1.21). La table de survival.js compte exprès les haches comme les épées. */
function blowOf(name) {
  const m = /^([a-z]+)_(sword|axe|pickaxe|shovel)$/.exec(name || '');
  return (m && BLOW[m[2]][m[1]]) || 1;
}

/** PUR — un coup à un autre (un zombie au contact) pendant le combat ? Pas quand le creeper est à portée, ni si l'arme n'est pas rechargée à mi-mèche. */
function spareBlow({ gap, held }) { return gap > HIT_GAP + 0.3 && (gap - HIT_GAP) / PACE * 1000 + SPARE_LATE_MS >= attackCooldownMs(held); }

/** PUR — un coup va-t-il le renvoyer ? Rien de plein à sa hauteur, dans la case et demie derrière lui. */
function flings({ blockAt, self, foe }) {
  const dx = foe.x - self.x, dz = foe.z - self.z, n = Math.hypot(dx, dz);
  if (!(n > 0.05)) return true;
  const y = Math.floor(foe.y + 0.01);
  return ![0.8, 1.6].some((s) => { const b = blockAt(Math.floor(foe.x + dx / n * s), y, Math.floor(foe.z + dz / n * s)); return b && b.boundingBox === 'block'; });
}

/**
 * PUR — épée ou hache contre CE creeper → le nom de l'arme (null : aucune). Celle qui le tue en le moins de coups ; à égalité,
 * celle qui sera prête à son arrivée, et jamais d'échange qui ne gagne rien. Un autre monstre au contact : l'épée, pour les deux.
 * @param {{names, held, sinceMs, hp, gap, hitMs, flung, switched, crowd, crit}} o  sinceMs : âge de la recharge ; hitMs : depuis
 *   notre dernier coup sur lui ; flung : un coup le renvoie ; switched : arme déjà échangée depuis (deux creepers côte à côte :
 *   sans fin) ; crit : la place de sauter, donc le coup critique (crit.js)
 */
function creeperWeapon({ names, held, sinceMs = Infinity, hp = 20, gap = 0, hitMs = Infinity, flung = true, switched = false, crowd = false, crit = false } = {}) {
  const best = (re) => names.filter((n) => re.test(n)).sort((a, b) => blowOf(b) - blowOf(a) || attackCooldownMs(a) - attackCooldownMs(b))[0];
  const kit = [best(/_sword$/), best(/_axe$/)].filter(Boolean);
  if (kit.length < 2 || crowd) return kit[0] || null;
  if (kit.includes(held) && (switched || (!flung && hitMs < SEE_MS))) return held;   // trop tôt pour savoir s'il recule
  const top = Math.max(...kit.map(blowOf));
  const wait = (n) => Math.max(0, attackCooldownMs(n) - (n === held ? sinceMs : 0));
  const more = crit ? CRIT : 1;
  // Renvoyé : un coup par retour, et le critique seulement s'il le tue (hopNow). Collé : la cadence, et tout coup qu'on attend peut l'être.
  const hits = (left, blow, k) => (left <= 0 ? 0 : left <= blow * k ? 1 : 1 + hits(left - blow, top, k));
  const close = (left, k) => (left > 0 ? Math.min(...kit.map((n) => attackCooldownMs(n) + close(left - blowOf(n) * k, k))) : 0);
  const here = Math.max((gap - HIT_GAP) / PACE * 1000, RETURN_MS - hitMs);
  const at = (n) => Math.max(wait(n), here), late = Math.min(...kit.map(at)) + LATE_MS;
  const keys = (n) => {
    const b = blowOf(n), swap = n === held ? 0 : 1;
    if (!flung) return [wait(n) + close(hp - b * (wait(n) >= RISE_MS ? more : 1), more), close(hp - b, more), swap, attackCooldownMs(n)];
    return [crit && at(n) > late ? 1 : 0, hits(hp, b, more), hits(hp, b, 1), at(n), close(hp - b, 1), swap, Math.ceil(hp / b)];
  };
  const [a, b] = kit.map(keys), i = a.findIndex((v, k) => v !== b[k]);
  return i >= 0 && b[i] < a[i] ? kit[1] : kit[0];
}

/**
 * PUR — sauter pour un coup critique ? S'il le tue, et qu'un coup simple ne le tue pas : sans sprint, il recule moins ; mèche
 * allumée, un coup possible (`hit`) part tout de suite. Contre la roche il ne recule pas et chaque dixième compte : le saut
 * tient dans la recharge, ou rien (`ready` : l'arme est prête).
 */
function hopNow({ hp, blow, ready, hit, fusing, flung }) {
  if (hp <= blow) return false;
  return flung ? hp <= blow * CRIT && !(hit && fusing) : !ready;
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
  reachTo, isDead, exposed, wallHolds, wallCells, wallPlan, creeperMove, strikeStep, createVain, braceNow, drawFirst, blowOf, spareBlow, flings, creeperWeapon, hopNow, crowds, createFoeMemo,
  HOP_FUSE_MS, FLUNG_DIST, BLAST_GAP, REACH, CHARGE_GAP, KEEP_GAP, LATE_FUSE_MS, IDLE_MS, FIGHT_HP, FIGHT_RADIUS, ALONE_RADIUS, MELEE_RADIUS, WALL_MIN, WALLED_MIN, SAFE_GAP,
};
