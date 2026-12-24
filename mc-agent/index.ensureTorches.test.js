'use strict';
// BUG (veille autonome 21/10) : session NethBot3 crashée par OOM après 24 min de branch-mine, avec
// des centaines de `craft_fail_ctx {name:"torch", reason:"no_coal"}` au même rythme que
// `branchSurvivalTick` (tous les 4 paliers). Cause : `ensureTorches()` ne vérifie qu'« au moins 1
// charbon » avant d'appeler `craftSmart({name:'torch', count:8})` — avec 1 à 7 charbons en poche
// (le cas courant en branch-mine, le charbon n'arrive pas par lot de 8), le craft ÉCHOUE TOUJOURS
// (la recette veut 1 charbon PAR torche) et se refait à la prochaine survivalTick, indéfiniment,
// jusqu'à ce que le charbon atteigne 8. Fix : demander `min(8, charbon dispo)`, comme le fait déjà
// le but planner équivalent (index.js:2879, `Math.min(goal.args.count || 2, coalHave)`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { coalForIron } = require('./furnaceJob');

const SRC = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(re, label) {
  const m = SRC.match(re);
  assert.ok(m, `${label} introuvable dans index.js (déplacé, renommé, ou déclaré hors niveau module ?)`);
  return m[0];
}
const fnSrc = (name) => grab(new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}$`, 'm'), `function ${name}`);
const run = (sb, code) => vm.runInContext("'use strict';\n" + code, sb);

function itemsFor(coal, stick, torch) {
  const out = [];
  if (coal > 0) out.push({ name: 'coal', count: coal });
  if (stick > 0) out.push({ name: 'stick', count: stick });
  if (torch > 0) out.push({ name: 'torch', count: torch });
  return out;
}

const TORCH_DARK_Y = Number((SRC.match(/^const TORCH_DARK_Y = (\d+)/m) || [])[1]);
/** iron : les fers qu'il a encore à fondre (index.ironToCookNow) ; y : sa hauteur. */
function sandbox({ coal, stick = 4, torch = 0, iron = 0, y = 16 }) {
  const sb = {
    craftCalls: [], events: [], coalForIron, TORCH_DARK_Y, ironToCookNow: () => iron,
    emit(e) { sb.events.push(e); },
    gather: async () => ({ ok: false }),
    craftSmart: async (args) => { sb.craftCalls.push(args); return { ok: true }; },
    bot: {
      registry: { blocksByName: {} }, entity: { position: { y } },
      findBlock: () => null,
      inventory: { items: () => itemsFor(coal, stick, torch) },
    },
    taskToken: null,
  };
  vm.createContext(sb);
  run(sb, fnSrc('ensureTorches'));
  return sb;
}

test('ensureTorches : avec moins de 8 charbons, demande un lot borné au charbon dispo (jamais un craft voué à échouer)', async () => {
  const sb = sandbox({ coal: 3 });
  await run(sb, 'ensureTorches()');
  assert.strictEqual(sb.craftCalls.length, 1, 'un seul appel craftSmart attendu');
  assert.strictEqual(sb.craftCalls[0].name, 'torch');
  assert.ok(sb.craftCalls[0].count <= 3, `count (${sb.craftCalls[0].count}) ne doit pas dépasser le charbon dispo (3)`);
});

test('ensureTorches : avec >= 8 charbons, demande toujours un lot de 8 (comportement historique préservé)', async () => {
  const sb = sandbox({ coal: 12 });
  await run(sb, 'ensureTorches()');
  assert.strictEqual(sb.craftCalls.length, 1);
  assert.strictEqual(sb.craftCalls[0].count, 8);
});

// 24/12, 65 parties : 14 donneurs partis chercher de quoi brûler ; deux avaient encore 5 et 4 charbons une minute plus tôt.
test('le charbon du fer n est pas pour les torches : complet, un plastron à cuire pour un coéquipier (carteC15/NethBot1, carteB20/NethBot1)', async () => {
  const c15 = sandbox({ coal: 5, stick: 7, iron: 8 });
  await run(c15, 'ensureTorches()');
  assert.deepStrictEqual(c15.craftCalls.map((c) => c.count), [4], 'un charbon reste : huit fers');
  assert.deepStrictEqual(c15.events.map((e) => [e.item, e.n, e.kept]), [['torch', 4, 1]]);
  const two = sandbox({ coal: 2, stick: 3, torch: 5, iron: 16 });
  await run(two, 'ensureTorches()');
  assert.strictEqual(two.craftCalls.length, 0, 'deux charbons, seize fers : il a encore cinq torches');
});

test('plus une torche et un seul charbon : au fond il s éclaire, dehors il garde de quoi fondre', async () => {
  const made = async (o, opts) => { const sb = sandbox({ coal: 1, stick: 2, iron: 8, ...o }); await run(sb, `ensureTorches(${opts || ''})`); return sb.craftCalls.map((c) => c.count); };
  assert.deepStrictEqual(await made({ y: 12 }), [1]);
  assert.deepStrictEqual(await made({ y: 80 }), []);
  assert.deepStrictEqual(await made({ y: 80 }, '{ charcoal: true }'), [1], 'il va descendre');
  assert.deepStrictEqual(await made({ y: 80, iron: 0 }), [1], 'plus rien à fondre');
});

test('ensureTorches : déjà 8 torches en poche → ne tente rien', async () => {
  const sb = sandbox({ coal: 12, torch: 8 });
  await run(sb, 'ensureTorches()');
  assert.strictEqual(sb.craftCalls.length, 0);
});

// ═══ LE DÉTOUR POUR LE CHARBON (23/12) ═══ 8 parties : 19,5 min à courir après un charbon à 24 blocs, le plus souvent derrière la
// roche (30 s par échec, 79 s pour carteC12/NethBot1 4.8), alors que 191 charbons ont été pris en passant pour 71 torches posées.
function coalWorld(o = {}) {
  const coal = o.coal || [{ x: 6, y: 64, z: 0 }];
  const sb = {
    now: 1e6, asked: [], events: [], inv: o.inv || [{ name: 'stick', count: 4 }],
    emit(e) { sb.events.push(e); }, swallow() {}, taskToken: { cancelled: false }, craftSmart: async () => ({ ok: true }),
    Date: { now: () => sb.now }, _caveTripBusy: !!o.cave, _mountainBusy: !!o.mountain, coalForIron, ironToCookNow: () => 0,
    gather: async (b, q) => { sb.asked.push(q); sb.now += 9000; return o.got === undefined ? { ok: false, reason: 'collect_failed' } : { ok: true, got: o.got }; },
    bot: {
      registry: { blocksByName: { coal_ore: { id: 7 } } }, inventory: { items: () => sb.inv },
      findBlock: () => coal[0], findBlocks: (q) => coal.filter((c) => Math.hypot(c.x, c.y - 64, c.z) <= q.maxDistance),
      blockAt: (q) => ({ position: q, name: 'coal_ore' }), canSeeBlock: (b) => !b.position.hidden,
    },
  };
  vm.createContext(sb);
  const opt = (re) => SRC.match(re) || [];                    // absent de l'ancien code : le test montre alors SON comportement
  run(sb, [...opt(/^(?:const|let) (?:TORCH_COAL|_torchCoal)\w* = .+$/mg), ...opt(/^const COAL_COLLECT_MS = .+$/m),
    ...opt(/^async function torchCoal\([^)]*\) \{[\s\S]*?^\}$/m), fnSrc('ensureTorches')].join('\n'));
  sb.go = () => run(sb, 'ensureTorches()');
  return sb;
}

test('charbon pour les torches : à côté et EN VUE, un essai court', async () => {
  const sb = coalWorld({ coal: [{ x: 3, y: 64, z: 0, hidden: true }, { x: 6, y: 64, z: 0 }], got: 2 });
  await sb.go();
  assert.strictEqual(sb.asked.length, 1);
  const q = sb.asked[0];
  assert.ok(q.maxDistance <= 8 && q.collectTimeoutMs <= 8000, JSON.stringify(q));
  assert.deepStrictEqual([q.skip({ x: 3, y: 64, z: 0, hidden: true }), q.skip({ x: 6, y: 64, z: 0 })], [true, false], 'jamais celui derrière la roche');
  assert.deepStrictEqual(sb.events.filter((e) => e.type === 'torch_coal').map((e) => [e.got, e.took_ms]), [[2, 9000]]);
});

test('charbon pour les torches : loin, caché, une torche en poche, trajet de grotte ou chantier de montagne → on s\'en passe', async () => {
  for (const [why, o] of Object.entries({
    loin: { coal: [{ x: 15, y: 64, z: 0 }] }, caché: { coal: [{ x: 4, y: 64, z: 0, hidden: true }] },
    torche: { inv: [{ name: 'torch', count: 1 }, { name: 'stick', count: 4 }] }, grotte: { cave: true }, montagne: { mountain: true },
  })) {
    const sb = coalWorld(o);
    await sb.go();
    assert.strictEqual(sb.asked.length, 0, why);
  }
});

test('charbon pour les torches : raté → pas de nouvel essai pendant 3 min', async () => {
  const sb = coalWorld();
  await sb.go(); await sb.go();
  sb.now += 100000; await sb.go();
  assert.strictEqual(sb.asked.length, 1, 'le tick de minage revenait dessus à chaque minerai (carteC11/NethBot3 5.75 : 40 s au milieu d\'une grappe)');
  sb.now += 90000; await sb.go();
  assert.strictEqual(sb.asked.length, 2);
});
