'use strict';
// ─── BOUCLIER TENU EN CONTINU (25/10, run Hard keepInventory OFF) ─────────────────────────────────
// Mesure (22 morts « shot by Skeleton » depuis 12:05 UTC) : les 2 bots qui avaient un bouclier en main
// secondaire sont morts SANS l'avoir levé une seule fois — NethBot3 (session 744, 4 pièces de fer +
// bouclier) : `block wall` 9 PV → `cover corner` 4 PV → mort. Cause : `bot.inventory.items()` couvre les
// slots 9..44, la main secondaire (slot 45) n'y est PAS → `_skelShield()` rendait null dès que le
// bouclier était équipé : `hasShield:false` dans la décision et `_skelShieldUp` ne levait rien. Et même
// trouvé, le bouclier ne montait que par impulsions de 2 s.
// Ce que fait un joueur : bouclier levé TANT QU'UN SQUELETTE LE VOIT (il bloque toute flèche de face),
// baissé le temps de frapper quand la cible est à portée, baissé pour manger. Vanilla : le bouclier ne
// bloque qu'après 5 ticks d'utilisation — relancer `use_item` sans cesse le rendrait inutile, donc on ne
// relève QUE sur une transition baissé → levé.
// Décisions PURES ici ; le tick (index.js shieldGuardTick) ne fait que lire le monde et brancher.

const GUARD_RANGE = 16;      // portée de tir d'un squelette (SKEL_RANGE)
const STRIKE_REACH = 3.2;    // portée de coup (mineflayer-pvp attackRange 3 + marge)

function _num(x) { return typeof x === 'number' && Number.isFinite(x); }

/** PUR — le bouclier du bot : main secondaire (slot 45) d'abord, sinon dans le sac. Rend l'item ou null. */
function shieldItem({ offhand, items } = {}) {
  if (offhand && offhand.name === 'shield') return offhand;
  const list = Array.isArray(items) ? items : [];
  return list.find((i) => i && i.name === 'shield') || null;
}

/**
 * PUR — posture du bouclier : 'up' | 'down' | 'hold' (ne rien toucher).
 * @param {{hasShield:boolean, threats:Array<{dist:number, los:boolean, hot?:boolean, due?:boolean}>, eating:boolean,
 *          strikeDist:number|null, moving?:boolean, range?:number, reach?:number}} s
 *   threats    = tireurs connus (squelettes/stray/bogged) avec leur distance et ligne de vue ; `due` : une flèche peut arriver
 *   eating     = la main principale est en cours d'utilisation (repas) — interrompu seulement si une flèche arrive
 *   strikeDist = distance à la cible qu'on frappe (charge/riposte pvp), null si on ne frappe pas
 *   moving     = on va quelque part : entre deux flèches, bouclier baissé, on court
 *   flight     = fuite dédiée (creeper, lave, nage…) : derrière un bouclier on marche, on ne fuit pas
 *   `blast` sur une menace : un creeper va sauter et on l'attend là (index.js, creeperBrace) → levé quoi qu'il arrive
 */
function shieldStance({ hasShield, threats, eating, strikeDist, moving = false, flight = false, range = GUARD_RANGE, reach = STRIKE_REACH } = {}) {
  if (hasShield && Array.isArray(threats) && threats.some((t) => t && t.blast)) return 'up';
  if (!hasShield || flight) return 'down';
  const seen = (Array.isArray(threats) ? threats : [])
    .filter((t) => t && (t.los !== false || t.hot) && _num(t.dist) && t.dist <= range + (t.due ? FAR_SHOT : 0));
  if (seen.some((t) => t.due)) return 'up';
  if (eating) return 'hold';
  // frapper : impossible bouclier levé → baissé le temps du coup (le tick suivant le relève si la cible
  // s'éloigne). C'est le « baisse, frappe, relève » du joueur.
  if (_num(strikeDist) && strikeDist <= reach) return 'down';
  return seen.length && !moving ? 'up' : 'down';
}

/** PUR — action à envoyer : 'raise' (transition seulement), 'lower', ou null. */
function shieldAction({ stance, raised } = {}) {
  if (stance === 'up' && !raised) return 'raise';
  if (stance === 'down' && raised) return 'lower';
  return null;
}

// ─── AU RYTHME DE L'ARC, FACE AU TIREUR (23/12) ──────────────────────────────────────────────────────────────────────
// Rejoué en arène (vrais squelettes, carteC10/NethBot3 22,49) : 13 flèches, 10 reçues, 0 parée. Le bouclier était levé trois
// fois sur dix, mais le bot regardait son chemin (113 à 180° du tireur), ou il venait de le relever après un coup (16 à 96 ms ;
// il couvre au bout de 250), ou il mangeait. Un joueur regarde l'arc : bandé, il lève et fait face ; la flèche passée, il a une
// seconde pour frapper ou courir. L'arc bandé se voit de chez le client (metadata 8, bit 1) 0,9 à 0,95 s avant la flèche.
const DRAW_UP_MS = 400;        // arc bandé depuis ce temps : on lève (0,25 s pour couvrir, le reste pour les à-coups)
const DRAW_MS = 925;           // de l'arc bandé (à l'écran) à la flèche
const ARROW_MS = 31;           // par bloc parcouru
const LOOSE_LAG_MS = 70;       // l'arc se relâche à l'écran ce temps après la flèche
const AFTER_SHOT_MS = 200;     // marge comprise
const LOS_MS = 150;            // ligne de vue relue au plus à ce rythme : c'est elle qui coûte
const HOT_MS = 3000;           // vue coupée, il garde l'arc bandé et tire dès qu'il nous revoit
const FAR_SHOT = 4;            // il s'éloigne en courant : l'arc déjà bandé tire quand même, et la flèche le rattrape à 17 ou 18 blocs

/** Les tireurs à portée, d'un tick à l'autre. `sees(e)` : ce tireur voit-il le bot ? */
function createShooterWatch({ sees, range = GUARD_RANGE } = {}) {
  const known = new Map();
  let read = 0, missed = 0;    // flèches parties d'un arc vu bandé, ou vu au repos (serveur qui cache les arcs)
  return {
    scan(list, me, now) {
      const out = [];
      for (const e of list) {
        const dist = Math.hypot(e.position.x - me.x, e.position.y - me.y, e.position.z - me.z);
        let k = known.get(e.id);
        if (!(dist <= range + (k ? FAR_SHOT : 0))) continue;
        const drawn = !!(Number(e.metadata && e.metadata[8]) & 1);
        // Apparu l'arc déjà bandé : depuis quand ? Il peut lâcher tout de suite.
        if (!k) known.set(e.id, k = { drawn, at: -Infinity, from: now, shotAt: -Infinity, loosedAt: -Infinity, landedAt: -Infinity, los: false, losAt: -Infinity, seenAt: -Infinity, blind: false });
        const spent = now - k.landedAt < 300;      // sa flèche a déjà touché : l'arc encore bandé à l'écran n'en a pas d'autre
        if (drawn !== k.drawn) { if (!drawn && !spent) k.loosedAt = now; k.drawn = drawn; k.at = now; }
        if (now - k.losAt >= LOS_MS) { k.los = !!sees(e); k.losAt = now; }
        if (k.los) k.seenAt = now;
        k.t = now;
        const fly = dist * ARROW_MS;
        const flying = !k.drawn && now - k.loosedAt <= fly + AFTER_SHOT_MS;
        const shot = flying || (k.drawn && !spent && now - k.at >= DRAW_UP_MS);
        if (dist > range && !shot) continue;
        const due = k.blind || (missed >= 2 && missed > read) || shot;
        // Dans combien de temps elle touche : comptée de son apparition, sinon de ce que montre l'arc. `maxMs` : au plus tard.
        const gone = Number.isFinite(k.shotAt) && k.shotAt >= (k.drawn ? k.at : k.loosedAt - 300);
        const left = !k.drawn && !flying ? Infinity : gone ? k.shotAt - now : k.drawn ? Math.max(0, k.at + DRAW_MS - now) : k.loosedAt - LOOSE_LAG_MS - now;
        const last = k.drawn && !gone && k.at === -Infinity ? Math.max(0, k.from + DRAW_MS - now) : left;
        out.push({ id: e.id, e, dist, los: k.los, drawn: k.drawn, due, hot: (k.drawn || flying) && now - k.seenAt < HOT_MS + AFTER_SHOT_MS, inMs: left + fly, maxMs: last + fly });
      }
      if (known.size > 32) for (const [id, k] of known) if (now - k.t > 10000) known.delete(id);
      return out.sort((a, b) => a.dist - b.dist);
    },
    /** Une flèche de ce tireur vient d'apparaître ; `e` : lui, son arc est encore bandé à l'écran même si aucun tick ne l'a lu. */
    shot(id, now, e = null) {
      const k = known.get(id);
      if (!k) return;
      k.shotAt = now;
      if (k.drawn || now - k.loosedAt <= 1500 || (e && Number(e.metadata && e.metadata[8]) & 1)) { read++; return; }
      k.blind = true; missed++;
    },
    /** Sa flèche vient d'être parée ou reçue : rien n'arrive plus de lui avant la suivante. */
    landed(id, now) {
      const k = known.get(id);
      if (k) Object.assign(k, { landedAt: now, loosedAt: -Infinity, shotAt: -Infinity });
    },
  };
}

const GONE_BY_MS = 120;        // attendue depuis plus que ça : elle est passée à côté
/** PUR — sa flèche va tomber ici : arc bandé et il nous voit, ou déjà partie. (`due` le dit aussi, par prudence, d'un tireur dont l'arc ne se lit pas.) */
function arrowComing(t) { return !!t.due && !!(t.los || (t.hot && !t.drawn)) && Number.isFinite(t.inMs) && t.inMs > -GONE_BY_MS; }

/** PUR — la flèche vise où l'on est ; à cette vitesse (blocs/s), elle tombe derrière. `foe`, `me` : positions. */
function arrowMisses({ me, foe, v } = {}) {
  const dx = foe.x - me.x, dz = foe.z - me.z, d = Math.hypot(dx, dz);
  if (!v || !(d > 1)) return false;
  const across = Math.abs(v.x * dz - v.z * dx) / d * (d * ARROW_MS / 1000);
  return across >= 0.85 + 0.034 * d;      // demi-largeur touchable 0,6, un quart de bloc de marge, dispersion en Hard
}

const _wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const QUARTER = Math.PI / 2;

const ARROW_HP = 6;            // reçue en Hard : 5 à 7,5
const TURN_MS = 250;           // un demi-tour prend trois ticks : ce qui arrive plus tard que la première aura son tour
const GONE_MS = 80;            // attendue depuis plus que ça : elle est passée

/**
 * PUR — la part de ce qui vient à `off` du regard (radians), d'un archer à `dist` blocs, que le bouclier arrête. Le jeu compare au regard
 * l'endroit où la flèche ENTRE dans le joueur, pas l'archer : près des 90° elle passe plus ou moins, selon sa dispersion.
 */
function covered(off, dist) { return 1 / (1 + Math.exp((Math.abs(off) * 180 / Math.PI - 90) * 1.42 / Math.max(dist, 5))); }

/**
 * PUR — où tourner le bouclier (lacet mineflayer) : là où il sauve le plus de PV de ce qui arrive (`due`, `inMs`, `hp`), donc au milieu de deux
 * flèches jusqu'à presque un demi-tour ; dos à dos, vers la première, puis vers l'autre. Rien en route : le plus proche. Ceux dont rien
 * n'arrive comptent dans un même quart. `still` : couverts à plus de 45° du regard, un pas de côté en découvrirait un.
 */
function aimBearing(threats, me) {
  const seen = threats.filter((t) => t.los || t.hot);
  if (!seen.length) return null;
  const yawTo = (t) => Math.atan2(me.x - t.e.position.x, me.z - t.e.position.z);
  const when = (t) => (Number.isFinite(t.inMs) ? t.inMs : 0), gone = (t) => when(t) < -GONE_MS;
  const due = seen.filter((t) => t.due).sort((a, b) => gone(a) - gone(b) || when(a) - when(b));
  let first = due[0] || seen[0], base = yawTo(first), lo = 0, hi = 0;
  if (due.length > 1) {
    const hp = (t) => (t.hp || ARROW_HP) * (gone(t) || when(t) > when(due[0]) + TURN_MS ? 0.3 : 1);
    const yaws = due.map(yawTo), n = yaws.length;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) yaws.push(yaws[i] + _wrap(yaws[j] - yaws[i]) / 2);
    let best = -1;
    for (const y of yaws) {
      const saved = due.reduce((s, t) => s + hp(t) * covered(_wrap(yawTo(t) - y), t.dist), 0);
      if (saved > best + 1e-6) { best = saved; base = y; }
    }
    const held = due.filter((t) => Math.abs(_wrap(yawTo(t) - base)) < QUARTER);
    first = held[0] || first;
    for (const t of held) { const a = _wrap(yawTo(t) - base); lo = Math.min(lo, a); hi = Math.max(hi, a); }
  }
  const still = hi - lo > QUARTER;
  for (const t of seen) {
    const a = _wrap(yawTo(t) - base);
    if (Math.max(hi, a) - Math.min(lo, a) <= QUARTER) { lo = Math.min(lo, a); hi = Math.max(hi, a); }
  }
  const p = first.e.position;
  return { id: first.id, yaw: _wrap(base + (lo + hi) / 2), pitch: Math.atan2(p.y - me.y, Math.hypot(p.x - me.x, p.z - me.z)), still };
}

// ─── EN PLEINE FUITE, LA FLÈCHE D'ABORD (24/12) ──────────────────────────────────────────────────────────────────────
// 26 parties : 14 des 24 flèches reçues bouclier au bras l'ont été en fuyant (12 un creeper à 5-10 blocs, mèche éteinte, 2 un groupe) :
// le bouclier restait baissé toute la fuite. Un joueur se retourne juste avant la flèche, la prend sur le bouclier, et repart.
const FLIGHT_LEAD_MS = 450;    // 250 pour couvrir, trois ticks pour se tourner : une demi-seconde au pas, pas plus
const FLIGHT_KEEP_MS = 600;    // déjà levé quand la fuite commence : plus loin que ça, il court d'abord
const FLIGHT_LATE_MS = 200;    // il ne couvrirait plus à temps : autant courir. Levé, à deux ticks de la flèche, il le reste
const CREEPER_PACE = 2.7;      // blocs/s
const CREEPER_GAP = 3.4;       // il allume à 3 blocs ; la course l'éteint (au-delà de 7) bien avant qu'il saute
const CREEPER_GAP_FACED = 2.4; // devant, son souffle est sur le bouclier lui aussi
const CREEPER_OUT = 6.3;       // en mèche il ne marche plus, et son souffle s'arrête à 6 blocs
const RESTART_MS = 250;        // le temps de se relancer, un zombie dans le dos
const HELD_OFF = 75 * Math.PI / 180;

/**
 * PUR — en fuite, s'arrêter pour la flèche qui arrive ? → { up, why, face } ; `face` : ceux à couvrir aussi (aimBearing).
 * why : wait (il court encore) | late | cross (elle tombera derrière) | fuse | near (un creeper) | melee | null (rien n'arrive).
 * @param {{shots:Array, creepers:Array<{id,e,dist,fusing}>, foes:Array<{id,e,dist,inMs,hp}>, up:boolean}} o
 *   shots : createShooterWatch.scan ; foes : ceux de mêlée, `inMs` avant leur premier coup si l'on s'arrête ; up : bouclier déjà levé
 */
function flightParry({ me, v = null, up = false, shots = [], creepers = [], foes = [] } = {}) {
  const no = (why) => ({ up: false, why, face: [] });
  const s = shots.filter(arrowComing).sort((a, b) => a.inMs - b.inMs)[0];
  if (!s) return no(null);
  if (s.inMs > (up ? FLIGHT_KEEP_MS : FLIGHT_LEAD_MS)) return no('wait');
  if (!up) {
    if (s.maxMs < FLIGHT_LATE_MS) return no('late');
    if (arrowMisses({ me, foe: s.e.position, v })) return no('cross');
  }
  const until = Math.max(0, s.maxMs);
  const close = foes.filter((f) => f.inMs < until + RESTART_MS).map((f) => ({ id: f.id, e: f.e, dist: f.dist, los: true, due: true, inMs: f.inMs, hp: f.hp }));
  const face = close.concat(creepers.map((c) => ({ id: c.id, e: c.e, dist: c.dist, los: true, due: false })));
  const { yaw } = aimBearing(face.concat(shots), me);
  const held = (t) => Math.abs(_wrap(Math.atan2(me.x - t.e.position.x, me.z - t.e.position.z) - yaw)) <= HELD_OFF;
  if (up && until <= FLIGHT_LATE_MS && held(s)) return { up: true, why: null, face };
  if (creepers.some((c) => c.fusing && c.dist < CREEPER_OUT)) return no('fuse');
  // Déjà levé et la flèche presque là : repartir le découvre pour rien (arène, deux flèches) ; allumé, il laisse encore 1,5 s.
  if (!(up && until <= FLIGHT_LEAD_MS)
    && creepers.some((c) => c.dist - CREEPER_PACE * until / 1000 < (held(c) ? CREEPER_GAP_FACED : CREEPER_GAP))) return no('near');
  if (!held(s) || !close.every(held)) return no('melee');
  return { up: true, why: null, face };
}

const STEP = Math.PI / 4;
const LEAN = 12.5 * Math.PI / 180;
/**
 * PUR — les touches et le regard pour aller vers `heading` (lacet) le bouclier vers `bearing`. Huit directions de marche : le
 * regard tombe entre 10° d'un côté et 35° de l'autre, celui qui traîne ; la flèche vise où l'on était, elle tape l'arrière.
 * `prev` = pas précédent (k), gardé tant qu'il convient : un cap qui tremble ne fait pas danser les touches.
 */
function guardSteer({ heading, bearing, prev = null } = {}) {
  const keys = { forward: false, back: false, left: false, right: false };
  if (!_num(heading)) return Object.assign(keys, { yaw: bearing, k: null });
  const across = Math.sin(_wrap(heading - bearing));
  const lean = Math.abs(across) < 0.26 ? 0 : across > 0 ? -LEAN : LEAN;
  let k = null, best = Infinity;
  for (let i = -3; i <= 4; i++) {
    const miss = Math.abs(_wrap(heading - i * STEP - bearing - lean)) - (i === prev ? 0.12 : 0);
    if (miss < best) { best = miss; k = i; }
  }
  const s = Math.sin(k * STEP), c = Math.cos(k * STEP);
  return { forward: c > 0.1, back: c < -0.1, left: s > 0.1, right: s < -0.1, yaw: _wrap(heading - k * STEP), k };
}

// ─── ÉPINGLÉ DERRIÈRE SON BOUCLIER (24/12) ───────────────────────────────────────────────────────────────────────────
// siteD15/NethBot3, 10,92 à 11,47 min : 33 s sur la même case, seize flèches parées, un seul squelette à 10 blocs. Aucune ne blessait :
// personne n'allait le chercher.
const PIN_MS = 4000;           // au pas du bouclier (0,86 bloc/s) il aurait fait plus de trois blocs
const PIN_STEP = 1.5;
/** PUR — bouclier levé et sur place depuis trop longtemps ? `since` : { x, y, z, at } de la levée, null s'il est baissé ; `seen` : un tireur nous voit. */
function pinnedDown({ me, since, now, seen } = {}) {
  return !!since && !!seen && now - since.at >= PIN_MS && Math.hypot(me.x - since.x, me.y - since.y, me.z - since.z) < PIN_STEP;
}

module.exports = { shieldItem, shieldStance, shieldAction, createShooterWatch, arrowComing, arrowMisses, covered, aimBearing, flightParry, guardSteer, pinnedDown, GUARD_RANGE, STRIKE_REACH };
