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
const { isReachablePrey, PASSIVE_NAMES } = require('../huntReach');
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
// PAR ÉTAPES (23/12, 150 poursuites : 86 % de prises sous 15 blocs, 26 % à 60-75, 0-9 % au-delà). Viser d'emblée la
// bête à 60-95 blocs = un A* de 5 s qui expire (« Took to long to decide path »), dont le chemin partiel était jeté
// puis recalculé : 21 des 41 échecs sont restés SUR PLACE. On marche vers elle par bonds courts, en contournant.
const STAGE_DIST = 28;              // au-delà : une étape ; en deçà : la bête elle-même
const STAGE_LEN = 24;
const STAGE_THINK_MS = 2500;        // pas bougé au bout de 2,5 s : ce cap ne passe pas, on en essaie un autre
const STAGE_TURNS = [0, 45, -45, 90];
const SWITCH_GAIN = 10;             // en route, une autre bête nettement plus accessible : on change
const MAX_SWITCH = 4;
const LOOT_RADIUS = 6;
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
// Une bête qui porte quelqu'un n'est pas une proie : c'est la monture d'un bébé zombie (25/12).
const _mounted = (e) => !!(e.passengers && e.passengers.length);
const MISSED_TTL_MS = 3 * 60000;
const MISSED_COST = 40;
const MISSED_NEAR = 12;
const MISSED_MOVED = 24;
const HERD_BONUS = 5;               // une bête en troupeau : les suivantes sont à deux pas
const CLIMB_COST = 2.5;             // un bloc de dénivelé coûte bien plus qu'un bloc de plat (saut, creusement)

// Un poulet ou un lapin prend le même temps qu'un cochon et rapporte quatre fois moins (211 prises, 23/12 : 1,5 point contre 5,5).
const SPECIES_COST = { sheep: 10, chicken: 16, rabbit: 24 };
// Un lapin rapporte 0,9 point pour 11 s de course (81 poursuites, 23/12 : 906 s, 72 points) : seulement quand la faim ou la vie manque.
const RABBIT_HUNGER = 8;
const RABBIT_HP = 10;
function worthIt(bot, e) { return e.name !== 'rabbit' || !(bot.food > RABBIT_HUNGER) || bot.health <= RABBIT_HP; }

// Points crus en poche par prise, 290 prises relevées (23/12) ; le temps : 3 s pour tuer et ramasser, 4,3 blocs par seconde en route.
const MEAT = { cow: 5, mooshroom: 5, pig: 6, sheep: 2, chicken: 2, rabbit: 0.6 };
/** PUR — ce qu'une bête rapporte par seconde de chasse (`effort` = preyCost). */
function preyRate(name, effort) { return (MEAT[name] || 2) / (3 + Math.max(0, effort) / 4.3); }

/** Bêtes autour de celle-ci (elle comprise, ≤ 12 blocs) : un troupeau vaut le détour, pas une bête seule. */
function preyGroup(bot, prey) {
  const at = prey && prey.position;
  return at ? Object.values(bot.entities || {}).filter((e) => e && e.position && e.isValid !== false && !_mounted(e) && PASSIVE_NAMES.includes(e.name) && worthIt(bot, e)
    && Math.hypot(e.position.x - at.x, e.position.z - at.z) <= 12 && Math.abs(e.position.y - at.y) <= 6).length : 0;
}

/** PUR — effort pour rejoindre une bête : distance à plat + dénivelé (cher) + déjà ratée. */
function preyCost(self, pos, { missed = false } = {}) {
  return Math.hypot(pos.x - self.x, pos.z - self.z) + CLIMB_COST * Math.abs(pos.y - self.y) + (missed ? MISSED_COST : 0);
}

function _herdBonus(bot, e) {
  let n = 0;
  for (const o of Object.values(bot.entities)) {
    if (o !== e && o && o.position && o.isValid !== false && !_mounted(o) && o.name === e.name
      && Math.hypot(o.position.x - e.position.x, o.position.z - e.position.z) <= 10) n++;
    if (n >= 3) break;
  }
  return n * HERD_BONUS;
}

/** PUR — l'étape suivante vers `to`, cap dévié de `turn` degrés ; null = assez près, viser la bête. */
function stagePoint(from, to, turn = 0) {
  const dx = to.x - from.x; const dz = to.z - from.z;
  const d = Math.hypot(dx, dz);
  if (!(d > STAGE_DIST)) return null;
  const a = Math.atan2(dz, dx) + turn * Math.PI / 180;
  return { x: Math.round(from.x + Math.cos(a) * STAGE_LEN), z: Math.round(from.z + Math.sin(a) * STAGE_LEN) };
}

/** Pourquoi la marche n'avance pas (tracé dans `hunt_prey.why`). `st` = compteurs de la marche. */
function stuckWhy(bot, st = {}) {
  if (bot.entity && bot.entity.isInWater) return 'water';
  if (bot.targetDigBlock) return 'digging';
  if (st.stolen > 0 && st.stolen >= (st.timeout || 0) + (st.noPath || 0)) return 'goal_stolen';
  if (st.timeout > 0 && st.timeout >= (st.noPath || 0)) return 'astar_timeout';
  if (st.noPath > 0) return 'no_path';
  return 'no_progress';
}

/** La proie la moins coûteuse, hors bêtes ratées pendant cette sortie (`avoid` = Set d'entités). `worth` : celle qui rend le plus par seconde, et au moins ça. */
function _pickPrey(bot, { radius, names, avoid, maxCost = Infinity, worth = 0, at = Date.now() }) {
  const self = bot.entity && bot.entity.position;
  if (!self) return null;
  const ok = (x) => !!x && !_mounted(x) && !avoid.has(x) && (!!names || worthIt(bot, x))
    && isReachablePrey(x, self, { radius: Infinity, names: Array.isArray(names) && names.length ? names : null });
  if (bot.entities && Object.keys(bot.entities).length) {
    let best = null; let bestCost = Infinity;
    for (const e of Object.values(bot.entities)) {
      if (!ok(e) || _dist(bot, e) > radius) continue;
      const m = _missedAt.get(e);
      const missed = !!m && at - m.at < MISSED_TTL_MS;
      // Ratée d'ICI il y a moins de 3 min : le même essai donnerait le même échec (sauf si elle est venue à nous).
      if (missed && _dist(bot, e) > MISSED_NEAR && Math.hypot(self.x - m.x, self.z - m.z) < MISSED_MOVED) continue;
      const effort = preyCost(self, e.position);
      if (effort > maxCost || (worth > 0 && preyRate(e.name, effort) < worth)) continue;
      const near = preyCost(self, e.position, { missed }) - _herdBonus(bot, e);
      const c = worth > 0 ? -preyRate(e.name, near) : near + (names ? 0 : SPECIES_COST[e.name] || 0);
      if (c < bestCost) { best = e; bestCost = c; }
    }
    return best;
  }
  if (typeof bot.nearestEntity !== 'function') return null;
  const e = bot.nearestEntity(ok);
  if (!e) return null;
  return _dist(bot, e) <= radius ? e : null;
}

/** La bête la plus accessible en vue (coût réel, bêtes ratées d'ici écartées) → { prey, cost } | null. */
function cheapestPrey(bot, { radius = 96, names = null, worth = 0 } = {}) {
  const prey = _pickPrey(bot, { radius, names, avoid: new Set(), worth });
  return prey ? { prey, cost: preyCost(bot.entity.position, prey.position) } : null;
}

/**
 * Marche jusqu'à la bête, tant qu'on AVANCE. → true au contact, sinon la CAUSE :
 * 'lost' (disparue) | 'cancelled' | 'no_path' | 'stuck' (on ne s'en rapproche plus) |
 * 'fight' (combat sans fin en chemin) | 'timeout'.
 * 22/12 : 30 s étaient accordées à une bête même quand le bot restait sur place ; avec les 15 s de combat,
 * une seule bête injoignable mangeait la vague de 45 s — `hunt_failed kills:0` avec trois autres à côté.
 * Sans pathfinder (tests anciens, bot partiel) : true — mineflayer-pvp la suivra, comme avant.
 */
async function _approach(bot, prey, token, ms, { graceMs = 0, info = {}, better = null, now = Date.now, tick = (t) => new Promise((r) => setTimeout(r, t)) } = {}) {
  if (!pfGoals || !bot.pathfinder || typeof bot.pathfinder.goto !== 'function') return true;
  // Tout près, mineflayer-pvp la rattrape seul (comportement historique, inchangé).
  if (_dist(bot, prey) <= APPROACH_DIRECT) return true;
  let t0 = now();
  let foughtMs = 0; let last = t0;
  let best = _dist(bot, prey); let bestAt = t0;       // dernier rapprochement
  let from = { ...bot.entity.position }; let movedAt = t0;   // dernier déplacement réel (contourner un étang éloigne)
  let leg = null;                                     // { x, z, at, d0, goal, stage, from, done, stolen, timeout }
  let turn = 0;                                       // étape : cap essayé (STAGE_TURNS)
  const st = { stolen: 0, timeout: 0, noPath: 0 };
  const end = (cause) => { info.why = stuckWhy(bot, st); return cause; };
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
    // Un réflexe tient le pathfinder (fuite de creeper : goalHold ignore notre but) : ni un blocage, ni la faute de la bête.
    const cg = leg && !leg.done ? bot.pathfinder.goal : null;
    if (cg && cg !== leg.goal) {
      const dt = t - last;
      foughtMs += dt; t0 += dt; bestAt += dt; movedAt += dt; last = t;
      if (foughtMs >= DEFENSE_MAX_MS) { info.why = 'goal_held:' + ((cg.constructor && cg.constructor.name) || '?'); return 'fight'; }
      if (t - leg.at >= 1000) leg = null;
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
    if ((t - bestAt >= STALL_MS && t - movedAt >= STALL_MS) || t - bestAt >= DETOUR_MS) { drop(); return end('stuck'); }
    const p = prey.position;
    // Une étape qui n'a pas démarré en 2,5 s : A* patine sur ce cap. Finie sans avancer : même verdict.
    const still = leg && Math.hypot(me.x - leg.from.x, me.z - leg.from.z) < 2;
    // Un A* expiré laisse un chemin PARTIEL que le pathfinder suit encore : on ne le jette pas tant qu'il avance.
    if (leg && Math.hypot(me.x - leg.seen.x, me.z - leg.seen.z) >= 0.8) leg.seen = { x: me.x, z: me.z, at: t };
    const over = leg && leg.done && !(leg.timeout && t - leg.seen.at < 1000 && t - leg.at < APPROACH_LEG_MS);
    if (leg && leg.stage && still && !leg.stolen && (over || t - leg.at >= STAGE_THINK_MS)) {
      if (!leg.done) st.timeout++;
      turn++;
      if (turn >= STAGE_TURNS.length) { drop(); return end('no_path'); }
      leg = null;
    } else if (leg && leg.stage && !still) turn = 0;
    const strayed = leg && !leg.stage && t - leg.at >= 2000 && Math.hypot(p.x - leg.x, p.z - leg.z) > 4;
    // Deux jambes de suite FINIES d'elles-mêmes sans se rapprocher (NoPath, ou un goto qui « réussit » sur
    // place) : derrière l'eau, sur une île. Une jambe VOLÉE par un autre but (GoalChanged / PathStopped) ne
    // dit rien de la bête : on la repose.
    if (over && leg && !leg.stage && !leg.stolen) {
      dead = d >= leg.d0 - 1 ? dead + 1 : 0;
      if (dead >= 2) { drop(); return end('no_path'); }
    }
    if (!leg || over || leg.stolen || strayed || t - leg.at >= APPROACH_LEG_MS) {
      const alt = typeof better === 'function' ? better() : null;
      if (alt) { drop(); info.next = alt; return 'switch'; }
      const stage = pfGoals.GoalNearXZ ? stagePoint(me, p, STAGE_TURNS[turn]) : null;
      const goal = stage ? new pfGoals.GoalNearXZ(stage.x, stage.z, 4) : new pfGoals.GoalNear(p.x, p.y, p.z, 2);
      const cur = { x: p.x, z: p.z, at: t, d0: d, goal, stage: !!stage, from: { x: me.x, z: me.z }, seen: { x: me.x, z: me.z, at: t },
        done: false, stolen: false, timeout: false };
      leg = cur;
      try {
        Promise.resolve(bot.pathfinder.goto(goal))
          .then(() => { cur.done = true; }, (e) => {           // rejet compris : jamais orphelin
            const n = String(e && e.name);
            if (/GoalChanged|PathStopped/.test(n)) { cur.stolen = true; if (leg === cur) st.stolen++; }
            else if (n === 'Timeout') { cur.timeout = true; st.timeout++; } else st.noPath++;
            cur.done = true;
          });
      } catch (e) { cur.done = true; st.noPath++; }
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

/** Les morceaux comestibles au sol autour de la mort, le plus proche du bot d'abord. */
function _lootAround(bot, last) {
  const out = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e.name !== 'item' || e.isValid === false || !e.position) continue;
    if (Math.hypot(e.position.x - last.x, e.position.y - last.y, e.position.z - last.z) > LOOT_RADIUS) continue;
    let n = null;
    try { const it = e.getDroppedItem && e.getDroppedItem(); n = it && it.name; } catch (err) { n = null; }
    if (n && !(FOOD_POINTS[n] > 0)) continue;
    out.push(e);
  }
  return out.sort((x, y) => _dist(bot, x) - _dist(bot, y));
}

/**
 * Ramassage BORNÉ (`goto` peut ne jamais rendre). 23/12 (dep1 19.4 : vache + cochon tués, 0 viande) : on allait à
 * 1 bloc du lieu de la MORT, puis 0,8 s d'attente — un morceau tombé 2 blocs plus loin restait au sol. On va
 * maintenant sur CHAQUE morceau visible. `sample()` relève la poche (une bouchée avalée aussitôt compte).
 */
async function _pickup(bot, last, ms, deps, { token, sample, now = Date.now, tick }) {
  const goTo = async (goal, limit) => {
    let done = false;
    Promise.resolve().then(goal).then(() => { done = true; }, () => { done = true; });
    const t = now();
    while (!done && now() - t < limit() && !(token && token.cancelled)) { await tick(100); sample(); }
    if (!done) { try { bot.pathfinder.setGoal(null); } catch (e) { swallow('hunt:pickup', e); } }
  };
  const t0 = now();
  const near = (p, d) => (pfGoals && bot.pathfinder && bot.pathfinder.goto ? bot.pathfinder.goto(new pfGoals.GoalNear(p.x, p.y, p.z, d)) : null);
  if (deps.goto) { await goTo(() => deps.goto(last), () => ms); return; }
  const tried = new Map();
  let first = true;
  while (now() - t0 < ms && !(token && token.cancelled)) {
    const it = _lootAround(bot, last).find((e) => (tried.get(e) || 0) < 2);
    if (!it && !first) return;
    if (it) tried.set(it, (tried.get(it) || 0) + 1);
    const p = it ? it.position : last;
    await goTo(() => near(p, it ? 0 : 1), () => Math.min(ms - (now() - t0), first && !it ? ms : 2500, it && it.isValid === false ? 0 : Infinity));
    first = false;
  }
}

// COMPTAGE HONNÊTE (25/10, monde de 8 h : `food_trip_done {arrived:true, kills:4, got:0}`) : un « kill »
// était compté dès que `prey.isValid` tombait à faux — or une entité devient invalide AUSSI quand elle
// sort de la portée de suivi du serveur (entity_destroy sans mort). Quatre « kills », zéro viande, et le
// troupeau (périmé) n'était jamais oublié parce que l'expédition « avait tué ». Désormais, sur un vrai
// bot (émetteur d'événements), une proie disparue ne compte que si sa MORT a été vue (`entityDead`) ou
// si la nourriture en poche a augmenté ; sinon c'est une proie PERDUE (`lost`, comptée en échec).
// Bot sans `on` (doublures des tests anciens) : comportement historique.

/** Points de faim en poche. */
function _foodPts(bot) {
  try {
    const items = (bot.inventory && typeof bot.inventory.items === 'function') ? bot.inventory.items() : [];
    return (items || []).reduce((n, it) => n + ((it && FOOD_POINTS[it.name]) || 0) * (Number(it && it.count) || 0), 0);
  } catch (e) { return 0; }
}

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
 *        pickupGotoMs, retargetMs, now, tick, makeRoom() (poche pleine : jeter un déchet avant de ramasser),
 *        `bot._teamClaims` (réservations d'équipe) : chacun sa bête ; celle d'un équipier est laissée (`mate`, pas un raté).
 *        between() (attendu après chaque prise : une bouchée si blessé), enough() → bool (réserve faite : on s'arrête), onPrey({name,outcome,dist,left,dy,took_ms,why?,loot?,full?}).
 * `maxCost` (optionnel) : effort maximal pour une bête (preyCost) — la chasse au passage.
 * `worth` (optionnel, nombre ou fonction relue à chaque prise) : points par seconde au moins (preyRate).
 * `loot` (résultat, `kill`) : points de faim RAMASSÉS, même avalés avant la fin de la sortie.
 * `names` (optionnel) : ne chasser QUE ces espèces (ex. ['sheep'] pour la laine du lit, cf. bed.js).
 * `ms` (optionnel) : échéance de la chasse — elle rend elle-même la main avec ce qu'elle a tué. Coupée de
 * l'extérieur (withTimeout), ses prises et ses causes d'échec étaient perdues (`kills:0` avec de la viande en poche).
 * `causes` : { stuck | no_path | fight | timeout | lost | escaped | deadline | unreachable : n }.
 */
async function huntPassive(bot, { count = 1, maxDistance = 32, names = null, maxFails = 2, ms = null, maxCost = Infinity, worth = 0 } = {}, token = null, deps = {}) {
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
  let loot = 0;
  let pts = _foodPts(bot);
  const sample = () => { const n = _foodPts(bot); if (n > pts) loot += n - pts; pts = n; };
  let switches = 0;
  let forced = null;                                         // bête plus accessible repérée en chemin
  const tracked = typeof bot.on === 'function';
  const dead = new Set();
  const onDead = (e) => { try { dead.add(e); } catch (err) {} };
  if (tracked) { try { bot.on('entityDead', onDead); } catch (e) {} }
  const cancelled = () => !!(token && token.cancelled);
  // CHACUN SA BÊTE (carteD1/NethBot3 : quatre bêtes frappées à deux, 26 s, rien ramassé). false = un équipier est déjà dessus.
  let held = null;
  const hold = (e) => {
    const c = bot._teamClaims; const k = c && e && e.id != null ? 'prey:' + e.id : null;
    try {
      if (held && held !== k) { c.release(held); held = null; }
      if (!k) return true;
      if (c.tryClaim(k)) { held = k; return true; }
      const o = c.peek(k);
      return !(o && o.by !== bot.username);                  // réservations illisibles : on chasse quand même
    } catch (err) { swallow('hunt:claim', err); return true; }
  };
  try {
  while (kills < count && fails < maxFails && left() > 0) {
    if (cancelled()) break;
    if (typeof deps.enough === 'function' && deps.enough()) break;
    const pick = () => _pickPrey(bot, { radius: maxDistance, names, avoid, maxCost, worth: typeof worth === 'function' ? worth() : worth });
    const prey = (forced && forced.isValid !== false && forced) || pick();
    forced = null;
    if (!prey) break;                                       // plus de proie → on rend ce qu'on a
    const tPrey = now();
    const dist0 = _dist(bot, prey);
    const dy0 = bot.entity && prey.position ? Math.round(prey.position.y - bot.entity.position.y) : null;
    const loot0 = loot;
    const info = {};
    const report = (outcome, more) => {
      if (typeof deps.onPrey !== 'function') return;
      try { deps.onPrey({ name: prey.name, outcome, dist: Math.round(dist0), left: Math.round(_dist(bot, prey)), dy: dy0, took_ms: now() - tPrey, ...(more || {}) }); } catch (e) { swallow('hunt:on_prey', e); }
    };
    const miss = (cause) => {
      const here = (bot.entity && bot.entity.position) || { x: 0, z: 0 };
      avoid.add(prey); _missedAt.set(prey, { at: Date.now(), x: here.x, z: here.z }); fails++; hold(null);
      if (cause === 'lost') lost++;
      causes[cause] = (causes[cause] || 0) + 1;
      report(cause, info.why ? { why: info.why } : null);
    };
    if (!hold(prey)) { avoid.add(prey); report('mate'); continue; }
    const aMs = Math.min(approachMs, left());
    const near = deps.approach
      ? await deps.approach(prey, { ms: aMs, token })
      : await _approach(bot, prey, token, aMs, { now, tick: deps.tick, graceMs: aMs >= approachMs ? 0 : graceMs, info,
        better: switches >= MAX_SWITCH ? null : () => {
          const alt = pick();
          const c = (e) => preyCost(bot.entity.position, e.position);
          return alt && alt !== prey && _dist(bot, prey) > APPROACH_DIRECT && c(alt) + SWITCH_GAIN <= c(prey) ? alt : null;
        } });
    sample();
    if (cancelled()) break;
    if (near === 'switch') { switches++; forced = info.next; continue; }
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
      // Un réflexe (fuite de creeper) tient le pathfinder : la poursuite est suspendue, pas ratée (dep1 19.87).
      const fg = bot.pathfinder && bot.pathfinder.goal;
      if (fg && fg.entity !== prey && now() - t0 < killTimeoutMs) bestAt = now();
      if (now() - bestAt >= STALL_MS) { stalled = true; info.why = bot.pvp && bot.pvp.target ? stuckWhy(bot) : 'target_removed'; break; }   // hors de portée et on ne gagne plus rien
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
    let full = false;
    try { full = !!(bot.inventory && typeof bot.inventory.emptySlotCount === 'function' && bot.inventory.emptySlotCount() === 0); } catch (e) { swallow('hunt:slots', e); }
    if (full && typeof deps.makeRoom === 'function') { try { await deps.makeRoom(); } catch (e) { swallow('hunt:room', e); } }
    await _pickup(bot, last, deps.pickupGotoMs != null ? deps.pickupGotoMs : PICKUP_GOTO_MS, deps,
      { token, sample, now, tick: deps.tick || ((t) => new Promise((ok) => setTimeout(ok, t))) });
    // La poche se met à jour un instant après le contact.
    const t1 = now();
    while (now() - t1 < (deps.pickupMs != null ? deps.pickupMs : 800)) { await sleep(200); sample(); if (loot > loot0) break; }
    sample();
    report('kill', { loot: loot - loot0, ...(full ? { full: true } : {}) });
    if (typeof deps.between === 'function' && !cancelled()) { try { await deps.between(); } catch (e) { swallow('hunt:between', e); } sample(); }
  }
  } finally {
    hold(null);
    if (tracked) { try { (bot.removeListener || bot.off).call(bot, 'entityDead', onDead); } catch (e) {} }
  }
  const out = { ok: kills > 0, kills, fails };
  if (loot > 0) out.loot = loot;
  if (lost > 0) out.lost = lost;                            // champ AJOUTÉ seulement quand il dit quelque chose
  if (Object.keys(causes).length) out.causes = causes;
  return out;
}

module.exports = { huntPassive, preyGroup, preyOutcome, endFight, preyCost, preyRate, cheapestPrey, stagePoint, stuckWhy, APPROACH_NEAR, APPROACH_MS, KILL_TIMEOUT_MS, STALL_MS, GRACE_MS };
