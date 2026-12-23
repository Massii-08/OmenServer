'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  parseConfine, confineSpreadCommand,
  CONFINE_HOME, shouldEnforceConfine, pickAnchorNow, DEFAULT_CONFINE_RADIUS, ANCHOR_WOOD_GRACE_MS,
  shouldTravelToAnchor, canAnchorHere, effectiveConfine, atWorkSite,
} = require('./confine');
const { RESERVED } = require('./homewarp');

// ─── Précédence de l'ancre PERSISTÉE sur l'argument --confine ───────────────────────────────────
// Après une migration de zone, tout respawn doit repartir de la NOUVELLE ancre. Le self-healing
// backend relance le bot avec le memo `--confine` de bootstrap, et le keeper garde le sien : sans
// cette précédence on obtient le split-brain confine qui a déjà mordu DEUX fois (les morts
// ramenaient les bots à l'ancienne zone, l'enforcement les y clouait). L'argument --confine
// devient un simple amorçage ; la base persistée fait foi.

test('effectiveConfine : sans base persistée, --confine est utilisé tel quel', () => {
  const c = { x: 0, z: 0, radius: 64 };
  assert.deepStrictEqual(effectiveConfine({ confine: c, base: null }), c);
});

test('effectiveConfine : la base persistée DÉPLACE l\'ancre, le rayon de --confine est gardé', () => {
  const r = effectiveConfine({ confine: { x: 0, z: 0, radius: 64 }, base: { x: 900, y: 70, z: -400 } });
  assert.deepStrictEqual(r, { x: 900, z: -400, radius: 64 });
});

test('effectiveConfine : base persistée sans --confine → confine dynamique au rayon par défaut', () => {
  const r = effectiveConfine({ confine: null, base: { x: 900, y: 70, z: -400 } });
  assert.deepStrictEqual(r, { x: 900, z: -400, radius: DEFAULT_CONFINE_RADIUS });
});

test('effectiveConfine : ni base ni confine → null (rien à imposer)', () => {
  assert.strictEqual(effectiveConfine({}), null);
  assert.strictEqual(effectiveConfine(), null);
});

test('effectiveConfine : base corrompue ignorée (on ne perd pas le confine de bootstrap)', () => {
  const c = { x: 0, z: 0, radius: 64 };
  assert.deepStrictEqual(effectiveConfine({ confine: c, base: { x: NaN, z: 5 } }), c);
  assert.deepStrictEqual(effectiveConfine({ confine: c, base: {} }), c);
});

// ─── LE CERCLE VICIEUX DE LA ZONE RASÉE (mesuré live le 27/07 sur `world_mn9`) ──────────────────
// Symptôme Massii : « ils sont encore au spawn alors qu'il n'y a plus rien ».
// Mécanisme : la zone est rasée → aucun arbre à portée → `pickAnchorNow` REFUSE d'ancrer →
// `_anchorSet` reste faux → les compteurs de zone ne démarrent jamais → le verdict de zone n'est
// JAMAIS évalué → le bot ne peut pas migrer. **Avoir tout épuisé est ce qui empêche de partir.**
// Mesure : 0 `confine_anchored` sur les 8 sessions vivantes.
// L'exigence de bois datait d'avant la migration : c'était le seul garde-fou contre une poche
// stérile. Maintenant qu'un bot sait DÉMÉNAGER, elle doit céder — on préfère toujours le bois,
// mais on ne reste pas sans ancre indéfiniment.

test('pickAnchorNow : le bois reste préféré tant qu on vient d arriver', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 70, woodNear: false, waitedMs: 0 }), false);
});

test('pickAnchorNow : bois absent depuis trop longtemps => on ancre QUAND MEME (sinon on ne peut plus jamais migrer)', () => {
  assert.strictEqual(
    pickAnchorNow({ onGround: true, inWater: false, y: 70, woodNear: false, waitedMs: ANCHOR_WOOD_GRACE_MS }),
    true,
  );
});

test('pickAnchorNow : le bois lève l attente immédiatement', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 70, woodNear: true, waitedMs: 0 }), true);
});

test('pickAnchorNow : bois inconnu (registry pas prêt) => non bloquant, comportement inchangé', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 70, waitedMs: 0 }), true);
});

test('pickAnchorNow : l attente ne dispense JAMAIS des conditions physiques', () => {
  const long = { waitedMs: ANCHOR_WOOD_GRACE_MS * 10, woodNear: false };
  assert.strictEqual(pickAnchorNow({ ...long, onGround: false, inWater: false, y: 70 }), false);
  assert.strictEqual(pickAnchorNow({ ...long, onGround: true, inWater: true, y: 70 }), false);
  assert.strictEqual(pickAnchorNow({ ...long, onGround: true, inWater: false, y: 20 }), false);
});

// ─── Existant (pin) ─────────────────────────────────────────────────────────────────────────────
test('parseConfine : "X Z R" → {x,z,radius} ; invalide → null', () => {
  assert.deepStrictEqual(parseConfine('100 -200 64'), { x: 100, z: -200, radius: 64 });
  assert.strictEqual(parseConfine(''), null);
  assert.strictEqual(parseConfine('1 2 0'), null);
});

test('confineSpreadCommand : /spreadplayers autour de l\'ancre (mode admin, inchangé)', () => {
  assert.strictEqual(confineSpreadCommand('Bot', { x: 10, z: -5, radius: 32 }),
    '/spreadplayers 10 -5 0 32 false Bot');
});

// ─── Brique 1 : confine-via-/home (no-give) ─────────────────────────────────────────────────────
// Le confine warpe via /spreadplayers = BLOQUÉ par nogive → mort en sans-give (vécu world_ax2 :
// les bots atteignent iron_deep puis sortent de la poche sèche et se noient). Enforcement légitime :
// un home posé à l'ancre + /home <ancre> quand le bot dérive trop loin.

// 27/07 : l'ancre EST la base (`safe`). Le nom dédié `canchor` était le 4e home d'un serveur qui
// n'en autorise que 3 → un /sethome échouait en silence par bot (bug prouvé sur world_mn5).
test('CONFINE_HOME : l\'ancre de confine est le home safe (LA base), plus de 4e nom', () => {
  assert.strictEqual(CONFINE_HOME, 'safe');
  assert.ok(RESERVED.includes(CONFINE_HOME), 'l\'ancre doit être un des 3 homes réservés');
  assert.ok(RESERVED.length <= 3, 'la limite serveur sethome-multiple est de 3');
});

test('shouldEnforceConfine : loin de l\'ancre + pas occupé + cooldown passé → true', () => {
  const now = 1000000;
  assert.strictEqual(shouldEnforceConfine({
    dist: 200, radius: 140, busy: false, now, lastAt: 0,
  }), true);
});

test('shouldEnforceConfine : marge ×1.25 — dans le rayon élargi → false (pas de yo-yo)', () => {
  const now = 1000000;
  assert.strictEqual(shouldEnforceConfine({ dist: 150, radius: 140, busy: false, now, lastAt: 0 }), false);
  assert.strictEqual(shouldEnforceConfine({ dist: 176, radius: 140, busy: false, now, lastAt: 0 }), true);
});

test('shouldEnforceConfine : occupé (dig/fonte/abri/sauvetage) → false', () => {
  assert.strictEqual(shouldEnforceConfine({ dist: 400, radius: 140, busy: true, now: 1000000, lastAt: 0 }), false);
});

test('shouldEnforceConfine : cooldown 2 min entre deux enforcement → false si trop tôt', () => {
  const now = 1000000;
  assert.strictEqual(shouldEnforceConfine({ dist: 400, radius: 140, busy: false, now, lastAt: now - 60000 }), false);
  assert.strictEqual(shouldEnforceConfine({ dist: 400, radius: 140, busy: false, now, lastAt: now - 121000 }), true);
});

// ─── Brique 2 : auto-ancrage à la première terre sèche ──────────────────────────────────────────
// Chaque semaine = un NOUVEAU monde (seed non choisi) → le bot doit s'établir SEUL une poche
// sèche : la première position stable (au sol, hors eau, en surface) devient l'ancre.

test('pickAnchorNow : au sol + sec + surface → true', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 72 }), true);
});

test('pickAnchorNow : dans l\'eau / en l\'air / sous terre → false', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: true, y: 72 }), false);
  assert.strictEqual(pickAnchorNow({ onGround: false, inWater: false, y: 72 }), false);
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 40 }), false);
  assert.strictEqual(pickAnchorNow({}), false);
});

test('DEFAULT_CONFINE_RADIUS : poche assez grande pour bois+mine (≥120)', () => {
  assert.ok(DEFAULT_CONFINE_RADIUS >= 120 && DEFAULT_CONFINE_RADIUS <= 200);
});

test('pickAnchorNow : woodNear=false → refus (le camp doit être en zone BOISÉE — plank_buffer)', () => {
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 72, woodNear: false }), false);
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 72, woodNear: true }), true);
  // rétro-compat : woodNear absent → pas exigé
  assert.strictEqual(pickAnchorNow({ onGround: true, inWater: false, y: 72 }), true);
});

// ─── shouldTravelToAnchor : sortie du DEADLOCK d'ancrage (vécu live 26/07) ──────────────────────
// L'ancre statique exige d'être à ≤24 blocs de (x,z) ; l'enforcement qui ramènerait le bot exige
// l'ancre. Hors de ces 24 blocs, RIEN ne le ramène → 2 workers sur 5 partis à 200+ blocs, dont un
// avec 12 squad_join sans effet. Le bot doit donc MARCHER vers son ancre.
test('shouldTravelToAnchor : hors du rayon de pose et pas encore ancré → on marche', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: { x: 150, z: 88, radius: 64 }, anchored: false, dist: 200, busy: false, now: 1e6, lastAt: 0,
  }), true);
});

test('shouldTravelToAnchor : déjà ancré → jamais (l enforcement normal prend le relais)', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: { x: 150, z: 88, radius: 64 }, anchored: true, dist: 200, busy: false, now: 1e6, lastAt: 0,
  }), false);
});

test('shouldTravelToAnchor : déjà à portée de pose (≤24) → non, pickAnchorNow va poser', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: { x: 150, z: 88, radius: 64 }, anchored: false, dist: 20, busy: false, now: 1e6, lastAt: 0,
  }), false);
});

test('shouldTravelToAnchor : sans confine statique → jamais (l auto-ancrage gère)', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: null, anchored: false, dist: 500, busy: false, now: 1e6, lastAt: 0,
  }), false);
});

test('shouldTravelToAnchor : occupé (dig/fonte/abri/sauvetage) → on n interrompt pas', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: { x: 150, z: 88, radius: 64 }, anchored: false, dist: 200, busy: true, now: 1e6, lastAt: 0,
  }), false);
});

test('shouldTravelToAnchor : cooldown respecté (pas de goto en rafale)', () => {
  const base = { confine: { x: 150, z: 88, radius: 64 }, anchored: false, dist: 200, busy: false };
  assert.strictEqual(shouldTravelToAnchor({ ...base, now: 100000, lastAt: 90000 }), false); // 10 s
  assert.strictEqual(shouldTravelToAnchor({ ...base, now: 160000, lastAt: 90000 }), true);  // 70 s
});

test('shouldTravelToAnchor : dist non numérique → refus (jamais de goto à l aveugle)', () => {
  assert.strictEqual(shouldTravelToAnchor({
    confine: { x: 150, z: 88, radius: 64 }, anchored: false, dist: undefined, busy: false, now: 1e6, lastAt: 0,
  }), false);
});

// ─── canAnchorHere : la fenêtre de pose doit couvrir TOUT le disque de confinement ──────────────
// Vécu live 26/07 : la garde exigeait ≤24 blocs de l'ancre. Un bot qui dérive à 30 blocs ne pouvait
// plus s'ancrer, donc l'enforcement (qui exige l'ancre) ne s'armait jamais, donc rien ne le
// retenait — il partait à 300 blocs. Or `/sethome canchor` posé n'importe où DANS le disque donne
// un point de retour dans la zone voulue : c'est exactement ce que l'enforcement demande.
test('canAnchorHere : dans le disque de confinement → on peut ancrer', () => {
  const c = { x: 124, z: 88, radius: 64 };
  assert.strictEqual(canAnchorHere({ confine: c, dist: 0 }), true);
  assert.strictEqual(canAnchorHere({ confine: c, dist: 30 }), true);   // échouait avant (>24)
  assert.strictEqual(canAnchorHere({ confine: c, dist: 64 }), true);   // bord inclus
});

test('canAnchorHere : hors du disque → refus (le camp doit rester dans la zone)', () => {
  assert.strictEqual(canAnchorHere({ confine: { x: 124, z: 88, radius: 64 }, dist: 65 }), false);
  assert.strictEqual(canAnchorHere({ confine: { x: 124, z: 88, radius: 64 }, dist: 300 }), false);
});

test('canAnchorHere : sans confine statique → toujours vrai (auto-ancrage sur place)', () => {
  assert.strictEqual(canAnchorHere({ confine: null, dist: 9999 }), true);
});

test('canAnchorHere : distance non numérique → refus (jamais d ancrage à l aveugle)', () => {
  assert.strictEqual(canAnchorHere({ confine: { x: 0, z: 0, radius: 64 }, dist: undefined }), false);
});

// 22/10 (NethBot1/3) : deux bots aux bases distantes de ~360 blocs se /tpa l'un vers l'autre (squad,
// regroupement après mort), puis le confine ramène chacun chez lui 45 s plus tard — 7 rappels, 23
// téléportations > 100 blocs en 70 min, grottes coupées, four de mine laissé derrière.
test('shouldEnforceConfine : avec la squad (coéquipier à côté) → false, même très loin de l ancre', () => {
  assert.strictEqual(shouldEnforceConfine({ dist: 362, radius: 140, busy: false, now: 1000000, lastAt: 0, withSquad: true }), false);
  assert.strictEqual(shouldEnforceConfine({ dist: 362, radius: 140, busy: false, now: 1000000, lastAt: 0, withSquad: false }), true);
});

// 23/12, carteC7/NethBot1 : chantier (-14, 14, 217) à 178 blocs de l'ancre, limite 175 → rappelé à 34.8, 37.8, 50.6 et 53.6.
test('atWorkSite : le mineur sous terre autour de son chantier n\'est pas une dérive ; en surface, loin ou sans chantier, si', () => {
  const work = { x: -14, z: 217 };
  assert.strictEqual(atWorkSite({ pos: { x: -14, y: 14, z: 217 }, work }), true);
  assert.strictEqual(atWorkSite({ pos: { x: -40, y: 16, z: 236 }, work }), true, 'au front de sa galerie (207 blocs de l\'ancre)');
  assert.strictEqual(atWorkSite({ pos: { x: -14, y: 66, z: 217 }, work }), false, 'remonté en surface');
  assert.strictEqual(atWorkSite({ pos: { x: 60, y: 14, z: 217 }, work }), false, 'parti loin de son chantier');
  for (const o of [undefined, {}, { pos: { x: 0, y: 10, z: 0 }, work: null }, { pos: null, work }]) assert.strictEqual(atWorkSite(o), false);
});
