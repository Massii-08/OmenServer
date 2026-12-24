'use strict';
// SE HISSER SUR UN BLOC POSÉ (23/12, arène, poche de carteD2/NethBot3) : le pathfinder pose le bloc dès que les pieds quittent le
// sol (+0,42). Le corps occupe encore la case, le serveur refuse sans un mot, et mineflayer attend 5 s un bloc qui ne viendra
// pas : 6 s par étage, 92 s pour 17, puis autant de chemins recalculés pour rien. Ici, une pose demandée sous le corps en plein
// saut attend que les pieds aient dépassé la case (+1, 3e tick du saut), tête baissée : le geste d'un joueur, celui de pillarUp.
//
// CONTRE UNE TABLE, UN FOUR, UN COFFRE (23/12, carteD5/NethBot3, 4,25 à 6,2) : debout sur sa table après avoir lancé son four, 27 poses,
// 27 fenêtres ouvertes, deux minutes perdues. Un clic droit les OUVRE, sauf accroupi. La bibliothèque s'accroupit bien, mais chez elle
// seulement : mineflayer l'annonce dans `player_input` dès la 1.21.3, où le serveur ne le lit qu'à partir de la 1.21.6. Entre les
// deux il attend `entity_action`, comme avant ; un vrai client envoie les deux.
//
// SOUS UN ARC BANDÉ (24/12, carteD17/NethBot1 4,99 et 5,13, carteC29/NethBot3 5,92) : poser fait baisser le bouclier, qui ne couvre de
// nouveau qu'après 5 ticks. Un four, un muret, un étage posés sous l'arc : trois flèches reçues. Un joueur prend la flèche sur son
// bouclier, puis pose : il a une bonne seconde avant la suivante.
const { USABLE_BLOCK } = require('./furnaceJob');

const RISE_TICKS = 30;         // deux sauts : plafond, eau, bête sur la tête → il ne montera pas
const SEEN_MS = 1500;          // une pose acceptée se voit en 100 ms
const SAY_EVERY_MS = 60000;
const HALF = 0.3;
const AHEAD = 6;               // pas du chemin regardés devant soi : la main se prépare
const HOLD_MS = 1500;          // chaque bloc posé fait recalculer le chemin : entre deux étages, la main reste réservée
const TICK_MS = 150;           // un tick en prend 50 : au-delà, la physique est arrêtée
const REFUSALS = 2;            // une case refusée deux fois ne sera pas acceptée la troisième
const REFUSED_MS = 60000;
const SHOT_MS = 1200;          // attendre la flèche, pas plus
const AGAIN_MS = 1200;         // puis poser ce qu'on a à poser, sans rattendre
const STRAYED = 1.5;           // parti d'autant pendant l'attente : cette pose n'a plus de sens
const AVOIDS = Symbol('mca.avoidRefused');

/** Le corps, pieds en `p`, est-il dans la case `d` ou juste au-dessus d'elle ? */
function over(p, d) {
  return p.x + HALF > d.x && p.x - HALF < d.x + 1 && p.z + HALF > d.z && p.z - HALF < d.z + 1 && p.y > d.y - 0.6 && p.y < d.y + 1.6;
}

/** Le pathfinder ne pose plus là où deux poses ont échoué : il passe ailleurs, ou descend d'un pas. Il nomme la case à remplir, ou celle du dessus (un pont). */
function avoidRefused(moves, bot) {
  if (!moves || !Array.isArray(moves.exclusionAreasPlace) || moves[AVOIDS]) return false;
  moves[AVOIDS] = true;
  const no = (q) => !!bot._mcaNoPlace && (bot._mcaNoPlace(q.x, q.y, q.z) || bot._mcaNoPlace(q.x, q.y - 1, q.z));
  moves.exclusionAreasPlace.push((b) => (b && b.position && no(b.position) ? 100 : 0));
  return true;
}

/**
 * Remplace `bot.placeBlock`. Traces `pillar_place` : n poses sous les pieds depuis la dernière, `ko` ratées, `ms` en moyenne ;
 * `place_refused` : deuxième échec sur la même case, contre le bloc `on` ; `place_wait` : une flèche attendue avant de poser.
 * `shot(case)` : une flèche arrive-t-elle, sans rien de plus pressé que d'attendre pour y poser ?
 */
function installPillarPlace(bot, { onEvent = () => {}, now = Date.now, seenMs = SEEN_MS, shot = () => false } = {}) {
  if (!bot || typeof bot.placeBlock !== 'function' || typeof bot._placeBlockWithOptions !== 'function' || bot._mcaPillarPlace) return false;
  bot._mcaPillarPlace = true;
  const place = bot.placeBlock;
  let n = 0, ko = 0, spent = 0, saidAt = -Infinity, pending = null;

  // L'ACCROUPI FANTÔME (24/12) : mineflayer joint à `use_entity` l'état de SA touche, que la garde du bord presse, et le serveur le
  // recopie. De la 1.21.3 à la 1.21.5 rien ne l'en relève : accroupi, il n'ouvrait plus rien. Seul un vrai accroupi demandé passe.
  const client = bot._client, send = client && client.write;
  let crouching = false;                                       // dernière demande par `entity_action`
  if (typeof send === 'function') client.write = function crouchTrackedWrite(name, params) {
    const args = [...arguments];
    if (name === 'entity_action' && params.actionId < 2) crouching = params.actionId === 0;
    if (name === 'use_entity' && params.sneaking && !crouching && bot.supportFeature('newPlayerInputPacket') && !bot.supportFeature('entityActionUsesStringMapper')) args[1] = { ...params, sneaking: false };
    return send.apply(this, args);
  };

  const risen = (d) => new Promise((resolve, reject) => {
    let left = RISE_TICKS;
    const look = () => {
      if (bot.entity.position.y >= d.y + 1) return end();
      if (!bot.getControlState('jump')) return end(new Error('jump released before the block could be placed'));
      if (--left < 0) end(new Error('cannot rise above the block to place'));
    };
    const end = (e) => { bot.removeListener('physicsTick', look); if (e) reject(e); else resolve(); };
    bot.on('physicsTick', look);                               // la position du tick part juste après : la pose la suit
    look();
  });

  const nextTick = () => new Promise((resolve) => {
    const end = () => { clearTimeout(timer); bot.removeListener('physicsTick', end); resolve(); };
    const timer = setTimeout(end, TICK_MS);
    bot.on('physicsTick', end);
  });
  /** Accroupi, aux yeux du serveur aussi. */
  const crouch = (on) => {
    bot.setControlState('sneak', on);
    if (bot.supportFeature('newPlayerInputPacket') && !bot.supportFeature('entityActionUsesStringMapper')) bot._client.write('entity_action', { entityId: bot.entity.id, actionId: on ? 0 : 1, jumpBoost: 0 });
  };
  /** Le geste du joueur : accroupi un tick avant le clic, debout après, quelle que soit l'issue (accroupi, il n'ouvrirait plus son four). */
  async function crouched(job) {
    try {
      for (let i = 0; i < 3; i++) { crouch(true); await nextTick(); if (bot.getControlState('sneak')) break; }   // la garde du bord a pu le relever
      return await job();
    } finally { crouch(false); }
  }

  let waiting = null, waitedAt = -Infinity;
  async function outwait(d) {
    const t0 = now();
    bot._mcaPlaceHeld = true;                                  // shieldSteer.js : il reste au sol
    try { while (now() - t0 < SHOT_MS && shot(d)) await nextTick(); } finally { waiting = null; waitedAt = now(); bot._mcaPlaceHeld = false; }
    onEvent({ type: 'place_wait', ms: waitedAt - t0, got: waitedAt - t0 < SHOT_MS ? 'passed' : 'timeout' });
  }
  /** Avant de poser en `d` (à appeler hors de sa propre minuterie). null : on peut ; sinon la fin de l'attente, le même bloc en main. */
  bot._mcaPlaceReady = (d) => {
    if (!waiting && (now() - waitedAt < AGAIN_MS || !shot(d))) return null;
    const item = bot.heldItem;
    waiting = waiting || outwait(d);
    return waiting.then(() => (item && (!bot.heldItem || bot.heldItem.type !== item.type) ? bot.equip(item.type, 'hand') : undefined));
  };

  const refused = new Map();                                   // case → { n, at }
  bot._mcaNoPlace = (x, y, z) => {
    const r = refused.size ? refused.get(`${x},${y},${z}`) : null;
    return !!r && r.n >= REFUSALS && now() - r.at < REFUSED_MS;
  };
  /** Retenir l'issue. Un saut lâché en route (chemin recalculé), un bot parti ailleurs n'est pas un refus : rien n'est parti. */
  const judged = (job, d, ref) => job.then((v) => { refused.delete(`${d.x},${d.y},${d.z}`); return v; }, (e) => {
    if (!/jump released|moved away/.test(String(e && e.message))) {
      if (refused.size > 200) refused.clear();
      const key = `${d.x},${d.y},${d.z}`, r = refused.get(key);
      const k = r && now() - r.at < REFUSED_MS ? r.n + 1 : 1;
      refused.set(key, { n: k, at: now() });
      if (k === REFUSALS) onEvent({ type: 'place_refused', x: d.x, y: d.y, z: d.z, on: ref.name, why: String(e && e.message).slice(0, 60) });
    }
    throw e;
  });

  async function under(ref, face, d) {
    const t0 = now();
    let timer = null, done = false;
    try {
      Promise.resolve(bot.look(bot.entity.yaw, -Math.PI / 2, true)).catch(() => {});   // droit en bas, sans tourner sur soi
      await risen(d);
      const sent = bot._placeBlockWithOptions(ref, face, { swingArm: 'right', forceLook: 'ignore' });
      sent.catch(() => {});                                    // refus tardif de mineflayer : déjà compté
      await Promise.race([sent, new Promise((_, no) => { timer = setTimeout(() => no(new Error('place refused by the server')), seenMs); })]);
      done = true;
    } finally {
      clearTimeout(timer);
      n++; spent += now() - t0;
      if (!done) ko++;
      if (now() - saidAt >= SAY_EVERY_MS) { saidAt = now(); onEvent({ type: 'pillar_place', n, ko, ms: Math.round(spent / n) }); n = 0; ko = 0; spent = 0; }
    }
  }

  bot.placeBlock = function pillarPlace(ref, face) {
    const p = bot.entity && bot.entity.position;
    if (!ref || !ref.position || !face || !p) return place.apply(this, arguments);
    const d = ref.position.offset(face.x, face.y, face.z);
    const gesture = USABLE_BLOCK.test(ref.name || '') ? crouched : (job) => job();
    const how = (job) => {
      const x = p.x, z = p.z, wait = bot._mcaPlaceReady(d);
      return wait ? wait.then(() => {
        const q = bot.entity.position;
        if (Math.hypot(q.x - x, q.z - z) > STRAYED) throw new Error('moved away while an arrow was coming');
        return gesture(job);
      }) : gesture(job);
    };
    if (face.y !== 1 || face.x || face.z || !bot.getControlState('jump') || !over(p, d)) return judged(how(() => place.apply(this, arguments)), d, ref);
    const key = `${d.x},${d.y},${d.z}`;
    if (!pending || pending.key !== key) {
      const mine = { key, job: null };
      mine.job = judged(how(() => under(ref, face, d)), d, ref).finally(() => { if (pending === mine) pending = null; });
      pending = mine;
    }
    return pending.job;
  };

  // À QUI EST LA MAIN ? (23/12, carteD4) Le ramassage au passage ressortait la pioche entre deux étages : 9 coups lâchés en 18 s.
  let path = [], placeAt = -Infinity;                          // le tableau même de la bibliothèque : elle en retire les pas faits
  const ahead = () => path.slice(0, AHEAD).some((q) => q && q.toPlace && q.toPlace.length > 0);
  if (typeof bot.on === 'function') bot.on('path_update', (r) => { if (ahead()) placeAt = now(); path = (r && r.path) || []; if (ahead()) placeAt = now(); });
  /** Le trajet en cours pose-t-il un bloc, maintenant ou dans ses prochains pas ? */
  bot._mcaPlacing = () => {
    const pf = bot.pathfinder;
    if (!pf || !pf.goal) return false;
    if ((typeof pf.isBuilding === 'function' && pf.isBuilding()) || ahead()) placeAt = now();
    return now() - placeAt < HOLD_MS;
  };
  return true;
}

module.exports = { installPillarPlace, avoidRefused, over };
