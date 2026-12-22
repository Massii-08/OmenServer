'use strict';
// ─── ENTRAIDE FER ENTRE MINEURS (22/12) ─────────────────────────────────────────────────────────
// « si ils ont fini ils aident en priorité les autres bots et après ils vont chercher les diamants ».
//
// Mesuré sur les chronos : 13 dons `team_gift` ; les 11 dont on connaît les deux positions ont TOUS été jetés à
// 50 blocs ou plus (ref1 38.8 : donneur (60,-31,24), receveur (79,84,64)), les 2 autres sont sans position. Comptés
// « ok », souvent repris au sol par le donneur. Et l'aide s'arrêtait dès 8 lingots EN POCHE : le bot
// partait au diamant sans avoir rien livré (ref1 33.7, comb2 36.5, comb3 30.6 et 42.1).
//
// Ici, la DÉCISION (pure) : pour qui je travaille, quelle pièce, combien de fer il me faut, est-ce prêt.
// Le coéquipier forge ses pièces de la moins chère à la plus chère (gear.armorPlan) : l'aidant prend
// donc celles que SON fer ne paiera pas, la plus chère d'abord — on ne forge pas deux fois la même.
// Deux aidants se voient par la présence partagée (`aidTo`/`aidPieces`), le nom le plus petit garde.
// Le câblage (forge, trajet, remise prouvée) vit dans index.js.

const { mapperWorn, mapperUnserved } = require('./teamwork');

const COST = { iron_helmet: 5, iron_chestplate: 8, iron_leggings: 7, iron_boots: 4 };
const FRESH_MS = 180000;                 // présence périmée = mort/déconnecté
const NAKED_MAX_WORN = 1;                // phase diamant verrouillée : seul un coéquipier NU rappelle un aidant
const STALE_IRON_MS = 6 * 60000;         // il a le fer mais rien n'est forgé depuis 6 min → son fer ne compte plus
const GIVE_UP_MS = 25 * 60000;           // 25 min d'aide sans qu'une seule pièce apparaisse…
const GIVE_UP_REST_MS = 15 * 60000;      // …→ 15 min au diamant avant de réessayer
const MAX_FAILS = 3;                     // livraisons ratées d'affilée…
const FAIL_REST_MS = 10 * 60000;         // …→ on le laisse 10 min
const WALK_MAX = 256;                    // sans /tpa : plus loin, on n'y va pas à pied
const HAND_DIST = 24;                    // coéquipier visible à ≤ 24 blocs : on marche, pas de /tpa

const byCost = (a, b) => COST[a] - COST[b];
const sum = (l) => l.reduce((n, p) => n + COST[p], 0);
const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : 0);

/** Pièces manquantes d'une entrée de présence. Ancien format (pas de `missing`) → déduit de `armor`. */
function missingOf(m) {
  if (Array.isArray(m.missing)) return m.missing.filter((p) => COST[p]);
  const n = Math.max(0, 4 - num(m.armor));
  return Object.keys(COST).sort(byCost).slice(4 - n);
}

/** Son fer : lingots + brut + ce qui cuit (`iron`, 22/12) ; ancien format → lingots seuls. */
const ironOf = (m) => num(m.iron !== undefined ? m.iron : m.ingots);

/** Ce que `m` ne pourra pas payer : { open, short, deficit }. `short` = trié du moins cher au plus cher. */
function mateShortage(m, { taken = [], ignoreIron = false, extraIron = 0 } = {}) {
  const open = missingOf(m).filter((p) => !taken.includes(p)).sort(byCost);
  let iron = (ignoreIron ? 0 : ironOf(m)) + num(extraIron);
  const deficit = Math.max(0, sum(open) - iron);
  const short = [];
  for (const p of open) {
    if (!short.length && iron >= COST[p]) iron -= COST[p]; else short.push(p);
  }
  return { open, short, deficit, left: iron };
}

/**
 * Pour qui travailler, et quoi ? null = personne n'a besoin de moi.
 * @param {object} o
 *   selfName, selfWorn (pièces PORTÉES : jamais d'aide avant 4/4) ; self {x,y,z} ;
 *   pocket { pieces: [pièces saines en poche], ingots, raw, cooking } ; mates (presence.list()) ; now ;
 *   canTp ; latched (phase diamant verrouillée) ; noForge (table impossible → lingots) ;
 *   skip Map nom → instant de fin ; seen { nom → { since } } ; delivered { nom → { at, pieces, ingots } } ;
 *   current = le plan précédent (on ne change pas de coéquipier en route).
 * @returns {null|{to, pieces:string[], ingots:number, need:number, ready:boolean, deficit, x, y, z, dist}}
 *   need = lingots à réunir ; ingots > 0 = don de lingots au lieu de pièces.
 */
function planIronAid({ selfName, selfWorn, self, pocket, mates, now, canTp = false, latched = false,
  noForge = false, skip, seen = {}, delivered = {}, current = null } = {}) {
  if (!(num(selfWorn) >= 4) || !self) return null;
  const pk = pocket || {};
  const good = pk.pieces || [];
  const total = num(pk.ingots) + num(pk.raw) + num(pk.cooking);
  const fresh = (mates || []).filter((m) => m && m.name && m.name !== selfName && m.role !== 'mapper'
    && now - num(m.at) <= FRESH_MS);
  const cands = [];
  for (const m of fresh) {
    if (skip && num(skip.get(m.name)) > now) continue;
    // Phase diamant verrouillée : une pièce USÉE ne rappelle personne, mais un coéquipier nu, ou qui n'a JAMAIS
    // fini son armure (revenu d'une déconnexion pendant laquelle les autres ont verrouillé), si.
    if (latched && mapperWorn(m) > NAKED_MAX_WORN && !(seen[m.name] && seen[m.name].never)) continue;
    const dist = Math.hypot(num(m.x) - self.x, num(m.z) - self.z);
    if (!canTp && dist > WALK_MAX) continue;
    const mine = current && current.to === m.name ? current.pieces : [];
    const taken = [];
    let extraIron = 0;
    for (const o of fresh) {                             // les autres aidants de m
      if (o.name === m.name || o.aidTo !== m.name) continue;
      for (const p of (Array.isArray(o.aidPieces) ? o.aidPieces : [])) {
        if (!mine.includes(p) || o.name < selfName) taken.push(p);
      }
      extraIron += num(o.aidIngots);
    }
    const d = delivered[m.name];                         // livré après son dernier battement : déjà à lui
    if (d && num(m.at) <= d.at) { taken.push(...(d.pieces || [])); extraIron += num(d.ingots); }
    const st = seen[m.name];
    const s = mateShortage(m, { taken, extraIron, ignoreIron: !!st && now - st.since > STALE_IRON_MS });
    const inPocket = s.open.filter((p) => good.includes(p));
    if (!s.short.length && !inPocket.length) continue;
    cands.push({ m, dist, s, inPocket });
  }
  if (!cands.length) return null;
  const isCur = (c) => (current && current.to === c.m.name ? 1 : 0);
  cands.sort((a, b) => ((b.inPocket.length > 0) - (a.inPocket.length > 0)) || (isCur(b) - isCur(a))
    || (a.s.deficit - b.s.deficit) || (a.dist - b.dist) || (a.m.name < b.m.name ? -1 : 1));
  const { m, dist, s, inPocket } = cands[0];
  const out = (pieces, ingots, need, ready) => ({ to: m.name, pieces, ingots, need, ready, deficit: s.deficit,
    x: num(m.x), y: Number.isFinite(m.y) ? m.y : null, z: num(m.z), dist: Math.round(dist) });
  if (inPocket.length) return out(inPocket, 0, 0, true);
  if (noForge) {
    const n = Math.min(s.deficit, total >= COST.iron_boots ? total : COST.iron_chestplate);
    return out([], n, n, num(pk.ingots) >= n);
  }
  const wanted = s.short.slice().reverse();              // la plus chère d'abord
  const payable = [];
  let left = total;
  for (const p of wanted) if (left >= COST[p]) { payable.push(p); left -= COST[p]; }
  if (payable.length) return out(payable, 0, sum(payable), false);
  // Il ne lui manque que quelques lingots pour SA dernière pièce et je les ai : les donner tels quels.
  if (s.short.length === 1 && s.left > 0 && total >= s.deficit) {
    return out([], s.deficit, s.deficit, num(pk.ingots) >= s.deficit);
  }
  const keep = current && current.to === m.name && current.pieces.length === 1 && s.short.includes(current.pieces[0]);
  const piece = keep ? current.pieces[0] : wanted[0];
  return out([piece], 0, COST[piece], false);
}

/**
 * Suivi des coéquipiers : `since` = depuis quand leurs pièces manquantes n'ont pas bougé, `aidSince` = depuis
 * quand je travaille pour eux sans effet, `never` = pas encore vu à 4/4 (jugé hors phase diamant : sous elle, une
 * pièce qui manque peut n'être que de l'usure). Un absent garde son suivi. Rend { seen, giveUp:[noms] } (copie).
 */
function noteMates({ seen = {}, mates, now, aiding = null, latched = false } = {}) {
  const out = Object.assign({}, seen);
  const giveUp = [];
  for (const m of mates || []) {
    if (!m || !m.name || m.role === 'mapper') continue;
    const key = missingOf(m).join();
    const old = seen[m.name];
    const st = (old && old.key === key) ? Object.assign({}, old) : { key, since: now, aidSince: null,
      never: key ? (old ? !!old.never : !latched) : false };
    if (aiding !== m.name) st.aidSince = null;
    else if (!st.aidSince) st.aidSince = now;
    else if (now - st.aidSince > GIVE_UP_MS) { giveUp.push(m.name); st.aidSince = null; }
    out[m.name] = st;
  }
  return { seen: out, giveUp };
}

/** Comment aller à lui : 'hand' (visible, tout près) | 'tpa' | 'safe_walk' (remonter par /home safe) | 'walk' | null. */
function aidRoute({ self, mate, visibleDist = null, canTp = false, safe = null } = {}) {
  if (Number.isFinite(visibleDist) && visibleDist <= HAND_DIST) return 'hand';
  if (canTp) return 'tpa';
  if (!self || !mate) return null;
  const d = Math.hypot(mate.x - self.x, mate.z - self.z);
  if (d > WALK_MAX) return null;
  // Au fond alors qu'il est en surface : un joueur prend son /home plutôt que de creuser 80 blocs vers le haut.
  if (safe && Number.isFinite(mate.y) && mate.y >= 50 && self.y < mate.y - 20
    && Math.hypot(mate.x - safe.x, mate.z - safe.z) <= WALK_MAX) return 'safe_walk';
  return 'walk';
}

/** Un cartographe attend encore son armure : l'aide aux mineurs garde alors son ancien format (une passe). */
function mapperWaiting(mates, now) {
  return (mates || []).some((m) => m && m.role === 'mapper' && now - num(m.at) <= FRESH_MS && mapperUnserved(m));
}

/** Lingots qu'un mineur peut céder à un voisin VISIBLE (≤ 16 blocs) sans toucher à son propre besoin. */
const SHARE_DIST = 16;
const SHARE_MIN = 3;
function pickNearbyShare({ ingots, need, visible, mates, now, reserve = 0 } = {}) {
  const surplus = num(ingots) - num(need) - num(reserve);
  if (surplus < SHARE_MIN) return null;
  let best = null;
  for (const m of mates || []) {
    if (!m || m.role === 'mapper' || now - num(m.at) > FRESH_MS) continue;
    const d = visible ? visible[m.name] : undefined;
    if (!Number.isFinite(d) || d > SHARE_DIST) continue;
    const { deficit } = mateShortage(m);
    const amount = Math.min(surplus, deficit);
    if (amount < 1) continue;
    if (!best || deficit < best.deficit) best = { to: m.name, amount, deficit };
  }
  return best ? { to: best.to, amount: best.amount } : null;
}

module.exports = { planIronAid, mateShortage, missingOf, noteMates, aidRoute, mapperWaiting, pickNearbyShare, COST,
  FRESH_MS, STALE_IRON_MS, GIVE_UP_MS, GIVE_UP_REST_MS, MAX_FAILS, FAIL_REST_MS, WALK_MAX, HAND_DIST, SHARE_DIST };
