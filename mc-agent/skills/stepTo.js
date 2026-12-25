'use strict';
// UN PAS DIRECT, COMME UN JOUEUR (23/12, carteB9 : 2,0 à 2,5 s de « marche » par bloc d'escalier).
// Mesuré sur un serveur à nous : `goal_reached` tombe au moment où le bot commence à CHUTER sur sa marche ; le tour suivant
// demandait `canSeeBlock` en plein saut, ne voyait rien, et laissait pathfinder creuser les trois blocs lui-même. Plus un A*
// et une dizaine de `path_reset` par case. Ici : on attend d'être posé, puis on marche droit sur la case voisine, déjà
// vérifiée, en lâchant la touche assez tôt pour s'arrêter dessus. Au moindre doute on lâche tout et l'appelant reprend
// pathfinder. Jamais une touche enfoncée derrière nous.
const { swallow } = require('../swallow');
const { VOID } = require('./mineDown');
const { WATER, LAVA } = require('./fallCheck');
const vec3 = require('vec3');

const REACH = 0.22;                 // on est « sur la case » à moins de ça de son centre
const STOP_AT = -0.1;               // on lâche la touche quand l'élan amène ici (un tick de plus = +0,2)
const LAND_TICKS = 20;
const TICKS_PER_CELL = 20;          // un joueur met 5 ticks ; au-delà, quelque chose le retient
const HELD_TICKS_PER_CELL = 60;     // bouclier levé on marche au cinquième de son pas (0,86 bloc/s) : 23 ticks, plus les arrêts entre deux archers
const STILL_TICKS = 6;
const WALL_MS = 3000;
const JUMP = 1.5;                   // un saut de position pareil n'est pas un pas : recul, /home, correction du serveur
const YAW_OK = 0.5;                 // rad : la touche ne part que si le bot regarde (à peu près) sa case
const NUDGE = 0.11;                 // une touche tenue un tick déplace de 0,22 : en deçà de la moitié, elle éloignerait
const NUDGE_TICKS = 14;
const HOT = new Set(['magma_block', 'cactus', 'campfire', 'soul_campfire', 'fire', 'soul_fire', 'sweet_berry_bush', 'powder_snow', 'cobweb',
  'ice', 'packed_ice', 'blue_ice', 'frosted_ice', 'slime_block', 'honey_block', 'soul_sand', 'pointed_dripstone']);
const FALLING = new Set(['gravel', 'sand', 'red_sand', 'suspicious_gravel', 'suspicious_sand']);
const THIN = new Set(['torch', 'wall_torch', 'redstone_torch', 'redstone_wall_torch', 'glow_lichen', 'short_grass', 'grass', 'fern']);

/** PUR — où s'arrêtera le bot sur son axe si on lâche la touche ici ? s = position (0 = centre visé), v = vitesse (blocs/tick). */
function coast(s, v, friction = 0.546) {
  for (let i = 0; i < 40 && Math.abs(v) > 0.003; i++) { s += v; v *= friction; }
  return s;
}

const turnTo = (a, b) => { let d = (b - a) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; };
const isWet = (b) => WATER.has(b.name) || LAVA.has(b.name);
const isOpen = (b) => VOID.has(b.name) || THIN.has(b.name);

/**
 * La case (x, y, z) des pieds est-elle sûre pour un pas direct ? null = oui, sinon la raison.
 * `at(x, y, z)` rend le bloc. `down` : de combien le bot y tombera (0 = à plat, 1 = une marche dont le sol part sous la
 * pioche, 2 ou 3 = un trou sans dégât) : c'est le sol d'en bas qui compte, et les parois jusque-là.
 */
function unsafe(at, x, y, z, down = 0) {
  for (const h of [y, y + 1]) {
    const b = at(x, h, z);
    if (!b) return 'unknown';
    if (isWet(b)) return 'liquid';
    if (!isOpen(b)) return 'blocked';
  }
  const top = at(x, y + 2, z);
  if (!top) return 'unknown';
  if (isWet(top)) return 'liquid';
  if (FALLING.has(top.name)) return 'falling';
  for (let h = y - down; h <= y + 1; h++) {
    if (h < y - 1) { const b = at(x, h, z); if (!b) return 'unknown'; if (isWet(b)) return 'liquid'; if (!isOpen(b)) break; }   // plus haut que prévu : tant mieux
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const b = at(x + dx, h, z + dz);
      if (!b) return 'unknown';
      if (isWet(b)) return 'liquid';
    }
  }
  let fy = y - 1 - down;
  while (fy < y - 2 && at(x, fy + 1, z) && at(x, fy + 1, z).boundingBox === 'block') fy++;
  const floor = at(x, fy, z);
  if (!floor) return 'unknown';
  if (isWet(floor)) return 'liquid';
  if (floor.boundingBox !== 'block' || (floor.shapes && !floor.shapes.some((s) => s[4] >= 0.99))) return 'no_floor';
  if (HOT.has(floor.name)) return 'floor';
  if (FALLING.has(floor.name)) { const u = at(x, fy - 1, z); if (!u || u.boundingBox !== 'block') return 'no_floor'; }
  return null;
}

/**
 * Les jambes d'un skill : une par appel, `end()` dans un `finally`.
 *  land()                 : attend d'être posé (un tour de boucle lu en l'air ne voit pas ses blocs).
 *  fell()                 : le bloc sous ses pieds vient de partir, le prochain `land` attend la chute.
 *  center()               : au milieu de sa case, d'un pas de côté sans tourner la tête (le trou sous lui fait un bloc). true = fait.
 *  start(cell, {down})    : part vers une case du même niveau, dans l'axe, déjà ouverte. Ne bloque pas. false = refusé.
 *  arrive()               : attend la fin du pas (et du muret qui l'a coupé). true = sur la case.
 *  stop(why), end()       : lâche la touche ; end() rend le bilan { n, ok, fail }.
 * `mine` : le nom sous lequel l'appelant tient lui-même la marche (`_mcaMoveHeld`) : son propre verrou ne l'arrête pas.
 * Faux bot sans physique : tout est refusé, l'appelant garde pathfinder.
 */
function createStepper(bot, { token = null, busy = null, mine = null } = {}) {
  const able = !!(bot && typeof bot.on === 'function' && typeof bot.removeListener === 'function' && typeof bot.setControlState === 'function'
    && typeof bot.getControlState === 'function' && bot.entity && bot.entity.velocity && typeof bot.entity.onGround === 'boolean');
  const stats = { n: 0, ok: 0, fail: {} };
  const at = (x, y, z) => { try { return bot.blockAt(vec3(x, y, z)); } catch (e) { return null; } };
  let job = null;
  let ours = false;                  // la touche est enfoncée par nous
  let seen = able ? bot.entity.yaw || 0 : 0;   // cap que le serveur a vu : mineflayer tourne la tête à 3 rad/s
  let landing = null;
  let last = false;                  // issue du dernier pas : il peut finir avant qu'on l'attende
  let due = false;                   // arrivé au-dessus d'un sol parti : la chute vient, `land` l'attend
  let nudge = null;                  // pas de côté en cours : { cx, cz, y, n, held, done }

  const press = (on) => { if (on === ours) return; ours = on; bot.setControlState('forward', on); };
  /** La tête est tenue vers un archer (shieldSteer.js) : un regard demandé n'est plus qu'un cap, et la touche « avancer » le suit. */
  const headHeld = () => typeof bot._mcaSteered === 'function' && !!bot._mcaSteered();
  const busyWhy = () => {
    try { const b = typeof busy === 'function' ? busy() : null; if (b) return String(b); } catch (e) { swallow('step:busy', e); }
    try { const h = typeof bot._mcaMoveHeld === 'function' ? bot._mcaMoveHeld() : null; if (h && h !== mine) return String(h); } catch (e) { swallow('step:held', e); }
    return null;
  };
  const finish = (ok, why) => {
    const j = job; if (!j) return;
    job = null;
    press(false);
    if (ok) stats.ok++; else stats.fail[why] = (stats.fail[why] || 0) + 1;
    clearTimeout(j.timer);
    last = ok;
    due = ok && j.down > 0;
    for (const f of j.waiters) f(ok);
  };

  function stopWhy(j, e) {
    const p = e.position;
    if (token && token.cancelled) return 'cancelled';
    const b = busyWhy(); if (b) return b;
    if (bot.pathfinder && bot.pathfinder.goal) return 'goal';          // un autre système conduit
    if (Math.hypot(p.x - j.px, p.y - j.py, p.z - j.pz) > JUMP) return 'moved';
    if (e.isInWater || e.isInLava) return 'liquid';
    if (['back', 'left', 'right', 'jump'].some((k) => bot.getControlState(k))) return 'keys';
    if (ours && !bot.getControlState('forward')) { ours = false; return 'released'; }   // un autre a tout relâché : on ne rappuie pas
    if (j.ticks > (j.held ? HELD_TICKS_PER_CELL : TICKS_PER_CELL) * j.cells + 10) return 'slow';
    return null;
  }

  /** Relâche ce que `center` tient et rend la main. */
  const settled = (ok) => { const k = nudge; if (!k) return; nudge = null; for (const c of k.held) bot.setControlState(c, false); k.done(ok); };
  const sidestep = (e) => {
    const k = nudge, p = e.position, v = e.velocity, sin = Math.sin(e.yaw), cos = Math.cos(e.yaw);
    if ((token && token.cancelled) || busyWhy() || (bot.pathfinder && bot.pathfinder.goal) || e.isInWater || ++k.n > NUDGE_TICKS
      || Math.abs(p.y - k.y) > 0.5 || Math.max(Math.abs(p.x - k.cx), Math.abs(p.z - k.cz)) > 0.6) { settled(false); return; }
    const rx = k.cx - coast(p.x, v.x), rz = k.cz - coast(p.z, v.z);       // ce qui manque une fois l'élan retombé
    const f = -(rx * sin + rz * cos), r = rx * cos - rz * sin;            // devant lui, à sa droite
    if (Math.abs(f) <= NUDGE && Math.abs(r) <= NUDGE) { settled(true); return; }
    for (const [c, on] of [['forward', f > NUDGE], ['back', f < -NUDGE], ['right', r > NUDGE], ['left', r < -NUDGE]]) {
      if (on === k.held.has(c)) continue;
      if (on) k.held.add(c); else k.held.delete(c);
      bot.setControlState(c, on);
    }
  };

  const tick = () => {
    const e = bot.entity;
    if (!e || !e.position) return;
    if (nudge) sidestep(e);
    const held = headHeld();
    seen = held ? e.yaw : seen + Math.max(-0.15, Math.min(0.15, turnTo(seen, e.yaw)));
    if (landing) landing(e);
    const j = job; if (!j) return;
    if (held) j.held = true;
    const p = e.position;
    const why = stopWhy(j, e);
    if (why) { finish(false, why); return; }
    const rx = p.x - j.cx, rz = p.z - j.cz;
    const s = rx * j.dx + rz * j.dz;
    const side = Math.abs(rx * j.dz) + Math.abs(rz * j.dx);
    const v = e.velocity.x * j.dx + e.velocity.z * j.dz;
    if (Math.abs(s) <= REACH && Math.abs(coast(s, v)) <= REACH && side <= (j.down ? 0.2 : 0.3)) { finish(true); return; }
    if (p.y < j.y - 0.05 && s < -0.5) { finish(false, 'fell'); return; }           // le sol a cédé avant la case
    const bad = p.y >= j.y - 0.05 ? unsafe(at, j.x, j.y, j.z, j.down) : null;    // relu à chaque tick : le terrain change
    if (bad) { finish(false, bad); return; }
    if (ours && !held) {                                  // tête tenue, il peut être arrêté exprès (deux archers écartés)
      if (Math.hypot(p.x - j.px, p.z - j.pz) < 0.02) { if (++j.still >= STILL_TICKS) { finish(false, 'still'); return; } } else j.still = 0;
    }
    j.px = p.x; j.py = p.y; j.pz = p.z;
    j.ticks++;
    const yaw = Math.atan2(-(j.cx - p.x), -(j.cz - p.z));
    if (held) {
      // siteD15/NethBot3 (24/12) : il attendait que sa tête regarde la case, et elle restait sur l'archer. 33 s sur place. Le cap est redemandé
      // à chaque tick (un minage le change), jamais celui du regard : ce serait marcher vers l'archer.
      Promise.resolve(bot.look(s < -0.3 ? yaw : Math.atan2(-j.dx, -j.dz), 0)).catch((er) => swallow('step:look', er));
      press(coast(s, v) < STOP_AT);
      return;
    }
    if (Math.abs(turnTo(e.yaw, yaw)) > 0.2 && !bot.targetDigBlock && s < -0.3) Promise.resolve(bot.look(yaw, e.pitch || 0)).catch((er) => swallow('step:look', er));
    // Il creuse sa marche en avançant dessus : le regard la suit, comme celui d'un joueur.
    if (bot.targetDigBlock && j.down) {
      const q = bot.targetDigBlock.position;
      const dh = Math.hypot(q.x + 0.5 - p.x, q.z + 0.5 - p.z);
      const pitch = Math.max(-1.35, Math.atan2(q.y + 0.5 - (p.y + (e.eyeHeight || 1.62)), dh));
      if (Math.abs(pitch - (e.pitch || 0)) > 0.12) Promise.resolve(bot.look(e.yaw, pitch)).catch((er) => swallow('step:look', er));
    }
    press(coast(s, v) < STOP_AT && Math.abs(turnTo(seen, yaw)) <= YAW_OK);
  };
  const onForced = () => { if (job) finish(false, 'forced'); };
  if (able) { bot.on('physicsTick', tick); bot.on('forcedMove', onForced); }

  return {
    stats, able,
    get cell() { return job ? job.cell : null; },
    async land() {
      const e = bot.entity;
      if (!e || e.isInWater) return;
      const y0 = e.position.y;
      const under = due ? at(Math.floor(e.position.x), Math.floor(y0 - 0.01), Math.floor(e.position.z)) : null;
      const drop = !!(under && isOpen(under));
      due = false;
      if (e.onGround !== false && !drop) return;
      if (!able) { const t0 = Date.now(); while (bot.entity.onGround === false && !bot.entity.isInWater && Date.now() - t0 < 1000) await new Promise((r) => setTimeout(r, 25)); return; }
      let n = 0;
      await new Promise((r) => {
        const t = setTimeout(r, 1500);
        landing = (x) => { if ((x.onGround && (!drop || x.position.y < y0 - 0.5)) || x.isInWater || ++n >= LAND_TICKS) { landing = null; clearTimeout(t); r(); } };
      });
      landing = null;
    },
    start(cell, { down = 0 } = {}) {
      if (!able || job) return false;
      const e = bot.entity, p = e.position;
      if (last && Math.floor(p.x) === cell.x && Math.floor(p.z) === cell.z) return false;   // déjà dessus : arrive() redit oui
      last = false;                                          // un refus n'hérite pas du oui d'avant
      if (e.onGround !== true || e.isInWater || (token && token.cancelled) || busyWhy() || (bot.pathfinder && bot.pathfinder.goal)) return false;
      const fx = Math.floor(p.x), fy = Math.floor(p.y + 0.01), fz = Math.floor(p.z);
      const ddx = cell.x - fx, ddz = cell.z - fz, cells = Math.abs(ddx) + Math.abs(ddz);
      if (cell.y !== fy || !cells || cells > 4 || (ddx && ddz)) return false;
      const dx = Math.sign(ddx), dz = Math.sign(ddz);
      if (Math.abs((p.x - fx - 0.5) * dz) + Math.abs((p.z - fz - 0.5) * dx) > 0.35) return false;
      for (let i = 1; i <= cells; i++) if (unsafe(at, fx + dx * i, fy, fz + dz * i, i === cells ? down : 0)) return false;
      stats.n++;
      job = { cell, x: cell.x, y: fy, z: cell.z, cx: cell.x + 0.5, cz: cell.z + 0.5, dx, dz, cells, down, px: p.x, py: p.y, pz: p.z, still: 0, ticks: 0, held: false, waiters: [],
        timer: setTimeout(() => finish(false, 'timeout'), WALL_MS + 1000 * cells) };
      return true;
    },
    async arrive() {
      const j = job;
      const ok = j ? await new Promise((r) => j.waiters.push(r)) : last;
      // Un muret se pose (takeCover.js) : l'appelant repartirait aussitôt avec pathfinder, et poser en marchant échoue.
      if (!ok && bot && bot._mcaCoverInFlight) { try { await bot._mcaCoverInFlight; } catch (e) { swallow('step:cover', e); } }
      return ok;
    },
    fell() { due = true; },
    center() {
      const e = bot.entity, p = e.position;
      if (!able || job || nudge || e.onGround !== true || ['forward', 'back', 'left', 'right', 'jump'].some((k) => bot.getControlState(k))) return Promise.resolve(false);
      return new Promise((done) => { nudge = { cx: Math.floor(p.x) + 0.5, cz: Math.floor(p.z) + 0.5, y: p.y, n: 0, held: new Set(), done }; });
    },
    stop(why = 'stopped') { finish(false, why); },
    end() { finish(false, 'end'); settled(false); landing = null; if (able) { bot.removeListener('physicsTick', tick); bot.removeListener('forcedMove', onForced); } return stats; },
  };
}

module.exports = { createStepper, coast, unsafe, FALLING, HOT, isOpen };
