'use strict';
const { swallow } = require('../swallow');
// Chasse de mobs PASSIFS pour se nourrir (kit de survie) : tue jusqu'à `count` proies proches
// (meilleure arme équipée), attend la mort (borné), va ramasser les drops sur place.
// N'engage JAMAIS un hostile ici (la défense est gérée par survival.js/reflexes).
//
// 22/10 (chrono de 61 min : 5× `no_prey:hunt_failed`, chacun = 20 s perdues) : la proie était confiée
// d'emblée à mineflayer-pvp, qui la suit avec SES propres Movements et un délai de 20 s — une vache à
// 40 blocs derrière un ruisseau n'était jamais rattrapée, et un seul échec terminait la sortie alors que
// trois autres bêtes broutaient à côté. Comme un joueur : on MARCHE d'abord jusqu'à la bête (pathfinder,
// nos Movements, borné), on ne frappe qu'une fois au contact, et une bête ratée est écartée pour la
// sortie — on passe à la suivante (au plus `maxFails` ratés).
const { bestWeapon } = require('../tools');
const { isReachablePrey } = require('../huntReach');
const { FOOD_POINTS } = require('../food');
let pfGoals; try { pfGoals = require('mineflayer-pathfinder').goals; } catch (e) { pfGoals = null; }

const APPROACH_NEAR = 3.5;          // assez près pour frapper (portée de mêlée ≈ 3)
// En deçà, mineflayer-pvp finit la poursuite lui-même (il l'a toujours fait, et son délai suffit) ;
// au-delà, c'est nous qui marchons — c'est là que les `hunt_failed` de 20 s naissaient.
const APPROACH_DIRECT = 16;
const APPROACH_MS = 30000;          // une bête à 96 blocs ≈ 20 s de marche ; au-delà on la laisse
const APPROACH_LEG_MS = 10000;      // la bête bouge : on re-vise sa position toutes les 10 s au plus
const KILL_TIMEOUT_MS = 15000;      // au contact, 3-4 coups suffisent ; 15 s = elle a fui
const CONTACT_EXTRA_MS = 10000;
const STALL_MS = 7000;              // ni rapprochement ni déplacement depuis 7 s (un calcul d'A* dure ≤ 5 s) : injoignable
const DETOUR_MS = 14000;            // on bouge mais on ne s'en rapproche plus : détour sans fin
const PICKUP_GOTO_MS = 6000;        // le butin est à quelques blocs
const GRACE_MS = 20000;             // à l'échéance, une bête PRESQUE rejointe (≤ GRACE_DIST, on avance) est finie
const GRACE_DIST = 32;
const DEFENSE_MAX_MS = 20000;       // un zombie à régler en chemin : la marche attend, sans compter le temps
const RETARGET_MS = 1000;           // cible pvp retirée par un réflexe : on refrappe au bout d'1 s

function _dist(bot, e) {
  const s = bot.entity && bot.entity.position;
  if (!s || !e || !e.position) return Infinity;
  if (typeof e.position.distanceTo === 'function') return e.position.distanceTo(s);
  return Math.hypot(e.position.x - s.x, e.position.y - s.y, e.position.z - s.z);
}

// Bêtes ratées récemment (toutes sorties confondues) : la sortie suivante préfère une AUTRE bête, sans
// jamais exclure celle-là (elle a pu descendre de sa butte). WeakMap : rien à purger.
const _missedAt = new WeakMap();
const MISSED_TTL_MS = 3 * 60000;
const MISSED_COST = 40;
const CLIMB_COST = 2.5;             // un bloc de dénivelé coûte bien plus qu'un bloc de plat (saut, creusement)

/** PUR — effort pour rejoindre une bête : distance à plat + dénivelé (cher) + déjà ratée. */
function preyCost(self, pos, { missed = false } = {}) {
  return Math.hypot(pos.x - self.x, pos.z - self.z) + CLIMB_COST * Math.abs(pos.y - self.y) + (missed ? MISSED_COST : 0);
}

/** La proie la moins coûteuse, hors bêtes ratées pendant cette sortie (`avoid` = Set d'entités). */
function _pickPrey(bot, { radius, names, avoid, at = Date.now() }) {
  const self = bot.entity && bot.entity.position;
  if (!self) return null;
  const ok = (x) => !!x && !avoid.has(x)
    && isReachablePrey(x, self, { radius: Infinity, names: Array.isArray(names) && names.length ? names : null });
  if (bot.entities && Object.keys(bot.entities).length) {
    let best = null; let bestCost = Infinity;
    for (const e of Object.values(bot.entities)) {
      if (!ok(e) || _dist(bot, e) > radius) continue;
      const m = _missedAt.get(e);
      const c = preyCost(self, e.position, { missed: m != null && at - m < MISSED_TTL_MS });
      if (c < bestCost) { best = e; bestCost = c; }
    }
    return best;
  }
  if (typeof bot.nearestEntity !== 'function') return null;
  const e = bot.nearestEntity(ok);
  if (!e) return null;
  return _dist(bot, e) <= radius ? e : null;
}

/**
 * Marche jusqu'à la bête, tant qu'on AVANCE. → true au contact, sinon la CAUSE :
 * 'lost' (disparue) | 'cancelled' | 'no_path' | 'stuck' (on ne s'en rapproche plus) |
 * 'fight' (combat sans fin en chemin) | 'timeout'.
 * 22/12 : 30 s étaient accordées à une bête même quand le bot restait sur place ; avec les 15 s de combat,
 * une seule bête injoignable mangeait la vague de 45 s — `hunt_failed kills:0` avec trois autres à côté.
 * Sans pathfinder (tests anciens, bot partiel) : true — mineflayer-pvp la suivra, comme avant.
 */
async function _approach(bot, prey, token, ms, { graceMs = 0, now = Date.now, tick = (t) => new Promise((r) => setTimeout(r, t)) } = {}) {
  if (!pfGoals || !bot.pathfinder || typeof bot.pathfinder.goto !== 'function') return true;
  // Tout près, mineflayer-pvp la rattrape seul (comportement historique, inchangé).
  if (_dist(bot, prey) <= APPROACH_DIRECT) return true;
  let t0 = now();
  let foughtMs = 0; let last = t0;
  let best = _dist(bot, prey); let bestAt = t0;       // dernier rapprochement
  let from = { ...bot.entity.position }; let movedAt = t0;   // dernier déplacement réel (contourner un étang éloigne)
  let leg = null;                                     // { x, z, at, d0, done, stolen }
  let dead = 0;                                       // jambes de suite finies sans se rapprocher (pas de chemin)
  const drop = () => { try { bot.pathfinder.setGoal(null); } catch (e) {} };
  for (;;) {
    const t = now();
    if (token && token.cancelled) { drop(); return 'cancelled'; }
    if (prey.isValid === false) { drop(); return 'lost'; }
    const d = _dist(bot, prey);
    if (d <= APPROACH_NEAR || (d <= APPROACH_DIRECT && leg)) { drop(); return true; }   // à portée de pvp : il finit la poursuite
    // DÉFENSE en cours (pvp vise un hostile) : le pathfinder est à elle. On attend, le temps ne compte pas ;
    // deux jambes volées par ce combat suffisaient à abandonner la bête (banc 22/12, zombie en chemin).
    const foe = bot.pvp && bot.pvp.target;
    if (foe && foe !== prey && foe.isValid !== false) {
      const dt = t - last;
      foughtMs += dt; t0 += dt; bestAt += dt; movedAt += dt; last = t;
      if (foughtMs >= DEFENSE_MAX_MS) return 'fight';
      leg = null;
      await tick(250);
      continue;
    }
    last = t;
    // Échéance : une bête presque rejointe n'est pas lâchée (banc 22/12 : vache à 10 blocs après 60 blocs de
    // marche, coupée à 45 s, puis expédition vers un AUTRE troupeau à 108 blocs).
    if (t - t0 >= ms && !(d <= GRACE_DIST && t - bestAt < 4000 && t - t0 < ms + graceMs)) { drop(); return 'timeout'; }
    if (d <= best - 2) { best = d; bestAt = t; }
    const me = bot.entity.position;
    if (Math.hypot(me.x - from.x, me.y - from.y, me.z - from.z) >= 3) { from = { x: me.x, y: me.y, z: me.z }; movedAt = t; }
    if ((t - bestAt >= STALL_MS && t - movedAt >= STALL_MS) || t - bestAt >= DETOUR_MS) { drop(); return 'stuck'; }
    const p = prey.position;
    const strayed = leg && t - leg.at >= 2000 && Math.hypot(p.x - leg.x, p.z - leg.z) > 4;
    // Deux jambes de suite FINIES d'elles-mêmes sans se rapprocher (NoPath, ou un goto qui « réussit » sur
    // place) : derrière l'eau, sur une île. Une jambe VOLÉE par un autre but (GoalChanged / PathStopped) ne
    // dit rien de la bête : on la repose.
    if (leg && leg.done && !leg.stolen) {
      dead = d >= leg.d0 - 1 ? dead + 1 : 0;
      if (dead >= 2) { drop(); return 'no_path'; }
    }
    if (!leg || leg.done || strayed || t - leg.at >= APPROACH_LEG_MS) {
      const cur = { x: p.x, z: p.z, at: t, d0: d, done: false, stolen: false };
      leg = cur;
      try {
        Promise.resolve(bot.pathfinder.goto(new pfGoals.GoalNear(p.x, p.y, p.z, 2)))
          .then(() => { cur.done = true; }, (e) => { cur.stolen = /GoalChanged|PathStopped/.test(String(e && e.name)); cur.done = true; });   // rejet compris : jamais orphelin
      } catch (e) { cur.done = true; }
    }
    await tick(250);
  }
}

/**
 * Fin de combat PROPRE. `pvp.stop()` appelle `pathfinder.stop()`, qui n'arrête rien si aucun chemin n'est en
 * cours : il ARME un drapeau, et le setGoal SUIVANT (le ramassage, la bête d'après) est aussitôt annulé
 * (`path_stop`, but remis à null) ; faute de `path_stop`, pvp rappelle en plus `setGoal(null)` 5 s plus tard.
 * On consomme le drapeau tout de suite. Jamais par-dessus un combat contre un AUTRE (défense) ni un but
 * posé entre-temps par un réflexe.
 * Depuis pvpStop.js (posé par index.js) pvp.stop() n'arme plus ce drapeau ; ceci reste pour le plugin d'origine.
 */
function endFight(bot, prey) {
  try {
    const target = bot.pvp && bot.pvp.target;
    if (target && target !== prey) return;
    try { const r = bot.pvp.stop(); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) {}
    const pf = bot.pathfinder;
    if (!pf || typeof pf.setGoal !== 'function') return;
    const g = pf.goal;
    if (g && g.entity !== prey) return;
    pf.setGoal(null);
  } catch (e) { swallow('hunt:end_fight', e); }
}

/** Trajet de ramassage BORNÉ : `goto` peut ne jamais rendre (chemin fini, but non atteint). */
async function _pickup(bot, last, ms, deps) {
  const go = () => {
    if (deps.goto) return deps.goto(last);
    if (pfGoals && bot.pathfinder && bot.pathfinder.goto) return bot.pathfinder.goto(new pfGoals.GoalNear(last.x, last.y, last.z, 1));
    return null;
  };
  let timer = null;
  const p = Promise.resolve().then(go).then(() => 'ok', () => 'error');
  const r = await Promise.race([p, new Promise((res) => { timer = setTimeout(() => res('timeout'), ms); })]);
  clearTimeout(timer);
  if (r === 'timeout') { try { bot.pathfinder.setGoal(null); } catch (e) {} }
  return r;
}

// COMPTAGE HONNÊTE (25/10, monde de 8 h : `food_trip_done {arrived:true, kills:4, got:0}`) : un « kill »
// était compté dès que `prey.isValid` tombait à faux — or une entité devient invalide AUSSI quand elle
// sort de la portée de suivi du serveur (entity_destroy sans mort). Quatre « kills », zéro viande, et le
// troupeau (périmé) n'était jamais oublié parce que l'expédition « avait tué ». Désormais, sur un vrai
// bot (émetteur d'événements), une proie disparue ne compte que si sa MORT a été vue (`entityDead`) ou
// si la nourriture en poche a augmenté ; sinon c'est une proie PERDUE (`lost`, comptée en échec).
// Bot sans `on` (doublures des tests anciens) : comportement historique.

/** Pièces comestibles en poche (FOOD_POINTS) — 0 si l'inventaire est illisible. */
function _foodCount(bot) {
  try {
    const items = (bot.inventory && typeof bot.inventory.items === 'function') ? bot.inventory.items() : [];
    let n = 0;
    for (const it of items || []) {
      if (it && typeof it.name === 'string' && Object.prototype.hasOwnProperty.call(FOOD_POINTS, it.name)) n += Number(it.count) || 0;
    }
    return n;
  } catch (e) { return 0; }
}

/**
 * PUR — verdict sur une proie qui n'est plus valide.
 * s = { tracked: bool (on écoute entityDead), died: bool, foodBefore, foodAfter }
 * → 'kill' | 'lost'
 */
function preyOutcome(s = {}) {
  if (!s.tracked) return 'kill';                                   // historique : pas d'événement à lire
  if (s.died) return 'kill';
  if ((Number(s.foodAfter) || 0) > (Number(s.foodBefore) || 0)) return 'kill';
  return 'lost';                                                    // sortie de portée, pas une mort
}

/**
 * huntPassive(bot, {count, maxDistance, names, maxFails, ms}, token, deps) → {ok, kills, fails, causes?, lost?}
 * deps : sleep, goto (ramassage), approach(prey,{ms,token})→true|false|cause, killTimeoutMs, approachMs, pickupMs,
 *        pickupGotoMs, retargetMs, now, tick, onPrey({name,outcome,dist,left,took_ms}).
 * `names` (optionnel) : ne chasser QUE ces espèces (ex. ['sheep'] pour la laine du lit, cf. bed.js).
 * `ms` (optionnel) : échéance de la chasse — elle rend elle-même la main avec ce qu'elle a tué. Coupée de
 * l'extérieur (withTimeout), ses prises et ses causes d'échec étaient perdues (`kills:0` avec de la viande en poche).
 * `causes` : { stuck | no_path | fight | timeout | lost | escaped | deadline | unreachable : n }.
 */
async function huntPassive(bot, { count = 1, maxDistance = 32, names = null, maxFails = 2, ms = null } = {}, token = null, deps = {}) {
  const sleep = deps.sleep || ((t) => new Promise((r) => setTimeout(r, t)));
  const now = deps.now || Date.now;
  const killTimeoutMs = deps.killTimeoutMs || KILL_TIMEOUT_MS;
  const approachMs = deps.approachMs || APPROACH_MS;
  const retargetMs = deps.retargetMs != null ? deps.retargetMs : RETARGET_MS;
  const start = now();
  const left = () => (Number.isFinite(ms) ? ms - (now() - start) : Infinity);
  const contactMs = deps.contactMs != null ? deps.contactMs : (deps.killTimeoutMs ? 0 : CONTACT_EXTRA_MS);
  const graceMs = Number.isFinite(ms) ? (deps.graceMs != null ? deps.graceMs : GRACE_MS) : 0;
  const avoid = new Set();
  const causes = {};
  let kills = 0;
  let fails = 0;
  let lost = 0;
  const tracked = typeof bot.on === 'function';
  const dead = new Set();
  const onDead = (e) => { try { dead.add(e); } catch (err) {} };
  if (tracked) { try { bot.on('entityDead', onDead); } catch (e) {} }
  const cancelled = () => !!(token && token.cancelled);
  try {
  while (kills < count && fails < maxFails && left() > 0) {
    if (cancelled()) break;
    const prey = _pickPrey(bot, { radius: maxDistance, names, avoid });
    if (!prey) break;                                       // plus de proie → on rend ce qu'on a
    const tPrey = now();
    const dist0 = _dist(bot, prey);
    const report = (outcome) => {
      if (typeof deps.onPrey !== 'function') return;
      try { deps.onPrey({ name: prey.name, outcome, dist: Math.round(dist0), left: Math.round(_dist(bot, prey)), took_ms: now() - tPrey }); } catch (e) { swallow('hunt:on_prey', e); }
    };
    const miss = (cause) => {
      avoid.add(prey); _missedAt.set(prey, Date.now()); fails++;
      if (cause === 'lost') lost++;
      causes[cause] = (causes[cause] || 0) + 1;
      report(cause);
    };
    const aMs = Math.min(approachMs, left());
    const near = deps.approach
      ? await deps.approach(prey, { ms: aMs, token })
      : await _approach(bot, prey, token, aMs, { now, tick: deps.tick, graceMs: aMs >= approachMs ? 0 : graceMs });
    if (cancelled()) break;
    if (near !== true) {                                    // injoignable : la suivante
      miss(left() <= 0 ? 'deadline' : (typeof near === 'string' ? near : 'unreachable'));
      continue;
    }
    const w = bestWeapon(bot);
    if (w) { try { await bot.equip(w, 'hand'); } catch (e) {} }
    if (cancelled()) break;
    let last = prey.position;
    const food0 = _foodCount(bot);
    const strike = () => {
      try { const a = bot.pvp.attack(prey); if (a && typeof a.catch === 'function') a.catch(() => {}); } catch (e) { swallow('hunt:attack', e); }
    };
    strike();
    const hitMs = left() < killTimeoutMs ? Math.max(left(), graceMs) : killTimeoutMs;   // rejointe : on la finit
    const t0 = now();
    let struckAt = t0;
    let best = _dist(bot, prey); let bestAt = t0;
    let stalled = false;
    // Blessée et encore au contact au bout de 15 s (banc 22/12 : vache lâchée à 3 blocs) : on la finit.
    while (prey.isValid && (now() - t0 < Math.min(killTimeoutMs, hitMs)
      || (now() - bestAt < 2000 && now() - t0 < Math.min(killTimeoutMs, hitMs) + contactMs))) {
      if (cancelled()) break;
      if (prey.position) last = prey.position;              // suivre la proie (elle fuit)
      const d = _dist(bot, prey);
      if (d <= best - 1.5 || d <= APPROACH_NEAR + 0.5) { best = Math.min(best, d); bestAt = now(); }
      if (now() - bestAt >= STALL_MS) { stalled = true; break; }   // hors de portée et on ne gagne plus rien
      // Un réflexe (creeper, fuite, ramassage) a retiré la cible : sans ça le bot restait planté devant la bête.
      if ('target' in bot.pvp && !bot.pvp.target && now() - struckAt >= retargetMs) { struckAt = now(); strike(); }
      await sleep(250);
    }
    endFight(bot, prey);
    if (cancelled()) break;
    if (prey.isValid) { miss(left() <= 0 ? 'deadline' : (stalled ? 'stuck' : 'escaped')); continue; } // on n'insiste pas sur CELLE-LÀ
    // Disparue sans mort vue : sortie de portée de suivi. Pas de ramassage (rien n'est tombé), pas de kill.
    if (tracked && !dead.has(prey) && preyOutcome({ tracked, died: false, foodBefore: food0, foodAfter: _foodCount(bot) }) === 'lost') {
      miss('lost'); continue;
    }
    kills++;
    if (cancelled()) break;                                 // expiré pendant le coup : pas de trajet de ramassage
    // ramasser les drops : aller sur le lieu de mort (pickup automatique au contact)
    await _pickup(bot, last, deps.pickupGotoMs != null ? deps.pickupGotoMs : PICKUP_GOTO_MS, deps);
    await sleep(deps.pickupMs != null ? deps.pickupMs : 800);
    report('kill');
  }
  } finally {
    if (tracked) { try { (bot.removeListener || bot.off).call(bot, 'entityDead', onDead); } catch (e) {} }
  }
  const out = { ok: kills > 0, kills, fails };
  if (lost > 0) out.lost = lost;                            // champ AJOUTÉ seulement quand il dit quelque chose
  if (Object.keys(causes).length) out.causes = causes;
  return out;
}

module.exports = { huntPassive, preyOutcome, endFight, preyCost, APPROACH_NEAR, APPROACH_MS, KILL_TIMEOUT_MS, STALL_MS, GRACE_MS };
