'use strict';
// Tunnel 1×2 vers une CIBLE ARBITRAIRE (x,y,z) — l'approche finale des minerais ENFOUIS.
// Pourquoi : pathfinder ne sait PAS descendre 60 blocs dans la roche pleine (A* explose →
// chemins partiels qui plafonnent en surface — vécu live : 3 bots à y=62 au-dessus de leurs
// claims à y≈0, zéro progrès en 25 min). On creuse donc À LA MAIN, pas à pas, comme
// descendDiagonal (digs manuels + avance pathfinder d'1 bloc), mais ORIENTÉ vers la cible :
//  - tant que la cible est ≥2 blocs plus bas → marche d'escalier descendante (devant-bas + devant) ;
//  - sinon → corridor horizontal (devant + devant-haut) vers l'axe dominant ;
//  - cible au-dessus (>2) → {ok:false, reason:'target_above'} (remonter = pathfinder, pas nous),
//    sauf `opts.climb` (23/12) : escalier montant, une marche à la fois (celui de digOut), vers elle puis en tournant sous elle.
// Anti-lave : mêmes 5 sondages que descendDiagonal avant CHAQUE pas ; lave → abandon propre
// (le caller relâche la claim, un autre bot — ou un autre angle — retentera).
const { bestToolFor } = require('../tools');
const { cheapestPickFor } = require('../gear');
const { assessDrop, safeToDrop, isSpike } = require('./fallCheck');     // saut « joueur réel » vs pont
const { digPersist, toolFor, hasPick } = require('./digRetry');
const { createStepper } = require('./stepTo');                 // le pas direct, pathfinder en repli
const { swallow } = require('../swallow');
const { DANGER, VOID } = require('./mineDown');                // mêmes ensembles → 1 source de vérité
const { stairStep, DIRS } = require('./digOut');

let goals;
try { goals = require('mineflayer-pathfinder').goals; } catch (e) { goals = null; }
// Vrai Vec3 pour bot.blockAt (leçon dcd874d / piège #41 : un POJO nu throw .floored en prod —
// c'était LE crash silencieux de la v1 : tunnel_result reason:'error' à chaque approche).
let vec3; try { vec3 = require('vec3'); } catch (e) { vec3 = null; }
function _at(q) { return vec3 ? vec3(q.x, q.y, q.z) : q; }

function isLava(name) { return name === 'lava' || name === 'flowing_lava'; }

// Pont anti-chute : pose un bloc de remblai à `where` contre une face solide. true si posé.
const _BRIDGE = ['cobblestone', 'cobbled_deepslate', 'dirt'];
async function _bridge(bot, where) {
  const items = (bot.inventory && bot.inventory.items()) || [];
  const mat = items.find((i) => _BRIDGE.includes(i.name));
  if (!mat || typeof bot.placeBlock !== 'function') return false;
  for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
    const ref = bot.blockAt(_at({ x: where.x - dx, y: where.y - dy, z: where.z - dz }));
    if (!ref || ref.boundingBox !== 'block') continue;
    try {
      await bot.equip(mat, 'hand');
      await bot.placeBlock(ref, { x: dx, y: dy, z: dz });
      return true;
    } catch (e) { /* autre face */ }
  }
  return false;
}

function buildGoal(x, y, z) {
  // GoalBlock (exact) et pas GoalNear(1) : range 1 permettait de rester AU-DESSUS de la
  // marche creusée (vécu live : yo-yo 57↔62, jamais de descente nette).
  if (goals && goals.GoalBlock) return new goals.GoalBlock(x, y, z);
  if (goals && goals.GoalNear) return new goals.GoalNear(x, y, z, 1);
  return { x, y, z };
}

/** Marche montante (opts.climb) : celle qui rapproche le plus à plat. Revenir sur ses pas n'a plus de sol : l'escalier tourne de lui-même. */
function climbStep(bot, pos, dxT, dzT) {
  const read = (x, y, z) => bot.blockAt(_at({ x, y, z }));
  let best = null;
  for (const d of DIRS) {
    const cost = (dxT - d.dx) ** 2 + (dzT - d.dz) ** 2;
    if (best && best.cost <= cost) continue;
    const s = stairStep(read, pos, d);
    if (s.act === 'step') best = { cost, dig: s.dig, to: s.to };
  }
  return best;
}

/**
 * tunnelTo(bot, target, opts, token) → {ok:true[, cancelled]} | {ok:false, reachedDist, reason}, plus `legs` (bilan des pas directs).
 * S'arrête à ≤3 blocs de la cible (le collect — portée dig ~6 — prend le relais).
 * opts.climb : marches montantes permises (0 par défaut).
 * opts.mine : l'appelant tient la marche sous ce nom (coquille, index.js) : pas directs seulement, pathfinder reste muet.
 * reasons : lava_ahead | water_ahead | deep_dark | dig_failed (err) | target_above | max_steps | no_pos
 */
async function tunnelTo(bot, target, opts = {}, token = null) {
  const legs = createStepper(bot, { token, busy: opts.handBusy, mine: opts.mine });
  let r;
  try { r = await _tunnel(bot, target, opts, token, legs); } finally { legs.end(); }
  return Object.assign(r, legs.stats.n ? { legs: legs.stats } : null);
}

async function _tunnel(bot, target, opts, token, legs) {
  const maxSteps = opts.maxSteps || 320;
  let lastDir = null;   // hystérésis de cap : on garde l'axe tant qu'il reste utile (anti-spirale)
  let climbs = 0;
  let axisSwaps = 0;    // lave devant → on tente UNE fois l'axe perpendiculaire avant d'abandonner
  const dist = () => {
    const p = bot.entity && bot.entity.position;
    if (!p) return Infinity;
    return Math.sqrt((p.x - target.x) ** 2 + (p.y - target.y) ** 2 + (p.z - target.z) ** 2);
  };

  const dark = (q) => { try { return typeof bot._mcaDarkAvoid === 'function' && !!bot._mcaDarkAvoid(q, 'tunnel'); } catch (e) { return false; } };

  for (let steps = 0; steps < maxSteps; steps++) {
    if (token && token.cancelled) return { ok: true, cancelled: true };
    await legs.land();                                         // lu en l'air, aucun bloc n'est « en vue » (cf. descendDiagonal)
    const p = bot.entity && bot.entity.position;
    if (!p) return { ok: false, reachedDist: Infinity, reason: 'no_pos' };
    if (dist() <= 3) return { ok: true };

    const fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z);
    const dxT = Math.floor(target.x) - fx;
    const dyT = Math.floor(target.y) - fy;
    const dzT = Math.floor(target.z) - fz;
    const up = dyT > 2 && climbs < (opts.climb || 0) ? climbStep(bot, { x: fx, y: fy, z: fz }, dxT, dzT) : null;
    if (up) climbs++;
    else if (dyT > 2 && Math.abs(dxT) <= 2 && Math.abs(dzT) <= 2) {
      return { ok: false, reachedDist: dist(), reason: 'target_above' };
    }

    // Direction cardinale = axe horizontal DOMINANT vers la cible. Si la cible est pile en
    // dessous (pas d'écart horizontal), on garde un cap stable dérivé du pas (jamais creuser
    // droit sous ses pieds — leçon mineDown : le bot off-center ne tombe pas).
    let dir;
    // Hystérésis : si le cap précédent réduit ENCORE la distance sur son axe, on le garde —
    // recalculer l'axe dominant à chaque pas faisait zigzaguer l'escalier (spirale → le bot
    // remontait ses propres marches). On ne tourne que quand l'axe est épuisé.
    if (lastDir && ((lastDir.dx && Math.sign(dxT) === lastDir.dx) || (lastDir.dz && Math.sign(dzT) === lastDir.dz))) {
      dir = lastDir;
    } else if (Math.abs(dxT) >= Math.abs(dzT) && dxT !== 0) dir = { dx: Math.sign(dxT), dz: 0 };
    else if (dzT !== 0) dir = { dx: 0, dz: Math.sign(dzT) };
    else dir = lastDir || { dx: 1, dz: 0 };                   // pile en dessous → cap stable
    lastDir = dir;

    if (opts.behind && opts.behind.due(dir)) {                 // poursuivi : il bouche derrière lui et continue (index.js, closeBehind)
      await opts.behind.close(dir);
      if (token && token.cancelled) return { ok: true, cancelled: true };
    }

    const descending = dyT < -1;

    // Sondages anti-lave (pattern descendDiagonal) : devant, devant-bas, devant-haut,
    // devant×2, devant-bas×2.
    const ahead = { x: fx + dir.dx, y: fy, z: fz + dir.dz };
    const aheadLow = { x: ahead.x, y: fy - 1, z: ahead.z };
    const aheadHigh = { x: ahead.x, y: fy + 1, z: ahead.z };
    const ahead2 = { x: fx + 2 * dir.dx, y: fy, z: fz + 2 * dir.dz };
    const ahead2Low = { x: ahead2.x, y: fy - 1, z: ahead2.z };
    // LIQUIDES : lave = mortelle, eau = inonde le tunnel (le réflexe oxygène fait yo-yoter le
    // bot). Dans les deux cas : on tente UNE fois l'axe perpendiculaire (les poches/aquifères
    // ne barrent souvent qu'un côté — vécu live : 10/10 aborts par "lava" qui étaient de
    // l'EAU d'aquifère), sinon abandon avec la VRAIE raison.
    const probes = up ? [] : [ahead, aheadLow, aheadHigh, ahead2, ahead2Low].map((q) => bot.blockAt(_at(q)));   // stairStep a déjà sondé
    // La tête d'abord : le bloc du bas est caché derrière elle, et la troisième case d'une marche revenait à pathfinder.
    const digTargets = up ? up.dig : descending ? [aheadHigh, ahead, aheadLow] : [aheadHigh, ahead];
    const stepCell = up ? up.to : descending ? aheadLow : ahead;
    // Crieur ou warden à côté (24/12, deepDark.js) : pas de tunnel là-dedans. Déjà dedans, il continue : c'est peut-être pour en sortir.
    if (dark(stepCell) && !dark({ x: fx, y: fy, z: fz })) return { ok: false, reachedDist: dist(), reason: 'deep_dark' };
    const digBlocks = digTargets.map((q) => bot.blockAt(_at(q)));
    const liquid = probes.find((b) => b && isLava(b.name))
      || digBlocks.find((b) => b && DANGER.has(b.name));
    if (liquid) {
      if (axisSwaps < 1) {
        axisSwaps++;
        lastDir = dir.dx ? { dx: 0, dz: Math.sign(dzT) || 1 } : { dx: Math.sign(dxT) || 1, dz: 0 };
        continue;
      }
      return { ok: false, reachedDist: dist(), reason: isLava(liquid.name) ? 'lava_ahead' : 'water_ahead' };
    }

    // ANTI-CHUTE « joueur réel » (affinage Massii 07/06) : vide ≥2 sous la case du pas →
    // chute SURVIVABLE (≤ ½ PV / eau en bas) sans dépasser la cible → on SAUTE (raccourci).
    // Sinon PONT ; pose impossible → on tourne comme pour un liquide.
    let down = descending ? 1 : 0;                             // de combien ce pas fait descendre
    {
      const u1 = bot.blockAt(_at({ x: stepCell.x, y: stepCell.y - 1, z: stepCell.z }));
      const u2 = bot.blockAt(_at({ x: stepCell.x, y: stepCell.y - 2, z: stepCell.z }));
      const tip = descending && isSpike(u1);                   // une stalagmite juste sous la marche : sa case est prise, rien à y poser
      if (tip || (u1 && VOID.has(u1.name) && u2 && (VOID.has(u2.name) || isSpike(u2)))) {
        const a = assessDrop(bot, { x: stepCell.x, y: stepCell.y - 1, z: stepCell.z },
          { blockAt: (q) => bot.blockAt(_at(q)) });
        const noOvershoot = (stepCell.y - 1 - a.depth) >= Math.floor(target.y) - 4;
        if (!(safeToDrop(a, bot.health) && noOvershoot)) {
          const bridged = !tip && await _bridge(bot, { x: stepCell.x, y: stepCell.y - 1, z: stepCell.z });
          if (!bridged) {
            if (axisSwaps < 1) {
              axisSwaps++;
              lastDir = dir.dx ? { dx: 0, dz: Math.sign(dzT) || 1 } : { dx: Math.sign(dxT) || 1, dz: 0 };
              continue;
            }
            return { ok: false, reachedDist: dist(), reason: 'drop_ahead' };
          }
        } else down += a.depth;
        // sinon : chute acceptée — le pas se fait, on retombe plus près de la cible
      } else if (u1 && VOID.has(u1.name)) down++;
    }

    // SANS PIOCHE : jamais de roche à la main (vécu V3Res4) → bail, l'appelant récupère.
    if (!((bot.inventory && bot.inventory.items()) || []).some((i) => i.name && i.name.endsWith('_pickaxe'))) {
      return { ok: false, reachedDist: dist(), reason: 'no_pickaxe' };
    }
    // Cibles à miner : descente = marche (devant-bas + devant) ; horizontal = corridor
    // (devant + devant-haut). La cible du déplacement = la case des PIEDS après le pas.
    for (const t of digBlocks) {
      if (!t) continue;                                       // unloaded → skip
      if (VOID.has(t.name)) continue;                         // déjà air → rien à faire
      // Reachability « vrai joueur » : bloc ni visible ni à portée → on passe (re-tenté au pas suivant).
      if (typeof bot.canSeeBlock === 'function' && !bot.canSeeBlock(t)) continue;
      if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(t)) continue;
      // Pioche : diamant s'il y en a, fer dans l'ardoise au-delà de 60 coups, sinon pierre (gear.js) ;
      // equip avec CACHE (on ne ré-équipe pas l'outil déjà en main : ~50-100 ms/bloc économisés).
      const pickName = cheapestPickFor((bot.inventory && bot.inventory.items()) || [], t.name);
      let tool = null;
      if (pickName) tool = ((bot.inventory && bot.inventory.items()) || []).find((i) => i.name === pickName);
      if (!tool) tool = bestToolFor(bot, t);
      if (tool && !(bot.heldItem && bot.heldItem.name === tool.name)) {
        try { await bot.equip(tool, 'hand'); } catch (e) {}
      }
      if (descending && t === digBlocks[2]) legs.start(ahead, { down });   // il s'avance pendant qu'il creuse sa marche
      if (opts.handBusy) {                                    // un repas ou un duel coupe le creusage : on reprend le même bloc
        const d = await digPersist(bot, t, { token, busy: opts.handBusy, prepare: async (b) => {
            if (!hasPick(bot)) return false;
            const again = toolFor(bot, b);                    // celle d'avant a pu casser en plein coup
            if (again && !(bot.heldItem && bot.heldItem.name === again.name)) { try { await bot.equip(again, 'hand'); } catch (e) { swallow('tunnel:equip', e); } }
            return true;
          },
          reread: () => { const b = bot.blockAt(_at(t.position)); return !b || VOID.has(b.name) ? { done: true } : isLava(b.name) || DANGER.has(b.name) ? { stop: {} } : { block: b }; } });
        if (d.cancelled) return { ok: true, cancelled: true };
        if (d.noTool) return { ok: false, reachedDist: dist(), reason: 'no_pickaxe' };
        if (!d.ok) return { ok: false, reachedDist: dist(), reason: 'dig_failed', err: d.err };
        continue;
      }
      try { await bot.dig(t); } catch (e) { return { ok: false, reachedDist: dist(), reason: 'dig_failed', err: String((e && e.message) || e).slice(0, 80) }; }
    }

    // AVANCE d'un pas, droit sur la case ouverte ; pathfinder seulement si ce pas n'aboutit pas.
    if (token && token.cancelled) return { ok: true, cancelled: true };
    if (!up) {                                                 // une marche montante se saute : pathfinder s'en charge
      if (!legs.cell) legs.start(ahead, { down });
      if (await legs.arrive()) continue;
    }
    if (opts.mine) {                                           // pathfinder est sous notre verrou : on se recale et on réessaie
      if (!(await legs.center())) await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    if (bot.pathfinder && bot.pathfinder.goto) {
      try { await bot.pathfinder.goto(buildGoal(stepCell.x, stepCell.y, stepCell.z)); }
      catch (e) { /* pas raté ponctuel — on retentera au prochain tour */ }
    }
  }

  return { ok: false, reachedDist: dist(), reason: 'max_steps' };
}

module.exports = { tunnelTo };
