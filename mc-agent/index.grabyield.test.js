'use strict';
// LE RAMASSAGE EN PASSANT NE CASSE PLUS LE FOUR (24/12, site7/NethBot1 5,70 et 6,38) : parti pour un charbon à quelques pas, il continuait sa marche
// pendant qu'on posait et qu'on chargeait le four ; son chemin passait par là, le four était cassé, la fonte perdue. Sept fontes et onze fours au moins.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSrc = (n) => { const m = SRC.match(new RegExp(`^(?:async )?function ${n}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, n + ' introuvable'); return m[0]; };

/** Un ramassage en cours : `goal` = à qui est la marche ('sien', 'autre', null), `dig` = ms avant la fin de son coup de pioche. */
function scene({ goal = 'sien', dig = 0, busy = true, deaf = false } = {}) {
  const own = {}, other = {};
  const sb = {
    Date: { now: () => sb.t }, t: 1e12, stops: 0, _oreGrabBusy: busy, _oreGrabGoal: own, taskToken: { cancelled: false }, _craftDepth: 0, _fillCapBusy: false, _tpWarmupAt: 0,
    bot: { targetDigBlock: dig ? {} : null, pathfinder: { goal: goal === 'sien' ? own : goal === 'autre' ? other : null } },
    sleep: async (ms) => { sb.t += ms; if (dig && sb.t - 1e12 >= dig) { sb.bot.targetDigBlock = null; if (goal !== 'sien') sb._oreGrabBusy = false; } if (sb.stops && !deaf) sb._oreGrabBusy = false; },
    stopMotion: () => { sb.stops++; sb.bot.pathfinder.goal = null; }, craftHands: (fn) => fn(),
  };
  vm.createContext(sb);
  vm.runInContext(['grabYield', 'furnaceHands'].map(fnSrc).join('\n') + '\nthis.grabYield = grabYield; this.furnaceHands = furnaceHands;', sb);
  sb.spent = () => sb.t - 1e12;
  return sb;
}

test('il marchait vers son minerai : coupé tout de suite, et on ne pose qu une fois qu il a rendu la main', async () => {
  const s = scene();
  await s.grabYield();
  assert.deepStrictEqual([s.stops, s._oreGrabBusy], [1, false]);
  assert.ok(s.spent() <= 100, s.spent() + ' ms');
});

test('son coup de pioche finit, puis sa marche s arrête ; un but qui n est pas le sien reste', async () => {
  const s = scene({ dig: 400 });
  await s.grabYield();
  assert.deepStrictEqual([s.stops, s._oreGrabBusy, s.spent() >= 400 && s.spent() <= 600], [1, false, true]);
  const o = scene({ goal: 'autre', dig: 300 });
  await o.grabYield();
  assert.deepStrictEqual([o.stops, o._oreGrabBusy], [0, false]);
});

test('rien en cours : aucune attente ; il ne répond pas : une seconde et demie, pas plus', async () => {
  const s = scene({ busy: false });
  await s.grabYield();
  assert.deepStrictEqual([s.stops, s.spent()], [0, 0]);
  const d = scene({ deaf: true });
  await d.grabYield();
  assert.ok(d.spent() >= 1400 && d.spent() <= 1600, d.spent() + ' ms');
});

test('tout geste au four commence par là, et la fonte aussi', async () => {
  const s = scene();
  let seen = null;
  await s.furnaceHands(async () => { seen = [s._oreGrabBusy, s._craftDepth]; });
  assert.deepStrictEqual(seen, [false, 1]);
  const smelt = fnSrc('_smeltWithFurnaceInner');
  assert.ok(smelt.indexOf('await grabYield()') > 0 && smelt.indexOf('await grabYield()') < smelt.indexOf('bot.findBlock'), 'avant de chercher ou de poser un four');
});
