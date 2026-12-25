'use strict';
// « Digging aborted » (escp1, carteC7, carteB2 : 10 descentes abandonnées) : ce message ne vient JAMAIS du bloc, c'est
// toujours un de nos systèmes qui a appelé `stopDigging`. On sait donc qui, on reprend, et on n'échoue que si rien n'avance.
const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { digPersist, waitHandFree, cutterFromStack } = require('./digRetry');

/** Un bot dont `dig` et `stopDigging` se comportent comme ceux de mineflayer (événement, puis rejet). */
function rig({ digMs = 20 } = {}) {
  const bot = new EventEmitter();
  const block = { name: 'stone', position: { x: 1, y: 2, z: 3 } };
  const st = { digs: 0, broken: false };
  bot.targetDigBlock = null;
  bot.stopDigging = () => {};
  bot.dig = (b) => new Promise((res, rej) => {
    st.digs++;
    bot.targetDigBlock = b;
    const t = setTimeout(() => { bot.targetDigBlock = null; st.broken = true; res(); }, digMs);
    bot.stopDigging = () => {
      if (!bot.targetDigBlock) return;
      clearTimeout(t); bot.targetDigBlock = null;
      bot.emit('diggingAborted', b);
      bot.stopDigging = () => {};
      rej(new Error('Digging aborted'));
    };
    bot.emit('digStart');
  });
  const reread = () => (st.broken ? { done: true } : { block });
  return { bot, block, st, reread };
}

/** Horloge simulée, une milliseconde par tour : le nombre de reprises ne dépend pas de la charge de la machine. */
async function virtual(t, run) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  let done = false;
  const p = run().finally(() => { done = true; });
  while (!done) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(1); }
  return p;
}

test('coupé dix fois par un système connu → repris à chaque fois, la case finit creusée', async () => {
  const { bot, block, st, reread } = rig({ digMs: 400 });   // loin des 2 ms de la coupure : sous charge, la case finissait avant elle
  let cuts = 0;
  function surveillantDeGrotte() { bot.stopDigging(); }
  bot.on('digStart', () => { if (cuts < 10) { cuts++; setTimeout(surveillantDeGrotte, 2); } });
  const said = [];
  const r = await digPersist(bot, block, { reread, retryMs: 5, say: (e) => said.push(e) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(st.digs, 11);
  assert.strictEqual(said.length, 1, 'un seul événement par bloc');
  assert.strictEqual(said[0].type, 'dig_cut');
  assert.match(said[0].by, /^surveillantDeGrotte@digRetry\.test\.js:\d+$/);
  assert.deepStrictEqual([said[0].n, said[0].ok, said[0].block], [10, true, 'stone']);
  assert.strictEqual(bot.listenerCount('diggingAborted'), 0, 'aucun écouteur laissé');
});

test('la main est prise juste APRÈS la coupure (la fuite lève son drapeau ensuite) → expliquée, pas un essai', async () => {
  const { bot, block, reread } = rig();
  let busy = null; let cuts = 0;
  const dig = bot.dig;
  bot.dig = async (b) => {
    if (cuts < 6) { cuts++; setTimeout(() => { busy = 'creeper'; setTimeout(() => { busy = null; }, 90); }, 20); throw new Error('Digging aborted'); }
    return dig(b);
  };
  const r = await digPersist(bot, block, { reread, retryMs: 120, busy: () => busy });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(cuts, 6);
  assert.ok(r.waited >= 60, String(r.waited));
});

test('coupure sans aucune explication → trois essais, comme avant', async () => {
  const { bot, block, reread } = rig();
  let n = 0;
  bot.dig = async () => { n++; throw new Error('Digging aborted'); };
  const r = await digPersist(bot, block, { reread, retryMs: 1 });
  assert.deepStrictEqual([r.ok, r.err, n], [false, 'Digging aborted', 3]);
});

test('coupé sans fin par le même système → rendu au bout du temps passé pour rien, jamais éternel', async () => {
  const { bot, block, st, reread } = rig();
  bot.on('digStart', () => setTimeout(() => bot.stopDigging(), 2));
  const t0 = Date.now();
  const r = await digPersist(bot, block, { reread, retryMs: 5, freeMs: 200 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err, 'Digging aborted');
  assert.ok(st.digs > 3, String(st.digs));
  assert.ok(Date.now() - t0 < 2000);
});

test('un combat qui coupe longtemps ne compte pas dans le temps perdu, mais reste borné', async (t) => {
  const { bot, block, st, reread } = rig();
  let busy = null;
  bot.on('digStart', () => setTimeout(() => { busy = 'duel'; bot.stopDigging(); setTimeout(() => { busy = null; }, 15); }, 1));
  const r = await virtual(t, () => digPersist(bot, block, { reread, retryMs: 5, freeMs: 60, busyMaxMs: 400, busy: () => busy }));
  assert.strictEqual(r.ok, false);
  assert.ok(st.digs > 8, `${st.digs} reprises : la limite de huit coupures est levée`);
});

test('jeton annulé au milieu d une reprise → rendu tout de suite', async () => {
  const { bot, block, reread } = rig({ digMs: 400 });   // sous charge, la case finissait avant la coupure
  const token = { cancelled: false };
  bot.on('digStart', () => setTimeout(() => { token.cancelled = true; bot.stopDigging(); }, 2));
  const r = await digPersist(bot, block, { reread, retryMs: 5, token });
  assert.deepStrictEqual([r.ok, r.cancelled], [false, true]);
});

test('fermé dans sa coquille il attend la main jusqu à 60 s ; pour toute autre cause, 15 s', async (t) => {
  const { bot } = rig();
  const attente = async (cause) => { const t0 = Date.now(); const libre = await waitHandFree(bot, { busy: () => cause }); return [libre, Math.round((Date.now() - t0) / 1000)]; };
  const r = await virtual(t, async () => [await attente('shell'), await attente('eat')]);
  assert.deepStrictEqual(r, [[false, 60], [false, 15]]);
});

test('cutterFromStack : le vrai appelant, pathfinder nommé, plomberie et stopMotion sautés', () => {
  const f = (...l) => cutterFromStack(['Error', ...l.map((s) => '    at ' + s)].join('\n'));
  const dig = 'bot.stopDigging (/x/node_modules/mineflayer/lib/plugins/digging.js:192:11)';
  const ev = 'EventEmitter.emit (node:events:519:28)';
  assert.strictEqual(f('EventEmitter.onCut (/x/mc-agent/skills/digRetry.js:40:3)', ev, dig, 'resetPath (/x/node_modules/mineflayer-pathfinder/index.js:129:11)'), 'pathfinder');
  assert.strictEqual(f(ev, dig, 'stopMotion (/x/mc-agent/index.js:17380:5)', 'duelTick (/x/mc-agent/index.js:19400:7)'), 'duelTick@index.js:19400');
  assert.strictEqual(f(ev, dig, 'dig (/x/node_modules/mineflayer/lib/plugins/digging.js:130:36)', 'async gather (/x/mc-agent/skills/gather.js:88:7)'), 'gather@gather.js:88');
  assert.strictEqual(f(ev, dig, 'dig (/x/node_modules/mineflayer/lib/plugins/digging.js:130:36)'), 'dig');
  assert.strictEqual(f(ev, '/x/mc-agent/index.js:12:3'), '?@index.js:12');
  assert.strictEqual(f(), null);
  assert.strictEqual(cutterFromStack(undefined), null);
});

test('index.js : le tunnel reprend lui aussi un coup coupé par la survie', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /_tunnelToRaw\(b, target, Object\.assign\(\{ handBusy\b[^\n]* \}, opts\), token\)/);
});
