'use strict';
// LE VERDICT D'UN DIAMANT VISIBLE (25/10, monde neuf, 3 mineurs en armure).
//
// Mesure live : sur 30 min, 30 `empty nothing_mined` pour 16 `mined`, le diamant TOUJOURS LÀ (vérifié par RCON). Le seul verdict qui
// remontait était « 0 diamant en poche » : personne ne savait POURQUOI, et la cible était mise de côté 20 min. Depuis, chaque diamant laissé
// a sa raison, lue par caveHunt et par la carte des minerais.
//
// 25/12 (6 parties, 18 robots, 631 cibles) : le premier bloc avait son propre geste — une seule place, un seul coup de pioche, aucune attente
// pendant un combat. 131 diamants atteints puis laissés, 39 min. Il passe par le minage de filon (veinMine.js), qui attend la main libre, ouvre
// le bloc qui cache, change de place, retente et va chercher l'objet. Ici ne reste que le verdict ; les effets (bot) sont INJECTÉS.

const DIAMOND_ORES = new Set(['diamond_ore', 'deepslate_diamond_ore']);

/** État d'une case : 'ore' (diamant), 'gone' (chargée, autre chose), 'unknown' (chunk non chargé). PUR. */
function oreStateOf(block, names = DIAMOND_ORES) {
  if (!block || !block.name) return 'unknown';
  return names.has(block.name) ? 'ore' : 'gone';
}

/** Minage coupé par la survie (fuite, duel, repas, mort) ou par un autre minage : ne dit rien de ce bloc. */
const CUT = /^(interrupted|displaced|dead|superseded|Digging aborted(: (teleported|tool))?|dig_(displaced|teleported))$/;
const CUT_WAIT_MS = 5000;           // main prise au moins ce temps-là : c'est la survie qui a mangé l'échéance

/**
 * Mine le diamant `t` (déjà approché) et son filon.
 * d = { blockAt(), count() → diamants en poche, mine() → le compte rendu de mineVein, cancelled(), sleep(ms) }
 * → { outcome: 'mined'|'gone'|'blocked'|'cancelled', why, mined, broken, interrupted? }
 *   `broken` : le bloc visé a bien été cassé (la carte doit l'oublier même si l'objet est perdu).
 *   `interrupted` : `blocked` par la survie, pas par le bloc.
 */
async function digVisibleOre(t, d) {
  const state = () => oreStateOf(d.blockAt(t));
  const before = d.count();
  const out = (outcome, why, more) => ({ outcome, why, mined: Math.max(0, d.count() - before), broken: false, ...more });
  const s0 = state();
  if (s0 !== 'ore') return s0 === 'gone' ? out('gone', 'gone') : out('blocked', 'unloaded');

  const r = (await d.mine(t)) || {};
  const gone = state() === 'gone', broken = gone && r.dug > 0;
  for (let k = 0; k < 6 && broken && d.count() <= before; k++) await d.sleep(50);   // la case du sac se remplit un tick après la disparition de l'objet
  if (d.count() > before) return out('mined', null, { broken });
  if (d.cancelled()) return out('cancelled', 'cancelled', { broken });
  if (gone) return broken ? out('blocked', 'drop_lost', { broken }) : out('gone', 'gone');
  const why = (r.why !== 'done' && r.why) || r.err || r.reason || 'dig_no_effect';
  return out('blocked', why, (CUT.test(why) || (why === 'timeout' && r.wait_ms >= CUT_WAIT_MS)) && { interrupted: true });
}

/**
 * Échecs PAR BLOC (25/10) : un `blocked` peut être passager (but volé pendant la mise en place, mob
 * devant) — on retente une fois ; au 2e échec sur la MÊME case, elle est écartée `ttlMs` (10 min).
 * Clé EXACTE (pas la grappe : le voisin peut, lui, se casser). Niveau module dans caveHunt (partagé
 * entre reprises du but, comme sharedSkipStore).
 */
function createStrikeStore({ ttlMs = 10 * 60 * 1000, strikes = 2, now = Date.now } = {}) {
  const m = new Map();      // k → { n, at }
  const live = (k) => {
    const e = m.get(k);
    if (!e) return null;
    if (now() - e.at >= ttlMs) { m.delete(k); return null; }
    return e;
  };
  return {
    fail(k) { const e = live(k) || { n: 0, at: 0 }; e.n += 1; e.at = now(); m.set(k, e); return e.n; },
    count(k) { const e = live(k); return e ? e.n : 0; },
    banned(k) { const e = live(k); return !!(e && e.n >= strikes); },
    bannedKeys() { return [...m.keys()].filter((k) => { const e = live(k); return e && e.n >= strikes; }); },
    clear() { m.clear(); },
  };
}

module.exports = { DIAMOND_ORES, oreStateOf, digVisibleOre, createStrikeStore };
