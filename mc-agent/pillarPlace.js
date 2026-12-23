'use strict';
// SE HISSER SUR UN BLOC POSÉ (23/12, arène, poche de carteD2/NethBot3) : le pathfinder pose le bloc dès que les pieds quittent le
// sol (+0,42). Le corps occupe encore la case, le serveur refuse sans un mot, et mineflayer attend 5 s un bloc qui ne viendra
// pas : 6 s par étage, 92 s pour 17, puis autant de chemins recalculés pour rien. Ici, une pose demandée sous le corps en plein
// saut attend que les pieds aient dépassé la case (+1, 3e tick du saut), tête baissée : le geste d'un joueur, celui de pillarUp.
const RISE_TICKS = 30;         // deux sauts : plafond, eau, bête sur la tête → il ne montera pas
const SEEN_MS = 1500;          // une pose acceptée se voit en 100 ms
const SAY_EVERY_MS = 60000;
const HALF = 0.3;
const AHEAD = 6;               // pas du chemin regardés devant soi : la main se prépare
const HOLD_MS = 1500;          // chaque bloc posé fait recalculer le chemin : entre deux étages, la main reste réservée

/** Le corps, pieds en `p`, est-il dans la case `d` ou juste au-dessus d'elle ? */
function over(p, d) {
  return p.x + HALF > d.x && p.x - HALF < d.x + 1 && p.z + HALF > d.z && p.z - HALF < d.z + 1 && p.y > d.y - 0.6 && p.y < d.y + 1.6;
}

/** Remplace `bot.placeBlock`. Trace `pillar_place` : n poses sous les pieds depuis la dernière, `ko` ratées, `ms` en moyenne. */
function installPillarPlace(bot, { onEvent = () => {}, now = Date.now, seenMs = SEEN_MS } = {}) {
  if (!bot || typeof bot.placeBlock !== 'function' || typeof bot._placeBlockWithOptions !== 'function' || bot._mcaPillarPlace) return false;
  bot._mcaPillarPlace = true;
  const place = bot.placeBlock;
  let n = 0, ko = 0, spent = 0, saidAt = -Infinity, pending = null;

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
    const d = ref && ref.position && face && face.y === 1 && !face.x && !face.z ? ref.position.offset(0, 1, 0) : null;
    if (!d || !p || !bot.getControlState('jump') || !over(p, d)) return place.apply(this, arguments);
    const key = `${d.x},${d.y},${d.z}`;
    if (!pending || pending.key !== key) {
      const mine = { key, job: null };
      mine.job = under(ref, face, d).finally(() => { if (pending === mine) pending = null; });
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

module.exports = { installPillarPlace, over };
