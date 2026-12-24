'use strict';
// Câblage du filon vidé sur place (23/12) : la survie passe avant chaque coup de pioche, et le ramassage opportuniste
// de minerais se tait pendant ce temps (91 trajets de minage sur 417 étaient coupés par lui). Vrai texte d'index.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const vm = require('vm');
const src = fs.readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');

/** Le vrai `scopeNow` du ramassage opportuniste, exécuté avec des bouchons. → ce qu'il passe à grabScope */
function scope({ craft = 0, vein = false, still = false } = {}) {
  const at = src.indexOf('const scopeNow = () =>');
  assert.ok(at > 0, 'scopeNow introuvable');
  const text = src.slice(at, src.indexOf('});', at) + 3);
  const box = { out: null, _craftDepth: craft, _stillBusy: still, veinBusy: () => vein, _migrating: false, _oreGrabGoal: null, _stairDepth: 0, bot: { pathfinder: { goal: null } } };
  box.oregrab = { grabScope: (o) => o };
  // Les autres variables du planner : absentes d'ici, donc neutres.
  const sandbox = new Proxy(box, { has: () => true, get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : false) });
  return vm.runInNewContext(`(function (sb) { with (sb) { ${text} return scopeNow(); } })`)(sandbox);
}

test('ramassage opportuniste : muet pendant un filon, comme pendant un craft', () => {
  assert.strictEqual(scope().migrating, false);
  assert.strictEqual(scope({ craft: 1 }).migrating, true);
  assert.strictEqual(scope({ vein: true }).migrating, true);
  assert.strictEqual(scope({ still: true }).migrating, true, 'une fonte debout : pas un pas, pas un coup de pioche');
});

test('le filon connaît qui tient la main (repas, lave, creeper, duel…)', () => {
  assert.match(src, /setVeinHooks\(\{ busy: handBusy, repick: \(\) => rebuildPickHere\('vein', \{ ore: true \}\) \}\)/);   // la pioche en bois ne compte pas (24/12)
  assert.match(src, /const \{[^}]*floodFillVein, setVeinHooks, veinBusy,[^}]*\} = require\('\.\/skills\/branchMine'\)/);
});
