'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  bookmark, goHome, goSpawn, goWork, delhome, sanitizeName, RESERVED, classifyImminent, dropsWithin,
  isTpRefusal, refusedHome, effectiveVerdict, isTpWarmup, isTpCancelled, secureTactic, isCriticalHealth,
} = require('./homewarp');
const { isForbiddenCheat } = require('./nogive');

function fakeBot() {
  const sent = [];
  return { sent, chat: (m) => sent.push(m) };
}

test('sanitizeName : minuscule + [a-z0-9_] uniquement, défaut work', () => {
  assert.strictEqual(sanitizeName('Work'), 'work');
  assert.strictEqual(sanitizeName('  death  '), 'death');
  assert.strictEqual(sanitizeName('bad name!;/'), 'badname');   // strip espaces + ponctuation
  assert.strictEqual(sanitizeName(''), 'work');
  assert.strictEqual(sanitizeName(null), 'work');
  assert.strictEqual(sanitizeName('a b'), 'ab');
});

test('bookmark : /sethome <name>, retourne le nom nettoyé', () => {
  const bot = fakeBot();
  assert.strictEqual(bookmark(bot, 'work'), 'work');
  assert.deepStrictEqual(bot.sent, ['/sethome work']);
});

test('bookmark : re-sethome du MÊME nom (Essentials écrase → replace)', () => {
  const bot = fakeBot();
  bookmark(bot, 'death');
  bookmark(bot, 'death');
  assert.deepStrictEqual(bot.sent, ['/sethome death', '/sethome death']);
});

test('goHome : /home <name>', () => {
  const bot = fakeBot();
  assert.strictEqual(goHome(bot, 'work'), 'work');
  assert.deepStrictEqual(bot.sent, ['/home work']);
});

test('goSpawn : repli sur le home safe (/spawn absent de ce serveur)', () => {
  const bot = fakeBot();
  goSpawn(bot);
  assert.deepStrictEqual(bot.sent, ['/home safe']);
});

// Massii : le home `work` sert à REVENIR bosser après une excursion volontaire.
test('goWork : retour au chantier courant', () => {
  const bot = fakeBot();
  assert.strictEqual(goWork(bot), 'work');
  assert.deepStrictEqual(bot.sent, ['/home work']);
});

test('delhome : /delhome <name>, nom nettoyé (anti-injection)', () => {
  const bot = fakeBot();
  assert.strictEqual(delhome(bot, 'death'), 'death');
  assert.deepStrictEqual(bot.sent, ['/delhome death']);
});

test('delhome : un nom malveillant ne fabrique pas une autre commande', () => {
  const bot = fakeBot();
  delhome(bot, 'x /give @s diamond');
  assert.deepStrictEqual(bot.sent, ['/delhome xgivesdiamond']);
  assert.strictEqual(isForbiddenCheat(bot.sent[0]), false);
});

test('toutes les commandes émises passent isForbiddenCheat (jamais bloquées par nogive)', () => {
  const bot = fakeBot();
  bookmark(bot, 'work');
  bookmark(bot, 'death');
  bookmark(bot, 'safe');
  goHome(bot, 'work');
  goHome(bot, 'death');
  goSpawn(bot);
  delhome(bot, 'death');
  delhome(bot, 'canchor');
  delhome(bot, 'wsite');
  for (const cmd of bot.sent) {
    assert.strictEqual(isForbiddenCheat(cmd), false, `nogive ne doit PAS bloquer: ${cmd}`);
  }
});

test('injection : un nom malveillant ne peut pas fabriquer une autre commande', () => {
  const bot = fakeBot();
  bookmark(bot, 'x /give @s diamond');   // espaces + slash strippés
  assert.deepStrictEqual(bot.sent, ['/sethome xgivesdiamond']);
  assert.strictEqual(isForbiddenCheat(bot.sent[0]), false);
});

test('RESERVED = exactement les 3 homes safe/work/death (limite serveur = 3)', () => {
  assert.deepStrictEqual(RESERVED, ['safe', 'work', 'death']);
  assert.ok(RESERVED.length <= 3, 'sethome-multiple.default = 3 : un 4e nom échouerait en silence');
});

test('classifyImminent : PV > seuil → null (pas imminent)', () => {
  assert.strictEqual(classifyImminent({ health: 12 }), null);
  assert.strictEqual(classifyImminent({ health: 7, inWater: true }), null);
  assert.strictEqual(classifyImminent({}), null);          // pas de health → null
});

test('classifyImminent : quête de nourriture à la nage, souffle plein, sans hostile → pas de warp', () => {
  const q = { health: 2.6, inWater: true, foodQuest: true, oxygen: 20 };
  assert.strictEqual(classifyImminent(q), 'bookmark');
  assert.strictEqual(classifyImminent({ ...q, oxygen: 9 }), 'escape', 'le souffle baisse : noyade');
  assert.strictEqual(classifyImminent({ ...q, oxygen: undefined }), 'escape', 'souffle inconnu : prudence');
  assert.strictEqual(classifyImminent({ ...q, nearbyHostiles: 1 }), 'escape');
  assert.strictEqual(classifyImminent({ ...q, lavaNear: true }), 'escape');
  assert.strictEqual(classifyImminent({ ...q, foodQuest: false }), 'escape');
});

test('classifyImminent : noyade/lave/essaim → escape (goSpawn, les 3 morts bêtes)', () => {
  assert.strictEqual(classifyImminent({ health: 5, inWater: true }), 'escape');
  assert.strictEqual(classifyImminent({ health: 6, lavaNear: true }), 'escape');
  assert.strictEqual(classifyImminent({ health: 4, nearbyHostiles: 2 }), 'escape');
  assert.strictEqual(classifyImminent({ health: 4, nearbyHostiles: 5 }), 'escape');
});

test('classifyImminent : chute/générique, ou un monstre sans maison où rentrer → bookmark death', () => {
  assert.strictEqual(classifyImminent({ health: 3 }), 'bookmark');
  assert.strictEqual(classifyImminent({ health: 3, nearbyHostiles: 1 }), 'bookmark');
});

// ─── UN SEUL MONSTRE (24/12) : 1021 repères relevés ; avec un monstre au contact, 22 morts sur 62 dans les 6 s ───
test('classifyImminent : à 6 PV ou moins, un seul monstre au contact ou un coup tout frais → rentrer', () => {
  const s = { health: 5, armorPieces: 2, homeDist: 40, foeDist: null, struckMs: null };
  assert.strictEqual(classifyImminent({ ...s, foeDist: 5.9 }), 'escape', 'en vue à 6 blocs');
  assert.strictEqual(classifyImminent({ ...s, struckMs: 2900 }), 'escape', 'frappé il y a moins de 3 s, monstre caché');
  assert.strictEqual(classifyImminent({ ...s, health: 6, struckMs: 0 }), 'escape');
  assert.strictEqual(classifyImminent(s), 'bookmark', 'personne : on marque, on ne rentre pas');
  assert.strictEqual(classifyImminent({ ...s, foeDist: 6.5 }), 'bookmark');
  assert.strictEqual(classifyImminent({ ...s, struckMs: 3000 }), 'bookmark');
});

test('classifyImminent : un seul monstre, mais maison trop proche ou inconnue, armure complète, ou plus de 6 PV → comme avant', () => {
  const s = { health: 5, armorPieces: 2, homeDist: 40, foeDist: 3, struckMs: 100 };
  assert.strictEqual(classifyImminent({ ...s, homeDist: 23 }), 'bookmark');
  assert.strictEqual(classifyImminent({ ...s, homeDist: 24 }), 'escape');
  assert.strictEqual(classifyImminent({ ...s, homeDist: null }), 'bookmark');
  assert.strictEqual(classifyImminent({ ...s, armorPieces: 4 }), 'bookmark');
  assert.strictEqual(classifyImminent({ ...s, armorPieces: null }), 'bookmark');
  assert.strictEqual(classifyImminent({ ...s, health: 6.5 }), null, 'au-dessus, il se bat ou se replie');
});

// carteE7/NethBot1 6,14 : 11,6 PV, pelle de fer à 9,8 PV par coup, rien pour reculer. Attendre 6 PV, c'est attendre le coup d'avant la mort.
test('classifyImminent : adossé à un zombie qui tue en deux coups → rentrer, à n importe quels PV', () => {
  const s = { health: 11.6, armorPieces: 0, homeDist: 40, cornered: true, nearbyHostiles: 1 };
  assert.strictEqual(classifyImminent(s), 'escape');
  assert.strictEqual(classifyImminent({ ...s, cornered: false }), null);
  assert.strictEqual(classifyImminent({ ...s, homeDist: 23 }), null, 'il l y suivrait');
  assert.strictEqual(classifyImminent({ ...s, homeDist: null }), null);
});

// ─── ESSAIM : S'ÉCHAPPER AVANT LE SEUIL CRITIQUE (chrono 22/10 12:10-14:36) ──────────────────────
// 15 `imminent_escape` à ≥ 2 hostiles pour les 3 mineurs, 11 suivis de la mort en 0-3 s (le plus
// souvent AVANT le /home : la mise en sécurité seule prend jusqu'à 6 s). À ≤ 6 PV contre deux mobs en
// hard, il reste une seconde. Peu armé (< 4 pièces), on part dès 10 PV.
const { swarmEscapeEarly, SWARM_ESCAPE_HP } = require('./homewarp');

test('swarmEscapeEarly : ≤ 10 PV, ≥ 2 hostiles collés, < 4 pièces → escape avant le seuil critique', () => {
  assert.strictEqual(SWARM_ESCAPE_HP, 10);
  assert.strictEqual(classifyImminent({ health: 9, nearbyHostiles: 2, armorPieces: 0 }), 'escape');
  assert.strictEqual(classifyImminent({ health: 10, nearbyHostiles: 3, armorPieces: 3 }), 'escape');
  assert.strictEqual(swarmEscapeEarly({ health: 7.5, nearbyHostiles: 2, armorPieces: 2 }), true);
});

test('swarmEscapeEarly : rien ne change hors de la bande (1 mob, armure complète, > 10 PV, eau, donnée absente)', () => {
  assert.strictEqual(classifyImminent({ health: 9, nearbyHostiles: 1, armorPieces: 0 }), null);
  assert.strictEqual(classifyImminent({ health: 9, nearbyHostiles: 4, armorPieces: 4 }), null, 'fer complet : il tient');
  assert.strictEqual(classifyImminent({ health: 10.5, nearbyHostiles: 3, armorPieces: 0 }), null);
  assert.strictEqual(classifyImminent({ health: 8, nearbyHostiles: 2 }), null, 'armure inconnue → rétro-compat');
  assert.strictEqual(classifyImminent({ health: 8, nearbyHostiles: 2, armorPieces: 0, inWater: true }), null);
  assert.strictEqual(swarmEscapeEarly({ health: 5, nearbyHostiles: 2, armorPieces: 0 }), false, '≤ 6 : la règle historique décide');
  assert.strictEqual(swarmEscapeEarly(null), false);
  assert.strictEqual(swarmEscapeEarly({ health: NaN, nearbyHostiles: 2, armorPieces: 0 }), false);
});

// ─── Refus TP Essentials (RC3 water-wall) : « The teleport destination is unsafe… » ─────────────
// Un /home refusé par la teleport-safety NE téléporte PAS → le filet de secours croyait avoir
// sauvé le bot (fire-and-forget) → zombie à 1.8 PV (vécu NethBot2 world_ax1, monde noyé).

test('isTpRefusal : message Essentials « destination unsafe » détecté, chat joueur ignoré', () => {
  assert.strictEqual(isTpRefusal('Error: The teleport destination is unsafe and teleport-safety is disabled.'), true);
  assert.strictEqual(isTpRefusal('The teleport destination is unsafe and teleport-safety is disabled.'), true);
  assert.strictEqual(isTpRefusal('<Bob> my teleport is weird today'), false);
  assert.strictEqual(isTpRefusal('You have been teleported'), false);
  assert.strictEqual(isTpRefusal(''), false);
  assert.strictEqual(isTpRefusal(null), false);
});

test('refusedHome : refus dans la fenêtre après goHome → nom du home, et consommé', () => {
  const bot = fakeBot();
  goHome(bot, 'safe');
  const refusal = 'Error: The teleport destination is unsafe and teleport-safety is disabled.';
  assert.strictEqual(refusedHome(bot, refusal), 'safe');
  // consommé : le même message re-reçu ne re-matche pas (anti double-comptage)
  assert.strictEqual(refusedHome(bot, refusal), null);
});

test('refusedHome : goSpawn est tracké comme home safe', () => {
  const bot = fakeBot();
  goSpawn(bot);
  assert.strictEqual(refusedHome(bot, 'The teleport destination is unsafe and teleport-safety is disabled.'), 'safe');
});

test('refusedHome : hors fenêtre → null (message tardif non attribuable)', () => {
  const bot = fakeBot();
  goHome(bot, 'work');
  bot._mcaLastHome.at = Date.now() - 9000;   // > fenêtre 8 s
  assert.strictEqual(refusedHome(bot, 'The teleport destination is unsafe and teleport-safety is disabled.'), null);
});

test('refusedHome : message non-refus ou aucun /home récent → null', () => {
  const bot = fakeBot();
  assert.strictEqual(refusedHome(bot, 'The teleport destination is unsafe and teleport-safety is disabled.'), null);
  goHome(bot, 'work');
  assert.strictEqual(refusedHome(bot, '<Bob> hello'), null);
});

test('refusedHome : bookmark (/sethome) ne pose PAS de tracking (ne téléporte pas)', () => {
  const bot = fakeBot();
  bookmark(bot, 'death');
  assert.strictEqual(refusedHome(bot, 'The teleport destination is unsafe and teleport-safety is disabled.'), null);
});

test('effectiveVerdict : escape dégradé en escape_no_warp si le safe a été refusé récemment', () => {
  const now = 1000000;
  assert.strictEqual(effectiveVerdict('escape', now - 30000, now), 'escape_no_warp');   // refus 30 s avant
  assert.strictEqual(effectiveVerdict('escape', now - 300000, now), 'escape');          // refus vieux (>120 s)
  assert.strictEqual(effectiveVerdict('escape', null, now), 'escape');                  // jamais refusé
  assert.strictEqual(effectiveVerdict('bookmark', now - 30000, now), 'bookmark');       // non-escape inchangé
  assert.strictEqual(effectiveVerdict(null, now - 30000, now), null);
});

test('dropsWithin : filtre les items dans le rayon, triés par distance ; keepInv (0 item) → []', () => {
  const center = { x: 0, y: 0, z: 0 };
  const ents = [
    { type: 'item', position: { x: 10, y: 0, z: 0 } },   // dist 10, dans rayon 16
    { type: 'item', position: { x: 3, y: 0, z: 0 } },     // dist 3
    { type: 'player', position: { x: 1, y: 0, z: 0 } },   // pas un item
    { type: 'item', position: { x: 30, y: 0, z: 0 } },    // hors rayon
  ];
  const got = dropsWithin(ents, center, 16);
  assert.strictEqual(got.length, 2);
  assert.strictEqual(got[0].dist, 3);      // plus proche d'abord
  assert.strictEqual(got[1].dist, 10);
  assert.deepStrictEqual(dropsWithin([], center, 16), []);   // keepInv ON → no-op
});

// Anti-flood console.trace : `entity.objectType` est un GETTER DÉPRÉCIÉ de prismarine-entity
// qui appelle `console.trace(...)` À CHAQUE LECTURE (67 k lignes/session mesurées, event-loop
// noyée → watchdog physicsTick → churn de reconnexions). dropsWithin est appelé toutes les ~800 ms
// sur TOUTES les entités → il ne DOIT JAMAIS lire `.objectType`. On classe via `displayName` (ce
// que renvoie le getter déprécié) ou `name`/`type` — jamais le getter.
test('dropsWithin : ne lit JAMAIS le getter déprécié entity.objectType (anti-flood trace)', () => {
  const center = { x: 0, y: 0, z: 0 };
  let touched = 0;
  const legacyItem = {
    name: 'item', displayName: 'Item', position: { x: 2, y: 0, z: 0 },
    get objectType () { touched++; throw new Error('getter déprécié touché'); },
  };
  const displayNameItem = {
    name: 'thing', type: null, displayName: 'Item', position: { x: 4, y: 0, z: 0 },
    get objectType () { touched++; throw new Error('getter déprécié touché'); },
  };
  const got = dropsWithin([legacyItem, displayNameItem], center, 16);
  assert.strictEqual(touched, 0, 'le getter objectType ne doit jamais être lu');
  assert.strictEqual(got.length, 2, 'les deux items sont détectés (name=item ET displayName=Item)');
});

// ─── Secure-then-warp (demande Massii 15/07) : sur les serveurs à teleport-delay (warmup ~5 s),
// le /home est ANNULÉ si le bot bouge ou prend un coup pendant l'attente → se mettre en sécurité
// AVANT de warper (pilier / se murer / flotter immobile), puis détecter warmup et annulation.

test('isTpWarmup : messages Essentials de warmup détectés, chat joueur ignoré', () => {
  assert.strictEqual(isTpWarmup('Teleportation will commence in 5 seconds. Don\'t move.'), true);
  assert.strictEqual(isTpWarmup('Teleportation commencing...'), true);
  assert.strictEqual(isTpWarmup('<Bob> dont move lol'), false);
  assert.strictEqual(isTpWarmup('You have been teleported'), false);
  assert.strictEqual(isTpWarmup(null), false);
});

test('isTpCancelled : annulation Essentials détectée', () => {
  assert.strictEqual(isTpCancelled('Pending teleportation request cancelled.'), true);
  assert.strictEqual(isTpCancelled('Teleportation cancelled.'), true);
  assert.strictEqual(isTpCancelled('<Bob> cancelled my order'), false);
  assert.strictEqual(isTpCancelled(''), false);
});

test('secureTactic : dans l\'eau → float (pas de pose fiable sous l\'eau)', () => {
  assert.strictEqual(secureTactic({ inWater: true, hostiles: 3, blocks: 10, headroom: true }), 'float');
});

test('secureTactic : PLUS JAMAIS de pilier, même avec du ciel au-dessus (Massii 2026-07-26)', () => {
  // « Ils ont toujours trop de difficulté à placer des blocs sous leurs pieds → en surface ils ne
  // construisent pas de pilier. » Se murer est la manœuvre humaine équivalente et elle ne
  // demande aucune pose sous les pieds.
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 4, blocks: 12, headroom: true }), 'seal');
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 1, blocks: 6, headroom: true }), 'seal');
});

test('secureTactic : pas assez de blocs pour se murer → none (jamais de repli en pilier)', () => {
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 1, blocks: 3, headroom: true }), 'none');
});

test('secureTactic : hostiles sans headroom (plafond bas) → seal si assez de blocs', () => {
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 2, blocks: 6, headroom: false }), 'seal');
});

test('secureTactic : un mur ne sert qu à tenir l attente ; sur un serveur sans délai, /home tout de suite', () => {
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 4, blocks: 60, warmup: false }), 'none');
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 4, blocks: 60, warmup: true }), 'seal');
  assert.strictEqual(secureTactic({ inWater: true, hostiles: 4, blocks: 60, warmup: false }), 'float', 'dans l eau il flotte toujours');
});

test('secureTactic : pas de menace, ou pas de blocs → none (freeze simple)', () => {
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 0, blocks: 20, headroom: true }), 'none');
  assert.strictEqual(secureTactic({ inWater: false, hostiles: 2, blocks: 2, headroom: true }), 'none');
  assert.strictEqual(secureTactic({}), 'none');
});

// L'ancre de confinement est désormais le home `safe` (LA base) : `canchor` était le 4e nom qui
// faisait échouer un `/sethome` en silence (limite serveur = 3). Il ne doit plus jamais revenir.
test('RESERVED ne contient PLUS aucun nom legacy (canchor/wsite)', () => {
  assert.ok(!RESERVED.includes('canchor'));
  assert.ok(!RESERVED.includes('wsite'));
});

const homewarp = require('./homewarp');   // acces nomme (le haut du fichier destructure)

// --- refus « demande de TP deja en attente » (mesure world_mn3 : 384 refus en 20 min) ----------
test('isTpAlreadyPending: le refus Essentials est reconnu', () => {
  assert.strictEqual(homewarp.isTpAlreadyPending('You have already sent NethBot1 a teleport request.'), true);
  assert.strictEqual(homewarp.isTpAlreadyPending('You have already sent Massitom2008 a teleport request'), true);
});

test('isTpAlreadyPending: ne confond pas avec les autres messages TP', () => {
  assert.strictEqual(homewarp.isTpAlreadyPending('Teleportation will commence in 3 seconds.'), false);
  assert.strictEqual(homewarp.isTpAlreadyPending('The teleport destination is unsafe and teleport-safety is disabled.'), false);
  assert.strictEqual(homewarp.isTpAlreadyPending('Teleportation request cancelled.'), false);
  assert.strictEqual(homewarp.isTpAlreadyPending(''), false);
  assert.strictEqual(homewarp.isTpAlreadyPending(null), false);
});

test('isTpAlreadyPending: chemin DISTINCT du refus de destination et de l_annulation', () => {
  const m = 'You have already sent NethBot1 a teleport request.';
  assert.strictEqual(homewarp.isTpRefusal(m), false);
  assert.strictEqual(homewarp.isTpCancelled(m), false);
});

// --- HOME `safe` CAMPÉ (live 19/10) : TOUT /home safe passe par goHome, qui consulte le veto ------
// Le veto est posé sur le bot par index.js (`bot._mcaSafeVeto`, décision pure dans homeSafety.js).
// Point d'entrée UNIQUE : goSpawn, safeWarpHome et les appels directs passent tous par ici.
function vetoBot(veto) {
  const b = fakeBot();
  b.vetoCalls = [];
  b._mcaSafeVeto = (ctx) => { b.vetoCalls.push(ctx); if (veto instanceof Error) throw veto; return veto; };
  return b;
}

test('goHome safe : veto vrai → AUCUNE commande envoyée, false rendu (l échec habituel), pas de tracking', () => {
  const bot = vetoBot(true);
  assert.strictEqual(goHome(bot, 'safe', { ctx: 'mapper_night' }), false);
  assert.deepStrictEqual(bot.sent, []);
  assert.deepStrictEqual(bot.vetoCalls, ['mapper_night'], 'le contexte de l appelant arrive au veto');
  assert.strictEqual(bot._mcaLastHome, undefined, 'un /home non envoyé ne doit pas se faire attribuer un refus');
});

test('goHome safe : veto faux → /home safe envoyé normalement', () => {
  const bot = vetoBot(false);
  assert.strictEqual(goHome(bot, 'safe'), 'safe');
  assert.deepStrictEqual(bot.sent, ['/home safe']);
});

test('goSpawn : passe par le même veto (c est un /home safe)', () => {
  const bot = vetoBot(true);
  assert.strictEqual(goSpawn(bot, { ctx: 'relocate' }), false);
  assert.deepStrictEqual(bot.sent, []);
  assert.deepStrictEqual(bot.vetoCalls, ['relocate']);
});

test('goHome safe : un veto qui LÈVE ne bloque jamais un secours', () => {
  const bot = vetoBot(new Error('boom'));
  assert.strictEqual(goHome(bot, 'safe'), 'safe');
  assert.deepStrictEqual(bot.sent, ['/home safe']);
});

test('goHome safe : `voluntary` (retour demandé, de jour) court-circuite le veto', () => {
  const bot = vetoBot(true);
  assert.strictEqual(goHome(bot, 'safe', { voluntary: true }), 'safe');
  assert.deepStrictEqual(bot.sent, ['/home safe']);
  assert.deepStrictEqual(bot.vetoCalls, [], 'le veto n est même pas consulté');
});

test('goHome work/death : le veto du home safe ne les concerne pas', () => {
  const bot = vetoBot(true);
  assert.strictEqual(goHome(bot, 'work'), 'work');
  assert.strictEqual(goHome(bot, 'death'), 'death');
  assert.strictEqual(goWork(bot), 'work');
  assert.deepStrictEqual(bot.sent, ['/home work', '/home death', '/home work']);
  assert.deepStrictEqual(bot.vetoCalls, []);
});

test('goHome safe : sans veto installé (autres bots, tests) → comportement d avant', () => {
  const bot = fakeBot();
  assert.strictEqual(goHome(bot, 'safe'), 'safe');
  assert.deepStrictEqual(bot.sent, ['/home safe']);
});

// ─── isCriticalHealth : garde HP critique pour craftSmart (NethBot3 session-94, 21/10) ───────────
// Mesuré en veille autonome : NethBot3 fightait un skeleton à 4.33 PV, un craft de torche DÉFÉRÉ
// 2.5 s s'est exécuté dès la fin du différé (combat redevenu false un instant) alors que les PV
// restaient critiques — et `_craftDepth > 0` COUPE l'aura/équipement pendant tout le craft
// (index.js:10059) : crafter à cet instant désarme le bot pile quand il en a le plus besoin. Mort
// ~500 ms après le craft_deferred. isCriticalHealth réutilise le même seuil que classifyImminent
// (IMMINENT_HP = 6).
test('isCriticalHealth : PV au/sous le seuil imminent → true', () => {
  assert.strictEqual(isCriticalHealth(6), true);
  assert.strictEqual(isCriticalHealth(4.333333969116211), true);
  assert.strictEqual(isCriticalHealth(0), true);
});

test('isCriticalHealth : PV au-dessus du seuil → false', () => {
  assert.strictEqual(isCriticalHealth(6.001), false);
  assert.strictEqual(isCriticalHealth(20), false);
});

test('isCriticalHealth : health absent/invalide → false (ne bloque jamais sans donnée fiable)', () => {
  assert.strictEqual(isCriticalHealth(undefined), false);
  assert.strictEqual(isCriticalHealth(null), false);
  assert.strictEqual(isCriticalHealth(NaN), false);
});

test('bookmark : signet posé → bot._mcaOnBookmarked({name, x, y, z}) (mémo deepWork, 24/10)', () => {
  const hw = require('./homewarp');
  const seen = [];
  const bot = { chat: () => {}, entity: { position: { x: 1, y: -54, z: 2 } }, _mcaOnBookmarked: (i) => seen.push(i) };
  assert.strictEqual(hw.bookmark(bot, 'work'), 'work');
  assert.deepStrictEqual(seen, [{ name: 'work', x: 1, y: -54, z: 2 }]);
  // un callback qui lève ne casse pas la pose
  bot._mcaOnBookmarked = () => { throw new Error('x'); };
  assert.strictEqual(hw.bookmark(bot, 'work'), 'work');
});

// ─── 23/12 : signet refusé, verrou de butin, tireur isolé ───────────────────────────────────────
const { refusedSethome } = require('./homewarp');
const UNSAFE = 'The teleport destination is unsafe and teleport-safety is disabled.';
test('un /sethome refusé n est pas mis sur le compte du dernier /home', () => {
  const bot = fakeBot();
  goHome(bot, 'safe');
  bookmark(bot, 'death');
  assert.strictEqual(refusedSethome(bot, UNSAFE), 'death');
  assert.strictEqual(refusedSethome(bot, UNSAFE), null, 'consommé');
  bookmark(bot, 'death');
  goHome(bot, 'safe');
  assert.strictEqual(refusedSethome(bot, UNSAFE), null, 'le /home est plus récent');
  assert.strictEqual(refusedHome(bot, UNSAFE), 'safe');
});

test('_mcaWarpHold : un /home étranger n est pas envoyé ; un verrou qui lève ne bloque rien', () => {
  const bot = fakeBot();
  bot._mcaWarpHold = (n, o) => !(o && o.ctx === 'death_loot');
  assert.strictEqual(goHome(bot, 'work'), false);
  assert.strictEqual(goHome(bot, 'death', { ctx: 'death_loot' }), 'death');
  bot._mcaWarpHold = () => { throw new Error('x'); };
  assert.strictEqual(goHome(bot, 'work'), 'work');
});

test('classifyImminent : un squelette isolé qui voit le bot → escape (≤ 6 PV, ≤ 8 si armure incomplète)', () => {
  assert.strictEqual(classifyImminent({ health: 5, nearbyHostiles: 0, shooterSees: true, armorPieces: 4 }), 'escape');
  assert.strictEqual(classifyImminent({ health: 8, shooterSees: true, armorPieces: 3 }), 'escape');
  assert.strictEqual(classifyImminent({ health: 8, shooterSees: true, armorPieces: 4 }), null);
  assert.strictEqual(classifyImminent({ health: 9, shooterSees: true, armorPieces: 0 }), null);
  assert.strictEqual(classifyImminent({ health: 5, shooterSees: false }), 'bookmark');
});

// ── NID DE MONSTRES (23/12) : carteC7/NethBot2 téléporté par /home work au milieu de 4 squelettes ──────────────────
function nestBot(nest) {
  const bot = fakeBot();
  bot.entity = { position: { x: 41, y: -18, z: 76 } };
  bot.asked = [];
  bot._mcaWorkVeto = (op) => { bot.asked.push(op); return nest; };
  return bot;
}

test('/sethome work refusé dans un nid : rien n est envoyé, la raison est dite', () => {
  const bot = nestBot({ x: 51, y: -3, z: 69 });
  let said = null;
  bot._mcaOnBookmarkRefused = (i) => { said = i; };
  assert.strictEqual(bookmark(bot, 'work'), false);
  assert.deepStrictEqual(bot.sent, []);
  assert.deepStrictEqual([said.name, said.reason, said.nest, said.x, said.y, said.z], ['work', 'nest', true, 41, -18, 76]);
  assert.strictEqual(bookmark(bot, 'death'), 'death', 'le signet du butin garde ses règles');
  assert.strictEqual(bookmark(bot, 'safe'), 'safe');
  assert.deepStrictEqual(bot.asked, ['set']);
});

test('/home work refusé quand il mène dans un nid ; safe et death ne sont pas concernés', () => {
  const bot = nestBot({ x: 51, y: -3, z: 69 });
  assert.strictEqual(goHome(bot, 'work'), false);
  assert.strictEqual(goWork(bot), false);
  assert.deepStrictEqual(bot.sent, []);
  goHome(bot, 'death'); goSpawn(bot);
  assert.deepStrictEqual(bot.sent, ['/home death', '/home safe']);
  assert.deepStrictEqual(bot.asked, ['go', 'go']);
});

// 24/12 : le butin d'une mort par warden est dans la zone fermée au travail, et `work`, posé à côté, est parfois le seul signet qui y mène encore.
test('/home work pour aller chercher un butin : le nid ferme le travail, pas ce retour-là', () => {
  const bot = nestBot({ x: 51, y: -3, z: 69 });
  assert.strictEqual(goHome(bot, 'work', { ctx: 'death_loot' }), 'work');
  assert.deepStrictEqual(bot.sent, ['/home work']);
  assert.strictEqual(goHome(bot, 'work', { ctx: 'autre' }), false);
  assert.deepStrictEqual(bot.sent, ['/home work']);
});

test('pas de nid, pas de crochet, ou un crochet qui lève : comme avant ; la vraie position du chantier est retenue', () => {
  const ok = nestBot(null);
  assert.strictEqual(bookmark(ok, 'work'), 'work');
  assert.strictEqual(goWork(ok), 'work');
  assert.deepStrictEqual(ok._mcaWorkHome, { x: 41, y: -18, z: 76 });
  const bad = nestBot(null);
  bad._mcaWorkVeto = () => { throw new Error('x'); };
  assert.strictEqual(bookmark(bad, 'work'), 'work');
  assert.strictEqual(goWork(bad), 'work');
  const bare = fakeBot();
  assert.strictEqual(goWork(bare), 'work');
});
