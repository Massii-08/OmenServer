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
const { BASE_WALK_MAX } = require('./rendezvous');

const COST = { iron_helmet: 5, iron_chestplate: 8, iron_leggings: 7, iron_boots: 4 };
const FRESH_MS = 180000;                 // présence périmée = mort/déconnecté
const NAKED_MAX_WORN = 1;                // phase diamant verrouillée : seul un coéquipier NU rappelle un aidant
const STALE_IRON_MS = 6 * 60000;         // il a le fer mais rien n'est forgé depuis 6 min → son fer ne compte plus
const GIVE_UP_MS = 25 * 60000;           // 25 min d'aide sans qu'une seule pièce apparaisse…
const GIVE_UP_REST_MS = 15 * 60000;      // …→ 15 min où les autres équipiers passent d'abord
const MAX_FAILS = 3;                     // livraisons ratées d'affilée…
const FAIL_REST_MS = 3 * 60000;          // …→ s'il est loin, 3 min où les autres passent d'abord ; on ne le lâche pas (23/12, escp1)
const NEAR_DIST = 48;                    // s'il est à portée, jamais : 20 s, et on recommence
const BARE_NIGHT_DIST = 16;              // nu, dehors, de nuit : on ne traverse pas pour une pièce au sol, le donneur revient
const LEFT_TTL_MS = 270000;              // laissée au sol, une pièce disparaît à 5 min
const LEFT_HOLD_MS = 90000;              // …et on ne lui en refait pas une pendant qu'il va la chercher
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

/** Ce qu'il lui manque vraiment en fer, tout confondu : son fer et celui de ceux qui travaillent pour lui. */
function teamDeficit(m, helpers) {
  return Math.max(0, sum(missingOf(m)) - ironOf(m) - helpers.reduce((n, o) => n + ironOf(o), 0));
}

/** Fer que l'équipe attend encore : ce qui manque à chacun des autres, moins son fer et celui des équipiers complets. */
function teamIronNeed({ selfName, mates, now } = {}) {
  const fresh = (mates || []).filter((m) => m && m.name && m.name !== selfName && m.role !== 'mapper' && now - num(m.at) <= FRESH_MS);
  return Math.max(0, fresh.reduce((n, m) => n + (missingOf(m).length ? teamDeficit(m, []) : -ironOf(m)), 0));
}

/** Fers que ce bot aura encore à fondre : son armure (`own`, négatif = des lingots en trop) et, si l'équipe en attend, une pièce de plus ;
 *  complet, celle qu'il prépare (`aid`) ou ce que l'équipe attend, deux plastrons au plus. 24/12 : 14 donneurs à court en 65 parties, 54 s pièce. */
function ironToCook({ own = 0, aid = 0, team = 0 } = {}) {
  const piece = COST.iron_chestplate;
  return own > 0 ? own + Math.min(num(team), piece) : Math.max(0, own + Math.max(num(aid), Math.min(num(team), 2 * piece)));
}

/** Pièces que des coéquipiers m'apportent (`aidTo` = moi), encore manquantes. Le retardataire mine pour les AUTRES.
 *  Une pièce d'avance (`aidSpare`) ne compte qu'une fois forgée : son fer à lui la paie déjà, il ne l'attend pas. */
function incomingPieces({ me, mates, missing, now } = {}) {
  const out = new Set();
  for (const o of mates || []) {
    if (!o || o.name === me || o.aidTo !== me || now - num(o.at) > FRESH_MS || (o.aidSpare && !o.aidHeld)) continue;
    for (const p of (Array.isArray(o.aidPieces) ? o.aidPieces : [])) if ((missing || []).includes(p)) out.add(p);
  }
  return [...out];
}

/** Pièces à laisser aux aidants pour l'instant : celles qui arrivent, sauf s'il ne manque plus qu'elles (on double alors). */
function leaveToHelpers({ missing, incoming } = {}) {
  const inc = (incoming || []).filter((p) => (missing || []).includes(p));
  return inc.length && inc.length < (missing || []).length ? inc : [];
}

/** Deux aidants sur la même pièce : elle est à celui qui l'a en poche, puis à celui qui a le fer, puis au plus petit nom. */
function mineFirst(p, { good, total, selfName }, o) {
  const me = good.includes(p) ? 2 : total >= COST[p] ? 1 : 0;
  const him = o.aidHeld ? 2 : ironOf(o) >= COST[p] ? 1 : 0;
  return me !== him ? me > him : selfName < o.name;
}

/** Fer en trop du donneur, à remettre avec la pièce : lingots d'abord, puis brut. null = pas la peine. */
function surplusGift({ ingots = 0, raw = 0, reserve = 0, deficit = 0 } = {}) {
  let left = Math.min(num(ingots) + num(raw) - num(reserve), num(deficit));
  if (left < 2) return null;
  const out = {};
  const i = Math.min(num(ingots), left);
  if (i > 0) out.iron_ingot = i;
  left -= i;
  if (left > 0) out.raw_iron = left;
  return out;
}

/** Ce que `m` ne pourra pas payer : { open, short, deficit }. `short` = trié du moins cher au plus cher. */
function mateShortage(m, { taken = [], ignoreIron = false, extraIron = 0, ingotsOnly = false } = {}) {
  const open = missingOf(m).filter((p) => !taken.includes(p)).sort(byCost);
  let iron = (ignoreIron ? 0 : (ingotsOnly ? num(m.ingots) : ironOf(m))) + num(extraIron);
  const deficit = Math.max(0, sum(open) - iron);
  const short = [];
  for (const p of open) {
    if (!short.length && iron >= COST[p]) iron -= COST[p]; else short.push(p);
  }
  return { open, short, deficit, left: iron };
}

const SURE_MS = 180000;                  // il a la pièce (ou son fer) depuis 3 min sans l'avoir remise : elle ne vient pas toute seule

/** Un autre donneur a ses pièces en poche, ou tout leur fer fondu ou au four (`aidSince`), et rien ne le bloque : elles arrivent, 1 à 2 min.
 *  Du fer brut ne dit rien (carteE6/NethBot3 : 9 bruts, une minute et demie à chercher du charbon). */
function sureHelper(o, now) {
  if (o.pinned || o.sos || !(Array.isArray(o.aidPieces) && o.aidPieces.length)) return false;
  return num(o.aidSince) ? now - num(o.aidSince) <= SURE_MS : !!o.aidHeld;
}

/** COUVERT N'EST PAS PORTÉ : quelle pièce préparer d'avance pour `m` ? Celle que ses lingots ne paient pas et que personne n'a dite,
 *  puis celle qu'un autre a dite sans un fer pour la faire. Jamais en double de celle qui arrive (34 doublons relevés, 22 min de second
 *  donneur ; dixu3 : deux plastrons pour NethBot2). De la moins chère à la plus chère ; [] = plus rien d'utile à faire pour lui. */
function sparePieces(m, helpers, now) {
  const said = new Set();
  const sure = new Set();
  for (const o of helpers) for (const p of (Array.isArray(o.aidPieces) ? o.aidPieces : [])) { said.add(p); if (sureHelper(o, now)) sure.add(p); }
  const unpaid = mateShortage(m, { ingotsOnly: true }).short.filter((p) => !sure.has(p));
  return [unpaid.filter((p) => !said.has(p)), unpaid].find((l) => l.length) || (sure.size ? [] : missingOf(m).sort(byCost));
}

const SERVED_NEAR = 24;                  // des lingots à un équipier qui vient de réunir son fer : d'ici, on les lui donne quand même

/**
 * Ce que je porte à `mate` ne lui sert-il plus ? Il a déjà la pièce, ou, pour des lingots, tout son fer. (carteB13 : 78 s de marche
 * et 20 s d'appel pour un équipier qui portait ses quatre pièces ; dixp1 : 55 s.) Battement périmé ou absent : on ne sait pas → false.
 */
function giftMoot({ mate, pieces = [], ingots = 0, now, dist = Infinity } = {}) {
  if (!mate || now - num(mate.at) > FRESH_MS) return false;
  const missing = missingOf(mate);
  if (pieces.length) return !pieces.some((p) => missing.includes(p));
  return ingots > 0 && (!missing.length || (dist > SERVED_NEAR && ironOf(mate) >= sum(missing)));
}

/**
 * Pour qui travailler, et quoi ? null = personne n'a besoin de moi.
 * @param {object} o
 *   selfName, selfWorn (pièces PORTÉES : jamais d'aide avant 4/4) ; self {x,y,z} ;
 *   pocket { pieces: [pièces saines en poche], ingots, raw, cooking } ; mates (presence.list()) ; now ;
 *   canTp ; latched (phase diamant verrouillée) ; noForge (table impossible → lingots) ;
 *   skip Map nom → instant de fin (mis de côté) ; rest Map nom → instant de fin (aide sans effet : à égalité, un autre passe
 *   devant, mais on ne le lâche pas) ; seen { nom → { since } } ; delivered { nom → { at, pieces, ingots } } ;
 *   current = le plan précédent (on ne change pas de coéquipier en route) ; safe = mon home sûr (rendez-vous à la base).
 * @returns {null|{to, pieces:string[], ingots:number, need:number, ready:boolean, support:boolean, spare:boolean, deficit, x, y, z, dist}}
 *   support = RENFORT : toutes ses pièces sont prises, mais personne n'a encore le fer → j'apporte des lingots.
 *   spare = pièce D'AVANCE : le fer est réuni (chez lui ou chez un autre), mais il ne la porte pas encore.
 *   need = lingots à réunir ; ingots > 0 = don de lingots au lieu de pièces.
 */
function planIronAid({ selfName, selfWorn, self, pocket, mates, now, canTp = false, latched = false,
  noForge = false, skip, rest, seen = {}, delivered = {}, current = null, safe = null } = {}) {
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
    const bases = safe && m.safe ? Math.hypot(num(m.safe.x) - safe.x, num(m.safe.z) - safe.z) : Infinity;
    if (!canTp && dist > WALK_MAX && bases > BASE_WALK_MAX) continue;
    const mine = current && current.to === m.name ? current.pieces : [];
    const taken = [];
    let extraIron = 0;
    const helpers = [];
    let held = 0;                                        // pièces déjà en poche chez un autre aidant
    for (const o of fresh) {                             // les autres aidants de m
      if (o.name === m.name || o.aidTo !== m.name) continue;
      helpers.push(o);
      if (o.aidHeld) held += (Array.isArray(o.aidPieces) ? o.aidPieces.length : 0);
      if (o.aidSupport && !o.aidHeld) continue;          // un renfort sans fer ne couvre encore rien
      for (const p of (Array.isArray(o.aidPieces) ? o.aidPieces : [])) {
        if (!(mine.includes(p) || good.includes(p)) || !mineFirst(p, { good, total, selfName }, o)) taken.push(p);
      }
      extraIron += num(o.aidIngots);
    }
    const d = delivered[m.name];                         // livré après son dernier battement : déjà à lui
    let him = m;
    if (d && num(m.at) <= d.at) {
      taken.push(...(d.pieces || []));
      extraIron += num(d.ingots);
      him = Object.assign({}, m, { missing: missingOf(m).filter((p) => !(d.pieces || []).includes(p)), iron: ironOf(m) + num(d.ingots), ingots: num(m.ingots) + num(d.ingots) });
    }
    const st = seen[m.name];
    const ignoreIron = !!st && now - st.since > STALE_IRON_MS;
    let s = mateShortage(m, { taken, extraIron, ignoreIron });
    // Il a le minerai, mais PAS ENCORE fondu, et j'ai les lingots en main : ma pièce arrive avant la sienne
    // (integ4 42.0 → 45.9 : 5 lingots en poche à 25 blocs de lui, partis au diamant).
    let soft = false;
    if (!s.short.length && s.open.length && !ignoreIron) {
      const s2 = mateShortage(m, { taken, extraIron, ingotsOnly: true });
      const paid = s2.short.filter((p) => num(pk.ingots) >= COST[p]);
      if (paid.length) s = Object.assign(s2, { short: paid });
      // Son fer brut n'est pas encore une pièce : il meurt, fuit ou manque de combustible, et le donneur était au diamant
      // (23/12 : 14 départs, jusqu'à 15 min chacun). Je fais sa pièce la plus chère, APRÈS ceux à qui le fer manque vraiment.
      else if (s2.short.length) { s = Object.assign(s2, { deficit: s.deficit, left: 0 }); soft = true; }
    }
    let inPocket = s.open.filter((p) => good.includes(p));
    let support = 0;
    let spare = false;
    if (!s.short.length && !inPocket.length) {
      // Tout est pris. Tant que le fer n'est pas réuni, un bot fini reste utile : il en apporte (integ4 40.0).
      if (helpers.length && !held) support = teamDeficit(him, helpers);
      if (!support) {
        // Couvert, pas porté (carteC13 16.80 : au diamant à cinq blocs de la grappe ; l'équipier attend son plastron 4,9 min) : d'avance.
        if ((latched && !(st && st.never)) || (st && now - st.since > GIVE_UP_MS)) continue;
        const l = sparePieces(him, helpers, now);
        inPocket = missingOf(him).filter((p) => good.includes(p));   // déjà forgée : je la porte, le premier arrivé la donne
        if (!l.length && !inPocket.length) continue;
        s = { open: l, short: l, deficit: 0, left: 0 };
        spare = true;
      }
    }
    cands.push({ m, dist, s, inPocket, support, soft: spare ? 2 : soft && !inPocket.length ? 1 : 0 });
  }
  if (!cands.length) return null;
  const isCur = (c) => (current && current.to === c.m.name ? 1 : 0);
  const rests = (c) => (rest && num(rest.get(c.m.name)) > now ? 1 : 0);
  cands.sort((a, b) => (a.soft - b.soft) || ((a.support > 0) - (b.support > 0)) || ((b.inPocket.length > 0) - (a.inPocket.length > 0)) || (rests(a) - rests(b)) || (isCur(b) - isCur(a))
    || (a.s.deficit - b.s.deficit) || (a.dist - b.dist) || (a.m.name < b.m.name ? -1 : 1));
  const { m, dist, s, inPocket, support, soft } = cands[0];
  const out = (pieces, ingots, need, ready) => ({ to: m.name, pieces, ingots, need, ready, support: support > 0, spare: soft > 0, deficit: s.deficit,
    x: num(m.x), y: Number.isFinite(m.y) ? m.y : null, z: num(m.z), dist: Math.round(dist) });
  if (inPocket.length) return out(inPocket, 0, 0, true);
  // `teamDeficit` ne compte pas MON fer : c'est donc ce que je dois réunir, brut en poche compris.
  if (support) return out([], support, support, num(pk.ingots) >= support);
  if (noForge) {
    const n = Math.min(s.deficit || COST[s.short[s.short.length - 1]], total >= COST.iron_boots ? total : COST.iron_chestplate);
    return out([], n, n, num(pk.ingots) >= n);
  }
  const wanted = s.short.slice().reverse();              // la plus chère d'abord
  // Une pièce que mon fer paie se finit (carteC7 55.6 → 59.8 : jambières, plastron, plastron et bottes) : le fer trouvé en plus
  // en ajoute une autre, il ne la remplace pas. Et dès que ses lingots sont prêts, on forge sans attendre la suivante.
  const begun = current && current.to === m.name ? current.pieces.filter((p) => s.short.includes(p)) : [];
  const payable = begun.length && total >= sum(begun) ? begun : [];
  let left = total - sum(payable);
  if (!payable.length || num(pk.ingots) < sum(payable)) for (const p of wanted) if (!payable.includes(p) && left >= COST[p]) { payable.push(p); left -= COST[p]; }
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

/** Livraison ratée `fails` fois de suite : { waitMs } = on recommence, { restMs } = on fait autre chose. */
function afterFail({ fails, dist } = {}) {
  if (fails < MAX_FAILS) return { waitMs: 5000 };
  return dist <= NEAR_DIST ? { waitMs: 20000 } : { restMs: FAIL_REST_MS };
}

/** La pièce qu'un donneur a dû laisser au sol pour MOI (son battement `left`), encore utile, encore là. La plus récente. */
function giftLeftFor({ me, mates, missing, now, done = null } = {}) {
  let best = null;
  for (const m of mates || []) {
    const l = m && m.left;
    if (!l || l.to !== me || !(now - num(l.at) < LEFT_TTL_MS) || (done && done.has(l.at)) || (best && best.at >= l.at)) continue;
    const pieces = (l.pieces || []).filter((p) => !COST[p] || (missing || []).includes(p));
    if (pieces.length) best = Object.assign({}, l, { pieces, from: m.name });
  }
  return best;
}

/** Par où aller la chercher avant qu'elle disparaisse ? 'walk' | 'home' (elle est près de ma base) | null. `bareNight` : nu, dehors, de nuit. */
function leftRoute({ left, self, safe = null, now, bareNight = false } = {}) {
  const reach = bareNight ? BARE_NIGHT_DIST : NEAR_DIST;
  const s = (LEFT_TTL_MS - (now - left.at)) / 1000;
  const to = (p) => Math.hypot(p.x - left.x, p.z - left.z) + (Number.isFinite(p.y) ? Math.abs(p.y - left.y) : 0);
  if (to(self) <= reach && to(self) / 2 < s) return 'walk';
  return safe && to(safe) <= reach && 10 + to(safe) / 2 < s ? 'home' : null;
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

module.exports = { giftMoot, sparePieces, teamIronNeed, ironToCook, afterFail, giftLeftFor, leftRoute, LEFT_TTL_MS, LEFT_HOLD_MS, NEAR_DIST, incomingPieces, leaveToHelpers, surplusGift, planIronAid, mateShortage, missingOf, noteMates, aidRoute, mapperWaiting, pickNearbyShare, COST,
  FRESH_MS, STALE_IRON_MS, GIVE_UP_MS, GIVE_UP_REST_MS, MAX_FAILS, FAIL_REST_MS, WALK_MAX, HAND_DIST, SHARE_DIST };
