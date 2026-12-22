'use strict';
// Banc d'essai en jeu (voir README.md). usage : node bench/bench.js mur|craft|noyade [n]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');
const { installVanillaHitbox } = require('../hitbox');

const DIR = process.env.BENCH_SERVER;
const PORT = Number(process.env.BENCH_PORT || 25565);
const X = Number(process.env.BENCH_X || 6000), Y = 150, Z = 3000;   // plateforme en l'air, loin du spawn
const RAW = process.argv.includes('--sans-correctif');
const [scenario, nArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// préfixe : un plugin (EssentialsX…) remplace souvent /tp, /give et /clear par les siens
const mc = (cmd) => fs.appendFileSync(path.join(DIR, 'console'), `minecraft:${cmd}\n`);
const serverLog = () => fs.readFileSync(path.join(DIR, 'logs', 'latest.log'), 'utf8');

/** Envoie une commande et rend la première nouvelle ligne du journal qui contient `needle`. */
async function ask(cmd, needle) {
  const from = serverLog().length;
  mc(cmd);
  for (let i = 0; i < 20; i++) {
    await sleep(100);
    const l = serverLog().slice(from).split('\n').find((s) => s.includes(needle));
    if (l) return l;
  }
  return null;
}

/** Remplit une zone, en attendant que ses chunks soient chargés. */
async function fill(zone, bloc) {
  for (let i = 0; i < 30; i++) {
    const l = await ask(`fill ${zone} ${bloc}`, 'fill');           // « Successfully filled… » ou « No blocks were filled »
    if (l) return;
    await sleep(500);
  }
  throw new Error('zone jamais chargée : ' + zone);
}

async function platform(name) {
  mc(`forceload add ${X - 6} ${Z - 6} ${X + 6} ${Z + 6}`);
  await fill(`${X - 6} ${Y - 1} ${Z - 6} ${X + 6} ${Y - 1} ${Z + 6}`, 'stone');
  await fill(`${X - 6} ${Y} ${Z - 6} ${X + 6} ${Y + 5} ${Z + 6}`, 'air');
  mc(`tp ${name} ${X}.5 ${Y} ${Z}.5`);
  await sleep(4000);                                                // le client reçoit les chunks
}

async function join(name) {
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: name, auth: 'offline' });
  if (!RAW) installVanillaHitbox(bot);
  bot.on('error', (e) => console.error('erreur', e.message));
  bot.on('kicked', (r) => { console.error('exclu', JSON.stringify(r)); process.exit(1); });
  await new Promise((r) => bot.once('spawn', r));
  await platform(name);
  return bot;
}

/** Marche contre un mur : combien de fois le serveur replace-t-il le bot ? Attendu : 0. */
async function mur(n) {
  const name = `BenchMur${X}`;
  const bot = await join(name);
  await fill(`${X - 6} ${Y} ${Z + 4} ${X + 6} ${Y + 1} ${Z + 4}`, 'stone');
  let corrections = 0;
  for (let i = 0; i < n; i++) {
    mc(`tp ${name} ${X}.5 ${Y} ${Z}.5`);
    await sleep(1200);
    const count = () => { corrections++; };
    bot.on('forcedMove', count);
    await bot.look(Math.PI + (i % 3 - 1) * 0.6, 0, true);           // de face, puis en biais des deux côtés
    bot.setControlState('forward', true);
    await sleep(2000);
    bot.clearControlStates();
    bot.removeListener('forcedMove', count);
  }
  bot.quit();
  return { essais: n, corrections };
}

/** Pioche en pierre sur une table : crafts réussis et erreurs. */
async function craft(n) {
  const name = `BenchCraft${X}`;
  const bot = await join(name);
  mc(`setblock ${X + 2} ${Y} ${Z} crafting_table`);
  await sleep(1000);
  const erreurs = {};
  let ok = 0;
  const count = () => bot.inventory.items().filter((i) => i.name === 'stone_pickaxe').length;
  for (let i = 0; i < n; i++) {
    mc(`clear ${name}`);
    mc(`give ${name} cobblestone 20`);
    mc(`give ${name} stick 5`);
    await sleep(1000);
    try {
      const table = bot.blockAt(new Vec3(X + 2, Y, Z));
      const recipe = bot.recipesFor(bot.registry.itemsByName.stone_pickaxe.id, null, 1, table)[0];
      if (!recipe) throw new Error('aucune recette');
      await bot.craft(recipe, 1, table);
      await sleep(600);
      if (!count()) throw new Error('craft sans effet');
      ok++;
    } catch (e) { erreurs[e.message] = (erreurs[e.message] || 0) + 1; }
  }
  bot.quit();
  return { essais: n, ok, erreurs };
}

/** L'agent COMPLET au fond d'un puits de 18 blocs d'eau : temps jusqu'à l'air, PV minimum, mort. */
async function noyade(n) {
  const essais = [];
  for (let i = 0; i < n; i++) {
    const name = `BenchEau${X}${i}`;
    const world = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-bench-')), 'world.json');
    fs.writeFileSync(world, JSON.stringify({ home: null, chests: [], waypoints: [], objective: null }));
    const env = { ...process.env, MC_AGENT_PUBLIC_MODE: 'never' };
    delete env.ANTHROPIC_API_KEY;                                   // aucun appel LLM
    delete env.ANTHROPIC_AUTH_TOKEN;
    const agent = spawn(process.execPath, ['index.js', '--host', '127.0.0.1', '--port', String(PORT), '--user', name,
      '--auth', 'offline', '--no-give', '1', '--world', world],
    { cwd: path.join(__dirname, '..'), env, stdio: ['pipe', 'ignore', 'inherit'] });
    const read = async (key) => {
      const l = await ask(`data get entity ${name} ${key}`, `${name} has the following`);
      return l ? l.split('entity data:')[1].match(/-?[\d.]+(?=[df])/g).map(Number) : null;
    };
    const r = { air_s: null, pv_min: 20, mort: false };
    try {
      await sleep(12000);
      await platform(name);
      await fill(`${X - 3} ${Y - 20} ${Z - 3} ${X + 3} ${Y - 1} ${Z + 3}`, 'bedrock');
      await fill(`${X - 1} ${Y - 19} ${Z - 1} ${X + 1} ${Y - 2} ${Z + 1}`, 'water');
      await fill(`${X - 1} ${Y - 1} ${Z - 1} ${X + 1} ${Y - 1} ${Z + 1}`, 'air');
      agent.stdin.write('{"type":"start","objective":"iron_armor"}\n');
      const from = serverLog().length;
      mc(`tp ${name} ${X}.5 ${Y - 18} ${Z}.5`);
      await sleep(300);
      const t0 = Date.now();
      r.depart = await read('Pos');                                 // doit être au fond (y ≈ 132)
      while (Date.now() - t0 < 40000 && r.air_s === null && !r.mort) {
        await sleep(500);
        const [hp, pos] = [await read('Health'), await read('Pos')];
        if (hp) r.pv_min = Math.min(r.pv_min, hp[0]);
        if (pos && pos[1] > Y - 2.7) r.air_s = Math.round((Date.now() - t0) / 100) / 10;
        r.mort = serverLog().slice(from).includes(`${name} drowned`);
      }
    } finally { agent.kill(); }
    essais.push(r);
    await fill(`${X - 3} ${Y - 20} ${Z - 3} ${X + 3} ${Y + 5} ${Z + 3}`, 'air');
    await sleep(2000);
  }
  return { essais };
}

const run = { mur, craft, noyade }[scenario];
if (!run || !DIR) {
  console.error('usage : BENCH_SERVER=<dossier du serveur> [BENCH_PORT=…] node bench/bench.js mur|craft|noyade [n] [--sans-correctif]');
  process.exit(2);
}
run(Number(nArg) || 5)
  .then((r) => { console.log(JSON.stringify({ scenario, ...r })); process.exit(0); })
  .catch((e) => { console.error(e); process.exit(1); });
